import { describe, expect, it } from 'vitest';
import {
  classifyCoverage,
  classifyProfile,
  createFastCoverageMonitor,
  type CoverageInput,
  type CoverageProfileInput,
} from './fast-coverage';

const NOW = Date.parse('2026-12-01T19:30:00Z');
const fresh = NOW - 4_000;
const stale = NOW - 3 * 3_600_000;

type Row = [mode: 'AUTO' | 'ALERT_ONLY', family: 'IPV4' | 'IPV6', iface: string, oper: 'UP' | 'DOWN', kind: 'OK' | 'TEL' | 'SNAP', snmp: boolean];

/**
 * Reconstituicao APROXIMADA de 28 perfis representativos da producao em 01/12 (16:20), com o AUTO ja
 * recuperado (os 11 AUTO + 17 dos 28 ALERT_ONLY): interface, estado operacional e motivo da ultima decisao.
 */
const PRODUCTION: Row[] = [
  ['AUTO', 'IPV4', '2519', 'UP', 'OK', true],
  ['AUTO', 'IPV4', '3011', 'DOWN', 'TEL', true],
  ['AUTO', 'IPV4', '3024', 'DOWN', 'TEL', true],
  ['AUTO', 'IPV4', '3043', 'DOWN', 'TEL', true],
  ['AUTO', 'IPV4', '3044', 'DOWN', 'SNAP', true],
  ['AUTO', 'IPV4', '3058', 'DOWN', 'TEL', true],
  ['AUTO', 'IPV4', '3066', 'DOWN', 'TEL', true],
  ['AUTO', 'IPV4', '3078', 'DOWN', 'SNAP', true],
  ['AUTO', 'IPV4', '3528', 'DOWN', 'TEL', true],
  ['AUTO', 'IPV4', '3534', 'UP', 'OK', true],
  ['AUTO', 'IPV4', '3962', 'DOWN', 'TEL', true],
  ['ALERT_ONLY', 'IPV4', '1052', 'DOWN', 'SNAP', true],
  ['ALERT_ONLY', 'IPV4', '1056', 'DOWN', 'TEL', true],
  ['ALERT_ONLY', 'IPV4', '2518', 'UP', 'SNAP', false],
  ['ALERT_ONLY', 'IPV4', '3013', 'DOWN', 'SNAP', true],
  ['ALERT_ONLY', 'IPV4', '3026', 'UP', 'SNAP', false],
  ['ALERT_ONLY', 'IPV4', '3030', 'UP', 'SNAP', false],
  ['ALERT_ONLY', 'IPV4', '3031', 'DOWN', 'SNAP', true],
  ['ALERT_ONLY', 'IPV4', '3042', 'DOWN', 'TEL', true],
  ['ALERT_ONLY', 'IPV4', '3065', 'DOWN', 'TEL', true],
  ['ALERT_ONLY', 'IPV4', '3973', 'UP', 'SNAP', false],
  ['ALERT_ONLY', 'IPV4', '501', 'DOWN', 'TEL', true],
  ['ALERT_ONLY', 'IPV4', '502', 'DOWN', 'TEL', true],
  ['ALERT_ONLY', 'IPV6', '2519', 'UP', 'OK', true],
  ['ALERT_ONLY', 'IPV6', '3026', 'UP', 'SNAP', false],
  ['ALERT_ONLY', 'IPV6', '3030', 'UP', 'SNAP', false],
  ['ALERT_ONLY', 'IPV6', '3534', 'UP', 'TEL', true],
  ['ALERT_ONLY', 'IPV6', '3973', 'UP', 'SNAP', false],
];

function profiles(decisionAt: number, rows: Row[] = PRODUCTION): CoverageProfileInput[] {
  return rows.map(([mode, family, iface, oper, kind, snmp], i) => ({
    profileId: `p${i}`,
    mode,
    enabled: true,
    interfaceName: `Eth-Trunk1.${iface}`,
    family,
    operStatus: oper,
    lastSnmpSampleAt: snmp ? NOW - 60_000 : null,
    decision: {
      at: decisionAt,
      outcome: kind === 'OK' ? 'NO_ACTION' : 'BLOCKED',
      reason: kind === 'OK' ? 'THRESHOLD_NOT_EXCEEDED' : kind === 'TEL' ? 'TELEMETRY_UNAVAILABLE' : 'SNAPSHOT_UNAVAILABLE',
    },
  }));
}

const healthy = (over: Partial<CoverageInput> = {}): CoverageInput => ({
  now: NOW,
  lease: { enabled: true, held: true, unheldForMs: null },
  engine: { running: true, lastTickAt: NOW - 2_000, intervalMs: 5_000 },
  snmpSamplesRecent: 4000,
  profiles: profiles(fresh),
  ...over,
});

describe('cobertura do AUTO/FAST', () => {
  it('producao hoje (AUTO recuperado): AUTO coberto, interfaces DOWN nao alertam, UP sem cobertura = WARNING', () => {
    const report = classifyCoverage(healthy());
    expect(report.counts.profiles).toBe(28);
    expect(report.counts.autoProfiles).toBe(11);
    expect(report.counts.autoEvaluated).toBe(2);
    expect(report.counts.autoUpNotCovered).toBe(0);
    expect(report.state).toBe('WARNING');
    expect(report.reasons).toEqual(['ALERT_ONLY_UP_NOT_COVERED']);
    // as 4 UP sem snapshot (nem SNMP) + 3534 IPv6 sem telemetria valida; nenhuma DOWN
    const downProblems = report.problems.filter((p) => p.category === 'DOWN_EXPECTED');
    expect(downProblems).toHaveLength(0);
    const upProblems = report.problems.filter((p) => p.category.startsWith('UP_'));
    expect(upProblems.map((p) => `${p.interfaceName}/${p.family}`).sort()).toEqual(
      [
        'Eth-Trunk1.2518/IPV4',
        'Eth-Trunk1.3026/IPV4',
        'Eth-Trunk1.3026/IPV6',
        'Eth-Trunk1.3030/IPV4',
        'Eth-Trunk1.3030/IPV6',
        'Eth-Trunk1.3534/IPV6',
        'Eth-Trunk1.3973/IPV4',
        'Eth-Trunk1.3973/IPV6',
      ].sort(),
    );
    // UP sem amostra SNMP e distinguido de UP sem snapshot
    expect(report.problems.find((p) => p.interfaceName.endsWith('.2518'))?.category).toBe('UP_NO_SNMP');
    expect(report.problems.find((p) => p.interfaceName.endsWith('.3534') && p.family === 'IPV6')?.category).toBe(
      'UP_NO_TELEMETRY',
    );
  });

  it('INCIDENTE 01/12: lease perdida ha 13 h e nenhuma decisao recente => CRITICAL com os dois motivos', () => {
    const report = classifyCoverage(
      healthy({
        lease: { enabled: true, held: false, unheldForMs: 13 * 3_600_000 },
        profiles: profiles(stale),
        engine: { running: true, lastTickAt: NOW - 1_000, intervalMs: 5_000 }, // o motor "gira", mas devolve []
      }),
    );
    expect(report.state).toBe('CRITICAL');
    expect(report.reasons).toEqual(expect.arrayContaining(['LEASE_NOT_HELD', 'NO_PROFILE_EVALUATED']));
    expect(report.lastDecisionAgeMs).toBeGreaterThan(3_000_000);
  });

  it('sem lease por pouco tempo (readquirindo) e so WARNING; passado o prazo vira CRITICAL', () => {
    const brief = classifyCoverage(healthy({ lease: { enabled: true, held: false, unheldForMs: 20_000 } }));
    expect(brief.reasons).toContain('LEASE_NOT_HELD');
    expect(brief.state).toBe('WARNING');
    const long = classifyCoverage(healthy({ lease: { enabled: true, held: false, unheldForMs: 120_000 } }));
    expect(long.state).toBe('CRITICAL');
  });

  it('AUTO em interface UP sem cobertura e CRITICAL; o mesmo em interface DOWN nao e falha', () => {
    const base = PRODUCTION.filter((r) => r[0] === 'ALERT_ONLY' && r[3] === 'DOWN');
    const upAuto = classifyCoverage(healthy({ profiles: profiles(fresh, [['AUTO', 'IPV4', '3000', 'UP', 'SNAP', true], ...base]) }));
    expect(upAuto.state).toBe('CRITICAL');
    expect(upAuto.reasons).toContain('AUTO_UP_NOT_COVERED');
    const downAuto = classifyCoverage(healthy({ profiles: profiles(fresh, [['AUTO', 'IPV4', '3000', 'DOWN', 'TEL', true], ['AUTO', 'IPV4', '3001', 'UP', 'OK', true], ...base]) }));
    expect(downAuto.reasons).not.toContain('AUTO_UP_NOT_COVERED');
    expect(downAuto.state).toBe('OK');
  });

  it('todas as interfaces DOWN: nao e falha do FAST', () => {
    const rows: Row[] = [
      ['AUTO', 'IPV4', '1', 'DOWN', 'TEL', true],
      ['ALERT_ONLY', 'IPV4', '2', 'DOWN', 'SNAP', true],
    ];
    const report = classifyCoverage(healthy({ profiles: profiles(fresh, rows) }));
    expect(report.state).toBe('OK');
    expect(report.counts.downExpected + report.counts.downNoSnapshot).toBe(2);
  });

  it('motor parado/travado e coleta SNMP zerada sao CRITICAL', () => {
    expect(classifyCoverage(healthy({ engine: { running: false, lastTickAt: NOW - 1_000, intervalMs: 5_000 } })).reasons).toContain('ENGINE_STALLED');
    expect(classifyCoverage(healthy({ engine: { running: true, lastTickAt: NOW - 5 * 60_000, intervalMs: 5_000 } })).state).toBe('CRITICAL');
    const snmp = classifyCoverage(healthy({ snmpSamplesRecent: 0 }));
    expect(snmp.reasons).toContain('SNMP_COLLECTION_DOWN');
    expect(snmp.state).toBe('CRITICAL');
    // medicao SNMP indisponivel (null) nao acusa
    expect(classifyCoverage(healthy({ snmpSamplesRecent: null })).reasons).not.toContain('SNMP_COLLECTION_DOWN');
  });

  it('perfil desabilitado ou em outro modo nao conta', () => {
    const list = profiles(fresh, [['AUTO', 'IPV4', '1', 'UP', 'SNAP', true]]);
    list[0]!.enabled = false;
    list.push({ ...list[0]!, profileId: 'x', enabled: true, mode: 'OFF' });
    const report = classifyCoverage(healthy({ profiles: list }));
    expect(report.counts.profiles).toBe(0);
    expect(report.state).toBe('OK');
  });

  it('classifyProfile: decisao velha de interface UP = NOT_EVALUATED; DOWN = DOWN_EXPECTED', () => {
    const p = profiles(stale, [['AUTO', 'IPV4', '1', 'UP', 'OK', true], ['AUTO', 'IPV4', '2', 'DOWN', 'OK', true]]);
    expect(classifyProfile(p[0]!, { now: NOW })).toBe('NOT_EVALUATED');
    expect(classifyProfile(p[1]!, { now: NOW })).toBe('DOWN_EXPECTED');
  });
});

describe('monitor de cobertura (log `auto: cobertura`)', () => {
  it('registra em nivel proporcional a gravidade e nunca falha em silencio', async () => {
    const logs: Array<{ level: string; message: string; meta: Record<string, unknown> }> = [];
    const logger = {
      info: (meta: Record<string, unknown>, message: string) => logs.push({ level: 'info', message, meta }),
      warn: (meta: Record<string, unknown>, message: string) => logs.push({ level: 'warn', message, meta }),
      error: (meta: Record<string, unknown>, message: string) => logs.push({ level: 'error', message, meta }),
    };
    let input: Omit<CoverageInput, 'now'> = healthy();
    let boom = false;
    const monitor = createFastCoverageMonitor({
      logger,
      now: () => NOW,
      collect: async () => {
        if (boom) throw new Error('banco fora');
        return input;
      },
    });
    await monitor.run();
    expect(logs.at(-1)).toMatchObject({ level: 'warn', message: 'auto: cobertura' });
    input = healthy({ lease: { enabled: true, held: false, unheldForMs: 999_999 }, profiles: profiles(stale) });
    await monitor.run();
    expect(logs.at(-1)).toMatchObject({ level: 'error', message: 'auto: cobertura' });
    expect((logs.at(-1)!.meta.coverage as { state: string }).state).toBe('CRITICAL');
    boom = true;
    await monitor.run();
    expect(logs.at(-1)).toMatchObject({ level: 'error' });
    expect(logs.at(-1)!.message).toContain('falha ao medir');
    expect(monitor.last()?.state).toBe('CRITICAL'); // mantem o ultimo relatorio conhecido
  });
});
