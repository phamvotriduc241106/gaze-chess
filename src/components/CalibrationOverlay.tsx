import type { ValidationMetrics } from '../gaze/Calibration';

export type CalibrationUiPhase =
  | 'idle'
  | 'instructions'
  | 'collecting_train'
  | 'collecting_validation'
  | 'result_passed'
  | 'result_failed';

export interface ActiveTargetVisual {
  label: string;
  xPx: number;
  yPx: number;
  stage: 'stabilizing' | 'collecting';
  progress: number;
  validSamplesCount: number;
  requiredSamples: number;
  stepIndex: number;
  totalSteps: number;
  passNumber?: 1 | 2;
}

interface CalibrationOverlayProps {
  phase: CalibrationUiPhase;
  activeTarget: ActiveTargetVisual | null;
  validationMetrics: ValidationMetrics | null;
  errorMessage: string | null;
  onStartCollection: () => void;
  onCancel: () => void;
  onAcceptAndPlay: () => void;
  onUsePrecisionMode: () => void;
}

export function CalibrationOverlay({
  phase,
  activeTarget,
  validationMetrics,
  errorMessage,
  onStartCollection,
  onCancel,
  onAcceptAndPlay,
  onUsePrecisionMode,
}: CalibrationOverlayProps) {
  if (phase === 'idle') return null;

  return (
    <div
      className="calibration-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Gaze Calibration"
      data-testid="calibration-overlay"
    >
      {phase === 'instructions' && (
        <div className="calibration-card">
          <h2>16-Point Gaze Calibration (2 Passes)</h2>
          <p>
            Look steadily at each target dot without moving your head excessively. Each point waits{' '}
            <strong className="mono">400 ms</strong> to stabilize, then collects at least{' '}
            <strong className="mono">15</strong> valid frames over{' '}
            <strong className="mono">1,000 ms</strong> (~45 s total), followed by a 16-square
            validation check.
          </p>
          {errorMessage && (
            <div className="alert alert--error" role="alert">
              {errorMessage}
            </div>
          )}
          <div className="button-row">
            <button
              type="button"
              className="btn btn--primary"
              onClick={onStartCollection}
              data-testid="begin-calibration-btn"
            >
              Begin Calibration
            </button>
            <button
              type="button"
              className="btn btn--secondary"
              onClick={onCancel}
              data-testid="cancel-calibration-btn"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {(phase === 'collecting_train' || phase === 'collecting_validation') && activeTarget && (
        <>
          <div className="calibration-hud mono">
            <span>
              {phase === 'collecting_train'
                ? `Training Pass ${activeTarget.passNumber ?? 1}/2`
                : 'Validation Check'}
            </span>
            <span>
              Target {activeTarget.stepIndex + 1}/{activeTarget.totalSteps} ({activeTarget.label})
            </span>
            <span>
              {activeTarget.stage === 'stabilizing' ? 'Stabilizing (400 ms)…' : 'Collecting…'}
            </span>
            <span>
              Samples: {activeTarget.validSamplesCount}/{activeTarget.requiredSamples}
            </span>
            <button
              type="button"
              className="btn btn--secondary btn--xs"
              onClick={onCancel}
              data-testid="abort-calibration-btn"
            >
              Abort
            </button>
          </div>

          <div
            className={`calibration-target calibration-target--${activeTarget.stage}`}
            style={{
              left: `${activeTarget.xPx}px`,
              top: `${activeTarget.yPx}px`,
            }}
            data-testid="calibration-target"
          >
            <svg width="56" height="56" viewBox="0 0 56 56">
              <circle cx="28" cy="28" r="22" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="4" />
              <circle
                cx="28"
                cy="28"
                r="22"
                fill="none"
                stroke="currentColor"
                strokeWidth="4"
                strokeDasharray={2 * Math.PI * 22}
                strokeDashoffset={2 * Math.PI * 22 * (1 - activeTarget.progress)}
                transform="rotate(-90 28 28)"
              />
              <circle cx="28" cy="28" r="6" fill="currentColor" />
            </svg>
          </div>
        </>
      )}

      {(phase === 'result_passed' || phase === 'result_failed') && validationMetrics && (
        <div className="calibration-card" data-testid="calibration-result-card">
          <h2>
            {validationMetrics.passed
              ? 'Calibration Passed'
              : 'Calibration Below Direct-Control Target'}
          </h2>

          <div className="metrics-grid mono">
            <div className="metric-box">
              <span className="metric-label">Square Accuracy</span>
              <span className="metric-value" data-testid="val-accuracy">
                {(validationMetrics.classificationRate * 100).toFixed(1)}%
              </span>
              <span className="metric-target">Target ≥ 80.0%</span>
            </div>
            <div className="metric-box">
              <span className="metric-label">Median Error</span>
              <span className="metric-value" data-testid="val-median-sq">
                {Number.isFinite(validationMetrics.medianErrorSquareWidths)
                  ? `${validationMetrics.medianErrorSquareWidths.toFixed(2)} sq (${Math.round(validationMetrics.medianErrorPx)} px)`
                  : 'N/A'}
              </span>
              <span className="metric-target">Target ≤ 0.35 sq</span>
            </div>
            <div className="metric-box">
              <span className="metric-label">P90 Error</span>
              <span className="metric-value" data-testid="val-p90-sq">
                {Number.isFinite(validationMetrics.p90ErrorSquareWidths)
                  ? `${validationMetrics.p90ErrorSquareWidths.toFixed(2)} sq (${Math.round(validationMetrics.p90ErrorPx)} px)`
                  : 'N/A'}
              </span>
              <span className="metric-target">Target ≤ 0.75 sq</span>
            </div>
            <div className="metric-box">
              <span className="metric-label">MAE / RMSE</span>
              <span className="metric-value">
                {Number.isFinite(validationMetrics.meanAbsoluteErrorPx)
                  ? `${Math.round(validationMetrics.meanAbsoluteErrorPx)} / ${Math.round(validationMetrics.rmsePx)} px`
                  : 'N/A'}
              </span>
              <span className="metric-target">16 validation squares</span>
            </div>
          </div>

          {!validationMetrics.passed && (
            <div className="alert alert--warning" role="alert">
              <strong>Direct 64-square gaze control disabled:</strong>{' '}
              {validationMetrics.failureReasons.join(' ')} You can recalibrate or switch to
              Precision-Assistance Mode (160×160 px enlarged quadrants).
            </div>
          )}

          <div className="button-row">
            {validationMetrics.passed ? (
              <button
                type="button"
                className="btn btn--primary"
                onClick={onAcceptAndPlay}
                data-testid="accept-calibration-btn"
              >
                Enable Gaze Control
              </button>
            ) : (
              <button
                type="button"
                className="btn btn--primary"
                onClick={onUsePrecisionMode}
                data-testid="enable-precision-btn"
              >
                Use Precision-Assistance Mode
              </button>
            )}
            <button
              type="button"
              className="btn btn--secondary"
              onClick={onStartCollection}
              data-testid="recalibrate-btn"
            >
              Recalibrate
            </button>
            <button
              type="button"
              className="btn btn--secondary"
              onClick={onCancel}
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
