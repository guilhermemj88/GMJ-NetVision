import { lstat, readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { utils } from 'ssh2';

/**
 * Leitura da chave privada DEDICADA da consulta ddos_liberar.
 *
 * A configuração guarda só o CAMINHO do arquivo. O conteúdo é lido no momento
 * da coleta, fica em memória apenas durante a sessão e nunca entra em log,
 * mensagem de erro ou evidência.
 *
 * Regras (as mesmas que o OpenSSH aplica em `StrictModes`, um pouco mais duras):
 *  - caminho absoluto, arquivo regular, sem link simbólico;
 *  - sem permissão para grupo/outros (0600 ou 0400) e dono = usuário do processo
 *    (ou root) — em sistemas POSIX;
 *  - Ed25519, sem passphrase (o processo não tem como digitá-la).
 */

export class PrivateKeyFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PrivateKeyFileError';
  }
}

const MAX_KEY_BYTES = 16 * 1024;

export interface PrivateKeyFileStat {
  isFile(): boolean;
  isSymbolicLink(): boolean;
  mode: number;
  uid: number;
  size: number;
}

export interface PrivateKeyFileEnvironment {
  platform: NodeJS.Platform;
  /** `process.getuid()` em POSIX; null quando não existe (Windows). */
  processUid: number | null;
}

function currentEnvironment(): PrivateKeyFileEnvironment {
  return { platform: process.platform, processUid: typeof process.getuid === 'function' ? process.getuid() : null };
}

export function assertPrivateKeyPath(path: string): void {
  if (!isAbsolute(path)) throw new PrivateKeyFileError('O caminho da chave privada precisa ser absoluto');
}

/** Regras sobre o arquivo (sem ler o conteúdo). Exportada para teste. */
export function assertPrivateKeyFileStat(stat: PrivateKeyFileStat, environment: PrivateKeyFileEnvironment): void {
  if (stat.isSymbolicLink()) throw new PrivateKeyFileError('A chave privada não pode ser link simbólico');
  if (!stat.isFile()) throw new PrivateKeyFileError('A chave privada não é um arquivo regular');
  if (stat.size <= 0 || stat.size > MAX_KEY_BYTES) {
    throw new PrivateKeyFileError('Tamanho do arquivo da chave privada fora do esperado');
  }
  if (environment.platform === 'win32') return; // sem modo POSIX: ACL é responsabilidade do sistema
  if ((stat.mode & 0o077) !== 0) {
    throw new PrivateKeyFileError('Permissões abertas demais na chave privada (exige 0600 ou 0400)');
  }
  if (environment.processUid !== null && stat.uid !== environment.processUid && stat.uid !== 0) {
    throw new PrivateKeyFileError('A chave privada pertence a outro usuário');
  }
}

/** Regras sobre o conteúdo. Exportada para teste. */
export function assertDedicatedPrivateKey(content: Buffer): void {
  const parsed = utils.parseKey(content);
  if (parsed instanceof Error) {
    // A mensagem do parser não é repassada (não deve haver trecho da chave em erro algum).
    throw new PrivateKeyFileError('Chave privada inválida ou protegida por passphrase');
  }
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!key || (Array.isArray(parsed) && parsed.length !== 1)) {
    throw new PrivateKeyFileError('O arquivo deve conter exatamente uma chave');
  }
  if (!key.isPrivateKey()) throw new PrivateKeyFileError('O arquivo não contém uma chave privada');
  if (key.type !== 'ssh-ed25519') throw new PrivateKeyFileError('A chave dedicada deve ser Ed25519');
}

export async function readDedicatedPrivateKey(
  path: string,
  environment: PrivateKeyFileEnvironment = currentEnvironment(),
): Promise<Buffer> {
  assertPrivateKeyPath(path);
  let stat: PrivateKeyFileStat;
  try {
    stat = await lstat(path);
  } catch {
    throw new PrivateKeyFileError('Arquivo da chave privada inexistente ou inacessível');
  }
  assertPrivateKeyFileStat(stat, environment);
  let content: Buffer;
  try {
    content = await readFile(path);
  } catch {
    throw new PrivateKeyFileError('Arquivo da chave privada ilegível para o processo da API');
  }
  try {
    assertDedicatedPrivateKey(content);
  } catch (error) {
    content.fill(0);
    throw error;
  }
  return content;
}
