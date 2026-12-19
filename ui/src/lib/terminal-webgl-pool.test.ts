import type { Terminal } from "@xterm/xterm";
import { WebglAddon } from "@xterm/addon-webgl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalWebglPool } from "./terminal-webgl-pool";
import { recordWebglContextLoss, terminalRenderMetrics } from "./terminal-render-metrics";

vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: vi.fn(
    class {
      dispose = vi.fn();
      onContextLoss = vi.fn();
    },
  ),
}));

function register(pool: TerminalWebglPool, focused = false) {
  const terminal = { loadAddon: vi.fn<(addon: WebglAddon) => void>() };
  const handle = pool.register(terminal as unknown as Terminal, () => focused);
  return {
    ...handle,
    focus: () => {
      focused = true;
    },
    load: terminal.loadAddon,
    addon: () => terminal.loadAddon.mock.calls.at(-1)![0],
  };
}

describe("터미널 WebGL 할당", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("타이머 실행 시점의 포커스가 우선이고 숨김·폐기된 예약은 차례를 소비하지 않는다", () => {
    const pool = new TerminalWebglPool();
    const first = register(pool);
    const hidden = register(pool);
    const closed = register(pool);
    const last = register(pool);
    last.focus();
    vi.advanceTimersByTime(0);
    expect(last.load).toHaveBeenCalledTimes(1);
    hidden.setVisible(false);
    closed.dispose();
    vi.advanceTimersByTime(149);
    expect(first.load).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(first.load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(500);
    expect(hidden.load).not.toHaveBeenCalled();
    expect(closed.load).not.toHaveBeenCalled();
    hidden.setVisible(true);
    vi.advanceTimersByTime(0);
    expect(hidden.load).toHaveBeenCalledTimes(1);
  });

  it("12개가 모두 보이면 새 포커스도 DOM으로 대기하고 빈 자리를 먼저 받는다", () => {
    const pool = new TerminalWebglPool();
    const owners = Array.from({ length: 12 }, () => register(pool));
    vi.runAllTimers();
    const waiting = register(pool);
    const focused = register(pool, true);
    vi.runAllTimers();
    expect(WebglAddon).toHaveBeenCalledTimes(12);
    for (const owner of owners) expect(owner.addon().dispose).not.toHaveBeenCalled();
    owners[0].dispose();
    vi.runAllTimers();
    expect(focused.load).toHaveBeenCalledTimes(1);
    expect(waiting.load).not.toHaveBeenCalled();
  });

  it("압력이 있을 때만 실제 숨김 순서로 회수하고 같은 터미널에 다시 부착한다", () => {
    const pool = new TerminalWebglPool(2);
    const newer = register(pool);
    const older = register(pool);
    vi.runAllTimers();
    const oldAddon = older.addon();
    older.setVisible(false);
    vi.advanceTimersByTime(100);
    newer.setVisible(false);
    vi.advanceTimersByTime(2_000);
    expect(oldAddon.dispose).not.toHaveBeenCalled();
    const demand = register(pool);
    vi.advanceTimersByTime(0);
    expect(oldAddon.dispose).toHaveBeenCalledTimes(1);
    expect(newer.addon().dispose).not.toHaveBeenCalled();
    expect(demand.load).toHaveBeenCalledTimes(1);
    older.setVisible(true);
    vi.advanceTimersByTime(150);
    expect(newer.addon().dispose).toHaveBeenCalledTimes(1);
    expect(older.load).toHaveBeenCalledTimes(2);
    vi.mocked(oldAddon.onContextLoss).mock.calls[0][0]();
    expect(older.addon().dispose).not.toHaveBeenCalled();
    expect(oldAddon.dispose).toHaveBeenCalledTimes(1);
  });

  it("빠른 복귀와 수요 취소는 회수를 취소하고 중복 숨김은 유예를 연장하지 않는다", () => {
    const pool = new TerminalWebglPool(1);
    const owner = register(pool);
    vi.runAllTimers();
    owner.setVisible(false);
    const next = register(pool);
    vi.advanceTimersByTime(999);
    owner.setVisible(true);
    vi.advanceTimersByTime(2_000);
    expect(owner.addon().dispose).not.toHaveBeenCalled();
    expect(owner.load).toHaveBeenCalledTimes(1);
    owner.setVisible(false);
    vi.advanceTimersByTime(500);
    owner.setVisible(false);
    next.setVisible(false);
    vi.advanceTimersByTime(500);
    expect(owner.addon().dispose).not.toHaveBeenCalled();
    next.setVisible(true);
    vi.advanceTimersByTime(0);
    expect(next.load).toHaveBeenCalledTimes(1);
    expect(owner.addon().dispose).toHaveBeenCalledTimes(1);
  });

  it("실제 복구 실패는 다시 할당하지 않고 중복 콜백과 폐기는 한 번만 처리한다", () => {
    const pool = new TerminalWebglPool(1);
    const owner = register(pool);
    const next = register(pool);
    vi.runAllTimers();
    const lost = vi.mocked(owner.addon().onContextLoss).mock.calls[0][0];
    lost();
    lost();
    owner.setVisible(false);
    owner.setVisible(true);
    vi.runAllTimers();
    expect(next.load).toHaveBeenCalledTimes(1);
    expect(owner.load).toHaveBeenCalledTimes(1);
    owner.dispose();
    owner.dispose();
    expect(owner.addon().dispose).toHaveBeenCalledTimes(1);
  });

  it("초기화 실패도 생성 간격을 지키며 슬롯을 반환한다", () => {
    const pool = new TerminalWebglPool(1);
    const first = register(pool);
    first.load.mockImplementation(() => {
      throw new Error("WebGL 초기화 실패");
    });
    const next = register(pool);
    vi.advanceTimersByTime(149);
    expect(first.addon().dispose).toHaveBeenCalledTimes(1);
    expect(next.load).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(next.load).toHaveBeenCalledTimes(1);
  });

  it("캔버스를 먼저 분리해 의도한 컨텍스트 반환을 손실 진단에서 제외한다", () => {
    const pool = new TerminalWebglPool(1);
    const host = document.createElement("div");
    const canvas = host.appendChild(document.createElement("canvas"));
    host.addEventListener("webglcontextlost", recordWebglContextLoss, true);
    const before = terminalRenderMetrics().webglLosses60s;
    const loseContext = vi.fn(() => canvas.dispatchEvent(new Event("webglcontextlost")));
    const gl = {
      canvas,
      isContextLost: () => false,
      getExtension: vi.fn(() => ({ loseContext })),
    };
    const owner = register(pool);
    vi.runAllTimers();
    Object.assign(owner.addon(), { _renderer: { _gl: gl } });
    vi.mocked(owner.addon().dispose).mockImplementation(() => canvas.remove());
    owner.setVisible(false);
    register(pool);
    vi.runAllTimers();
    expect(gl.getExtension).toHaveBeenCalledWith("WEBGL_lose_context");
    expect(loseContext).toHaveBeenCalledTimes(1);
    expect(terminalRenderMetrics().webglLosses60s).toBe(before);
  });

  it("ResizeObserver 전 display:none 전환도 회수를 일으키지 않는다", () => {
    const pool = new TerminalWebglPool(1);
    const owner = register(pool);
    vi.runAllTimers();
    owner.setVisible(false);
    const host = document.createElement("div");
    const next = { loadAddon: vi.fn(), element: host.appendChild(document.createElement("div")) };
    pool.register(next as unknown as Terminal, () => true);
    vi.advanceTimersByTime(1_001);
    expect(owner.addon().dispose).not.toHaveBeenCalled();
    expect(next.loadAddon).not.toHaveBeenCalled();
    // 한 프레임 안에 복귀하면 ResizeObserver가 다시 알리지 않을 수 있다.
    vi.spyOn(host, "getBoundingClientRect").mockReturnValue({ width: 800, height: 600 } as DOMRect);
    vi.runAllTimers();
    expect(next.loadAddon).toHaveBeenCalledTimes(1);
  });

  it.each(["dispose", "getExtension"])("%s 예외가 다음 생성과 폐기를 막지 않는다", (failure) => {
    const pool = new TerminalWebglPool(1);
    const owner = register(pool);
    vi.runAllTimers();
    const fail = () => {
      throw new Error(failure);
    };
    if (failure === "dispose") vi.mocked(owner.addon().dispose).mockImplementation(fail);
    else {
      const gl = {
        canvas: document.createElement("canvas"),
        isContextLost: () => false,
        getExtension: fail,
      };
      Object.assign(owner.addon(), { _renderer: { _gl: gl } });
    }
    owner.setVisible(false);
    const next = register(pool);
    vi.runAllTimers();
    expect(next.load).toHaveBeenCalledTimes(1);
    next.dispose();
    expect(next.addon().dispose).toHaveBeenCalledTimes(1);
  });

  it("회수 직전 이미 화면에 돌아온 소유자는 ResizeObserver가 늦어도 해제하지 않는다", () => {
    const pool = new TerminalWebglPool(1);
    const host = document.createElement("div");
    const element = host.appendChild(document.createElement("div"));
    vi.spyOn(host, "getBoundingClientRect").mockReturnValue({ width: 800, height: 600 } as DOMRect);
    const terminal = { loadAddon: vi.fn<(addon: WebglAddon) => void>(), element };
    const owner = pool.register(terminal as unknown as Terminal, () => false);
    vi.runAllTimers();
    owner.setVisible(false);
    const next = register(pool);
    vi.advanceTimersByTime(1_001);
    expect(terminal.loadAddon.mock.calls[0][0].dispose).not.toHaveBeenCalled();
    expect(next.load).not.toHaveBeenCalled();
    owner.setVisible(true);
    vi.runAllTimers();
    expect(next.load).not.toHaveBeenCalled();
  });
});
