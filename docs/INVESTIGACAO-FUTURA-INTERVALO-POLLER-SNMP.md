# Investigação histórica: o poller SNMP leva ~390 s entre amostras

> **Documento histórico (24/11/2026), superado.** A investigação foi concluída e a otimização foi implementada no coletor paralelo (flag `SNMP_POLL_PARALLEL_ENABLED=false` por padrão; piloto ativo na IMPLANTAR). Consulte [`COLETORES_SNMP.md`](./COLETORES_SNMP.md), [`SNMP_POLLING_CADENCE_STUDY.md`](./SNMP_POLLING_CADENCE_STUDY.md) e [`HOMOLOGACAO_SNMP_PARALELO.md`](./HOMOLOGACAO_SNMP_PARALELO.md). O texto abaixo preserva o diagnóstico original como evidência.

**Situação original:** registrado em 24/11/2026. Não investigado e não otimizado à época. Nada foi alterado no poller, no intervalo
global, no banco ou nos serviços então.

## Observação (leitura no banco da IMPLANTAR, 24/11/2026)

- Nas últimas 30 amostras de uma interface do MX204 (`host-31edc946-…`), os intervalos entre amostras foram:
  mínimo 330 s, **mediana 390 s**, máximo 508 s. Isso dá cerca de 10 amostras por hora.
- As 22 unidades `ae0.*` do MX204 recebem amostra no mesmo instante do ciclo: o equipamento é amostrado de uma vez.
- O valor configurado de `SNMP_POLL_INTERVAL_SECONDS` (padrão 60 s) não foi lido. Está no ambiente do processo da
  API, e lê-lo exige root.
- Evidência: `C:\projetos\artifacts\ddos-juniper-liberar\snmp-mx204-readonly-20261124.out` (consulta Q7).

## O que o código indica (hipóteses, não comprovadas)

1. **Ciclo sequencial sem sobreposição.**
   - `SnmpPoller.runOnce()` percorre **todos** os hosts com SNMP **em série** e ignora disparos enquanto um ciclo
     ainda roda (`if (this.running) return`).
   - O intervalo efetivo de cada host é então aproximadamente a duração do ciclo inteiro, arredondada para o
     próximo disparo do `setInterval`.
   - Isso explica o valor irregular: a posição do host na fila e o tempo dos outros hosts variam a cada ciclo.
2. **Hosts lentos ou com timeout.** Um host que não responde, ou que tem muitas interfaces (MX204 com 174, o F1A),
   alonga o ciclo de todos os demais.
3. **Trabalho extra por host dentro do mesmo ciclo:**
   - redescoberta de interfaces a cada `INTERFACE_REFRESH_MILLISECONDS` (1 h);
   - enriquecimento óptico por SNMP;
   - **fallback por SSH** (`sshInterfaces.enrichOpticalPower` / `enrichInterfaces`) nos hosts com `sshEnabled`.
4. **SSH falho no MX204.**
   - No inventário, o MX204 está com SSH habilitado na porta **22**, que não responde. O SSH real atende na 2222.
   - A saúde SSH registrou falha (`SSH transport failed`) às 00:30:30.87 UTC, cerca de 1,5 s antes do sucesso SNMP
     (00:30:32.37). Isso sugere que o fallback SSH é tentado em todo ciclo.
   - Se houver tempo de espera de conexão envolvido, ele soma ao ciclo, e pode haver outros hosts na mesma condição.

## Como investigar (somente leitura, quando autorizado)

- Reconstruir a ordem e a duração do ciclo pelos `lastPollingAt` e `DeviceSourceHealth.lastSuccess`/`lastFailure` de
  todos os hosts, e comparar com os timestamps das amostras.
- Medir, nos logs da API (journal), o tempo por host e os timeouts de SNMP e SSH.
- Confirmar o valor efetivo de `SNMP_POLL_INTERVAL_SECONDS`, com autorização para ler o ambiente do serviço.
- Contar as interfaces por host e identificar quais hosts têm `sshEnabled` com SSH sempre falhando.

## Fora de escopo até decisão

- Alterar o intervalo global, paralelizar o poller ou mudar timeouts.
- Corrigir a porta SSH do MX204 no inventário. Seria o caso de verificar se reduz o ciclo, mas exige autorização,
  porque muda o inventário.

O painel do MX204 já trata o intervalo real: o limiar de "desatualizado" é configurável por
`DDOS_JUNIPER_LIBERAR_SNMP_STALE_SECONDS` (padrão 20 min), e a tela mostra o intervalo **observado**, nunca o
configurado.
