# Simulação do ciclo de vida dos alarmes (somente leitura)

Reproduz a decisão do `AlarmEngine` sobre os alarmes **reais** de uma instalação,
sem escrever nada no banco. Serve para homologar a correção de alarmes órfãos
antes de publicar e para comparar o antes/depois.

## Como funciona

1. `sim-export.sql` extrai, por `SELECT`, apenas os dados necessários:
   alarmes ativos ópticos, amostras dos últimos 70 min, interfaces e thresholds
   do equipamento, regras habilitadas, interfaces presentes em `Link`.
2. `sim-alarm-lifecycle.ts` instancia o `AlarmEngine` de verdade com
   repositórios que **capturam** `openMetricAlarm` / `resolveMetricAlarm` /
   `escalateMetricAlarm` em vez de persistir.

Nenhuma conexão de escrita, nenhuma migration, nenhuma alteração de serviço.

## Uso

```bash
# 1. extrair os dados (somente SELECT)
#    o psql roda como postgres, entao o diretorio precisa ser gravavel por ele
mkdir -p /tmp/sim && chmod 1777 /tmp/sim
sudo -n -u postgres psql -d netvision -f deploy/rebuild/sim-export.sql
# o sim-export.sql grava os JSONs em /tmp/sim/

# 2. rodar a simulacao a partir da raiz do projeto (precisa de tsx)
SIM_INPUT_DIR=/tmp/sim npx tsx deploy/rebuild/sim-alarm-lifecycle.ts
```

Para comparar com o release em produção, rode o mesmo script em um checkout do
release anterior — a decisão muda porque o código muda, os dados são os mesmos.

## Saída

- quantos alarmes seriam resolvidos, quantos permanecem e por quê;
- a cauda das últimas 4 amostras, em % de proximidade **na janela de
  recuperação** (`WARNING` quando existir, senão `HARD`);
- garantia de que não haveria escalada nem abertura de alarme novo.
