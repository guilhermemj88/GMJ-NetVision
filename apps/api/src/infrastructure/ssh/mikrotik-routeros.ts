/**
 * Suporte SSH read-only a MikroTik RouterOS.
 *
 * O RouterOS nao responde ao shell de canal cru do ssh2: imprime banner/ajuda,
 * pede posicao de cursor (ESC[6n) e nunca devolve prompt; e ignora global
 * requests de keepalive. Por isso o NetVision fala com RouterOS apenas pelo
 * canal `exec` (um comando por processo, com exit-status).
 *
 * Comando verificado em RouterOS 6.46.1 (CCR 1036 - SERVIDOR):
 *   `system identity print` -> "  name: <identidade>\r\n\r\n" (exit code 0)
 */
export const MIKROTIK_IDENTITY_COMMAND = 'system identity print';

export interface RouterOsIdentity {
  name: string;
}

const MAX_IDENTITY_LENGTH = 64;

/** Extrai o `name:` retornado por `system identity print`. */
export function parseRouterOsIdentity(output: string): RouterOsIdentity | null {
  const match = /^\s*name:\s*(.+?)\s*$/m.exec(output);
  const name = match?.[1]?.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!name) return null;
  return { name: name.slice(0, MAX_IDENTITY_LENGTH) };
}
