// Gera os bundles de homologacao: node tools/vsi-dev/build.mjs  -> tools/vsi-dev/dist/
import { build } from 'esbuild';
const common = { bundle: true, platform: 'node', target: 'node22', sourcemap: false, logLevel: 'warning', external: ['cpu-features', './crypto/build/Release/sshcrypto.node'] };
await build({ ...common, entryPoints: ['tools/vsi-dev/harness.ts'], outfile: 'tools/vsi-dev/dist/harness.mjs', format: 'esm', banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url); const __filename = import.meta.filename; const __dirname = import.meta.dirname;" } });
await build({ ...common, entryPoints: ['tools/mcp-netvision/src/server.ts'], outfile: 'tools/vsi-dev/dist/mcp.mjs', format: 'esm', banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url); const __filename = import.meta.filename; const __dirname = import.meta.dirname;" } });
console.log('ok');
