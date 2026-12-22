import { create } from "zustand";
import { activeLayer } from "@/lib/pane-layers";
import { toTerminalId } from "@/lib/pane-ids";
import { useGridStore } from "./grid-store";
import { useDockStore } from "./dock-store";
import { useSettingsStore } from "./settings-store";
import { useTerminalStore } from "./terminal-store";
import { useWorkspaceStore } from "./workspace-store";

type Launch = { profile: string; cwd?: string };
export type QuickSession = Launch & { id: string; failed?: boolean; resumeQuick?: boolean };

function currentTerminal(): Launch | undefined {
  const { focusedDock, focusedDockPaneId, getDock } = useDockStore.getState();
  const { focusedPaneIndex } = useGridStore.getState();
  const slot =
    focusedPaneIndex === null
      ? undefined
      : useWorkspaceStore.getState().getActiveWorkspace()?.panes[focusedPaneIndex];
  const pane = focusedDock
    ? getDock(focusedDock)?.panes.find((p) => p.id === focusedDockPaneId)
    : slot && activeLayer(slot);
  if (pane?.view.type !== "TerminalView") return;
  const live = useTerminalStore.getState().instances.find((i) => i.id === toTerminalId(pane.id));
  return {
    profile:
      live?.profile ||
      (typeof pane.view.profile === "string" && pane.view.profile) ||
      useSettingsStore.getState().defaultProfile,
    cwd: live?.cwd,
  };
}

export function resolveQuickLaunch(
  settings: ReturnType<typeof useSettingsStore.getState>,
  source?: Launch,
  requested?: string,
): Launch {
  const { profiles, terminal, defaultProfile } = settings;
  const name = requested || terminal.quickTerminalProfile || source?.profile;
  const target =
    profiles.find((p) => p.name === name) ??
    profiles.find((p) => p.name === defaultProfile) ??
    profiles[0];
  const profile = target?.name ?? defaultProfile;
  const origin = profiles.find((p) => p.name === source?.profile);
  // 다른 배포판이나 원격 호스트의 경로를 로컬 셸에 넘기지 않는다.
  const compatible =
    origin &&
    target &&
    (origin.name === profile || (origin.commandLine && origin.commandLine === target.commandLine));
  return compatible && terminal.quickTerminalInheritCwd && source?.cwd
    ? { profile, cwd: source.cwd }
    : { profile };
}

interface QuickState {
  pinned: boolean;
  togglePin: () => void;
  leave: () => void;
  session: QuickSession | null;
  ensureRemote: (source?: Launch) => string;
  visible: boolean;
  focused: boolean;
  show: () => void;
  hide: () => void;
  toggle: () => void;
  select: (profile: string) => void;
  pending: string | null;
  cancel: () => void;
  replace: () => void;
  close: (id: string, reason?: "exit" | "spawnFailed") => void;
}

function newSession(source?: Launch, requested?: string) {
  const launch = resolveQuickLaunch(useSettingsStore.getState(), source, requested);
  return { ...launch, id: "quick-" + crypto.randomUUID() };
}

function start(requested?: string) {
  return {
    session: newSession(currentTerminal(), requested),
    visible: true,
    focused: true,
    pending: null,
  };
}

const pinnedKey = "laymux.quickTerminal.pinned";
const handoffKey = "laymux.quickTerminal.handoff";
const quickId = /^quick-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function clearQuickTerminalHandoff() {
  try {
    localStorage.removeItem(handoffKey);
  } catch {
    // 저장소가 막혀도 창을 닫을 수 있어야 한다.
  }
}

// 데몬이 보유한 기존 자식을 찾을 힌트다. 실패해도 이 정보로 셸을 새로 만들지 않는다.
function readHandoff() {
  try {
    const raw = localStorage.getItem(handoffKey);
    if (raw === null) return;
    const { id, profile, visible } = JSON.parse(raw);
    if (
      typeof id === "string" &&
      quickId.test(id) &&
      typeof profile === "string" &&
      profile.trim() &&
      typeof visible === "boolean"
    ) {
      return { session: { id, profile, resumeQuick: true }, visible };
    }
  } catch {
    // 손상되었거나 읽을 수 없는 힌트는 버린다.
  }
  clearQuickTerminalHandoff();
}

function readPinned() {
  try {
    return localStorage.getItem(pinnedKey) === "true";
  } catch {
    return false;
  }
}

const handoff = readHandoff();
export const useQuickTerminalStore = create<QuickState>((set, get) => ({
  pinned: readPinned(),
  togglePin: () => {
    const pinned = !get().pinned;
    set({ pinned });
    try {
      localStorage.setItem(pinnedKey, String(pinned));
    } catch {
      // 저장소 사용이 제한되면 현재 창에서만 유지한다.
    }
  },
  leave: () => {
    if (get().visible && !get().pinned) get().hide();
  },
  session: handoff?.session ?? null,
  ensureRemote: (source) => {
    const current = get().session;
    if (current && !current.failed) return current.id;
    const session = newSession(source);
    set({ session });
    return session.id;
  },
  visible: handoff?.visible ?? false,
  focused: handoff?.visible ?? false,
  pending: null,
  show: () => set(get().session ? { visible: true, focused: true } : start()),
  hide: () =>
    set(({ session }) => ({
      session: session?.failed ? null : session,
      visible: false,
      focused: false,
      pending: null,
    })),
  toggle: () => (get().visible ? get().hide() : get().show()),
  select: (profile) => {
    const { session } = get();
    if (!session || session.failed) set(start(profile));
    else if (session.profile === profile) set({ visible: true, focused: true, pending: null });
    else set({ visible: true, focused: true, pending: profile });
  },
  cancel: () => set({ pending: null, focused: true }),
  replace: () => {
    const { pending } = get();
    if (pending) set(start(pending));
  },
  close: (id, reason) => {
    const { session, visible } = get();
    if (session?.id !== id) return;
    // PC에서 보던 오류 메시지는 최소화할 때까지 유지한다.
    if (reason === "spawnFailed" && visible && !session.resumeQuick)
      set({ session: { ...session, failed: true } });
    else set({ session: null, visible: false, focused: false, pending: null });
  },
}));

useQuickTerminalStore.subscribe(({ session, visible }, previous) => {
  if (session === previous.session && visible === previous.visible) return;
  if (!session || session.failed) return clearQuickTerminalHandoff();
  const { id, profile } = session;
  try {
    localStorage.setItem(handoffKey, JSON.stringify({ id, profile, visible }));
  } catch {
    // 쓰기 실패 시 이전 프로필의 셸을 가리키는 힌트를 남기지 않는다.
    clearQuickTerminalHandoff();
  }
});
