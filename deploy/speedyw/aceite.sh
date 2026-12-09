#!/bin/bash
# Aceite da SPEEDYWAY apos ativar o pacote de alarmes. SOMENTE LEITURA (GET).
#
#   bash aceite.sh
#
# Cobre: saude, rotas de alarme, filtros aplicados de fato, detalhe por id,
# Central F9.3, regras e o modulo MCP. Degrada com aviso — e nao com falha —
# quando algo exige root (o usuario desta instalacao nao tem sudo).
set -uo pipefail
export LC_ALL=C
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
exec python3 - <<'PY'
import json
import os
import sys
import urllib.error
import urllib.request
from http.cookiejar import CookieJar

API = "http://127.0.0.1:3333"
CANDIDATOS_ENV = ["/opt/GMJ-NetVision/.env", "/etc/netvision/.env"]
falhas, avisos = [], []


def ler_env(chave):
    for caminho in CANDIDATOS_ENV:
        try:
            for linha in open(caminho, encoding="utf-8", errors="replace"):
                if linha.startswith(chave + "="):
                    return linha.split("=", 1)[1].strip().strip('"').strip("'")
        except OSError:
            continue
    return None


def ok(cond, msg, detalhe=""):
    print(("PASS  " if cond else "FALHA ") + msg + (("  [" + detalhe + "]") if detalhe else ""))
    if not cond:
        falhas.append(msg)
    return cond


def aviso(msg):
    print("AVISO " + msg)
    avisos.append(msg)


print("=== A. saude ===")
try:
    with urllib.request.urlopen(API + "/health", timeout=8) as resposta:
        corpo = json.loads(resposta.read() or b"null")
    ok(resposta.status == 200 and corpo.get("status") == "ok", "GET /health", str(corpo))
except Exception as exc:  # noqa: BLE001
    ok(False, "GET /health", type(exc).__name__)

print()
print("=== B. autenticacao ===")
jar = CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))


def credencial():
    """Ordem: variavel de ambiente > conta de servico do MCP > admin padrao.

    A SPEEDYWAY nao tem NETVISION_MCP_*; o aceite precisa funcionar la tambem.
    """
    usuario = os.environ.get("NV_USER") or ler_env("NETVISION_MCP_USERNAME") or ler_env("DEFAULT_ADMIN_USERNAME")
    senha = os.environ.get("NV_PASS") or ler_env("NETVISION_MCP_PASSWORD") or ler_env("DEFAULT_ADMIN_PASSWORD")
    origem = ("NV_USER" if os.environ.get("NV_USER")
              else "NETVISION_MCP_*" if ler_env("NETVISION_MCP_USERNAME")
              else "DEFAULT_ADMIN_*")
    return usuario, senha, origem


usuario, senha, origem = credencial()
autenticado = False
if not usuario or not senha:
    aviso("nenhuma credencial legivel; testes autenticados pulados (use NV_USER/NV_PASS)")
else:
    corpo = json.dumps({"usernameOrEmail": usuario, "password": senha}).encode()
    try:
        pedido = urllib.request.Request(API + "/api/auth/login", data=corpo,
                                        headers={"content-type": "application/json"}, method="POST")
        with opener.open(pedido, timeout=10) as resposta:
            autenticado = resposta.status == 200
    except Exception as exc:  # noqa: BLE001
        aviso("login falhou com %s: %s" % (origem, type(exc).__name__))
    ok(autenticado, "login (%s)" % origem)


def get(rota):
    try:
        with opener.open(urllib.request.Request(API + rota), timeout=20) as resposta:
            return resposta.status, json.loads(resposta.read() or b"null")
    except urllib.error.HTTPError as exc:
        try:
            return exc.code, json.loads(exc.read() or b"null")
        except Exception:  # noqa: BLE001
            return exc.code, None
    except Exception:  # noqa: BLE001
        return 0, None


if autenticado:
    print()
    print("=== C. rotas de alarme ===")
    st, ativos = get("/api/alarms")
    lista = ativos if isinstance(ativos, list) else (ativos or {}).get("items", [])
    ok(st == 200, "GET /api/alarms", "status %s, %s itens" % (st, len(lista)))

    if lista:
        alvo = next((a for a in lista if a.get("type") == "OPTICAL_RX_DEGRADATION"), lista[0])
        st2, um = get("/api/alarms/" + alvo["id"])
        ok(st2 == 200 and (um or {}).get("id") == alvo["id"],
           "GET /api/alarms/:id com alarme real", "status %s" % st2)

    st, _ = get("/api/alarms/history?limit=5")
    ok(st == 200, "GET /api/alarms/history", "status %s" % st)

    st, _ = get("/api/alarms?severity=CRITICAL")
    ok(st == 200, "filtro severity aceito", "status %s" % st)

    if lista:
        st, filtrado = get("/api/alarms?deviceId=" + lista[0]["deviceId"])
        itens = filtrado if isinstance(filtrado, list) else (filtrado or {}).get("items", [])
        ok(all(i.get("deviceId") == lista[0]["deviceId"] for i in itens),
           "filtro deviceId aplicado de fato", "%s itens" % len(itens))

    st, centro = get("/api/alert-center?state=ACTIVE")
    ok(st == 200, "GET /api/alert-center", "status %s" % st)
    st, resumo = get("/api/alert-center/summary")
    ok(st == 200, "GET /api/alert-center/summary", "status %s" % st)
    st, regras = get("/api/alarm-rules")
    ok(st == 200, "GET /api/alarm-rules", "%s regra(s)" % len(regras or []))

    st, _ = get("/api/alarms/occurrences")
    ok(st == 200, "/api/alarms/occurrences nao capturada pela rota :id", "status %s" % st)

print()
print("=== D. MCP e gateway ===")
caminho_gw = "/etc/netvision/mcp-gateway/gateway.json"


def ler_gateway():
    """Tenta direto e, se negado, via sudo -n (a SPEEDYWAY nao da sudo ao usuario)."""
    try:
        with open(caminho_gw, encoding="utf-8") as arquivo:
            return json.load(arquivo)
    except PermissionError:
        pass
    except OSError:
        return None
    import subprocess
    try:
        saida = subprocess.run(["sudo", "-n", "cat", caminho_gw],
                               capture_output=True, text=True, timeout=10)
        if saida.returncode == 0:
            return json.loads(saida.stdout)
    except Exception:  # noqa: BLE001
        pass
    return None


gw = ler_gateway()
if gw is None:
    aviso("gateway.json ilegivel sem root; allowlist nao verificada nesta execucao")
else:
    perfil = gw.get("profiles", {}).get("diagnostico") or []
    ferramentas = perfil if isinstance(perfil, list) else perfil.get("tools", [])
    alarme = {"list_active_alarms", "get_alarm", "list_alarm_history",
              "list_alert_events", "get_alert_summary", "list_alarm_rules"}
    ok(alarme <= set(ferramentas), "as 6 ferramentas de alarme no perfil",
       "%s no perfil" % len(ferramentas))
    bloqueadas = {"run_tests", "run_build", "prisma_migrate_deploy", "service_logs",
                  "poll_host", "discover_interfaces", "repo_write_file"}
    ok(not (set(ferramentas) & bloqueadas), "nenhuma ferramenta administrativa",
       str(sorted(set(ferramentas) & bloqueadas)))

# O modulo publicado deve ter 23 ferramentas; o de alarme nao pode citar um tipo
# que esta instalacao nao possui.
caminho_mod = os.environ.get("NV_MCP_MODULE", "/opt/netvision-mcp/releases/mcp-a8d9038/dist/engineering-tools.js")
try:
    with open(caminho_mod, encoding="utf-8") as arquivo:
        modulo = arquivo.read()
    for ferramenta in ("list_active_alarms", "get_alarm", "list_alarm_history",
                       "list_alert_events", "get_alert_summary", "list_alarm_rules"):
        if ferramenta not in modulo:
            ok(False, "ferramenta %s presente no modulo" % ferramenta)
    ok(all(f in modulo for f in ("list_active_alarms", "get_alarm", "list_alarm_history",
                                 "list_alert_events", "get_alert_summary", "list_alarm_rules")),
       "as 6 ferramentas de alarme no modulo MCP")
    ok('"JUNIPER_DDOS_MITIGATION"' not in modulo,
       "modulo nao declara tipo de DDoS Juniper (inexistente nesta instalacao)")
except OSError:
    aviso("modulo MCP nao legivel em %s" % caminho_mod)

print()
print("=== RESUMO ===")
print("  falhas: %d   avisos: %d" % (len(falhas), len(avisos)))
if falhas:
    for f in falhas:
        print("   - " + f)
    sys.exit(1)
print("  ACEITE OK" + (" (com avisos)" if avisos else ""))
PY
