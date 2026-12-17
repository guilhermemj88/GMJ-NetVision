'use client';

import { useState } from 'react';
import { FileUp } from 'lucide-react';
import { CHART_DASHBOARD_STORAGE_LIMITS, parseChartDashboardImport, type ChartDashboardDefinition, type ChartDashboardIssue } from '@gmj/shared';
import { ChartsDialog } from './charts-dialog';
import { ChartLayoutMiniature } from './chart-layout-miniature';

export interface ChartImportDialogProps {
  onClose: () => void;
  /** Abre a definição validada como rascunho (nada é gravado aqui). */
  onOpen: (dashboard: ChartDashboardDefinition) => void;
}

const MAX_KIB = CHART_DASHBOARD_STORAGE_LIMITS.maxImportBytes / 1024;

/**
 * Importação de JSON (arquivo ou colagem). Todo conteúdo é NÃO confiável: limite de tamanho antes de ler/parsear,
 * envelope estrito e o mesmo validador do servidor. As mensagens nunca reproduzem o conteúdo recebido.
 */
export function ChartImportDialog({ onClose, onOpen }: ChartImportDialogProps) {
  const [text, setText] = useState('');
  const [issues, setIssues] = useState<ChartDashboardIssue[]>([]);
  const [valid, setValid] = useState<ChartDashboardDefinition | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const check = (value: string) => {
    const result = parseChartDashboardImport(value);
    if (result.ok) {
      setValid(result.dashboard);
      setIssues([]);
    } else {
      setValid(null);
      setIssues(result.issues.slice(0, 30));
    }
  };

  const readFile = async (file: File | undefined) => {
    setFileError(null);
    setValid(null);
    setIssues([]);
    if (!file) return;
    if (file.size > CHART_DASHBOARD_STORAGE_LIMITS.maxImportBytes) {
      setFileError(`Arquivo maior que ${MAX_KIB} KiB.`);
      return;
    }
    const content = await file.text();
    setText(content);
    check(content);
  };

  return (
    <ChartsDialog
      title="Importar dashboard (JSON)"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="charts-button" onClick={onClose}>Cancelar</button>
          <button type="button" className="charts-button" onClick={() => check(text)} disabled={!text.trim()}>Validar</button>
          <button type="button" className="charts-button charts-button--primary" disabled={!valid} onClick={() => valid && onOpen(valid)}>
            Abrir como rascunho
          </button>
        </>
      }
    >
      <p className="charts-dialog__hint">
        Aceita uma exportação do NetVision ou a definição pura. O conteúdo é validado e aberto como <strong>rascunho</strong>: nada é guardado até
        confirmar. Limite: {MAX_KIB} KiB. Não há SQL nem configuração de rede neste formato.
      </p>
      <label className="charts-field">
        <span>Arquivo</span>
        <input type="file" accept="application/json,.json" aria-label="Arquivo JSON" onChange={(event) => void readFile(event.target.files?.[0])} />
      </label>
      <label className="charts-field">
        <span>ou cole o JSON</span>
        <textarea
          aria-label="JSON do dashboard"
          rows={9}
          spellCheck={false}
          value={text}
          maxLength={CHART_DASHBOARD_STORAGE_LIMITS.maxImportBytes}
          onChange={(event) => {
            setText(event.target.value);
            setValid(null);
            setIssues([]);
          }}
        />
      </label>
      {fileError && <p className="charts-notice charts-notice--warn" role="alert">{fileError}</p>}
      {issues.length > 0 && (
        <div className="charts-issues" role="alert">
          <strong>{issues.length} problema(s) — nada foi importado</strong>
          <ul>
            {issues.map((issue, index) => (
              <li key={`${issue.path}-${index}`}><code>{issue.path}</code> {issue.message}</li>
            ))}
          </ul>
        </div>
      )}
      {valid && (
        <div className="charts-import-ok" role="status">
          <FileUp size={14} />
          <div>
            <strong>{valid.title}</strong>
            <span>{valid.panels.length} painéis · {valid.variables.length} variáveis · válido</span>
          </div>
          <ChartLayoutMiniature panels={valid.panels} />
        </div>
      )}
    </ChartsDialog>
  );
}
