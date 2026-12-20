import { describe, expect, it } from "vitest";
import { createScreenTerminal } from "@/test/screen/xterm-screen";
import {
  hasInterruptibleCodexTask,
  isCodexEmptyTextComposer,
  isCodexStatusCommandSelected,
  isCodexIdleTextComposer,
} from "./codex-status-probe";
import type { TerminalBufferDump } from "./terminal-serialize-registry";

describe("Codex status command cell guard", () => {
  it("0.179의 마지막 » 입력창을 지난 › 메시지 및 선택된 메뉴와 구분한다", async () => {
    const surface = createScreenTerminal({ cols: 203, rows: 40 });
    const draw = async (text: string) => {
      await surface.write("\x1b[H\x1b[2J" + text);
      const { cols, rows, baseY, viewport } = surface.capture();
      return {
        cols,
        rows,
        baseY,
        length: rows,
        lines: viewport.map((row, index) => ({ index, text: row.text, isWrapped: false })),
      };
    };
    try {
      const empty = "\x1b[1m»\x1b[22m \x1b[2mAsk Codex to do anything\x1b[22m";
      const footer =
        "\r\n\r\n  GPT-6 · Context 59% left\r\n  ← for agents · ? for shortcuts   ⚠ 2 warnings · f2 to view";
      const screen = await draw("› past message\r\n\r\n  Worked for 8s\r\n\r\n" + empty + footer);
      expect(isCodexIdleTextComposer(screen)).toBe(true);
      expect(isCodexEmptyTextComposer(screen)).toBe(true);
      expect(isCodexIdleTextComposer(await draw(empty + footer))).toBe(true);
      expect(
        hasInterruptibleCodexTask(
          await draw("• Working (1s • esc to interrupt)\r\n\r\n" + empty + footer),
        ),
      ).toBe(true);
      const menu =
        "› /status      show current session configuration and token usage\r\n  /statusline  configure status line\r\n\r\n";
      expect(isCodexStatusCommandSelected(await draw(menu + "» /statu" + footer))).toBe(true);
      for (const tail of [
        "» draft",
        "» /statu more",
        "» /statu\r\n  leftover",
        "» /statu\r\n\r\n  enter confirm · esc back",
      ]) {
        expect(isCodexStatusCommandSelected(await draw(menu + "› /statu\r\n\r\n" + tail))).toBe(
          false,
        );
      }
      expect(
        isCodexEmptyTextComposer(await draw("› Ask Codex to do anything\r\n\r\n» draft" + footer)),
      ).toBe(false);
    } finally {
      surface.dispose();
    }
  });

  it.each([
    ["일반 작업 표시", "• Working (12h 49m 28s • esc to interrupt)"],
    ["색상 지원이 제한된 터미널의 원형 아이콘", "◦ Working (0s • esc to interrupt)"],
    ["추론 요약을 제목으로 쓰는 작업", "• Mapping the app structure (15s • esc to interrupt)"],
    [
      "백그라운드 터미널 요약",
      "Working (0s • esc to interrupt) · 1 background terminal running · /ps to view · /stop to close",
    ],
    ["너비가 부족해 요약이 잘린 행", "Working (0s • esc to interrupt)…"],
    ["요약의 구분자까지만 보이는 행", "Working (0s • esc to interrupt) ·…"],
    [
      "백그라운드 요약과 별도 상세 행",
      "Working (0s • esc to interrupt) · 1 background terminal running · /ps to view · /stop to close\r\n  └ Checking hooks\r\n  └ Reading details\r\n    Continued details",
    ],
  ])("작업 중에만 인정하는 표시 (%s)", async (_name, status) => {
    const surface = createScreenTerminal({ cols: 120, rows: 12 });
    const dump = (): TerminalBufferDump => {
      const buffer = surface.terminal.buffer.active;
      return {
        cols: 120,
        rows: 12,
        baseY: buffer.baseY,
        length: buffer.length,
        lines: Array.from({ length: buffer.length }, (_, index) => ({
          index,
          text: buffer.getLine(index)?.translateToString(true) ?? "",
          isWrapped: buffer.getLine(index)?.isWrapped ?? false,
        })),
      };
    };
    try {
      await surface.write(`${status}\r\n\r\n\r\n› Ask Codex to do anything\r\n\r\n  GPT-6`);
      expect(hasInterruptibleCodexTask(dump())).toBe(true);
      expect(isCodexIdleTextComposer(dump())).toBe(false);
      await surface.write(
        "\x1b[H\x1b[2J■ Conversation interrupted\r\n\r\n› Ask Codex to do anything\r\n\r\n  GPT-6",
      );
      expect(hasInterruptibleCodexTask(dump())).toBe(false);
      expect(isCodexIdleTextComposer(dump())).toBe(true);
    } finally {
      surface.dispose();
    }
  });

  it("selects the current prefix without clearing previous status output", async () => {
    const surface = createScreenTerminal({ cols: 96, rows: 12 });
    const menu =
      "› /status      show current session configuration and token usage\r\n  /statusline  configure status line\r\n\r\n› /statu\r\n\r\n  GPT-6-Astra · Context 100% left";
    const dump = (): TerminalBufferDump => {
      const buffer = surface.terminal.buffer.active;
      return {
        cols: 96,
        rows: 12,
        baseY: buffer.baseY,
        length: buffer.length,
        lines: Array.from({ length: buffer.length }, (_, index) => ({
          index,
          text: buffer.getLine(index)?.translateToString(true) ?? "",
          isWrapped: buffer.getLine(index)?.isWrapped ?? false,
        })),
      };
    };
    try {
      await surface.write(
        "/status\r\n│ Session: 01a0e103-7bcb-7a20-89c0-2dc0472f2957 │\r\n" + menu,
      );
      expect(isCodexStatusCommandSelected(dump())).toBe(true);
      await surface.write("\x1b[H\x1b[2J" + menu);
      expect(isCodexStatusCommandSelected(dump())).toBe(true);
      await surface.write("\x1b[5;1H  leftover multiline draft");
      expect(isCodexStatusCommandSelected(dump())).toBe(false);
    } finally {
      surface.dispose();
    }
  });
  it("rejects a menu erased by a modal and ignores the same menu in scrollback", async () => {
    const surface = createScreenTerminal({ cols: 96, rows: 8 });
    const menu =
      "\x1b[1;1H› /status      show current session configuration and token usage\r\n  /statusline  configure status line\r\n\r\n› /status\r\n\r\n  GPT-6-Astra · Context 100% left";
    const dump = (): TerminalBufferDump => {
      const term = surface.terminal;
      const buffer = term.buffer.active;
      return {
        cols: term.cols,
        rows: term.rows,
        baseY: buffer.baseY,
        length: buffer.length,
        lines: Array.from({ length: buffer.length }, (_, index) => ({
          index,
          text: buffer.getLine(index)?.translateToString(true) ?? "",
          isWrapped: buffer.getLine(index)?.isWrapped ?? false,
        })),
      };
    };
    try {
      await surface.write(menu);
      expect(isCodexStatusCommandSelected(dump())).toBe(true);
      await surface.write("\x1b[H\x1b[2JTask is still running\r\n› Exit");
      expect(isCodexStatusCommandSelected(dump())).toBe(false);
      await surface.write(
        "\x1b[H\x1b[2JSet up the Codex agent sandbox\r\n› 1. Set up default sandbox\r\n  2. Use non-admin sandbox\r\n\r\n  enter select · esc back",
      );
      expect(isCodexIdleTextComposer(dump())).toBe(false);
      await surface.write("\x1b[H\x1b[2J" + menu + "\r\n".repeat(10) + "› unsent draft");
      expect(isCodexStatusCommandSelected(dump())).toBe(false);
    } finally {
      surface.dispose();
    }
  });
});
