import { describe, expect, it } from 'vitest';
import { HostBusyLock, HostSlotLimiter } from './snmp-host-limiter';

describe('HostSlotLimiter — pool global de workers', () => {
  it('limita a concorrência e libera o slot de forma idempotente', () => {
    const limiter = new HostSlotLimiter(2);
    const first = limiter.tryAcquire();
    const second = limiter.tryAcquire();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(limiter.tryAcquire()).toBeNull();
    expect(limiter.hasCapacity()).toBe(false);
    expect(limiter.freeCount).toBe(0);
    expect(limiter.snapshot()).toEqual({ max: 2, active: 2 });
    first!();
    first!(); // liberar duas vezes não devolve dois slots
    expect(limiter.snapshot()).toEqual({ max: 2, active: 1 });
    expect(limiter.freeCount).toBe(1);
    expect(limiter.tryAcquire()).not.toBeNull();
  });

  it('rejeita capacidade inválida', () => {
    expect(() => new HostSlotLimiter(0)).toThrow();
    expect(() => new HostSlotLimiter(1.5)).toThrow();
  });
});

describe('HostBusyLock — exclusão por host entre pollers', () => {
  it('impede dois donos no mesmo host e libera somente o dono', () => {
    const lock = new HostBusyLock();
    expect(lock.isLocked('h1')).toBe(false);
    const releaseA = lock.tryLock('h1');
    expect(releaseA).not.toBeNull();
    expect(lock.isLocked('h1')).toBe(true);
    expect(lock.tryLock('h1')).toBeNull();
    // Outro host não é afetado.
    const releaseB = lock.tryLock('h2');
    expect(releaseB).not.toBeNull();
    expect(lock.snapshot()).toEqual({ locked: ['h1', 'h2'] });
    releaseA!();
    releaseA!(); // idempotente
    expect(lock.isLocked('h1')).toBe(false);
    expect(lock.isLocked('h2')).toBe(true);
    const releaseC = lock.tryLock('h1');
    expect(releaseC).not.toBeNull();
    releaseC!();
    releaseB!();
    expect(lock.snapshot()).toEqual({ locked: [] });
  });
});
