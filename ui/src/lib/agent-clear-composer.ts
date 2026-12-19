import { getTerminalPtyInspector, type TerminalBufferDump } from "./terminal-serialize-registry";

type Provider = "Claude" | "Codex" | "Grok";
const POLL_MS = 60;
const MAX_ROUNDS = 32;
// 리모트 27열에서 Codex와 Claude의 한 줄 안내 문구 전체를 확인했다.
const MIN_COMPOSER_COLS = 27;
const REGULAR_COLS = 40;
const CODEX_STATUS_ROW = /^\s{2,}(?:.* · )?(?:gpt-\d\S*(?:\s|$)|(?:Context )?\d+% left\b)/i;
const CODEX_SHORTCUT_HINT = /^\s{2,}(?:← for agents\s*·\s*)?\? for shortcuts(?:\s+⚠.*)?$/i;
const CODEX_WARNING_HINT = /^\s{2,}(?:← for agents\s+)?⚠ \d+(?: warnings?)? · f2(?: to view)?$/i;
const pending = new Set<string>();

/** Only the current viewport may authorize a destructive slash command. */
export function agentClearComposer(
  screen: TerminalBufferDump,
  provider: Provider,
): "empty" | "draft" | "unsupported" {
  const narrow = screen.cols < REGULAR_COLS;
  if (screen.cols < MIN_COMPOSER_COLS || (narrow && provider === "Grok")) return "unsupported";
  const viewport = screen.lines.filter((l) => l.index >= screen.baseY);
  const lines = viewport.map((l) => l.text.trimEnd());
  const unsupportedChrome = (start: number) =>
    /esc to interrupt|ctrl\+c\s*:\s*cancel|Reconnecting|Task is still running|\[Image\s|Vim:|-- (?:NORMAL|INSERT|REPLACE) --|enter.*(?:confirm|select)|esc.*(?:cancel|back)/i.test(
      viewport
        .slice(start)
        .map((row) => (row.isWrapped ? "" : " ") + row.text)
        .join(""),
    );
  if (provider === "Grok") {
    const bottom = lines.reduce(
      (last, line, index) => (/^\s*╰─.*╯\s*$/.test(line) ? index : last),
      -1,
    );
    const top = lines.reduce(
      (last, line, index) => (index < bottom && /^\s*╭─+╮\s*$/.test(line) ? index : last),
      -1,
    );
    if (top < 0 || bottom <= top + 1 || unsupportedChrome(bottom + 1)) return "unsupported";
    const input = lines.slice(top + 1, bottom).map((l) => /^\s*│(.*)│\s*$/.exec(l)?.[1]);
    if (input.some((l) => l === undefined) || !/^\s*[❯›>](?:\s|$)/.test(input[0] ?? ""))
      return "unsupported";
    const first = (input[0] ?? "").replace(/^\s*[❯›>]\s?/, "");
    return !first.trim() && input.slice(1).every((l) => !l?.trim()) ? "empty" : "draft";
  }
  if (provider === "Codex") {
    const prompt = lines.reduce(
      (last, line, index) => (/^›(?:\s|$)/.test(line) ? index : last),
      -1,
    );
    let footerStart = lines.reduce(
      (last, line, index) =>
        // A fresh session has no context usage yet. Custom status lines can
        // therefore contain only the model/effort (and be width-truncated).
        index > prompt &&
        (CODEX_STATUS_ROW.test(line) ||
          (narrow
            ? CODEX_SHORTCUT_HINT.test(line)
            : /^\s{2,}.*(?:Context|% left|shortcuts)/i.test(line)))
          ? index
          : last,
      -1,
    );
    if (prompt < 0 || footerStart < 0) return "unsupported";
    // 입력란과 상태줄 사이는 한 줄 비고, 단축키 안내가 화면의 마지막 줄에 붙는다.
    if (
      lines[footerStart - 2] === "" &&
      CODEX_SHORTCUT_HINT.test(lines[footerStart]) &&
      CODEX_STATUS_ROW.test(lines[footerStart - 1]) &&
      lines.slice(footerStart + 1).every((line) => line === "")
    ) {
      footerStart--;
    }
    if (narrow) {
      // 폭에 따라 상태줄의 모델명이 잘리면 초안 속 모델명을 상태줄로 오인할 수 있다.
      // 빈 구분 행과 화면 끝까지의 안내·경고 행을 함께 확인한다.
      const tail = lines.slice(footerStart + 1).filter(Boolean);
      if (
        lines[footerStart - 1] !== "" ||
        tail.length > 1 ||
        (tail.length === 1 &&
          !CODEX_WARNING_HINT.test(tail[0]) &&
          !CODEX_SHORTCUT_HINT.test(tail[0]))
      )
        return "unsupported";
    }
    if (unsupportedChrome(footerStart)) return "unsupported";
    return /^(?:›\s*|› Ask Codex to do anything)$/.test(lines[prompt]) &&
      lines.slice(prompt + 1, footerStart).every((l) => !l.trim())
      ? "empty"
      : "draft";
  }
  const borders = lines.flatMap((l, i) => (/^\s*─{3,}\s*$/.test(l) ? [i] : []));
  const bottom = borders.at(-1);
  const top = borders.at(-2);
  if (
    top === undefined ||
    bottom === undefined ||
    bottom <= top + 1 ||
    (narrow && (lines[top] !== "─".repeat(screen.cols) || lines[bottom] !== lines[top])) ||
    unsupportedChrome(bottom + 1)
  )
    return "unsupported";
  const input = lines.slice(top + 1, bottom);
  if (
    !/^[>❯](?:[ \u00a0]|$)/.test(input[0]) ||
    input.slice(1).some((l) => /^(?:>|❯|│|╭|╰)/.test(l))
  )
    return "unsupported";
  return /^(?:[>❯]\s*|[>❯]\s*Try ".*")$/.test(input[0]) && input.slice(1).every((l) => !l.trim())
    ? "empty"
    : "draft";
}

/** Paired deletion works from the middle of a multiline draft without Ctrl+C. */
export async function prepareAgentClear(
  id: string,
  provider: Provider,
  expectedGeneration: number,
  erase: () => Promise<void>,
  current: () => boolean,
  deadline: number,
  submit: () => Promise<void> = async () => {},
): Promise<void> {
  if (pending.has(id)) throw new Error("Agent clear is already in progress");
  pending.add(id);
  try {
    const ensureCurrent = () => {
      if (!current() || Date.now() >= deadline)
        throw new Error("Agent clear scope changed or timed out");
    };
    const inspect = async () => {
      ensureCurrent();
      const ptyInspector = getTerminalPtyInspector(id);
      if (!ptyInspector) throw new Error("Agent clear PTY screen is unavailable");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const screen = await Promise.race([
        ptyInspector(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Agent clear screen timed out")),
            Math.max(0, deadline - Date.now()),
          );
        }),
      ]).finally(() => {
        if (timer !== undefined) clearTimeout(timer);
      });
      ensureCurrent();
      if (screen.generation !== expectedGeneration)
        throw new Error("Agent clear PTY screen generation changed");
      if (agentClearComposer(screen, provider) === "unsupported")
        throw new Error("Agent clear needs a supported idle text composer");
      return screen;
    };
    await inspect();
    // Always delete once: a typed placeholder string cannot authorize append.
    let emptySince: number | undefined;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const screen = await inspect();
      if (round > 0 && agentClearComposer(screen, provider) === "empty") {
        emptySince ??= Date.now();
        if (Date.now() - emptySince >= 180) {
          await submit();
          return;
        }
      } else {
        emptySince = undefined;
        await erase();
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    throw new Error("Agent clear could not verify an empty composer");
  } finally {
    pending.delete(id);
  }
}
