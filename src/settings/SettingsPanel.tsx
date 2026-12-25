import type { AppSettings } from './SettingsStore';

interface SettingsPanelProps {
  settings: AppSettings;
  hasSavedCalibration: boolean;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onEraseCalibration: () => void;
}

export function SettingsPanel({
  settings,
  hasSavedCalibration,
  onUpdateSettings,
  onEraseCalibration,
}: SettingsPanelProps) {
  return (
    <section className="panel" aria-label="Settings & Privacy" data-testid="settings-panel">
      <div className="panel-header">
        <h2>Settings &amp; Privacy</h2>
        <button
          type="button"
          className="btn btn--secondary btn--xs"
          onClick={() =>
            onUpdateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })
          }
          data-testid="theme-toggle-btn"
        >
          Theme: {settings.theme === 'dark' ? 'Dark' : 'Light'}
        </button>
      </div>

      <div className="settings-list">
        <label className="toggle-row">
          <input
            type="checkbox"
            checked={settings.precisionAssistanceMode}
            onChange={(e) =>
              onUpdateSettings({ precisionAssistanceMode: e.target.checked })
            }
            data-testid="precision-mode-toggle"
          />
          <span>Precision-Assistance Mode (4-quadrant 160px zoom)</span>
        </label>

        <label className="toggle-row">
          <input
            type="checkbox"
            checked={settings.fastTwoStageMode}
            onChange={(e) => onUpdateSettings({ fastTwoStageMode: e.target.checked })}
            data-testid="fast-mode-toggle"
          />
          <span>Fast 2-Stage Dwell (skip Confirm button)</span>
        </label>

        <label className="toggle-row">
          <input
            type="checkbox"
            checked={settings.longBlinkConfirmEnabled}
            onChange={(e) =>
              onUpdateSettings({ longBlinkConfirmEnabled: e.target.checked })
            }
            data-testid="long-blink-toggle"
          />
          <span>Deliberate Long-Blink Confirmation (400–800 ms)</span>
        </label>

        <div className="timing-grid mono">
          <label>
            <span>Source Dwell (ms)</span>
            <input
              type="number"
              min={200}
              max={2000}
              step={50}
              value={settings.timings.sourceSelectMs}
              onChange={(e) =>
                onUpdateSettings({
                  timings: {
                    ...settings.timings,
                    sourceSelectMs: Math.max(200, Number(e.target.value) || 650),
                  },
                })
              }
            />
          </label>
          <label>
            <span>Dest Dwell (ms)</span>
            <input
              type="number"
              min={200}
              max={2500}
              step={50}
              value={settings.timings.destinationSelectMs}
              onChange={(e) =>
                onUpdateSettings({
                  timings: {
                    ...settings.timings,
                    destinationSelectMs: Math.max(200, Number(e.target.value) || 900),
                  },
                })
              }
            />
          </label>
          <label>
            <span>Confirm Dwell (ms)</span>
            <input
              type="number"
              min={200}
              max={2000}
              step={50}
              value={settings.timings.confirmMoveMs}
              onChange={(e) =>
                onUpdateSettings({
                  timings: {
                    ...settings.timings,
                    confirmMoveMs: Math.max(200, Number(e.target.value) || 600),
                  },
                })
              }
            />
          </label>
          <label>
            <span>Blink Threshold</span>
            <input
              type="number"
              min={0.35}
              max={0.95}
              step={0.05}
              value={settings.blinkThresholds.closureScoreThreshold}
              onChange={(e) =>
                onUpdateSettings({
                  blinkThresholds: {
                    ...settings.blinkThresholds,
                    closureScoreThreshold: Math.min(
                      0.95,
                      Math.max(0.35, Number(e.target.value) || 0.65),
                    ),
                  },
                })
              }
            />
          </label>
        </div>

        <div className="privacy-box">
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={settings.persistCalibrationConsent}
              onChange={(e) =>
                onUpdateSettings({ persistCalibrationConsent: e.target.checked })
              }
              data-testid="persist-calibration-toggle"
            />
            <span>Save calibration weights locally (in-memory only by default)</span>
          </label>
          <div className="privacy-actions">
            <span className="muted-text">
              100% local processing · Zero frames/landmarks stored
            </span>
            <button
              type="button"
              className="btn btn--secondary btn--xs"
              onClick={onEraseCalibration}
              disabled={!hasSavedCalibration}
              data-testid="erase-calibration-btn"
            >
              Erase Calibration
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
