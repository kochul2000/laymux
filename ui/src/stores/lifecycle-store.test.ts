import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppUpdateStatus } from "@/lib/tauri-api";

const api = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock("@/lib/tauri-api", () => ({ checkAppUpdate: api.check }));
const log = vi.hoisted(() => vi.fn());
vi.mock("@/lib/frontend-log", () => ({ logLifecycle: log }));
import { keepWaitingForClose, useLifecycleStore, waitForCloseDecision } from "./lifecycle-store";

beforeEach(() => {
  vi.clearAllMocks();
  useLifecycleStore.setState(useLifecycleStore.getInitialState());
});

describe("close cancellation", () => {
  it("allows explicit force while the pane check never settles", async () => {
    const pending = new Promise<void>(() => {});
    const decision = waitForCloseDecision("timeout", pending);
    expect(useLifecycleStore.getState().cancelClose).toBeNull();
    useLifecycleStore.getState().forceClose?.();
    await expect(decision).resolves.toBe(true);
    expect(useLifecycleStore.getState().forceClose).toBeNull();
  });
  it("waits for failed preparation to settle before offering cancellation", async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((_, fail) => {
      reject = fail;
    });
    const decision = waitForCloseDecision("timeout", pending);
    expect(useLifecycleStore.getState().cancelClose).toBeNull();
    reject(new Error("status could not be verified"));
    await vi.waitFor(() => expect(useLifecycleStore.getState().cancelClose).not.toBeNull());
    useLifecycleStore.getState().cancelClose?.();
    await expect(decision).resolves.toBe(false);
    expect(useLifecycleStore.getState().forceClose).toBeNull();
    expect(useLifecycleStore.getState().cancelClose).toBeNull();
  });

  it("allows a successful pending save to finish closing", async () => {
    await expect(waitForCloseDecision("timeout", Promise.resolve())).resolves.toBe(true);
    expect(useLifecycleStore.getState().cancelClose).toBeNull();
  });

  it("records why the save stopped, how it later failed and what the user chose", async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((_, fail) => {
      reject = fail;
    });
    const decision = waitForCloseDecision("timeout", pending);
    expect(log.mock.calls).toEqual([["warn", "app close: save did not finish: timeout"]]);

    const cause = new Error("status could not be verified");
    reject(cause);
    await vi.waitFor(() => expect(useLifecycleStore.getState().cancelClose).not.toBeNull());
    useLifecycleStore.getState().cancelClose?.();
    await decision;

    expect(log.mock.calls.slice(1)).toEqual([
      ["warn", "app close: save failed:", cause],
      ["info", "app close: cancelled by the user"],
    ]);
  });

  it("records the failure with its cause even when the reason was already shown", async () => {
    // 화면의 사유는 문자열뿐이다. 스택은 원인 객체에만 있다.
    const cause = new Error("disk full");
    const decision = waitForCloseDecision(String(cause), Promise.reject(cause));
    await vi.waitFor(() => expect(useLifecycleStore.getState().cancelClose).not.toBeNull());
    useLifecycleStore.getState().forceClose?.();
    await decision;

    expect(log.mock.calls).toEqual([
      ["warn", "app close: save did not finish: Error: disk full"],
      ["warn", "app close: save failed:", cause],
      ["info", "app close: forced by the user"],
    ]);
  });

  it("tells a forced close from a save that finished late", async () => {
    const forced = waitForCloseDecision("timeout", new Promise<void>(() => {}));
    useLifecycleStore.getState().forceClose?.();
    await forced;
    expect(log.mock.calls.at(-1)).toEqual(["info", "app close: forced by the user"]);

    await waitForCloseDecision("timeout", Promise.resolve());
    expect(log.mock.calls.at(-1)).toEqual(["info", "app close: the save finished late"]);
  });

  it("does not record close steps for a preview of the dialog", () => {
    useLifecycleStore.setState({ open: true, kind: "close", preview: true, error: "timeout" });
    log.mockClear();

    keepWaitingForClose();

    expect(useLifecycleStore.getState().error).toBeNull();
    expect(log).not.toHaveBeenCalled();
    useLifecycleStore.setState({ open: false, preview: false, error: null });
  });

  it("records that the user keeps waiting and that the question came back", async () => {
    vi.useFakeTimers();
    try {
      const decision = waitForCloseDecision("timeout", new Promise<void>(() => {}));
      log.mockClear();

      keepWaitingForClose();
      expect(log.mock.calls).toEqual([["info", "app close: the user keeps waiting"]]);
      expect(useLifecycleStore.getState().error).toBeNull();

      vi.advanceTimersByTime(5000);
      expect(useLifecycleStore.getState().error).toBe("timeout");
      expect(log.mock.calls.at(-1)).toEqual(["warn", "app close: still not saved; asking again"]);

      useLifecycleStore.getState().forceClose?.();
      await decision;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("update check on open", () => {
  const idle: AppUpdateStatus = {
    enabled: true,
    channel: "stable",
    currentVersion: "1.0.0",
    availableVersion: null,
    notes: null,
    publishedAt: null,
    operation: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    checkedAtMs: 1,
    lastError: null,
  };

  it("checks once when the user opens the update dialog", async () => {
    api.check.mockResolvedValue({ ...idle, availableVersion: "1.1.0", checkedAtMs: 2 });
    useLifecycleStore.setState({ status: idle });
    useLifecycleStore.getState().openUpdate({ check: true });
    expect(useLifecycleStore.getState().open).toBe(true);
    expect(api.check).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(useLifecycleStore.getState().status?.availableVersion).toBe("1.1.0"),
    );
  });

  it("does not check for opens that only surface an existing operation", () => {
    useLifecycleStore.setState({ status: idle });
    useLifecycleStore.getState().openUpdate();
    expect(api.check).not.toHaveBeenCalled();
  });

  it.each([
    ["an operation is already running", { ...idle, operation: "downloading" as const }],
    ["the updater is disabled", { ...idle, enabled: false }],
    [
      "a failed install still offers the loss override",
      { ...idle, canForceInstall: true, lastError: "x" },
    ],
  ])("does not check when %s", (_, status) => {
    useLifecycleStore.setState({ status });
    useLifecycleStore.getState().openUpdate({ check: true });
    expect(api.check).not.toHaveBeenCalled();
  });

  it("surfaces a failed check in the dialog", async () => {
    api.check.mockResolvedValue({ ...idle, lastError: "network down" });
    useLifecycleStore.setState({ status: idle });
    useLifecycleStore.getState().openUpdate({ check: true });
    await vi.waitFor(() => expect(useLifecycleStore.getState().error).toBe("network down"));
  });
});
