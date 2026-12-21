import { describe, expect, it } from "vitest";
import { lifecycleCopy, lifecycleSteps, progressPercent, updateLine } from "./lifecycle-progress";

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
  it("업데이트 세부 작업을 구분하고 이전 버전의 진행 정보도 표시한다", () => {
    const copy = lifecycleCopy.ko;
    const start = { completed: 0, total: null };
    const checkpoint = { ...start, stage: "checkpoint" as const };
    expect(updateLine({ ...start, stage: "downloading" }, copy).action).toBe("다운로드 준비 중");
    expect(updateLine({ stage: "downloading", completed: 80, total: 80 }, copy).action).toBe(
      "설치 파일 검증 중",
    );
    expect(updateLine({ ...start, stage: "preparing" }, copy).action).toBe(
      "터미널 입력 처리 대기 중",
    );
    expect(updateLine({ ...start, stage: "handoff" }, copy).action).toBe("작업 폴더 확인 중");
    expect(updateLine({ ...start, stage: "caching" }, copy).action).toBe("기록 저장 중");
    for (const [action, expected] of [
      ["observe", "작업 폴더와 대화 확인 중"],
      ["recheck", "세션 변경 여부 재확인 중"],
      ["write", "복원 정보 반영 중"],
      ["partial", "확인된 복원 정보 저장 중"],
    ] as const) {
      expect(updateLine({ ...checkpoint, activity: { action } }, copy).action).toBe(expected);
    }
    const caching = { stage: "caching" as const, completed: 2, total: 2 };
    expect(updateLine({ ...caching, activity: { action: "cleanup" } }, copy).action).toBe(
      "이전 기록 정리 중",
    );
    expect(updateLine(caching, copy, true).action).toBe("업데이트 준비 중단");
  });
});
