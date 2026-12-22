import type { HostRecord, NetworkInterface, SourceConnectionState } from '@gmj/shared';
import type { HostRepository } from '../persistence/host-repository';
import {
  type HuaweiOpticalReading,
  HuaweiVrpDriver,
  huaweiDiagnosisCommand,
  huaweiInterfaceTransceiverVerboseCommand,
  huaweiMultiLaneInterfaceName,
} from '../topology/huawei-vrp-driver';
import { hasHuaweiMultiLaneCapability } from '../topology/huawei-optical';
import { interfaceNameKeys, mergeSnmpAndSshInterfaces } from '../topology/interface-correlation';
import { SshClientImpl } from './ssh-client-impl';
import { SshHostBusyError, sshHostGateFor } from './ssh-host-gate';
import { isJuniperVendor, isMikroTikVendor, sshDiscoveryDriverFor } from './ssh-driver-select';
import { MIKROTIK_IDENTITY_COMMAND, parseRouterOsIdentity } from './mikrotik-routeros';

function hasValidLaneData(networkInterface: NetworkInterface): boolean {
  return hasHuaweiMultiLaneCapability(networkInterface.opticalLanes);
}

function hasFreshLaneData(
  networkInterface: NetworkInterface,
  collectedAfter?: Date,
): boolean {
  if (!hasValidLaneData(networkInterface)) return false;
  if (!collectedAfter) return true;
  if (!networkInterface.opticalLanesUpdatedAt) return false;
  const updatedAt = new Date(networkInterface.opticalLanesUpdatedAt);
  return Number.isFinite(updatedAt.getTime()) && updatedAt >= collectedAfter;
}

function hasFreshSnmpPower(
  networkInterface: NetworkInterface,
  snmpFreshAfter?: Date,
): boolean {
  const hasSnmpPower = networkInterface.opticalSource === 'SNMP'
    && (networkInterface.rxPowerDbm != null || networkInterface.txPowerDbm != null);
  if (!hasSnmpPower) return false;
  if (!snmpFreshAfter) return true;
  if (!networkInterface.opticalUpdatedAt) return false;
  const updatedAt = new Date(networkInterface.opticalUpdatedAt);
  return Number.isFinite(updatedAt.getTime()) && updatedAt >= snmpFreshAfter;
}

function hasFreshOpticalPower(
  networkInterface: NetworkInterface,
  collectedAfter?: Date,
): boolean {
  const hasPower = networkInterface.rxPowerDbm != null || networkInterface.txPowerDbm != null;
  if (!hasPower) return false;
  if (!collectedAfter) return true;
  if (!networkInterface.opticalUpdatedAt) return false;
  const updatedAt = new Date(networkInterface.opticalUpdatedAt);
  return Number.isFinite(updatedAt.getTime()) && updatedAt >= collectedAfter;
}

export class SshInterfaceService {
  constructor(private readonly repository: HostRepository) {}

  async testConnectivity(device: HostRecord): Promise<{
    state: Exclude<SourceConnectionState, 'CONFIGURED'>;
    message: string;
  }> {
    if (!device.sshEnabled || !device.ssh?.host) {
      return { state: 'DISABLED', message: 'SSH não está habilitado para este host' };
    }
    try {
      if (isMikroTikVendor(device.vendor)) return await this.testMikroTikConnectivity(device);
      const interfaces = await this.discoverInterfaces(device);
      return interfaces.length
        ? { state: 'CONNECTED', message: `SSH respondeu com ${interfaces.length} interfaces` }
        : { state: 'FAILED', message: 'SSH respondeu, mas não retornou interfaces válidas' };
    } catch (error) {
      if (error instanceof SshHostBusyError) {
        // Portao por host ocupado: NAO e falha de autenticacao, indisponibilidade ou timeout — e estado
        // de execucao. Sobe 429 (statusCode lido pelo Fastify) para nao gravar saude da fonte como FAILED.
        const busy = new Error('Equipamento ocupado por outra leitura SSH; saude da fonte nao avaliada') as Error & {
          statusCode: number;
          code: string;
        };
        busy.statusCode = 429;
        busy.code = 'SSH_READ_BUSY';
        throw busy;
      }
      const message = error instanceof Error ? error.message : 'SSH transport failed';
      if (message.toLowerCase().includes('authentication')) return { state: 'AUTH_INVALID', message };
      if (message.toLowerCase().includes('timeout')) return { state: 'TIMEOUT', message };
      if (message.toLowerCase().includes('unreachable')) return { state: 'UNREACHABLE', message };
      return { state: 'FAILED', message };
    }
  }

  /**
   * RouterOS nao tem shell utilizavel pelo ssh2: o teste usa o canal `exec`
   * com um comando read-only (`system identity print`) e confirma a resposta.
   */
  private async testMikroTikConnectivity(device: HostRecord): Promise<{
    state: Exclude<SourceConnectionState, 'CONFIGURED'>;
    message: string;
  }> {
    if (!device.ssh?.host || !device.ssh.username) throw new Error('SSH credential not configured');
    const credentials = await this.repository.getDecryptedSshCredentials(device.id);
    if (!credentials?.password) throw new Error('SSH credential not configured');
    const client = new SshClientImpl({
      port: device.ssh.port,
      username: device.ssh.username,
      password: credentials.password,
    });
    const result = await client.executeExec(device.ssh.host, MIKROTIK_IDENTITY_COMMAND);
    const identity = result.exitCode === 0 ? parseRouterOsIdentity(result.stdout) : null;
    if (!identity) throw new Error('SSH respondeu, mas o RouterOS não retornou a identidade');
    return { state: 'CONNECTED', message: `SSH RouterOS respondeu (identidade: ${identity.name})` };
  }

  /**
   * SOMENTE metadata: `display interface description` + merge. Nunca coleta
   * optica (nem `display transceiver verbose` nem diagnosis por interface):
   * quem chama decide se o custo do DDM se justifica (ex.: DESCOBRIR CLIENTES).
   */
  async enrichInterfaceMetadata(
    device: HostRecord,
    snmpInterfaces: NetworkInterface[],
  ): Promise<NetworkInterface[]> {
    const sshInterfaces = await this.discoverInterfaces(device);
    if (!sshInterfaces.length) throw new Error('SSH interface discovery returned no valid interfaces');
    return mergeSnmpAndSshInterfaces(snmpInterfaces, sshInterfaces);
  }

  async enrichInterfaces(
    device: HostRecord,
    snmpInterfaces: NetworkInterface[],
  ): Promise<NetworkInterface[]> {
    const merged = await this.enrichInterfaceMetadata(device, snmpInterfaces);

    // Fallback is evaluated per interface. SNMP data on one port must not stop
    // SSH from filling a different port that has no DDM through SNMP.
    return this.enrichOpticalPower(device, merged);
  }

  async enrichOpticalPower(
    device: HostRecord,
    interfaces: NetworkInterface[],
    snmpFreshAfter?: Date,
  ): Promise<NetworkInterface[]> {
    // Optical enrichment e especifico do VRP (Huawei). Para outro vendor o
    // comando nao existe: sair sem tocar em nada evita rodar CLI Huawei num
    // equipamento que nao a entende.
    if (isJuniperVendor(device.vendor) || isMikroTikVendor(device.vendor)) return interfaces;
    // Capability is evaluated per interface. Two fresh SNMP lanes suppress SSH,
    // while unresolved high-capacity ports proceed through the two CLI formats.
    const multiLaneCandidates = interfaces.filter((networkInterface) =>
      huaweiMultiLaneInterfaceName(networkInterface.name) !== null
      && !hasFreshLaneData(networkInterface, snmpFreshAfter)
    );
    const needsScalarFallback = interfaces.some((networkInterface) =>
      !hasFreshSnmpPower(networkInterface, snmpFreshAfter)
    );
    if (!needsScalarFallback && !multiLaneCandidates.length) return interfaces;
    if (!device.sshEnabled || !device.ssh?.host || !device.ssh.username) return interfaces;
    const credentials = await this.repository.getDecryptedSshCredentials(device.id);
    if (!credentials?.password) return interfaces;

    const driver = new HuaweiVrpDriver();
    const client = new SshClientImpl({
      port: device.ssh.port,
      username: device.ssh.username,
      password: credentials.password,
      contextCommand: device.ssh.contextCommand ?? null,
    });
    let enriched = interfaces;

    if (multiLaneCandidates.length) {
      const diagnosisCommands = multiLaneCandidates.flatMap((networkInterface) => {
        const command = huaweiDiagnosisCommand(networkInterface.name);
        return command ? [command] : [];
      });
      const diagnosisReadings = await this.executeOpticalCommands(
        client,
        device.ssh.host,
        driver,
        diagnosisCommands,
      );
      enriched = this.applySshReadings(enriched, diagnosisReadings, snmpFreshAfter);

      const unresolvedIds = new Set(multiLaneCandidates.flatMap((candidate) => {
        const current = enriched.find((networkInterface) => networkInterface.id === candidate.id);
        return current && hasFreshLaneData(current, snmpFreshAfter) ? [] : [candidate.id];
      }));
      const verboseCommands = multiLaneCandidates.flatMap((networkInterface) => {
        if (!unresolvedIds.has(networkInterface.id)) return [];
        const command = huaweiInterfaceTransceiverVerboseCommand(networkInterface.name);
        return command ? [command] : [];
      });
      const verboseReadings = await this.executeOpticalCommands(
        client,
        device.ssh.host,
        driver,
        verboseCommands,
      );
      enriched = this.applySshReadings(enriched, verboseReadings, snmpFreshAfter);
    }

    // Preserve the existing chassis-wide SSH scalar fallback for interfaces on
    // which the specific commands and scalar SNMP both provided no fresh power.
    if (enriched.some((networkInterface) => !hasFreshOpticalPower(networkInterface, snmpFreshAfter))) {
      const scalarReadings = await this.executeOpticalCommands(
        client,
        device.ssh.host,
        driver,
        ['display transceiver verbose'],
      );
      enriched = this.applySshReadings(enriched, scalarReadings, snmpFreshAfter);
    }

    return enriched;
  }

  private async executeOpticalCommands(
    client: SshClientImpl,
    host: string,
    driver: HuaweiVrpDriver,
    commands: string[],
  ): Promise<HuaweiOpticalReading[]> {
    if (!commands.length) return [];
    try {
      const results = await client.execute(host, [
        'screen-length 0 temporary',
        ...new Set(commands),
      ]);
      const result = results.at(-1);
      return result?.exitCode === 0 ? driver.parseOpticalPower(result.stdout) : [];
    } catch {
      return [];
    }
  }

  private applySshReadings(
    interfaces: NetworkInterface[],
    readings: HuaweiOpticalReading[],
    snmpFreshAfter?: Date,
  ): NetworkInterface[] {
    if (!readings.length) return interfaces;
    const byName = new Map(readings.flatMap((reading) =>
      interfaceNameKeys(reading.name).map((key) => [key, reading] as const),
    ));
    const now = new Date().toISOString();

    return interfaces.map((networkInterface) => {
      const reading = [
        ...interfaceNameKeys(networkInterface.name),
        ...interfaceNameKeys(networkInterface.description),
      ].map((key) => byName.get(key)).find(Boolean);
      if (!reading) return networkInterface;

      const keepFreshSnmpPower = hasFreshSnmpPower(networkInterface, snmpFreshAfter);
      const keepFreshSnmpLanes = networkInterface.opticalLaneSource === 'SNMP'
        && hasFreshLaneData(networkInterface, snmpFreshAfter);
      const keepSnmpRx = keepFreshSnmpPower && networkInterface.rxPowerDbm != null;
      const keepSnmpTx = keepFreshSnmpPower && networkInterface.txPowerDbm != null;
      const usedSshRx = !keepSnmpRx && reading.rxPowerDbm != null;
      const usedSshTx = !keepSnmpTx && reading.txPowerDbm != null;
      const usedSshScalar = usedSshRx || usedSshTx;
      const usedSshLanes = !keepFreshSnmpLanes && reading.opticalLanes.length > 0;
      if (!usedSshScalar && !usedSshLanes) return networkInterface;

      return {
        ...networkInterface,
        rxPowerDbm: usedSshRx ? reading.rxPowerDbm : networkInterface.rxPowerDbm,
        txPowerDbm: usedSshTx ? reading.txPowerDbm : networkInterface.txPowerDbm,
        ...(usedSshScalar ? {
          opticalSource: 'SSH' as const,
          opticalUpdatedAt: now,
        } : {}),
        ...(usedSshLanes ? {
          opticalLanes: reading.opticalLanes,
          opticalLaneSource: 'SSH' as const,
          opticalLanesUpdatedAt: now,
        } : {}),
        dataSources: [...new Set([...(networkInterface.dataSources ?? ['SNMP']), 'SSH' as const])],
      };
    });
  }

  private async discoverInterfaces(device: HostRecord): Promise<NetworkInterface[]> {
    if (!device.sshEnabled || !device.ssh?.host || !device.ssh.username) return [];
    const credentials = await this.repository.getDecryptedSshCredentials(device.id);
    if (!credentials?.password) throw new Error('SSH credential not configured');

    // RouterOS nao entende a CLI VRP: enviar comandos Huawei a um MikroTik so
    // produz erro/timeout. A descoberta de interfaces MikroTik por SSH ainda
    // nao existe (as interfaces vem do SNMP).
    if (isMikroTikVendor(device.vendor)) {
      throw new Error('SSH interface discovery is not supported for MikroTik RouterOS');
    }

    // Many imported hosts have vendor empty/unknown even when the target is
    // Huawei VRP. Do not block the explicit SSH test based on inventory metadata:
    // only Juniper is routed away from the legacy VRP commands.
    const driver = sshDiscoveryDriverFor(device.vendor);
    const client = new SshClientImpl({
      port: device.ssh.port,
      username: device.ssh.username,
      password: credentials.password,
      // Portao compartilhado (Juniper = 1 sessao por host); Huawei/MikroTik: sem limite novo.
      ...(() => {
        const gate = sshHostGateFor(device);
        return gate ? { hostGate: gate } : {};
      })(),
      ...(device.ssh.contextCommand ? { contextCommand: device.ssh.contextCommand } : {}),
    });
    const results = await client.execute(device.ssh.host, driver.interfaceCommands());
    const commandResult = results.at(-1);
    if (!commandResult || commandResult.exitCode !== 0) throw new Error('SSH command failed');
    return driver.parseInterfaces(device.id, commandResult.stdout);
  }
}
