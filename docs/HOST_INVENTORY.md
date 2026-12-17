# Inventário de hosts, fontes e descoberta assistida

## Modelo

`HostRecord` especializa o `Device` global. Um host pode existir sem mapa e pode participar de vários mapas. `MapNode` continua contendo apenas `deviceId`, posição, lock e origem da posição. Importar um host nunca cria `MapNode`.

As fontes são complementares e independentes:

- Zabbix: status, métricas, histórico e referências de itens;
- SNMP: LLDP e, quando houver transporte configurado, IF-MIB;
- SSH: fallback/complemento de LLDP e dados específicos do fabricante.

O schema persiste `useZabbix`, `sshEnabled` e `snmpEnabled` separadamente, além do estado e dos timestamps seguros de cada fonte. A migration inicial está em `apps/api/prisma/migrations/20260814150000_initial_inventory/migration.sql`.

## Segurança

`CredentialVault` usa AES-256-GCM com IV aleatório. A chave deve ser uma string base64 que decodifique exatamente 32 bytes. A API rejeita novos segredos se `CREDENTIAL_ENCRYPTION_KEY` estiver ausente. Senha SSH, community, senhas SNMPv3 e token Zabbix não aparecem em DTOs, query strings ou erros públicos.

Os objetos de leitura expõem somente `credentialConfigured: boolean`. Em produção, a chave deve vir de um secret manager, a API deve usar TLS e os logs devem ter redaction adicional na camada de observabilidade.

## Importação Zabbix

1. `POST /api/hosts/import/zabbix/preview` consulta a versão, `host.get` e `item.get`.
2. O backend marca correspondências por Zabbix hostid, hostname e IP.
3. O frontend permite pesquisa, filtro, seleção individual e seleção de todos os resultados visíveis.
4. `POST /api/hosts/import/zabbix` recebe `previewId` e apenas os `hostIds` escolhidos.
5. Os Devices são criados sem mapa; interfaces são agrupadas por ifIndex e mantêm referências dos itens.

O modo de autenticação padrão é `AUTH_FIELD`, compatível com Zabbix 6.0.33:

```json
{
  "jsonrpc": "2.0",
  "method": "host.get",
  "params": {},
  "auth": "TOKEN",
  "id": 1
}
```

`apiinfo.version` é a exceção e não recebe autenticação.

## Descoberta incremental

`preview` consulta o seed escolhido, normaliza LLDP, correlaciona inventário/Zabbix e classifica cada vizinho. Ele não altera hosts, nodes, links ou o timestamp da última descoberta.

No `apply`, cada vizinho recebe uma ação explícita:

- `LINK_ONLY`: host e node já presentes; cria somente o link ausente;
- `ADD`: usa host existente ou candidato Zabbix, adiciona node se necessário e cria link;
- `ADD_UNMONITORED`: cria host de origem `DISCOVERY`, node e link;
- `IGNORE`: não altera nada.

Matches ambíguos permanecem ignorados até o operador selecionar um Device. O fluxo não dispara descoberta recursiva.

## Busca global de interfaces e VLAN

`GET /api/interfaces/search` pesquisa o inventário no backend por nome da interface, alias, descrição, `ifIndex`, hostname/nome do equipamento e IP de gerenciamento. A rota usa a autenticação normal da API, exige pelo menos 2 caracteres e limita a resposta a no máximo 50 itens. O frontend aplica debounce de 250 ms e solicita 40 itens inicialmente.

VLAN ainda não é um atributo estruturado de `Interface`/`NetworkInterface`. Também não existe endereço IP próprio por interface; o IP retornado pela busca é o IP de gerenciamento do equipamento. Por isso, a busca atual não infere VLAN por regex no nome e retorna `vlan: null`.

Para suportar VLAN corretamente, será necessário modelar e popular, no mínimo:

- endereços por interface (endereço, prefixo e, quando aplicável, VRF);
- VLANs e associações por interface, incluindo modo tagged/untagged e PVID;
- encapsulação de subinterfaces, separada do nome exibido da porta;
- coleta normalizada via Q-BRIDGE-MIB/adapters de fabricante e enriquecimento SSH;
- índices de busca para VLAN, endereços e associações após a origem desses dados estar definida.

Nenhuma migration de VLAN foi criada nesta etapa.

## Reconciliação de interfaces e estado atual

O estado atual do inventário **não** é mais o MVP em memória: a API consolidada usa persistência Prisma/PostgreSQL, autenticação/RBAC, coleta SNMP/SSH real e reconciliação segura de interfaces. O guia canônico é [`INVENTARIO_INTERFACES.md`](./INVENTARIO_INTERFACES.md).

- **Descoberta completa × parcial**: `discoverInterfacesDetailed` só marca `complete=true` quando `ifNumber` é igual à quantidade de `ifIndex` únicos válidos e todos os walks IF-MIB terminam sem erro. Somente descoberta completa reconcilia ausências (`replaceInterfaces(..., { reconcileMissing: true })`).
- **Interfaces ausentes**: são marcadas `UNKNOWN` (`operStatus='UNKNOWN'`, `adminStatus='UNKNOWN'`), **sem DELETE**; histórico, links e referências são preservados; o retorno da interface restaura o estado real.
- **Reutilização de `ifIndex`**: identidade diferente no mesmo ifIndex positivo aposenta a linha antiga com `ifIndex` sintético negativo único (`-(abs(ifIndex)+1)` etc.), mantendo ID/histórico, e cria nova linha para a nova interface.
- **Evidência**: 43 interfaces fantasmas reconciliadas como `UNKNOWN` na IMPLANTAR em 2026-12-17 (8 com histórico preservado; 35 nunca amostraram); 4 interfaces da OLT X15 não eram fantasmas e foram resolvidas pela correção BIGINT (76 interfaces / 64 GPON).
- **UNKNOWN/painéis**: 9 painéis referenciam 8 interfaces UNKNOWN sem substituta equivalente comprovada; não substituir automaticamente ([`UNKNOWN_INTERFACE_PANELS.md`](./UNKNOWN_INTERFACE_PANELS.md)).
- **MPLS/AC**: `INVENTARIO_AC_OBSOLETOS_SNMP.md` registra que a persistência de `MplsAc` só faz upsert e pode manter ACs possivelmente obsoletos; achado separado, não corrigido nesta fase.

### Limitações atuais (reais)

- VLAN não é atributo estruturado de `Interface`/`NetworkInterface` e não há IP próprio por interface; a busca global retorna `vlan: null` e o IP de gerenciamento do equipamento. Modelagem/coleta de VLAN exige migration e adapters futuros.
- A correlação Zabbix cobre os padrões `net.if.*`; templates customizados podem exigir novas regras.
- O enriquecimento SSH depende de conectividade/porta correta e é apenas complementar; falha SSH não invalida descoberta SNMP válida.
- `BHE-VTA-6730-MPLS-02` está sem coleta por falha preexistente de conectividade (`10.100.101.1` inalcançável); ver [`HOMOLOGACAO_SNMP_PARALELO.md`](./HOMOLOGACAO_SNMP_PARALELO.md).
- A coleta de sessões PPPoE individuais não está comprovada/publicada; `search_pppoe_sessions` permanece desabilitado por padrão.
