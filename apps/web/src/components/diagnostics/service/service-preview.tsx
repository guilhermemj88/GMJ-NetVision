import { adaptLegacyVsiDiagnostic, type VsiServiceDiagnosis } from '@gmj/shared';
import { vsi1809Result } from '../result/vsi-1809.fixture';
import { vsi3066Fixture, vsi3072Fixture } from './fixtures/vsi-fixtures';
import { VsiServiceDiagnosisView } from './service-view';
import styles from './service-view.module.css';

/**
 * Pagina de desenvolvimento. COMPONENTE DE SERVIDOR de proposito: as fixtures (com nomes reais de
 * equipamentos) ficam so no bundle do servidor e chegam ao navegador apenas como props, quando a
 * rota esta habilitada (`next dev`). Nunca importar `./fixtures` de um arquivo com a diretiva de cliente.
 */
const SCENARIOS: Array<{ id: string; label: string; build: () => VsiServiceDiagnosis }> = [
  { id: '3066', label: '3066 · fixture', build: () => vsi3066Fixture },
  { id: '3072', label: '3072 · fixture', build: () => vsi3072Fixture },
  {
    id: 'legado',
    label: 'Motor legado (caso 1809)',
    build: () => ({
      ...adaptLegacyVsiDiagnostic(vsi1809Result),
      demonstration: {
        label: 'Fixture de desenvolvimento',
        provenance:
          'Resultado do motor legado reconstruído para testes (caso 1809), convertido pelo adaptador. Não contém saída real de equipamento.',
      },
    }),
  },
];

export function VsiServicePreview({ scenario, evidenceId }: { scenario: string; evidenceId: string | null }) {
  const current = SCENARIOS.find((s) => s.id === scenario) ?? SCENARIOS[1]!;
  return (
    <main className={styles.previewPage}>
      <header className={styles.previewBar}>
        <h1>
          Diagnóstico <span>/ VSI · VPLS · pré-visualização DEV</span>
        </h1>
        <nav aria-label="Cenário">
          {SCENARIOS.map((s) => (
            <a key={s.id} href={`?cenario=${s.id}`} aria-current={s.id === current.id ? 'page' : undefined}>
              {s.label}
            </a>
          ))}
        </nav>
      </header>
      <VsiServiceDiagnosisView key={current.id} diagnosis={current.build()} initialEvidenceId={evidenceId} />
    </main>
  );
}
