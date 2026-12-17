'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { BgpFlapSummaryDto, BgpPeerHistoryResponse } from '@gmj/shared';
import {
  CATEGORY_LABELS,
  FRESHNESS_LABELS,
  formatAgeSeconds,
  formatPrefixCount,
  type UplinksSession,
  type UplinksQualityFlag,
} from './uplinks-model';

export type UplinksHistoryPeriod = '1h' | '6h' | '24h' | '7d';

const FLAG_LABELS: Record<UplinksQualityFlag, string> = {
  NO_INTERFACE: 'Sem interface',
  NO_DESCRIPTION: 'Sem descrição',
  NO_REMOTE_AS: 'Sem AS remoto',
  ESTABLISHED_WITHOUT_POLL: 'Established sem lastPollingAt',
  STALE_POLL: 'Coleta antiga',
  INTERFACE_DOWN_SESSION_UP: 'Interface DOWN × sessão UP',
  CORRELATED_OBSERVATION: 'Correlacionada (outro roteador)',
  MONITORING_DISABLED: 'Monitoramento desligado',
};

function formatStamp(value: string | null | undefined): string {
  if (!value) return 'N/D';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'N/D';
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function healthLabel(session: UplinksSession): { label: string; tone: string } {
  if (session.health === 'HEALTHY') return { label: session.state, tone: 'is-up' };
  if (session.health === 'UNVERIFIED') return { label: `${session.state} · sem coleta recente`, tone: 'is-warn' };
  if (session.health === 'DOWN') return { label: session.state, tone: 'is-down' };
  return { label: `${session.state} · desatualizado`, tone: 'is-warn' };
}

async function fetchPeerHistory(peerId: string, period: UplinksHistoryPeriod, signal?: AbortSignal): Promise<BgpPeerHistoryResponse> {
  const response = await fetch(`/api/bgp/peers/${encodeURIComponent(peerId)}/history?period=${period}`, {
    credentials: 'include',
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(`Falha ao consultar histórico BGP (${response.status})`);
  return (await response.json()) as BgpPeerHistoryResponse;
}

function SessionHistory({ peerId, period }: { peerId: string; period: UplinksHistoryPeriod }) {
  const query = useQuery({
    queryKey: ['uplinks', 'peer-history', peerId, period],
    queryFn: ({ signal }) => fetchPeerHistory(peerId, period, signal),
    staleTime: 60_000,
    retry: false,
  });
  if (query.isLoading) return <p className="uplinks-session__history-note">Carregando histórico…</p>;
  if (query.error) {
    return <p className="uplinks-session__history-note" role="alert">Histórico indisponível neste momento.</p>;
  }
  const data = query.data;
  if (!data) return null;
  const events = data.events.slice(-20).reverse();
  return (
    <div className="uplinks-session__history">
      <p className="uplinks-session__history-note">
        {data.samples.length} amostra(s) e {data.events.length} transição(ões) no período selecionado.
        {data.samples.length === 0 ? ' Ausência de amostras não significa estado saudável.' : ''}
      </p>
      {events.length === 0 ? (
        <p className="uplinks-session__history-note">Sem quedas ou restabelecimentos registrados neste período.</p>
      ) : (
        <ul className="uplinks-session__events">
          {events.map((event) => (
            <li key={`${event.occurredAt}-${event.previousState}-${event.currentState}`}>
              <span>{formatStamp(event.occurredAt)}</span>
              <strong>
                {event.previousState} → {event.currentState}
              </strong>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SessionRow({
  session,
  flap,
  period,
}: {
  session: UplinksSession;
  flap: BgpFlapSummaryDto | undefined;
  period: UplinksHistoryPeriod;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const health = healthLabel(session);
  const freshness = FRESHNESS_LABELS[session.freshness];
  return (
    <tr
      className={`uplinks-session-row is-${session.health.toLowerCase()}`}
      data-peer-id={session.peerId}
      data-category={session.classification.category}
      data-canonical={session.canonical ? 'true' : 'false'}
    >
      <td>
        <div className="uplinks-session__identity">
          <strong>{session.hostname}</strong>
          <span>{session.displayName}</span>
          <code>{session.peerAddress}</code>
          <span className="uplinks-session__tags">
            <span className={`uplinks-tag is-${session.addressFamily.toLowerCase()}`}>{session.addressFamily}</span>
            <span className="uplinks-tag">{CATEGORY_LABELS[session.classification.category]}</span>
            {session.canonical ? (
              <span className="uplinks-tag is-canonical">Sessão canônica</span>
            ) : (
              <span className="uplinks-tag is-muted">Observação correlacionada</span>
            )}
          </span>
        </div>
      </td>
      <td>
        <div className={`uplinks-state ${health.tone}`}>{health.label}</div>
        <div className="uplinks-session__muted">
          {freshness} · {session.pollingAgeSeconds !== null ? `idade ${formatAgeSeconds(session.pollingAgeSeconds)}` : 'sem horário de coleta'}
        </div>
        <div className="uplinks-session__muted">Último poll: {formatStamp(session.lastPollingAt)}</div>
        {session.lastPollingAt && session.freshness === 'STALE' ? (
          <div className="uplinks-session__alert">Amostra antiga não é exibida como saudável.</div>
        ) : null}
      </td>
      <td>
        <div>AS {session.remoteAs ?? 'N/D'}</div>
        <div className="uplinks-session__muted">
          {session.interfaceName
            ? `${session.interfaceName}${session.interfaceAlias ? ` · ${session.interfaceAlias}` : ''}`
            : 'Sem interface correlacionada'}
        </div>
        {session.interfaceOperStatus ? (
          <div className="uplinks-session__muted">Interface: {session.interfaceOperStatus}</div>
        ) : null}
      </td>
      <td>
        <div>Prefixo(s): {formatPrefixCount(session.receivedPrefixes)}</div>
        <div className="uplinks-session__muted">
          Uptime: {session.established ? formatAgeSeconds(session.uptimeSeconds) : 'N/D'}
        </div>
        {session.establishedSince ? (
          <div className="uplinks-session__muted">Desde: {formatStamp(session.establishedSince)}</div>
        ) : null}
      </td>
      <td>
        {flap ? (
          <>
            <div>{flap.drops} queda(s) · {flap.recoveries} restabelecimento(s)</div>
            {flap.drops === 0 && flap.recoveries === 0 && flap.transitions > 0 ? (
              <div className="uplinks-session__muted">
                {flap.transitions} transição(ões) de estado sem queda de Established
              </div>
            ) : null}
            <div className="uplinks-session__muted">
              Última transição: {flap.lastEventAt ? formatStamp(flap.lastEventAt) : 'N/D'}
              {flap.lastPreviousState && flap.lastCurrentState
                ? ` (${flap.lastPreviousState} → ${flap.lastCurrentState})`
                : ''}
            </div>
          </>
        ) : (
          <div className="uplinks-session__muted">Sem transições registradas no período</div>
        )}
        <button
          type="button"
          className="uplinks-link-button"
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen((value) => !value)}
        >
          {historyOpen ? 'Ocultar histórico' : 'Ver histórico'}
        </button>
        {historyOpen ? <SessionHistory peerId={session.peerId} period={period} /> : null}
      </td>
      <td>
        {session.flags.length === 0 ? (
          <span className="uplinks-tag is-ok">Sem alertas de qualidade</span>
        ) : (
          <div className="uplinks-session__flags">
            {session.flags.map((flag) => (
              <span key={flag} className="uplinks-tag is-warn" title={FLAG_LABELS[flag]}>
                {FLAG_LABELS[flag]}
              </span>
            ))}
          </div>
        )}
        <details className="uplinks-session__evidence">
          <summary>Evidências</summary>
          <ul>
            {session.classification.evidence.map((line) => (
              <li key={line}>{line}</li>
            ))}
            <li>Confiança da classificação: {session.classification.confidence}</li>
          </ul>
        </details>
      </td>
    </tr>
  );
}

function FamilyTable({
  family,
  sessions,
  flapByPeer,
  period,
}: {
  family: 'IPV4' | 'IPV6';
  sessions: UplinksSession[];
  flapByPeer: Map<string, BgpFlapSummaryDto>;
  period: UplinksHistoryPeriod;
}) {
  return (
    <div className="uplinks-sessions-block">
      <h4>
        {family === 'IPV4' ? 'Sessões IPv4' : 'Sessões IPv6'} <span>({sessions.length})</span>
      </h4>
      <div className="uplinks-table-wrap">
        <table className="uplinks-sessions-table">
          <thead>
            <tr>
              <th>Sessão / equipamento</th>
              <th>Estado e frescor</th>
              <th>ASN e interface</th>
              <th>Prefixos e uptime</th>
              <th>Quedas no período</th>
              <th>Qualidade</th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((session) => (
              <SessionRow key={session.peerId} session={session} flap={flapByPeer.get(session.peerId)} period={period} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function UplinksSessionTable({
  sessions,
  flapByPeer,
  period,
}: {
  sessions: UplinksSession[];
  flapByPeer: Map<string, BgpFlapSummaryDto>;
  period: UplinksHistoryPeriod;
}) {
  if (sessions.length === 0) return null;
  const ipv4 = sessions.filter((session) => session.addressFamily === 'IPV4');
  const ipv6 = sessions.filter((session) => session.addressFamily === 'IPV6');
  return (
    <div className="uplinks-sessions">
      {ipv4.length > 0 ? <FamilyTable family="IPV4" sessions={ipv4} flapByPeer={flapByPeer} period={period} /> : null}
      {ipv6.length > 0 ? <FamilyTable family="IPV6" sessions={ipv6} flapByPeer={flapByPeer} period={period} /> : null}
    </div>
  );
}
