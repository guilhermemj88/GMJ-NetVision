import { selectSnmpProfile } from '../snmp/profiles/catalog';
import {
  resolveSshReadonlyPlatform,
  resolveSshReadonlyVendor,
  type SshReadonlyPlatform,
  type SshReadonlyVendor,
} from './ssh-readonly-policy';

/**
 * Resolvedor deterministico de identidade (fabricante, modelo, familia, firmware) a partir do que o
 * NetVision ja coleta por SNMP (`DeviceMetricSample.sysDescr` / `sysObjectId`) + perfil SNMP existente.
 *
 * - Nao usa IA nem inferencia probabilistica: apenas OID de enterprise e padroes textuais dos banners oficiais.
 * - Fail-closed: evidencia ausente ou conflitante -> campo nulo e motivo em `ambiguous`.
 * - Nao le nem grava banco (a proposta e montada por `buildIdentityProposal`).
 */

export interface DeviceIdentityInput {
  deviceId: string;
  hostname: string;
  vendor?: string | null;
  model?: string | null;
  deviceType?: string | null;
  sshEnabled?: boolean;
  sysDescr?: string | null;
  sysObjectId?: string | null;
}

export type DeviceIdentitySource = 'SYS_OBJECT_ID' | 'SYS_DESCR' | 'NONE';

export interface ResolvedDeviceIdentity {
  deviceId: string;
  hostname: string;
  vendor: string | null;
  model: string | null;
  family: string | null;
  firmware: string | null;
  profileId: string;
  source: DeviceIdentitySource;
  vendorConfirmed: boolean;
  sshVendor: SshReadonlyVendor | null;
  platform: SshReadonlyPlatform | null;
  ambiguous: string[];
}

export interface DeviceIdentityChange {
  field: 'vendor' | 'model';
  from: string | null;
  to: string;
}

export interface DeviceIdentityProposal {
  deviceId: string;
  hostname: string;
  action: 'UPDATE' | 'NO_CHANGE' | 'UNRESOLVED';
  changes: DeviceIdentityChange[];
  /** Familia/firmware sao informativos (nao existem colunas no Device hoje; nenhuma migration e criada aqui). */
  informational: { family: string; firmware: string | null };
  notes: string[];
  resolved: ResolvedDeviceIdentity;
}

const HUAWEI_OID_MODELS: Array<{ pattern: RegExp; model: string }> = [
  { pattern: /^\.?1\.3\.6\.1\.4\.1\.2011\.2\.23\.665$/, model: 'S6730-H48X6C' },
  { pattern: /^\.?1\.3\.6\.1\.4\.1\.2011\.2\.23\.667$/, model: 'S6730-H24X6C' },
  { pattern: /^\.?1\.3\.6\.1\.4\.1\.2011\.2\.23\.354$/, model: 'S6720S-26Q-EI-24S-AC' },
  { pattern: /^\.?1\.3\.6\.1\.4\.1\.2011\.2\.360\.1\.5$/, model: 'NE8000 F1A' },
  { pattern: /^\.?1\.3\.6\.1\.4\.1\.2011\.2\.23\.1247$/, model: 'S6750' },
];

function normalizeDescr(raw: string | null | undefined): string {
  return (raw ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeOid(raw: string | null | undefined): string {
  return (raw ?? '').trim();
}

function enterpriseVendor(oid: string): string | null {
  if (/^\.?1\.3\.6\.1\.4\.1\.2011(?:\.|$)/.test(oid)) return 'Huawei';
  if (/^\.?1\.3\.6\.1\.4\.1\.2636(?:\.|$)/.test(oid)) return 'Juniper';
  if (/^\.?1\.3\.6\.1\.4\.1\.14988(?:\.|$)/.test(oid)) return 'MikroTik';
  return null;
}

function descrVendor(descr: string): string | null {
  if (/\bhuawei\b|\bvrp\b|yunshan/i.test(descr)) return 'Huawei';
  if (/\bjuniper\b|\bjunos\b/i.test(descr)) return 'Juniper';
  if (/\brouteros\b|\bmikrotik\b/i.test(descr)) return 'MikroTik';
  return null;
}

function canonicalVendor(raw: string | null | undefined): string | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  if (/^huawei$/i.test(value)) return 'Huawei';
  if (/^juniper$/i.test(value)) return 'Juniper';
  if (/^(mikrotik|routeros)$/i.test(value)) return 'MikroTik';
  return null;
}

function huaweiModelFromOid(oid: string): string | null {
  return HUAWEI_OID_MODELS.find((entry) => entry.pattern.test(oid))?.model ?? null;
}

function major(firmware: string | null): string | null {
  const match = firmware ? /^(V\d+)/.exec(firmware) : null;
  return match ? match[1]! : null;
}

function huaweiFamily(platformName: string, firmware: string | null): string {
  const v = major(firmware);
  const normalized = platformName.replace(/\s+/g, ' ').trim();
  if (/^NetEngine\s*8000$/i.test(normalized)) return v ? `NE8000 ${v}` : 'NE8000';
  return v ? `${normalized} ${v}` : normalized;
}

function parseHuawei(descr: string, oid: string, currentModel: string | null, ambiguous: string[]): {
  model: string | null;
  family: string | null;
  firmware: string | null;
} {
  if (/Integrated Access Software/i.test(descr) || /^\.?1\.3\.6\.1\.4\.1\.2011\.2\.316$/.test(oid)) {
    const model = currentModel && /^MA5800/i.test(currentModel) ? currentModel : /MA5800[^\s]*/i.exec(descr)?.[0] ?? 'MA5800';
    return { model, family: 'MA5800', firmware: null };
  }
  const yunshan = /Huawei YunShan OS\s+Version\s+([0-9.]+)\s+\(([^)]+)\)/i.exec(descr);
  if (yunshan) {
    const inner = yunshan[2]!.trim().split(/\s+/);
    const platformName = inner[0] ?? 'S6700';
    const firmware = inner[1] ?? null;
    const model = /HUAWEI\s+CloudEngine\s+([A-Z0-9-]+)/i.exec(descr)?.[1] ?? currentModel ?? huaweiModelFromOid(oid);
    return { model: model ? model.toUpperCase() : null, family: huaweiFamily(platformName, firmware), firmware };
  }
  const vrp = /VRP \(R\) software,\s*Version\s+([0-9.]+)\s+\(([^)]+)\)/i.exec(descr);
  if (vrp) {
    const inner = vrp[2]!.trim();
    const match = /^(.+?)\s+(V\d+R\d+\S*)$/.exec(inner);
    const platformName = match?.[1] ?? null;
    const firmware = match?.[2] ?? null;
    const firstToken = /^([A-Z][A-Z0-9-]+)\s+Huawei Versatile Routing Platform/i.exec(descr)?.[1] ?? null;
    const netEngine = /HUAWEI\s+(NetEngine\s+8000)\s+([A-Z0-9-]+)/i.exec(descr);
    const model =
      (firstToken && /^(?:S|CE|NE)\d{4}[A-Z0-9-]*$/.test(firstToken) ? firstToken : null) ??
      (netEngine ? `NE8000 ${netEngine[2]!.toUpperCase()}` : null) ??
      huaweiModelFromOid(oid) ??
      currentModel;
    return {
      model,
      family: platformName ? huaweiFamily(platformName, firmware) : null,
      firmware,
    };
  }
  // Banner Huawei nao reconhecido: usa apenas OID/modelo atual, sem inventar familia/firmware.
  if (!/huawei|vrp/i.test(descr)) ambiguous.push('sysDescr sem banner Huawei reconhecido');
  return { model: huaweiModelFromOid(oid) ?? currentModel, family: null, firmware: null };
}

function parseJuniper(descr: string, currentModel: string | null): {
  model: string | null;
  family: string | null;
  firmware: string | null;
} {
  const model =
    /\[([A-Z0-9-]+)\]\s+internet router/i.exec(descr)?.[1]?.toUpperCase() ??
    currentModel ??
    null;
  const firmware = /kernel\s+JUNOS\s+(\S+?),/i.exec(descr)?.[1] ?? /kernel\s+JUNOS\s+(\S+)/i.exec(descr)?.[1] ?? null;
  return { model, family: model ? `${model} JUNOS` : 'JUNOS', firmware };
}

function parseMikroTik(descr: string, currentModel: string | null): {
  model: string | null;
  family: string | null;
  firmware: string | null;
} {
  const fromDescr = /RouterOS\s+(\S+)/i.exec(descr)?.[1]?.toUpperCase() ?? null;
  return { model: fromDescr ?? currentModel ?? null, family: 'RouterOS', firmware: null };
}

export function resolveDeviceIdentity(input: DeviceIdentityInput): ResolvedDeviceIdentity {
  const descr = normalizeDescr(input.sysDescr);
  const oid = normalizeOid(input.sysObjectId);
  const currentVendor = canonicalVendor(input.vendor);
  const currentModel = input.model?.trim() ? input.model.trim() : null;
  const ambiguous: string[] = [];

  const oidVendor = enterpriseVendor(oid);
  const textVendor = descrVendor(descr);
  if (oidVendor && textVendor && oidVendor !== textVendor) {
    ambiguous.push(`conflito fabricante sysObjectId (${oidVendor}) x sysDescr (${textVendor})`);
  }
  const derivedVendor =
    oidVendor && textVendor && oidVendor !== textVendor ? null : oidVendor ?? textVendor ?? null;
  if (derivedVendor && currentVendor && derivedVendor !== currentVendor) {
    ambiguous.push(`fabricante cadastrado (${currentVendor}) difere do SNMP (${derivedVendor})`);
  }
  const vendor = derivedVendor ?? (ambiguous.length === 0 ? currentVendor : null);
  const vendorConfirmed = Boolean(derivedVendor) && !ambiguous.some((reason) => reason.startsWith('conflito') || reason.startsWith('fabricante cadastrado'));
  const source: DeviceIdentitySource = oidVendor ? 'SYS_OBJECT_ID' : textVendor ? 'SYS_DESCR' : 'NONE';

  let model: string | null = null;
  let family: string | null = null;
  let firmware: string | null = null;

  if (vendor === 'Huawei') {
    ({ model, family, firmware } = parseHuawei(descr, oid, currentModel, ambiguous));
  } else if (vendor === 'Juniper') {
    if (!descr) ambiguous.push('sysDescr ausente para Juniper');
    ({ model, family, firmware } = parseJuniper(descr, currentModel));
  } else if (vendor === 'MikroTik') {
    if (!descr) ambiguous.push('sysDescr ausente para MikroTik');
    ({ model, family, firmware } = parseMikroTik(descr, currentModel));
  } else {
    ambiguous.push('sem evidencia SNMP suficiente para identificar fabricante');
  }

  const profileId = selectSnmpProfile({
    ...(vendor ? { vendor } : {}),
    ...(model ? { model } : {}),
    ...(descr ? { sysDescr: descr } : {}),
    ...(oid ? { sysObjectId: oid } : {}),
  }).id;

  // Um equipamento so e considerado resolvido quando fabricante E modelo vieram de evidencia SNMP (ou modelo ja cadastrado coerente).
  if (vendor && !model) ambiguous.push('modelo nao identificado pela evidencia SNMP');

  const probe = { vendor, model, deviceType: input.deviceType ?? null };
  const sshVendor = vendor && model ? resolveSshReadonlyVendor(probe) : null;
  const platform = sshVendor ? resolveSshReadonlyPlatform(probe) : null;

  return {
    deviceId: input.deviceId,
    hostname: input.hostname,
    vendor,
    model,
    family,
    firmware,
    profileId,
    source,
    vendorConfirmed,
    sshVendor,
    platform,
    ambiguous,
  };
}

/**
 * Monta a proposta de correcao cadastral sem nunca sobrescrever dado existente divergente:
 * preenche somente campos vazios; divergencia vira `notes` para revisao humana.
 */
export function buildIdentityProposal(
  current: { deviceId: string; hostname: string; vendor?: string | null; model?: string | null },
  resolved: ResolvedDeviceIdentity,
): DeviceIdentityProposal {
  const changes: DeviceIdentityChange[] = [];
  const notes: string[] = [...resolved.ambiguous];
  const currentVendor = current.vendor?.trim() || null;
  const currentModel = current.model?.trim() || null;

  if (!resolved.vendor || !resolved.model) {
    return {
      deviceId: current.deviceId,
      hostname: current.hostname,
      action: 'UNRESOLVED',
      changes,
      informational: { family: resolved.family ?? 'desconhecida', firmware: resolved.firmware },
      notes: notes.length > 0 ? notes : ['sem evidencia SNMP'],
      resolved,
    };
  }

  if (!currentVendor) {
    changes.push({ field: 'vendor', from: null, to: resolved.vendor });
  } else if (canonicalVendor(currentVendor) && canonicalVendor(currentVendor) !== resolved.vendor) {
    notes.push(`vendor atual "${currentVendor}" difere do SNMP "${resolved.vendor}" (nao sobrescrito)`);
  }

  if (!currentModel) {
    changes.push({ field: 'model', from: null, to: resolved.model });
  } else if (currentModel.toUpperCase() !== resolved.model.toUpperCase() && !resolved.model.toUpperCase().startsWith(currentModel.toUpperCase())) {
    notes.push(`model atual "${currentModel}" difere do SNMP "${resolved.model}" (nao sobrescrito)`);
  } else if (currentModel.toUpperCase() !== resolved.model.toUpperCase()) {
    notes.push(`model atual "${currentModel}" e prefixo do modelo SNMP "${resolved.model}" (revisao opcional)`);
  }

  return {
    deviceId: current.deviceId,
    hostname: current.hostname,
    action: changes.length > 0 ? 'UPDATE' : 'NO_CHANGE',
    changes,
    informational: { family: resolved.family ?? 'desconhecida', firmware: resolved.firmware },
    notes,
    resolved,
  };
}
