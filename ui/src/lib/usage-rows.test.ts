import { describe, expect, it } from "vitest";
import type { UsageSnapshot } from "@/lib/tauri-api";
import { buildClaudeUsageRows, buildGrokUsageRows } from "./usage-rows";

function at(year: number, month: number, day: number, hour: number, minute = 0): Date {
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

describe("buildClaudeUsageRows", () => {
  /**
   * The snapshot a probe held on 2026-12-26, when the weekly reset fell in the
   * next calendar year: the dates carry their year and two rows append their own
   * progress after a `·`.
   */
  const snapshot: UsageSnapshot = {
    configDir: "",
    status: { type: "ready" },
    session: { percent: 16, reset: "3:30pm (Asia/Seoul) · 3h 11m of 5h" },
    weekAll: { percent: 22, reset: "Jan 1, 2027, 12pm (Asia/Seoul) · day 2 of 7" },
    weekModel: { percent: 0, reset: "Jan 1, 2027, 12pm (Asia/Seoul)" },
    weekModelLabel: "Fable",
    plan: null,
    model: null,
    capturedAtMs: at(2026, 12, 26, 13, 41).getTime(),
    nextQueryAtMs: null,
    rawScreen: null,
  };

  it("derives elapsed for every row when the reset text names its year", () => {
    const rows = buildClaudeUsageRows(snapshot, at(2026, 12, 26, 13, 41));

    expect(rows.map((entry) => [entry.visibleKey, entry.row.elapsed])).toEqual([
      ["session", 64],
      ["weekAll", 15],
      ["weekModel", 15],
    ]);
  });

  it("keeps the reset text verbatim for display", () => {
    const rows = buildClaudeUsageRows(snapshot, at(2026, 12, 26, 13, 41));

    expect(rows.map((entry) => entry.row.reset)).toEqual([
      "3:30pm (Asia/Seoul) · 3h 11m of 5h",
      "Jan 1, 2027, 12pm (Asia/Seoul) · day 2 of 7",
      "Jan 1, 2027, 12pm (Asia/Seoul)",
    ]);
  });
});

describe("buildGrokUsageRows", () => {
  it("derives weekly elapsed from the reset text the probe captured", () => {
    const rows = buildGrokUsageRows(
      [{ key: "weekly", percent: 66, reset: "August 20, 16:13" }],
      at(2026, 8, 17, 4, 13),
    );

    expect(rows).toEqual([
      {
        visibleKey: "weekly",
        row: expect.objectContaining({
          key: "weekly",
          percent: 66,
          reset: "August 20, 16:13",
          elapsed: 50,
        }),
      },
    ]);
  });

  it("omits elapsed on credits and payg — those buckets have no window", () => {
    const rows = buildGrokUsageRows(
      [
        { key: "credits", percent: null, remaining: 12, reset: null },
        { key: "payg", percent: 15, reset: null },
      ],
      at(2026, 8, 17, 4, 13),
    );

    expect(rows.map((entry) => [entry.visibleKey, entry.row.elapsed])).toEqual([
      ["credits", null],
      ["payg", null],
    ]);
  });

  it("leaves weekly elapsed null when the reset text cannot be read", () => {
    const [entry] = buildGrokUsageRows(
      [{ key: "weekly", percent: 10, reset: "sometime soon" }],
      at(2026, 8, 17, 4, 13),
    );

    expect(entry.row.elapsed).toBeNull();
  });
});
