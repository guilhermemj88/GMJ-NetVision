/**
 * Calcula a fingerprint SHA256 (formato do verificador SSH do NetVision) a partir da chave PUBLICA do servidor como o
 * equipamento a EXIBE — para a confirmacao independente (fora de banda) dos pins. 100% OFFLINE: nao abre conexao, nao le
 * credencial, nao altera arquivo.
 *
 * Entradas aceitas (colar o texto exibido pelo equipamento ou gerado por ferramenta):
 *   1. linha OpenSSH:           ecdsa-sha2-nistp521 AAAAE2Vj...   (tambem ssh-ed25519 / ssh-rsa)
 *   2. PEM SubjectPublicKeyInfo: -----BEGIN PUBLIC KEY----- ...
 *   3. DER SPKI em base64 ou hex (ex.: "Key code" de par ECC exibido pelo VRP, quando vier nesse formato)
 *   4. ponto EC bruto em hex:    04 || X || Y   (65/97/133 bytes para P-256/P-384/P-521)
 *
 *   cd apps/api && npx tsx ../../tools/vsi-mcp-coverage/pubkey-fingerprint.ts <arquivo|-> [SHA256:esperada]
 * Com a fingerprint esperada (candidato C1) imprime IGUAL / DIFERENTE (comparacao dos 43 caracteres, nunca prefixo).
 */
import { createHash, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';

const CURVES: Record<number, { name: string; alg: string; jwk: string }> = {
  32: { name: 'nistp256', alg: 'ecdsa-sha2-nistp256', jwk: 'P-256' },
  48: { name: 'nistp384', alg: 'ecdsa-sha2-nistp384', jwk: 'P-384' },
  66: { name: 'nistp521', alg: 'ecdsa-sha2-nistp521', jwk: 'P-521' },
};

export interface PublicKeyIdentity {
  algorithm: string;
  fingerprint: string;
  source: 'OPENSSH' | 'PEM_SPKI' | 'DER_SPKI' | 'EC_POINT';
}

const str = (b: Buffer): Buffer => Buffer.concat([Buffer.from([(b.length >>> 24) & 255, (b.length >>> 16) & 255, (b.length >>> 8) & 255, b.length & 255]), b]);
export const sshFingerprint = (wire: Buffer): string => 'SHA256:' + createHash('sha256').update(wire).digest('base64').replace(/=+$/, '');

/** Blob "wire" do SSH para ECDSA: string(alg) + string(curva) + string(Q). */
export function ecdsaWire(point: Buffer): { wire: Buffer; algorithm: string } {
  const size = (point.length - 1) / 2;
  const curve = CURVES[size];
  if (point[0] !== 4 || !curve || !Number.isInteger(size)) throw new Error('PONTO_EC_INVALIDO');
  return { wire: Buffer.concat([str(Buffer.from(curve.alg)), str(Buffer.from(curve.name)), str(point)]), algorithm: curve.alg };
}

function fromSpki(key: ReturnType<typeof createPublicKey>, source: PublicKeyIdentity['source']): PublicKeyIdentity {
  const jwk = key.export({ format: 'jwk' }) as { kty?: string; x?: string; y?: string };
  if (jwk.kty !== 'EC' || !jwk.x || !jwk.y) throw new Error('SO_ECDSA_SUPORTADO_NESTE_FORMATO');
  const x = Buffer.from(jwk.x, 'base64url');
  const y = Buffer.from(jwk.y, 'base64url');
  const { wire, algorithm } = ecdsaWire(Buffer.concat([Buffer.from([4]), x, y]));
  return { algorithm, fingerprint: sshFingerprint(wire), source };
}

export function identityOf(input: string): PublicKeyIdentity {
  const text = input.trim();
  const ssh = /^(ssh-(?:ed25519|rsa)|ecdsa-sha2-nistp(?:256|384|521))\s+([A-Za-z0-9+/=]+)/m.exec(text);
  if (ssh) return { algorithm: ssh[1]!, fingerprint: sshFingerprint(Buffer.from(ssh[2]!, 'base64')), source: 'OPENSSH' };
  if (/-----BEGIN PUBLIC KEY-----/.test(text)) return fromSpki(createPublicKey(text), 'PEM_SPKI');
  const hex = text.replace(/0x/gi, '').replace(/[\s:]/g, '');
  if (/^[0-9a-fA-F]+$/.test(hex) && hex.length % 2 === 0) {
    const bytes = Buffer.from(hex, 'hex');
    if (bytes[0] === 4 && CURVES[(bytes.length - 1) / 2]) {
      const { wire, algorithm } = ecdsaWire(bytes);
      return { algorithm, fingerprint: sshFingerprint(wire), source: 'EC_POINT' };
    }
    return fromSpki(createPublicKey({ key: bytes, format: 'der', type: 'spki' }), 'DER_SPKI');
  }
  const b64 = text.replace(/\s+/g, '');
  if (/^[A-Za-z0-9+/=]+$/.test(b64)) return fromSpki(createPublicKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'spki' }), 'DER_SPKI');
  throw new Error('FORMATO_NAO_RECONHECIDO');
}

function main(): void {
  const [file, expected] = process.argv.slice(2);
  const id = identityOf(readFileSync(file === '-' || !file ? 0 : file, 'utf8'));
  console.log(`${id.algorithm} ${id.fingerprint} (entrada: ${id.source})`);
  if (expected) console.log(expected.replace(/=+$/, '') === id.fingerprint ? 'IGUAL' : 'DIFERENTE');
}
if (process.argv[1] && /pubkey-fingerprint\.(ts|cjs|mjs)$/.test(process.argv[1])) main();
