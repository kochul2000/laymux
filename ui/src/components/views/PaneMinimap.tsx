import { memo } from "react";

const DEFAULT_WIDTH = 18;
const DEFAULT_HEIGHT = 12;

interface PaneRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type PaneLayout = ReadonlyArray<Readonly<PaneRect>>;

interface PaneMinimapProps {
  panes: PaneLayout;
  highlightIndex: number;
  width?: number;
  height?: number;
}

// memo가 이전 배열을 계속 들고 있어도 두 불변 배열의 좌표 비교는 한 번이면 된다.
// 실제로 비교해 일치한 쌍만 공유하고, 어느 쪽도 캐시가 수명을 연장하지 않는다.
const equalLayouts = new WeakMap<PaneLayout, WeakSet<PaneLayout>>();

function sameLayout(prev: PaneLayout, next: PaneLayout) {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  const known = equalLayouts.get(prev);
  if (known?.has(next) || equalLayouts.get(next)?.has(prev)) return true;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h) return false;
  }
  if (known) known.add(next);
  else equalLayouts.set(prev, new WeakSet([next]));
  return true;
}

function sameMinimap(prev: PaneMinimapProps, next: PaneMinimapProps) {
  if (
    prev.highlightIndex !== next.highlightIndex ||
    (prev.width ?? DEFAULT_WIDTH) !== (next.width ?? DEFAULT_WIDTH) ||
    (prev.height ?? DEFAULT_HEIGHT) !== (next.height ?? DEFAULT_HEIGHT)
  )
    return false;
  return sameLayout(prev.panes, next.panes);
}

export const PaneMinimap = memo(function PaneMinimap({
  panes,
  highlightIndex,
  width = DEFAULT_WIDTH,
  height = DEFAULT_HEIGHT,
}: PaneMinimapProps) {
  return (
    <svg
      data-testid="pane-minimap"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      xmlns="http://www.w3.org/2000/svg"
    >
      {/* Pane rects */}
      {panes.map((pane, i) => {
        const isHighlighted = i === highlightIndex;
        return (
          <rect
            key={i}
            data-pane-index={i}
            data-highlighted={isHighlighted ? "true" : "false"}
            x={pane.x * width}
            y={pane.y * height}
            width={pane.w * width}
            height={pane.h * height}
            fill={isHighlighted ? "var(--accent, #89b4fa)" : "var(--bg-surface, #313244)"}
            fillOpacity={isHighlighted ? 0.6 : 0.3}
            stroke="var(--border, #45475a)"
            strokeWidth={0.5}
          />
        );
      })}
      {/* Outer border */}
      <rect
        data-testid="minimap-border"
        x={0}
        y={0}
        width={width}
        height={height}
        fill="none"
        stroke="var(--text-secondary, #a6adc8)"
        strokeWidth={1}
        rx={1}
      />
    </svg>
  );
}, sameMinimap);
