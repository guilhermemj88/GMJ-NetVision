"""Aceite dos contratos DDoS/mitigacao e dos periodos longos. Somente leitura (GET)."""
import json, sys, urllib.error, urllib.request
from http.cookiejar import CookieJar

API = "http://127.0.0.1:3333"
ENVF = "/opt/GMJ-NetVision/.env"
falhas = []


def ler_env(chave):
    for linha in open(ENVF, encoding="utf-8", errors="replace"):
        if linha.startswith(chave + "="):
            return linha.split("=", 1)[1].strip().strip('"').strip("'")
    return None


def ok(cond, msg, detalhe=""):
    print(("PASS  " if cond else "FALHA ") + msg + (("  [" + detalhe + "]") if detalhe else ""))
    if not cond:
        falhas.append(msg)
    return cond


jar = CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
corpo = json.dumps({
    "usernameOrEmail": ler_env("NETVISION_MCP_USERNAME"),
    "password": ler_env("NETVISION_MCP_PASSWORD"),
}).encode()
op.open(urllib.request.Request(API + "/api/auth/login", data=corpo,
                               headers={"content-type": "application/json"}, method="POST"), timeout=10)


def get(rota):
    try:
        with op.open(urllib.request.Request(API + rota), timeout=25) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as exc:
        try:
            return exc.code, json.loads(exc.read() or b"null")
        except Exception:
            return exc.code, None
    except Exception as exc:
        return 0, str(exc)


print("=== E. contratos DDoS (rotas reais) ===")
for rota in ("/api/bgp/mitigation/health", "/api/bgp/mitigation/auto/shadow",
             "/api/bgp/mitigation/simulations", "/api/bgp/mitigation/events",
             "/api/bgp/mitigation/profiles"):
    st, corpo2 = get(rota)
    ok(st in (200, 204), "GET " + rota, "status %s" % st)
    if st == 200 and isinstance(corpo2, list):
        print("    %d registro(s)" % len(corpo2))

print("\n=== F. periodos longos de historico (30-365d) ===")
for periodo in ("30d", "90d", "365d"):
    st, _ = get("/api/alarms/history?limit=1&period=" + periodo)
    ok(st in (200, 400, 422), "periodo %s reconhecido (nao 404)" % periodo, "status %s" % st)

print("\n=== RESUMO ===")
if falhas:
    print("FALHAS: %d" % len(falhas))
    for f in falhas:
        print("  - " + f)
    sys.exit(1)
print("TODOS OS TESTES PASSARAM")
