import { memo } from "react";

const DEFAULT_WIDTH = 18;
const DEFAULT_HEIGHT = 12;

interface PaneRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface PaneMinimapProps {
  panes: PaneRect[];
  highlightIndex: number;
  width?: number;
  height?: number;
}

function sameMinimap(prev: PaneMinimapProps, next: PaneMinimapProps) {
  if (
    prev.highlightIndex !== next.highlightIndex ||
    (prev.width ?? DEFAULT_WIDTH) !== (next.width ?? DEFAULT_WIDTH) ||
    (prev.height ?? DEFAULT_HEIGHT) !== (next.height ?? DEFAULT_HEIGHT)
  )
    return false;
  // 평소에는 모든 행이 같은 슬롯 배열을 공유한다. 레이어 변경 등으로
  // 배열만 교체됐을 때도 슬롯 순서와 도형이 같으면 SVG를 재사용한다.
  if (prev.panes === next.panes) return true;
  return (
    prev.panes.length === next.panes.length &&
    prev.panes.every(({ x, y, w, h }, i) => {
      const pane = next.panes[i];
      return x === pane.x && y === pane.y && w === pane.w && h === pane.h;
    })
  );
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
