import type { HostRepository } from '../../persistence/host-repository';
import type { VsiMcpAccessProfile } from './access-profile';

/**
 * SshCredentialBroker: UNICO caminho do motor VSI/MCP ate a senha SSH cadastrada.
 *
 * Reutiliza o cofre existente (`HostRepository.getDecryptedSshCredentials`, AES-256-GCM sobre `SshCredential`):
 * nao cria armazenamento, copia de chave, arquivo de senha nem rota nova.
 *
 * A senha so e descriptografada DENTRO de `withCredential`, imediatamente antes de a sessao SSH ser aberta, e
 * so existe durante o callback. Antes disso o broker valida, sem tocar na credencial:
 *   finalidade -> identidade do perfil -> fingerprint fixada -> validade do perfil -> inventario
 *   (host, endpoint, porta, usuario, contexto) -> autorizacao ADMIN one-shot ja consumida (grant).
 *
 * Nenhuma mensagem de erro, evento de auditoria ou valor devolvido carrega a senha, hash dela ou o nome do equipamento.
 */

/** Finalidades autorizadas a pedir a senha. Nova finalidade exige mudanca de codigo e revisao. */
export const SSH_CREDENTIAL_PURPOSES = ['VSI_DIAGNOSTIC_LIVE'] as const;
export type SshCredentialPurpose = (typeof SSH_CREDENTIAL_PURPOSES)[number];

/**
 * Uma aprovacao one-shot autoriza no maximo 2 sessoes, em SEQUENCIA (1 e depois 2), nunca em paralelo e nunca apos falha.
 * A 2a existe porque a coleta de um endpoint le primeiro a VSI e so entao sabe quais ACs consultar (ver tools.ts).
 */
export const SSH_GRANT_MAX_SESSIONS = 2;
export type SshSessionSequence = 1 | 2;
/** Validade do grant apos o consumo da aprovacao (nunca alem da validade da propria aprovacao). */
export const SSH_GRANT_TTL_MS = 120_000;

const MESSAGES = {
  PURPOSE_NOT_AUTHORIZED: 'Finalidade nao autorizada para uso da credencial SSH',
  PROFILE_INVALID: 'Perfil de acesso invalido ou fora da validade',
  FINGERPRINT_NOT_PINNED: 'Fingerprint SSH nao fixada no perfil',
  HOST_NOT_FOUND: 'Equipamento nao cadastrado',
  IDENTITY_MISMATCH: 'Identidade do equipamento diverge do cadastro',
  CREDENTIAL_UNAVAILABLE: 'Credencial SSH indisponivel',
  GRANT_REQUIRED: 'Autorizacao one-shot consumida e obrigatoria para abrir a sessao',
  GRANT_MISMATCH: 'Autorizacao nao corresponde a este equipamento',
  GRANT_EXPIRED: 'Autorizacao expirada',
  GRANT_EXHAUSTED: 'Autorizacao ja utilizada',
  GRANT_SEQUENCE: 'Sessao fora da sequencia autorizada',
} as const;

export type SshCredentialBrokerErrorCode = keyof typeof MESSAGES;

/** Erro SEMPRE com mensagem fixa: nada dinamico (host, usuario, valor) entra no texto. */
export class SshCredentialBrokerError extends Error {
  constructor(readonly code: SshCredentialBrokerErrorCode) {
    super(MESSAGES[code]);
    this.name = 'SshCredentialBrokerError';
  }
}

/** Parte do perfil de acesso que o broker confere contra o inventario. */
export type SshCredentialTarget = Pick<
  VsiMcpAccessProfile,
  'hostId' | 'endpoint' | 'port' | 'username' | 'context' | 'fingerprint' | 'validFrom' | 'expiresAt'
>;

export interface SshCredentialRequest {
  purpose: SshCredentialPurpose;
  hostId: string;
  profile: SshCredentialTarget;
}

export interface SshSessionRequest extends SshCredentialRequest {
  /** Aprovacao ja consumida por `consumeApproval`; sem ela nao ha descriptografia. */
  approvalId: string | undefined;
  /** 1 = primeira sessao da aprovacao; 2 = continuacao, aceita so depois de a 1 terminar com sucesso. */
  sequence: SshSessionSequence;
}

/** Entregue somente ao callback. `password` nao e enumeravel e `toJSON` nao a revela. */
export interface SshSecret {
  readonly password: string;
}

export interface SshCredentialBrokerAuditEvent {
  action: 'GRANT_ISSUED' | 'PREFLIGHT_DENIED' | 'LEASE_GRANTED' | 'LEASE_DENIED';
  purpose: string;
  hostId: string;
  approvalId?: string;
  code?: SshCredentialBrokerErrorCode;
}

/** O que o coletor precisa do broker (permite um duble de teste explicito, nunca um default). */
export interface SshCredentialBrokerPort {
  preflight(request: SshCredentialRequest): Promise<void>;
  withCredential<T>(request: SshSessionRequest, use: (secret: SshSecret) => Promise<T>): Promise<T>;
}

interface Grant {
  hostId: string;
  purpose: SshCredentialPurpose;
  expiresAt: number;
  /** Proxima sessao aceita (1, 2 e depois nenhuma). */
  next: number;
  inFlight: boolean;
  /** Uma sessao falhou: a aprovacao esta encerrada (sem repeticao automatica). */
  closed: boolean;
}

export interface SshCredentialBrokerDeps {
  hosts: Pick<HostRepository, 'getHost' | 'getDecryptedSshCredentials'>;
  /** Consome a aprovacao ADMIN one-shot (lanca se ausente/expirada/usada/de outro escopo). Devolve a validade dela. */
  consumeApproval: (approvalId: string | undefined, hostId: string, scope: string) => { expiresAt: string };
  audit?: (event: SshCredentialBrokerAuditEvent) => void;
  now?: () => number;
  allowedPurposes?: readonly SshCredentialPurpose[];
}

const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}=?$/;

export class SshCredentialBroker implements SshCredentialBrokerPort {
  private readonly grants = new Map<string, Grant>();

  constructor(private readonly deps: SshCredentialBrokerDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private audit(event: SshCredentialBrokerAuditEvent): void {
    try {
      this.deps.audit?.(event);
    } catch {
      /* auditoria nunca derruba nem expoe a operacao */
    }
  }

  private allowed(purpose: unknown): purpose is SshCredentialPurpose {
    return (this.deps.allowedPurposes ?? SSH_CREDENTIAL_PURPOSES).includes(purpose as SshCredentialPurpose);
  }

  /**
   * Consome a aprovacao one-shot e registra o grant que habilita ate `SSH_GRANT_MAX_SESSIONS` sessoes neste host.
   * A finalidade e validada ANTES de consumir: finalidade invalida nao gasta a aprovacao.
   * Erros da aprovacao (423) seguem inalterados para o chamador.
   */
  consumeApproval(
    approvalId: string | undefined,
    hostId: string,
    scope: string,
    purpose: SshCredentialPurpose = 'VSI_DIAGNOSTIC_LIVE',
  ): void {
    if (!this.allowed(purpose)) {
      this.audit({ action: 'LEASE_DENIED', purpose: String(purpose), hostId, code: 'PURPOSE_NOT_AUTHORIZED' });
      throw new SshCredentialBrokerError('PURPOSE_NOT_AUTHORIZED');
    }
    const approval = this.deps.consumeApproval(approvalId, hostId, scope);
    const now = this.now();
    this.purge(now);
    const approvalExpiry = Date.parse(approval.expiresAt);
    this.grants.set(approvalId as string, {
      hostId,
      purpose,
      expiresAt: Math.min(now + SSH_GRANT_TTL_MS, Number.isFinite(approvalExpiry) ? approvalExpiry : now),
      next: 1,
      inFlight: false,
      closed: false,
    });
    this.audit({ action: 'GRANT_ISSUED', purpose, hostId, approvalId: approvalId as string });
  }

  /** Validacoes que nao tocam a credencial nem a aprovacao: o chamador roda ANTES de consumir a aprovacao. */
  async preflight(request: SshCredentialRequest): Promise<void> {
    try {
      await this.verify(request);
    } catch (error) {
      this.audit({ action: 'PREFLIGHT_DENIED', purpose: String(request.purpose), hostId: request.hostId, ...codeOf(error) });
      throw error;
    }
  }

  /**
   * Descriptografa SOMENTE aqui, depois de todas as validacoes e do grant, e entrega ao callback que abre a sessao.
   * Nada e guardado em campo, cache ou log; erros do callback que contenham a senha sao redigidos.
   */
  async withCredential<T>(request: SshSessionRequest, use: (secret: SshSecret) => Promise<T>): Promise<T> {
    const base = { purpose: String(request.purpose), hostId: request.hostId, ...(request.approvalId ? { approvalId: request.approvalId } : {}) };
    let password: string;
    let grant: Grant;
    try {
      await this.verify(request);
      grant = this.useGrant(request);
      const credentials = await this.deps.hosts.getDecryptedSshCredentials(request.hostId);
      if (typeof credentials?.password !== 'string' || credentials.password.length === 0)
        throw new SshCredentialBrokerError('CREDENTIAL_UNAVAILABLE');
      password = credentials.password;
    } catch (error) {
      // Falha depois de reservar a vaga (ex.: cofre nao decifra) encerra a aprovacao: nenhuma tentativa automatica.
      if (grant! !== undefined && grant.inFlight) {
        grant.inFlight = false;
        grant.closed = true;
      }
      this.audit({ action: 'LEASE_DENIED', ...base, ...codeOf(error) });
      throw error instanceof SshCredentialBrokerError ? error : new SshCredentialBrokerError('CREDENTIAL_UNAVAILABLE');
    }
    this.audit({ action: 'LEASE_GRANTED', ...base });

    const secret = {} as { password: string };
    Object.defineProperty(secret, 'password', { value: password, enumerable: false });
    Object.defineProperty(secret, 'toJSON', { value: () => '[REDACTED]', enumerable: false });
    try {
      const result = await use(Object.freeze(secret));
      grant.inFlight = false;
      grant.next += 1; // so uma sessao concluida com sucesso libera a continuacao
      return result;
    } catch (error) {
      grant.inFlight = false;
      grant.closed = true;
      throw redact(error, password);
    }
  }

  private async verify(request: SshCredentialRequest): Promise<void> {
    if (!this.allowed(request.purpose)) throw new SshCredentialBrokerError('PURPOSE_NOT_AUTHORIZED');
    const { profile, hostId } = request;
    if (profile.hostId !== hostId) throw new SshCredentialBrokerError('IDENTITY_MISMATCH');
    if (!FINGERPRINT.test(profile.fingerprint)) throw new SshCredentialBrokerError('FINGERPRINT_NOT_PINNED');
    const now = this.now();
    const from = Date.parse(profile.validFrom);
    const until = Date.parse(profile.expiresAt);
    if (!Number.isFinite(from) || !Number.isFinite(until) || from > now || until <= now)
      throw new SshCredentialBrokerError('PROFILE_INVALID');

    const host = await this.deps.hosts.getHost(hostId);
    if (!host) throw new SshCredentialBrokerError('HOST_NOT_FOUND');
    if (host.id !== hostId) throw new SshCredentialBrokerError('IDENTITY_MISMATCH');
    const ssh = host.ssh;
    if (!host.sshEnabled || !ssh) throw new SshCredentialBrokerError('IDENTITY_MISMATCH');
    if (
      ssh.host !== profile.endpoint ||
      ssh.port !== profile.port ||
      ssh.username !== profile.username ||
      (ssh.contextCommand ?? null) !== profile.context
    )
      throw new SshCredentialBrokerError('IDENTITY_MISMATCH');
    if (!ssh.credentialConfigured) throw new SshCredentialBrokerError('CREDENTIAL_UNAVAILABLE');
  }

  private useGrant(request: SshSessionRequest): Grant {
    const now = this.now();
    const grant = request.approvalId ? this.grants.get(request.approvalId) : undefined;
    if (!grant) throw new SshCredentialBrokerError('GRANT_REQUIRED');
    if (grant.hostId !== request.hostId) throw new SshCredentialBrokerError('GRANT_MISMATCH');
    if (grant.purpose !== request.purpose) throw new SshCredentialBrokerError('PURPOSE_NOT_AUTHORIZED');
    if (grant.expiresAt <= now) {
      this.grants.delete(request.approvalId as string);
      throw new SshCredentialBrokerError('GRANT_EXPIRED');
    }
    if (grant.closed || grant.next > SSH_GRANT_MAX_SESSIONS) throw new SshCredentialBrokerError('GRANT_EXHAUSTED');
    if (grant.inFlight || request.sequence !== grant.next) throw new SshCredentialBrokerError('GRANT_SEQUENCE');
    grant.inFlight = true;
    return grant;
  }

  private purge(now: number): void {
    for (const [id, grant] of this.grants) if (grant.expiresAt + 60_000 <= now) this.grants.delete(id);
  }
}

function codeOf(error: unknown): { code?: SshCredentialBrokerErrorCode } {
  return error instanceof SshCredentialBrokerError ? { code: error.code } : {};
}

/** Remove a senha de qualquer erro que atravesse o broker (mensagem e nome; a pilha e reconstruida). */
function redact(error: unknown, password: string): unknown {
  if (error instanceof SshCredentialBrokerError) return error;
  if (!(error instanceof Error)) return new Error('Falha SSH');
  if (!error.message.includes(password) && !(error.stack ?? '').includes(password)) return error;
  const clean = new Error(error.message.split(password).join('[REMOVIDO]'));
  clean.name = error.name;
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' && !code.includes(password)) (clean as { code?: string }).code = code;
  return clean;
}
