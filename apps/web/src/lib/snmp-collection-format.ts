/** Formatação/rotulagem da coleta SNMP seletiva (pura, partilhada pela UI e pelos testes). */
import type { SnmpCollectionSource } from '@gmj/shared';

export function formatCadenceSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  return `${Math.round(seconds)} s`;
}

export function snmpCollectionSourceLabel(source: SnmpCollectionSource): string {
  switch (source) {
    case 'INTERFACE':
      return 'Interface';
    case 'DEVICE':
      return 'Equipamento';
    case 'GLOBAL':
      return 'Global';
    default:
      return 'Padrão';
  }
}

/** Converte o valor do `<select>` em cadência: `''` = remover override (voltar a herdar). */
export function parseCadenceSelectValue(value: string): number | null {
  if (value === '') return null;
  const numeric = Number(value);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : null;
}

export function cadenceSelectValue(seconds: number | null | undefined): string {
  return seconds === null || seconds === undefined ? '' : String(seconds);
}

/** Idade relativa da última amostra (indisponibilidade explícita quando não há dado). */
export function formatSampleAge(lastSampleAt: string | null, nowMs = Date.now()): string {
  if (!lastSampleAt) return 'sem amostra';
  const stamp = Date.parse(lastSampleAt);
  if (!Number.isFinite(stamp)) return 'horário inválido';
  const ageSeconds = Math.max(0, Math.floor((nowMs - stamp) / 1000));
  if (ageSeconds < 60) return 'agora';
  if (ageSeconds < 3600) return `${Math.floor(ageSeconds / 60)} min atrás`;
  if (ageSeconds < 86_400) return `${Math.floor(ageSeconds / 3600)} h atrás`;
  return `${Math.floor(ageSeconds / 86_400)} d atrás`;
}

/** Aviso quando a cadência observada está acima do perfil configurado (ex.: coleta atrasada/parada). */
export function observedCadenceWarning(effectiveSeconds: number, observedSeconds: number | null): string | null {
  if (observedSeconds === null || !Number.isFinite(observedSeconds)) return null;
  if (observedSeconds > effectiveSeconds * 1.5) {
    return `observado ${Math.round(observedSeconds)} s > configurado ${effectiveSeconds} s`;
  }
  return null;
}
