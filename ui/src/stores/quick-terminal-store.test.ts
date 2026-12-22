import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveQuickLaunch, useQuickTerminalStore } from "./quick-terminal-store";
import { useSettingsStore } from "./settings-store";

describe("퀵 터미널", () => {
  const source = { profile: "WSL", cwd: "/tmp" };
  const settings = useSettingsStore.getState();
  const key = "laymux.quickTerminal.handoff";
  async function reload() {
    vi.resetModules();
    return (await import("./quick-terminal-store")).useQuickTerminalStore;
  }
  afterEach(() => {
    vi.restoreAllMocks();
    useQuickTerminalStore.setState(useQuickTerminalStore.getInitialState());
    localStorage.removeItem(key);
  });

  it.each([false, true])(
    "재시작 때 기존 퀵 ID와 표시 상태만 인계한다 (표시 %s)",
    async (visible) => {
      const quick = useQuickTerminalStore.getState();
      const id = quick.ensureRemote(source);
      if (visible) quick.show();
      expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ id, profile: "WSL", visible });
      const store = await reload();
      expect(store.getState()).toMatchObject({
        session: { id, profile: "WSL", resumeQuick: true },
        visible,
        pending: null,
      });
      expect(store.getState().ensureRemote()).toBe(id);
      store.getState().close(id, "spawnFailed");
      expect(store.getState().session).toBeNull();
      expect(localStorage.getItem(key)).toBeNull();
      store.getState().show();
      expect(store.getState().session?.id).not.toBe(id);
      expect(store.getState().session?.resumeQuick).toBeUndefined();
    },
  );

  it("기존 셸 종료 통지가 교체한 셸의 인계 정보를 지우지 않는다", async () => {
    const quick = useQuickTerminalStore.getState();
    quick.select("WSL");
    const old = useQuickTerminalStore.getState().session!.id;
    quick.select("PowerShell");
    quick.replace();
    const id = useQuickTerminalStore.getState().session!.id;
    quick.hide();
    quick.close(old, "exit");
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({
      id,
      profile: "PowerShell",
      visible: false,
    });
    quick.close(id, "exit");
    expect(localStorage.getItem(key)).toBeNull();
    expect((await reload()).getState().session).toBeNull();
  });

  it.each([
    "{",
    JSON.stringify({ id: "terminal-pane-deadbeef", profile: "WSL", visible: false }),
    JSON.stringify({ id: "quick-" + crypto.randomUUID(), profile: "WSL", visible: "false" }),
    JSON.stringify({ id: "quick-" + crypto.randomUUID(), profile: "", visible: true }),
  ])("잘못된 인계 정보는 버린다 (%s)", async (raw) => {
    localStorage.setItem(key, raw);
    expect((await reload()).getState().session).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("저장소를 쓰지 못해도 퀵 열기와 닫기는 동작한다", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw Error("quota");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw Error("blocked");
    });
    const quick = useQuickTerminalStore.getState();
    quick.show();
    quick.close(useQuickTerminalStore.getState().session!.id);
    expect(useQuickTerminalStore.getState().session).toBeNull();
  });
  it("현재 셸만 상속하며 다른 환경에는 CWD를 넘기지 않는다", () => {
    expect(resolveQuickLaunch(settings, source)).toEqual(source);
    expect(resolveQuickLaunch(settings, source, "PowerShell")).toEqual({ profile: "PowerShell" });
    expect(resolveQuickLaunch(settings)).toEqual({ profile: settings.defaultProfile });
    expect(
      resolveQuickLaunch(
        { ...settings, terminal: { ...settings.terminal, quickTerminalInheritCwd: false } },
        source,
      ),
    ).toEqual({ profile: "WSL" });
  });
  it("시작 중에는 같은 셸을 기다리며 생성이 거부된 경우에만 새로 시도한다", () => {
    const quick = useQuickTerminalStore.getState();
    const id = quick.ensureRemote(source);
    expect(quick.ensureRemote(source)).toBe(id);
    quick.close(id, "spawnFailed");
    expect(useQuickTerminalStore.getState().session).toBeNull();
    const retry = quick.ensureRemote(source);
    expect(retry).not.toBe(id);
    quick.show();
    quick.close(retry, "spawnFailed");
    expect(useQuickTerminalStore.getState().session?.id).toBe(retry);
    quick.hide();
    expect(useQuickTerminalStore.getState().session).toBeNull();
  });
  it("숨기면 재사용하고 닫은 세션의 종료 통지는 무시한다", () => {
    const store = useQuickTerminalStore;
    store.getState().show();
    const first = store.getState().session!;
    store.getState().hide();
    expect(store.getState().visible).toBe(false);
    store.getState().show();
    expect(store.getState().session).toBe(first);
    store.getState().close(first.id);
    expect(store.getState().session).toBeNull();
    store.getState().show();
    store.getState().close(first.id);
    expect(store.getState().session?.id).not.toBe(first.id);
    expect(store.getState().visible).toBe(true);
  });
});
