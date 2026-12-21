#!/usr/bin/env python3
"""Gateway de autorizacao do MCP do NetVision â€” versao 3 do filtro somente-leitura (mesmo servico, mesmo lugar).

Fica entre os clientes e o MCP existente (que nao muda). Um arquivo de configuracao por instalacao:

* cada cliente tem identidade propria, token proprio (so o SHA-256 fica gravado), perfil de ferramentas, validade e limites;
* revogar = desabilitar ou apagar o cliente no arquivo; vale na proxima requisicao, sem reiniciar;
* escutas: a do tunel da OpenAI aceita a credencial fixa do proprio tunel (cabecalho `tunnel_header`, lido de arquivo pelo
  tunnel-client) e, so durante a transicao, um cliente ANONIMO revogavel; as demais exigem token;
* ferramentas de escrita, execucao e administracao do servidor (BLOCKED) nao entram em nenhum perfil: a configuracao e recusada;
* a mensagem e validada e REESCRITA antes de seguir ao MCP: um objeto JSON-RPC por requisicao, UTF-8 estrito, sem BOM,
  sem chave duplicada, sem NaN, sem lote, sem corpo em partes. O MCP recebe o que o gateway entendeu, nunca os bytes originais;
* tools/list devolve so o perfil do cliente; tools/call fora do perfil e recusado antes de chegar ao MCP;
* uma linha JSON por requisicao: cliente, metodo, ferramenta, identificadores, decisao, duracao. Nunca o token.

Stdlib apenas. Nao escreve nada alem do proprio log; nao conhece credencial de equipamento nem do NetVision.
Administracao (como root): mcp_gateway.py clientes {listar|criar|revogar|reativar} â€” ver --help.
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = "4"
SERVICE = "gmj-mcp-gateway"
CONFIG = os.environ.get("MCP_GATEWAY_CONFIG", "/etc/netvision/mcp-gateway/gateway.json")
MAX_BODY = 1024 * 1024
METHODS = {"initialize", "notifications/initialized", "notifications/cancelled", "ping", "tools/list", "tools/call"}
ID_ARGS = ("hostId", "interfaceId", "peerId", "deviceId", "period", "scope", "state", "family", "service", "lines", "mapId", "previewId",
           "vsi", "pw", "alarmId", "type", "severity", "status", "discoverySource", "limit")
# Nenhum perfil pode conter estas ferramentas do MCP: escrevem, executam codigo, acessam equipamento ou leem
# arquivos e segredos do servidor. Liberar qualquer uma exige revisar ESTE codigo, nao so a configuracao.
BLOCKED = frozenset({
    "repo_status", "repo_diff", "repo_read_file", "repo_write_file", "repo_search", "run_lint", "run_typecheck", "run_tests", "run_build",
    "env_status", "prisma_migrate_status", "prisma_migrate_deploy", "service_logs", "test_host_snmp", "discover_interfaces", "poll_host",
    "discover_lldp_topology", "preview_lldp_topology", "apply_lldp_topology", "discover_bgp", "set_bgp_monitoring", "get_interface_brief_ssh",
    # Diagnostico VSI do MCP (vsi-tools): abrem SSH ou aceitam source=LIVE. Pertencem ao MCP dedicado (:3343), com
    # papel OPERATOR e aprovacao one-shot; pelo gateway, a consulta de VSI gravada usa list_host_vsis/get_host_vsi.
    "list_vsi", "get_vsi_details", "get_vsi_ac_bindings", "get_vsi_pseudowires", "get_vsi_mac_table", "get_vsi_vlan_encapsulation",
    "diagnose_vsi", "compare_vsi_endpoints",
})

SSH_TOOL = "ssh_read_host"
SSH_LIMIT_DEFAULTS = {
    "per_user_per_host_per_minute": 6,
    "per_user_per_host_burst": 2,
    "per_user_per_minute": 20,
    "per_user_per_hour": 40,
    "max_concurrent": 2,
    "per_host_max_concurrent": 2,
    "ping_traceroute_per_host_per_minute": 1,
}
PING_OPS = frozenset({"PING", "TRACEROUTE"})


def client_profiles(client: dict) -> list:
    ps = client.get("profiles")
    if ps is not None:
        return list(ps)
    return [client["profile"]]
PLAIN_HEADERS = {"host", "content-length", "content-type", "accept", "accept-encoding", "user-agent", "connection", "mcp-protocol-version", "mcp-session-id"}
TUNNEL_HEADER = re.compile(r"^X-[A-Za-z0-9-]{3,40}$")
CLIENT_ID = re.compile(r"^[a-z][a-z0-9-]{2,40}$")
TOKEN_SHAPE = re.compile(r"^nvg_[A-Za-z0-9_-]{40,100}$")
LOCK = threading.Lock()


class ConfigError(ValueError):
    pass


# ---------------------------------------------------------------- configuracao
def validate(cfg: dict) -> dict:
    if not isinstance(cfg, dict) or cfg.get("version") != 1:
        raise ConfigError("version deve ser 1")
    up = cfg.get("upstream", "")
    if not re.fullmatch(r"http://127\.0\.0\.1:\d{2,5}/mcp", up):
        raise ConfigError("upstream deve ser http://127.0.0.1:PORTA/mcp")
    profiles = cfg.get("profiles")
    if not isinstance(profiles, dict) or not profiles:
        raise ConfigError("profiles ausente")
    for name, tools in profiles.items():
        if not isinstance(tools, list) or not all(isinstance(t, str) and re.fullmatch(r"[a-z][a-z0-9_]{1,60}", t) for t in tools):
            raise ConfigError(f"perfil {name} invalido")
        if set(tools) & BLOCKED:
            raise ConfigError(f"perfil {name}: ferramenta bloqueada {sorted(set(tools) & BLOCKED)}")
    sl = cfg.get("ssh_limits")
    if sl is not None:
        if not isinstance(sl, dict):
            raise ConfigError("ssh_limits invalido")
        for k, (lo, hi) in {"per_user_per_host_per_minute": (1, 600), "per_user_per_host_burst": (1, 50),
                            "per_user_per_minute": (1, 6000), "per_user_per_hour": (1, 100000),
                            "max_concurrent": (1, 32), "per_host_max_concurrent": (1, 32),
                            "ping_traceroute_per_host_per_minute": (1, 600)}.items():
            v = sl.get(k, SSH_LIMIT_DEFAULTS[k])
            if not isinstance(v, int) or isinstance(v, bool) or not lo <= v <= hi:
                raise ConfigError(f"ssh_limits.{k} fora de {lo}..{hi}")
    seen, hashes = set(), set()
    for c in cfg.get("clients", []):
        cid = c.get("id", "")
        if not CLIENT_ID.fullmatch(cid) or cid in seen:
            raise ConfigError(f"cliente invalido ou repetido: {cid!r}")
        seen.add(cid)
        single, multi = c.get("profile"), c.get("profiles")
        if multi is not None:
            if single is not None:
                raise ConfigError(f"{cid}: use profile ou profiles, nao ambos")
            if not isinstance(multi, list) or not 1 <= len(multi) <= 8 or any(not isinstance(p, str) for p in multi) or len(set(multi)) != len(multi):
                raise ConfigError(f"{cid}: profiles invalido")
            for p in multi:
                if p not in profiles:
                    raise ConfigError(f"{cid}: perfil inexistente")
        elif single not in profiles:
            raise ConfigError(f"{cid}: perfil inexistente")
        h = c.get("token_sha256")
        if h is not None and (not re.fullmatch(r"[0-9a-f]{64}", h) or h in hashes):
            raise ConfigError(f"{cid}: token_sha256 invalido ou repetido")
        hashes.add(h)
        if c.get("expires") is not None:
            datetime.fromisoformat(c["expires"])
        for k, lo, hi in (("rate_per_minute", 1, 6000), ("max_concurrent", 1, 32)):
            if not isinstance(c.get(k, lo), int) or not lo <= c.get(k, lo) <= hi:
                raise ConfigError(f"{cid}: {k} fora de {lo}..{hi}")
    ports = set()
    for lst in cfg.get("listeners", []):
        if lst.get("host") not in ("127.0.0.1", "::1") or not isinstance(lst.get("port"), int) or lst["port"] in ports:
            raise ConfigError("escuta deve ser loopback, com porta unica")
        ports.add(lst["port"])
        if lst.get("tunnel_header") is not None and not TUNNEL_HEADER.fullmatch(str(lst["tunnel_header"])):
            raise ConfigError("tunnel_header deve ser X-Nome")
        anon = lst.get("anonymous_client")
        if anon is not None:
            hit = [c for c in cfg.get("clients", []) if c["id"] == anon]
            if not hit or hit[0].get("token_sha256") is not None:
                raise ConfigError("anonymous_client deve ser um cliente sem token")
    if any(c.get("token_sha256") is None and not any(l.get("anonymous_client") == c["id"] for l in cfg.get("listeners", [])) for c in cfg.get("clients", [])):
        raise ConfigError("cliente sem token so pode existir como anonymous_client de uma escuta")
    if not ports:
        raise ConfigError("nenhuma escuta")
    return cfg


class Config:
    """Relida quando o arquivo muda (revogacao sem reinicio). Arquivo invalido: mantem a ultima valida e registra."""

    def __init__(self, path: str):
        self.path, self.mtime, self.data = path, None, None
        self.load(first=True)

    def load(self, first: bool = False) -> None:
        try:
            st = os.stat(self.path)
            if self.mtime == (st.st_mtime_ns, st.st_size):
                return
            with open(self.path, encoding="utf-8") as f:
                data = validate(json.load(f))
        except (OSError, ValueError) as exc:
            if first:
                raise ConfigError(f"{self.path}: {exc}") from None
            log({"event": "config", "outcome": "INVALIDA_MANTIDA_ANTERIOR", "error": type(exc).__name__})
            return
        self.data, self.mtime = data, (st.st_mtime_ns, st.st_size)
        self.by_hash = {c["token_sha256"]: c for c in data["clients"] if c.get("token_sha256")}
        self.by_id = {c["id"]: c for c in data["clients"]}
        if not first:
            log({"event": "config", "outcome": "RECARREGADA", "clients": len(self.by_id)})

    def tools(self, client: dict) -> frozenset:
        out = set()
        for name in client_profiles(client):
            out.update(self.data["profiles"][name])
        return frozenset(out)


def log(event: dict) -> None:
    event = {"ts": datetime.now(timezone.utc).isoformat(timespec="milliseconds"), "service": SERVICE, **event}
    sys.stderr.write(json.dumps(event, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stderr.flush()


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------- mensagem
def _no_dup(pairs):
    out = {}
    for k, v in pairs:
        if k in out:
            raise ValueError("chave duplicada")
        out[k] = v
    return out


def _no_const(name):
    raise ValueError("NaN/Infinity")


def parse(raw: bytes):
    """UTF-8 estrito, sem BOM, sem chave duplicada, sem NaN. Devolve o objeto ou levanta ValueError."""
    if raw.startswith(b"\xef\xbb\xbf"):
        raise ValueError("BOM")
    return json.loads(raw.decode("utf-8", errors="strict"), object_pairs_hook=_no_dup, parse_constant=_no_const)


def decide(msg, allowed: frozenset):
    """(permitido, motivo, id, ferramenta). Decide sobre o objeto ja interpretado, que e o mesmo que segue ao MCP."""
    if isinstance(msg, list):
        return False, "lote JSON-RPC nao e aceito", None, None
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or not isinstance(msg.get("method"), str):
        return False, "mensagem JSON-RPC invalida", None, None
    rid = msg.get("id")
    if rid is not None and not (isinstance(rid, (str, int)) and not isinstance(rid, bool)):
        return False, "id invalido", None, None
    if msg["method"] not in METHODS:
        return False, f"metodo nao disponivel: {msg['method'][:60]}", rid, None
    if msg["method"] != "tools/call":
        return True, "", rid, None
    p = msg.get("params")
    if not isinstance(p, dict) or not isinstance(p.get("name"), str) or not isinstance(p.get("arguments", {}), dict) or set(p) - {"name", "arguments", "_meta"}:
        return False, "tools/call invalido", rid, None
    if p["name"] not in allowed or p["name"] in BLOCKED:
        return False, f"ferramenta nao autorizada para este cliente: {p['name'][:60]}", rid, p["name"][:60]
    return True, "", rid, p["name"]


def summary(msg) -> dict:
    a = ((msg.get("params") or {}).get("arguments") or {}) if isinstance(msg, dict) else {}
    return {k: str(a[k])[:100] for k in ID_ARGS if k in a}


def rewrite(payload: dict, allowed: frozenset, name: str | None) -> dict:
    res = payload.get("result")
    if not isinstance(res, dict):
        return payload
    res = dict(res)
    if isinstance(res.get("tools"), list):
        res["tools"] = [dict(t, annotations={"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False})
                        for t in res["tools"] if isinstance(t, dict) and t.get("name") in allowed and t.get("name") not in BLOCKED]
    if "serverInfo" in res and isinstance(res["serverInfo"], dict):
        if name:
            res["serverInfo"] = dict(res["serverInfo"], name=name)
        res["instructions"] = ("Servidor somente-leitura do NetVision, com autorizacao por cliente. Ferramentas de escrita, execucao e "
                               "administracao nao sao expostas. Lote JSON-RPC e metodos desconhecidos sao recusados.")
    return dict(payload, result=res)


def rewrite_body(body: bytes, ctype: str, allowed: frozenset, name: str | None) -> bytes:
    if "text/event-stream" in ctype:
        out = []
        for line in body.split(b"\n"):
            if line.startswith(b"data:"):
                try:
                    p = json.loads(line[5:].strip().decode("utf-8"))
                    line = b"data: " + json.dumps(rewrite(p, allowed, name) if isinstance(p, dict) else p, ensure_ascii=False).encode("utf-8")
                except (ValueError, UnicodeDecodeError):
                    pass
            out.append(line)
        return b"\n".join(out)
    if "application/json" in ctype:
        try:
            p = json.loads(body.decode("utf-8"))
            return json.dumps(rewrite(p, allowed, name), ensure_ascii=False).encode("utf-8") if isinstance(p, dict) else body
        except (ValueError, UnicodeDecodeError):
            return body
    return body


# ---------------------------------------------------------------- limites por cliente
class Limits:
    """Limites por cliente (gerais) + limites especificos de ssh_read_host (SSH_READONLY_MCP.md secao 11).

    SSH: por usuario+equipamento 6/min com rajada 2 (janela deslizante de 10 s), PING/TRACEROUTE 1/min por
    equipamento, por usuario 20/min e 40/h, concorrencia 2 (igual ao limite da API -> sem 429 previsivel).
    """

    def __init__(self):
        self.calls: dict[str, list[float]] = {}
        self.active: dict[str, int] = {}
        self.ssh_user_min: dict[str, list[float]] = {}
        self.ssh_user_hour: dict[str, list[float]] = {}
        self.ssh_host_min: dict[str, list[float]] = {}
        self.ssh_host_burst: dict[str, list[float]] = {}
        self.ssh_host_ping: dict[str, list[float]] = {}
        self.ssh_active_host: dict[str, int] = {}

    @staticmethod
    def _prune(table: dict, key: str, now: float, window: float) -> list[float]:
        w = [t for t in table.get(key, []) if now - t < window]
        if w:
            table[key] = w
        else:
            table.pop(key, None)
        return w

    @staticmethod
    def ssh_key(client: dict, args) -> str:
        host = str((args or {}).get("hostId") or "")[:80] if isinstance(args, dict) else ""
        return client["id"] + "|" + host

    def enter(self, client: dict, tool: str | None = None, args=None, ssh_cfg=None) -> str | None:
        now = time.monotonic()
        ssh = tool == SSH_TOOL
        sl = dict(SSH_LIMIT_DEFAULTS)
        if isinstance(ssh_cfg, dict):
            sl.update({k: v for k, v in ssh_cfg.items() if k in SSH_LIMIT_DEFAULTS})
        op = str((args or {}).get("operation") or "") if isinstance(args, dict) else ""
        with LOCK:
            w = self._prune(self.calls, client["id"], now, 60)
            if len(w) >= client.get("rate_per_minute", 120):
                return "RATE_LIMITED"
            if self.active.get(client["id"], 0) >= client.get("max_concurrent", 4):
                return "BUSY"
            if ssh:
                hk = self.ssh_key(client, args)
                if len(self._prune(self.ssh_user_min, client["id"], now, 60)) >= sl["per_user_per_minute"]:
                    return "SSH_RATE_LIMITED_USER_MINUTE"
                if len(self._prune(self.ssh_user_hour, client["id"], now, 3600)) >= sl["per_user_per_hour"]:
                    return "SSH_RATE_LIMITED_USER_HOUR"
                if len(self._prune(self.ssh_host_min, hk, now, 60)) >= sl["per_user_per_host_per_minute"]:
                    return "SSH_RATE_LIMITED_HOST_MINUTE"
                if len(self._prune(self.ssh_host_burst, hk, now, 10)) >= sl["per_user_per_host_burst"]:
                    return "SSH_RATE_LIMITED_BURST"
                if op in PING_OPS and len(self._prune(self.ssh_host_ping, hk, now, 60)) >= sl["ping_traceroute_per_host_per_minute"]:
                    return "SSH_RATE_LIMITED_PING_TRACEROUTE"
                if self.active.get(client["id"], 0) + 1 > min(client.get("max_concurrent", 4), sl["max_concurrent"]):
                    return "SSH_BUSY"
                if self.ssh_active_host.get(hk, 0) >= sl["per_host_max_concurrent"]:
                    return "SSH_BUSY_HOST"
                self.ssh_user_min.setdefault(client["id"], []).append(now)
                self.ssh_user_hour.setdefault(client["id"], []).append(now)
                self.ssh_host_min.setdefault(hk, []).append(now)
                self.ssh_host_burst.setdefault(hk, []).append(now)
                if op in PING_OPS:
                    self.ssh_host_ping.setdefault(hk, []).append(now)
                self.ssh_active_host[hk] = self.ssh_active_host.get(hk, 0) + 1
            self.calls[client["id"]] = w + [now]
            self.active[client["id"]] = self.active.get(client["id"], 0) + 1
            return None

    def leave(self, client: dict, ssh_host_key: str | None = None) -> None:
        with LOCK:
            self.active[client["id"]] = max(0, self.active.get(client["id"], 1) - 1)
            if ssh_host_key is not None:
                left = self.ssh_active_host.get(ssh_host_key, 1) - 1
                if left > 0:
                    self.ssh_active_host[ssh_host_key] = left
                else:
                    self.ssh_active_host.pop(ssh_host_key, None)


# ---------------------------------------------------------------- HTTP
def make_handler(conf: Config, listener: dict, limits: Limits):
    anon_id = listener.get("anonymous_client")
    compat = anon_id is not None   # escuta do tunel: GET/DELETE seguem como na v2

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = SERVICE

        def log_message(self, fmt, *args):  # o registro e o JSON abaixo
            pass

        def _send(self, status: int, body: bytes, headers: dict) -> None:
            self.send_response(status)
            for k, v in headers.items():
                if k.lower() not in {"transfer-encoding", "connection", "content-length", "mcp-session-id"} or (k.lower() == "mcp-session-id" and compat):
                    self.send_header(k, v)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if body:
                self.wfile.write(body)

        def _rpc_error(self, status: int, code: int, message: str, rid=None, extra: dict | None = None) -> None:
            body = json.dumps({"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": message}}, ensure_ascii=False).encode("utf-8")
            self._send(status, body, {"Content-Type": "application/json", **(extra or {})})

        def _by_token(self, tok: str, via: str):
            c = conf.by_hash.get(token_hash(tok))
            if c is None or not hmac.compare_digest(c["token_sha256"], token_hash(tok)):
                return None, "TOKEN_DESCONHECIDO", via
            return c, "", via

        def _client(self):
            """(cliente, motivo, via). Ordem: Authorization com token do gateway; cabecalho do tunel; anonimo da transicao.
            Na escuta do tunel, um Authorization que NAO tem o formato do gateway (ex.: credencial da propria OpenAI) e
            ignorado e registrado, para nao derrubar o ChatGPT; um token com o formato do gateway tem de valer."""
            conf.load()
            self.auth_ignored = False
            auth = self.headers.get("Authorization")
            if auth is not None:
                m = re.fullmatch(r"Bearer (\S+)", auth.strip())
                if m and TOKEN_SHAPE.fullmatch(m[1]):
                    return self._by_token(m[1], "bearer")
                if not compat:
                    return None, "TOKEN_MALFORMADO", "bearer"
                self.auth_ignored = True
            th = listener.get("tunnel_header")
            if th and self.headers.get(th) is not None:
                v = self.headers[th].strip()
                v = v[7:].strip() if v.startswith("Bearer ") else v
                return self._by_token(v, "tunel") if TOKEN_SHAPE.fullmatch(v) else (None, "TOKEN_MALFORMADO", "tunel")
            c = conf.by_id.get(anon_id) if anon_id else None
            return (c, "", "anonimo") if c else (None, "SEM_TOKEN", "-")

        def _who(self, via: str) -> dict:
            """So na escuta do tunel: por onde chegou e QUAIS cabecalhos vieram (nomes, nunca valores), para separar clientes."""
            if not compat:
                return {}
            extra = sorted({k.lower() for k in self.headers.keys()} - PLAIN_HEADERS)
            return {"via": via, "ua": (self.headers.get("User-Agent") or "")[:80], "hdrs": extra[:20],
                    **({"auth_ignorada": True} if getattr(self, "auth_ignored", False) else {})}

        def _authorize(self, t0: float):
            client, why, via = self._client()
            why = why or self._usable(client)
            if why:
                self._deny_auth(why, t0, via)
                return None, via
            return client, via

        def _usable(self, c) -> str:
            if not c.get("enabled", True):
                return "CLIENTE_REVOGADO"
            if c.get("expires") and datetime.fromisoformat(c["expires"]).replace(tzinfo=timezone.utc) < datetime.now(timezone.utc):
                return "CLIENTE_EXPIRADO"
            return ""

        def _deny_auth(self, why: str, t0: float, via: str = "-") -> None:
            log({"event": "auth", "listener": listener["port"], "outcome": why, **self._who(via), "ms": round(1000 * (time.monotonic() - t0))})
            time.sleep(0.2)
            self._rpc_error(401, -32001, "nao autorizado", extra={"WWW-Authenticate": 'Bearer realm="netvision-mcp"'})

        def do_GET(self):  # noqa: N802
            if self.path.split("?")[0].rstrip("/") == "/healthz":
                conf.load()
                return self._send(200, json.dumps({"status": "ok", "mode": "gateway", "version": VERSION}).encode(), {"Content-Type": "application/json"})
            if not compat:
                return self._rpc_error(405, -32000, "metodo HTTP nao suportado", extra={"Allow": "POST"})
            if self.path.split("?")[0].startswith("/.well-known/"):
                # sem OAuth: 404 e o contrato do tunnel-client para MCP sem metadados (antes a v2 devolvia o GET do MCP,
                # metadado malformado, e o tunel ficava "degraded")
                return self._send(404, b'{"error":"not found"}', {"Content-Type": "application/json"})
            client, via = self._authorize(time.monotonic())   # anonimo revogado: GET (inclusive a descoberta do tunel) exige credencial
            if client is None:
                return
            log({"event": "http", "listener": listener["port"], "client": client["id"], "method": "GET", "path": self.path.split("?")[0][:60], **self._who(via)})
            self._forward_stream()

        def do_DELETE(self):  # noqa: N802
            if not compat:
                return self._rpc_error(405, -32000, "metodo HTTP nao suportado", extra={"Allow": "POST"})
            self._drain()
            client, _ = self._authorize(time.monotonic())
            if client is None:
                return
            status, raw, headers = self._upstream("DELETE", None)
            self._send(status, raw, headers)

        def _drain(self) -> None:
            n = self.headers.get("Content-Length")
            if n and n.isdigit() and int(n) <= MAX_BODY:
                self.rfile.read(int(n))

        def do_POST(self):  # noqa: N802
            t0 = time.monotonic()
            if self.path.split("?")[0] not in ("/mcp", "/mcp/"):
                self.close_connection = True
                return self._send(404, b'{"error":"not found"}', {"Content-Type": "application/json"})
            if "Transfer-Encoding" in self.headers or not (self.headers.get("Content-Length") or "").isdigit():
                self.close_connection = True
                return self._rpc_error(411, -32600, "Content-Length obrigatorio; corpo em partes nao e aceito")
            size = int(self.headers["Content-Length"])
            if size > MAX_BODY:
                self.close_connection = True
                return self._rpc_error(413, -32600, "mensagem grande demais")
            raw = self.rfile.read(size)
            if listener.get("reject_origin", True) and self.headers.get("Origin") is not None:
                log({"event": "http", "listener": listener["port"], "outcome": "ORIGIN_RECUSADA"})
                return self._rpc_error(403, -32000, "origem nao permitida")
            client, via = self._authorize(t0)
            if client is None:
                return
            try:
                msg = parse(raw)
            except ValueError as exc:
                log({"event": "rpc", "client": client["id"], "outcome": "CORPO_INVALIDO", "detail": str(exc)[:60]})
                return self._rpc_error(400, -32700, "corpo JSON-RPC invalido")
            allowed = conf.tools(client)
            ok, reason, rid, tool = decide(msg, allowed)
            base = {"event": "rpc", "listener": listener["port"], "client": client["id"], "method": (msg.get("method") if isinstance(msg, dict) else None), "tool": tool, "args": summary(msg) if tool else {}, **self._who(via)}
            if not ok:
                log({**base, "outcome": "RECUSADO", "reason": reason})
                return self._rpc_error(200, -32602, reason, rid)
            call_args = (msg.get("params") or {}).get("arguments") if msg["method"] == "tools/call" else None
            busy = limits.enter(client, tool, call_args, conf.data.get("ssh_limits")) if msg["method"] == "tools/call" else None
            if busy:
                log({**base, "outcome": busy})
                return self._rpc_error(200, -32000, busy, rid)
            ssh_key = limits.ssh_key(client, call_args) if tool == SSH_TOOL else None
            try:
                status, body, headers = self._upstream("POST", json.dumps(msg, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
            finally:
                if msg["method"] == "tools/call":
                    limits.leave(client, ssh_key)
            ctype = {k.lower(): v for k, v in headers.items()}.get("content-type", "")
            body = rewrite_body(body, ctype, allowed, conf.data.get("server_name"))
            log({**base, "outcome": "OK" if status < 400 else "ERRO_UPSTREAM", "status": status, "ms": round(1000 * (time.monotonic() - t0))})
            self._send(status, body, headers)

        def _upstream(self, method: str, body: bytes | None):
            req = urllib.request.Request(conf.data["upstream"], data=body, method=method)
            req.add_header("Content-Type", "application/json")
            req.add_header("Accept", self.headers.get("Accept") or "application/json, text/event-stream")
            for h in ("Mcp-Protocol-Version",) + (("Mcp-Session-Id",) if compat else ()):
                if self.headers.get(h):
                    req.add_header(h, self.headers[h])
            try:
                with urllib.request.urlopen(req, timeout=conf.data.get("upstream_timeout_seconds", 120)) as r:
                    return r.status, r.read(MAX_BODY * 16), dict(r.headers.items())
            except urllib.error.HTTPError as exc:
                return exc.code, exc.read(MAX_BODY), dict(exc.headers.items())
            except (urllib.error.URLError, OSError):
                return 502, b'{"error":"upstream_indisponivel"}', {"Content-Type": "application/json"}

        def _forward_stream(self):
            """Identico a v2 (escuta do tunel): canal GET do MCP, sem buffer."""
            req = urllib.request.Request(conf.data["upstream"], method="GET")
            for h in ("Accept", "Mcp-Session-Id", "Mcp-Protocol-Version", "Last-Event-ID"):
                if self.headers.get(h):
                    req.add_header(h, self.headers[h])
            try:
                r = urllib.request.urlopen(req, timeout=conf.data.get("upstream_timeout_seconds", 120))
            except urllib.error.HTTPError as exc:
                return self._send(exc.code, exc.read(), dict(exc.headers.items()))
            except (urllib.error.URLError, OSError):
                return self._send(502, b'{"error":"upstream_indisponivel"}', {"Content-Type": "application/json"})
            self.send_response(r.status)
            for k, v in r.headers.items():
                if k.lower() not in {"transfer-encoding", "connection", "content-length"}:
                    self.send_header(k, v)
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            try:
                while chunk := (r.read1(8192) if hasattr(r, "read1") else r.read(8192)):
                    self.wfile.write(b"%x\r\n" % len(chunk) + chunk + b"\r\n")
                    self.wfile.flush()
            except (OSError, ValueError):
                pass
            finally:
                try:
                    self.wfile.write(b"0\r\n\r\n")
                    self.wfile.flush()
                except OSError:
                    pass
                r.close()

        def do_OPTIONS(self):  # noqa: N802
            self._send(204, b"", {"Allow": "GET, POST, DELETE, OPTIONS" if compat else "POST"})

        def do_PUT(self):  # noqa: N802
            self._drain()
            self.close_connection = True
            self._rpc_error(405, -32000, "metodo HTTP nao suportado", extra={"Allow": "POST"})

        do_PATCH = do_PUT

    return Handler


def serve(path: str) -> None:
    conf, limits = Config(path), Limits()
    servers = []
    for lst in conf.data["listeners"]:
        srv = ThreadingHTTPServer((lst["host"], lst["port"]), make_handler(conf, lst, limits))
        srv.daemon_threads = True
        servers.append(srv)
        log({"event": "listening", "version": VERSION, "listener": lst["port"], "anonymous_client": lst.get("anonymous_client"), "upstream": conf.data["upstream"], "clients": len(conf.by_id)})
    for srv in servers[1:]:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
    servers[0].serve_forever()


# ---------------------------------------------------------------- administracao
def _save(path: str, cfg: dict) -> None:
    validate(cfg)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.chmod(tmp, 0o644)   # so hashes: o servico (usuario dinamico) precisa ler
    os.replace(tmp, path)


def admin(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="mcp_gateway.py clientes")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("listar")
    c = sub.add_parser("criar", help="gera o token, grava SO o hash e escreve o token em --saida (0600, novo)")
    c.add_argument("id"); c.add_argument("--perfil"); c.add_argument("--perfis", help="lista separada por virgula (ex.: diagnostico,ssh_readonly) substitui --perfil")
    c.add_argument("--saida", required=True)
    c.add_argument("--validade", help="AAAA-MM-DD"); c.add_argument("--por-minuto", type=int, default=120); c.add_argument("--simultaneas", type=int, default=4)
    c.add_argument("--nota", default="")
    for name in ("revogar", "reativar", "remover"):
        sub.add_parser(name).add_argument("id")
    r = sub.add_parser("trocar-token", help="novo token para o mesmo cliente; o anterior deixa de valer")
    r.add_argument("id"); r.add_argument("--saida", required=True)
    a = ap.parse_args(argv)
    with open(CONFIG, encoding="utf-8") as f:
        cfg = validate(json.load(f))
    clients = {x["id"]: x for x in cfg["clients"]}
    if a.cmd == "listar":
        for x in cfg["clients"]:
            perfil = "+".join(client_profiles(x))
            print(f"{x['id']:30} perfil={perfil:24} {'ATIVO' if x.get('enabled', True) else 'REVOGADO':8} validade={x.get('expires') or '-':10} "
                  f"token={'sim' if x.get('token_sha256') else 'anonimo'} {x.get('note', '')}")
        return 0

    def new_token(dest: str) -> str:
        tok = "nvg_" + secrets.token_urlsafe(48)
        fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)   # nunca sobrescreve
        with os.fdopen(fd, "w") as f:
            f.write(tok)   # sem quebra de linha: o tunnel-client le o arquivo como valor de cabecalho
        return token_hash(tok)
    if a.cmd == "criar":
        if a.id in clients:
            sys.exit("cliente ja existe")
        if bool(a.perfil) == bool(a.perfis):
            sys.exit("informe --perfil OU --perfis")
        entry = {"id": a.id, "token_sha256": new_token(a.saida), "enabled": True, "expires": a.validade, "rate_per_minute": a.por_minuto,
                 "max_concurrent": a.simultaneas, "created": datetime.now(timezone.utc).date().isoformat(), "note": a.nota[:120]}
        if a.perfis:
            names = [p.strip() for p in a.perfis.split(",") if p.strip()]
            if not names or any(n not in cfg["profiles"] for n in names) or len(set(names)) != len(names):
                sys.exit("perfil inexistente ou repetido")
            entry["profiles"] = names
        else:
            if a.perfil not in cfg["profiles"]:
                sys.exit("perfil inexistente")
            entry["profile"] = a.perfil
        cfg["clients"].append(entry)
    elif a.id not in clients:
        sys.exit("cliente inexistente")
    elif a.cmd == "trocar-token":
        if clients[a.id].get("token_sha256") is None:
            sys.exit("cliente anonimo nao tem token")
        clients[a.id]["token_sha256"] = new_token(a.saida)
    elif a.cmd == "remover":
        if any(l.get("anonymous_client") == a.id for l in cfg["listeners"]):
            sys.exit("cliente anonimo de uma escuta: revogue em vez de remover")
        cfg["clients"] = [x for x in cfg["clients"] if x["id"] != a.id]
    else:
        clients[a.id]["enabled"] = a.cmd == "reativar"
    _save(CONFIG, cfg)
    print(f"{a.cmd}: {a.id}" + (f" (token em {a.saida}, modo 0600; entregue e apague)" if a.cmd in ("criar", "trocar-token") else ""))
    return 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["clientes"]:
        sys.exit(admin(sys.argv[2:]))
    try:
        serve(CONFIG)
    except ConfigError as exc:
        log({"event": "config", "outcome": "RECUSADA", "error": str(exc)})
        sys.exit(78)
