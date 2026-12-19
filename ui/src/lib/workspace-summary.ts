import { terminalIndex } from "@/lib/terminal-index";
import type { TerminalInstance, TerminalActivityInfo } from "@/stores/terminal-store";
import { projectTerminalDisplay, type TerminalDisplayContext } from "./terminal-display-context";
import type { Notification } from "@/stores/notification-store";
import type { PaneLayer, WorkspacePane } from "@/stores/types";
import type { TerminalSummaryResponse } from "@/lib/tauri-api";
import { toTerminalId } from "@/lib/pane-ids";
import {
  getHandler,
  type ActivityStatusMessageMode,
  type RawTerminalState,
} from "./activity-handler";
import { selectTerminalLastInput } from "./terminal-last-input";
import { taskPresentation, type TerminalTask } from "./terminal-task";
import type { StatusIconGlyph } from "./activity-markers";

export interface LastCommandInfo {
  command: string;
  exitCode: number | undefined; // undefined = still running
  timestamp: number;
  outputActive?: boolean; // true = terminal still producing output (e.g. subprocess running)
  codexTurn?: TerminalInstance["codexTurn"];
  task?: TerminalTask;
  activityMessage?: string; // latest provider-specific activity status message
  activity?: TerminalActivityInfo;
  title?: string; // terminal title (used for Claude idle detection via ✳ prefix)
}

export interface TerminalSummaryInfo {
  id: string;
  label: string;
  profile: string;
  cwd: string | null;
  branch: string | null;
  title: string | undefined;
  lastCommand: string | undefined;
  lastExitCode: number | undefined;
  lastCommandAt: number | undefined;
  lastUserInput: string | undefined;
  lastUserInputAt: number | undefined;
  lastInputClearedAt?: number;
  activity: TerminalActivityInfo | undefined;
  outputActive: boolean;
  codexTurn?: TerminalInstance["codexTurn"];
  task?: TerminalTask;
  hasUnreadNotification: boolean;
  activityMessage: string | undefined;
}

export interface WorkspaceSummary {
  workspaceId: string;
  branch: string | null;
  cwd: string | null;
  ports: number[];
  unreadCount: number;
  latestNotification: Notification | null;
  hasUnread: boolean;
  lastCommand: LastCommandInfo | null;
  terminalCount: number;
  terminalSummaries: TerminalSummaryInfo[];
}

/**
 * Project layout terminal panes into the selector's terminal model.
 *
 * Lazy inactive workspaces may not have mounted TerminalView yet, so their
 * terminal store instances do not exist. The selector still renders those
 * panes from persisted profile/lastCwd data; Remote must consume the same
 * projection to keep counts and pane labels identical before first mount.
 */
export function projectWorkspaceTerminals(
  workspaceId: string,
  panes: WorkspacePane[],
  instances: TerminalInstance[],
  displayContexts: Record<string, TerminalDisplayContext> = {},
): TerminalInstance[] {
  const byId = terminalIndex(instances);
  return workspaceTerminalLayers(panes).map(({ id, layer }) =>
    projectWorkspaceTerminal(workspaceId, layer, byId.get(id), displayContexts[id]),
  );
}

// 숨겨진 레이어와 스택의 비활성 레이어도 같은 순서로 포함한다(ADR-0297).
export function workspaceTerminalLayers(panes: WorkspacePane[]) {
  return panes
    .flatMap((slot) => slot.layers)
    .filter((layer) => layer.view.type === "TerminalView")
    .map((layer) => ({ id: toTerminalId(layer.id), layer }));
}

export function projectWorkspaceTerminal(
  workspaceId: string,
  layer: PaneLayer,
  instance: TerminalInstance | undefined,
  context: TerminalDisplayContext | undefined,
): TerminalInstance {
  const lastCwd = layer.view.lastCwd as string | undefined;
  if (instance) {
    return projectTerminalDisplay(
      !instance.cwd && lastCwd ? { ...instance, cwd: lastCwd } : instance,
      context,
    );
  }
  const configuredProfile = layer.view.profile as string | undefined;
  return projectTerminalDisplay(
    {
      id: toTerminalId(layer.id),
      profile: configuredProfile || "PowerShell",
      syncGroup: workspaceId,
      workspaceId,
      label: configuredProfile || "Terminal",
      cwd: lastCwd,
      lastActivityAt: 0,
      isFocused: false,
    },
    context,
  );
}

const WORKSPACE_LABEL_ABBREVIATIONS: Record<string, string> = {
  PowerShell: "PS",
  WSL: "WSL",
  Ubuntu: "UBT",
  Debian: "DEB",
  Browser: "WEB",
  Empty: "---",
  EmptyView: "---",
};

/** Compact environment/view label shared by desktop and Remote selector models. */
export function shortWorkspaceLabel(label: string): string {
  return WORKSPACE_LABEL_ABBREVIATIONS[label] ?? label.slice(0, 3).toUpperCase();
}

export function getBranchForWorkspace(terminals: TerminalInstance[]): string | null {
  const sorted = [...terminals].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  return sorted[0]?.branch ?? null;
}

export function getCwdForWorkspace(terminals: TerminalInstance[]): string | null {
  const focused = terminals.find((t) => t.isFocused);
  if (focused) return focused.cwd ?? null;

  const sorted = [...terminals].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  return sorted[0]?.cwd ?? null;
}

export function getPortsForWorkspace(terminalPorts: Map<string, number[]>): number[] {
  const all = new Set<number>();
  for (const ports of terminalPorts.values()) {
    ports.forEach((p) => all.add(p));
  }
  return [...all].sort((a, b) => a - b);
}

export function getLastCommandForWorkspace(terminals: TerminalInstance[]): LastCommandInfo | null {
  // Include terminals with lastCommand OR interactiveApp activity (which may
  // have status data without shell integration, e.g. Claude in PowerShell).
  const withStatus = terminals.filter(
    (t) => t.lastCommand || t.activity?.type === "interactiveApp",
  );
  if (withStatus.length === 0) return null;

  const sorted = [...withStatus].sort((a, b) => (b.lastCommandAt ?? 0) - (a.lastCommandAt ?? 0));
  const t = sorted[0];
  return {
    command: t.lastCommand ?? "",
    exitCode: t.lastExitCode,
    timestamp: t.lastCommandAt ?? t.lastActivityAt,
    outputActive: t.outputActive,
    codexTurn: t.codexTurn,
    task: t.task,
    activityMessage: t.activityMessage,
    activity: t.activity,
    title: t.title,
  };
}

/** Max display length for shell commands in workspace summary. */
export const CMD_TRUNCATE_LEN = 30;
/** Max display length for activity status messages (longer than shell commands). */
export const ACTIVITY_MSG_TRUNCATE_LEN = 50;

export function formatCommand(cmd: string, maxLen = CMD_TRUNCATE_LEN): string {
  const trimmed = cmd.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return trimmed.slice(0, maxLen - 1) + "…";
}

export function computeWorkspaceSummary(
  workspaceId: string,
  terminals: TerminalInstance[],
  terminalPorts: Map<string, number[]>,
  notifications: Notification[],
  _workspaceName?: string,
): WorkspaceSummary {
  const wsTerminals = terminals.filter((t) => t.workspaceId === workspaceId);
  const wsNotifications = notifications.filter((n) => n.workspaceId === workspaceId);
  const unread = wsNotifications.filter((n) => n.readAt === null);

  const sortedTerminals = [...wsTerminals].sort((a, b) => b.lastActivityAt - a.lastActivityAt);

  return {
    workspaceId,
    branch: getBranchForWorkspace(wsTerminals),
    cwd: getCwdForWorkspace(wsTerminals),
    ports: getPortsForWorkspace(terminalPorts),
    unreadCount: unread.length,
    latestNotification: unread.sort((a, b) => b.createdAt - a.createdAt)[0] ?? null,
    hasUnread: unread.length > 0,
    lastCommand: getLastCommandForWorkspace(wsTerminals),
    terminalCount: wsTerminals.length,
    terminalSummaries: sortedTerminals.map((t) => ({
      id: t.id,
      label: t.label,
      profile: t.profile,
      cwd: t.cwd ?? null,
      branch: t.branch ?? null,
      title: t.title,
      lastCommand: t.lastCommand,
      lastExitCode: t.lastExitCode,
      lastCommandAt: t.lastCommandAt,
      lastUserInput: t.lastUserInput,
      lastUserInputAt: t.lastUserInputAt,
      lastInputClearedAt: t.lastInputClearedAt,
      activity: t.activity,
      outputActive: t.outputActive ?? false,
      codexTurn: t.codexTurn,
      task: t.task,
      hasUnreadNotification: notifications.some((n) => n.terminalId === t.id && n.readAt === null),
      activityMessage: t.activityMessage,
    })),
  };
}

/**
 * Compute workspace summary from backend terminal summaries (single source of truth).
 * This replaces the store-based `computeWorkspaceSummary` for WorkspaceSelectorView.
 */
export function computeWorkspaceSummaryFromBackend(
  workspaceId: string,
  backendSummaries: TerminalSummaryResponse[],
  ports: number[] = [],
): WorkspaceSummary {
  // Map backend summaries to TerminalSummaryInfo
  const terminalSummaries: TerminalSummaryInfo[] = backendSummaries.map((s) => ({
    id: s.id,
    label: abbreviateProfile(s.profile),
    profile: s.profile,
    cwd: s.cwd,
    branch: s.branch,
    title: s.title,
    lastCommand: s.lastCommand ?? undefined,
    lastExitCode: s.lastExitCode ?? undefined,
    lastCommandAt: s.lastCommandAt ?? undefined,
    lastUserInput: undefined,
    lastUserInputAt: undefined,
    activity: s.activity as TerminalActivityInfo,
    outputActive: false, // outputActive is driven by frontend DEC 2026 events, not backend
    hasUnreadNotification: s.unreadNotificationCount > 0,
    activityMessage: s.claudeMessage ?? undefined,
  }));

  // Workspace-level aggregation
  const branch = backendSummaries.find((s) => s.branch)?.branch ?? null;
  const cwd = backendSummaries.find((s) => s.cwd)?.cwd ?? null;

  // Last command: pick the most recent
  let lastCommand: LastCommandInfo | null = null;
  for (const s of backendSummaries) {
    if (s.lastCommand && s.lastCommandAt != null) {
      if (!lastCommand || s.lastCommandAt > lastCommand.timestamp) {
        lastCommand = {
          command: s.lastCommand,
          exitCode: s.lastExitCode ?? undefined,
          timestamp: s.lastCommandAt,
          outputActive: false, // outputActive is driven by frontend DEC 2026 events
          activityMessage: s.claudeMessage ?? undefined,
          activity: s.activity as TerminalActivityInfo,
          title: s.title ?? undefined,
        };
      }
    }
  }

  // Unread notification aggregation
  const unreadCount = backendSummaries.reduce((sum, s) => sum + s.unreadNotificationCount, 0);
  let latestNotification: Notification | null = null;
  for (const s of backendSummaries) {
    if (s.latestNotification) {
      if (!latestNotification || s.latestNotification.createdAt > latestNotification.createdAt) {
        latestNotification = {
          id: String(s.latestNotification.id),
          terminalId: s.latestNotification.terminalId,
          workspaceId,
          message: s.latestNotification.message,
          level: s.latestNotification.level as Notification["level"],
          createdAt: s.latestNotification.createdAt,
          readAt: s.latestNotification.readAt,
        };
      }
    }
  }

  return {
    workspaceId,
    branch,
    cwd,
    ports,
    unreadCount,
    latestNotification,
    hasUnread: unreadCount > 0,
    lastCommand,
    terminalCount: backendSummaries.length,
    terminalSummaries,
  };
}

/** Latest text the user submitted in this pane, whether shell command or agent prompt. */
export function getTerminalLastInput(terminal: TerminalSummaryInfo): string | undefined {
  return selectTerminalLastInput(terminal);
}

/**
 * Check if a profile is a Windows-native shell (PowerShell, CMD) that uses
 * Windows-style paths. Used to decide whether `/mnt/x/...` CWDs should be
 * converted to `X:\...` for display.
 */
export function isWindowsProfile(profile: string): boolean {
  const lower = profile.toLowerCase();
  return lower.includes("powershell") || lower === "cmd" || lower === "command prompt";
}

/** Abbreviate a profile name for compact display (3 chars). */
function abbreviateProfile(profile: string): string {
  const lower = profile.toLowerCase();
  if (lower === "powershell" || lower === "ps") return "PS";
  if (lower.startsWith("wsl")) return "WSL";
  if (lower === "cmd" || lower === "command prompt") return "CMD";
  if (profile.length <= 3) return profile;
  return profile.slice(0, 3);
}

/**
 * Abbreviate a file path for display.
 * @param cwd - The raw path string
 * @param ellipsis - "start" (default) truncates the beginning (shows end), "end" truncates the end (shows beginning)
 */
export function abbreviatePath(cwd: string, ellipsis: "start" | "end" = "start"): string {
  let path = cwd;

  // Strip file:// URI prefix (from OSC 7)
  const fileMatch = path.match(/^file:\/\/[^/]*\/(.*)/);
  if (fileMatch) {
    path = fileMatch[1];
  }

  // Strip WSL UNC prefix: //wsl.localhost/Distro/... -> /...
  const wslMatch = path.match(/^\/\/wsl\.localhost\/[^/]+(\/.*)/);
  if (wslMatch) {
    path = wslMatch[1];
  }

  // Normalize forward slashes for Windows drive paths: C:/Users -> C:\Users
  if (/^[A-Za-z]:\//.test(path)) {
    path = path.replace(/\//g, "\\");
  }

  // Abbreviate Unix/WSL home directory: /home/user/... -> ~/...
  const unixHome = path.match(/^\/home\/[^/]+(\/.*)?$/);
  if (unixHome) {
    const rest = unixHome[1] ?? "";
    return rest ? "~" + rest : "~";
  }

  // Abbreviate Windows home directory: C:\Users\name\... -> ~/...
  const winHome = path.match(/^[A-Za-z]:\\Users\\[^\\]+(\\.*)?$/);
  if (winHome) {
    const rest = winHome[1] ?? "";
    return rest ? "~" + rest.replace(/\\/g, "/") : "~";
  }

  // Truncate long paths
  if (path.length > 30) {
    const sep = path.includes("/") ? "/" : "\\";
    const parts = path.split(sep);
    if (ellipsis === "end") {
      // Keep beginning, truncate end
      return parts.slice(0, 3).join(sep) + sep + "...";
    }
    // Default: keep end, truncate beginning
    return "..." + sep + parts.slice(-2).join(sep);
  }

  return path;
}

/**
 * Convert a `/mnt/X/...` WSL mount path to a Windows path `X:\...`.
 * Returns the original path unchanged if it's not a `/mnt/X/...` pattern.
 */
export function mntPathToWindows(path: string): string {
  const match = path.match(/^\/mnt\/([a-zA-Z])(\/.*)?$/);
  if (!match) return path;
  const drive = match[1].toUpperCase();
  const tail = match[2] ? match[2].replace(/\//g, "\\") : "\\";
  return `${drive}:${tail}`;
}

export function formatPorts(ports: number[], maxDisplay = 5): string {
  if (ports.length === 0) return "";
  if (ports.length <= maxDisplay) {
    return ports.map((p) => `:${p}`).join("  ");
  }
  const shown = ports
    .slice(0, maxDisplay)
    .map((p) => `:${p}`)
    .join("  ");
  return `${shown}  +${ports.length - maxDisplay}`;
}

/** Get a display label for terminal activity state. */
export function formatActivity(activity: TerminalActivityInfo | undefined): {
  label: string;
  color: string;
} {
  if (!activity) return { label: "unknown", color: "var(--text-secondary)" };
  switch (activity.type) {
    case "unknown":
      return { label: "unknown", color: "var(--text-secondary)" };
    case "shell":
      return { label: "shell", color: "var(--text-secondary)" };
    case "running":
      return { label: "running", color: "var(--yellow)" };
    case "interactiveApp": {
      if (activity.name === "Claude") return { label: "Claude", color: "var(--claude)" };
      if (activity.name === "Codex") return { label: "Codex", color: "var(--codex)" };
      if (activity.name === "Grok") return { label: "Grok", color: "var(--grok)" };
      return { label: activity.name ?? "app", color: "var(--accent)" };
    }
  }
}

export interface CommandStatus {
  label: string;
  observation: import("./terminal-task").ObservationState;
  taskState?: import("./terminal-task").TaskState;
  taskResult?: import("./terminal-task").TaskResult;
  outputActive: boolean;
  /** Raw output stays diagnostic; integrated agents require task evidence. */
  outputActivityFallback?: boolean;
  icon: StatusIconGlyph;
  color: string; // CSS color value
  text?: string; // display text override (e.g., Claude activity message)
}

export interface AgentStatusMessageSettings {
  statusMessageMode?: ActivityStatusMessageMode;
  statusMessageDelimiter?: string;
}

/** Resolve the provider-specific status text settings used by WorkspaceSelectorView. */
export function getStatusDisplaySettings(
  activity: TerminalActivityInfo | undefined,
  claudeSettings: AgentStatusMessageSettings,
  codexSettings: AgentStatusMessageSettings,
  grokSettings: AgentStatusMessageSettings = {},
): {
  mode: ActivityStatusMessageMode | undefined;
  delimiter: string | undefined;
} {
  if (activity?.type !== "interactiveApp") {
    return { mode: undefined, delimiter: undefined };
  }
  if (activity.name === "Claude") {
    return {
      mode: claudeSettings.statusMessageMode,
      delimiter: claudeSettings.statusMessageDelimiter,
    };
  }
  if (activity.name === "Codex") {
    return {
      mode: codexSettings.statusMessageMode,
      delimiter: codexSettings.statusMessageDelimiter,
    };
  }
  if (activity.name === "Grok") {
    return {
      mode: grokSettings.statusMessageMode,
      delimiter: grokSettings.statusMessageDelimiter,
    };
  }
  return { mode: undefined, delimiter: undefined };
}

/** Present the common task state; handlers only format provider message text. */
export function computeCommandStatus(
  exitCode: number | undefined,
  outputActive: boolean | undefined,
  activityMessage?: string,
  activity?: TerminalActivityInfo,
  title?: string,
  statusMessageMode?: ActivityStatusMessageMode,
  statusMessageDelimiter?: string,
  codexTurn?: TerminalInstance["codexTurn"],
  task?: TerminalTask,
): CommandStatus {
  const raw: RawTerminalState = {
    exitCode,
    outputActive: outputActive ?? false,
    codexTurn,
    lastCommand: undefined,
    activityMessage,
    activity,
    title,
    statusMessageMode,
    statusMessageDelimiter,
  };
  const handler = getHandler(activity);
  const outputActivityFallback =
    activity?.type !== "interactiveApp" ||
    !["Claude", "Codex", "Grok"].includes(activity.name ?? "");
  const status = taskPresentation(
    task,
    Date.now(),
    outputActivityFallback && (outputActive ?? false),
  );
  const text = handler.computeStatusMessage(raw);
  return {
    ...status,
    text,
    taskState: task?.state,
    taskResult: task?.result,
    outputActive: outputActive ?? false,
    outputActivityFallback,
  };
}

export function formatRelativeTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60000) return "방금";
  if (diff < 3600000) return `${Math.floor(diff / 60000)}분 전`;
  return `${Math.floor(diff / 3600000)}시간 전`;
}
