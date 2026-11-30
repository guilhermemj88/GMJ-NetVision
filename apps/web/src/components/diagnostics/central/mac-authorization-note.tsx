'use client';

import { useQuery } from '@tanstack/react-query';
import type { VsiMacAuthorization } from '@gmj/shared';
import { getVsiMacAuthorization } from '@/lib/api';
import central from './central.module.css';

const TITLE: Record<VsiMacAuthorization['state'], string> = {
  AUTHORIZED: 'Consulta MAC autorizada',
  PROFILE_WITHOUT_MAC: 'Consulta MAC não autorizada',
  PROFILE_EXPIRED: 'Perfil expirado',
  NO_PROFILE: 'Sem perfil de diagnóstico',
  AMBIGUOUS_PROFILE: 'Perfis em conflito',
  PLATFORM_UNSUPPORTED: 'Plataforma sem consulta MAC',
  HOST_DENIED: 'Equipamento excluído',
};

const expiry = (value: string | null) => {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toLocaleString('pt-BR') : null;
};

/**
 * Antes de pedir a coleta, diz se a tabela MAC do equipamento escolhido pode ser consultada. A autorização MAC é separada da
 * do diagnóstico VSI. Só lê perfis: nada é enviado ao equipamento. Falha de consulta nunca é apresentada como autorização.
 */
export function MacAuthorizationNote({ hostId }: { hostId: string }) {
  const query = useQuery({
    queryKey: ['vsi-mac-authorization', hostId],
    queryFn: () => getVsiMacAuthorization(hostId),
    staleTime: 15_000,
    retry: false,
  });
  if (query.isPending) return <p className={central.note}>Verificando a autorização da consulta MAC…</p>;
  if (query.isError || !query.data)
    return (
      <p className={central.note} role="status" data-mac-authorization="unknown">
        Autorização da consulta MAC não confirmada: não conte com a tabela MAC neste diagnóstico.
      </p>
    );
  const { state, message, expiresAt } = query.data;
  const until = expiry(expiresAt);
  return (
    <p className={central.note} role="status" data-mac-authorization={state}>
      <strong>{TITLE[state]}</strong>
      {until ? ` (${state === 'PROFILE_EXPIRED' ? 'expirou em' : 'perfil válido até'} ${until})` : ''}. {message}
    </p>
  );
}
