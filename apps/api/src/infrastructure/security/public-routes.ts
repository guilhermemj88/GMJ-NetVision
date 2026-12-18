/**
 * P0-3 (30/11/2026): rotas que dispensam sessao, pelo PADRAO casado pelo roteador (`METODO padrao`), nunca pela URL crua. A URL crua pode
 * chegar codificada (`/%61pi/...`) ou em forma absoluta (`GET http://x/api/...`), e o roteador casa a rota mesmo assim.
 * Lista FECHADA e igual ao que ja era publico; rota nova nasce protegida.
 */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  'GET /health',
  'GET /ready',
  'POST /api/auth/login',
  'GET /api/public/view/:token',
  'GET /api/public/view/:token/hosts/:hostId/mpls',
  'GET /api/public/view/:token/hosts/:hostId/mpls/events',
  'GET /api/public/snapshot/:token',
  'GET /media/snapshot/:token',
  // n8n inbound tem autenticacao propria por token (Bearer)
  'POST /api/integrations/n8n/mitigation-command',
]);

export function isPublicRoute(method: string, pattern: string): boolean {
  return PUBLIC_ROUTES.has(`${method === 'HEAD' ? 'GET' : method} ${pattern}`);
}
