import { describe, expect, it, vi } from 'vitest';
import {
  ApiObservationMirrorReader,
  fastObserverMirrorConfig,
  type ApiObservationMirrorRow,
  type ApiObservationMirrorSource,
} from './fast-observation-mirror-reader';
import type {
  FastCounterReading,
  FastTrafficReader,
  FastTrafficTarget,
} from './fast-traffic-types';

const now = new Date('2026-12-18T15:00:00.000Z');

function target(overrides: Partial<FastTrafficTarget> = {}): FastTrafficTarget {
  return {
    deviceId: 'dev-1',
    interfaceId: 'if-1',
    ifIndex: 10,
    interfaceName: 'Eth-Trunk1',
    speedBps: 10_000_000_000n,
    profiles: [
      {
        profileId: 'p1',
        direction: 'rx',
        thresholdBps: 1_000_000_000n,
      },
    ],
    ...overrides,
  };
}

function row(overrides: Partial<ApiObservationMirrorRow> = {}): ApiObservationMirrorRow {
  return {
    deviceId: 'dev-1',
    interfaceId: 'if-1',
    ifIndex: 10n,
    interfaceName: 'Eth-Trunk1',
    requestStartedAt: new Date(now.getTime() - 4_900),
    collectedAt: new Date(now.getTime() - 4_000),
    inOctets: '12345678901234567890',
    outOctets: 9876543210n,
    uptimeTicks: '123456',
    discontinuityTicks: 0n,
    lastChangeTicks: '42',
    adminStatus: 1,
    operStatus: 1,
    speedBps: 10_000_000_000n,
    quality: 'VALID',
    ...overrides,
  };
}

function fallbackReader(): FastTrafficReader & { read: ReturnType<typeof vi.fn> } {
  return {
    read: vi.fn(async (targets: FastTrafficTarget[]): Promise<FastCounterReading[]> =>
      targets.map((t) => ({
        deviceId: t.deviceId,
        interfaceId: t.interfaceId,
        ifIndex: t.ifIndex,
        interfaceName: t.interfaceName,
        requestStartedAt: new Date(now.getTime() - 1_000),
        collectedAt: now,
        inOctets: 1n,
        outOctets: 2n,
        uptimeTicks: 3n,
        discontinuityTicks: 4n,
        lastChangeTicks: 5n,
        adminStatus: 1,
        operStatus: 1,
        speedBps: t.speedBps,
      })),
    ),
  };
}

function sourceWith(rowValue: ApiObservationMirrorRow | null): ApiObservationMirrorSource & {
  findLatest: ReturnType<typeof vi.fn>;
} {
  return { findLatest: vi.fn(async () => rowValue) };
}

describe('ApiObservationMirrorReader', () => {
  it('usa a amostra fresca da API sem executar GET SNMP', async () => {
    const fallback = fallbackReader();
    const source = sourceWith(row());
    const reader = new ApiObservationMirrorReader(source, fallback, {
      maxAgeMs: 20_000,
      now: () => now,
    });
    const readings = await reader.read([target()]);
    expect(fallback.read).not.toHaveBeenCalled();
    expect(source.findLatest).toHaveBeenCalledWith('if-1');
    expect(readings).toHaveLength(1);
    expect(readings[0]).toMatchObject({
      deviceId: 'dev-1',
      interfaceId: 'if-1',
      ifIndex: 10,
      interfaceName: 'Eth-Trunk1',
      requestStartedAt: new Date(now.getTime() - 4_900),
      collectedAt: new Date(now.getTime() - 4_000),
      inOctets: 12345678901234567890n,
      outOctets: 9876543210n,
      uptimeTicks: 123456n,
      discontinuityTicks: 0n,
      lastChangeTicks: 42n,
      adminStatus: 1,
      operStatus: 1,
      speedBps: 10_000_000_000n,
    });
    expect(reader.status()).toMatchObject({ hits: 1, fallbacks: 0 });
  });

  it('reaproveita a amostra quando ela tem até o limite de idade configurado', async () => {
    const fallback = fallbackReader();
    const reader = new ApiObservationMirrorReader(
      sourceWith(
        row({
          requestStartedAt: new Date(now.getTime() - 24_900),
          collectedAt: new Date(now.getTime() - 20_000),
        }),
      ),
      fallback,
      { maxAgeMs: 20_000, now: () => now },
    );
    await reader.read([target()]);
    expect(fallback.read).not.toHaveBeenCalled();
  });

  it('cai para o leitor SNMP quando a amostra está velha', async () => {
    const fallback = fallbackReader();
    const reader = new ApiObservationMirrorReader(
      sourceWith(
        row({
          requestStartedAt: new Date(now.getTime() - 24_901),
          collectedAt: new Date(now.getTime() - 20_001),
        }),
      ),
      fallback,
      { maxAgeMs: 20_000, now: () => now },
    );
    const readings = await reader.read([target()]);
    expect(fallback.read).toHaveBeenCalledTimes(1);
    expect(readings[0]!.inOctets).toBe(1n);
    expect(reader.status()).toMatchObject({ hits: 0, fallbacks: 1, lastFallbackReason: 'MIRROR_STALE' });
  });

  it.each([
    ['deviceId', { deviceId: 'other-device' }, 'IDENTITY_MISMATCH'],
    ['interfaceId', { interfaceId: 'other-interface' }, 'IDENTITY_MISMATCH'],
    ['ifIndex', { ifIndex: 11n }, 'IDENTITY_MISMATCH'],
    ['interfaceName', { interfaceName: 'Eth-Trunk2' }, 'IDENTITY_MISMATCH'],
    ['quality inválida', { quality: 'INVALID_COUNTER' }, 'MIRROR_QUALITY_INVALID_COUNTER'],
    ['timestamp futuro', { collectedAt: new Date(now.getTime() + 6_000) }, 'MIRROR_FUTURE'],
    ['intervalo invertido', { requestStartedAt: new Date(now.getTime() + 1_000) }, 'INVALID_MIRROR_INTERVAL'],
  ])('cai para SNMP em divergência de %s', async (_name, overrides, reason) => {
    const fallback = fallbackReader();
    const reader = new ApiObservationMirrorReader(sourceWith(row(overrides)), fallback, {
      maxAgeMs: 20_000,
      now: () => now,
    });
    await reader.read([target()]);
    expect(fallback.read).toHaveBeenCalledTimes(1);
    expect(reader.status().lastFallbackReason).toBe(reason);
  });

  it('cai integralmente para SNMP quando qualquer interface do lote não tem espelho', async () => {
    const fallback = fallbackReader();
    const source = {
      findLatest: vi.fn(async (id: string) => (id === 'if-1' ? row() : null)),
    };
    const reader = new ApiObservationMirrorReader(source, fallback, {
      maxAgeMs: 20_000,
      now: () => now,
    });
    const targets = [
      target(),
      target({ interfaceId: 'if-2', ifIndex: 11, interfaceName: 'Eth-Trunk2' }),
    ];
    await reader.read(targets);
    expect(fallback.read).toHaveBeenCalledWith(targets);
    expect(reader.status()).toMatchObject({ hits: 0, fallbacks: 1, lastFallbackReason: 'MIRROR_MISSING' });
  });

  it('cai para SNMP quando o banco de origem está indisponível', async () => {
    const fallback = fallbackReader();
    const source: ApiObservationMirrorSource = {
      findLatest: vi.fn(async () => {
        throw new Error('database offline');
      }),
    };
    const reader = new ApiObservationMirrorReader(source, fallback, {
      maxAgeMs: 20_000,
      now: () => now,
    });
    const readings = await reader.read([target()]);
    expect(fallback.read).toHaveBeenCalledTimes(1);
    expect(readings).toHaveLength(1);
    expect(reader.status().lastFallbackReason).toBe('SOURCE_UNAVAILABLE');
  });

  it('não mascara contador inválido vindo do espelho', async () => {
    const fallback = fallbackReader();
    const reader = new ApiObservationMirrorReader(
      sourceWith(row({ inOctets: '-1' })),
      fallback,
      { maxAgeMs: 20_000, now: () => now },
    );
    await reader.read([target()]);
    expect(fallback.read).toHaveBeenCalledTimes(1);
    expect(reader.status().lastFallbackReason).toBe('INVALID_MIRROR_ROW');
  });

  it('preserva a validação de lote do contrato FastTrafficReader', async () => {
    const fallback = fallbackReader();
    fallback.read.mockRejectedValueOnce(new Error('INVALID_BATCH'));
    const reader = new ApiObservationMirrorReader(sourceWith(row()), fallback, {
      maxAgeMs: 20_000,
      now: () => now,
    });
    const targets = [
      target(),
      target({ deviceId: 'dev-2', interfaceId: 'if-2', ifIndex: 11 }),
    ];
    await expect(reader.read(targets)).rejects.toThrow('INVALID_BATCH');
    expect(reader.status().hits).toBe(0);
  });

  it('mantém o espelho habilitado por padrão e aceita desligamento explícito', () => {
    expect(fastObserverMirrorConfig({})).toEqual({ enabled: true, maxAgeMs: 20_000 });
    expect(fastObserverMirrorConfig({ MITIGATION_FAST_OBSERVER_MIRROR_ENABLED: 'off' })).toEqual({
      enabled: false,
      maxAgeMs: 20_000,
    });
    expect(fastObserverMirrorConfig({ MITIGATION_FAST_OBSERVER_MIRROR_MAX_AGE_MS: '15000' })).toEqual({
      enabled: true,
      maxAgeMs: 15_000,
    });
    expect(fastObserverMirrorConfig({ MITIGATION_FAST_OBSERVER_MIRROR_MAX_AGE_MS: 'invalido' })).toEqual({
      enabled: true,
      maxAgeMs: 20_000,
    });
  });
});
