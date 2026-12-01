"""Monta o staging a partir das compilacoes, gera release.env.sh/SHA256SUMS.txt e a prova de paridade com a producao.

Uso: python -I montar-staging.py <sha>. Somente arquivos locais.
"""
import hashlib
import json
import shutil
import sys
import tarfile
from pathlib import Path

H = Path(__file__).resolve().parent
SHA = sys.argv[1]
PREV_API_SHA = 'f81158b2a2e0069eda9b626fae9ffd6201ebccfe'
PREV_WEB_SHA = 'fb855a46993f20ac25ad8d321fbfbb95c05657e6'
ART = Path('C:/projetos/artifacts/implantar-integracao')
MAC_SHA = '2905f191a8858c6a2f953cd662f4e19f7eee2766'
MAC = Path('D:/netvision-noite/mac-p03-30-11/pacote/staging')
MIGRATION = '20261201120000_juniper_ddos_mitigation_monitor'
P03 = Path('D:/netvision-noite/seguranca-p0/pacote-min/staging')
PREV_API_MAN = P03 / 'artifact-manifest.json'
PREV_API_PKG = P03 / f'netvision-single-pilot-api-{PREV_API_SHA}.tar.gz'
PREV_WEB_PKG = ART / f'seguranca-28-11/pacote/staging-web/netvision-web-vsi-readonly-{PREV_WEB_SHA}.tar.gz'


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


st = H / 'staging'
shutil.rmtree(st, ignore_errors=True)
st.mkdir()
env = {'JN_SHA': SHA, 'JN_SHORT': SHA[:7], 'JN_A_API_SHA': PREV_API_SHA, 'JN_A_WEB_SHA': PREV_WEB_SHA, 'JN_B_SHA': MAC_SHA}
manifests = {}
for what, prefix in (('api', 'netvision-single-pilot-api-'), ('web', 'netvision-web-vsi-readonly-')):
    out = H / f'build/{what}-{SHA[:7]}-run1/out'
    pkg = out / f'{prefix}{SHA}.tar.gz'
    shutil.copyfile(pkg, st / pkg.name)
    man = f'artifact-manifest-juniper-{what}.json'
    shutil.copyfile(out / 'artifact-manifest.json', st / man)
    manifests[what] = json.loads((st / man).read_text(encoding='utf-8'))
    assert manifests[what].get('sourceSha', manifests[what].get('sha')) == SHA, what
    env[f'JN_{what.upper()}_PKG'] = pkg.name
    env[f'JN_{what.upper()}_PKG_SHA256'] = sha(pkg)
    env[f'JN_{what.upper()}_MANIFEST'] = man

prev_api = json.loads(PREV_API_MAN.read_text(encoding='utf-8'))
assert prev_api['sourceSha'] == PREV_API_SHA
pf = {f['path']: f['sha256'] for f in prev_api['files']}
# os pacotes de producao usados na comparacao e no ensaio precisam ser os registrados na publicacao
for pkg, reg in ((PREV_API_PKG, P03 / 'SHA256SUMS.txt'), (PREV_WEB_PKG, ART / 'seguranca-28-11/pacote/staging-web/SHA256SUMS.txt')):
    recorded = dict(reversed(line.split(maxsplit=1)) for line in reg.read_text(encoding='utf-8').splitlines() if line.strip())
    got = sha(pkg)
    assert any(v == got and k.strip().lstrip('*').endswith(pkg.name) for k, v in recorded.items()), pkg.name
    print('pacote de producao confere com o registro:', pkg.name, got)
env['JN_A_SERVER_SHA256'] = pf['apps/api/dist/server.cjs']
mac_man = json.loads((MAC / 'artifact-manifest-macp03-api.json').read_text(encoding='utf-8'))
assert mac_man['sourceSha'] == MAC_SHA
env['JN_B_SERVER_SHA256'] = {f['path']: f['sha256'] for f in mac_man['files']}['apps/api/dist/server.cjs']
env['JN_MIGRATION'] = MIGRATION
env['JN_MIGRATION_SHA256'] = {f['path']: f['sha256'] for f in manifests['api']['files']}[f'apps/api/prisma/migrations/{MIGRATION}/migration.sql']
env['JN_SCRIPT_SHA256'] = '84b35f1bcbce9338a8ac23e1bf96d643221ae081ae5fa680304a9a5c8cd4100b'
env['JN_API_MARKERS'] = 'JUNIPER_DDOS_MITIGATION COLLECTION_RESTORED juniper-ddos-notification'
env['JN_WEB_MARKER'] = 'juniper-liberar-controls'
lines = ['# gerado por montar-staging.py: NAO editar. 1 migration aditiva; nenhum perfil e alterado; sem credencial.']
lines += [f"{k}='{v}'" for k, v in env.items()]
(st / 'release.env.sh').write_bytes(('\n'.join(lines) + '\n').encode())
lib = ART / 'release-mac/staging/scripts/lib-ops.sh'
for src in (H / 'scripts/91-juniper-ddos-release.sh', lib):
    (st / src.name).write_bytes(src.read_bytes().replace(b'\r\n', b'\n'))
sums = ''.join(f'{sha(p)}  {p.name}\n' for p in sorted(st.iterdir()))
(st / 'SHA256SUMS.txt').write_bytes(sums.encode())
print(sums)

# ---- paridade com a producao
nf = {f['path']: f['sha256'] for f in manifests['api']['files']}
diff = sorted(p for p in set(pf) | set(nf) if pf.get(p) != nf.get(p))
print('API: arquivos', len(pf), '->', len(nf), '| diferentes:', len(diff))
for p in diff:
    print('   ', p)


def tar_map(path):
    out = {}
    with tarfile.open(path) as t:
        for m in t:
            if m.isfile():
                out[m.name[2:] if m.name.startswith('./') else m.name] = t.extractfile(m).read()
    return out


old_api = tar_map(PREV_API_PKG)
new_api = tar_map(st / env['JN_API_PKG'])


def sources(files):
    m = json.loads(files['apps/api/dist/server.cjs.map'])
    return {s: c for s, c in zip(m['sources'], m['sourcesContent'])}


a, b = sources(old_api), sources(new_api)
changed = sorted(s for s in set(a) | set(b) if a.get(s) != b.get(s))
print('API: fontes compiladas no server.cjs que mudaram:', len(changed))
for s in changed:
    print('   ', s)
ow, nw = tar_map(PREV_WEB_PKG), tar_map(st / env['JN_WEB_PKG'])
nm = lambda d: {k: hashlib.sha256(v).hexdigest() for k, v in d.items() if '/node_modules/' in '/' + k}
x, y = nm(ow), nm(nw)
print('Web: node_modules', len(x), '->', len(y), '| diferentes:', sum(1 for k in set(x) | set(y) if x.get(k) != y.get(k)))


def routes(d):
    k = next(k for k in d if k.endswith('.next/server/app-paths-manifest.json'))
    return set(json.loads(d[k]))


print('Web: rotas', len(routes(ow)), '->', len(routes(nw)), '| iguais:', routes(ow) == routes(nw))
marker = env['JN_WEB_MARKER'].encode()
js = lambda d: sum(1 for k, v in d.items() if k.endswith('.js') and marker in v)
print('Web: arquivos .js com o marcador: antes', js(ow), 'depois', js(nw))
for m in env['JN_API_MARKERS'].split():
    print(f"API: marcador {m}: antes {m.encode() in old_api['apps/api/dist/server.cjs']} depois {m.encode() in new_api['apps/api/dist/server.cjs']}")
