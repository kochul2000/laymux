import type { CodexProbeFailures } from "./codex-status-probe";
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
  failedProbes?: CodexProbeFailures,
) {
  const required = terminalIds?.length ? new Set(terminalIds) : undefined;
  const before = new Map(first.coverage.map((entry) => [entry.terminalId, entry]));
  const after = new Map(second.coverage.map((entry) => [entry.terminalId, entry]));
  const unknown = new Map<string, TerminalAttributionCoverage>();
  const errors: string[] = [];
  if (first.cwdLookupFailed || second.cwdLookupFailed) errors.push("Terminal CWD lookup failed");
  if (first.attributionLookupFailed || second.attributionLookupFailed)
    errors.push("Session attribution lookup failed");

  for (const id of new Set([...before.keys(), ...after.keys(), ...(failedProbes?.keys() ?? [])])) {
    // The probe reports its own diagnostics, including pane labels.
    if (required && !required.has(id)) continue;
    const probe = failedProbes?.get(id);
    const a = before.get(id);
    const b = after.get(id);
    const uncertain = a && unresolved(a) ? a : b && unresolved(b) ? b : undefined;
    if (uncertain && !probe)
      errors.push(`Session attribution is not conclusive for ${id}: ${uncertain.state}`);
    if (
      probe ||
      !a ||
      !b ||
      a.state !== b.state ||
      a.generation !== b.generation ||
      a.provider !== b.provider ||
      a.sessionId !== b.sessionId
    ) {
      if (!uncertain && !probe)
        errors.push(
          `Session attribution changed while establishing a destructive-action barrier [${id}]`,
        );
      // An unknown conversation can still have a known provider. A
      // provider conflict must never become permission to restore any ID.
      const providers = new Set([a?.provider, b?.provider]);
      providers.delete(undefined);
      if (probe?.confirmedCodex) providers.add("codex");
      const conflict =
        providers.size > 1 ||
        [a, b].some((entry) => entry?.state === "activeButUnidentified" && !entry.provider);
      unknown.set(id, {
        terminalId: id,
        generation: b?.generation ?? a?.generation,
        state: conflict ? "activeButUnidentified" : "unknown",
        provider: conflict ? undefined : providers.values().next().value,
      });
    }
  }
  return { unknown, errors };
}
