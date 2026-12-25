import type { PerformanceSnapshot } from '../diagnostics/PerformanceMonitor';
import type { ValidationMetrics } from '../gaze/Calibration';
import type { TrackingQualityReport } from '../gaze/TrackingQuality';
import type { SelectionSnapshot } from '../interaction/SelectionStateMachine';
import type { VisionDelegate } from '../workers/vision.worker';

interface DiagnosticsPanelProps {
  quality: TrackingQualityReport;
  perf: PerformanceSnapshot;
  delegate: VisionDelegate;
  selection: SelectionSnapshot;
  validation: ValidationMetrics | null;
  calibrated: boolean;
  directGazeAllowed: boolean;
  onChangeDelegate: (delegate: VisionDelegate) => void;
}

export function DiagnosticsPanel({
  quality,
  perf,
  delegate,
  selection,
  validation,
  calibrated,
  directGazeAllowed,
  onChangeDelegate,
}: DiagnosticsPanelProps) {
  return (
    <section className="panel" aria-label="Diagnostics" data-testid="diagnostics-panel">
      <div className="panel-header">
        <h2>Diagnostics</h2>
        <span
          className={`quality-badge quality-badge--${quality.level.toLowerCase()}`}
          data-testid="tracking-quality-badge"
        >
          {quality.level}
        </span>
      </div>

      <div className="diag-heuristic-row">
        <span className="mono" data-testid="heuristic-score">
          Heuristic Indicator: {quality.heuristicScore}/100
        </span>
        <span className="heuristic-note">{quality.heuristicLabel}</span>
      </div>

      {quality.reasons.length > 0 && (
        <div className="muted-text">{quality.reasons.join(' · ')}</div>
      )}

      <div className="diag-grid mono">
        <div>
          <span className="diag-label">FSM State</span>
          <span data-testid="fsm-state">{selection.phase}</span>
        </div>
        <div>
          <span className="diag-label">Calibration</span>
          <span>
            {!calibrated
              ? 'Uncalibrated'
              : directGazeAllowed
                ? 'Valid (Direct)'
                : 'Failed (Precision Only)'}
          </span>
        </div>
        <div>
          <span className="diag-label">Vision FPS</span>
          <span>{perf.visionFps.toFixed(1)} FPS</span>
        </div>
        <div>
          <span className="diag-label">UI FPS</span>
          <span>{perf.uiFps.toFixed(0)} FPS</span>
        </div>
        <div>
          <span className="diag-label">Infer Last / P95</span>
          <span>
            {perf.visionLastMs.toFixed(1)} / {perf.visionP95Ms.toFixed(1)} ms
          </span>
        </div>
        <div>
          <span className="diag-label">Processed / Dropped</span>
          <span>
            {perf.processedFrames} / {perf.droppedFrames}
          </span>
        </div>
        <div>
          <span className="diag-label">JS Heap</span>
          <span>{perf.memoryUsedMb !== null ? `${perf.memoryUsedMb} MB` : 'N/A'}</span>
        </div>
        <div>
          <span className="diag-label">MP Delegate</span>
          <select
            className="select-input select-input--inline"
            value={delegate}
            onChange={(e) => onChangeDelegate(e.target.value as VisionDelegate)}
            aria-label="MediaPipe Delegate"
            data-testid="delegate-select"
          >
            <option value="CPU">CPU (XNNPACK)</option>
            <option value="GPU">GPU (WebGL)</option>
          </select>
        </div>
      </div>

      {validation && (
        <div className="diag-val-summary mono">
          Val: {(validation.classificationRate * 100).toFixed(0)}% · Med{' '}
          {Number.isFinite(validation.medianErrorSquareWidths)
            ? `${validation.medianErrorSquareWidths.toFixed(2)}sq`
            : 'N/A'}{' '}
          · P90{' '}
          {Number.isFinite(validation.p90ErrorSquareWidths)
            ? `${validation.p90ErrorSquareWidths.toFixed(2)}sq`
            : 'N/A'}
        </div>
      )}
    </section>
  );
}
