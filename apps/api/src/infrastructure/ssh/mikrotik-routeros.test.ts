import { describe, expect, it } from 'vitest';
import { isMikroTikVendor, supportsSshInterfaceDiscovery } from './ssh-driver-select';
import { MIKROTIK_IDENTITY_COMMAND, parseRouterOsIdentity } from './mikrotik-routeros';

describe('MikroTik RouterOS — deteccao e identidade', () => {
  it('reconhece MikroTik/RouterOS sem confundir Huawei, Juniper ou desconhecido', () => {
    for (const vendor of ['Mikrotik', 'MikroTik', 'RouterOS', 'routerboard', ' Mikrotik ']) {
      expect(isMikroTikVendor(vendor)).toBe(true);
      expect(supportsSshInterfaceDiscovery(vendor)).toBe(false);
    }
    for (const vendor of ['Huawei', 'Juniper', 'Cisco', 'Generic', '', null, undefined]) {
      expect(isMikroTikVendor(vendor)).toBe(false);
      expect(supportsSshInterfaceDiscovery(vendor)).toBe(true);
    }
  });

  it('extrai a identidade do RouterOS 6.46.1 (CCR 1036)', () => {
    expect(parseRouterOsIdentity('  name: DMZ SERVIDORES E TELEFONIA\r\n\r\n')).toEqual({
      name: 'DMZ SERVIDORES E TELEFONIA',
    });
  });

  it('aceita espacos, remove caracteres de controle e limita o tamanho', () => {
    expect(parseRouterOsIdentity('name:   Edge SP   \n')).toEqual({ name: 'Edge SP' });
    expect(parseRouterOsIdentity(`name: ${'x'.repeat(200)}`)).toEqual({ name: 'x'.repeat(64) });
    expect(parseRouterOsIdentity('name: a\u001b[2Jb')).toEqual({ name: 'a[2Jb' });
  });

  it('retorna null quando a saida nao contem identidade valida', () => {
    expect(parseRouterOsIdentity('')).toBeNull();
    expect(parseRouterOsIdentity('bad command name print (line 1 column 12)')).toBeNull();
    expect(parseRouterOsIdentity('  name:   \r\n')).toBeNull();
  });

  it('usa comando de identidade estritamente somente leitura', () => {
    expect(MIKROTIK_IDENTITY_COMMAND).toBe('system identity print');
  });
});
