import { describe, expect, it } from "vitest";
import { resolveQuickLaunch, useQuickTerminalStore } from "./quick-terminal-store";
import { useSettingsStore } from "./settings-store";

describe("퀵 터미널", () => {
  const source = { profile: "WSL", cwd: "/tmp" };
  const settings = useSettingsStore.getState();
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
