import type { Ma5800BoardProfile } from './ma5800-technical';
import type { PanelLayout } from './physical-panel-layout';
import { modulePortAnchorPx } from './modular-chassis-map';

/** Decorative faceplate; all interaction belongs to the existing physical ports. */
export function Ma5800BoardFaceplate({
  profile,
  layout,
  identity,
  refined = false,
}: {
  profile: Ma5800BoardProfile;
  layout: PanelLayout;
  /** Identidade do NetVision (module.model → catálogo → fallback do profile). */
  identity: string;
  /** Refinamentos da fase X15 (ACT + LEDs de porta); X17 mantém o desenho anterior. */
  refined?: boolean;
}) {
  const pon =
    profile.variant === 'gpon' || profile.variant === 'xgspon' || profile.variant === 'pon';
  return (
    <div className="ma5800-board-faceplate" aria-hidden="true">
      <i className="ma5800-board-screw" />
      <div className="ma5800-board-identity">
        <strong>{identity}</strong>
        <small>{profile.label}</small>
        <span className="ma5800-board-leds">
          <i className={refined ? 'is-run' : undefined} />
          RUN {refined ? <><i className="is-act" />ACT </> : null}
          <i className={refined ? 'is-alm' : undefined} />
          ALM
        </span>
      </div>
      <span className="ma5800-board-port-rail" />
      {layout.connectors.map((port) => {
        const center = modulePortAnchorPx(
          { left: 0, top: 0, width: layout.width, height: layout.gridHeight, scale: 1 },
          port,
        );
        return (
          <span key={port.portId}>
            <span
              className={`ma5800-board-port-label ${pon ? 'is-number' : ''}`}
              style={{
                left: pon ? 4 : 0,
                top: pon ? center.y - 6 : port.y - 16,
                width: pon ? 18 : layout.width,
              }}
            >
              {pon ? (port.portName.match(/\d+$/)?.[0] ?? port.portName) : port.portName}
            </span>
            {refined ? (
              <i
                className="ma5800-board-port-led"
                style={{ left: center.x - port.shape.width / 2 - 5, top: center.y - 2 }}
              />
            ) : null}
          </span>
        );
      })}
      <span className="ma5800-board-ejector">
        <i />
      </span>
    </div>
  );
}
