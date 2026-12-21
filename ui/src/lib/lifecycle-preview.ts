import { getAppUpdateStatus } from "./tauri-api";
import { useLifecycleStore } from "@/stores/lifecycle-store";
import type { LifecycleStage } from "./lifecycle-progress";
import { useCloseConfirmationStore } from "@/stores/close-confirmation-store";

/** Only imported by the dev bridge; request/confirm-close use the real close path. */
export async function previewLifecycle(params: Record<string, unknown>) {
  if (!import.meta.env.DEV) throw new Error("Lifecycle preview is dev-only");
  if (params.action === "request-close") {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().close();
    return { requested: true };
  }
  if (params.action === "cancel-close" || params.action === "confirm-close") {
    if (!useCloseConfirmationStore.getState().open)
      throw new Error("No close confirmation is open");
    if (params.action === "cancel-close") useCloseConfirmationStore.getState().cancel();
    else {
      if (typeof params.dontShowAgain === "boolean")
        useCloseConfirmationStore.setState({ dontShowAgain: params.dontShowAgain });
      await useCloseConfirmationStore.getState().confirm();
    }
    const { open, saving, error } = useCloseConfirmationStore.getState();
    return { open, saving, error };
  }
  if (params.action === "close") {
    useLifecycleStore.setState({
      open: false,
      preview: false,
      kind: "update",
      progress: null,
      error: null,
    });
    useLifecycleStore.getState().receiveStatus(await getAppUpdateStatus());
    return { open: false };
  }
  if (params.action === "open") {
    useLifecycleStore.getState().openUpdate();
    return { open: true };
  }
  const kind = params.kind === "close" ? "close" : "update";
  const stage = typeof params.stage === "string" ? params.stage : "caching";
  const stages = [
    "ready",
    "downloading",
    "handoff",
    "checkpoint",
    "interrupting",
    "settling",
    "caching",
    "installing",
    "closing",
  ];
  if (!stages.includes(stage)) throw new Error("Unknown lifecycle stage");
  if (kind === "close" && stage === "handoff") throw new Error("Only updates hand off terminals");
  // Only an explicit close interrupts terminals (ADR-0314).
  if (
    kind === "update" &&
    (stage === "interrupting" || stage === "settling" || params.cleanup !== undefined)
  )
    throw new Error("An update has no terminal cleanup stage");
  const cleanup = kind === "close" && params.cleanup !== false;
  const snapshot = await getAppUpdateStatus();
  useLifecycleStore.setState({
    open: true,
    kind,
    preview: true,
    cleanup,
    error: typeof params.error === "string" ? params.error : null,
    progress:
      stage === "ready"
        ? null
        : {
            stage: stage as LifecycleStage,
            completed: Number(params.completed ?? 420),
            total: Number(params.total ?? 700),
          },
    status: {
      ...snapshot,
      canForceInstall: kind === "update" && typeof params.error === "string",
      forceInstall: kind === "update" && params.force === true,
      lastError: typeof params.error === "string" ? params.error : null,
      availableVersion: "1.0.15",
      notes:
        "종료와 업데이트의 진행 상황을 한 화면에서 확인합니다.\nPC와 리모트에서 같은 준비 단계를 표시합니다.",
      operation:
        typeof params.error === "string" || stage === "ready"
          ? "idle"
          : stage === "downloading"
            ? "downloading"
            : stage === "installing"
              ? "installing"
              : "preparing",
    },
  });
  return { open: true, preview: true, kind, stage };
}
