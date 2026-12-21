import { describe, expect, it } from "vitest";
import { lifecycleSteps, progressPercent } from "./lifecycle-progress";

describe("lifecycle progress", () => {
  it("skips optional cleanup without skipping durable restore or output saving", () => {
    expect(lifecycleSteps("close")).toEqual(["checkpoint", "caching", "closing"]);
    expect(lifecycleSteps("close", { cleanup: true })).toEqual([
      "checkpoint",
      "interrupting",
      "caching",
      "closing",
    ]);
  });
  it("실제 저장이 필요한 업데이트에서만 두 저장 단계를 표시한다", () => {
    expect(lifecycleSteps("update", { cleanup: true })).toEqual([
      "downloading",
      "preparing",
      "installing",
    ]);
    expect(lifecycleSteps("update", { preparation: "handoff" })).toEqual([
      "downloading",
      "handoff",
      "installing",
    ]);
    for (const preparation of ["checkpoint", "caching"] as const) {
      expect(lifecycleSteps("update", { preparation, cleanup: true })).toEqual([
        "downloading",
        "checkpoint",
        "caching",
        "installing",
      ]);
    }
    expect(lifecycleSteps("update", { skipPreparation: true })).toEqual([
      "downloading",
      "installing",
    ]);
  });
  it("never invents a percentage for unknown work", () => {
    expect(progressPercent({ completed: 8, total: null })).toBeNull();
    expect(progressPercent({ completed: 12, total: 10 })).toBe(100);
    expect(progressPercent({ completed: 2, total: 3 })).toBe(66);
  });
});
