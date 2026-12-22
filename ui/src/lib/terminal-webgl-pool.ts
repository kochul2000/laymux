import { WebglAddon } from "@xterm/addon-webgl";
import type { Terminal } from "@xterm/xterm";
import { monotonicNow } from "./terminal-view-runtime";

// ADR-0398, ADR-0402. 4개씩 세 화면을 유지하는 보수적 초기 정책. 기기 한계와는 별개다.
const MAX_ADDONS = 12;
// ADR-0407. 짧은 왕복은 재사용하되 장시간 숨은 그리기 버퍼는 반납한다.
const HIDDEN_RELEASE_MS = 30_000;
// 포커스가 잠깐 지나갈 때에는 다른 전경 터미널을 DOM으로 전환하지 않는다.
const FOCUS_HOLD_MS = 150;
// WebView2에서 동시 컨텍스트 생성으로 GPU 프로세스가 종료되는 것을 막는다.
const STAGGER_MS = 150;

interface Entry {
  terminal: Terminal;
  focusedSince?: number;
  hiddenSince?: number;
  releaseTimer?: ReturnType<typeof setTimeout>;
  addon?: WebglAddon;
  retired: boolean;
}

// xterm.open(host)가 추가한 루트 바로 위가 ResizeObserver의 관찰 대상이다.
// 배정·회수 직전에 읽어 관찰 콜백과 워크스페이스 전환 사이의 경합을 막는다.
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
  register(terminal: Terminal, focused: boolean) {
    const entry: Entry = {
      terminal,
      focusedSince: focused ? monotonicNow() : undefined,
      retired: false,
    };
    this.waiting.add(entry);
    this.schedule();
    return {
      get state() {
        return entry.retired ? "retired" : entry.addon ? "active" : "waiting";
      },
      setFocused: (value: boolean) => {
        if (entry.retired || value === (entry.focusedSince !== undefined)) return;
        entry.focusedSince = value ? monotonicNow() : undefined;
        // 배정·포커스 획득 순으로 유지해 최근 사용한 전경을 보호한다.
        if (value && this.owners.delete(entry)) this.owners.add(entry);
        this.schedule();
      },
      setVisible: (visible: boolean) => {
        if (entry.retired || visible === (entry.hiddenSince === undefined)) return;
        entry.hiddenSince = visible ? undefined : monotonicNow();
        if (visible) this.cancelRelease(entry);
        else if (entry.addon) this.deferRelease(entry, entry.addon);
        if (visible && !entry.addon) this.waiting.add(entry);
        else this.waiting.delete(entry);
        this.schedule();
      },
      dispose: () => this.retire(entry),
    };
  }

  private cancelRelease(entry: Entry) {
    clearTimeout(entry.releaseTimer);
    entry.releaseTimer = undefined;
  }

  private deferRelease(entry: Entry, addon: WebglAddon) {
    entry.releaseTimer = setTimeout(() => {
      if (entry.addon !== addon || entry.hiddenSince === undefined) return;
      // 관측 전에 잠시 보였다가 다시 숨으면 ResizeObserver가 생략될 수 있다.
      if (hostVisible(entry)) return this.deferRelease(entry, addon);
      this.detach(entry);
      this.schedule();
    }, HIDDEN_RELEASE_MS);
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
    this.cancelRelease(entry);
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

    const queue = [...this.waiting];
    const next = queue.find((entry) => entry.focusedSince !== undefined) ?? queue[0];
    let donor: Entry | undefined;
    let start = this.nextStart;
    if (this.owners.size >= this.limit) {
      for (const owner of this.owners) {
        if (
          owner.hiddenSince !== undefined &&
          owner.hiddenSince < (donor?.hiddenSince ?? Infinity)
        ) {
          donor = owner;
        }
      }
      if (!donor) {
        if (next.focusedSince === undefined) return;
        donor = [...this.owners].find((owner) => owner.focusedSince === undefined);
        if (!donor) return;
        start = Math.max(start, next.focusedSince + FOCUS_HOLD_MS);
      }
    }

    this.timer = setTimeout(
      () => this.dispatch(start, next, donor),
      Math.max(0, Math.ceil(start - monotonicNow())),
    );
  }

  private dispatch(start: number, next: Entry, donor?: Entry) {
    this.timer = undefined;
    if (monotonicNow() < start) return this.schedule();
    // 스택 전환 직후 ResizeObserver보다 먼저 실행되면, 실제로 숨은
    // 소유자를 두고 무관한 전경을 밀어내거나 돌아온 소유자를 회수하지 않는다.
    if (
      hostVisible(next) === false ||
      (donor &&
        (donor.hiddenSince !== undefined
          ? hostVisible(donor)
          : [...this.owners].some((owner) => hostVisible(owner) === false)))
    ) {
      this.timer = setTimeout(() => this.schedule(), STAGGER_MS);
      return;
    }
    this.waiting.delete(next);
    if (donor) {
      this.detach(donor);
      if (!donor.retired && donor.hiddenSince === undefined) this.waiting.add(donor);
    }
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
