"""Revalida PATCH-ALARMES-IMPLANTAR.diff contra a base REAL do release e0f19d19."""
import hashlib
import shutil
import subprocess
from pathlib import Path

W = Path("C:/projetos/GMJ-NetVision-release")
BASE = W / ".release-baseline"
TREE = BASE / "tree"
PATCH = W / "tools/mcp-netvision/PATCH-ALARMES-IMPLANTAR.diff"
MAIN = Path("C:/projetos/GMJ-NetVision")

# (path, origem do baseline, hash SHA-256 esperado em producao)
FILES = [
    ("apps/api/src/alarm-routes.ts", "apps__api__src__alarm-routes.ts",
     "2d45ce5eda89c4602bb03d8f11791e854d35fb32a7d32db4a1c5e87cfc0c9edd"),
    ("apps/api/src/infrastructure/alarms/prisma-alarm-repository.ts",
     "apps__api__src__infrastructure__alarms__prisma-alarm-repository.ts",
     "4734be65b182f31ba7e116300994363401e144026bf01ad21b2d9ae72245c3be"),
    ("apps/api/src/infrastructure/alarms/demo-alarm-repository.ts",
     "apps__api__src__infrastructure__alarms__demo-alarm-repository.ts",
     "813a4a63c32a260cff184f2939e44e111f09af803f0b1313c5abd2181bb431c7"),
    ("packages/shared/src/types.ts", "packages__shared__src__types.ts",
     "957ec52a4d4256dc6d8577c91b5f14333f9e5e07405d398e5555e0d1b981ba0c"),
    ("tools/mcp-netvision/engineering/engineering-tools.js", "tools__engineering-tools.js",
     "32b038fc49f3053a9a4c170ef962cec4890108fec8cd083cc366b03343ca195f"),
]
# type-only: o bundler apaga o arquivo, entao ele nao existe no sourcemap.
TYPE_ONLY = ("apps/api/src/infrastructure/alarms/alarm-repository.ts",
             "prodsrv/auto-all-fc790ad")

falhas = []


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


print("=== 1. hashes da origem (fail-closed) ===")
if TREE.exists():
    shutil.rmtree(TREE)
TREE.mkdir(parents=True)

for path, src, esperado in FILES:
    data = (BASE / src).read_bytes()
    got = sha(data)
    ok = got == esperado
    print(f"{'OK  ' if ok else 'FALHA'}  {path}\n        {got}")
    if not ok:
        falhas.append(f"hash de origem divergente: {path} ({got} != {esperado})")
    dest = TREE / path
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)

path, ref = TYPE_ONLY
data = subprocess.run(["git", "show", f"{ref}:{path}"], cwd=MAIN, capture_output=True).stdout
dest = TREE / path
dest.parent.mkdir(parents=True, exist_ok=True)
dest.write_bytes(data)
print(f"INFO  {path}\n        type-only (ausente do sourcemap); baseline {ref} sha256={sha(data)}")

print("\n=== 2. git apply --check ===")
subprocess.run(["git", "init", "-q"], cwd=TREE, check=True)

# O working tree no Windows e CRLF; o blob do git e LF. Aplicar CRLF em Linux
# falha, entao a validacao usa o conteudo normalizado (mesmo do blob).
raw_patch = PATCH.read_bytes()
normalized = raw_patch.replace(b"\r\n", b"\n")
crlf_count = raw_patch.count(b"\r\n")
print(f"patch: {len(raw_patch)} bytes, {crlf_count} CRLF -> normalizado para LF")
if normalized != raw_patch:
    PATCH_LF = BASE / "PATCH-ALARMES-IMPLANTAR.lf.diff"
    PATCH_LF.write_bytes(normalized)
    print(f"copia LF para transferencia: {PATCH_LF}")
else:
    PATCH_LF = PATCH

if crlf_count:
    print("ATENCAO: o arquivo do working tree tem CRLF; no servidor use a copia LF")
chk = subprocess.run(["git", "apply", "--check", "-p1", str(PATCH_LF)], cwd=TREE,
                     capture_output=True, text=True)
print("resultado:", "OK" if chk.returncode == 0 else "FALHOU")
if chk.returncode != 0:
    print(chk.stderr[:1500])
    raise SystemExit(1)

print("\n=== 3. aplicando e comparando com a branch ===")
subprocess.run(["git", "apply", "-p1", str(PATCH_LF)], cwd=TREE, check=True)
for path, *_ in FILES + [(TYPE_ONLY[0],)]:
    a = (TREE / path).read_bytes().replace(b"\r\n", b"\n")
    b = (W / path).read_bytes().replace(b"\r\n", b"\n")
    ok = sha(a) == sha(b)
    print(f"{'IDENTICO ' if ok else 'DIFERENTE'}  {path}")
    if not ok:
        falhas.append(f"patch nao reproduz: {path}")

print("\n=== 4. contratos DDoS preservados? ===")
types_final = (TREE / "packages/shared/src/types.ts").read_text(encoding="utf-8")
obrigatorios = ["JUNIPER_DDOS_MITIGATION", "SNMP_JUNIPER", "JuniperDdosAlarmMetadata",
                "'30d'", "'90d'", "'180d'", "'365d'", "LONG_HISTORY_PERIODS"]
for simbolo in obrigatorios:
    ok = simbolo in types_final
    print(f"{'OK  ' if ok else 'FALHA'}  {simbolo}")
    if not ok:
        falhas.append(f"contrato removido: {simbolo}")

print("\n=== 5. escopo da API ===")
for path, *_ in FILES + [(TYPE_ONLY[0],)]:
    escopo_ok = path.startswith(("apps/api/src/alarm", "apps/api/src/infrastructure/alarms/",
                                 "packages/shared/src/types.ts", "tools/mcp-netvision/"))
    print(f"{'OK  ' if escopo_ok else 'FORA '}  {path}")
    if not escopo_ok:
        falhas.append(f"arquivo fora do escopo de alarmes: {path}")

print()
if falhas:
    print("NO-GO:")
    for f in falhas:
        print(" -", f)
    raise SystemExit(1)
print("TUDO VERDE: patch aplicavel, reproduz a branch, contratos DDoS intactos, escopo so de alarmes")
