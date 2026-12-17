import { describe, expect, it } from 'vitest';
import { PHYSICAL_CATALOG } from '../physical-catalog';
import { loadPhysicalCatalog } from '../physical-catalog-yaml';
import { boardTemplateTokenSources, matchBoardTemplate, normalizeBoardToken } from './board-template-match';

const catalog = loadPhysicalCatalog(PHYSICAL_CATALOG);
const x15 = catalog.entries.find((entry) => entry.catalogKey === 'huawei-ma5800-x15')!;
const sources = boardTemplateTokenSources(x15.modules);

describe('matching board → template (determinístico, catálogo real)', () => {
  it('K/L/M/N: as 4 placas reais casam EXACT — MPLB via name porque a OLT publica modelName=SCU', () => {
    expect(matchBoardTemplate({ name: 'H907CGHF', modelName: 'H907CGHF' }, sources)).toMatchObject({
      kind: 'EXACT',
      templateKey: 'huawei-h907cghf',
      matchStage: 'modelName→partNumber',
    });
    expect(matchBoardTemplate({ name: 'H906CGHF', modelName: 'H906CGHF' }, sources)).toMatchObject({
      kind: 'EXACT',
      templateKey: 'huawei-h906cghf',
    });
    expect(matchBoardTemplate({ name: 'H907MPLB', modelName: 'SCU' }, sources)).toMatchObject({
      kind: 'EXACT',
      templateKey: 'huawei-h907mplb',
      matchStage: 'name→partNumber',
    });
    expect(matchBoardTemplate({ name: 'H903PILA', modelName: 'H903PILA' }, sources)).toMatchObject({
      kind: 'EXACT',
      templateKey: 'huawei-h903pila',
    });
  });

  it('O: board sem template → UNKNOWN, nada inventado', () => {
    expect(matchBoardTemplate({ name: 'H90ZZZZ', modelName: 'H90ZZZZ' }, sources)).toEqual({
      kind: 'UNKNOWN',
      templateKey: null,
      matchStage: null,
      candidates: [],
    });
  });

  it('não faz match por substring de descrição/identidade parcial', () => {
    expect(
      matchBoardTemplate({ name: '16-port Advanced XG-PON board', modelName: 'CGHF' }, sources).kind,
    ).toBe('UNKNOWN');
  });

  it('P: dois candidatos no mesmo estágio → AMBIGUOUS (nunca vira instalação)', () => {
    const ambiguous = [
      ...sources,
      { key: 'huawei-h907cghf-copy', partNumber: 'H907CGHF', model: 'H907CGHF', aliases: [] },
    ];
    const result = matchBoardTemplate({ name: 'H907CGHF', modelName: 'H907CGHF' }, ambiguous);
    expect(result.kind).toBe('AMBIGUOUS');
    expect(result.templateKey).toBeNull();
    expect(result.candidates).toEqual(['huawei-h907cghf', 'huawei-h907cghf-copy']);
  });

  it('alias declarado explicitamente → ALIAS', () => {
    const withAlias = [
      { key: 'huawei-h907cghf', partNumber: 'H907CGHF', model: null, aliases: ['CGHF-16'] },
    ];
    expect(matchBoardTemplate({ name: 'CGHF-16', modelName: '' }, withAlias)).toMatchObject({
      kind: 'ALIAS',
      templateKey: 'huawei-h907cghf',
      matchStage: 'name→alias',
    });
  });

  it('normalização: trim + caixa alta', () => {
    expect(normalizeBoardToken(' h907cghf ')).toBe('H907CGHF');
    expect(normalizeBoardToken(null)).toBe('');
  });
});
