/**
 * GitHub issue/PR references in terminal text, shared by the desktop and the
 * Remote page (ADR-0410):
 *
 *   `#123`             the pane's own repository
 *   `v3_fe#123`        a sibling repository of the same owner/organization
 *   `ABC/v3_fe#123`    the named owner's repository
 *
 * No regex lookbehind here: older iOS WebKit cannot parse it.
 */

/** A matched reference on a single line (columns are 1-based, inclusive). */
export interface GithubRef {
  number: number;
  /** Set only for `owner/repo#n`. */
  owner?: string;
  /** Unset for a bare `#n`. */
  repo?: string;
  startCol: number;
  endCol: number;
}

const NUMBER_RE = /#(\d+)\b/g;
const WORD_CHAR_RE = /\w/;
/** Characters that can belong to an `owner/repo` qualifier. */
const QUALIFIER_CHAR_RE = /[\w./-]/;
/** A qualifier glued to one of these is only part of a longer word. */
const GLUED_BEFORE_RE = /[\p{L}\p{N}@+\\#$%&]/u;

const REPO_NAME_RE = /^[\w.-]{1,100}$/;
const RESERVED_REPO_NAME_RE = /^\.{1,2}$|\.(?:git|wiki)$/i;
/** `v1.2#3` is a version anchor, not a repository called `v1.2`. */
const VERSION_RE = /^v?\d+(?:\.\d+)*$/i;
/** The `_suffix` is the enterprise short code of managed user accounts. */
const OWNER_NAME_RE = /^(?=.{1,39}$)[a-z\d]+(?:-[a-z\d]+)*(?:_[a-z\d]+)?$/i;
/** `PR#12` labels the number; it does not name a repository. */
const LABEL_RE = /^(?:prs?|issues?|pulls?)$/i;

const MAX_QUALIFIER_LENGTH = 39 + 1 + 100;

function isRepoName(name: string): boolean {
  return REPO_NAME_RE.test(name) && !RESERVED_REPO_NAME_RE.test(name) && !VERSION_RE.test(name);
}

/** Find every issue/PR reference in a single line of terminal text. */
export function findGithubRefs(text: string): GithubRef[] {
  const refs: GithubRef[] = [];
  let previousEnd = 0;
  for (const match of text.matchAll(NUMBER_RE)) {
    const hash = match.index;
    // `a#1/b#2` lists two references: never read past the previous one.
    const floor = previousEnd;
    previousEnd = hash + match[0].length;
    const number = Number.parseInt(match[1], 10);
    if (!Number.isSafeInteger(number) || number === 0) continue;
    const endCol = hash + match[0].length;
    const bare: GithubRef = { number, startCol: hash + 1, endCol };

    if (hash === 0 || !WORD_CHAR_RE.test(text[hash - 1])) {
      refs.push(bare);
      continue;
    }

    let start = hash;
    while (
      start > floor &&
      hash - start <= MAX_QUALIFIER_LENGTH &&
      QUALIFIER_CHAR_RE.test(text[start - 1])
    ) {
      start -= 1;
    }
    if (floor > 0 && start === floor) {
      while (/[/.-]/.test(text[start])) start += 1;
    } else if (start > 0 && GLUED_BEFORE_RE.test(text[start - 1])) continue;

    const segments = text.slice(start, hash).split("/");
    if (segments.length === 1) {
      const [repo] = segments;
      if (LABEL_RE.test(repo)) refs.push(bare);
      else if (isRepoName(repo)) refs.push({ number, repo, startCol: start + 1, endCol });
    } else if (segments.length === 2) {
      const [owner, repo] = segments;
      // `localhost:3000/page#1` is a port, not an owner.
      if (text[start - 1] === ":" && /^\d+$/.test(owner)) continue;
      if (OWNER_NAME_RE.test(owner) && isRepoName(repo)) {
        refs.push({ number, owner, repo, startCol: start + 1, endCol });
      }
    }
  }
  return refs;
}

/**
 * Find the references that lie entirely on one buffer row.
 *
 * A soft wrap can cut `ABC/v3_fe#12` anywhere, and the remainder often still
 * looks like a different, valid reference. The neighbouring rows are therefore
 * read as context, and a reference that crosses the row edge yields no link.
 *
 * @param before - Text of the previous row when this row continues it.
 * @param after - Text of the next row when it continues this row.
 */
export function findGithubRefsInRow(text: string, before = "", after = ""): GithubRef[] {
  if (!text.includes("#")) return [];
  return findGithubRefs(before + text + after)
    .map((ref) => ({
      ...ref,
      startCol: ref.startCol - before.length,
      endCol: ref.endCol - before.length,
    }))
    .filter((ref) => ref.startCol >= 1 && ref.endCol <= text.length);
}

/**
 * Build the URL of a reference. GitHub redirects `/issues/{n}` to `/pull/{n}`,
 * so one path serves both.
 *
 * @param repoBase - The pane's `https://github.com/{owner}/{repo}`.
 */
export function githubRefUrl(repoBase: string, ref: GithubRef): string {
  if (!ref.repo) return `${repoBase}/issues/${ref.number}`;
  const base = new URL(repoBase);
  const owner = ref.owner ?? base.pathname.split("/")[1];
  return `${base.origin}/${owner}/${ref.repo}/issues/${ref.number}`;
}
