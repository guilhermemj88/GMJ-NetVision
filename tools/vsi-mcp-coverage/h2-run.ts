/**
 * Executor da homologacao H2: UMA chamada `list_vsi` (LIVE, probe=LIST, homologation=true) ao MCP DEDICADO (127.0.0.1:3343).
 *
 * GARANTIAS:
 *  - so o host da H2, so a ferramenta list_vsi, argumentos fixos (nada digitado vira comando; o motor so envia `display version`
 *    e `display vsi`); uma chamada, sem retry; Ctrl+C cancela (o dedicado derruba a sessao SSH);
 *  - exige uma aprovacao ADMIN de uso unico (uuid) criada por humano: o executor NUNCA cria nem aprova;
 *  - o token do cliente MCP e lido do arquivo pelo `McpDedicatedClient` e nunca e impresso nem gravado; o envelope bruto (saida
 *    completa do equipamento, pode ter nomes de clientes) vai para arquivo 0600 e NAO e impresso;
 *  - sem `--execute --authorization <id>` so imprime o plano.
 *
 *   node h2-run.cjs --approval <uuid> --out-dir /root/h2 [--execute --authorization ID]
 *   (env: H2_MCP_URL=http://127.0.0.1:3343  H2_TOKEN_FILE=/etc/netvision/mcp-vsi/client-token)
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { McpDedicatedClient, type McpCallResult } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/mcp-dedicated-client';
import { H2_HOST_ID } from './h2-policy';

export interface H2Summary {
  callKind: McpCallResult['kind'];
  httpStatus: number | null;
  toolStatus: string | null;
  errorCodes: string[];
  commandsSent: string[];
  evidence: Array<{
    command: string;
    bytes: number;
    sha256: string;
    /** O equipamento devolveu a saida inteira (prompt final visto, sem paginacao/limite). */
    complete: boolean;
    excerptChars: number;
    /** Informado PELA API: true = o excerpt e menor que a saida capturada. `null` = API sem o indicador (nao confiar). */
    excerptTruncated: boolean | null;
    /** sha256 recalculado sobre o excerpt recebido == sha256 da saida capturada (so faz sentido sem truncamento). */
    sha256Verified: boolean;
  }>;
  /**
   * COMPLETA = saida integral recebida E integridade conferida (sha256) para TODOS os comandos; TRUNCADA = a API cortou o excerpt
   * (nao serve como fixture; ver mecanismo de captura por arquivo); INCOMPLETA = o equipamento nao entregou a saida inteira;
   * NAO_CONFIAVEL = a API nao informou truncamento; SEM_CAPTURA = nenhuma evidencia.
   */
  captureStatus: 'COMPLETA' | 'TRUNCADA' | 'INCOMPLETA' | 'NAO_CONFIAVEL' | 'SEM_CAPTURA';
  message: string | null;
}
export interface H2Result {
  summary: H2Summary;
  /** Resposta bruta (contem a saida completa do equipamento): so em arquivo 0600. */
  raw: McpCallResult;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Argumentos FIXOS da chamada (unico ponto onde nasce o pedido da H2). */
export const h2Arguments = (hostId: string, approvalId: string) => ({ hostId, source: 'LIVE', probe: 'LIST', homologation: true, approvalId, limit: 1 });

export async function runH2(
  client: Pick<McpDedicatedClient, 'callTool'>,
  opts: { approvalId: string; hostId?: string; lockedHostId?: string; correlationId?: string; signal?: AbortSignal },
): Promise<H2Result> {
  const hostId = opts.hostId ?? H2_HOST_ID;
  if (hostId !== (opts.lockedHostId ?? H2_HOST_ID)) throw new Error('H2_HOST_NAO_PERMITIDO');
  if (!UUID.test(opts.approvalId)) throw new Error('H2_APROVACAO_INVALIDA');
  const raw = await client.callTool('list_vsi', h2Arguments(hostId, opts.approvalId), {
    correlationId: opts.correlationId ?? `h2-${randomUUID()}`,
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  const body = raw.kind === 'FORWARDED' ? (raw.body as { status?: unknown; evidence?: unknown; errors?: unknown } | null) : null;
  const evidence = Array.isArray(body?.evidence) ? (body!.evidence as Array<{ command?: string; bytes?: number; sha256?: string; complete?: boolean; excerpt?: string | null; excerptTruncated?: boolean }>) : [];
  const summary: H2Summary = {
    callKind: raw.kind,
    httpStatus: raw.kind === 'FORWARDED' ? raw.httpStatus : null,
    toolStatus: typeof body?.status === 'string' ? body.status : null,
    errorCodes: Array.isArray(body?.errors) ? (body!.errors as Array<{ code?: string }>).map((e) => String(e.code)) : raw.kind === 'MCP_REFUSED' ? [raw.code] : [],
    commandsSent: evidence.map((e) => String(e.command)),
    evidence: evidence.map((e) => {
      const excerpt = e.excerpt ?? '';
      const truncated = typeof e.excerptTruncated === 'boolean' ? e.excerptTruncated : null;
      return {
        command: String(e.command),
        bytes: Number(e.bytes ?? 0),
        sha256: String(e.sha256),
        complete: e.complete === true,
        excerptChars: excerpt.length,
        excerptTruncated: truncated,
        sha256Verified: truncated === false && createHash('sha256').update(excerpt).digest('hex') === e.sha256,
      };
    }),
    captureStatus: 'SEM_CAPTURA',
    message: 'message' in raw && typeof raw.message === 'string' ? raw.message : raw.kind === 'FORWARDED' && !raw.ok ? String((raw.body as { message?: unknown } | null)?.message ?? '') || null : null,
  };
  summary.captureStatus = captureStatusOf(summary);
  return { summary, raw };
}

export function captureStatusOf(summary: Pick<H2Summary, 'evidence'>): H2Summary['captureStatus'] {
  const list = summary.evidence.filter((e) => e.command === 'display vsi');
  if (list.length === 0) return 'SEM_CAPTURA';
  if (list.some((e) => e.excerptTruncated === null)) return 'NAO_CONFIAVEL';
  if (list.some((e) => e.excerptTruncated === true)) return 'TRUNCADA';
  if (list.some((e) => !e.complete || !e.sha256Verified)) return 'INCOMPLETA';
  return 'COMPLETA';
}

async function main(): Promise<void> {
  const a = process.argv.slice(2);
  const arg = (n: string) => (a.indexOf(n) >= 0 ? a[a.indexOf(n) + 1] : undefined);
  const approvalId = arg('--approval') ?? '';
  console.log(`PLANO H2: list_vsi LIVE (probe=LIST, homologation=true) em ${H2_HOST_ID} via MCP dedicado; comandos esperados: display version, display vsi`);
  if (!UUID.test(approvalId)) throw new Error('--approval <uuid> obrigatorio');
  if (!a.includes('--execute')) return;
  const auth = arg('--authorization');
  if (!auth || !/^[A-Za-z0-9._-]{4,64}$/.test(auth)) throw new Error('--authorization <id> obrigatorio para executar');
  const outDir = arg('--out-dir') ?? '.';
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const client = new McpDedicatedClient({ baseUrl: process.env.H2_MCP_URL ?? 'http://127.0.0.1:3343', tokenFile: process.env.H2_TOKEN_FILE ?? '/etc/netvision/mcp-vsi/client-token' });
  const abort = new AbortController();
  process.once('SIGINT', () => abort.abort());
  const correlationId = `h2-${randomUUID()}`;
  const { summary, raw } = await runH2(client, { approvalId, correlationId, signal: abort.signal });
  writeFileSync(join(outDir, 'h2-envelope-bruto.json'), JSON.stringify(raw), { mode: 0o600 });
  writeFileSync(join(outDir, 'h2-resumo.json'), JSON.stringify({ authorization: auth, correlationId, at: new Date().toISOString(), summary }, null, 1), { mode: 0o600 });
  console.log(JSON.stringify({ correlationId, ...summary }, null, 1));
  // Captura que NAO serve como fixture (truncada/incompleta/nao confiavel): sinaliza com codigo de saida 3 (a execucao em si ocorreu).
  if (summary.captureStatus !== 'COMPLETA') {
    console.error(`H2 EXECUTADA, MAS A CAPTURA NAO E COMPLETA (${summary.captureStatus}): nao usar como fixture; nao repetir sem decisao.`);
    process.exitCode = 3;
  }
}
if (process.argv[1] && /h2-run\.(ts|cjs|mjs)$/.test(process.argv[1])) {
  main().catch((e: Error) => {
    console.error(`H2 NAO EXECUTADA: ${e.message}`);
    process.exit(1);
  });
}
