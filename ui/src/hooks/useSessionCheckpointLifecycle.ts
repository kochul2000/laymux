import { useEffect } from "react";
import { PartialCheckpointError } from "@/lib/session-checkpoint-stability";
import { createUpdateActivity } from "@/lib/update-activity";

import {
  acknowledgeSessionCheckpoint,
  onSessionCheckpointRequested,
  onAppUpdateStatusChanged,
  reportAppUpdatePreparation,
} from "@/lib/tauri-api";
import {
  flushSessionCheckpoint,
  markSessionCheckpointMutation,
  markSessionDisplayMutation,
  persistSession,
  cacheTerminalOutputs,
  cacheDaemonUpdateOutputs,
  startUpdateOutputCache,
  cancelUpdateOutputCache,
  setPreparingUpdate,
  getCheckpointRunPasses,
} from "@/lib/persist-session";
import { useDockStore } from "@/stores/dock-store";
import { useSettingsStore } from "@/stores/settings-store";
import { SESSION_ATTRIBUTION_STARTUP_GRACE_MS } from "@/stores/terminal-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useFileViewerStore } from "@/stores/file-viewer-store";
import { areHiddenPaneIdsEligible } from "@/lib/hidden-eviction-eligibility";
import { toPaneId } from "@/lib/pane-ids";
import { flushTerminalDisplayContexts } from "@/lib/terminal-display-context";
import { useTerminalDisplayStore } from "@/stores/terminal-display-store";
import { describeCheckpointWaits, withStageDeadline } from "@/lib/checkpoint-deadline";

/**
 * ADR-0411. Rust가 스스로 포기하기 전에 프론트의 실패 응답이 도착할 여유.
 * 프론트가 먼저 포기해야 멈춘 단계의 이름이 오류에 남고, 만료된 요청의 늦은
 * 연속 실행이 전역 상태를 건드리지 않는다.
 */
const CHECKPOINT_ACK_MARGIN_MS = 5_000;

function hiddenEvictionTargetsRemainEligible(terminalIds: readonly string[]): boolean {
  return areHiddenPaneIdsEligible(terminalIds.map(toPaneId));
}

/** Connect native watchdog/update barriers and workspace-entry hints to one coordinator. */
export function useSessionCheckpointLifecycle(ready: boolean): void {
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    let stopUpdate: (() => void) | undefined;
    let nativePreparing = false;
    // 아직 응답하지 않은 업데이트 요청 수. 만료·응답한 요청의 늦은 연속 실행은 세지 않는다.
    let liveUpdateRequests = 0;
    void onAppUpdateStatusChanged((status) => {
      if (cancelled) return;
      if (status.forceInstall || status.operation === "idle") cancelUpdateOutputCache();
      else if (status.operation === "downloading") startUpdateOutputCache();
      nativePreparing = status.operation === "preparing" || status.operation === "installing";
      setPreparingUpdate(nativePreparing);
    })
      .then((stop) => {
        if (cancelled) stop();
        else stopUpdate = stop;
      })
      .catch((error) => {
        console.warn("[session-checkpoint] Update status subscription failed:", error);
      });
    let workspaceEntryTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleWorkspaceEntryCatchUp = () => {
      if (workspaceEntryTimer) clearTimeout(workspaceEntryTimer);
      workspaceEntryTimer = setTimeout(() => {
        void persistSession({ reason: "workspaceEntry" });
      }, SESSION_ATTRIBUTION_STARTUP_GRACE_MS);
    };

    void onSessionCheckpointRequested((request) => {
      if (cancelled) {
        // A listener can already be registered while its Promise is still
        // settling. StrictMode may clean up that effect in this window, but a
        // native request delivered to the retired callback still owns a Rust
        // oneshot and must receive an explicit failure instead of timing out.
        void acknowledgeSessionCheckpoint(
          request.requestId,
          undefined,
          "session checkpoint listener cancelled",
        ).catch((error) => {
          console.warn("[session-checkpoint] Failed to reject cancelled native request:", error);
        });
        return;
      }
      // ADR-0411. 이벤트 전달이 막혀 있었다면 Rust는 이미 포기했을 수 있다. 끝난 요청을
      // 처리하면 일반 저장만 막고 아무도 기다리지 않는 인계를 실행하게 된다.
      const lateMs = request.requestedAtMs ? Math.max(0, Date.now() - request.requestedAtMs) : 0;
      const budget = request.timeoutMs - CHECKPOINT_ACK_MARGIN_MS - lateMs;
      if (lateMs > 0 && budget <= 0) {
        void acknowledgeSessionCheckpoint(
          request.requestId,
          undefined,
          `session checkpoint request arrived ${Math.round(lateMs / 1000)}s after it was sent`,
        ).catch((error) => {
          console.warn("[session-checkpoint] Failed to reject expired native request:", error);
        });
        return;
      }
      const updating = request.reason === "update";
      const handoff =
        updating &&
        request.daemonHandoff &&
        !request.requireConclusive &&
        request.terminalIds?.length === 0;
      // 이 요청이 Rust의 대기와 짝을 이루는 동안만 true. 응답하거나 기한이 지나면
      // 뒤에 남은 단계는 전역 상태(준비 플래그, 출력 큐)를 바꾸지 않고 끝난다.
      let live = true;
      const isLive = () => live;
      let step: "checkpoint" | "outputs" | "display" = "checkpoint";
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const releaseUpdate = () => {
        if (!nativePreparing && liveUpdateRequests === 0) setPreparingUpdate(false);
      };
      const respond = (commitId: number | undefined, error?: string) => {
        if (!live) return;
        live = false;
        clearTimeout(deadline);
        if (updating) {
          liveUpdateRequests -= 1;
          // 성공한 준비는 설치·재시작으로 이어진다. 플래그는 네이티브 상태가 내린다.
          if (error !== undefined) releaseUpdate();
        }
        const acknowledged =
          error === undefined
            ? acknowledgeSessionCheckpoint(request.requestId, commitId)
            : acknowledgeSessionCheckpoint(request.requestId, undefined, error);
        void acknowledged.catch((cause: unknown) => {
          if (updating) releaseUpdate();
          console.warn("[session-checkpoint] Failed to acknowledge native request:", cause);
        });
      };
      if (updating) {
        liveUpdateRequests += 1;
        setPreparingUpdate(true);
      }
      if (budget > 0) {
        deadline = setTimeout(() => {
          const passes = step === "checkpoint" ? getCheckpointRunPasses() : 0;
          const unanswered = describeCheckpointWaits();
          const detail = [
            lateMs >= 1000 && `arrived ${Math.round(lateMs / 1000)}s late`,
            passes > 1 && `pass ${passes}`,
            unanswered && `unanswered: ${unanswered}`,
          ]
            .filter(Boolean)
            .join("; ");
          respond(
            undefined,
            `frontend session checkpoint timed out after ${Math.round((lateMs + budget) / 1000)}s at ${step}` +
              (detail && ` (${detail})`),
          );
        }, budget);
      }
      const activity = updating
        ? createUpdateActivity(!!handoff, async (progress) => {
            if (cancelled) throw new Error("update preparation listener cancelled");
            if (!live) throw new Error("update preparation request expired");
            await reportAppUpdatePreparation(request.requestId, progress);
          })
        : undefined;
      // Update checkpoints observe and save; only explicit close may inject
      // Codex /status. Rust scopes critical validation to PTYs that will end
      // with this GUI, while the snapshot still includes every pane (ADR-0323).
      const prepare = async () => {
        const commit = await flushSessionCheckpoint({
          reason: request.reason,
          requireConclusive: request.requireConclusive,
          terminalIds: request.terminalIds,
          ...(handoff && { daemonHandoff: true }),
          ...(activity && { updateActivity: activity.checkpoint }),
        });
        if (!live) return;
        if (activity) {
          if (cancelled) throw new Error("update preparation listener cancelled");
          step = "outputs";
          // Never the explicit-exit Ctrl+C: the PTY daemon keeps every
          // session across the restart (ADR-0308, ADR-0314).
          if (handoff) await cacheDaemonUpdateOutputs(activity.report, activity, isLive);
          else await cacheTerminalOutputs(activity.report, true, activity, isLive);
          if (!live) return;
          activity.display();
          step = "display";
          await withStageDeadline("display", flushTerminalDisplayContexts());
          if (!live) return;
          if (cancelled) throw new Error("update preparation listener cancelled");
        }
        if (
          request.reason === "eviction" &&
          !hiddenEvictionTargetsRemainEligible(request.terminalIds ?? [])
        ) {
          throw new Error("hidden terminal eviction target is no longer eligible");
        }
        if (
          request.reason === "restart" &&
          request.terminalIds?.some(
            (id) =>
              !commit.coverage.some((entry) => entry.terminalId === id) ||
              commit.unresolvedTerminalIds?.includes(id),
          )
        ) {
          throw new Error("restart session checkpoint is not conclusive");
        }
        respond(commit.checkpointCommitId);
      };
      void prepare().catch(async (cause: unknown) => {
        if (!live) return;
        if (updating && !cancelled && cause instanceof PartialCheckpointError) {
          // Preserve history before the failure ACK enables a forced install.
          await cacheTerminalOutputs(undefined, true, activity, isLive).catch((error) => {
            console.warn("[session-checkpoint] Partial update cache failed:", error);
          });
        }
        respond(undefined, cause instanceof Error ? cause.message : String(cause));
      });
    })
      .then((dispose) => {
        if (cancelled) dispose();
        else unlisten = dispose;
      })
      .catch((error) => {
        console.warn("[session-checkpoint] Failed to subscribe to native requests:", error);
      });

    const unsubscribeDisplay = useTerminalDisplayStore.subscribe(() =>
      markSessionDisplayMutation(),
    );
    const unsubscribeWorkspace = useWorkspaceStore.subscribe((state, previous) => {
      if (
        state.workspaces !== previous.workspaces ||
        state.layouts !== previous.layouts ||
        state.workspaceDisplayOrder !== previous.workspaceDisplayOrder ||
        state.activeWorkspaceId !== previous.activeWorkspaceId
      ) {
        markSessionCheckpointMutation();
      }
      if (state.activeWorkspaceId !== previous.activeWorkspaceId) {
        void persistSession({ reason: "workspaceEntry" });
        scheduleWorkspaceEntryCatchUp();
      }
    });
    const unsubscribeDock = useDockStore.subscribe((state, previous) => {
      if (state.docks !== previous.docks) markSessionCheckpointMutation();
    });
    const unsubscribeSettings = useSettingsStore.subscribe((state, previous) => {
      if (state !== previous) markSessionCheckpointMutation();
    });
    const unsubscribeViewer = useFileViewerStore.subscribe((state, previous) => {
      if (
        state.open !== previous.open ||
        state.path !== previous.path ||
        state.maximized !== previous.maximized
      ) {
        markSessionCheckpointMutation();
        void persistSession({ reason: "mutation" });
      }
    });
    const checkpointWhenVisible = () => {
      if (document.visibilityState === "visible") {
        void persistSession({ reason: "workspaceEntry" });
        scheduleWorkspaceEntryCatchUp();
      }
    };
    document.addEventListener("visibilitychange", checkpointWhenVisible);
    scheduleWorkspaceEntryCatchUp();

    return () => {
      cancelled = true;
      cancelUpdateOutputCache();
      if (workspaceEntryTimer) clearTimeout(workspaceEntryTimer);
      unlisten?.();
      stopUpdate?.();
      unsubscribeWorkspace();
      unsubscribeDock();
      unsubscribeSettings();
      unsubscribeViewer();
      unsubscribeDisplay();
      document.removeEventListener("visibilitychange", checkpointWhenVisible);
    };
  }, [ready]);
}
