'use client';

import { formatBps, type UplinksResolvedLink } from './uplinks-model';

function formatDbm(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/D';
  return `${value.toFixed(2)} dBm`;
}

function formatStamp(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return date.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function toneForOperStatus(status: string | null | undefined): string {
  const value = (status ?? 'UNKNOWN').toUpperCase();
  if (value === 'UP') return 'is-up';
  if (value === 'DOWN' || value === 'DISABLED') return 'is-down';
  return 'is-warn';
}

export function UplinksLinkCard({ link, resolving = false }: { link: UplinksResolvedLink; resolving?: boolean }) {
  const iface = link.interface;
  const oper = iface?.operStatus ?? null;
  const opticalMembers = link.opticalMembers;
  const hasDirectOptical = iface && (iface.rxPowerDbm !== null || iface.txPowerDbm !== null);
  return (
    <div className="uplinks-link" data-link-id={link.spec.id} data-role={link.spec.role ?? 'PRIMARY'}>
      <div className="uplinks-link__header">
        <strong>{link.spec.label}</strong>
        <span className={`uplinks-state ${toneForOperStatus(oper)}`}>
          {resolving && !iface ? 'Resolvendo…' : iface ? (oper ?? 'UNKNOWN') : 'Não encontrada'}
        </span>
      </div>
      <div className="uplinks-link__meta">
        <span>{link.spec.host}</span>
        <span>{link.spec.interface}</span>
        {link.spec.role ? <span className="uplinks-tag">{link.spec.role}</span> : null}
        {link.spec.inheritedCapacity ? <span className="uplinks-tag is-warn">Capacidade herdada não usada</span> : null}
      </div>
      <div className="uplinks-link__metrics">
        {link.capacityReliable && iface?.speedBps ? (
          <span>Capacidade: {formatBps(iface.speedBps)}</span>
        ) : (
          <span>Capacidade: N/D (subinterface/VLAN sem capacidade própria validada)</span>
        )}
        {link.utilizationAllowed ? <span>Utilização: ver painel</span> : <span>Utilização: N/D</span>}
        {iface?.alias ? <span>Alias: {iface.alias}</span> : null}
      </div>
      <div className="uplinks-link__optical">
        {hasDirectOptical ? (
          <>
            <span>Óptica RX: {formatDbm(iface.rxPowerDbm)}</span>
            <span>Óptica TX: {formatDbm(iface.txPowerDbm)}</span>
            <span>Atualizada: {formatStamp(iface.opticalUpdatedAt)}</span>
          </>
        ) : opticalMembers.length > 0 ? (
          opticalMembers.map((member) => (
            <span key={`${member.label}`}>
              {member.label}: RX {formatDbm(member.interface.rxPowerDbm)} · TX {formatDbm(member.interface.txPowerDbm)}
            </span>
          ))
        ) : (
          <span>Óptica: N/D</span>
        )}
      </div>
      {link.spec.note ? <p className="uplinks-link__note">{link.spec.note}</p> : null}
      {!resolving && !iface ? <p className="uplinks-link__note is-alert">Interface não encontrada no inventário desta operadora.</p> : null}
    </div>
  );
}
