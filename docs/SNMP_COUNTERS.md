# Coleta de counters SNMP

> Regras aplicadas pelo coletor SNMP atual (`SnmpService`/`SnmpPoller`/`ParallelSnmpPoller`). Visão geral da arquitetura e do piloto paralelo: [`COLETORES_SNMP.md`](./COLETORES_SNMP.md). Perfis e enriquecimento: [`SNMP_PROFILES_AND_ENRICHMENT.md`](./SNMP_PROFILES_AND_ENRICHMENT.md). Retenção: [`BANCO_DE_DADOS.md`](./BANCO_DE_DADOS.md).

Taxas devem sempre usar o intervalo real medido entre as amostras:

```text
rate_bits_per_second = (delta_counter_octets * 8) / delta_time_real_seconds
```

Exemplo: se as leituras ocorrerem em `10:00:00.218` e `10:00:31.874`, o divisor é `31.656` segundos, nunca o intervalo configurado de 30 segundos. Usar o intervalo nominal cria bursts artificiais quando há jitter de polling.

## Regras necessárias

- preferir `ifHCInOctets` e `ifHCOutOctets` (`Counter64`) em interfaces rápidas;
- registrar timestamp monotônico o mais próximo possível de cada leitura;
- descartar o primeiro ponto, que não possui delta anterior;
- identificar reboot por `sysUpTime`, descontinuidade ou counter menor que o anterior;
- não interpretar reset como wrap;
- tratar wrap apenas quando o tipo e a proximidade do limite o tornam plausível;
- usar `ifHighSpeed` quando a velocidade não couber em `ifSpeed`;
- marcar velocidade desconhecida em vez de inventar uma capacidade;
- rejeitar ou sinalizar taxas fisicamente impossíveis acima da capacidade, considerando tolerância operacional;
- armazenar qualidade da amostra, origem e timestamps junto da taxa calculada;
- evitar polling sincronizado de toda a frota; aplicar jitter controlado sem alterar o cálculo pelo tempo real.

## Implementação atual

- strings recebidas como `Uint8Array` são decodificadas como UTF-8, sem converter bytes
  em listas de números ASCII;
- `ifHCInOctets`/`ifHCOutOctets` têm precedência estrita: erro ou tabela HC incompleta **falha o POLL** e nunca cai silenciosamente para 32 bits; o fallback legado (`ifInOctets`/`ifOutOctets`) só é usado quando **ambos** os walks HC estão vazios e é persistido explicitamente como `counterWidth=32`/`counterSource=LEGACY`;
- cada amostra persiste `counterWidth` e `counterSource`; o cálculo de taxa só compara amostras de mesma largura e mesma origem (`COUNTER_WIDTH_CHANGED`/`COUNTER_SOURCE_CHANGED`/`COUNTER_PROVENANCE_UNKNOWN` viram nova baseline, nunca delta entre 64 e 32 bits); Counter32 usa aritmética de wrap quando plausível; sentinelas e valores inválidos são descartados;
- `ifHighSpeed` tem precedência quando é positivo; caso contrário usa-se `ifSpeed`; quando `speedBps=0/nulo`, `interface-capacity.ts` busca evidência segura (`SPEED_BPS` → `PARENT_SPEED_BPS` → token do nome como `100GE`/`Eth-Trunk` → soma física do equipamento) sem teto arbitrário, preservando 10/40/100/200/400G+, agregações e subinterfaces;
- taxas usam o intervalo real entre timestamps; intervalos inválidos/desatualizados são rejeitados; polls com menos de 45 segundos desde a amostra persistida não gravam uma falsa taxa zero;
- erros, descartes e estado operacional acompanham cada amostra histórica;
- `quarantinedAt`/`quarantineReason` (aditivos) excluem amostras inválidas de tráfego de leitores/agregadores via `USABLE_TRAFFIC_SAMPLE_SQL`; erros/descartes usam `USABLE_TRAFFIC_SAMPLE_BASE_SQL` (validade base sem quarentena) para não invalidar métricas legítimas, preservando os valores originais para auditoria;
- resposta HTTP processada não é confundida com saúde da fonte: os testes retornam um
  `ConnectionTestResult.state`, e walks/gets sem valores válidos não marcam a fonte como conectada.

Para counters de 32 bits em links rápidos, o wrap pode ocorrer em segundos. Se `Counter64` não existir, a interface pode ser coletada via fallback legado explícito, mas o delta nunca é comparado contra uma amostra 64 bits; a mudança de proveniência cria nova baseline e registra a qualidade correspondente. A regressão do incidente de 18/12/2026 (49.152 Gbps) está coberta em `traffic-rate.test.ts`/`snmp-service.test.ts`; detalhes em [`CORRECOES_SNMP_P0_P1_20261218.md`](./CORRECOES_SNMP_P0_P1_20261218.md).

**Produção (2026-12-18):** a migration `20261218120000_snmp_counter_integrity` foi aplicada às 18:47:11 UTC; as amostras novas passaram a persistir `counterWidth=64`/`counterSource=HC` e as baselines iniciais usam `rxBps=txBps=-1` sem gerar zero artificial. Valores negativos diferentes de `-1` e picos acima da capacidade são rejeitados; resultados da homologação real em [`PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md`](./PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md). **Após a continuidade:** API ativa `snmp-metric-separation-55d8cb3b` (retenção `55d8cb3b…`); a recuperação histórica foi autorizada e executada — **3.838 linhas quarentenadas**, **1.812 buckets** em backup, **937 buckets** alterados, **0 buckets de erros/descartes alterados**, 2 `SnmpRecoveryRun`; o histórico anterior ao incidente permanece com `counterWidth`/`counterSource` nulos (desconhecidos). Detalhes em [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md) §4.
