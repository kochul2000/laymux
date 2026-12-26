import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { TerminalOutputEnvelopePayload } from "./terminal-output-envelope";
import {
  acknowledgeTerminalOutputEnvelope,
  closeTerminalOutputContinuation,
  failStopTerminalOutputSurface,
  holdTerminalOutputContinuation,
  onTerminalOutputFailStopped,
  onTerminalOutputV3,
  probeTerminalOutputEnvelopes,
  repairTerminalOutputEnvelope,
  type TerminalOutputAttachmentPayload,
  type TerminalOutputEnvelopeRepairStatus,
} from "./tauri-api";

const mockInvoke = vi.mocked(invoke);
const mockListen = vi.mocked(listen);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("terminal output v3 Tauri API", () => {
  it("터미널마다 세대, 리스, 출력 권한과 다음 순번을 묶어 전송한다", async () => {
    const requests = [
      {
        terminalId: "one",
        generation: 7,
        token: "lease",
        envelopeId: 3,
        grantId: null,
        seqStart: 9,
      },
      {
        terminalId: "two",
        generation: 8,
        token: "next",
        envelopeId: 4,
        grantId: "grant",
        seqStart: 12,
      },
    ];
    mockInvoke.mockResolvedValueOnce(["idle", "repair"]);
    expect(await probeTerminalOutputEnvelopes(requests)).toEqual(["idle", "repair"]);
    expect(mockInvoke).toHaveBeenCalledWith("probe_terminal_output_envelopes", { requests });
  });
  it("reads announced bytes through a binary IPC and preserves the backing", async () => {
    mockListen.mockResolvedValue(vi.fn());
    const metadata = {
      version: 3,
      generation: 9,
      leaseToken: "lease-9",
      envelopeId: 12,
      grantId: null,
      seqStart: 100,
      seqEnd: 102,
      deltaEnds: [2],
      geometryRuns: [{ deltaIndex: 0, geometry: { revision: 1, cols: 80, rows: 24 } }],
    };
    const header = new TextEncoder().encode(JSON.stringify(metadata));
    const packet = new Uint8Array(4 + header.length + 2);
    new DataView(packet.buffer).setUint32(0, header.length, true);
    packet.set(header, 4);
    packet.set([65, 255], 4 + header.length);
    mockInvoke.mockResolvedValue(packet.buffer);
    const callback = vi.fn();
    await onTerminalOutputV3("term-7", callback);
    const handler = mockListen.mock.calls[0][1] as (event: { payload: unknown }) => void;
    handler({
      payload: {
        transport: "binary",
        version: 3,
        generation: 9,
        leaseToken: "lease-9",
        envelopeId: 12,
        grantId: null,
        seqStart: 100,
        seqEnd: 102,
      },
    });
    await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(1));
    expect(mockInvoke).toHaveBeenCalledWith("read_terminal_output_envelope_binary", {
      id: "term-7",
      generation: 9,
      token: "lease-9",
      envelopeId: 12,
      grantId: null,
      seqStart: 100,
      seqEnd: 102,
    });
    expect(callback.mock.calls[0][0].data.buffer).toBe(packet.buffer);
  });
  it("hands the input echo of a notice to its listener before the envelope is read", async () => {
    mockListen.mockResolvedValue(vi.fn());
    let read!: (packet: ArrayBuffer) => void;
    mockInvoke.mockReturnValue(new Promise<ArrayBuffer>((resolve) => (read = resolve)));
    const echoes = vi.fn();
    await onTerminalOutputV3("term-7", vi.fn(), vi.fn(), echoes);
    const handler = mockListen.mock.calls[0][1] as (event: { payload: unknown }) => void;
    const notice = {
      transport: "binary",
      version: 3,
      generation: 9,
      leaseToken: "lease-9",
      envelopeId: 12,
      grantId: null,
      seqStart: 100,
      seqEnd: 102,
    };
    const echo = { probe: 4, startedAtMs: 10, writtenMs: 1, outputMs: 2, emittedMs: 3 };

    handler({ payload: notice });
    expect(echoes).not.toHaveBeenCalled();
    handler({ payload: { ...notice, envelopeId: 13, seqStart: 102, seqEnd: 110, echo } });

    expect(echoes).toHaveBeenCalledTimes(1);
    expect(echoes).toHaveBeenCalledWith(echo, 102, 110);
    read(new ArrayBuffer(0));
  });
  it("starts reading an envelope even when its input echo listener fails", async () => {
    mockListen.mockResolvedValue(vi.fn());
    mockInvoke.mockReturnValue(new Promise<ArrayBuffer>(() => {}));
    const echoes = vi.fn(() => {
      throw new Error("echo listener failed");
    });
    await onTerminalOutputV3("term-7", vi.fn(), vi.fn(), echoes);
    const handler = mockListen.mock.calls[0][1] as (event: { payload: unknown }) => void;
    const echo = { probe: 4, startedAtMs: 10, writtenMs: 1, outputMs: 2, emittedMs: 3 };

    // 리스너의 오류가 어디로 가는지는 이 테스트가 정하지 않는다. 읽기가 시작됐는지만 본다.
    try {
      handler({
        payload: {
          transport: "binary",
          version: 3,
          generation: 9,
          leaseToken: "lease-9",
          envelopeId: 13,
          grantId: null,
          seqStart: 102,
          seqEnd: 110,
          echo,
        },
      });
    } catch {
      // 위와 같다.
    }

    expect(echoes).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith(
      "read_terminal_output_envelope_binary",
      expect.objectContaining({ id: "term-7", envelopeId: 13 }),
    );
  });
  it("requires the next envelope identity in attach flow control", () => {
    expectTypeOf<
      TerminalOutputAttachmentPayload["flowControl"]["nextEnvelopeId"]
    >().toEqualTypeOf<number>();
  });

  it("listens on the terminal-scoped v3 event and forwards the payload without copying", async () => {
    mockListen.mockResolvedValue(vi.fn());
    const callback = vi.fn();
    await onTerminalOutputV3("term-7", callback);

    expect(mockListen).toHaveBeenCalledWith("terminal-output-v3-term-7", expect.any(Function));
    const handler = mockListen.mock.calls[0]?.[1] as
      ((event: { payload: TerminalOutputEnvelopePayload }) => void) | undefined;
    const payload: TerminalOutputEnvelopePayload = {
      version: 3,
      generation: 9,
      leaseToken: "lease-9",
      envelopeId: 12,
      grantId: "grant-4",
      seqStart: 100,
      seqEnd: 102,
      data: new Uint8Array([65, 66]),
      deltaEnds: [1, 2],
      geometryRuns: [{ deltaIndex: 0, geometry: { revision: 3, cols: 120, rows: 40 } }],
    };

    handler?.({ payload });

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback.mock.calls[0][0]).toBe(payload);
    expect(callback.mock.calls[0][0].data).toBe(payload.data);
  });

  it("acknowledges one full envelope identity and parsed receipt range", async () => {
    mockInvoke.mockResolvedValue(true);

    await expect(
      acknowledgeTerminalOutputEnvelope("term-7", 9, "lease-9", 12, "grant-4", 102),
    ).resolves.toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith("acknowledge_terminal_output_envelope", {
      id: "term-7",
      generation: 9,
      token: "lease-9",
      envelopeId: 12,
      grantId: "grant-4",
      seqEnd: 102,
    });
  });

  it("requests one exact envelope repair and preserves the typed status response", async () => {
    const response = {
      status: "exact" as const,
      envelope: {
        version: 3,
        generation: 9,
        leaseToken: "lease-9",
        envelopeId: 12,
        grantId: "grant-4",
        seqStart: 100,
        seqEnd: 102,
        data: [65, 66],
        deltaEnds: [1, 2],
        geometryRuns: [{ deltaIndex: 0, geometry: { revision: 3, cols: 120, rows: 40 } }],
      },
    };
    mockInvoke.mockResolvedValue(response);

    await expect(
      repairTerminalOutputEnvelope("term-7", 9, "lease-9", 12, "grant-4", 100),
    ).resolves.toBe(response);
    expect(mockInvoke).toHaveBeenCalledWith("repair_terminal_output_envelope", {
      id: "term-7",
      generation: 9,
      token: "lease-9",
      envelopeId: 12,
      grantId: "grant-4",
      seqStart: 100,
    });
    expectTypeOf<TerminalOutputEnvelopeRepairStatus>().toEqualTypeOf<
      | "idle"
      | "eventPending"
      | "exact"
      | "stale"
      | "alreadyReceipted"
      | "receiptAdvanced"
      | "mismatch"
      | "exhausted"
    >();
  });

  it("holds continuation credit with the opener's full identity", async () => {
    mockInvoke.mockResolvedValue(false);

    await expect(
      holdTerminalOutputContinuation("term-7", 9, "lease-9", 12, "grant-4", 100),
    ).resolves.toBe(false);
    expect(mockInvoke).toHaveBeenCalledWith("hold_terminal_output_continuation", {
      id: "term-7",
      generation: 9,
      token: "lease-9",
      envelopeId: 12,
      grantId: "grant-4",
      frameStartSeq: 100,
    });
  });

  it("closes or aborts continuation with the grant identity and reason", async () => {
    mockInvoke.mockResolvedValue(true);

    await expect(
      closeTerminalOutputContinuation("term-7", 9, "lease-9", 12, "grant-4", 144, "abort:timeout"),
    ).resolves.toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith("close_terminal_output_continuation", {
      id: "term-7",
      generation: 9,
      token: "lease-9",
      envelopeId: 12,
      grantId: "grant-4",
      closeSeq: 144,
      reason: "abort:timeout",
    });
  });

  it("reports a typed current surface failure with the full lease identity", async () => {
    mockInvoke.mockResolvedValue(true);

    await expect(
      failStopTerminalOutputSurface("term-7", 9, "lease-9", "control_orphan_cap"),
    ).resolves.toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith("fail_stop_terminal_output_surface", {
      id: "term-7",
      generation: 9,
      token: "lease-9",
      reason: "control_orphan_cap",
    });
  });

  it("정상 정리도 기존 종료 코드를 유지하고 내부 표시만 추가한다", async () => {
    mockInvoke.mockResolvedValue(true);
    await failStopTerminalOutputSurface("term-7", 9, "lease-9", "surface_disposed");
    expect(mockInvoke).toHaveBeenCalledWith("fail_stop_terminal_output_surface", {
      id: "term-7",
      generation: 9,
      token: "lease-9",
      reason: "surface_unavailable",
      surfaceDisposed: true,
    });
  });

  it("listens for backend surface fail-stop payloads on the shared event", async () => {
    mockListen.mockResolvedValue(vi.fn());
    const callback = vi.fn();
    await onTerminalOutputFailStopped(callback);

    expect(mockListen).toHaveBeenCalledWith("terminal-output-fail-stopped", expect.any(Function));
    const handler = mockListen.mock.calls[0]?.[1] as
      | ((event: {
          payload: {
            terminalId: string;
            generation: number;
            leaseToken: string;
            reason: string;
          };
        }) => void)
      | undefined;
    const payload = {
      terminalId: "term-7",
      generation: 9,
      leaseToken: "lease-9",
      reason: "continuation_expired",
    };

    handler?.({ payload });

    expect(callback).toHaveBeenCalledWith(payload);
  });

  it("propagates backend contract errors instead of translating them to stale", async () => {
    const failure = new Error("identity conflict");
    mockInvoke.mockRejectedValue(failure);

    await expect(
      closeTerminalOutputContinuation("term-7", 9, "lease-9", 12, "grant-4", 144, "close"),
    ).rejects.toBe(failure);
  });
});
