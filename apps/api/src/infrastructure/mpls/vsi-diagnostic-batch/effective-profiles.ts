import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { readVsiAccessProfiles, type VsiAccessProfile } from '../vsi-diagnostic-ssh';
import { vsiMcpDeniedHosts } from '../vsi-mcp/access-profile';
import { VsiDiagnosticBatchStore } from './store';

export function vsiDiagnosticBatchEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    (env.VSI_DIAGNOSTIC_ENABLED ?? '').trim().toLowerCase() === 'true' &&
    (env.VSI_DIAGNOSTIC_BATCH_ENABLED ?? '').trim().toLowerCase() === 'true' &&
    (env.VSI_DIAGNOSTIC_BATCH_DIR ?? '').trim() !== ''
  );
}

/** O arquivo do lote segue a mesma regra do manual: arquivo regular, sem link simbolico, sem escrita por grupo/outros. */
async function batchFileTrusted(dir: string): Promise<boolean> {
  try {
    const stat = await lstat(join(dir, 'profiles.json'));
    return stat.isFile() && !stat.isSymbolicLink() && stat.size <= 262144 && (process.platform === 'win32' || (stat.mode & 0o022) === 0);
  } catch {
    return false;
  }
}

/**
 * Perfis EFETIVOS do diagnostico humano = arquivo MANUAL + perfis do lote. Regras (todas fail-closed):
 *  - lote desligado (flag/diretorio ausentes) => resultado IDENTICO ao arquivo manual (comportamento anterior);
 *  - o manual SEMPRE vence: host presente no manual nunca recebe perfil do lote (o runner exige exatamente 1 perfil);
 *  - host excluido (F1A etc.) nunca recebe perfil do lote;
 *  - cada entrada do lote e validada isoladamente; no maximo 1 por host (a de maior validade).
 */
export async function readEffectiveVsiAccessProfiles(env: NodeJS.ProcessEnv = process.env): Promise<VsiAccessProfile[]> {
  const manual = await readVsiAccessProfiles(env.VSI_DIAGNOSTIC_ACCESS_FILE);
  if (!vsiDiagnosticBatchEnabled(env)) return manual;
  const dir = env.VSI_DIAGNOSTIC_BATCH_DIR!.trim();
  if (!(await batchFileTrusted(dir))) return manual;
  const denied = vsiMcpDeniedHosts(env);
  const manualHosts = new Set(manual.map((p) => p.hostId));
  const latest = new Map<string, VsiAccessProfile>();
  for (const p of await new VsiDiagnosticBatchStore(dir).readProfiles()) {
    if (manualHosts.has(p.hostId) || denied.has(p.hostId)) continue;
    const seen = latest.get(p.hostId);
    if (!seen || Date.parse(p.expiresAt) > Date.parse(seen.expiresAt)) latest.set(p.hostId, p);
  }
  return [...manual, ...latest.values()];
}
