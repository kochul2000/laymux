// terminal-memory.mjs가 Vite의 /src/main.tsx 대신 읽는 측정 전용 모듈.
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { activateTerminalUnicodeProvider } from "./lib/terminal-unicode-width";
import { TerminalRenderCheckpointWorker } from "./lib/terminal-render-checkpoint-worker";

const geometry = { cols: 120, rows: 30, revision: 0 };
const encoder = new TextEncoder();
const root = document.getElementById("root");
const pairs = [];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const line = (i) => String(i).padStart(5, "0").padEnd(96, ".");

async function openPair(i) {
  const host = document.createElement("div");
  root.appendChild(host);
  const ui = new Terminal({
    allowProposedApi: true,
    cols: geometry.cols,
    rows: geometry.rows,
    scrollback: 10000,
    windowsPty: { backend: "conpty", buildNumber: 21376 },
  });
  activateTerminalUnicodeProvider(ui);
  ui.open(host);
  host.hidden = i !== 0;
  const worker = new TerminalRenderCheckpointWorker();
  pairs.push({ ui, worker });
  await worker.attach({
    state: { generation: 1, geometry, snapshotStartSeq: 0, snapshotSeq: 0 },
    snapshot: new Uint8Array(),
  });
}

async function fill({ ui, worker }, history) {
  let seqStart = 0;
  // 입출력 양쪽이 한 조각을 소비한 뒤에만 다음 조각을 만든다.
  for (let start = 0; start < history + geometry.rows; start += 512) {
    const count = Math.min(512, history + geometry.rows - start);
    const lines = Array.from({ length: count }, (_, i) => line(start + i));
    const data = encoder.encode((start ? "\r\n" : "") + lines.join("\r\n"));
    const seqEnd = seqStart + data.length;
    await Promise.all([
      new Promise((resolve) => ui.write(data, resolve)),
      worker.apply({ generation: 1, geometry, data, seqStart, seqEnd }),
    ]);
    seqStart = seqEnd;
  }
}

async function checkPair({ ui, worker }, history) {
  const buffer = ui.buffer.normal;
  const dump = await worker.inspect();
  const last = history + geometry.rows - 1;
  if (
    ui.cols !== geometry.cols ||
    ui.rows !== geometry.rows ||
    buffer.length !== last + 1 ||
    dump.length !== last + 1 ||
    buffer.getLine(0)?.translateToString(true) !== line(0) ||
    buffer.getLine(last)?.translateToString(true) !== line(last) ||
    dump.lines.at(-1)?.text !== line(last)
  ) {
    throw new Error("화면 또는 Worker의 출력 이력 불일치");
  }
  return { ui: buffer.baseY, worker: dump.baseY, cols: dump.cols, rows: dump.rows, seq: dump.seq };
}

async function step({ stage, count, history, delay }) {
  if (stage === "idle") {
    await Promise.all(Array.from({ length: count }, (_, i) => openPair(i)));
  } else if (stage === "fill") {
    await Promise.all(pairs.map((pair) => fill(pair, history)));
  } else if (stage === "hidden") {
    root.hidden = true;
  } else if (stage === "shown") {
    root.hidden = false;
  } else if (stage === "disposed") {
    for (const { ui, worker } of pairs.splice(0)) {
      worker.dispose();
      ui.dispose();
    }
    root.replaceChildren();
  } else if (stage === "baseline" || stage === "collected") {
    window.gc();
  }
  await pause(delay);
  const buffers = ["fill", "hidden", "shown"].includes(stage)
    ? await Promise.all(pairs.map((pair) => checkPair(pair, history)))
    : undefined;
  return { stage, buffers };
}

if (window.__TAURI_INTERNALS__) {
  const send = (data) => import.meta.hot.send("memory:sample", data);
  import.meta.hot.on("memory:next", (command) =>
    step(command).then(send, (error) => send({ error: String(error) })),
  );
  send({ stage: "ready", gc: typeof window.gc === "function", agent: navigator.userAgent });
}
