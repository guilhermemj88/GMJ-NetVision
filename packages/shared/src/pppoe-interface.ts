/**
 * Classificação de interfaces PPPoE dinâmicas individuais (sessões de assinante).
 *
 * A coleta de PPPoE do NetVision é agregada por equipamento (contador escalar).
 * Interfaces individuais de sessão não podem entrar em descoberta permanente,
 * coleta de tráfego/erros, agendamento SNMP, gráficos automáticos, alarmes ou
 * histórico. As regras abaixo são deliberadamente estritas para preservar
 * interfaces físicas, VLANs, subinterfaces de serviço, LAGs e transporte PPPoE
 * (ex.: `pppoe-out*`, `Virtual-Ethernet*`, `Virtual-Template*`, `pp0` base).
 */

const ROUTEROS_DYNAMIC_PPPOE = /^<pppoe-[^>]+>$/i;
const ROUTEROS_DYNAMIC_NON_PPPOE_PPP = /^<(?:pptp|l2tp|ovpn|sstp)-[^>]+>$/i;
const JUNOS_SUBSCRIBER_PPPOE_UNIT = /^pp0\.\d+$/;

export interface PppoeInterfaceIdentity {
  name?: string | null;
  description?: string | null;
}

function normalize(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * `true` somente para interface dinâmica individual de sessão PPPoE:
 * - RouterOS: interface dinâmica do PPPoE Server é exposta entre `<>`, ex. `<pppoe-login>`;
 * - Junos: unidade lógica de assinante PPPoE `pp0.<unit>` (a interface base `pp0` é preservada).
 */
export function isDynamicPppoeSessionInterface(candidate: PppoeInterfaceIdentity): boolean {
  const name = normalize(candidate.name);
  const description = normalize(candidate.description);
  for (const value of name === description ? [name] : [name, description]) {
    if (!value) continue;
    if (ROUTEROS_DYNAMIC_PPPOE.test(value) || JUNOS_SUBSCRIBER_PPPOE_UNIT.test(value)) {
      return true;
    }
  }
  return false;
}

/**
 * Sessões PPP dinâmicas de outro protocolo (PPTP/L2TP/OVPN/SSTP) expostas pelo
 * RouterOS entre `<>`. Não são PPPoE e continuam preservadas no inventário,
 * mas evidenciam que o contador escalar RouterOS (que soma sessões PPP ativas)
 * não representa somente PPPoE naquele equipamento.
 */
export function isNonPppoePppSessionInterface(candidate: PppoeInterfaceIdentity): boolean {
  const name = normalize(candidate.name);
  const description = normalize(candidate.description);
  for (const value of name === description ? [name] : [name, description]) {
    if (!value) continue;
    if (ROUTEROS_DYNAMIC_NON_PPPOE_PPP.test(value)) return true;
  }
  return false;
}

export function hasNonPppoePppSessionInterface(
  interfaces: readonly PppoeInterfaceIdentity[] | null | undefined,
): boolean {
  return Boolean(interfaces?.some((item) => isNonPppoePppSessionInterface(item)));
}
