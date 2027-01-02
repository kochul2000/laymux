import type { CollectedSessionCheckpoint, TerminalAttributionCoverage } from "./settings-snapshot";

/** Only raised after the usable portion has been committed. */
export class PartialCheckpointError extends Error {}

function unresolved(entry: TerminalAttributionCoverage) {
  return entry.state === "unknown" || entry.state === "activeButUnidentified";
}

/** Evaluate the union so a terminal disappearing between reads cannot pass.
 * Keep scoped eviction/update checks independent of other live terminals. */
export function compareCheckpointObservations(
  first: CollectedSessionCheckpoint,
  second: CollectedSessionCheckpoint,
  terminalIds?: readonly string[],
  allowPartialClose = false,
) {
  const required = terminalIds?.length ? new Set(terminalIds) : undefined;
  const before = new Map(first.coverage.map((entry) => [entry.terminalId, entry]));
  const after = new Map(second.coverage.map((entry) => [entry.terminalId, entry]));
  const unknown = new Map<string, TerminalAttributionCoverage>();
  const errors: string[] = [];
  if (first.cwdLookupFailed || second.cwdLookupFailed) errors.push("Terminal CWD lookup failed");
  if (first.attributionLookupFailed || second.attributionLookupFailed)
    errors.push("Session attribution lookup failed");

  for (const id of new Set([...before.keys(), ...after.keys()])) {
    if (required && !required.has(id)) continue;
    const a = before.get(id);
    const b = after.get(id);
    const uncertain = a && unresolved(a) ? a : b && unresolved(b) ? b : undefined;
    if (uncertain)
      errors.push(`Session attribution is not conclusive for ${id}: ${uncertain.state}`);
    if (
      !a ||
      !b ||
      a.state !== b.state ||
      a.generation !== b.generation ||
      a.provider !== b.provider ||
      a.sessionId !== b.sessionId
    ) {
      if (!uncertain)
        errors.push(
          `Session attribution changed while establishing a destructive-action barrier [${id}]`,
        );
      // An unknown conversation can still have a known provider. A
      // provider conflict must never become permission to restore any ID.
      const providers = new Set([a?.provider, b?.provider]);
      providers.delete(undefined);
      const conflict =
        providers.size > 1 ||
        (a?.generation !== undefined &&
          b?.generation !== undefined &&
          a.generation !== b.generation) ||
        (a?.sessionId !== undefined && b?.sessionId !== undefined && a.sessionId !== b.sessionId) ||
        a?.state === "noAgent" ||
        b?.state === "noAgent" ||
        [a, b].some((entry) => entry?.state === "activeButUnidentified" && !entry.provider);
      // 첫 조회가 실패했거나 같은 대화의 기록이 생성된 경우에는 마지막 확정을 사용한다.
      const confirmedSameThread =
        (a?.state === "fresh" || a?.state === "restorePending") &&
        a.generation === b?.generation &&
        a.provider === b?.provider &&
        a.sessionId === b?.sessionId;
      // 반대로 마지막 조회가 실패하면 앞선 ID는 과거 값의 보존을 제한하는 데만 쓴다.
      if (
        allowPartialClose &&
        !conflict &&
        ((a && unresolved(a)) || first.attributionLookupFailed || confirmedSameThread) &&
        b?.state === "identified" &&
        b.provider &&
        b.sessionId
      )
        continue;
      const sessionId = conflict ? undefined : (a?.sessionId ?? b?.sessionId);
      // 빈 대화의 임시 ID를 기록이 있는 대화의 ID와 구분해야 DB가 빈 세션 표시를 유지한다.
      const freshOnly =
        sessionId !== undefined &&
        [a, b].every((entry) => entry?.sessionId === undefined || entry.state === "fresh");
      unknown.set(id, {
        terminalId: id,
        generation: b?.generation ?? a?.generation,
        state: conflict ? "activeButUnidentified" : "unknown",
        provider: conflict ? undefined : providers.values().next().value,
        ...(sessionId !== undefined && { sessionId }),
        ...(freshOnly && { freshOnly }),
      });
    }
  }
  return { unknown, errors };
}
