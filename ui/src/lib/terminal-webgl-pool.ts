import { WebglAddon } from "@xterm/addon-webgl";
import type { Terminal } from "@xterm/xterm";
import { monotonicNow } from "./terminal-view-runtime";

// ADR-0398. 4개씩 세 화면을 유지하는 보수적 초기 정책. 기기 한계와는 별개다.
const MAX_ADDONS = 12;
const HIDDEN_GRACE_MS = 1_000;
// WebView2에서 동시 컨텍스트 생성으로 GPU 프로세스가 종료되는 것을 막는다.
const STAGGER_MS = 150;

interface Entry {
  terminal: Terminal;
  focused: () => boolean;
  hiddenSince?: number;
  addon?: WebglAddon;
  retired: boolean;
}

// xterm.open(host)가 추가한 루트 바로 위가 ResizeObserver의 관찰 대상이다.
// 배정 직전에만 읽어 관찰 콜백과 워크스페이스 전환 사이의 경합을 막는다.
function hostVisible(entry: Entry) {
  const rect = entry.terminal.element?.parentElement?.getBoundingClientRect();
  return rect && rect.width > 0 && rect.height > 0;
}

// xterm 0.19는 dispose에서 캔버스와 리스너를 떼지만 GL 반환은 GC에 맡긴다.
// 다른 캔버스에 getContext를 호출하면 새 컨텍스트가 생길 수 있어 기존 것만 쓴다.
function release(addon: WebglAddon) {
  const gl = (addon as WebglAddon & { _renderer?: { _gl?: WebGL2RenderingContext } })._renderer
    ?._gl;
  addon.dispose();
  // 분리된 뒤에만 반환해야 의도한 손실이 호스트 진단과 xterm 복구 타이머에 닿지 않는다.
  if (
    gl &&
    gl.canvas instanceof HTMLCanvasElement &&
    !gl.canvas.parentNode &&
    !gl.isContextLost()
  ) {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

export class TerminalWebglPool {
  private readonly owners = new Set<Entry>();
  private readonly waiting = new Set<Entry>();
  private timer?: ReturnType<typeof setTimeout>;
  private nextStart = 0;

  constructor(private readonly limit = MAX_ADDONS) {}

  // 최초 양의 크기에서 terminal.open() 이후 호출한다. 같은 ID의 재마운트도 별개다.
  register(terminal: Terminal, focused: () => boolean) {
    const entry: Entry = { terminal, focused, retired: false };
    this.waiting.add(entry);
    this.schedule();
    return {
      get state() {
        return entry.retired ? "retired" : entry.addon ? "active" : "waiting";
      },
      setVisible: (visible: boolean) => {
        if (entry.retired || visible === (entry.hiddenSince === undefined)) return;
        entry.hiddenSince = visible ? undefined : monotonicNow();
        if (visible && !entry.addon) this.waiting.add(entry);
        else this.waiting.delete(entry);
        this.schedule();
      },
      dispose: () => this.retire(entry),
    };
  }

  private retire(entry: Entry) {
    if (entry.retired) return;
    entry.retired = true;
    this.waiting.delete(entry);
    this.detach(entry);
    this.schedule();
  }

  private detach(entry: Entry) {
    const addon = entry.addon;
    if (!addon) return;
    entry.addon = undefined;
    this.owners.delete(entry);
    try {
      release(addon);
    } catch {
      // 해제를 확신할 수 없는 xterm에는 중복 부착하지 않는다. 다른 대기자와
      // TerminalView 자체의 폐기는 GPU 드라이버·애드온 오류와 무관하게 진행한다.
      entry.retired = true;
    }
  }

  private schedule() {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.waiting.size) return;

    let oldest: Entry | undefined;
    let start = this.nextStart;
    if (this.owners.size >= this.limit) {
      for (const owner of this.owners) {
        if (
          owner.hiddenSince !== undefined &&
          owner.hiddenSince < (oldest?.hiddenSince ?? Infinity)
        ) {
          oldest = owner;
        }
      }
      // 전부 표시 중이면 기본 DOM을 유지하고 다음 숨김·폐기까지 잠든다.
      if (oldest?.hiddenSince === undefined) return;
      start = Math.max(start, oldest.hiddenSince + HIDDEN_GRACE_MS);
    }

    this.timer = setTimeout(
      () => this.dispatch(start, oldest),
      Math.max(0, Math.ceil(start - monotonicNow())),
    );
  }

  private dispatch(start: number, oldest?: Entry) {
    this.timer = undefined;
    // 타이머가 일찍 깨어나도 실제 생성 간격과 회수 유예를 보장한다.
    if (monotonicNow() < start) return this.schedule();
    const queue = [...this.waiting];
    const next = queue.find((entry) => entry.focused()) ?? queue[0];
    if (hostVisible(next) === false || (oldest && hostVisible(oldest))) {
      // 곧 도착할 ResizeObserver가 다시 예약한다. 한 프레임 안에 원위치해
      // 관찰 이벤트 자체가 생략되는 경우에도 다음 차례를 놓치지 않는다.
      this.timer = setTimeout(() => this.schedule(), STAGGER_MS);
      return;
    }
    this.waiting.delete(next);
    if (oldest) this.detach(oldest);
    this.nextStart = monotonicNow() + STAGGER_MS;
    try {
      const addon = new WebglAddon(true); // 스크린샷용 preserveDrawingBuffer
      next.addon = addon;
      this.owners.add(next);
      next.terminal.loadAddon(addon);
      addon.onContextLoss(() => {
        // xterm의 3초 복구 실패. 회수 전 세대의 지연 알림은 무시한다.
        if (next.addon === addon) this.retire(next);
      });
    } catch {
      // 초기화 실패는 같은 xterm에서 반복하지 않고 DOM으로 남긴다.
      return this.retire(next);
    }
    this.schedule();
  }

  resetForTests() {
    this.nextStart = 0;
  }
}

export const terminalWebglPool = new TerminalWebglPool();
