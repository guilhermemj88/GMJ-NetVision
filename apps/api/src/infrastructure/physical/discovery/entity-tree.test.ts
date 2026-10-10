import { describe, expect, it } from 'vitest';
import { emptyEntityMibRow, type EntityMibRow } from './entity-mib';
import { buildEntityTree, entityAncestors } from './entity-tree';

function row(index: string, partial: Partial<EntityMibRow> = {}): EntityMibRow {
  return { ...emptyEntityMibRow(index), ...partial };
}

function shape(tree: ReturnType<typeof buildEntityTree>): string[] {
  const lines: string[] = [];
  const walk = (node: { index: string; children: unknown[] }, depth: number) => {
    lines.push(`${'  '.repeat(depth)}${node.index}`);
    for (const child of node.children as Array<{ index: string; children: unknown[] }>) {
      walk(child, depth + 1);
    }
  };
  for (const root of tree.roots) walk(root, 0);
  return lines;
}

describe('árvore ENTITY (containedIn)', () => {
  it('A/W: entrada desordenada (pai depois do filho) produz a mesma árvore', () => {
    const rows: EntityMibRow[] = [
      row('3', { containedIn: '1', physicalClass: '9', name: 'BOARD-A' }),
      row('1', { containedIn: '0', physicalClass: '3', name: 'CHASSIS' }),
      row('2', { containedIn: '1', physicalClass: '5', name: 'SLOT-300', parentRelPos: '1' }),
      row('4', { containedIn: '1', physicalClass: '5', name: 'SLOT-300', parentRelPos: '2' }),
    ];

    const straight = buildEntityTree(rows);
    const shuffled = buildEntityTree([rows[3]!, rows[2]!, rows[0]!, rows[1]!]);

    expect(shape(straight)).toEqual(shape(shuffled));
    // filho sem parentRelPos entra por último; com relPos, ordem do relPos
    expect(shape(straight)).toEqual(['1', '  2', '  4', '  3']);
  });

  it('B: filho é ligado mesmo quando o pai aparece depois e ordena por parentRelPos', () => {
    const tree = buildEntityTree([
      row('2', { containedIn: '1', physicalClass: '5', parentRelPos: '2' }),
      row('3', { containedIn: '1', physicalClass: '5', parentRelPos: '1' }),
      row('1', { containedIn: '0', physicalClass: '3' }),
    ]);
    const root = tree.roots[0]!;
    expect(root.children.map((child) => child.index)).toEqual(['3', '2']);
    expect(tree.byIndex.get('2')!.depth).toBe(1);
  });

  it('C: órfão é preservado, diagnosticado e mantido fora da raiz', () => {
    const tree = buildEntityTree([
      row('1', { containedIn: '0', physicalClass: '3' }),
      row('9', { containedIn: '404', physicalClass: '9', name: 'ORFA' }),
    ]);
    expect(tree.roots.map((node) => node.index)).toEqual(['1']);
    expect(tree.orphans.map((node) => node.index)).toEqual(['9']);
    expect(tree.orphans[0]!.orphaned).toBe(true);
    expect(tree.warnings.some((warning) => warning.includes('pai 404 inexistente'))).toBe(true);
  });

  it('D: ciclo é quebrado com aviso e não vaza para a raiz', () => {
    const tree = buildEntityTree([
      row('1', { containedIn: '2', physicalClass: '5' }),
      row('2', { containedIn: '1', physicalClass: '5' }),
      row('7', { containedIn: '0', physicalClass: '3' }),
    ]);
    expect(tree.cycles).toHaveLength(1);
    expect(tree.roots.map((node) => node.index)).toEqual(['7']);
    expect(tree.orphans.map((node) => node.index).sort()).toEqual(['1', '2']);
    expect(tree.byIndex.get('1')!.inCycle).toBe(true);
    expect(tree.warnings.some((warning) => warning.includes('ciclo'))).toBe(true);
  });

  it('V: índices gigantes funcionam como chave, sem número intermediário', () => {
    const tree = buildEntityTree([
      row('4194312192', { containedIn: '0', physicalClass: '3' }),
      row('4194312193', { containedIn: '4194312192', physicalClass: '9', parentRelPos: '1' }),
    ]);
    expect(tree.roots[0]!.children[0]!.index).toBe('4194312193');
    const ancestors = entityAncestors(tree.byIndex.get('4194312193')!, tree);
    expect(ancestors.map((node) => node.index)).toEqual(['4194312192']);
  });
});
