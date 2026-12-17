# Fingerprints SSH da cobertura MCP VSI — obtenção e confirmação (procedimento)

Estado: **procedimento + ferramenta prontos; nenhuma captura real foi feita**. Executar só com autorização explícita.

## Princípios

1. **Nunca confiar na primeira chave vista (sem TOFU automático).** Uma chave capturada é só um *candidato* (`UNCONFIRMED`). Só vira pin depois da confirmação independente (passo 4) e da aprovação de uma segunda pessoa.
2. **Handshake-only.** A captura usa o mesmo cliente `ssh2` e o mesmo cálculo (`SHA256:<base64 sem '='>`) do verificador do diagnóstico, mas o `hostVerifier` **recusa** a chave logo após registrá-la: a conexão cai **antes da autenticação** (nenhuma senha/usuário/chave privada é enviada; provado em teste com servidor SSH local: 0 tentativas de login). Uma conexão por alvo, em série, sem retry.
3. **O pin vale para o algoritmo negociado.** O verificador compara a chave que o servidor apresenta ao cliente `ssh2` (ex.: BHE-VTA usa `ecdsa-sha2-nistp521`). Capturar com a mesma ferramenta/defaults evita pin de algoritmo diferente; se o equipamento passar a preferir outra chave, a sessão **falha fechada** (mismatch) e o procedimento é repetido.
4. **Comparar a fingerprint inteira (43 caracteres), nunca prefixo.** Há precedente de divergência aparente por fragmento citado (`ssh-hostkey-evidence.test.ts`).
5. O arquivo de cobertura **nunca** é escrito pela ferramenta; a promoção é manual, revisada e expirante.

## Passos

**0. Alvos (somente leitura).** Gerar `alvos.json` (`hostId`, `endpoint`, `port`) a partir do inventário da IMPLANTAR com `ampliacao-cobertura-mcp/homologacao/gera-alvos-body.sh` (SELECT somente leitura; o arquivo contém IPs: 0600, fora do git, apagar ao final).

**1. Verificar os pins já existentes (4 hosts do perfil legado).** Executar com `--expected pins-legado.json`. Exigido: `MATCHES_EXPECTED`. `MISMATCH_EXPECTED` = **parar** (rotação de chave ou interposição): investigar com o responsável pelo equipamento antes de qualquer outra ação.

**2. Capturar os candidatos novos.** Da própria IMPLANTAR (o mesmo ponto de rede do coletor), `--execute --authorization <ID>`, intervalo mínimo de 3 s, resultado em `candidatos.json` (todos `UNCONFIRMED`).

**3. Registrar a evidência** por host: algoritmo, fingerprint completa, data/hora UTC, autorização, ponto de captura.

**4. Confirmação independente (obrigatória, por host novo).** Duas fontes que **não** sejam a própria captura:
   a. *Fora de banda:* o engenheiro de rede, no console/plano de gerência do equipamento, exibe a chave pública do servidor SSH (comando do VRP da versão do equipamento — a confirmar por ele) e calcula o SHA256; compara-se caractere a caractere com o candidato;
   b. *Segundo ponto de vista:* nova captura handshake-only a partir de **outro** ponto de rede, com o mesmo resultado (reduz o risco de interposição no trecho do primeiro ponto).
   Qualquer divergência = candidato descartado e incidente aberto.

**5. Promoção.** Copiar para `hostKeyPins` do arquivo de cobertura **somente** fingerprints confirmadas (passo 4). Revisão por segunda pessoa; arquivo `0600 root`; validade ≤ 30 dias (máx. 90 do esquema); instalação por mudança autorizada.

**6. Prova de uso.** A primeira sessão autenticada de cada host valida o pin no verificador (mismatch ⇒ nenhum comando é enviado). Rotação/expiração: refazer os passos 1–5.

## Ferramenta

```
cd apps/api
npx tsx ../../tools/vsi-mcp-coverage/pin-capture.ts --targets alvos.json --expected pins-legado.json            # PLANO (nenhuma conexão)
npx tsx ../../tools/vsi-mcp-coverage/pin-capture.ts --targets alvos.json --out candidatos.json --execute --authorization <ID>
```

Sem `--execute` só imprime o plano. `--authorization` é obrigatório para executar. Testes: `apps/api/src/pin-capture.test.ts` (somente loopback e chaves geradas no teste).

## Auxiliar de conversão (C1.1)

`tools/vsi-mcp-coverage/pubkey-fingerprint.ts` calcula, **offline**, a fingerprint no formato do verificador a partir da chave pública como o equipamento a exibe (linha OpenSSH, PEM, DER base64/hex ou ponto EC bruto `04‖X‖Y`) e compara com o candidato (`IGUAL`/`DIFERENTE`). Testes em `apps/api/src/pubkey-fingerprint.test.ts` (chaves geradas no teste). Fontes independentes já pesquisadas na C1.1: `known_hosts` do servidor (sem entradas para os 12 hosts), backups de configuração de equipamentos (inexistentes) e histórico local (só os dois hosts BHE-VTA).
