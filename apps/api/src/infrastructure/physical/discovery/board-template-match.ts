import type { PhysicalCatalogModule } from '@gmj/shared';

/**
 * Matching determinístico board observada → template do catálogo.
 *
 * Ordem fixa (sem fuzzy, sem regex arbitrária, sem `includes("CGHF")`):
 * 1. `modelName` observado × `partNumber` do template;
 * 2. `modelName` observado × `model` do template;
 * 3. `name` observado × `partNumber` do template;
 * 4. `name` observado × `model` do template;
 * 5. aliases declarados explicitamente no template.
 *
 * Dois candidatos no mesmo estágio nunca "escolhem um": viram `AMBIGUOUS`.
 */
export type BoardMatchKind = 'EXACT' | 'ALIAS' | 'UNKNOWN' | 'AMBIGUOUS';

export interface BoardIdentityInput {
  name: string;
  modelName: string;
  descr?: string | null;
}

export interface BoardTemplateTokenSource {
  key: string;
  partNumber: string | null;
  model: string | null;
  aliases: readonly string[];
}

export interface BoardTemplateMatch {
  kind: BoardMatchKind;
  templateKey: string | null;
  /** ex.: `modelName→partNumber`, `name→alias`. */
  matchStage: string | null;
  candidates: string[];
}

export function normalizeBoardToken(value: string | null | undefined): string {
  return (value ?? '').trim().toUpperCase();
}

export function boardTemplateTokenSources(
  modules: readonly PhysicalCatalogModule[],
): BoardTemplateTokenSource[] {
  return modules.map((module) => ({
    key: module.key,
    partNumber: normalizeBoardToken(module.partNumber) || null,
    model: normalizeBoardToken(module.model) || null,
    // o catálogo atual não declara aliases de módulo; o estágio fica pronto
    // para quando declarar (tests cobrem o caminho ALIAS com fonte explícita).
    aliases: [],
  }));
}

interface MatchStage {
  observed: 'modelName' | 'name';
  token: 'partNumber' | 'model';
}

const MATCH_STAGES: readonly MatchStage[] = [
  { observed: 'modelName', token: 'partNumber' },
  { observed: 'modelName', token: 'model' },
  { observed: 'name', token: 'partNumber' },
  { observed: 'name', token: 'model' },
];

function resolveStage(
  sources: readonly BoardTemplateTokenSource[],
  stage: MatchStage,
  value: string,
): BoardTemplateMatch | null {
  const keys = [...new Set(sources.filter((source) => source[stage.token] === value).map((source) => source.key))].sort();
  if (keys.length === 0) return null;
  const matchStage = `${stage.observed}→${stage.token}`;
  if (keys.length === 1) {
    return { kind: 'EXACT', templateKey: keys[0]!, matchStage, candidates: keys };
  }
  return { kind: 'AMBIGUOUS', templateKey: null, matchStage, candidates: keys };
}

export function matchBoardTemplate(
  identity: BoardIdentityInput,
  sources: readonly BoardTemplateTokenSource[],
): BoardTemplateMatch {
  const observedModel = normalizeBoardToken(identity.modelName);
  const observedName = normalizeBoardToken(identity.name);
  const values: Record<'modelName' | 'name', string> = {
    modelName: observedModel,
    name: observedName,
  };

  for (const stage of MATCH_STAGES) {
    const value = values[stage.observed];
    if (!value) continue;
    const resolved = resolveStage(sources, stage, value);
    if (resolved) return resolved;
  }

  for (const observed of ['modelName', 'name'] as const) {
    const value = values[observed];
    if (!value) continue;
    const keys = [...new Set(sources.filter((source) => source.aliases.includes(value)).map((source) => source.key))].sort();
    if (keys.length === 1) {
      return { kind: 'ALIAS', templateKey: keys[0]!, matchStage: `${observed}→alias`, candidates: keys };
    }
    if (keys.length > 1) {
      return { kind: 'AMBIGUOUS', templateKey: null, matchStage: `${observed}→alias`, candidates: keys };
    }
  }

  return { kind: 'UNKNOWN', templateKey: null, matchStage: null, candidates: [] };
}
