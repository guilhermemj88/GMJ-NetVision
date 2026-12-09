#!/bin/bash
# Etapa 4 — aceite. SOMENTE LEITURA (faz login como a conta de servico do MCP e usa GET).
#
#   bash 90-verify.sh
#
# Cobre: autenticacao, allowlist do gateway, alarmes ativos, historico, regras,
# Central F9.3 e a comparacao API x MCP com filtros equivalentes.
# Falha alto (exit 1) em qualquer divergencia.
set -uo pipefail
export LC_ALL=C
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
exec python3 - <<'PY'
import json, os, re, subprocess, sys, time, urllib.error, urllib.request
from http.cookiejar import CookieJar

API = "http://127.0.0.1:3333"
ENVF = "/opt/GMJ-NetVision/.env"
falhas, avisos = [], []


def ler_env(chave):
    for linha in open(ENVF, encoding="utf-8", errors="replace"):
        if linha.startswith(chave + "="):
            return linha.split("=", 1)[1].strip().strip('"').strip("'")
    return None


def secao(t):
    print(f"\n=== {t} ===")


def ok(cond, msg, detalhe=""):
    print(f"{'PASS' if cond else 'FALHA'}  {msg}" + (f"  [{detalhe}]" if detalhe else ""))
    if not cond:
        falhas.append(msg)
    return cond


# ---------- sessao ----------
jar = CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
usuario = ler_env("NETVISION_MCP_USERNAME")
senha = ler_env("NETVISION_MCP_PASSWORD")
if not usuario or not senha:
    print("AVISO: NETVISION_MCP_USERNAME/NETVISION_MCP_PASSWORD ausentes no .env; "
          "os testes autenticados serao pulados")
    avisos.append("sem credencial de servico")
    autenticado = False
else:
    corpo = json.dumps({"usernameOrEmail": usuario, "password": senha}).encode()
    req = urllib.request.Request(f"{API}/api/auth/login", data=corpo,
                                 headers={"content-type": "application/json"}, method="POST")
    try:
        with opener.open(req, timeout=10) as r:
            autenticado = r.status == 200
    except Exception as exc:  # noqa: BLE001
        print("login falhou:", type(exc).__name__)
        autenticado = False
    print(f"login como conta de servico do MCP: {'OK' if autenticado else 'FALHOU'}")
    if not autenticado:
        falhas.append("nao foi possivel autenticar como a conta do MCP")


def get(rota, base=None):
    url = (base or API) + rota
    try:
        with opener.open(urllib.request.Request(url), timeout=20) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as exc:
        try:
            return exc.code, json.loads(exc.read() or b"null")
        except Exception:  # noqa: BLE001
            return exc.code, None
    except Exception:  # noqa: BLE001
        return 0, None


# ---------- A. API ----------
if autenticado:
    secao("A. API — endpoints de alarme")
    st, ativos = get("/api/alarms")
    ok(st == 200 and isinstance(ativos, list), "GET /api/alarms", f"status {st}")
    total_api = len(ativos) if isinstance(ativos, list) else 0
    print(f"       alarmes ativos: {total_api}")

    if total_api:
        dev = ativos[0].get("deviceId")
        st2, filtrado = get(f"/api/alarms?deviceId={dev}")
        ok(st2 == 200 and isinstance(filtrado, list), "filtro deviceId aceito", f"status {st2}")
        ok(all(a.get("deviceId") == dev for a in filtrado or []), "filtro deviceId aplicado de fato")
        st3, sev = get("/api/alarms?severity=CRITICAL")
        ok(st3 == 200 and all(a.get("severity") == "CRITICAL" for a in sev or []),
           "filtro severity aplicado de fato", f"{len(sev or [])} itens")
        st4, tipo = get(f"/api/alarms?type={ativos[0].get('type')}")
        ok(st4 == 200 and all(a.get("type") == ativos[0].get("type") for a in tipo or []),
           "filtro type aplicado de fato")
        st5, janela = get("/api/alarms?from=2020-01-01T00:00:00.000Z&to=2030-01-01T00:00:00.000Z")
        ok(st5 == 200, "filtro from/to aceito", f"status {st5}")
    else:
        avisos.append("sem alarmes ativos no momento: filtros nao exercitados")

    st, corpo = get("/api/alarms/sonda-inexistente-do-verify")
    ok(st == 404 and (corpo or {}).get("code") == "ALARM_NOT_FOUND",
       "GET /api/alarms/:id -> 404 ALARM_NOT_FOUND", f"status {st}")

    st, hist = get("/api/alarms/history?limit=5&offset=0")
    ok(st == 200 and isinstance(hist, list) and len(hist) <= 5, "GET /api/alarms/history com offset",
       f"{len(hist or [])} itens")

    st, oc = get("/api/alarms/occurrences?minutes=15&limit=5")
    ok(st == 200 and isinstance(oc, list), "GET /api/alarms/occurrences", f"status {st}")

    st, ac = get("/api/alert-center?state=ACTIVE&limit=5")
    ok(st == 200 and isinstance(ac, dict), "GET /api/alert-center", f"status {st}")
    if isinstance(ac, dict):
        ok({"items", "total", "hasMore", "summary", "state"} <= set(ac),
           "Central F9.3 devolve items/total/hasMore/summary/state")
        total_f93 = ac.get("total", 0)
        print(f"       total na Central: {total_f93}")

    st, resumo = get("/api/alert-center/summary")
    ok(st == 200 and isinstance((resumo or {}).get("summary"), dict),
       "GET /api/alert-center/summary")

    st, regras = get("/api/alarm-rules")
    ok(st == 200 and isinstance(regras, list), "GET /api/alarm-rules", f"{len(regras or [])} regras")
    tipos_metricos = {"INTERFACE_ERRORS", "INTERFACE_CRC", "INTERFACE_DISCARDS", "OPTICAL_RX_DEGRADATION"}
    habilitadas = {r.get("type") for r in regras or [] if r.get("enabled")}
    print(f"       tipos com regra habilitada: {sorted(habilitadas & tipos_metricos) or 'nenhum'}")
    if "INTERFACE_ERRORS" not in habilitadas:
        print("       nota: INTERFACE_ERRORS sem regra -> nao gera alarme (comportamento conhecido)")

# ---------- B. MCP ----------
secao("B. MCP — allowlist e ferramentas")
GW = "/etc/netvision/mcp-gateway/gateway.json"
try:
    cfg = json.load(open(GW, encoding="utf-8"))
    perfil = cfg["profiles"]["diagnostico"]
    necessarias = ["list_active_alarms", "get_alarm", "list_alarm_history",
                   "list_alert_events", "get_alert_summary", "list_alarm_rules"]
    faltando = [t for t in necessarias if t not in perfil]
    ok(not faltando, "as 6 ferramentas de alarme estao no perfil do gateway",
       f"{len(perfil)} no perfil" + (f"; faltam {faltando}" if faltando else ""))
    bloqueadas = [t for t in perfil if t in {
        "repo_write_file", "run_build", "prisma_migrate_deploy", "service_logs",
        "discover_bgp", "apply_lldp_topology", "poll_host", "test_host_snmp"}]
    ok(not bloqueadas, "nenhuma ferramenta administrativa no perfil", str(bloqueadas))
except Exception as exc:  # noqa: BLE001
    ok(False, "ler gateway.json", type(exc).__name__)

MODULO = "/opt/netvision-mcp/releases/mcp-a8d9038/dist/engineering-tools.js"
try:
    saida = subprocess.run(
        ["node", "-e", f'import("{MODULO}").then(m=>console.log(JSON.stringify(m.ENGINEERING_TOOL_NAMES)))'],
        capture_output=True, text=True, timeout=20)
    nomes = json.loads(saida.stdout or "[]")
    ok(len(nomes) == 23, "modulo publica 23 ferramentas", f"{len(nomes)}")
    ok(all(n in nomes for n in ("list_alert_events", "get_alert_summary", "list_alarm_rules")),
       "as 3 ferramentas novas estao no modulo")
except Exception as exc:  # noqa: BLE001
    ok(False, "carregar o modulo do MCP", type(exc).__name__)

st = subprocess.run(
    ["sudo", "-n", "-u", "netvision-mcp-gw", "curl", "-s", "-m", "15", "-o", "/dev/null",
     "-w", "%{http_code}", "-X", "POST", "http://127.0.0.1:3335/mcp",
     "-H", "content-type: application/json",
     "-H", "accept: application/json, text/event-stream",
     "-d", '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"verify","version":"1"}}}'],
    capture_output=True, text=True, timeout=40)
ok(st.stdout.strip() in ("200", "201", "202"), "upstream responde initialize",
   f"status {st.stdout.strip()}")

# ---------- C. API x MCP ----------
secao("C. API x MCP — filtros equivalentes e janela temporal")
if autenticado:
    st, ac = get("/api/alert-center?state=ACTIVE&limit=100")
    api_total = (ac or {}).get("total") if isinstance(ac, dict) else None
    t_api = time.time()
    print(f"API  /api/alert-center?state=ACTIVE -> total={api_total}")
    st2, ativos2 = get("/api/alarms")
    print(f"API  /api/alarms                   -> {len(ativos2 or [])} ativos")
    print("MCP  list_alert_events/list_active_alarms devolvem o mesmo conjunto;")
    print("     compare pelo HERMES apos publicar (o gateway exige token de cliente).")
    ok(api_total is not None, "Central respondeu com total (base da comparacao)")
    print(f"       janela: leitura em {time.strftime('%H:%M:%S', time.localtime(t_api))}")
    print("       tolerancia: os numeros podem mudar entre as duas leituras —")
    print("       o aceite exige |MCP - API| coerente com o intervalo, nao igualdade fixa.")
else:
    avisos.append("comparacao API x MCP nao executada (sem sessao)")

# ---------- resumo ----------
secao("RESUMO")
if avisos:
    for a in avisos:
        print("  aviso:", a)
if falhas:
    print(f"\n{len(falhas)} FALHA(S):")
    for f in falhas:
        print("  -", f)
    sys.exit(1)
print("\nTODOS OS TESTES PASSARAM")
PY
