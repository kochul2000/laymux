/**
 * Custom xterm.js link provider that turns plain-text issue/PR references
 * (`#123`, `repo#123`, `owner/repo#123` — see github-ref) into clickable links.
 *
 * Codex CLI emits `#123` wrapped in OSC 8 hyperlinks, so xterm makes them
 * clickable natively. Claude Code prints `#123` as *plain text*, so there is
 * no link to click. This provider detects the `#number` pattern in terminal
 * output and, when the pane's git remote resolves to a GitHub repository,
 * opens `{repoBase}/issues/{number}` in the browser. GitHub redirects the
 * `/issues/{n}` URL to `/pull/{n}` automatically, so both issues and PRs work.
 *
 * Only registered as an *additional* provider — plain URLs (WebLinksAddon),
 * OSC 8 links, indented hard-wrapped URLs, and path links keep working. When
 * the pane is not a GitHub repository, `getRepoBase()` returns null and no
 * link is produced. (Issue #439)
 */

import type { Terminal, ILinkProvider, ILink } from "@xterm/xterm";
import { findGithubRefsInRow, githubRefUrl } from "./github-ref";
import { reconstructLine, readLineCells } from "./terminal-cell-map";

/**
 * Create an ILinkProvider for issue/PR references.
 *
 * @param getRepoBase - Returns the pane's GitHub base URL
 *   (`https://github.com/{owner}/{repo}`) or null when the pane is not a
 *   GitHub repo. Read synchronously on each provideLinks call so the provider
 *   tracks CWD changes without re-registration.
 * @param onOpenRef - Invoked with the reference's URL when a link is activated.
 *   The activation `MouseEvent` and the token's buffer range come along so the
 *   caller can gate execution behind an action chip (ADR-0224).
 */
export function createPrLinkProvider(
  terminal: Terminal,
  onOpenRef: (
    url: string,
    event?: MouseEvent,
    range?: { start: { x: number; y: number }; end: { x: number; y: number } },
  ) => void,
  getRepoBase: () => string | null,
): ILinkProvider {
  return {
    provideLinks(bufferLineNumber: number, callback: (links: ILink[] | undefined) => void): void {
      // No GitHub remote → no links (natural off-switch for non-GitHub repos).
      const repoBase = getRepoBase();
      if (!repoBase) {
        callback(undefined);
        return;
      }

      const bufLine = terminal.buffer.active.getLine(bufferLineNumber - 1); // 0-based
      if (!bufLine) {
        callback(undefined);
        return;
      }

      // Reconstruct text + offset→cell-column map in one pass so wide chars
      // (CJK/emoji) don't shift the underline/hit area (#441).
      const { text, columns, endColumns } = reconstructLine(readLineCells(bufLine));
      const nextLine = terminal.buffer.active.getLine(bufferLineNumber);
      const wrappedText = (line: typeof nextLine) =>
        line ? reconstructLine(readLineCells(line)).text : "";
      const matches = findGithubRefsInRow(
        text,
        bufLine.isWrapped ? wrappedText(terminal.buffer.active.getLine(bufferLineNumber - 2)) : "",
        nextLine?.isWrapped ? wrappedText(nextLine) : "",
      );
      if (matches.length === 0) {
        callback(undefined);
        return;
      }

      const links: ILink[] = [];
      for (const match of matches) {
        // token cols are 1-based string offsets; map to cell columns. `end` is
        // inclusive, so it takes the *last* cell the character occupies —
        // identical for today's all-ASCII tokens, but correct if the pattern
        // ever grows to include a wide char.
        const startX = columns[match.startCol - 1];
        const endX = endColumns[match.endCol - 1];
        if (startX === undefined || endX === undefined) continue; // out-of-range guard
        const range = {
          start: { x: startX, y: bufferLineNumber },
          end: { x: endX, y: bufferLineNumber },
        };
        links.push({
          range,
          text: text.slice(match.startCol - 1, match.endCol),
          activate: (event) => {
            const currentBase = getRepoBase();
            if (currentBase) onOpenRef(githubRefUrl(currentBase, match), event, range);
          },
        });
      }

      callback(links.length > 0 ? links : undefined);
    },
  };
}
