import { invoke } from "@tauri-apps/api/core";
import {
  getTerminalInspector,
  getTerminalRenderCheckpointProvider,
  type TerminalBufferDump,
} from "./terminal-serialize-registry";
import type { TerminalRenderCheckpointTarget } from "./terminal-render-checkpoint";
import { acquireCheckpointGeometry, type CheckpointGeometry } from "./terminal-checkpoint-geometry";
import { formatCodexCheckpointError } from "./codex-checkpoint-error";

const POLL_MS = 60;
// Native/WSL process revalidation shares the backend's 25 s checkpoint budget.
// Leave room for slow probes while reserving the rest for discovery and save.
const TARGET_TIMEOUT_MS = 15_000;
const SCREEN_SETTLE_MS = 180;
const UNSUPPORTED =
  /Preparing images:|Reconnecting|Task is still running|\[Image\s*#?\d|queued message/i;
const INTERRUPT_HINT = /esc to interrupt/i;
// Codex can use its current reasoning summary as the title and vary or hide the activity icon.
const RUNNING_TASK_HINT =
  /(?:^|\n) *\S[^\n]*? \((?:\d+h )?(?:\d+m )?\d+s • esc to interrupt\)(?: ·(?: .+|…)| ?…)?(?:\n {2}└ [^\n]+(?:\n {4}[^\n]+)*){0,2}$/;

function visibleLines(screen: TerminalBufferDump): string[] {
  return screen.lines
    .filter((line) => line.index >= screen.baseY)
    .map((line) => line.text.trimEnd());
}

function unsupported(lines: string[]): boolean {
  if (lines.some((line) => UNSUPPORTED.test(line) || INTERRUPT_HINT.test(line))) return true;
  const prompt = lines.reduce((last, line, index) => (line.startsWith("› ") ? index : last), -1);
  return hasBlockingFooter(lines, prompt);
}

function hasBlockingFooter(lines: string[], prompt: number): boolean {
  const footer = lines
    .slice(prompt + 1)
    .filter((line) => line.trim())
    .slice(-2);
  return footer.some(
    (line) =>
      /(?:^\s{2,}|\|\s*)Vim: (?:Normal|Insert|Replace)(?:\s*\||\s*$)/.test(line) ||
      /\b(?:enter|esc)\s+(?:select|confirm|continue|back|cancel)\b/i.test(line),
  );
}

export function hasInterruptibleCodexTask(screen: TerminalBufferDump): boolean {
  const lines = visibleLines(screen);
  const prompt = lines.reduce((last, line, index) => (line.startsWith("› ") ? index : last), -1);
  if (
    prompt < 0 ||
    lines.some((line) => UNSUPPORTED.test(line)) ||
    hasBlockingFooter(lines, prompt)
  )
    return false;
  // The status block above the composer can include an inline summary and
  // indented hook/detail rows. Older transcript rows and draft text stay out.
  return RUNNING_TASK_HINT.test(lines.slice(0, prompt).join("\n").trimEnd());
}

export function isCodexIdleTextComposer(screen: TerminalBufferDump): boolean {
  const lines = visibleLines(screen);
  return !unsupported(lines) && lines.some((line) => line.startsWith("› "));
}

export function isCodexEmptyTextComposer(screen: TerminalBufferDump): boolean {
  if (!isCodexIdleTextComposer(screen)) return false;
  const lines = visibleLines(screen);
  const prompt = lines.reduce((last, line, index) => (line.startsWith("›") ? index : last), -1);
  return (
    /^(?:›\s*|› Ask Codex to do anything)$/.test(lines[prompt] ?? "") && !lines[prompt + 1]?.trim()
  );
}

export function isCodexDismissibleMenu(screen: TerminalBufferDump): boolean {
  const lines = visibleLines(screen);
  if (lines.some((line) => UNSUPPORTED.test(line) || INTERRUPT_HINT.test(line))) return false;
  const footer = lines
    .filter((line) => line.trim())
    .slice(-2)
    .join(" ");
  return (
    /esc\s+(?:to\s+)?(?:cancel|back)/i.test(footer) &&
    lines.some((line) => /^\s*(?:Select Model and Effort|Update Model Permissions)\s*$/.test(line))
  );
}

export function isCodexStatusCommandSelected(screen: TerminalBufferDump): boolean {
  const lines = visibleLines(screen);
  if (unsupported(lines)) return false;
  const prompt = lines.reduce((last, line, index) => (line.startsWith("› ") ? index : last), -1);
  if (prompt < 0 || !/^› \/status?$/.test(lines[prompt]) || lines[prompt + 1]?.trim()) return false;
  // The selected popup entry dispatches the builtin; text after the slash name
  // is never accepted as proof. Looking only for '/status' in scrollback would
  // allow an old card or a user's quoted prompt to authorize Enter.
  const popup = lines.slice(Math.max(0, prompt - 6), prompt);
  return popup.some((line, index) => {
    const prefix = /^› \/status\s+/.exec(line)?.[0];
    if (!prefix) return false;
    const description = [line.slice(prefix.length)];
    // Codex hard-wraps the description at its own column, so these are not
    // xterm soft-wrapped rows. Only join aligned continuation rows belonging
    // to this selected entry, never the next command or the composer.
    const indent = " ".repeat(prefix.length);
    for (let next = index + 1; next < popup.length; next++) {
      if (!popup[next].startsWith(indent)) break;
      description.push(popup[next].trim());
    }
    return /^show current session configuration(?:\s|$)/.test(description.join(" "));
  });
}

function inspect(id: string): TerminalBufferDump {
  const inspector = getTerminalInspector(id);
  if (!inspector) throw new Error(`Codex status: terminal screen is unavailable for ${id}`);
  return inspector(200);
}

async function waitFor<T>(
  read: () => Promise<T | undefined> | T | undefined,
  deadline: number,
  stage: string,
): Promise<T> {
  while (Date.now() < deadline) {
    const result = await read();
    if (result !== undefined) return result;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`Codex /status verification timed out (${stage}); close/update was cancelled`);
}

async function probeTerminal(
  token: string,
  target: CheckpointGeometry & { terminalId: string },
  releases: (() => void)[],
  allowTaskInterrupt: boolean,
): Promise<void> {
  const { terminalId } = target;
  const deadline = Date.now() + TARGET_TIMEOUT_MS;
  const input = (step: "interrupt" | "dismiss" | "clear" | "typeStatus" | "submit") =>
    invoke<TerminalRenderCheckpointTarget | null>("codex_status_checkpoint_input", {
      token,
      terminalId,
      step,
    });
  const initial = inspect(terminalId);
  const working = hasInterruptibleCodexTask(initial);
  if (working && !allowTaskInterrupt) {
    throw new Error(`Codex status: ${terminalId} is still running a task`);
  }
  const escape = working ? "interrupt" : isCodexDismissibleMenu(initial) ? "dismiss" : null;
  if (escape) {
    await input(escape);
    await waitFor(
      () => (isCodexIdleTextComposer(inspect(terminalId)) ? true : undefined),
      deadline,
      escape === "interrupt" ? "task interrupt" : "menu dismissal",
    );
  }
  if (!isCodexIdleTextComposer(inspect(terminalId))) {
    throw new Error(
      `Codex status: ${terminalId} needs an idle text composer with the default keymap`,
    );
  }
  const original = inspect(terminalId);
  releases.push(acquireCheckpointGeometry(terminalId, target, original));
  // Wait for the sequenced geometry/repaint before adding the command. A small
  // pane otherwise clips the UUID in Codex's status card, not merely in xterm.
  await waitFor(
    () => {
      const screen = inspect(terminalId);
      return screen.cols === target.cols && screen.rows === target.rows ? true : undefined;
    },
    deadline,
    "terminal resize",
  );
  await input("clear");
  await waitFor(
    async () => {
      if (isCodexEmptyTextComposer(inspect(terminalId))) return true;
      await input("clear");
      return undefined;
    },
    deadline,
    "draft deletion",
  );
  await input("typeStatus");
  await waitFor(
    () => (isCodexStatusCommandSelected(inspect(terminalId)) ? true : undefined),
    deadline,
    "status command selection",
  );
  const submitted = await input("submit");
  if (!submitted) throw new Error("Codex status: submission boundary is unavailable");
  const provider = getTerminalRenderCheckpointProvider(terminalId);
  if (!provider) throw new Error("Codex status: current terminal screen is unavailable");
  let previousScreen = "";
  let settledAt = Date.now();
  await waitFor(
    async () => {
      // A zero scrollback budget captures the complete live viewport. Unchanged
      // cells (including the UUID) are retained by the existing xterm model.
      const screen = await provider({ ...submitted, seq: submitted.seq + 1 }, 0);
      // Repainting identical cells still advances the output sequence. Compare
      // the rendered contents while submitting the latest sequence for backend
      // freshness validation; otherwise an idle TUI can never settle.
      const signature = JSON.stringify({
        generation: screen.generation,
        geometry: screen.geometry,
        data: screen.data,
      });
      if (signature !== previousScreen) {
        previousScreen = signature;
        settledAt = Date.now();
        return undefined;
      }
      if (Date.now() - settledAt < SCREEN_SETTLE_MS) return undefined;
      const id = await invoke<string | null>("read_codex_status_checkpoint", {
        token,
        terminalId,
        screen,
      });
      return id ?? undefined;
    },
    deadline,
    "status response",
  );
}

interface ProbeFailure {
  reason: string;
  confirmedCodex: boolean;
}

export type CodexProbeFailures = ReadonlyMap<string, ProbeFailure>;

/** Lifecycle token remains separate from merged background checkpoint reasons. */
export async function withCodexStatusCheckpoint<T>(
  enabled: boolean,
  updateRequestId: number | undefined,
  checkpoint: (reusedCheckpoint?: boolean) => Promise<T>,
  committedReceiptToken?: string,
  savePartial?: (failures: CodexProbeFailures) => Promise<void>,
): Promise<T> {
  if (!enabled) return checkpoint(false);
  async function fail(cause: unknown, failures: CodexProbeFailures): Promise<never> {
    const error = formatCodexCheckpointError(cause);
    try {
      await savePartial?.(failures);
    } catch (saveError) {
      throw new Error([error.message, String(saveError)].join("\n"), { cause: saveError });
    }
    throw error;
  }
  const {
    token,
    targets,
    reusedCheckpoint,
    allowTaskInterrupt,
    discoveryFailures = {},
  } = await invoke<{
    token: string;
    targets: (CheckpointGeometry & { terminalId: string })[];
    discoveryFailures?: Record<string, ProbeFailure>;
    reusedCheckpoint?: boolean;
    allowTaskInterrupt?: boolean;
  }>("begin_codex_status_checkpoint", {
    updateRequestId,
    ...(committedReceiptToken ? { committedReceiptToken } : {}),
  }).catch((error: unknown) => fail(error, new Map()));
  const releases: (() => void)[] = [];
  try {
    // Drain every started query before releasing the token, including failures.
    const results = await Promise.allSettled(
      targets.map((target) => probeTerminal(token, target, releases, allowTaskInterrupt === true)),
    );
    const failures = new Map(Object.entries(discoveryFailures));
    results.forEach((result, index) => {
      if (result.status === "rejected") {
        const reason = result.reason;
        failures.set(targets[index].terminalId, {
          reason: reason instanceof Error ? reason.message : String(reason),
          confirmedCodex: true,
        });
      }
    });
    const diagnostics = [...failures].map(([id, { reason }]) => `[${id}] ${reason}`);
    // Finish reading every screen before sealing. Partial seals retain the
    // good proofs under the fence but can never authorize exit (ADR-0396).
    if (!failures.size || savePartial) {
      try {
        await invoke("seal_codex_status_checkpoint", {
          token,
          ...(failures.size ? { partial: true } : {}),
        });
      } catch (error) {
        diagnostics.push(String(error));
      }
    }
    if (diagnostics.length) return await fail(diagnostics.join("\n"), failures);
    const result = await checkpoint(Boolean(reusedCheckpoint));
    // Completion still requires the same token and native input fence.
    await invoke("complete_codex_status_checkpoint", { token });
    return result;
  } finally {
    try {
      await invoke("finish_codex_status_checkpoint", { token });
    } finally {
      for (const release of releases) release();
    }
  }
}
