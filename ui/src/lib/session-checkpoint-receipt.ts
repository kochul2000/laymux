import { invoke } from "@tauri-apps/api/core";
import type { TerminalAttributionCoverage } from "./settings-snapshot";
import { callStage } from "./checkpoint-deadline";

// A failed or unanswered optimization must leave the normal checkpoint path available.
export async function captureSessionReceipt(): Promise<string | undefined> {
  return (
    (await callStage("receipt", () =>
      invoke<string | null>("capture_session_checkpoint_receipt"),
    ).catch(() => null)) ?? undefined
  );
}
export async function commitSessionReceipt(
  token: string,
  coverage: readonly TerminalAttributionCoverage[],
  checkpointRevision: number,
): Promise<string | undefined> {
  return (
    (await callStage("receiptCommit", () =>
      invoke<string | null>("commit_session_checkpoint_receipt", {
        token,
        coverage,
        checkpointRevision,
      }),
    ).catch(() => null)) ?? undefined
  );
}
