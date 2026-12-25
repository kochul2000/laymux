import { saveTerminalOutputCache } from "./tauri-api";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useDockStore } from "@/stores/dock-store";
import type { ProgressReporter } from "./lifecycle-progress";
import type { UpdateObserver } from "./update-activity";
import { getTerminalSerializer, type SerializeFn } from "./terminal-serialize-registry";
import { assertSettingsWriteAllowed, isSettingsWriteBlocked } from "./settings-write-guard";
import { callStage, withStageDeadline } from "./checkpoint-deadline";

/** Default maximum serialized terminal output size to cache (256KB). Overridden by profileDefaults.maxOutputCacheKB. */
const DEFAULT_MAX_CACHE_CHARS = 256 * 1024;

/** Get max cache chars from settings. */
export function getMaxCacheChars(): number {
  const kb = useSettingsStore.getState().profileDefaults.maxOutputCacheKB;
  return kb > 0 ? kb * 1024 : DEFAULT_MAX_CACHE_CHARS;
}

/** Truncate serialized output by dropping oldest lines until it fits within maxChars. */
export function truncateFromEnd(data: string, maxChars: number): string {
  if (data.length <= maxChars) return data;
  const lines = data.split("\n");
  let total = 0;
  let startIdx = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) {
    const lineLen = lines[i].length + (i < lines.length - 1 ? 1 : 0);
    if (total + lineLen > maxChars) break;
    total += lineLen;
    startIdx = i;
  }
  if (startIdx >= lines.length) return "";
  return lines.slice(startIdx).join("\n");
}

export function activeOutputIds(): string[] {
  const wsState = useWorkspaceStore.getState();
  const dockState = useDockStore.getState();
  const activePaneIds: string[] = [];
  // Output caches belong to content: every stacked layer keeps its own (ADR-0297).
  for (const ws of wsState.workspaces) {
    for (const p of ws.panes)
      for (const layer of p.layers) if (layer.id) activePaneIds.push(layer.id);
  }
  for (const d of dockState.docks) {
    for (const p of d.panes) if (p.id) activePaneIds.push(p.id);
  }
  return activePaneIds;
}

// ADR-0403. 키는 마운트마다 새로 만든 함수다. 문자열과 xterm은 보관하지 않는다.
interface SavedOutput {
  id: string;
  revision: number | null;
  limit: number;
}
let saved = new WeakMap<SerializeFn, SavedOutput>();

/**
 * 기록 한 건을 기한 안에서만 기다린다. 큐와 인계가 응답 없는 쓰기에 붙잡히지 않는다.
 * 기한을 넘긴 쓰기는 포기한 뒤에도 디스크에 도착할 수 있다. 응답하기 전에는 같은 기록을
 * 다시 보내지 않아 오래된 내용이 최신 기록을 덮지 못한다 (ADR-0411).
 */
export function saveOutputCache(id: string, data: string): Promise<void> {
  return callStage("outputs", () => saveTerminalOutputCache(id, data), id);
}

// 취소된 다운로드의 마지막 IPC가 인계나 일반 종료의 새 기록을 덮지 못하게 한다.
let pending = Promise.resolve();
function enqueue(write: () => Promise<void>) {
  const writing = pending.then(write);
  pending = writing.catch(() => {});
  return writing;
}

export function withFullOutputSave(
  write: () => Promise<void>,
  activity?: UpdateObserver,
): Promise<void> {
  cancelUpdateOutputCache();
  if (preparingOutputId) activity?.waitingForOutput(preparingOutputId);
  return enqueue(() => {
    saved = new WeakMap();
    return write();
  });
}

function dirty(id: string, limit: number): boolean {
  const serialize = getTerminalSerializer(id);
  if (!serialize) return false;
  const last = saved.get(serialize);
  return (
    !last || last.id !== id || last.limit !== limit || last.revision !== serialize.revision?.()
  );
}

async function saveOutput(
  id: string,
  limit: number,
  onWrite?: (write: Promise<void>) => void,
): Promise<void> {
  const serialize = getTerminalSerializer(id);
  if (!serialize) return;
  // IPC 도중 발생한 출력도 다음 검사에서 잡도록 직렬화 직전에 읽는다.
  const revision = serialize.revision?.();
  const data = truncateFromEnd(serialize(), limit);
  // 처음부터 빈 화면은 복원 대기 중일 수 있다. 사전 저장 뒤 지운 기록은 비운다.
  if (!data && !saved.has(serialize)) return;
  // 실패한 빈 기록도 다시 써야 이전 캐시가 살아나지 않는다.
  saved.set(serialize, { id, revision: null, limit });
  const writing = saveOutputCache(id, data);
  onWrite?.(writing);
  await writing;
  if (revision !== undefined) saved.set(serialize, { id, revision, limit });
}

interface Download {
  timer?: ReturnType<typeof setTimeout>;
}
let download: Download | undefined;
// 큐에서 한 번에 하나만 실행한다. 취소해도 이미 시작한 쓰기는 끝날 때까지 표시한다.
let preparingOutputId: string | undefined;

/** 다운로드 중에만 한 번에 한 레이어를 저장한다. 진행 이벤트는 같은 작업을 공유한다. */
export function startUpdateOutputCache(): void {
  if (download || isSettingsWriteBlocked()) return;
  const current: Download = {};
  download = current;
  const ids = activeOutputIds().values();
  function next() {
    if (download !== current) return;
    const id = ids.next().value;
    if (!id) return;
    current.timer = setTimeout(() => {
      // 실패는 성공으로 표시하지 않는다. 인계 시 최신 상태로 다시 저장한다.
      void enqueue(async () => {
        if (download !== current || isSettingsWriteBlocked()) return;
        const limit = getMaxCacheChars();
        if (dirty(id, limit)) {
          try {
            await saveOutput(id, limit, () => {
              preparingOutputId = id;
            });
          } finally {
            preparingOutputId = undefined;
          }
        }
      }).then(next, next);
    }, 1);
  }
  next();
}

export function cancelUpdateOutputCache(): void {
  if (download) clearTimeout(download.timer);
  download = undefined;
}

/** 실사용 레이어·독만 인계한다. 고아 파일 정리는 다음 시작의 useSessionPersistence가 맡는다. */
export function cacheDaemonUpdateOutputs(
  report: ProgressReporter,
  activity?: UpdateObserver,
  /** 요청이 만료된 뒤 큐에서 차례가 온 인계는 아무것도 쓰지 않는다. */
  isCurrent: () => boolean = () => true,
): Promise<void> {
  cancelUpdateOutputCache();
  if (preparingOutputId) activity?.waitingForOutput(preparingOutputId);
  return enqueue(async () => {
    assertSettingsWriteAllowed();
    if (!isCurrent()) throw new Error("update preparation request expired");
    const limit = getMaxCacheChars();
    const ids = activeOutputIds().filter((id) => dirty(id, limit));
    let completed = 0;
    const writes = ids.map(async (id) => {
      await saveOutput(id, limit, (writing) => activity?.watch(id, writing, ids.length));
      await withStageDeadline(
        "progress",
        report({ stage: "handoff", completed: ++completed, total: ids.length }),
      );
    });
    const results = await Promise.allSettled(writes);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  });
}
