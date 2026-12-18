import { describe, expect, it } from 'vitest';
import {
  buildIncidentCtes,
  parseRecoveryArgs,
  RECOVERY_REASON_FALLBACK,
  RECOVERY_REASON_POST_BASELINE,
  RECOVERY_REASON_POST_INVALID,
  RECOVERY_REASON_SENTINEL,
  recoveryCapabilities,
} from './recover-snmp-counter-incident';

describe('recover-snmp-counter-incident', () => {
  it('default é dry-run e preserva janelas do incidente', () => {
    const args = parseRecoveryArgs([], { NETVISION_OPERATOR: 'IMPLANTAR' });
    expect(args).toMatchObject({
      apply: false,
      installation: 'IMPLANTAR',
      operator: 'IMPLANTAR',
      incidentFrom: '2026-12-18T14:30:00.000',
      incidentTo: '2026-12-18T16:00:00.000',
      lookaheadTo: '2026-12-18T17:00:00.000',
      reaggregateFrom: '2026-12-18T14:00:00.000',
      reaggregateTo: '2026-12-18T16:00:00.000',
      json: false,
    });
  });

  it('aceita --apply somente com flag explícita e não herda operadora errada', () => {
    const args = parseRecoveryArgs(
      ['--apply', '--installation=IMPLANTAR', '--operator=VNT', '--json'],
      { NETVISION_OPERATOR: 'SPEEDYWAY' },
    );
    expect(args).toMatchObject({
      apply: true,
      installation: 'IMPLANTAR',
      operator: 'VNT',
      json: true,
    });
  });

  it('mantém critérios determinísticos e parâmetros fixos no CTE do incidente', () => {
    const sql = buildIncidentCtes();
    expect(sql).toContain('<= 4294967295');
    expect(sql).toContain('lag(m."inOctets") OVER (PARTITION BY m."interfaceId"');
    expect(sql).toContain('$1::timestamp');
    expect(sql).toContain('$2::timestamp');
    expect(sql).toContain('$3::timestamp');
    expect(sql).toContain('$4::timestamp');
    expect(sql).toContain('$5::timestamp');
    for (const reason of [
      RECOVERY_REASON_FALLBACK,
      RECOVERY_REASON_SENTINEL,
      RECOVERY_REASON_POST_BASELINE,
      RECOVERY_REASON_POST_INVALID,
    ]) {
      expect(sql).toContain(reason);
    }
    expect(sql).not.toMatch(/\bDELETE\b|\bDROP\b|\bTRUNCATE\b/i);
  });

  it('detecta ausência da migration antes de permitir apply', async () => {
    const query = async () => [
      { has_quarantine: false, has_backup: false, has_audit: false },
    ];
    await expect(recoveryCapabilities(query as never)).resolves.toEqual({
      hasQuarantine: false,
      hasHourlyBackup: false,
      hasRecoveryRun: false,
    });
  });
});
