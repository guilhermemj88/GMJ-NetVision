import { afterEach, describe, expect, it } from 'vitest';
import {
  SSH_HOST_CONCURRENCY_JUNIPER,
  SshHostBusyError,
  SshHostGate,
  getSharedSshHostGate,
  sshHostConcurrencyLimit,
  sshHostGateFor,
} from './ssh-host-gate';

describe('SshHostGate — reserva de vaga por host (fail-fast, sem fila)', () => {
  it('limite 1 devolve a funcao de release; segunda reserva concorrente devolve null', () => {
    const gate = new SshHostGate();
    const release = gate.tryAcquire('mx-1', 1);
    expect(typeof release).toBe('function');
    expect(gate.activeFor('mx-1')).toBe(1);
    expect(gate.tryAcquire('mx-1', 1)).toBeNull();
    expect(gate.activeFor('mx-1')).toBe(1);
    release!();
    expect(gate.activeFor('mx-1')).toBe(0);
    expect(gate.tryAcquire('mx-1', 1)).not.toBeNull();
  });

  it('release e idempotente: chamar duas vezes nao deixa a contagem negativa', () => {
    const gate = new SshHostGate();
    const release = gate.tryAcquire('mx-2', 1)!;
    expect(gate.activeFor('mx-2')).toBe(1);
    release();
    release();
    expect(gate.activeFor('mx-2')).toBe(0);
  });

  it('activeFor conta reservas por host e isola hosts distintos', () => {
    const gate = new SshHostGate();
    expect(gate.activeFor('nunca-visto')).toBe(0);
    const first = gate.tryAcquire('mx-3', 2)!;
    const second = gate.tryAcquire('mx-3', 2)!;
    expect(gate.activeFor('mx-3')).toBe(2);
    expect(gate.tryAcquire('mx-3', 2)).toBeNull();
    expect(gate.activeFor('outro-host')).toBe(0);
    first();
    expect(gate.activeFor('mx-3')).toBe(1);
    expect(gate.tryAcquire('mx-3', 2)).not.toBeNull();
    second();
    expect(gate.activeFor('mx-3')).toBe(1);
  });

  it('release de host desconhecido (acquire + release duas vezes) e seguro', () => {
    const gate = new SshHostGate();
    const release = gate.tryAcquire('host-desconhecido', 1)!;
    release();
    release();
    expect(gate.activeFor('host-desconhecido')).toBe(0);
    expect(gate.activeFor('nunca-reservado')).toBe(0);
  });

  it('reset descarta reservas em memoria', () => {
    const gate = new SshHostGate();
    gate.tryAcquire('mx-4', 1);
    expect(gate.activeFor('mx-4')).toBe(1);
    gate.reset();
    expect(gate.activeFor('mx-4')).toBe(0);
  });
});

describe('sshHostConcurrencyLimit / sshHostGateFor / getSharedSshHostGate', () => {
  afterEach(() => {
    getSharedSshHostGate().reset();
  });

  it('sshHostConcurrencyLimit devolve 1 somente para Juniper/Junos', () => {
    expect(sshHostConcurrencyLimit({ vendor: 'Juniper' })).toBe(SSH_HOST_CONCURRENCY_JUNIPER);
    expect(sshHostConcurrencyLimit({ vendor: 'juniper networks' })).toBe(1);
    expect(sshHostConcurrencyLimit({ vendor: 'JUNOS' })).toBe(1);
    expect(sshHostConcurrencyLimit({ vendor: 'Huawei' })).toBeNull();
    expect(sshHostConcurrencyLimit({ vendor: 'Mikrotik' })).toBeNull();
    expect(sshHostConcurrencyLimit({ vendor: null })).toBeNull();
    expect(sshHostConcurrencyLimit({})).toBeNull();
  });

  it('sshHostGateFor devolve undefined para nao-Juniper ou host sem id', () => {
    expect(sshHostGateFor({ id: 'mx-1', vendor: 'Huawei' })).toBeUndefined();
    expect(sshHostGateFor({ id: 'mk-1', vendor: 'Mikrotik' })).toBeUndefined();
    expect(sshHostGateFor({ id: '', vendor: 'Juniper' })).toBeUndefined();
    expect(sshHostGateFor({ id: null, vendor: 'Juniper' })).toBeUndefined();
    expect(sshHostGateFor({ vendor: 'Juniper' })).toBeUndefined();
  });

  it('sshHostGateFor devolve { key: hostId, limit: 1, gate } para Juniper com id', () => {
    const descriptor = sshHostGateFor({ id: 'mx-5', vendor: 'Juniper' });
    expect(descriptor).toBeDefined();
    expect(descriptor).toMatchObject({ key: 'mx-5', limit: 1 });
    expect(descriptor!.gate).toBeInstanceOf(SshHostGate);
    expect(descriptor!.gate).toBe(getSharedSshHostGate());
  });

  it('getSharedSshHostGate devolve sempre a mesma instancia singleton', () => {
    const first = getSharedSshHostGate();
    const second = getSharedSshHostGate();
    expect(first).toBeInstanceOf(SshHostGate);
    expect(second).toBe(first);
    const descriptor = sshHostGateFor({ id: 'mx-6', vendor: 'Juniper' })!;
    expect(descriptor.gate).toBe(first);
  });

  it('SshHostBusyError tem code SSH_HOST_BUSY, name e hostId', () => {
    const error = new SshHostBusyError('mx-7');
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('SSH_HOST_BUSY');
    expect(error.name).toBe('SshHostBusyError');
    expect(error.hostId).toBe('mx-7');
    expect(error.message).toContain('SSH host busy');
  });
});
