import { create } from "zustand";
import type {
  ClaudeSyncCwdMode,
  ClaudeSettings,
  CodexSettings,
  GrokSettings,
  ExitSettings,
  FileExplorerSettings,
  GithubSettings,
  IssueReporterSettings,
  MemoSettings,
  PaneClearSettings,
  RemoteSettings,
  ViewerSettings,
} from "../lib/tauri-api";
import { GITHUB_FONT_SIZE_DEFAULT, GITHUB_LABEL_MAX_WIDTH_DEFAULT } from "../lib/github-display";
import {
  resolveSyncCwd,
  DEFAULT_SYNC_CWD_DEFAULTS,
  type SyncCwdPair,
  type SyncCwdConfig,
  type SyncCwdDefaults,
  type TerminalLocation,
} from "../lib/sync-cwd-config";
import type { PastePathSeparator } from "../lib/smart-text";
import { defaultWidgets, normalizeWidgets, type WidgetsSettings } from "../lib/widget-placement";
import { TERMINAL_WRITE_DEFAULT_CLASS_SHARE } from "../lib/terminal-write-fair-scheduler";
import {
  DEFAULT_COMPOSER_HISTORY_SCOPE,
  normalizeComposerStarredEntries,
  type ComposerHistoryScope,
  type ComposerStarredEntry,
} from "../lib/terminal-input-composer-state";
import {
  DEFAULT_SLEEP_PREVENTION_AXES,
  normalizeSleepPreventionAxes,
  type SleepPreventionAxes,
} from "../lib/sleep-prevention";
import type { LanguageSetting } from "../i18n/resolve-language";
import { DEFAULT_AGENT_SESSION_MAX_AGE_HOURS } from "../lib/agent-session-constants";
import {
  DEFAULT_CLAUDE_COMMAND,
  DEFAULT_CODEX_COMMAND,
  DEFAULT_GROK_COMMAND,
} from "../lib/agent-command";
import {
  DEFAULT_FAST_SCROLL_SENSITIVITY,
  DEFAULT_SCROLL_SENSITIVITY,
} from "../lib/scroll-sensitivity";
import { DEFAULT_PANE_CLEAR } from "../lib/pane-clear";
import {
  DEFAULT_LINK_ACTIVATION,
  normalizeLinkActivation,
  type LinkActivationMode,
} from "../lib/link-activation";

/** Re-export so settings consumers can import the language type from one place. */
export type { LanguageSetting };

export interface FontSettings {
  face: string;
  size: number;
  weight: string;
}

export interface PaddingSettings {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ColorScheme {
  name: string;
  foreground: string;
  background: string;
  cursorColor: string;
  selectionBackground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  purple: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightPurple: string;
  brightCyan: string;
  brightWhite: string;
  [key: string]: string;
}

export type NotificationDismissMode = "workspace" | "paneFocus" | "manual";

/** Path ellipsis direction: "start" truncates the beginning, "end" truncates the end. */
export type PathEllipsisMode = "start" | "end";

/** Pane control bar default mode. */
export type ControlBarMode = "hover" | "pinned" | "minimized";

/** App-wide appearance (theme + non-terminal font). */
export interface AppearanceSettings {
  /** App UI theme id (e.g. "catppuccin-mocha"). Separate from terminal color schemes. */
  themeId: string;
  /** App-wide default font for non-terminal views (Memo, Issue Reporter, etc.). */
  font: FontSettings;
  /**
   * Font family for the app UI chrome (view titles, buttons, lists, workspace
   * selector, dock). Empty = built-in default stack. Family only — chrome sizes
   * are token-driven (`--fs-*`), so size/weight are intentionally not exposed.
   */
  uiFontFamily: string;
}

/** Paste / clipboard behavior. */
export interface PasteSettings {
  /** Smart paste master toggle. */
  smart: boolean;
  /** Directory for clipboard image pastes. Empty = default temp dir. */
  imageDir: string;
  /** Strip common leading whitespace when copying a terminal selection. */
  removeIndent: boolean;
  /**
   * Rejoin rows a TUI broke at the screen width when copying, and URLs split
   * across lines when copying or pasting.
   */
  removeLineBreak: boolean;
  /** Detect URLs a TUI broke across rows and make them clickable as a single link. */
  linkJoin: boolean;
  /** Show a confirmation dialog when pasting large text. */
  largeWarning: boolean;
  /** Separator between paths when pasting multiple clipboard files. See issue #325. */
  pathSeparator: PastePathSeparator;
  /** Wrap each pasted file path in double quotes (useful for paths with spaces). See issue #325. */
  pathQuote: boolean;
}

/** Terminal behavior & rendering. */
export interface TerminalSettings {
  /** 분할·stack 시 linked worktree 대신 원본의 같은 하위 폴더를 선택한다. */
  useMainWorktreeCwdOnSplit: boolean;
  /** 가로·세로 분할과 stack에서 원본 터미널 프로필을 선택한다. */
  inheritProfileOnSplit: boolean;
  quickTerminalProfile: string;
  quickTerminalInheritCwd: boolean;
  /** Checkpoint Worker mode is fixed for each TerminalView lifetime. */
  checkpointWorker: boolean;
  /** Rust-side DEC 2026 burst detection tuning. Omitted by older frontend snapshots. */
  /** ADR-0147: DEC 2026 frame burst + raw output volume thresholds. */
  outputActivityBurst?: {
    windowMs: number;
    threshold: number;
    throttleMs: number;
    volumeWindowMs: number;
    volumeThresholdBytes: number;
  };
  /**
   * ADR-0101: how xterm parser admission turns are split between the focused
   * pane, the active workspace's other visible panes, and every hidden pane.
   * Shares are relative and belong to the class, not to a pane. No settings UI —
   * this is a settings.json tuning knob.
   */
  parserAdmission?: { focusedShare: number; visibleShare: number; hiddenShare: number };
  /**
   * ADR-0312: minutes the PTY daemon keeps terminals running with no GUI, so
   * an update's restart can adopt them. No settings UI — a settings.json value.
   */
  ptyDaemonGraceMinutes?: number;
  /** Advertise 24-bit color support to programs started in newly created terminals. */
  advertiseTrueColor: boolean;
  /** Automatically copy text to clipboard when selected in terminal. */
  copyOnSelect: boolean;
  allowOsc52ClipboardWrite: boolean;
  /** Issue #363: underline selected file/dir paths so a click opens the file or changes cwd. */
  pathLinkEnabled: boolean;
  /** Max selection length (chars) considered for a path link. Longer selections are ignored. */
  pathLinkMaxLength: number;
  /**
   * Issue #687 / ADR-0100: Ctrl click opens a path link in the host OS and
   * Ctrl+Shift shows it in the host file manager.
   */
  pathLinkOsOpenEnabled: boolean;
  /**
   * Confirm every host OS open. When off, only the always-confirmed executable
   * class (see `HARD_CONFIRM_EXTENSIONS`) still asks.
   */
  pathLinkOsOpenConfirm: boolean;
  /**
   * ADR-0224: how a click/tap on a URL link executes — `"immediate"` opens at
   * once (current behavior), `"chip"` shows an action chip and opens only from
   * it. The #352 Shift/Alt TUI bypass stays immediate in both modes.
   */
  urlLinkActivation: LinkActivationMode;
  /**
   * ADR-0224: how a click/tap on a verified path underline executes. Ctrl /
   * Ctrl+Shift keep going straight to the host OS in both modes (ADR-0100).
   */
  pathLinkActivation: LinkActivationMode;
  /** Recognize pane identifiers as navigation links on PC and Remote. */
  paneLinkEnabled: boolean;
  /** Show the floating jump-to-bottom button while scrolled up into scrollback (issue #361). */
  showScrollToBottomButton: boolean;
  /**
   * Mouse wheel scroll multiplier for this desktop terminal (xterm
   * `scrollSensitivity`). Remote devices keep their own multiplier in the
   * served page's device-local storage.
   */
  scrollSensitivity: number;
  /** Wheel multiplier while the fast-scroll modifier (Alt) is held. */
  fastScrollSensitivity: number;
  /**
   * Composer: which terminals share one past-input history bucket — `global`
   * (whole app), `workspace`, or `pane` (ADR-0055).
   */
  composerHistoryScope: ComposerHistoryScope;
  /** Composer: Tab on an empty, focused draft opens a past-input recall popup (issue #504). */
  composerHistoryPopup: boolean;
  /** Composer: suggest matching past inputs as an autocomplete dropdown while typing (issue #505). */
  composerAutocomplete: boolean;
  /** Explicitly persisted Composer entries shared by every workspace and surface (ADR-0226, ADR-0229). */
  composerStarredEntries: ComposerStarredEntry[];
}

/** Pane control bar behavior. */
export interface ControlBarSettings {
  /** Seconds of mouse inactivity before hiding the pane control bar. 0 = never hide. */
  hoverIdleSeconds: number;
  /** Default control bar mode for new panes. */
  defaultMode: ControlBarMode;
}

/** One monitored agent's probe settings. */
export const USAGE_VISIBLE_ROW_KEYS = ["session", "weekAll", "weekModel"] as const;
export type UsageVisibleRow = (typeof USAGE_VISIBLE_ROW_KEYS)[number];

export const DEFAULT_USAGE_VISIBLE_ROWS: UsageVisibleRow[] = [...USAGE_VISIBLE_ROW_KEYS];

export function normalizeUsageVisibleRows(value: unknown): UsageVisibleRow[] {
  if (!Array.isArray(value)) return [...DEFAULT_USAGE_VISIBLE_ROWS];
  const rows = USAGE_VISIBLE_ROW_KEYS.filter((row) => value.includes(row));
  return rows.length > 0 ? rows : [...DEFAULT_USAGE_VISIBLE_ROWS];
}

export const CODEX_USAGE_VISIBLE_ROW_KEYS = ["weekly", "sparkWeekly"] as const;
export type CodexUsageVisibleRow = (typeof CODEX_USAGE_VISIBLE_ROW_KEYS)[number];

export const GROK_USAGE_VISIBLE_ROW_KEYS = ["weekly", "credits", "payg"] as const;
export type GrokUsageVisibleRow = (typeof GROK_USAGE_VISIBLE_ROW_KEYS)[number];

export const DEFAULT_CODEX_USAGE_VISIBLE_ROWS: CodexUsageVisibleRow[] = [
  ...CODEX_USAGE_VISIBLE_ROW_KEYS,
];

export function normalizeCodexUsageVisibleRows(value: unknown): CodexUsageVisibleRow[] {
  if (!Array.isArray(value)) return [...DEFAULT_CODEX_USAGE_VISIBLE_ROWS];
  const rows = CODEX_USAGE_VISIBLE_ROW_KEYS.filter((row) => value.includes(row));
  return rows.length > 0 ? rows : [...DEFAULT_CODEX_USAGE_VISIBLE_ROWS];
}

export const DEFAULT_GROK_USAGE_VISIBLE_ROWS: GrokUsageVisibleRow[] = ["weekly"];

export function normalizeGrokUsageVisibleRows(value: unknown): GrokUsageVisibleRow[] {
  if (!Array.isArray(value)) return [...DEFAULT_GROK_USAGE_VISIBLE_ROWS];
  const rows = GROK_USAGE_VISIBLE_ROW_KEYS.filter((row) => value.includes(row));
  return rows.length > 0 ? rows : [...DEFAULT_GROK_USAGE_VISIBLE_ROWS];
}

export interface UsageAgentSettings {
  /** Terminal profile whose shell can run the agent CLI. Empty = defaultProfile. */
  profile: string;
  /** Seconds between usage queries. The backend clamps this to the provider floor. */
  refreshSeconds: number;
  /** Extra agent config directories offered as monitorable profiles. */
  configDirs: string[];
  /** Usage limit rows shown on every Claude usage surface. At least one is required. */
  visibleRows: UsageVisibleRow[];
  /** Meter colours for this agent, shared by its views and widgets. */
  colors: UsageColorSettings;
}

export interface CodexUsageAgentSettings extends Omit<UsageAgentSettings, "visibleRows"> {
  /** Codex rate-limit windows shown in every Codex UsageView. At least one is required. */
  visibleRows: CodexUsageVisibleRow[];
}

export interface GrokUsageAgentSettings extends Omit<UsageAgentSettings, "visibleRows"> {
  visibleRows: GrokUsageVisibleRow[];
}

/**
 * Usage monitor (UsageView, ADR-0102).
 *
 * Collection is keyed by agent: Claude comes from a headless PTY probe
 * (ADR-0102), Codex from its local app-server account API (ADR-0104). So is
 * presentation: each agent owns its meter colours, because two providers on one
 * status line are told apart by colour alone.
 */
export interface UsageSettings {
  claude: UsageAgentSettings;
  codex: CodexUsageAgentSettings;
  grok: GrokUsageAgentSettings;
}

/** Meter colors for one provider. */
export interface UsageColorSettings {
  used: string;
  pace: string;
  track: string;
}

/** Dock behavior (distinct from the structural docks array). */
export interface DockSettings {
  /** Keep dock state in background when hidden. */
  persistState: boolean;
  /** Allow Alt+Arrow to navigate into/out of dock areas. */
  arrowNav: boolean;
  /**
   * When switching workspaces by keyboard arrow (Ctrl+Alt+Arrow) while a dock
   * is focused, automatically hand focus to a workspace pane. When false, dock
   * focus is preserved across the switch (memo-style). Default: true. See #311.
   */
  arrowFocusPane: boolean;
}

/** Pane stack behavior (ADR-0297). */
export interface PaneStackSettings {
  /**
   * When Alt+Arrow finds no pane and no dock in that direction, step the focused
   * stack instead (Right/Down = next layer, Left/Up = previous). Default: true.
   */
  cycleOnBlockedArrow: boolean;
}

/** Notification behavior. */
export interface NotificationSettings {
  /** When to auto-dismiss notifications as read. */
  dismiss: NotificationDismissMode;
  /** Notice for used Claude/Codex environments missing hooks or MCP (ADR-0330). */
  agentIntegrationMissing: boolean;
}

/**
 * OS power behavior (ADR-0116). Two independent axes, not one mode: the
 * top-bar button owns `keepAwake`, Settings owns `keepAwakeWhenBusy`.
 */
export type PowerSettings = SleepPreventionAxes;

/** Release channels this install can follow (ADR-0190). Order is display order. */
export const UPDATE_CHANNELS = ["stable", "beta"] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

/**
 * Which release channel this install follows (ADR-0190). `beta` receives the
 * test series that lands before a stable release.
 */
export interface UpdateSettings {
  channel: UpdateChannel;
}

/**
 * An unknown channel resolves to stable, matching the backend: a misread value
 * must never move a machine onto the less-verified series.
 */
export function normalizeUpdateSettings(raw: Partial<UpdateSettings> | undefined): UpdateSettings {
  const channel = raw?.channel;
  return {
    channel: UPDATE_CHANNELS.includes(channel as UpdateChannel)
      ? (channel as UpdateChannel)
      : "stable",
  };
}

/** Which elements to display in WorkspaceSelectorView pane rows. */
export interface WorkspaceDisplaySettings {
  minimap: boolean;
  environment: boolean;
  activity: boolean;
  path: boolean;
  result: boolean;
}

/** WorkspaceSelectorView settings (display toggles, sort order, lifecycle). */
export interface WorkspaceSelectorSettings {
  /** Display toggles for pane rows. */
  display: WorkspaceDisplaySettings;
  /** Workspace sort order. */
  sortOrder: WorkspaceSortOrder;
  /** Path ellipsis direction. "start" (default) shows the end of the path, "end" shows the beginning. */
  pathEllipsis: PathEllipsisMode;
  /** Last submitted input layout: per terminal pane or one latest line per workspace. */
  lastInputMode: WorkspaceLastInputMode;
  /**
   * Seconds a pane/workspace must stay hidden before its terminal (PTY)
   * is automatically closed to free memory/CPU. 0 = disabled. See issue #269.
   */
  hiddenAutoCloseSeconds: number;
}

/** Workspace sort order: "manual" = user-defined drag-drop order, "notification" = most recent notification first. */
export type WorkspaceSortOrder = "manual" | "notification";

/** Last submitted input layout in WorkspaceSelectorView (ADR-0194). */
export type WorkspaceLastInputMode = "perPane" | "workspaceLatest";

export type { ExitSettings, IssueReporterSettings, MemoSettings } from "../lib/tauri-api";
export type {
  SyncCwdConfig,
  SyncCwdPair,
  SyncCwdDefaults,
  TerminalLocation,
} from "../lib/sync-cwd-config";

/** Full Windows Terminal-compatible cursor shape union persisted in settings.json.
 * The xterm.js UI only renders a narrower subset via SupportedCursorShape.
 */
export type CursorShape =
  "bar" | "underscore" | "filledBox" | "emptyBox" | "doubleUnderscore" | "vintage";
export type SupportedCursorShape = "bar" | "underscore" | "filledBox";
export type BellStyle = "audible" | "none" | "window" | "taskbar" | "all";
export type CloseOnExit = "automatic" | "graceful" | "always" | "never";
export type AntialiasingMode = "grayscale" | "cleartype" | "aliased";

/** Settings that can be inherited from profile defaults. */
export interface ProfileDefaults {
  colorScheme: string;
  cursorShape: CursorShape;
  cursorBlink: boolean;
  stabilizeInteractiveCursor: boolean;
  padding: PaddingSettings;
  scrollbackLines: number;
  opacity: number;
  bellStyle: BellStyle;
  closeOnExit: CloseOnExit;
  antialiasingMode: AntialiasingMode;
  suppressApplicationTitle: boolean;
  snapOnInput: boolean;
  font: FontSettings;
  restoreCwd: boolean;
  restoreOutput: boolean;
  /** Maximum terminal output cache size in KB (per terminal). Default: 2048 (2MB). */
  maxOutputCacheKB: number;
  syncCwd: SyncCwdConfig;
}

export interface Profile {
  name: string;
  commandLine: string;
  startupCommand: string;
  colorScheme: string;
  startingDirectory: string;
  hidden: boolean;
  cursorShape: CursorShape;
  cursorBlink: boolean;
  stabilizeInteractiveCursor: boolean;
  padding: PaddingSettings;
  scrollbackLines: number;
  opacity: number;
  tabTitle: string;
  bellStyle: BellStyle;
  closeOnExit: CloseOnExit;
  antialiasingMode: AntialiasingMode;
  suppressApplicationTitle: boolean;
  snapOnInput: boolean;
  /** Per-profile font override. When undefined, inherits from profileDefaults. */
  font?: FontSettings;
  /** Whether to restore CWD on restart. When undefined, inherits from profileDefaults. */
  restoreCwd?: boolean;
  /** Whether to restore terminal output on restart. When undefined, inherits from profileDefaults. */
  restoreOutput?: boolean;
  /** CWD sync behavior. When undefined, inherits from profileDefaults. "default" delegates to location-based syncCwdDefaults. */
  syncCwd?: SyncCwdConfig;
}

export interface Keybinding {
  keys: string;
  command: string;
}

/** Keys of Profile that are inheritable from defaults (= ProfileDefaults keys). */
export const INHERITABLE_KEYS: (keyof ProfileDefaults)[] = [
  "colorScheme",
  "cursorShape",
  "cursorBlink",
  "stabilizeInteractiveCursor",
  "padding",
  "scrollbackLines",
  "opacity",
  "bellStyle",
  "closeOnExit",
  "antialiasingMode",
  "suppressApplicationTitle",
  "snapOnInput",
  "font",
  "restoreCwd",
  "restoreOutput",
  "syncCwd",
];

/** App UI theme — separate from terminal color schemes. */
export interface AppTheme {
  id: string;
  name: string;
  bgBase: string;
  bgSurface: string;
  bgOverlay: string;
  border: string;
  textPrimary: string;
  textSecondary: string;
  accent: string;
  green: string;
  red: string;
  yellow: string;
}

export const builtinAppThemes: AppTheme[] = [
  {
    id: "catppuccin-mocha",
    name: "Catppuccin Mocha",
    bgBase: "#1e1e2e",
    bgSurface: "#181825",
    bgOverlay: "#313244",
    border: "#313244",
    textPrimary: "#cdd6f4",
    textSecondary: "#a6adc8",
    accent: "#89b4fa",
    green: "#a6e3a1",
    red: "#f38ba8",
    yellow: "#f9e2af",
  },
  {
    id: "dracula",
    name: "Dracula",
    bgBase: "#282a36",
    bgSurface: "#21222c",
    bgOverlay: "#44475a",
    border: "#44475a",
    textPrimary: "#f8f8f2",
    textSecondary: "#6272a4",
    accent: "#bd93f9",
    green: "#50fa7b",
    red: "#ff5555",
    yellow: "#f1fa8c",
  },
  {
    id: "wsl-dark",
    name: "WSL Dark",
    bgBase: "#0c0c0c",
    bgSurface: "#1a1a1a",
    bgOverlay: "#2d2d2d",
    border: "#333333",
    textPrimary: "#f0f0f0",
    textSecondary: "#888888",
    accent: "#3b78ff",
    green: "#16c60c",
    red: "#e74856",
    yellow: "#f9f1a5",
  },
  {
    id: "github-light",
    name: "GitHub Light",
    bgBase: "#ffffff",
    bgSurface: "#f6f8fa",
    bgOverlay: "#e1e4e8",
    border: "#d0d7de",
    textPrimary: "#24292f",
    textSecondary: "#57606a",
    accent: "#0969da",
    green: "#1a7f37",
    red: "#cf222e",
    yellow: "#9a6700",
  },
];

interface SettingsState {
  /** App UI language. "system" follows the OS/browser locale (ko* → Korean, else English). */
  language: LanguageSetting;
  /**
   * Require two activations for destructive click controls in the workspace
   * selector and the pane control bar (ADR-0333).
   */
  confirmDestructiveActions: boolean;
  defaultProfile: string;
  profileDefaults: ProfileDefaults;
  profiles: Profile[];
  colorSchemes: ColorScheme[];
  keybindings: Keybinding[];
  viewOrder: string[];
  appearance: AppearanceSettings;
  paste: PasteSettings;
  terminal: TerminalSettings;
  controlBar: ControlBarSettings;
  usage: UsageSettings;
  /** Status widget placement for the top bar and the status line (ADR-0105). */
  widgets: WidgetsSettings;
  dock: DockSettings;
  paneStack: PaneStackSettings;
  notifications: NotificationSettings;
  power: PowerSettings;
  update: UpdateSettings;
  workspaceSelector: WorkspaceSelectorSettings;
  claude: ClaudeSettings;
  codex: CodexSettings;
  grok: GrokSettings;
  exit: ExitSettings;
  paneClear: PaneClearSettings;
  memo: MemoSettings;
  issueReporter: IssueReporterSettings;
  fileExplorer: FileExplorerSettings;
  viewer: ViewerSettings;
  github: GithubSettings;
  remote: RemoteSettings;
  syncCwdDefaults: SyncCwdDefaults;

  setLanguage: (language: LanguageSetting) => void;
  setConfirmDestructiveActions: (enabled: boolean) => void;
  setDefaultProfile: (profile: string) => void;
  setViewOrder: (order: string[]) => void;
  setAppearance: (data: Partial<AppearanceSettings>) => void;
  setPaste: (data: Partial<PasteSettings>) => void;
  setTerminal: (data: Partial<TerminalSettings>) => void;
  setControlBar: (data: Partial<ControlBarSettings>) => void;
  setDock: (data: Partial<DockSettings>) => void;
  setPaneStack: (data: Partial<PaneStackSettings>) => void;
  setNotifications: (data: Partial<NotificationSettings>) => void;
  setPower: (data: Partial<PowerSettings>) => void;
  setUpdate: (data: Partial<UpdateSettings>) => void;
  setWorkspaceSelector: (data: Partial<WorkspaceSelectorSettings>) => void;
  setClaude: (data: Partial<ClaudeSettings>) => void;
  setCodex: (data: Partial<CodexSettings>) => void;
  setGrok: (data: Partial<GrokSettings>) => void;
  setExit: (data: Partial<ExitSettings>) => void;
  setPaneClear: (data: Partial<PaneClearSettings>) => void;
  setMemo: (data: Partial<MemoSettings>) => void;
  setIssueReporter: (data: Partial<IssueReporterSettings>) => void;
  /** Patch one monitored agent's usage settings. */
  setUsageAgent: (agent: "claude", data: Partial<UsageAgentSettings>) => void;
  setCodexUsage: (data: Partial<CodexUsageAgentSettings>) => void;
  setGrokUsage: (data: Partial<GrokUsageAgentSettings>) => void;
  /** Patch one agent's meter colours. Each provider owns its own palette. */
  setUsageColors: (agent: "claude" | "codex" | "grok", data: Partial<UsageColorSettings>) => void;
  /**
   * Replace the whole widget placement.
   *
   * Placement edits are array transforms over four slots at once (a move leaves
   * one and joins another), so the store takes the finished value rather than a
   * patch — `lib/widget-placement` owns the transforms.
   */
  setWidgets: (widgets: WidgetsSettings) => void;
  setFileExplorer: (data: Partial<FileExplorerSettings>) => void;
  setViewer: (data: Partial<ViewerSettings>) => void;
  setGithub: (data: Partial<GithubSettings>) => void;
  setRemote: (data: Partial<RemoteSettings>) => void;
  setProfileDefaults: (data: Partial<ProfileDefaults>) => void;
  setSyncCwdDefaults: (data: Partial<SyncCwdDefaults>) => void;
  addProfile: (profile: Profile) => void;
  removeProfile: (index: number) => void;
  updateProfile: (index: number, data: Partial<Profile>) => void;
  setColorSchemes: (schemes: ColorScheme[]) => void;
  addColorScheme: (scheme: ColorScheme) => void;
  removeColorScheme: (index: number) => void;
  updateColorScheme: (index: number, data: Partial<ColorScheme>) => void;
  setKeybindings: (keybindings: Keybinding[]) => void;
  addKeybinding: (keybinding: Keybinding) => void;
  removeKeybinding: (index: number) => void;
  updateKeybinding: (index: number, data: Partial<Keybinding>) => void;
  /**
   * Resolve effective font for a profile: profile.font -> profileDefaults.font -> hardcoded default.
   *
   * `viewOverrides.fontSize`가 주어지면 해석된 base 폰트의 `size`만 덮어쓴다. (face/weight는 체인 유지)
   * View 인스턴스 오버라이드(Ctrl+Wheel 줌 등)를 반영하기 위한 경로.
   */
  resolveFont: (profileName: string, viewOverrides?: { fontSize?: number }) => FontSettings;
  /** Resolve effective { send, receive } for CWD sync based on profile and location. */
  resolveSyncCwdForProfile: (profileName: string, location: TerminalLocation) => SyncCwdPair;
  loadFromSettings: (
    data: Partial<
      Pick<
        SettingsState,
        | "language"
        | "confirmDestructiveActions"
        | "defaultProfile"
        | "profileDefaults"
        | "profiles"
        | "colorSchemes"
        | "keybindings"
        | "viewOrder"
        | "appearance"
        | "paste"
        | "terminal"
        | "controlBar"
        | "usage"
        | "widgets"
        | "dock"
        | "paneStack"
        | "notifications"
        | "power"
        | "update"
        | "workspaceSelector"
        | "claude"
        | "codex"
        | "grok"
        | "exit"
        | "paneClear"
        | "memo"
        | "issueReporter"
        | "fileExplorer"
        | "viewer"
        | "github"
        | "remote"
        | "syncCwdDefaults"
      >
    >,
  ) => void;
}

const defaultPadding: PaddingSettings = { top: 8, right: 8, bottom: 8, left: 8 };

const DEFAULT_MEMO: MemoSettings = {
  paddingTop: 8,
  paddingRight: 8,
  paddingBottom: 8,
  paddingLeft: 8,
  paragraphCopy: { enabled: true, minBlankLines: 2 },
  copyOnSelect: true,
  tripleClickParagraphSelect: true,
  indentSize: 2,
  fontFamily: "",
  fontSize: 13,
  fontWeight: "",
};

const DEFAULT_ISSUE_REPORTER: IssueReporterSettings = {
  shell: "",
  paddingTop: 8,
  paddingRight: 8,
  paddingBottom: 8,
  paddingLeft: 8,
  fontFamily: "",
  fontSize: 13,
  fontWeight: "",
  // Default to the laymux repo so issues land in the right place out of the box.
  repositories: ["kochul2000/laymux"],
};

const DEFAULT_VIEWER: ViewerSettings = {
  paddingTop: 8,
  paddingRight: 8,
  paddingBottom: 8,
  paddingLeft: 8,
  fontFamily: "",
  fontSize: 13,
};

const DEFAULT_FILE_EXPLORER: FileExplorerSettings = {
  shellProfile: "",
  paddingTop: 8,
  paddingRight: 8,
  paddingBottom: 8,
  paddingLeft: 8,
  fontFamily: "",
  fontSize: 13,
  copyOnSelect: false,
  extensionViewers: [],
};

const DEFAULT_GITHUB: GithubSettings = {
  defaultTab: "issues",
  refreshSeconds: 10,
  hideDraftPulls: false,
  fontFamily: "",
  fontSize: GITHUB_FONT_SIZE_DEFAULT,
  numberColor: "yellow",
  showAuthor: true,
  showUpdated: true,
  showDraftBadge: true,
  labelMaxCount: 2,
  labelMaxWidth: GITHUB_LABEL_MAX_WIDTH_DEFAULT,
};

const DEFAULT_REMOTE: RemoteSettings = {
  enabled: false,
  bindAddress: "0.0.0.0",
  allowedOrigins: [],
  allowedIps: ["127.0.0.1/32", "::1/128"],
  tailscaleOnly: false,
  authToken: "",
  heartbeatTimeoutSeconds: 45,
  androidBackgroundLeaseSeconds: 900,
  autoMobileModeMinWidth: 720,
  preferredHost: "",
  customHosts: [],
  cloudEnabled: false,
  relayBaseUrl: "https://app.laymux.com",
  cloudInstanceId: null,
  cloudTunnelUrl: null,
  cloudServerBaseUrl: null,
  cloudAutoReconnect: true,
  cloudAccessMode: "browserAndE2e",
  serveTerminalFont: false,
  widgets: true,
  attachmentMaxMib: 16,
  attachmentAllowAllExtensions: false,
  attachmentExtraExtensions: [],
};

export const DEFAULT_FONT: FontSettings = { face: "Cascadia Mono", size: 14, weight: "normal" };

/** Default app font for non-terminal views (Memo, Issue Reporter, etc.). */
export const DEFAULT_APP_FONT: FontSettings = { face: "Cascadia Mono", size: 13, weight: "normal" };

/** Default UI language. "system" defers to the OS/browser locale on first run. */
export const DEFAULT_LANGUAGE: LanguageSetting = "system";

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  themeId: "catppuccin-mocha",
  font: { ...DEFAULT_APP_FONT },
  uiFontFamily: "",
};

export const DEFAULT_PASTE: PasteSettings = {
  smart: true,
  imageDir: "",
  removeIndent: true,
  removeLineBreak: true,
  linkJoin: true,
  largeWarning: true,
  pathSeparator: "space",
  pathQuote: false,
};

export const DEFAULT_TERMINAL: TerminalSettings = {
  useMainWorktreeCwdOnSplit: true,
  inheritProfileOnSplit: true,
  quickTerminalProfile: "",
  quickTerminalInheritCwd: true,
  checkpointWorker: true,
  outputActivityBurst: {
    windowMs: 2000,
    threshold: 6,
    throttleMs: 1000,
    volumeWindowMs: 2000,
    volumeThresholdBytes: 64 * 1024,
  },
  parserAdmission: {
    focusedShare: TERMINAL_WRITE_DEFAULT_CLASS_SHARE.focused,
    visibleShare: TERMINAL_WRITE_DEFAULT_CLASS_SHARE.foreground,
    hiddenShare: TERMINAL_WRITE_DEFAULT_CLASS_SHARE.background,
  },
  ptyDaemonGraceMinutes: 10,
  advertiseTrueColor: true,
  copyOnSelect: true,
  allowOsc52ClipboardWrite: true,
  pathLinkEnabled: true,
  pathLinkMaxLength: 256,
  pathLinkOsOpenEnabled: true,
  pathLinkOsOpenConfirm: true,
  urlLinkActivation: DEFAULT_LINK_ACTIVATION,
  pathLinkActivation: DEFAULT_LINK_ACTIVATION,
  paneLinkEnabled: true,
  showScrollToBottomButton: true,
  scrollSensitivity: DEFAULT_SCROLL_SENSITIVITY,
  fastScrollSensitivity: DEFAULT_FAST_SCROLL_SENSITIVITY,
  composerHistoryScope: DEFAULT_COMPOSER_HISTORY_SCOPE,
  composerHistoryPopup: true,
  composerAutocomplete: true,
  composerStarredEntries: [],
};

export const DEFAULT_CONTROL_BAR: ControlBarSettings = {
  hoverIdleSeconds: 2,
  defaultMode: "pinned",
};

/**
 * Bounds the backend clamps a usage refresh interval into. Mirrored here only so
 * the settings UI can hint them — the backend remains the authority, because the
 * floor exists to respect a provider rate limit, not a preference.
 */
export const USAGE_REFRESH_MIN_SECONDS = 600;
export const USAGE_REFRESH_MAX_SECONDS = 3600;

/** Mirrors the Rust default; 600 is Anthropic's rate-limit floor, not a preference. */
/**
 * Each agent takes the colour the rest of the app already marks it with, so a
 * Claude bar and a Claude pane read as the same thing. Elapsed stays neutral
 * yellow — distinct from both brand colours, since it sits directly under the
 * consumption bar.
 */
export const DEFAULT_CLAUDE_USAGE_COLORS: UsageColorSettings = {
  used: "#d97757",
  pace: "#f9e2af",
  track: "#585858",
};

export const DEFAULT_CODEX_USAGE_COLORS: UsageColorSettings = {
  used: "#10a37f",
  pace: "#f9e2af",
  track: "#585858",
};

export const DEFAULT_GROK_USAGE_COLORS: UsageColorSettings = {
  used: "#c084fc",
  pace: "#f9e2af",
  track: "#585858",
};

export const DEFAULT_USAGE_AGENT: UsageAgentSettings = {
  profile: "",
  refreshSeconds: 600,
  configDirs: [],
  visibleRows: [...DEFAULT_USAGE_VISIBLE_ROWS],
  colors: { ...DEFAULT_CLAUDE_USAGE_COLORS },
};

export const DEFAULT_CODEX_USAGE_AGENT: CodexUsageAgentSettings = {
  profile: "",
  refreshSeconds: 600,
  configDirs: [],
  visibleRows: [...DEFAULT_CODEX_USAGE_VISIBLE_ROWS],
  colors: { ...DEFAULT_CODEX_USAGE_COLORS },
};

export const DEFAULT_GROK_USAGE_AGENT: GrokUsageAgentSettings = {
  profile: "",
  refreshSeconds: 600,
  configDirs: [],
  visibleRows: [...DEFAULT_GROK_USAGE_VISIBLE_ROWS],
  colors: { ...DEFAULT_GROK_USAGE_COLORS },
};

function normalizeUsageColors(
  value: Partial<UsageColorSettings> | undefined,
  fallback: UsageColorSettings,
): UsageColorSettings {
  return {
    used: normalizeUsageColor(value?.used, fallback.used),
    pace: normalizeUsageColor(value?.pace, fallback.pace),
    track: normalizeUsageColor(value?.track, fallback.track),
  };
}

function normalizeUsageColor(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

export const DEFAULT_USAGE: UsageSettings = {
  claude: { ...DEFAULT_USAGE_AGENT },
  codex: { ...DEFAULT_CODEX_USAGE_AGENT },
  grok: { ...DEFAULT_GROK_USAGE_AGENT },
};

export const DEFAULT_DOCK: DockSettings = {
  persistState: true,
  arrowNav: true,
  arrowFocusPane: true,
};

export const DEFAULT_PANE_STACK: PaneStackSettings = {
  cycleOnBlockedArrow: true,
};

export const DEFAULT_NOTIFICATIONS: NotificationSettings = {
  dismiss: "workspace",
  agentIntegrationMissing: true,
};

export const DEFAULT_POWER: PowerSettings = { ...DEFAULT_SLEEP_PREVENTION_AXES };

export const DEFAULT_UPDATE: UpdateSettings = { channel: "stable" };

/** App-exit behavior defaults (issue #451). Interrupt is opt-in (off). */
export const DEFAULT_EXIT: ExitSettings = {
  confirmBeforeExit: true,
  interruptTerminals: false,
  interruptRounds: 3,
  settleMs: 700,
};

export const DEFAULT_WORKSPACE_DISPLAY: WorkspaceDisplaySettings = {
  minimap: true,
  environment: true,
  activity: true,
  path: true,
  result: true,
};

export const DEFAULT_WORKSPACE_SELECTOR: WorkspaceSelectorSettings = {
  display: { ...DEFAULT_WORKSPACE_DISPLAY },
  sortOrder: "manual",
  pathEllipsis: "start",
  lastInputMode: "perPane",
  hiddenAutoCloseSeconds: 0,
};

/** Fallback profile name when defaultProfile is unset. */
export const FALLBACK_PROFILE = "PowerShell";

export const defaultProfileDefaults: ProfileDefaults = {
  colorScheme: "CampbellClear",
  cursorShape: "bar",
  cursorBlink: true,
  stabilizeInteractiveCursor: true,
  padding: { ...defaultPadding },
  scrollbackLines: 9001,
  opacity: 100,
  bellStyle: "audible",
  closeOnExit: "automatic",
  antialiasingMode: "grayscale",
  suppressApplicationTitle: false,
  snapOnInput: true,
  font: { ...DEFAULT_FONT },
  restoreCwd: true,
  restoreOutput: true,
  maxOutputCacheKB: 256,
  syncCwd: "default",
};

function makeProfile(name: string, commandLine: string, overrides?: Partial<Profile>): Profile {
  const { font: _font, ...rest } = defaultProfileDefaults;
  return {
    name,
    commandLine,
    startupCommand: "",
    ...rest,
    startingDirectory: "",
    hidden: false,
    tabTitle: "",
    ...overrides,
  };
}

/** Create a new profile using the current profile defaults. */
export function makeProfileFromDefaults(
  name: string,
  commandLine: string,
  defaults: ProfileDefaults,
): Profile {
  const { font: _font, ...rest } = defaults;
  return {
    name,
    commandLine,
    startupCommand: "",
    ...rest,
    startingDirectory: "",
    hidden: false,
    tabTitle: "",
  };
}

export function makeDefaultColorScheme(): ColorScheme {
  return {
    name: "",
    foreground: "#CCCCCC",
    background: "#1E1E1E",
    cursorColor: "#FFFFFF",
    selectionBackground: "#264F78",
    black: "#0C0C0C",
    red: "#C50F1F",
    green: "#13A10E",
    yellow: "#C19C00",
    blue: "#0037DA",
    purple: "#881798",
    cyan: "#3A96DD",
    white: "#CCCCCC",
    brightBlack: "#767676",
    brightRed: "#E74856",
    brightGreen: "#16C60C",
    brightYellow: "#F9F1A5",
    brightBlue: "#3B78FF",
    brightPurple: "#B4009E",
    brightCyan: "#61D6D6",
    brightWhite: "#F2F2F2",
  };
}

function cloneInheritedValue<T>(value: T): T {
  if (Array.isArray(value)) return [...value] as T;
  if (value && typeof value === "object") return { ...(value as Record<string, unknown>) } as T;
  return value;
}

function inheritedValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return a === b;

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, index) => inheritedValuesEqual(value, b[index]));
  }

  if (typeof a === "object" && typeof b === "object") {
    const aEntries = Object.entries(a as Record<string, unknown>).sort(([ak], [bk]) =>
      ak.localeCompare(bk),
    );
    const bEntries = Object.entries(b as Record<string, unknown>).sort(([ak], [bk]) =>
      ak.localeCompare(bk),
    );

    if (aEntries.length !== bEntries.length) return false;
    return aEntries.every(
      ([aKey, aValue], index) =>
        aKey === bEntries[index][0] && inheritedValuesEqual(aValue, bEntries[index][1]),
    );
  }

  return false;
}

/** Windows Terminal built-in color schemes (identical format to settings.json). */
export const builtinColorSchemes: ColorScheme[] = [
  {
    name: "CampbellClear",
    background: "#0C0C0C",
    black: "#0C0C0C",
    blue: "#0037DA",
    brightBlack: "#767676",
    brightBlue: "#3B78FF",
    brightCyan: "#61D6D6",
    brightGreen: "#16C60C",
    brightPurple: "#B4009E",
    brightRed: "#E74856",
    brightWhite: "#FFFFFF",
    brightYellow: "#F9F1A5",
    cursorColor: "#FFFFFF",
    cyan: "#3A96DD",
    foreground: "#F0F0F0",
    green: "#13A10E",
    purple: "#881798",
    red: "#C50F1F",
    selectionBackground: "#232042",
    white: "#F0F0F0",
    yellow: "#C19C00",
  },
  {
    name: "Campbell",
    background: "#0C0C0C",
    black: "#0C0C0C",
    blue: "#0037DA",
    brightBlack: "#767676",
    brightBlue: "#3B78FF",
    brightCyan: "#61D6D6",
    brightGreen: "#16C60C",
    brightPurple: "#B4009E",
    brightRed: "#E74856",
    brightWhite: "#F2F2F2",
    brightYellow: "#F9F1A5",
    cursorColor: "#FFFFFF",
    cyan: "#3A96DD",
    foreground: "#CCCCCC",
    green: "#13A10E",
    purple: "#881798",
    red: "#C50F1F",
    selectionBackground: "#264F78",
    white: "#CCCCCC",
    yellow: "#C19C00",
  },
  {
    name: "Campbell Powershell",
    background: "#012456",
    black: "#0C0C0C",
    blue: "#0037DA",
    brightBlack: "#767676",
    brightBlue: "#3B78FF",
    brightCyan: "#61D6D6",
    brightGreen: "#16C60C",
    brightPurple: "#B4009E",
    brightRed: "#E74856",
    brightWhite: "#F2F2F2",
    brightYellow: "#F9F1A5",
    cursorColor: "#FFFFFF",
    cyan: "#3A96DD",
    foreground: "#CCCCCC",
    green: "#13A10E",
    purple: "#881798",
    red: "#C50F1F",
    selectionBackground: "#264F78",
    white: "#CCCCCC",
    yellow: "#C19C00",
  },
  {
    name: "One Half Dark",
    background: "#282C34",
    black: "#282C34",
    blue: "#61AFEF",
    brightBlack: "#5A6374",
    brightBlue: "#61AFEF",
    brightCyan: "#56B6C2",
    brightGreen: "#98C379",
    brightPurple: "#C678DD",
    brightRed: "#E06C75",
    brightWhite: "#DCDFE4",
    brightYellow: "#E5C07B",
    cursorColor: "#FFFFFF",
    cyan: "#56B6C2",
    foreground: "#DCDFE4",
    green: "#98C379",
    purple: "#C678DD",
    red: "#E06C75",
    selectionBackground: "#264F78",
    white: "#DCDFE4",
    yellow: "#E5C07B",
  },
  {
    name: "One Half Light",
    background: "#FAFAFA",
    black: "#383A42",
    blue: "#0184BC",
    brightBlack: "#4F525D",
    brightBlue: "#61AFEF",
    brightCyan: "#56B6C2",
    brightGreen: "#98C379",
    brightPurple: "#C678DD",
    brightRed: "#E06C75",
    brightWhite: "#FFFFFF",
    brightYellow: "#E5C07B",
    cursorColor: "#4F525D",
    cyan: "#0997B3",
    foreground: "#383A42",
    green: "#50A14F",
    purple: "#A626A4",
    red: "#E45649",
    selectionBackground: "#264F78",
    white: "#FAFAFA",
    yellow: "#C18401",
  },
  {
    name: "Solarized Dark",
    background: "#002B36",
    black: "#002B36",
    blue: "#268BD2",
    brightBlack: "#073642",
    brightBlue: "#839496",
    brightCyan: "#93A1A1",
    brightGreen: "#586E75",
    brightPurple: "#6C71C4",
    brightRed: "#CB4B16",
    brightWhite: "#FDF6E3",
    brightYellow: "#657B83",
    cursorColor: "#FFFFFF",
    cyan: "#2AA198",
    foreground: "#839496",
    green: "#859900",
    purple: "#D33682",
    red: "#DC322F",
    selectionBackground: "#264F78",
    white: "#EEE8D5",
    yellow: "#B58900",
  },
  {
    name: "Solarized Light",
    background: "#FDF6E3",
    black: "#002B36",
    blue: "#268BD2",
    brightBlack: "#073642",
    brightBlue: "#839496",
    brightCyan: "#93A1A1",
    brightGreen: "#586E75",
    brightPurple: "#6C71C4",
    brightRed: "#CB4B16",
    brightWhite: "#FDF6E3",
    brightYellow: "#657B83",
    cursorColor: "#002B36",
    cyan: "#2AA198",
    foreground: "#657B83",
    green: "#859900",
    purple: "#D33682",
    red: "#DC322F",
    selectionBackground: "#264F78",
    white: "#EEE8D5",
    yellow: "#B58900",
  },
  {
    name: "Tango Dark",
    background: "#000000",
    black: "#000000",
    blue: "#3465A4",
    brightBlack: "#555753",
    brightBlue: "#729FCF",
    brightCyan: "#34E2E2",
    brightGreen: "#8AE234",
    brightPurple: "#AD7FA8",
    brightRed: "#EF2929",
    brightWhite: "#EEEEEC",
    brightYellow: "#FCE94F",
    cursorColor: "#FFFFFF",
    cyan: "#06989A",
    foreground: "#D3D7CF",
    green: "#4E9A06",
    purple: "#75507B",
    red: "#CC0000",
    selectionBackground: "#264F78",
    white: "#D3D7CF",
    yellow: "#C4A000",
  },
  {
    name: "Tango Light",
    background: "#FFFFFF",
    black: "#000000",
    blue: "#3465A4",
    brightBlack: "#555753",
    brightBlue: "#729FCF",
    brightCyan: "#34E2E2",
    brightGreen: "#8AE234",
    brightPurple: "#AD7FA8",
    brightRed: "#EF2929",
    brightWhite: "#EEEEEC",
    brightYellow: "#FCE94F",
    cursorColor: "#000000",
    cyan: "#06989A",
    foreground: "#000000",
    green: "#4E9A06",
    purple: "#75507B",
    red: "#CC0000",
    selectionBackground: "#264F78",
    white: "#D3D7CF",
    yellow: "#C4A000",
  },
  {
    name: "Vintage",
    background: "#000000",
    black: "#000000",
    blue: "#000080",
    brightBlack: "#808080",
    brightBlue: "#0000FF",
    brightCyan: "#00FFFF",
    brightGreen: "#00FF00",
    brightPurple: "#FF00FF",
    brightRed: "#FF0000",
    brightWhite: "#FFFFFF",
    brightYellow: "#FFFF00",
    cursorColor: "#FFFFFF",
    cyan: "#008080",
    foreground: "#C0C0C0",
    green: "#008000",
    purple: "#800080",
    red: "#800000",
    selectionBackground: "#264F78",
    white: "#C0C0C0",
    yellow: "#808000",
  },
];

export const useSettingsStore = create<SettingsState>()((set, get) => ({
  language: DEFAULT_LANGUAGE,
  confirmDestructiveActions: true,
  defaultProfile: "PowerShell",
  profileDefaults: { ...defaultProfileDefaults },
  profiles: [makeProfile("PowerShell", "powershell.exe -NoLogo"), makeProfile("WSL", "wsl.exe")],
  colorSchemes: [...builtinColorSchemes],
  keybindings: [],
  viewOrder: [],
  appearance: { ...DEFAULT_APPEARANCE, font: { ...DEFAULT_APPEARANCE.font } },
  paste: { ...DEFAULT_PASTE },
  terminal: { ...DEFAULT_TERMINAL },
  controlBar: { ...DEFAULT_CONTROL_BAR },
  usage: {
    claude: {
      ...DEFAULT_USAGE_AGENT,
      configDirs: [],
      visibleRows: [...DEFAULT_USAGE_VISIBLE_ROWS],
    },
    codex: {
      ...DEFAULT_CODEX_USAGE_AGENT,
      configDirs: [],
      visibleRows: [...DEFAULT_CODEX_USAGE_VISIBLE_ROWS],
    },
    grok: {
      ...DEFAULT_GROK_USAGE_AGENT,
      configDirs: [],
      visibleRows: [...DEFAULT_GROK_USAGE_VISIBLE_ROWS],
    },
  },
  widgets: defaultWidgets(),
  dock: { ...DEFAULT_DOCK },
  paneStack: { ...DEFAULT_PANE_STACK },
  notifications: { ...DEFAULT_NOTIFICATIONS },
  power: { ...DEFAULT_POWER },
  update: { ...DEFAULT_UPDATE },
  workspaceSelector: {
    ...DEFAULT_WORKSPACE_SELECTOR,
    display: { ...DEFAULT_WORKSPACE_SELECTOR.display },
  },
  claude: {
    syncCwd: "skip" as ClaudeSyncCwdMode,
    stateDetection: "heuristic" as const,
    command: DEFAULT_CLAUDE_COMMAND,
    restoreSession: true,
    sessionMaxAgeHours: DEFAULT_AGENT_SESSION_MAX_AGE_HOURS,
    statusMessageMode: "bullet-title" as const,
    statusMessageDelimiter: " · ",
    sessionLimitAutoResume: true,
    sessionLimitResumeDelaySeconds: 60,
    sessionLimitResumeMessage: "go on",
  },
  codex: {
    command: DEFAULT_CODEX_COMMAND,
    stateDetection: "heuristic" as const,
    verifySessionOnExit: true,
    restoreSession: true,
    sessionMaxAgeHours: DEFAULT_AGENT_SESSION_MAX_AGE_HOURS,
    transcriptScrollEnabled: true,
    statusMessageMode: "bullet-title" as const,
    statusMessageDelimiter: " · ",
  },
  grok: {
    command: DEFAULT_GROK_COMMAND,
    stateDetection: "heuristic" as const,
    restoreSession: true,
    sessionMaxAgeHours: DEFAULT_AGENT_SESSION_MAX_AGE_HOURS,
    statusMessageMode: "bullet-title" as const,
    statusMessageDelimiter: " · ",
  },
  exit: { ...DEFAULT_EXIT },
  paneClear: { ...DEFAULT_PANE_CLEAR },
  memo: { ...DEFAULT_MEMO },
  issueReporter: { ...DEFAULT_ISSUE_REPORTER },
  fileExplorer: { ...DEFAULT_FILE_EXPLORER },
  viewer: { ...DEFAULT_VIEWER },
  github: { ...DEFAULT_GITHUB },
  remote: { ...DEFAULT_REMOTE },
  syncCwdDefaults: { ...DEFAULT_SYNC_CWD_DEFAULTS },

  setAppearance: (data) =>
    set((state) => ({
      appearance: { ...state.appearance, ...data },
    })),

  setPaste: (data) =>
    set((state) => ({
      paste: { ...state.paste, ...data },
    })),

  setTerminal: (data) =>
    set((state) => ({
      terminal: {
        ...state.terminal,
        ...data,
        composerStarredEntries: normalizeComposerStarredEntries(
          data.composerStarredEntries ?? state.terminal.composerStarredEntries,
        ),
      },
    })),

  setControlBar: (data) =>
    set((state) => ({
      controlBar: { ...state.controlBar, ...data },
    })),

  setDock: (data) =>
    set((state) => ({
      dock: { ...state.dock, ...data },
    })),

  setPaneStack: (data) =>
    set((state) => ({
      paneStack: { ...state.paneStack, ...data },
    })),

  setNotifications: (data) =>
    set((state) => ({
      notifications: { ...state.notifications, ...data },
    })),

  setPower: (data) =>
    set((state) => ({
      power: { ...state.power, ...data },
    })),

  setUpdate: (data) =>
    set((state) => ({
      update: { ...state.update, ...data },
    })),

  setWorkspaceSelector: (data) =>
    set((state) => ({
      workspaceSelector: { ...state.workspaceSelector, ...data },
    })),

  setClaude: (data) =>
    set((state) => ({
      claude: { ...state.claude, ...data },
    })),

  setCodex: (data) =>
    set((state) => ({
      codex: { ...state.codex, ...data },
    })),

  setGrok: (data) =>
    set((state) => ({
      grok: { ...state.grok, ...data },
    })),

  setExit: (data) =>
    set((state) => ({
      exit: { ...state.exit, ...data },
    })),

  setPaneClear: (data) =>
    set((state) => ({
      paneClear: { ...state.paneClear, ...data },
    })),

  setMemo: (data) =>
    set((state) => ({
      memo: { ...state.memo, ...data },
    })),

  setIssueReporter: (data) =>
    set((state) => ({
      issueReporter: { ...state.issueReporter, ...data },
    })),

  setUsageAgent: (agent, data) =>
    set((state) => ({
      usage: {
        ...state.usage,
        [agent]: {
          ...state.usage[agent],
          ...data,
          ...(data.visibleRows === undefined
            ? {}
            : { visibleRows: normalizeUsageVisibleRows(data.visibleRows) }),
        },
      },
    })),

  setCodexUsage: (data) =>
    set((state) => ({
      usage: {
        ...state.usage,
        codex: {
          ...state.usage.codex,
          ...data,
          ...(data.visibleRows === undefined
            ? {}
            : { visibleRows: normalizeCodexUsageVisibleRows(data.visibleRows) }),
        },
      },
    })),

  setGrokUsage: (data) =>
    set((state) => ({
      usage: {
        ...state.usage,
        grok: {
          ...state.usage.grok,
          ...data,
          ...(data.visibleRows === undefined
            ? {}
            : { visibleRows: normalizeGrokUsageVisibleRows(data.visibleRows) }),
        },
      },
    })),

  setUsageColors: (agent, data) =>
    set((state) => ({
      usage: {
        ...state.usage,
        [agent]: { ...state.usage[agent], colors: { ...state.usage[agent].colors, ...data } },
      },
    })),

  setWidgets: (widgets) => set({ widgets }),

  setFileExplorer: (data) =>
    set((state) => ({
      fileExplorer: { ...state.fileExplorer, ...data },
    })),

  setViewer: (data) =>
    set((state) => ({
      viewer: { ...state.viewer, ...data },
    })),

  setGithub: (data) =>
    set((state) => ({
      github: { ...state.github, ...data },
    })),

  setRemote: (data) =>
    set((state) => ({
      remote: { ...state.remote, ...data },
    })),

  setSyncCwdDefaults: (data) =>
    set((state) => ({
      syncCwdDefaults: { ...state.syncCwdDefaults, ...data },
    })),

  setLanguage: (language) => set({ language }),

  setConfirmDestructiveActions: (confirmDestructiveActions) => set({ confirmDestructiveActions }),

  setDefaultProfile: (defaultProfile) => set({ defaultProfile }),

  setViewOrder: (viewOrder) => set({ viewOrder }),

  setProfileDefaults: (data) =>
    set((state) => {
      const prevDefaults = state.profileDefaults;
      const nextDefaults = { ...prevDefaults, ...data };
      const changedKeys = INHERITABLE_KEYS.filter((key) => key in data);

      const profiles = state.profiles.map((profile) => {
        let nextProfile = profile;

        for (const key of changedKeys) {
          const prevValue = prevDefaults[key];
          const profileValue = profile[key as keyof Profile];
          if (!inheritedValuesEqual(profileValue, prevValue)) continue;

          if (nextProfile === profile) nextProfile = { ...profile };
          (nextProfile as unknown as Record<string, unknown>)[key] = cloneInheritedValue(
            nextDefaults[key],
          );
        }

        return nextProfile;
      });

      return {
        profileDefaults: nextDefaults,
        profiles,
      };
    }),

  addProfile: (profile) => set((state) => ({ profiles: [...state.profiles, profile] })),

  removeProfile: (index) =>
    set((state) => ({
      profiles: state.profiles.filter((_, i) => i !== index),
    })),

  updateProfile: (index, data) =>
    set((state) => ({
      profiles: state.profiles.map((p, i) => (i === index ? { ...p, ...data } : p)),
    })),

  setColorSchemes: (schemes) => set({ colorSchemes: schemes }),

  addColorScheme: (scheme) => set((state) => ({ colorSchemes: [...state.colorSchemes, scheme] })),

  removeColorScheme: (index) =>
    set((state) => ({
      colorSchemes: state.colorSchemes.filter((_, i) => i !== index),
    })),

  updateColorScheme: (index, data) =>
    set((state) => ({
      colorSchemes: state.colorSchemes.map((cs, i) =>
        i === index ? ({ ...cs, ...data } as ColorScheme) : cs,
      ),
    })),

  setKeybindings: (keybindings) => set({ keybindings }),

  addKeybinding: (keybinding) =>
    set((state) => ({ keybindings: [...state.keybindings, keybinding] })),

  removeKeybinding: (index) =>
    set((state) => ({
      keybindings: state.keybindings.filter((_, i) => i !== index),
    })),

  updateKeybinding: (index, data) =>
    set((state) => ({
      keybindings: state.keybindings.map((kb, i) => (i === index ? { ...kb, ...data } : kb)),
    })),

  resolveFont: (profileName, viewOverrides) => {
    const state = get();
    const profile = state.profiles.find((p) => p.name === profileName);
    const base = profile?.font ?? state.profileDefaults?.font ?? DEFAULT_FONT;
    if (viewOverrides?.fontSize !== undefined) {
      return { ...base, size: viewOverrides.fontSize };
    }
    return base;
  },

  resolveSyncCwdForProfile: (profileName, location) => {
    const state = get();
    return resolveSyncCwd({
      profileName,
      location,
      profileSyncCwd: state.profiles.find((p) => p.name === profileName)?.syncCwd,
      profileDefaultsSyncCwd: state.profileDefaults.syncCwd,
      syncCwdDefaults: state.syncCwdDefaults,
    });
  },

  loadFromSettings: (data) => {
    // Ensure profiles have all required fields (backwards compat)
    const profiles = data.profiles?.map((p) => ({
      ...makeProfile(p.name, p.commandLine),
      ...p,
      padding: p.padding ?? { ...defaultPadding },
      // Ensure profile font weight defaults to "normal" if present but missing weight
      ...(p.font ? { font: { ...p.font, weight: p.font.weight ?? "normal" } } : {}),
    }));
    // Ensure profileDefaults has all fields (backwards compat)
    const profileDefaults = data.profileDefaults
      ? {
          ...defaultProfileDefaults,
          ...data.profileDefaults,
          font: data.profileDefaults.font
            ? {
                ...DEFAULT_FONT,
                ...data.profileDefaults.font,
                weight: data.profileDefaults.font.weight ?? "normal",
              }
            : defaultProfileDefaults.font,
        }
      : undefined;
    // Merge loaded color schemes with builtins (builtins first, user schemes appended)
    const loadedSchemes = data.colorSchemes?.map((cs) => ({
      ...makeDefaultColorScheme(),
      ...cs,
    }));
    // Ensure builtins are always present; user schemes with same name override builtins
    const mergedSchemes =
      loadedSchemes !== undefined
        ? (() => {
            const userNames = new Set(loadedSchemes.map((s) => s.name));
            const kept = builtinColorSchemes.filter((b) => !userNames.has(b.name));
            return [...kept, ...loadedSchemes];
          })()
        : undefined;
    // Ensure appearance settings have all fields
    const appearance = data.appearance
      ? {
          ...DEFAULT_APPEARANCE,
          ...data.appearance,
          font: data.appearance.font
            ? {
                ...DEFAULT_APP_FONT,
                ...data.appearance.font,
                weight: data.appearance.font.weight ?? "normal",
              }
            : { ...DEFAULT_APPEARANCE.font },
        }
      : undefined;
    const paste = data.paste ? { ...DEFAULT_PASTE, ...data.paste } : undefined;
    // ADR-0224: 손으로 편집한 settings.json 이나 원격 patch 가 허용값 밖의 문자열을
    // 남길 수 있다. 백엔드 검증이 거부하지만, 이미 디스크에 있는 값은 여기까지 온다 —
    // 링크 실행 게이트는 fail closed 가 아니라 현행 동작(즉발)으로 떨어뜨린다.
    const terminal = data.terminal
      ? {
          ...DEFAULT_TERMINAL,
          ...data.terminal,
          urlLinkActivation: normalizeLinkActivation(data.terminal.urlLinkActivation),
          pathLinkActivation: normalizeLinkActivation(data.terminal.pathLinkActivation),
          composerStarredEntries: normalizeComposerStarredEntries(
            data.terminal.composerStarredEntries,
          ),
        }
      : undefined;
    const controlBar = data.controlBar ? { ...DEFAULT_CONTROL_BAR, ...data.controlBar } : undefined;
    const usage = data.usage
      ? {
          claude: {
            ...DEFAULT_USAGE_AGENT,
            ...(data.usage.claude ?? {}),
            // A malformed configDirs must not break the view selector.
            configDirs: Array.isArray(data.usage.claude?.configDirs)
              ? data.usage.claude.configDirs
              : [],
            visibleRows: normalizeUsageVisibleRows(data.usage.claude?.visibleRows),
            colors: normalizeUsageColors(data.usage.claude?.colors, DEFAULT_CLAUDE_USAGE_COLORS),
          },
          codex: {
            ...DEFAULT_CODEX_USAGE_AGENT,
            ...(data.usage.codex ?? {}),
            configDirs: Array.isArray(data.usage.codex?.configDirs)
              ? data.usage.codex.configDirs
              : [],
            visibleRows: normalizeCodexUsageVisibleRows(data.usage.codex?.visibleRows),
            colors: normalizeUsageColors(data.usage.codex?.colors, DEFAULT_CODEX_USAGE_COLORS),
          },
          grok: {
            ...DEFAULT_GROK_USAGE_AGENT,
            ...(data.usage.grok ?? {}),
            configDirs: Array.isArray(data.usage.grok?.configDirs)
              ? data.usage.grok.configDirs
              : [],
            visibleRows: normalizeGrokUsageVisibleRows(data.usage.grok?.visibleRows),
            colors: normalizeUsageColors(data.usage.grok?.colors, DEFAULT_GROK_USAGE_COLORS),
          },
        }
      : undefined;
    // Always normalized, never spread: a hand-edited slot can be any shape, and
    // an unknown widget type has to survive the trip (ADR-0105).
    const widgets = data.widgets ? normalizeWidgets(data.widgets) : undefined;
    const dock = data.dock ? { ...DEFAULT_DOCK, ...data.dock } : undefined;
    const paneStack = data.paneStack ? { ...DEFAULT_PANE_STACK, ...data.paneStack } : undefined;
    const notifications = data.notifications
      ? { ...DEFAULT_NOTIFICATIONS, ...data.notifications }
      : undefined;
    // A hand-edited value must not reach the OS call unvalidated: anything that
    // is not literally `true` stays off rather than acquiring an inhibitor
    // nobody asked for (ADR-0116).
    const power = data.power ? normalizeSleepPreventionAxes(data.power) : undefined;
    // Same fail-safe as the backend: an unknown channel resolves to stable
    // rather than showing an empty control (ADR-0190).
    const update = data.update ? normalizeUpdateSettings(data.update) : undefined;
    // Ensure workspaceSelector settings (incl. nested display) have all fields
    const validSortOrders: WorkspaceSortOrder[] = ["manual", "notification"];
    const validLastInputModes: WorkspaceLastInputMode[] = ["perPane", "workspaceLatest"];
    const workspaceSelector = data.workspaceSelector
      ? {
          ...DEFAULT_WORKSPACE_SELECTOR,
          ...data.workspaceSelector,
          display: { ...DEFAULT_WORKSPACE_DISPLAY, ...(data.workspaceSelector.display ?? {}) },
          sortOrder: validSortOrders.includes(data.workspaceSelector.sortOrder)
            ? data.workspaceSelector.sortOrder
            : DEFAULT_WORKSPACE_SELECTOR.sortOrder,
          lastInputMode: validLastInputModes.includes(data.workspaceSelector.lastInputMode)
            ? data.workspaceSelector.lastInputMode
            : DEFAULT_WORKSPACE_SELECTOR.lastInputMode,
        }
      : undefined;
    // Ensure claude settings have all fields (backwards compat)
    const claude = data.claude
      ? {
          stateDetection: "heuristic" as const,
          syncCwd: "skip" as ClaudeSyncCwdMode,
          command: DEFAULT_CLAUDE_COMMAND,
          restoreSession: true,
          sessionMaxAgeHours: DEFAULT_AGENT_SESSION_MAX_AGE_HOURS,
          statusMessageMode: "bullet-title" as const,
          statusMessageDelimiter: " · ",
          sessionLimitAutoResume: true,
          sessionLimitResumeDelaySeconds: 60,
          sessionLimitResumeMessage: "go on",
          ...(data.claude as Partial<ClaudeSettings>),
        }
      : undefined;
    const codex = data.codex
      ? {
          stateDetection: "heuristic" as const,
          command: DEFAULT_CODEX_COMMAND,
          verifySessionOnExit: true,
          restoreSession: true,
          sessionMaxAgeHours: DEFAULT_AGENT_SESSION_MAX_AGE_HOURS,
          transcriptScrollEnabled: true,
          statusMessageMode: "bullet-title" as const,
          statusMessageDelimiter: " · ",
          ...(data.codex as Partial<CodexSettings>),
        }
      : undefined;
    const grok = data.grok
      ? {
          command: DEFAULT_GROK_COMMAND,
          stateDetection: "heuristic" as const,
          restoreSession: true,
          sessionMaxAgeHours: DEFAULT_AGENT_SESSION_MAX_AGE_HOURS,
          statusMessageMode: "bullet-title" as const,
          statusMessageDelimiter: " · ",
          ...(data.grok as Partial<GrokSettings>),
        }
      : undefined;
    // Ensure exit settings have all fields (backwards compat)
    const exit = data.exit
      ? { ...DEFAULT_EXIT, ...(data.exit as Partial<ExitSettings>) }
      : undefined;
    const paneClear = data.paneClear
      ? { ...DEFAULT_PANE_CLEAR, ...(data.paneClear as Partial<PaneClearSettings>) }
      : undefined;
    // Ensure issueReporter settings have all required fields with defaults
    const issueReporter = data.issueReporter
      ? { ...DEFAULT_ISSUE_REPORTER, ...(data.issueReporter as Partial<IssueReporterSettings>) }
      : undefined;
    // Ensure memo settings have all fields (backwards compat)
    const memo = data.memo
      ? {
          ...DEFAULT_MEMO,
          ...((data.memo as Partial<MemoSettings> & { dblClickParagraphSelect?: boolean }) ?? {}),
          tripleClickParagraphSelect:
            (data.memo as Partial<MemoSettings> & { dblClickParagraphSelect?: boolean })
              .tripleClickParagraphSelect ??
            (data.memo as { dblClickParagraphSelect?: boolean }).dblClickParagraphSelect ??
            DEFAULT_MEMO.tripleClickParagraphSelect,
        }
      : undefined;
    // Ensure fileExplorer settings have all fields (backwards compat)
    const fileExplorer = data.fileExplorer
      ? { ...DEFAULT_FILE_EXPLORER, ...(data.fileExplorer as Partial<FileExplorerSettings>) }
      : undefined;
    // Ensure viewer settings have all fields (backwards compat)
    const viewer = data.viewer
      ? { ...DEFAULT_VIEWER, ...(data.viewer as Partial<ViewerSettings>) }
      : undefined;
    const remote = data.remote
      ? { ...DEFAULT_REMOTE, ...(data.remote as Partial<RemoteSettings>) }
      : undefined;
    // Ensure github settings have all fields (backwards compat)
    const github = data.github
      ? { ...DEFAULT_GITHUB, ...(data.github as Partial<GithubSettings>) }
      : undefined;
    // Ensure syncCwdDefaults settings have all fields (backwards compat)
    const syncCwdDefaults = data.syncCwdDefaults
      ? {
          ...DEFAULT_SYNC_CWD_DEFAULTS,
          ...(data.syncCwdDefaults as Partial<SyncCwdDefaults>),
        }
      : undefined;
    // Validate language; unknown values fall back to the default ("system").
    const validLanguages: LanguageSetting[] = ["system", "ko", "en"];
    const language =
      data.language !== undefined
        ? validLanguages.includes(data.language)
          ? data.language
          : DEFAULT_LANGUAGE
        : undefined;
    // A present but non-boolean value fails safe to confirmation (ADR-0333).
    const confirmDestructiveActions =
      data.confirmDestructiveActions !== undefined
        ? typeof data.confirmDestructiveActions === "boolean"
          ? data.confirmDestructiveActions
          : true
        : undefined;

    const {
      appearance: _rawAppearance,
      paste: _rawPaste,
      terminal: _rawTerminal,
      controlBar: _rawControlBar,
      usage: _rawUsage,
      widgets: _rawWidgets,
      dock: _rawDock,
      paneStack: _rawPaneStack,
      notifications: _rawNotifications,
      power: _rawPower,
      update: _rawUpdate,
      workspaceSelector: _rawWorkspaceSelector,
      paneClear: _rawPaneClear,
      remote: _rawRemote,
      language: _rawLanguage,
      confirmDestructiveActions: _rawConfirmDestructiveActions,
      ...rest
    } = data;
    // Only spread keys that are actually present (not undefined). A caller that
    // passes an explicit `key: undefined` (e.g. settings.json missing a field)
    // must not clobber the store's initialized defaults — the guarded overrides
    // below remain authoritative for processed fields.
    const definedRest = Object.fromEntries(
      Object.entries(rest).filter(([, value]) => value !== undefined),
    );
    set((state) => ({
      ...state,
      ...definedRest,
      ...(language ? { language } : {}),
      ...(confirmDestructiveActions !== undefined ? { confirmDestructiveActions } : {}),
      ...(profiles ? { profiles } : {}),
      ...(profileDefaults ? { profileDefaults } : {}),
      ...(mergedSchemes ? { colorSchemes: mergedSchemes } : {}),
      ...(appearance ? { appearance } : {}),
      ...(paste ? { paste } : {}),
      ...(terminal ? { terminal } : {}),
      ...(controlBar ? { controlBar } : {}),
      ...(usage ? { usage } : {}),
      ...(widgets ? { widgets } : {}),
      ...(dock ? { dock } : {}),
      ...(paneStack ? { paneStack } : {}),
      ...(notifications ? { notifications } : {}),
      ...(power ? { power } : {}),
      ...(update ? { update } : {}),
      ...(workspaceSelector ? { workspaceSelector } : {}),
      ...(claude ? { claude } : {}),
      ...(codex ? { codex } : {}),
      ...(grok ? { grok } : {}),
      ...(exit ? { exit } : {}),
      ...(paneClear ? { paneClear } : {}),
      ...(issueReporter ? { issueReporter } : {}),
      ...(memo ? { memo } : {}),
      ...(fileExplorer ? { fileExplorer } : {}),
      ...(viewer ? { viewer } : {}),
      ...(github ? { github } : {}),
      ...(remote ? { remote } : {}),
      ...(syncCwdDefaults ? { syncCwdDefaults } : {}),
    }));
  },
}));
