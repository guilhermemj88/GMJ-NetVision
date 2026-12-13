import type {
  VsiMacCollectionState,
  VsiMacComparison,
  VsiMacEndpointTable,
  VsiMacLearning,
  VsiMacRelation,
} from '@gmj/shared';
import type { Tone } from './health-model';

/**
 * Modelo de apresentação do "Aprendizado MAC — VSI". Só traduz o que o backend entregou: nenhuma origem, direção ou
 * conclusão de circuito é inferida aqui. Ausência de MAC nunca é apresentada como falha.
 */

export const MAC_STATE_LABEL: Record<VsiMacCollectionState, string> = {
  COLLECTED: 'COLETADA',
  EMPTY: 'VAZIA',
  NOT_AUTHORIZED: 'NÃO AUTORIZADA',
  UNSUPPORTED: 'NÃO SUPORTADA',
  TIMEOUT: 'TEMPO ESGOTADO',
  TRUNCATED: 'TRUNCADA',
  NOT_RUN: 'NÃO EXECUTADA',
  ERROR: 'ERRO DE COLETA',
};

/** Nenhum estado usa o tom `error`: falha de coleta MAC não é falha do circuito. */
export function macStateTone(state: VsiMacCollectionState): Tone {
  switch (state) {
    case 'COLLECTED':
    case 'EMPTY':
      return 'ok';
    case 'TRUNCATED':
    case 'TIMEOUT':
    case 'ERROR':
      return 'attention';
    default:
      return 'neutral';
  }
}

export const MAC_RELATION_LABEL: Record<VsiMacRelation, string> = {
  AC_LOCAL_PW_REMOTE: 'AC no PE local · PW no PE remoto (peer = PE local)',
  PW_LOCAL_AC_REMOTE: 'PW no PE local (peer = PE remoto) · AC no PE remoto',
  PW_PEER_NOT_VERIFIED: 'AC de um lado e PW do outro; peer do PW não comparável',
  BOTH_AC: 'AC nos dois PEs (inconsistência)',
  BOTH_PW: 'PW nos dois PEs (inconsistência)',
  PW_PEER_MISMATCH: 'PW com peer diferente do outro PE (inconsistência)',
  UNKNOWN_SOURCE: 'Origem não identificada em um dos PEs',
};

export function macSyntaxLabel(table: VsiMacEndpointTable): string | null {
  const { release, status } = table.syntax;
  if (status === 'HOMOLOGATED') return null;
  return status === 'CANDIDATE'
    ? `Sintaxe ainda candidata na release ${release}: mesma família já capturada em outra release, sem captura real nesta. Confirmar a tabela contra o equipamento até a homologação.`
    : 'Release do PE não identificada nesta execução: sintaxe do comando MAC não confirmada.';
}

export const MAC_SOURCE_LABEL = { AC: 'AC', PW: 'PW', UNKNOWN: 'origem n/d' } as const;

export function macCountLabel(table: VsiMacEndpointTable): string {
  if (table.state === 'COLLECTED' || table.state === 'EMPTY') {
    const base = `${table.parsedCount} MAC${table.parsedCount === 1 ? '' : 's'} aprendido${table.parsedCount === 1 ? '' : 's'}`;
    return table.declaredTotal !== null && table.declaredTotal !== table.parsedCount
      ? `${base} (equipamento declarou ${table.declaredTotal})`
      : base;
  }
  if (table.state === 'TRUNCATED')
    return `incompleta: ${table.parsedCount} linha${table.parsedCount === 1 ? '' : 's'} reconhecida${table.parsedCount === 1 ? '' : 's'}${
      table.declaredTotal !== null ? ` de ${table.declaredTotal} declaradas` : ''
    }`;
  return 'quantidade indisponível';
}

export function macComparisonSummary(c: VsiMacComparison): string {
  if (c.state === 'NOT_AVAILABLE') return 'sem comparação (nenhuma tabela completa)';
  if (c.state === 'PARTIAL') return 'comparação parcial (somente uma tabela completa)';
  const base = `${c.common} em comum · ${c.onlyLocal} só no local · ${c.onlyRemote} só no remoto`;
  return c.inconsistencies.length
    ? `${base} · ${c.inconsistencies.length} possível${c.inconsistencies.length === 1 ? '' : 'is'} inconsistência${c.inconsistencies.length === 1 ? '' : 's'}`
    : base;
}

/** Texto quando a comparação não apontou nada: nunca sugere que MACs de origem não classificada foram verificados. */
export function macNoInconsistencyText(c: VsiMacComparison): string {
  return c.commonEntries.some((e) => e.relation === 'UNKNOWN_SOURCE' || e.relation === 'PW_PEER_NOT_VERIFIED')
    ? 'Nenhuma inconsistência apontada. Há MACs em comum com origem não classificada ou peer não comparável: neles a coerência NÃO foi avaliada.'
    : 'Nenhuma inconsistência de origem encontrada entre os MACs em comum.';
}

export interface MacSectionView {
  tone: Tone;
  summary: string;
}

export function buildMacSection(mac: VsiMacLearning): MacSectionView {
  const parts = mac.endpoints.map(
    (t) =>
      `${t.role === 'LOCAL' ? 'local' : 'remoto'}: ${
        t.state === 'COLLECTED' || t.state === 'EMPTY'
          ? `${t.parsedCount} MAC${t.parsedCount === 1 ? '' : 's'}`
          : MAC_STATE_LABEL[t.state].toLowerCase()
      }`,
  );
  const tones = mac.endpoints.map((t) => macStateTone(t.state));
  const tone: Tone =
    mac.comparison.inconsistencies.length > 0 || tones.includes('attention')
      ? 'attention'
      : tones.every((t) => t === 'ok')
        ? 'ok'
        : 'neutral';
  return { tone, summary: parts.join(' · ') };
}
