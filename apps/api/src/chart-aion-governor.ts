/**
 * AION_CHARTS — governador do piloto (F5). Implementa `ChartAionGuard` com ficheiros locais, FORA do módulo isolado
 * `infrastructure/chart-aion` (que não pode ler nem escrever ficheiros).
 *
 *  - Kill switch imediato: existência do ficheiro `AION_CHARTS_KILL_SWITCH_FILE` (padrão `<dataDir>/KILL_SWITCH`),
 *    verificada antes de cada mensagem e de CADA volta ao modelo. Erro ao verificar ⇒ trata como ligado (fail-closed).
 *  - Ledger persistente (JSONL, `aion-charts-ledger.jsonl`, modo 0600, fsync por linha), SEM conteúdo: chamadas
 *    (tokens, custo, latência, bytes), mensagens (contagem) e mudanças do kill switch. Reposto ao arrancar
 *    ⇒ tetos e consumo diário sobrevivem a reinícios.
 *  - Teto total do piloto e teto diário da instalação, com RESERVA do pior custo antes de cada chamada; teto
 *    esgotado ⇒ o módulo bloqueia sozinho até nova decisão humana.
 *  - Lock de instância única (`aion-charts.lock` com heartbeat): com o provedor pago, só uma API pode chamar o modelo
 *    (os tetos vivem no ledger local; várias instâncias/hosts NÃO são suportados no piloto).
 */
import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, truncateSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  ChartAionGuard,
  ChartAionGuardSnapshot,
  ChartAionModelCallEvent,
  ChartAionReservation,
  ChartAionUserDayUsage,
} from './infrastructure/chart-aion/guard';

export const CHART_AION_LEDGER_FILE = 'aion-charts-ledger.jsonl';
export const CHART_AION_LOCK_FILE = 'aion-charts.lock';

export interface ChartAionGovernorOptions {
  dataDir: string;
  killSwitchFile?: string | undefined;
  /** Teto TOTAL do piloto (USD). `null` = sem teto (só aceitável para provedores sem custo). */
  pilotBudgetUsd: number | null;
  /** Teto diário da instalação (USD, dia UTC). */
  dayBudgetUsd: number | null;
  /** Exigir lock de instância única (provedor pago ou simulador do piloto). */
  requireInstanceLock: boolean;
  now?: () => number;
  lockStaleMs?: number;
  heartbeatMs?: number;
}

type LedgerLine =
  | ({ v: 1; t: 'call' } & ChartAionModelCallEvent)
  | { v: 1; t: 'msg'; at: string; day: string; userId: string }
  | { v: 1; t: 'kill'; at: string; engaged: boolean; by: string };

interface LockContent {
  instanceId: string;
  pid: number;
  host: string;
  heartbeatAt: number;
}

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

export class FileChartAionGovernor implements ChartAionGuard {
  private readonly now: () => number;
  private readonly ledgerPath: string;
  private readonly lockPath: string;
  readonly killSwitchFile: string;
  private readonly instanceId = randomUUID();
  private lockState: ChartAionGuardSnapshot['instanceLock'];
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private pilotSpent = 0;
  private readonly daySpent = new Map<string, number>();
  private readonly userDays = new Map<string, ChartAionUserDayUsage>();
  private reserved = 0;
  private calls = 0;
  private corruptLines = 0;
  private ledgerError: string | null = null;

  constructor(private readonly options: ChartAionGovernorOptions) {
    this.now = options.now ?? Date.now;
    mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
    this.ledgerPath = join(options.dataDir, CHART_AION_LEDGER_FILE);
    this.lockPath = join(options.dataDir, CHART_AION_LOCK_FILE);
    this.killSwitchFile = options.killSwitchFile ?? join(options.dataDir, 'KILL_SWITCH');
    // O lock vem antes do ledger: só o dono pode reparar uma linha cortada.
    this.lockState = options.requireInstanceLock ? this.acquireLock() : 'NOT_REQUIRED';
    this.load();
    if (options.requireInstanceLock) {
      this.heartbeat = setInterval(() => this.beat(), options.heartbeatMs ?? 30_000);
      this.heartbeat.unref();
    }
  }

  // ------------------------------------------------------------------ ledger

  private load(): void {
    let raw = '';
    try {
      raw = readFileSync(this.ledgerPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.ledgerError = 'Ledger do AION GRÁFICOS ilegível: bloqueado até revisão.';
      return;
    }
    if (raw && !raw.endsWith('\n') && this.lockState !== 'HELD_BY_OTHER') this.repairTail(raw);
    const lines = raw.split('\n');
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue;
      let parsed: LedgerLine;
      try {
        parsed = JSON.parse(line) as LedgerLine;
      } catch {
        this.corruptLines += 1;
        // Uma última linha cortada (queda a meio da escrita) é tolerada; corrupção no meio bloqueia (fail-closed).
        if (index < lines.length - 1 && lines.slice(index + 1).some((rest) => rest.trim())) this.ledgerError = 'Ledger do AION GRÁFICOS corrompido: bloqueado até revisão.';
        continue;
      }
      this.apply(parsed);
    }
  }

  /** Queda a meio de uma escrita: sem isto a linha seguinte colava-se à cortada e passava a corrupção «no meio». */
  private repairTail(raw: string): void {
    const cut = raw.lastIndexOf('\n') + 1;
    try {
      try {
        JSON.parse(raw.slice(cut));
        appendFileSync(this.ledgerPath, '\n');
      } catch {
        truncateSync(this.ledgerPath, Buffer.byteLength(raw.slice(0, cut), 'utf8'));
      }
    } catch {
      this.ledgerError = 'Falha a reparar o ledger do AION GRÁFICOS: bloqueado até revisão.';
    }
  }

  private apply(line: LedgerLine): void {
    if (line.t === 'call') {
      this.calls += 1;
      const cost = line.costUsd ?? line.reservedUsd ?? 0;
      this.pilotSpent += cost;
      const day = line.at.slice(0, 10);
      this.daySpent.set(day, (this.daySpent.get(day) ?? 0) + cost);
      const usage = this.userUsage(line.userId, day);
      usage.tokens += line.inputTokens + line.outputTokens;
      usage.costUsd += cost;
    } else if (line.t === 'msg') {
      this.userUsage(line.userId, line.day).messages += 1;
    }
  }

  private userUsage(userId: string, day: string): ChartAionUserDayUsage {
    const key = `${userId}|${day}`;
    let usage = this.userDays.get(key);
    if (!usage) {
      usage = { messages: 0, tokens: 0, costUsd: 0 };
      this.userDays.set(key, usage);
    }
    return usage;
  }

  private append(line: LedgerLine): void {
    try {
      const fd = openSync(this.ledgerPath, 'a', 0o600);
      try {
        writeSync(fd, `${JSON.stringify(line)}\n`);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    } catch {
      // Sem ledger não há controlo de custo persistente: bloquear novas chamadas.
      this.ledgerError = 'Falha a gravar o ledger do AION GRÁFICOS: bloqueado até revisão.';
    }
    this.apply(line);
  }

  // ------------------------------------------------------------------ lock

  private readLock(): LockContent | null {
    try {
      return JSON.parse(readFileSync(this.lockPath, 'utf8')) as LockContent;
    } catch {
      return null;
    }
  }

  private writeLock(): void {
    const content: LockContent = { instanceId: this.instanceId, pid: process.pid, host: hostname(), heartbeatAt: this.now() };
    const tmp = `${this.lockPath}.${this.instanceId}.tmp`;
    writeFileSync(tmp, JSON.stringify(content), { mode: 0o600 });
    renameSync(tmp, this.lockPath);
  }

  private acquireLock(): ChartAionGuardSnapshot['instanceLock'] {
    try {
      const fd = openSync(this.lockPath, 'wx', 0o600);
      closeSync(fd);
      this.writeLock();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return 'HELD_BY_OTHER';
      const current = this.readLock();
      if (!this.isStale(current)) return 'HELD_BY_OTHER';
      this.writeLock();
    }
    return this.readLock()?.instanceId === this.instanceId ? 'OWNED' : 'HELD_BY_OTHER';
  }

  private isStale(lock: LockContent | null): boolean {
    return !lock || this.now() - lock.heartbeatAt > (this.options.lockStaleMs ?? 90_000);
  }

  /**
   * Quem arrancou com o lock ainda válido (ex.: reinício logo após uma queda) volta a tentar. Ao assumir, relê o
   * ledger: o dono anterior pode ter gasto depois do nosso arranque.
   */
  private reclaim(): void {
    if (!this.isStale(this.readLock())) return;
    try {
      if (this.acquireLock() !== 'OWNED') return;
    } catch {
      return;
    }
    this.lockState = 'OWNED';
    this.pilotSpent = 0;
    this.calls = 0;
    this.corruptLines = 0;
    this.ledgerError = null;
    this.daySpent.clear();
    this.userDays.clear();
    this.load();
  }

  private beat(): void {
    if (this.lockState === 'HELD_BY_OTHER') return this.reclaim();
    if (this.lockState !== 'OWNED') return;
    if (this.readLock()?.instanceId !== this.instanceId) {
      this.lockState = 'HELD_BY_OTHER';
      return;
    }
    try {
      this.writeLock();
    } catch {
      this.lockState = 'HELD_BY_OTHER';
    }
  }

  // ------------------------------------------------------------------ kill switch

  killSwitchEngaged(): boolean {
    try {
      statSync(this.killSwitchFile);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ENOENT';
    }
  }

  setKillSwitch(engaged: boolean, by: string): void {
    if (engaged) writeFileSync(this.killSwitchFile, `engaged ${new Date(this.now()).toISOString()}\n`, { mode: 0o600 });
    else {
      try {
        unlinkSync(this.killSwitchFile);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    this.append({ v: 1, t: 'kill', at: new Date(this.now()).toISOString(), engaged, by: by.slice(0, 64) });
  }

  /** Paragem automática: o ficheiro do kill switch leva o motivo; o ledger regista quem (auto) e quando. */
  tripProviderBlock(reason: string): void {
    const at = new Date(this.now()).toISOString();
    try {
      writeFileSync(this.killSwitchFile, `engaged ${at}\nprovider: ${reason.replace(/[\r\n]+/g, ' ').slice(0, 160)}\n`, { mode: 0o600 });
    } catch {
      this.ledgerError = 'Fornecedor recusou e o kill switch não pôde ser gravado: AION GRÁFICOS bloqueado.';
    }
    this.append({ v: 1, t: 'kill', at, engaged: true, by: 'auto:provider' });
  }

  private providerBlockReason(): string | null {
    try {
      return /^provider: (.+)$/m.exec(readFileSync(this.killSwitchFile, 'utf8'))?.[1] ?? null;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------ ChartAionGuard

  private today(): string {
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  blockedReason(): string | null {
    if (this.killSwitchEngaged()) {
      const provider = this.providerBlockReason();
      return provider ? `AION GRÁFICOS suspenso automaticamente: ${provider}. Um administrador tem de o libertar.` : 'AION GRÁFICOS suspenso pelo kill switch.';
    }
    if (this.ledgerError) return this.ledgerError;
    if (this.lockState === 'HELD_BY_OTHER') return 'Outra instância da API detém o AION GRÁFICOS (piloto: instância única).';
    const { pilotBudgetUsd, dayBudgetUsd } = this.options;
    if (pilotBudgetUsd !== null && this.pilotSpent >= pilotBudgetUsd) return 'Teto de custo do piloto esgotado: AION GRÁFICOS suspenso.';
    if (dayBudgetUsd !== null && (this.daySpent.get(this.today()) ?? 0) >= dayBudgetUsd) return 'Teto de custo diário da instalação esgotado.';
    return null;
  }

  reserve(_userId: string, worstCaseUsd: number | null): ChartAionReservation {
    const blocked = this.blockedReason();
    if (blocked) return { ok: false, reason: blocked };
    if (worstCaseUsd === null || !Number.isFinite(worstCaseUsd) || worstCaseUsd < 0) return { ok: false, reason: 'Custo da chamada desconhecido: interrompido por segurança.' };
    const { pilotBudgetUsd, dayBudgetUsd } = this.options;
    if (pilotBudgetUsd !== null && this.pilotSpent + this.reserved + worstCaseUsd > pilotBudgetUsd) return { ok: false, reason: 'Teto de custo do piloto insuficiente para mais uma chamada.' };
    if (dayBudgetUsd !== null && (this.daySpent.get(this.today()) ?? 0) + this.reserved + worstCaseUsd > dayBudgetUsd) return { ok: false, reason: 'Teto de custo diário da instalação insuficiente para mais uma chamada.' };
    this.reserved += worstCaseUsd;
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        this.reserved = Math.max(0, this.reserved - worstCaseUsd);
      },
    };
  }

  recordCall(event: ChartAionModelCallEvent): void {
    this.append({ v: 1, t: 'call', ...event });
  }

  recordMessage(userId: string, day: string): void {
    this.append({ v: 1, t: 'msg', at: new Date(this.now()).toISOString(), day, userId });
  }

  userDay(userId: string, day: string): ChartAionUserDayUsage | null {
    const usage = this.userDays.get(`${userId}|${day}`);
    return usage ? { ...usage } : null;
  }

  snapshot(): ChartAionGuardSnapshot {
    return {
      killSwitch: this.killSwitchEngaged(),
      instanceLock: this.lockState,
      pilotBudgetUsd: this.options.pilotBudgetUsd,
      pilotSpentUsd: round6(this.pilotSpent),
      dayBudgetUsd: this.options.dayBudgetUsd,
      daySpentUsd: round6(this.daySpent.get(this.today()) ?? 0),
      reservedUsd: round6(this.reserved),
      calls: this.calls,
    };
  }

  /** Para o heartbeat e liberta o lock (encerramento ordenado). */
  close(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    if (this.lockState === 'OWNED' && this.readLock()?.instanceId === this.instanceId) {
      try {
        unlinkSync(this.lockPath);
      } catch {
        // já removido
      }
    }
    this.lockState = this.options.requireInstanceLock ? 'HELD_BY_OTHER' : 'NOT_REQUIRED';
  }
}
