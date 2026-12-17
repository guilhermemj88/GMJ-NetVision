import { createPublicKey } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { utils } from 'ssh2';
import { ecdsaWire, identityOf, sshFingerprint } from '../../../tools/vsi-mcp-coverage/pubkey-fingerprint';
import { fingerprintOf } from '../../../tools/vsi-mcp-coverage/pin-capture';

// Chaves GERADAS no teste (nenhuma chave real de equipamento).
describe('fingerprint a partir da chave publica exibida pelo equipamento (offline)', () => {
  const pair = utils.generateKeyPairSync('ecdsa', { bits: 521 });
  const parsed = utils.parseKey(pair.private);
  if (parsed instanceof Error || Array.isArray(parsed)) throw new Error('chave de teste invalida');
  const wire = parsed.getPublicSSH();
  const expected = fingerprintOf(wire); // o MESMO calculo do verificador/captura
  const spkiPem = parsed.getPublicPEM();
  const jwk = createPublicKey(spkiPem).export({ format: 'jwk' }) as { x: string; y: string };
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  const der = createPublicKey(spkiPem).export({ format: 'der', type: 'spki' });

  it('todas as representacoes da MESMA chave P-521 resultam na fingerprint que o verificador usa', () => {
    expect(sshFingerprint(wire)).toBe(expected);
    expect(identityOf(pair.public)).toEqual({ algorithm: 'ecdsa-sha2-nistp521', fingerprint: expected, source: 'OPENSSH' });
    expect(identityOf(spkiPem)).toMatchObject({ fingerprint: expected, source: 'PEM_SPKI', algorithm: 'ecdsa-sha2-nistp521' });
    expect(identityOf(der.toString('base64'))).toMatchObject({ fingerprint: expected, source: 'DER_SPKI' });
    expect(identityOf(der.toString('hex'))).toMatchObject({ fingerprint: expected, source: 'DER_SPKI' });
    expect(identityOf(point.toString('hex'))).toMatchObject({ fingerprint: expected, source: 'EC_POINT' });
    const spaced = point.toString('hex').replace(/(.{8})/g, '$1 ').toUpperCase();
    expect(identityOf(`0x${spaced}`)).toMatchObject({ fingerprint: expected });
    expect(identityOf(point.toString('hex').match(/../g)!.join(':'))).toMatchObject({ fingerprint: expected });
  });
  it('o blob wire do ponto EC e identico ao do ssh2', () => {
    expect(ecdsaWire(point).wire.equals(wire)).toBe(true);
  });
  it('chaves diferentes dao fingerprints diferentes; entrada invalida falha fechado', () => {
    const other = utils.generateKeyPairSync('ecdsa', { bits: 521 });
    expect(identityOf(other.public).fingerprint).not.toBe(expected);
    expect(() => identityOf('isto nao e uma chave!')).toThrow();
    expect(() => identityOf('04' + '00'.repeat(10))).toThrow();
  });
  it('formato da saida: SHA256 + 43 caracteres sem padding', () => {
    expect(expected).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  });
});
