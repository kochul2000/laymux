// ADR-0397. 기존 ResizeObserver 결과를 재사용해 상태 보고 때 레이아웃을 다시 읽지 않는다.
let terminals = 0;
let visibleTerminals = 0;

export function observeTerminalRender() {
  terminals++;
  let visible = false;
  let disposed = false;
  return {
    setVisible(next: boolean) {
      if (disposed || next === visible) return;
      visible = next;
      visibleTerminals += visible ? 1 : -1;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      terminals--;
      if (visible) visibleTerminals--;
    },
  };
}

// 현재 초와 직전 59초. 동시에 많은 컨텍스트를 잃어도 초당 한 칸만 쓴다.
const WINDOW_SECONDS = 60;
const losses = new Map<number, number>();

function currentSecond() {
  const second = Math.floor(performance.now() / 1_000);
  for (const at of losses.keys()) {
    if (second - at >= WINDOW_SECONDS) losses.delete(at);
    else break;
  }
  return second;
}

export function recordWebglContextLoss() {
  const second = currentSecond();
  losses.set(second, (losses.get(second) ?? 0) + 1);
}

export function terminalRenderMetrics() {
  currentSecond();
  let webglLosses60s = 0;
  for (const count of losses.values()) webglLosses60s += count;
  return { terminals, visibleTerminals, webglLosses60s };
}
