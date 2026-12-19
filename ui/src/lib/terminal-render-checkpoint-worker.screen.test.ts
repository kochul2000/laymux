import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker as NodeWorker } from "node:worker_threads";
import { Terminal } from "@xterm/xterm";
import { TerminalRenderCheckpointModel } from "./terminal-render-checkpoint";
import {
  TerminalRenderCheckpointWorker,
  type CheckpointWorkerPort,
} from "./terminal-render-checkpoint-worker";
import { activateTerminalUnicodeProvider } from "./terminal-unicode-width";
import type { TerminalOutputAttachment } from "./terminal-output-attach-coordinator";
import { agentClearComposer } from "./agent-clear-composer";
import { TerminalParserAdmission } from "./terminal-parser-admission";
import { TerminalWriteFairScheduler } from "./terminal-write-fair-scheduler";

const buildDir = mkdtempSync(path.join(tmpdir(), "laymux-checkpoint-worker-"));
let asset: string;
const workers: NodeWorker[] = [];
const encoder = new TextEncoder();
beforeAll(() => {
  // Build the actual browser Worker independently of the application's dist.
  execFileSync(process.execPath, ["node_modules/vite/bin/vite.js", "build", "--outDir", buildDir], {
    cwd: process.cwd(),
    windowsHide: true,
    stdio: "pipe",
  });
  const file = readdirSync(path.join(buildDir, "assets")).find(
    (name) => name.startsWith("terminal-render-checkpoint.worker-") && name.endsWith(".js"),
  );
  if (!file) throw new Error("built checkpoint Worker asset missing");
  asset = pathToFileURL(path.join(buildDir, "assets", file)).href;
}, 20_000);
afterAll(async () => {
  await Promise.all(workers.map((worker) => worker.terminate()));
  if (
    path.dirname(path.resolve(buildDir)) !== path.resolve(tmpdir()) ||
    !path.basename(buildDir).startsWith("laymux-checkpoint-worker-")
  ) {
    throw new Error("refusing to remove an unexpected Worker build directory");
  }
  rmSync(buildDir, { recursive: true, force: true });
});

function createWorker(): CheckpointWorkerPort {
  const native = new NodeWorker(
    `
    const {parentPort,workerData}=require('node:worker_threads');
    const events=new EventTarget();
    globalThis.addEventListener=events.addEventListener.bind(events);
    globalThis.removeEventListener=events.removeEventListener.bind(events);
    globalThis.postMessage=message=>parentPort.postMessage(message);
    // Use browser Worker globals: Node's process flag can hide accidental DOM
    // imports in xterm's browser bundle.
    globalThis.process=undefined;
    const ready=import(workerData.url);
    parentPort.on('message',async data=>{await ready;globalThis.onmessage({data});});
  `,
    { eval: true, workerData: { url: asset } },
  );
  workers.push(native);
  const port: CheckpointWorkerPort = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage: (message, transfer) => native.postMessage(message, transfer as ArrayBuffer[]),
    terminate: () => {
      void native.terminate();
    },
  };
  native.on("message", (data) => port.onmessage?.({ data } as MessageEvent));
  native.on("error", (error) =>
    port.onerror?.({ message: error.message, preventDefault() {} } as ErrorEvent),
  );
  return port;
}

describe("built checkpoint Worker screen parity", () => {
  it("다른 터미널의 느린 Worker 뒤에 쌓인 크기 변경 전후의 셀을 순서대로 반영한다", async () => {
    const scheduler = new TerminalWriteFairScheduler();
    const slowOwner = Symbol();
    const slow = new TerminalParserAdmission(scheduler, slowOwner, () => "background");
    const fast = new TerminalParserAdmission(scheduler, Symbol(), () => "foreground");
    const port = createWorker();
    const blocked = new TerminalRenderCheckpointWorker({
      admission: slow,
      createWorker: () => port,
    });
    const moving = new TerminalRenderCheckpointWorker({ admission: fast, createWorker });
    const geometry = { revision: 1, cols: 16, rows: 4 };
    const resized = { revision: 2, cols: 20, rows: 5 };
    const initial = {
      state: { generation: 11, snapshotStartSeq: 0, snapshotSeq: 0, geometry },
      snapshot: new Uint8Array(),
    } as TerminalOutputAttachment;
    const data = encoder.encode("FIRST");
    const segment = { generation: 11, seqStart: 0, seqEnd: data.length, geometry, data };
    try {
      await Promise.all([blocked.attach(initial), moving.attach(initial)]);
      const receive = port.onmessage!;
      let resume!: () => void;
      const paused = new Promise<void>((resolve) => {
        port.onmessage = (event) => {
          resume = () => {
            port.onmessage = receive;
            receive(event);
          };
          resolve();
        };
      });
      const waiting = blocked.apply(segment);
      await paused;
      const first = moving.apply(segment);
      const suffix = encoder.encode(" SECOND");
      const seq = data.length + suffix.length;
      const second = moving.apply({
        ...segment,
        seqStart: data.length,
        seqEnd: seq,
        data: suffix,
        geometry: resized,
      });
      await Promise.resolve();
      expect(scheduler.hasPendingOtherOwner(slowOwner)).toBe(true);
      resume();
      await Promise.all([waiting, first, second]);
      const result = await moving.capture({ generation: 11, seq, geometry: resized }, 4096);
      expect(result.seq).toBe(seq);
      const visible = new Terminal({
        allowProposedApi: true,
        cols: resized.cols,
        rows: resized.rows,
      });
      try {
        await new Promise<void>((resolve) => visible.write(result.data, resolve));
        expect(visible.buffer.active.getLine(0)?.translateToString(true)).toBe("FIRST SECOND");
      } finally {
        visible.dispose();
      }
      const original = await blocked.capture({ generation: 11, seq: data.length, geometry }, 4096);
      expect(original.data).toContain("FIRST");
      expect(original.data).not.toContain("SECOND");
    } finally {
      blocked.dispose();
      moving.dispose();
      slow.dispose();
      fast.dispose();
    }
  });
  it.each(["Claude", "Codex"] as const)(
    "%s의 리모트 입력창은 좁은 PC 격자와 달라도 PTY 격자로 판독한다",
    async (provider) => {
      const worker = new TerminalRenderCheckpointWorker({ createWorker });
      const local = new TerminalRenderCheckpointModel();
      const visible = new Terminal({ cols: 26, rows: 36 });
      const geometry = { revision: 2, cols: 81, rows: 43 };
      const frame = (draft: string) =>
        provider === "Claude"
          ? `${"─".repeat(81)}\r\n> ${draft}\r\n${"─".repeat(81)}\r\n  auto mode on`
          : `› ${draft}\r\n\r\n  GPT-6.1-Sol high · /mnt/d/PycharmProjects/laymux`;
      const snapshot = encoder.encode(frame("첫 초안\r\n  두 번째 줄"));
      try {
        const attachment = {
          state: { generation: 11, snapshotStartSeq: 0, snapshotSeq: snapshot.length, geometry },
          snapshot,
        } as TerminalOutputAttachment;
        await Promise.all([worker.attach(attachment), local.attach(attachment)]);
        await new Promise<void>((resolve) => visible.write(snapshot, resolve));
        const before = await worker.inspect();
        expect(before).toEqual(await local.inspect());
        expect(before.generation).toBe(11);
        expect(before.cols).toBe(81);
        expect(agentClearComposer(before, provider)).toBe("draft");
        expect(visible.cols).toBe(26);
        const data = encoder.encode("\x1b[H\x1b[2J" + frame(""));
        const segment = {
          generation: 11,
          seqStart: snapshot.length,
          seqEnd: snapshot.length + data.length,
          data,
          geometry,
        };
        const applying = worker.apply(segment);
        // 이미 수락한 출력 파싱을 기다려 삭제 전 셀을 반환하지 않는다.
        const after = await worker.inspect();
        await applying;
        expect(after.seq).toBe(segment.seqEnd);
        expect(agentClearComposer(after, provider)).toBe("empty");
        worker.dispose();
        await expect(worker.inspect()).rejects.toThrow("disposed");
      } finally {
        worker.dispose();
        local.dispose();
        visible.dispose();
      }
    },
  );

  it("keeps retained wrapped rows identical through repeated widening", async () => {
    const worker = new TerminalRenderCheckpointWorker({ createWorker });
    const local = new TerminalRenderCheckpointModel();
    const snapshot = encoder.encode(`${"0123456789".repeat(9)}ABCDE\r\nNEXT\r\n`);
    let geometry = { revision: 1, cols: 10, rows: 20 };
    const attachment = {
      state: { generation: 11, snapshotStartSeq: 0, snapshotSeq: snapshot.length, geometry },
      snapshot,
    } as TerminalOutputAttachment;
    try {
      await Promise.all([worker.attach(attachment), local.attach(attachment)]);
      for (const cols of [20, 100]) {
        geometry = { ...geometry, revision: geometry.revision + 1, cols };
        const segment = {
          generation: 11,
          seqStart: snapshot.length,
          seqEnd: snapshot.length,
          data: new Uint8Array(),
          geometry,
        };
        await Promise.all([worker.apply(segment), local.apply(segment)]);
        const target = { generation: 11, seq: snapshot.length, geometry };
        const [actual, expected] = await Promise.all([
          worker.capture(target, 4096),
          local.capture(target, 4096),
        ]);
        expect(actual).toEqual(expected);
      }
    } finally {
      worker.dispose();
      local.dispose();
    }
  });
  it("preserves Unicode cells, alt/main buffers and ordered resize snapshots", async () => {
    const worker = new TerminalRenderCheckpointWorker({ createWorker });
    const local = new TerminalRenderCheckpointModel();
    let geometry = { revision: 1, cols: 18, rows: 4 };
    const snapshot = encoder.encode("main 한글");
    let seq = snapshot.length;
    const attachment = {
      state: { generation: 11, snapshotStartSeq: 0, snapshotSeq: seq, geometry },
      snapshot,
    } as TerminalOutputAttachment;
    try {
      await Promise.all([worker.attach(attachment), local.attach(attachment)]);
      for (const text of ["\x1b[?1049h\x1b[31m한글 👩‍💻\x1b[0m", "\x1b[2;1Hnext", "\x1b[?1049l"]) {
        if (text.includes("next")) geometry = { revision: 2, cols: 12, rows: 3 };
        const data = encoder.encode(text);
        const segment = {
          generation: 11,
          seqStart: seq,
          seqEnd: seq + data.length,
          data,
          geometry,
        };
        seq += data.length;
        await Promise.all([worker.apply(segment), local.apply(segment)]);
        expect(data.byteLength).toBeGreaterThan(0);
        const target = { generation: 11, seq, geometry };
        const [actual, expected] = await Promise.all([
          worker.capture(target, 4096),
          local.capture(target, 4096),
        ]);
        expect(actual).toEqual(expected);
      }
      const terminal = new Terminal({
        allowProposedApi: true,
        cols: geometry.cols,
        rows: geometry.rows,
      });
      activateTerminalUnicodeProvider(terminal);
      const checkpoint = await worker.capture({ generation: 11, seq, geometry }, 4096);
      await new Promise<void>((resolve) => terminal.write(checkpoint.data, resolve));
      expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe("main 한글");
      terminal.dispose();
    } finally {
      worker.dispose();
      local.dispose();
    }
  }, 10_000);

  it("reaches a capture target supplied before its output arrives", async () => {
    const model = new TerminalRenderCheckpointWorker({ createWorker });
    const geometry = { revision: 1, cols: 18, rows: 4 };
    try {
      await model.attach({
        state: { generation: 11, snapshotStartSeq: 0, snapshotSeq: 0, geometry },
        snapshot: new Uint8Array(),
      } as TerminalOutputAttachment);
      const data = encoder.encode("later 한글");
      const capturing = model.capture({ generation: 11, seq: data.length, geometry }, 4096);
      await model.apply({ generation: 11, seqStart: 0, seqEnd: data.length, data, geometry });
      expect((await capturing).seq).toBe(data.length);
    } finally {
      model.dispose();
    }
  });
});
