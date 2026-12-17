import { emptyEntityMibRow, type EntityMibRow } from './entity-mib';

/**
 * Captura ENTITY-MIB sanitizada do NE40E-M2K-B real (`BHE-VTA-NE40-BRAS-01`) em 2026-10-10:
 * 41 entidades, uma leitura. Sem serial, sem credenciais, sem IP de gestão — somente a
 * estrutura necessária aos testes determinísticos:
 *
 * - `NE40E-M2K-B frame` (chassis, class 3);
 * - `IPU slot 3` → `IPU 3` (CR5B0BKP0393, conjunto INTEGRADO, isFru=2) →
 *   `CX68E4NLAXF0 0/3` (bateria integrada 4x100G+10x10G+10x1G, isFru=2);
 * - `CFCARD slot 3/0` (cartão interno), `POWER slot 4/5` (CR51PSUF2 DC),
 *   `FAN slot 6` (CR5M0M2HBX70) e `CLK slot 7`;
 * - 27 entidades de porta (100GE/40GE/GigabitEthernet) sob a bateria integrada.
 *
 * Nenhum container `PIC slot` aparece nesta unidade — o que a torna o caso de
 * referência para "conjunto fixo não vira módulo".
 */
function entityRow(partial: Partial<EntityMibRow> & { index: string }): EntityMibRow {
  return { ...emptyEntityMibRow(partial.index), ...partial };
}

export const NE40E_M2K_B_ENTITY_ROWS: EntityMibRow[] = [
  entityRow({ index: '16777216', descr: 'NE40E-M2K-B frame', containedIn: '0', physicalClass: '3', parentRelPos: '1', name: 'NE40E-M2K-B frame', isFru: '2' }),
  entityRow({ index: '16973824', descr: 'IPU slot 3', containedIn: '16777216', physicalClass: '5', parentRelPos: '3', name: 'IPU slot 3', isFru: '2' }),
  entityRow({ index: '16973825', descr: 'Integration Processing Unit', containedIn: '16973824', physicalClass: '9', parentRelPos: '1', name: 'IPU 3', modelName: 'CR5B0BKP0393', isFru: '2', mfgName: 'Huawei' }),
  entityRow({ index: '16973826', descr: '4-Port 100GBase-QSFP28 + 10-Port 10GBase-X-SFP+ + 10-Port 1000Base-X-SFP', containedIn: '16973825', physicalClass: '9', parentRelPos: '3', name: 'CX68E4NLAXF0 0/3', modelName: 'CX68E4NLAXF0', isFru: '2' }),
  entityRow({ index: '16974080', descr: 'CFCARD slot 3/0', containedIn: '16973825', physicalClass: '5', parentRelPos: '61', name: 'CFCARD slot 3/0', isFru: '2' }),
  entityRow({ index: '16978176', descr: 'CFCARD 3/0', containedIn: '16974080', physicalClass: '9', parentRelPos: '0', name: 'CFCARD 3/0', isFru: '1' }),
  entityRow({ index: '16978177', descr: '40Gb/s-115nm-Unknown or unspecified-5m(cable)', containedIn: '16973826', physicalClass: '10', parentRelPos: '0', name: '100GE0/3/0', isFru: '2', mfgName: 'CISCO' }),
  entityRow({ index: '16978178', descr: '40GE0/3/1', containedIn: '16973826', physicalClass: '10', parentRelPos: '1', name: '40GE0/3/1', isFru: '2' }),
  entityRow({ index: '16978179', descr: '40GE0/3/2', containedIn: '16973826', physicalClass: '10', parentRelPos: '2', name: '40GE0/3/2', isFru: '2' }),
  entityRow({ index: '16978180', descr: '40GE0/3/3', containedIn: '16973826', physicalClass: '10', parentRelPos: '3', name: '40GE0/3/3', isFru: '2' }),
  entityRow({ index: '16978181', descr: 'GigabitEthernet0/3/4', containedIn: '16973826', physicalClass: '10', parentRelPos: '4', name: 'GigabitEthernet0/3/4', isFru: '2' }),
  entityRow({ index: '16978182', descr: '10300Mb/s-850nm-LC-80m(0.05mm)-20m(0.0625mm)-300m(0.05mm)', containedIn: '16973826', physicalClass: '10', parentRelPos: '5', name: 'GigabitEthernet0/3/5', isFru: '2', mfgName: 'OEM' }),
  entityRow({ index: '16978183', descr: '10300Mb/s-850nm-LC-80m(0.05mm)-20m(0.0625mm)-300m(0.05mm)', containedIn: '16973826', physicalClass: '10', parentRelPos: '6', name: 'GigabitEthernet0/3/6', isFru: '2', mfgName: 'OEM' }),
  entityRow({ index: '16978184', descr: '10300Mb/s-850nm-LC-80m(0.05mm)-20m(0.0625mm)-300m(0.05mm)', containedIn: '16973826', physicalClass: '10', parentRelPos: '7', name: 'GigabitEthernet0/3/7', isFru: '2', mfgName: 'OEM' }),
  entityRow({ index: '16978185', descr: '10300Mb/s-850nm-LC-80m(0.05mm)-20m(0.0625mm)-300m(0.05mm)', containedIn: '16973826', physicalClass: '10', parentRelPos: '8', name: 'GigabitEthernet0/3/8', isFru: '2', mfgName: 'OEM' }),
  entityRow({ index: '16978186', descr: '10300Mb/s-850nm-LC-80m(0.05mm)-20m(0.0625mm)-300m(0.05mm)', containedIn: '16973826', physicalClass: '10', parentRelPos: '9', name: 'GigabitEthernet0/3/9', isFru: '2', mfgName: 'OEM' }),
  entityRow({ index: '16978187', descr: '10300Mb/s-850nm-LC-80m(0.05mm)-20m(0.0625mm)-300m(0.05mm)', containedIn: '16973826', physicalClass: '10', parentRelPos: '10', name: 'GigabitEthernet0/3/10', isFru: '2', mfgName: 'OEM' }),
  entityRow({ index: '16978188', descr: '10300Mb/s-850nm-LC-80m(0.05mm)-20m(0.0625mm)-300m(0.05mm)', containedIn: '16973826', physicalClass: '10', parentRelPos: '11', name: 'GigabitEthernet0/3/11', isFru: '2', mfgName: 'OEM' }),
  entityRow({ index: '16978189', descr: '10300Mb/s-850nm-LC-80m(0.05mm)-20m(0.0625mm)-300m(0.05mm)', containedIn: '16973826', physicalClass: '10', parentRelPos: '12', name: 'GigabitEthernet0/3/12', isFru: '2', mfgName: 'OEM' }),
  entityRow({ index: '16978190', descr: '10300Mb/s-850nm-LC-80m(0.05mm)-20m(0.0625mm)-300m(0.05mm)', containedIn: '16973826', physicalClass: '10', parentRelPos: '13', name: 'GigabitEthernet0/3/13', isFru: '2', mfgName: 'OEM' }),
  entityRow({ index: '16978191', descr: 'GigabitEthernet0/3/14', containedIn: '16973826', physicalClass: '10', parentRelPos: '14', name: 'GigabitEthernet0/3/14', isFru: '2' }),
  entityRow({ index: '16978192', descr: 'GigabitEthernet0/3/15', containedIn: '16973826', physicalClass: '10', parentRelPos: '15', name: 'GigabitEthernet0/3/15', isFru: '2' }),
  entityRow({ index: '16978193', descr: 'GigabitEthernet0/3/16', containedIn: '16973826', physicalClass: '10', parentRelPos: '16', name: 'GigabitEthernet0/3/16', isFru: '2' }),
  entityRow({ index: '16978194', descr: 'GigabitEthernet0/3/17', containedIn: '16973826', physicalClass: '10', parentRelPos: '17', name: 'GigabitEthernet0/3/17', isFru: '2' }),
  entityRow({ index: '16978195', descr: 'GigabitEthernet0/3/18', containedIn: '16973826', physicalClass: '10', parentRelPos: '18', name: 'GigabitEthernet0/3/18', isFru: '2' }),
  entityRow({ index: '16978196', descr: 'GigabitEthernet0/3/19', containedIn: '16973826', physicalClass: '10', parentRelPos: '19', name: 'GigabitEthernet0/3/19', isFru: '2' }),
  entityRow({ index: '16978197', descr: 'GigabitEthernet0/3/20', containedIn: '16973826', physicalClass: '10', parentRelPos: '20', name: 'GigabitEthernet0/3/20', isFru: '2' }),
  entityRow({ index: '16978198', descr: 'GigabitEthernet0/3/21', containedIn: '16973826', physicalClass: '10', parentRelPos: '21', name: 'GigabitEthernet0/3/21', isFru: '2' }),
  entityRow({ index: '16978199', descr: 'GigabitEthernet0/3/22', containedIn: '16973826', physicalClass: '10', parentRelPos: '22', name: 'GigabitEthernet0/3/22', isFru: '2' }),
  entityRow({ index: '16978200', descr: 'GigabitEthernet0/3/23', containedIn: '16973826', physicalClass: '10', parentRelPos: '23', name: 'GigabitEthernet0/3/23', isFru: '2' }),
  entityRow({ index: '16978689', descr: 'GigabitEthernet3/2/0', containedIn: '16973825', physicalClass: '10', parentRelPos: '6', name: 'GigabitEthernet3/2/0', isFru: '2' }),
  entityRow({ index: '16978690', descr: 'GigabitEthernet3/2/1', containedIn: '16973825', physicalClass: '10', parentRelPos: '7', name: 'GigabitEthernet3/2/1', isFru: '2' }),
  entityRow({ index: '16982273', descr: 'GigabitEthernet0/0/0', containedIn: '16973825', physicalClass: '10', parentRelPos: '0', name: 'GigabitEthernet0/0/0', isFru: '2' }),
  entityRow({ index: '17039360', descr: 'POWER slot 4', containedIn: '16777216', physicalClass: '5', parentRelPos: '4', name: 'POWER slot 4', isFru: '2' }),
  entityRow({ index: '17039361', descr: 'CR51PSUF2,DC Power Supply Unit', containedIn: '17039360', physicalClass: '6', parentRelPos: '1', name: 'POWER 4', isFru: '1', mfgName: 'Huawei' }),
  entityRow({ index: '17104896', descr: 'POWER slot 5', containedIn: '16777216', physicalClass: '5', parentRelPos: '5', name: 'POWER slot 5', isFru: '2' }),
  entityRow({ index: '17104897', descr: 'CR51PSUF2,DC Power Supply Unit', containedIn: '17104896', physicalClass: '6', parentRelPos: '1', name: 'POWER 5', isFru: '1', mfgName: 'Huawei' }),
  entityRow({ index: '17170432', descr: 'FAN slot 6', containedIn: '16777216', physicalClass: '5', parentRelPos: '6', name: 'FAN slot 6', isFru: '2' }),
  entityRow({ index: '17170433', descr: 'Function Module,NE40E,CR5M0M2HBX70,Fan Box', containedIn: '17170432', physicalClass: '7', parentRelPos: '1', name: 'FAN 6', isFru: '1', mfgName: 'Huawei' }),
  entityRow({ index: '17235968', descr: 'CLK slot 7', containedIn: '16777216', physicalClass: '5', parentRelPos: '7', name: 'CLK slot 7', isFru: '2' }),
  entityRow({ index: '17235969', descr: 'CLK 7', containedIn: '17235968', physicalClass: '9', parentRelPos: '1', name: 'CLK 7', isFru: '2' }),
];
