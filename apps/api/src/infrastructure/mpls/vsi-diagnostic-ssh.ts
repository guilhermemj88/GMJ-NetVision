import { createHash } from 'node:crypto';
import { observeVsi, type CompleteCliObservation } from './vsi-diagnostic-observation';
import type { VsiEndpointCaptures } from './vsi-probe-correlation';
import type { ObservedPing } from './vsi-probe-observation';
import { readFile, lstat } from 'node:fs/promises';
import { isIP } from 'node:net';
import { z } from 'zod';
import { VSI_DIAGNOSTIC_LIMITS, type HostRecord, type VsiMacAuthorization } from '@gmj/shared';
import { isMacPlatform } from './vsi-diagnostic-mac';
import type { HostRepository } from '../persistence/host-repository';
import { SshClientImpl } from '../ssh/ssh-client-impl';
import { isDiagnosticSshContext } from '../ssh/ssh-context';
import { diagnosticSessionPreparation } from '../ssh/diagnostic-session-preparation';
import {
  vsiCommand,
  safeVsiOutput,
  VSI_OPERATION_KINDS,
  type VsiOperation,
} from './vsi-diagnostic-policy';
export interface EndpointCollection {
  captures: Partial<VsiEndpointCaptures>;
  prompt: string;
  platform: ObservedPing['platform'];
}
export type ObservationSink = (
  observation: CompleteCliObservation & { durationMs: number; sha256: string },
) => void;
export interface VsiDiagnosticRunner {
  validate(host: HostRecord, signal: AbortSignal): Promise<void>;
  collectEndpoint(
    host: HostRecord,
    vsiName: string,
    signal: AbortSignal,
    audit: (command: string) => void,
    observed: ObservationSink,
  ): Promise<EndpointCollection>;
  run(
    host: HostRecord,
    operation: VsiOperation,
    signal: AbortSignal,
    audit: (command: string) => void,
  ): Promise<string>;
  /**
   * Aprendizado MAC da VSI selecionada (UM `display mac-address vsi <vsi>` + o preparo de paginacao), numa sessao propria, somente
   * leitura. Opcional: runners sem ele equivalem a "nao suportado". Exige a operacao `MAC` no perfil do PE; sem ela falha ANTES de
   * ler credenciais com `VALIDATED_COMMAND_PROFILE_REQUIRED`. `observed` recebe cada comando concluido (preparo e MAC).
   */
  collectMac?(
    host: HostRecord,
    vsiName: string,
    signal: AbortSignal,
    audit: (command: string) => void,
    observed: ObservationSink,
    timeoutMs: number,
  ): Promise<void>;
}
export const MAX_APPROVED_PROBES = 4;
const probePairSchema = z
  .object({
    source: z.string().refine((v) => isIP(v) === 4),
    destination: z.string().refine((v) => isIP(v) === 4),
  })
  .strict();
export type VsiProbePair = { source: string; destination: string };
const profileObject = z
  .object({
    hostId: z.string(),
    endpoint: z.string(),
    port: z.number().int().min(1).max(65535),
    username: z.string(),
    context: z.string().refine(isDiagnosticSshContext).nullable(),
    /** Chave de host fixada (pin). Exatamente UM entre `fingerprint` e `hostKeyPolicy: 'TOFU'`. */
    fingerprint: z
      .string()
      .regex(/^SHA256:[A-Za-z0-9+/]{43}=?$/)
      .optional(),
    /**
     * TOFU (decisao do responsavel; SOMENTE diagnostico humano em lote): a chave apresentada na 1a conexao autorizada e gravada no
     * armazem de chaves do lote e dali em diante exigida identica. So o arquivo de perfis do LOTE pode conter este valor.
     */
    hostKeyPolicy: z.literal('TOFU').optional(),
    initialPrompt: z.string().regex(/^<[A-Za-z0-9_.:-]{1,120}>$/),
    expectedPrompt: z.string().regex(/^<[A-Za-z0-9_.:-]{1,120}>$/),
    routingContext: z.literal('GLOBAL'),
    platform: z.enum(['VRP_V200', 'YUNSHAN_V600']).optional(),
    /** Formato ANTIGO (um unico par). Continua valido; nao pode coexistir com `approvedProbes`. */
    approvedProbe: probePairSchema.optional(),
    /**
     * Lista EXPLICITA de pares de ping autorizados (1 a 4). Substitui `approvedProbe` quando um PE precisa de mais de um destino.
     * Nunca ha curinga nem derivacao automatica: so ping cujo par (origem, destino) esteja EXATAMENTE nesta lista e aceito.
     */
    approvedProbes: z.array(probePairSchema).min(1).max(MAX_APPROVED_PROBES).optional(),
    firmwareEvidence: z.string().min(1).max(240),
    vendor: z.literal('HUAWEI'),
    sessionPreparation: z.literal('screen-length 0 temporary').optional(),
    disablePagingTemporary: z.literal(true).optional(),
    validFrom: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    operations: z.array(z.enum(VSI_OPERATION_KINDS)).min(1).max(8),
  })
  .strict();
const profileSchema = profileObject
  .refine((p) => (p.fingerprint !== undefined) !== (p.hostKeyPolicy === 'TOFU'), {
    message: 'HOST_KEY_POLICY_INVALID',
  })
  .refine((p) => !(p.approvedProbe && p.approvedProbes), { message: 'APPROVED_PROBE_AMBIGUOUS' })
  .refine(
    (p) =>
      !p.approvedProbes ||
      (new Set(p.approvedProbes.map((x) => `${x.source}>${x.destination}`)).size === p.approvedProbes.length &&
        p.approvedProbes.every((x) => x.source !== x.destination)),
    { message: 'APPROVED_PROBES_INVALID' },
  );
/**
 * Pares de ping autorizados pelo perfil, na ordem do arquivo. `approvedProbe` (antigo) vira lista de 1; sem nenhum dos dois campos a
 * lista e vazia (= o perfil nao fixa par; comportamento anterior preservado). Funcao pura: nunca acrescenta nem deriva pares.
 */
export function approvedProbePairs(
  profile: Pick<VsiAccessProfile, 'approvedProbe' | 'approvedProbes'>,
): VsiProbePair[] {
  const list = profile.approvedProbes ?? (profile.approvedProbe ? [profile.approvedProbe] : []);
  return list.map((p) => ({ source: p.source, destination: p.destination }));
}
/** Arquivo MANUAL: sempre com chave fixada; TOFU nunca vale aqui (so no armazem do lote). */
const pinnedProfileSchema = profileSchema.refine(
  (p) => p.hostKeyPolicy === undefined && p.fingerprint !== undefined,
  { message: 'MANUAL_PROFILE_REQUIRES_PIN' },
);
export type VsiAccessProfile = z.infer<typeof profileObject>;
export const parseVsiAccessProfile = (value: unknown): VsiAccessProfile =>
  profileSchema.parse(value);
export async function readVsiAccessProfiles(
  filename: string | undefined,
): Promise<VsiAccessProfile[]> {
  if (!filename) return [];
  try {
    const stat = await lstat(filename);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.size > 65536 ||
      (process.platform !== 'win32' && stat.mode & 0o022)
    )
      return [];
    return z
      .object({ profiles: z.array(pinnedProfileSchema).max(100) })
      .strict()
      .parse(JSON.parse(await readFile(filename, 'utf8'))).profiles;
  } catch {
    return [];
  }
}
/**
 * Veredito do armazem de chaves de host (TOFU) para a chave apresentada pelo equipamento.
 * RECORDED = primeira vez (gravada); MATCH = identica a gravada; MISMATCH = chave diferente da gravada (bloquear + alerta);
 * ENDPOINT_MISMATCH = o host tem chave gravada para OUTRO endpoint/porta (bloquear + alerta; nunca religa sozinho).
 */
export type HostKeyVerdict = 'RECORDED' | 'MATCH' | 'MISMATCH' | 'ENDPOINT_MISMATCH';
export interface DiagnosticHostKeyTrust {
  verifyOrRecord(input: {
    hostId: string;
    endpoint: string;
    port: number;
    fingerprint: string;
    algorithm: string;
  }): Promise<HostKeyVerdict>;
}
/**
 * Ping RECUSADO pelo perfil de acesso, antes de abrir qualquer SSH. A mensagem continua sendo o código (contrato antigo), mas o
 * erro carrega o par solicitado e o aprovado para que o diagnóstico explique a recusa. Nunca altera nem amplia o `approvedProbe`.
 */
export class VsiProbeNotAuthorizedError extends Error {
  constructor(
    readonly reason: 'PAIR_NOT_APPROVED' | 'PROFILE_CONTEXT_NOT_GLOBAL' | 'PROMPT_MISMATCH',
    readonly requested: VsiProbePair,
    /** Todos os pares aprovados no perfil (vazio = o perfil nao fixa par; a recusa foi por contexto/prompt). */
    readonly approved: VsiProbePair[],
  ) {
    super('SSH_DIAGNOSTIC_PROBE_NOT_AUTHORIZED');
  }
}
/** Operacoes que a coleta MAC exige no MESMO perfil. */
export const MAC_REQUIRED_OPERATIONS = Object.freeze(['VERSION', 'LSR', 'LOOPBACKS', 'VSI', 'INTERFACE', 'MAC'] as const);

/** Resposta para a tela, com os mesmos criterios de selecao de perfil do runner. So le cadastro e perfis. */
export function assessMacAuthorization(
  host: Pick<HostRecord, 'id' | 'ssh'>,
  profiles: readonly VsiAccessProfile[],
  now = Date.now(),
): VsiMacAuthorization {
  const answer = (state: VsiMacAuthorization['state'], message: string, expiresAt: string | null = null): VsiMacAuthorization => ({
    state,
    message,
    expiresAt,
  });
  const mine = profiles.filter(
    (p) =>
      p.hostId === host.id &&
      p.endpoint === host.ssh?.host &&
      p.port === host.ssh?.port &&
      p.username === host.ssh?.username &&
      p.context === (host.ssh?.contextCommand ?? null) &&
      Date.parse(p.validFrom) <= now,
  );
  if (mine.length === 0)
    return answer('NO_PROFILE', 'Sem perfil de diagnóstico para o cadastro atual deste equipamento: consulta MAC não autorizada.');
  const valid = mine.filter((p) => Date.parse(p.expiresAt) > now);
  if (valid.length === 0)
    return answer('PROFILE_EXPIRED', 'O perfil de diagnóstico deste equipamento expirou: consulta MAC bloqueada.', mine.map((p) => p.expiresAt).sort().at(-1)!);
  const withMac = valid.filter((p) => MAC_REQUIRED_OPERATIONS.every((op) => p.operations.includes(op)));
  if (withMac.length === 0)
    return answer(
      'PROFILE_WITHOUT_MAC',
      'O perfil permite o diagnóstico VSI, mas não a consulta MAC. A autorização MAC é separada e depende de um ADMIN.',
      valid[0]!.expiresAt,
    );
  if (withMac.length > 1)
    return answer('AMBIGUOUS_PROFILE', 'Há mais de um perfil válido com MAC para este equipamento: a consulta é recusada até restar um só.');
  if (!['VRP_V200', 'YUNSHAN_V600'].includes(withMac[0]!.platform ?? ''))
    return answer('PLATFORM_UNSUPPORTED', 'A plataforma do perfil não tem o comando MAC suportado.', withMac[0]!.expiresAt);
  return answer('AUTHORIZED', 'Consulta MAC autorizada pelo perfil vigente. Ela só ocorre dentro de um diagnóstico aprovado.', withMac[0]!.expiresAt);
}

/** Existing server vault and existing SSH client; no parallel inventory or SSH implementation. */
export class InventoryVsiDiagnosticRunner implements VsiDiagnosticRunner {
  constructor(
    private readonly hosts: Pick<HostRepository, 'getDecryptedSshCredentials' | 'getHost'>,
    private readonly profiles: () => Promise<VsiAccessProfile[]> = () =>
      readVsiAccessProfiles(process.env.VSI_DIAGNOSTIC_ACCESS_FILE),
    /** Somente para perfis do LOTE com `hostKeyPolicy: 'TOFU'`; sem ele, perfil TOFU nunca conecta (fail-closed). */
    private readonly hostKeyTrust?: DiagnosticHostKeyTrust,
  ) {}
  private hostKeyOptions(host: HostRecord, profile: VsiAccessProfile) {
    if (profile.hostKeyPolicy !== 'TOFU') {
      if (!profile.fingerprint) throw new Error('INVALID_CONTEXT_PROFILE');
      return { fingerprint: profile.fingerprint };
    }
    const trust = this.hostKeyTrust;
    if (!trust || profile.fingerprint !== undefined) throw new Error('HOST_KEY_TRUST_UNAVAILABLE');
    return {
      hostKeyTrust: {
        verifyOrRecord: (presented: { fingerprint: string; algorithm: string }) =>
          trust.verifyOrRecord({
            hostId: host.id,
            endpoint: profile.endpoint,
            port: profile.port,
            ...presented,
          }),
      },
    };
  }
  async run(
    host: HostRecord,
    operation: VsiOperation,
    signal: AbortSignal,
    audit: (command: string) => void,
  ): Promise<string> {
    if (operation.kind === 'TRACE') throw new Error('NOT_HOMOLOGATED');
    const command = vsiCommand(operation);
    const profile = await this.profile(host, [operation.kind]);
    if (operation.kind === 'PING') {
      const requested = { source: operation.source, destination: operation.destination };
      const approved = approvedProbePairs(profile);
      if (profile.context !== null)
        throw new VsiProbeNotAuthorizedError('PROFILE_CONTEXT_NOT_GLOBAL', requested, approved);
      if (profile.expectedPrompt !== `<${host.name}>`)
        throw new VsiProbeNotAuthorizedError('PROMPT_MISMATCH', requested, approved);
      if (
        approved.length > 0 &&
        !approved.some((p) => p.source === requested.source && p.destination === requested.destination)
      )
        throw new VsiProbeNotAuthorizedError('PAIR_NOT_APPROVED', requested, approved);
    }
    const preparation =
      operation.kind === 'PING' ? undefined : diagnosticSessionPreparation(profile);
    if (profile.context !== null && !isDiagnosticSshContext(profile.context))
      throw new Error('INVALID_CONTEXT_PROFILE');
    if (!profile.context && profile.initialPrompt !== profile.expectedPrompt)
      throw new Error('INVALID_CONTEXT_PROFILE');
    signal.throwIfAborted();
    const credentials = await this.hosts.getDecryptedSshCredentials(host.id);
    if (!credentials?.password) throw new Error('SSH_CREDENTIAL_UNAVAILABLE');
    signal.throwIfAborted();
    if (Date.parse(profile.expiresAt) <= Date.now()) throw new Error('PROFILE_EXPIRED');
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason ?? 'OPERATOR_CANCELLED');
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) controller.abort();
    const expiry = setTimeout(
      () =>
        controller.abort(
          Date.parse(profile.expiresAt) <= Date.now() ? 'PROFILE_EXPIRED' : 'COMMAND_TIMEOUT',
        ),
      Math.min(
        VSI_DIAGNOSTIC_LIMITS.commandMs,
        Math.max(0, Date.parse(profile.expiresAt) - Date.now()),
      ),
    );
    try {
      const client = new SshClientImpl({
        port: profile.port,
        username: profile.username,
        password: credentials.password,
        contextCommand: profile.context,
        readyTimeout: 8000,
        shellTimeoutMs: VSI_DIAGNOSTIC_LIMITS.commandMs,
        commandIdleMs: VSI_DIAGNOSTIC_LIMITS.commandMs,
        diagnostic: {
          ...this.hostKeyOptions(host, profile),
          initialPrompt: profile.initialPrompt,
          expectedPrompt: profile.expectedPrompt,
          allowedCommands: [command],
          outputBytes: VSI_DIAGNOSTIC_LIMITS.outputBytes,
          signal: controller.signal,
          onCommand: audit,
          ...(preparation ? { sessionPreparation: preparation } : {}),
        },
      });
      const results = await client.execute(profile.endpoint, [command]);
      if (results.some((r) => r.exitCode !== 0 || r.stderr)) throw new Error('SSH_COMMAND_FAILED');
      return safeVsiOutput(results.map((r) => r.stdout).join('\n'))
        .split(credentials.password)
        .join('[REMOVIDO]');
    } finally {
      clearTimeout(expiry);
      signal.removeEventListener('abort', abort);
    }
  }
  async validate(host: HostRecord, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const profile = await this.profile(host, [
      'VERSION',
      'LSR',
      'LOOPBACKS',
      'VSI',
      'INTERFACE',
      'PING',
    ]);
    if (
      !profile.platform ||
      profile.context !== null ||
      profile.expectedPrompt !== `<${host.name}>` ||
      profile.initialPrompt !== profile.expectedPrompt ||
      !diagnosticSessionPreparation(profile)
    )
      throw new Error('INVALID_CONTEXT_PROFILE');
    signal.throwIfAborted();
  }
  private async profile(
    host: HostRecord,
    kinds: VsiOperation['kind'][],
  ): Promise<VsiAccessProfile> {
    const fresh = await this.hosts.getHost(host.id);
    if (
      !fresh ||
      JSON.stringify(fresh.ssh) !== JSON.stringify(host.ssh) ||
      fresh.sshEnabled !== host.sshEnabled ||
      fresh.name !== host.name
    )
      throw new Error('INVENTORY_CHANGED');
    if (
      !host.sshEnabled ||
      !host.ssh?.credentialConfigured ||
      (host.vendor &&
        !/^(?:generic|unknown|n\/d)$/i.test(host.vendor) &&
        !/huawei/i.test(host.vendor)) ||
      !isIP(host.ssh.host)
    )
      throw new Error('SSH_NOT_AVAILABLE');
    const now = Date.now();
    const matches = (await this.profiles()).filter(
      (p) =>
        p.hostId === host.id &&
        p.endpoint === host.ssh!.host &&
        p.port === host.ssh!.port &&
        p.username === host.ssh!.username &&
        p.context === (host.ssh!.contextCommand ?? null) &&
        kinds.every((kind) => p.operations.includes(kind)) &&
        Date.parse(p.validFrom) <= now &&
        Date.parse(p.expiresAt) > now,
    );
    if (matches.length !== 1) throw new Error('VALIDATED_COMMAND_PROFILE_REQUIRED');
    const profile = parseVsiAccessProfile(matches[0]);
    // Falha ANTES de ler credenciais: perfil TOFU sem armazem de chaves nunca conecta.
    if (profile.hostKeyPolicy === 'TOFU' && !this.hostKeyTrust)
      throw new Error('HOST_KEY_TRUST_UNAVAILABLE');
    return profile;
  }

  async collectEndpoint(
    host: HostRecord,
    vsiName: string,
    signal: AbortSignal,
    audit: (command: string) => void,
    observed: ObservationSink,
  ): Promise<EndpointCollection> {
    const profile = await this.profile(host, ['VERSION', 'LSR', 'LOOPBACKS', 'VSI', 'INTERFACE']);
    if (
      !profile.platform ||
      profile.context !== null ||
      profile.initialPrompt !== profile.expectedPrompt
    )
      throw new Error('INVALID_CONTEXT_PROFILE');
    const preparation = diagnosticSessionPreparation(profile);
    if (!preparation) throw new Error('SSH_DIAGNOSTIC_PREPARATION_UNCONFIRMED');
    const commands = [
      vsiCommand({ kind: 'VERSION' }),
      vsiCommand({ kind: 'LSR' }),
      vsiCommand({ kind: 'LOOPBACKS' }),
      vsiCommand({ kind: 'VSI', argument: vsiName }),
    ];
    const allowed = [...commands],
      expected = [preparation, ...commands];
    signal.throwIfAborted();
    const credentials = await this.hosts.getDecryptedSshCredentials(host.id);
    if (!credentials?.password) throw new Error('SSH_CREDENTIAL_UNAVAILABLE');
    signal.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason ?? 'OPERATOR_CANCELLED');
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) controller.abort(signal.reason);
    const timer = setTimeout(
      () => controller.abort('COMMAND_TIMEOUT'),
      Math.min(12000, Math.max(0, Date.parse(profile.expiresAt) - Date.now())),
    );
    const result: EndpointCollection = {
      captures: {},
      prompt: profile.expectedPrompt,
      platform: profile.platform,
    };
    const completed = new Map<string, CompleteCliObservation>();
    let count = 0;
    let commandStarted = Date.now();
    const sanitize = (v: string) =>
      safeVsiOutput(v).split(credentials.password!).join('[REMOVIDO]');
    try {
      const client = new SshClientImpl({
        port: profile.port,
        username: profile.username,
        password: credentials.password,
        contextCommand: null,
        readyTimeout: 8000,
        shellTimeoutMs: 12000,
        commandIdleMs: 12000,
        diagnostic: {
          ...this.hostKeyOptions(host, profile),
          initialPrompt: profile.initialPrompt,
          expectedPrompt: profile.expectedPrompt,
          allowedCommands: allowed,
          outputBytes: 131072,
          signal: controller.signal,
          sessionPreparation: preparation,
          onCommand: (command) => {
            signal.throwIfAborted();
            if (Date.parse(profile.expiresAt) <= Date.now()) throw new Error('PROFILE_EXPIRED');
            if (command !== expected[count]) throw new Error('UNAUTHORIZED_COMMAND_SEQUENCE');
            if (command === 'display mpls ldp') {
              const version = completed.get('display version')?.stdout ?? '';
              const valid =
                profile.platform === 'VRP_V200'
                  ? /VRP.*Version 5\.170 \(S6730 (?:V200R022C00SPC500|V200R021C00SPC100)\)/i.test(
                      version,
                    )
                  : /Version 1\.24\.0\.1 \(S6700 V600R024C00SPC500\)/i.test(version);
              if (!valid) throw new Error('UNHOMOLOGATED_PLATFORM');
            }
            commandStarted = Date.now();
            audit(command);
            count++;
          },
          onCommandComplete: (item) => {
            const capture = { ...item, stdout: sanitize(item.stdout), complete: true };
            completed.set(item.command, capture);
            const kind =
              item.command === 'display mpls ldp'
                ? 'ldp'
                : item.command === 'display ip interface brief'
                  ? 'brief'
                  : item.command === commands[3]
                    ? 'vsi'
                    : item.command.startsWith('display interface ')
                      ? 'ac'
                      : null;
            if (kind) result.captures[kind] = capture;
            observed({
              ...capture,
              durationMs: Date.now() - commandStarted,
              sha256: createHash('sha256').update(capture.stdout).digest('hex'),
            });
          },
          interfaceAfterVsi: (capture) => {
            if (capture.command !== commands[3]) return null;
            const facts = observeVsi(
              { ...capture, complete: true },
              vsiName,
              profile.expectedPrompt,
            );
            if (!facts || facts.attachments.length !== 1) throw new Error('AC_NOT_PROVEN');
            const next = vsiCommand({
              kind: 'INTERFACE',
              argument: facts.attachments[0]!.interfaceName,
            });
            allowed.push(next);
            expected.push(next);
            return next;
          },
        },
      });
      await client.execute(profile.endpoint, commands);
      if (count !== 6 || Object.keys(result.captures).length !== 4)
        throw new Error('SSH_DIAGNOSTIC_INCOMPLETE');
      return result;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }

  async collectMac(
    host: HostRecord,
    vsiName: string,
    signal: AbortSignal,
    audit: (command: string) => void,
    observed: ObservationSink,
    timeoutMs: number,
  ): Promise<void> {
    const command = vsiCommand({ kind: 'MAC', argument: vsiName });
    const profile = await this.profile(host, [...MAC_REQUIRED_OPERATIONS]);
    if (!isMacPlatform(profile.platform)) throw new Error('NOT_HOMOLOGATED');
    if (profile.context !== null || profile.initialPrompt !== profile.expectedPrompt)
      throw new Error('INVALID_CONTEXT_PROFILE');
    const preparation = diagnosticSessionPreparation(profile);
    if (!preparation) throw new Error('SSH_DIAGNOSTIC_PREPARATION_UNCONFIRMED');
    const expected = [preparation, command];
    signal.throwIfAborted();
    const credentials = await this.hosts.getDecryptedSshCredentials(host.id);
    if (!credentials?.password) throw new Error('SSH_CREDENTIAL_UNAVAILABLE');
    signal.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason ?? 'OPERATOR_CANCELLED');
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) controller.abort(signal.reason);
    const timer = setTimeout(
      () => controller.abort('COMMAND_TIMEOUT'),
      Math.min(timeoutMs, Math.max(0, Date.parse(profile.expiresAt) - Date.now())),
    );
    let count = 0;
    let commandStarted = Date.now();
    // Saida parcial (senha ja removida pelo cliente): preservada como evidencia INCOMPLETA se a sessao falhar apos o envio.
    let partial = '';
    const sanitize = (v: string) => safeVsiOutput(v).split(credentials.password!).join('[REMOVIDO]');
    try {
      const client = new SshClientImpl({
        port: profile.port,
        username: profile.username,
        password: credentials.password,
        contextCommand: null,
        readyTimeout: 8000,
        shellTimeoutMs: timeoutMs,
        commandIdleMs: timeoutMs,
        diagnostic: {
          ...this.hostKeyOptions(host, profile),
          initialPrompt: profile.initialPrompt,
          expectedPrompt: profile.expectedPrompt,
          allowedCommands: [command],
          outputBytes: VSI_DIAGNOSTIC_LIMITS.macOutputBytes,
          signal: controller.signal,
          sessionPreparation: preparation,
          onCommand: (sent) => {
            signal.throwIfAborted();
            if (Date.parse(profile.expiresAt) <= Date.now()) throw new Error('PROFILE_EXPIRED');
            if (sent !== expected[count]) throw new Error('UNAUTHORIZED_COMMAND_SEQUENCE');
            commandStarted = Date.now();
            partial = '';
            audit(sent);
            count++;
          },
          onOutput: (stdout) => {
            partial = stdout;
          },
          onCommandComplete: (item) => {
            const capture = { ...item, stdout: sanitize(item.stdout), complete: true };
            observed({
              ...capture,
              durationMs: Date.now() - commandStarted,
              sha256: createHash('sha256').update(capture.stdout).digest('hex'),
            });
          },
        },
      });
      await client.execute(profile.endpoint, [command]);
      if (count !== 2) throw new Error('SSH_DIAGNOSTIC_INCOMPLETE');
    } catch (error) {
      const stdout = count === 2 ? sanitize(partial) : '';
      if (stdout.trim() && !signal.aborted) {
        try {
          observed({
            command,
            stdout,
            complete: false,
            completedAt: new Date().toISOString(),
            durationMs: Date.now() - commandStarted,
            sha256: createHash('sha256').update(stdout).digest('hex'),
          });
        } catch {
          /* a falha original prevalece */
        }
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }
}
