import type { HuaweiPlatform } from './platform';
import type {
  EncapDirective,
  ParsedInterfaceConfig,
  ParsedMacTable,
  ParsedVsiVerbose,
} from './parsers';

/**
 * Correlacionador de evidencias de VSI/VPLS.
 *
 * Regra de ouro: separar FATO observado (certainty) de EFEITO inferido
 * (impactCertainty). Nada aqui declara "causa raiz confirmada": o maximo e
 * CONFIRMED para um fato presente na saida do equipamento e PROBABLE/HYPOTHESIS
 * para a consequencia.
 */

export type Certainty = 'CONFIRMED' | 'PROBABLE' | 'HYPOTHESIS' | 'INCONCLUSIVE';
export type Severity = 'INFO' | 'WARNING' | 'CRITICAL';
export type DiagnosticStatus = 'OK' | 'WARNING' | 'FAILED' | 'INCONCLUSIVE';

export interface Finding {
  code: string;
  severity: Severity;
  /** Certeza do FATO (o que a saida mostra). */
  certainty: Certainty;
  /** Certeza da CONSEQUENCIA descrita. */
  impactCertainty: Certainty;
  title: string;
  explanation: string;
  /** Quando a regra NAO se aplica / contra-exemplos legitimos. */
  caveat: string | null;
  hostId: string | null;
  evidence: string[];
}

export interface EndpointFacts {
  hostId: string;
  hostName: string;
  platform: HuaweiPlatform | null;
  vsiName: string;
  vsi: ParsedVsiVerbose | null;
  interfaces: Record<string, ParsedInterfaceConfig>;
  macs: ParsedMacTable | null;
  /** ACs que o NetVision tem PERSISTIDOS (SNMP) para esta VSI, para conferir contra o equipamento. */
  persistedAcs?: string[];
  /** O que o chamador pediu. MAC ausente so e lacuna se foi solicitado (padrao: solicitado). */
  requested?: { mac?: boolean };
  /** ids de evidencia por origem, para referenciar nos findings. */
  evidenceIds: { vsi?: string; macs?: string; interfaces: Record<string, string> };
}

const isParentOf = (parent: string, child: string): boolean => child.startsWith(parent + '.');

/* ----------------------------- VLAN path ----------------------------- */

export interface AcVlanTransform {
  interfaceName: string;
  mode: 'DOT1Q_TERMINATION' | 'QINQ_TERMINATION' | 'UNTAG' | 'QINQ_STACKING' | 'VLAN_MAPPING' | 'REWRITE' | 'NONE';
  /** VLAN(s) esperadas na entrada do AC. */
  ingress: string[];
  /** VLAN(s) observadas apos a transformacao (o que segue para a VSI). */
  transported: string[];
  /** Quantidade de tags carregadas apos a transformacao, quando deduzivel. */
  tagCount: 0 | 1 | 2 | null;
  directives: string[];
}

export function acVlanTransform(cfg: ParsedInterfaceConfig): AcVlanTransform {
  const base = { interfaceName: cfg.interfaceName ?? '', directives: cfg.directives.map((d) => d.raw) };
  const find = <K extends EncapDirective['kind']>(kind: K) =>
    cfg.directives.find((d): d is Extract<EncapDirective, { kind: K }> => d.kind === kind);

  const stack = find('QINQ_STACKING');
  if (stack)
    return { ...base, mode: 'QINQ_STACKING', ingress: [stack.vlan], transported: [stack.stackVlan, stack.vlan], tagCount: 2 };
  const map = find('VLAN_MAPPING');
  if (map)
    return { ...base, mode: 'VLAN_MAPPING', ingress: [map.vlan], transported: [map.mapVlan], tagCount: 1 };
  const q = find('QINQ_TERMINATION');
  if (q)
    return { ...base, mode: 'QINQ_TERMINATION', ingress: [q.peVid, q.ceVid], transported: [], tagCount: 0 };
  const d = find('DOT1Q_TERMINATION');
  if (d) return { ...base, mode: 'DOT1Q_TERMINATION', ingress: [d.vid], transported: [], tagCount: 0 };
  const rw = find('REWRITE');
  if (rw) return { ...base, mode: 'REWRITE', ingress: [], transported: [], tagCount: null };
  if (find('UNTAG')) return { ...base, mode: 'UNTAG', ingress: [], transported: [], tagCount: 0 };
  return { ...base, mode: 'NONE', ingress: [], transported: [], tagCount: null };
}

/* ------------------------------ por ponta ---------------------------- */

export type DimensionVerdict = 'OK' | 'ISSUE' | 'NOT_EVALUATED';
export interface DiagnosisDimensions {
  VSI_STATE: DimensionVerdict;
  AC_STATE: DimensionVerdict;
  PW_STATE: DimensionVerdict;
  AC_BINDING: DimensionVerdict;
  MAC_LEARNING: DimensionVerdict;
  ENCAPSULATION: DimensionVerdict;
}

export interface EvidenceCoverage {
  vsi: boolean;
  acConfigs: { collected: number; total: number };
  mac: 'COLLECTED' | 'MISSING' | 'NOT_REQUESTED';
}

export interface EndpointDiagnosis {
  hostId: string;
  hostName: string;
  vsiName: string;
  status: DiagnosticStatus;
  /** Cobertura das evidencias: base para dizer o que NAO foi verificado. */
  coverage: EvidenceCoverage;
  /** Veredito por dimensao: o status geral so e OK se TODAS foram avaliadas e estao OK. */
  dimensions: DiagnosisDimensions;
  findings: Finding[];
  vlanPaths: AcVlanTransform[];
}

export function diagnoseEndpoint(f: EndpointFacts): EndpointDiagnosis {
  const findings: Finding[] = [];
  const add = (x: Omit<Finding, 'hostId'>) => findings.push({ ...x, hostId: f.hostId });

  if (!f.vsi || !f.vsi.complete) {
    add({
      code: 'VSI_EVIDENCE_MISSING', severity: 'WARNING', certainty: 'INCONCLUSIVE', impactCertainty: 'INCONCLUSIVE',
      title: 'Saida da VSI ausente ou incompleta',
      explanation: 'Sem a saida completa de `display vsi name <vsi> verbose` nenhuma conclusao sobre VSI, AC ou PW e possivel.',
      caveat: null, evidence: f.evidenceIds.vsi ? [f.evidenceIds.vsi] : [],
    });
    return {
      hostId: f.hostId, hostName: f.hostName, vsiName: f.vsiName, status: 'INCONCLUSIVE', findings, vlanPaths: [],
      coverage: { vsi: false, acConfigs: { collected: 0, total: 0 }, mac: f.requested?.mac === false ? 'NOT_REQUESTED' : 'MISSING' },
      dimensions: { VSI_STATE: 'NOT_EVALUATED', AC_STATE: 'NOT_EVALUATED', PW_STATE: 'NOT_EVALUATED', AC_BINDING: 'NOT_EVALUATED', MAC_LEARNING: 'NOT_EVALUATED', ENCAPSULATION: 'NOT_EVALUATED' },
    };
  }

  const vsi = f.vsi;
  const vsiEv = f.evidenceIds.vsi ? [f.evidenceIds.vsi] : [];

  if (vsi.state === 'DOWN')
    add({ code: 'VSI_DOWN', severity: 'CRITICAL', certainty: 'CONFIRMED', impactCertainty: 'CONFIRMED',
      title: 'VSI em estado down', explanation: 'O equipamento reporta VSI State: down.', caveat: null, evidence: vsiEv });

  for (const ac of vsi.acs) {
    if (ac.state === 'DOWN')
      add({ code: 'AC_DOWN', severity: 'CRITICAL', certainty: 'CONFIRMED', impactCertainty: 'CONFIRMED',
        title: `AC ${ac.interfaceName} down`, explanation: `A interface ${ac.interfaceName} esta vinculada a VSI mas reporta State: down.`,
        caveat: null, evidence: vsiEv });
  }
  if (vsi.acs.length === 0)
    add({ code: 'NO_AC', severity: 'WARNING', certainty: 'CONFIRMED', impactCertainty: 'PROBABLE',
      title: 'VSI sem AC', explanation: 'Nenhuma interface de acesso (AC) listada na VSI neste equipamento.',
      caveat: 'Em VSI puramente de transito (hub) a ausencia de AC pode ser intencional.', evidence: vsiEv });

  // Conferencia persistido x equipamento: AC no banco que a VSI viva nao lista.
  const liveAcs = new Set(vsi.acs.map((a) => a.interfaceName));
  for (const name of f.persistedAcs ?? []) {
    if (liveAcs.has(name)) continue;
    const cfg = f.interfaces[name];
    const otherVsi = cfg?.complete && cfg.l2BindingVsi && cfg.l2BindingVsi !== f.vsiName ? cfg.l2BindingVsi : null;
    const evidence = [...vsiEv, ...(f.evidenceIds.interfaces[name] ? [f.evidenceIds.interfaces[name]!] : [])];
    if (otherVsi)
      add({ code: 'PERSISTED_AC_OBSOLETE', severity: 'INFO', certainty: 'CONFIRMED', impactCertainty: 'PROBABLE',
        title: `Registro do AC ${name} na VSI ${f.vsiName} esta obsoleto`,
        explanation: `${name} nao esta na VSI viva (ACs: ${[...liveAcs].join(', ') || 'nenhum'}) e sua configuracao atual faz "l2 binding vsi ${otherVsi}", outra VSI. O registro persistido nao representa um AC atual de ${f.vsiName}.`,
        caveat: 'O fato (nao e AC atual) esta confirmado pelo equipamento; que a causa seja interface movida de VSI e registro antigo nao removido pela coleta SNMP e provavel, nao provado aqui.',
        evidence });
    else
      add({ code: 'PERSISTED_AC_NOT_IN_LIVE_VSI', severity: 'INFO', certainty: 'CONFIRMED', impactCertainty: 'HYPOTHESIS',
        title: `AC ${name} consta no NetVision mas nao esta na VSI do equipamento`,
        explanation: `O equipamento lista como AC de ${f.vsiName} apenas: ${[...liveAcs].join(', ') || '(nenhum)'}. O registro persistido de ${name} diverge${cfg?.complete ? '' : ' e a configuracao desta interface nao foi coletada, entao a obsolescencia nao esta confirmada'}.`,
        caveat: 'Hipotese mais simples: registro persistido antigo (a coleta SNMP nao remove ACs que sairam da VSI). Nao indica falha do circuito.',
        evidence });
  }

  // Binding efetivo: cada AC vivo deve apontar, na propria config, para ESTA VSI.
  for (const ac of vsi.acs) {
    const cfg = f.interfaces[ac.interfaceName];
    if (cfg?.complete && cfg.l2BindingVsi !== f.vsiName)
      add({ code: 'AC_BINDING_MISMATCH', severity: 'CRITICAL', certainty: 'CONFIRMED', impactCertainty: 'PROBABLE',
        title: `${ac.interfaceName} aparece na VSI ${f.vsiName} mas a config aponta para ${cfg.l2BindingVsi ?? 'nenhuma VSI'}`,
        explanation: 'A lista de ACs da VSI e a configuracao da interface divergem.', caveat: 'As leituras nao sao atomicas; uma alteracao entre elas pode explicar a diferenca.',
        evidence: [...vsiEv, ...(f.evidenceIds.interfaces[ac.interfaceName] ? [f.evidenceIds.interfaces[ac.interfaceName]!] : [])] });
  }

  if (vsi.pws.length > 0 && vsi.pws.every((p) => p.state === 'DOWN'))
    add({ code: 'ALL_PW_DOWN', severity: 'CRITICAL', certainty: 'CONFIRMED', impactCertainty: 'CONFIRMED',
      title: 'Todos os pseudowires down', explanation: 'Todos os PWs listados reportam PW State: down.', caveat: null, evidence: vsiEv });
  else
    for (const pw of vsi.pws)
      if (pw.state === 'DOWN')
        add({ code: 'PW_DOWN', severity: 'WARNING', certainty: 'CONFIRMED', impactCertainty: 'CONFIRMED',
          title: `PW para ${pw.peerAddress} down`, explanation: `O PW com o peer ${pw.peerAddress} reporta PW State: down.`, caveat: null, evidence: vsiEv });

  for (const pw of vsi.pws)
    if (pw.state === 'UP' && (pw.localLabel === null || pw.remoteLabel === null))
      add({ code: 'PW_UP_WITHOUT_LABELS', severity: 'WARNING', certainty: 'CONFIRMED', impactCertainty: 'PROBABLE',
        title: `PW ${pw.peerAddress} up sem labels completos`,
        explanation: 'PW up mas com label local ou remoto ausente na saida; encaminhamento pode estar incompleto.',
        caveat: 'Pode ser limitacao do parser para esta versao de VRP.', evidence: vsiEv });

  /* ---- CENARIO A: binding duplicado fisica + subinterface ---- */
  const bound = new Map<string, 'VSI_OUTPUT' | 'INTERFACE_CONFIG'>();
  for (const ac of vsi.acs) bound.set(ac.interfaceName, 'VSI_OUTPUT');
  for (const cfg of Object.values(f.interfaces))
    if (cfg.complete && cfg.interfaceName && cfg.l2BindingVsi === f.vsiName) bound.set(cfg.interfaceName, bound.get(cfg.interfaceName) ?? 'INTERFACE_CONFIG');
  const names = [...bound.keys()];
  for (const parent of names)
    for (const child of names)
      if (isParentOf(parent, child)) {
        const parentCfg = f.interfaces[parent];
        add({
          code: 'DUPLICATE_BINDING_PARENT_AND_SUBINTERFACE', severity: 'CRITICAL',
          certainty: 'CONFIRMED',
          // O fato e confirmado; o efeito (quebra de PPPoE/QinQ) e provavel, nao provado.
          impactCertainty: 'PROBABLE',
          title: `${parent} e ${child} ligadas a mesma VSI ${f.vsiName}`,
          explanation:
            `A interface fisica/pai ${parent} e a subinterface ${child} aparecem como AC da mesma VSI. ` +
            'Com a interface pai vinculada, quadros que deveriam ser classificados pela subinterface (Dot1Q/QinQ) ' +
            'podem ser capturados pelo AC do pai, gerando classificacao ambigua, duplicacao ou aprendizado MAC ' +
            'inconsistente. Em PPPoE o sintoma tipico e VSI/PW "up" com falha no PADI/PADO.',
          caveat:
            'Nao e invalido em todo cenario: depende do modelo de ligacao (port-based vs sub-interface) e da ' +
            'versao. Confirmar com a remocao controlada do binding do pai em janela de manutencao e observar o PPPoE.' +
            (parentCfg && parentCfg.complete ? '' : ' A configuracao da interface pai nao foi coletada.'),
          evidence: [vsiEv[0], f.evidenceIds.interfaces[parent], f.evidenceIds.interfaces[child]].filter((x): x is string => !!x),
        });
      }

  /* ---- Transformacoes de VLAN por AC ---- */
  const vlanPaths: AcVlanTransform[] = [];
  for (const ac of vsi.acs) {
    const cfg = f.interfaces[ac.interfaceName];
    if (!cfg || !cfg.complete) {
      add({ code: 'AC_CONFIG_MISSING', severity: 'INFO', certainty: 'INCONCLUSIVE', impactCertainty: 'INCONCLUSIVE',
        title: `Configuracao de ${ac.interfaceName} nao coletada`,
        explanation: 'Sem `display current-configuration interface` do AC nao e possivel avaliar Dot1Q/QinQ/mapping.',
        caveat: null, evidence: vsiEv });
      continue;
    }
    vlanPaths.push(acVlanTransform(cfg));
  }

  /* ---- MAC ---- */
  const macRequested = f.requested?.mac !== false;
  if (f.macs?.complete) {
    const acMacs = f.macs.entries.filter((e) => e.side === 'AC').length;
    const pwMacs = f.macs.entries.filter((e) => e.side === 'PW').length;
    // Ausencia de MAC e INFORMATIVA: nao e prova de falha de trafego (aging, janela sem trafego, MAC so de um lado).
    if (vsi.state === 'UP' && acMacs === 0)
      add({ code: 'NO_MAC_FROM_AC', severity: 'INFO', certainty: 'CONFIRMED', impactCertainty: 'HYPOTHESIS',
        title: 'Nenhum MAC aprendido via AC no momento da consulta',
        explanation: `${acMacs} MAC(s) via AC e ${pwMacs} via PW. Isso sozinho nao prova falha: pode ser aging ou ausencia de trafego.`,
        caveat: 'So e relevante se houver trafego esperado e outros sinais de falha.', evidence: f.evidenceIds.macs ? [f.evidenceIds.macs] : [] });
    if (vsi.state === 'UP' && vsi.pws.some((p) => p.state === 'UP') && pwMacs === 0 && acMacs > 0)
      add({ code: 'NO_MAC_FROM_PW', severity: 'INFO', certainty: 'CONFIRMED', impactCertainty: 'HYPOTHESIS',
        title: 'Nenhum MAC aprendido via PW no momento da consulta',
        explanation: `${acMacs} MAC(s) via AC e nenhum via PW (PW up). Pode significar que a outra ponta nao enviou quadros para esta VSI recentemente.`,
        caveat: 'Observacao pontual; o aprendizado depende de trafego e de aging. Nao e conclusao de falha.', evidence: f.evidenceIds.macs ? [f.evidenceIds.macs] : [] });
  } else if (macRequested && vsi.state === 'UP') {
    add({ code: 'MAC_EVIDENCE_MISSING', severity: 'INFO', certainty: 'INCONCLUSIVE', impactCertainty: 'INCONCLUSIVE',
      title: 'Tabela MAC da VSI nao coletada',
      explanation: 'Sem a tabela MAC nao ha como avaliar aprendizado nem a presenca de trafego.', caveat: null, evidence: [] });
  }

  // Encapsulamento so e AVALIADO se cada AC vivo tem config coletada com diretiva de encapsulamento (Dot1Q/QinQ/untag/...).
  // AC VLANIF (VLAN inferida pelo nome) exige ainda ler a membership da VLAN nas portas: nao coberto.
  const acsWithConfig = vsi.acs.filter((a) => f.interfaces[a.interfaceName]?.complete);
  const encapEvaluated = vsi.acs.length > 0 && acsWithConfig.length === vsi.acs.length &&
    acsWithConfig.every((a) => acVlanTransform(f.interfaces[a.interfaceName]!).mode !== 'NONE');
  if (vsi.acs.length > 0 && !encapEvaluated && acsWithConfig.length > 0)
    add({ code: 'ENCAPSULATION_NOT_EVALUATED', severity: 'INFO', certainty: 'INCONCLUSIVE', impactCertainty: 'INCONCLUSIVE',
      title: 'Encapsulamento/VLAN nao avaliado',
      explanation: `A configuracao de ${acsWithConfig.map((a) => a.interfaceName).join(', ')} nao traz diretivas de encapsulamento (comum em interface VLANIF, cuja VLAN e a do numero da interface). Quais portas/trunks carregam a VLAN e como etiquetam nao foi consultado.`,
      caveat: 'Avaliar exige leitura da membership da VLAN (ex.: display vlan <id>) e da config das portas/trunks, nao autorizadas neste escopo.',
      evidence: acsWithConfig.flatMap((a) => (f.evidenceIds.interfaces[a.interfaceName] ? [f.evidenceIds.interfaces[a.interfaceName]!] : [])) });

  const has = (code: string) => findings.some((x) => x.code === code);
  const dimensions: DiagnosisDimensions = {
    VSI_STATE: vsi.state === 'UP' ? 'OK' : vsi.state === 'DOWN' ? 'ISSUE' : 'NOT_EVALUATED',
    AC_STATE: vsi.acs.length === 0 ? 'NOT_EVALUATED' : vsi.acs.some((a) => a.state === 'DOWN') ? 'ISSUE' : vsi.acs.every((a) => a.state === 'UP') ? 'OK' : 'NOT_EVALUATED',
    PW_STATE: vsi.pws.length === 0 ? 'NOT_EVALUATED' : vsi.pws.some((p) => p.state === 'DOWN') ? 'ISSUE' : vsi.pws.every((p) => p.state === 'UP') ? 'OK' : 'NOT_EVALUATED',
    AC_BINDING: has('AC_BINDING_MISMATCH') || has('DUPLICATE_BINDING_PARENT_AND_SUBINTERFACE') ? 'ISSUE' : vsi.acs.length > 0 && acsWithConfig.length === vsi.acs.length ? 'OK' : 'NOT_EVALUATED',
    MAC_LEARNING: f.macs?.complete && f.macs.entries.length > 0 ? 'OK' : 'NOT_EVALUATED',
    ENCAPSULATION: has('ENCAPSULATION_TYPE_MISMATCH') ? 'ISSUE' : encapEvaluated ? 'OK' : 'NOT_EVALUATED',
  };

  const coverage: EvidenceCoverage = {
    vsi: true,
    acConfigs: { collected: vsi.acs.filter((a) => f.interfaces[a.interfaceName]?.complete).length, total: vsi.acs.length },
    mac: f.macs?.complete ? 'COLLECTED' : macRequested ? 'MISSING' : 'NOT_REQUESTED',
  };

  // OK so com TODAS as evidencias solicitadas coletadas: "VSI up" sozinho nunca e "saudavel".
  const hasGap = findings.some((x) => x.certainty === 'INCONCLUSIVE');
  const status: DiagnosticStatus = findings.some((x) => x.severity === 'CRITICAL')
    ? 'FAILED'
    : findings.some((x) => x.severity === 'WARNING')
      ? 'WARNING'
      : hasGap
        ? 'INCONCLUSIVE'
        : 'OK';
  return { hostId: f.hostId, hostName: f.hostName, vsiName: f.vsiName, status, coverage, dimensions, findings, vlanPaths };
}

/* ----------------------------- comparacao ----------------------------- */

export interface TrafficStage {
  stage: 'A_AC' | 'A_PW' | 'B_PW' | 'B_AC';
  macCount: number | null;
}

export interface EndpointComparison {
  status: DiagnosticStatus;
  findings: Finding[];
  vlanComparison: {
    a: AcVlanTransform[];
    b: AcVlanTransform[];
  };
  trafficObservation: {
    stages: TrafficStage[];
    /** Ultimo estagio com evidencia, na ordem A_AC -> A_PW -> B_PW -> B_AC. */
    lastObservedStage: TrafficStage['stage'] | null;
    note: string;
  };
}

export function compareEndpoints(
  a: EndpointFacts,
  b: EndpointFacts,
  options: { peerAddressOnA?: string; peerAddressOnB?: string } = {},
): EndpointComparison {
  const findings: Finding[] = [];
  const add = (x: Omit<Finding, 'hostId'>) => findings.push({ ...x, hostId: null });
  const da = diagnoseEndpoint(a);
  const db = diagnoseEndpoint(b);
  findings.push(...da.findings, ...db.findings);

  const va = a.vsi?.complete ? a.vsi : null;
  const vb = b.vsi?.complete ? b.vsi : null;
  const evs = [a.evidenceIds.vsi, b.evidenceIds.vsi].filter((x): x is string => !!x);

  if (!va || !vb) {
    add({ code: 'COMPARISON_INCONCLUSIVE', severity: 'WARNING', certainty: 'INCONCLUSIVE', impactCertainty: 'INCONCLUSIVE',
      title: 'Comparacao inconclusiva', explanation: 'Falta a saida completa da VSI em pelo menos uma das pontas.', caveat: null, evidence: evs });
  } else {
    if (va.encapsulationType && vb.encapsulationType && va.encapsulationType !== vb.encapsulationType)
      add({ code: 'ENCAPSULATION_TYPE_MISMATCH', severity: 'CRITICAL', certainty: 'CONFIRMED', impactCertainty: 'PROBABLE',
        title: `Encapsulation Type diferente: ${a.hostName}=${va.encapsulationType} x ${b.hostName}=${vb.encapsulationType}`,
        explanation:
          'Pontas com tipo de encapsulamento de PW distintos (vlan x ethernet) tratam a tag de servico de forma diferente: ' +
          'uma carrega a VLAN no PW e a outra a remove/espera sem tag. E uma causa classica de VSI/PW "up" sem passagem de trafego.',
        caveat: 'Alguns equipamentos negociam o tipo via LDP e o PW so sobe se coincidir; PW up sugere negociacao ok.', evidence: evs });

    if (va.mtu !== null && vb.mtu !== null && va.mtu !== vb.mtu)
      add({ code: 'MTU_MISMATCH', severity: 'WARNING', certainty: 'CONFIRMED', impactCertainty: 'PROBABLE',
        title: `MTU da VSI diferente: ${va.mtu} x ${vb.mtu}`,
        explanation: 'MTU de VSI distinta entre as pontas pode derrubar o PW (LDP) ou causar descarte de quadros grandes (PPPoE/QinQ).',
        caveat: null, evidence: evs });

    const pwA = pickPw(va, options.peerAddressOnA);
    const pwB = pickPw(vb, options.peerAddressOnB);
    if (!pwA || !pwB) {
      add({ code: 'PW_PAIR_UNRESOLVED', severity: 'INFO', certainty: 'INCONCLUSIVE', impactCertainty: 'INCONCLUSIVE',
        title: 'Par de PW nao resolvido',
        explanation: 'Mais de um PW (ou nenhum) em uma das pontas; informe peerAddressOnA/peerAddressOnB para comparar labels.',
        caveat: null, evidence: evs });
    } else {
      if (pwA.state !== pwB.state)
        add({ code: 'PW_STATE_ASYMMETRIC', severity: 'CRITICAL', certainty: 'CONFIRMED', impactCertainty: 'PROBABLE',
          title: `Estado do PW assimetrico: ${pwA.state} x ${pwB.state}`,
          explanation: 'Um lado ve o PW up e o outro down; a sinalizacao ou o underlay e unidirecional.', caveat: null, evidence: evs });
      if (pwA.localLabel !== null && pwA.remoteLabel !== null && pwB.localLabel !== null && pwB.remoteLabel !== null &&
          (pwA.remoteLabel !== pwB.localLabel || pwB.remoteLabel !== pwA.localLabel))
        add({ code: 'PW_LABEL_MISMATCH', severity: 'CRITICAL', certainty: 'CONFIRMED', impactCertainty: 'PROBABLE',
          title: 'Labels do PW nao se correspondem',
          explanation: `Esperado: label remoto de A (${pwA.remoteLabel}) = label local de B (${pwB.localLabel}) e vice-versa (${pwB.remoteLabel} x ${pwA.localLabel}).`,
          caveat: 'As capturas nao sao simultaneas; uma renegociacao entre elas pode explicar a diferenca.', evidence: evs });
    }
  }

  /* ---- CENARIO B: caminho de VLAN ---- */
  const pathsA = da.vlanPaths;
  const pathsB = db.vlanPaths;
  const transformsA = pathsA.filter((p) => p.mode === 'VLAN_MAPPING' || p.mode === 'QINQ_STACKING' || p.mode === 'REWRITE');
  const transformsB = pathsB.filter((p) => p.mode === 'VLAN_MAPPING' || p.mode === 'QINQ_STACKING' || p.mode === 'REWRITE');
  const modesA = new Set(pathsA.map((p) => p.mode));
  const modesB = new Set(pathsB.map((p) => p.mode));
  const confEvidence = [...Object.values(a.evidenceIds.interfaces), ...Object.values(b.evidenceIds.interfaces)];

  if (pathsA.length && pathsB.length) {
    const aTransforms = transformsA.length > 0;
    const bTransforms = transformsB.length > 0;
    if (aTransforms !== bTransforms || (aTransforms && bTransforms && !sameTransformMode(transformsA, transformsB))) {
      add({ code: 'VLAN_TRANSFORM_ASYMMETRIC', severity: 'WARNING', certainty: 'CONFIRMED', impactCertainty: 'HYPOTHESIS',
        title: 'Tratamento de VLAN diferente entre as pontas',
        explanation:
          `Ponta A: ${[...modesA].join('/')} (${describeTransforms(pathsA)}). Ponta B: ${[...modesB].join('/')} (${describeTransforms(pathsB)}). ` +
          'Se uma ponta converte/empilha a VLAN (mapping, QinQ stacking, rewrite) e a outra apenas termina Dot1Q, o numero de tags ' +
          'ou o VID transportado no PW pode divergir entre as pontas.',
        caveat: 'HIPOTESE: sem captura de trafego no PW (ou contadores por AC) nao ha como afirmar que esta e a causa da falha.',
        evidence: confEvidence });
    }
    const tagsA = new Set(pathsA.map((p) => p.tagCount).filter((x) => x !== null));
    const tagsB = new Set(pathsB.map((p) => p.tagCount).filter((x) => x !== null));
    if (tagsA.size === 1 && tagsB.size === 1 && [...tagsA][0] !== [...tagsB][0] && (aTransforms || bTransforms))
      add({ code: 'TAG_COUNT_MISMATCH_PROBABLE', severity: 'WARNING', certainty: 'PROBABLE', impactCertainty: 'HYPOTHESIS',
        title: 'Quantidade de tags apos o AC difere entre as pontas',
        explanation: `A ponta A entrega ${[...tagsA][0]} tag(s) a VSI e a ponta B ${[...tagsB][0]}.`,
        caveat: 'Deducao a partir de diretivas de configuracao; o comportamento real depende da versao e do Encapsulation Type.',
        evidence: confEvidence });
  }

  /* ---- Onde o trafego deixa de ser observado (por MAC) ---- */
  const count = (facts: EndpointFacts, side: 'AC' | 'PW'): number | null =>
    facts.macs?.complete ? facts.macs.entries.filter((e) => e.side === side).length : null;
  const stages: TrafficStage[] = [
    { stage: 'A_AC', macCount: count(a, 'AC') },
    { stage: 'A_PW', macCount: count(a, 'PW') },
    { stage: 'B_PW', macCount: count(b, 'PW') },
    { stage: 'B_AC', macCount: count(b, 'AC') },
  ];
  let last: TrafficStage['stage'] | null = null;
  for (const s of stages) {
    if (s.macCount === null) break;
    if (s.macCount > 0) last = s.stage;
    else break;
  }
  const unknownStage = stages.find((s) => s.macCount === null);
  if (last && last !== 'B_AC' && !unknownStage)
    add({ code: 'TRAFFIC_STOPS_AFTER_STAGE', severity: 'WARNING', certainty: 'PROBABLE', impactCertainty: 'HYPOTHESIS',
      title: `Ultimo ponto com MAC aprendido: ${last}`,
      explanation: 'O aprendizado de MAC cessa apos este estagio na ordem A_AC -> A_PW -> B_PW -> B_AC.',
      caveat: 'MAC aprendido e evidencia indireta de trafego; a ausencia pode ser aging ou falta de trafego no momento.',
      evidence: [a.evidenceIds.macs, b.evidenceIds.macs].filter((x): x is string => !!x) });

  const incomplete = !va || !vb;
  const status: DiagnosticStatus = incomplete
    ? 'INCONCLUSIVE'
    : findings.some((x) => x.severity === 'CRITICAL')
      ? 'FAILED'
      : findings.some((x) => x.severity === 'WARNING')
        ? 'WARNING'
        : 'OK';
  return {
    status,
    findings,
    vlanComparison: { a: pathsA, b: pathsB },
    trafficObservation: {
      stages,
      lastObservedStage: last,
      note: unknownStage
        ? 'Tabela MAC ausente/incompleta em pelo menos um estagio: observacao de trafego inconclusiva.'
        : 'Baseado apenas em aprendizado MAC; nao substitui captura de pacotes.',
    },
  };
}

function pickPw(vsi: ParsedVsiVerbose, peer?: string) {
  if (peer) return vsi.pws.find((p) => p.peerAddress === peer) ?? null;
  return vsi.pws.length === 1 ? vsi.pws[0]! : null;
}

function sameTransformMode(a: AcVlanTransform[], b: AcVlanTransform[]): boolean {
  const key = (p: AcVlanTransform) => `${p.mode}:${p.transported.join(',')}`;
  const sa = new Set(a.map(key));
  const sb = new Set(b.map(key));
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
}

function describeTransforms(paths: AcVlanTransform[]): string {
  return paths
    .map((p) => `${p.interfaceName}: ${p.mode}${p.ingress.length ? ` in=${p.ingress.join('/')}` : ''}${p.transported.length ? ` out=${p.transported.join('/')}` : ''}`)
    .join('; ');
}
