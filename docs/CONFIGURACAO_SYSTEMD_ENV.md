# Configuração efetiva de processos systemd — EnvironmentFile × Environment (2026-12-18)

## Regra do systemd

- `Environment=` define variáveis para o processo, mas **`EnvironmentFile=` tem precedência sobre `Environment=`**: qualquer chave presente em um arquivo lido por `EnvironmentFile=` sobrescreve o valor definido por `Environment=`, independentemente de o `Environment=` estar na unidade principal ou em um drop-in.
- Quando existem vários `EnvironmentFile=`, os arquivos são lidos na ordem em que aparecem na configuração efetiva; **o último arquivo que define a chave vence**. Drop-ins adicionam linhas de `EnvironmentFile=` à lista da unidade, portanto um arquivo adicionado por drop-in posterior é lido depois dos arquivos da unidade base.
- Consequência prática: um drop-in que tenta desligar uma flag com `Environment=MITIGATION_AUTO_LIFECYCLE_ENABLED=0` **não** sobrescreve um `EnvironmentFile` que define a mesma chave como `1`. Para fixar um valor por drop-in é necessário usar um `EnvironmentFile=` adicional (com nome/ordem posteriores a todos os demais arquivos que definem a chave) apontando para um arquivo com o valor desejado, ou alterar o arquivo autoritativo.

## Como verificar (somente leitura)

```bash
systemctl show netvision-api -p EnvironmentFiles
systemctl show netvision-api -p Environment | tr ' ' '\n' | grep -E '^MITIGATION_|^SNMP_' | sort
# processo em execução: apenas nomes/valores de flags autorizadas, nunca imprimir segredos
tr '\0' '\n' < /proc/$(systemctl show netvision-api -p MainPID --value)/environ \
  | grep -E '^(MITIGATION_AUTO_(LIFECYCLE|EXECUTION|REMOVE|PERSISTENCE)_ENABLED|MITIGATION_LIVE_WRITE_ENABLED|MITIGATION_FAST_POLL_MODE)=' | sort
```

- `systemctl show -p Environment` mostra o ambiente consolidado que o systemd entregará no próximo start; `/proc/<pid>/environ` mostra o ambiente efetivo do processo em execução (pode divergir até o próximo restart).
- Não usar `systemctl show -p EnvironmentFiles` para inferir valores: ele lista caminhos, não conteúdos; vários arquivos de `deploy/`/`/etc/netvision*` podem definir a mesma flag.

## Observação da IMPLANTAR (somente leitura, 2026-12-18 ~17:40 UTC)

- A unidade efetiva possui múltiplos `EnvironmentFile=` (`.env`, `/etc/netvision-fast-bridge/*.env`, `/etc/netvision/*.env` e `/etc/netvision-snmp-pilot/pilot.env`), além de muitos drop-ins `zzzz...`; a precedência é decidida pela ordem desses arquivos, não pelo conteúdo dos drop-ins `Environment=`.
- O diagnóstico às 16:31 UTC registrou `MITIGATION_AUTO_LIFECYCLE_ENABLED=1` no processo efetivo apesar de drop-in com `Environment=...=0`, confirmando a regra acima. Uma leitura posterior no mesmo dia mostrou `systemctl show` com `MITIGATION_AUTO_LIFECYCLE_ENABLED=0`, `MITIGATION_LIVE_WRITE_ENABLED=false`, `MITIGATION_AUTO_EXECUTION_ENABLED=0`, `MITIGATION_AUTO_REMOVE_ENABLED=0`, `MITIGATION_AUTO_PERSISTENCE_ENABLED=1` e `MITIGATION_FAST_POLL_MODE=OFF`; isso reflete o último `EnvironmentFile` da lista vigente e deve ser reconferido no processo antes de qualquer publicação. **Nenhuma unidade, drop-in ou arquivo de ambiente foi alterado por esta tarefa.**
- O código das correções P0/P1 não depende mais de `onReady` aguardar SSH/SNMP; ainda assim, a configuração efetiva precisa corresponder à documentada antes de qualquer restart/deploy. A política autorizada de automações não foi alterada.

## Recomendação para publicações futuras

1. Definir a flag no arquivo de ambiente autoritativo (ou em `EnvironmentFile=` de drop-in com ordenação posterior a todos os arquivos que tocam a mesma chave), nunca apenas com `Environment=`.
2. Antes do restart, conferir `environmentFiles` + `Environment`; depois, conferir `/proc/<pid>/environ` (chaves permitidas, sem segredos) e `/health` + `/ready`.
3. Registrar no rollback o arquivo/drop-in usado e manter o valor anterior em snapshot verificado.
