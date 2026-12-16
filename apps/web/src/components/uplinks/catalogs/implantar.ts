import type { UplinksBgpProfile, UplinksGroupSpec, UplinksLinkSpec } from '../uplinks-model';

const S6750 = 'BHE-VTA-S6750-MPLS-01';
const SPO6750 = 'SPO-EQUINIX-6750-MPLS-01';
const F1A = 'BHE-VTA-F1A-BGP-01';
const NE8 = 'NE8-IXBR';
const MX204 = 'VTA-MX204-BGP-01';

const link = (
  id: string,
  host: string,
  iface: string,
  label: string,
  options: Partial<UplinksLinkSpec> = {},
): UplinksLinkSpec => ({ id, host, interface: iface, label, ...options });

const optical = (host: string, names: string[]) => names.map((name) => ({ host, interface: name }));

const groups: UplinksGroupSpec[] = [
  {
    id: 'transit-tuddo',
    title: 'TUDDO',
    subtitle: 'Trânsito IP · AS268696',
    kind: 'TRANSIT',
    order: 10,
    featured: true,
    match: { asns: ['268696'] },
    aggregate: true,
    note: 'Três LAGs distintos no inventário (inclui o LAG nomeado "TUDDO TESTE" no S6750). Nenhum membro físico é somado ao LAG.',
    links: [
      link('tuddo-s6750-23', S6750, 'Eth-Trunk23', 'TUDDO · S6750 Eth-Trunk23 (100G)', { role: 'PRIMARY' }),
      link('tuddo-s6750-24', S6750, 'Eth-Trunk24', 'TUDDO TESTE · S6750 Eth-Trunk24 (100G)', { role: 'TEST' }),
      link('tuddo-spo-2', SPO6750, 'Eth-Trunk2', 'TUDDO · SPO Equinix Eth-Trunk2 (100G)', {
        role: 'PRIMARY',
        opticalMembers: optical(SPO6750, ['100GE1/0/4']),
      }),
    ],
  },
  {
    id: 'transit-computize',
    title: 'COMPUTIZE / CPTZ',
    subtitle: 'Trânsito IP · AS270735',
    kind: 'TRANSIT',
    order: 20,
    featured: true,
    match: { asns: ['270735'] },
    note: 'Sessões full-table IPv4 observadas no MX204; sessão de mitigação na F1A. Correlação de interface do trânsito no MX204 está ausente no NetVision.',
    links: [
      link('computize-spo-1', SPO6750, '100GE1/0/1', 'COMPUTIZE · SPO 100GE1/0/1 (L2 LIVENET, DOWN)', {
        role: 'L2',
        utilization: false,
        note: 'Enlace reportado DOWN no inventário; sessões full-table estão no MX204 sem interface correlacionada.',
      }),
    ],
  },
  {
    id: 'transit-cirion',
    title: 'CIRION / LEVEL3',
    subtitle: 'Trânsito IP · AS3356',
    kind: 'TRANSIT',
    order: 30,
    featured: true,
    match: { asns: ['3356'] },
    note: 'LAG CIRION no S6750; sessões IPv4/IPv6 na F1A e full-table no MX204 (correlacionadas por endpoint, sem dupla contagem de prefixos).',
    links: [
      link('cirion-s6750-11', S6750, 'Eth-Trunk11', 'CIRION · S6750 Eth-Trunk11 (200G)', {
        role: 'PRIMARY',
        opticalMembers: optical(S6750, ['100GE1/0/19', '100GE1/0/20']),
      }),
    ],
  },
  {
    id: 'transit-seaborn',
    title: 'SEABORN',
    subtitle: 'Trânsito IP · AS13786',
    kind: 'TRANSIT',
    order: 40,
    featured: true,
    match: { asns: ['13786'] },
    aggregate: true,
    note: 'Todos os enlaces e sessões SEABORN: F1A Eth-Trunk1.2593 (IP-SEABORN) e Eth-Trunk1.2596 (SEABORN-BH), IPv4 e IPv6, com redundância; MX204 correlacionado por endpoint. Tráfego físico somado apenas nos LAGs SPO Equinix Eth-Trunk11 (100G) e S6750 Eth-Trunk37 (200G).',
    links: [
      link('seaborn-s6750-37', S6750, 'Eth-Trunk37', 'SEABORN-BH · S6750 Eth-Trunk37 (200G)', {
        role: 'PRIMARY',
        opticalMembers: optical(S6750, ['100GE1/0/25', '100GE1/0/26']),
      }),
      link('seaborn-spo-11', SPO6750, 'Eth-Trunk11', 'SEABORN · SPO Equinix Eth-Trunk11 (100G)', {
        role: 'PRIMARY',
        opticalMembers: optical(SPO6750, ['100GE1/0/5']),
      }),
    ],
  },
  {
    id: 'transit-titam',
    title: 'TITAM NET (a validar)',
    subtitle: 'Trânsito IP · AS271338',
    kind: 'TRANSIT',
    order: 50,
    match: { asns: ['271338'] },
    note: 'Sessão full-table IPv4 (218.567 prefixos) observada apenas no MX204 em 10.200.201.138, sem interface/descrição. A F1A possui sessão PLAY CONNECT (AS271338) sem amostra recente. Validar se é trânsito ou peering antes de tratar como capacidade contratada.',
  },
  {
    id: 'transit-eletronet',
    title: 'ELETRONET',
    subtitle: 'Enlace físico sem sessão BGP localizada',
    kind: 'TRANSIT',
    order: 60,
    aggregate: true,
    sessionsUnavailableReason:
      'Nenhuma sessão BGP localizada nos 313 peers do inventário para a ELETRONET; somente os enlaces físicos são coletados.',
    note: 'Enlaces LACP ativos no S6750 e no SPO Equinix; a ausência de BGP é exibida explicitamente, sem inventar sessões.',
    links: [
      link('eletronet-s6750-12', S6750, 'Eth-Trunk12', 'ELETRONET · S6750 Eth-Trunk12 (200G)', {
        role: 'PRIMARY',
        opticalMembers: optical(S6750, ['100GE1/0/12', '100GE1/0/14']),
      }),
      link('eletronet-spo-1', SPO6750, 'Eth-Trunk1', 'ELETRONET · SPO Equinix Eth-Trunk1 (200G)', {
        role: 'PRIMARY',
        opticalMembers: optical(SPO6750, ['100GE1/0/2', '100GE1/0/6']),
      }),
    ],
  },
  {
    id: 'ix-sp',
    title: 'IX.SP — Vogel',
    subtitle: 'IX · São Paulo (Vogel)',
    kind: 'IX',
    locality: 'São Paulo',
    order: 100,
    match: {
      aliases: ['IX-SP-VOGEL-V4', 'IX-SP-V6'],
      peerAddresses: ['200.219.139.253', '200.219.139.254'],
    },
    note: 'Route servers (AS26162) e peerings bilaterais IPv4/IPv6. Tráfego canônico pelo LAG IX.SP do SPO Equinix; subinterfaces do NE8 não são somadas.',
    links: [
      link('ixsp-spo-10', SPO6750, 'Eth-Trunk10', 'IX.SP · SPO Equinix Eth-Trunk10 (100G)', {
        role: 'PRIMARY',
        opticalMembers: optical(SPO6750, ['100GE1/0/3']),
      }),
      link('ixsp-ne8-3893', NE8, 'Eth-Trunk1.3893', 'NE8 · Eth-Trunk1.3893 (IX-SP-VOGEL-V4)', {
        role: 'PHYSICAL_MEMBER',
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
        note: 'Subinterface reportada DOWN; capacidade de 300G é herdada do agregado e não é usada como capacidade do IX.',
      }),
      link('ixsp-ne8-3894', NE8, 'Eth-Trunk1.3894', 'NE8 · Eth-Trunk1.3894 (IX-SP-V6)', {
        role: 'PHYSICAL_MEMBER',
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
        note: 'Subinterface reportada DOWN; capacidade de 300G é herdada do agregado e não é usada como capacidade do IX.',
      }),
    ],
  },
  {
    id: 'ix-rj',
    title: 'IX.RJ — Century',
    subtitle: 'IX · Rio de Janeiro (Century)',
    kind: 'IX',
    locality: 'Rio de Janeiro',
    order: 110,
    match: { aliases: ['IX-RJ-CENTURY-V4', 'IX-RJ-CENTURY-V6'] },
    note: 'Subinterfaces do NE8 com tráfego próximo de zero e velocidade herdada do agregado (não usada como capacidade). Não há associação validada com o LAG LACP-CENTURY do S6750.',
    links: [
      link('ixrj-ne8-1244', NE8, 'Eth-Trunk1.1244', 'NE8 · Eth-Trunk1.1244 (IX-RJ-CENTURY-V4)', {
        role: 'PHYSICAL_MEMBER',
        utilization: false,
        inheritedCapacity: true,
        note: 'Capacidade e utilização N/D: subinterface herda a velocidade do agregado.',
      }),
      link('ixrj-ne8-1245', NE8, 'Eth-Trunk1.1245', 'NE8 · Eth-Trunk1.1245 (IX-RJ-CENTURY-V6)', {
        role: 'PHYSICAL_MEMBER',
        utilization: false,
        inheritedCapacity: true,
        note: 'Capacidade e utilização N/D: subinterface herda a velocidade do agregado.',
      }),
    ],
  },
  {
    id: 'ix-bh',
    title: 'IX.BH — PIX / SEMPRE',
    subtitle: 'IX · Belo Horizonte',
    kind: 'IX',
    locality: 'Belo Horizonte',
    order: 120,
    match: { aliases: ['IX-BH-PIX-SEMPRE-V4', 'IX-BH-PIX-SEMPRE-V6'] },
    note: 'Sessões IPv6 de route server AS26162 reportadas Established com subinterface NE8 DOWN — divergência de inventário a validar.',
    links: [
      link('ixbh-ne8-1042', NE8, 'Eth-Trunk1.1042', 'NE8 · Eth-Trunk1.1042 (IX-BH-PIX-SEMPRE-V6)', {
        role: 'PHYSICAL_MEMBER',
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
        note: 'Subinterface DOWN, sem tráfego recente; capacidade herdada não usada.',
      }),
      link('ixbh-s6750-1041', S6750, 'Vlanif1041', 'S6750 · Vlanif1041 (1041-IX-BH-V4)', {
        role: 'PHYSICAL_MEMBER',
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
        note: 'Interface VLAN reportada UP; capacidade de 1G não é capacidade do IX; sessões BGP ficam no NE8.',
      }),
      link('ixbh-s6750-1042', S6750, 'Vlanif1042', 'S6750 · Vlanif1042 (1042-IX-BH-V6)', {
        role: 'PHYSICAL_MEMBER',
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
        note: 'Interface VLAN reportada UP; capacidade de 1G não é capacidade do IX; sessões BGP ficam no NE8.',
      }),
    ],
  },
  {
    id: 'pni-google',
    title: 'PNI Google',
    subtitle: 'PNI · AS15169',
    kind: 'PNI',
    order: 200,
    match: { aliasContains: ['PNI_GOOGLE', 'PNI GOOGLE'] },
    note: 'Subinterfaces do NE8 reportam operStatus DOWN, mas possuem amostras de tráfego e sessões Established — divergência exibida como alerta de qualidade.',
    links: [
      link('google-ne8-4005', NE8, 'Eth-Trunk1.4005', 'NE8 · Eth-Trunk1.4005 (PNI_GOOGLE)', {
        utilization: false,
        inheritedCapacity: true,
        note: 'operStatus DOWN com tráfego observado; capacidade herdada não usada.',
      }),
      link('google-ne8-4008', NE8, 'Eth-Trunk1.4008', 'NE8 · Eth-Trunk1.4008 (PNI GOOGLE-02)', {
        utilization: false,
        inheritedCapacity: true,
        note: 'operStatus DOWN com tráfego observado; capacidade herdada não usada.',
      }),
      link('google-s6750-18', S6750, 'Eth-Trunk18', 'S6750 · Eth-Trunk18 (PNI_GOOGLE_02, DOWN)', {
        traffic: false,
        utilization: false,
        note: 'Interface DOWN com capacidade 0 no inventário; sem amostras.',
      }),
      link('google-spo-18', SPO6750, 'Eth-Trunk18', 'SPO Equinix · Eth-Trunk18 (PNI_GOOGLE_02, DOWN)', {
        traffic: false,
        utilization: false,
        note: 'Interface DOWN com capacidade 0 no inventário.',
      }),
    ],
  },
  {
    id: 'pni-meta',
    title: 'PNI Meta',
    subtitle: 'PNI · AS32934',
    kind: 'PNI',
    order: 210,
    match: { aliases: ['PNI_META'] },
    note: 'Tráfego canônico pelo SPO Equinix Eth-Trunk14 (100G). O Eth-Trunk14 do S6750 não possui amostras recentes; o NE8 está DOWN.',
    links: [
      link('meta-spo-14', SPO6750, 'Eth-Trunk14', 'META · SPO Equinix Eth-Trunk14 (100G)', {
        role: 'PRIMARY',
        opticalMembers: optical(SPO6750, ['100GE1/0/8']),
      }),
      link('meta-s6750-14', S6750, 'Eth-Trunk14', 'META · S6750 Eth-Trunk14 (100G, sem amostras)', {
        traffic: false,
        utilization: false,
        note: 'Sem amostras de tráfego no período; não exibir como saudável.',
      }),
      link('meta-ne8-4009', NE8, 'Eth-Trunk1.4009', 'NE8 · Eth-Trunk1.4009 (PNI_META)', {
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
        note: 'Subinterface DOWN; sessões IPv6 Established — divergência de inventário.',
      }),
    ],
  },
  {
    id: 'pni-ggc',
    title: 'GGC / Google Global Cache',
    subtitle: 'PNI · AS11344 / AS36040',
    kind: 'PNI',
    order: 220,
    match: { aliases: ['GGC', 'GGC-50GB'] },
    note: 'Tráfego canônico pelo S6750 Eth-Trunk25 (GGC-50GB, 100G). Subinterfaces do NE8 não têm coleta recente.',
    links: [
      link('ggc-s6750-25', S6750, 'Eth-Trunk25', 'GGC-50GB · S6750 Eth-Trunk25 (100G)', {
        role: 'PRIMARY',
        opticalMembers: optical(S6750, ['100GE1/0/30']),
      }),
      link('ggc-ne8-4000', NE8, 'Eth-Trunk1.4000', 'NE8 · Eth-Trunk1.4000 (GGC)', {
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
        note: 'Última amostra de interface em 25/11/2026 — sem coleta recente.',
      }),
      link('ggc-ne8-4010', NE8, 'Eth-Trunk1.4010', 'NE8 · Eth-Trunk1.4010 (GGC-50GB)', {
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
        note: 'Subinterface DOWN; capacidade herdada não usada.',
      }),
    ],
  },
  {
    id: 'pni-netflix',
    title: 'OCA Netflix',
    subtitle: 'PNI · AS40027',
    kind: 'PNI',
    order: 230,
    match: { aliasContains: ['OCA-NETFLIX'] },
    note: 'Subinterfaces do NE8 reportadas DOWN; sessões IPv6 Established — divergência de inventário. Sem tráfego recente para exibir.',
    links: [
      link('netflix-ne8-4001', NE8, 'Eth-Trunk1.4001', 'NE8 · Eth-Trunk1.4001 (OCA-NETFLIX-01)', {
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
      }),
      link('netflix-ne8-4004', NE8, 'Eth-Trunk1.4004', 'NE8 · Eth-Trunk1.4004 (OCA-NETFLIX-02)', {
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
      }),
    ],
  },
  {
    id: 'pni-globo',
    title: 'Globo',
    subtitle: 'PNI · AS28604',
    kind: 'PNI',
    order: 240,
    match: { aliases: ['GLOBO', 'GLOBO-02'] },
    note: 'Subinterfaces do NE8 reportadas DOWN; sessões IPv6 Established — divergência de inventário.',
    links: [
      link('globo-ne8-4002', NE8, 'Eth-Trunk1.4002', 'NE8 · Eth-Trunk1.4002 (GLOBO)', {
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
      }),
      link('globo-ne8-4003', NE8, 'Eth-Trunk1.4003', 'NE8 · Eth-Trunk1.4003 (GLOBO-02)', {
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
      }),
    ],
  },
  {
    id: 'pni-cdn-une',
    title: 'CDN UNE',
    subtitle: 'PNI/peering privado · AS270766',
    kind: 'PNI',
    order: 250,
    match: { aliases: ['CDN-UNE'] },
    note: 'Subinterface NE8 UP, porém a última amostra de tráfego é de 25/11/2026 — ausência de coleta não é tráfego zero.',
    links: [
      link('cdnune-ne8-3048', NE8, 'Eth-Trunk1.3048', 'NE8 · Eth-Trunk1.3048 (CDN-UNE)', {
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
        note: 'Sem amostras recentes de tráfego; capacidade herdada não usada.',
      }),
    ],
  },
  {
    id: 'private-sempre',
    title: 'SEMPRE INTERNET',
    subtitle: 'Cliente / peering privado · AS28198 e ASNs relacionadas',
    kind: 'PRIVATE',
    order: 300,
    match: { aliasContains: ['SEMPRE'] },
    note: 'Sessões privadas na F1A (SEMPRE INTERNET / SEMPRE-DDoS); tráfego canônico pelo LAG LACP-SEMPRE no S6750.',
    links: [
      link('sempre-s6750-10', S6750, 'Eth-Trunk10', 'SEMPRE · S6750 Eth-Trunk10 (200G)', {
        role: 'PRIMARY',
        opticalMembers: optical(S6750, ['100GE1/0/17', '100GE1/0/18']),
      }),
    ],
  },
  {
    id: 'private-falconnet',
    title: 'FALCONNET',
    subtitle: 'Cliente / peering privado · AS268997',
    kind: 'PRIVATE',
    order: 310,
    match: { aliasContains: ['FALCONNET'] },
    note: 'Sessões na F1A e no NE8; tráfego canônico pelo LAG FALCONNET no S6750.',
    links: [
      link('falconnet-s6750-22', S6750, 'Eth-Trunk22', 'FALCONNET · S6750 Eth-Trunk22 (200G)', {
        role: 'PRIMARY',
        opticalMembers: optical(S6750, ['100GE1/0/21', '100GE1/0/22']),
      }),
      link('falconnet-ne8-1505', NE8, 'Eth-Trunk1.1505', 'NE8 · Eth-Trunk1.1505 (FALCONNET)', {
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
      }),
    ],
  },
  {
    id: 'private-vnt',
    title: 'VNT',
    subtitle: 'Peering privado · AS53194',
    kind: 'PRIVATE',
    order: 320,
    match: { aliasContains: ['VNT'] },
    note: 'Sessões na F1A e no NE8. Não há enlace físico canônico validado; subinterfaces usam velocidade herdada, sem capacidade/utilização confiáveis.',
    links: [
      link('vnt-f1a-3029', F1A, 'Eth-Trunk1.3029', 'F1A · Eth-Trunk1.3029 (VNT)', {
        utilization: false,
        inheritedCapacity: true,
        note: 'Subinterface DOWN no snapshot; velocidade herdada não usada como capacidade.',
      }),
      link('vnt-ne8-3039', NE8, 'Eth-Trunk1.3039', 'NE8 · Eth-Trunk1.3039 (VNT)', {
        traffic: false,
        utilization: false,
        inheritedCapacity: true,
      }),
    ],
  },
  {
    id: 'physical-century',
    title: 'CENTURY (enlace físico)',
    subtitle: 'Enlace externo sem sessão BGP localizada',
    kind: 'OTHER',
    order: 330,
    sessionsUnavailableReason:
      'Nenhuma sessão BGP localizada para o enlace CENTURY; a correlação com o IX.RJ não foi confirmada no inventário.',
    note: 'LAG ativo no S6750. Exibido separadamente do IX.RJ para não presumir associação.',
    links: [
      link('century-s6750-9', S6750, 'Eth-Trunk9', 'CENTURY · S6750 Eth-Trunk9 (200G)', {
        role: 'PRIMARY',
        opticalMembers: optical(S6750, ['100GE1/0/15', '100GE1/0/16']),
      }),
    ],
  },
];

export const IMPLANTAR_UPLINKS_BGP_PROFILE: UplinksBgpProfile = {
  operator: 'IMPLANTAR',
  title: 'Uplinks BGP — IMPLANTAR',
  description:
    'Trânsitos IP, IXs, PNIs e peerings externos da IMPLANTAR, cruzando inventário BGP real, enlaces canônicos e histórico disponível.',
  internalAsns: ['268568'],
  ownHostnames: ['BHE-VTA-6730-MPLS-01', 'CEM-CEN-6730-MPLS-01', 'RNS-FLOR-6730-MPLS-01'],
  internalAliases: [{ host: F1A, alias: 'BHE-VTA-NE40-BRAS-01' }],
  ownPeerAddresses: [
    '45.163.144.1',
    '45.163.144.2',
    '45.163.144.6',
    '45.168.203.249',
    '45.168.203.250',
    '172.16.20.2',
    '172.20.0.16',
  ],
  transitAsns: {
    '268696': {
      name: 'TUDDO',
      confidence: 'HIGH',
      note: 'Trânsito IP com sessões IPv4/IPv6 na F1A e full-table no MX204.',
    },
    '270735': {
      name: 'COMPUTIZE / CPTZ',
      confidence: 'HIGH',
      note: 'Trânsito IP com sessões full-table no MX204 e sessão de mitigação na F1A.',
    },
    '3356': {
      name: 'CIRION / LEVEL3',
      confidence: 'HIGH',
      note: 'Trânsito IP com sessões IPv4/IPv6 na F1A e full-table no MX204.',
    },
    '13786': {
      name: 'SEABORN',
      confidence: 'HIGH',
      note: 'Trânsito IP com enlaces IP-SEABORN e SEABORN-BH e sessões IPv4/IPv6 na F1A/MX204.',
    },
    '271338': {
      name: 'TITAM NET (a validar)',
      confidence: 'MEDIUM',
      note: 'Sessão full-table IPv4 (218.567 prefixos) apenas no MX204, sem interface/descrição; validar se trânsito ou peering.',
    },
  },
  routeServerAsns: ['26162'],
  ixAliasPrefixes: ['IX-'],
  pniAliasTerms: ['PNI_GOOGLE', 'PNI GOOGLE', 'PNI_META', 'GGC', 'OCA-NETFLIX', 'GLOBO', 'CDN-UNE'],
  peeringHosts: [NE8],
  customerHosts: [F1A],
  inheritedCapacityHosts: [NE8, F1A],
  groups,
};

export const UPLINKS_BGP_PROFILES: Readonly<Record<string, UplinksBgpProfile>> = {
  IMPLANTAR: IMPLANTAR_UPLINKS_BGP_PROFILE,
};

export const UPLINKS_PRIMARY_HOST_ORDER = [F1A, NE8, MX204];
