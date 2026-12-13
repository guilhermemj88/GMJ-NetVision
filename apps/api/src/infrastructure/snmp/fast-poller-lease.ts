/**
 * Posse unica do coletor FAST entre processos (single-owner distribuido).
 *
 * O coletor embutido na API e o observador externo rodam em processos
 * diferentes e ambos podem apontar para o mesmo equipamento. Duas coletas
 * simultaneas do mesmo ifIndex produzem baselines independentes e, portanto,
 * taxas divergentes para o MESMO instante — o motor AUTO passaria a decidir
 * sobre numeros que ninguem consegue reproduzir. Esta lease elimina essa
 * possibilidade com um advisory lock de sessao do PostgreSQL.
 *
 * Regras:
 * - fail-closed: sem lease nao ha coleta (`acquire()` devolve false e quem
 *   chama NAO inicia o poller);
 * - o lock e de SESSAO: morre junto com a conexao, sem TTL para expirar
 *   sozinho e sem janela em que dois processos se considerem donos;
 * - `verify()` confere o backend PID E a existencia do advisory lock no servidor
 *   (pg_locks): se o processo perdeu a conexao ou o PostgreSQL reiniciou, perdeu a
 *   posse e o coletor precisa parar;
 * - `acquire()` pode ser chamada de novo depois de uma perda: ela descarta a sessao
 *   antiga, abre uma sessao NOVA e so devolve true se o lock for realmente obtido
 *   (readquisicao automatica fica a cargo de `fast-lease-supervisor.ts`);
 * - toda consulta tem prazo: um servidor que nao responde vira perda (fail-closed),
 *   nunca uma posse "presumida";
 * - `heldWithin()` expoe a posse com FRESCOR: acoes (avaliacao/mitigacao) exigem uma
 *   confirmacao recente, nao apenas o ultimo estado conhecido.
 */

/** Cliente minimo (Prisma ou fake) — uma conexao dedicada por lease. */
export interface FastPollerLeaseClient {
  $queryRawUnsafe<T = unknown>(sql: string, ...values: unknown[]): Promise<T>;
  $disconnect(): Promise<void>;
}

export interface FastPollerLeaseStatus {
  enabled: boolean;
  key: string | null;
  acquired: boolean;
  holderBackendPid: number | null;
  acquiredAt: string | null;
  lastVerifiedAt: string | null;
  lost: boolean;
  lastError: string | null;
  /** Instante da ultima perda (ISO) e quantas vezes ocorreu neste processo. */
  lostAt: string | null;
  lossCount: number;
}

export interface FastPollerLease {
  /** Tenta a posse. `false` = outro processo e o dono (nao e erro). */
  acquire(): Promise<boolean>;
  /** Reconfirma a posse; `false` invalida a lease e exige parada da coleta. */
  verify(): Promise<boolean>;
  release(): Promise<void>;
  status(): FastPollerLeaseStatus;
  /**
   * `true` somente se a posse esta ativa E foi adquirida/confirmada nos ultimos
   * `maxAgeMs`. Uma confirmacao velha (servidor mudo) NAO autoriza acoes.
   */
  heldWithin(maxAgeMs: number): boolean;
}

export interface FastPollerLeaseOptions {
  /** `null` desabilita a lease (modo legado, um processo por instalacao). */
  client: FastPollerLeaseClient | null;
  /** Chave estavel por instalacao; nunca inclui credenciais. */
  key?: string;
  now?: () => Date;
  /** Prazo por consulta ao PostgreSQL (padrao 8 s). */
  queryTimeoutMs?: number;
}

export function fastPollerLeaseKey(installation: string | undefined): string {
  const id = (installation ?? '').trim();
  return `netvision:fast-poller:${id || 'unidentified'}`;
}

/**
 * O advisory lock e de SESSAO: a lease precisa de uma conexao dedicada e
 * exclusiva. Sem `connection_limit=1` o pool do Prisma poderia entregar outra
 * conexao no meio do caminho e o lock ficaria orfao.
 */
export function withSingleConnection(url: string): string {
  try {
    const parsed = new URL(url);
    // This dedicated pool holds a SESSION advisory lock. General application
    // pool settings cannot be inherited: extra/recycled connections lose ownership.
    parsed.searchParams.set('connection_limit', '1');
    parsed.searchParams.set('max_connection_lifetime', '0');
    parsed.searchParams.set('max_idle_connection_lifetime', '0');
    if (!parsed.searchParams.has('pool_timeout')) parsed.searchParams.set('pool_timeout', '10');
    return parsed.toString();
  } catch {
    return url;
  }
}

const ACQUIRE_SQL = 'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok';
const PID_SQL = 'SELECT pg_backend_pid() AS pid';
/**
 * Confere no SERVIDOR que esta sessao ainda e dona do lock (pg_locks), alem do PID.
 * Cobre o reinicio do PostgreSQL com PID de backend coincidente e sessoes recriadas.
 */
const VERIFY_SQL =
  "SELECT pg_backend_pid() AS pid, EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted AND objsubid = 1 AND pid = pg_backend_pid() AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)) AS held";
const RELEASE_SQL = 'SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS released';

function withDeadline<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`LEASE_${label}_TIMEOUT`)), ms);
    timer.unref?.();
  });
  // O resultado tardio da consulta abandonada e ignorado (nunca muda o estado).
  work.catch(() => undefined);
  return Promise.race([work, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function createFastPollerLease(options: FastPollerLeaseOptions): FastPollerLease {
  const client = options.client;
  const key = client ? (options.key ?? fastPollerLeaseKey(process.env.NETVISION_INSTALLATION_ID)) : null;
  const now = options.now ?? (() => new Date());
  const queryTimeoutMs = options.queryTimeoutMs ?? 8_000;
  let state: FastPollerLeaseStatus = {
    enabled: client !== null,
    key,
    acquired: false,
    holderBackendPid: null,
    acquiredAt: null,
    lastVerifiedAt: null,
    lost: false,
    lastError: null,
    lostAt: null,
    lossCount: 0,
  };
  /** Ultima confirmacao positiva (aquisicao ou verify) em ms epoch. */
  let confirmedAtMs: number | null = null;

  const failure = (error: unknown): string =>
    error instanceof Error ? error.message.slice(0, 200) : 'LEASE_ERROR';

  const markLost = (reason: string): void => {
    const wasHeld = state.acquired;
    state = {
      ...state,
      acquired: false,
      lost: true,
      lastVerifiedAt: now().toISOString(),
      lastError: reason,
      // So conta uma nova perda quando havia posse; tentativas falhas seguintes nao inflam o contador.
      lostAt: wasHeld || state.lostAt === null ? now().toISOString() : state.lostAt,
      lossCount: wasHeld ? state.lossCount + 1 : state.lossCount,
    };
    confirmedAtMs = null;
  };

  const query = <T>(sql: string, label: string, ...values: unknown[]): Promise<T> =>
    withDeadline(client!.$queryRawUnsafe<T>(sql, ...values), queryTimeoutMs, label);

  return {
    async acquire(): Promise<boolean> {
      if (!client || !key) return false;
      if (state.acquired) return true;
      try {
        // Depois de uma perda/erro a sessao antiga e suspeita: descarta-a (o servidor libera o lock
        // dela) e deixa o Prisma abrir uma sessao NOVA. Sem isso a conexao morta continuaria no pool.
        if (state.lost || state.lastError !== null) {
          await withDeadline(client.$disconnect(), queryTimeoutMs, 'DISCONNECT').catch(() => undefined);
        }
        const rows = await query<Array<{ ok: boolean }>>(ACQUIRE_SQL, 'ACQUIRE', key);
        if (rows[0]?.ok !== true) {
          // Outro processo e o dono: nao e erro, mas tambem nao ha posse.
          state = { ...state, lastError: state.lost ? 'LEASE_HELD_ELSEWHERE' : state.lastError };
          return false;
        }
        const pid = await query<Array<{ pid: number }>>(PID_SQL, 'PID');
        state = {
          ...state,
          acquired: true,
          lost: false,
          lastError: null,
          holderBackendPid: Number(pid[0]?.pid ?? 0) || null,
          acquiredAt: now().toISOString(),
          lastVerifiedAt: now().toISOString(),
        };
        confirmedAtMs = now().getTime();
        return true;
      } catch (error) {
        state = { ...state, acquired: false, lastError: failure(error) };
        confirmedAtMs = null;
        return false;
      }
    },

    async verify(): Promise<boolean> {
      if (!client || !key || !state.acquired) return false;
      try {
        const rows = await query<Array<{ pid: number; held: boolean }>>(VERIFY_SQL, 'VERIFY', key);
        const current = Number(rows[0]?.pid ?? 0) || null;
        // O advisory lock pertence a sessao: PID diferente = sessao nova = sem posse; e o lock tem de
        // existir no servidor (cobre reinicio do PostgreSQL com PID coincidente).
        const held = current !== null && current === state.holderBackendPid && rows[0]?.held === true;
        if (held) {
          state = { ...state, lastVerifiedAt: now().toISOString(), lastError: null };
          confirmedAtMs = now().getTime();
          return true;
        }
        markLost('LEASE_LOST');
        return false;
      } catch (error) {
        markLost(failure(error));
        return false;
      }
    },

    async release(): Promise<void> {
      if (!client || !key || !state.acquired) return;
      try {
        await query(RELEASE_SQL, 'RELEASE', key);
      } catch (error) {
        state = { ...state, lastError: failure(error) };
      } finally {
        state = { ...state, acquired: false };
        confirmedAtMs = null;
      }
    },

    status: () => ({ ...state }),

    heldWithin(maxAgeMs: number): boolean {
      return state.acquired && confirmedAtMs !== null && now().getTime() - confirmedAtMs <= maxAgeMs;
    },
  };
}

/**
 * Porta de acao do AUTO: com AUTO-ALL ENFORCE ligado, so decide/mitiga quem tem a posse CONFIRMADA ha pouco.
 * Posse perdida (ou velha demais) bloqueia TODA acao ate uma nova aquisicao valida.
 */
export function fastLeaseAllowsAction(
  enforce: boolean,
  lease: Pick<FastPollerLease, 'heldWithin'>,
  maxAgeMs: number,
): boolean {
  return !enforce || lease.heldWithin(maxAgeMs);
}

/** Envolve o `tick` do motor: sem posse valida devolve lista vazia e NAO chama o motor. */
export function leaseGatedTick<T>(
  enforce: boolean,
  lease: Pick<FastPollerLease, 'heldWithin'>,
  maxAgeMs: number,
  tick: () => Promise<T[]>,
  onBlocked?: () => void,
): () => Promise<T[]> {
  return async () => {
    if (!fastLeaseAllowsAction(enforce, lease, maxAgeMs)) {
      onBlocked?.();
      return [];
    }
    return tick();
  };
}
