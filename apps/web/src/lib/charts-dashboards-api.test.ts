import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChartsApiError } from './charts-api';
import {
  ChartDashboardConflictError,
  ChartDashboardInvalidError,
  chartDashboardFileName,
  deleteChartDashboard,
  updateChartDashboard,
  validateChartDashboardDraft,
} from './charts-dashboards-api';

const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('cliente de dashboards guardados', () => {
  it('409 de versão vira erro de conflito com a versão atual', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(409, { code: 'CHARTS_DASHBOARD_VERSION_CONFLICT', message: 'outra sessão', currentVersion: 4 })));
    const error = await updateChartDashboard('d1', { version: 3, title: 'x' }).catch((caught) => caught);
    expect(error).toBeInstanceOf(ChartDashboardConflictError);
    expect(error).toMatchObject({ status: 409, currentVersion: 4 });
  });

  it('409 de operadora continua erro comum (não é conflito de versão)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(409, { code: 'OPERATOR_SCOPE_VIOLATION', message: 'outra operadora' })));
    const error = await updateChartDashboard('d1', { version: 1 }).catch((caught) => caught);
    expect(error).toBeInstanceOf(ChartsApiError);
    expect(error).not.toBeInstanceOf(ChartDashboardConflictError);
  });

  it('400 com problemas mantém só caminho e mensagem', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(400, { code: 'CHARTS_DASHBOARD_INVALID', message: 'inválido', issues: [{ path: '$.panels', message: 'De 1 a 24 painéis.' }, { bad: true }] })));
    const error = await validateChartDashboardDraft({}).catch((caught) => caught);
    expect(error).toBeInstanceOf(ChartDashboardInvalidError);
    expect(error.issues).toEqual([{ path: '$.panels', message: 'De 1 a 24 painéis.' }]);
  });

  it('DELETE envia a versão, aceita 204 e codifica o id', async () => {
    const fetchMock = vi.fn(async () => json(204, null));
    vi.stubGlobal('fetch', fetchMock);
    await expect(deleteChartDashboard('a/b', 7)).resolves.toBeUndefined();
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain('/api/charts/v1/dashboards/a%2Fb?version=7');
  });

  it('nome de arquivo da exportação é seguro', () => {
    expect(chartDashboardFileName({ uid: 'uplinks-vta-1a2b' })).toBe('dashboard-uplinks-vta-1a2b.json');
    expect(chartDashboardFileName({ uid: '../../etc' })).toBe('dashboard-etc.json');
  });
});
