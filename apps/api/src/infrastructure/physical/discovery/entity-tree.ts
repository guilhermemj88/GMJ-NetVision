import {
  compareEntityIndex,
  isEntityIndexBeyondInt32,
  toEntityInteger,
  type EntityMibRow,
} from './entity-mib';

/**
 * Árvore física reconstruída de `entPhysicalContainedIn`.
 *
 * Requisitos atendidos: entrada desordenada; pai pode vir depois do filho;
 * órfão preservado e diagnosticado; ciclos quebrados com aviso; índice grande
 * tratado como string; o resultado não depende da ordem do walk.
 */
export interface PhysicalEntityNode {
  index: string;
  /** `entPhysicalContainedIn` cru ('0' = raiz). */
  parentIndex: string;
  parentRelPos: number | null;
  physicalClass: number | null;
  row: EntityMibRow;
  children: PhysicalEntityNode[];
  depth: number;
  /** Pai não publicado na tabela (ou malformado). */
  orphaned: boolean;
  /** Nó participou de um ciclo (quebrado e mantido apenas para diagnóstico). */
  inCycle: boolean;
}

export interface EntityTreeResult {
  roots: PhysicalEntityNode[];
  byIndex: Map<string, PhysicalEntityNode>;
  orphans: PhysicalEntityNode[];
  cycles: string[][];
  warnings: string[];
}

function normalizeParentIndex(value: string): string {
  const trimmed = value.trim();
  return trimmed === '' ? '0' : trimmed;
}

function sortSiblings(nodes: PhysicalEntityNode[]): void {
  nodes.sort((a, b) => {
    const relA = a.parentRelPos;
    const relB = b.parentRelPos;
    if (relA !== null && relB !== null && relA !== relB) return relA - relB;
    if (relA !== null && relB === null) return -1;
    if (relA === null && relB !== null) return 1;
    return compareEntityIndex(a.index, b.index);
  });
}

export function buildEntityTree(rows: readonly EntityMibRow[]): EntityTreeResult {
  const warnings: string[] = [];
  const byIndex = new Map<string, PhysicalEntityNode>();
  const uniqueRows = new Map<string, EntityMibRow>();

  for (const row of rows) {
    if (uniqueRows.has(row.index)) {
      warnings.push(`entPhysicalIndex ${row.index} duplicado na tabela; mantida a primeira leitura`);
      continue;
    }
    uniqueRows.set(row.index, row);
  }

  for (const row of uniqueRows.values()) {
    byIndex.set(row.index, {
      index: row.index,
      parentIndex: normalizeParentIndex(row.containedIn),
      parentRelPos: toEntityInteger(row.parentRelPos),
      physicalClass: toEntityInteger(row.physicalClass),
      row,
      children: [],
      depth: 0,
      orphaned: false,
      inCycle: false,
    });
    if (isEntityIndexBeyondInt32(row.index)) {
      warnings.push(
        `entPhysicalIndex ${row.index} excede INT32 — mantido como string, sem truncar nem converter`,
      );
    }
  }

  const orphans: PhysicalEntityNode[] = [];
  for (const node of byIndex.values()) {
    const parentIndex = node.parentIndex;
    if (parentIndex === '0') continue;
    const parent = byIndex.get(parentIndex);
    if (!parent) {
      node.orphaned = true;
      orphans.push(node);
      warnings.push(
        `entidade ${node.index} (${node.row.name || 'sem nome'}) aponta para pai ${parentIndex} inexistente — órfã preservada para diagnóstico`,
      );
      continue;
    }
    parent.children.push(node);
  }

  // Guarda de ciclo: quebra qualquer cadeia circular antes de classificar.
  const state = new Map<string, 'visiting' | 'done'>();
  const cycles: string[][] = [];
  for (const node of byIndex.values()) {
    if (state.has(node.index)) continue;
    const chain: string[] = [];
    let current: PhysicalEntityNode | undefined = node;
    while (current && !state.has(current.index)) {
      state.set(current.index, 'visiting');
      chain.push(current.index);
      current = byIndex.get(current.parentIndex);
    }
    if (current && state.get(current.index) === 'visiting') {
      const start = chain.indexOf(current.index);
      const cycle = chain.slice(start);
      cycles.push(cycle);
      warnings.push(
        `ciclo em entPhysicalContainedIn detectado (${cycle.join(' → ')}) — ligações quebradas`,
      );
      for (const index of cycle) {
        const member = byIndex.get(index);
        if (!member) continue;
        member.inCycle = true;
        if (!orphans.includes(member)) orphans.push(member);
        const parent = byIndex.get(member.parentIndex);
        if (parent) parent.children = parent.children.filter((child) => child !== member);
      }
    }
    for (const index of chain) state.set(index, 'done');
  }

  const roots = [...byIndex.values()].filter(
    (node) => node.parentIndex === '0' && !node.orphaned && !node.inCycle,
  );
  sortSiblings(roots);

  const visit = (node: PhysicalEntityNode, depth: number): void => {
    node.depth = depth;
    sortSiblings(node.children);
    for (const child of node.children) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);

  return { roots, byIndex, orphans, cycles, warnings };
}

/** Caminho de ancestrais (do pai imediato até a raiz), por índice. */
export function entityAncestors(
  node: PhysicalEntityNode,
  tree: { byIndex: Map<string, PhysicalEntityNode> },
): PhysicalEntityNode[] {
  const ancestors: PhysicalEntityNode[] = [];
  const seen = new Set<string>([node.index]);
  let current = tree.byIndex.get(node.parentIndex);
  while (current && !seen.has(current.index)) {
    ancestors.push(current);
    seen.add(current.index);
    current = tree.byIndex.get(current.parentIndex);
  }
  return ancestors;
}
