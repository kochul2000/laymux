import { terminalIndex } from "@/lib/terminal-index";
import { useTerminalStore } from "@/stores/terminal-store";
import { useNotificationStore } from "@/stores/notification-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { sendDesktopNotification } from "@/hooks/useOsNotification";
import { persistSession } from "./persist-session";
import { resolveWorkspaceId } from "./workspace-utils";
import { observeTerminalTask } from "./terminal-task-observers";
import { useSettingsStore } from "@/stores/settings-store";
import { heuristicTask } from "./terminal-task-detection";
import { claudeTurnsPending } from "./claude-turn-result";

/** Sole publisher of automatic task notifications (ADR-0250). */
export function subscribeTerminalTasks(): () => void {
  const unsubscribe = useTerminalStore.subscribe((state, previous) => {
    const previousById = terminalIndex(previous.instances);
    for (const instance of state.instances) {
      const before = previousById.get(instance.id)?.task;
      const task = instance.task;
      if (before?.state === "waiting" && task?.state !== "waiting") {
        const store = useNotificationStore.getState();
        store.markNotificationsAsRead(
          store.notifications
            .filter(
              (entry) =>
                entry.terminalId === instance.id && entry.requiresAction && entry.readAt === null,
            )
            .map((entry) => entry.id),
        );
      }
      if (
        !task?.notification ||
        task.state !== task.notification ||
        task.source !== before?.source ||
        (task.taskId === before.taskId && task.notificationId === before.notificationId)
      )
        continue;
      const waiting = task.notification === "waiting";
      const level = waiting
        ? "info"
        : task.result === "success"
          ? "success"
          : task.result === "failure"
            ? "error"
            : task.result === "interrupted"
              ? "warning"
              : "info";
      const name = instance.activity?.name ?? instance.lastCommand ?? "작업";
      // ADR-0340: a Claude result still being read is not "unobserved" yet.
      const resultSuffix =
        task.result === "success"
          ? " (성공)"
          : task.result === "failure"
            ? " (실패)"
            : task.result === "interrupted"
              ? " (중단)"
              : claudeTurnsPending(instance)
                ? ""
                : " (결과 미관측)";
      const message = waiting ? `${name}: 입력 대기` : `${name}: 종료${resultSuffix}`;
      const workspaceId = resolveWorkspaceId(instance.id);
      useNotificationStore.getState().addNotification({
        terminalId: instance.id,
        workspaceId,
        message,
        level,
        requiresAction: waiting,
      });
      if (!waiting) void persistSession({ reason: "completion" });
      if (!document.hasFocus() || useWorkspaceStore.getState().activeWorkspaceId !== workspaceId)
        void sendDesktopNotification("Laymux", message);
    }
  });
  const timer = setInterval(() => {
    useTerminalStore.getState().refreshTaskDetection();
    for (const instance of useTerminalStore.getState().instances) {
      const task = heuristicTask(instance);
      if (
        task?.observation === "confirmed" &&
        task.expiresAfter !== undefined &&
        Date.now() - task.observedAt >= task.expiresAfter
      ) {
        observeTerminalTask(instance.id, { source: task.source, state: undefined });
      }
    }
  }, 1000);
  const settingsUnsubscribe = useSettingsStore.subscribe((state, previous) => {
    if (
      state.claude.stateDetection !== previous.claude.stateDetection ||
      state.codex.stateDetection !== previous.codex.stateDetection ||
      state.grok.stateDetection !== previous.grok.stateDetection
    )
      useTerminalStore.getState().refreshTaskDetection();
  });
  return () => {
    unsubscribe();
    settingsUnsubscribe();
    clearInterval(timer);
  };
}
