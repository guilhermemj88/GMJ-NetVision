/* eslint-disable */
// OPCIONAL, NAO APLICADO. No "Montar Mensagem Telegram", logo depois de `const isTest = p.test === true;`
// Alerta Juniper/DDoS: usa so o texto do NetVision, sem o cabecalho generico de alarme.
if (p.type === 'JUNIPER_DDOS_MITIGATION' && p.message && !isTest) {
  const [title, ...rest] = esc(p.message).split('\n');
  return [{ json: { ...$json, telegramText: [`<b>${title}</b>`, ...rest].join('\n'), alarmEvent: event, alarmSeverity: severity, isTest } }];
}
