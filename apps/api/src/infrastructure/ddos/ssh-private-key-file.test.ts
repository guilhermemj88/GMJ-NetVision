import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { utils } from 'ssh2';
import {
  PrivateKeyFileError,
  assertDedicatedPrivateKey,
  assertPrivateKeyFileStat,
  readDedicatedPrivateKey,
  type PrivateKeyFileStat,
} from './ssh-private-key-file';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ddos-key-'));
  dirs.push(dir);
  return dir;
}

function ed25519Private(): string {
  for (let attempt = 0; attempt < 10; attempt++) {
    const pair = utils.generateKeyPairSync('ed25519');
    if (!(utils.parseKey(pair.private) instanceof Error)) return pair.private;
  }
  throw new Error('não foi possível gerar chave de teste válida');
}

const POSIX = { platform: 'linux' as const, processUid: 1000 };

function stat(overrides: Partial<{ file: boolean; link: boolean; mode: number; uid: number; size: number }> = {}): PrivateKeyFileStat {
  const values = { file: true, link: false, mode: 0o100600, uid: 1000, size: 411, ...overrides };
  return {
    isFile: () => values.file,
    isSymbolicLink: () => values.link,
    mode: values.mode,
    uid: values.uid,
    size: values.size,
  };
}

describe('chave privada dedicada: regras do arquivo (POSIX)', () => {
  it.each([0o100600, 0o100400])('aceita modo %o do dono', (mode) => {
    expect(() => assertPrivateKeyFileStat(stat({ mode }), POSIX)).not.toThrow();
  });

  it('aceita arquivo do root (instalação por pacote/root)', () => {
    expect(() => assertPrivateKeyFileStat(stat({ uid: 0 }), POSIX)).not.toThrow();
  });

  it.each([
    ['legível pelo grupo (0640)', { mode: 0o100640 }, /Permissões abertas/],
    ['legível por todos (0644)', { mode: 0o100644 }, /Permissões abertas/],
    ['gravável pelo grupo (0620)', { mode: 0o100620 }, /Permissões abertas/],
    ['de outro usuário', { uid: 1001 }, /outro usuário/],
    ['link simbólico', { link: true, file: false }, /link simbólico/],
    ['diretório', { file: false }, /arquivo regular/],
    ['vazio', { size: 0 }, /Tamanho/],
    ['grande demais', { size: 1024 * 1024 }, /Tamanho/],
  ])('recusa arquivo %s', (_name, overrides, message) => {
    expect(() => assertPrivateKeyFileStat(stat(overrides), POSIX)).toThrow(message);
  });
});

describe('chave privada dedicada: conteúdo', () => {
  it('aceita Ed25519 sem passphrase', () => {
    expect(() => assertDedicatedPrivateKey(Buffer.from(ed25519Private()))).not.toThrow();
  });

  it('recusa chave pública, RSA, lixo e chave cifrada — sem repetir o conteúdo no erro', () => {
    const publicKey = utils.generateKeyPairSync('ed25519').public;
    const rsa = utils.generateKeyPairSync('rsa', { bits: 2048 }).private;
    const encrypted = utils.generateKeyPairSync('ed25519', { passphrase: 'x', cipher: 'aes256-ctr', rounds: 16 }).private;
    for (const [content, message] of [
      [publicKey, /não contém uma chave privada|inválida/],
      [rsa, /Ed25519/],
      ['nao-e-chave-SEGREDO', /inválida/],
      [encrypted, /inválida ou protegida/],
    ] as const) {
      let error: unknown;
      try {
        assertDedicatedPrivateKey(Buffer.from(content));
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(PrivateKeyFileError);
      expect((error as Error).message).toMatch(message);
      expect((error as Error).message).not.toContain('SEGREDO');
      expect((error as Error).message).not.toContain('BEGIN');
    }
  });
});

describe('chave privada dedicada: leitura do arquivo', () => {
  it('lê a chave válida', async () => {
    const dir = tempDir();
    const path = join(dir, 'id_ed25519');
    const key = ed25519Private();
    writeFileSync(path, key, { mode: 0o600 });
    const content = await readDedicatedPrivateKey(path);
    expect(content.toString('utf8')).toBe(key);
  });

  it('arquivo inexistente: erro sem detalhes do sistema', async () => {
    await expect(readDedicatedPrivateKey(join(tempDir(), 'nao-existe'))).rejects.toThrow(
      'Arquivo da chave privada inexistente ou inacessível',
    );
  });

  it('caminho relativo é recusado', async () => {
    await expect(readDedicatedPrivateKey('id_ed25519')).rejects.toThrow(/absoluto/);
  });

  it('conteúdo inválido é recusado', async () => {
    const path = join(tempDir(), 'id_ed25519');
    writeFileSync(path, 'lixo', { mode: 0o600 });
    await expect(readDedicatedPrivateKey(path)).rejects.toBeInstanceOf(PrivateKeyFileError);
  });

  it.skipIf(process.platform === 'win32')('POSIX real: 0644 é recusado e link simbólico também', async () => {
    const dir = tempDir();
    const path = join(dir, 'id_ed25519');
    writeFileSync(path, ed25519Private(), { mode: 0o644 });
    await expect(readDedicatedPrivateKey(path)).rejects.toThrow(/Permissões abertas/);
    const link = join(dir, 'link');
    symlinkSync(path, link);
    await expect(readDedicatedPrivateKey(link)).rejects.toThrow(/link simbólico/);
  });
});
