// Gera os bundles do LABORATORIO B2: API sintetica + MCP dedicado.   node tools/vsi-dev/build-lab.mjs [saida]
import { build } from 'esbuild';
import { common } from './options.mjs';
const out = process.argv[2] ?? 'tools/vsi-dev/dist';
const banner = { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url); const __filename = import.meta.filename; const __dirname = import.meta.dirname;" };
await build({ ...common, entryPoints: ['tools/vsi-dev/lab-api.ts'], outfile: `${out}/lab-api.mjs`, format: 'esm', banner, loader: { '.txt': 'text' }, target: 'node22' });
await build({ ...common, entryPoints: ['tools/mcp-netvision/src/vsi-dedicated-main.ts'], outfile: `${out}/mcp-vsi.mjs`, format: 'esm', banner, target: 'node22', absWorkingDir: process.cwd() });
console.log('ok', out);
