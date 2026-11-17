import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { VsiServiceDiagnosis } from '@gmj/shared';

/**
 * ARQUIVO de resultados guardados (somente leitura): uma pasta com um JSON `VsiServiceDiagnosis` por
 * resultado, por exemplo a agregacao de uma homologacao (ver homolog-aggregate.test.ts).
 *
 * Esta classe SO LE DISCO. Nao executa diagnostico, nao abre SSH, nao grava nem apaga arquivo: abrir um
 * resultado guardado nunca dispara nova coleta. A pasta vem de `VSI_SERVICE_RESULTS_DIR`; sem ela, nada e lido.
 */
export const VSI_ARCHIVE_LIMITS = { files: 50, bytes: 2 * 1024 * 1024 } as const;
export const VSI_RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;

function isDiagnosis(v: unknown): v is VsiServiceDiagnosis {
  if (v === null || typeof v !== 'object') return false;
  const d = v as Record<string, unknown>;
  return (
    d.schemaVersion === 1 &&
    typeof d.runId === 'string' &&
    VSI_RUN_ID.test(d.runId) &&
    typeof d.vsiName === 'string' &&
    typeof d.completedAt === 'string' &&
    typeof d.verdict === 'object' &&
    d.verdict !== null &&
    Array.isArray(d.endpoints) &&
    Array.isArray(d.findings) &&
    Array.isArray(d.evidence)
  );
}

export class VsiServiceResultArchive {
  constructor(private readonly dir: string) {}

  /** Le a pasta a cada chamada (poucos arquivos pequenos): um resultado novo aparece sem reiniciar a API. */
  list(): VsiServiceDiagnosis[] {
    let names: string[];
    try {
      names = readdirSync(this.dir).filter((n) => n.endsWith('.json')).sort().slice(0, VSI_ARCHIVE_LIMITS.files);
    } catch {
      return [];
    }
    const out = new Map<string, VsiServiceDiagnosis>();
    for (const name of names) {
      try {
        const path = join(this.dir, name);
        const stat = lstatSync(path);
        // so arquivo regular (sem symlink), de tamanho limitado
        if (!stat.isFile() || stat.size > VSI_ARCHIVE_LIMITS.bytes) continue;
        const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
        if (isDiagnosis(parsed) && !out.has(parsed.runId)) out.set(parsed.runId, parsed);
      } catch {
        // arquivo ilegivel ou que nao e um resultado: ignorado, nunca derruba a listagem
      }
    }
    return [...out.values()].sort((a, b) => b.completedAt.localeCompare(a.completedAt));
  }

  get(runId: string): VsiServiceDiagnosis | null {
    return this.list().find((d) => d.runId === runId) ?? null;
  }
}

export function vsiServiceResultArchive(env: NodeJS.ProcessEnv = process.env): VsiServiceResultArchive | null {
  const dir = (env.VSI_SERVICE_RESULTS_DIR ?? '').trim();
  return dir ? new VsiServiceResultArchive(dir) : null;
}
