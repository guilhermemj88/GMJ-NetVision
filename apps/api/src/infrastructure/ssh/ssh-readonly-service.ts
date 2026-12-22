import type { ConnectionTestResult, HostRecord } from '@gmj/shared';
import type { HostRepository } from '../persistence/host-repository';
import { SshClientImpl } from './ssh-client-impl';
import {
  getSharedSshHostGate,
  SshHostBusyError,
  sshHostConcurrencyLimit,
  type SshHostLeaseRelease,
} from './ssh-host-gate';
import {
  SshReadonlyPolicyError,
  buildSshReadonlyPlan,
  resolveSshReadonlyPlatform,
  resolveSshReadonlyVendor,
  SSH_READONLY_LIMITS,
  type SshReadonlyOperation,
  type SshReadonlyPlan,
  type SshReadonlyVendor,
} from './ssh-readonly-policy';

/**
 * Execucao de leitura SSH sob demanda (MCP `ssh_read_host`).
 *
 * - A credencial vive somente no servidor (vault do host); nunca volta na resposta, no log ou em erro.
 * - O comando executado e SEMPRE o template de `ssh-readonly-policy.ts` (nenhum texto livre).
 * - Huawei VRP e Juniper Junos usam o shell de sessao curta (um comando por sessao; o Huawei recebe
 *   `screen-length 0 temporary` antes, ainda em user view); MikroTik RouterOS usa o canal `exec`.
 * - Saida e redigida (segredos comuns) e limitada em bytes/linhas.
 */

export interface SshReadonlyRequest {
  operation: SshReadonlyOperation;
  params?: Record<string, unknown>;
}

export interface SshReadonlySectionResult {
  name: string;
  ok: boolean;
  exitCode: number | null;
  output: string;
  truncated: boolean;
  /** `true` = secao deliberadamente resumida (ex.: `show route summary`); nunca apresentar como tabela completa. */
  partial?: boolean;
  note?: string;
  /** Classificacao explicita do resultado da secao (completo/parcial/truncado/erro). */
  status: SshReadonlySectionStatus;
  error?: string;
}

export type SshReadonlySectionStatus = 'COMPLETE' | 'PARTIAL' | 'TRUNCATED' | 'ERROR' | 'NOT_EXECUTED';

export interface SshReadonlyResponse {
  hostId: string;
  hostname: string;
  vendor: string;
  platform: SshReadonlyVendor;
  operation: SshReadonlyOperation;
  collectedAt: string;
  durationMs: number;
  sections: SshReadonlySectionResult[];
  /** `true` quando o orcamento total (85 s) encerrou a operacao antes da ultima secao; nunca apresentar como completa. */
  budgetExhausted?: boolean;
  /** Motivo explicito quando `budgetExhausted` (ex.: secao X nao executada por falta de orcamento). */
  budgetNote?: string;
}

export class SshReadonlyError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SshReadonlyError';
  }
}

export interface SshReadonlyClientConfig {
  vendor: SshReadonlyVendor;
  port: number;
  username: string;
  password: string;
  contextCommand: string | null;
  timeoutMs: number;
  /** Tempo para conexao + negociacao + autenticacao (ssh2 `readyTimeout`). Default 8 s (Huawei/MikroTik). */
  readyTimeoutMs?: number;
  /** Prazo total da operacao (orcamento unico, inclui handshake + secoes). Aborta e destroi o socket. */
  signal?: AbortSignal;
}

export interface SshReadonlyCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface SshReadonlyClient {
  execute(host: string, commands: string[]): Promise<SshReadonlyCommandResult[]>;
  executeExec(host: string, command: string): Promise<SshReadonlyCommandResult>;
}

export type SshReadonlyClientFactory = (config: SshReadonlyClientConfig) => SshReadonlyClient;

/** Limites de saida devolvidos ao MCP (o restante e cortado com `truncated=true`). */
export const SSH_READONLY_OUTPUT_LIMITS = {
  maxSectionBytes: 32 * 1024,
  maxTotalBytes: 64 * 1024,
  maxErrorChars: 240,
} as const;

/** Maximo de leituras SSH simultaneas no processo da API (protecao dos equipamentos e do servidor). Excedente -> 429 SSH_READ_BUSY. */
export const SSH_READONLY_CONCURRENCY_LIMIT = 2;

/**
 * Orcamento TOTAL de uma operacao de leitura SSH na API (todas as secoes, incluindo o handshake). Fica
 * abaixo do fetch do MCP (`SSH_READ_HOST_TIMEOUT_MS` 90 s), que fica abaixo do gateway (120 s) e do
 * Hermes (300 s): quando o equipamento trava, quem responde e a API com 502 SSH_TIMEOUT — o cliente
 * nunca corta antes de receber o erro e nao existe retry automatico. Envelope medido no MX204:
 * handshake 0,4–37,9 s (p90 16,6 s; teto 60 s) + comando 20 s (PING/TRACEROUTE 45 s) -> 80/85 s no
 * pior caso medido.
 */
export const SSH_READONLY_TOTAL_BUDGET_MS = 85_000;

const DEFAULT_TIMEOUT_MS = 20_000;
const PING_TRACEROUTE_TIMEOUT_MS = 45_000;
/** Abaixo disso nao vale iniciar uma secao nova dentro do orcamento total. */
const SSH_READONLY_MIN_SECTION_BUDGET_MS = 5_000;
/**
 * Junos: o sshd do MX204 (OpenSSH 9.7 sob inetd) leva de 0,4 s a ~38 s (mediana 8,7 s; p90 16,6 s) para
 * emitir o banner/KEXINIT — cada conexao nova paga esse custo. O `readyTimeout` de 8 s do ssh2 expirava antes
 * do banner (SSH_TIMEOUT 502 mesmo com a porta correta); 60 s cobre a cauda medida com folga. O prazo total
 * da secao continua limitado por `shellTimeoutMs` (`timeoutMs`), entao o teto real vira ~timeoutMs + 60 s.
 */
const JUNIPER_READY_TIMEOUT_MS = 60_000;

const HUAWEI_CLI_ERROR = /(?:^|[\r\n])\s*(?:Error:|%\s*(?:Error|Unrecognized|Incomplete|Wrong|Too many|Ambiguous)|Info:\s+(?:Unrecognized|Wrong|Incomplete|Too many))/i;
const JUNOS_CLI_ERROR = /^\s*error:/im;
const ROUTEROS_CLI_ERROR = /(?:^|\n)\s*(?:syntax error|bad command name|no such command|expected end of command|unknown parameter)/i;

function defaultClientFactory(config: SshReadonlyClientConfig): SshReadonlyClient {
  if (config.vendor === 'HUAWEI_VRP') {
    return new SshClientImpl({
      port: config.port,
      username: config.username,
      password: config.password,
      contextCommand: config.contextCommand,
      exitMode: 'quit',
      shellTimeoutMs: config.timeoutMs,
      ...(config.signal ? { signal: config.signal } : {}),
    });
  }
  if (config.vendor === 'JUNIPER_JUNOS') {
    return new SshClientImpl({
      port: config.port,
      username: config.username,
      password: config.password,
      contextCommand: config.contextCommand,
      readyTimeout: config.readyTimeoutMs ?? JUNIPER_READY_TIMEOUT_MS,
      shellTimeoutMs: config.timeoutMs,
      ...(config.signal ? { signal: config.signal } : {}),
    });
  }
  return new SshClientImpl({
    port: config.port,
    username: config.username,
    password: config.password,
    execTimeoutMs: config.timeoutMs,
    ...(config.signal ? { signal: config.signal } : {}),
  });
}

/** Redige segredos que possam aparecer em saidas de log/diagnostico. Nao altera o resto do texto. */
export function redactSshReadonlyOutput(text: string): string {
  return text
    .replace(/\b(password|passwd|passphrase|secret|community|private-key|pre-shared-key)(\s*[:=]\s*)([^\s,;]+)/gi, '$1$2***')
    .replace(/\b(snmp-agent\s+community\s+(?:read|write)\s+\S+\s+)\S+/gi, '$1***')
    .replace(/\b(password|passwd)\s+(cipher|simple|complex|irreversible-cipher)\s+\S+/gi, '$1 $2 ***')
    .replace(/\b(cipher\s+(?:simple|complex)\s+)\S+/gi, '$1***');
}

function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (maxBytes <= 0) return { text: '', truncated: text.length > 0 };
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return { text, truncated: false };
  const buffer = Buffer.from(text, 'utf8').subarray(0, maxBytes);
  return { text: `${buffer.toString('utf8')}\n[truncado]`, truncated: true };
}

function tailLines(text: string, lines: number): string {
  const all = text.replace(/\r\n/g, '\n').split('\n');
  while (all.length > 0 && all[all.length - 1] === '') all.pop();
  return all.slice(-lines).join('\n');
}

/** Mantem as ultimas linhas que cabem no orcamento (para logs: o mais recente importa mais). */
function tailLinesToBudget(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (maxBytes <= 0) return { text: '', truncated: text.length > 0 };
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return { text, truncated: false };
  const lines = text.split('\n');
  const kept: string[] = [];
  let used = 0;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const size = Buffer.byteLength(lines[index]!, 'utf8') + 1;
    if (used + size > maxBytes) break;
    kept.unshift(lines[index]!);
    used += size;
  }
  return { text: kept.join('\n'), truncated: true };
}

function firstErrorLine(result: SshReadonlyCommandResult, pattern: RegExp): string | null {
  const text = `${result.stderr}\n${result.stdout}`.replace(/\r\n/g, '\n');
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const match = lines.find((line) => pattern.test(line)) ?? lines[0] ?? null;
  if (!match) return null;
  const safe = redactSshReadonlyOutput(match).slice(0, SSH_READONLY_OUTPUT_LIMITS.maxErrorChars);
  return safe;
}

/** Mapeia falha de transporte para codigo/estado seguros (nunca ecoa detalhe sensivel). */
function classifyTransportError(error: unknown): { code: string; state: Exclude<ConnectionTestResult['state'], 'CONNECTED' | 'DISABLED' | 'CONFIGURED'>; message: string } {
  const message = error instanceof Error ? error.message : '';
  const lower = message.toLowerCase();
  if (lower.includes('authentication') || lower.includes('auth')) {
    return { code: 'SSH_AUTH_FAILED', state: 'AUTH_INVALID', message: 'Falha de autenticacao SSH' };
  }
  if (lower.includes('timeout') || lower.includes('timed out')) {
    return { code: 'SSH_TIMEOUT', state: 'TIMEOUT', message: 'Tempo esgotado na leitura SSH' };
  }
  if (lower.includes('unreachable') || lower.includes('econnrefused') || lower.includes('enotfound') || lower.includes('closed')) {
    return { code: 'SSH_UNREACHABLE', state: 'UNREACHABLE', message: 'Equipamento inacessivel via SSH' };
  }
  return { code: 'SSH_READ_FAILED', state: 'FAILED', message: 'Falha na leitura SSH' };
}

function policyStatus(code: SshReadonlyPolicyError['code']): number {
  switch (code) {
    case 'OPERATION_NOT_SUPPORTED_FOR_VENDOR':
    case 'OPERATION_NOT_SUPPORTED_FOR_PLATFORM':
      return 422;
    case 'PARAM_REQUIRED':
    case 'PARAM_INVALID':
    case 'PARAM_NOT_ALLOWED':
      return 400;
    default:
      return 500;
  }
}

function timeoutFor(operation: SshReadonlyOperation): number {
  return operation === 'PING' || operation === 'TRACEROUTE' ? PING_TRACEROUTE_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
}

interface SectionRun {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  ok: boolean;
  error: string | null;
}

async function runSection(
  client: SshReadonlyClient,
  plan: SshReadonlyPlan,
  host: string,
  command: string,
): Promise<SectionRun> {
  if (plan.vendor === 'HUAWEI_VRP') {
    // Mesmo padrao do driver Huawei: `screen-length 0 temporary` (user view, sem config) + 1 comando.
    const results = await client.execute(host, ['screen-length 0 temporary', command]);
    const result = results.at(-1);
    if (!result) return { stdout: '', stderr: '', exitCode: null, ok: false, error: 'Sem resposta do equipamento' };
    const ok = result.exitCode === 0 && !HUAWEI_CLI_ERROR.test(result.stdout);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode, ok, error: ok ? null : firstErrorLine(result, HUAWEI_CLI_ERROR) ?? 'Comando SSH falhou' };
  }
  if (plan.vendor === 'JUNIPER_JUNOS') {
    const results = await client.execute(host, [command]);
    const result = results.at(-1);
    if (!result) return { stdout: '', stderr: '', exitCode: null, ok: false, error: 'Sem resposta do equipamento' };
    const ok = result.exitCode === 0 && !JUNOS_CLI_ERROR.test(result.stdout);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode, ok, error: ok ? null : firstErrorLine(result, JUNOS_CLI_ERROR) ?? 'Comando SSH falhou' };
  }
  const result = await client.executeExec(host, command);
  const cliOutput = `${result.stdout}\n${result.stderr}`;
  const ok = result.exitCode === 0 && !ROUTEROS_CLI_ERROR.test(cliOutput);
  // RouterOS v6 sem o pacote `mpls` instalado responde "bad command name mpls" a `/mpls ...`: e ausencia de
  // funcionalidade, nao erro de sintaxe do template (homologado no CCR1036 6.46.1 em 2026-12-21).
  if (!ok && command.startsWith('/mpls') && /bad command name mpls/i.test(cliOutput)) {
    return {
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exitCode,
      ok: false,
      error: 'MPLS nao suportado neste RouterOS (menu/pacote mpls ausente)',
    };
  }
  return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode, ok, error: ok ? null : firstErrorLine(result, ROUTEROS_CLI_ERROR) ?? 'Comando SSH falhou' };
}

export class SshReadonlyService {
  private activeReads = 0;

  constructor(
    private readonly repository: Pick<HostRepository, 'getHost' | 'getDecryptedSshCredentials' | 'updateSourceHealth'>,
    private readonly clientFactory: SshReadonlyClientFactory = defaultClientFactory,
  ) {}

  /** Executa UMA operacao de leitura no host persistido (o host precisa existir e pertencer a esta instalacao). */
  async read(hostId: string, request: SshReadonlyRequest): Promise<SshReadonlyResponse> {
    const startedAt = Date.now();
    const host = await this.repository.getHost(hostId);
    if (!host) throw new SshReadonlyError(404, 'HOST_NOT_FOUND', 'Host not found');
    if (!host.sshEnabled || !host.ssh?.host || !host.ssh.username) {
      throw new SshReadonlyError(409, 'SSH_DISABLED', 'SSH não está habilitado para este host');
    }
    const vendor = resolveSshReadonlyVendor(host);
    if (!vendor) {
      throw new SshReadonlyError(
        422,
        'VENDOR_NOT_SUPPORTED',
        'Leitura SSH somente leitura suportada para Huawei VRP, Juniper Junos e MikroTik RouterOS',
      );
    }
    let plan: SshReadonlyPlan;
    try {
      const platform = resolveSshReadonlyPlatform(host);
      plan = buildSshReadonlyPlan(vendor, request.operation, request.params, platform ?? undefined);
    } catch (error) {
      if (error instanceof SshReadonlyPolicyError) {
        throw new SshReadonlyError(policyStatus(error.code), error.code, error.message);
      }
      throw error;
    }
    const credentials = await this.repository.getDecryptedSshCredentials(host.id);
    if (!credentials?.password) {
      throw new SshReadonlyError(409, 'SSH_CREDENTIAL_NOT_CONFIGURED', 'Credencial SSH não configurada para este host');
    }
    if (this.activeReads >= SSH_READONLY_CONCURRENCY_LIMIT) {
      throw new SshReadonlyError(429, 'SSH_READ_BUSY', 'Limite de leituras SSH simultâneas atingido; tente novamente em instantes');
    }
    // Concorrencia por host: Juniper = 1 operacao SSH por equipamento, compartilhada com os demais
    // consumidores SSH (coletor BGP, LLDP, interfaces) pelo mesmo portao em processo. Fail-fast, sem fila.
    const hostLimit = sshHostConcurrencyLimit(host);
    let releaseHostLease: SshHostLeaseRelease | null = null;
    if (hostLimit !== null) {
      releaseHostLease = getSharedSshHostGate().tryAcquire(host.id, hostLimit);
      if (!releaseHostLease) {
        throw new SshReadonlyError(
          429,
          'SSH_READ_BUSY',
          'Já existe uma leitura SSH em andamento neste equipamento; tente novamente em instantes',
        );
      }
    }
    this.activeReads += 1;
    const totalBudget = new AbortController();
    const totalBudgetTimer = setTimeout(() => totalBudget.abort('TOTAL_BUDGET'), SSH_READONLY_TOTAL_BUDGET_MS);
    const remainingBudgetMs = (): number => SSH_READONLY_TOTAL_BUDGET_MS - (Date.now() - startedAt);
    try {
      const timeoutMs = Math.max(1_000, Math.min(timeoutFor(plan.operation), remainingBudgetMs()));
      const client = this.clientFactory({
        vendor: plan.vendor,
        port: host.ssh.port,
        username: host.ssh.username,
        password: credentials.password,
        contextCommand: host.ssh.contextCommand ?? null,
        timeoutMs,
        signal: totalBudget.signal,
        ...(plan.vendor === 'JUNIPER_JUNOS' ? { readyTimeoutMs: JUNIPER_READY_TIMEOUT_MS } : {}),
      });
      const sections: SshReadonlySectionResult[] = [];
      let remainingBytes = SSH_READONLY_OUTPUT_LIMITS.maxTotalBytes;
      let budgetExhausted = false;
      let budgetNote: string | undefined;
      const logLines = plan.operation === 'LOGS' ? (typeof request.params?.lines === 'number' ? request.params.lines : SSH_READONLY_LIMITS.defaultLines) : null;
      try {
        for (const section of plan.sections) {
          const remaining = remainingBudgetMs();
          if (totalBudget.signal.aborted || remaining < SSH_READONLY_MIN_SECTION_BUDGET_MS) {
            // Orcamento esgotado: a secao NAO e iniciada e o resultado e explicitamente incompleto.
            budgetExhausted = true;
            budgetNote = `Orcamento total de ${Math.round(SSH_READONLY_TOTAL_BUDGET_MS / 1000)} s esgotado antes de concluir a secao "${section.name}" (restavam ${Math.max(0, remaining)} ms): resultado NAO e completo.`;
            sections.push({
              name: section.name,
              ok: false,
              exitCode: null,
              output: '',
              truncated: false,
              status: 'NOT_EXECUTED',
              note: budgetNote,
              error: budgetNote,
            });
            continue;
          }
          const raw = await runSection(client, plan, host.ssh.host, section.command);
          let output = redactSshReadonlyOutput(raw.stdout ?? '');
          if (logLines !== null) output = tailLines(output, logLines);
          const budget = Math.max(0, Math.min(SSH_READONLY_OUTPUT_LIMITS.maxSectionBytes, remainingBytes));
          const limited = logLines !== null ? tailLinesToBudget(output, budget) : truncateUtf8(output, budget);
          remainingBytes -= Buffer.byteLength(limited.text, 'utf8');
          const status: SshReadonlySectionStatus = !raw.ok
            ? 'ERROR'
            : limited.truncated
              ? 'TRUNCATED'
              : section.partial
                ? 'PARTIAL'
                : 'COMPLETE';
          sections.push({
            name: section.name,
            ok: raw.ok,
            exitCode: raw.exitCode,
            output: limited.text,
            truncated: limited.truncated,
            status,
            ...(section.partial ? { partial: true } : {}),
            ...(section.note ? { note: section.note } : {}),
            ...(raw.error ? { error: raw.error } : {}),
          });
        }
      } catch (error) {
        if (error instanceof SshHostBusyError) {
          // Ocupacao e estado de EXECUCAO, nao saude da fonte: nao marca falha/timeout/autenticacao.
          throw new SshReadonlyError(429, 'SSH_READ_BUSY', 'Equipamento ocupado com outra leitura SSH');
        }
        const failure = classifyTransportError(error);
        await this.safeUpdateHealth(host, failure.state, `SSH somente leitura: ${failure.message}`);
        throw new SshReadonlyError(502, failure.code, failure.message);
      }
      if (budgetExhausted && sections.every((section) => section.status === 'NOT_EXECUTED')) {
        // Nada foi lido: erro de timeout de transporte, como antes.
        const failure = { code: 'SSH_TIMEOUT', state: 'TIMEOUT' as const, message: 'Tempo esgotado na leitura SSH' };
        await this.safeUpdateHealth(host, failure.state, `SSH somente leitura: ${failure.message}`);
        throw new SshReadonlyError(502, failure.code, failure.message);
      }
      await this.safeUpdateHealth(host, 'CONNECTED', `SSH somente leitura (${plan.operation})`);
      return {
        hostId: host.id,
        hostname: host.hostname,
        vendor: host.vendor,
        platform: plan.vendor,
        operation: plan.operation,
        collectedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        sections,
        ...(budgetExhausted ? { budgetExhausted: true, ...(budgetNote ? { budgetNote } : {}) } : {}),
      };
    } finally {
      clearTimeout(totalBudgetTimer);
      this.activeReads -= 1;
      releaseHostLease?.();
    }
  }

  private async safeUpdateHealth(
    host: HostRecord,
    state: ConnectionTestResult['state'],
    message: string,
  ): Promise<void> {
    try {
      await this.repository.updateSourceHealth(host.id, {
        source: 'SSH',
        state,
        message,
        checkedAt: new Date().toISOString(),
      } as ConnectionTestResult);
    } catch {
      /* Saude da fonte e observabilidade: nao pode derrubar uma leitura valida. */
    }
  }
}
