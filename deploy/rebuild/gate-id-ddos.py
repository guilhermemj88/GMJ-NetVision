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
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
corpo = json.dumps({
    "usernameOrEmail": ler_env("NETVISION_MCP_USERNAME"),
    "password": ler_env("NETVISION_MCP_PASSWORD"),
}).encode()
req = urllib.request.Request(API + "/api/auth/login", data=corpo,
                             headers={"content-type": "application/json"}, method="POST")
with opener.open(req, timeout=10) as r:
    ok(r.status == 200, "login")


def get(rota):
    try:
        with opener.open(urllib.request.Request(API + rota), timeout=25) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as exc:
        try:
            return exc.code, json.loads(exc.read() or b"null")
        except Exception:
            return exc.code, None
    except Exception as exc:
        return 0, str(exc)


print("\n=== D. GET /api/alarms/:id com alarme REAL ===")
st, ativos = get("/api/alarms")
lista = ativos if isinstance(ativos, list) else (ativos or {}).get("items", [])
ok(st == 200 and bool(lista), "lista de alarmes ativos", "status %s, %s itens" % (st, len(lista)))

optic = next((a for a in lista if a.get("type") == "OPTICAL_RX_DEGRADATION"), None)
alvo = optic or (lista[0] if lista else None)
if alvo:
    st2, um = get("/api/alarms/" + alvo["id"])
    ok(st2 == 200, "GET /api/alarms/:id de alarme real", "status %s" % st2)
    ok(isinstance(um, dict) and um.get("id") == alvo["id"], "id devolvido confere")
    for campo in ("type", "severity", "deviceId", "interfaceId", "startedAt", "endedAt", "message"):
        ok(campo in (um or {}), "campo %s presente" % campo)
    meta = (um or {}).get("metadata") or {}
    if (um or {}).get("type") == "OPTICAL_RX_DEGRADATION":
        ok("rxPowerDbm" in meta, "metadata optico: rxPowerDbm", str(meta.get("rxPowerDbm")))
        ok("lane" in meta, "metadata optico: lane", str(meta.get("lane")))
        print("    amostra: %s :: %s %s rx=%s lane=%s desde %s" % (
            um.get("deviceId", "")[:18], um.get("interfaceName") or um.get("interfaceId", "")[:18],
            um.get("metricKey"), meta.get("rxPowerDbm"), meta.get("lane"), um.get("startedAt")))
    st3, res = get("/api/alarms/occurrences")
    ok(st3 == 200, "/api/alarms/occurrences nao capturada pela rota :id", "status %s" % st3)

print("\n=== E. contratos DDoS Juniper ===")
for rota in ("/api/bgp/mitigation/profiles", "/api/bgp/mitigation/runtime"):
    st, corpo2 = get(rota)
    ok(st in (200, 204), "GET %s" % rota, "status %s" % st)
    if st == 200 and isinstance(corpo2, list):
        juniper = [p for p in corpo2 if "JUNIPER" in json.dumps(p).upper()]
        print("    %d registro(s), %d com JUNIPER" % (len(corpo2), len(juniper)))

st, hist = get("/api/alarms/history?limit=5")
ok(st == 200, "historico de alarmes (30-365 dias preservado)", "status %s" % st)

print("\n=== RESUMO ===")
if falhas:
    print("FALHAS: %d" % len(falhas))
    for f in falhas:
        print("  - " + f)
    sys.exit(1)
print("TODOS OS TESTES PASSARAM")
