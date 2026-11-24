import { createServer, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { Server, utils } from 'ssh2';
import { algorithmOf, captureAll, captureHostKey, fingerprintOf } from '../../../tools/vsi-mcp-coverage/pin-capture';

// SO loopback e chaves GERADAS no teste: nenhum equipamento, nenhuma chave real.
const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
});

async function sshServer() {
  const pair = utils.generateKeyPairSync('ed25519');
  const events = { connections: 0, authAttempts: 0 };
  const server = new Server({ hostKeys: [pair.private] }, (client) => {
    events.connections++;
    client.on('authentication', (ctx) => {
      events.authAttempts++;
      ctx.reject();
    });
    client.on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => server.close());
  const parsed = utils.parseKey(pair.public);
  if (parsed instanceof Error || Array.isArray(parsed)) throw new Error('chave de teste invalida');
  return { port: (server.address() as AddressInfo).port, events, wire: parsed.getPublicSSH() };
}

describe('captura handshake-only de chave de host (loopback)', () => {
  it('registra a fingerprint SHA256 da chave anunciada e NUNCA chega a autenticacao (servidor nao ve tentativa de login)', async () => {
    const s = await sshServer();
    const r = await captureHostKey({ hostId: 'h', endpoint: '127.0.0.1', port: s.port });
    expect(r.fingerprint).toBe(fingerprintOf(s.wire));
    expect(r.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    expect(r.algorithm).toBe('ssh-ed25519');
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(s.events.authAttempts).toBe(0);
  });

  it('o calculo e o mesmo do verificador do diagnostico (SHA256 base64 sem padding) e o algoritmo vem do blob', () => {
    const wire = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 1, 7])]);
    expect(algorithmOf(wire)).toBe('ssh-ed25519');
    expect(fingerprintOf(wire)).not.toMatch(/=/);
    expect(algorithmOf(Buffer.from([1, 2]))).toBeNull();
  });

  it('compara com o pin esperado: MATCHES_EXPECTED / MISMATCH_EXPECTED / UNCONFIRMED (nunca "aceita" sozinho); 1 conexao por alvo', async () => {
    const s = await sshServer();
    const fp = fingerprintOf(s.wire);
    const t = (hostId: string) => ({ hostId, endpoint: '127.0.0.1', port: s.port });
    const out = await captureAll([t('igual'), t('diferente'), t('novo')], { igual: fp, diferente: 'SHA256:' + 'A'.repeat(43) }, { gapMs: 10 });
    expect(out.map((c) => [c.hostId, c.status])).toEqual([
      ['igual', 'MATCHES_EXPECTED'],
      ['diferente', 'MISMATCH_EXPECTED'],
      ['novo', 'UNCONFIRMED'],
    ]);
    expect(out.every((c) => c.authenticationAttempted === false)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(s.events.authAttempts).toBe(0);
    expect(s.events.connections).toBe(3);
  });

  it('alvo invalido (nao-IPv4/porta), servidor mudo: falham fechado, sem retry', async () => {
    await expect(captureHostKey({ hostId: 'h', endpoint: 'roteador.exemplo', port: 22 })).rejects.toThrow('ALVO_INVALIDO');
    await expect(captureHostKey({ hostId: 'h', endpoint: '127.0.0.1', port: 70000 })).rejects.toThrow('ALVO_INVALIDO');
    const mute = createServer(() => {});
    await new Promise<void>((resolve) => mute.listen(0, '127.0.0.1', resolve));
    closers.push(() => mute.close());
    const port = (mute.address() as AddressInfo).port;
    const out = await captureAll([{ hostId: 'mudo', endpoint: '127.0.0.1', port }], {}, { timeoutMs: 400, gapMs: 1 });
    expect(out[0]).toMatchObject({ status: 'FAILED', fingerprint: null, authenticationAttempted: false });
  });
});
