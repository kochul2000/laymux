import { create } from "zustand";
import { checkAppUpdate, type AppUpdateStatus } from "@/lib/tauri-api";
import { logLifecycle } from "@/lib/frontend-log";
import type { ExitProgress } from "@/lib/lifecycle-progress";

interface LifecycleState {
  open: boolean;
  kind: "update" | "close";
  status: AppUpdateStatus | null;
  progress: ExitProgress | null;
  cleanup: boolean;
  preview: boolean;
  error: string | null;
  forceClose: (() => void) | null;
  cancelClose: (() => void) | null;
  /** `check`: a user opened the dialog, so look for a newer release right away. */
  openUpdate: (options?: { check?: boolean }) => void;
  receiveStatus: (status: AppUpdateStatus) => void;
  startClose: (cleanup: boolean) => void;
  report: (progress: ExitProgress) => void;
}
export const useLifecycleStore = create<LifecycleState>((set, get) => ({
  open: false,
  kind: "update",
  status: null,
  progress: null,
  cleanup: false,
  preview: false,
  error: null,
  forceClose: null,
  cancelClose: null,
  openUpdate: (options) => {
    set((state) =>
      state.kind === "close" && !state.preview
        ? {}
        : { open: true, kind: "update", preview: false, error: null, progress: null },
    );
    if (options?.check) checkOnOpen(get);
  },
  receiveStatus: (status) =>
    set((state) => {
      if (state.preview || state.kind === "close") return {};
      const active =
        status.operation === "downloading" ||
        status.operation === "preparing" ||
        status.operation === "installing";
      const wasActive = state.status && !["idle", "checking"].includes(state.status.operation);
      return {
        status,
        open:
          state.open ||
          (active && state.status?.operation !== status.operation) ||
          Boolean(wasActive && status.lastError),
        error:
          (wasActive || status.canForceInstall) && status.lastError
            ? status.lastError
            : active
              ? null
              : state.error,
      };
    }),
  startClose: (cleanup) =>
    set({
      kind: "close",
      open: true,
      cleanup,
      preview: false,
      error: null,
      progress: { stage: "checkpoint", completed: 0, total: null },
    }),
  report: (progress) =>
    set((state) => ({
      progress: { ...progress, warning: progress.warning ?? state.progress?.warning },
    })),
}));

// Only from an idle, enabled updater: an open that surfaces a running download
// or a failed install must show that state, not replace it with a check (a
// failed install's loss override would otherwise disappear with its error).
// The host refuses overlapping operations itself, and its `checking` event
// disables the dialog's own Check button meanwhile.
function checkOnOpen(get: () => LifecycleState) {
  const { open, kind, preview, status } = get();
  if (!open || kind !== "update" || preview) return;
  if (!status?.enabled || status.operation !== "idle" || status.canForceInstall) return;
  void checkAppUpdate()
    .then((snapshot) => {
      const state = get();
      // A newer status event already describes this check, or a later one.
      if (state.status === status) state.receiveStatus(snapshot);
      if (snapshot.lastError && state.open && state.kind === "update")
        useLifecycleStore.setState({ error: snapshot.lastError });
    })
    .catch((cause: unknown) => {
      const state = get();
      if (state.open && state.kind === "update")
        useLifecycleStore.setState({ error: String(cause) });
    });
}

/** How a close that could not save was settled; the text goes to the diagnostic log (ADR-0412). */
const CLOSE_OUTCOMES = {
  forced: "app close: forced by the user",
  cancelled: "app close: cancelled by the user",
  saved: "app close: the save finished late",
} as const;
type CloseOutcome = keyof typeof CLOSE_OUTCOMES;

export async function waitForCloseDecision(
  error: string,
  pending: Promise<void>,
): Promise<boolean> {
  let release!: (outcome: CloseOutcome) => void;
  const decided = new Promise<CloseOutcome>((resolve) => {
    release = resolve;
  });
  // 화면에만 보이던 사유와 그 뒤의 선택을 진단 파일에 남긴다.
  logLifecycle("warn", `app close: save did not finish: ${error}`);
  useLifecycleStore.setState({ error, forceClose: () => release("forced"), cancelClose: null });
  // A late successful save may still close normally; a failure waits for the user.
  const outcome = await Promise.race([
    decided,
    pending
      .then((): CloseOutcome => "saved")
      .catch((cause: unknown) => {
        // 화면의 사유는 문자열뿐이다. 스택은 이 원인 객체에만 있다.
        logLifecycle("warn", "app close: save failed:", cause);
        // Cancellation is offered only after the preparation has settled. A
        // timed-out but still-running probe cannot later submit into a resumed UI.
        useLifecycleStore.setState({
          error: String(cause),
          cancelClose: () => release("cancelled"),
        });
        return decided;
      }),
  ]);
  useLifecycleStore.setState({ forceClose: null, cancelClose: null });
  logLifecycle("info", CLOSE_OUTCOMES[outcome]);
  return outcome !== "cancelled";
}

export function keepWaitingForClose(): void {
  const { forceClose: decision, preview } = useLifecycleStore.getState();
  useLifecycleStore.setState({ error: null });
  // A preview of the dialog is not a close; the diagnostic log records real ones only.
  if (!preview) logLifecycle("info", "app close: the user keeps waiting");
  setTimeout(() => {
    const state = useLifecycleStore.getState();
    if (decision && state.forceClose === decision && state.error === null) {
      logLifecycle("warn", "app close: still not saved; asking again");
      useLifecycleStore.setState({ error: "timeout" });
    }
  }, 5000);
}
