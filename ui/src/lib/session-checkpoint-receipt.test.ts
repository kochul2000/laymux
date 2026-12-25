import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { CHECKPOINT_STAGE_TIMEOUT_MS } from "./checkpoint-deadline";
import { captureSessionReceipt, commitSessionReceipt } from "./session-checkpoint-receipt";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

// ADR-0411. 영수증은 선택적 최적화다. 응답이 없어도 저장 경로를 붙잡지 않는다.
describe("세션 체크포인트 영수증", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(invoke).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("응답과 실패를 그대로 선택적 결과로 돌려준다", async () => {
    vi.mocked(invoke).mockResolvedValueOnce("token").mockRejectedValueOnce(new Error("busy"));
    await expect(captureSessionReceipt()).resolves.toBe("token");
    await expect(commitSessionReceipt("token", [], 3)).resolves.toBeUndefined();
  });

  it.each([
    ["캡처", () => captureSessionReceipt()],
    ["커밋", () => commitSessionReceipt("token", [], 3)],
  ])("%s가 응답하지 않으면 기한 뒤 영수증 없이 진행한다", async (_name, call) => {
    vi.mocked(invoke).mockReturnValueOnce(new Promise(() => {}));
    let settled: string | undefined | null = null;
    void call().then((value) => {
      settled = value;
    });
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS - 1);
    expect(settled).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBeUndefined();
  });
});
