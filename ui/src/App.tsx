import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { AppLayout } from "@/components/layout/AppLayout";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { useSyncEvents } from "@/hooks/useSyncEvents";
import { useSessionPersistence } from "@/hooks/useSessionPersistence";
import { useAutomationBridge } from "@/hooks/useAutomationBridge";
import { useRemoteFileViewerSignal } from "@/hooks/useRemoteFileViewerSignal";
import { saveBeforeClose, setBlockPersist } from "@/lib/persist-session";
import { applySettingsSnapshot } from "@/lib/settings-snapshot";
import { createCloseHandler, TERMINAL_CLOSE_BUDGET_MS } from "@/lib/window-close-handler";
import { checkpointDetail, createCloseProgress } from "@/lib/close-progress";
import { exitInterruptBudgetMs } from "@/lib/interrupt-terminals-on-exit";
import { beginAppClose, cancelAppClose } from "@/lib/tauri-api";
import { LifecycleModal } from "@/components/layout/LifecycleModal";
import { useLifecycleStore, waitForCloseDecision } from "@/stores/lifecycle-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useWindowGeometry, captureWindowGeometry } from "@/hooks/useWindowGeometry";
import { useAppFocus } from "@/hooks/useAppFocus";
import { useLanguageSync } from "@/hooks/useLanguageSync";
import { useTerminalParserAdmissionSettings } from "@/hooks/useTerminalParserAdmissionSettings";
/**
 * Loaded only when settings.json failed to load cleanly. A static import would
 * put it in the startup payload of every healthy launch; splitting the chunk
 * alone would not, since the entry would still import it eagerly.
 */
const SettingsRecoveryModal = lazy(() =>
  import("@/components/views/SettingsRecoveryModal").then((m) => ({
    default: m.SettingsRecoveryModal,
  })),
);
import { closeTerminalSession } from "@/lib/tauri-api";
import { useTerminalStore } from "@/stores/terminal-store";
import { clearQuickTerminalHandoff } from "@/stores/quick-terminal-store";
import { RemoteControlOverlay } from "@/components/layout/RemoteControlOverlay";
import { LocalMobileModeOverlay } from "@/components/layout/LocalMobileModeOverlay";
import { useAutoRemoteAccessPrompt } from "@/hooks/useAutoRemoteAccessPrompt";
import { useLocalMobileModeStore } from "@/stores/local-mobile-mode-store";
import { useSessionCheckpointLifecycle } from "@/hooks/useSessionCheckpointLifecycle";
import { useTerminalDisplayContext } from "@/hooks/useTerminalDisplayContext";
import { useTerminalClipboardFocus } from "@/hooks/useTerminalClipboardFocus";
import { subscribeAgentHookUpdates } from "@/lib/agent-hook-updates";
import { AgentHookUpdateNotice } from "@/components/layout/AgentHookUpdateNotice";
import { LegacyWslNotice } from "@/components/layout/LegacyWslNotice";
import { McpServerNotice } from "@/components/layout/McpServerNotice";
import { CloseConfirmationModal } from "@/components/layout/CloseConfirmationModal";
import { requestCloseConfirmation } from "@/stores/close-confirmation-store";

export function App() {
  useKeyboardShortcuts();
  useSyncEvents();
  const { loaded, loadStatus } = useSessionPersistence();
  useSessionCheckpointLifecycle(loaded);
  useTerminalDisplayContext(loaded);
  useTerminalClipboardFocus(loaded);
  useAutomationBridge();
  // Next to the bridge that answers Remote status: a reloaded WebView must
  // clear the previous epoch before the session finishes loading (ADR-0291).
  useRemoteFileViewerSignal();
  useWindowGeometry();
  useAppFocus();
  useLanguageSync();
  useTerminalParserAdmissionSettings();
  useAutoRemoteAccessPrompt(loaded);
  const localMobileModeActive = useLocalMobileModeStore((state) => state.active);

  const [recoveryDismissed, setRecoveryDismissed] = useState(false);
  useEffect(() => {
    if (loaded) return subscribeAgentHookUpdates();
  }, [loaded]);

  // Save terminal state before window close (Alt+F4, OS close, etc.)
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    let cancelled = false;
    const closeOpenTerminalSessions = async (progress: ReturnType<typeof createCloseProgress>) => {
      const terminalIds = Array.from(
        new Set(useTerminalStore.getState().instances.map((i) => i.id)),
      );
      let completed = 0;
      const report = (terminalId?: string, outcome?: "ok" | "warning") =>
        progress.report({
          stage: "closing",
          completed,
          total: terminalIds.length,
          detail: { action: "closing", terminalId, outcome },
        });
      if (!terminalIds.length) report();
      await Promise.allSettled(
        terminalIds.map(async (id) => {
          report(id);
          let outcome: "ok" | "warning" = "ok";
          try {
            await closeTerminalSession(id);
          } catch {
            // Terminal shutdown remains best-effort, including an already exited shell.
            outcome = "warning";
          } finally {
            completed++;
            report(id, outcome);
          }
        }),
      );
    };
    import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => {
        if (cancelled) return;
        const appWindow = getCurrentWindow();
        let exitSettings = useSettingsStore.getState().exit;
        let progress: ReturnType<typeof createCloseProgress>;
        let saved = false;
        const handler = createCloseHandler({
          beforeClose: async () => {
            if (!(await requestCloseConfirmation())) return false;
            exitSettings = useSettingsStore.getState().exit;
            try {
              await beginAppClose(exitSettings.interruptTerminals);
            } catch {
              useLifecycleStore.getState().openUpdate();
              return false;
            }
            useLifecycleStore.getState().startClose(exitSettings.interruptTerminals);
            return true;
          },
          onSaveProblem: async (error, pending) => {
            if (error === "timeout") void progress.finish("timeout");
            const proceed = await waitForCloseDecision(error, pending);
            if (!proceed) {
              await progress.finish("cancelled");
              await cancelAppClose();
              useLifecycleStore.setState({
                open: false,
                kind: "update",
                error: null,
                progress: null,
              });
            } else if (!saved) await progress.finish("forced");
            return proceed;
          },
          destroy: () => {
            // 명시적 종료 승인 뒤에만 지운다. 업데이트·종료 취소에서는 인계가 필요하다.
            clearQuickTerminalHandoff();
            return appWindow.destroy();
          },
          close: () => appWindow.close(),
          saveBeforeClose: async () => {
            saved = false;
            progress = createCloseProgress(useLifecycleStore.getState().report);
            try {
              progress.report(checkpointDetail({ action: "geometry" }));
              await captureWindowGeometry();
              await saveBeforeClose(progress.report, exitSettings);
              await closeOpenTerminalSessions(progress);
              saved = true;
              await progress.finish("ok");
            } catch (error) {
              await progress.finish("failed");
              throw error;
            }
          },
          // Widen the base save timeout by the kill-on-exit budget (issue #451)
          // so the confirmed Ctrl+C settle delay is not cut off.
          timeoutMs: () =>
            5000 +
            TERMINAL_CLOSE_BUDGET_MS +
            exitInterruptBudgetMs(exitSettings) +
            (useSettingsStore.getState().codex.verifySessionOnExit ? 30_000 : 0),
        });
        appWindow
          .onCloseRequested(handler)
          .then((unlisten) => {
            if (cancelled) unlisten();
            else cleanupRef.current = unlisten;
          })
          .catch((err) => {
            console.error("[App] Failed to register onCloseRequested handler:", err);
          });
      })
      .catch((err) => {
        console.error("[App] Failed to import @tauri-apps/api/window:", err);
      });
    return () => {
      cancelled = true;
      cleanupRef.current?.();
    };
  }, []);

  if (!loaded) {
    return (
      <div
        className="h-screen flex items-center justify-center"
        data-testid="app-root"
        style={{ background: "var(--bg, #1e1e2e)" }}
      >
        <div
          style={{
            color: "var(--text, #cdd6f4)",
            fontFamily: "system-ui, sans-serif",
            fontSize: 14,
            textAlign: "center",
          }}
        >
          <div style={{ marginBottom: 12, fontSize: 16 }}>Laymux</div>
          <div style={{ opacity: 0.5 }}>Loading session...</div>
        </div>
        <CloseConfirmationModal />
      </div>
    );
  }

  // Show recovery modal when settings had issues
  const recoveryStatus = loadStatus.result?.status;
  const showRecovery =
    !recoveryDismissed &&
    loaded &&
    (recoveryStatus === "parse_error" ||
      recoveryStatus === "repaired" ||
      recoveryStatus === "recovered");

  return (
    <div className="h-screen" data-testid="app-root">
      <AppLayout />
      {showRecovery && loadStatus.result && (
        <Suspense fallback={null}>
          <SettingsRecoveryModal
            loadResult={loadStatus.result}
            onDismiss={(acknowledgedSettings) => {
              // Recovery held settings writes back until the user saw the dropped
              // paths. Rehydrate the exact snapshot acknowledged by the backend
              // before releasing writes, because settings.json may have been
              // edited manually while this modal was open (ADR-0119/0222).
              if (recoveryStatus === "recovered") {
                if (!acknowledgedSettings) return;
                applySettingsSnapshot(acknowledgedSettings, { includeStructural: true });
                setBlockPersist(false);
              }
              setRecoveryDismissed(true);
            }}
            onReset={() => {
              setRecoveryDismissed(true);
              // Reload to apply fresh defaults
              window.location.reload();
            }}
          />
        </Suspense>
      )}
      <LocalMobileModeOverlay />
      <LifecycleModal />
      <CloseConfirmationModal />
      <AgentHookUpdateNotice />
      <LegacyWslNotice />
      <McpServerNotice />
      {!localMobileModeActive && <RemoteControlOverlay />}
    </div>
  );
}
