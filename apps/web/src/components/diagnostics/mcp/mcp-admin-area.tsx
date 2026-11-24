'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getHostMpls, getHosts } from '@/lib/api';
import { vsiMcpWebApi } from '@/lib/vsi-mcp-web-api';
import { McpDiagnosticPanel } from './mcp-diagnostic-panel';
import mcpStyles from './mcp.module.css';
import styles from '../diagnostics-workspace.module.css';

/**
 * ÁREA ADMINISTRATIVA do MCP dedicado (produto para AGENTES de IA). Não faz parte do diagnóstico do
 * operador: tem seleção própria de equipamento/VSI, só monta (e só consulta a API) depois de aberta e
 * mantém integralmente as ferramentas e o contrato do MCP — apenas saiu da experiência principal.
 * O estado de autorização continua decidido pelo backend; esta tela nunca autoriza nada.
 */
export function McpAdminArea({ role }: { role: 'ADMIN' | 'OPERATOR' | 'VIEWER' | undefined }) {
  const [open, setOpen] = useState(false);
  const [hostId, setHostId] = useState('');
  const [vsiId, setVsiId] = useState('');
  const hosts = useQuery({
    queryKey: ['diagnostics-hosts'],
    queryFn: () => getHosts(),
    staleTime: 60_000,
    enabled: open,
  });
  const overview = useQuery({
    queryKey: ['diagnostics-overview', hostId],
    queryFn: () => getHostMpls(hostId),
    enabled: open && Boolean(hostId),
    staleTime: 30_000,
  });
  const status = useQuery({
    queryKey: ['vsi-mcp-web-status'],
    queryFn: ({ signal }) => vsiMcpWebApi.status(signal),
    enabled: open,
    staleTime: 15_000,
    retry: false,
  });
  const authorized = new Set(status.data?.authorizedHostIds ?? []);
  const vsis = useMemo(
    () => (overview.data?.vsis ?? []).filter((vsi) => vsi.hostId === hostId),
    [overview.data, hostId],
  );
  const host = (hosts.data ?? []).find((item) => item.id === hostId) ?? null;
  const vsi = vsis.find((item) => item.id === vsiId) ?? null;

  return (
    <details
      className={mcpStyles.adminArea}
      aria-label="Administração do MCP para agentes"
      onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>Administração · testes do MCP dedicado (agentes de IA)</summary>
      <p className={styles.hint}>
        Área administrativa, separada do diagnóstico do operador. O MCP dedicado é o produto para
        agentes de IA e permanece disponível a eles sem depender desta tela. Aqui só se testa o
        contrato das ferramentas, com a mesma autorização e auditoria dos agentes.
      </p>
      {open ? (
        <>
          <div className={styles.selectors}>
            <label>
              Equipamento (MCP)
              <select
                value={hostId}
                onChange={(event) => {
                  setHostId(event.target.value);
                  setVsiId('');
                }}
              >
                <option value="">Selecione…</option>
                {(hosts.data ?? []).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                    {status.data ? (authorized.has(item.id) ? ' · MCP autorizado' : ' · sem perfil MCP') : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              VSI (MCP)
              <select
                value={vsiId}
                onChange={(event) => setVsiId(event.target.value)}
                disabled={!hostId || vsis.length === 0}
              >
                <option value="">Selecione…</option>
                {vsis.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {host ? (
            <McpDiagnosticPanel
              hostId={host.id}
              hostName={host.name}
              vsiName={vsi?.name ?? null}
              role={role}
            />
          ) : (
            <p className={styles.hint}>
              Selecione o equipamento para verificar a autorização MCP e as ferramentas disponíveis.
            </p>
          )}
        </>
      ) : null}
    </details>
  );
}
