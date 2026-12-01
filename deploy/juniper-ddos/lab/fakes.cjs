/* eslint-disable */
// LABORATORIO: MX204 falso (SSH real, loopback) e n8n falso (HTTP real, loopback). Nenhum equipamento, nenhuma mensagem real.
// uso: node fakes.cjs <dir-da-api> <dir-do-lab>   (le o estado em <lab>/mx.mode e <lab>/n8n.mode a cada pedido)
const path = require('path'); const fs = require('fs'); const http = require('http'); const crypto = require('crypto');
const [api, lab] = process.argv.slice(2);
const { Server, utils } = require(path.join(api, 'node_modules/ssh2'));
const read = (f, d) => { try { return fs.readFileSync(path.join(lab, f), 'utf8').trim() || d; } catch { return d; } };
const log = (f, o) => fs.appendFileSync(path.join(lab, f), JSON.stringify({ t: Date.now(), ...o }) + '\n');
const SHA = '84b35f1bcbce9338a8ac23e1bf96d643221ae081ae5fa680304a9a5c8cd4100b';
const D = 'DESVIADO (mitigacao)';
const line = (c, i, m, s) => `${c.padEnd(20)} ${i.padEnd(12)} ${m.padEnd(11)} ${s}`;
const table = (set) => [line('CLIENTE', 'INTERFACE', 'MODO', 'SITUACAO'),
  line('CETRO', 'ae0.3530', 'desviar', set.has('CETRO') ? D : 'normal'),
  line('SUPERNET', 'ae0.3078', 'desviar', set.has('SUPERNET') ? D : 'normal'),
  line('TITAMNET', 'ae0.3505', 'observar', set.has('TITAMNET') ? D : 'normal'),
  ...(set.has('ORFAO') ? [line('ORFAO', '-', 'sem macro', D)] : []),
  '', 'Para tirar da mitigacao: op ddos_liberar cliente <CLIENTE>', ''].join('\n');
const authorized = utils.parseKey(fs.readFileSync(path.join(lab, 'client.pub'), 'utf8'));
const hostKey = fs.readFileSync(path.join(lab, 'mx_host_key'));
const hk = utils.parseKey(hostKey); const pub = (Array.isArray(hk) ? hk[0] : hk).getPublicSSH();
fs.writeFileSync(path.join(lab, 'mx_host_key.fp'), 'SHA256:' + crypto.createHash('sha256').update(pub).digest('base64').replace(/=+$/, ''));
new Server({ hostKeys: [hostKey] }, (client) => {
  client.on('error', () => {});
  client.on('authentication', (ctx) => {
    log('mx.log', { auth: ctx.method });
    if (ctx.method === 'publickey' && ctx.username === 'guilherme' && ctx.key.algo === authorized.type && ctx.key.data.equals(authorized.getPublicSSH())) {
      if (!ctx.signature || authorized.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true) return ctx.accept();
    }
    ctx.reject(['publickey', 'password']);
  });
  client.on('ready', () => client.on('session', (accept) => accept().on('exec', (acc, _r, info) => {
    log('mx.log', { exec: info.command });
    const s = acc(); const mode = read('mx.mode', 'normal');
    s.on('data', () => {});
    s.on('end', () => {
      if (mode === 'hang') return;
      let out;
      if (info.command.startsWith('file checksum')) out = `SHA256 (/var/db/scripts/op/ddos_liberar.py) = ${mode === 'changed' ? 'f'.repeat(64) : SHA}\n`;
      else if (mode === 'trunc') out = line('CLIENTE', 'INTERFACE', 'MODO', 'SITUACAO') + '\n' + line('SUPERNET', 'ae0.3078', 'desviar', 'normal') + '\n';
      else out = table(new Set(mode === 'normal' ? [] : mode.split(',')));
      s.write(out); s.exit(0); s.end();
    });
  })));
}).on('connection', () => {}).listen(2222, '127.0.0.1', () => console.log('mx falso em 2222'));
http.createServer((q, r) => {
  let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => {
    const p = JSON.parse(b || '{}'); const mode = read('n8n.mode', 'ok');
    log('n8n.log', { event: p.event, key: p.metricKey, type: p.type, message: p.message, purpose: p.purpose, mode, token: Boolean(q.headers['x-netvision-token']) });
    if (mode === 'hang') return;
    r.writeHead(mode === '500' ? 500 : 200, { 'content-type': 'application/json' }); r.end('{"ok":true}');
  });
}).listen(5678, '127.0.0.1', () => console.log('n8n falso em 5678'));
