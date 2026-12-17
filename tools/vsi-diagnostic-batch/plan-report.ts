/**
 * Relatorio OFFLINE do plano de autorizacao em lote do diagnostico humano (somente leitura; nenhuma conexao, nenhuma credencial).
 * Le um SNAPSHOT do inventario exportado por consulta somente leitura (ver `inv-export-body.sh`) e usa o MESMO codigo de
 * elegibilidade/plano que a API.
 *
 * uso: npx tsx tools/vsi-diagnostic-batch/plan-report.ts <snapshot.json> <saida-sem-extensao> [ttlDias=7]
 *      gera <saida>.json (plano completo) e <saida>.md (relatorio para revisao).
 *
 * PLAN_BATCH_PROFILES_FILE=<json com {"profiles":[...]}>: perfis do LOTE hoje vigentes (ex.: os aprovados), para pre-visualizar
 * RENOVACAO/ATUALIZACAO (ex.: inclusao da operacao MAC) sem tocar em nenhum perfil real. So leitura de um arquivo local.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseVsiAccessProfile, type VsiAccessProfile } from '../../apps/api/src/infrastructure/mpls/vsi-diagnostic-ssh';
import { BATCH_REASON_MESSAGES, type BatchHost, type BatchReason } from '../../apps/api/src/infrastructure/mpls/vsi-diagnostic-batch/eligibility';
import { buildBatchPlan, type BatchAction, type TrustedHostKey } from '../../apps/api/src/infrastructure/mpls/vsi-diagnostic-batch/plan';
import type { CoverageFacts } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/coverage-policy';

interface SnapHost {
  id: string;
  name: string;
  status: string;
  vendor: string | null;
  model: string | null;
  deviceType: string;
  sshEnabled: boolean;
  bgpMonitoringEnabled: boolean;
  ssh: BatchHost['ssh'];
  sshHealth: { state: string; lastSuccess: string | null } | null;
  sysName: string | null;
  sysDescr: string | null;
  mpls: { vsiSupported: boolean; discoveryState: string } | null;
  vsiCount: number;
  auto: boolean | null;
  /** Snapshot antigo sem estado do equipamento: o UP foi ASSUMIDO e precisa ser refrescado. */
  statusUnverified?: boolean;
}
interface Snapshot {
  /** Aviso livre exibido no topo do relatorio (ex.: origem/idade do snapshot). */
  banner?: string;
  generatedAt: string;
  denied: string[];
  hosts: SnapHost[];
  manualProfiles: unknown[];
  mcpKeys: Array<{ hostId: string; endpoint: string; port: number; fingerprint: string }>;
}

const [, , input, output, ttlArg] = process.argv;
if (!input || !output) {
  console.error('uso: plan-report.ts <snapshot.json> <saida-sem-extensao> [ttlDias]');
  process.exit(2);
}
const snap = JSON.parse(readFileSync(input, 'utf8')) as Snapshot;
const now = Date.parse(snap.generatedAt) || Date.now();

const manual: VsiAccessProfile[] = [];
for (const entry of snap.manualProfiles) {
  try {
    manual.push(parseVsiAccessProfile(entry));
  } catch {
    /* perfil manual invalido no snapshot: ignorado (o runtime tambem o ignoraria) */
  }
}
const hosts: BatchHost[] = snap.hosts.map((h) => ({
  id: h.id, name: h.name, status: h.status, vendor: h.vendor, model: h.model, deviceType: h.deviceType, sshEnabled: h.sshEnabled, ssh: h.ssh,
  bgpMonitoringEnabled: h.bgpMonitoringEnabled, sourceHealth: h.sshHealth ? { SSH: h.sshHealth } : {},
}));
const factsById = new Map<string, CoverageFacts>(
  snap.hosts.map((h) => [
    h.id,
    {
      platform: h.sysDescr ? { sysName: h.sysName, sysDescr: h.sysDescr } : null,
      // mesma derivacao do repositorio MPLS: verdadeiro se oferece VSI; desconhecido se nunca descoberto; falso caso contrario
      vsiSupported: h.mpls ? (h.mpls.vsiSupported ? true : h.mpls.discoveryState === 'UNKNOWN' ? null : false) : null,
      autoMitigation: h.auto,
    },
  ]),
);
const trustedKeys: TrustedHostKey[] = [
  ...manual.map((p) => ({ hostId: p.hostId, endpoint: p.endpoint, port: p.port, fingerprint: p.fingerprint, source: 'HUMAN_PROFILE' as const })),
  ...snap.mcpKeys.map((k) => ({ ...k, source: 'MCP_PROFILE' as const })),
];
const ttlDays = Number(ttlArg ?? 7);
// Politica da chave de host (igual a da API: TOFU por padrao; PLAN_HOSTKEY_POLICY=CONFIRMED reproduz a confirmacao manual).
const hostKeyPolicy = (process.env.PLAN_HOSTKEY_POLICY ?? 'TOFU').toUpperCase() === 'CONFIRMED' ? 'CONFIRMED' : 'TOFU';
const batchProfiles: VsiAccessProfile[] = process.env.PLAN_BATCH_PROFILES_FILE
  ? (JSON.parse(readFileSync(process.env.PLAN_BATCH_PROFILES_FILE, 'utf8')) as { profiles: unknown[] }).profiles.map((p) => parseVsiAccessProfile(p))
  : [];
const plan = buildBatchPlan({ hosts, facts: (id) => factsById.get(id) ?? {}, ctx: { denied: new Set(snap.denied), now }, manualProfiles: manual, batchProfiles, trustedKeys, hostKeyPolicy, knownHostKeys: [], ttlDays });
writeFileSync(`${output}.json`, JSON.stringify({ snapshotAt: snap.generatedAt, plan }, null, 2));

// ---------------------------------------------------------------- Markdown
const name = new Map(snap.hosts.map((h) => [h.id, h]));
const line = (...c: Array<string | number>) => `| ${c.join(' | ')} |`;
const out: string[] = [];
const s = plan.summary;
out.push(`# Plano de autorização em lote — Diagnóstico humano VSI/VPLS`, '', `Inventário: snapshot de ${snap.generatedAt} (somente leitura). TTL proposto dos perfis: ${plan.ttlDays} dias. Hash do plano: \`${plan.planHash.slice(0, 16)}…\``, '');
if (snap.banner) out.push(`> **ATENÇÃO — resultado PROVISÓRIO.** ${snap.banner}`, '');
if (snap.hosts.some((h) => h.statusUnverified)) out.push('> O snapshot não traz o estado (UP/DOWN) dos equipamentos: o UP foi **assumido**. Só a exportação somente leitura atual (`inv-export-body.sh`) confirma o UP e traz endpoints/usuários reais.', '');
out.push('## 1. Números', '', line('Item', 'Qtde'), line('---', '---:'));
const upSsh = snap.hosts.filter((h) => h.status === 'UP' && h.sshEnabled && h.ssh?.credentialConfigured).length;
out.push(line('Equipamentos no inventário', s.total), line('UP com SSH habilitado e credencial cadastrada (pré-condição, NÃO é SSH validado)', upSsh), line('**Elegíveis** (compatíveis com o motor humano)', s.eligible), line('**Não elegíveis / excluídos**', s.notEligible));
out.push(line('Elegíveis com perfil MANUAL já existente (lote não altera)', s.byAction.MANUAL ?? 0), line('Elegíveis a CONCEDER (GRANT)', s.byAction.GRANT ?? 0), line('— ativa na aprovação (chave confiável ou política TOFU)', plan.items.filter((i) => i.action === 'GRANT' && i.activation === 'ACTIVE_ON_APPROVAL').length), line('— aguardando confirmação manual da chave SSH', plan.items.filter((i) => i.action === 'GRANT' && i.activation === 'PENDING_HOST_KEY').length));
out.push(line('Sem suporte de comandos no motor humano', s.withoutCommandSupport.length), '');

const reasonText = (r: BatchReason) => BATCH_REASON_MESSAGES[r];
out.push('## 2. Não elegíveis — motivo principal', '', line('Motivo', 'Qtde', 'Equipamentos'), line('---', '---:', '---'));
const byReason = new Map<BatchReason, string[]>();
for (const it of plan.items) if (!it.assessment.eligible) byReason.set(it.assessment.primaryReason!, [...(byReason.get(it.assessment.primaryReason!) ?? []), it.name]);
for (const [r, names] of [...byReason].sort((a, b) => b[1].length - a[1].length)) out.push(line(`\`${r}\` — ${reasonText(r)}`, names.length, names.slice(0, 40).join(', ') + (names.length > 40 ? ` … (+${names.length - 40})` : '')));
out.push('');

out.push('## 3. Equipamentos sem suporte de comandos (motor humano)', '', 'O motor humano só executa em **S6730 V200R022C00SPC500 / V200R021C00SPC100** (VRP_V200) e **S6750/S6700 V600R024C00SPC500** (YUNSHAN_V600); qualquer outra família/release é bloqueada em tempo de execução (`UNHOMOLOGATED_PLATFORM`).', '', line('Equipamento', 'Motivo', 'Modelo (inventário)', 'sysDescr (resumo)'), line('---', '---', '---', '---'));
for (const x of s.withoutCommandSupport) {
  const h = name.get(x.hostId)!;
  out.push(line(x.name, x.reason, h.model ?? '—', (h.sysDescr ?? '—').replace(/\s+/g, ' ').slice(0, 90).replace(/\|/g, '/')));
}
out.push('');

out.push('## 4. Elegíveis', '', line('Equipamento', 'Plataforma', 'Release', 'Ação proposta', 'Chave SSH', 'SSH (plataforma)', 'Notas'), line('---', '---', '---', '---', '---', '---', '---'));
for (const it of plan.items.filter((i) => i.assessment.eligible)) {
  const a = it.assessment;
  out.push(line(it.name, a.platform ?? '—', a.release ?? '—', it.action, it.hostKey.state === 'TRUSTED' ? `confiável (${it.hostKey.source})` : it.hostKey.state === 'TOFU' ? 'TOFU (aprende na 1ª conexão)' : it.hostKey.state === 'NEEDS_CONFIRMATION' ? 'confirmar' : '—', a.sshProof === 'RECENT_SSH_SUCCESS' ? 'conectou ≤7d' : 'não comprovado', a.vsiService === null ? 'MPLS desconhecido' : a.vsiService ? '' : ''));
}
out.push('');

out.push('## 5. Diferenças de autorização propostas', '', line('Ação', 'Qtde', 'Significado'), line('---', '---:', '---'));
const meaning: Record<BatchAction, string> = {
  GRANT: 'Conceder perfil do lote (somente leitura; vigência do TTL).', RENEW: 'Renovar perfil do lote perto de expirar.', UPDATE: 'Atualizar perfil do lote cujo cadastro ou operações autorizadas divergiram (ex.: inclusão de MAC); preserva histórico, chave TOFU e auditoria.', REVOKE: 'Revogar perfil do lote de host que deixou de ser elegível.',
  KEEP: 'Perfil do lote vigente e correto: sem mudança.', MANUAL: 'Perfil manual existente: o lote NÃO altera (renovação segue o procedimento manual).', EXCLUDED: 'Sem autorização (não elegível).',
};
for (const a of Object.keys(meaning) as BatchAction[]) if (s.byAction[a]) out.push(line(a, s.byAction[a]!, meaning[a]));
out.push('', 'Detalhe por equipamento acionável (GRANT/RENEW/UPDATE/REVOKE):', '', line('Equipamento', 'Ação', 'Ativação', 'Operações', 'Diferença'), line('---', '---', '---', '---', '---'));
for (const it of plan.items.filter((i) => i.actionable)) out.push(line(it.name, it.action, it.activation === 'ACTIVE_ON_APPROVAL' ? (it.hostKey.state === 'TOFU' ? 'ativa na aprovação (chave aprendida na 1ª conexão autorizada)' : 'ativa na aprovação (chave já confiável)') : it.activation === 'PENDING_HOST_KEY' ? 'pendente: confirmar chave SSH' : '—', it.draft ? it.draft.operations.join(', ') : '—', it.diff.length ? it.diff.map((d) => `${d.field}: ${JSON.stringify(d.from)} → ${JSON.stringify(d.to)}`).join('; ').replace(/\|/g, '/') : '—'));
out.push('');
writeFileSync(`${output}.md`, out.join('\n'));
console.log(`elegiveis=${s.eligible} nao_elegiveis=${s.notEligible} total=${s.total} grant=${s.byAction.GRANT ?? 0} manual=${s.byAction.MANUAL ?? 0} sem_suporte=${s.withoutCommandSupport.length} hash=${plan.planHash.slice(0, 12)}`);
