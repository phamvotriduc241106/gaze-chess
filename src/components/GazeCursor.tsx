interface GazeCursorProps {
  x: number | null;
  y: number | null;
  visible: boolean;
  dwellProgress: number;
  qualityLevel: 'Good' | 'Unstable' | 'Lost';
}

export function GazeCursor({
  x,
  y,
  visible,
  dwellProgress,
  qualityLevel,
}: GazeCursorProps) {
  if (!visible || x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }

  const radius = 16;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(1, dwellProgress));
  const strokeDashoffset = circumference * (1 - clamped);

  return (
    <div
      className={`gaze-cursor gaze-cursor--${qualityLevel.toLowerCase()}`}
      style={{
        transform: `translate3d(${x - 20}px, ${y - 20}px, 0)`,
      }}
      data-testid="gaze-cursor"
      aria-hidden="true"
    >
      <svg width="40" height="40" viewBox="0 0 40 40">
        <circle
          cx="20"
          cy="20"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.25"
          strokeWidth="3"
        />
        {clamped > 0 && (
          <circle
            cx="20"
            cy="20"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="3.5"
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            strokeLinecap="round"
            transform="rotate(-90 20 20)"
          />
        )}
        <circle cx="20" cy="20" r="3.5" fill="currentColor" />
      </svg>
    </div>
  );
}
