import { describe, expect, it } from "vitest";
import { findGithubRefs, findGithubRefsInRow, githubRefUrl } from "./github-ref";

const BASE = "https://github.com/kochul2000/laymux";
const urls = (text: string) => findGithubRefs(text).map((ref) => githubRefUrl(BASE, ref));

describe("findGithubRefs", () => {
  it("resolves repo#number to a sibling repo of the same owner", () => {
    expect(findGithubRefs("see v3_fe#1234 now")).toEqual([
      { number: 1234, repo: "v3_fe", startCol: 5, endCol: 14 },
    ]);
    expect(urls("see v3_fe#1234 now")).toEqual(["https://github.com/kochul2000/v3_fe/issues/1234"]);
  });

  it("resolves owner/repo#number to the named owner", () => {
    expect(findGithubRefs("(ABC/v3_fe#1234)")).toEqual([
      { number: 1234, owner: "ABC", repo: "v3_fe", startCol: 2, endCol: 15 },
    ]);
    expect(urls("ABC/v3_fe#1234")).toEqual(["https://github.com/ABC/v3_fe/issues/1234"]);
  });

  it("keeps bare and qualified references apart on one line", () => {
    expect(urls("#1, next.js#22, .github#3 a-b/c.d#4")).toEqual([
      `${BASE}/issues/1`,
      "https://github.com/kochul2000/next.js/issues/22",
      "https://github.com/kochul2000/.github/issues/3",
      "https://github.com/a-b/c.d/issues/4",
    ]);
  });

  it.each(["PR#12", "pr#12", "Issue#12", "issues#12", "PRs#12"])(
    "reads the label in %s as the current repo",
    (text) => {
      expect(urls(text)).toEqual([`${BASE}/issues/12`]);
      expect(findGithubRefs(text)[0].startCol).toBe(text.indexOf("#") + 1);
    },
  );

  it("keeps #number after CJK text or punctuation as a bare reference", () => {
    expect(urls("이슈#12")).toEqual([`${BASE}/issues/12`]);
    expect(urls("see...#12")).toEqual([`${BASE}/issues/12`]);
  });

  it("does not read the previous reference as part of the next one", () => {
    const sibling = (repo: string, n: number) =>
      `https://github.com/kochul2000/${repo}/issues/${n}`;
    expect(urls("v3_fe#12/v3_be#34")).toEqual([sibling("v3_fe", 12), sibling("v3_be", 34)]);
    expect(urls("PR#12/PR#13")).toEqual([`${BASE}/issues/12`, `${BASE}/issues/13`]);
    expect(urls("#12/issue#13")).toEqual([`${BASE}/issues/12`, `${BASE}/issues/13`]);
    expect(urls("a#1-b#2")).toEqual([sibling("a", 1), sibling("b", 2)]);
    expect(urls("a#1/ABC/b#2")).toEqual([sibling("a", 1), "https://github.com/ABC/b/issues/2"]);
    expect(urls("&#39;")).toEqual([`${BASE}/issues/39`]);
    expect(urls("&amp#39;")).toEqual([]);
  });

  it("accepts names up to GitHub's length limits only", () => {
    expect(urls(`${"a".repeat(100)}#1`)).toHaveLength(1);
    expect(urls(`${"a".repeat(101)}#1`)).toEqual([]);
    expect(urls(`${"a".repeat(39)}/r#1`)).toHaveLength(1);
    expect(urls(`${"a".repeat(40)}/r#1`)).toEqual([]);
  });

  it.each([
    "v1.2#3", // version anchor
    "1.2.3#4",
    "repo.git#1", // reserved suffixes
    "repo.wiki#1",
    "한글repo#1", // the whole word must be a repo name
    "user@repo#1",
    "a+b#1",
    "C:\\work\\repo#1",
    "a/b/c#1", // paths and URLs
    "/a/b#1",
    "./b#1",
    "https://example.com/a#1",
    "-bad/repo#1", // invalid owners
    "bad-/repo#1",
    "a--b/repo#1",
    "a.b/repo#1",
    "localhost:3000/page#12", // a port is not an owner
    "$HOME/repo#1",
    "%20repo#1",
    "v3_fe#12ab",
    "v3_fe#0",
  ])("rejects %s", (text) => {
    expect(findGithubRefs(text)).toEqual([]);
  });
});

describe("findGithubRefsInRow", () => {
  it.each([
    ["see ABC/", "v3_fe#12 ok"],
    ["see v3_", "fe#12 ok"],
    ["see v3_fe", "#12 ok"],
    ["see v3_fe#1", "2 ok"],
  ])("makes no link on either row when a wrap cuts %s|%s", (first, second) => {
    expect(findGithubRefsInRow(first, "", second)).toEqual([]);
    expect(findGithubRefsInRow(second, first)).toEqual([]);
  });

  it("keeps whole references next to a wrap, in row columns", () => {
    expect(findGithubRefsInRow("a#1 b#2", "words ", " more")).toEqual([
      { number: 1, repo: "a", startCol: 1, endCol: 3 },
      { number: 2, repo: "b", startCol: 5, endCol: 7 },
    ]);
  });
});
