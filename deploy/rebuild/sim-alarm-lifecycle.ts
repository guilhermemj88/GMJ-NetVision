/**
 * Simulacao READ-ONLY da correcao do ciclo de vida sobre os dados reais da
 * IMPLANTAR. Nenhuma escrita: os repositorios apenas capturam as chamadas.
 * Entrada: /tmp/sim/*.json (extraidos com SELECT via psql).
 */
import { readFileSync } from 'node:fs';
import { AlarmEngine } from '../../apps/api/src/application/alarm-engine';
import { parseOpticalThresholdsV1 } from '../../apps/api/src/infrastructure/topology/optical-thresholds';

const INPUT_DIR = process.env.SIM_INPUT_DIR ?? '/tmp/sim';
const load = (name: string): any => JSON.parse(readFileSync(`${INPUT_DIR}/${name}.json`, 'utf8'));

const alarms: any[] = load('alarms');
const samplesRaw: any[] = load('samples');
const interfacesRaw: any[] = load('interfaces');
const rules: any[] = load('rules');
const linkedIds: string[] = (load('linked') as any[]).map((row) => row.id).filter(Boolean);
const devices: any[] = load('devices');

const NOW = new Date();
const linked = new Set(linkedIds);
const deviceName = new Map<string, string>(devices.map((row) => [row.id, row.name]));
const ifaceById = new Map<string, any>(interfacesRaw.map((row) => [row.id, row]));

function toNetworkInterface(row: any): any {
  return {
    id: row.id,
    deviceId: row.deviceId,
    name: row.name,
    alias: row.alias ?? '',
    description: row.description ?? '',
    ifIndex: row.ifIndex,
    mac: row.mac ?? '',
    mtu: row.mtu ?? 1500,
    speedBps: row.speedBps === null ? null : Number(row.speedBps),
    adminStatus: row.adminStatus,
    operStatus: row.operStatus,
    rxBps: Number(row.rxBps ?? 0),
    txBps: Number(row.txBps ?? 0),
    rxUtilization: row.rxUtilization ?? 0,
    txUtilization: row.txUtilization ?? 0,
    rxErrors: row.rxErrors ?? 0,
    txErrors: row.txErrors ?? 0,
    rxDiscards: row.rxDiscards ?? 0,
    txDiscards: row.txDiscards ?? 0,
    rxPowerDbm: row.rxPowerDbm,
    txPowerDbm: row.txPowerDbm,
    opticalLanes: row.opticalLanes ?? null,
    opticalLaneSource: row.opticalLaneSource,
    opticalLanesUpdatedAt: row.opticalLanesUpdatedAt,
    opticalSource: row.opticalSource,
    opticalUpdatedAt: row.opticalUpdatedAt,
    dataSources: ['SNMP'],
  };
}

const allSamples = samplesRaw.map((row) => ({
  interfaceId: row.interfaceId,
  timestamp: new Date(row.timestamp),
  rxPowerDbm: row.rxPowerDbm,
  txPowerDbm: row.txPowerDbm,
  opticalLanes: Array.isArray(row.opticalLanes) ? row.opticalLanes : [],
}));

const thresholdsByDevice = new Map<string, any[]>();
for (const row of interfacesRaw) {
  const list = thresholdsByDevice.get(row.deviceId) ?? [];
  list.push({
    interfaceId: row.id,
    thresholds: parseOpticalThresholdsV1(row.opticalThresholds),
    source: row.opticalThresholdSource ?? null,
    updatedAt: row.opticalThresholdsUpdatedAt ? new Date(row.opticalThresholdsUpdatedAt) : null,
    refreshAfter: null,
  });
  thresholdsByDevice.set(row.deviceId, list);
}

const captured = {
  resolve: [] as Array<{ interfaceId: string; type: string; metricKey: string }>,
  open: [] as any[],
  escalate: [] as any[],
  notifyResolved: [] as any[],
};

const engine = new AlarmEngine({
  hosts: {
    getRecentInterfaceOpticalSamples: async (deviceId: string, since: Date) =>
      allSamples.filter(
        (sample) =>
          sample.timestamp.getTime() >= since.getTime() &&
          ifaceById.get(sample.interfaceId)?.deviceId === deviceId,
      ),
    getInterfaceOpticalThresholds: async (deviceId: string) =>
      thresholdsByDevice.get(deviceId) ?? [],
  } as any,
  alarms: {
    listOpenMetricAlarms: async (deviceId: string) =>
      alarms.filter((alarm) => alarm.deviceId === deviceId),
    findLinkedInterfaceIds: async (ids: string[]) => new Set(ids.filter((id) => linked.has(id))),
    resolveMetricAlarm: async (interfaceId: string, type: string, metricKey: string) => {
      captured.resolve.push({ interfaceId, type, metricKey });
      return true;
    },
    openMetricAlarm: async (input: any) => {
      captured.open.push(input);
      return { ...input, id: 'sim-opened' };
    },
    escalateMetricAlarm: async (id: string, input: any) => {
      captured.escalate.push({ id, ...input });
      return null;
    },
  } as any,
  rules: { listEnabled: async () => rules } as any,
  notifier: {
    notifyOpened: async () => undefined,
    notifyEscalated: async () => undefined,
    notifyResolved: async (alarm: any) => {
      captured.notifyResolved.push(alarm);
    },
  } as any,
  now: () => NOW,
});

async function main(): Promise<void> {
  const deviceIds = [...new Set(interfacesRaw.map((row) => row.deviceId))].sort();
  for (const deviceId of deviceIds) {
    const interfaces = interfacesRaw
      .filter((row) => row.deviceId === deviceId)
      .map(toNetworkInterface);
    await engine.processOpticalReadings({
      deviceId,
      deviceName: deviceName.get(deviceId) ?? deviceId,
      interfaces,
    } as any);
  }

  const resolvidos = new Set(
    captured.resolve.map((item) => `${item.interfaceId}|${item.metricKey}`),
  );

  const opticalRule = rules.find((rule) => rule.type === 'OPTICAL_RX_DEGRADATION');
  const recoveryProximity: number = opticalRule?.config?.recoveryProximityPercent ?? 85;
  const recoverySamples: number = opticalRule?.config?.recoverySamples ?? 3;

  const rows = alarms
    .map((alarm) => {
      const iface = ifaceById.get(alarm.interfaceId);
      const meta = alarm.metadata ?? {};
      const lane: number | null = typeof meta.lane === 'number' ? meta.lane : null;
      const samples = allSamples.filter((sample) => sample.interfaceId === alarm.interfaceId);
      // A recuperacao usa a janela WARNING quando ela existe (opticalProximityWindow),
      // e a janela HARD apenas como fallback. Medir contra a janela errada
      // superestima a recuperacao.
      const hardLow = typeof meta.rxLowAlarmDbm === 'number' ? meta.rxLowAlarmDbm : null;
      const hardHigh = typeof meta.rxHighAlarmDbm === 'number' ? meta.rxHighAlarmDbm : null;
      const warnLow = typeof meta.rxLowWarningDbm === 'number' ? meta.rxLowWarningDbm : null;
      const warnHigh = typeof meta.rxHighWarningDbm === 'number' ? meta.rxHighWarningDbm : null;
      const usaWarning = warnLow !== null && warnHigh !== null && warnLow < warnHigh;
      const low = usaWarning ? warnLow : hardLow;
      const high = usaWarning ? warnHigh : hardHigh;
      const janela = usaWarning ? 'WARNING' : 'HARD';

      let atual: number | null = null;
      if (lane === null) {
        atual = typeof iface?.rxPowerDbm === 'number' ? iface.rxPowerDbm : null;
      } else {
        const laneNow = (iface?.opticalLanes ?? []).find((item: any) => item.lane === lane);
        atual = typeof laneNow?.rxPowerDbm === 'number' ? laneNow.rxPowerDbm : null;
      }

      const proximidade =
        atual !== null && low !== null && high !== null && high !== low
          ? Math.round((((high - atual) / (high - low)) * 100) * 100) / 100
          : null;

      const resolved = resolvidos.has(`${alarm.interfaceId}|${alarm.metricKey}`);
      const proximidadeDe = (amostra: any): number | null => {
        let valor: number | null = null;
        if (lane === null) valor = typeof amostra.rxPowerDbm === 'number' ? amostra.rxPowerDbm : null;
        else {
          const item = (amostra.opticalLanes ?? []).find((entry: any) => entry.lane === lane);
          valor = typeof item?.rxPowerDbm === 'number' ? item.rxPowerDbm : null;
        }
        if (valor === null || low === null || high === null || high === low) return null;
        return Math.round((((high - valor) / (high - low)) * 100) * 100) / 100;
      };
      const serie = samples.slice(-4).map((amostra) => proximidadeDe(amostra));
      let diagnostico: string;
      if (resolved) {
        diagnostico = 'RESOLVIDO (recuperacao comprovada)';
      } else if (!samples.length) {
        diagnostico = 'permanece: sem amostra na janela';
      } else if (atual === null) {
        diagnostico = 'permanece: leitura atual indisponivel';
      } else if (proximidade !== null && proximidade > recoveryProximity) {
        diagnostico = `permanece: ainda degradado (${proximidade}% > ${recoveryProximity}%)`;
      } else {
        const boas = serie.filter((valor) => valor !== null && valor <= recoveryProximity).length;
        diagnostico =
          `permanece: recuperacao em curso (${boas} de ${recoverySamples} amostras boas na cauda)`;
      }

      return {
        device: deviceName.get(alarm.deviceId) ?? alarm.deviceId,
        interfaceName: iface?.name ?? alarm.interfaceId,
        metricKey: alarm.metricKey,
        lane,
        noMapa: linked.has(alarm.interfaceId),
        rxNoAlarme: typeof meta.rxPowerDbm === 'number' ? meta.rxPowerDbm : null,
        lowAlarm: low,
        highAlarm: high,
        janela,
        rxAtual: atual,
        proximidade,
        serie,
        amostras: samples.length,
        resolved,
        diagnostico,
      };
    })
    .sort((a, b) => Number(b.resolved) - Number(a.resolved) || a.device.localeCompare(b.device));

  const dentro = rows.filter((row) => row.noMapa);
  const fora = rows.filter((row) => !row.noMapa);

  console.log('');
  console.log('=== SIMULACAO COM DADOS REAIS (somente leitura) ===');
  console.log(`  instante da simulacao : ${NOW.toISOString()}`);
  console.log(`  alarmes otc. ativos   : ${alarms.length}`);
  console.log(`  dentro do mapa        : ${dentro.length}`);
  console.log(`  fora do mapa          : ${fora.length}`);
  console.log(`  regra                 : recoveryProximityPercent=${recoveryProximity} recoverySamples=${recoverySamples}`);
  console.log('');
  console.log(`  SERIAM RESOLVIDOS     : ${rows.filter((row) => row.resolved).length}`);
  console.log(`  PERMANECEM ATIVOS     : ${rows.filter((row) => !row.resolved).length}`);
  console.log(`  escaladas (nao deve)  : ${captured.escalate.length}`);
  console.log(`  novos alarmes (nao deve): ${captured.open.length}`);
  console.log('');
  console.log('  --- por situacao no mapa ---');
  for (const [rotulo, grupo] of [['FORA do mapa', fora], ['DENTRO do mapa', dentro]] as const) {
    const sim = grupo.filter((row) => row.resolved).length;
    const nao = grupo.length - sim;
    console.log(`  ${rotulo.padEnd(16)} ${String(grupo.length).padStart(3)} alarmes | resolveria ${sim} | mantem ${nao}`);
  }
  console.log('');
  const largura = 30;
  console.log('  ' + 'EQUIPAMENTO / INTERFACE'.padEnd(largura + 12) + 'KEY'.padEnd(12) + 'MAPA'.padEnd(7) + 'RX ALARME'.padStart(10) + 'RX ATUAL'.padStart(10) + 'PROX%'.padStart(8) + ' JANELA'.padEnd(8) + 'AMOSTRA  RESULTADO');
    for (const row of rows) {
    const nome = `${row.device} :: ${row.interfaceName}`;
    console.log(
      '  ' +
        nome.slice(0, largura + 11).padEnd(largura + 12) +
        String(row.metricKey).padEnd(12) +
        (row.noMapa ? 'sim' : 'NAO').padEnd(7) +
        String(row.rxNoAlarme ?? '-').padStart(10) +
        String(row.rxAtual ?? '-').padStart(10) +
        String(row.proximidade ?? '-').padStart(8) +
        String(row.janela).padEnd(8) +
        String(row.amostras).padStart(6) +
        '  ' +
        row.diagnostico,
    );
  }
  console.log('');
  console.log('  --- cauda das ultimas 4 amostras (% na janela de recuperacao; <= 85 = recuperado) ---');
  for (const row of rows.filter((item) => !item.resolved)) {
    const nome = `${row.device} :: ${row.interfaceName} ${row.metricKey}`;
    console.log('  ' + nome.slice(0, 62).padEnd(64) + row.serie.map((v) => String(v ?? '-')).join('  '));
  }
  console.log('');
  console.log('  --- o que a correcao NAO faria sozinha ---');
  const pendentes = rows.filter((row) => !row.resolved);
  const aindaDegradados = pendentes.filter((row) => row.proximidade !== null && row.proximidade > recoveryProximity);
  const emCurso = pendentes.filter((row) => row.proximidade !== null && row.proximidade <= recoveryProximity);
  const semDados = pendentes.filter((row) => row.proximidade === null);
  console.log(`  ainda degradados (mantem ativo)         : ${aindaDegradados.length}`);
  console.log(`  recuperacao em curso (resolve em ~15min): ${emCurso.length}`);
  console.log(`  sem dados para decidir                  : ${semDados.length}`);
}

main().catch((error) => {
  console.error('FALHA NA SIMULACAO:', error);
  process.exit(1);
});
