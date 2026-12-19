import type { TerminalInstance } from "@/stores/terminal-store";

// Zustand는 변경마다 배열을 교체한다. 이전 스냅샷과 현재 스냅샷을 함께 읽는 구독도
// 같은 배열의 인덱스를 공유하고, 배열을 더 이상 참조하지 않으면 함께 수거된다.
const indexes = new WeakMap<readonly TerminalInstance[], ReadonlyMap<string, TerminalInstance>>();

export function terminalIndex(
  instances: readonly TerminalInstance[],
): ReadonlyMap<string, TerminalInstance> {
  const cached = indexes.get(instances);
  if (cached) return cached;
  const index = new Map<string, TerminalInstance>();
  for (const instance of instances) index.set(instance.id, instance);
  indexes.set(instances, index);
  return index;
}
