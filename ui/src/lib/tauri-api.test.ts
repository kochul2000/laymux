import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock @tauri-apps/api/core
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {},
}));

// Mock @tauri-apps/api/event
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  type TerminalSessionResult,
  createTerminalSession,
  reconnectTerminalSession,
  attachTerminalOutput,
  acknowledgeTerminalOutput,
  writeTerminalInput,
  writeTerminalBinaryInput,
  writeToTerminal,
  writeTerminalBootstrapProtocolReply,
  writeTerminalProtocolReply,
  getTerminalGeometryCapabilities,
  resizeTerminal,
  closeTerminalSession,
  checkpointAndCloseHiddenTerminals,
  checkpointAndCloseTerminalForRestart,
  getSyncGroupTerminals,
  handleLxMessage,
  loadSettings,
  acknowledgeSettingsRecovery,
  isSettingsRecoveryAcknowledgeError,
  resetSettings,
  saveSettings,
  getRemoteAccessStatus,
  getRemoteHostCandidates,
  getCloudStatus,
  cloudConnectStart,
  cloudDisconnect,
  setRemoteRuntimeAccess,
  getAndroidPairingStatus,
  createAndroidPairingQr,
  revokeAndroidPairing,
  onTerminalOutput,
  onTerminalOutputV2,
  onOpenFile,
  exportDiagnostics,
} from "./tauri-api";
import { terminalInputEcho } from "./terminal-input-echo";
import {
  recordTerminalOutputRecovery,
  terminalOutputRecoveryCounters,
} from "./terminal-output-recovery-metrics";
import {
  allTerminalInputDeliveryCounters,
  beginTerminalInputDelivery,
  resetTerminalInputDeliveryCounters,
  settleTerminalInputDelivery,
} from "./terminal-input-delivery-metrics";
import { setBlockPersist } from "./settings-write-guard";

const mockInvoke = vi.mocked(invoke);
const mockListen = vi.mocked(listen);

beforeEach(() => {
  setBlockPersist(false);
  vi.clearAllMocks();
  resetTerminalInputDeliveryCounters();
});

describe("tauri-api", () => {
  describe("createTerminalSession", () => {
    it("퀵 터미널 인계 요청에만 기존 자식 채택을 강제한다", async () => {
      for (const resumeQuick of [true, false]) {
        await createTerminalSession(
          "quick-session",
          "WSL",
          80,
          24,
          "",
          false,
          false,
          undefined,
          undefined,
          undefined,
          undefined,
          vi.fn(),
          resumeQuick,
        );
        const args = mockInvoke.mock.calls.at(-1)![1];
        expect(args).toHaveProperty("quickExit");
        if (resumeQuick) expect(args).toHaveProperty("resumeQuick", true);
        else expect(args).not.toHaveProperty("resumeQuick");
      }
    });
    it("passes the ephemeral initial-theme reply pair separately from the launch command", async () => {
      const colors = {
        foreground: "\x1b]10;rgb:f0f0/f0f0/f0f0\x1b\\",
        background: "\x1b]11;rgb:0c0c/0c0c/0c0c\x1b\\",
      };
      await createTerminalSession(
        "restore",
        "PowerShell",
        80,
        24,
        "",
        true,
        true,
        undefined,
        "codex",
        undefined,
        colors,
      );
      expect(mockInvoke).toHaveBeenCalledWith(
        "create_terminal_session",
        expect.objectContaining({
          id: "restore",
          startupCommandOverride: "codex",
          startupColors: colors,
        }),
      );
    });
    it("분할 CWD 표식만 별도 IPC 인자로 전달한다", async () => {
      await createTerminalSession(
        "inherited",
        "PowerShell",
        80,
        24,
        "",
        true,
        true,
        "/linked/ui",
        undefined,
        "WSL",
      );
      expect(mockInvoke).toHaveBeenCalledWith(
        "create_terminal_session",
        expect.objectContaining({ cwd: "/linked/ui", inheritCwdFromProfile: "WSL" }),
      );
    });
    it("invokes create_terminal_session with correct params", async () => {
      const mockResult = {
        id: "t1",
        title: "Terminal",
        initialExecutionHost: "nativeWindows",
        config: {
          profile: "PowerShell",
          cols: 80,
          rows: 24,
          sync_group: "default",
          env: [],
          advertise_true_color: true,
        },
      };
      mockInvoke.mockResolvedValue(mockResult);

      const result = await createTerminalSession("t1", "PowerShell", 80, 24, "default");
      expect(mockInvoke).toHaveBeenCalledWith("create_terminal_session", {
        id: "t1",
        profile: "PowerShell",
        cols: 80,
        rows: 24,
        syncGroup: "default",
        cwdSend: true,
        cwdReceive: true,
        cwd: null,
        startupCommandOverride: null,
        viewer: null,
      });
      expect(result).toEqual(mockResult);
    });

    it("passes cwdSend=false and cwdReceive=false to backend", async () => {
      mockInvoke.mockResolvedValue({
        id: "t1",
        title: "Terminal",
        config: {
          profile: "WSL",
          cols: 80,
          rows: 24,
          sync_group: "",
          env: [],
          advertise_true_color: true,
        },
      });
      await createTerminalSession("t1", "WSL", 80, 24, "", false, false);
      expect(mockInvoke).toHaveBeenCalledWith("create_terminal_session", {
        id: "t1",
        profile: "WSL",
        cols: 80,
        rows: 24,
        syncGroup: "",
        cwdSend: false,
        cwdReceive: false,
        cwd: null,
        startupCommandOverride: null,
        viewer: null,
      });
    });

    it("passes a structured external viewer request without building a shell string", async () => {
      mockInvoke.mockResolvedValue({
        id: "viewer-1",
        title: "Terminal",
        config: {
          profile: "Ubuntu",
          cols: 80,
          rows: 24,
          sync_group: "",
          env: [],
          advertise_true_color: true,
        },
      });

      await createTerminalSession("viewer-1", "Ubuntu", 80, 24, "", false, false, undefined, {
        command: "vi",
        path: "C:\\Users\\me\\README.md",
      });

      expect(mockInvoke).toHaveBeenCalledWith("create_terminal_session", {
        id: "viewer-1",
        profile: "Ubuntu",
        cols: 80,
        rows: 24,
        syncGroup: "",
        cwdSend: false,
        cwdReceive: false,
        cwd: null,
        startupCommandOverride: null,
        viewer: { command: "vi", path: "C:\\Users\\me\\README.md" },
      });
    });
  });

  describe("writeToTerminal", () => {
    it("invokes write_to_terminal", async () => {
      mockInvoke.mockResolvedValue(undefined);
      await writeToTerminal("t1", "ls\n");
      expect(mockInvoke).toHaveBeenCalledWith("write_to_terminal", {
        id: "t1",
        data: "ls\n",
      });
    });

    it("drops the echo sample of a terminal that is being closed", async () => {
      mockInvoke.mockResolvedValue(undefined);
      const sample = terminalInputEcho.begin("closing", "a", undefined);
      expect(terminalInputEcho.begin("closing", "b", undefined)).toBeUndefined();

      await closeTerminalSession("closing");

      const next = terminalInputEcho.begin("closing", "c", undefined);
      expect(next).toBeTypeOf("number");
      expect(next).not.toBe(sample);
      terminalInputEcho.forget("closing");
    });

    it("writes the echo summary before the bundle that should contain it", async () => {
      const order: string[] = [];
      const flush = vi.spyOn(terminalInputEcho, "flush").mockImplementation(async () => {
        order.push("flush");
      });
      mockInvoke.mockImplementation(async (command) => {
        order.push(String(command));
        return { path: "bundle.zip", files: 1 };
      });

      await expect(exportDiagnostics()).resolves.toEqual({ path: "bundle.zip", files: 1 });

      expect(order).toEqual(["flush", "export_diagnostics"]);
      flush.mockRestore();
    });

    it("names the echo sample only for an input that is being timed", async () => {
      mockInvoke.mockResolvedValue(undefined);
      await writeToTerminal("t1", "a", 7);
      expect(mockInvoke).toHaveBeenCalledWith("write_to_terminal", {
        id: "t1",
        data: "a",
        echoProbe: 7,
      });
    });
  });

  describe("writeTerminalBinaryInput", () => {
    it("serializes xterm Latin-1 code units as exact byte values", async () => {
      mockInvoke.mockResolvedValue(undefined);

      await writeTerminalBinaryInput("t1", 7, `\x1b[M${String.fromCharCode(0x20, 0x80, 0xff)}`);

      expect(mockInvoke).toHaveBeenCalledWith("write_terminal_binary_input", {
        id: "t1",
        generation: 7,
        data: [0x1b, 0x5b, 0x4d, 0x20, 0x80, 0xff],
      });
    });

    it("rejects code units outside xterm's binary-string contract", async () => {
      await expect(writeTerminalBinaryInput("t1", 7, "가")).rejects.toThrow(
        "xterm binary input contains a non-byte code unit",
      );
      expect(mockInvoke).not.toHaveBeenCalled();
    });
  });

  describe("writeTerminalProtocolReply", () => {
    it("invokes the owner-independent terminal protocol reply command", async () => {
      mockInvoke.mockResolvedValue(undefined);
      await writeTerminalProtocolReply("t1", 7, "\x1b]10;rgb:ffff/ffff/ffff\x1b\\");
      expect(mockInvoke).toHaveBeenCalledWith("write_terminal_protocol_reply", {
        id: "t1",
        generation: 7,
        data: "\x1b]10;rgb:ffff/ffff/ffff\x1b\\",
      });
    });
  });

  describe("writeTerminalBootstrapProtocolReply", () => {
    it("invokes the generation-bound guarded bootstrap reply command", async () => {
      mockInvoke.mockResolvedValue(false);
      await writeTerminalBootstrapProtocolReply("t1", 7, "\x1b[?1;2c");
      expect(mockInvoke).toHaveBeenCalledWith("write_terminal_bootstrap_protocol_reply", {
        id: "t1",
        generation: 7,
        data: "\x1b[?1;2c",
      });
    });
  });

  describe("structured terminal input", () => {
    it("invokes write_terminal_input with text and submit intent", async () => {
      mockInvoke.mockResolvedValue(undefined);
      await writeTerminalInput("t1", "한글\nline", true);
      expect(mockInvoke).toHaveBeenCalledWith("write_terminal_input", {
        id: "t1",
        text: "한글\nline",
        submit: true,
      });
    });

    it("requests one atomic output attachment", async () => {
      const attachment = {
        state: {
          version: 1,
          generation: 1,
          snapshotStartSeq: 3,
          snapshotSeq: 5,
          sourceStartSeq: 3,
          sourceSeq: 5,
          snapshotKind: "raw",
          protocolRevision: 2,
          modes: { bracketedPaste: true },
          geometry: { revision: 0, cols: 80, rows: 24 },
        },
        snapshot: [65, 66],
        flowControl: { token: "lease-9", windowBytes: 524288 },
      };
      mockInvoke.mockResolvedValue(attachment);
      await expect(attachTerminalOutput("t1")).resolves.toEqual(attachment);
      expect(mockInvoke).toHaveBeenCalledWith("attach_terminal_output", { id: "t1" });
    });

    it("preserves a typed pre-attach backend fail-stop", async () => {
      const failure = {
        kind: "failStopped",
        terminalId: "t1",
        generation: 7,
        reason: "parsed_progress_expired",
      } as const;
      mockInvoke.mockResolvedValue(failure);

      await expect(attachTerminalOutput("t1")).resolves.toEqual(failure);
      expect(mockInvoke).toHaveBeenCalledWith("attach_terminal_output", { id: "t1" });
    });

    it("acknowledges one generation-scoped parsed prefix", async () => {
      mockInvoke.mockResolvedValue(true);
      await expect(acknowledgeTerminalOutput("t1", 7, "lease-9", 1234)).resolves.toBe(true);
      expect(mockInvoke).toHaveBeenCalledWith("acknowledge_terminal_output", {
        id: "t1",
        generation: 7,
        token: "lease-9",
        seq: 1234,
      });
    });
  });

  describe("resizeTerminal", () => {
    it("queries the public production geometry capability", async () => {
      const capabilities = {
        exactGeometryCutover: false,
        interruptibleRead: true,
        followUpIssue: 643,
      };
      mockInvoke.mockResolvedValue(capabilities);
      await expect(getTerminalGeometryCapabilities()).resolves.toEqual(capabilities);
      expect(mockInvoke).toHaveBeenCalledWith("get_terminal_geometry_capabilities");
    });

    it("invokes resize_terminal", async () => {
      mockInvoke.mockResolvedValue(undefined);
      await resizeTerminal("t1", 120, 40);
      expect(mockInvoke).toHaveBeenCalledWith("resize_terminal", {
        id: "t1",
        cols: 120,
        rows: 40,
        exact: false,
      });
    });

    it("forwards exact requests for backend fail-closed handling", async () => {
      mockInvoke.mockRejectedValue(new Error("exact terminal geometry cutover is unavailable"));
      await expect(resizeTerminal("t1", 120, 40, true)).rejects.toThrow("unavailable");
      expect(mockInvoke).toHaveBeenCalledWith("resize_terminal", {
        id: "t1",
        cols: 120,
        rows: 40,
        exact: true,
      });
    });
  });

  describe("closeTerminalSession", () => {
    it("invokes close_terminal_session", async () => {
      mockInvoke.mockResolvedValue(undefined);
      await closeTerminalSession("t1");
      expect(mockInvoke).toHaveBeenCalledWith("close_terminal_session", {
        id: "t1",
      });
    });

    // The recovery totals describe a ring and a generation that die with the
    // session, so a closed terminal must not keep an entry alive forever
    // (issue #607).
    it("drops the terminal's output recovery counters", async () => {
      mockInvoke.mockResolvedValue(undefined);
      recordTerminalOutputRecovery("t-close-metrics", "gap");
      expect(terminalOutputRecoveryCounters("t-close-metrics").gap).toBe(1);

      await closeTerminalSession("t-close-metrics");

      expect(terminalOutputRecoveryCounters("t-close-metrics").gap).toBe(0);
    });

    it("fences input diagnostics before a pending backend close resolves", async () => {
      let resolveClose!: () => void;
      mockInvoke.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveClose = resolve;
          }),
      );
      const attempt = beginTerminalInputDelivery("t-close-input-fence", 1);

      const close = closeTerminalSession("t-close-input-fence");
      await vi.waitFor(() =>
        expect(mockInvoke).toHaveBeenCalledWith("close_terminal_session", {
          id: "t-close-input-fence",
        }),
      );

      expect(allTerminalInputDeliveryCounters()).toEqual({});
      expect(settleTerminalInputDelivery(attempt, "succeeded")).toBe(false);
      resolveClose();
      await close;
    });

    it("drops the counters even when the close command fails", async () => {
      mockInvoke.mockRejectedValue(new Error("Session 't-close-fail' not found"));
      recordTerminalOutputRecovery("t-close-fail", "gap");

      await expect(closeTerminalSession("t-close-fail")).rejects.toThrow();

      expect(terminalOutputRecoveryCounters("t-close-fail").gap).toBe(0);
    });

    // `closeTerminalSession` is `TerminalView`'s unmount cleanup, so the totals
    // last one backend session rather than one terminal id. The docstring on
    // `terminal-output-recovery-metrics.ts` says exactly that; this pins it so
    // the two cannot drift apart again.
    it("restarts the counters when the same terminal id is remounted", async () => {
      mockInvoke.mockResolvedValue(undefined);
      recordTerminalOutputRecovery("t-remount", "gap");
      recordTerminalOutputRecovery("t-remount", "repair");

      await closeTerminalSession("t-remount");

      expect(terminalOutputRecoveryCounters("t-remount")).toMatchObject({ gap: 0, repair: 0 });
      recordTerminalOutputRecovery("t-remount", "gap");
      expect(terminalOutputRecoveryCounters("t-remount")).toMatchObject({ gap: 1, repair: 0 });
    });

    it("serializes create, unmount close, and immediate remount create per terminal id", async () => {
      const calls: string[] = [];
      let resolveFirstCreate!: (value: TerminalSessionResult) => void;
      let resolveClose!: () => void;
      const session: TerminalSessionResult = {
        id: "lifecycle-1",
        title: "Terminal",
        config: {
          profile: "PowerShell",
          cols: 80,
          rows: 24,
          sync_group: "",
          env: [],
          advertise_true_color: true,
        },
      };
      mockInvoke.mockImplementation((command) => {
        calls.push(command);
        if (calls.length === 1) {
          return new Promise((resolve) => {
            resolveFirstCreate = resolve as (value: TerminalSessionResult) => void;
          });
        }
        if (command === "close_terminal_session") {
          return new Promise<void>((resolve) => {
            resolveClose = resolve;
          });
        }
        return Promise.resolve(session);
      });

      const firstCreate = createTerminalSession("lifecycle-1", "PowerShell", 80, 24, "");
      await vi.waitFor(() => expect(calls).toEqual(["create_terminal_session"]));
      const close = closeTerminalSession("lifecycle-1");
      const replacement = createTerminalSession("lifecycle-1", "PowerShell", 80, 24, "");
      await Promise.resolve();
      expect(calls).toEqual(["create_terminal_session"]);

      resolveFirstCreate(session);
      await firstCreate;
      await vi.waitFor(() =>
        expect(calls).toEqual(["create_terminal_session", "close_terminal_session"]),
      );
      resolveClose();
      await close;
      await expect(replacement).resolves.toEqual(session);
      expect(calls).toEqual([
        "create_terminal_session",
        "close_terminal_session",
        "create_terminal_session",
      ]);
    });
  });

  describe("reconnectTerminalSession", () => {
    it("lets close and replacement create proceed while reconnect never settles", async () => {
      const id = "reconnect-unresolved-close";
      const calls: string[] = [];
      let resolveReconnect!: (generation: number) => void;
      mockInvoke.mockImplementation((command) => {
        calls.push(command);
        if (command === "reconnect_terminal_session") {
          return new Promise<number>((resolve) => {
            resolveReconnect = resolve;
          });
        }
        return Promise.resolve(undefined);
      });
      const reconnect = reconnectTerminalSession(id, 7, 80, 24);
      await vi.waitFor(() => expect(calls).toEqual(["reconnect_terminal_session"]));
      const close = closeTerminalSession(id);
      const replacement = createTerminalSession(id, "PowerShell", 80, 24, "");
      try {
        await vi.waitFor(() =>
          expect(calls).toEqual([
            "reconnect_terminal_session",
            "close_terminal_session",
            "create_terminal_session",
          ]),
        );
        await close;
        await replacement;
      } finally {
        resolveReconnect(8);
        await reconnect;
        await close;
        await replacement;
      }
    });
  });

  describe("checkpointAndCloseHiddenTerminals", () => {
    it("binds explicit restart to the displayed terminal generation", async () => {
      mockInvoke.mockResolvedValue(undefined);
      await checkpointAndCloseTerminalForRestart("terminal-p1", 9);
      expect(mockInvoke).toHaveBeenCalledWith("checkpoint_and_close_terminal_for_restart", {
        id: "terminal-p1",
        generation: 9,
      });
    });

    it("passes the complete eviction set to the backend transaction", async () => {
      mockInvoke.mockResolvedValue({
        closedTerminalIds: ["terminal-p1"],
        failedTerminalIds: ["terminal-p2"],
      });

      await expect(
        checkpointAndCloseHiddenTerminals(["terminal-p1", "terminal-p2"]),
      ).resolves.toEqual({
        closedTerminalIds: ["terminal-p1"],
        failedTerminalIds: ["terminal-p2"],
      });
      expect(mockInvoke).toHaveBeenCalledWith("checkpoint_and_close_hidden_terminals", {
        terminalIds: ["terminal-p1", "terminal-p2"],
      });
    });
  });

  describe("getSyncGroupTerminals", () => {
    it("returns terminal IDs for group", async () => {
      mockInvoke.mockResolvedValue(["t1", "t2"]);
      const result = await getSyncGroupTerminals("project-a");
      expect(mockInvoke).toHaveBeenCalledWith("get_sync_group_terminals", {
        groupName: "project-a",
      });
      expect(result).toEqual(["t1", "t2"]);
    });
  });

  describe("handleLxMessage", () => {
    it("sends lx message and gets response", async () => {
      const resp = { success: true, data: "ok", error: null };
      mockInvoke.mockResolvedValue(resp);

      const result = await handleLxMessage('{"action":"notify","message":"hi","terminal_id":"t1"}');
      expect(mockInvoke).toHaveBeenCalledWith("handle_lx_message", {
        messageJson: '{"action":"notify","message":"hi","terminal_id":"t1"}',
      });
      expect(result.success).toBe(true);
    });
  });

  describe("loadSettings", () => {
    it("invokes load_settings", async () => {
      const settings = { defaultProfile: "PowerShell", profiles: [] };
      mockInvoke.mockResolvedValue(settings);
      const result = await loadSettings();
      expect(mockInvoke).toHaveBeenCalledWith("load_settings");
      expect(result).toEqual(settings);
    });
  });

  describe("saveSettings", () => {
    it("invokes save_settings with settings", async () => {
      mockInvoke.mockResolvedValue(undefined);
      const settings = { defaultProfile: "PowerShell", profiles: [] } as any;
      await saveSettings(settings);
      expect(mockInvoke).toHaveBeenCalledWith("save_settings", {
        settings,
      });
    });

    it("rejects every regular settings write while recovery is unacknowledged", async () => {
      setBlockPersist(true);
      const settings = { defaultProfile: "PowerShell", profiles: [] } as any;

      await expect(saveSettings(settings)).rejects.toThrow(
        "Settings persistence is blocked until recovery is acknowledged",
      );

      expect(mockInvoke).not.toHaveBeenCalled();
    });

    it("still permits the explicit settings reset while regular writes are blocked", async () => {
      setBlockPersist(true);
      mockInvoke.mockResolvedValue({ defaultProfile: "PowerShell", profiles: [] });

      await resetSettings();

      expect(mockInvoke).toHaveBeenCalledWith("reset_settings");
    });

    it("permits the explicit recovery acknowledgement while regular writes are blocked", async () => {
      setBlockPersist(true);
      mockInvoke.mockResolvedValue({ defaultProfile: "PowerShell", profiles: [] });

      await acknowledgeSettingsRecovery("revision-a");

      expect(mockInvoke).toHaveBeenCalledWith("acknowledge_settings_recovery", {
        expectedRecoveryRevision: "revision-a",
      });
    });

    it("recognizes only structured recovery acknowledgement errors", () => {
      expect(
        isSettingsRecoveryAcknowledgeError({
          kind: "runtimeReconcileFailed",
          message: "runtime unavailable",
        }),
      ).toBe(true);
      expect(isSettingsRecoveryAcknowledgeError(new Error("runtime unavailable"))).toBe(false);
      expect(
        isSettingsRecoveryAcknowledgeError({ kind: "unknown", message: "runtime unavailable" }),
      ).toBe(false);
    });
  });

  describe("remote access", () => {
    it("invokes get_remote_access_status", async () => {
      const status = {
        effectiveEnabled: true,
        persistentEnabled: false,
        runtimeEnabled: true,
        authTokenConfigured: true,
        effectiveAuthToken: "secret",
      };
      mockInvoke.mockResolvedValue(status);

      await expect(getRemoteAccessStatus()).resolves.toEqual(status);
      expect(mockInvoke).toHaveBeenCalledWith("get_remote_access_status");
    });

    it("invokes set_remote_runtime_access", async () => {
      mockInvoke.mockResolvedValue({
        effectiveEnabled: true,
        persistentEnabled: false,
        runtimeEnabled: true,
        authTokenConfigured: true,
        effectiveAuthToken: "secret",
      });

      await setRemoteRuntimeAccess(true, "secret");

      expect(mockInvoke).toHaveBeenCalledWith("set_remote_runtime_access", {
        enabled: true,
        authToken: "secret",
      });
    });

    it("invokes get_remote_host_candidates", async () => {
      const candidates = [{ kind: "loopback", host: "127.0.0.1", label: "Localhost 127.0.0.1" }];
      mockInvoke.mockResolvedValue(candidates);

      await expect(getRemoteHostCandidates()).resolves.toEqual(candidates);
      expect(mockInvoke).toHaveBeenCalledWith("get_remote_host_candidates");
    });

    it("invokes get_cloud_status", async () => {
      const status = { connected: true, instanceId: "instance-1", lastError: null };
      mockInvoke.mockResolvedValue(status);

      await expect(getCloudStatus()).resolves.toEqual(status);
      expect(mockInvoke).toHaveBeenCalledWith("get_cloud_status");
    });

    it("invokes cloud_connect_start", async () => {
      const status = { connected: false, instanceId: "instance-1", lastError: null };
      mockInvoke.mockResolvedValue(status);

      await expect(cloudConnectStart()).resolves.toEqual(status);
      expect(mockInvoke).toHaveBeenCalledWith("cloud_connect_start");
    });

    it("invokes cloud_disconnect", async () => {
      const status = { connected: false, instanceId: null, lastError: null };
      mockInvoke.mockResolvedValue(status);

      await expect(cloudDisconnect()).resolves.toEqual(status);
      expect(mockInvoke).toHaveBeenCalledWith("cloud_disconnect");
    });

    it("returns the copyable Android invitation only from the create command", async () => {
      const empty = { paired: false, endpoint: null, instanceId: null };
      const created = {
        status: {
          paired: true,
          endpoint: "https://relay.example.test/",
          instanceId: "instance-1",
        },
        qrSvg: "<svg />",
        pairingPayload: "laymux://pair/v2?secret=copy-me",
      };
      mockInvoke
        .mockResolvedValueOnce(empty)
        .mockResolvedValueOnce(created)
        .mockResolvedValueOnce(empty);

      await expect(getAndroidPairingStatus()).resolves.toEqual(empty);
      await expect(createAndroidPairingQr()).resolves.toEqual(created);
      await expect(revokeAndroidPairing()).resolves.toEqual(empty);

      expect(mockInvoke).toHaveBeenNthCalledWith(1, "get_android_pairing_status");
      expect(mockInvoke).toHaveBeenNthCalledWith(2, "create_android_pairing_qr");
      expect(mockInvoke).toHaveBeenNthCalledWith(3, "revoke_android_pairing");
      expect(mockInvoke.mock.calls.every((call) => call.length === 1)).toBe(true);
    });
  });

  describe("onTerminalOutput", () => {
    it("listens for terminal output events", async () => {
      const unlisten = vi.fn();
      mockListen.mockResolvedValue(unlisten);

      const callback = vi.fn();
      await onTerminalOutput("t1", callback);

      expect(mockListen).toHaveBeenCalledWith("terminal-output-t1", expect.any(Function));
    });

    it("listens for versioned sequenced output events", async () => {
      mockListen.mockResolvedValue(vi.fn());
      const callback = vi.fn();
      await onTerminalOutputV2("t1", callback);

      expect(mockListen).toHaveBeenCalledWith("terminal-output-v2-t1", expect.any(Function));
      const handler = mockListen.mock.calls.at(-1)?.[1] as
        ((event: { payload: unknown }) => void) | undefined;
      const payload = { seqStart: 4, seqEnd: 6, data: [65, 66] };
      handler?.({ payload });
      expect(callback).toHaveBeenCalledWith(payload);
    });
  });

  describe("onOpenFile", () => {
    it("listens for open-file events", async () => {
      const unlisten = vi.fn();
      mockListen.mockResolvedValue(unlisten);

      const callback = vi.fn();
      await onOpenFile(callback);

      expect(mockListen).toHaveBeenCalledWith("open-file", expect.any(Function));
    });
  });
});
