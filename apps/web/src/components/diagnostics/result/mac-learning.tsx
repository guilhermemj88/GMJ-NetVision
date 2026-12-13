'use client';

import type { VsiDiagnosticEvidence, VsiMacEndpointTable, VsiMacLearning } from '@gmj/shared';
import {
  MAC_RELATION_LABEL,
  MAC_SOURCE_LABEL,
  MAC_STATE_LABEL,
  macComparisonSummary,
  macCountLabel,
  macNoInconsistencyText,
  macStateTone,
  macSyntaxLabel,
} from './mac-model';
import styles from './result-view.module.css';

function EndpointColumn({
  table,
  evidence,
  onOpenEvidence,
}: {
  table: VsiMacEndpointTable;
  evidence: VsiDiagnosticEvidence[];
  onOpenEvidence: (item: VsiDiagnosticEvidence) => void;
}) {
  const raw = table.evidenceId ? evidence.find((item) => item.id === table.evidenceId) : undefined;
  const tone = macStateTone(table.state);
  // Colunas opcionais aparecem somente quando o equipamento realmente informou o dado.
  const withVlan = table.entries.some((entry) => entry.vlan);
  const withAge = table.entries.some((entry) => entry.ageSeconds !== null);
  return (
    <div className={styles.compareColumn} data-testid={`mac-${table.role.toLowerCase()}`}>
      <h5 className={styles.compareTitle}>
        {table.role === 'LOCAL' ? 'PE local' : 'PE remoto'} · {table.name}
      </h5>
      <div className={styles.checkHead}>
        <span className={`${styles.chip} ${styles[`chip_${tone}`]}`}>{MAC_STATE_LABEL[table.state]}</span>
        <strong>{macCountLabel(table)}</strong>
      </div>
      <p className={styles.checkMessage}>{table.message}</p>
      {macSyntaxLabel(table) ? (
        <p className={styles.probeNote} data-testid="mac-syntax-note">
          {macSyntaxLabel(table)}
        </p>
      ) : null}
      <p className={styles.probeMeta}>
        Comando:{' '}
        {table.command ? <code>{table.command}</code> : <em>nenhum comando enviado a este PE</em>}
        {raw ? (
          <>
            {' · '}
            <button type="button" className={styles.evidenceItem} onClick={() => onOpenEvidence(raw)}>
              abrir saída bruta
            </button>
          </>
        ) : null}
      </p>
      {table.bySource.length > 0 ? (
        <table className={styles.peersTable} aria-label={`Origem do aprendizado — ${table.name}`}>
          <thead>
            <tr>
              <th>Aprendido de (Learned-From)</th>
              <th>Natureza</th>
              <th>MACs</th>
            </tr>
          </thead>
          <tbody>
            {table.bySource.map((row) => (
              <tr key={`${row.source}-${row.learnedFrom}`}>
                <td>{row.learnedFrom}</td>
                <td>{MAC_SOURCE_LABEL[row.source]}</td>
                <td>{row.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {table.entries.length > 0 ? (
        <details>
          <summary>
            Tabela MAC ({table.entries.length}
            {table.entriesCapped ? ` de ${table.parsedCount}; demais na saída bruta` : ''})
          </summary>
          <div className={styles.macScroll}>
            <table className={styles.peersTable} aria-label={`Tabela MAC — ${table.name}`}>
              <thead>
                <tr>
                  <th>MAC</th>
                  <th>Learned-From</th>
                  {withVlan ? <th>VLAN</th> : null}
                  <th>Natureza</th>
                  <th>Tipo</th>
                  {withAge ? <th>Idade (s)</th> : null}
                </tr>
              </thead>
              <tbody>
                {table.entries.map((entry, index) => (
                  <tr key={`${entry.mac}-${index}`}>
                    <td>
                      <code>{entry.mac}</code>
                    </td>
                    <td>{entry.learnedFrom}</td>
                    {withVlan ? <td>{entry.vlan ?? '—'}</td> : null}
                    <td>{MAC_SOURCE_LABEL[entry.source]}</td>
                    <td>{entry.type}</td>
                    {withAge ? <td>{entry.ageSeconds ?? '—'}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {withVlan && withAge ? null : (
            <p className={styles.probeNote}>
              Não informado pelo equipamento nesta tabela: {[withVlan ? null : 'VLAN', withAge ? null : 'idade'].filter(Boolean).join(' e ')}.
            </p>
          )}
        </details>
      ) : null}
    </div>
  );
}

/** Seção "Aprendizado MAC — VSI": PE local, PE remoto, comparação e evidências; só apresenta o que o backend entregou. */
export function MacLearningPanel({
  mac,
  evidence,
  onOpenEvidence,
}: {
  mac: VsiMacLearning;
  evidence: VsiDiagnosticEvidence[];
  onOpenEvidence: (item: VsiDiagnosticEvidence) => void;
}) {
  const c = mac.comparison;
  return (
    <>
      <p className={styles.empty}>
        Somente a tabela MAC da VSI <code>{mac.vsiName}</code> (<code>display mac-address vsi</code>), em PEs
        autorizados, apenas leitura. Ausência de MAC, tabela vazia, timeout ou resposta truncada não indicam
        falha do circuito.
      </p>
      <div className={styles.compare}>
        {mac.endpoints.map((table) => (
          <EndpointColumn
            key={table.hostId}
            table={table}
            evidence={evidence}
            onOpenEvidence={onOpenEvidence}
          />
        ))}
      </div>

      <div className={styles.compareColumn} data-testid="mac-comparison">
        <h5 className={styles.compareTitle}>Comparação entre os PEs</h5>
        <p className={styles.checkMessage}>{macComparisonSummary(c)}</p>
        {c.inconsistencies.length > 0 ? (
          <ul className={styles.limitationList} aria-label="Possíveis inconsistências MAC">
            {c.inconsistencies.map((item) => (
              <li key={`${item.code}-${item.mac}`}>{item.message}</li>
            ))}
          </ul>
        ) : c.state === 'COMPARED' ? (
          <p className={styles.empty}>{macNoInconsistencyText(c)}</p>
        ) : null}
        {c.commonEntries.length > 0 ? (
          <details>
            <summary>
              MACs em comum ({c.commonEntries.length}
              {c.commonEntriesCapped ? ` de ${c.common}` : ''})
            </summary>
            <div className={styles.macScroll}>
              <table className={styles.peersTable} aria-label="MACs em comum">
                <thead>
                  <tr>
                    <th>MAC</th>
                    <th>PE local</th>
                    <th>PE remoto</th>
                    <th>Relação</th>
                  </tr>
                </thead>
                <tbody>
                  {c.commonEntries.map((entry) => (
                    <tr key={entry.mac}>
                      <td>
                        <code>{entry.mac}</code>
                      </td>
                      <td>
                        {MAC_SOURCE_LABEL[entry.local.source]} · {entry.local.learnedFrom}
                      </td>
                      <td>
                        {MAC_SOURCE_LABEL[entry.remote.source]} · {entry.remote.learnedFrom}
                      </td>
                      <td>{MAC_RELATION_LABEL[entry.relation]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        ) : null}
        {c.notes.length > 0 ? (
          <ul className={styles.limitationList}>
            {c.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </>
  );
}
