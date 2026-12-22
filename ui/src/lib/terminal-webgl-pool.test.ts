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
  const handle = pool.register(terminal as unknown as Terminal, focused);
  return {
    ...handle,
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
    last.setFocused(true);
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

  it("12개가 모두 보이면 포커스를 얻은 대기자에게만 전경 한 자리를 내준다", () => {
    const pool = new TerminalWebglPool();
    const owners = Array.from({ length: 12 }, () => register(pool));
    vi.runAllTimers();
    const waiting = register(pool);
    const focused = register(pool, true);
    vi.advanceTimersByTime(149);
    expect(focused.load).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(focused.load).toHaveBeenCalledTimes(1);
    expect(waiting.load).not.toHaveBeenCalled();
    expect(owners[0].addon().dispose).toHaveBeenCalledTimes(1);
    for (const owner of owners.slice(1)) expect(owner.addon().dispose).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(WebglAddon).toHaveBeenCalledTimes(13);
  });

  it.each([true, false])("스택 전환은 숨은 레이어를 먼저 교체한다 (focus=%s)", (focused) => {
    const pool = new TerminalWebglPool(2);
    const neighbor = register(pool);
    const prev = register(pool);
    vi.runAllTimers();
    vi.advanceTimersByTime(500);
    const next = register(pool, focused);
    prev.setVisible(false);
    vi.advanceTimersByTime(0);
    expect(next.load).toHaveBeenCalledTimes(1);
    expect(neighbor.addon().dispose).not.toHaveBeenCalled();
    expect(prev.addon().dispose).toHaveBeenCalledTimes(1);
    next.setVisible(false);
    prev.setVisible(true);
    vi.advanceTimersByTime(149);
    expect(prev.load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(prev.load).toHaveBeenCalledTimes(2);
    expect(neighbor.addon().dispose).not.toHaveBeenCalled();
  });

  it("잠시 지나간 포커스는 다른 전경을 밀어내지 않고 같은 등급끼리는 교체하지 않는다", () => {
    const pool = new TerminalWebglPool(1);
    const owner = register(pool);
    vi.runAllTimers();
    const next = register(pool);
    next.setFocused(true);
    vi.advanceTimersByTime(100);
    next.setFocused(false);
    vi.advanceTimersByTime(300);
    expect(next.load).not.toHaveBeenCalled();
    next.setFocused(true);
    vi.advanceTimersByTime(100);
    owner.setFocused(true);
    vi.advanceTimersByTime(500);
    expect(owner.addon().dispose).not.toHaveBeenCalled();
    owner.setFocused(false);
    vi.runAllTimers();
    expect(next.load).toHaveBeenCalledTimes(1);
    expect(owner.addon().dispose).toHaveBeenCalledTimes(1);
    next.setVisible(false);
    vi.runAllTimers();
    expect(owner.load).toHaveBeenCalledTimes(2);
  });

  it("최근 포커스된 전경을 보호하고 밀려난 터미널은 다음 빈 자리를 받는다", () => {
    const pool = new TerminalWebglPool(2);
    const recent = register(pool);
    const older = register(pool);
    vi.runAllTimers();
    recent.setFocused(true);
    recent.setFocused(false);
    const active = register(pool, true);
    vi.runAllTimers();
    expect(active.load).toHaveBeenCalledTimes(1);
    expect(recent.addon().dispose).not.toHaveBeenCalled();
    expect(older.addon().dispose).toHaveBeenCalledTimes(1);
    recent.dispose();
    vi.runAllTimers();
    expect(older.load).toHaveBeenCalledTimes(2);
    expect(active.addon().dispose).not.toHaveBeenCalled();
  });

  it("전경 교체 직전 숨은 스택이 있으면 표시 관측을 기다리고 그 자리만 회수한다", () => {
    const pool = new TerminalWebglPool(2);
    const neighbor = register(pool);
    const host = document.createElement("div");
    const element = host.appendChild(document.createElement("div"));
    const rect = vi
      .spyOn(host, "getBoundingClientRect")
      .mockReturnValue({ width: 800, height: 600 } as DOMRect);
    const prev = { loadAddon: vi.fn(), element };
    const handle = pool.register(prev as unknown as Terminal, false);
    vi.runAllTimers();
    const next = register(pool, true);
    rect.mockReturnValue({ width: 0, height: 0 } as DOMRect);
    vi.advanceTimersByTime(200);
    expect(next.load).not.toHaveBeenCalled();
    expect(neighbor.addon().dispose).not.toHaveBeenCalled();
    handle.setVisible(false);
    vi.advanceTimersByTime(0);
    expect(next.load).toHaveBeenCalledOnce();
    expect(prev.loadAddon.mock.calls[0][0].dispose).toHaveBeenCalledOnce();
    expect(neighbor.addon().dispose).not.toHaveBeenCalled();
  });

  it("유예 중 압력이 있으면 실제 숨김 순서로 회수하고 같은 터미널에 다시 부착한다", () => {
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

  it("수요가 없어도 연속 30초 숨은 소유자만 회수하고 복귀하면 다시 배정한다", () => {
    const pool = new TerminalWebglPool();
    const owner = register(pool, true);
    const neighbor = register(pool);
    vi.runAllTimers();
    const first = owner.addon();
    owner.setVisible(false);
    vi.advanceTimersByTime(29_999);
    owner.setVisible(true);
    vi.advanceTimersByTime(1);
    expect(first.dispose).not.toHaveBeenCalled();
    owner.setVisible(false);
    vi.advanceTimersByTime(29_999);
    expect(first.dispose).not.toHaveBeenCalled();
    owner.setVisible(false);
    vi.advanceTimersByTime(1);
    expect(first.dispose).toHaveBeenCalledOnce();
    expect(neighbor.addon().dispose).not.toHaveBeenCalled();
    expect(owner.load).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    owner.setVisible(true);
    vi.advanceTimersByTime(0);
    expect(owner.load).toHaveBeenCalledTimes(2);
    vi.mocked(first.onContextLoss).mock.calls[0][0]();
    expect(owner.addon().dispose).not.toHaveBeenCalled();
  });

  it("숨은 소유자의 조기 회수·폐기는 지연 예약을 남기지 않는다", () => {
    const pool = new TerminalWebglPool(1);
    const owner = register(pool);
    vi.runAllTimers();
    owner.setVisible(false);
    expect(vi.getTimerCount()).toBe(1);
    const next = register(pool);
    vi.advanceTimersByTime(150);
    expect(owner.addon().dispose).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    next.setVisible(false);
    next.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(next.addon().dispose).toHaveBeenCalledOnce();
  });

  it("유예 만료 순간 관측보다 먼저 돌아온 호스트는 보호한다", () => {
    const pool = new TerminalWebglPool();
    const host = document.createElement("div");
    const element = host.appendChild(document.createElement("div"));
    vi.spyOn(host, "getBoundingClientRect").mockReturnValue({ width: 800, height: 600 } as DOMRect);
    const terminal = { loadAddon: vi.fn<(addon: WebglAddon) => void>(), element };
    const owner = pool.register(terminal as unknown as Terminal, false);
    vi.runAllTimers();
    owner.setVisible(false);
    vi.advanceTimersByTime(30_000);
    expect(terminal.loadAddon.mock.calls[0][0].dispose).not.toHaveBeenCalled();
    owner.setVisible(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("만료 때 잠깐 보인 호스트가 표시 알림 없이 다시 숨으면 다음 유예에 회수한다", () => {
    const pool = new TerminalWebglPool();
    const host = document.createElement("div");
    const element = host.appendChild(document.createElement("div"));
    const rect = vi
      .spyOn(host, "getBoundingClientRect")
      .mockReturnValue({ width: 800, height: 600 } as DOMRect);
    const terminal = { loadAddon: vi.fn<(addon: WebglAddon) => void>(), element };
    const owner = pool.register(terminal as unknown as Terminal, false);
    vi.runAllTimers();
    owner.setVisible(false);
    vi.advanceTimersByTime(30_000);
    const addon = terminal.loadAddon.mock.calls[0][0];
    expect(addon.dispose).not.toHaveBeenCalled();
    rect.mockReturnValue({ width: 0, height: 0 } as DOMRect);
    vi.advanceTimersByTime(30_000);
    expect(addon.dispose).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("생성 간격 안에 스택이 돌아오거나 대기자가 숨으면 교체하지 않는다", () => {
    const pool = new TerminalWebglPool(1);
    const owner = register(pool);
    vi.runAllTimers();
    owner.setVisible(false);
    const next = register(pool);
    vi.advanceTimersByTime(80);
    next.setVisible(false);
    owner.setVisible(true);
    vi.runAllTimers();
    expect(owner.addon().dispose).not.toHaveBeenCalled();
    expect(owner.load).toHaveBeenCalledTimes(1);
    expect(next.load).not.toHaveBeenCalled();
    owner.setVisible(false);
    vi.advanceTimersByTime(2_000);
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
    pool.register(next as unknown as Terminal, true);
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
    const owner = pool.register(terminal as unknown as Terminal, false);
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
