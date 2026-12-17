# Revisão dos painéis com interfaces UNKNOWN

> Contexto consolidado de reconciliação, `ifIndex` e inventário: [`INVENTARIO_INTERFACES.md`](./INVENTARIO_INTERFACES.md). Este documento preserva a revisão detalhada dos painéis.

Data da fotografia: 2026-12-17 (produção, API `b84e58bc` / Web `4cc0de90`). Revisão somente leitura; **nenhum painel, vínculo ou histórico foi alterado**.

- Inventário: 74 interfaces com status `UNKNOWN` na operadora IMPLANTAR.
- 9 painéis de dashboards referenciam 8 interfaces UNKNOWN distintas:

| Painel    | Dashboard                  | Equipamento / interface    | ifIndex | Alias                           | Observação                                                 |
| --------- | -------------------------- | -------------------------- | ------: | ------------------------------- | ---------------------------------------------------------- |
| `cl-166`  | CLIENTES (gauge CDN GGC01) | NE8-IXBR — Eth-Trunk1.4000 |     221 | GGC                             | Sem substituta equivalente comprovada no mesmo equipamento |
| `cl-42`   | CLIENTES (UNE CDN)         | NE8-IXBR — Eth-Trunk1.3048 |     226 | CDN-UNE                         | Sem substituta equivalente comprovada no mesmo equipamento |
| `cl-221`  | CLIENTES (UNE IP)          | F1A — Eth-Trunk1.3501      |     212 | UNE                             | Mesma interface de `up-73-1`                               |
| `up-20-1` | UPLINKS BGP                | F1A — Eth-Trunk1.2518      |     288 | `2518-JUSTNET-IP-AS271217_10GB` | Sem substituta equivalente comprovada                      |
| `up-46-1` | UPLINKS BGP                | F1A — Eth-Trunk1.3667      |     308 | IDEALNET                        | Sem substituta equivalente comprovada                      |
| `up-53-1` | UPLINKS BGP                | F1A — Eth-Trunk1.3973      |     258 | `JUSTNET L2L LIVINET_10GB`      | Sem substituta equivalente comprovada                      |
| `up-65-1` | UPLINKS BGP                | F1A — Eth-Trunk1.3026      |     153 | RNJ_10GB                        | Sem substituta equivalente comprovada                      |
| `up-66-1` | UPLINKS BGP                | F1A — Eth-Trunk1.3030      |     156 | RNJ-02_10GB                     | Sem substituta equivalente comprovada                      |
| `up-73-1` | UPLINKS BGP                | F1A — Eth-Trunk1.3501      |     212 | UNE                             | Mesma interface de `cl-221`                                |

## Análise de substitutas

Foram encontradas interfaces com nomes/aliases semelhantes em outros equipamentos ou VLANs, porém nenhuma com evidência de que represente o mesmo serviço no mesmo equipamento/porta:

- em `NE8-IXBR`, `Eth-Trunk1.4010` (GGC-50GB, ifIndex 344, atualmente DOWN) não é equivalente comprovado de `Eth-Trunk1.4000` (GGC);
- em `BHE-VTA-6730-MPLS-01`, VLANs `Vlanif4000`/`Vlanif3048`/`Vlanif2518`/etc. e `Eth-Trunk21`/`23`/`100GE0/0/2` (UNE) são interfaces de outra função/camada, não substitutas automáticas;
- interfaces equivalentes de outros roteadores (`BHE-VTA-S6750-MPLS-01`, `BHE-MQT-6730...`) também não comprovam a mesma identidade de serviço.

Cerca de 22 linhas de `BgpPeer` ainda referenciam essas interfaces UNKNOWN; todas as referências e históricos foram preservados. Qualquer substituição exige confirmação do operador com evidência da mesma interface/serviço; não fazer troca automática por nome, alias ou ifIndex aproximado.
