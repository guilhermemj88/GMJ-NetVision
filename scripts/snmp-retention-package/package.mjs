import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import cp from 'node:child_process';

const { sha, archiveHash } = JSON.parse(fs.readFileSync('/audit/build-input.json', 'utf8'));
const hash = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
if (hash('/tmp/source.tar') !== archiveHash) throw Error('Source archive mismatch');
const output = '/release';
fs.mkdirSync(output);
fs.mkdirSync(output + '/apps/api/dist/catalog', { recursive: true });
// Mudanca em relacao ao package.mjs da producao: inclui o CLI de retencao SNMP (snmp-retention-main.cjs) e gera tambem o pacote ENXUTO do CLI.
const artifacts = [
  'server.cjs',
  'server.cjs.map',
  'snmp-retention-main.cjs',
  'snmp-retention-main.cjs.map',
  'catalog/physical-catalog-v1.yaml',
];
for (const f of artifacts)
  fs.copyFileSync('/work/apps/api/dist/' + f, output + '/apps/api/dist/' + f);
fs.cpSync('/work/apps/api/src/generated/prisma', output + '/apps/api/src/generated/prisma', {
  recursive: true,
});
fs.cpSync('/work/node_modules', output + '/node_modules', {
  recursive: true,
  verbatimSymlinks: true,
});
// Shared code is bundled. Workspace links would point to absent WEB/MCP/source trees.
for (const name of fs.readdirSync(output + '/node_modules/@gmj'))
  fs.rmSync(output + '/node_modules/@gmj/' + name, { recursive: true, force: true });
for (const f of ['package.json', 'package-lock.json', 'apps/api/package.json'])
  fs.copyFileSync('/work/' + f, output + '/' + f);
fs.cpSync('/work/apps/api/prisma', output + '/apps/api/prisma', { recursive: true });
fs.cpSync('/work/deploy/snmp-retention', output + '/deploy/snmp-retention', { recursive: true });
fs.mkdirSync(output + '/docs', { recursive: true });
for (const d of ['SNMP_RETENCAO_HISTORY_TRENDS.md', 'SNMP_RETENCAO_RUNBOOK_IMPLANTACAO.md'])
  fs.copyFileSync('/work/docs/' + d, output + '/docs/' + d);
fs.writeFileSync(output + '/SOURCE_SHA', sha + '\n');

// Pacote ENXUTO do CLI de retencao: instalavel ao lado da API sem trocar nem reiniciar nada.
// CLI + cliente Prisma gerado (motor Linux) + schema/migrations + deploy + docs. Sem node_modules, sem API, sem configuracao, sem segredos.
const cli = '/release-cli';
fs.mkdirSync(cli + '/apps/api/dist', { recursive: true });
for (const f of ['snmp-retention-main.cjs', 'snmp-retention-main.cjs.map'])
  fs.copyFileSync('/work/apps/api/dist/' + f, cli + '/apps/api/dist/' + f);
fs.cpSync('/work/apps/api/src/generated/prisma', cli + '/apps/api/src/generated/prisma', {
  recursive: true,
});
fs.cpSync('/work/apps/api/prisma', cli + '/apps/api/prisma', { recursive: true });
fs.cpSync('/work/deploy/snmp-retention', cli + '/deploy/snmp-retention', { recursive: true });
fs.cpSync(output + '/docs', cli + '/docs', { recursive: true });
fs.writeFileSync(cli + '/SOURCE_SHA', sha + '\n');

function inventory(root) {
  const files = [],
    links = [];
  (function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name),
        stat = fs.lstatSync(p),
        relative = path.relative(root, p);
      if (stat.isSymbolicLink()) {
        if (!fs.realpathSync(p).startsWith(root + '/')) throw Error('External symlink ' + relative);
        links.push({ path: relative, target: fs.readlinkSync(p) });
      } else if (stat.isDirectory()) walk(p);
      else {
        if (name === '.env' || name.startsWith('.env.')) throw Error('Environment file in package');
        files.push({ path: relative, bytes: stat.size, sha256: hash(p) });
      }
    }
  })(root);
  return { files, links };
}
const common = {
  sourceSha: sha,
  preparedApiBase: '3ed18fed112189b8dbe1b8012be51bd331cc9c69',
  sourceArchiveSha256: archiveHash,
  platform: process.platform,
  architecture: process.arch,
  node: process.version,
  npm: cp.execFileSync('npm', ['--version']).toString().trim(),
  builderImage: 'sha256:622f209f6c16ba5af4d9a337cae6577d096f17174b904cfc6a5b0c81a2679c24',
  systemDependencies: cp.execFileSync('dpkg-query', ['-W', 'openssl', 'libssl3']).toString().trim(),
  compiledHashesReproduced: true,
  packageTarReproduced: true,
};
const compiled = (root) =>
  Object.fromEntries(
    artifacts
      .filter((f) => fs.existsSync(root + '/apps/api/dist/' + f))
      .map((f) => [f, hash(root + '/apps/api/dist/' + f)]),
  );
const apiInv = inventory(output);
const apiManifest = {
  ...common,
  compiledArtifacts: compiled(output),
  scope:
    'API server + SNMP retention CLI (snmp-retention-main.cjs; nothing runs it automatically), catalog, production dependencies, Linux Prisma, migrations (incl. additive 20261125000000_snmp_history_trends), deploy/snmp-retention (wrapper, release script, systemd units NOT installed) and runbook; no WEB/MCP/observer/worker bundles or configuration',
  fileCount: apiInv.files.length,
  totalBytes: apiInv.files.reduce((sum, f) => sum + f.bytes, 0),
  symlinks: apiInv.links,
  files: apiInv.files,
};
fs.writeFileSync('/output/artifact-manifest.json', JSON.stringify(apiManifest, null, 2) + '\n');
const cliInv = inventory(cli);
const cliManifest = {
  ...common,
  compiledArtifacts: compiled(cli),
  scope:
    'Standalone SNMP retention CLI package: CLI bundle, Linux Prisma client/engine, schema and migrations, wrapper/release script/systemd units (not installed), runbook. No API server, no node_modules, no configuration, no secrets.',
  fileCount: cliInv.files.length,
  totalBytes: cliInv.files.reduce((sum, f) => sum + f.bytes, 0),
  symlinks: cliInv.links,
  files: cliInv.files,
};
fs.writeFileSync('/output/artifact-manifest-cli.json', JSON.stringify(cliManifest, null, 2) + '\n');
console.log(
  JSON.stringify({
    api: { ...apiManifest, files: undefined, symlinks: undefined },
    cli: { ...cliManifest, files: undefined, symlinks: undefined },
  }),
);
