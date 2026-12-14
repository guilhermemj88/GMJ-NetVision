/**
 * AION_CHARTS — conversas em MEMÓRIA, por utilizador, com retenção máxima de 7 dias (decisão do operador).
 * Não usa o banco: nada do que a IA produz é persistido; reiniciar a API apaga todas as conversas.
 * Uma conversa só é visível ao seu dono (outro utilizador ⇒ «não encontrada»).
 */
import { randomUUID } from 'node:crypto';
import { AION_CHARTS_LIMITS, type AionChartsMessage, type ChartDashboardDefinition, type ChartVariableValues } from '@gmj/shared';
import type { ChartAionLabels } from './tools';

export interface StoredAionConversation {
  id: string;
  ownerId: string;
  operator: string;
  createdAtMs: number;
  updatedAtMs: number;
  expiresAtMs: number;
  messages: AionChartsMessage[];
  draft: ChartDashboardDefinition | null;
  draftVersion: number;
  values: ChartVariableValues;
  labels: ChartAionLabels;
}

export interface ChartAionConversationStoreOptions {
  now?: () => number;
  retentionMs?: number;
  maxPerUser?: number;
}

export class ChartAionConversationStore {
  private readonly rows = new Map<string, StoredAionConversation>();
  private readonly now: () => number;
  readonly retentionMs: number;
  private readonly maxPerUser: number;

  constructor(options: ChartAionConversationStoreOptions = {}) {
    this.now = options.now ?? Date.now;
    this.retentionMs = options.retentionMs ?? AION_CHARTS_LIMITS.retentionDays * 86_400_000;
    this.maxPerUser = options.maxPerUser ?? AION_CHARTS_LIMITS.maxConversationsPerUser;
  }

  /** Remove conversas expiradas (chamado em cada acesso). */
  purge(): number {
    const now = this.now();
    let removed = 0;
    for (const [id, row] of this.rows) {
      if (row.expiresAtMs <= now) {
        this.rows.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  create(ownerId: string, operator: string): StoredAionConversation {
    this.purge();
    const mine = [...this.rows.values()].filter((row) => row.ownerId === ownerId).sort((a, b) => a.updatedAtMs - b.updatedAtMs);
    // Acima do limite, a conversa mais antiga do utilizador é descartada.
    while (mine.length >= this.maxPerUser) this.rows.delete(mine.shift()!.id);
    const now = this.now();
    const row: StoredAionConversation = {
      id: randomUUID(),
      ownerId,
      operator,
      createdAtMs: now,
      updatedAtMs: now,
      expiresAtMs: now + this.retentionMs,
      messages: [],
      draft: null,
      draftVersion: 0,
      values: {},
      labels: {},
    };
    this.rows.set(row.id, row);
    return row;
  }

  get(id: string, ownerId: string, operator: string): StoredAionConversation | null {
    this.purge();
    const row = this.rows.get(id);
    if (!row || row.ownerId !== ownerId || row.operator !== operator) return null;
    return row;
  }

  list(ownerId: string, operator: string): StoredAionConversation[] {
    this.purge();
    return [...this.rows.values()].filter((row) => row.ownerId === ownerId && row.operator === operator).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  save(row: StoredAionConversation): void {
    row.updatedAtMs = this.now();
    this.rows.set(row.id, row);
  }

  /** Apaga todas as conversas do utilizador nesta operadora; devolve quantas. */
  deleteAll(ownerId: string, operator: string): number {
    let removed = 0;
    for (const [id, row] of this.rows) {
      if (row.ownerId === ownerId && row.operator === operator) {
        this.rows.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  delete(id: string, ownerId: string, operator: string): boolean {
    const row = this.get(id, ownerId, operator);
    if (!row) return false;
    this.rows.delete(id);
    return true;
  }

  get size(): number {
    return this.rows.size;
  }
}
