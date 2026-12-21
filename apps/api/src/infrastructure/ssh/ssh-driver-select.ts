import type { SshDeviceDriver } from '../../domain/ports';
import { HuaweiVrpDriver } from '../topology/huawei-vrp-driver';
import { JuniperJunosDriver } from '../topology/juniper-junos-driver';

const HUAWEI_VRP = new HuaweiVrpDriver();
const JUNIPER_JUNOS = new JuniperJunosDriver();

export function isJuniperVendor(vendor: string | null | undefined): boolean {
  const value = (vendor ?? '').trim().toLowerCase();
  return value.includes('juniper') || value.includes('junos');
}

/** RouterOS nao usa a CLI VRP/Junos: o CLI por shell de canal cru nem devolve prompt; o acesso e via canal `exec`. */
export function isMikroTikVendor(vendor: string | null | undefined): boolean {
  const value = (vendor ?? '').trim().toLowerCase();
  return value.includes('mikrotik') || value.includes('routeros') || value.includes('routerboard');
}

/**
 * Descoberta/enriquecimento de interfaces por SSH (VRP/Junos). MikroTik ainda
 * nao tem driver SSH de interfaces: as interfaces vem do SNMP e nenhum comando
 * Huawei deve ser enviado ao RouterOS.
 */
export function supportsSshInterfaceDiscovery(vendor: string | null | undefined): boolean {
  return !isMikroTikVendor(vendor);
}

/**
 * Driver SSH usado na descoberta/enriquecimento de interfaces de UM host.
 *
 * Juniper recebe o driver Junos; todo o resto mantem o comportamento legado
 * (Huawei VRP), inclusive vendor vazio ou desconhecido — que sempre foi
 * atendido assim e nao deve regredir. MikroTik e barrado antes por
 * `supportsSshInterfaceDiscovery`.
 */
export function sshDiscoveryDriverFor(vendor: string | null | undefined): SshDeviceDriver {
  return isJuniperVendor(vendor) ? JUNIPER_JUNOS : HUAWEI_VRP;
}
