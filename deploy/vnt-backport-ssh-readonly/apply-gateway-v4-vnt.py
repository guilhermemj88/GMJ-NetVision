#!/usr/bin/env python3
"""Prepara/aplica a configuracao do gateway MCP da VNT para o gateway v4.

PREPARADO PARA PUBLICACAO CONTROLADA. Sem `--apply` apenas valida e mostra o
resumo (nao escreve nada). Com `--apply`, grava backup 0600 ao lado do arquivo
e substitui a configuracao de forma atomica.

O que muda em relacao ao gateway v3 da VNT:
  - adiciona o perfil `ssh_readonly` = [ssh_read_host, list_hosts, get_host]
    (mesmo perfil operacional usado na IMPLANTAR);
  - adiciona `ssh_limits` com os limites homologados (secao 11 de
    SSH_READONLY_MCP.md);
  - converte o cliente `hermes` de `profile: diagnostico` para
    `profiles: [diagnostico, ssh_readonly]` (33 -> 34 ferramentas);
  - preserva integralmente token_sha256, listeners, demais clientes e perfis.
"""
from __future__ import annotations

import argparse
import copy
import importlib.util
import json
import os
import shutil
import sys
import tempfile
from datetime import datetime, timezone

SSH_PROFILE = "ssh_readonly"
SSH_PROFILE_TOOLS = ["ssh_read_host", "list_hosts", "get_host"]
HERMES_CLIENT = "hermes"
SSH_LIMITS = {
    "per_user_per_host_per_minute": 6,
    "per_user_per_host_burst": 2,
    "per_user_per_minute": 20,
    "per_user_per_hour": 40,
    "max_concurrent": 2,
    "per_host_max_concurrent": 2,
    "ping_traceroute_per_host_per_minute": 1,
}


def load_gateway(path: str):
    spec = importlib.util.spec_from_file_location("mcp_gateway_v4", path)
    if spec is None or spec.loader is None:
        raise SystemExit(f"nao foi possivel carregar {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def client_tools(gw, data: dict, client_id: str) -> list[str]:
    by_id = {c["id"]: c for c in data.get("clients", [])}
    client = by_id.get(client_id)
    if client is None:
        raise SystemExit(f"cliente {client_id!r} ausente")
    out: set[str] = set()
    for profile in gw.client_profiles(client):
        out.update(data["profiles"][profile])
    return sorted(out)


def build_new_config(cfg: dict, gw) -> tuple[dict, dict]:
    new = copy.deepcopy(cfg)
    profiles = new.setdefault("profiles", {})
    if not isinstance(profiles, dict):
        raise SystemExit("profiles invalido")
    current = profiles.get(SSH_PROFILE)
    if current is not None and current != SSH_PROFILE_TOOLS:
        raise SystemExit(
            f"perfil {SSH_PROFILE!r} ja existe com conteudo diferente; revisar manualmente"
        )
    profiles[SSH_PROFILE] = list(SSH_PROFILE_TOOLS)

    limits = new.get("ssh_limits")
    if limits is None:
        new["ssh_limits"] = dict(SSH_LIMITS)
    elif not isinstance(limits, dict):
        raise SystemExit("ssh_limits invalido")

    hermes = next((c for c in new.get("clients", []) if c.get("id") == HERMES_CLIENT), None)
    if hermes is None:
        raise SystemExit(f"cliente {HERMES_CLIENT!r} ausente na configuracao")
    if "profile" in hermes:
        base = [hermes.pop("profile")]
    else:
        base = list(hermes.get("profiles") or [])
    if not base:
        raise SystemExit(f"cliente {HERMES_CLIENT!r} sem perfil")
    if SSH_PROFILE not in base:
        base.append(SSH_PROFILE)
    hermes["profiles"] = base

    data = gw.validate(new)

    before = cfg
    summary = {
        "profile_added": SSH_PROFILE not in before.get("profiles", {}),
        "ssh_limits_added": "ssh_limits" not in before,
        "hermes_profiles": gw.client_profiles(hermes),
    }
    for client_id in ("hermes", "openai-tunel"):
        if any(c.get("id") == client_id for c in data.get("clients", [])):
            summary[f"{client_id}_tools"] = len(client_tools(gw, data, client_id))
            summary[f"{client_id}_has_ssh"] = "ssh_read_host" in client_tools(gw, data, client_id)
    hermes_tools = client_tools(gw, data, "hermes")
    if "ssh_read_host" not in hermes_tools:
        raise SystemExit("ssh_read_host nao ficou autorizado ao cliente hermes")
    if len(hermes_tools) != 34:
        raise SystemExit(f"hermes deveria ter 34 ferramentas, tem {len(hermes_tools)}")
    if any(c.get("id") == "openai-tunel" for c in data.get("clients", [])):
        if "ssh_read_host" in client_tools(gw, data, "openai-tunel"):
            raise SystemExit("openai-tunel nao deve receber ssh_read_host")
    return data, summary


def write_atomic(path: str, cfg: dict) -> str:
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    backup = f"{path}.bak-{ts}"
    counter = 1
    while os.path.exists(backup):
        backup = f"{path}.bak-{ts}-{counter}"
        counter += 1
    shutil.copy2(path, backup)
    os.chmod(backup, 0o600)
    directory = os.path.dirname(path) or "."
    fd, tmp = tempfile.mkstemp(prefix=".gateway.", suffix=".json", dir=directory)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(cfg, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    return backup


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", default="/etc/netvision/mcp-gateway/gateway.json")
    parser.add_argument("--gateway", default="/opt/netvision-mcp-readonly/mcp_gateway.py")
    parser.add_argument("--apply", action="store_true", help="grava a configuracao (com backup)")
    args = parser.parse_args()

    gw = load_gateway(args.gateway)
    version = getattr(gw, "VERSION", "?")
    if str(version) != "4":
        raise SystemExit(f"gateway v4 obrigatorio; arquivo carregado informa versao {version}")
    with open(args.config, encoding="utf-8") as handle:
        cfg = json.load(handle)
    new, summary = build_new_config(cfg, gw)
    print("gateway_version=4")
    for key, value in summary.items():
        print(f"{key}={value}")
    if not args.apply:
        print("modo=dry-run (nada escrito; use --apply para publicar)")
        return 0
    if new == cfg:
        print("modo=no-op (config ja esta no formato v4)")
        return 0
    backup = write_atomic(args.config, new)
    print(f"backup={backup}")
    print(f"aplicado={args.config}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
