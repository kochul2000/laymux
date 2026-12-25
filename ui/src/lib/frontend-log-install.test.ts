import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));

let uninstall: (() => void) | undefined;

afterEach(() => {
  uninstall?.();
  vi.restoreAllMocks();
});

it("불러오면 전역 console과 window에 설치하고, 되돌리면 원래대로 돌아간다", async () => {
  // 원래 출력이 테스트 로그를 채우지 않게 한다.
  const printed = vi.spyOn(console, "warn").mockImplementation(() => {});
  const before = console.warn;

  ({ uninstallFrontendLog: uninstall } = await import("./frontend-log-install"));

  expect(console.warn).not.toBe(before);
  console.warn("[install] wired");
  window.dispatchEvent(Object.assign(new Event("error"), { message: "Uncaught wired" }));

  expect(printed).toHaveBeenCalledWith("[install] wired");
  const recorded = vi
    .mocked(invoke)
    .mock.calls.map(([command, args]) => [
      command,
      (args as { entry: { level: string; message: string } }).entry.message,
    ]);
  expect(recorded).toEqual([
    ["record_frontend_log", "[install] wired"],
    ["record_frontend_log", "Uncaught wired"],
  ]);

  uninstall();
  uninstall = undefined;
  expect(console.warn).toBe(before);
});
