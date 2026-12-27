import { useSettingsStore } from "@/stores/settings-store";
import { clearPane, type PaneClearResult } from "./pane-clear";

/**
 * Desktop UI entry point for the focused-pane actual clear (ADR-0158).
 *
 * A skipped or failed run is recorded by `clearPane` itself, with the state
 * the decision read (ADR-0414); only a rejected call is reported here.
 */
export async function runPaneClearFromUi(paneId: string): Promise<PaneClearResult | null> {
  try {
    return await clearPane(paneId, useSettingsStore.getState().paneClear);
  } catch (error) {
    console.warn(`[pane clear] ${paneId} failed:`, error);
    return null;
  }
}
