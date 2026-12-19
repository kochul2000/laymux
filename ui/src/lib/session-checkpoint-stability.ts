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
  failedIds?: readonly string[],
) {
  const required = terminalIds?.length ? new Set(terminalIds) : undefined;
  const before = new Map(first.coverage.map((entry) => [entry.terminalId, entry]));
  const after = new Map(second.coverage.map((entry) => [entry.terminalId, entry]));
  const unknown = new Set(failedIds);
  const errors: string[] = [];
  if (first.cwdLookupFailed || second.cwdLookupFailed) errors.push("Terminal CWD lookup failed");
  if (first.attributionLookupFailed || second.attributionLookupFailed)
    errors.push("Session attribution lookup failed");

  for (const id of new Set([...before.keys(), ...after.keys()])) {
    // The probe reports its own diagnostics, including pane labels.
    if (unknown.has(id) || (required && !required.has(id))) continue;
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
      unknown.add(id);
    }
  }
  return { unknown, errors };
}
