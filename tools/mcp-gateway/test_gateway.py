import copy, importlib.util, json, sys

spec = importlib.util.spec_from_file_location("gw", sys.argv[1])
gw = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gw)

# 1) validacao de config: original ainda valida; multi-perfil e ssh_limits validam; erros recusados
orig = json.load(open(sys.argv[2]))
gw.validate(copy.deepcopy(orig))
print("validate_original=OK")
cfg = copy.deepcopy(orig)
cfg["profiles"]["ssh_readonly"] = ["ssh_read_host", "list_hosts", "get_host"]
cfg["ssh_limits"] = dict(gw.SSH_LIMIT_DEFAULTS)
for c in cfg["clients"]:
    if c["id"] == "hermes-implantar":
        c.pop("profile", None)
        c["profiles"] = ["diagnostico", "ssh_readonly"]
gw.validate(cfg)
print("validate_multi=OK")
bad = copy.deepcopy(cfg); bad["profiles"]["leitura"].append("repo_status")
try:
    gw.validate(bad); print("FAIL blocked-not-rejected"); sys.exit(1)
except gw.ConfigError: print("blocked_profile_rejected=OK")
bad = copy.deepcopy(cfg); bad["clients"][1]["profiles"] = ["diagnostico", "nao_existe"]
try:
    gw.validate(bad); print("FAIL bad-profile"); sys.exit(1)
except gw.ConfigError: print("bad_profile_rejected=OK")
bad = copy.deepcopy(cfg); bad["ssh_limits"]["max_concurrent"] = 0
try:
    gw.validate(bad); print("FAIL bad-ssh-limit"); sys.exit(1)
except gw.ConfigError: print("bad_ssh_limit_rejected=OK")
bad = copy.deepcopy(cfg); bad["clients"][2]["profile"] = "diagnostico"
try:
    gw.validate(bad); print("FAIL both-profile-keys"); sys.exit(1)
except gw.ConfigError: print("both_profile_keys_rejected=OK")
print("client_profiles", gw.client_profiles({"profile": "leitura"}), gw.client_profiles({"profiles": ["diagnostico", "ssh_readonly"]}))

# 2) Limits com relogio falso
clock = [1000.0]
gw.time.monotonic = lambda: clock[0]
lim = gw.Limits()
client = {"id": "c1", "rate_per_minute": 120, "max_concurrent": 4}
args = {"hostId": "h1", "operation": "VERSION"}
ssh_cfg = dict(gw.SSH_LIMIT_DEFAULTS)

# burst 2 no mesmo host; terceira em <10s recusada
r1 = lim.enter(client, "ssh_read_host", args, ssh_cfg); lim.leave(client, lim.ssh_key(client, args))
r2 = lim.enter(client, "ssh_read_host", args, ssh_cfg); lim.leave(client, lim.ssh_key(client, args))
r3 = lim.enter(client, "ssh_read_host", args, ssh_cfg)
assert r1 is None and r2 is None and r3 == "SSH_RATE_LIMITED_BURST", (r1, r2, r3)
print("burst=OK")
# outro host permitido
args_h2 = {"hostId": "h2", "operation": "VERSION"}
r = lim.enter(client, "ssh_read_host", args_h2, ssh_cfg); assert r is None; lim.leave(client, lim.ssh_key(client, args_h2))
print("per_host_isolation=OK")
# PING 1/min por host (em h3)
clock[0] += 20
ping = {"hostId": "h3", "operation": "PING"}
r = lim.enter(client, "ssh_read_host", ping, ssh_cfg); assert r is None; lim.leave(client, lim.ssh_key(client, ping))
clock[0] += 10  # passou burst
r = lim.enter(client, "ssh_read_host", ping, ssh_cfg); assert r == "SSH_RATE_LIMITED_PING_TRACEROUTE", r
print("ping_limit=OK")
# concorrencia SSH 2: 2 em voo ok, 3a SSH_BUSY (mesmo cliente, hosts diferentes)
clock[0] += 60
c2 = {"id": "c2", "rate_per_minute": 120, "max_concurrent": 4}
a = {"hostId": "x1", "operation": "VERSION"}; b = {"hostId": "x2", "operation": "VERSION"}; c = {"hostId": "x3", "operation": "VERSION"}
assert lim.enter(c2, "ssh_read_host", a, ssh_cfg) is None
assert lim.enter(c2, "ssh_read_host", b, ssh_cfg) is None
assert lim.enter(c2, "ssh_read_host", c, ssh_cfg) == "SSH_BUSY"
lim.leave(c2, lim.ssh_key(c2, a)); lim.leave(c2, lim.ssh_key(c2, b))
assert lim.enter(c2, "ssh_read_host", c, ssh_cfg) is None
lim.leave(c2, lim.ssh_key(c2, c))
print("ssh_concurrency=OK")
# nao-SSH nao consome limites SSH
r = lim.enter(client, "list_hosts", {}, ssh_cfg); assert r is None; lim.leave(client, None)
print("non_ssh_unaffected=OK")
# por usuario 20/min: cliente novo c3, hosts variados (2 chamadas por host, hosts diferentes)
clock[0] += 100
c3 = {"id": "c3", "rate_per_minute": 120, "max_concurrent": 4}
ok = 0
for i in range(10):
    for _ in range(2):
        a = {"hostId": f"y{i}", "operation": "VERSION"}
        assert lim.enter(c3, "ssh_read_host", a, ssh_cfg) is None
        lim.leave(c3, lim.ssh_key(c3, a)); ok += 1
a21 = {"hostId": "y10", "operation": "VERSION"}
r = lim.enter(c3, "ssh_read_host", a21, ssh_cfg)
assert ok == 20 and r == "SSH_RATE_LIMITED_USER_MINUTE", (ok, r)
print("user_minute_20=OK")
# por usuario 40/h: avanca 60s a cada 20 (minuto ok) -> 41a em <1h recusada
clock[0] += 60
ok = 0
for block in range(1):
    for i in range(10):
        for _ in range(2):
            a = {"hostId": f"z{block}-{i}", "operation": "VERSION"}
            assert lim.enter(c3, "ssh_read_host", a, ssh_cfg) is None
            lim.leave(c3, lim.ssh_key(c3, a)); ok += 1
clock[0] += 60
r = lim.enter(c3, "ssh_read_host", {"hostId": "w90", "operation": "VERSION"}, ssh_cfg)
assert ok == 20 and r == "SSH_RATE_LIMITED_USER_HOUR", (ok, r)
print("user_hour_40=OK")
# limite geral do cliente continua valendo
c4 = {"id": "c4", "rate_per_minute": 2, "max_concurrent": 4}
assert lim.enter(c4, "list_hosts", {}, ssh_cfg) is None; lim.leave(c4, None)
assert lim.enter(c4, "list_hosts", {}, ssh_cfg) is None; lim.leave(c4, None)
assert lim.enter(c4, "list_hosts", {}, ssh_cfg) == "RATE_LIMITED"
print("general_limit=OK")
print("ALL_GATEWAY_UNIT_TESTS_OK")
