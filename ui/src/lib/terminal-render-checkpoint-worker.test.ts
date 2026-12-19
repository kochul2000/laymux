import { describe, expect, it, vi } from "vitest";
import {
  TerminalRenderCheckpointWorker,
  type CheckpointWorkerPort,
  type CheckpointWorkerRequest,
  type CheckpointWorkerResponse,
} from "./terminal-render-checkpoint-worker";
import type { TerminalOutputAttachment } from "./terminal-output-attach-coordinator";
import type { TerminalRenderCheckpoint } from "./terminal-render-checkpoint";
import { TerminalParserAdmission } from "./terminal-parser-admission";
import { TerminalWriteFairScheduler } from "./terminal-write-fair-scheduler";
import {
  recordTerminalParserTiming,
  terminalOutputPipelineCounters,
} from "./terminal-output-pipeline-metrics";

class Port implements CheckpointWorkerPort {
  onmessage: CheckpointWorkerPort["onmessage"] = null;
  onerror: CheckpointWorkerPort["onerror"] = null;
  onmessageerror: CheckpointWorkerPort["onmessageerror"] = null;
  messages: CheckpointWorkerRequest[] = [];
  transfers: Transferable[][] = [];
  terminated = false;
  postMessage(message: CheckpointWorkerRequest, transfer: Transferable[]) {
    this.messages.push(message);
    this.transfers.push(transfer);
  }
  terminate() {
    this.terminated = true;
  }
  reply(id: number, result?: TerminalRenderCheckpoint) {
    this.onmessage?.({ data: { id, ok: true, result } } as MessageEvent<CheckpointWorkerResponse>);
  }
}
const geometry = { revision: 1, cols: 80, rows: 24 };
const attachment = {
  state: { generation: 1, snapshotStartSeq: 0, snapshotSeq: 0, geometry },
  snapshot: new Uint8Array(),
} as TerminalOutputAttachment;
async function attach(model: TerminalRenderCheckpointWorker, port: Port) {
  const result = model.attach(attachment);
  await vi.waitFor(() => expect(port.messages).toHaveLength(1));
  port.reply(port.messages[0].id);
  await vi.waitFor(() => expect(port.messages).toHaveLength(2));
  port.reply(port.messages[1].id);
  await result;
}
describe("checkpoint Worker admission and ownership", () => {
  it.each(["실패", "폐기"])(
    "Worker %s와 크기 변경·재연결이 겹쳐도 이전 응답을 격리하고 다음 화면에 차례를 넘긴다",
    async (reason) => {
      const tasks: Array<() => void> = [];
      const scheduler = new TerminalWriteFairScheduler((task) => tasks.push(task));
      const admission = new TerminalParserAdmission(scheduler, Symbol(), () => "background");
      const port = new Port();
      const model = new TerminalRenderCheckpointWorker({ admission, createWorker: () => port });
      const nextPort = new Port();
      const replacement = new TerminalRenderCheckpointWorker({
        admission,
        createWorker: () => nextPort,
      });
      const segment = {
        generation: 1,
        seqStart: 0,
        seqEnd: 1,
        data: new Uint8Array([65]),
        geometry,
      };
      try {
        const applied = model.apply(segment);
        const resized = model.apply({
          ...segment,
          seqStart: 1,
          seqEnd: 2,
          geometry: { ...geometry, revision: 2, cols: 100 },
        });
        const oldResults = Promise.allSettled([applied, resized]);
        await Promise.resolve();
        const lateReply = port.onmessage;
        let finishMain!: () => void;
        scheduler.request(Symbol(), (release) => {
          finishMain = release;
        });
        expect(tasks).toHaveLength(0);
        expect(port.messages).toHaveLength(1);
        if (reason === "실패") port.onmessageerror?.(new MessageEvent("messageerror"));
        model.dispose();
        expect((await oldResults).map(({ status }) => status)).toEqual(["rejected", "rejected"]);
        expect(tasks).toHaveLength(1);
        tasks.shift()!();
        const first = replacement.apply({ ...segment, generation: 2 });
        await Promise.resolve();
        expect(nextPort.messages).toHaveLength(0);
        expect(tasks).toHaveLength(0);
        finishMain();
        tasks.shift()!();
        expect(nextPort.messages[0]).toMatchObject({
          op: "apply",
          segment: { generation: 2, seqStart: 0 },
        });
        lateReply?.({ data: { id: 1, ok: true } } as MessageEvent<CheckpointWorkerResponse>);
        const sibling = vi.fn((release: () => void) => release());
        admission.request("visible", sibling);
        expect(sibling).not.toHaveBeenCalled();
        expect(tasks).toHaveLength(0);
        nextPort.reply(1);
        await first;
        await vi.waitFor(() => expect(tasks).toHaveLength(1));
        tasks.shift()!();
        expect(sibling).toHaveBeenCalledOnce();
        expect(scheduler.isIdleForTests()).toBe(true);
      } finally {
        model.dispose();
        replacement.dispose();
        admission.dispose();
      }
    },
  );

  it("승인과 Worker 왕복 계측이 모두 실패해도 파싱을 완료하고 다음 터미널에 차례를 넘긴다", async () => {
    const tasks: Array<() => void> = [];
    const scheduler = new TerminalWriteFairScheduler((task) => tasks.push(task));
    const measured: string[] = [];
    const admission = new TerminalParserAdmission(
      scheduler,
      Symbol(),
      () => "foreground",
      undefined,
      (stage) => {
        measured.push(stage);
        throw new Error("진단 실패");
      },
    );
    const port = new Port();
    const model = new TerminalRenderCheckpointWorker({ admission, createWorker: () => port });
    const visible = vi.fn((release: () => void) => release());
    const other = vi.fn((release: () => void) => release());
    try {
      admission.request("visible", visible);
      expect(visible).toHaveBeenCalledOnce();
      const applying = model.apply({
        generation: 1,
        seqStart: 0,
        seqEnd: 1,
        data: new Uint8Array([65]),
        geometry,
      });
      await Promise.resolve();
      scheduler.request(Symbol(), other);
      expect(other).not.toHaveBeenCalled();
      expect(tasks).toHaveLength(0);
      port.reply(port.messages[0].id);
      await expect(applying).resolves.toBeUndefined();
      await vi.waitFor(() => expect(tasks).toHaveLength(1));
      tasks.shift()!();
      expect(measured).toEqual(["visibleWait", "checkpointWait", "workerRoundTrip"]);
      expect(other).toHaveBeenCalledOnce();
      expect(scheduler.isIdleForTests()).toBe(true);
    } finally {
      model.dispose();
      admission.dispose();
    }
  });

  it("화면·체크포인트 승인 대기와 성공한 Worker 왕복을 따로 기록한다", async () => {
    const tasks: Array<() => void> = [];
    const scheduler = new TerminalWriteFairScheduler((task) => tasks.push(task));
    const admission = new TerminalParserAdmission(
      scheduler,
      Symbol(),
      () => "foreground",
      undefined,
      (stage, ms) => recordTerminalParserTiming("timed", stage, ms),
    );
    const port = new Port();
    const model = new TerminalRenderCheckpointWorker({ admission, createWorker: () => port });
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    try {
      let finish!: () => void;
      admission.request("visible", (release) => (finish = release));
      const apply = (seqStart: number) =>
        model.apply({
          generation: 1,
          seqStart,
          seqEnd: seqStart + 1,
          data: new Uint8Array([65]),
          geometry,
        });
      const first = apply(0);
      const second = apply(1);
      await Promise.resolve();
      now.mockReturnValue(7);
      finish();
      tasks.shift()!();
      admission.request("visible", (release) => release());
      expect(terminalOutputPipelineCounters("timed").workerRoundTripCount).toBe(0);
      now.mockReturnValue(18);
      port.reply(port.messages[0].id);
      await first;
      await vi.waitFor(() => expect(port.messages).toHaveLength(2));
      now.mockReturnValue(23);
      port.reply(port.messages[1].id);
      await second;
      await vi.waitFor(() => expect(tasks).toHaveLength(1));
      tasks.shift()!();
      expect(terminalOutputPipelineCounters("timed")).toMatchObject({
        visibleWaitCount: 2,
        visibleWaitTotalMs: 16,
        visibleWaitMaxMs: 16,
        checkpointWaitCount: 2,
        checkpointWaitTotalMs: 7,
        checkpointWaitMaxMs: 7,
        workerRoundTripCount: 2,
        workerRoundTripTotalMs: 16,
        workerRoundTripMaxMs: 11,
      });
    } finally {
      now.mockRestore();
      model.dispose();
      admission.dispose();
    }
  });
  it("ignores late errors from a disposed Worker without cancelling its replacement", async () => {
    const admission = { request: vi.fn(), cancel: vi.fn() };
    const oldPort = new Port();
    const oldModel = new TerminalRenderCheckpointWorker({ admission, createWorker: () => oldPort });
    await attach(oldModel, oldPort);
    const lateError = oldPort.onerror;
    const lateMessageError = oldPort.onmessageerror;
    oldModel.dispose();
    const newPort = new Port();
    const newModel = new TerminalRenderCheckpointWorker({ admission, createWorker: () => newPort });
    await attach(newModel, newPort);
    const applying = newModel.apply({
      generation: 1,
      seqStart: 0,
      seqEnd: 1,
      data: new Uint8Array([65]),
      geometry,
    });
    await vi.waitFor(() => expect(admission.request).toHaveBeenCalledTimes(1));
    admission.cancel.mockClear();
    lateError?.(new ErrorEvent("error", { message: "late old worker error" }));
    lateMessageError?.(new MessageEvent("messageerror"));
    expect(admission.cancel).not.toHaveBeenCalled();
    expect(oldPort.onerror).toBeNull();
    expect(oldPort.onmessageerror).toBeNull();
    const grant = admission.request.mock.calls[0][1] as (
      release: () => void,
      context: { maxBytes: number },
    ) => void;
    grant(() => {}, { maxBytes: 4096 });
    newPort.reply(newPort.messages.at(-1)!.id);
    await applying;
    newModel.dispose();
  });
  it("includes admission queue time in the capture deadline", async () => {
    const port = new Port();
    const admission = { request: vi.fn(), cancel: vi.fn() };
    const model = new TerminalRenderCheckpointWorker({ admission, createWorker: () => port });
    await attach(model, port);
    const applying = model.apply({
      generation: 1,
      seqStart: 0,
      seqEnd: 1,
      data: new Uint8Array([65]),
      geometry,
    });
    await vi.waitFor(() => expect(admission.request).toHaveBeenCalled());
    vi.useFakeTimers();
    try {
      const capturing = model.capture({ generation: 1, seq: 1, geometry }, 1024);
      const rejected = expect(capturing).rejects.toThrow("did not reach seq");
      await vi.advanceTimersByTimeAsync(3_000);
      await rejected;
      expect(port.messages).toHaveLength(2);
      model.dispose();
      await expect(applying).rejects.toThrow("disposed");
    } finally {
      model.dispose();
      vi.useRealTimers();
    }
  });
  it("allows later writes while capture waits for a future source target", async () => {
    const port = new Port();
    const model = new TerminalRenderCheckpointWorker({ createWorker: () => port });
    await attach(model, port);
    const capturing = model.capture({ generation: 1, seq: 1, geometry }, 1024);
    await vi.waitFor(() => expect(port.messages).toHaveLength(3));
    const applying = model.apply({
      generation: 1,
      seqStart: 0,
      seqEnd: 1,
      data: new Uint8Array([65]),
      geometry,
    });
    await vi.waitFor(() => expect(port.messages).toHaveLength(4));
    port.reply(port.messages[3].id);
    await applying;
    const checkpoint = { generation: 1, seq: 1, geometry, data: "A" };
    port.reply(port.messages[2].id, checkpoint);
    await expect(capturing).resolves.toEqual(checkpoint);
    model.dispose();
  });
  it("terminates a worker that never acknowledges an accepted request", async () => {
    const port = new Port();
    const model = new TerminalRenderCheckpointWorker({ createWorker: () => port, timeoutMs: 20 });
    await expect(model.attach(attachment)).rejects.toThrow("timed out");
    expect(port.terminated).toBe(true);
  });
  it("transfers a private slice and releases admission only after the Worker ACK", async () => {
    const port = new Port();
    let grant: ((release: () => void, turn: { maxBytes: number }) => void) | undefined;
    const admission = {
      request: vi.fn((_lane, callback) => {
        grant = callback;
      }),
      cancel: vi.fn(),
    };
    const model = new TerminalRenderCheckpointWorker({ admission, createWorker: () => port });
    await attach(model, port);
    const source = new Uint8Array([65, 66, 67]);
    const applying = model.apply({ generation: 1, seqStart: 0, seqEnd: 3, data: source, geometry });
    await vi.waitFor(() => expect(admission.request).toHaveBeenCalledTimes(1));
    expect(port.messages).toHaveLength(2);
    const release = vi.fn();
    grant?.(release, { maxBytes: 64 * 1024 });
    const message = port.messages[2];
    expect(message.op).toBe("apply");
    if (message.op !== "apply") throw new Error("expected apply");
    expect(message.segment.data.buffer).not.toBe(source.buffer);
    expect(port.transfers[2]).toEqual([message.segment.data.buffer]);
    expect(source).toEqual(new Uint8Array([65, 66, 67]));
    expect(release).not.toHaveBeenCalled();
    port.reply(message.id);
    await applying;
    expect(release).toHaveBeenCalledTimes(1);
    model.dispose();
  });
  it("rejects an accepted write on disposal and ignores its late ACK", async () => {
    const port = new Port();
    const model = new TerminalRenderCheckpointWorker({ createWorker: () => port });
    await attach(model, port);
    const applying = model.apply({
      generation: 1,
      seqStart: 0,
      seqEnd: 1,
      data: new Uint8Array([65]),
      geometry,
    });
    await vi.waitFor(() => expect(port.messages).toHaveLength(3));
    model.dispose();
    await expect(applying).rejects.toThrow("disposed");
    port.reply(port.messages[2].id);
    expect(port.terminated).toBe(true);
  });
  it("a Worker communication failure rejects pending work", async () => {
    const port = new Port();
    const model = new TerminalRenderCheckpointWorker({ createWorker: () => port });
    const attaching = model.attach(attachment);
    await vi.waitFor(() => expect(port.messages).toHaveLength(1));
    port.onerror?.(new ErrorEvent("error", { message: "crash" }));
    await expect(attaching).rejects.toThrow("crash");
    expect(port.terminated).toBe(true);
  });
});
