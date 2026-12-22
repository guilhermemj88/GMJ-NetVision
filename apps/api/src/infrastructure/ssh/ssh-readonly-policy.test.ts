import { describe, expect, it } from 'vitest';
import {
  SSH_READONLY_OPERATIONS,
  SshReadonlyPolicyError,
  assertReadonlySshCommand,
  buildSshReadonlyPlan,
  resolveSshReadonlyPlatform,
  resolveSshReadonlyVendor,
  type SshReadonlyOperation,
  type SshReadonlyPlatform,
  type SshReadonlyVendor,
} from './ssh-readonly-policy';

const VENDORS: SshReadonlyVendor[] = ['HUAWEI_VRP', 'JUNIPER_JUNOS', 'MIKROTIK_ROUTEROS'];

function plan(vendor: SshReadonlyVendor, operation: SshReadonlyOperation, params?: Record<string, unknown>) {
  return buildSshReadonlyPlan(vendor, operation, params);
}

function policyError(fn: () => unknown): SshReadonlyPolicyError {
  try {
    fn();
  } catch (error) {
    if (error instanceof SshReadonlyPolicyError) return error;
    throw error;
  }
  throw new Error('expected SshReadonlyPolicyError');
}

describe('resolveSshReadonlyVendor — fail-closed por fabricante/modelo', () => {
  it.each([
    [{ vendor: 'Huawei', model: 'S6750', deviceType: 'switch' }, 'HUAWEI_VRP'],
    [{ vendor: 'Huawei', model: 'NE8000 F1A-8H20Q', deviceType: 'router' }, 'HUAWEI_VRP'],
    [{ vendor: 'Juniper', model: 'MX204', deviceType: 'router' }, 'JUNIPER_JUNOS'],
    [{ vendor: 'Mikrotik', model: 'CCR 1036', deviceType: 'router' }, 'MIKROTIK_ROUTEROS'],
    [{ vendor: 'RouterOS', model: 'CCR1072', deviceType: 'router' }, 'MIKROTIK_ROUTEROS'],
  ] as const)('reconhece %j -> %s', (device, expected) => {
    expect(resolveSshReadonlyVendor(device)).toBe(expected);
  });

  it.each([
    [{ vendor: 'Huawei', model: 'MA5800-X15', deviceType: 'olt' }, null],
    [{ vendor: 'Huawei', model: 'MA5800-X15', deviceType: 'router' }, null],
    [{ vendor: 'Huawei', model: 'MX204', deviceType: 'router' }, null],
    [{ vendor: 'Juniper', model: 'NE8000', deviceType: 'router' }, null],
    [{ vendor: 'Cisco', model: 'ASR9001', deviceType: 'router' }, null],
    [{ vendor: '', model: '' }, null],
  ] as const)('recusa %j (fail-closed)', (device, expected) => {
    expect(resolveSshReadonlyVendor(device)).toBe(expected);
  });
});

describe('catalogo: toda operacao suportada gera comandos que passam na allowlist', () => {
  for (const vendor of VENDORS) {
    for (const operation of SSH_READONLY_OPERATIONS) {
      it(`${vendor} ${operation}`, () => {
        const params: Record<string, unknown> =
          operation === 'INTERFACE_DETAIL'
            ? { interfaceName: 'Eth-Trunk23' }
            : operation === 'PING' || operation === 'TRACEROUTE'
              ? { target: '8.8.8.8' }
              : {};
        try {
          const built = plan(vendor, operation, params);
          expect(built.sections.length).toBeGreaterThan(0);
          for (const section of built.sections) {
            expect(section.name.length).toBeGreaterThan(0);
            expect(() => assertReadonlySshCommand(vendor, section.command)).not.toThrow();
          }
        } catch (error) {
          expect(error).toBeInstanceOf(SshReadonlyPolicyError);
          const code = (error as SshReadonlyPolicyError).code;
          const platformBlocked =
            vendor === 'JUNIPER_JUNOS' &&
            (operation === 'MAC_TABLE' || operation === 'VLAN') &&
            code === 'OPERATION_NOT_SUPPORTED_FOR_PLATFORM';
          expect(platformBlocked || code === 'OPERATION_NOT_SUPPORTED_FOR_VENDOR', `${vendor} ${operation} -> ${code}`).toBe(true);
        }
      });
    }
  }
});

describe('templates Huawei VRP', () => {
  it('mapeia as operacoes principais', () => {
    expect(plan('HUAWEI_VRP', 'VERSION').sections).toEqual([{ name: 'version', command: 'display version' }]);
    expect(plan('HUAWEI_VRP', 'INTERFACES_STATUS').sections[0]!.command).toBe('display interface brief');
    expect(plan('HUAWEI_VRP', 'BGP_PEERS').sections[0]!.command).toBe('display bgp peer');
    expect(plan('HUAWEI_VRP', 'MPLS_LDP').sections.map((s) => s.command)).toEqual([
      'display mpls ldp peer',
      'display mpls ldp session',
    ]);
    expect(plan('HUAWEI_VRP', 'MPLS_LSP').sections[0]!.command).toBe('display mpls lsp');
    expect(plan('HUAWEI_VRP', 'INTERFACE_DETAIL', { interfaceName: 'Eth-Trunk23' }).sections[0]!.command).toBe('display interface Eth-Trunk23');
    expect(plan('HUAWEI_VRP', 'OPTICAL_TRANSCEIVERS').sections[0]!.command).toBe('display transceiver verbose');
    expect(plan('HUAWEI_VRP', 'OPTICAL_TRANSCEIVERS', { interfaceName: '100GE0/0/2' }).sections[0]!.command).toBe(
      'display transceiver diagnosis interface 100GE0/0/2',
    );
    expect(plan('HUAWEI_VRP', 'ROUTING_TABLE').sections[0]!.command).toBe('display ip routing-table');
    expect(plan('HUAWEI_VRP', 'ROUTING_TABLE', { prefix: '10.0.0.0/24' }).sections[0]!.command).toBe('display ip routing-table 10.0.0.0 24');
    expect(plan('HUAWEI_VRP', 'ROUTING_TABLE', { prefix: '8.8.8.8' }).sections[0]!.command).toBe('display ip routing-table 8.8.8.8');
    expect(plan('HUAWEI_VRP', 'ROUTING_TABLE', { prefix: '2001:db8::/32' }).sections[0]!.command).toBe(
      'display ipv6 routing-table 2001:db8:: 32',
    );
    expect(plan('HUAWEI_VRP', 'ARP_TABLE').sections[0]!.command).toBe('display arp all');
    expect(plan('HUAWEI_VRP', 'MAC_TABLE').sections[0]!.command).toBe('display mac-address');
    expect(plan('HUAWEI_VRP', 'LLDP_NEIGHBORS').sections[0]!.command).toBe('display lldp neighbor brief');
    expect(plan('HUAWEI_VRP', 'LOGS').sections[0]!.command).toBe('display logbuffer');
    expect(plan('HUAWEI_VRP', 'ALARMS').sections[0]!.command).toBe('display alarm active');
    expect(plan('HUAWEI_VRP', 'VLAN').sections[0]!.command).toBe('display vlan');
    expect(plan('HUAWEI_VRP', 'SYSTEM_RESOURCES').sections.map((s) => s.command)).toEqual([
      'display cpu-usage',
      'display memory-usage',
    ]);
  });

  it('ping/tracert IPv4 e IPv6 com contagem/hops validados', () => {
    expect(plan('HUAWEI_VRP', 'PING', { target: '8.8.8.8' }).sections[0]!.command).toBe('ping -c 3 8.8.8.8');
    expect(plan('HUAWEI_VRP', 'PING', { target: '8.8.8.8', count: 2 }).sections[0]!.command).toBe('ping -c 2 8.8.8.8');
    expect(plan('HUAWEI_VRP', 'PING', { target: '2001:db8::1' }).sections[0]!.command).toBe('ping ipv6 -c 3 2001:db8::1');
    expect(plan('HUAWEI_VRP', 'TRACEROUTE', { target: '8.8.8.8' }).sections[0]!.command).toBe('tracert -m 15 8.8.8.8');
    expect(plan('HUAWEI_VRP', 'TRACEROUTE', { target: '8.8.8.8', maxHops: 5 }).sections[0]!.command).toBe('tracert -m 5 8.8.8.8');
    expect(plan('HUAWEI_VRP', 'TRACEROUTE', { target: '2001:db8::1', maxHops: 8 }).sections[0]!.command).toBe(
      'tracert ipv6 -m 8 2001:db8::1',
    );
  });
});

describe('templates Juniper Junos', () => {
  it('mapeia as operacoes principais com paginacao no-more no template', () => {
    expect(plan('JUNIPER_JUNOS', 'VERSION').sections[0]!.command).toBe('show version | no-more');
    expect(plan('JUNIPER_JUNOS', 'INTERFACES_STATUS').sections[0]!.command).toBe('show interfaces terse | no-more');
    expect(plan('JUNIPER_JUNOS', 'INTERFACE_DETAIL', { interfaceName: 'ae0.3998' }).sections[0]!.command).toBe(
      'show interfaces ae0.3998 | no-more',
    );
    expect(plan('JUNIPER_JUNOS', 'BGP_PEERS').sections[0]!.command).toBe('show bgp summary | no-more');
    expect(plan('JUNIPER_JUNOS', 'MPLS_LDP').sections.map((s) => s.command)).toEqual([
      'show ldp neighbor | no-more',
      'show ldp session | no-more',
    ]);
    expect(plan('JUNIPER_JUNOS', 'MPLS_LSP').sections.map((s) => s.command)).toEqual([
      'show mpls lsp | no-more',
      'show route table inet.3 | no-more',
    ]);
    // MX204 (~1,1 M destinos): sem prefixo o template pede o resumo curto e marca `partial`; prefixo traz a rota.
    const summary = plan('JUNIPER_JUNOS', 'ROUTING_TABLE').sections[0]!;
    expect(summary.command).toBe('show route summary | no-more');
    expect(summary.partial).toBe(true);
    expect(summary.note).toContain('prefix');
    const byPrefix = plan('JUNIPER_JUNOS', 'ROUTING_TABLE', { prefix: '2001:db8::/32' }).sections[0]!;
    expect(byPrefix.command).toBe('show route 2001:db8::/32 | no-more');
    expect(byPrefix.partial).toBeUndefined();
    expect(plan('JUNIPER_JUNOS', 'ARP_TABLE').sections[0]!.command).toBe('show arp | no-more');
    expect(plan('JUNIPER_JUNOS', 'LLDP_NEIGHBORS').sections[0]!.command).toBe('show lldp neighbors | no-more');
    expect(plan('JUNIPER_JUNOS', 'LOGS').sections[0]!.command).toBe('show log messages | last 50 | no-more');
    expect(plan('JUNIPER_JUNOS', 'LOGS', { lines: 25 }).sections[0]!.command).toBe('show log messages | last 25 | no-more');
    expect(plan('JUNIPER_JUNOS', 'ALARMS').sections[0]!.command).toBe('show system alarms | no-more');
    expect(plan('JUNIPER_JUNOS', 'OPTICAL_TRANSCEIVERS').sections[0]!.command).toBe('show interfaces diagnostics optics | no-more');
    expect(plan('JUNIPER_JUNOS', 'OPTICAL_TRANSCEIVERS', { interfaceName: 'et-0/0/0' }).sections[0]!.command).toBe(
      'show interfaces diagnostics optics et-0/0/0 | no-more',
    );
    expect(plan('JUNIPER_JUNOS', 'SYSTEM_RESOURCES').sections.map((s) => s.command)).toEqual([
      'show chassis routing-engine | no-more',
      'show system uptime | no-more',
    ]);
  });

  it('ping/traceroute e limites de parametros', () => {
    expect(plan('JUNIPER_JUNOS', 'PING', { target: '8.8.8.8', count: 2 }).sections[0]!.command).toBe('ping 8.8.8.8 count 2 | no-more');
    expect(plan('JUNIPER_JUNOS', 'PING', { target: '2001:db8::1' }).sections[0]!.command).toBe('ping inet6 2001:db8::1 count 3 | no-more');
    expect(plan('JUNIPER_JUNOS', 'TRACEROUTE', { target: '8.8.8.8' }).sections[0]!.command).toBe('traceroute 8.8.8.8 | no-more');
    expect(policyError(() => plan('JUNIPER_JUNOS', 'TRACEROUTE', { target: '8.8.8.8', maxHops: 10 })).code).toBe('PARAM_NOT_ALLOWED');
  });

  it('MX204 JUNOS 23.4R2-S7.4 (2026-12-22): MAC_TABLE e VLAN sao 422 de plataforma', () => {
    for (const operation of ['MAC_TABLE', 'VLAN'] as const) {
      expect(policyError(() => buildSshReadonlyPlan('JUNIPER_JUNOS', operation, undefined, 'JUNIPER_MX_JUNOS')).code).toBe(
        'OPERATION_NOT_SUPPORTED_FOR_PLATFORM',
      );
    }
    // A restricao do MX NAO se generaliza para switches Junos (EX/QFX): sem homologacao real, o template generico
    // permanece (nao foi homologado no MX nem bloqueado nos switches por esta rodada).
    expect(buildSshReadonlyPlan('JUNIPER_JUNOS', 'MAC_TABLE', undefined, 'JUNIPER_JUNOS').sections[0]!.command).toBe(
      'show ethernet-switching table | no-more',
    );
    expect(buildSshReadonlyPlan('JUNIPER_JUNOS', 'VLAN', undefined, 'JUNIPER_JUNOS').sections[0]!.command).toBe('show vlans | no-more');
  });

  it('MX204: ping/traceroute com source e routing-instance (sintaxe homologada em campo)', () => {
    expect(plan('JUNIPER_JUNOS', 'PING', { target: '10.200.200.230', count: 3, source: '10.200.200.229' }).sections[0]!.command).toBe(
      'ping 10.200.200.230 count 3 source 10.200.200.229 | no-more',
    );
    expect(plan('JUNIPER_JUNOS', 'PING', { target: '10.200.200.230', source: '10.200.200.229', routingInstance: 'mgmt_junos' }).sections[0]!.command).toBe(
      'ping 10.200.200.230 count 3 source 10.200.200.229 routing-instance mgmt_junos | no-more',
    );
    expect(plan('JUNIPER_JUNOS', 'PING', { target: '2001:db8::1', source: '2001:db8::2' }).sections[0]!.command).toBe(
      'ping inet6 2001:db8::1 count 3 source 2001:db8::2 | no-more',
    );
    expect(plan('JUNIPER_JUNOS', 'TRACEROUTE', { target: '10.200.200.230', source: '10.200.200.229' }).sections[0]!.command).toBe(
      'traceroute 10.200.200.230 source 10.200.200.229 | no-more',
    );
    expect(plan('JUNIPER_JUNOS', 'TRACEROUTE', { target: '10.200.200.230', source: '10.200.200.229', routingInstance: 'mgmt_junos' }).sections[0]!.command).toBe(
      'traceroute 10.200.200.230 source 10.200.200.229 routing-instance mgmt_junos | no-more',
    );
    for (const section of [
      ...plan('JUNIPER_JUNOS', 'PING', { target: '10.200.200.230', source: '10.200.200.229', routingInstance: 'mgmt_junos' }).sections,
      ...plan('JUNIPER_JUNOS', 'TRACEROUTE', { target: '10.200.200.230', source: '10.200.200.229' }).sections,
    ]) {
      expect(() => assertReadonlySshCommand('JUNIPER_JUNOS', section.command)).not.toThrow();
    }
  });
});

describe('templates MikroTik RouterOS (canal exec, somente print/ping/traceroute)', () => {
  it('mapeia as operacoes suportadas', () => {
    expect(plan('MIKROTIK_ROUTEROS', 'VERSION').sections.map((s) => s.command)).toEqual([
      '/system identity print',
      '/system resource print',
    ]);
    expect(plan('MIKROTIK_ROUTEROS', 'SYSTEM_RESOURCES').sections.map((s) => s.command)).toEqual([
      '/system resource print',
      '/system health print',
    ]);
    expect(plan('MIKROTIK_ROUTEROS', 'INTERFACES_STATUS').sections[0]!.command).toBe('/interface print');
    expect(plan('MIKROTIK_ROUTEROS', 'INTERFACE_DETAIL', { interfaceName: 'ether1' }).sections[0]!.command).toBe(
      '/interface print detail where name=ether1',
    );
    expect(plan('MIKROTIK_ROUTEROS', 'BGP_PEERS').sections[0]!.command).toBe('/routing bgp peer print');
    expect(plan('MIKROTIK_ROUTEROS', 'MPLS_LDP').sections[0]!.command).toBe('/mpls ldp neighbor print');
    expect(plan('MIKROTIK_ROUTEROS', 'ROUTING_TABLE').sections[0]!.command).toBe('/ip route print');
    expect(plan('MIKROTIK_ROUTEROS', 'ROUTING_TABLE', { prefix: '10.0.0.0/24' }).sections[0]!.command).toBe(
      '/ip route print where dst-address=10.0.0.0/24',
    );
    expect(plan('MIKROTIK_ROUTEROS', 'ARP_TABLE').sections[0]!.command).toBe('/ip arp print');
    expect(plan('MIKROTIK_ROUTEROS', 'MAC_TABLE').sections[0]!.command).toBe('/interface bridge host print');
    expect(plan('MIKROTIK_ROUTEROS', 'LLDP_NEIGHBORS').sections[0]!.command).toBe('/ip neighbor print');
    expect(plan('MIKROTIK_ROUTEROS', 'LOGS').sections[0]!.command).toBe('/log print');
    expect(plan('MIKROTIK_ROUTEROS', 'VLAN').sections[0]!.command).toBe('/interface vlan print');
    expect(plan('MIKROTIK_ROUTEROS', 'PING', { target: '8.8.8.8', count: 2 }).sections[0]!.command).toBe('ping 8.8.8.8 count=2');
    expect(plan('MIKROTIK_ROUTEROS', 'TRACEROUTE', { target: '8.8.8.8', maxHops: 10 }).sections[0]!.command).toBe(
      '/tool traceroute 8.8.8.8 max-hops=10 count=1',
    );
  });

  it('operacoes sem equivalente RouterOS sao recusadas explicitamente', () => {
    expect(policyError(() => plan('MIKROTIK_ROUTEROS', 'ALARMS')).code).toBe('OPERATION_NOT_SUPPORTED_FOR_VENDOR');
    expect(policyError(() => plan('MIKROTIK_ROUTEROS', 'OPTICAL_TRANSCEIVERS')).code).toBe('OPERATION_NOT_SUPPORTED_FOR_VENDOR');
    expect(policyError(() => plan('MIKROTIK_ROUTEROS', 'MPLS_LSP')).code).toBe('OPERATION_NOT_SUPPORTED_FOR_VENDOR');
  });
});

describe('validacao de parametros — nada do chamador entra no comando sem validacao', () => {
  it('exige parametros obrigatorios', () => {
    expect(policyError(() => plan('HUAWEI_VRP', 'INTERFACE_DETAIL')).code).toBe('PARAM_REQUIRED');
    expect(policyError(() => plan('HUAWEI_VRP', 'PING')).code).toBe('PARAM_REQUIRED');
    expect(policyError(() => plan('MIKROTIK_ROUTEROS', 'TRACEROUTE', {})).code).toBe('PARAM_REQUIRED');
  });

  it('recusa parametros nao permitidos ou desconhecidos', () => {
    expect(policyError(() => plan('HUAWEI_VRP', 'VERSION', { interfaceName: 'Eth-Trunk23' })).code).toBe('PARAM_NOT_ALLOWED');
    expect(policyError(() => plan('HUAWEI_VRP', 'VERSION', { foo: 'bar' })).code).toBe('PARAM_NOT_ALLOWED');
    expect(policyError(() => plan('HUAWEI_VRP', 'PING', { target: '8.8.8.8', maxHops: 3 })).code).toBe('PARAM_NOT_ALLOWED');
    expect(policyError(() => plan('HUAWEI_VRP', 'LOGS', { lines: 10, target: '8.8.8.8' })).code).toBe('PARAM_NOT_ALLOWED');
  });

  it.each([
    'Eth-Trunk 23',
    'eth1; reboot',
    'ether1\n/system reboot',
    '"ether1"',
    "'ether1'",
    'ether1|cat',
    'ether1$(id)',
    '-ether1',
    'x'.repeat(65),
  ])('recusa interfaceName inseguro: %j', (interfaceName) => {
    expect(policyError(() => plan('HUAWEI_VRP', 'INTERFACE_DETAIL', { interfaceName })).code).toBe('PARAM_INVALID');
  });

  it.each([
    '8.8.8.8; reboot',
    '8.8.8.8 -c 100',
    '-target',
    '2001:db8::zz',
    'a b',
    '8.8.8.8|cat',
    '8.8.8.8&&reboot',
    '$(reboot)',
    'x'.repeat(254),
  ])('recusa target inseguro: %j', (target) => {
    expect(policyError(() => plan('HUAWEI_VRP', 'PING', { target })).code).toBe('PARAM_INVALID');
    expect(policyError(() => plan('MIKROTIK_ROUTEROS', 'TRACEROUTE', { target })).code).toBe('PARAM_INVALID');
  });

  it('aceita alvos legitimos (IPv4, IPv6, hostname)', () => {
    for (const target of ['8.8.8.8', '2001:db8::1', 'router.example.com', 'dns-1.example.net']) {
      expect(plan('HUAWEI_VRP', 'PING', { target }).sections[0]!.command).toContain(target);
    }
  });

  it.each(['10.0.0.0/33', '10.0.0.0/24;', '10.0.0.0/24 x', '300.1.1.1', '2001:db8::/129', 'abc', '10.0.0.0/'])(
    'recusa prefixo invalido: %j',
    (prefix) => {
      expect(policyError(() => plan('HUAWEI_VRP', 'ROUTING_TABLE', { prefix })).code).toBe('PARAM_INVALID');
    },
  );

  it('valida limites numericos', () => {
    expect(policyError(() => plan('HUAWEI_VRP', 'PING', { target: '8.8.8.8', count: 0 })).code).toBe('PARAM_INVALID');
    expect(policyError(() => plan('HUAWEI_VRP', 'PING', { target: '8.8.8.8', count: 6 })).code).toBe('PARAM_INVALID');
    expect(policyError(() => plan('HUAWEI_VRP', 'PING', { target: '8.8.8.8', count: 1.5 })).code).toBe('PARAM_INVALID');
    expect(policyError(() => plan('HUAWEI_VRP', 'LOGS', { lines: 0 })).code).toBe('PARAM_INVALID');
    expect(policyError(() => plan('HUAWEI_VRP', 'LOGS', { lines: 201 })).code).toBe('PARAM_INVALID');
    expect(policyError(() => plan('HUAWEI_VRP', 'TRACEROUTE', { target: '8.8.8.8', maxHops: 0 })).code).toBe('PARAM_INVALID');
    expect(policyError(() => plan('HUAWEI_VRP', 'TRACEROUTE', { target: '8.8.8.8', maxHops: 31 })).code).toBe('PARAM_INVALID');
  });

  it('source/routingInstance: allowlist por operacao e fabricante, IP literal e nome simples', () => {
    // Somente PING/TRACEROUTE aceitam source/routingInstance.
    expect(policyError(() => plan('JUNIPER_JUNOS', 'VERSION', { source: '10.0.0.1' })).code).toBe('PARAM_NOT_ALLOWED');
    expect(policyError(() => plan('JUNIPER_JUNOS', 'BGP_PEERS', { routingInstance: 'master' })).code).toBe('PARAM_NOT_ALLOWED');
    // routingInstance e exclusivo do Junos; source nao vale no RouterOS; IPv6 source nao e homologado no Huawei.
    expect(policyError(() => plan('HUAWEI_VRP', 'PING', { target: '8.8.8.8', routingInstance: 'master' })).code).toBe('PARAM_NOT_ALLOWED');
    expect(policyError(() => plan('MIKROTIK_ROUTEROS', 'PING', { target: '8.8.8.8', source: '10.0.0.1' })).code).toBe('PARAM_NOT_ALLOWED');
    expect(policyError(() => plan('HUAWEI_VRP', 'PING', { target: '2001:db8::1', source: '2001:db8::2' })).code).toBe('PARAM_NOT_ALLOWED');
    // IP literal (hostname nao entra como source) e diferente do target.
    for (const source of ['router.example.com', '10.0.0.0/24', '10.0.0.1; reboot', '10.0.0.1 -c 9', '']) {
      expect(policyError(() => plan('JUNIPER_JUNOS', 'PING', { target: '10.200.200.230', source })).code).toBe('PARAM_INVALID');
    }
    expect(policyError(() => plan('JUNIPER_JUNOS', 'PING', { target: '10.200.200.230', source: '10.200.200.230' })).code).toBe('PARAM_INVALID');
    // `master` e a tabela PADRAO do Junos: aceito como identidade e OMITIDO do comando (o equipamento o rejeita).
    expect(plan('JUNIPER_JUNOS', 'PING', { target: '10.200.200.230', routingInstance: 'master' }).sections[0]!.command).toBe(
      'ping 10.200.200.230 count 3 | no-more',
    );
    expect(
      plan('JUNIPER_JUNOS', 'TRACEROUTE', { target: '10.200.200.230', source: '10.200.200.229', routingInstance: 'master' }).sections[0]!.command,
    ).toBe('traceroute 10.200.200.230 source 10.200.200.229 | no-more');
    // routingInstance: nome simples, sem espacos/metacaracteres/verbos.
    for (const routingInstance of ['master; reboot', 'a b', '$(id)', 'configure', 'reset', '-master', '']) {
      if (routingInstance === '') {
        expect(policyError(() => plan('JUNIPER_JUNOS', 'PING', { target: '10.200.200.230', routingInstance })).code).toBe('PARAM_INVALID');
        continue;
      }
      expect(policyError(() => plan('JUNIPER_JUNOS', 'PING', { target: '10.200.200.230', routingInstance })).code).toBe('PARAM_INVALID');
    }
  });

  it('Huawei: source IPv4 gera ping/tracert -a (sintaxe homologada em VSI diagnostics)', () => {
    expect(plan('HUAWEI_VRP', 'PING', { target: '10.100.101.255', count: 3, source: '10.100.101.0' }).sections[0]!.command).toBe(
      'ping -a 10.100.101.0 -c 3 10.100.101.255',
    );
    expect(plan('HUAWEI_VRP', 'TRACEROUTE', { target: '10.100.101.255', maxHops: 8, source: '10.100.101.0' }).sections[0]!.command).toBe(
      'tracert -a 10.100.101.0 -m 8 10.100.101.255',
    );
    expect(plan('HUAWEI_VRP', 'PING', { target: '8.8.8.8', source: '10.100.101.0' }).sections[0]!.command).toBe('ping -a 10.100.101.0 -c 3 8.8.8.8');
  });
});

describe('assertReadonlySshCommand — deny de escrita, metacaracteres e allowlist positiva', () => {
  const huaweiRejects = [
    'system-view',
    'display version; system-view',
    'display version\nsystem-view',
    'display version; reboot',
    'display version && reboot',
    'display version | include x',
    'display version $(reboot)',
    'display version `reboot`',
    'display version > /tmp/x',
    'display interface Eth-Trunk23; reset counters interface',
    'display current-configuration',
    'display interface Eth-Trunk23 extra',
    'ping -c 3 8.8.8.8; reboot',
    'tracert -m 15 8.8.8.8; system-view',
    'display mpls lsp; reset mpls lsp',
    'display mpls ldp peer extra',
    'display arp',
    'display ip routing-table 10.0.0.0/24',
    'display ipv6 routing-table 2001:db8::/32',
    'display arp all; reboot',
    'save',
    'reboot',
    'undo snmp-agent',
    '',
    'x'.repeat(600),
  ];
  it.each(huaweiRejects)('Huawei recusa: %j', (command) => {
    expect(policyError(() => assertReadonlySshCommand('HUAWEI_VRP', command)).code).toBe('COMMAND_NOT_ALLOWED');
  });

  const juniperRejects = [
    'configure',
    'show version',
    'show version | save /tmp/x',
    'show version | match no',
    'show version | no-more extra',
    'show version; clear bgp neighbor all',
    'show configuration',
    'show version; configure',
    'clear system alarms',
    'request system reboot',
    'set system host-name x',
    'show log messages | last 5000 | no-more',
    'show version | no-more\nconfigure',
    'show ldp neighbor | match no',
    'show route table inet.3; restart routing',
    'show route table inet.4 | no-more',
    'show mpls lsp | save /tmp/x | no-more',
  ];
  it.each(juniperRejects)('Junos recusa: %j', (command) => {
    expect(policyError(() => assertReadonlySshCommand('JUNIPER_JUNOS', command)).code).toBe('COMMAND_NOT_ALLOWED');
  });

  const mikrotikRejects = [
    '/system reboot',
    '/system reset-configuration',
    '/system identity set name=x',
    '/user print',
    '/ip route print; /system reset',
    '/interface print detail where name=ether1; /system reboot',
    '/log print where message~password',
    'ping 8.8.8.8 count=3; reboot',
    '/tool traceroute 8.8.8.8 max-hops=10 count=1; /system reboot',
    '/system identity print extra',
    '/interface set ether1 disabled=yes',
    '/ip address add address=1.2.3.4/32 interface=ether1',
    '/mpls ldp neighbor print; /system reboot',
    '/mpls ldp neighbor print detail',
    '/mpls ldp interface set disabled=yes',
  ];
  it.each(mikrotikRejects)('RouterOS recusa: %j', (command) => {
    expect(policyError(() => assertReadonlySshCommand('MIKROTIK_ROUTEROS', command)).code).toBe('COMMAND_NOT_ALLOWED');
  });

  it('recusa comando de um fabricante no guard de outro (nunca envia CLI errada ao equipamento)', () => {
    expect(policyError(() => assertReadonlySshCommand('MIKROTIK_ROUTEROS', 'display version')).code).toBe('COMMAND_NOT_ALLOWED');
    expect(policyError(() => assertReadonlySshCommand('HUAWEI_VRP', 'show version | no-more')).code).toBe('COMMAND_NOT_ALLOWED');
    expect(policyError(() => assertReadonlySshCommand('HUAWEI_VRP', '/system identity print')).code).toBe('COMMAND_NOT_ALLOWED');
    expect(policyError(() => assertReadonlySshCommand('JUNIPER_JUNOS', '/system resource print')).code).toBe('COMMAND_NOT_ALLOWED');
    expect(policyError(() => assertReadonlySshCommand('JUNIPER_JUNOS', 'display version')).code).toBe('COMMAND_NOT_ALLOWED');
    expect(policyError(() => assertReadonlySshCommand('MIKROTIK_ROUTEROS', 'show version | no-more')).code).toBe('COMMAND_NOT_ALLOWED');
    expect(policyError(() => assertReadonlySshCommand('HUAWEI_VRP', 'show ldp neighbor | no-more')).code).toBe('COMMAND_NOT_ALLOWED');
    expect(policyError(() => assertReadonlySshCommand('MIKROTIK_ROUTEROS', 'display mpls lsp')).code).toBe('COMMAND_NOT_ALLOWED');
  });

  it('aceita os comandos especiais legitimos do catalogo', () => {
    expect(() => assertReadonlySshCommand('JUNIPER_JUNOS', 'show log messages | last 50 | no-more')).not.toThrow();
    expect(() => assertReadonlySshCommand('JUNIPER_JUNOS', 'ping inet6 2001:db8::1 count 3 | no-more')).not.toThrow();
    expect(() => assertReadonlySshCommand('HUAWEI_VRP', 'display transceiver diagnosis interface 100GE0/0/2')).not.toThrow();
    expect(() => assertReadonlySshCommand('MIKROTIK_ROUTEROS', '/ip route print where dst-address=10.0.0.0/24')).not.toThrow();
    expect(() => assertReadonlySshCommand('MIKROTIK_ROUTEROS', 'ping 2001:db8::1 count=5')).not.toThrow();
    expect(() => assertReadonlySshCommand('HUAWEI_VRP', 'tracert ipv6 -m 15 2001:db8::1')).not.toThrow();
    expect(() => assertReadonlySshCommand('HUAWEI_VRP', 'display mpls ldp peer')).not.toThrow();
    expect(() => assertReadonlySshCommand('HUAWEI_VRP', 'display arp all')).not.toThrow();
    expect(() => assertReadonlySshCommand('HUAWEI_VRP', 'display ip routing-table 10.100.101.0 24')).not.toThrow();
    expect(() => assertReadonlySshCommand('HUAWEI_VRP', 'display ipv6 routing-table 2001:db8:: 32')).not.toThrow();
    expect(() => assertReadonlySshCommand('JUNIPER_JUNOS', 'show route table inet.3 | no-more')).not.toThrow();
    expect(() => assertReadonlySshCommand('MIKROTIK_ROUTEROS', '/mpls ldp neighbor print')).not.toThrow();
  });
});

describe('resolveSshReadonlyPlatform — familia/firmware por modelo (fail-closed)', () => {
  it.each([
    [{ vendor: 'Huawei', model: 'S6750', deviceType: 'switch' }, 'HUAWEI_S6750_V600'],
    [{ vendor: 'Huawei', model: 'S6750-H', deviceType: 'switch' }, 'HUAWEI_S6750_V600'],
    [{ vendor: 'Huawei', model: 'NE8000 F1A', deviceType: 'router' }, 'HUAWEI_NE8000_V800'],
    [{ vendor: 'Huawei', model: 'NE8000 F1A-8H20Q', deviceType: 'router' }, 'HUAWEI_NE8000_V800'],
    [{ vendor: 'Huawei', model: 'NE40', deviceType: 'router' }, 'HUAWEI_NE40_V800'],
    [{ vendor: 'Huawei', model: 'NE40E-M2K-B', deviceType: 'router' }, 'HUAWEI_NE40_V800'],
    [{ vendor: 'Huawei', model: 'NE8', deviceType: 'router' }, 'HUAWEI_GENERIC'],
    [{ vendor: 'Huawei', model: 'S6730', deviceType: 'switch' }, 'HUAWEI_S_V200'],
    [{ vendor: 'Huawei', model: 'S6730-H24X6C', deviceType: 'switch' }, 'HUAWEI_S_V200'],
    [{ vendor: 'Huawei', model: 'S6720S-26Q-EI-24S-AC', deviceType: 'switch' }, 'HUAWEI_S_V200'],
    [{ vendor: 'Huawei', model: 'S5732', deviceType: 'switch' }, 'HUAWEI_S_V200'],
    [{ vendor: 'Huawei', model: 'S5732-H24S6Q', deviceType: 'switch' }, 'HUAWEI_S_V200'],
    [{ vendor: 'Huawei', model: '', deviceType: 'switch' }, 'HUAWEI_GENERIC'],
    [{ vendor: 'Huawei', model: 'CE6865', deviceType: 'switch' }, 'HUAWEI_GENERIC'],
    [{ vendor: 'Juniper', model: 'MX204', deviceType: 'router' }, 'JUNIPER_MX_JUNOS'],
    [{ vendor: 'Juniper', model: 'MX240', deviceType: 'router' }, 'JUNIPER_MX_JUNOS'],
    // EX/QFX (switch Junos) NAO herdam a restricao 422 do MX sem homologacao real.
    [{ vendor: 'Juniper', model: 'EX4300', deviceType: 'switch' }, 'JUNIPER_JUNOS'],
    [{ vendor: 'Juniper', model: 'QFX5120', deviceType: 'switch' }, 'JUNIPER_JUNOS'],
    [{ vendor: 'Mikrotik', model: 'CCR 1036', deviceType: 'router' }, 'MIKROTIK_ROUTEROS'],
    [{ vendor: 'Huawei Integrated Access Software', model: 'MA5800', deviceType: 'olt' }, null],
    [{ vendor: null, model: null, deviceType: null }, null],
  ] as Array<[{ vendor?: string | null; model?: string | null; deviceType?: string | null }, SshReadonlyPlatform | null]>)(
    '%j -> %s',
    (device, expected) => {
      expect(resolveSshReadonlyPlatform(device)).toBe(expected);
    },
  );
});

describe('buildSshReadonlyPlan — capacidades por plataforma (homologacao real IMPLANTAR 2026-12-21)', () => {
  it('S6750 V600: ARP_TABLE e OPTICAL_TRANSCEIVERS -> OPERATION_NOT_SUPPORTED_FOR_PLATFORM', () => {
    for (const operation of ['ARP_TABLE', 'OPTICAL_TRANSCEIVERS'] as const) {
      const error = policyError(() => buildSshReadonlyPlan('HUAWEI_VRP', operation, undefined, 'HUAWEI_S6750_V600'));
      expect(error.code).toBe('OPERATION_NOT_SUPPORTED_FOR_PLATFORM');
    }
    // Operacoes homologadas no V600 continuam disponiveis.
    expect(buildSshReadonlyPlan('HUAWEI_VRP', 'VERSION', undefined, 'HUAWEI_S6750_V600').sections).toHaveLength(1);
    expect(buildSshReadonlyPlan('HUAWEI_VRP', 'LLDP_NEIGHBORS', undefined, 'HUAWEI_S6750_V600').sections[0]!.command).toBe('display lldp neighbor brief');
    expect(buildSshReadonlyPlan('HUAWEI_VRP', 'BGP_PEERS', undefined, 'HUAWEI_S6750_V600').sections).toHaveLength(1);
    expect(buildSshReadonlyPlan('HUAWEI_VRP', 'MPLS_LDP', undefined, 'HUAWEI_S6750_V600').sections).toHaveLength(2);
  });

  it('S6750 V600: SYSTEM_RESOURCES so executa cpu (memoria nao reconhecida no V600)', () => {
    const sections = buildSshReadonlyPlan('HUAWEI_VRP', 'SYSTEM_RESOURCES', undefined, 'HUAWEI_S6750_V600').sections;
    expect(sections).toEqual([{ name: 'cpu', command: 'display cpu-usage' }]);
  });

  it('NE8000 V800: OPTICAL_TRANSCEIVERS -> OPERATION_NOT_SUPPORTED_FOR_PLATFORM; ARP_TABLE usa display arp all', () => {
    const error = policyError(() => buildSshReadonlyPlan('HUAWEI_VRP', 'OPTICAL_TRANSCEIVERS', undefined, 'HUAWEI_NE8000_V800'));
    expect(error.code).toBe('OPERATION_NOT_SUPPORTED_FOR_PLATFORM');
    const arp = buildSshReadonlyPlan('HUAWEI_VRP', 'ARP_TABLE', undefined, 'HUAWEI_NE8000_V800').sections;
    expect(arp).toEqual([{ name: 'arp', command: 'display arp all' }]);
    const resources = buildSshReadonlyPlan('HUAWEI_VRP', 'SYSTEM_RESOURCES', undefined, 'HUAWEI_NE8000_V800').sections;
    expect(resources.map((s) => s.name)).toEqual(['cpu', 'memory']);
  });

  it('NE40E V800 (VNT 2026-12-22): OPTICAL_TRANSCEIVERS -> OPERATION_NOT_SUPPORTED_FOR_PLATFORM; comandos classicos V800', () => {
    const error = policyError(() => buildSshReadonlyPlan('HUAWEI_VRP', 'OPTICAL_TRANSCEIVERS', undefined, 'HUAWEI_NE40_V800'));
    expect(error.code).toBe('OPERATION_NOT_SUPPORTED_FOR_PLATFORM');
    expect(policyError(() => buildSshReadonlyPlan('HUAWEI_VRP', 'OPTICAL_TRANSCEIVERS', { interfaceName: '100GE0/3/0' }, 'HUAWEI_NE40_V800')).code).toBe(
      'OPERATION_NOT_SUPPORTED_FOR_PLATFORM',
    );
    expect(buildSshReadonlyPlan('HUAWEI_VRP', 'ARP_TABLE', undefined, 'HUAWEI_NE40_V800').sections).toEqual([{ name: 'arp', command: 'display arp all' }]);
    expect(buildSshReadonlyPlan('HUAWEI_VRP', 'SYSTEM_RESOURCES', undefined, 'HUAWEI_NE40_V800').sections.map((s) => s.name)).toEqual(['cpu', 'memory']);
    expect(buildSshReadonlyPlan('HUAWEI_VRP', 'ROUTING_TABLE', { prefix: '10.0.0.0/24' }, 'HUAWEI_NE40_V800').sections[0]!.command).toBe(
      'display ip routing-table 10.0.0.0 24',
    );
    expect(buildSshReadonlyPlan('HUAWEI_VRP', 'INTERFACES_STATUS', undefined, 'HUAWEI_NE40_V800').sections[0]!.command).toBe('display interface brief');
  });

  it('S6730/S6720 V200: mantem o catalogo classico completo (17 operacoes, com parametros obrigatorios)', () => {
    const platform: SshReadonlyPlatform = 'HUAWEI_S_V200';
    expect(buildSshReadonlyPlan('HUAWEI_VRP', 'ARP_TABLE', undefined, platform).sections).toEqual([{ name: 'arp', command: 'display arp all' }]);
    expect(buildSshReadonlyPlan('HUAWEI_VRP', 'OPTICAL_TRANSCEIVERS', undefined, platform).sections[0]!.command).toBe('display transceiver verbose');
    expect(
      buildSshReadonlyPlan('HUAWEI_VRP', 'OPTICAL_TRANSCEIVERS', { interfaceName: '100GE0/0/2' }, platform).sections[0]!.command,
    ).toBe('display transceiver diagnosis interface 100GE0/0/2');
    expect(buildSshReadonlyPlan('HUAWEI_VRP', 'SYSTEM_RESOURCES', undefined, platform).sections.map((s) => s.name)).toEqual(['cpu', 'memory']);
  });

  it('plataforma padrao por fabricante preserva o template historico (HUAWEI_GENERIC)', () => {
    const explicit = buildSshReadonlyPlan('HUAWEI_VRP', 'ARP_TABLE', undefined, 'HUAWEI_GENERIC');
    const implicit = buildSshReadonlyPlan('HUAWEI_VRP', 'ARP_TABLE');
    expect(implicit.sections).toEqual(explicit.sections);
    expect(buildSshReadonlyPlan('JUNIPER_JUNOS', 'ARP_TABLE').sections[0]!.command).toBe('show arp | no-more');
    expect(buildSshReadonlyPlan('MIKROTIK_ROUTEROS', 'MPLS_LDP').sections[0]!.command).toBe('/mpls ldp neighbor print');
  });
});
