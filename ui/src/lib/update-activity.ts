import { useDockStore } from "@/stores/dock-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import type { ExitProgress, UpdateActivity } from "./lifecycle-progress";
import { toPaneId } from "./pane-ids";
import { findLayerInWorkspaces } from "./pane-layers";
import { paneNumberFor } from "./pane-numbers";

/** Remote에도 나가는 표시용 위치. 터미널 ID, 제목, 경로, 출력은 싣지 않는다. */
function paneLocation(id: string): UpdateActivity["pane"] {
  const paneId = toPaneId(id);
  const workspace = findLayerInWorkspaces(
    useWorkspaceStore.getState().workspaces,
    paneId,
  )?.workspace;
  if (workspace) {
    const number = paneNumberFor(workspace.panes, paneId);
    if (number)
      return {
        number,
        workspace: Array.from(workspace.name ?? "")
          .slice(0, 80)
          .join(""),
      };
  }
  for (const dock of useDockStore.getState().docks) {
    const number = paneNumberFor(dock.panes, paneId);
    if (number) return { number, dock: dock.position };
  }
}

export type UpdateObserver = ReturnType<typeof createUpdateActivity>;

/** ADR-0404. 한 요청에서 이미 시작된 쓰기만 관찰한다. 저장 순서와 ACK 경로는 그대로 둔다. */
export function createUpdateActivity(
  handoff: boolean,
  send: (progress: ExitProgress) => Promise<void>,
) {
  const pending = new Set<string>();
  const stage = handoff ? "handoff" : "caching";
  let completed = 0;
  let total: number | null = null;

  function outputs(): UpdateActivity {
    const first = pending.values().next().value;
    return { action: "outputs", pane: first ? paneLocation(first) : undefined };
  }

  // 기존 진행률 보고만 호출자가 기다린다. 표시용 추가 알림은 실패해도 저장에 관여하지 않는다.
  function show(activity: UpdateActivity, checkpoint = false) {
    void send({
      stage: checkpoint && !handoff ? "checkpoint" : stage,
      completed,
      total,
      activity,
    }).catch(() => {});
  }

  return {
    checkpoint(action: "observe" | "recheck" | "write" | "partial") {
      show({ action }, true);
    },
    waitingForOutput(id: string) {
      show({ action: "outputs", pane: paneLocation(id) });
    },
    watch(id: string, write: Promise<void>, count: number) {
      total = count;
      pending.add(id);
      if (pending.size === 1) show(outputs());
      void write.then(
        () => pending.delete(id),
        () => {
          pending.delete(id);
          show(outputs());
        },
      );
    },
    report(progress: ExitProgress) {
      completed = progress.completed;
      total = progress.total;
      return send({ ...progress, activity: outputs() });
    },
    backgroundReport(progress: ExitProgress) {
      completed = progress.completed;
      total = progress.total;
      show(outputs());
    },
    cleanup: () => show({ action: "cleanup" }),
    display: () => show({ action: "display" }),
  };
}
