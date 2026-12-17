/**
 * Captura HANDSHAKE-ONLY de chave de host SSH (somente a chave PUBLICA anunciada pelo servidor).
 *
 * GARANTIAS (por construcao, verificadas em teste local):
 *  - nenhuma senha, usuario ou chave privada e enviado: o `hostVerifier` recusa a chave logo apos registra-la, e a conexao e
 *    encerrada ANTES da autenticacao (o servidor nunca ve uma tentativa de login);
 *  - UMA tentativa por alvo, sem retry, em serie com intervalo minimo; alvos vem de arquivo gerado a partir do inventario;
 *  - a saida e um arquivo de CANDIDATOS com status UNCONFIRMED: este programa NUNCA escreve no arquivo de cobertura e NUNCA
 *    aceita uma chave automaticamente. Promover um candidato a pin e decisao humana (docs/VSI_MCP_COBERTURA_FINGERPRINTS.md);
 *  - usa o MESMO cliente `ssh2` e o MESMO calculo `SHA256:<base64 sem '='>` do verificador do diagnostico.
 *
 * Execucao REAL contra equipamento exige autorizacao explicita (`--execute --authorization <id>`); sem `--execute` so imprime o plano.
 *   cd apps/api && npx tsx ../../tools/vsi-mcp-coverage/pin-capture.ts --targets alvos.json --out candidatos.json [--expected pins-existentes.json] [--execute --authorization ID]
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { Client } from 'ssh2';

export interface PinTarget {
  hostId: string;
  endpoint: string;
  port: number;
}
export type PinCandidateStatus = 'UNCONFIRMED' | 'MATCHES_EXPECTED' | 'MISMATCH_EXPECTED' | 'FAILED';
export interface PinCandidate {
  hostId: string;
  endpoint: string;
  port: number;
  observedAt: string;
  algorithm: string | null;
  fingerprint: string | null;
  status: PinCandidateStatus;
  /** Sempre false: a conexao e abortada antes da autenticacao. */
  authenticationAttempted: false;
  error?: string;
}

export const fingerprintOf = (wire: Buffer): string => 'SHA256:' + createHash('sha256').update(wire).digest('base64').replace(/=+$/, '');

export function algorithmOf(wire: Buffer): string | null {
  if (wire.length < 5) return null;
  const n = wire.readUInt32BE(0);
  return n > 0 && n < 64 && wire.length >= 4 + n ? wire.subarray(4, 4 + n).toString('ascii') : null;
}

/** Uma conexao, sem credenciais: registra a chave anunciada e a recusa (aborta antes da autenticacao). */
export function captureHostKey(target: PinTarget, timeoutMs = 8_000): Promise<{ algorithm: string | null; fingerprint: string }> {
  return new Promise((resolve, reject) => {
    if (isIP(target.endpoint) !== 4 || !Number.isInteger(target.port) || target.port < 1 || target.port > 65535) {
      reject(new Error('ALVO_INVALIDO'));
      return;
    }
    const client = new Client();
    let seen: { algorithm: string | null; fingerprint: string } | null = null;
    let settled = false;
    const timer = setTimeout(() => done(() => reject(new Error('TIMEOUT'))), timeoutMs + 500);
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.destroy();
      fn();
    };
    client.on('error', (e) => done(() => (seen ? resolve(seen) : reject(new Error(e.message.slice(0, 120))))));
    client.on('close', () => done(() => (seen ? resolve(seen) : reject(new Error('FECHADO_SEM_CHAVE')))));
    client.connect({
      host: target.endpoint,
      port: target.port,
      readyTimeout: timeoutMs,
      keepaliveInterval: 0,
      // `username` e exigido pelo ssh2 para iniciar; so iria na requisicao de autenticacao, que NUNCA ocorre (verificador recusa antes).
      // Sem password/privateKey/agent: nao ha credencial alguma para enviar.
      username: 'pin-capture-sem-autenticacao',
      hostVerifier: (key: Buffer) => {
        seen = { algorithm: algorithmOf(key), fingerprint: fingerprintOf(key) };
        return false;
      },
    } as never);
  });
}

export async function captureAll(targets: PinTarget[], expected: Record<string, string> = {}, opts: { timeoutMs?: number; gapMs?: number } = {}): Promise<PinCandidate[]> {
  const out: PinCandidate[] = [];
  for (const [i, t] of targets.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, opts.gapMs ?? 3_000));
    const base = { hostId: t.hostId, endpoint: t.endpoint, port: t.port, observedAt: new Date().toISOString(), authenticationAttempted: false as const };
    try {
      const k = await captureHostKey(t, opts.timeoutMs);
      const want = expected[t.hostId];
      out.push({ ...base, algorithm: k.algorithm, fingerprint: k.fingerprint, status: want === undefined ? 'UNCONFIRMED' : want === k.fingerprint ? 'MATCHES_EXPECTED' : 'MISMATCH_EXPECTED' });
    } catch (e) {
      out.push({ ...base, algorithm: null, fingerprint: null, status: 'FAILED', error: (e as Error).message });
    }
  }
  return out;
}

async function main(): Promise<void> {
  const a = process.argv.slice(2);
  const arg = (n: string) => {
    const i = a.indexOf(n);
    return i >= 0 ? a[i + 1] : undefined;
  };
  const targets = JSON.parse(readFileSync(arg('--targets') ?? '', 'utf8')) as PinTarget[];
  const expected = arg('--expected') ? (JSON.parse(readFileSync(arg('--expected')!, 'utf8')) as Record<string, string>) : {};
  if (!a.includes('--execute')) {
    console.log('PLANO (nenhuma conexao sera feita sem --execute --authorization <id>):');
    for (const t of targets) console.log(`  handshake-only TCP ${t.endpoint}:${t.port}  (${t.hostId})  esperado=${expected[t.hostId] ? 'sim (comparar)' : 'nao (candidato UNCONFIRMED)'}`);
    return;
  }
  const auth = arg('--authorization');
  if (!auth || !/^[A-Za-z0-9._-]{4,64}$/.test(auth)) throw new Error('--authorization <id> obrigatorio para execucao real');
  const out = await captureAll(targets, expected);
  writeFileSync(
    arg('--out') ?? 'candidatos.json',
    JSON.stringify({ authorization: auth, generatedAt: new Date().toISOString(), note: 'CANDIDATOS NAO CONFIRMADOS: nao copiar para o arquivo de cobertura sem a confirmacao independente.', candidates: out }, null, 1),
  );
  for (const c of out) console.log(`${c.hostId} ${c.status} ${c.algorithm ?? '-'} ${c.fingerprint ?? c.error ?? ''}`);
}
if (process.argv[1] && /pin-capture\.(ts|cjs|mjs)$/.test(process.argv[1])) void main();
