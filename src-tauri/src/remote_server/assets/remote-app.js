import { remoteError, initializeRemoteLanguage, setRemoteLanguage, remoteLanguageSetting, remoteAttributeMessage, joinRemoteMessages, t, tr, setRemoteAttribute, setRemoteText, setRemoteHtml } from "../../../../ui/src/remote/remote-i18n.js";
import { createRemoteUpdateDialog } from "../../../../ui/src/remote/remote-update-dialog.js";
import { createRemoteSettingsBridge, remoteSettingsSchema } from "../../../../ui/src/remote/remote-settings-mcp.js";
import { createRemoteMemo } from "../../../../ui/src/remote/remote-memo.js";
import { createRemoteWorktrees } from "../../../../ui/src/remote/remote-worktrees.js";
import { createWorkspaceManager } from "../../../../ui/src/remote/remote-workspace-manager.js";
import { createWorkspaceCloseToasts } from "../../../../ui/src/remote/remote-workspace-close-toasts.js";
import { createPaneCloseKeyConfirmation, createPaneManager, installWorkspaceRenameGesture } from "../../../../ui/src/remote/remote-pane-controls.js";
import {
  DEFAULT_REMOTE_KEYBOARD_SETTINGS, REMOTE_NAV_MODIFIERS, REMOTE_NAV_TARGETS,
  normalizeRemoteNavigationModifiers, readPhysicalKeyboardConnected,
  remoteKeyboardVisibility, resolveRemoteNavigationKey, isRemoteShortcutOverridden,
} from "../../../../ui/src/remote/remote-keyboard.js";
import { installRemoteToolSwipes, resolveToolSwipe, normalizeToolSwipeRightAction } from "../../../../ui/src/remote/remote-tool-swipe.js";
import { createComposerEditor } from "../../../../ui/src/remote/composer-editor.js";
import { createRemoteAgentResumeLinkProvider, installAgentResumeUnderlines } from "../../../../ui/src/remote/remote-agent-resume.ts";
import { createPaneLinkProvider, installPaneLinkUnderlines } from "../../../../ui/src/lib/pane-link-provider.ts";
import { remotePaneLinkDependencies } from "../../../../ui/src/remote/remote-pane-links.ts";
import { isShellOwnedCombo, keybindingMatchesEvent, resolveKeybindingFrom } from "../../../../ui/src/lib/keybinding-core.ts";
import { getPaneInstanceId } from "../../../../ui/src/lib/view-instance-id.ts";
import { readPathLinkSelection, readPathLinkLines, mapPathLinkParts, movePathLinkCapture, pathLinkPartsCurrent, pathLinkForegroundRanges, pathLinkLineSignature, readPathLinkLineAt, PATH_LINK_CONTEXT_ROWS } from "../../../../ui/src/lib/path-link-lines.ts";
import {
  commandStatusIconName,
  fileKindIconName,
  fileKindColor,
  FILE_KIND_ICON_SIZE,
  hydrateRemoteIcons,
  setRemoteIcon,
} from "../../../../ui/src/remote/remote-icons.js";
import {
  createCodexTranscriptWheelHandler,
  isCodexTranscriptPagerVisible,
} from "../../../../ui/src/lib/codex-transcript-wheel.ts";

      (() => {
        initializeRemoteLanguage();
        const languageSelect = document.getElementById("remoteLanguage");
        languageSelect.value = remoteLanguageSetting();
        languageSelect.addEventListener("change", () => {
          const persisted = setRemoteLanguage(languageSelect.value);
          setRemoteText(document.getElementById("remoteLanguageStatus"), persisted
            ? t("Saved on this device.")
            : t("Applied for now; device storage is unavailable."));
        });
        hydrateRemoteIcons(document);
        const $ = (id) => document.getElementById(id);
        const paneCloseKeyConfirmation = createPaneCloseKeyConfirmation(document);
        const tokenInput = $("token");
        const clientNameInput = $("clientName");
        const navToggleButton = $("navToggle");
        const navigationPinButton = $("navigationPin");
        const drawerTitle = $("drawerTitle");
        const drawerBackButton = $("drawerBack");
        const drawerNotificationsButton = $("drawerNotificationsButton");
        const drawerConnectionButton = $("drawerConnectionButton");
        const drawerSettingsButton = $("drawerSettingsButton");
        const drawerWorkspaceView = $("drawerWorkspaceView");
        const drawerHiddenView = $("drawerHiddenView");
        const drawerNotificationsView = $("drawerNotificationsView");
        const drawerCreateView = $("drawerCreateView");
        const drawerConnectionView = $("drawerConnectionView");
        const drawerSettingsView = $("drawerSettingsView");
        const remoteTerminalFontSizeInput = $("remoteTerminalFontSize");
        const remoteComposerFontSizeInput = $("remoteComposerFontSize");
        const remoteMenuFontSizeInput = $("remoteMenuFontSize");
        const remoteNavigationPinnedInput = $("remoteNavigationPinned");
        const remoteNavigationWidthInput = $("remoteNavigationWidth");
        const remoteNavigationPinCutoffInput = $("remoteNavigationPinCutoff");
        const remoteComposerIdleOpacityInput = $("remoteComposerIdleOpacity");
        const remoteComposerFocusedOpacityInput = $("remoteComposerFocusedOpacity");
        const remoteComposerActiveOpacityInput = $("remoteComposerActiveOpacity");
        const remoteSnapshotMaxKibInput = $("remoteSnapshotMaxKib");
        const remoteScrollSensitivityInput = $("remoteScrollSensitivity");
        const remoteFastScrollSensitivityInput = $("remoteFastScrollSensitivity");
        const remoteTouchScrollSensitivityInput = $("remoteTouchScrollSensitivity");
        const remoteTwoFingerScrollSensitivityInput = $(
          "remoteTwoFingerScrollSensitivity",
        );
        const remoteSelectionHandleSizeInput = $("remoteSelectionHandleSize");
        const remoteDisplaySettingsStatus = $("remoteDisplaySettingsStatus");
        const pcUpdateStatusElement = $("pcUpdateStatus");
        const checkPcUpdateButton = $("checkPcUpdate");
        const desktopModeHeaderButton = $("desktopModeHeader");
        const desktopModeDrawerButton = $("desktopModeDrawer");
        const navScrim = $("navScrim");
        const navigationPanel = $("navigationPanel");
        const connectButton = $("connect");
        const exitButton = $("exit");
        const refreshButton = $("refresh");
        const connectionPanel = document.querySelector(".connection-panel");
        const connectionHint = document.querySelector(".connection-hint");
        const statusEl = $("status");
        const statusSpinnerEl = $("statusSpinner");
        const statusTextEl = $("statusText");
        const terminalHost = $("terminal");
        const terminalSizer = $("terminalSizer");
        const scrollToBottomButton = $("scrollToBottom");
        const terminalShell = document.querySelector(".terminal-shell");
        const terminalMetaEl = $("terminalMeta");
        const terminalComposer = $("terminalComposer");
        const composerInput = $("composerInput");
        const composerEditor = createComposerEditor(composerInput);
        const composerHistoryList = $("composerHistoryList");
        const composerAutocompleteList = $("composerAutocompleteList");
        const composerStarEditorScrim = $("composerStarEditorScrim");
        const composerStarEditorLabel = $("composerStarEditorLabel");
        const composerStarEditorValue = $("composerStarEditorValue");
        const composerStarEditorSend = $("composerStarEditorSend");
        const composerStarEditorError = $("composerStarEditorError");
        const composerStarEditorSave = $("composerStarEditorSave");
        const composerStarEditorCancel = $("composerStarEditorCancel");
        const composerStarEditorClose = $("composerStarEditorClose");
        let composerStarEditorPreviousValue = null;
        const workspaceSection = $("workspaceSection");
        const hiddenWorkspaceSection = $("hiddenWorkspaceSection");
        const newWorkspaceButton = $("newWorkspace");
        const newWorkspacePanel = $("newWorkspacePanel");
        const hiddenWorkspaceToggle = $("hiddenWorkspaceToggle");
        const hiddenWorkspaceShelf = $("hiddenWorkspaceShelf");
        const workspaceListEl = $("workspaceList");
        const dockSection = $("dockSection");
        const dockToggleButton = $("dockToggle");
        const dockBadge = $("dockBadge");
        const dockPanel = $("dockPanel");
        const dockListEl = $("dockList");
        const notificationSection = $("notificationSection");
        const notificationListEl = $("notificationList");
        const markAllNotificationsReadButton = $("markAllNotificationsRead");
        const clearNotificationsButton = $("clearNotifications");
        const installSection = $("installSection");
        const installButton = $("installApp");
        const installHint = $("installHint");
        const fileViewerSection = $("fileViewerSection");
        const fileViewerStatusElement = $("fileViewerStatus");
        const fileViewerPathInput = $("fileViewerPath");
        const openFileViewerButton = $("openFileViewer");
        const fileViewerOverlayElement = $("fileViewerOverlay");
        const fileViewerTitleElement = $("fileViewerTitle");
        const fileViewerCopyPathButton = $("fileViewerCopyPath");
        const fileViewerZoomElement = $("fileViewerZoom");
        const fileViewerZoomLevelElement = $("fileViewerZoomLevel");
        const fileViewerZoomOutButton = $("fileViewerZoomOut");
        const fileViewerZoomInButton = $("fileViewerZoomIn");
        const fileViewerZoomResetButton = $("fileViewerZoomReset");
        const fileViewerCloseButton = $("fileViewerClose");
        const fileViewerDownloadButton = $("fileViewerDownload");
        const fileViewerDownloadLabel = $("fileViewerDownloadLabel");
        const fileViewerOpenButton = $("fileViewerOpen");
        const fileViewerBodyElement = $("fileViewerBody");
        const fileViewerMessageElement = $("fileViewerMessage");
        const fileViewerTextElement = $("fileViewerText");
        const fileViewerImageElement = $("fileViewerImage");
        const fileViewerPreviewElement = $("fileViewerPreview");
        const fileViewerBinaryElement = $("fileViewerBinary");
        const fileViewerDirectoryElement = $("fileViewerDirectory");
        const fileViewerBackButton = $("fileViewerBack");
        const fileExplorerHeaderButton = $("fileExplorerHeader");
        const githubHeaderButton = $("githubHeader");
        const githubOverlayElement = $("githubOverlay");
        const githubIssuesTabButton = $("githubIssuesTab");
        const githubPullsTabButton = $("githubPullsTab");
        const githubIssuesCountElement = $("githubIssuesCount");
        const githubPullsCountElement = $("githubPullsCount");
        const githubRepoElement = $("githubRepo");
        const githubRefreshButton = $("githubRefresh");
        const githubCloseButton = $("githubClose");
        const githubStatusElement = $("githubStatus");
        const githubListElement = $("githubList");
        const focusTerminalButton = $("focusTerminal");
        const attachmentButton = $("attachFile");
        const attachmentInput = $("attachmentInput");
        const sharedFilesScrim = $("sharedFilesScrim");
        const sharedFilesAttach = $("sharedFilesAttach");
        const composerSendButton = $("composerSend");
        const mainActionRow = $("mainActionRow");
        const inputLayoutEditor = $("inputLayoutEditor");
        const coarsePointer =
          typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
        const inputModeToggleButton = $("inputModeToggle");
        const inputModeIcon = $("inputModeIcon");
        const copyPaneIdButton = $("copyPaneId");
        const keyboardShortcutListEl = $("keyboardShortcutList");
        const spatialExclusionButton = $("spatialExclusion");
        const keyBar = $("keyBar");
        const keyBarToggleButton = $("keyBarToggle");
        const keyRowEl = $("keyRow");
        const keyFlickHint = $("keyFlickHint");
        // ADR-0186 moves the former key-bar popover into the persistent drawer
        // Settings recovery path. Keep the renderer's neutral body name while
        // the presentation is no longer a popover.
        const keyPopoverBody = inputLayoutEditor;
        const composerSettingsBody = $("composerSettingsEditor");
        const settingsTabsEl = $("settingsTabs");
        const settingsAppTabButton = $("settingsTabApp");
        const tokenKey = "laymux.remote.token";
        const keyBarKey = "laymux.remote.keybar";
        const inputModeKey = "laymux.remote.inputMode";
        const remoteDisplaySettingsKey = "laymux.remote.displaySettings";
        const settingsPanelKey = "laymux.remote.settingsPanel";
        // Composer recall feature toggles (issues #504 / #505). Only the on/off
        // boolean is surface-local in localStorage — the past-input text itself
        // is kept in a runtime Map and never persisted (see composerHistory*).
        // ADR-0182 is the narrow exception: selected text files and long pastes
        // become bounded host-cache files only when the user attaches/pastes them.
        const composerHistoryPopupKey = "laymux.remote.composerHistoryPopup";
        const composerAutocompleteKey = "laymux.remote.composerAutocomplete";
        // A visual-only Remote preference: Composer replaces the supported
        // coding agents' terminal-native input footer. Hide that now-unused
        // footer by keeping its configured line count below the viewport.
        const composerHideAgentInputKey = "laymux.remote.composerHideAgentInput";
        const composerHiddenAgentInputLinesKey = "laymux.remote.composerHiddenAgentInputLines";
        // Which terminals share one recall bucket (ADR-0055). Only the scope
        // choice is stored here; the recalled text stays in memory.
        const composerHistoryScopeStorageKey = "laymux.remote.composerHistoryScope";
        // The device half of the widget strip gate (ADR-0132). The host's
        // `settings.remote.widgets` still decides whether values are sent at
        // all; this only says whether *this* browser spends a chrome row on
        // them. Defaults on, so only an explicit "0" hides the strip.
        const widgetStripKey = "laymux.remote.widgetStrip";
        const edgeSwipeDrawersKey = "laymux.remote.edgeSwipeDrawers";
        const swipeCloseDrawersKey = "laymux.remote.swipeCloseDrawers";
        const rightSwipeViewKey = "laymux.remote.rightSwipeView";
        const toolSwipeRightActionKey = "laymux.remote.toolSwipeRightAction";
        const toolControlsBottomKey = "laymux.remote.toolControlsBottom";
        const hideFloatingWithKeyboardKey = "laymux.remote.hideFloatingWithKeyboard";
        const useRemoteNavigationKeysKey = "laymux.remote.useRemoteNavigationKeys";
        const remoteNavigationModifiersKey = "laymux.remote.remoteNavigationModifiers";
        const keyboardSettingKeys = {
          hideFloatingWithKeyboard: hideFloatingWithKeyboardKey,
          useRemoteNavigationKeys: useRemoteNavigationKeysKey,
          remoteNavigationModifiers: remoteNavigationModifiersKey,
        };
        const spatialExcludedPaneIdsKey = "laymux.remote.spatialExcludedPaneIds";
        const spatialExcludedWorkspaceIdsKey = "laymux.remote.spatialExcludedWorkspaceIds";
        // Secret resume capability issued by a successful claim. It lives in
        // memory while the document is alive and touches sessionStorage only
        // across the unload/load boundary (stash on pagehide, consume on
        // load). A duplicated tab (window.open, Duplicate Tab) clones the
        // storage of a LIVE original — which is empty — so no clone can
        // present the capability and hijack the controller lease.
        const resumeTokenKey = "laymux.remote.resumeToken";
        // sessionStorage, not localStorage: the intent to hold control belongs to
        // *this tab*. It still survives the reload/discard a long mobile background
        // causes (the trip issue #561 is about), but a second tab does not inherit it
        // — a stale tab that kept re-claiming turned a fresh "Connect" from the
        // dashboard into a 409 lease conflict.
        const autoConnectKey = "laymux.remote.autoConnect";
        const DEFAULT_HEARTBEAT_TIMEOUT_SECONDS = 45;
        const HEARTBEAT_INTERVAL_MIN_MS = 1000;
        const HEARTBEAT_INTERVAL_MAX_MS = 5000;
        const HEARTBEAT_REQUEST_TIMEOUT_MAX_MS = 4000;
        const AUTO_CONNECT_RETRY_BASE_MS = 1000;
        const AUTO_CONNECT_RETRY_MAX_MS = 15000;
        const HEARTBEAT_RETRY_DELAY_MS = 1000;
        const TRANSIENT_CONNECTION_NOTICE_DELAY_MS = 2000;
        // The viewer keeps its own zoom: transient display state, never a
        // setting — there is no "default zoom" for looking at one file.
        const FILE_VIEWER_ZOOM_STEP = 0.25;
        const FILE_VIEWER_ZOOM_MIN = 0.25;
        const FILE_VIEWER_ZOOM_MAX = 5;
        const FILE_VIEWER_TEXT_BASE_PX = 13;
        // How long the Files button's unread dot blinks for a new PC viewer
        // open before it settles to a steady dot (ADR-0291).
        const HOST_VIEWER_BLINK_MS = 8000;
        const REMOTE_FONT_SIZE_MIN = 6;
        const REMOTE_FONT_SIZE_MAX = 72;
        const REMOTE_COMPOSER_OPACITY_MIN = 20;
        const REMOTE_COMPOSER_OPACITY_MAX = 100;
        const REMOTE_SNAPSHOT_MAX_KIB_MIN = 1;
        const REMOTE_SNAPSHOT_MAX_KIB_MAX = 1024;
        const REMOTE_NAVIGATION_WIDTH_MIN = 200;
        const REMOTE_NAVIGATION_WIDTH_MAX = 720;
        const REMOTE_NAVIGATION_PIN_CUTOFF_MIN = 320;
        const REMOTE_NAVIGATION_PIN_CUTOFF_MAX = 2560;
        const REMOTE_SELECTION_HANDLE_SIZE_MIN = 14;
        const REMOTE_SELECTION_HANDLE_SIZE_MAX = 32;
        const SCROLL_SENSITIVITY_MIN = 0.1;
        const SCROLL_SENSITIVITY_MAX = 20;
        const COMMAND_STATUS_LABELS = Object.freeze({
          Hourglass: t("Active"),
          Check: t("Command succeeded"),
          X: t("Command failed"),
          Ban: t("Interrupted"),
          Circle: t("Task ended · result unobserved"),
          Minus: t("Idle"),
          Dot: t("Task unconfirmed"),
          CircleAlert: t("Response or approval needed"),
        });
        const DEFAULT_REMOTE_DISPLAY_SETTINGS = Object.freeze({
          terminalFontSize: 14,
          composerFontSize: 16,
          menuFontSize: 13,
          mainButtonScale: 100,
          keysButtonScale: 100,
          navigationPinned: false,
          navigationWidth: 300,
          navigationPinCutoff: 720,
          composerIdleOpacity: 50,
          composerFocusedOpacity: 70,
          composerActiveOpacity: 100,
          snapshotMaxKib: 8,
          scrollSensitivity: 1,
          fastScrollSensitivity: 5,
          touchScrollSensitivity: 1,
          twoFingerScrollSensitivity: 5,
          selectionHandleSize: 22,
        });
        const DEFAULT_REMOTE_ATTACHMENT_MAX_BYTES = 1024 * 1024;
        // Host attachment policy (ADR-0227) rides on every claim answer; the
        // defaults only cover hosts that predate the field.
        let remoteAttachmentMaxBytes = DEFAULT_REMOTE_ATTACHMENT_MAX_BYTES;
        // The host setting and, when this session rides the Cloud relay, the
        // relay payload bound that actually binds this path.
        let remoteAttachmentHostMaxBytes = DEFAULT_REMOTE_ATTACHMENT_MAX_BYTES;
        let remoteAttachmentRelayMaxBytes = null;
        const REMOTE_ATTACHMENT_DEFAULT_ACCEPT = attachmentInput.getAttribute("accept") || "";
        function attachmentMibLabel(bytes) {
          return tr`${Math.round(bytes / (1024 * 1024))} MiB`;
        }
        function remoteAttachmentLimitLabel() {
          return attachmentMibLabel(remoteAttachmentMaxBytes);
        }
        /** Why an attachment of this size is refused, naming the relay when it binds. */
        function remoteAttachmentTooLargeMessage(subject) {
          if (
            remoteAttachmentRelayMaxBytes !== null &&
            remoteAttachmentRelayMaxBytes < remoteAttachmentHostMaxBytes
          ) {
            return tr`${subject} exceeds the Cloud relay payload limit of ${attachmentMibLabel(remoteAttachmentRelayMaxBytes)}. Connect through Tailscale (direct Remote) to attach up to ${attachmentMibLabel(remoteAttachmentHostMaxBytes)}.`;
          }
          return tr`${subject} exceeds the ${remoteAttachmentLimitLabel()} attachment limit.`;
        }
        function applyRemoteAttachmentPolicy(policy) {
          if (!policy || typeof policy !== "object") return;
          const maxBytes = Number(policy.maxBytes);
          if (Number.isFinite(maxBytes) && maxBytes > 0) remoteAttachmentMaxBytes = maxBytes;
          const hostMaxBytes = Number(policy.hostMaxBytes);
          remoteAttachmentHostMaxBytes =
            Number.isFinite(hostMaxBytes) && hostMaxBytes > 0 ? hostMaxBytes : remoteAttachmentMaxBytes;
          const relayMaxBytes = Number(policy.relayMaxBytes);
          remoteAttachmentRelayMaxBytes =
            Number.isFinite(relayMaxBytes) && relayMaxBytes > 0 ? relayMaxBytes : null;
          if (policy.allowAllExtensions) {
            attachmentInput.removeAttribute("accept");
            return;
          }
          const extra = Array.isArray(policy.extraExtensions)
            ? policy.extraExtensions
                .filter((extension) => /^[a-z0-9]{1,16}$/.test(String(extension)))
                .map((extension) => `.${extension}`)
            : [];
          attachmentInput.setAttribute("accept", [REMOTE_ATTACHMENT_DEFAULT_ACCEPT, ...extra].filter(Boolean).join(","));
        }
        const REMOTE_LONG_TEXT_ATTACHMENT_THRESHOLD_BYTES = 5 * 1024;
        const attachmentTextEncoder = new TextEncoder();
        let leaseId = null;
        const workspaceCloseToasts = createWorkspaceCloseToasts({
          getLease: () => leaseId,
          restore: async (id, selectedLeaseId) => {
            await remoteFetch(`/remote/v1/workspaces/${encodeURIComponent(id)}/restore-close`, {
              method: "POST", body: JSON.stringify({ leaseId: selectedLeaseId }),
            });
            if (leaseId !== selectedLeaseId) return;
            await loadNavigation(activeTerminalId, { openOutput: false });
          },
          onError: (error) => setStatus(error.message || String(error), true),
        });
        const workspaceManager = createWorkspaceManager({
          getLease: () => leaseId,
          rename: async (id, name, selectedLeaseId) => {
            await remoteFetch(`/remote/v1/workspaces/${encodeURIComponent(id)}`, {
              method: "PUT",
              body: JSON.stringify({ name, leaseId: selectedLeaseId }),
            });
            if (leaseId !== selectedLeaseId) return;
            await loadNavigation(activeTerminalId, { openOutput: false });
            setStatus(t("Workspace renamed."));
          },
          hide: (id) => setWorkspaceVisibility(id, true),
          remove: async (id, selectedLeaseId) => {
            const closingCurrent = navigationState?.activeWorkspace?.id === id;
            const result = await remoteFetch(`/remote/v1/workspaces/${encodeURIComponent(id)}/close`, {
              method: "POST", body: JSON.stringify({ leaseId: selectedLeaseId }),
            });
            if (leaseId !== selectedLeaseId) return;
            workspaceCloseToasts.sync(result.pendingWorkspaceCloses, result.workspaceCloseServerTime);
            await loadNavigation(activeTerminalId, { openOutput: closingCurrent });
          },
          saveTemplate: async (workspaceId, name, selectedLeaseId) => {
            await remoteFetch("/remote/v1/layouts", {
              method: "POST",
              body: JSON.stringify({ workspaceId, name, leaseId: selectedLeaseId }),
            });
            if (leaseId !== selectedLeaseId) return;
            // The POST has committed a new template. A failed list refresh
            // must not offer another Save that would create a second copy.
            try {
              await loadWorkspaceLayouts();
            } catch (error) {
              if (leaseId === selectedLeaseId) {
                setStatus(tr`Workspace template saved. Reopen the template list to refresh it: ${error.message || String(error)}`, true);
              }
              return;
            }
            if (leaseId !== selectedLeaseId) return;
            setStatus(t("Workspace template saved."));
          },
        });
        const paneManager = createPaneManager({
          getLease: () => leaseId,
          hide: (id, hidden, selectedLeaseId) => setPaneVisibility(id, hidden, selectedLeaseId),
          close: closeRemotePane,
        });
        async function closeRemotePane(id, selectedLeaseId) {
          const selectedTerminal = remotePaneTargets().find((pane) => pane.id === id)?.terminalId;
          await remoteFetch(`/remote/v1/panes/${encodeURIComponent(id)}/close`, {
            method: "POST", body: JSON.stringify({ leaseId: selectedLeaseId }),
          });
          if (leaseId !== selectedLeaseId) return;
          await loadNavigation(activeTerminalId, { openOutput: selectedTerminal === activeTerminalId });
        }
        function remotePaneTargets() {
          if (!navigationState) return [];
          const targets = (navigationState.workspaces || []).flatMap((workspace) => {
            const panes = workspace.panes || [];
            const slots = new Set(panes.map((pane) => pane.slotId || pane.id));
            return panes.map((pane) => ({
              ...pane, label: tr`${workspace.name} · Pane ${pane.paneNumber || ""}`,
              hidden: Boolean(pane.hidden), canHide: true,
              canClose: slots.size > 1 || Number(pane.layerCount) > 1,
            }));
          });
          for (const dock of navigationState.docks || []) {
            for (const pane of dock.panes || []) targets.push({
              ...pane, label: `${dock.position} \u00b7 ${pane.profile || pane.viewType}`,
              canHide: false, canClose: dock.panes.length > 1,
            });
          }
          return targets;
        }
        const headerIconFields = {
          headerFiles: t("Files"), headerGithub: t("GitHub"), headerWorktrees: t("Worktrees"), headerMemo: t("Memo"),
          headerSpatialExclusion: t("Pane navigation shortcut"), headerDesktopMode: t("PC mode"),
        };
        const headerIconKeys = Object.fromEntries(Object.keys(headerIconFields).map(key => [key, `laymux.remote.${key}`]));
        let headerIcons = Object.fromEntries(Object.entries(headerIconKeys).map(([key, storageKey]) => [key, loadLocalToggle(storageKey)]));
        const memoView = createRemoteMemo({
          api: remoteFetch, getLease: () => leaseId, getNavigation: () => navigationState,
          copy: writeClipboardText,
          beforeOpen: () => { closeFileViewer(); closeRemoteGithubView(); worktreeView.close(); setNavigationOpen(false); },
          afterClose: () => focusCurrentInputSurface(),
        });
        const worktreeView = createRemoteWorktrees({
          api: remoteFetch,
          getContext: () => ({ leaseId, terminalId: activeTerminalId, cwd: terminalInfoById.get(activeTerminalId)?.cwd,
            usageRevision: [...terminalInfoById.keys()].sort().join("\0") }),
          copy: writeClipboardText,
          canOpenFile: () => Boolean(leaseId && fileViewerToken),
          openFile: (path) => openFileViewerOverlay(path, undefined, true),
          focusUsage: (usage) => selectTerminal(usage.terminalId, { refreshNavigation: true, focusDockHost: true }),
          beforeOpen: () => { closeFileViewer(); closeRemoteGithubView(); if (memoView.isOpen()) memoView.close(); setNavigationOpen(false); },
          afterClose: () => focusCurrentInputSurface(),
          onStateChange: () => syncNavigationViewPolling(),
        });
        let remoteDisplaySettings = loadDeviceDisplaySettings();
        let resumeToken = null;
        let fileViewerToken = null;
        let claimAttemptRevision = 0;
        let exitAttemptRevision = null;
        let autoConnectTimer = null;
        let autoConnectAttempt = 0;
        let claimInFlight = false;
        let heartbeatTimer = null;
        let heartbeatAbortController = null;
        let heartbeatInFlight = false;
        let heartbeatRetryTimer = null;
        let heartbeatTimeoutMs = DEFAULT_HEARTBEAT_TIMEOUT_SECONDS * 1000;
        let lastHeartbeatOkAt = 0;
        let socket = null;
        let outputAttachTimer = null;
        let outputReconnectTimer = null;
        let outputReconnectAttempt = 0;
        // Scroll-top history expansion (ADR-0182). `outputHistoryKib` is the
        // attach screen budget this client currently asks the desktop for; it
        // belongs to `outputHistoryTerminalId` only and resets on a pane switch.
        let outputHistoryKib = 0;
        let outputHistoryTerminalId = null;
        let outputHistoryExhausted = false;
        let historyExpansion = null;
        let historyExpansionLimitNoticeTimer = null;
        // Serialized size of the screen checkpoint the surface currently shows.
        // A deeper budget must produce a bigger one, or there is nothing older.
        let outputSnapshotBytes = 0;
        let nextHistoryExpansionId = 0;
        let lastTerminalViewportY = 0;
        let restoringTerminalViewport = false;
        let lastTerminalUserScrollAt = 0;
        let transientConnectionNoticeTimer = null;
        let transientConnectionNoticeVisible = false;
        let heartbeatInterrupted = false;
        let outputInterrupted = false;
        let activeTerminalId = null;
        // ADR-0394: the PTY belongs to the host, the return target to this device.
        let quickSelection = null;
        const quickTerminalBar = $("quickTerminalBar");
        const quickTerminalMinimize = $("quickTerminalMinimize");
        let activeGithubRepoBase = null;
        let githubRepoRequestRevision = 0;
        let githubRepoAbortController = null;
        let githubSnapshot = null;
        let githubTab = "issues";
        let githubRequestRevision = 0;
        let githubPollTimer = null;
        let githubOpenMenu = null;
        let githubMenuUp = false;
        let githubConfirming = null;
        let githubActionInFlight = false;
        let githubError = null;
        // Keep the user's most recently attached pane across release/lease
        // loss within this document. The navigation snapshot remains the
        // authority for whether it is still live and eligible; this hint is
        // intentionally not persisted across page loads.
        let lastSelectedTerminalId = null;
        // Per-workspace variant of lastSelectedTerminalId (issue #508): remember
        // the last terminal the user attached to inside each workspace so that
        // re-entering a collapsed workspace resumes that pane instead of always
        // snapping back to the first pane. Same surface-local, non-persisted
        // lifetime as lastSelectedTerminalId; dock terminals (no workspaceId)
        // are excluded. The navigation snapshot still validates liveness/eligibility.
        const lastSelectedTerminalIdByWorkspace = new Map();
        let terminalInfoById = new Map();
        let navigationState = null;
        let workspaceLayouts = [];
        const NAVIGATION_VIEW_REFRESH_MS = 2000;
        let navigationViewRefreshTimer = null;
        let navigationViewRefreshInFlight = false;
        let spatialExcludedPaneIds = loadSpatialExcludedPaneIds();
        // Whole-workspace skip denylist (issue #507, ADR-0047). Independent
        // Set<workspaceId> alongside spatialExcludedPaneIds: a workspace is
        // skipped in remote spatial navigation when its id is here, regardless
        // of the per-pane set. The two stay consistent for the active workspace
        // via the promotion/demotion rule (all panes skipped <-> workspace
        // skipped). Navigation now carries every workspace's pane ids, so the
        // invariant can be reconciled without first entering a workspace.
        let spatialExcludedWorkspaceIds = loadSpatialExcludedWorkspaceIds();
        // PC viewer unread signal (ADR-0291). `hostViewerSignalKey` is the open
        // the PC shows now ("epoch:revision", null when nothing is open) and
        // `hostViewerSeenKey` the last one this document consumed. Document
        // memory only: a reload may light the dot again for a file still open.
        let hostViewerSignalKey = null;
        let hostViewerSeenKey = null;
        let hostViewerBlinkTimer = null;
        let fileViewerRequestRevision = 0;
        let fileViewerPath = null;
        let fileViewerDownloadInFlight = false;
        let fileViewerKind = null;
        // Explorer mode (ADR-0198): the directory the overlay is listing, and
        // the directory a file opened from it returns to. Display state only —
        // never persisted, reset on close and on every disconnect.
        let fileViewerDirectoryPath = null;
        let fileViewerExplorerReturnPath = null;
        let fileViewerZoom = 1;
        let fileViewerPinch = null;
        const fileViewerPointers = new Map();
        const REMOTE_PATH_LINK_MAX_SELECTION_LENGTH = 1024;
        const REMOTE_PATH_LINK_MAX_SELECTION_LINES = 8;
        const REMOTE_PATH_LINK_MAX_SELECTION_MATCHES = 16;
        // ADR-0188 screen trigger: one viewport, bounded rows/chars/candidates.
        const REMOTE_PATH_LINK_MAX_SCREEN_CANDIDATES = 64;
        const REMOTE_PATH_LINK_IDLE_SCAN_DELAY_MS = 500;
        const PATH_LINK_CLICK_SLOP_PX = 4;
        const PATH_LINK_SELECTION_DEBOUNCE_MS = 100;
        // Each discovery trigger owns its own underlines, revision and request
        // so one never retires anothers result (ADR-0188).
        const PATH_LINK_SCOPES = ["selection", "point", "screen"];
        let pathLinkScopes = { selection: [], point: [], screen: [] };
        let pathLinkRevisions = { selection: 0, point: 0, screen: 0 };
        let pathLinkAborts = { selection: null, point: null, screen: null };
        let pathLinkEvaluationTimer = null;
        let pathLinkIdleScanTimer = null;
        // The signature is owned by the screen decoration set that was
        // successfully applied, never merely by a request that was started.
        let pathLinkVerifiedScreenSignature = null;
        // Visible text alone does not capture the server-owned resolution
        // context: OSC 7 can change CWD without changing a cell. Every physical
        // write therefore dirties that context until one idle scan succeeds.
        let pathLinkScreenContextDirty = true;
        let pathLinkPress = null;
        let terminal = null;
        let paneLinkUnderlines = null;
        // The xterm instance is reused across disconnects and pane switches.
        // Keep the id whose snapshot currently occupies it so a recovery can
        // preserve surface-local viewport state only for that same terminal.
        let renderedTerminalId = null;
        // A queued pane the desktop did not open within the wait. It stays
        // failed until the user moves on or asks for it again.
        let terminalOpenFailedId = null;
        let fitAddon = null;
        let resizeObserver = null;
        let composerResizeObserver = null;
        // Last host geometry adopted by fitTerminal. Height-only shrinks below
        // fittedHostHeight crop the surface instead of refitting (ADR-0038).
        let fittedHostWidth = 0;
        let fittedHostHeight = 0;
        let terminalFitRevision = 0;
        let terminalFitSettledRevision = 0;
        let cropActive = false;
        let resizeListenerAttached = false;
        let resizeTimer = null;
        let terminalRefreshFrame = null;
        let cropTransformFrame = null;
        let lastResizeKey = "";
        let pendingInput = "";
        let pendingInputTerminalId = null;
        let pendingInputLeaseId = null;
        let inputFlushTimer = null;
        let inputWriteChain = Promise.resolve();
        let terminalSelectionRevision = 0;
        let terminalOutputWriteChain = Promise.resolve();
        let terminalOutputGeneration = 0;
        // While an output attach is being prepared, keep the browser grid at
        // the exact geometry that was synchronously sent through /resize.
        // Deferred rAF/ResizeObserver fits resume only after the checkpoint has
        // been replayed at its authoritative source geometry.
        let outputAttachGeometryGeneration = null;
        // Raised around replay writes (snapshot / reset / synthetic mode) so
        // any onData xterm emits while parsing them is swallowed rather than
        // forwarded to the PTY. Known query replies are already suppressed at
        // the parser (suppressMirrorQueryReplies); this is the catch-all that
        // covers the reconnect flood for sequences we did not enumerate (#480).
        let terminalReplayDepth = 0;
        const inputModeByTerminalId = new Map();
        const composerDraftByTerminalId = new Map();
        // Sent-input recall history, keyed by scope bucket (ADR-0055:
        // "global" | "ws:{workspaceId}" | "pane:{terminalId}"), oldest→newest.
        // This holds the actual text the user submitted, so — like the composer
        // draft (ADR-0029) — it lives ONLY in this runtime Map and is never
        // written to localStorage / sessionStorage / disk / the network. Keeping
        // it in memory means passwords or other secrets typed into a shell
        // cannot leak through a recall surface after the page unloads.
        const composerHistoryByScopeKey = new Map();
        let composerStarredEntries = [];
        let composerStarsRevision = -1;
        const COMPOSER_STARRED_EDITOR_LONG_PRESS_MS = 500;

        function normalizeComposerStarredEntry(raw) {
          if (typeof raw === "string") {
            return raw ? { value: raw, label: "", send: false } : null;
          }
          if (!raw || typeof raw !== "object" || typeof raw.value !== "string" || !raw.value) {
            return null;
          }
          return {
            value: raw.value,
            label: typeof raw.label === "string" ? raw.label : "",
            send: raw.send === true,
          };
        }

        function normalizeComposerStarredEntries(raw) {
          if (!Array.isArray(raw)) return [];
          const seen = new Set();
          const entries = [];
          for (const item of raw) {
            const entry = normalizeComposerStarredEntry(item);
            if (!entry || seen.has(entry.value)) continue;
            seen.add(entry.value);
            entries.push(entry);
          }
          return entries;
        }

        function isComposerStarred(value) {
          return composerStarredEntries.some((entry) => entry.value === value);
        }

        function composerSuggestionDisplay(suggestion) {
          const label = typeof suggestion.label === "string" ? suggestion.label.trim() : "";
          return label || suggestion.value;
        }
        const MAX_COMPOSER_HISTORY = 200;
        const DEFAULT_COMPOSER_HISTORY_POPUP_ITEMS = 8;
        const DEFAULT_COMPOSER_AUTOCOMPLETE_ITEMS = 8;
        const COMPOSER_HISTORY_SCOPES = ["global", "workspace", "pane"];
        const DEFAULT_COMPOSER_HISTORY_SCOPE = "global";
        // These are deliberately line counts rather than pixels: xterm owns the
        // cell geometry, and this must remain a surface-local scroll only (it
        // must not resize the PTY; ADR-0038).
        const DEFAULT_COMPOSER_HIDDEN_AGENT_INPUT_LINES = Object.freeze({
          Claude: 3,
          Codex: 4,
          Grok: 2,
        });
        const COMPOSER_HIDDEN_AGENT_INPUT_LINES_MIN = 0;
        const COMPOSER_HIDDEN_AGENT_INPUT_LINES_MAX = 24;
        let preferredInputMode = loadPreferredInputMode();
        // Feature on/off toggles are configuration (not content), so they are
        // the only composer-recall state allowed in localStorage. Default on to
        // match the desktop composer and stay non-destructive.
        let composerHistoryPopupEnabled = loadLocalToggle(composerHistoryPopupKey);
        let composerAutocompleteEnabled = loadLocalToggle(composerAutocompleteKey);
        let composerHideAgentInputEnabled = loadLocalToggle(composerHideAgentInputKey);
        let edgeSwipeDrawersEnabled = loadLocalToggle(edgeSwipeDrawersKey);
        let swipeCloseDrawersEnabled = loadLocalToggle(swipeCloseDrawersKey);
        let rightSwipeView = loadRightSwipeView();
        let toolSwipeRightAction = loadToolSwipeRightAction();
        let toolControlsBottom = loadLocalToggle(toolControlsBottomKey);
        document.body.classList.toggle("tool-controls-bottom", toolControlsBottom);
        let remoteKeyboardSettings = { ...DEFAULT_REMOTE_KEYBOARD_SETTINGS };
        for (const [field, storageKey] of Object.entries(keyboardSettingKeys)) {
          try {
            remoteKeyboardSettings[field] = field === "remoteNavigationModifiers"
              ? normalizeRemoteNavigationModifiers(localStorage.getItem(storageKey))
              : loadLocalToggle(storageKey);
          } catch { /* Use the defaults if device storage is unavailable. */ }
        }
        let physicalKeyboardConnected = null;
        let physicalKeyboardToastTimer = null;
        const PHYSICAL_KEYBOARD_TOAST_DURATION_MS = 3000;
        let composerHiddenAgentInputLines = loadComposerHiddenAgentInputLines();
        let composerAgentInputHideFrame = null;
        let composerAgentInputHideRequest = null;
        let terminalViewportInteractionRevision = 0;
        let composerHistoryScope = loadComposerHistoryScope();
        let composerIsComposing = false;
        let composerReady = false;
        let attachmentUploadInFlight = false;
        let attachmentUploadAttempt = null;
        let attachmentChooserRevision = 0;
        let pendingAttachmentChooser = null;
        let sharedFileOffer = null;
        let lastSharedFileOfferId = null;
        let sharedTargetChanging = false;
        let sharedFileSelection = null;
        const attachmentChooserRetryTimers = new Set();
        // Tab recall popup (issue #504) UI state: open flag + highlighted row.
        let composerHistoryOpen = false;
        let composerHistoryIndex = 0;
        // As-you-type autocomplete (issue #505) UI state. `dismissed` is cleared
        // on the next keystroke; index −1 means "no active suggestion" so plain
        // Enter still sends.
        let composerAutocompleteDismissed = false;
        let composerAutocompleteIndex = -1;
        let composerKeyboardVisibleBeforeTap = false;
        // Keyboard-button collapse state: in composer mode the editor pane
        // hides and restores together with the soft keyboard.
        let composerCollapsed = false;
        let dockPanelOpen = false;
        let drawerView = "workspace";
        let pcUpdateStatus = null;
        let cloudDashboardReturnPending = false;
        let pcUpdatePollTimer = null;
        let pcUpdateRequestInFlight = false;
        const pcUpdateDialog = createRemoteUpdateDialog({
          check: () => loadPcUpdateStatus({ check: true }),
          install: (force) => installPcUpdate(force),
          getCanInstall: () => Boolean(leaseId),
        });
        let hiddenWorkspaceCount = 0;
        let touchGesture = null;
        let touchPointers = new Map();
        let lastTouchTap = { time: 0, x: 0, y: 0, count: 0 };
        let selectionHandles = null;
        let selectionHandleDrag = null;
        let lastCopiedSelection = "";

        // UX contract: long press. This delay is only the local gesture threshold.
        const INTERNAL_TOUCH_LONG_PRESS_DELAY_MS = 500;
        const INTERNAL_TOUCH_SCROLL_SLOP_PX = 8;
        const INTERNAL_TOUCH_TAP_SLOP_PX = 18;
        const INTERNAL_TOUCH_MULTI_TAP_DELAY_MS = 320;
        const EDGE_SWIPE_HIT_PX = 24;
        const EDGE_SWIPE_DISTANCE_PX = 56;
        const OUTPUT_RECONNECT_INITIAL_DELAY_MS = 250;
        const OUTPUT_RECONNECT_MAX_DELAY_MS = 5000;
        // The host may spend up to three 5-second frontend-bridge attempts
        // stabilizing a renderer checkpoint. Leave bounded delivery slack, but
        // never let an open, silent socket suppress output recovery forever.
        const OUTPUT_ATTACH_TIMEOUT_MS = 20000;
        // Scroll-top history expansion budget (KiB). Each request asks for a
        // multiple of the screen the page already holds, floored so the very
        // first step is worth a re-attach and capped at the desktop's supported
        // ceiling for one checkpoint (ADR-0182).
        const HISTORY_EXPANSION_MIN_KIB = 64;
        const HISTORY_EXPANSION_MAX_KIB = 1024;
        const HISTORY_EXPANSION_GROWTH = 4;
        // A checkpoint stops one whole line short of its budget at most, so this
        // much slack still counts as "the budget was the limit".
        const HISTORY_EXPANSION_BUDGET_SLACK_BYTES = 8 * 1024;
        const HISTORY_EXPANSION_BUSY_STATUS = t("Loading earlier output…");
        const HISTORY_EXPANSION_LIMIT_NOTICE_MS = 2000;
        // How long a scroll gesture keeps vouching for viewport movement.
        const TERMINAL_USER_SCROLL_WINDOW_MS = 1500;
        // Automatic transport recovery keeps the expanded budget while the
        // socket still opens, so a blip does not throw away paged-in history.
        // After this many consecutive failures to open it falls back to the
        // device budget: a flaky link must not re-drive a 1 MiB checkpoint
        // serialization on the desktop every few seconds.
        const HISTORY_EXPANSION_MAX_FAILED_OPENS = 2;
        // A history attach that never produces a snapshot (dropped socket, host
        // busy) must not wedge the next request behind an in-flight marker.
        const HISTORY_EXPANSION_TIMEOUT_MS = 20000;

        const remoteVisualViewport = window.visualViewport;
        const SOFT_KEYBOARD_MIN_VIEWPORT_SHRINK_PX = 80;
        const SOFT_KEYBOARD_MIN_VIEWPORT_SHRINK_RATIO = 0.15;
        let remoteViewportWidth = 0;
        let remoteViewportHeight = 0;
        let remoteViewportClosedHeight = 0;

        function syncRemoteViewportHeight() {
          const height = remoteVisualViewport ? remoteVisualViewport.height : window.innerHeight;
          const width = remoteVisualViewport ? remoteVisualViewport.width : window.innerWidth;
          if (!Number.isFinite(height) || height <= 0 || !Number.isFinite(width) || width <= 0) {
            return;
          }
          // The page loads without focusing an editor on coarse-pointer devices,
          // so the first height is a keyboard-closed baseline. Keep the largest
          // height seen at this width; changing width resets the baseline so an
          // orientation change cannot masquerade as an open keyboard.
          if (Math.abs(width - remoteViewportWidth) > 1) {
            remoteViewportWidth = width;
            remoteViewportClosedHeight = height;
          } else if (height > remoteViewportClosedHeight) {
            remoteViewportClosedHeight = height;
          }
          remoteViewportHeight = height;
          document.documentElement.style.setProperty("--remote-viewport-height", `${Math.round(height)}px`);
          syncRemoteNavigationLayout();
          scheduleTerminalFit();
        }

        // Surface-local keyboard observation for tap recall (ADR-0207). It is
        // deliberately not persisted or reused as the Keyboard button's state.
        function remoteSoftKeyboardVisible() {
          if (!coarsePointer) return false;
          try {
            const virtualKeyboardRect = navigator.virtualKeyboard?.boundingRect;
            if (virtualKeyboardRect) {
              const virtualKeyboardHeight = Number(virtualKeyboardRect.height);
              if (Number.isFinite(virtualKeyboardHeight)) return virtualKeyboardHeight > 0;
            }
          } catch (_) {}
          if (remoteViewportClosedHeight <= 0 || remoteViewportHeight <= 0) return false;
          const minimumShrink = Math.max(
            SOFT_KEYBOARD_MIN_VIEWPORT_SHRINK_PX,
            remoteViewportClosedHeight * SOFT_KEYBOARD_MIN_VIEWPORT_SHRINK_RATIO,
          );
          return remoteViewportClosedHeight - remoteViewportHeight >= minimumShrink;
        }

        syncRemoteViewportHeight();
        window.addEventListener("resize", syncRemoteViewportHeight);
        remoteVisualViewport?.addEventListener("resize", syncRemoteViewportHeight);

        const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
        const searchParams = new URLSearchParams(location.search);
        const androidE2eMode =
          searchParams.get("androidE2e") === "1" &&
          window.LaymuxNative &&
          typeof window.LaymuxNative.requestRemoteHttp === "function" &&
          window.LaymuxOutputTransport &&
          typeof window.LaymuxOutputTransport.postMessage === "function";
        const localAppMode = searchParams.get("localApp") === "1" || hashParams.get("localApp") === "1";
        physicalKeyboardConnected = androidE2eMode
          ? readPhysicalKeyboardConnected(window.LaymuxNative) : null;
        const autoConnectMode = searchParams.get("autoConnect") === "1" || hashParams.get("autoConnect") === "1";
        const clientNameFromParams = searchParams.get("clientName") || hashParams.get("clientName");
        tokenInput.value =
          hashParams.get("token") ||
          searchParams.get("token") ||
          localStorage.getItem(tokenKey) ||
          "";
        if (clientNameFromParams) clientNameInput.value = clientNameFromParams;
        document.querySelector(".app").classList.toggle("local-app", localAppMode);
        document.querySelector(".app").classList.toggle("android-e2e", Boolean(androidE2eMode));
        if (androidE2eMode) clientNameInput.value = "Laymux Android E2E";
        // Android E2E exits Remote control through Release. Keep the PC-mode
        // switch only for the desktop app's embedded mobile view, where it
        // changes the surrounding desktop layout rather than releasing a lease.
        desktopModeHeaderButton.hidden = !localAppMode || !headerIcons.headerDesktopMode;
        desktopModeDrawerButton.hidden = !localAppMode;
        // Tell the PC app's overlay the embed actually came up. A refused frame
        // still fires the iframe's `load`, so this greeting is the host's only
        // proof; without it the host draws its own way back to desktop mode
        // (#955, ADR-0215).
        if (localAppMode) window.parent.postMessage({ type: "laymux:mobile-mode-ready" }, "*");
        // Layout naming (canonical Enter gesture, ADR-0036/0186):
        //   desktop layout — Enter sends, Shift+Enter inserts a newline.
        //   mobile layout  — Enter inserts a newline; the Send action submits.
        // The configurable Send action is visible in either layout whenever
        // Composer mode is active; this flag decides only the Enter gesture.
        // Rule: mobile layout when the pointer is coarse (touch device) OR when
        // the page is the PC app's embedded mobile view (localApp=1) — if it
        // looks like mobile, it behaves like mobile. A default; a settings
        // override can come later.
        const mobileLayout = coarsePointer || localAppMode;

        const defaultAppearance = Object.freeze({
          fontFamily: "'Cascadia Mono', 'Cascadia Mono', 'Consolas', monospace",
          cursorStyle: "bar",
          cursorWidth: 1,
          scrollback: 10000,
          theme: Object.freeze({
            background: "#0C0C0C",
            foreground: "#F0F0F0",
            cursor: "#FFFFFF",
            selectionBackground: "#232042",
            black: "#0C0C0C",
            red: "#C50F1F",
            green: "#13A10E",
            yellow: "#C19C00",
            blue: "#0037DA",
            magenta: "#881798",
            cyan: "#3A96DD",
            white: "#F0F0F0",
            brightBlack: "#767676",
            brightRed: "#E74856",
            brightGreen: "#16C60C",
            brightYellow: "#F9F1A5",
            brightBlue: "#3B78FF",
            brightMagenta: "#B4009E",
            brightCyan: "#61D6D6",
            brightWhite: "#FFFFFF"
          })
        });

        // The spinner is a CSS ring (.status-spinner): the animation and the
        // reduced-motion fallback both live in the stylesheet, so busy state is
        // one attribute toggle here.
        function setStatusSpinnerVisible(visible) {
          statusSpinnerEl.hidden = !visible;
        }

        function renderStatus(message, error, warning, busy) {
          setRemoteText(statusTextEl, message);
          statusEl.classList.toggle("error", error);
          statusEl.classList.toggle("warning", warning);
          statusEl.setAttribute("aria-busy", busy ? "true" : "false");
          setStatusSpinnerVisible(busy);
        }

        function setStatus(message, error = false, warning = false) {
          renderStatus(message, error, warning, false);
        }

        function setBusyStatus(message, error = false, warning = false) {
          renderStatus(message, error, warning, true);
        }

        function hasTransientConnectionInterruption() {
          return heartbeatInterrupted || outputInterrupted;
        }

        function scheduleTransientConnectionNotice(domain) {
          if (domain === "heartbeat") heartbeatInterrupted = true;
          if (domain === "output") outputInterrupted = true;
          if (transientConnectionNoticeTimer || transientConnectionNoticeVisible) return;
          transientConnectionNoticeTimer = setTimeout(() => {
            transientConnectionNoticeTimer = null;
            if (!leaseId || !hasTransientConnectionInterruption()) return;
            transientConnectionNoticeVisible = true;
            setBusyStatus(t("Connection interrupted. Reconnecting…"), false, true);
          }, TRANSIENT_CONNECTION_NOTICE_DELAY_MS);
        }

        function clearTransientConnectionNotice(domain, recoveredMessage) {
          if (domain === "heartbeat") heartbeatInterrupted = false;
          if (domain === "output") outputInterrupted = false;
          if (hasTransientConnectionInterruption()) return;
          if (transientConnectionNoticeTimer) {
            clearTimeout(transientConnectionNoticeTimer);
            transientConnectionNoticeTimer = null;
          }
          if (transientConnectionNoticeVisible) {
            transientConnectionNoticeVisible = false;
            setStatus(recoveredMessage || t("Connected."));
          }
        }

        function resetTransientConnectionNotice() {
          heartbeatInterrupted = false;
          outputInterrupted = false;
          if (transientConnectionNoticeTimer) {
            clearTimeout(transientConnectionNoticeTimer);
            transientConnectionNoticeTimer = null;
          }
          transientConnectionNoticeVisible = false;
        }

        function token() {
          if (androidE2eMode) return "android-e2e";
          return tokenInput.value.trim();
        }

        // Move the stashed resume capability out of sessionStorage into this
        // document's memory. Consuming (get + remove) keeps the storage empty
        // while the document is alive, which is what defeats tab duplication.
        function consumeStashedResumeToken() {
          try {
            const value = sessionStorage.getItem(resumeTokenKey);
            if (value) sessionStorage.removeItem(resumeTokenKey);
            return value || null;
          } catch (_) {
            return null;
          }
        }

        function stashResumeTokenForUnload() {
          if (!resumeToken) return;
          try {
            sessionStorage.setItem(resumeTokenKey, resumeToken);
          } catch (_) {}
        }

        function discardResumeToken() {
          resumeToken = null;
          try {
            sessionStorage.removeItem(resumeTokenKey);
          } catch (_) {}
        }

        resumeToken = consumeStashedResumeToken();

        function authHeaders() {
          return {
            "authorization": `Bearer ${token()}`,
            "content-type": "application/json",
          };
        }

        function remoteHeaders(overrides) {
          const headers = new Headers(authHeaders());
          new Headers(overrides || {}).forEach((value, name) => headers.set(name, value));
          return headers;
        }

        let nextAndroidHttpRequestId = 0;
        const androidHttpDocumentId = (() => {
          const bytes = new Uint8Array(8);
          window.crypto.getRandomValues(bytes);
          return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
        })();
        let nextAndroidOutputStreamId = 0;
        const androidHttpRequests = new Map();
        const androidOutputSockets = new Map();

        function cancelAndroidRemoteHttp(requestId) {
          if (typeof window.LaymuxNative?.cancelRemoteHttp !== "function") return;
          try {
            window.LaymuxNative.cancelRemoteHttp(requestId);
          } catch (_) {}
        }

        function remoteResponseError(status, body = {}) {
          const error = new Error(body.error || tr`Remote request failed (${status})`);
          error.status = status;
          for (const field of [
            "code",
            "claimReservationId",
            "retryAfterMs",
            "reservationTtlMs",
            "active",
            "transitioning",
          ]) {
            if (Object.prototype.hasOwnProperty.call(body, field)) error[field] = body[field];
          }
          return error;
        }

        function androidRemoteFetch(path, options = {}) {
          return new Promise((resolve, reject) => {
            if (options.signal?.aborted) {
              reject(new DOMException(t("The operation was aborted."), "AbortError"));
              return;
            }
            const requestId = `http-${androidHttpDocumentId}-${++nextAndroidHttpRequestId}`;
            const abort = () => {
              if (!androidHttpRequests.delete(requestId)) return;
              cancelAndroidRemoteHttp(requestId);
              reject(new DOMException(t("The operation was aborted."), "AbortError"));
            };
            options.signal?.addEventListener("abort", abort, { once: true });
            androidHttpRequests.set(requestId, {
              resolve,
              reject,
              cleanup: () => options.signal?.removeEventListener("abort", abort),
            });
            try {
              window.LaymuxNative.requestRemoteHttp(
                requestId,
                String(options.method || "GET"),
                String(path),
                typeof options.body === "string" ? options.body : null,
              );
            } catch (error) {
              const request = androidHttpRequests.get(requestId);
              androidHttpRequests.delete(requestId);
              request?.cleanup();
              reject(error);
            }
          });
        }

        // Connectors that predate scroll-top history expansion reject an open
        // record carrying unknown fields, so the budget only goes to a bridge
        // that advertises it (ADR-0182).
        function androidOutputHistorySupported() {
          try {
            return window.LaymuxNative?.supportsOutputHistoryBudget?.() === true;
          } catch (_error) {
            return false;
          }
        }

        class AndroidE2eOutputSocket {
          constructor(url) {
            this.binaryType = "arraybuffer";
            this.readyState = 0;
            this.onopen = null;
            this.onmessage = null;
            this.onerror = null;
            this.onclose = null;
            this.streamId = `output-${++nextAndroidOutputStreamId}`;
            try {
              const parsed = new URL(url);
              const prefix = "/remote/v1/terminals/";
              const suffix = "/output";
              if (!parsed.pathname.startsWith(prefix) || !parsed.pathname.endsWith(suffix)) {
                throw remoteError(t("Invalid Remote output path."));
              }
              const encodedTerminalId = parsed.pathname.slice(prefix.length, -suffix.length);
              this.terminalId = decodeURIComponent(encodedTerminalId);
              this.leaseId = parsed.searchParams.get("leaseId") || "";
              const historyKib = Number.parseInt(parsed.searchParams.get("historyKib") || "", 10);
              this.historyKib = Number.isSafeInteger(historyKib) && historyKib > 0 ? historyKib : 0;
              if (!this.terminalId || !this.leaseId) {
                throw remoteError(t("Remote output identity is missing."));
              }
              if (!window.LaymuxOutputTransport?.postMessage) {
                throw remoteError(t("Secure binary output bridge is unavailable."));
              }
              androidOutputSockets.set(this.streamId, this);
              setTimeout(() => {
                if (this.readyState !== 0) return;
                try {
                  const open = {
                    type: "open",
                    streamId: this.streamId,
                    terminalId: this.terminalId,
                    leaseId: this.leaseId,
                  };
                  if (this.historyKib > 0 && androidOutputHistorySupported()) {
                    open.historyKib = this.historyKib;
                  }
                  window.LaymuxOutputTransport.postMessage(JSON.stringify(open));
                } catch (error) {
                  this.fail(error instanceof Error ? error.message : String(error));
                }
              }, 0);
            } catch (error) {
              setTimeout(
                () => this.fail(error instanceof Error ? error.message : String(error)),
                0,
              );
            }
          }

          acceptBridgeEvent(kind, payload) {
            if (this.readyState >= 2) return;
            if (kind === 1) {
              if (this.readyState !== 0) return;
              this.readyState = 1;
              this.onopen?.({ type: "open", target: this });
              return;
            }
            if (kind === 2) {
              if (this.readyState !== 1 || payload.byteLength < 1) {
                this.fail(t("Secure output bridge record is invalid."));
                return;
              }
              const recordKind = payload[0];
              if (recordKind === 2) {
                this.onmessage?.({
                  data: new TextDecoder().decode(payload.subarray(1)),
                  target: this,
                });
                return;
              }
              if (recordKind === 3) {
                this.onmessage?.({ data: payload.slice(1).buffer, target: this });
                return;
              }
              this.fail(t("Secure output record type is invalid."));
              return;
            }
            if (kind === 3) {
              const isError = payload[0] === 1;
              const message = new TextDecoder().decode(payload.subarray(1));
              if (isError) this.onerror?.({ type: "error", message, target: this });
              this.finish();
            }
          }

          acknowledge() {
            if (this.readyState !== 1) return;
            window.LaymuxOutputTransport.postMessage(JSON.stringify({
              type: "ack",
              streamId: this.streamId,
            }));
          }

          fail(message) {
            if (this.readyState >= 2) return;
            this.onerror?.({ type: "error", message, target: this });
            this.close();
          }

          finish() {
            if (this.readyState === 3) return;
            this.readyState = 3;
            androidOutputSockets.delete(this.streamId);
            this.onclose?.({ type: "close", target: this });
          }

          close() {
            if (this.readyState >= 2) return;
            this.readyState = 2;
            androidOutputSockets.delete(this.streamId);
            try {
              window.LaymuxOutputTransport.postMessage(JSON.stringify({
                type: "close",
                streamId: this.streamId,
              }));
            } catch (_) {}
            setTimeout(() => this.finish(), 0);
          }
        }

        if (window.LaymuxOutputTransport) {
          window.LaymuxOutputTransport.onmessage = (event) => {
            if (!(event.data instanceof ArrayBuffer) || event.data.byteLength < 3) return;
            const bytes = new Uint8Array(event.data);
            const streamIdLength = new DataView(event.data).getUint16(1, false);
            if (bytes.byteLength < 3 + streamIdLength) return;
            const streamId = new TextDecoder().decode(bytes.subarray(3, 3 + streamIdLength));
            androidOutputSockets.get(streamId)?.acceptBridgeEvent(
              bytes[0],
              bytes.subarray(3 + streamIdLength),
            );
          };
        }

        let androidRemoteBackground = false;
        window.laymuxAndroidE2e = Object.freeze({
          onNativeBackground() {
            if (!androidE2eMode) return false;
            androidRemoteBackground = true;
            // Native owns background lease retention. Local heartbeat deadlines
            // must not retire that lease (or a gallery chooser) while RPC is paused.
            stopHeartbeat();
            stopOutputReconnect();
            stopOutputAttachTimeout();
            composerReady = false;
            updateComposerControls();
            resetTransientConnectionNotice();
            return true;
          },
          onHttpResponse(requestId, responseJson) {
            const request = androidHttpRequests.get(requestId);
            if (!request) return;
            androidHttpRequests.delete(requestId);
            request.cleanup();
            try {
              const response = JSON.parse(responseJson);
              const status = Number(response.status) || 500;
              if (status < 200 || status >= 300) {
                request.reject(remoteResponseError(status, response.body || {}));
              } else {
                request.resolve(response.body);
              }
            } catch (error) {
              request.reject(error);
            }
          },
          onHttpError(requestId, message) {
            const request = androidHttpRequests.get(requestId);
            if (!request) return;
            androidHttpRequests.delete(requestId);
            request.cleanup();
            request.reject(new Error(message || t("Secure Remote request failed.")));
          },
          onNativeForeground() {
            if (!androidE2eMode) return false;
            const wasBackground = androidRemoteBackground;
            androidRemoteBackground = false;
            if (leaseId) startHeartbeat(heartbeatTimeoutMs / 1000);

            // The Android entry URL expresses standing auto-connect intent even
            // if backgrounding interrupted the very first claim before it could
            // persist that intent on success.
            if (autoConnectMode) armAutoConnect();

            // pagehide may have copied the capability to sessionStorage even
            // though Android retained this same document. Empty that temporary
            // handoff slot again before a duplicated tab can inherit it.
            const stashedResumeToken = consumeStashedResumeToken();
            if (!resumeToken && stashedResumeToken) resumeToken = stashedResumeToken;

            // Native delivers the exact resumed sequential RPC before invoking
            // this callback. Requests still left here were queued or cancelled
            // before native execution, so an in-place resume must settle them.
            const pendingRequests = Array.from(androidHttpRequests.entries());
            androidHttpRequests.clear();
            for (const [requestId, request] of pendingRequests) {
              cancelAndroidRemoteHttp(requestId);
              request.cleanup();
              request.reject(remoteError(t("Secure Remote transport resumed after background.")));
            }

            // Native output sockets were closed onStop and no longer have a
            // callback entry. Finish their JS peers so the existing snapshot
            // reattach path replaces them without resetting the current surface
            // until the new checkpoint arrives.
            for (const outputSocket of Array.from(androidOutputSockets.values())) {
              outputSocket.finish();
            }

            // Promise rejection handlers above run before this task. That clears
            // heartbeatInFlight (or a stale claim) before we probe the retained
            // lease and lets a lost lease enter the normal visible-only reclaim.
            setTimeout(() => {
              if (leaseId) heartbeat().catch((err) => handleHeartbeatError(err));
              else maybeAutoConnect();
              if (wasBackground && leaseId && activeTerminalId && !socket) {
                scheduleOutputReconnect(activeTerminalId, leaseId);
              }
            }, 0);
            return true;
          },
        });

        async function remoteFetch(path, options = {}) {
          if (androidE2eMode) return androidRemoteFetch(path, options);
          const response = await fetch(path, {
            ...options,
            // Header names are case-insensitive. Object spread is not: combining
            // `content-type` with `Content-Type` makes Chromium send a comma-joined
            // value that axum's strict JSON extractor rejects with HTTP 415.
            headers: remoteHeaders(options.headers),
          });
          if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            // The Cloud dashboard is available while the PC is restarting.
            // Reuse its ordinary selection flow; never retry a control refusal.
            if (!cloudDashboardReturnPending && token() === "laymux-cloud-placeholder" &&
                autoConnectArmed() && [502, 503, 504].includes(response.status)) {
              cloudDashboardReturnPending = true;
              discardResumeToken();
              disarmAutoConnect();
              location.replace("/remote/reconnect");
            }
            throw remoteResponseError(response.status, body);
          }
          return response.json();
        }

        function fileViewerFetch(
          path,
          { method = "GET", signal, body = null, leaseId: requestLeaseId, fileViewerToken: requestToken },
        ) {
          if (androidE2eMode) {
            return remoteFetch(path, {
              method: path === "/remote/v1/file-viewer/status" ? "POST" : method,
              signal,
              body: JSON.stringify({
                ...(body || {}),
                fileViewerAuthorization: {
                  leaseId: requestLeaseId,
                  fileViewerToken: requestToken,
                },
              }),
            });
          }
          return remoteFetch(path, {
            method,
            signal,
            headers: {
              "x-laymux-remote-lease": requestLeaseId,
              "x-laymux-remote-file-viewer": requestToken,
            },
            ...(body === null ? {} : { body: JSON.stringify(body) }),
          });
        }

        function normalizeRemoteFontSize(value, fallback) {
          const parsed = Number(value);
          if (!Number.isFinite(parsed)) return fallback;
          return Math.min(
            REMOTE_FONT_SIZE_MAX,
            Math.max(REMOTE_FONT_SIZE_MIN, Math.floor(parsed)),
          );
        }

        function normalizeRemoteComposerOpacity(value, fallback) {
          const parsed = Number(value);
          if (!Number.isFinite(parsed)) return fallback;
          return Math.min(
            REMOTE_COMPOSER_OPACITY_MAX,
            Math.max(REMOTE_COMPOSER_OPACITY_MIN, Math.round(parsed / 5) * 5),
          );
        }

        function normalizeRemoteComposerOpacities(settings) {
          const active = normalizeRemoteComposerOpacity(
            settings?.composerActiveOpacity,
            100,
          );
          const focused = Math.min(
            normalizeRemoteComposerOpacity(settings?.composerFocusedOpacity, 70),
            active,
          );
          const idle = Math.min(
            normalizeRemoteComposerOpacity(settings?.composerIdleOpacity, 50),
            focused,
          );
          return {
            composerIdleOpacity: idle,
            composerFocusedOpacity: focused,
            composerActiveOpacity: active,
          };
        }

        function normalizeRemoteSnapshotMaxKib(value, fallback) {
          const parsed = Number(value);
          if (!Number.isFinite(parsed)) return fallback;
          return Math.min(
            REMOTE_SNAPSHOT_MAX_KIB_MAX,
            Math.max(REMOTE_SNAPSHOT_MAX_KIB_MIN, Math.floor(parsed)),
          );
        }

        function normalizeRemoteNavigationSize(value, fallback, min, max) {
          if (
            (typeof value !== "number" && typeof value !== "string") ||
            (typeof value === "string" && value.trim() === "")
          ) {
            return fallback;
          }
          const parsed = Number(value);
          if (!Number.isFinite(parsed)) return fallback;
          return Math.min(max, Math.max(min, Math.floor(parsed)));
        }

        function normalizeRemoteDisplaySettings(settings = {}) {
          const composerOpacities = normalizeRemoteComposerOpacities(settings);
          return {
            terminalFontSize: normalizeRemoteFontSize(
              settings.terminalFontSize,
              DEFAULT_REMOTE_DISPLAY_SETTINGS.terminalFontSize,
            ),
            composerFontSize: normalizeRemoteFontSize(
              settings.composerFontSize,
              DEFAULT_REMOTE_DISPLAY_SETTINGS.composerFontSize,
            ),
            menuFontSize: normalizeRemoteFontSize(
              settings.menuFontSize,
              DEFAULT_REMOTE_DISPLAY_SETTINGS.menuFontSize,
            ),
            navigationPinned: settings.navigationPinned === true,
            mainButtonScale: normalizeRemoteButtonScale(settings.mainButtonScale),
            keysButtonScale: normalizeRemoteButtonScale(settings.keysButtonScale),
            navigationWidth: normalizeRemoteNavigationSize(
              settings.navigationWidth,
              DEFAULT_REMOTE_DISPLAY_SETTINGS.navigationWidth,
              REMOTE_NAVIGATION_WIDTH_MIN,
              REMOTE_NAVIGATION_WIDTH_MAX,
            ),
            navigationPinCutoff: normalizeRemoteNavigationSize(
              settings.navigationPinCutoff,
              DEFAULT_REMOTE_DISPLAY_SETTINGS.navigationPinCutoff,
              REMOTE_NAVIGATION_PIN_CUTOFF_MIN,
              REMOTE_NAVIGATION_PIN_CUTOFF_MAX,
            ),
            ...composerOpacities,
            snapshotMaxKib: normalizeRemoteSnapshotMaxKib(
              settings.snapshotMaxKib,
              DEFAULT_REMOTE_DISPLAY_SETTINGS.snapshotMaxKib,
            ),
            scrollSensitivity: normalizeScrollSensitivity(
              settings.scrollSensitivity,
              DEFAULT_REMOTE_DISPLAY_SETTINGS.scrollSensitivity,
            ),
            fastScrollSensitivity: normalizeScrollSensitivity(
              settings.fastScrollSensitivity,
              DEFAULT_REMOTE_DISPLAY_SETTINGS.fastScrollSensitivity,
            ),
            touchScrollSensitivity: normalizeScrollSensitivity(
              settings.touchScrollSensitivity,
              DEFAULT_REMOTE_DISPLAY_SETTINGS.touchScrollSensitivity,
            ),
            twoFingerScrollSensitivity: normalizeScrollSensitivity(
              settings.twoFingerScrollSensitivity,
              DEFAULT_REMOTE_DISPLAY_SETTINGS.twoFingerScrollSensitivity,
            ),
            selectionHandleSize: normalizeRemoteNavigationSize(
              settings.selectionHandleSize,
              DEFAULT_REMOTE_DISPLAY_SETTINGS.selectionHandleSize,
              REMOTE_SELECTION_HANDLE_SIZE_MIN,
              REMOTE_SELECTION_HANDLE_SIZE_MAX,
            ),
          };
        }

        function loadDeviceDisplaySettings() {
          try {
            const stored = JSON.parse(localStorage.getItem(remoteDisplaySettingsKey) || "null");
            return normalizeRemoteDisplaySettings(stored || {});
          } catch {
            return { ...DEFAULT_REMOTE_DISPLAY_SETTINGS };
          }
        }

        function persistDeviceDisplaySettings(settings) {
          try {
            localStorage.setItem(remoteDisplaySettingsKey, JSON.stringify(settings));
            return true;
          } catch {
            return false;
          }
        }

        function updateRemoteDisplaySettingsControls(
          message = t("Saved on this device."),
          error = false,
        ) {
          setRemoteText(remoteDisplaySettingsStatus, message);
          remoteDisplaySettingsStatus.classList.toggle("error", error);
          setRemoteText($("remoteButtonSizeStatus"), message);
          $("remoteButtonSizeStatus").classList.toggle("error", error);
        }

        function normalizeRemoteButtonScale(value) {
          return Math.round(normalizeRemoteNavigationSize(value, DEFAULT_REMOTE_DISPLAY_SETTINGS.mainButtonScale, 80, 160) / 10) * 10;
        }

        function applyRemoteDisplaySettings(settings) {
          const normalized = normalizeRemoteDisplaySettings(settings);
          remoteDisplaySettings = normalized;
          // A raised device budget applies to the next attach, including
          // automatic transport recovery. Never lower an expanded recovery
          // budget here: doing so would discard history the user already
          // paged in. A user-directed attach resets it to the exact device
          // value in openOutput().
          outputHistoryKib = Math.max(outputHistoryKib, normalized.snapshotMaxKib);
          remoteTerminalFontSizeInput.value = String(normalized.terminalFontSize);
          remoteComposerFontSizeInput.value = String(normalized.composerFontSize);
          remoteMenuFontSizeInput.value = String(normalized.menuFontSize);
          setRemoteText($("remoteMainButtonScale"), `${normalized.mainButtonScale}%`);
          setRemoteText($("remoteKeysButtonScale"), `${normalized.keysButtonScale}%`);
          // The user-facing percentage is relative to the unchanged physical
          // baseline, so 100% remains the size previously shown as 110%.
          const buttonBaselineScale = Number.parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue("--remote-button-baseline-scale"),
          ) || 1;
          document.documentElement.style.setProperty("--remote-main-button-scale", String(buttonBaselineScale * normalized.mainButtonScale / 100));
          document.documentElement.style.setProperty("--remote-keys-button-scale", String(buttonBaselineScale * normalized.keysButtonScale / 100));
          document.querySelectorAll("[data-button-scale]").forEach((button) => {
            const value = normalized[button.dataset.buttonScale];
            button.disabled = Number(button.dataset.step) < 0 ? value <= 80 : value >= 160;
          });
          remoteNavigationPinnedInput.checked = normalized.navigationPinned;
          navigationPinButton.setAttribute("aria-pressed", String(normalized.navigationPinned));
          const navigationPinLabel = normalized.navigationPinned
            ? t("Unpin workspace menu")
            : t("Pin workspace menu");
          setRemoteAttribute(navigationPinButton, "aria-label", navigationPinLabel);
          setRemoteAttribute(navigationPinButton, "title", navigationPinLabel);
          remoteNavigationWidthInput.value = String(normalized.navigationWidth);
          remoteNavigationPinCutoffInput.value = String(normalized.navigationPinCutoff);
          remoteComposerIdleOpacityInput.value = String(normalized.composerIdleOpacity);
          remoteComposerFocusedOpacityInput.value = String(
            normalized.composerFocusedOpacity,
          );
          remoteComposerActiveOpacityInput.value = String(normalized.composerActiveOpacity);
          remoteSnapshotMaxKibInput.value = String(normalized.snapshotMaxKib);
          remoteScrollSensitivityInput.value = String(normalized.scrollSensitivity);
          remoteFastScrollSensitivityInput.value = String(normalized.fastScrollSensitivity);
          remoteTouchScrollSensitivityInput.value = String(
            normalized.touchScrollSensitivity,
          );
          remoteTwoFingerScrollSensitivityInput.value = String(
            normalized.twoFingerScrollSensitivity,
          );
          remoteSelectionHandleSizeInput.value = String(normalized.selectionHandleSize);
          document.documentElement.style.setProperty(
            "--remote-composer-font-size",
            `${normalized.composerFontSize}px`,
          );
          document.documentElement.style.setProperty(
            "--remote-menu-font-size",
            `${normalized.menuFontSize}px`,
          );
          document.documentElement.style.setProperty(
            "--remote-navigation-width",
            `${normalized.navigationWidth}px`,
          );
          document.documentElement.style.setProperty(
            "--touch-selection-handle-size",
            `${normalized.selectionHandleSize}px`,
          );
          syncRemoteNavigationLayout();
          document.documentElement.style.setProperty(
            "--remote-composer-idle-opacity",
            String(normalized.composerIdleOpacity / 100),
          );
          document.documentElement.style.setProperty(
            "--remote-composer-focused-opacity",
            String(normalized.composerFocusedOpacity / 100),
          );
          document.documentElement.style.setProperty(
            "--remote-composer-active-opacity",
            String(normalized.composerActiveOpacity / 100),
          );
          updateComposerOpacityState();
          const appearance = activeTerminalId && terminalInfoById.get(activeTerminalId)?.appearance
            ? terminalInfoById.get(activeTerminalId).appearance
            : defaultAppearance;
          applyTerminalAppearance(appearance);
          // The drag multipliers live in module state, not the xterm option
          // bundle, so adopt them here for immediate effect on the open surface.
          adoptTouchScrollSensitivity(appearance);
          scheduleTerminalFit();
        }

        function saveRemoteDisplaySettings() {
          const normalized = normalizeRemoteDisplaySettings({
            ...remoteDisplaySettings,
            terminalFontSize: remoteTerminalFontSizeInput.value,
            composerFontSize: remoteComposerFontSizeInput.value,
            menuFontSize: remoteMenuFontSizeInput.value,
            navigationPinned: remoteNavigationPinnedInput.checked,
            navigationWidth: remoteNavigationWidthInput.value,
            navigationPinCutoff: remoteNavigationPinCutoffInput.value,
            composerIdleOpacity: remoteComposerIdleOpacityInput.value,
            composerFocusedOpacity: remoteComposerFocusedOpacityInput.value,
            composerActiveOpacity: remoteComposerActiveOpacityInput.value,
            snapshotMaxKib: remoteSnapshotMaxKibInput.value,
            scrollSensitivity: remoteScrollSensitivityInput.value,
            fastScrollSensitivity: remoteFastScrollSensitivityInput.value,
            touchScrollSensitivity: remoteTouchScrollSensitivityInput.value,
            twoFingerScrollSensitivity: remoteTwoFingerScrollSensitivityInput.value,
            selectionHandleSize: remoteSelectionHandleSizeInput.value,
          });
          const persisted = persistDeviceDisplaySettings(normalized);
          const opacityAdjustments = [
            ["composerIdleOpacity", t("Idle"), remoteComposerIdleOpacityInput],
            ["composerFocusedOpacity", t("Focused"), remoteComposerFocusedOpacityInput],
            ["composerActiveOpacity", t("Active"), remoteComposerActiveOpacityInput],
          ].filter(([key, , input]) => Number(input.value) !== normalized[key])
            .map(([key, label]) => tr`${label} ${normalized[key]}%`);
          applyRemoteDisplaySettings(normalized);
          updateRemoteDisplaySettingsControls(
            persisted ? t("Saved on this device.") : t("Could not save on this device."),
            !persisted,
          );
          const opacityStatus = $("remoteComposerOpacityStatus");
          setRemoteText(opacityStatus, persisted
            ? opacityAdjustments.length ? tr`Also adjusted: ${joinRemoteMessages(opacityAdjustments, ", ")}.` : ""
            : t("Could not save on this device."));
          opacityStatus.classList.toggle("error", !persisted);
        }

        function renderPcUpdateStatus(message = null, isError = false) {
          const status = pcUpdateStatus;
          const availableVersion = status?.availableVersion || null;
          const operation = status?.operation || "idle";
          const total = Number(status?.totalBytes) || 0;
          const downloaded = Number(status?.downloadedBytes) || 0;
          const percent = total > 0 ? Math.min(100, Math.floor((downloaded / total) * 100)) : null;
          // The channel is the PC's setting; Remote only reports it (ADR-0190).
          const betaChannelNote = status?.channel === "beta" ? t(" Following the beta channel.") : "";
          const defaultMessage = !status
            ? t("Update status unavailable.")
            : !status.enabled
              ? tr`Development build ${status.currentVersion}; self-update is disabled.`
              : operation === "checking"
                ? t("Checking GitHub Releases...")
                : operation === "downloading"
                  ? tr`Downloading ${availableVersion || "update"}${percent === null ? "..." : ` (${percent}%)`}`
                  : operation === "installing"
                    ? t("Installing update; the PC will restart...")
                    : availableVersion
                      ? tr`Laymux ${availableVersion} is available (current ${status.currentVersion}).${betaChannelNote}`
                      : tr`Laymux ${status.currentVersion} is up to date.${betaChannelNote}`;
          setRemoteText(pcUpdateStatusElement, message || status?.lastError || defaultMessage);
          pcUpdateStatusElement.classList.toggle("error", isError || Boolean(status?.lastError));
          // The drawer button's dot says "there is an update in Settings"; with
          // Settings paginated it has to name the page too, or it points at a
          // tab the user cannot see.
          drawerSettingsButton.classList.toggle("update-available", Boolean(availableVersion));
          settingsAppTabButton.classList.toggle("update-available", Boolean(availableVersion));
          checkPcUpdateButton.disabled = false;
        }

        async function loadPcUpdateStatus({ check = false } = {}) {
          if (pcUpdateRequestInFlight) return;
          pcUpdateRequestInFlight = true;
          renderPcUpdateStatus(check ? t("Checking GitHub Releases...") : null);
          try {
            pcUpdateStatus = await remoteFetch(check ? "/remote/v1/update/check" : "/remote/v1/update", {
              ...(check ? { method: "POST" } : {}),
            });
            pcUpdateDialog.update(pcUpdateStatus);
            renderPcUpdateStatus();
          } catch (error) {
            pcUpdateDialog.disconnected(error.message || String(error));
            renderPcUpdateStatus(error.message || String(error), true);
          } finally {
            pcUpdateRequestInFlight = false;
            renderPcUpdateStatus(
              pcUpdateStatusElement.textContent,
              pcUpdateStatusElement.classList.contains("error"),
            );
            schedulePcUpdatePoll();
          }
        }

        async function installPcUpdate(force = false) {
          const selectedLeaseId = leaseId;
          if (!selectedLeaseId || !pcUpdateStatus?.availableVersion || pcUpdateRequestInFlight) return;
          if (pcUpdateStatus.operation !== "idle") return;
          pcUpdateRequestInFlight = true;
          renderPcUpdateStatus(t("Starting signed update..."));
          try {
            pcUpdateStatus = await remoteFetch("/remote/v1/update/install", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ leaseId: selectedLeaseId, force }),
            });
            pcUpdateDialog.update(pcUpdateStatus);
            renderPcUpdateStatus();
          } catch (error) {
            // The installer can sever this request while the PC is restarting.
            // Keep polling: a surviving page will reconnect to the new process.
            pcUpdateDialog.disconnected(error.message || String(error));
            renderPcUpdateStatus(error.message || String(error), true);
          } finally {
            pcUpdateRequestInFlight = false;
            schedulePcUpdatePoll(1000);
          }
        }

        function schedulePcUpdatePoll(delay = null) {
          if (pcUpdatePollTimer) clearTimeout(pcUpdatePollTimer);
          const busy = pcUpdateStatus && ["checking", "downloading", "preparing", "installing"].includes(pcUpdateStatus.operation);
          pcUpdatePollTimer = setTimeout(() => {
            pcUpdatePollTimer = null;
            if (document.visibilityState === "visible") {
              loadPcUpdateStatus().catch(() => {});
            } else {
              schedulePcUpdatePoll();
            }
          }, delay ?? (busy ? 1000 : 60000));
        }

        function clearActiveGithubRepo() {
          githubRepoRequestRevision += 1;
          githubRepoAbortController?.abort();
          githubRepoAbortController = null;
          activeGithubRepoBase = null;
        }

        function loadActiveGithubRepo(terminalId, cwd) {
          clearActiveGithubRepo();
          if (!terminalId || typeof cwd !== "string" || !cwd) return;
          const revision = githubRepoRequestRevision;
          const controller = typeof AbortController === "function" ? new AbortController() : null;
          githubRepoAbortController = controller;
          remoteFetch(
            `/remote/v1/terminals/${encodeURIComponent(terminalId)}/github-repo`,
            { signal: controller?.signal },
          )
            .then((data) => {
              if (
                revision !== githubRepoRequestRevision ||
                activeTerminalId !== terminalId ||
                terminalInfoById.get(terminalId)?.cwd !== cwd ||
                data.cwd !== cwd
              ) return;
              activeGithubRepoBase = normalizeRemoteGithubRepoBase(data.repoBase);
            })
            .catch(() => {
              // Missing/non-GitHub repos and transient lookup failures all use
              // the natural off state: no provider links.
            })
            .finally(() => {
              if (githubRepoAbortController === controller) {
                githubRepoAbortController = null;
              }
            });
        }

        const REMOTE_GITHUB_POLL_MS = 10000;
        const REMOTE_GITHUB_PENDING_RETRY_MS = 1000;
        const REMOTE_GITHUB_ACTIONS = Object.freeze({
          issues: [
            ["issue.close", t("Close as completed"), false],
            ["issue.closeNotPlanned", t("Close as not planned"), false],
          ],
          pulls: [
            ["pr.merge", t("Merge (merge commit)"), true],
            ["pr.squash", t("Squash and merge"), true],
            ["pr.rebase", t("Rebase and merge"), true],
            ["pr.close", t("Close"), false],
          ],
        });

        function remoteOverlayOpen() {
          return !sharedFilesScrim.hidden || !fileViewerOverlayElement.hidden || !githubOverlayElement.hidden || worktreeView.isOpen() || memoView.isOpen();
        }

        function currentRemoteTool() {
          if (!githubOverlayElement.hidden) return githubTab;
          if (!fileViewerOverlayElement.hidden) return "files";
          if (worktreeView.isOpen()) return "worktrees";
          if (memoView.isOpen()) return "memo";
          if (quickSelection) return "quickTerminal";
          return null;
        }

        function resolveRemoteToolSwipe(direction) {
          const tool = currentRemoteTool();
          const target = tool === "quickTerminal"
            ? preferredTerminal(navigationState, quickSelection.previous)
            : activeTerminalId;
          return resolveToolSwipe(tool, direction, {
            github: Boolean(leaseId && target && headerIcons.headerGithub),
            files: Boolean(leaseId && fileViewerToken && headerIcons.headerFiles),
            worktrees: Boolean(leaseId && target && headerIcons.headerWorktrees),
            memo: Boolean(leaseId && headerIcons.headerMemo),
            quickTerminal: quickTerminalAvailable(),
          }, toolSwipeRightAction, swipeCloseDrawersEnabled);
        }

        function performRemoteToolSwipe(tool) {
          if (tool === "quickTerminal") {
            requestQuickTerminal();
            return;
          }
          if (currentRemoteTool() === "quickTerminal") {
            minimizeQuickTerminal(tool === "close" ? null : tool);
            return;
          }
          if (tool === "close") {
            if (!githubOverlayElement.hidden) closeRemoteGithubView();
            else if (!fileViewerOverlayElement.hidden) closeFileViewer();
            else if (worktreeView.isOpen()) worktreeView.close();
            else if (memoView.isOpen()) memoView.close();
          } else if (tool === "issues" || tool === "pulls") {
            githubTab = tool;
            githubOpenMenu = null;
            githubConfirming = null;
            if (githubOverlayElement.hidden) openRemoteGithubView();
            else renderGithubView();
          } else if (tool === "files") openCurrentFileExplorer();
          else if (tool === "worktrees") worktreeView.open();
          else if (tool === "memo") void memoView.open();
        }

        function renderToolSwipePreferences() {
          toolSwipeRightActionSelect.value = toolSwipeRightAction;
          toolControlsBottomToggle.checked = toolControlsBottom;
          document.body.classList.toggle("tool-controls-bottom", toolControlsBottom);
        }

        function githubStatusMessage(status) {
          switch (status?.type) {
            case "ready":
            case "pending":
              return "";
            case "notAGithubRepo":
              return t("No GitHub repository for this terminal's CWD");
            case "ghMissing":
              return t("`gh` not found on PATH");
            case "unauthorized":
              return t("Run `gh auth login` to read issues and PRs");
            case "failed":
              return status.message || t("GitHub request failed");
            default:
              return "";
          }
        }

        function githubRelativeTime(value) {
          const timestamp = Date.parse(value || "");
          if (!Number.isFinite(timestamp)) return "";
          const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
          if (seconds < 60) return t("just now");
          const minutes = Math.round(seconds / 60);
          if (minutes < 60) return `${minutes}m`;
          const hours = Math.round(minutes / 60);
          if (hours < 24) return `${hours}h`;
          return `${Math.round(hours / 24)}d`;
        }

        function githubIconButton(icon, label, className = "github-row-action") {
          const button = document.createElement("button");
          button.type = "button";
          button.className = className;
          setRemoteAttribute(button, "aria-label", label);
          setRemoteAttribute(button, "title", label);
          setRemoteIcon(button, icon);
          return button;
        }

        function renderGithubView() {
          const issues = Array.isArray(githubSnapshot?.issues) ? githubSnapshot.issues : [];
          const pulls = Array.isArray(githubSnapshot?.pulls) ? githubSnapshot.pulls : [];
          setRemoteText(githubIssuesCountElement, String(issues.length));
          setRemoteText(githubPullsCountElement, String(pulls.length));
          githubIssuesTabButton.classList.toggle("active", githubTab === "issues");
          githubPullsTabButton.classList.toggle("active", githubTab === "pulls");
          githubIssuesTabButton.setAttribute("aria-selected", String(githubTab === "issues"));
          githubPullsTabButton.setAttribute("aria-selected", String(githubTab === "pulls"));
          setRemoteText(githubRepoElement, githubSnapshot?.repo || "");
          setRemoteAttribute(githubRepoElement, "title", githubSnapshot?.repo || "");
          githubRefreshButton.disabled = githubActionInFlight;
          const status = githubError || githubStatusMessage(githubSnapshot?.status);
          setRemoteText(githubStatusElement, status);
          githubStatusElement.classList.toggle("error", Boolean(githubError || githubSnapshot?.status?.type === "failed"));
          githubListElement.replaceChildren();
          const items = githubTab === "issues" ? issues : pulls;
          if (!githubSnapshot && !githubError) {
            setRemoteText(githubStatusElement, t("Loading GitHub items..."));
            return;
          }
          if (!status && githubSnapshot?.status?.type === "ready" && items.length === 0) {
            setRemoteText(githubStatusElement, githubTab === "issues"
              ? t("No open issues")
              : t("No open pull requests"));
          }
          for (const item of items) {
            const row = document.createElement("div");
            row.className = "github-row";
            row.dataset.githubNumber = String(item.number);

            const main = document.createElement("button");
            main.type = "button";
            main.className = "github-row-main";
            setRemoteAttribute(main, "title", item.title || "");
            const number = document.createElement("span");
            number.className = "github-number";
            setRemoteText(number, `#${item.number}`);
            main.append(number);
            if (item.isDraft) {
              const draft = document.createElement("span");
              draft.className = "github-draft";
              setRemoteText(draft, "DRAFT");
              main.append(draft);
            }
            const copy = document.createElement("span");
            copy.className = "github-row-copy";
            const title = document.createElement("span");
            title.className = "github-title";
            setRemoteText(title, item.title || "");
            const meta = document.createElement("span");
            meta.className = "github-meta";
            if (item.author) {
              const author = document.createElement("span");
              setRemoteText(author, `@${item.author}`);
              meta.append(author);
            }
            const updated = githubRelativeTime(item.updatedAt);
            if (updated) {
              const time = document.createElement("span");
              setRemoteText(time, updated);
              meta.append(time);
            }
            for (const labelText of (Array.isArray(item.labels) ? item.labels : []).slice(0, 2)) {
              const label = document.createElement("span");
              label.className = "github-label";
              setRemoteText(label, labelText);
              meta.append(label);
            }
            copy.append(title, meta);
            main.append(copy);
            main.addEventListener("click", () => openRemoteUrl(item.url));
            row.append(main);

            const copyLink = githubIconButton("Copy", t("Copy link"));
            copyLink.addEventListener("click", () => {
              writeClipboardText(item.url)
                .then(() => setStatus(tr`Copied #${item.number} link`))
                .catch((error) => setStatus(tr`Copy failed: ${error.message || error}`, true));
            });
            row.append(copyLink);
            if (githubTab === "pulls" && item.headRefName) {
              const copyBranch = githubIconButton("GitBranch", t("Copy branch"));
              copyBranch.addEventListener("click", () => {
                writeClipboardText(item.headRefName)
                  .then(() => setStatus(tr`Copied ${item.headRefName}`))
                  .catch((error) => setStatus(tr`Copy failed: ${error.message || error}`, true));
              });
              row.append(copyBranch);
            }
            const menuButton = githubIconButton("Ellipsis", t("GitHub actions"));
            menuButton.setAttribute("aria-expanded", String(githubOpenMenu === item.number));
            menuButton.addEventListener("click", () => {
              const opening = githubOpenMenu !== item.number;
              githubOpenMenu = opening ? item.number : null;
              if (opening) {
                const rowRect = row.getBoundingClientRect();
                const listRect = githubListElement.getBoundingClientRect();
                const below = listRect.bottom - rowRect.bottom;
                const above = rowRect.top - listRect.top;
                githubMenuUp = below < 170 && above > below;
              }
              githubConfirming = null;
              renderGithubView();
            });
            row.append(menuButton);

            if (githubOpenMenu === item.number) {
              const menu = document.createElement("div");
              menu.className = `github-row-menu${githubMenuUp ? " up" : ""}`;
              if (githubConfirming?.number === item.number) {
                const prompt = document.createElement("div");
                prompt.className = "github-menu-action";
                setRemoteText(prompt, githubConfirming.label);
                const confirm = document.createElement("button");
                confirm.type = "button";
                confirm.className = "github-menu-action github-menu-confirm";
                setRemoteText(confirm, githubActionInFlight ? t("Working...") : t("Confirm"));
                confirm.disabled = githubActionInFlight;
                confirm.addEventListener("click", () => runRemoteGithubAction(item.number, githubConfirming.action));
                const cancel = document.createElement("button");
                cancel.type = "button";
                cancel.className = "github-menu-action";
                setRemoteText(cancel, t("Cancel"));
                cancel.disabled = githubActionInFlight;
                cancel.addEventListener("click", () => {
                  githubConfirming = null;
                  renderGithubView();
                });
                menu.append(prompt, confirm, cancel);
              } else {
                for (const [action, label, danger] of REMOTE_GITHUB_ACTIONS[githubTab]) {
                  const actionButton = document.createElement("button");
                  actionButton.type = "button";
                  actionButton.className = `github-menu-action${danger ? " danger" : ""}`;
                  setRemoteText(actionButton, label);
                  actionButton.addEventListener("click", () => {
                    githubConfirming = { number: item.number, action, label };
                    renderGithubView();
                  });
                  menu.append(actionButton);
                }
              }
              row.append(menu);
            }
            githubListElement.append(row);
          }
        }

        function scheduleGithubPoll(delay = REMOTE_GITHUB_POLL_MS) {
          if (githubPollTimer) clearTimeout(githubPollTimer);
          githubPollTimer = setTimeout(() => {
            githubPollTimer = null;
            if (!githubOverlayElement.hidden) loadRemoteGithubSnapshot(false);
          }, delay);
        }

        async function loadRemoteGithubSnapshot(force = false) {
          const terminalId = activeTerminalId;
          if (!leaseId || !terminalId || githubOverlayElement.hidden) return;
          const revision = ++githubRequestRevision;
          githubError = null;
          renderGithubView();
          try {
            const snapshot = await remoteFetch(
              `/remote/v1/terminals/${encodeURIComponent(terminalId)}/github?force=${force ? "true" : "false"}`,
            );
            if (revision !== githubRequestRevision || terminalId !== activeTerminalId || githubOverlayElement.hidden) return;
            githubSnapshot = snapshot;
            githubOpenMenu = null;
            githubConfirming = null;
            renderGithubView();
            scheduleGithubPoll(snapshot.status?.type === "pending" ? REMOTE_GITHUB_PENDING_RETRY_MS : REMOTE_GITHUB_POLL_MS);
          } catch (error) {
            if (revision !== githubRequestRevision || githubOverlayElement.hidden) return;
            githubError = error instanceof Error ? error.message : String(error);
            renderGithubView();
            scheduleGithubPoll();
          }
        }

        async function runRemoteGithubAction(number, action) {
          const requestCwd = githubSnapshot?.cwd;
          if (!leaseId || !activeTerminalId || !requestCwd || githubActionInFlight) return;
          const requestLeaseId = leaseId;
          const requestTerminalId = activeTerminalId;
          githubActionInFlight = true;
          githubError = null;
          renderGithubView();
          try {
            await remoteFetch(
              `/remote/v1/terminals/${encodeURIComponent(requestTerminalId)}/github/actions`,
              {
                method: "POST",
                body: JSON.stringify({
                  leaseId: requestLeaseId,
                  cwd: requestCwd,
                  action,
                  number,
                }),
              },
            );
            if (leaseId !== requestLeaseId || activeTerminalId !== requestTerminalId) return;
            githubOpenMenu = null;
            githubConfirming = null;
            await loadRemoteGithubSnapshot(true);
          } catch (error) {
            if (leaseId === requestLeaseId && activeTerminalId === requestTerminalId) {
              githubError = error instanceof Error ? error.message : String(error);
            }
          } finally {
            githubActionInFlight = false;
            renderGithubView();
          }
        }

        function openRemoteGithubView() {
          if (!leaseId || !activeTerminalId) return;
          if (worktreeView.isOpen()) worktreeView.close();
          if (memoView.isOpen()) memoView.close();
          if (!fileViewerOverlayElement.hidden) closeFileViewer();
          setNavigationOpen(false);
          githubSnapshot = null;
          githubError = null;
          githubOpenMenu = null;
          githubMenuUp = false;
          githubConfirming = null;
          githubOverlayElement.hidden = false;
          renderGithubView();
          loadRemoteGithubSnapshot(false);
        }

        function closeRemoteGithubView() {
          githubRequestRevision += 1;
          if (githubPollTimer) clearTimeout(githubPollTimer);
          githubPollTimer = null;
          githubOverlayElement.hidden = true;
          githubSnapshot = null;
          githubError = null;
          githubOpenMenu = null;
          githubMenuUp = false;
          githubConfirming = null;
          focusCurrentInputSurface();
        }

        function renderGithubEntryState() {
          githubHeaderButton.hidden = !(leaseId && activeTerminalId && headerIcons.headerGithub);
          $("worktreesHeader").hidden = !(leaseId && activeTerminalId && headerIcons.headerWorktrees);
          worktreeView.syncContext();
          $("memoHeader").hidden = !(leaseId && headerIcons.headerMemo);
        }

        function renderFileViewerState(message = null, isError = false) {
          const connected = Boolean(leaseId && fileViewerToken);
          // The header folder button is an entry point, not an action with a
          // recoverable disabled state: without a lease it means nothing, so it
          // is hidden rather than disabled (ADR-0192, ADR-0198).
          fileExplorerHeaderButton.hidden = !connected || !headerIcons.headerFiles;
          fileViewerSection.classList.toggle("locked", !connected);
          fileViewerPathInput.disabled = !connected;
          openFileViewerButton.disabled = !connected || !fileViewerPathInput.value.trim();
          const text = message || (connected
            ? t("Enter a host file path.")
            : t("Connect to open a host file."));
          setRemoteText(fileViewerStatusElement, text);
          setRemoteAttribute(fileViewerStatusElement, "title", "");
          fileViewerStatusElement.classList.toggle("error", isError);
          renderHostViewerIndicator();
        }

        // The Files button carries the PC viewer's unread dot (ADR-0291): lit
        // while the PC shows a file this document has not opened, blinking for
        // a moment when that open is new. No banner — the dot only draws the
        // eye to the entry point that already exists.
        function hostViewerUnread() {
          return Boolean(hostViewerSignalKey && hostViewerSignalKey !== hostViewerSeenKey);
        }

        function stopHostViewerBlink() {
          if (hostViewerBlinkTimer) {
            clearTimeout(hostViewerBlinkTimer);
            hostViewerBlinkTimer = null;
          }
          fileExplorerHeaderButton.classList.remove("host-viewer-blink");
        }

        function startHostViewerBlink() {
          stopHostViewerBlink();
          // Restart from the first frame for every new open, not mid-cycle.
          void fileExplorerHeaderButton.offsetWidth;
          fileExplorerHeaderButton.classList.add("host-viewer-blink");
          hostViewerBlinkTimer = setTimeout(() => {
            hostViewerBlinkTimer = null;
            fileExplorerHeaderButton.classList.remove("host-viewer-blink");
          }, HOST_VIEWER_BLINK_MS);
        }

        function renderHostViewerIndicator() {
          const unread = hostViewerUnread();
          fileExplorerHeaderButton.classList.toggle("host-viewer-unread", unread);
          if (!unread) stopHostViewerBlink();
          const label = unread ? t("Open the file shown on PC") : t("Browse host files");
          setRemoteAttribute(fileExplorerHeaderButton, "aria-label", label);
          setRemoteAttribute(fileExplorerHeaderButton, "title", label);
        }

        function hostViewerOpenKey(source) {
          return typeof source?.epoch === "string" && Number.isSafeInteger(source?.revision)
            ? `${source.epoch}:${source.revision}`
            : null;
        }

        // Heartbeats carry only whether the PC viewer shows a file and which
        // open it is — never the path (ADR-0291, ADR-0042).
        function applyHostViewerSignal(signal) {
          // Absent or malformed says nothing new: keep the dot as it was.
          if (!signal || typeof signal !== "object" || typeof signal.open !== "boolean") return;
          const key = signal.open ? hostViewerOpenKey(signal) : null;
          if (signal.open && !key) return;
          if (key === hostViewerSignalKey) return;
          hostViewerSignalKey = key;
          renderHostViewerIndicator();
          if (hostViewerUnread()) startHostViewerBlink();
        }

        // A lit dot means "the PC put a file on screen you have not seen", so
        // the same button goes straight to it. The path is read only now, behind
        // the FileViewer capability, and Back lands in that file's folder.
        //
        // The overlay opens at the tap, before status answers: the tap gets
        // feedback, the header and terminal underneath stop taking input, and a
        // slow answer cannot replace a view opened since — every other overlay
        // action moves the file viewer revision this answer is checked against.
        async function openHostViewerFile() {
          if (!leaseId || !fileViewerToken) return;
          // The open the user tapped for, not whatever a later heartbeat shows.
          const tappedKey = hostViewerSignalKey;
          const requestLeaseId = leaseId;
          const requestFileViewerToken = fileViewerToken;
          const requestRevision = showBlankFileViewerOverlay("PC viewer", "", t("Loading file…"));
          const stale = () =>
            requestRevision !== fileViewerRequestRevision ||
            leaseId !== requestLeaseId ||
            fileViewerToken !== requestFileViewerToken;
          try {
            const data = await fileViewerFetch("/remote/v1/file-viewer/status", {
              leaseId: requestLeaseId,
              fileViewerToken: requestFileViewerToken,
            });
            if (stale()) return;
            if (data?.open !== true || typeof data.path !== "string" || !data.path) {
              // The PC closed it before the tap: consume that open, show plain Files.
              hostViewerSeenKey = tappedKey;
              renderHostViewerIndicator();
              openCurrentFileExplorer();
              return;
            }
            hostViewerSeenKey = hostViewerOpenKey(data) || tappedKey;
            renderHostViewerIndicator();
            openFileViewerOverlay(
              data.path,
              typeof data.parent === "string" && data.parent ? data.parent : undefined,
            );
          } catch (error) {
            if (stale()) return;
            // Control loss owns the screen: the reclaim path closes this overlay.
            if (await fileViewerControlLost(error)) return;
            if (stale()) return;
            setFileViewerMessage(error instanceof Error ? error.message : String(error), true);
          }
        }

        // The viewer renders in this document (ADR-0184). The render API is the
        // same one the separate tab called; what goes away is `window.open` and
        // the postMessage handshake that carried credentials to a second
        // document — the Android wrapper has no second window at all, and an
        // installed PWA loses the opener relationship the handshake needed.
        function fileViewerZoomStep(zoom, direction) {
          const next = zoom + direction * FILE_VIEWER_ZOOM_STEP;
          return Math.min(
            FILE_VIEWER_ZOOM_MAX,
            Math.max(FILE_VIEWER_ZOOM_MIN, Math.round(next * 100) / 100),
          );
        }

        function applyFileViewerZoom() {
          const percent = Math.round(fileViewerZoom * 100);
          setRemoteText(fileViewerZoomLevelElement, `${percent}%`);
          if (fileViewerKind === "image") {
            // Real width, not a transform: a scaled element keeps its original
            // box, so the scroll container would never let the user reach the
            // parts a zoom just pushed off screen.
            fileViewerBodyElement.style.setProperty(
              "--file-viewer-image-width",
              `${percent}%`,
            );
            fileViewerBodyElement.style.setProperty(
              "--file-viewer-image-max-width",
              fileViewerZoom > 1 ? "none" : "100%",
            );
            return;
          }
          if (fileViewerKind === "text") {
            fileViewerBodyElement.style.setProperty(
              "--file-viewer-text-size",
              `${(FILE_VIEWER_TEXT_BASE_PX * fileViewerZoom).toFixed(2)}px`,
            );
          }
        }

        function resetFileViewerZoom() {
          fileViewerZoom = 1;
          fileViewerBodyElement.style.removeProperty("--file-viewer-image-width");
          fileViewerBodyElement.style.removeProperty("--file-viewer-image-max-width");
          fileViewerBodyElement.style.removeProperty("--file-viewer-text-size");
          setRemoteText(fileViewerZoomLevelElement, "100%");
        }

        function adjustFileViewerZoom(direction) {
          if (!fileViewerZoomable()) return;
          fileViewerZoom = fileViewerZoomStep(fileViewerZoom, direction);
          applyFileViewerZoom();
        }

        function scaleFileViewerZoom(ratio) {
          if (!fileViewerZoomable()) return;
          fileViewerZoom = Math.min(
            FILE_VIEWER_ZOOM_MAX,
            Math.max(FILE_VIEWER_ZOOM_MIN, fileViewerZoom * ratio),
          );
          applyFileViewerZoom();
        }

        function fileViewerZoomable() {
          return fileViewerKind === "image" || fileViewerKind === "text";
        }

        function hideFileViewerContent() {
          fileViewerTextElement.hidden = true;
          fileViewerImageElement.hidden = true;
          fileViewerPreviewElement.hidden = true;
          fileViewerBinaryElement.hidden = true;
          fileViewerDirectoryElement.hidden = true;
          fileViewerImageElement.removeAttribute("src");
          fileViewerPreviewElement.removeAttribute("srcdoc");
          setRemoteText(fileViewerTextElement, "");
          setRemoteText(fileViewerBinaryElement, "");
          setRemoteText(fileViewerDirectoryElement, "");
        }

        function setFileViewerMessage(message, isError = false) {
          setRemoteText(fileViewerMessageElement, message);
          fileViewerMessageElement.classList.toggle("error", isError);
          fileViewerMessageElement.hidden = false;
        }

        function formatFileViewerBytes(value) {
          if (!Number.isFinite(value) || value < 0) return t("Unknown size");
          if (value < 1024) return `${value} B`;
          const units = [t("KiB"), "MiB", "GiB"];
          let size = value / 1024;
          let unit = units[0];
          for (let index = 1; index < units.length && size >= 1024; index += 1) {
            size /= 1024;
            unit = units[index];
          }
          return `${size.toFixed(size >= 10 ? 1 : 2)} ${unit}`;
        }

        function renderFileViewerPayload(payload) {
          fileViewerSection.hidden = true;
          hideFileViewerContent();
          fileViewerMessageElement.hidden = true;
          fileViewerKind = null;
          resetFileViewerZoom();

          if (payload.kind === "text" && payload.previewDocument) {
            // `sandbox=""` is the boundary: no allow-scripts, no
            // allow-same-origin, so a sanitizer miss still cannot run.
            fileViewerPreviewElement.setAttribute("sandbox", "");
            fileViewerPreviewElement.srcdoc = payload.previewDocument;
            fileViewerPreviewElement.hidden = false;
            if (payload.truncated) {
              setFileViewerMessage(t("Preview truncated at the Remote viewer limit."));
            }
          } else if (payload.kind === "text") {
            fileViewerKind = "text";
            setRemoteText(fileViewerTextElement, payload.content || "");
            fileViewerTextElement.hidden = false;
            if (payload.truncated) {
              setFileViewerMessage(t("Preview truncated at the Remote viewer limit."));
            }
          } else if (
            payload.kind === "image" &&
            /^data:image\//i.test(payload.dataUrl || "")
          ) {
            fileViewerKind = "image";
            fileViewerImageElement.src = payload.dataUrl;
            fileViewerImageElement.hidden = false;
          } else if (payload.kind === "binary") {
            setRemoteText(fileViewerBinaryElement, tr`Binary or unsupported file · ${formatFileViewerBytes(payload.size)}`);
            fileViewerBinaryElement.hidden = false;
          } else if (payload.kind === "pdf") {
            // PDF and archive are classified by the shared desktop command, so
            // they reach Remote too. Remote deliberately does not render them
            // (ADR-0109): say what the file is instead of failing.
            setRemoteText(fileViewerBinaryElement, t("PDF · open this file in the desktop viewer to read it."));
            fileViewerBinaryElement.hidden = false;
          } else if (payload.kind === "archive") {
            const count = Number.isFinite(payload.totalEntries)
              ? payload.totalEntries
              : (payload.entries || []).length;
            const suffix = count === 1 ? t("entry") : t("entries");
            setRemoteText(fileViewerBinaryElement, tr`Archive (${payload.format || "unknown"}) · ${count} ${suffix} · open this file in the desktop viewer to browse it.`);
            fileViewerBinaryElement.hidden = false;
          } else {
            throw remoteError(t("Unsupported viewer response"));
          }
          fileViewerZoomElement.hidden = !fileViewerZoomable();
        }

        function returnToFileExplorer() {
          if (!fileViewerExplorerReturnPath) return false;
          // Header and system Back share fresh listing + stale-render invalidation
          // (ADR-0198, ADR-0259), including loading and failed file requests.
          openFileExplorerOverlay({ path: fileViewerExplorerReturnPath });
          return true;
        }

        function closeFileViewer(returnToCaller = false) {
          fileViewerRequestRevision += 1;
          fileViewerOverlayElement.hidden = true;
          fileViewerSection.hidden = true;
          fileViewerKind = null;
          fileViewerDirectoryPath = null;
          fileViewerExplorerReturnPath = null;
          fileViewerBackButton.hidden = true;
          fileViewerPinch = null;
          hideFileViewerContent();
          resetFileViewerZoom();
          fileViewerZoomElement.hidden = true;
          setRemoteText(fileViewerTitleElement, "");
          setRemoteAttribute(fileViewerTitleElement, "title", "");
          fileViewerCopyPathButton.hidden = true;
          fileViewerPath = null;
          fileViewerDownloadButton.hidden = false;
          fileViewerDownloadInFlight = false;
          applyFileViewerDownloadState();
          if (returnToCaller && worktreeView.resume()) return;
          if (worktreeView.isSuspended()) worktreeView.close();
          focusCurrentInputSurface();
        }

        function openFileViewerOverlay(path, explorerReturnPath, returnToWorktrees = false) {
          if (!leaseId || !fileViewerToken || !path) return;
          if (returnToWorktrees) worktreeView.suspend();
          else if (worktreeView.isOpen() || worktreeView.isSuspended()) worktreeView.close();
          if (memoView.isOpen()) memoView.close();
          if (!githubOverlayElement.hidden) closeRemoteGithubView();
          const openedFromExplorer = explorerReturnPath !== undefined;
          const requestRevision = ++fileViewerRequestRevision;
          const requestLeaseId = leaseId;
          const requestFileViewerToken = fileViewerToken;
          hideFileViewerContent();
          resetFileViewerZoom();
          fileViewerKind = null;
          fileViewerZoomElement.hidden = true;
          setRemoteText(fileViewerTitleElement, path);
          setRemoteAttribute(fileViewerTitleElement, "title", path);
          fileViewerCopyPathButton.hidden = true;
          fileViewerPath = path;
          // Back exists only for a file reached through the explorer; a terminal
          // path-link has no folder context to return to (ADR-0198).
          fileViewerDirectoryPath = null;
          fileViewerExplorerReturnPath = explorerReturnPath || null;
          fileViewerBackButton.hidden = !explorerReturnPath;
          // Keep the explorer path controls available until rendering succeeds,
          // so a rejected path can be corrected without reopening the explorer.
          fileViewerSection.hidden = !openedFromExplorer;
          fileViewerDownloadButton.hidden = false;
          fileViewerDownloadInFlight = false;
          applyFileViewerDownloadState();
          fileViewerOverlayElement.hidden = false;
          setFileViewerMessage(t("Loading file…"));
          fileViewerFetch("/remote/v1/file-viewer/render", {
            method: "POST",
            leaseId: requestLeaseId,
            fileViewerToken: requestFileViewerToken,
            body: { source: "path", path },
          })
            .then((payload) => {
              if (
                requestRevision !== fileViewerRequestRevision ||
                leaseId !== requestLeaseId ||
                fileViewerToken !== requestFileViewerToken
              ) {
                return;
              }
              renderFileViewerPayload(payload);
              fileViewerCopyPathButton.hidden = false;
            })
            .catch(async (error) => {
              if (requestRevision !== fileViewerRequestRevision) return;
              // Control loss owns the screen: the reclaim path closes this
              // overlay and paints its own notice.
              if (await fileViewerControlLost(error)) return;
              if (requestRevision !== fileViewerRequestRevision) return;
              hideFileViewerContent();
              setFileViewerMessage(
                error instanceof Error ? error.message : String(error),
                true,
              );
            });
        }

        // Explorer mode (ADR-0198): the same overlay lists a host directory.
        // `request` is `{ path }` or `{ source: "terminalCwd", terminalId }` —
        // the host bridge resolves the terminal's cwd (home as fallback) and
        // completes every entry's absolute path, so this surface owns no path
        // syntax at all.
        function openCurrentFileExplorer() {
          openFileExplorerOverlay(
            activeTerminalId
              ? { source: "terminalCwd", terminalId: activeTerminalId }
              : { source: "terminalCwd" },
          );
        }

        // A load whose target the host has not answered yet — a directory, or
        // the PC viewer's file (ADR-0291) — starts from a blank overlay with
        // nothing to copy, download or go back to. Returns the request revision
        // that the answer must still match.
        function showBlankFileViewerOverlay(title, tooltip, message) {
          if (worktreeView.isOpen()) worktreeView.close();
          if (memoView.isOpen()) memoView.close();
          if (!githubOverlayElement.hidden) closeRemoteGithubView();
          const requestRevision = ++fileViewerRequestRevision;
          hideFileViewerContent();
          resetFileViewerZoom();
          fileViewerKind = null;
          fileViewerZoomElement.hidden = true;
          setRemoteText(fileViewerTitleElement, title);
          setRemoteAttribute(fileViewerTitleElement, "title", tooltip);
          fileViewerCopyPathButton.hidden = true;
          fileViewerPath = null;
          fileViewerDirectoryPath = null;
          fileViewerExplorerReturnPath = null;
          fileViewerBackButton.hidden = true;
          fileViewerSection.hidden = true;
          // Nothing to download yet — hide the affordance instead of leaving a
          // disabled button (ADR-0198, ADR-0192).
          fileViewerDownloadButton.hidden = true;
          fileViewerDownloadInFlight = false;
          applyFileViewerDownloadState();
          fileViewerOverlayElement.hidden = false;
          setFileViewerMessage(message);
          return requestRevision;
        }

        function openFileExplorerOverlay(request) {
          if (!leaseId || !fileViewerToken || !request) return;
          const explorerFallbackPath = fileViewerDirectoryPath || fileViewerExplorerReturnPath;
          const requestLeaseId = leaseId;
          const requestFileViewerToken = fileViewerToken;
          const requestRevision = showBlankFileViewerOverlay(
            request.path || t("Host files"),
            request.path || "",
            t("Loading directory…"),
          );
          fileViewerFetch("/remote/v1/file-viewer/list", {
            method: "POST",
            leaseId: requestLeaseId,
            fileViewerToken: requestFileViewerToken,
            body: request,
          })
            .then((payload) => {
              if (
                requestRevision !== fileViewerRequestRevision ||
                leaseId !== requestLeaseId ||
                fileViewerToken !== requestFileViewerToken
              ) {
                return;
              }
              renderDirectoryListing(payload);
            })
            .catch(async (error) => {
              if (requestRevision !== fileViewerRequestRevision) return;
              // Control loss owns the screen: the reclaim path closes this
              // overlay and paints its own notice.
              if (await fileViewerControlLost(error)) return;
              if (requestRevision !== fileViewerRequestRevision) return;
              hideFileViewerContent();
              fileViewerExplorerReturnPath = explorerFallbackPath;
              fileViewerBackButton.hidden = !explorerFallbackPath;
              fileViewerSection.hidden = false;
              setFileViewerMessage(
                error instanceof Error ? error.message : String(error),
                true,
              );
            });
        }

        function renderDirectoryListing(payload) {
          if (!payload || typeof payload.path !== "string" || !Array.isArray(payload.entries)) {
            throw remoteError(t("Unsupported directory response"));
          }
          hideFileViewerContent();
          fileViewerMessageElement.hidden = true;
          fileViewerKind = null;
          resetFileViewerZoom();
          fileViewerZoomElement.hidden = true;
          fileViewerDownloadButton.hidden = true;
          fileViewerDirectoryPath = payload.path;
          fileViewerSection.hidden = false;
          renderFileViewerState();
          setRemoteText(fileViewerTitleElement, payload.path);
          setRemoteAttribute(fileViewerTitleElement, "title", payload.path);
          fileViewerCopyPathButton.hidden = false;
          // A new listing starts at its top; the previous directory's scroll
          // offset must not carry over into a shorter or unrelated list.
          fileViewerBodyElement.scrollTop = 0;
          if (typeof payload.parent === "string" && payload.parent) {
            appendDirectoryRow({ name: "..", path: payload.parent, isDirectory: true }, true);
          }
          let entryRows = 0;
          for (const entry of payload.entries) {
            if (!entry || typeof entry.name !== "string" || typeof entry.path !== "string") continue;
            appendDirectoryRow(entry, false);
            entryRows += 1;
          }
          if (!entryRows) {
            const empty = document.createElement("div");
            empty.className = "file-viewer-directory-empty";
            setRemoteText(empty, t("Empty directory"));
            fileViewerDirectoryElement.appendChild(empty);
          }
          fileViewerDirectoryElement.hidden = false;
          if (payload.truncated) {
            setFileViewerMessage(t("Listing truncated at the Remote entry limit."));
          }
        }

        function appendDirectoryRow(entry, isParent) {
          const row = document.createElement("button");
          row.type = "button";
          row.className = "file-viewer-directory-row";
          row.style.color = fileKindColor(entry);
          const icon = document.createElement("span");
          icon.className = "file-viewer-directory-icon";
          icon.setAttribute("aria-hidden", "true");
          setRemoteIcon(icon, fileKindIconName(entry, isParent), { size: FILE_KIND_ICON_SIZE });
          const name = document.createElement("span");
          name.className = "file-viewer-directory-name";
          setRemoteText(name, entry.name);
          row.appendChild(icon);
          row.appendChild(name);
          if (!entry.isDirectory && Number.isFinite(entry.size)) {
            const size = document.createElement("span");
            size.className = "file-viewer-directory-size";
            setRemoteText(size, formatFileViewerBytes(entry.size));
            row.appendChild(size);
          }
          if (isParent) row.classList.add("parent");
          row.addEventListener("click", () => {
            if (entry.isDirectory) {
              openFileExplorerOverlay({ path: entry.path });
            } else {
              openFileViewerOverlay(entry.path, fileViewerDirectoryPath);
            }
          });
          fileViewerDirectoryElement.appendChild(row);
        }

        // Download goes to its own endpoint, never to whatever the overlay is
        // showing (ADR-0185): `render` replaces an HTML/Markdown source with a
        // sanitized preview document, and returns no bytes at all for binary or
        // archive kinds. A save has to be the file the host holds.
        function base64ToBytes(base64) {
          const binary = atob(base64);
          const bytes = new Uint8Array(binary.length);
          for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
          }
          return bytes;
        }

        function saveDownloadInBrowser(payload) {
          const blob = new Blob([base64ToBytes(payload.base64)], {
            type: payload.mediaType || "application/octet-stream",
          });
          const url = URL.createObjectURL(blob);
          const anchor = document.createElement("a");
          anchor.href = url;
          anchor.download = payload.name;
          anchor.rel = "noopener";
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          // Revoking synchronously can cancel the save the click just started.
          setTimeout(() => URL.revokeObjectURL(url), 60000);
        }

        function openFileInBrowserTab(tab, payload) {
          if (tab.closed) return;
          const mediaType = (payload.mediaType || "application/octet-stream").split(";", 1)[0].trim().toLowerCase();
          // Download-only MIME types cannot navigate a sandboxed frame. Report them
          // here rather than leaving a blank tab without a catchable browser error.
          const browserViewableTypes = [
            "application/pdf", "text/html", "text/plain", "application/json",
            "application/xml", "text/xml", "application/xhtml+xml",
            "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif",
            "image/bmp", "image/svg+xml", "image/x-icon", "image/vnd.microsoft.icon",
          ];
          if (!browserViewableTypes.includes(mediaType)) {
            throw remoteError(t("This browser cannot open this file type. Use Download instead."));
          }
          const url = URL.createObjectURL(new Blob([base64ToBytes(payload.base64)], { type: payload.mediaType || mediaType }));
          try {
            if (mediaType === "application/pdf") {
              tab.location.replace(url);
            } else {
              // Host HTML/SVG must never execute with the Remote document's origin.
              const frame = tab.document.createElement("iframe");
              frame.setAttribute("sandbox", "");
              setRemoteAttribute(frame, "title", payload.name);
              frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
              frame.src = url;
      tab.document.title = payload.name;
              tab.document.body.replaceChildren(frame);
            }
          } finally {
            setTimeout(() => URL.revokeObjectURL(url), 60000);
          }
        }

        function downloadCurrentFileViewerFile(openOnDevice = false) {
          const path = fileViewerPath;
          if (!leaseId || !fileViewerToken || !path || fileViewerDownloadInFlight) return;
          // The wrapper WebView has no download handler of its own, so a browser
          // save silently does nothing there. Refuse rather than pretend.
          const nativeMethod = openOnDevice ? "openRemoteFile" : "saveRemoteFile";
          const nativeFileBridge =
            androidE2eMode && typeof window.LaymuxNative?.[nativeMethod] === "function"
              ? window.LaymuxNative
              : null;
          if (androidE2eMode && !nativeFileBridge) {
            setFileViewerMessage(tr`This app version cannot ${openOnDevice ? t("open") : t("save")} files. Update the app.`, true);
            return;
          }
          // Reserve the tab during the user gesture, before the authenticated fetch.
          const openedTab = openOnDevice && !androidE2eMode ? window.open("about:blank", "_blank") : null;
          if (openOnDevice && !androidE2eMode && !openedTab) {
            setFileViewerMessage(t("Allow pop-ups to open this file in a new tab."), true);
            return;
          }
          if (openedTab) {
            openedTab.opener = null;
            setRemoteText(openedTab.document.body, t("Loading file…"));
          }
          const requestRevision = fileViewerRequestRevision;
          const requestLeaseId = leaseId;
          const requestFileViewerToken = fileViewerToken;
          fileViewerDownloadInFlight = true;
          applyFileViewerDownloadState();
          fileViewerFetch("/remote/v1/file-viewer/download", {
            method: "POST",
            leaseId: requestLeaseId,
            fileViewerToken: requestFileViewerToken,
            body: { path },
          })
            .then((payload) => {
              if (
                requestRevision !== fileViewerRequestRevision ||
                leaseId !== requestLeaseId ||
                fileViewerToken !== requestFileViewerToken
              ) {
                openedTab?.close();
                return;
              }
              if (!payload || typeof payload.base64 !== "string" || typeof payload.name !== "string") {
                throw remoteError(t("Download response was not usable"));
              }
              if (nativeFileBridge) {
                // Preserve the injected receiver across the asynchronous file fetch.
                nativeFileBridge[nativeMethod](payload.name, payload.mediaType || "", payload.base64);
                setFileViewerMessage(openOnDevice ? tr`Opening ${payload.name}…` : tr`Saved ${payload.name} to Downloads.`);
                return;
              }
              if (openedTab) {
                openFileInBrowserTab(openedTab, payload);
              } else {
                saveDownloadInBrowser(payload);
              }
            })
            .catch(async (error) => {
              openedTab?.close();
              if (requestRevision !== fileViewerRequestRevision) return;
              if (await fileViewerControlLost(error)) return;
              if (requestRevision !== fileViewerRequestRevision) return;
              setFileViewerMessage(
                error instanceof Error ? error.message : String(error),
                true,
              );
            })
            .finally(() => {
              if (requestRevision !== fileViewerRequestRevision) return;
              fileViewerDownloadInFlight = false;
              applyFileViewerDownloadState();
            });
        }

        function applyFileViewerDownloadState() {
          fileViewerDownloadButton.disabled =
            fileViewerDownloadInFlight || !fileViewerPath || !leaseId || !fileViewerToken;
          fileViewerOpenButton.disabled = fileViewerDownloadButton.disabled;
          fileViewerOpenButton.hidden = fileViewerDownloadButton.hidden;
          setRemoteAttribute(fileViewerOpenButton, "title", fileViewerOpenButton.disabled
            ? t("Wait for the file transfer or reconnect.")
            : t("Open on this device"));
          // The label, not the button: the icon beside it must survive.
          setRemoteText(fileViewerDownloadLabel, fileViewerDownloadInFlight
            ? t("Saving...")
            : t("Download"));
        }

        function fileViewerPinchDistance(pointers) {
          const [first, second] = pointers;
          return Math.hypot(first.x - second.x, first.y - second.y);
        }

        function handleFileViewerPointerDown(event) {
          if (!fileViewerZoomable()) return;
          fileViewerPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
          if (fileViewerPointers.size === 2) {
            fileViewerPinch = {
              distance: fileViewerPinchDistance([...fileViewerPointers.values()]),
              zoom: fileViewerZoom,
            };
          }
        }

        function handleFileViewerPointerMove(event) {
          if (!fileViewerPointers.has(event.pointerId)) return;
          fileViewerPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
          if (fileViewerPointers.size !== 2 || !fileViewerPinch) return;
          const distance = fileViewerPinchDistance([...fileViewerPointers.values()]);
          if (fileViewerPinch.distance <= 0) return;
          event.preventDefault();
          fileViewerZoom = Math.min(
            FILE_VIEWER_ZOOM_MAX,
            Math.max(
              FILE_VIEWER_ZOOM_MIN,
              fileViewerPinch.zoom * (distance / fileViewerPinch.distance),
            ),
          );
          applyFileViewerZoom();
        }

        function handleFileViewerPointerRelease(event) {
          fileViewerPointers.delete(event.pointerId);
          if (fileViewerPointers.size < 2) fileViewerPinch = null;
        }

        function handleFileViewerWheel(event) {
          if (!event.ctrlKey || !fileViewerZoomable()) return;
          // Ctrl+Wheel is page zoom by default, so this must claim the event to
          // zoom the file instead — same contract as the desktop viewer.
          event.preventDefault();
          scaleFileViewerZoom(event.deltaY < 0 ? 1 + FILE_VIEWER_ZOOM_STEP : 1 / (1 + FILE_VIEWER_ZOOM_STEP));
        }

        function pathLinkEntries() {
          return PATH_LINK_SCOPES.flatMap((scope) => pathLinkScopes[scope]);
        }

        function updatePathLinkClickableState() {
          terminalHost.classList.toggle(
            "remote-path-link-clickable",
            pathLinkEntries().length > 0
          );
        }

        function disposePathLinkEntry(entry) {
          try {
            entry.decoration?.dispose?.();
          } catch (_) {}
          try {
            entry.marker?.dispose?.();
          } catch (_) {}
        }

        function disposePathLinkScope(scope) {
          for (const entry of pathLinkScopes[scope]) disposePathLinkEntry(entry);
          pathLinkScopes[scope] = [];
        }

        function abortPathLinkScope(scope) {
          pathLinkRevisions[scope] += 1;
          const controller = pathLinkAborts[scope];
          if (controller) {
            controller.abort();
            pathLinkAborts[scope] = null;
          }
        }

        // Drop one trigger's underlines and in-flight request, leaving the other
        // triggers alone (ADR-0188 scope ownership).
        function clearPathLinkScope(scope) {
          abortPathLinkScope(scope);
          disposePathLinkScope(scope);
          if (scope === "screen") {
            pathLinkVerifiedScreenSignature = null;
            pathLinkScreenContextDirty = true;
          }
          // A press in flight keeps its own validated path, terminal and lease.
          // Output arriving mid-tap must not swallow the tap the user already
          // started on an underline; the pointerup check still gates it.
          updatePathLinkClickableState();
        }

        function clearPathLinkVisuals() {
          for (const scope of PATH_LINK_SCOPES) disposePathLinkScope(scope);
          pathLinkPress = null;
          terminalHost.classList.remove("remote-path-link-clickable");
          // ADR-0224: every wide reset — terminal/lease switch, disconnect,
          // xterm reset, teardown — takes the chip with it.
          dismissLinkChip();
        }

        // Full reset: terminal/lease switch, disconnect, xterm reset — every
        // scope's coordinates become meaningless at once.
        function clearPathLinkSelection() {
          for (const scope of PATH_LINK_SCOPES) abortPathLinkScope(scope);
          if (pathLinkEvaluationTimer !== null) {
            clearTimeout(pathLinkEvaluationTimer);
            pathLinkEvaluationTimer = null;
          }
          if (pathLinkIdleScanTimer !== null) {
            clearTimeout(pathLinkIdleScanTimer);
            pathLinkIdleScanTimer = null;
          }
          pathLinkVerifiedScreenSignature = null;
          pathLinkScreenContextDirty = true;
          clearPathLinkVisuals();
        }

        function schedulePathLinkSelectionEvaluation(delay = PATH_LINK_SELECTION_DEBOUNCE_MS) {
          // A new selection invalidates the selection underlines and the point
          // underline (never two underlines over one spot), but not the idle
          // screen scan's result.
          clearPathLinkScope("selection");
          clearPathLinkScope("point");
          if (pathLinkEvaluationTimer !== null) {
            clearTimeout(pathLinkEvaluationTimer);
            pathLinkEvaluationTimer = null;
          }
          if (!terminal?.hasSelection?.()) return;
          pathLinkEvaluationTimer = setTimeout(() => {
            pathLinkEvaluationTimer = null;
            evaluatePathLinkSelection();
          }, delay);
        }

        // The screen scan owns "output stopped" (ADR-0188): every write pushes
        // the timer out, but content revalidation owns underline retirement.
        // Keeping valid entries mounted prevents direct-input echo from
        // blinking unrelated file links (ADR-0220).
        function schedulePathLinkIdleScan() {
          abortPathLinkScope("screen");
          if (pathLinkIdleScanTimer !== null) clearTimeout(pathLinkIdleScanTimer);
          pathLinkIdleScanTimer = setTimeout(() => {
            pathLinkIdleScanTimer = null;
            evaluatePathLinkScreen();
          }, REMOTE_PATH_LINK_IDLE_SCAN_DELAY_MS);
        }

        function setVerifiedPathLinks(scope, selections) {
          const previousEntries = pathLinkScopes[scope];
          pathLinkScopes[scope] = [];
          const term = terminal;
          if (!term) {
            for (const entry of previousEntries) disposePathLinkEntry(entry);
            updatePathLinkClickableState();
            return false;
          }

          for (const selection of selections) {
            const reusableIndex = previousEntries.findIndex((entry) =>
              samePathLinkEntry(entry, selection)
            );
            if (reusableIndex >= 0) {
              const reusableEntry = previousEntries.splice(reusableIndex, 1)[0];
              // A marker can move when scrollback trims. Keep its DOM identity,
              // but refresh the stored absolute line to the live scan result.
              reusableEntry.selection = selection;
              pathLinkScopes[scope].push(reusableEntry);
              continue;
            }
            let marker = null;
            try {
              const buffer = term.buffer.active;
              const cursorAbsoluteLine = (buffer.baseY || 0) + (buffer.cursorY || 0);
              const targetAbsoluteLine = selection.bufferLine - 1;
              const offset = Math.trunc(targetAbsoluteLine - cursorAbsoluteLine);
              if (!Number.isFinite(offset)) throw new Error("invalid marker offset");
              marker = term.registerMarker(offset);
              if (!marker) throw new Error("selection line is outside the xterm buffer");
              const decoration = term.registerDecoration({
                marker,
                x: Math.max(0, selection.startCol - 1),
                width: Math.max(1, selection.endCol - selection.startCol + 1),
              });
              if (!decoration) throw new Error("xterm decoration is unavailable");
              pathLinkScopes[scope].push({ selection, marker, decoration });
              const styleDecoration = (element) => {
                element.classList.add("remote-path-link-decoration");
              };
              if (decoration.element) styleDecoration(decoration.element);
              decoration.onRender(styleDecoration);
            } catch (error) {
              try {
                marker?.dispose?.();
              } catch (_) {}
              console.warn("[remotePathLink] decoration failed:", error);
            }
          }
          for (const entry of previousEntries) disposePathLinkEntry(entry);
          updatePathLinkClickableState();
          return pathLinkScopes[scope].length === selections.length;
        }

        function livePathLinkBufferLine(entry) {
          const marker = entry?.marker;
          if (!marker || marker.isDisposed === true || typeof marker.line !== "number") {
            return null;
          }
          return marker.line + 1;
        }

        function samePathLinkEntry(entry, right) {
          const left = entry?.selection;
          const liveBufferLine = livePathLinkBufferLine(entry);
          return Boolean(
            left &&
            right &&
            entry.decoration &&
            entry.decoration.isDisposed !== true &&
            liveBufferLine === right.bufferLine &&
            left.startCol === right.startCol &&
            left.endCol === right.endCol &&
            left.terminalId === right.terminalId &&
            left.leaseId === right.leaseId &&
            left.fileViewerToken === right.fileViewerToken &&
            left.token === right.token &&
            left.path === right.path &&
            left.kind === right.kind
          );
        }

        function evaluatePathLinkSelection() {
          if (pathLinkEvaluationTimer !== null) {
            clearTimeout(pathLinkEvaluationTimer);
            pathLinkEvaluationTimer = null;
          }
          const term = terminal;
          const requestTerminalId = activeTerminalId;
          const requestLeaseId = leaseId;
          const requestFileViewerToken = fileViewerToken;
          abortPathLinkScope("selection");
          const revision = pathLinkRevisions.selection;
          disposePathLinkScope("selection");
          updatePathLinkClickableState();
          if (!term || !requestTerminalId || !requestLeaseId || !requestFileViewerToken) return;
          if (term.modes?.synchronizedOutputMode === true) return;

          const selection = term.getSelection();
          if (!selection || selection.length > REMOTE_PATH_LINK_MAX_SELECTION_LENGTH) return;
          const position = term.getSelectionPosition?.();
          if (!position || position.end.y - position.start.y >= REMOTE_PATH_LINK_MAX_SELECTION_LINES) return;
          const logicalLines = readPathLinkSelection(term.buffer.active, position, selection);
          const selectionLines = logicalLines.map((line) => line.text);
          if (!selectionLines.length || selectionLines.length > REMOTE_PATH_LINK_MAX_SELECTION_LINES) return;
          const foregroundRanges = pathLinkForegroundRanges(logicalLines);
          const abortController = typeof AbortController === "function" ? new AbortController() : null;
          pathLinkAborts.selection = abortController;

          fileViewerFetch("/remote/v1/file-viewer/path-link", {
            method: "POST",
            signal: abortController?.signal,
            leaseId: requestLeaseId,
            fileViewerToken: requestFileViewerToken,
            body: {
              terminalId: requestTerminalId,
              mode: "selection",
              lines: selectionLines,
              ...(foregroundRanges.length ? { foregroundRanges } : {}),
            },
          })
            .then((data) => {
              const currentPosition = term.getSelectionPosition?.();
              if (
                revision !== pathLinkRevisions.selection ||
                activeTerminalId !== requestTerminalId ||
                leaseId !== requestLeaseId ||
                fileViewerToken !== requestFileViewerToken ||
                terminal !== term ||
                term.modes?.synchronizedOutputMode === true ||
                term.getSelection() !== selection ||
                !currentPosition
              ) {
                return;
              }
              if (data.valid !== true || !Array.isArray(data.matches)) {
                clearPathLinkScope("selection");
                return;
              }
              if (data.matches.length === 0 || data.matches.length > REMOTE_PATH_LINK_MAX_SELECTION_MATCHES) {
                clearPathLinkScope("selection");
                return;
              }
              const matches = data.matches.filter((match) =>
                isValidPathLinkMatch(match, selectionLines)
              );
              if (matches.length === 0) {
                clearPathLinkScope("selection");
                return;
              }
              // Resize/reflow and scrollback trim can move a still-identical
              // selection while the bridge performs its filesystem stat. Use
              // the live xterm coordinates, never the pre-request snapshot.
              const liveLines = readPathLinkSelection(term.buffer.active, currentPosition, selection);
              if (liveLines.length !== logicalLines.length || liveLines.some((line, index) =>
                pathLinkLineSignature(line) !== pathLinkLineSignature(logicalLines[index]))) return;
              const frame = new Map();
              const selections = matches.flatMap((match) => {
                const parts = mapPathLinkParts(liveLines[match.lineIndex], { ...match, text: match.token });
                if (!pathLinkPartsCurrent(term.buffer.active, parts, 0, frame)) return [];
                return parts.map((part) => ({
                  ...part, pathParts: parts,
                  terminalId: requestTerminalId, leaseId: requestLeaseId,
                  fileViewerToken: requestFileViewerToken,
                  path: match.path, kind: match.kind === "directory" ? "directory" : "file",
                }));
              });
              setVerifiedPathLinks("selection", selections);
            })
            .catch(() => {
              if (revision === pathLinkRevisions.selection) clearPathLinkScope("selection");
            })
            .finally(() => {
              if (pathLinkAborts.selection === abortController) pathLinkAborts.selection = null;
            });
        }

        function isValidPathLinkMatch(match, lines) {
          return Boolean(
            match &&
            typeof match.token === "string" &&
            match.token &&
            typeof match.path === "string" &&
            match.path &&
            Number.isSafeInteger(match.lineIndex) &&
            match.lineIndex >= 0 &&
            match.lineIndex < lines.length &&
            Number.isSafeInteger(match.startIndex) &&
            Number.isSafeInteger(match.endIndex) &&
            match.startIndex >= 0 &&
            match.endIndex > match.startIndex &&
            lines[match.lineIndex]?.slice(match.startIndex, match.endIndex) === match.token
          );
        }

        // Logical text goes to the host; physical cell maps stay on this surface.
        // Validate every part before applying the response as one complete set.
        function requestLineScopedPathLinks(
          scope,
          logicalLines,
          caret,
          maxMatches,
          onApplied
        ) {
          const term = terminal;
          const requestTerminalId = activeTerminalId;
          const requestLeaseId = leaseId;
          const requestFileViewerToken = fileViewerToken;
          abortPathLinkScope(scope);
          const revision = pathLinkRevisions[scope];
          if (!term || !requestTerminalId || !requestLeaseId || !requestFileViewerToken) return;
          const lines = logicalLines.map((line) => line.text);
          const body = { terminalId: requestTerminalId, mode: scope, lines };
          const foregroundRanges = pathLinkForegroundRanges(logicalLines, caret);
          if (foregroundRanges.length) body.foregroundRanges = foregroundRanges;
          if (caret) body.caret = caret;
          const abortController = typeof AbortController === "function" ? new AbortController() : null;
          pathLinkAborts[scope] = abortController;

          fileViewerFetch("/remote/v1/file-viewer/path-link", {
            method: "POST",
            signal: abortController?.signal,
            leaseId: requestLeaseId,
            fileViewerToken: requestFileViewerToken,
            body,
          })
            .then((data) => {
              if (
                revision !== pathLinkRevisions[scope] ||
                activeTerminalId !== requestTerminalId ||
                leaseId !== requestLeaseId ||
                fileViewerToken !== requestFileViewerToken ||
                terminal !== term ||
                term.modes?.synchronizedOutputMode === true
              ) {
                return;
              }
              if (
                data.valid !== true ||
                !Array.isArray(data.matches) ||
                data.matches.length === 0 ||
                data.matches.length > maxMatches
              ) {
                clearPathLinkScope(scope);
                return;
              }
              const selections = [];
              const frame = new Map();
              for (const match of data.matches) {
                if (!isValidPathLinkMatch(match, lines)) { clearPathLinkScope(scope); return; }
                const requestedLine = logicalLines[match.lineIndex];
                const liveLine = readPathLinkLineAt(term.buffer.active, requestedLine.points[0].row, frame);
                if (!liveLine || pathLinkLineSignature(liveLine) !== pathLinkLineSignature(requestedLine)) {
                  clearPathLinkScope(scope);
                  return;
                }
                const parts = mapPathLinkParts(requestedLine, { ...match, text: match.token });
                if (!pathLinkPartsCurrent(term.buffer.active, parts, 0, frame)) { clearPathLinkScope(scope); return; }
                selections.push(...parts.map((part) => ({
                  ...part, pathParts: parts,
                  terminalId: requestTerminalId, leaseId: requestLeaseId,
                  fileViewerToken: requestFileViewerToken,
                  path: match.path, kind: match.kind === "directory" ? "directory" : "file",
                })));
              }
              if (!setVerifiedPathLinks(scope, selections)) {
                // A partially installed set has no verified signature and must
                // not leave a subset clickable (ADR-0220).
                clearPathLinkScope(scope);
                return;
              }
              onApplied?.();
            })
            .catch(() => {
              if (revision === pathLinkRevisions[scope]) clearPathLinkScope(scope);
            })
            .finally(() => {
              if (pathLinkAborts[scope] === abortController) pathLinkAborts[scope] = null;
            });
        }

        // A tap (or a desktop-mode click) on plain text: validate just the token
        // under that cell. The tap that follows on the underline opens it.
        function queuePathLinkPointEvaluation(point) {
          // xterm finalizes selection in its document mouseup, and that clears
          // the point scope. Run after that task so the underline survives.
          setTimeout(() => evaluatePathLinkPoint(point), 0);
        }

        function evaluatePathLinkPoint(point) {
          clearPathLinkScope("point");
          const term = terminal;
          if (!term || !activeTerminalId || !leaseId || !fileViewerToken) return;
          if (term.modes?.synchronizedOutputMode === true) return;
          // A live selection owns discovery. A double-click's second release
          // arrives after the word selection exists, and two underlines over
          // one cell is what scope ownership forbids (ADR-0188).
          if (term.hasSelection?.()) return;
          // Already underlined: that spot has a click target, nothing to parse.
          if (pathLinkAtPoint(point.clientX, point.clientY)) return;
          const coords = touchCellCoords(term, point);
          if (!coords) return;
          const lines = readPathLinkLines(term.buffer.active,
            coords.y - PATH_LINK_CONTEXT_ROWS, coords.y + PATH_LINK_CONTEXT_ROWS + 1);
          const line = lines.find((line) => line.points.some((p) => p.row === coords.y));
          if (!line) return;
          const caretIndex = line.points.findIndex((p) => p.row === coords.y && p.col <= coords.x + 1 && coords.x + 1 <= p.endCol);
          if (caretIndex < 0) return;
          requestLineScopedPathLinks("point", [line], { lineIndex: 0, index: caretIndex }, 1);
        }

        function readPathLinkScreenLines(term) {
          const buffer = term.buffer?.active;
          if (!buffer) return null;
          const baseLine = Math.max(0, (buffer.viewportY || 0) - PATH_LINK_CONTEXT_ROWS);
          const end = (buffer.viewportY || 0) + (term.rows || 0) + PATH_LINK_CONTEXT_ROWS;
          const logicalLines = readPathLinkLines(buffer, baseLine, end);
          const lines = logicalLines.map((line) => line.text);
          return lines.some((text) => text.length > 0) ? { baseLine, lines, logicalLines } : null;
        }

        function evaluatePathLinkScreen() {
          const term = terminal;
          if (!term || !activeTerminalId || !leaseId || !fileViewerToken) {
            clearPathLinkScope("screen");
            return;
          }
          // DEC 2026 freezes the rendered frame while xterm's buffer keeps
          // advancing through an intermediate repaint. Never compare link text
          // with that unrendered buffer. Keep polling so xterm's safety timeout
          // also reaches one stable-frame validation when no closing write
          // callback arrives (ADR-0220; terminal flicker reference).
          if (term.modes?.synchronizedOutputMode === true) {
            schedulePathLinkIdleScan();
            return;
          }
          revalidatePathLinkScopes();
          // A live selection owns discovery while it exists. If output dirtied
          // the server-owned resolution context, fail closed now; selection
          // change re-arms discovery when the user releases it (ADR-0220).
          if (term.hasSelection?.()) {
            if (pathLinkScreenContextDirty) clearPathLinkScope("screen");
            return;
          }
          const screen = readPathLinkScreenLines(term);
          if (!screen) {
            pathLinkVerifiedScreenSignature = null;
            clearPathLinkScope("screen");
            return;
          }
          const signature = JSON.stringify(screen.logicalLines);
          // Duplicate idle evaluations with no intervening physical write keep
          // the verified decoration set without another filesystem batch. A
          // write dirties the server-owned context even when cells stay equal,
          // because an invisible OSC 7 may have changed CWD (ADR-0220).
          if (
            !pathLinkScreenContextDirty &&
            signature === pathLinkVerifiedScreenSignature &&
            pathLinkScopes.screen.length > 0
          ) {
            return;
          }
          requestLineScopedPathLinks(
            "screen",
            screen.logicalLines,
            null,
            REMOTE_PATH_LINK_MAX_SCREEN_CANDIDATES,
            () => {
              pathLinkVerifiedScreenSignature = signature;
              pathLinkScreenContextDirty = false;
            }
          );
        }

        /**
         * Drop underlines whose text no longer sits on those cells (ADR-0188,
         * the desktop `revalidate()` contract). An app repainting a row in
         * place leaves the marker — and the decoration — alive, so a tap would
         * open a path the screen no longer shows. Returns before touching the
         * buffer when nothing is drawn.
         */
        function revalidatePathLinkScopes() {
          // ADR-0224: the chip shares this stable frame's judgment, and a URL
          // chip has no scope entry to be found below — judge it first.
          revalidateLinkChip();
          if (!PATH_LINK_SCOPES.some((scope) => pathLinkScopes[scope].length > 0)) return;
          if (!terminal) return;
          let dropped = 0;
          const frame = new Map();
          for (const scope of PATH_LINK_SCOPES) {
            const kept = [];
            let scopeDropped = 0;
            for (const entry of pathLinkScopes[scope]) {
              if (pathLinkEntryStillOnScreen(entry, frame)) {
                kept.push(entry);
                continue;
              }
              try {
                entry.decoration?.dispose?.();
              } catch (_) {}
              try {
                entry.marker?.dispose?.();
              } catch (_) {}
              dropped += 1;
              scopeDropped += 1;
            }
            pathLinkScopes[scope] = kept;
            if (scope === "screen" && scopeDropped > 0) {
              pathLinkVerifiedScreenSignature = null;
              pathLinkScreenContextDirty = true;
            }
          }
          if (dropped > 0) updatePathLinkClickableState();
        }

        /**
         * The marker is the live line number (xterm moves it as the scrollback
         * trims), so it wins over the line the range was created from.
         */
        function pathLinkEntryStillOnScreen(entry, frame) {
          const bufferLine = livePathLinkBufferLine(entry);
          if (bufferLine === null) return false;
          if (entry.selection.pathParts) return pathLinkPartsCurrent(terminal.buffer.active,
            entry.selection.pathParts, bufferLine - entry.selection.bufferLine, frame);
          const line = terminal?.buffer?.active?.getLine?.(bufferLine - 1);
          if (!line) return false;
          const { text, columns } = reconstructRemoteLinkLine(line);
          const offset = columns.indexOf(entry.selection.startCol);
          if (offset < 0) return false;
          return text.slice(offset, offset + entry.selection.token.length) === entry.selection.token;
        }

        function pathLinkAtPoint(clientX, clientY) {
          for (const entry of pathLinkEntries()) {
            const element = entry.decoration?.element;
            if (!element || !element.isConnected) continue;
            const bufferLine = livePathLinkBufferLine(entry);
            if (bufferLine === null) continue;
            const rect = element.getBoundingClientRect();
            if (
              clientX >= rect.left &&
              clientX <= rect.right &&
              clientY >= rect.top &&
              clientY <= rect.bottom
            ) return movePathLinkCapture(entry.selection, bufferLine);
          }
          return null;
        }

        function handlePathLinkPointerDown(event) {
          pathLinkPress = null;
          if (event.button !== 0 || event.isPrimary === false) return;
          // ADR-0224: the chip floats over the terminal at absolute coordinates
          // and `pathLinkAtPoint` is a rect test that ignores z-order, so a chip
          // button drawn just below the tap can sit on the *next* row's
          // underline. Arming that underline here would let the window-capture
          // pointerup fire before the chip's own click — opening a viewer the
          // user never asked for, or swapping the chip target out from under the
          // button that was pressed. A tap that started inside the chip is the
          // chip's, full stop.
          if (linkChipContains(event.target)) return;
          const current = pathLinkAtPoint(event.clientX, event.clientY);
          // Remember the press even off an underline: a mouse click on plain
          // text is a `point` trigger (touch goes through handleTouchTap).
          pathLinkPress = {
            ...(current || {}),
            onLink: current !== null,
            pointerType: event.pointerType,
            pointerId: event.pointerId,
            clientX: event.clientX,
            clientY: event.clientY,
          };
        }

        function handlePathLinkPointerUp(event) {
          const press = pathLinkPress;
          pathLinkPress = null;
          if (!press || press.pointerId !== event.pointerId) return;
          const moved =
            Math.abs(event.clientX - press.clientX) > PATH_LINK_CLICK_SLOP_PX ||
            Math.abs(event.clientY - press.clientY) > PATH_LINK_CLICK_SLOP_PX;
          if (moved) return;
          if (!press.onLink) {
            // Touch taps are routed by handleTouchTap so a link activation or a
            // multi-tap selection is not also parsed as a point trigger.
            if (press.pointerType === "touch" || press.pointerType === "pen") return;
            queuePathLinkPointEvaluation({ clientX: event.clientX, clientY: event.clientY });
            return;
          }
          if (
            activeTerminalId !== press.terminalId ||
            leaseId !== press.leaseId ||
            fileViewerToken !== press.fileViewerToken ||
            terminal?.modes?.synchronizedOutputMode === true ||
            (press.pathParts && !pathLinkPartsCurrent(terminal.buffer.active, press.pathParts))
          ) {
            return;
          }
          // ADR-0224 `chip` mode: the tap opens nothing and arms a chip instead.
          if (remoteLinkActivation("path") === "chip") {
            showLinkChipForPathLink(press, { clientX: event.clientX, clientY: event.clientY });
            return;
          }
          // A directory link opens as an explorer listing, a file link renders
          // (ADR-0198). Desktop routes directories to cwd propagation instead,
          // but Remote has no local explorer pane to propagate into.
          if (press.kind === "directory") {
            openFileExplorerOverlay({ path: press.path });
          } else {
            openFileViewerOverlay(press.path);
          }
        }

        function handlePathLinkPointerCancel(event) {
          if (pathLinkPress?.pointerId === event.pointerId) pathLinkPress = null;
        }

        function handlePathLinkMouseMove(event) {
          terminalHost.classList.toggle(
            "remote-path-link-clickable",
            pathLinkAtPoint(event.clientX, event.clientY) !== null
          );
        }

        // --- Link action chip (ADR-0224) -----------------------------------
        // `chip` activation turns a tap on a link into "arm, then execute": the
        // tap opens nothing and puts a small chip beside the link, and only the
        // chip's button runs the action. Discovery (underlines, point/screen
        // scans) is never gated — in either mode.
        //
        // The chip carries no host-process action and no cwd propagation. It is
        // a different presentation of the actions Remote already has, not a new
        // execution surface (ADR-0045). The host owns both mode settings and
        // ships them in the navigation payload (same path as ADR-0218).

        const LINK_CHIP_GAP_PX = 6;
        const LINK_CHIP_EDGE_PX = 4;

        let linkChipTarget = null;
        let linkChipElement = null;

        function remoteLinkActivation(kind) {
          const value =
            kind === "url"
              ? navigationState?.urlLinkActivation
              : navigationState?.pathLinkActivation;
          return value === "chip" ? "chip" : "immediate";
        }

        function linkChipActions(kind) {
          if (kind === "url") return ["browser", "copy"];
          if (kind === "directory") return ["explorer", "copy"];
          return ["viewer", "copy"];
        }

        function linkChipActionLabel(action, kind) {
          if (action === "browser") return t("Open in browser");
          if (action === "explorer") return t("Open explorer");
          if (action === "viewer") return t("Open viewer");
          return kind === "url" ? t("Copy URL") : t("Copy path");
        }

        function ensureLinkChipElement() {
          if (linkChipElement) return linkChipElement;
          const el = document.createElement("div");
          el.className = "remote-link-chip";
          el.hidden = true;
          // The chip owns its own taps: reaching the terminal would start a
          // selection and trip the outside-tap dismissal on the way.
          el.addEventListener("pointerdown", (event) => event.stopPropagation());
          el.addEventListener("click", (event) => {
            const button = event.target?.closest?.("[data-link-chip-action]");
            if (!button) return;
            event.preventDefault();
            event.stopPropagation();
            runLinkChipAction(button.dataset.linkChipAction);
          });
          terminalHost.append(el);
          linkChipElement = el;
          return el;
        }

        function linkChipContains(node) {
          return Boolean(linkChipElement && node instanceof Node && linkChipElement.contains(node));
        }

        function dismissLinkChip() {
          const previous = linkChipTarget;
          linkChipTarget = null;
          if (linkChipElement) linkChipElement.hidden = true;
          // The marker only exists to follow this chip's row — retire it with it.
          try {
            previous?.marker?.dispose?.();
          } catch (_) {}
        }

        /**
         * A marker follows the target row as the scrollback trims, exactly as an
         * underline's marker does (`livePathLinkBufferLine`). Without it the chip
         * would re-check a frozen absolute line while the underline re-checks the
         * live one, and the two would judge different rows — the very split
         * ADR-0224 §3 ("the chip shares the underline's lifetime") forbids.
         */
        function registerLinkChipMarker(bufferLine) {
          const term = terminal;
          if (!term || !(bufferLine >= 1)) return null;
          try {
            const buffer = term.buffer.active;
            const cursorAbsoluteLine = (buffer.baseY || 0) + (buffer.cursorY || 0);
            const offset = Math.trunc(bufferLine - 1 - cursorAbsoluteLine);
            if (!Number.isFinite(offset)) return null;
            return term.registerMarker(offset) || null;
          } catch (_) {
            return null;
          }
        }

        // One chip at a time: a new activation replaces the previous one.
        function showLinkChip(target, point) {
          const actions = linkChipActions(target.kind);
          if (actions.length === 0) return;
          const el = ensureLinkChipElement();
          // Replacing is dismissing: retire the outgoing chip's marker first.
          dismissLinkChip();
          linkChipTarget = { ...target, marker: registerLinkChipMarker(target.bufferLine) };
          el.replaceChildren(
            ...actions.map((action) => {
              const button = document.createElement("button");
              button.type = "button";
              button.className = "remote-link-chip-action";
              button.dataset.linkChipAction = action;
              setRemoteText(button, linkChipActionLabel(action, target.kind));
              return button;
            })
          );
          el.hidden = false;
          positionLinkChip(el, point);
        }

        // Below the tap by default (the finger is on the link), flipped above
        // when the bottom edge has no room, clamped inside the host either way.
        function positionLinkChip(el, point) {
          const hostRect = terminalHost.getBoundingClientRect();
          const width = el.offsetWidth;
          const height = el.offsetHeight;
          let top = point.clientY - hostRect.top + LINK_CHIP_GAP_PX;
          if (top + height > hostRect.height - LINK_CHIP_EDGE_PX) {
            top = point.clientY - hostRect.top - height - LINK_CHIP_GAP_PX;
          }
          if (top < LINK_CHIP_EDGE_PX) top = LINK_CHIP_EDGE_PX;
          let left = point.clientX - hostRect.left;
          const maxLeft = hostRect.width - width - LINK_CHIP_EDGE_PX;
          if (left > maxLeft) left = maxLeft;
          if (left < LINK_CHIP_EDGE_PX) left = LINK_CHIP_EDGE_PX;
          el.style.top = `${Math.round(top)}px`;
          el.style.left = `${Math.round(left)}px`;
        }

        function runLinkChipAction(action) {
          const target = linkChipTarget;
          if (!target || !action) return;
          if (target.pathParts && terminal?.modes?.synchronizedOutputMode === true) return;
          const current = !target.pathParts || linkChipTokenStillOnScreen(target);
          dismissLinkChip();
          if (!current) return;
          if (action === "copy") {
            writeClipboardText(target.value).catch((err) =>
              setStatus(tr`Copy failed: ${err.message || err}`, true)
            );
            return;
          }
          if (action === "browser") {
            // ADR-0162 unchanged: the same validated opener and the same native
            // bridge, only reached after the user picked the action.
            openRemoteUrl(target.value);
            return;
          }
          // The capability that validated this path must still be the live one —
          // a lease or terminal switch between the tap and the chip's button
          // must not open a path from another pane.
          if (
            activeTerminalId !== target.terminalId ||
            leaseId !== target.leaseId ||
            fileViewerToken !== target.fileViewerToken
          ) return;
          if (action === "explorer") {
            openFileExplorerOverlay({ path: target.value });
            return;
          }
          if (action === "viewer") openFileViewerOverlay(target.value);
        }

        /**
         * The chip's current 1-based buffer line. The marker wins when it is
         * alive (the underline rule), and a disposed marker means the coordinate
         * itself is gone — the same fail-closed answer `pathLinkEntryStillOnScreen`
         * gives. Only a chip that never got a marker falls back to its capture.
         */
        function liveLinkChipBufferLine(target) {
          if (!target) return null;
          const marker = target.marker;
          if (marker) {
            if (marker.isDisposed === true || typeof marker.line !== "number") return null;
            return marker.line + 1;
          }
          return target.bufferLine >= 1 ? target.bufferLine : null;
        }

        function linkChipTokenStillOnScreen(target) {
          const bufferLine = liveLinkChipBufferLine(target);
          if (bufferLine === null) return false;
          if (target.pathParts) return pathLinkPartsCurrent(terminal.buffer.active,
            target.pathParts, bufferLine - target.bufferLine);
          const line = terminal?.buffer?.active?.getLine?.(bufferLine - 1);
          if (!line) return false;
          const { text, columns } = reconstructRemoteLinkLine(line);
          const offset = columns.indexOf(target.startCol);
          if (offset < 0) return false;
          return text.slice(offset, offset + target.token.length) === target.token;
        }

        // The chip's lifetime is the underline's lifetime — the same stable-frame
        // judgment (ADR-0220), not a rule of its own. A URL has no underline
        // entry, so the capture taken when the chip opened stands in for it.
        function revalidateLinkChip() {
          if (!linkChipTarget) return;
          if (linkChipTokenStillOnScreen(linkChipTarget)) return;
          dismissLinkChip();
        }

        function handleLinkChipKeyDown(event) {
          if (!linkChipTarget || event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          dismissLinkChip();
        }

        function handleLinkChipOutsidePointerDown(event) {
          if (!linkChipTarget) return;
          if (linkChipContains(event.target)) return;
          dismissLinkChip();
        }

        // A validated underline tap in `chip` mode. The press already captured
        // the entry's (line, columns, token), so the chip re-uses that instead
        // of holding a decoration this very tap's selection change may dispose.
        function showLinkChipForPathLink(press, point) {
          showLinkChip(
            {
              kind: press.kind === "directory" ? "directory" : "file",
              value: press.path,
              bufferLine: press.bufferLine,
              startCol: press.startCol,
              endCol: press.endCol,
              token: press.token,
              pathParts: press.pathParts,
              terminalId: press.terminalId,
              leaseId: press.leaseId,
              fileViewerToken: press.fileViewerToken,
            },
            point
          );
        }

        // Every URL activation path (OSC 8 linkHandler, WebLinksAddon plain
        // text, the `#123` provider) goes through this one gate.
        function activateRemoteUrlLink(uri, event, range) {
          if (remoteLinkActivation("url") !== "chip") {
            openRemoteUrl(uri);
            return;
          }
          const point = event
            ? { clientX: event.clientX, clientY: event.clientY }
            : { clientX: 0, clientY: 0 };
          const target = captureUrlLinkChipTarget(uri, point, range);
          // No capture, no chip — opening nothing is the fail-closed side of
          // "arm, don't execute" (see captureUrlLinkChipTarget).
          if (!target) return;
          showLinkChip(target, point);
        }

        /**
         * Returns null when the cell range cannot be pinned down. WebLinksAddon
         * hands over no range, so the URL is found again on the tapped row; when
         * the on-screen text differs from the resolved uri (a row-wrapped link,
         * say) that search fails. Capturing the single tapped cell instead would
         * make any row that happens to show that one character pass the liveness
         * re-check, keeping the chip alive over a repaint that erased the URL. A
         * missing chip is the honest outcome — the tap executes nothing either
         * way, which is exactly what `chip` mode promises.
         */
        function captureUrlLinkChipTarget(uri, point, range) {
          const term = terminal;
          let bufferLine = range?.start?.y ?? 0;
          let startCol = range?.start?.x ?? 1;
          let endCol = range?.end?.x ?? term?.cols ?? 1;
          const coords = term ? touchCellCoords(term, point) : null;
          if (coords) {
            const tappedLine = coords.y + 1; // 1-based buffer line
            const column = coords.x + 1;
            if (range) {
              // A link wrapped across rows keeps only the row that was tapped.
              if (tappedLine >= range.start.y && tappedLine <= range.end.y) {
                bufferLine = tappedLine;
                startCol = tappedLine === range.start.y ? range.start.x : 1;
                endCol = tappedLine === range.end.y ? range.end.x : term.cols;
              }
            } else {
              // WebLinksAddon hands over no range — find the URL on the row.
              const found = findRemoteTokenCellRange(term, tappedLine, uri, column);
              if (!found) return null;
              bufferLine = tappedLine;
              startCol = found.startCol;
              endCol = found.endCol;
            }
          } else if (!range) {
            // Neither coordinates nor a range — nothing to re-check later.
            return null;
          }
          const token = readRemoteCellRangeText(term, bufferLine, startCol, endCol);
          if (token.length === 0) return null;
          return { kind: "url", value: uri, bufferLine, startCol, endCol, token };
        }

        function findRemoteTokenCellRange(term, bufferLine, token, column) {
          const line = term?.buffer?.active?.getLine?.(bufferLine - 1);
          if (!line || !token) return null;
          const { text, columns, endColumns } = reconstructRemoteLinkLine(line);
          let from = 0;
          for (;;) {
            const offset = text.indexOf(token, from);
            if (offset < 0) return null;
            const startCol = columns[offset];
            const endCol = endColumns[offset + token.length - 1];
            if (
              startCol !== undefined &&
              endCol !== undefined &&
              column >= startCol &&
              column <= endCol
            ) {
              return { startCol, endCol };
            }
            from = offset + 1;
          }
        }

        function readRemoteCellRangeText(term, bufferLine, startCol, endCol) {
          const line = bufferLine >= 1 ? term?.buffer?.active?.getLine?.(bufferLine - 1) : null;
          if (!line) return "";
          const { text, columns, endColumns } = reconstructRemoteLinkLine(line);
          let out = "";
          for (let offset = 0; offset < text.length; offset += 1) {
            if (columns[offset] >= startCol && endColumns[offset] <= endCol) out += text[offset];
          }
          return out;
        }
        // --- end Link action chip ------------------------------------------

        function loadPreferredInputMode() {
          try {
            const stored = localStorage.getItem(inputModeKey);
            if (stored === "direct" || stored === "composer") return stored;
          } catch (_) {}
          return "composer";
        }

        function savePreferredInputMode(mode) {
          try {
            localStorage.setItem(inputModeKey, mode);
          } catch (_) {}
        }

        // Surface-local toggles default ON; only an explicit "0" turns them off.
        function loadLocalToggle(key) {
          try {
            return localStorage.getItem(key) !== "0";
          } catch (_) {
            return true;
          }
        }

        function loadRightSwipeView() {
          try {
            const value = localStorage.getItem(rightSwipeViewKey);
            return ["github", "worktrees", "memo", "quickTerminal"].includes(value) ? value : "files";
          } catch (_) {
            return "files";
          }
        }

        function loadToolSwipeRightAction() {
          try { return normalizeToolSwipeRightAction(localStorage.getItem(toolSwipeRightActionKey)); }
          catch { return "close"; }
        }

        function saveRightSwipeView(value) {
          rightSwipeView = ["github", "worktrees", "memo", "quickTerminal"].includes(value) ? value : "files";
          try {
            localStorage.setItem(rightSwipeViewKey, rightSwipeView);
          } catch (_) {}
          rightSwipeViewSelect.value = rightSwipeView;
        }

        function normalizeComposerHiddenAgentInputLines(value, fallback) {
          const parsed = Number(value);
          if (!Number.isFinite(parsed)) return fallback;
          return Math.max(
            COMPOSER_HIDDEN_AGENT_INPUT_LINES_MIN,
            Math.min(COMPOSER_HIDDEN_AGENT_INPUT_LINES_MAX, Math.round(parsed)),
          );
        }

        function loadComposerHiddenAgentInputLines() {
          try {
            const stored = JSON.parse(localStorage.getItem(composerHiddenAgentInputLinesKey) || "{}");
            return Object.fromEntries(
              Object.entries(DEFAULT_COMPOSER_HIDDEN_AGENT_INPUT_LINES).map(([agent, fallback]) => [
                agent,
                normalizeComposerHiddenAgentInputLines(stored?.[agent], fallback),
              ]),
            );
          } catch (_) {
            return { ...DEFAULT_COMPOSER_HIDDEN_AGENT_INPUT_LINES };
          }
        }

        function saveComposerHiddenAgentInputLines() {
          try {
            localStorage.setItem(
              composerHiddenAgentInputLinesKey,
              JSON.stringify(composerHiddenAgentInputLines),
            );
          } catch (_) {}
        }

        function setComposerHiddenAgentInputLines(agent, value) {
          const fallback = DEFAULT_COMPOSER_HIDDEN_AGENT_INPUT_LINES[agent];
          if (!Number.isInteger(fallback)) return fallback;
          const next = normalizeComposerHiddenAgentInputLines(value, fallback);
          composerHiddenAgentInputLines = { ...composerHiddenAgentInputLines, [agent]: next };
          saveComposerHiddenAgentInputLines();
          return next;
        }

        function hiddenComposerAgentInputLines(agent) {
          const fallback = DEFAULT_COMPOSER_HIDDEN_AGENT_INPUT_LINES[agent];
          if (!Number.isInteger(fallback)) return null;
          return normalizeComposerHiddenAgentInputLines(composerHiddenAgentInputLines[agent], fallback);
        }

        function hiddenComposerAgentInputLineEntries() {
          return Object.keys(DEFAULT_COMPOSER_HIDDEN_AGENT_INPUT_LINES).map((agent) => [
            agent,
            hiddenComposerAgentInputLines(agent),
          ]);
        }

        function saveLocalToggle(key, enabled) {
          try {
            localStorage.setItem(key, enabled ? "1" : "0");
          } catch (_) {}
        }

        // Composer history sharing scope (ADR-0055). Same three values as the
        // desktop setting; the scope CHOICE is configuration so it may live in
        // localStorage, while the recalled text never does. Remote has no way to
        // read the host settings.json, so this is surface-local by contract.
        function loadComposerHistoryScope() {
          try {
            const stored = localStorage.getItem(composerHistoryScopeStorageKey);
            return COMPOSER_HISTORY_SCOPES.includes(stored)
              ? stored
              : DEFAULT_COMPOSER_HISTORY_SCOPE;
          } catch (_) {
            return DEFAULT_COMPOSER_HISTORY_SCOPE;
          }
        }

        function saveComposerHistoryScope(scope) {
          try {
            localStorage.setItem(composerHistoryScopeStorageKey, scope);
          } catch (_) {}
        }

        // --- Runtime-only sent-input history (issues #504 / #505, ADR-0055) ---
        // readComposerHistory/pushComposerHistory only ever touch the in-memory
        // Map; there is deliberately no persistence path for this text.
        //
        // The single bucket-key derivation point: a read and a write disagreeing
        // here would silently split the history. A "workspace" scope with no
        // resolvable workspace (dock terminals are app-global) falls back to the
        // terminal's own bucket — unknown membership never widens sharing.
        function composerHistoryBucketKey(terminalId = activeTerminalId) {
          if (!terminalId) return null;
          if (composerHistoryScope === "global") return "global";
          if (composerHistoryScope === "workspace") {
            const workspaceId = terminalInfoById.get(terminalId)?.workspaceId;
            if (workspaceId) return "ws:" + workspaceId;
          }
          return "pane:" + terminalId;
        }

        function readComposerHistory(terminalId = activeTerminalId) {
          const bucket = composerHistoryBucketKey(terminalId);
          if (!bucket) return [];
          return composerHistoryByScopeKey.get(bucket) || [];
        }

        function pushComposerHistory(terminalId, text) {
          const bucket = composerHistoryBucketKey(terminalId);
          if (!bucket || !text) return;
          const list = composerHistoryByScopeKey.get(bucket) || [];
          if (list[list.length - 1] === text) return;
          list.push(text);
          if (list.length > MAX_COMPOSER_HISTORY) {
            list.splice(0, list.length - MAX_COMPOSER_HISTORY);
          }
          composerHistoryByScopeKey.set(bucket, list);
        }

        // Most-recent-first, de-duplicated, blank-skipping view of the history
        // for the Tab recall popup. Ported from the desktop
        // selectComposerHistoryEntries (terminal-input-composer-state.ts).
        function selectComposerHistoryEntries(history, max = DEFAULT_COMPOSER_HISTORY_POPUP_ITEMS) {
          if (max <= 0) return [];
          const seen = new Set();
          const entries = [];
          for (let i = history.length - 1; i >= 0; i -= 1) {
            const entry = history[i];
            if (!entry || seen.has(entry)) continue;
            seen.add(entry);
            entries.push(entry);
            if (entries.length >= max) break;
          }
          return entries;
        }

        // As-you-type suggestions: most-recent-first, de-duplicated, prefix
        // (case-insensitive), skipping blanks and the exact query. Ported from
        // the desktop selectComposerAutocompleteSuggestions.
        function selectComposerAutocompleteSuggestions(
          history,
          query,
          max = DEFAULT_COMPOSER_AUTOCOMPLETE_ITEMS,
          starredEntries = []
        ) {
          if (max <= 0 || query.length === 0) return [];
          const needle = query.toLowerCase();
          const seen = new Set();
          const entries = [];
          const consider = (value, label, send) => {
            if (!value || seen.has(value)) return false;
            if (value === query && !send) return false;
            const valueMatch = value.toLowerCase().startsWith(needle);
            const normalizedLabel = label.trim();
            const labelMatch =
              normalizedLabel.length > 0 && normalizedLabel.toLowerCase().startsWith(needle);
            if (!valueMatch && !labelMatch) return false;
            seen.add(value);
            entries.push({ value, label, send });
            return entries.length >= max;
          };
          const starred = normalizeComposerStarredEntries(starredEntries);
          for (let i = starred.length - 1; i >= 0; i -= 1) {
            const entry = starred[i];
            if (consider(entry.value, entry.label, entry.send)) return entries;
          }
          for (let i = history.length - 1; i >= 0; i -= 1) {
            if (consider(history[i] || "", "", false)) return entries;
          }
          return entries;
        }

        function currentInputMode(terminalId = activeTerminalId) {
          if (!terminalId) return preferredInputMode;
          if (!inputModeByTerminalId.has(terminalId)) {
            inputModeByTerminalId.set(terminalId, preferredInputMode);
          }
          return inputModeByTerminalId.get(terminalId);
        }

        function composerDraft(terminalId = activeTerminalId) {
          if (!terminalId) return null;
          if (!composerDraftByTerminalId.has(terminalId)) {
            composerDraftByTerminalId.set(terminalId, { text: "", revision: 0, inFlight: null });
          }
          return composerDraftByTerminalId.get(terminalId);
        }

        // --- Composer recall UI (issues #504 / #505) ---
        // The Tab popup needs an EMPTY focused draft; autocomplete needs a
        // NON-empty draft. That split makes the two lists mutually exclusive by
        // construction, so they never fight for the same keys or screen space.
        function currentComposerHistoryEntries() {
          if (!composerHistoryPopupEnabled) return [];
          const draft = composerDraft();
          if (!draft || draft.text.length !== 0) return [];
          return selectComposerHistoryEntries(
            readComposerHistory(),
            DEFAULT_COMPOSER_HISTORY_POPUP_ITEMS
          );
        }

        function currentComposerSuggestions() {
          if (!composerAutocompleteEnabled) return [];
          const draft = composerDraft();
          if (!draft || draft.text.length === 0) return [];
          return selectComposerAutocompleteSuggestions(
            readComposerHistory(),
            draft.text,
            DEFAULT_COMPOSER_AUTOCOMPLETE_ITEMS,
            composerStarredEntries
          );
        }

        function resetComposerSuggestions() {
          composerHistoryOpen = false;
          composerHistoryIndex = 0;
          composerAutocompleteDismissed = false;
          composerAutocompleteIndex = -1;
        }

        function dismissComposerAutocomplete() {
          composerAutocompleteDismissed = true;
          composerAutocompleteIndex = -1;
        }

        function dismissVisibleComposerSuggestions() {
          const historyVisible =
            composerHistoryOpen && currentComposerHistoryEntries().length > 0;
          const autocompleteVisible =
            !composerAutocompleteDismissed && currentComposerSuggestions().length > 0;
          if (!historyVisible && !autocompleteVisible) return false;
          composerHistoryOpen = false;
          dismissComposerAutocomplete();
          renderComposerSuggestions();
          return true;
        }

        // Fill the draft and editor from a recall pick without routing
        // through the input event, so the input handler's re-arm logic does not
        // fire. Caret goes to the end so the user can keep typing.
        function setComposerDraftText(text) {
          const draft = composerDraft();
          if (!draft) return;
          if (draft.text !== text) {
            draft.text = text;
            draft.revision += 1;
          }
          draft.attachments = [];
          composerEditor.setDraft(draft);
          const end = composerEditor.value.length;
          try {
            composerEditor.setSelectionRange(end, end);
          } catch (_) {}
          updateComposerControls();
        }

        function commitComposerHistoryEntry(entry) {
          composerHistoryOpen = false;
          if (entry != null) setComposerDraftText(entry);
          renderComposerSuggestions();
        }

        function commitComposerAutocompleteEntry(suggestion) {
          dismissComposerAutocomplete();
          if (suggestion != null) {
            setComposerDraftText(suggestion.value);
            if (suggestion.send) commitComposer();
          }
          renderComposerSuggestions();
        }

        function suggestionFromHistory(entry) {
          return { value: entry, label: "", send: false };
        }

        function bindComposerLongPress(pick, suggestion) {
          pick.addEventListener("pointerdown", (event) => {
            if (event.button != null && event.button !== 0) return;
            if (event.isPrimary === false && event.pointerType) return;
            const pointerId = event.pointerId;
            const startX = event.clientX;
            const startY = event.clientY;
            let fired = false;
            let moved = false;
            try {
              pick.setPointerCapture(pointerId);
            } catch (_) {}
            const timer = window.setTimeout(() => {
              fired = true;
              openComposerStarEditor(suggestion);
            }, COMPOSER_STARRED_EDITOR_LONG_PRESS_MS);
            const stop = () => {
              window.clearTimeout(timer);
              try {
                pick.releasePointerCapture(pointerId);
              } catch (_) {}
              pick.removeEventListener("pointerup", onUp);
              pick.removeEventListener("pointercancel", onCancel);
              pick.removeEventListener("pointermove", onMove);
            };
            const onMove = (move) => {
              if (move.pointerId !== pointerId) return;
              if (Math.hypot(move.clientX - startX, move.clientY - startY) > 8) {
                moved = true;
                stop();
              }
            };
            const onUp = (up) => {
              if (up.pointerId !== pointerId) return;
              stop();
              if (fired || moved) return;
              up.preventDefault();
              commitComposerAutocompleteEntry(suggestion);
            };
            const onCancel = (cancel) => {
              if (cancel.pointerId !== pointerId) return;
              stop();
            };
            pick.addEventListener("pointerup", onUp);
            pick.addEventListener("pointercancel", onCancel);
            pick.addEventListener("pointermove", onMove);
          });
        }

        function buildComposerSuggestList(listEl, entries, activeIndex, onPick, longPress) {
          setRemoteText(listEl, "");
          entries.forEach((raw, index) => {
            const suggestion =
              typeof raw === "string" ? suggestionFromHistory(raw) : raw;
            const item = document.createElement("li");
            item.className = `composer-suggest-item${index === activeIndex ? " is-active" : ""}`;
            item.setAttribute("role", "none");
            setRemoteAttribute(item, "title", suggestion.value);

            const pick = document.createElement("button");
            pick.type = "button";
            pick.className = "composer-suggest-pick";
            pick.id = `${listEl.id}-option-${index}`;
            pick.setAttribute("role", "option");
            pick.setAttribute("aria-selected", index === activeIndex ? "true" : "false");
            setRemoteText(pick, composerSuggestionDisplay(suggestion));
            if (suggestion.send) {
              const mark = document.createElement("span");
              mark.className = "composer-suggest-send";
              mark.setAttribute("aria-hidden", "true");
              setRemoteText(mark, "↵");
              pick.append(mark);
            }
            if (longPress) {
              keepInputSurfaceFocus(pick);
              bindComposerLongPress(pick, suggestion);
            } else {
              // mousedown (not click) so the editor keeps focus through the pick.
              pick.addEventListener("mousedown", (event) => {
                event.preventDefault();
                onPick(raw);
              });
            }

            const starred = isComposerStarred(suggestion.value);
            const star = document.createElement("button");
            star.type = "button";
            star.className = "composer-suggest-star";
            setRemoteAttribute(star, "aria-label", tr`${starred ? t("Unstar") : t("Star")}: ${suggestion.value}`);
            star.setAttribute("aria-pressed", starred ? "true" : "false");
            setRemoteAttribute(star, "title", starred ? t("Unstar") : t("Star"));
            setRemoteIcon(star, "Star", { size: 13, fill: starred ? "currentColor" : "none" });
            keepInputSurfaceFocus(star);
            star.addEventListener("mousedown", (event) => {
              event.stopPropagation();
            });
            star.addEventListener("click", (event) => {
              event.stopPropagation();
              updateComposerStar(suggestion.value, !starred).catch((error) =>
                setStatus(error.message || String(error), true)
              );
            });
            item.append(pick, star);
            listEl.append(item);
          });
        }

        async function loadComposerStars(activeLeaseId) {
          const revisionQuery =
            composerStarsRevision >= 0 ? `&revision=${composerStarsRevision}` : "";
          const data = await remoteFetch(
            `/remote/v1/composer/starred?leaseId=${encodeURIComponent(activeLeaseId)}${revisionQuery}`
          );
          installComposerStars(data, activeLeaseId);
        }

        async function updateComposerStar(value, starred, extra = {}) {
          const activeLeaseId = leaseId;
          if (!activeLeaseId) return;
          const data = await remoteFetch("/remote/v1/composer/starred", {
            method: "POST",
            body: JSON.stringify({
              leaseId: activeLeaseId,
              value,
              text: value,
              starred,
              ...extra,
            }),
          });
          installComposerStars(data, activeLeaseId);
        }

        function installComposerStars(data, activeLeaseId) {
          const revision = Number(data?.revision);
          if (
            leaseId !== activeLeaseId ||
            !Number.isSafeInteger(revision) ||
            revision < composerStarsRevision
          ) {
            return;
          }
          if (!Array.isArray(data.entries)) {
            if (revision > composerStarsRevision) composerStarsRevision = revision;
            return;
          }
          composerStarsRevision = revision;
          composerStarredEntries = normalizeComposerStarredEntries(data.entries);
          renderComposerSuggestions();
        }

        function closeComposerStarEditor() {
          if (!composerStarEditorScrim) return;
          composerStarEditorScrim.hidden = true;
          composerStarEditorPreviousValue = null;
          if (composerStarEditorError) {
            composerStarEditorError.hidden = true;
            setRemoteText(composerStarEditorError, "");
          }
          focusCurrentInputSurface();
        }

        function openComposerStarEditor(suggestion) {
          if (!composerStarEditorScrim || !suggestion) return;
          dismissComposerAutocomplete();
          renderComposerSuggestions();
          const existing = composerStarredEntries.find((entry) => entry.value === suggestion.value);
          composerStarEditorPreviousValue = existing ? existing.value : null;
          const entry = existing || {
            value: suggestion.value,
            label: suggestion.label || "",
            send: suggestion.send === true,
          };
          composerStarEditorLabel.value = entry.label;
          composerStarEditorValue.value = entry.value;
          composerStarEditorSend.checked = entry.send;
          if (composerStarEditorError) {
            composerStarEditorError.hidden = true;
            setRemoteText(composerStarEditorError, "");
          }
          composerStarEditorScrim.hidden = false;
          try {
            composerStarEditorLabel.focus();
            composerStarEditorLabel.select();
          } catch (_) {}
        }

        async function saveComposerStarEditor() {
          const value = composerStarEditorValue.value || "";
          if (!value) return;
          try {
            await updateComposerStar(value, true, {
              label: (composerStarEditorLabel.value || "").trim(),
              send: composerStarEditorSend.checked,
              previousValue: composerStarEditorPreviousValue || undefined,
            });
            closeComposerStarEditor();
          } catch (error) {
            if (composerStarEditorError) {
              composerStarEditorError.hidden = false;
              setRemoteText(composerStarEditorError, error.message || String(error));
            } else {
              setStatus(error.message || String(error), true);
            }
          }
        }

        composerStarEditorSave?.addEventListener("click", () => {
          saveComposerStarEditor().catch((error) =>
            setStatus(error.message || String(error), true)
          );
        });
        composerStarEditorCancel?.addEventListener("click", closeComposerStarEditor);
        composerStarEditorClose?.addEventListener("click", closeComposerStarEditor);
        composerStarEditorScrim?.addEventListener("click", (event) => {
          if (event.target === composerStarEditorScrim) closeComposerStarEditor();
        });

        function resetComposerStars() {
          composerStarsRevision = -1;
          composerStarredEntries = [];
          closeComposerStarEditor();
          renderComposerSuggestions();
        }

        function renderComposerSuggestions() {
          const historyEntries = currentComposerHistoryEntries();
          const historyVisible = composerHistoryOpen && historyEntries.length > 0;
          if (historyVisible && composerHistoryIndex >= historyEntries.length) {
            composerHistoryIndex = 0;
          }

          const suggestions = currentComposerSuggestions();
          const autocompleteVisible =
            !composerAutocompleteDismissed && suggestions.length > 0 && !historyVisible;
          const activeAutocompleteIndex =
            composerAutocompleteIndex >= 0 && composerAutocompleteIndex < suggestions.length
              ? composerAutocompleteIndex
              : -1;

          if (historyVisible) {
            buildComposerSuggestList(
              composerHistoryList,
              historyEntries,
              composerHistoryIndex,
              commitComposerHistoryEntry,
              false
            );
          } else if (composerHistoryList.childElementCount) {
            setRemoteText(composerHistoryList, "");
          }
          composerHistoryList.hidden = !historyVisible;

          if (autocompleteVisible) {
            buildComposerSuggestList(
              composerAutocompleteList,
              suggestions,
              activeAutocompleteIndex,
              commitComposerAutocompleteEntry,
              true
            );
          } else if (composerAutocompleteList.childElementCount) {
            setRemoteText(composerAutocompleteList, "");
          }
          composerAutocompleteList.hidden = !autocompleteVisible;

          // Reflect the open list on the editor for assistive tech.
          composerInput.setAttribute("aria-expanded", historyVisible || autocompleteVisible ? "true" : "false");
          if (historyVisible) {
            composerInput.setAttribute("aria-controls", composerHistoryList.id);
            composerInput.setAttribute("aria-activedescendant", `${composerHistoryList.id}-option-${composerHistoryIndex}`);
          } else if (autocompleteVisible && activeAutocompleteIndex >= 0) {
            composerInput.setAttribute("aria-controls", composerAutocompleteList.id);
            composerInput.setAttribute("aria-activedescendant", `${composerAutocompleteList.id}-option-${activeAutocompleteIndex}`);
          } else {
            if (autocompleteVisible) {
              composerInput.setAttribute("aria-controls", composerAutocompleteList.id);
            } else {
              composerInput.removeAttribute("aria-controls");
            }
            composerInput.removeAttribute("aria-activedescendant");
          }
          updateComposerOpacityState();
        }

        function composerOpacityState() {
          if (composerEditor.disabled) return "idle";
          const draft = composerDraft();
          if (
            Boolean(draft?.text) ||
            !composerHistoryList.hidden ||
            !composerAutocompleteList.hidden ||
            composerIsComposing ||
            Boolean(draft?.inFlight)
          ) {
            return "active";
          }
          return document.activeElement === composerInput ? "focused" : "idle";
        }

        function updateComposerOpacityState() {
          terminalComposer.dataset.opacityState = composerOpacityState();
        }

        function updateComposerControls() {
          const draft = composerDraft();
          const composerMode = currentInputMode() === "composer";
          const canEdit = Boolean(leaseId && activeTerminalId && composerMode);
          // `data-can-send` mirrors the Send button's readiness for tests / a11y.
          // A collapsed editor never commits: its draft is invisible, so Send
          // stays disabled (not hidden — the footer buttons must not shift
          // under the finger that just tapped Keyboard).
          const canCommit = Boolean(
            canEdit &&
              composerReady &&
              draft &&
              !draft.inFlight &&
              !composerCollapsed &&
              !attachmentUploadInFlight,
          );
          composerEditor.disabled = !canEdit || attachmentUploadInFlight;
          terminalComposer.dataset.canSend = canCommit ? "true" : "false";
          composerSendButton.disabled = !canCommit;
          const canAttach = Boolean(
            leaseId && activeTerminalId && composerReady && !attachmentUploadInFlight,
          );
          attachmentButton.disabled = !canAttach;
          attachmentInput.disabled = !canAttach;
          if (canAttach && pendingAttachmentChooser && attachmentInput.files?.length) {
            const chooser = pendingAttachmentChooser;
            window.setTimeout(() => uploadSelectedAttachmentFiles(chooser), 0);
          }
          attachmentButton.classList.toggle("busy", attachmentUploadInFlight);
          attachmentButton.setAttribute("aria-busy", attachmentUploadInFlight ? "true" : "false");
          updateComposerOpacityState();
          syncInputActionVisibility();
          refreshSharedFilePrompt();
        }

        function focusCurrentInputSurface() {
          if (!leaseId || !activeTerminalId) return;
          if (currentInputMode() === "direct") {
            terminal?.focus?.();
          } else if (!composerCollapsed && !composerEditor.disabled) {
            // A collapsed editor must not regain focus behind the user's back
            // (reconnect, attach-ready) — only the Keyboard button restores it.
            composerInput.focus({ preventScroll: true });
          }
        }

        function focusComposerFromTerminalTap() {
          const tappedTerminalId = activeTerminalId;
          if (
            !tappedTerminalId ||
            currentInputMode() !== "composer" ||
            remoteOverlayOpen()
          ) {
            return;
          }

          // Focus synchronously while pointerup still owns transient user
          // activation. Android may then deliver xterm's compatibility focus
          // after this handler, so reconcile once in the immediately following
          // frame — the outer boundary ADR-0196 permits for gesture focus.
          focusCurrentInputSurface();
          requestAnimationFrame(() => {
            if (
              activeTerminalId !== tappedTerminalId ||
              currentInputMode() !== "composer" ||
              composerCollapsed ||
              composerEditor.disabled ||
              remoteOverlayOpen()
            ) {
              return;
            }
            const focusedElement = document.activeElement;
            if (focusedElement === composerInput) return;
            // Do not steal focus from a viewer/control opened by the same tap.
            // Only repair xterm's helper focus or the body left by its blur.
            if (focusedElement !== terminal?.textarea && focusedElement !== document.body) return;
            focusCurrentInputSurface();
          });
        }

        // A soft keyboard only opens inside the gesture that asked for it, and
        // an attach lands many awaits after the tap that started it (claim →
        // navigation → chrome settle → pre-attach resize → socket open). On a
        // coarse pointer a focus there leaves DOM focus without an IME, which is
        // exactly the state the Keyboard button reads as "the keyboard is up" —
        // so its next tap dismisses instead of raising (ADR-0196, generalizing
        // the boot autoConnect fix in #848 to every attach). Touch devices let
        // the first real gesture own the focus; fine pointers keep typing
        // straight after Connect. A confirmed physical keyboard does not need
        // an IME gesture, but still must respect other input owners (ADR-0275).
        function focusInputSurfaceAfterAwait() {
          if (coarsePointer && physicalKeyboardConnected !== true) return;
          if (physicalKeyboardConnected === true && !canRestorePhysicalKeyboardFocus()) return;
          focusCurrentInputSurface();
        }

        function canRestorePhysicalKeyboardFocus() {
          return physicalKeyboardConnected === true && Boolean(leaseId && activeTerminalId) &&
            sharedFilesScrim.hidden &&
            document.visibilityState === "visible" && !composerIsComposing &&
            !remoteOverlayOpen() && navScrim.hidden &&
            !isForeignEditableTarget(document.activeElement) &&
            !Array.from(document.querySelectorAll('dialog[open], [aria-modal="true"]'))
              .some((dialog) => dialog.getClientRects().length > 0);
        }

        function restorePhysicalKeyboardFocusForTyping(event) {
          if (event.defaultPrevented || !event.isTrusted || event.isComposing ||
              event.ctrlKey || event.altKey || event.metaKey ||
              !(event.key.length === 1 || event.key === "Dead" || event.key === "Process") ||
              inputSurfaceFocused() || isForeignEditableTarget(event.target) ||
              !canRestorePhysicalKeyboardFocus()) return;
          // Let the browser deliver this same key's text/IME input to the newly
          // focused surface; replaying keydown or writing text would duplicate it.
          focusCurrentInputSurface();
        }

        function inputSurfaceFocused() {
          if (currentInputMode() === "direct") {
            return Boolean(terminal?.textarea) && document.activeElement === terminal.textarea;
          }
          return document.activeElement === composerInput;
        }

        // The Keyboard button toggles the soft keyboard: blur the focused
        // input surface to dismiss it, focus it to raise it. In composer mode
        // the editor pane collapses with the keyboard so the terminal gets the
        // space back, and restores when the keyboard is raised again.
        function toggleInputSurfaceFocus() {
          if (!leaseId || !activeTerminalId) return;
          if (currentInputMode() === "direct") {
            if (inputSurfaceFocused()) terminal?.blur?.();
            else focusCurrentInputSurface();
            return;
          }
          if (composerCollapsed) {
            composerCollapsed = false;
            renderInputSurface({ focus: true });
            hideActiveAgentInputForComposer();
          } else if (inputSurfaceFocused()) {
            composerCollapsed = true;
            composerInput.blur();
            renderInputSurface();
            revealActiveAgentInput();
          } else {
            focusCurrentInputSurface();
          }
        }

        function renderInputSurface(options = {}) {
          const mode = currentInputMode();
          const composerMode = mode === "composer";
          const draft = composerDraft();
          terminalComposer.hidden = !composerMode || composerCollapsed;
          syncComposerOverlayGeometry();
          inputModeToggleButton.setAttribute("aria-pressed", composerMode ? "true" : "false");
          const inputModeActionLabel = composerMode
            ? t("Switch to Direct input")
            : t("Switch to Composer input");
          setRemoteAttribute(inputModeToggleButton, "title", inputModeActionLabel);
          setRemoteAttribute(inputModeToggleButton, "aria-label", inputModeActionLabel);
          setRemoteIcon(inputModeIcon, composerMode ? "Pencil" : "Keyboard");

          composerEditor.setDraft(draft);

          if (terminal) {
            if (composerMode) {
              terminal.options.cursorInactiveStyle = "none";
              terminal.blur?.();
            } else {
              terminal.options.cursorInactiveStyle = "outline";
            }
            scheduleTerminalRefresh();
          }
          updateComposerControls();
          renderComposerSuggestions();
          scheduleTerminalFit();
          if (options.focus === true) {
            requestAnimationFrame(() => focusCurrentInputSurface());
          }
        }

        function setInputMode(mode, options = {}) {
          if (mode !== "direct" && mode !== "composer") return;
          const previousMode = currentInputMode();
          preferredInputMode = mode;
          // An explicit mode switch always reveals its input surface; a stale
          // collapse would leave composer mode with no visible editor.
          composerCollapsed = false;
          // A mode switch abandons any open recall list so it never lingers
          // over the newly shown surface.
          resetComposerSuggestions();
          if (activeTerminalId) inputModeByTerminalId.set(activeTerminalId, mode);
          if (options.persist !== false) savePreferredInputMode(mode);
          renderInputSurface({ focus: options.focus !== false });
          if (mode === "composer") hideActiveAgentInputForComposer();
          else if (previousMode === "composer") revealActiveAgentInput();
        }

        function setActiveTerminal(nextTerminalId) {
          const nextId = nextTerminalId || null;
          const terminalChanged = activeTerminalId !== nextId;
          if (terminalChanged) {
            clearPathLinkSelection();
            // Publish a terminal switch only after the previous output/input
            // surface has been isolated. Otherwise the old socket can keep
            // rendering with its readiness flag under the new terminal id.
            stopSocket();
            stopInputFlush();
            stopResizeFlush();
            scrollToBottomButton.hidden = true;
            // The isolated socket can no longer answer a pending history
            // request, and the pane this switch lands on may never reach
            // `openOutput` (a queued pane the desktop refuses to open) — so the
            // budget restarts here, not there.
            cancelHistoryExpansion();
            resetHistoryExpansion(nextId);
            terminalOpenFailedId = null;
          }
          activeTerminalId = nextId;
          if (nextId) terminalSizer.style.visibility = "";
          if (quickSelection && nextId !== quickSelection.id) quickSelection = null;
          quickTerminalBar.hidden = !quickSelection;
          $("quickTerminalProfile").textContent = quickSelection ? terminalInfoById.get(nextId)?.profile || "" : "";
          loadActiveGithubRepo(nextId, nextId ? terminalInfoById.get(nextId)?.cwd : null);
          if (nextId) {
            if (!quickSelection) lastSelectedTerminalId = nextId;
            // Record this attach against its workspace so a later re-entry can
            // resume it (issue #508). Only workspace terminals carry a
            // workspaceId; dock terminals are app-global and skipped.
            const workspaceId = terminalInfoById.get(nextId)?.workspaceId;
            if (workspaceId) lastSelectedTerminalIdByWorkspace.set(workspaceId, nextId);
          }
          composerIsComposing = false;
          // Each terminal has its own draft, and the recall bucket can differ per
          // terminal too (pane / workspace scope), so drop any recall list left
          // open on the terminal we are leaving.
          resetComposerSuggestions();
          if (activeTerminalId) {
            currentInputMode(activeTerminalId);
            composerDraft(activeTerminalId);
          }
          renderInputSurface();
          updateHeaderPaneIdentity();
          renderGithubEntryState();
          renderTerminalTransition();
          if (terminalChanged && !githubOverlayElement.hidden) {
            githubSnapshot = null;
            loadRemoteGithubSnapshot(false);
          }
        }

        function setConnected(connected) {
          if (!connected) workspaceCloseToasts.sync([]);
          if (connectionPanel) connectionPanel.classList.toggle("connected", connected);
          if (connected) setConnectionHint(t("Connect first to load workspaces and control the active terminal."), false);
          workspaceSection.classList.toggle("locked", !connected);
          hiddenWorkspaceSection.classList.toggle("locked", !connected);
          newWorkspaceButton.disabled = !connected;
          // The create subview is lease-gated like its entry button: losing
          // control while it is open falls back to the workspace list.
          if (!connected && drawerView === "create") returnToWorkspaceView();
          dockSection.classList.toggle("locked", !connected);
          dockToggleButton.disabled = !connected;
          notificationSection.classList.toggle("locked", !connected);
          drawerNotificationsButton.disabled = !connected;
          refreshButton.disabled = !connected;
          renderPcUpdateStatus();
          if (connected && !pcUpdateStatus && !pcUpdateRequestInFlight) {
            loadPcUpdateStatus().catch(() => {});
          }
          connectButton.disabled = connected;
          updateTerminalControls();
          updateHeaderPaneIdentity();
          renderInputSurface();
          updateNotificationActions();
          if (!connected) {
            clearPathLinkSelection();
            // The consumed key survives a reconnect so the same open does not
            // light the dot twice; the live signal waits for the next heartbeat.
            hostViewerSignalKey = null;
            stopHostViewerBlink();
            fileViewerPathInput.value = "";
            closeFileViewer();
            closeRemoteGithubView();
            worktreeView.close();
          }
          renderFileViewerState();
          renderGithubEntryState();
          renderTerminalTransition();
          if (!connected && memoView.isOpen()) memoView.close();
        }

        function setConnectionHint(message, attention = false) {
          if (connectionHint) setRemoteText(connectionHint, message);
          if (connectionPanel) connectionPanel.classList.toggle("attention", attention);
        }

        // Desktop terminal font copy (ADR-0077). The desktop advertises the font
        // file it resolved locally; until those faces are really loaded here the
        // client keeps the name-only stack. That way the fontFamily string
        // actually changes on completion — xterm's OptionsService only fires
        // onOptionChange for a changed value, so an unchanged string would leave
        // the cell measured against the fallback font forever.
        const REMOTE_FONT_FAMILY_PATTERN = /^LxRemoteFont-[0-9a-f]{12}$/;
        const REMOTE_FONT_URL_PATTERN = /^\/remote\/font\/[0-9a-f]{16}\.(?:ttf|otf)$/;
        const REMOTE_FONT_WEIGHTS = new Set([400, 700]);
        const REMOTE_FONT_STYLES = new Set(["normal", "italic"]);
        // A download can fail transiently — a phone drops out mid-fetch, or the
        // desktop restarted between advertising the URL and being asked for the
        // bytes (that lookup is a 404). One such miss must not pin the session
        // to the fallback font, so a failure is retried on the next navigation
        // refresh or attach, bounded so a genuinely broken font stops asking.
        const REMOTE_FONT_MAX_ATTEMPTS = 3;
        // A hung fetch would otherwise park the state on "loading" forever and
        // block every later retry.
        const REMOTE_FONT_LOAD_TIMEOUT_MS = 20000;
        const remoteFontFamilyState = new Map();
        const remoteFontAttempts = new Map();

        // Every PTY geometry change is a window-size event the TUI redraws from,
        // and a frame-repainting TUI (Claude/Ink) erases only as many rows as it
        // believes its previous frame used — rows counted at the *previous*
        // width. So a width change that arrives after the frame is on screen
        // leaves the wrapped remainder of the old frame stranded above the new
        // one, and the next keypress repaints only the new copy. Attach used to
        // produce two or three such changes: it fitted against whatever font was
        // measurable at that instant, then the remote font landed (cell width
        // changes → cols) and the widget strip appeared (a chrome row → rows).
        // So attach waits for both of those to settle and sends one geometry.
        // Bounded: a font that never arrives must not hold the terminal
        // hostage, and past the deadline one extra reflow is the better trade
        // (ADR-0133).
        const REMOTE_ATTACH_CHROME_SETTLE_MS = 900;
        let widgetStripSettled = false;
        const attachChromeSettleWaiters = [];
        // Raised while an attach waits for that settle. The surface still fits
        // locally during the wait — layout has to stay right — but nothing
        // publishes geometry, because the attach is about to publish the one
        // that counts. Without this the strip's own refit would land first and
        // become the extra SIGWINCH this whole gate exists to remove.
        let attachGeometryHolds = 0;

        /**
         * Whether the two late-arriving surfaces that move attach geometry have
         * both answered. "Answered" is not "present": a font that gave up and a
         * strip that came back empty are settled — they will not move the grid
         * again on their own.
         */
        function attachChromeIsSettled(appearance) {
          const assets = normalizeFontAssets(appearance && appearance.fontAssets);
          const fontPending = Boolean(assets) && remoteFontFamilyState.get(assets.key) === "loading";
          const stripPending = widgetPollActive && !widgetStripSettled;
          return !fontPending && !stripPending;
        }

        function notifyAttachChromeSettled() {
          const waiters = attachChromeSettleWaiters.splice(0, attachChromeSettleWaiters.length);
          waiters.forEach((waiter) => waiter());
        }

        function awaitAttachChromeSettled(appearance) {
          if (attachChromeIsSettled(appearance)) return Promise.resolve();
          return new Promise((resolve) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              clearTimeout(deadline);
              resolve();
            };
            const deadline = setTimeout(finish, REMOTE_ATTACH_CHROME_SETTLE_MS);
            const waiter = () => {
              if (settled) return;
              if (attachChromeIsSettled(appearance)) finish();
              else attachChromeSettleWaiters.push(waiter);
            };
            attachChromeSettleWaiters.push(waiter);
          });
        }

        // Server-controlled strings end up inside a CSS rule, so accept only the
        // exact shapes this contract defines.
        function normalizeFontAssets(assets) {
          if (!assets || typeof assets !== "object") return null;
          const family = typeof assets.family === "string" ? assets.family : "";
          if (!REMOTE_FONT_FAMILY_PATTERN.test(family)) return null;
          const faces = (Array.isArray(assets.faces) ? assets.faces : [])
            .filter(
              (face) =>
                face &&
                typeof face.url === "string" &&
                REMOTE_FONT_URL_PATTERN.test(face.url) &&
                REMOTE_FONT_WEIGHTS.has(Number(face.weight)) &&
                REMOTE_FONT_STYLES.has(face.style)
            )
            .map((face) => ({ url: face.url, weight: Number(face.weight), style: face.style }));
          if (faces.length === 0) return null;
          // Keyed by the advertised URLs, not by the family: the alias is a hash
          // of the face *name*, so replacing the font file keeps the alias while
          // the tokens change. Keying on content means new bytes get a fresh
          // attempt budget instead of inheriting a "ready" or exhausted state.
          const key = `${family}|${faces.map((face) => face.url).join(",")}`;
          return { family, faces, key };
        }

        function remoteFontIsReady(assets) {
          return Boolean(assets) && remoteFontFamilyState.get(assets.key) === "ready";
        }

        function ensureRemoteFont(appearance) {
          const assets = normalizeFontAssets(appearance && appearance.fontAssets);
          if (!assets || remoteFontFamilyState.has(assets.key)) return;
          const attempts = remoteFontAttempts.get(assets.key) || 0;
          if (attempts >= REMOTE_FONT_MAX_ATTEMPTS) return;
          remoteFontAttempts.set(assets.key, attempts + 1);
          remoteFontFamilyState.set(assets.key, "loading");
          loadRemoteFont(assets).catch(() => {
            remoteFontFamilyState.delete(assets.key);
            notifyAttachChromeSettled();
          });
        }

        // FontFace objects rather than an injected `@font-face` rule: a rule
        // whose src failed once stays in an error state, so a retry through it
        // never re-requests. A fresh FontFace per attempt does, and the family
        // never has to be interpolated into CSS text.
        async function loadRemoteFont(assets) {
          const fontFaces = assets.faces.map(
            (face) =>
              new FontFace(assets.family, `url("${face.url}")`, {
                weight: String(face.weight),
                style: face.style,
                display: "swap",
              })
          );
          // allSettled, not all: one missing bold must not throw away a regular
          // that loaded fine and send the whole family back to the fallback.
          const settled = await Promise.race([
            Promise.allSettled(fontFaces.map((fontFace) => fontFace.load())),
            new Promise((resolve) => setTimeout(() => resolve(null), REMOTE_FONT_LOAD_TIMEOUT_MS)),
          ]);
          const loaded = settled
            ? settled.filter((result) => result.status === "fulfilled").map((result) => result.value)
            : [];
          loaded.forEach((fontFace) => document.fonts.add(fontFace));
          // `document.fonts.check` answers true for an *unknown* family — the
          // fallback can render the text, so the query is satisfied. Readiness
          // therefore has to come from a face actually being added.
          if (loaded.length === 0 || !document.fonts.check(`16px "${assets.family}"`)) {
            // Drop the state so the next refresh can retry, up to the attempt cap.
            remoteFontFamilyState.delete(assets.key);
            notifyAttachChromeSettled();
            return;
          }
          remoteFontFamilyState.set(assets.key, "ready");
          remoteFontAttempts.delete(assets.key);
          // Cell metrics just changed under the terminal: re-apply the (now
          // different) family string to force a re-measure, then re-fit so the
          // PTY gets the column count this font actually produces. An attach
          // waiting on this font measures with it instead (ADR-0133).
          const info = activeTerminalId ? terminalInfoById.get(activeTerminalId) : null;
          if (!info || !info.appearance) {
            notifyAttachChromeSettled();
            return;
          }
          applyTerminalAppearance(info.appearance);
          notifyAttachChromeSettled();
          scheduleTerminalFit();
        }

        function normalizeAppearance(appearance = {}) {
          const cursorWidth = Number(appearance.cursorWidth);
          const cursorStyle = ["bar", "underline", "block"].includes(appearance.cursorStyle)
            ? appearance.cursorStyle
            : defaultAppearance.cursorStyle;
          const fontAssets = normalizeFontAssets(appearance.fontAssets);
          const serverFontFamily = appearance.fontFamily || defaultAppearance.fontFamily;
          return {
            fontFamily: remoteFontIsReady(fontAssets)
              ? `'${fontAssets.family}', ${serverFontFamily}`
              : serverFontFamily,
            fontSize: remoteDisplaySettings.terminalFontSize,
            cursorStyle,
            cursorWidth: Number.isFinite(cursorWidth) && cursorWidth > 0 ? Math.floor(cursorWidth) : undefined,
            scrollback: defaultAppearance.scrollback,
            scrollSensitivity: remoteDisplaySettings.scrollSensitivity,
            fastScrollSensitivity: remoteDisplaySettings.fastScrollSensitivity,
            touchScrollSensitivity: remoteDisplaySettings.touchScrollSensitivity,
            twoFingerScrollSensitivity: remoteDisplaySettings.twoFingerScrollSensitivity,
            theme: { ...defaultAppearance.theme, ...(appearance.theme || {}) },
          };
        }

        // Finger-drag scrollback is converted from pixels to lines by this page,
        // not by xterm, so its multipliers live beside the gesture state instead
        // of in the terminal options bundle. One- and two-finger drags carry
        // separate factors so a two-finger swipe can cover more per drag.
        let touchScrollSensitivity = remoteDisplaySettings.touchScrollSensitivity;
        let twoFingerScrollSensitivity = remoteDisplaySettings.twoFingerScrollSensitivity;

        function adoptTouchScrollSensitivity(appearance = {}) {
          const normalized = normalizeAppearance(appearance);
          touchScrollSensitivity = normalized.touchScrollSensitivity;
          twoFingerScrollSensitivity = normalized.twoFingerScrollSensitivity;
        }

        function normalizeScrollSensitivity(value, fallback) {
          const parsed = Number(value);
          if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
          return Math.min(SCROLL_SENSITIVITY_MAX, Math.max(SCROLL_SENSITIVITY_MIN, parsed));
        }

        function openRemoteUrl(uri) {
          try {
            const url = new URL(uri);
            if (url.protocol !== "http:" && url.protocol !== "https:") return;
            // An installed-app OAuth link redirects to the *desktop's*
            // loopback listener; opened plainly from this device the code
            // would land on the phone's localhost and die. Route it through
            // the relay (ADR-0175) — controller lease required, because the
            // forward drives the PC.
            if (leaseId && parseOauthLoopbackRedirect(url)) {
              startOauthRelay(url);
              return;
            }
            openExternalRemoteUrl(url);
          } catch (_) {
            // Ignore malformed terminal-controlled links.
          }
        }

        function openExternalRemoteUrl(url) {
          // The Android wrapper WebView disables multiple windows, so
          // `window.open` cannot surface a link there. Hand the already
          // scheme-checked URL to native, which re-validates it and starts
          // the OS browser. Older APKs without the bridge method keep the
          // previous no-op instead of navigating the Remote document away.
          if (androidE2eMode) {
            if (typeof window.LaymuxNative?.openExternalUrl === "function") {
              window.LaymuxNative.openExternalUrl(url.href);
            }
            return;
          }
          window.open(url.href, "_blank", "noopener,noreferrer");
        }

        // --- OAuth loopback relay (ADR-0175) -------------------------------
        const oauthRelayScrim = document.getElementById("oauthRelayScrim");
        const oauthRelayHint = document.getElementById("oauthRelayHint");
        const oauthRelayManualRow = document.getElementById("oauthRelayManualRow");
        const oauthRelayCallbackInput = document.getElementById("oauthRelayCallback");
        const oauthRelayStatus = document.getElementById("oauthRelayStatus");
        const oauthRelayForwardButton = document.getElementById("oauthRelayForward");
        const oauthRelayStartButton = document.getElementById("oauthRelayStart");
        const oauthRelayCloseButton = document.getElementById("oauthRelayClose");
        let oauthRelaySession = null; // { sessionId, port, path }
        let oauthRelayPendingUrl = null; // URL awaiting the user's explicit start
        let oauthRelayForwarding = false;
        let oauthRelayRevision = 0;

        function oauthRelayIntentIsCurrent(revision) {
          return oauthRelayRevision === revision && !oauthRelayScrim.hidden;
        }

        // Returns the desktop loopback listener a valid installed-app OAuth
        // URL redirects to, or null when the link is anything else.
        function parseOauthLoopbackRedirect(url) {
          if (url.protocol !== "https:") return null;
          const redirect = url.searchParams.get("redirect_uri");
          if (!redirect) return null;
          try {
            const target = new URL(redirect);
            const host = target.hostname.toLowerCase();
            const loopback =
              host === "localhost" || host === "127.0.0.1" || host === "[::1]";
            if (target.protocol !== "http:" || !loopback || !target.port) {
              return null;
            }
            return { port: Number(target.port), path: target.pathname };
          } catch (_) {
            return null;
          }
        }

        const OAUTH_RELAY_KEYS = {
  "title": "Sign-in relay",
  "hintNative": "This link is a {host} sign-in that returns its code to the PC's localhost:{port} listener. Start sign-in in the browser and the result returns to the PC automatically.",
  "hintBrowser": "This link is a {host} sign-in that returns its code to the PC's localhost:{port} listener. After signing in, the browser ends on an unreachable localhost page — copy that page's full address and paste it back here.",
  "registering": "Registering the sign-in relay with the PC...",
  "waitingNative": "Finish signing in with the browser that just opened, then return to this app — the result is delivered to the PC here.",
  "waitingSignin": "Waiting for the sign-in to finish...",
  "startedBrowser": "Sign in with the tab that just opened. It ends on an unreachable localhost page — copy that page's full address and paste it below.",
  "waitingPaste": "Waiting for the pasted callback address...",
  "pasteInvalid": "The pasted address must start with http://localhost:{port}",
  "forwardingPaste": "Forwarding the callback to the PC...",
  "forwarding": "Forwarding the sign-in result to the PC...",
  "successAnswered": "Signed in — the PC tool answered {status}. You can close this.",
  "successDelivered": "Signed in — the sign-in was delivered to the PC. You can close this.",
  "inactive": "The sign-in relay is no longer active. You can close this.",
  "couldNotConfirm": "Could not confirm delivery — check whether the PC signed in.",
  "btnStart": "Start sign-in",
  "btnForward": "Forward to PC",
  "btnClose": "Close",
  "ariaCallback": "Callback address from the browser"
};
        function tRelay(key, params) { return t(OAUTH_RELAY_KEYS[key] ?? key, params); }

        // kind: "error" | "success" | "" (neutral). Success is styled distinctly
        // so a completed sign-in reads as a clear win, not just another line.
        function setOauthRelayStatus(message, kind = "") {
          oauthRelayStatus.replaceChildren();
          if (kind === "success") {
            const icon = document.createElement("span");
            icon.className = "oauth-relay-status-icon";
            setRemoteIcon(icon, "Check", { size: 12 });
            const text = document.createElement("span");
            setRemoteText(text, message);
            oauthRelayStatus.append(icon, text);
          } else {
            const text = document.createElement("span");
            setRemoteText(text, message);
            oauthRelayStatus.append(text);
          }
          oauthRelayStatus.classList.toggle("error", kind === "error");
          oauthRelayStatus.classList.toggle("success", kind === "success");
        }

        // Static labels the modal ships in English — localized once here.
        (function localizeOauthRelayChrome() {
          const title = document.getElementById("oauthRelayTitle");
          if (title) setRemoteText(title, tRelay("title"));
          setRemoteText(oauthRelayStartButton, tRelay("btnStart"));
          setRemoteText(oauthRelayForwardButton, tRelay("btnForward"));
          setRemoteText(oauthRelayCloseButton, tRelay("btnClose"));
          setRemoteAttribute(oauthRelayCallbackInput, "aria-label", tRelay("ariaCallback"));
        })();

        function closeOauthRelayModal() {
          oauthRelayRevision += 1;
          oauthRelayScrim.hidden = true;
          oauthRelaySession = null;
          oauthRelayPendingUrl = null;
          oauthRelayForwarding = false;
          oauthRelayCallbackInput.value = "";
          if (typeof window.LaymuxNative?.cancelOauthRelay === "function") {
            window.LaymuxNative.cancelOauthRelay();
          }
        }

        function nativeOauthRelayAvailable() {
          return (
            androidE2eMode &&
            typeof window.LaymuxNative?.beginOauthRelay === "function"
          );
        }

        // Terminal links are untrusted text, so tapping one never starts the
        // relay by itself: this only explains what the link wants to do and
        // waits for the user's explicit start.
        function startOauthRelay(url) {
          const redirect = parseOauthLoopbackRedirect(url);
          oauthRelayRevision += 1;
          oauthRelayPendingUrl = url;
          oauthRelaySession = null;
          oauthRelayForwarding = false;
          oauthRelayCallbackInput.value = "";
          oauthRelayScrim.hidden = false;
          oauthRelayManualRow.hidden = true;
          oauthRelayStartButton.hidden = false;
          setRemoteText(oauthRelayHint, tRelay(
            nativeOauthRelayAvailable() ? "hintNative" : "hintBrowser",
            { host: url.hostname, port: redirect.port },
          ));
          setOauthRelayStatus("");
        }

        async function beginOauthRelayFlow() {
          const url = oauthRelayPendingUrl;
          if (!url || oauthRelaySession) return;
          const revision = oauthRelayRevision;
          const redirect = parseOauthLoopbackRedirect(url);
          const native = nativeOauthRelayAvailable();
          // Open the window inside the click's transient activation: strict
          // browsers (Safari) refuse a window.open issued after the await
          // below. Opened blank, detached from this page, navigated once the
          // relay session exists.
          let popup = null;
          if (!native) {
            popup = window.open("", "_blank");
            if (popup) popup.opener = null;
          }
          oauthRelayStartButton.hidden = true;
          setOauthRelayStatus(tRelay("registering"));
          let session;
          try {
            session = await remoteFetch("/remote/v1/oauth-relay/begin", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ authUrl: url.href, leaseId }),
            });
          } catch (error) {
            if (popup) popup.close();
            if (!oauthRelayIntentIsCurrent(revision) || oauthRelayPendingUrl !== url) {
              return;
            }
            setOauthRelayStatus(error.message || String(error), "error");
            // Leave the pending URL so the user can retry from the button.
            oauthRelayStartButton.hidden = false;
            return;
          }
          // Closing with system back or the modal button invalidates the
          // user's intent even if the PC registration response was already in
          // flight. Never reopen a native/browser surface from that stale turn.
          if (!oauthRelayIntentIsCurrent(revision) || oauthRelayPendingUrl !== url) {
            if (popup) popup.close();
            return;
          }
          oauthRelaySession = {
            sessionId: session.sessionId,
            port: session.port,
            path: redirect.path,
          };
          if (native) {
            // Native binds the phone's loopback port, opens the OS browser,
            // and parks the redirect until this app is foreground again —
            // then window.laymuxOauthRelay.onCallback forwards it.
            setRemoteText(oauthRelayHint, tRelay("waitingNative"));
            setOauthRelayStatus(tRelay("waitingSignin"));
            window.LaymuxNative.beginOauthRelay(
              session.sessionId,
              String(session.port),
              redirect.path,
              url.href,
            );
            return;
          }
          // Plain browser: nothing can listen on this device's localhost.
          // The redirect still lands in the address bar — the user copies it
          // back here and the desktop replays it.
          setRemoteText(oauthRelayHint, tRelay("startedBrowser"));
          oauthRelayManualRow.hidden = false;
          setOauthRelayStatus(tRelay("waitingPaste"));
          if (popup) {
            popup.location.href = url.href;
          } else {
            // Popup blocked despite the sync open: best-effort direct open.
            openExternalRemoteUrl(url);
          }
        }

        async function forwardOauthCallback(pathAndQuery, revision = oauthRelayRevision) {
          const session = oauthRelaySession;
          if (!session || oauthRelayForwarding || !oauthRelayIntentIsCurrent(revision)) {
            return null;
          }
          oauthRelayForwarding = true;
          const operationIsCurrent = () =>
            oauthRelayIntentIsCurrent(revision) && oauthRelaySession === session;
          try {
            const result = await remoteFetch("/remote/v1/oauth-relay/forward", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                sessionId: session.sessionId,
                pathAndQuery,
                leaseId,
              }),
            });
            if (!operationIsCurrent()) return null;
            oauthRelaySession = null;
            return result;
          } catch (error) {
            if (!operationIsCurrent()) return null;
            // A server answer means the one-shot session is spent; a pure
            // transport failure (E2E session still resuming after the OS
            // browser) leaves it intact so the caller can retry.
            if (error && typeof error.status === "number") {
              oauthRelaySession = null;
            }
            throw error;
          } finally {
            if (oauthRelayRevision === revision) oauthRelayForwarding = false;
          }
        }

        async function forwardPastedOauthCallback() {
          const revision = oauthRelayRevision;
          const session = oauthRelaySession;
          if (!session || !oauthRelayIntentIsCurrent(revision)) return;
          let pathAndQuery = null;
          try {
            const pasted = new URL(oauthRelayCallbackInput.value.trim());
            const host = pasted.hostname.toLowerCase();
            if (
              (host === "localhost" || host === "127.0.0.1") &&
              Number(pasted.port) === session.port
            ) {
              pathAndQuery = pasted.pathname + pasted.search;
            }
          } catch (_) {
            // Falls through to the error below.
          }
          if (!pathAndQuery) {
            setOauthRelayStatus(
              tRelay("pasteInvalid", { port: session.port }),
              "error",
            );
            return;
          }
          setOauthRelayStatus(tRelay("forwardingPaste"));
          try {
            const result = await forwardOauthCallback(pathAndQuery, revision);
            if (!oauthRelayIntentIsCurrent(revision)) return;
            if (!result) return;
            setOauthRelayStatus(
              tRelay("successAnswered", { status: result.status }),
              "success",
            );
          } catch (error) {
            if (!oauthRelayIntentIsCurrent(revision)) return;
            setOauthRelayStatus(error.message || String(error), "error");
          }
        }

        // Native (Android) parks the captured loopback redirect while the OS
        // browser is frontmost and hands it here on the next foreground; the
        // browser already got its "return to the app" page. The E2E session
        // may still be resuming at that moment, so transport failures retry
        // with backoff before giving up.
        window.laymuxOauthRelay = {
          onCallback(pathAndQuery) {
            const revision = oauthRelayRevision;
            if (!oauthRelayIntentIsCurrent(revision)) return;
            (async () => {
              setOauthRelayStatus(tRelay("forwarding"));
              // A transport failure can drop the *response* after the forward
              // already reached the PC and consumed the one-shot session. On
              // retry that same request answers CONFLICT/"session is not
              // active" — which means the earlier attempt was delivered, not
              // that delivery failed. Track whether a request left this device
              // so the retry can tell the two apart.
              let sent = false;
              for (let attempt = 0; attempt < 4; attempt += 1) {
                if (!oauthRelayIntentIsCurrent(revision)) return;
                try {
                  const result = await forwardOauthCallback(
                    String(pathAndQuery),
                    revision,
                  );
                  if (!oauthRelayIntentIsCurrent(revision)) return;
                  if (result) {
                    setOauthRelayStatus(
                      tRelay("successAnswered", { status: result.status }),
                      "success",
                    );
                    return;
                  }
                  // Null means the session was already consumed/cleared: a
                  // prior send reached the PC (delivered), or the relay was
                  // closed. Never leave the status stuck on "Forwarding...".
                  if (sent) {
                    setOauthRelayStatus(tRelay("successDelivered"), "success");
                  } else {
                    setOauthRelayStatus(tRelay("inactive"));
                  }
                  return;
                } catch (error) {
                  if (!oauthRelayIntentIsCurrent(revision)) return;
                  if (error && typeof error.status === "number") {
                    // A server answer to a retry that says the session is gone
                    // means an earlier send already delivered it.
                    if (sent) {
                      setOauthRelayStatus(tRelay("successDelivered"), "success");
                    } else {
                      setOauthRelayStatus(error.message || String(error), "error");
                    }
                    return;
                  }
                  // Transport failure: the request may or may not have reached
                  // the PC, so a later CONFLICT counts as delivered.
                  sent = true;
                  await new Promise((resolve) =>
                    setTimeout(resolve, 1000 * (attempt + 1)),
                  );
                }
              }
              if (!oauthRelayIntentIsCurrent(revision)) return;
              setOauthRelayStatus(tRelay("couldNotConfirm"), "error");
            })();
          },
          onError(message) {
            if (oauthRelayScrim.hidden) return;
            setOauthRelayStatus(message, "error");
          },
        };

        oauthRelayForwardButton.addEventListener("click", () => {
          forwardPastedOauthCallback();
        });
        oauthRelayStartButton.addEventListener("click", () => {
          beginOauthRelayFlow();
        });
        oauthRelayCloseButton.addEventListener("click", closeOauthRelayModal);
        // --- end OAuth loopback relay ---------------------------------------

        // Equivalent to desktop's `(?<!\w)#(\d+)\b`, without regex
        // lookbehind so older iOS WebKit can parse the Remote page.
        const REMOTE_PR_TOKEN_RE = /(^|[^\w])#(\d+)\b/g;

        function findRemotePrTokens(text) {
          const matches = [];
          REMOTE_PR_TOKEN_RE.lastIndex = 0;
          let match;
          while ((match = REMOTE_PR_TOKEN_RE.exec(text)) !== null) {
            const number = Number.parseInt(match[2], 10);
            if (!Number.isSafeInteger(number)) continue;
            const startOffset = match.index + match[1].length;
            matches.push({
              number,
              startOffset,
              endOffset: startOffset + match[2].length,
            });
          }
          return matches;
        }

        function reconstructRemoteLinkLine(line) {
          let text = "";
          const columns = [];
          const endColumns = [];
          for (let x = 0; x < line.length; x += 1) {
            const cell = line.getCell(x);
            const width = cell?.getWidth?.() ?? 1;
            if (width === 0) continue;
            const chars = cell?.getChars?.() || " ";
            text += chars;
            for (let offset = 0; offset < chars.length; offset += 1) {
              columns.push(x + 1);
              endColumns.push(x + width);
            }
          }
          return { text, columns, endColumns };
        }

        function createRemotePrLinkProvider(term) {
          return {
            provideLinks(bufferLineNumber, callback) {
              const repoBase = activeGithubRepoBase;
              const repoRevision = githubRepoRequestRevision;
              if (!repoBase) {
                callback(undefined);
                return;
              }
              const line = term.buffer.active.getLine(bufferLineNumber - 1);
              if (!line) {
                callback(undefined);
                return;
              }
              const { text, columns } = reconstructRemoteLinkLine(line);
              const links = findRemotePrTokens(text).flatMap((match) => {
                const startX = columns[match.startOffset];
                const endX = columns[match.endOffset];
                if (startX === undefined || endX === undefined) return [];
                const range = {
                  start: { x: startX, y: bufferLineNumber },
                  end: { x: endX, y: bufferLineNumber },
                };
                return [{
                  range,
                  text: `#${match.number}`,
                  activate: (event) => {
                    if (
                      repoRevision !== githubRepoRequestRevision ||
                      activeGithubRepoBase !== repoBase
                    ) return;
                    // ADR-0224: an issue token is a URL link — same gate.
                    activateRemoteUrlLink(`${repoBase}/issues/${match.number}`, event, range);
                  },
                }];
              });
              callback(links.length > 0 ? links : undefined);
            },
          };
        }

        function normalizeRemoteGithubRepoBase(value) {
          if (typeof value !== "string") return null;
          try {
            const url = new URL(value);
            const segments = url.pathname.split("/").filter(Boolean);
            if (
              url.protocol !== "https:" ||
              url.hostname.toLowerCase() !== "github.com" ||
              url.port ||
              url.username ||
              url.password ||
              url.search ||
              url.hash ||
              segments.length !== 2
            ) return null;
            return `https://github.com/${segments[0]}/${segments[1]}`;
          } catch (_) {
            return null;
          }
        }

        function terminalOptionsForAppearance(appearance = {}) {
          const normalized = normalizeAppearance(appearance);
          const options = {
            // Remote selected-path links use the same IDecoration mechanism as
            // desktop TerminalView; xterm gates registerDecoration behind this.
            allowProposedApi: true,
            cols: 80,
            rows: 24,
            cursorBlink: true,
            cursorStyle: normalized.cursorStyle,
            fontFamily: normalized.fontFamily,
            fontSize: normalized.fontSize,
            letterSpacing: 0,
            macOptionClickForcesSelection: true,
            scrollback: normalized.scrollback,
            scrollSensitivity: normalized.scrollSensitivity,
            fastScrollSensitivity: normalized.fastScrollSensitivity,
            convertEol: false,
            theme: normalized.theme,
            // OSC 8 URIs are terminal-controlled input. Keep xterm's own
            // non-HTTP rejection enabled and route accepted web links through
            // the same safe browser opener as plain-text links.
            linkHandler: {
              // ADR-0224: the activation gate decides whether this opens now or
              // arms a chip. xterm's range becomes the chip's lifetime capture.
              activate: (event, uri, range) => activateRemoteUrlLink(uri, event, range),
              allowNonHttpProtocols: false,
            },
          };
          if (normalized.cursorWidth !== undefined) {
            options.cursorWidth = normalized.cursorWidth;
          }
          return options;
        }

        // A tail-anchored crop can expose the clipping wrapper above the sizer
        // (ADR-0056), so the wrapper is painted with the terminal's own theme
        // background instead of the fixed shell background.
        function applyTerminalSurfaceBackground(appearance = {}) {
          const background = normalizeAppearance(appearance).theme.background || defaultAppearance.theme.background;
          document.documentElement.style.setProperty("--terminal-surface-bg", background);
        }

        function applyTerminalAppearance(appearance = {}) {
          if (!terminal) return;
          applyTerminalSurfaceBackground(appearance);
          adoptTouchScrollSensitivity(appearance);
          const options = terminalOptionsForAppearance(appearance);
          delete options.cols;
          delete options.rows;
          terminal.options = options;
          if (options.cursorWidth === undefined) {
            try {
              delete terminal.options.cursorWidth;
            } catch (_) {
              terminal.options.cursorWidth = undefined;
            }
          }
          if (typeof terminal.refresh === "function" && terminal.rows > 0) {
            terminal.refresh(0, terminal.rows - 1);
          }
        }

        function updateTerminalControls() {
          const canControl = Boolean(leaseId && activeTerminalId);
          focusTerminalButton.disabled = !canControl;
          updateComposerControls();
          updateKeyBarControls();
        }

        // Scroll gestures are the only evidence that the user, and not output,
        // moved the viewport. xterm does not expose its own `isUserScrolling`,
        // so the page stamps the gestures it already routes itself.
        function cancelComposerAgentInputHide() {
          composerAgentInputHideRequest = null;
          if (composerAgentInputHideFrame !== null) {
            cancelAnimationFrame(composerAgentInputHideFrame);
            composerAgentInputHideFrame = null;
          }
        }

        function markTerminalViewportInteraction() {
          terminalViewportInteractionRevision += 1;
          cancelComposerAgentInputHide();
        }

        function markTerminalUserScroll() {
          lastTerminalUserScrollAt = Date.now();
          markTerminalViewportInteraction();
        }

        function terminalScrollIsUserDriven() {
          return Date.now() - lastTerminalUserScrollAt <= TERMINAL_USER_SCROLL_WINDOW_MS;
        }

        function isTerminalScrolledUp(term) {
          const activeBuffer = term?.buffer?.active;
          if (!activeBuffer) return false;
          const baseY = activeBuffer.baseY ?? 0;
          const viewportY = activeBuffer.viewportY ?? baseY;
          return viewportY < baseY;
        }

        function terminalViewportDistanceFromBottom(term) {
          const activeBuffer = term?.buffer?.active;
          if (!activeBuffer) return 0;
          const baseY = activeBuffer.baseY ?? 0;
          const viewportY = activeBuffer.viewportY ?? baseY;
          return Math.max(0, baseY - viewportY);
        }

        function restoreTerminalViewport(term, distanceFromBottom) {
          // Snapshot replay and its geometry fit can leave xterm at an arbitrary
          // viewport. Establish a deterministic baseline, then restore a recovery
          // attach's surface-local scroll offset in the same synchronous task so
          // the intermediate tail position is never painted.
          //
          // The scroll this drives is not a user reaching the top: a pane whose
          // whole scrollback fits the restored offset would otherwise land on
          // row 0 and ask the desktop for history nobody requested.
          restoringTerminalViewport = true;
          try {
            term.scrollToBottom();
            if (distanceFromBottom > 0) term.scrollLines(-distanceFromBottom);
          } finally {
            restoringTerminalViewport = false;
            lastTerminalViewportY = term?.buffer?.active?.viewportY ?? 0;
          }
        }

        function updateScrollToBottomButton(term = terminal) {
          scrollToBottomButton.hidden = !term || !isTerminalScrolledUp(term);
        }

        function scrollTowardComposerBottom() {
          if (!terminal) return;
          markTerminalViewportInteraction();
          const distanceFromBottom = terminalViewportDistanceFromBottom(terminal);
          const hiddenLines = composerHiddenInputBoundaryLines();
          terminal.scrollToBottom();
          // Composer's hidden-input boundary is a surface-local first stop. If
          // the viewport is already at or beyond that stop, the next click goes
          // to the real live tail and lets the normal button logic hide it.
          if (hiddenLines != null && distanceFromBottom > hiddenLines) {
            terminal.scrollLines(-hiddenLines);
          }
          updateScrollToBottomButton(terminal);
        }

        function fallbackCopyText(text) {
          // Supply the copy payload without borrowing focus. Even a synchronous
          // blur/refocus can dismiss an open IME or reopen a system-dismissed one.
          let copied = false;
          const onCopy = (event) => {
            if (!event.clipboardData) return;
            event.clipboardData.setData("text/plain", text);
            event.preventDefault();
            event.stopImmediatePropagation();
            copied = true;
          };
          document.addEventListener("copy", onCopy, true);
          try {
            return Boolean(document.execCommand && document.execCommand("copy") && copied);
          } catch (_) {
            return false;
          } finally {
            document.removeEventListener("copy", onCopy, true);
          }
        }

        async function writeClipboardText(text) {
          let clipboardError = null;
          if (navigator.clipboard && window.isSecureContext) {
            try {
              await navigator.clipboard.writeText(text);
              return;
            } catch (err) {
              clipboardError = err;
            }
          }
          if (fallbackCopyText(text)) return;
          if (clipboardError) throw clipboardError;
          throw remoteError(t("Clipboard API unavailable"));
        }

        async function copySelectionToClipboard() {
          if (!terminal || !terminal.hasSelection()) {
            lastCopiedSelection = "";
            return;
          }
          const text = terminal.getSelection();
          if (!text) {
            lastCopiedSelection = "";
            return;
          }
          if (text === lastCopiedSelection) return;
          try {
            await writeClipboardText(text);
            lastCopiedSelection = text;
          } catch (err) {
            setStatus(tr`Copy failed: ${err.message || err}`, true);
          }
        }

        function copySelectionAfterInteraction() {
          queueMicrotask(() => {
            copySelectionToClipboard();
            // Pointer-up is the settle point. A zero-delay schedule coalesces
            // the final xterm selection event without duplicating its stat.
            schedulePathLinkSelectionEvaluation(0);
          });
        }

        function isTouchPointer(event) {
          return event.pointerType === "touch" || event.pointerType === "pen";
        }

        function installHorizontalFlickDismiss(element, direction, enabled, dismiss) {
          let gesture = null;
          element.addEventListener("pointerdown", (event) => {
            if (!isTouchPointer(event) || !mobileLayout || !swipeCloseDrawersEnabled || !enabled()) return;
            if (gesture) {
              gesture = null;
              return;
            }
            gesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
          });
          element.addEventListener("pointermove", (event) => {
            if (!gesture || event.pointerId !== gesture.pointerId) return;
            const movedX = event.clientX - gesture.x;
            const movedY = event.clientY - gesture.y;
            const distance = movedX * direction;
            if (distance >= EDGE_SWIPE_DISTANCE_PX && distance > Math.abs(movedY) * 1.25) {
              event.preventDefault();
              gesture = null;
              dismiss();
            } else if (
              distance < -INTERNAL_TOUCH_SCROLL_SLOP_PX ||
              (Math.abs(movedY) > INTERNAL_TOUCH_SCROLL_SLOP_PX &&
                Math.abs(movedY) > Math.abs(movedX))
            ) {
              gesture = null;
            }
          }, { passive: false });
          const finish = (event) => {
            if (gesture && event.pointerId === gesture.pointerId) gesture = null;
          };
          element.addEventListener("pointerup", finish);
          element.addEventListener("pointercancel", finish);
        }

        function touchPointFromEvent(event) {
          return {
            screenX: event.screenX,
            screenY: event.screenY,
            clientX: event.clientX,
            clientY: event.clientY,
          };
        }

        function touchDistance(a, b) {
          return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        }

        function touchCenterPoint() {
          if (touchPointers.size === 0) return null;
          let screenX = 0;
          let screenY = 0;
          let clientX = 0;
          let clientY = 0;
          for (const point of touchPointers.values()) {
            screenX += point.screenX;
            screenY += point.screenY;
            clientX += point.clientX;
            clientY += point.clientY;
          }
          const count = touchPointers.size;
          return {
            screenX: screenX / count,
            screenY: screenY / count,
            clientX: clientX / count,
            clientY: clientY / count,
          };
        }

        function rememberTouchPointer(event) {
          const point = touchPointFromEvent(event);
          touchPointers.set(event.pointerId, point);
          return point;
        }

        function hasMouseTracking(term) {
          const mouseTrackingMode = term && term.modes && term.modes.mouseTrackingMode;
          return Boolean(mouseTrackingMode && mouseTrackingMode !== "none");
        }

        function shouldForceTouchSelection(term) {
          return hasMouseTracking(term);
        }

        function isNormalScrollbackMode(term) {
          const bufferType = term && term.buffer && term.buffer.active && term.buffer.active.type;
          return bufferType === "normal" && !hasMouseTracking(term);
        }

        function isCodexTranscriptScrollEnabled() {
          return navigationState?.codexTranscriptScrollEnabled === true;
        }

        function shouldRouteCodexTranscriptScroll(term) {
          return (
            isCodexTranscriptScrollEnabled() &&
            activeComposerAgentName() === "Codex" &&
            !hasMouseTracking(term) &&
            isCodexTranscriptPagerVisible(term)
          );
        }

        function isAlternateBufferCursorInput(term, data) {
          const bufferType = term && term.buffer && term.buffer.active && term.buffer.active.type;
          if (bufferType !== "alternate" || hasMouseTracking(term)) return false;
          return data === "\x1b[A" || data === "\x1b[B" || data === "\x1bOA" || data === "\x1bOB";
        }

        function touchSelectionMouseEvent(
          type,
          point,
          forceSelection,
          detail = type === "mousedown" ? 1 : 0,
          buttons = type === "mouseup" ? 0 : 1
        ) {
          return new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            view: window,
            detail,
            screenX: point.screenX,
            screenY: point.screenY,
            clientX: point.clientX,
            clientY: point.clientY,
            button: 0,
            buttons,
            shiftKey: forceSelection,
            altKey: forceSelection,
          });
        }

        // xterm's element `mousedown` always calls helper `textarea.focus()`
        // (`CoreBrowserTerminal`). Selection synthesis must not steal the
        // current input-surface focus: losing composer/direct IME dismisses
        // the keyboard, IME padding / visualViewport / crop then jump, and
        // the just-seeded cell range is no longer under the finger. Restoring
        // only the previously focused node keeps selection's no-IME behavior
        // when nothing was focused.
        function restorePreservedInputSurfaceFocus(surface) {
          if (!surface || surface === document.activeElement || typeof surface.focus !== "function") {
            return;
          }
          try {
            surface.focus({ preventScroll: true });
          } catch (_) {
            surface.focus();
          }
        }

        function withPreservedInputSurfaceFocus(run) {
          const surface = document.activeElement;
          const textarea = terminal && terminal.textarea;
          // Android reports Linux: xterm also calls select() for primary
          // selection, which steals focus even when focus() is suppressed.
          const methods = textarea ? { focus: textarea.focus, select: textarea.select } : {};
          for (const method of Object.keys(methods)) {
            try {
              textarea[method] = function preserveInputSurfaceFocus() {};
            } catch (_) {
              // Some hosts freeze native functions on the instance.
            }
          }
          try {
            return run();
          } finally {
            for (const method of Object.keys(methods)) {
              try {
                textarea[method] = methods[method];
              } catch (_) {}
            }
            restorePreservedInputSurfaceFocus(surface);
          }
        }

        function dispatchTouchSelectionMouse(target, type, point, forceSelection, detail, buttons) {
          withPreservedInputSurfaceFocus(() => {
            target.dispatchEvent(
              touchSelectionMouseEvent(type, point, forceSelection, detail, buttons)
            );
          });
        }

        function activateTouchLink(term, element, point) {
          const linkElement = element.querySelector(".xterm-screen");
          if (!linkElement) return false;
          const forceSelection = shouldForceTouchSelection(term);
          // 같은 셀의 다음 탭은 xterm hover cache를 그대로 사용한다.
          // 인접 행을 먼저 조회하여 오래된 line cache를 공개 이벤트로 비운다.
          const screen = linkElement.getBoundingClientRect();
          if (term.rows > 1 && screen.height > 0) {
            const cellHeight = screen.height / term.rows;
            const row = Math.max(0, Math.min(term.rows - 1, Math.floor((point.clientY - screen.top) / cellHeight)));
            const neighbor = row === 0 ? 1 : row - 1;
            dispatchTouchSelectionMouse(linkElement, "mousemove", {
              ...point,
              clientY: screen.top + (neighbor + 0.5) * cellHeight,
            }, forceSelection, 0, 0);
          }
          // xterm discovers both OSC 8 and provider links on mousemove, then
          // requires the same active link across mousedown -> mouseup. Touch
          // pointers do not emit those compatibility events because this
          // bridge cancels their native pointer events, so replay the sequence
          // synchronously while the pointerup still carries user activation.
          dispatchTouchSelectionMouse(linkElement, "mousemove", point, forceSelection, 0, 0);
          if (!linkElement.classList.contains("xterm-cursor-pointer")) return false;
          dispatchTouchSelectionMouse(linkElement, "mousedown", point, forceSelection);
          dispatchTouchSelectionMouse(linkElement, "mouseup", point, forceSelection);
          // Touch has no persistent hover. Clear xterm's underline/cursor state
          // after activation so it cannot linger until the next gesture.
          dispatchTouchSelectionMouse(linkElement, "mouseleave", point, forceSelection, 0, 0);
          return true;
        }

        function clearTouchLongPressTimer() {
          if (!touchGesture || touchGesture.longPressTimer === null) return;
          window.clearTimeout(touchGesture.longPressTimer);
          touchGesture.longPressTimer = null;
        }

        function releaseTouchPointer(element, pointerId) {
          if (element.hasPointerCapture?.(pointerId)) {
            element.releasePointerCapture?.(pointerId);
          }
        }

        function resetTouchGesture(element) {
          if (!touchGesture) return;
          clearTouchLongPressTimer();
          for (const pointerId of touchPointers.keys()) {
            releaseTouchPointer(element, pointerId);
          }
          touchPointers.clear();
          touchGesture = null;
        }

        function terminalMetrics(term) {
          const element = term && term.element;
          if (!element || !term.rows || !term.cols) return null;
          const screen = element.querySelector(".xterm-screen");
          const rect = (screen || element).getBoundingClientRect();
          const fallbackRect = element.getBoundingClientRect();
          const width = rect.width || fallbackRect.width;
          const height = rect.height || fallbackRect.height;
          if (width <= 0 || height <= 0) return null;
          return {
            rect,
            cellWidth: width / term.cols,
            cellHeight: height / term.rows,
            viewportY: (term.buffer && term.buffer.active && term.buffer.active.viewportY) || 0,
          };
        }

        function touchCellCoords(term, point) {
          const metrics = terminalMetrics(term);
          if (!metrics) return null;
          const x = Math.max(0, Math.min(term.cols, Math.floor((point.clientX - metrics.rect.left) / metrics.cellWidth)));
          const viewportRow = Math.max(0, Math.min(term.rows - 1, Math.floor((point.clientY - metrics.rect.top) / metrics.cellHeight)));
          const bufferLength = (term.buffer && term.buffer.active && term.buffer.active.length) || term.rows;
          const y = Math.max(0, Math.min(bufferLength - 1, metrics.viewportY + viewportRow));
          return { x, y };
        }

        function consumeTouchScrollLines(
          term,
          deltaY,
          sensitivity = touchScrollSensitivity,
          gesture = touchGesture,
        ) {
          if (!gesture) return 0;
          const metrics = terminalMetrics(term);
          if (!metrics) return 0;
          // The remainder carries the sub-cell leftover, so the multiplier is
          // applied to the raw finger delta once and never re-applied to it.
          gesture.scrollRemainderPx += -deltaY * sensitivity;
          const exactLines = gesture.scrollRemainderPx / metrics.cellHeight;
          const wholeLines = exactLines < 0 ? Math.ceil(exactLines) : Math.floor(exactLines);
          gesture.scrollRemainderPx -= wholeLines * metrics.cellHeight;
          return wholeLines;
        }

        function scrollTouchTerminal(
          term,
          deltaY,
          sensitivity = touchScrollSensitivity,
          gesture = touchGesture,
        ) {
          if (typeof term.scrollLines !== "function") return;
          const wholeLines = consumeTouchScrollLines(term, deltaY, sensitivity, gesture);
          if (wholeLines === 0) return;
          term.scrollLines(wholeLines);
          updateSelectionHandles(term);
          if (wholeLines < 0) markTerminalUserScroll();
          else markTerminalViewportInteraction();
          // Dragging further up while already at row 0 moves nothing, so this
          // is the only signal that the user wants older output than the
          // attached screen carries.
          if (wholeLines < 0) requestOlderTerminalHistory();
        }

        function sendTerminalCursorScroll(
          term,
          deltaY,
          sensitivity = touchScrollSensitivity,
          gesture = touchGesture,
        ) {
          if (terminalReplayDepth > 0) return;
          const wholeLines = consumeTouchScrollLines(term, deltaY, sensitivity, gesture);
          if (wholeLines === 0) return;
          const applicationCursor = Boolean(
            term && term.modes && term.modes.applicationCursorKeysMode,
          );
          const sequence =
            "\x1b" + (applicationCursor ? "O" : "[") + (wholeLines < 0 ? "A" : "B");
          // Keep each row as its own PTY write. ConPTY can collapse a run of
          // identical cursor sequences from one write into one console event,
          // which makes Codex's transcript pager advance only one row.
          enqueueDiscreteInput(sequence, Math.abs(wholeLines));
        }

        function sendTerminalAppScroll(term, deltaY, point) {
          const element = term && term.element;
          if (!element) return;
          const wheel = new WheelEvent("wheel", {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: point ? point.clientX : 0,
            clientY: point ? point.clientY : 0,
            deltaY: -deltaY,
            deltaMode: 0,
          });
          element.dispatchEvent(wheel);
        }

        function routeOneFingerScroll(term, deltaY, point) {
          if (shouldRouteCodexTranscriptScroll(term)) {
            sendTerminalCursorScroll(term, deltaY, touchScrollSensitivity);
          } else if (isNormalScrollbackMode(term)) {
            scrollTouchTerminal(term, deltaY, touchScrollSensitivity);
          } else if (!hasMouseTracking(term)) {
            sendTerminalCursorScroll(term, deltaY, touchScrollSensitivity);
          } else {
            sendTerminalAppScroll(term, deltaY, point);
          }
        }

        function routeTwoFingerScroll(term, deltaY, point) {
          if (shouldRouteCodexTranscriptScroll(term)) {
            sendTerminalCursorScroll(term, deltaY, twoFingerScrollSensitivity);
          } else if (isNormalScrollbackMode(term)) {
            scrollTouchTerminal(term, deltaY, twoFingerScrollSensitivity);
          } else if (!hasMouseTracking(term)) {
            sendTerminalCursorScroll(term, deltaY, twoFingerScrollSensitivity);
          } else {
            // Mouse-tracking TUI mode routes to the synthesized wheel path,
            // which follows xterm's own scrollSensitivity. Alternate-buffer
            // cursor fallback above keeps the touch gesture's own multiplier.
            sendTerminalAppScroll(term, deltaY, point);
          }
        }

        function startTouchSelection(term, pointerId) {
          if (!touchGesture || touchGesture.pointerId !== pointerId || touchGesture.mode !== "pending") return;
          touchGesture.mode = "selecting";
          touchGesture.scrollRemainderPx = 0;
          // Do not dispatch xterm's element `mousedown`: CoreBrowserTerminal
          // always focuses its helper textarea, and a focus request alone can
          // reopen a system-dismissed Android IME. The pinned xterm selection
          // service owns the exact word rules without that input side effect.
          term.clearSelection();
          const selectionService = term._core && term._core._selectionService;
          const selectionEvent = touchSelectionMouseEvent(
            "mousedown",
            touchGesture.startPoint,
            false,
            2,
            0
          );
          if (
            selectionService &&
            typeof selectionService._selectWordAtCursor === "function" &&
            selectionService._selectWordAtCursor(selectionEvent, true)
          ) {
            // Touch copy is handled on release; Linux primary selection would
            // focus/select the helper textarea and dismiss the composer IME.
            selectionService.refresh();
            selectionService._fireEventIfSelectionChanged();
          }
          const selection = term.getSelectionPosition && term.getSelectionPosition();
          touchGesture.selectionSeed = selection
            ? {
                start: { x: selection.start.x, y: selection.start.y },
                end: { x: selection.end.x, y: selection.end.y },
              }
            : null;
          updateTerminalControls();
          updateSelectionHandles(term);
        }

        function triggerTouchTapSelection(term, element, point, detail) {
          const forceSelection = shouldForceTouchSelection(term);
          dispatchTouchSelectionMouse(element, "mousedown", point, forceSelection, detail);
          dispatchTouchSelectionMouse(document, "mouseup", point, forceSelection, detail);
          updateTerminalControls();
          updateSelectionHandles(term);
        }

        function handleTouchTap(term, element, point) {
          const now = Date.now();
          const isSameTapCluster =
            now - lastTouchTap.time <= INTERNAL_TOUCH_MULTI_TAP_DELAY_MS &&
            touchDistance(point, lastTouchTap) <= INTERNAL_TOUCH_TAP_SLOP_PX;
          const count = isSameTapCluster ? lastTouchTap.count + 1 : 1;
          lastTouchTap = { time: now, x: point.clientX, y: point.clientY, clientX: point.clientX, clientY: point.clientY, count };

          if (count === 2) {
            triggerTouchTapSelection(term, element, point, 2);
            return;
          }
          if (count >= 3) {
            triggerTouchTapSelection(term, element, point, 3);
            lastTouchTap.count = 0;
            return;
          }

          if (activateTouchLink(term, element, point)) return;

          if (currentInputMode() === "direct") {
            term.focus?.();
          }

          if (term.hasSelection && term.hasSelection()) {
            term.clearSelection();
            updateTerminalControls();
            updateSelectionHandles(term);
          }
          // ADR-0188: a tap on plain text is a discovery trigger. An underlined
          // path is opened by handlePathLinkPointerUp before we get here.
          queuePathLinkPointEvaluation(point);
          // The terminal surface is the largest mobile input target. A plain
          // single tap in Composer mode routes the gesture to the visible
          // textarea; selection and link gestures keep their existing no-IME
          // behavior.
          focusComposerFromTerminalTap();
        }

        function selectionRange(start, end, cols) {
          const forward = start.y < end.y || (start.y === end.y && start.x <= end.x);
          const first = forward ? start : end;
          const last = forward ? end : start;
          return {
            start: first,
            length: Math.max(0, (last.y - first.y) * cols + (last.x - first.x)),
          };
        }

        function applySelectionRange(term, anchor, focus) {
          const range = selectionRange(anchor, focus, term.cols);
          if (range.length <= 0) {
            term.clearSelection();
          } else {
            term.select(range.start.x, range.start.y, range.length);
          }
          updateTerminalControls();
          updateSelectionHandles(term);
        }

        function extendTouchSelection(term, gesture, point) {
          const seed = gesture && gesture.selectionSeed;
          const focus = touchCellCoords(term, point);
          if (!seed || !focus) return;
          const offset = (position) => position.y * term.cols + position.x;
          const focusOffset = offset(focus);
          const startOffset = offset(seed.start);
          const endOffset = offset(seed.end);

          if (focusOffset < startOffset) {
            applySelectionRange(term, seed.end, focus);
          } else if (focusOffset > endOffset) {
            applySelectionRange(term, seed.start, focus);
          } else {
            applySelectionRange(term, seed.start, seed.end);
          }
        }

        function handleSelectionMouseupAfterInteraction() {
          copySelectionAfterInteraction();
        }

        function updateSelectionHandles(term) {
          if (!selectionHandles || !term || !term.getSelectionPosition || !term.hasSelection()) {
            if (selectionHandles) {
              selectionHandles.start.style.display = "none";
              selectionHandles.end.style.display = "none";
            }
            return;
          }
          const selection = term.getSelectionPosition();
          const metrics = terminalMetrics(term);
          if (!selection || !metrics) return;
          const hostRect = terminalHost.getBoundingClientRect();

          const place = (handle, pos) => {
            const viewportRow = pos.y - metrics.viewportY;
            if (viewportRow < 0 || viewportRow >= term.rows) {
              handle.style.display = "none";
              return;
            }
            handle.style.left = `${metrics.rect.left - hostRect.left + pos.x * metrics.cellWidth}px`;
            handle.style.top = `${metrics.rect.top - hostRect.top + (viewportRow + 1) * metrics.cellHeight}px`;
            handle.style.display = "block";
            const boundaryX = metrics.rect.left + pos.x * metrics.cellWidth;
            const viewport = window.visualViewport;
            const left = Math.max(hostRect.left, viewport?.offsetLeft || 0);
            const right = Math.min(hostRect.right, (viewport?.offsetLeft || 0) + (viewport?.width || window.innerWidth));
            handle.dataset.inward = String(handle === selectionHandles.start
              ? boundaryX - handle.offsetWidth < left
              : boundaryX + handle.offsetWidth > right);
          };

          place(selectionHandles.start, selection.start);
          place(selectionHandles.end, selection.end);
        }

        function installSelectionHandles(term) {
          if (selectionHandles) return;
          const start = document.createElement("div");
          const end = document.createElement("div");
          start.className = "touch-selection-handle";
          end.className = "touch-selection-handle";
          start.dataset.handle = "start";
          end.dataset.handle = "end";
          terminalHost.append(start, end);
          selectionHandles = { start, end };

          const magnifier = document.createElement("div");
          magnifier.className = "touch-selection-magnifier";
          magnifier.setAttribute("aria-hidden", "true");
          magnifier.hidden = true;
          document.body.append(magnifier);
          let magnifierFrame = null;

          const hideMagnifier = () => {
            if (magnifierFrame !== null) window.cancelAnimationFrame(magnifierFrame);
            magnifierFrame = null;
            magnifier.hidden = true;
            magnifier.replaceChildren();
          };
          const updateMagnifier = () => {
            magnifierFrame = null;
            const drag = selectionHandleDrag;
            const metrics = terminalMetrics(term);
            const rows = term.element?.querySelector(".xterm-rows");
            if (!drag || !metrics || !rows || document.hidden) {
              hideMagnifier();
              return;
            }
            const coords = touchCellCoords(term, {
              clientX: drag.point.clientX - drag.offsetX,
              clientY: drag.point.clientY - drag.offsetY,
            });
            if (!coords) return;
            const row = coords.y - metrics.viewportY;
            const zoom = 1.8;
            magnifier.hidden = false;
            // Reuse the rendered glyph styles (including wide characters and
            // ANSI colors), copying only the rows visible through the lens.
            const content = document.createElement("div");
            content.className = `${term.element.className} touch-selection-magnifier-content`;
            const copy = rows.cloneNode(false);
            const radius = Math.ceil(magnifier.clientHeight / (2 * zoom * metrics.cellHeight));
            const first = Math.max(0, row - radius);
            for (let i = first; i <= Math.min(rows.children.length - 1, row + radius); i++) {
              copy.append(rows.children[i].cloneNode(true));
            }
            copy.style.position = "absolute";
            copy.style.top = `${first * metrics.cellHeight}px`;
            content.append(copy);
            const selection = term.element.querySelector(".xterm-selection");
            if (selection) content.append(selection.cloneNode(true));
            magnifier.replaceChildren(content);
            const viewport = window.visualViewport;
            const left = viewport?.offsetLeft || 0;
            const top = viewport?.offsetTop || 0;
            const width = viewport?.width || window.innerWidth;
            const height = viewport?.height || window.innerHeight;
            magnifier.style.left = `${Math.max(left + 8, Math.min(left + width - magnifier.offsetWidth - 8, drag.point.clientX - magnifier.offsetWidth / 2))}px`;
            const above = drag.point.clientY - magnifier.offsetHeight - 36;
            const lensTop = above >= top + 8 ? above : drag.point.clientY + 36;
            magnifier.style.top = `${Math.max(top + 8, Math.min(top + height - magnifier.offsetHeight - 8, lensTop))}px`;
            content.style.width = `${metrics.rect.width}px`;
            content.style.height = `${metrics.rect.height}px`;
            content.style.transform = `translate(${magnifier.clientWidth / 2 - coords.x * metrics.cellWidth * zoom}px, ${magnifier.clientHeight / 2 - (row + 0.5) * metrics.cellHeight * zoom}px) scale(${zoom})`;
          };
          const scheduleMagnifier = () => {
            if (selectionHandleDrag && magnifierFrame === null) {
              magnifierFrame = window.requestAnimationFrame(updateMagnifier);
            }
          };
          term.onRender?.(scheduleMagnifier);
          term.onScroll?.(scheduleMagnifier);

          const onHandlePointerDown = (event) => {
            if (!isTouchPointer(event)) return;
            const selection = term.getSelectionPosition && term.getSelectionPosition();
            if (!selection) return;
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
            const role = event.currentTarget.dataset.handle;
            const metrics = terminalMetrics(term);
            if (!metrics || selectionHandleDrag) return;
            const boundary = selection[role];
            selectionHandleDrag = {
              pointerId: event.pointerId,
              role,
              anchor: role === "start" ? selection.end : selection.start,
              point: touchPointFromEvent(event),
              offsetX: event.clientX - (metrics.rect.left + boundary.x * metrics.cellWidth),
              offsetY: event.clientY - (metrics.rect.top + (boundary.y - metrics.viewportY + 0.5) * metrics.cellHeight),
            };
            event.currentTarget.setPointerCapture?.(event.pointerId);
            scheduleMagnifier();
          };

          const onHandlePointerMove = (event) => {
            if (!selectionHandleDrag || event.pointerId !== selectionHandleDrag.pointerId) return;
            event.preventDefault();
            event.stopPropagation();
            selectionHandleDrag.point = touchPointFromEvent(event);
            const coords = touchCellCoords(term, {
              clientX: event.clientX - selectionHandleDrag.offsetX,
              clientY: event.clientY - selectionHandleDrag.offsetY,
            });
            if (!coords) return;
            applySelectionRange(term, selectionHandleDrag.anchor, coords);
            scheduleMagnifier();
          };

          const onHandlePointerUp = (event) => {
            if (!selectionHandleDrag || event.pointerId !== selectionHandleDrag.pointerId) return;
            event.preventDefault();
            event.stopPropagation();
            const target = event.currentTarget;
            if (target.hasPointerCapture?.(event.pointerId)) {
              target.releasePointerCapture?.(event.pointerId);
            }
            selectionHandleDrag = null;
            hideMagnifier();
            updateSelectionHandles(term);
            copySelectionAfterInteraction();
          };

          for (const handle of [start, end]) {
            handle.addEventListener("pointerdown", onHandlePointerDown, { passive: false });
            handle.addEventListener("pointermove", onHandlePointerMove, { passive: false });
            handle.addEventListener("pointerup", onHandlePointerUp, { passive: false });
            handle.addEventListener("pointercancel", onHandlePointerUp, { passive: false });
            handle.addEventListener("lostpointercapture", onHandlePointerUp);
          }
          window.addEventListener("blur", () => {
            selectionHandleDrag = null;
            hideMagnifier();
          });
          document.addEventListener("visibilitychange", () => {
            if (!document.hidden) return;
            selectionHandleDrag = null;
            hideMagnifier();
          });
        }

        function enterTwoFingerScroll(term) {
          const center = touchCenterPoint();
          if (!center) return;
          clearTouchLongPressTimer();
          touchGesture = {
            pointerId: null,
            mode: "twoFingerScrolling",
            startPoint: center,
            lastY: center.clientY,
            longPressTimer: null,
            scrollRemainderPx: 0,
          };
        }

        function installTouchSelectionBridge(term) {
          const element = term && term.element;
          if (!element || element.dataset.touchSelectionBridge === "true") return;
          element.dataset.touchSelectionBridge = "true";

          // The crop can expose blank viewport above xterm; it must receive
          // the same edge-opening gestures as the rendered terminal rows.
          const surface = $("terminalViewport");
          const pointerOptions = { passive: false };

          surface.addEventListener("pointerdown", (event) => {
            if (!isTouchPointer(event)) return;
            const point = rememberTouchPointer(event);
            event.preventDefault();
            event.stopPropagation();
            element.setPointerCapture?.(event.pointerId);
            if (touchPointers.size >= 2) {
              enterTwoFingerScroll(term);
              return;
            }
            if (touchGesture !== null) return;
            const rect = surface.getBoundingClientRect();
            const navigationOpen = navToggleButton.getAttribute("aria-expanded") === "true";
            const edge =
              edgeSwipeDrawersEnabled && mobileLayout && !navigationOpen && !remoteOverlayOpen()
                ? point.clientX <= rect.left + EDGE_SWIPE_HIT_PX
                  ? "left"
                  : leaseId &&
                      ((["github", "worktrees"].includes(rightSwipeView) && activeTerminalId) || rightSwipeView === "memo" ||
                        (rightSwipeView === "quickTerminal" && quickTerminalAvailable() && !quickSelection) ||
                        (rightSwipeView === "files" && fileViewerToken)) &&
                      point.clientX >= rect.right - EDGE_SWIPE_HIT_PX
                    ? "right"
                    : null
                : null;
            touchGesture = {
              pointerId: event.pointerId,
              mode: "pending",
              edge,
              startPoint: point,
              lastY: point.clientY,
              selectionSeed: null,
              movedBeyondTapSlop: false,
              longPressTimer: null,
              scrollRemainderPx: 0,
            };
            if (!activeTerminalId) return;
            touchGesture.longPressTimer = window.setTimeout(
              () => startTouchSelection(term, event.pointerId),
              INTERNAL_TOUCH_LONG_PRESS_DELAY_MS
            );
          }, pointerOptions);

          surface.addEventListener("pointermove", (event) => {
            if (!isTouchPointer(event) || !touchPointers.has(event.pointerId)) return;
            const point = rememberTouchPointer(event);
            event.preventDefault();
            event.stopPropagation();

            if (touchGesture && touchGesture.mode === "twoFingerScrolling") {
              const center = touchCenterPoint();
              if (!center) return;
              const deltaY = center.clientY - touchGesture.lastY;
              touchGesture.lastY = center.clientY;
              routeTwoFingerScroll(term, deltaY, center);
              return;
            }

            if (!touchGesture || event.pointerId !== touchGesture.pointerId) return;

            if (touchGesture.mode === "pending" && touchGesture.edge) {
              const movedX = point.clientX - touchGesture.startPoint.clientX;
              const movedY = point.clientY - touchGesture.startPoint.clientY;
              const openingDistance = touchGesture.edge === "left" ? movedX : -movedX;
              if (Math.hypot(movedX, movedY) > INTERNAL_TOUCH_SCROLL_SLOP_PX) {
                touchGesture.movedBeyondTapSlop = true;
                clearTouchLongPressTimer();
              }
              if (
                openingDistance >= EDGE_SWIPE_DISTANCE_PX &&
                openingDistance > Math.abs(movedY) * 1.25
              ) {
                const edge = touchGesture.edge;
                clearTouchLongPressTimer();
                touchGesture.mode = "edgeOpened";
                if (edge === "left") setNavigationOpen(true);
                else if (rightSwipeView === "github") openRemoteGithubView();
                else if (rightSwipeView === "worktrees") worktreeView.open();
                else if (rightSwipeView === "memo") memoView.open();
                else if (rightSwipeView === "quickTerminal") requestQuickTerminal();
                else openCurrentFileExplorer();
              } else if (
                openingDistance < -INTERNAL_TOUCH_SCROLL_SLOP_PX ||
                (Math.abs(movedY) > INTERNAL_TOUCH_SCROLL_SLOP_PX &&
                  Math.abs(movedY) > Math.abs(movedX))
              ) {
                touchGesture.edge = null;
              } else {
                return;
              }
            }

            if (touchGesture.mode === "edgeOpened") return;
            if (!activeTerminalId) return;

            if (touchGesture.mode === "pending") {
              const movedX = point.clientX - touchGesture.startPoint.clientX;
              const movedY = point.clientY - touchGesture.startPoint.clientY;
              if (Math.hypot(movedX, movedY) <= INTERNAL_TOUCH_SCROLL_SLOP_PX) return;
              clearTouchLongPressTimer();
              touchGesture.mode = "scrolling";
            }

            if (touchGesture.mode === "scrolling") {
              const deltaY = point.clientY - touchGesture.lastY;
              touchGesture.lastY = point.clientY;
              routeOneFingerScroll(term, deltaY, point);
              return;
            }

            extendTouchSelection(term, touchGesture, point);
          }, pointerOptions);

          const finishTouchSelection = (event) => {
            if (!isTouchPointer(event) || !touchPointers.has(event.pointerId)) return;
            const point = touchPointFromEvent(event);
            event.preventDefault();
            event.stopPropagation();
            touchPointers.delete(event.pointerId);
            releaseTouchPointer(element, event.pointerId);
            if (touchGesture && touchGesture.mode === "twoFingerScrolling") {
              if (touchPointers.size >= 2) {
                const center = touchCenterPoint();
                if (center) touchGesture.lastY = center.clientY;
                return;
              }
              resetTouchGesture(element);
              updateTerminalControls();
              return;
            }
            if (!touchGesture || event.pointerId !== touchGesture.pointerId) return;
            clearTouchLongPressTimer();
            if (!activeTerminalId) {
              resetTouchGesture(element);
              return;
            }
            if (
              event.type === "pointerup" &&
              touchGesture.mode === "pending" &&
              !touchGesture.movedBeyondTapSlop &&
              touchDistance(touchGesture.startPoint, point) <= INTERNAL_TOUCH_SCROLL_SLOP_PX
            ) {
              handleTouchTap(term, element, point);
            }
            resetTouchGesture(element);
            updateTerminalControls();
            updateSelectionHandles(term);
            copySelectionAfterInteraction();
          };

          surface.addEventListener("pointerup", finishTouchSelection, pointerOptions);
          surface.addEventListener("pointercancel", finishTouchSelection, pointerOptions);

          // Every touch gesture on the surface is driven by the pointer handlers
          // above, so the browser must not run its own. `touch-action: none`
          // does not hold here: the viewport and xterm's scrollers are scroll
          // containers, which restart the effective touch-action. A fast swipe
          // (the edge flick that opens the menu, a terminal scroll) then leaves
          // an invisible browser fling, and the next tap within about a second
          // only stops that fling and produces no click. Pointer
          // preventDefault cannot cancel browser gestures; touchmove can.
          surface.addEventListener(
            "touchmove",
            (event) => {
              if (event.cancelable) event.preventDefault();
            },
            pointerOptions
          );
        }

        // CSI query sequences whose only effect is to make the terminal emit a
        // reply. The remote xterm is a display mirror; the desktop pane is the
        // authoritative responder, so the mirror must answer none of these
        // (issue #480). Keyed the way xterm's parser matches — prefix (private
        // marker), intermediates, final byte. Pure queries carry no display
        // side effect, so a handler that returns true only drops the reply.
        // DECSCUSR (CSI SP q) is intentionally left alone; only XTVERSION
        // (CSI > q) is suppressed.
        const MIRROR_SUPPRESSED_CSI = [
          { final: "n" }, // DSR / cursor position report (ANSI)
          { prefix: "?", final: "n" }, // DSR (DEC private)
          { final: "c" }, // Primary Device Attributes
          { prefix: ">", final: "c" }, // Secondary Device Attributes
          { prefix: "=", final: "c" }, // Tertiary Device Attributes
          { intermediates: "$", final: "p" }, // DECRQM (ANSI)
          { prefix: "?", intermediates: "$", final: "p" }, // DECRQM (DEC private)
          { prefix: ">", final: "q" }, // XTVERSION
        ];

        // OSC 4/10/11/12 can stack color setters and queries in one payload.
        // Parser handlers are all-or-nothing, so claim every payload containing
        // a query and apply only its setter slots synchronously at that parser
        // position. Re-entering term.write here would append the setter behind
        // the current write buffer and reverse it with later setters/resets.
        const MIRROR_SUPPRESSED_COLOR_OSC = [4, 10, 11, 12];

        function mirrorColorSetterCalls(ident, data) {
          const fields = data.split(";");
          if (ident === 4) {
            let containsQuery = false;
            const setterFields = [];
            for (let index = 0; index + 1 < fields.length; index += 2) {
              const colorIndex = fields[index];
              const specification = fields[index + 1];
              const parsedIndex = /^\d+$/.test(colorIndex)
                ? Number(colorIndex)
                : -1;
              if (
                parsedIndex >= 0 &&
                parsedIndex <= 255 &&
                specification === "?"
              ) {
                containsQuery = true;
              } else {
                setterFields.push(colorIndex, specification);
              }
            }
            if (!containsQuery) return null;
            return setterFields.length
              ? [{ ident: 4, data: setterFields.join(";") }]
              : [];
          }

          let containsQuery = false;
          const setterCalls = [];
          for (
            let offset = 0;
            offset < fields.length && ident + offset <= 12;
            offset += 1
          ) {
            const specification = fields[offset];
            if (specification === "?") {
              containsQuery = true;
            } else if (specification) {
              setterCalls.push({ ident: ident + offset, data: specification });
            }
          }
          return containsQuery ? setterCalls : null;
        }

        function applyMirrorColorSetter(term, ident, data) {
          // xterm 6.0.0 exposes the built-in OSC color handlers through this
          // pinned private adapter. Calling them directly keeps the mutation at
          // the exact parser position while the custom handler suppresses only
          // REPORT events. A missing/changed adapter must fail loudly rather
          // than silently reordering or dropping a setter.
          const inputHandler = term && term._core && term._core._inputHandler;
          let setter = null;
          if (ident === 4) setter = inputHandler && inputHandler.setOrReportIndexedColor;
          else if (ident === 10) setter = inputHandler && inputHandler.setOrReportFgColor;
          else if (ident === 11) setter = inputHandler && inputHandler.setOrReportBgColor;
          else if (ident === 12) setter = inputHandler && inputHandler.setOrReportCursorColor;
          if (
            typeof setter !== "function" ||
            setter.call(inputHandler, data) !== true
          ) {
            throw new Error(
              `xterm color setter adapter unavailable for OSC ${ident}`,
            );
          }
        }

        // A running program's queries are answered once, by the desktop pane.
        // Without this the mirror answers them a second time — every prompt
        // render emits DSR, and reconnect replays the whole scrollback at once —
        // and those replies land on the shell prompt as stray input (issue #480).
        function suppressMirrorQueryReplies(term) {
          const parser = term.parser;
          if (!parser) return;
          if (typeof parser.registerCsiHandler === "function") {
            for (const id of MIRROR_SUPPRESSED_CSI) {
              parser.registerCsiHandler(id, () => true);
            }
          }
          if (typeof parser.registerOscHandler === "function") {
            for (const ident of MIRROR_SUPPRESSED_COLOR_OSC) {
              parser.registerOscHandler(ident, (data) => {
                const setterCalls = mirrorColorSetterCalls(ident, data);
                if (setterCalls === null) return false;
                for (const setterCall of setterCalls) {
                  applyMirrorColorSetter(
                    term,
                    setterCall.ident,
                    setterCall.data,
                  );
                }
                return true;
              });
            }
          }
        }

        // Cell clusters of a preedit string, from the one width table this
        // surface uses (`unicode-provider.js`, ADR-0058). The fallback only
        // runs when that asset is missing — the same degraded state the
        // provider registration above already warns about — and then splits per
        // code point, so a combining mark shows as its own box instead of
        // widening its base. Wrong, but bounded and still cell-aligned.
        function compositionCellClusters(text) {
          const provider = window.LaymuxUnicodeProvider;
          if (provider && typeof provider.splitCellClusters === "function") {
            return provider.splitCellClusters(text);
          }
          return Array.from(text, (segment) => ({
            segment,
            width: provider && typeof provider.wcwidth === "function"
              ? provider.wcwidth(segment.codePointAt(0) || 0)
              : 1,
          }));
        }

        // Lay the IME preedit on the cells its committed text will occupy
        // (ADR-0171).
        //
        // xterm's DOM renderer gives every committed span a per-glyph
        // letter-spacing (`_setDefaultSpacing`) so the glyph fills exactly the
        // cells `wcwidth` claims for it. Its composition view gets no such
        // spacing: it is the raw preedit string laid out at the font's natural
        // advance. A Hangul syllable advances ~1 cell in the fallback face while
        // the committed run takes 2, so the composing text renders narrower than
        // itself and every glyph jumps right the moment the IME commits.
        //
        // Fix the layout, not the position: xterm already anchors the view at the
        // cursor cell and keeps it there (`updateCompositionElements`), so only
        // the view's own content is re-laid here — one inline-block box per
        // cluster, each exactly as many cells wide as the buffer will spend.
        // xterm writes `textContent` on compositionstart and compositionupdate
        // only, and these listeners are registered on the same textarea after
        // its own, so nothing overwrites the boxes afterwards. The box widths
        // also give `updateCompositionElements` a correctly sized rect to
        // mirror onto the helper textarea, which is where the OS candidate
        // window anchors (ADR-0061).
        //
        // Not in scope: the view still does not wrap at the right edge — that is
        // xterm's own `white-space: nowrap` behaviour and is unchanged here.
        function installCompositionCellLayout(term) {
          const textarea = term.textarea;
          const view = term.element && term.element.querySelector(".composition-view");
          if (!textarea || !view) return;
          const relayout = (text) => {
            const metrics = terminalMetrics(term);
            const cellWidth = metrics ? metrics.cellWidth : 0;
            if (!text || !(cellWidth > 0)) {
              view.replaceChildren();
              return;
            }
            const cells = compositionCellClusters(text).map((cluster) => {
              const cell = document.createElement("span");
              cell.className = "remote-composition-cell";
              setRemoteText(cell, cluster.segment);
              cell.style.width = `${Math.max(0, cluster.width) * cellWidth}px`;
              return cell;
            });
            view.replaceChildren(...cells);
          };
          textarea.addEventListener("compositionstart", () => relayout(""));
          textarea.addEventListener("compositionupdate", (event) => relayout(event.data || ""));
          // xterm drops `.active` here, so the view is hidden either way; clearing
          // keeps a stale preedit from flashing when the next composition starts.
          textarea.addEventListener("compositionend", () => relayout(""));
        }

        function ensureTerminal(appearance = {}) {
          if (terminal) return terminal;
          const TerminalCtor = window.Terminal;
          const FitAddonCtor = window.FitAddon && window.FitAddon.FitAddon;
          const WebLinksAddonCtor =
            window.WebLinksAddon && window.WebLinksAddon.WebLinksAddon;
          if (!TerminalCtor || !FitAddonCtor) {
            throw remoteError(t("xterm assets failed to load"));
          }
          applyTerminalSurfaceBackground(appearance);
          adoptTouchScrollSensitivity(appearance);
          terminal = new TerminalCtor(terminalOptionsForAppearance(appearance));
          // Register the shared width provider before any write so no row is ever
          // laid out with xterm default Unicode 6 widths and then measured with
          // these (ADR-0058, issue #538). Degrade rather than break if the asset
          // is unavailable: the terminal stays usable on xterm own widths.
          //
          // Unlike the desktop, a silent fallback here does not resurrect a second
          // source of truth — the asset is the only table on this surface. But it
          // is undiagnosable, and the symptom ("only lines with emoji wrap at the
          // wrong column") gives no path to the cause, so both miss paths warn.
          //
          // `terminal.unicode` is read outside the try on purpose: it is a
          // proposed API and only exists because `terminalOptionsForAppearance`
          // sets `allowProposedApi: true` (already required for IDecoration). If
          // that option ever goes away this read throws during terminal creation
          // rather than degrading, which is the louder and correct failure.
          const unicodeProvider = window.LaymuxUnicodeProvider;
          if (unicodeProvider && terminal.unicode) {
            try {
              terminal.unicode.register(unicodeProvider);
              terminal.unicode.activeVersion = unicodeProvider.version;
            } catch (error) {
              console.warn(
                "laymux: cell-width provider registration failed; falling back to xterm default widths",
                error
              );
            }
          } else {
            // The more likely miss in practice: the asset 404d, was blocked, or a
            // cached page.html predates the script tag.
            console.warn(
              "laymux: cell-width provider unavailable; falling back to xterm default widths",
              { assetLoaded: !!unicodeProvider, unicodeApi: !!terminal.unicode }
            );
          }
          fitAddon = new FitAddonCtor();
          terminal.loadAddon(fitAddon);
          // Keep the terminal usable if this non-core asset is unavailable;
          // OSC 8 links still use linkHandler and the Rust asset test guards
          // the production bundle. Plain-text link activation degrades only.
          if (WebLinksAddonCtor) {
            const webLinksAddon = new WebLinksAddonCtor((event, uri) =>
              activateRemoteUrlLink(uri, event)
            );
            terminal.loadAddon(webLinksAddon);
          }
          // Link providers are additive. Keep the Remote terminal usable when
          // a minimal or older xterm surface does not expose this optional API.
          if (typeof terminal.registerLinkProvider === "function") {
            const paneLinks = remotePaneLinkDependencies({
              getSnapshot: () => navigationState,
              getContext: () => ({
                terminalId: activeTerminalId, leaseId, outputEpoch: terminalOutputGeneration,
                ready: composerReady && terminalReplayDepth === 0 && navMovePending === 0 && socket?.readyState === 1,
              }),
              loadSnapshot: () => remoteFetch("/remote/v1/navigation"),
              installSnapshot: (data) => installNavigationSnapshot(data),
              select: (target) => selectTerminal(target.terminalId, { focusHost: true, refreshNavigation: true }),
              onError: (error) => setStatus(tr`Pane navigation failed: ${error.message || error}`, true),
            });
            terminal.registerLinkProvider(createPaneLinkProvider(terminal, paneLinks));
            paneLinkUnderlines = installPaneLinkUnderlines(terminal, paneLinks);
            terminal.registerLinkProvider(createRemoteAgentResumeLinkProvider(terminal, {
              getContext: () => ({
                terminalId: activeTerminalId,
                leaseId,
                outputEpoch: terminalOutputGeneration,
                ready: composerReady && terminalReplayDepth === 0 && navMovePending === 0 && socket?.readyState === 1,
              }),
              run: (task) => {
                flushPendingInput();
                const operation = inputWriteChain.catch(() => {}).then(task);
                inputWriteChain = operation.catch(() => {});
                return operation;
              },
              loadCommands: async (context) => {
                const data = await remoteFetch("/remote/v1/navigation");
                const info = data.terminals?.find((info) => info.id === context.terminalId);
                return { commands: data.agentCommands, isShell: info?.activity?.type === "shell" && !info.commandRunning };
              },
              submit: (context, command) => writeTerminalInput(context.terminalId, context.leaseId, command, true),
              onError: (error) => setStatus(tr`Resume failed: ${error.message || error}`, true),
            }));
            // Touch has no hover to reveal a provider link (ADR-0316).
            installAgentResumeUnderlines(terminal, "remote-resume-link-decoration");
            terminal.registerLinkProvider(createRemotePrLinkProvider(terminal));
          }
          terminal.open(terminalSizer);
          terminal.attachCustomWheelEventHandler?.(
            createCodexTranscriptWheelHandler({
              terminal,
              isEnabled: isCodexTranscriptScrollEnabled,
              isCodexActive: () => activeComposerAgentName() === "Codex",
              isLocalControlAllowed: () =>
                terminalReplayDepth === 0 && Boolean(leaseId && activeTerminalId),
              emitInput: enqueueDiscreteInput,
            })
          );
          // xterm's helper textarea ships autocorrect/autocapitalize/spellcheck
          // off but omits autocomplete, so mobile browsers offer password,
          // credit-card, and location autofill over the direct-input keyboard
          // (issue #503). Match the composer/file-path fields and opt out.
          terminal.textarea?.setAttribute("autocomplete", "off");
          suppressMirrorQueryReplies(terminal);
          terminalHost.addEventListener(
            "focusin",
            (event) => {
              if (
                currentInputMode() === "composer" &&
                terminal &&
                event.target === terminal.textarea
              ) {
                queueMicrotask(() => terminal?.blur?.());
              }
            },
            true
          );
          terminalHost.addEventListener("paste", handleDirectTerminalPaste, true);
          // Any pointer interaction can become a scrollbar drag or a touch
          // scroll. A later Composer focus in the same gesture schedules a new
          // hide request; otherwise this preserves the viewport the user chose.
          terminalHost.addEventListener("pointerdown", markTerminalViewportInteraction, true);
          // Mouse wheel at row 0: xterm swallows the event without scrolling,
          // so ask for older history from here instead of from onScroll.
          terminalHost.addEventListener(
            "wheel",
            (event) => {
              if (event.deltaY === 0) return;
              if (event.deltaY < 0 && isNormalScrollbackMode(terminal)) {
                markTerminalUserScroll();
                requestOlderTerminalHistory();
              } else {
                markTerminalViewportInteraction();
              }
            },
            { passive: true }
          );
          // xterm scrolls the viewport itself on Shift+PageUp, so that scroll
          // surfaces only as `onScroll`. Stamp the key that caused it. Plain
          // PageUp and Home go to the PTY instead and must not vouch for
          // anything. A pointer press is deliberately not a vouch: a selection
          // drag auto-scrolls to row 0 too, and replacing the screen under a
          // drag in progress would destroy the selection being made.
          terminalHost.addEventListener(
            "keydown",
            (event) => {
              if (event.shiftKey && event.key === "PageUp") markTerminalUserScroll();
              else if (event.shiftKey && event.key === "PageDown") {
                markTerminalViewportInteraction();
              }
            },
            true
          );
          installSelectionHandles(terminal);
          installTouchSelectionBridge(terminal);
          installCompositionCellLayout(terminal);
          terminal.onData((data) => {
            // Known query replies are already suppressed at the parser
            // (suppressMirrorQueryReplies). This is the catch-all for the
            // reconnect flood (issue #480): a whole-scrollback replay can make
            // xterm emit replies to any sequence we did not enumerate, so drop
            // all onData while a replay write is in flight and forward only
            // genuine user input.
            if (terminalReplayDepth > 0) return;
            if (isAlternateBufferCursorInput(terminal, data)) {
              enqueueDiscreteInput(data);
              return;
            }
            enqueueInput(data);
          });
          terminal.onResize(({ cols, rows }) => {
            schedulePathLinkSelectionEvaluation();
            // ADR-0224: reflow moves every cell, so the chip's captured range
            // no longer means anything.
            dismissLinkChip();
            // Reflow moves every cell: the previous screen scan is void and its
            // signature must not suppress the rescan (ADR-0188).
            clearPathLinkScope("screen");
            pathLinkVerifiedScreenSignature = null;
            schedulePathLinkIdleScan();
            queueResize(cols, rows);
          });
          terminal.onSelectionChange(() => {
            updateTerminalControls();
            updateSelectionHandles(terminal);
            if (!terminal.hasSelection()) lastCopiedSelection = "";
            // ADR-0224: *starting* a selection dismisses the chip. Clearing one
            // does not — the window-capture pointerup that arms a chip runs
            // before xterm settles its selection, so keying off every change
            // would kill the chip on the very tap that opened it.
            if (terminal.hasSelection()) dismissLinkChip();
            // Dragging emits one event per changed cell. Clear stale visuals
            // immediately, but wait for the selection to settle before the
            // HTTP -> bridge -> filesystem validation.
            schedulePathLinkSelectionEvaluation();
            // A screen scan deferred by a live selection otherwise has no
            // wake-up after the selection is released (ADR-0220).
            schedulePathLinkIdleScan();
          });
          terminal.onScroll?.(() => {
            updateSelectionHandles(terminal);
            updateScrollToBottomButton(terminal);
            scheduleCropTransform();
            // ADR-0224: the chip is parked at absolute host coordinates and does
            // not follow a marker, so a scroll retires it.
            dismissLinkChip();
            // A new viewport is a new screen to scan once it settles (ADR-0188).
            schedulePathLinkIdleScan();
            // Only a viewport that *arrives* at row 0 under a gesture counts as
            // reaching the top. Snapshot replay and a pane with no scrollback
            // both sit at row 0 without the user asking for anything, and a
            // flood that fills the scrollback pushes a parked viewport down to
            // row 0 on its own. Pulling further up is the gesture handlers'
            // signal, not this one.
            const viewportY = terminal.buffer?.active?.viewportY ?? 0;
            const previousViewportY = lastTerminalViewportY;
            lastTerminalViewportY = viewportY;
            if (viewportY === 0 && previousViewportY > 0 && terminalScrollIsUserDriven()) {
              requestOlderTerminalHistory();
            }
          });
          terminal.onCursorMove?.(() => updateCropTransform());
          terminal.onRender?.(() => scheduleCropTransform());
          // Entering the alternate buffer while a height-shrink crop is active
          // must re-fit so full-screen apps get the real surface rows.
          terminal.buffer?.onBufferChange?.(() => {
            schedulePathLinkSelectionEvaluation();
            // Alternate-buffer switches replace the visible screen wholesale.
            clearPathLinkScope("screen");
            pathLinkVerifiedScreenSignature = null;
            schedulePathLinkIdleScan();
            scheduleTerminalFit(Boolean(activeTerminalId));
          });
          if ("ResizeObserver" in window) {
            resizeObserver = new ResizeObserver(() => {
              fitTerminal();
              scheduleComposerAgentInputHideFlush();
            });
            resizeObserver.observe(terminalHost);
            if (terminalShell) resizeObserver.observe(terminalShell);
            composerResizeObserver = new ResizeObserver(() => {
              syncComposerOverlayGeometry();
              hideActiveAgentInputForComposer();
            });
            composerResizeObserver.observe(terminalComposer);
          } else if (!resizeListenerAttached) {
            window.addEventListener("resize", () => {
              fitTerminal();
              scheduleComposerAgentInputHideFlush();
            });
            resizeListenerAttached = true;
          }
          renderInputSurface();
          scheduleTerminalFit(Boolean(activeTerminalId));
          return terminal;
        }

        function stopOutputReconnect(resetAttempt = true) {
          if (outputReconnectTimer) {
            clearTimeout(outputReconnectTimer);
            outputReconnectTimer = null;
          }
          if (resetAttempt) outputReconnectAttempt = 0;
        }

        function stopOutputAttachTimeout() {
          if (!outputAttachTimer) return;
          clearTimeout(outputAttachTimer);
          outputAttachTimer = null;
        }

        function stopSocket(resetReconnect = true) {
          terminalOutputGeneration += 1;
          cancelComposerAgentInputHide();
          outputAttachGeometryGeneration = null;
          stopOutputAttachTimeout();
          stopOutputReconnect(resetReconnect);
          if (resetReconnect) clearTransientConnectionNotice("output");
          composerReady = false;
          updateComposerControls();
          if (socket) {
            const closingSocket = socket;
            socket = null;
            closingSocket.onclose = null;
            closingSocket.onerror = null;
            closingSocket.close();
          }
        }

        function stopHeartbeat() {
          if (heartbeatTimer) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
          }
          if (heartbeatRetryTimer) {
            clearTimeout(heartbeatRetryTimer);
            heartbeatRetryTimer = null;
          }
          if (heartbeatAbortController) {
            heartbeatAbortController.abort();
            heartbeatAbortController = null;
          }
          heartbeatInFlight = false;
        }

        function stopInputFlush() {
          if (inputFlushTimer) {
            clearTimeout(inputFlushTimer);
            inputFlushTimer = null;
          }
          pendingInput = "";
          pendingInputTerminalId = null;
          pendingInputLeaseId = null;
        }

        function stopResizeFlush() {
          if (resizeTimer) {
            clearTimeout(resizeTimer);
            resizeTimer = null;
          }
        }

        function heartbeatRequestTimeoutMs() {
          return Math.min(
            HEARTBEAT_REQUEST_TIMEOUT_MAX_MS,
            Math.max(HEARTBEAT_INTERVAL_MIN_MS, Math.floor(heartbeatTimeoutMs / 3))
          );
        }

        async function heartbeat() {
          if (!leaseId || heartbeatInFlight) return;
          const heartbeatLeaseId = leaseId;
          const requestStartedAt = performance.now();
          let settingsReplyPending = false;
          heartbeatInFlight = true;
          const controller = typeof AbortController === "function" ? new AbortController() : null;
          heartbeatAbortController = controller;
          const requestTimeoutMs = heartbeatRequestTimeoutMs();
          const abortTimer = controller
            ? setTimeout(() => controller.abort(), requestTimeoutMs)
            : null;
          try {
            const response = await remoteFetch("/remote/v1/session/heartbeat", {
              method: "POST",
              body: JSON.stringify({ leaseId: heartbeatLeaseId, deviceSettings: remoteSettingsAgentBridge.snapshot() }),
              ...(controller ? { signal: controller.signal } : {}),
            });
            if (leaseId !== heartbeatLeaseId || heartbeatAbortController !== controller) return;
            settingsReplyPending = remoteSettingsAgentBridge.receive(response?.deviceSettingsCommand, heartbeatLeaseId, requestStartedAt);
            applyHostViewerSignal(response?.fileViewer);
            if (navigationState && typeof response?.paneLinkEnabled === "boolean") {
              navigationState.paneLinkEnabled = response.paneLinkEnabled;
              paneLinkUnderlines?.refresh();
              syncNavigationViewPolling();
            }
            lastHeartbeatOkAt = Date.now();
            if (heartbeatRetryTimer) {
              clearTimeout(heartbeatRetryTimer);
              heartbeatRetryTimer = null;
            }
            clearTransientConnectionNotice(
              "heartbeat",
              activeTerminalId ? tr`Connected to ${activeTerminalId}` : t("Connected.")
            );
            void loadComposerStars(heartbeatLeaseId).catch((error) =>
              console.warn("Failed to refresh Composer stars", error)
            );
          } catch (err) {
            if (leaseId === heartbeatLeaseId && heartbeatAbortController === controller) throw err;
          } finally {
            if (abortTimer) clearTimeout(abortTimer);
            if (heartbeatAbortController === controller) {
              heartbeatAbortController = null;
              heartbeatInFlight = false;
            }
            if (settingsReplyPending && leaseId === heartbeatLeaseId) {
              setTimeout(() => { void heartbeat().catch(error => console.warn("Remote settings acknowledgement failed", error)); }, 0);
            }
          }
        }

        function isFatalRemoteControlError(err) {
          return err && (err.status === 401 || err.status === 403 || err.status === 409);
        }

        // A FileViewer request rejected on control grounds is an answer about the
        // lease, not about the file: the capability is issued per lease and the
        // server drops it on every owner transition. Showing that raw error leaves
        // a page that still looks connected and fails every following tap, so probe
        // ownership and hand a dead lease to the normal reclaim path (ADR-0204).
        //
        // The probe is `/session/status`, not a heartbeat: `heartbeat()` resolves
        // without asking anything when one is already in flight, which would read
        // as "the lease is fine".
        async function fileViewerControlLost(error) {
          if (!leaseId || !isFatalRemoteControlError(error)) return false;
          const probedLeaseId = leaseId;
          let status;
          try {
            status = await remoteFetch("/remote/v1/session/status");
          } catch (_) {
            // Advisory only: when the probe cannot answer, the original error is
            // still the most honest thing to show.
            return false;
          }
          // A heartbeat or a release already resolved this while we asked.
          if (leaseId !== probedLeaseId) return true;
          if (status && status.leaseId === probedLeaseId) return false;
          // Ownership-wise this is the heartbeat 409 case, not a 401/403 answer:
          // the lease is gone, but who holds it now is what the next claim asks,
          // so stay armed instead of disarming the reclaim (ADR-0027, ADR-0037).
          loseRemoteControl(t("Control was lost while this tab was away."), {
            hostTookOver: false,
          });
          return true;
        }

        // Returning with a lease still in hand is not the same as returning with
        // none. `maybeAutoConnect` only ever claims a *missing* lease, so a lease
        // that expired while the tab was frozen sits here looking alive until the
        // heartbeat interval happens to fire again — and every tap in that window
        // fails on the server. Probe it right away, the way the Android transport
        // resume already does (ADR-0204).
        function resumeControlOnReturn() {
          if (androidRemoteBackground) return;
          if (!leaseId) {
            maybeAutoConnect();
            return;
          }
          supersedeInFlightHeartbeat();
          heartbeat().catch((err) => handleHeartbeatError(err));
        }

        // `heartbeat()` de-duplicates itself, which is right for the interval and
        // wrong here: the request that was in flight when the tab froze can be
        // stalled on a connection that no longer exists, and the resume probe would
        // then sit behind that request's own timeout. Retire it so this probe is the
        // one that asks. The retired call sees a different `heartbeatAbortController`
        // and therefore neither reports its abort nor clears the new flight's state.
        function supersedeInFlightHeartbeat() {
          if (!heartbeatInFlight) return;
          const retired = heartbeatAbortController;
          heartbeatAbortController = null;
          heartbeatInFlight = false;
          if (retired) retired.abort();
        }

        function heartbeatTimedOut() {
          return Date.now() - lastHeartbeatOkAt >= heartbeatTimeoutMs;
        }

        function scheduleHeartbeatRetry() {
          if (!leaseId || heartbeatRetryTimer) return;
          heartbeatRetryTimer = setTimeout(() => {
            heartbeatRetryTimer = null;
            heartbeat().catch((err) => handleHeartbeatError(err));
          }, HEARTBEAT_RETRY_DELAY_MS);
        }

        function handleHeartbeatError(err) {
          if (androidRemoteBackground) return;
          if (!leaseId) return;
          if (isFatalRemoteControlError(err) || heartbeatTimedOut()) {
            // A heartbeat `409` is literally "your lease is not active" — it does not
            // say who has control now, and an expiry while we were away answers it the
            // same way a host takeover does. Only `401`/`403` (bad token, remote
            // access off) are answers on their own; ownership is what the next claim
            // asks, and its reply decides whether to keep trying (issue #561).
            loseRemoteControl(tr`Control returned to the host. ${err.message}`, {
              hostTookOver: err && (err.status === 401 || err.status === 403),
            });
            return;
          }
          scheduleTransientConnectionNotice("heartbeat");
          scheduleHeartbeatRetry();
        }

        function startHeartbeat(timeoutSeconds) {
          stopHeartbeat();
          heartbeatTimeoutMs = Math.max(
            HEARTBEAT_INTERVAL_MAX_MS,
            Math.floor(timeoutSeconds * 1000)
          );
          lastHeartbeatOkAt = Date.now();
          const intervalMs = Math.min(
            HEARTBEAT_INTERVAL_MAX_MS,
            Math.max(HEARTBEAT_INTERVAL_MIN_MS, Math.floor(heartbeatTimeoutMs / 3))
          );
          heartbeatTimer = setInterval(() => {
            heartbeat().catch((err) => {
              handleHeartbeatError(err);
            });
          }, intervalMs);
        }

        function terminalLabel(terminalInfo) {
          return [terminalInfo.title || terminalInfo.id, terminalInfo.profile || "", terminalInfo.cwd || ""]
            .filter(Boolean)
            .join(" - ");
        }

        function shortPath(path) {
          if (!path) return "";
          const parts = String(path).split(/[\\/]+/).filter(Boolean);
          return parts[parts.length - 1] || path;
        }

        function activityLabel(activity, commandRunning) {
          if (activity && activity.type === "interactiveApp") return activity.name || t("Interactive");
          if (activity && activity.type === "running") return t("Running");
          if (commandRunning) return t("Running");
          return "";
        }

        // Mirror the desktop WorkspaceSelector activity-badge colors: Claude and
        // Codex keep their brand hue, other interactive apps use the accent, and
        // command activity uses the running color. Source of truth: formatActivity
        // in ui/src/lib/workspace-summary.ts.
        function activityClass(activity) {
          if (activity && activity.type === "interactiveApp") {
            if (activity.name === "Claude") return "claude";
            if (activity.name === "Codex") return "codex";
            return "interactive";
          }
          return "running";
        }

        function metaText(parts) {
          return parts.filter(Boolean).join(" - ");
        }

        function countBadgeText(count) {
          const value = Number(count) || 0;
          return value > 999 ? "999+" : String(value);
        }

        function countBadgeScale(text) {
          // Shrink factor over the badge's CSS base size (--count-badge-base)
          // so longer counts still fit; an inline px here would pin the badge
          // and defeat the drawer's device-local menu font size.
          const scales = ["1", "1", "0.95", "0.85", "0.75"];
          return scales[Math.min(text.length, scales.length - 1)];
        }

        function fillCountBadge(element, count) {
          const text = countBadgeText(count);
          setRemoteText(element, text);
          element.style.setProperty("--count-badge-scale", countBadgeScale(text));
        }

        function notificationCount() {
          return ((navigationState && navigationState.notifications) || []).length;
        }

        function unreadNotificationCount() {
          return Number((navigationState && navigationState.unreadNotificationCount) || 0);
        }

        function loadSpatialExcludedPaneIds() {
          try {
            const raw = JSON.parse(localStorage.getItem(spatialExcludedPaneIdsKey) || "[]");
            if (!Array.isArray(raw)) return new Set();
            return new Set(raw.filter((paneId) => typeof paneId === "string" && paneId.length > 0));
          } catch (_) {
            return new Set();
          }
        }

        function saveSpatialExcludedPaneIds() {
          try {
            localStorage.setItem(
              spatialExcludedPaneIdsKey,
              JSON.stringify([...spatialExcludedPaneIds].sort())
            );
          } catch (_) {}
        }

        function loadSpatialExcludedWorkspaceIds() {
          try {
            const raw = JSON.parse(localStorage.getItem(spatialExcludedWorkspaceIdsKey) || "[]");
            if (!Array.isArray(raw)) return new Set();
            return new Set(raw.filter((id) => typeof id === "string" && id.length > 0));
          } catch (_) {
            return new Set();
          }
        }

        function saveSpatialExcludedWorkspaceIds() {
          try {
            localStorage.setItem(
              spatialExcludedWorkspaceIdsKey,
              JSON.stringify([...spatialExcludedWorkspaceIds].sort())
            );
          } catch (_) {}
        }

        // --- Pure workspace-skip promotion/demotion rules (issue #507, ADR-0047) ---
        //
        // These take the current denylists as string arrays plus the workspace
        // context and return the next denylists; they mutate nothing so they are
        // straightforward to reason about and test. The invariant they preserve,
        // for every workspace in the navigation snapshot: the workspace id is
        // in the workspace denylist IFF every one of its terminal panes is in
        // the pane denylist.

        // Toggling one pane: flip it in the pane set, then promote (all panes now
        // excluded) or demote (not all) the owning workspace to match.
        function computeSkipStateAfterPaneToggle({
          workspaceId,
          terminalPaneIds,
          paneId,
          excludedPaneIds,
          excludedWorkspaceIds,
        }) {
          const paneSet = new Set(excludedPaneIds);
          const workspaceSet = new Set(excludedWorkspaceIds);
          const willExclude = !paneSet.has(paneId);
          if (willExclude) paneSet.add(paneId);
          else paneSet.delete(paneId);
          if (workspaceId) {
            const allExcluded =
              terminalPaneIds.length > 0 && terminalPaneIds.every((id) => paneSet.has(id));
            if (allExcluded) workspaceSet.add(workspaceId);
            else workspaceSet.delete(workspaceId);
          }
          return {
            paneIds: [...paneSet].sort(),
            workspaceIds: [...workspaceSet].sort(),
            willExclude,
          };
        }

        // Toggling a whole workspace: flip it in the workspace set and add/remove
        // all of its known pane ids so the pane toggle stays consistent in both
        // directions.
        function computeSkipStateAfterWorkspaceToggle({
          workspaceId,
          terminalPaneIds,
          excludedPaneIds,
          excludedWorkspaceIds,
        }) {
          const paneSet = new Set(excludedPaneIds);
          const workspaceSet = new Set(excludedWorkspaceIds);
          const willExclude = !workspaceSet.has(workspaceId);
          if (willExclude) {
            workspaceSet.add(workspaceId);
            terminalPaneIds.forEach((id) => paneSet.add(id));
          } else {
            workspaceSet.delete(workspaceId);
            terminalPaneIds.forEach((id) => paneSet.delete(id));
          }
          return {
            paneIds: [...paneSet].sort(),
            workspaceIds: [...workspaceSet].sort(),
            willExclude,
          };
        }

        // Terminal pane ids of any workspace from the latest navigation snapshot.
        function workspaceTerminalPaneIds(workspaceId) {
          if (!workspaceId || !navigationState) return [];
          const workspace = (navigationState.workspaces || []).find((item) => item.id === workspaceId);
          if (!workspace) return [];
          return (workspace.panes || [])
            .filter((pane) => pane.id && pane.viewType === "TerminalView")
            .map((pane) => pane.id);
        }

        // Expand persisted whole-workspace exclusions to their pane ids and
        // persist if needed. Runs before the drawer/header are drawn.
        function reconcileWorkspaceSkips() {
          if (!navigationState) return;
          const before = spatialExcludedPaneIds.size;
          (navigationState.workspaces || [])
            .filter((workspace) => spatialExcludedWorkspaceIds.has(workspace.id))
            .forEach((workspace) => {
              workspaceTerminalPaneIds(workspace.id).forEach((id) => spatialExcludedPaneIds.add(id));
            });
          if (spatialExcludedPaneIds.size !== before) saveSpatialExcludedPaneIds();
        }

        function updateNotificationActions() {
          const hasNotifications = notificationCount() > 0;
          const hasUnread = unreadNotificationCount() > 0;
          markAllNotificationsReadButton.disabled = !leaseId || !hasUnread;
          clearNotificationsButton.disabled = !leaseId || !hasNotifications;
        }

        // Context of the terminal the viewport is attached to, resolved from
        // the last navigation payload (terminals[] carries workspaceId and
        // paneNumber; dock terminals have no workspace entry).
        function activeTerminalContext() {
          if (!activeTerminalId || !navigationState) return null;
          const info = terminalInfoById.get(activeTerminalId);
          if (!info) return null;
          const workspace = (navigationState.workspaces || []).find((ws) => ws.id === info.workspaceId) || null;
          const paneNumber = Number(info.paneNumber);
          return {
            info,
            workspace,
            paneNumber: Number.isFinite(paneNumber) && paneNumber > 0 ? paneNumber : null,
          };
        }

        function activeWorkspacePane() {
          if (!activeTerminalId || !navigationState) return null;
          const panes = (navigationState.activeWorkspace && navigationState.activeWorkspace.panes) || [];
          return panes.find(
            (pane) =>
              pane.id &&
              pane.terminalId === activeTerminalId &&
              pane.viewType === "TerminalView"
          ) || null;
        }

        // "Workspace · Pane N" header title — the friendly replacement for the
        // raw "Connected to terminal-…" id, doubling as the landing indicator
        // after a navigation step.
        function activeTerminalTitle() {
          const ctx = activeTerminalContext();
          if (!ctx) return "";
          if (!ctx.workspace) return ctx.info.title || activeTerminalId || "";
          return ctx.paneNumber
            ? tr`${ctx.workspace.name} · Pane ${ctx.paneNumber}`
            : ctx.workspace.name;
        }

        // The surface keeps the previous pane's screen until the new snapshot
        // lands, so a switch on a slow link must show it is still under way.
        // Derived from raw state only: the pane being moved to, the pane whose
        // screen is on the surface, host moves still landing, and a queued pane
        // the desktop refused to open. Same-pane reconnects never show it —
        // the screen there is still the right pane, and the transport notice
        // covers the wait.
        function terminalTransitionState() {
          if (!leaseId) return null;
          if (activeTerminalId && terminalOpenFailedId === activeTerminalId) return "failed";
          if (navMovePending > 0) return "pending";
          if (activeTerminalId && renderedTerminalId !== activeTerminalId) return "pending";
          return null;
        }

        // The surface only dims (CSS keys off `data-transition`); the status
        // line already reports a pane the desktop failed to open.
        function renderTerminalTransition() {
          const state = terminalTransitionState();
          terminalHost.setAttribute("aria-busy", state === "pending" ? "true" : "false");
          if (state) terminalHost.setAttribute("data-transition", state);
          else terminalHost.removeAttribute("data-transition");
        }

        // lx:pane:<workspaceName>:<paneNumber> — the same LLM-facing locator the
        // desktop pane badge copies. Workspace names are stored whitespace-free;
        // guard anyway so a malformed name never produces a broken locator.
        function activePaneIdentifier() {
          if (quickSelection && quickSelection.id === activeTerminalId) return quickSelection.id;
          const ctx = activeTerminalContext();
          if (!ctx || !ctx.workspace || !ctx.paneNumber) return null;
          const name = String(ctx.workspace.name || "");
          if (!name || /\s/.test(name)) return null;
          return `lx:pane:${name}:${ctx.paneNumber}`;
        }

        function updateHeaderPaneIdentity() {
          const pane = activeWorkspacePane();
          copyPaneIdButton.hidden = !activePaneIdentifier();
          setRemoteAttribute(copyPaneIdButton, "aria-label", quickSelection
            ? t("Copy quick terminal ID") : t("Copy pane identifier"));
          setRemoteAttribute(copyPaneIdButton, "title", quickSelection
            ? t("Copy quick terminal ID") : t("Copy pane identifier (lx:pane:...)"));
          spatialExclusionButton.hidden = !pane || !headerIcons.headerSpatialExclusion;
          const excluded = Boolean(pane && spatialExcludedPaneIds.has(pane.id));
          spatialExclusionButton.setAttribute("aria-pressed", String(excluded));
          const label = excluded
            ? t("Include this pane in pane navigation")
            : t("Exclude this pane from pane navigation");
          setRemoteAttribute(spatialExclusionButton, "aria-label", label);
          setRemoteAttribute(spatialExclusionButton, "title", label);
        }

        function setDockPanelOpen(open) {
          dockPanelOpen = Boolean(open);
          dockPanel.hidden = !dockPanelOpen;
          dockToggleButton.setAttribute("aria-expanded", String(dockPanelOpen));
        }

        function formatNotificationTime(createdAt) {
          const timestamp = Number(createdAt);
          if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
          const diff = Date.now() - timestamp;
          if (diff < 60000) return "now";
          if (diff < 3600000) return `${Math.floor(diff / 60000)}m`;
          if (diff < 86400000) return `${Math.floor(diff / 3600000)}h`;
          return `${Math.floor(diff / 86400000)}d`;
        }

        function notificationSource(notification) {
          return notification.terminalLabel || notification.title || notification.workspaceName || notification.workspaceId || t("Notification");
        }

        function notificationLevelClass(level) {
          return ["error", "warning", "success", "info"].includes(level) ? level : "info";
        }

        function renderNotificationPanel(notifications, unreadCount) {
          const badgeCount = Math.max(0, Number(unreadCount) || 0);
          const hasUnread = badgeCount > 0;
          drawerNotificationsButton.classList.toggle("status-indicator", hasUnread);
          const notificationLabel = hasUnread
            ? tr`Open notifications (${badgeCount} unread)`
            : t("Open notifications");
          setRemoteAttribute(drawerNotificationsButton, "aria-label", notificationLabel);
          setRemoteAttribute(drawerNotificationsButton, "title", hasUnread
            ? tr`Notifications (${badgeCount} unread)`
            : t("Notifications"));
          setRemoteHtml(notificationListEl, "");
          if (!notifications.length) {
            emptyNav(notificationListEl, t("No notifications."));
            updateNotificationActions();
            return;
          }

          const workspaceKeys = [];
          for (const notification of notifications) {
            const workspaceKey = notification.workspaceId || "__global__";
            if (!workspaceKeys.includes(workspaceKey)) {
              workspaceKeys.push(workspaceKey);
            }
          }
          for (const workspaceKey of workspaceKeys) {
            const groupNotifications = notifications.filter((notification) => (notification.workspaceId || "__global__") === workspaceKey);
            const first = groupNotifications[0] || {};
            const title = document.createElement("div");
            title.className = "notification-group-title";
            setRemoteText(title, first.workspaceName || first.workspaceId || t("Notifications"));
            notificationListEl.append(title);
            groupNotifications.forEach((notification) => {
              notificationListEl.append(renderNotificationItem(notification));
            });
          }
          updateNotificationActions();
        }

        function renderNotificationItem(notification) {
          const item = document.createElement("button");
          item.type = "button";
          item.className = `notification-item${notification.isRead ? " read" : ""}`;
          item.disabled = !leaseId;
          item.dataset.notificationId = notification.id || "";
          item.addEventListener("click", () => {
            openNotification(notification).catch((err) => setStatus(err.message || String(err), true));
          });

          const source = document.createElement("span");
          source.className = "notification-source";
          setRemoteText(source, notificationSource(notification));
          item.append(source);

          const message = document.createElement("span");
          message.className = `notification-message ${notificationLevelClass(notification.level)}`;
          setRemoteText(message, notification.message || "");
          item.append(message);

          const time = document.createElement("span");
          time.className = "notification-time";
          setRemoteText(time, formatNotificationTime(notification.createdAt));
          item.append(time);

          return item;
        }

        function workspaceDisplaySettings() {
          const display = navigationState && navigationState.workspaceSelector && navigationState.workspaceSelector.display;
          return {
            minimap: display && typeof display.minimap === "boolean" ? display.minimap : true,
            environment: display && typeof display.environment === "boolean" ? display.environment : true,
            activity: display && typeof display.activity === "boolean" ? display.activity : true,
            path: display && typeof display.path === "boolean" ? display.path : true,
            result: display && typeof display.result === "boolean" ? display.result : true,
          };
        }

        function pathEllipsisMode() {
          const selector = navigationState && navigationState.workspaceSelector;
          return selector && selector.pathEllipsis === "end" ? "end" : "start";
        }

        function workspaceLastInputMode() {
          const selector = navigationState && navigationState.workspaceSelector;
          return selector && selector.lastInputMode === "workspaceLatest"
            ? "workspaceLatest"
            : "perPane";
        }

        function paneLastInputEntry(pane) {
          const selectorDisplay = pane.selectorDisplay || {};
          const text = selectorDisplay.lastInput || pane.lastCommand || "";
          if (!text) return null;
          const timestamp = Number(
            selectorDisplay.lastInputAt ?? pane.lastCommandAt ?? 0,
          );
          return {
            text,
            timestamp: Number.isFinite(timestamp) ? timestamp : 0,
          };
        }

        function latestWorkspaceInput(panes) {
          let latest = null;
          panes.forEach((pane) => {
            if (pane.hidden === true || !isTerminalPane(pane)) return;
            const candidate = paneLastInputEntry(pane);
            if (candidate && (!latest || candidate.timestamp > latest.timestamp)) {
              latest = candidate;
            }
          });
          return latest;
        }

        function emptyNav(container, text) {
          setRemoteHtml(container, "");
          const item = document.createElement("div");
          item.className = "nav-empty";
          setRemoteText(item, text);
          container.append(item);
        }

        function syncNavigationAccessibility(open) {
          if (!open && navigationPanel.contains(document.activeElement)) {
            navToggleButton.focus({ preventScroll: true });
          }
          navigationPanel.inert = !open;
          navToggleButton.setAttribute("aria-expanded", String(open));
          setRemoteAttribute(navToggleButton, "aria-label", open ? t("Close navigation") : t("Open navigation"));
        }

        function setNavigationOpen(open) {
          if (!open) sharedTargetChanging = false;
          if (open) setDrawerView(leaseId ? "workspace" : "connection");
          const pinned = remoteNavigationPinnedForViewport();
          const nextOpen = open || pinned;
          document.querySelector(".app").classList.toggle("nav-open", nextOpen);
          syncNavigationAccessibility(nextOpen);
          navScrim.hidden = !nextOpen || pinned;
          syncNavigationViewPolling();
          scheduleTerminalFit(Boolean(activeTerminalId));
          refreshSharedFilePrompt();
        }

        function remoteNavigationPinnedForViewport() {
          return (
            remoteDisplaySettings.navigationPinned &&
            window.innerWidth > remoteDisplaySettings.navigationPinCutoff
          );
        }

        function syncRemoteNavigationLayout() {
          const app = document.querySelector(".app");
          const pinned = remoteNavigationPinnedForViewport();
          const open = app.classList.contains("nav-open") || pinned;
          app.classList.toggle("nav-pinned", pinned);
          app.classList.toggle("nav-open", open);
          syncNavigationAccessibility(open);
          navScrim.hidden = !open || pinned;
          syncNavigationViewPolling();
          positionFloatingControls();
        }

        function setDrawerView(view) {
          const requestedView = ["workspace", "hidden", "notifications", "create", "connection", "settings"].includes(view)
            ? view
            : "workspace";
          const nextView =
            requestedView === "hidden" && hiddenWorkspaceCount === 0
              ? "workspace"
              : requestedView;
          drawerView = nextView;
          drawerWorkspaceView.hidden = nextView !== "workspace";
          drawerHiddenView.hidden = nextView !== "hidden";
          drawerNotificationsView.hidden = nextView !== "notifications";
          drawerCreateView.hidden = nextView !== "create";
          drawerConnectionView.hidden = nextView !== "connection";
          drawerSettingsView.hidden = nextView !== "settings";
          setRemoteText(drawerTitle, nextView === "connection"
              ? t("Connection")
              : nextView === "hidden"
                ? t("Hidden workspaces")
                : nextView === "notifications"
                  ? t("Notifications")
                  : nextView === "create"
                    ? t("New workspace")
                    : nextView === "settings"
                      ? t("Settings")
                      : t("Remote"));
          drawerBackButton.hidden = nextView === "workspace";
          newWorkspaceButton.hidden = nextView !== "workspace";
          hiddenWorkspaceToggle.hidden =
            nextView !== "workspace" || hiddenWorkspaceCount === 0;
          drawerNotificationsButton.hidden = nextView !== "workspace";
          drawerSettingsButton.hidden = nextView !== "workspace" && nextView !== "connection";
        }

        function drawerEntryButton(view) {
          if (view === "hidden") return hiddenWorkspaceToggle;
          if (view === "notifications") return drawerNotificationsButton;
          if (view === "create") return newWorkspaceButton;
          if (view === "connection") return drawerSettingsButton;
          if (view === "settings") return drawerSettingsButton;
          return null;
        }

        function openDrawerSubview(view) {
          setDrawerView(view);
          drawerBackButton.focus();
          if (view === "settings") {
            renderKeyPopover();
            loadPcUpdateStatus().catch(() => {});
          }
        }

        function returnToWorkspaceView() {
          const entryButton = drawerEntryButton(drawerView);
          setDrawerView("workspace");
          entryButton?.focus();
        }

        // Android owns the system-back gesture but not the Remote UI stack
        // (ADR-0149, ADR-0219). Keep the hierarchy in this PC-served document
        // and expose only a boolean consumed/not-consumed boundary to native.
        function dismissTopRemoteLayer() {
          if (paneManager.isOpen()) { paneManager.close(); return true; }
          if (workspaceManager.isOpen()) { workspaceManager.close(); return true; }
          if (!sharedFilesScrim.hidden) {
            cancelSharedFileOffer();
            return true;
          }
          if (memoView.isOpen()) { memoView.close(); return true; }
          if (worktreeView.isOpen()) { worktreeView.close(); return true; }
          // Both modals have z-index 60; OAuth follows the viewer in DOM order
          // and is therefore the topmost layer if both are present.
          if (!oauthRelayScrim.hidden) {
            closeOauthRelayModal();
            return true;
          }
          if (!fileViewerOverlayElement.hidden) {
            if (!returnToFileExplorer()) closeFileViewer(true);
            return true;
          }
          if (!githubOverlayElement.hidden) {
            closeRemoteGithubView();
            return true;
          }
          if (composerStarEditorScrim && !composerStarEditorScrim.hidden) {
            closeComposerStarEditor();
            return true;
          }
          if (navToggleButton.getAttribute("aria-expanded") === "true") {
            // The Composer popup's z-index is inside its parent's stacking
            // context (9), below the drawer scrim (10) and drawer (20). A
            // widget can open the drawer without blurring that popup, so the
            // visible navigation hierarchy must unwind first.
            if (drawerView !== "workspace") {
              returnToWorkspaceView();
              return true;
            }
            if (dockPanelOpen) {
              setDockPanelOpen(false);
              return true;
            }
            if (!remoteNavigationPinnedForViewport()) {
              setNavigationOpen(false);
              return true;
            }
          }
          return dismissVisibleComposerSuggestions();
        }

        window.laymuxRemoteUi = Object.freeze({
          dismissTopLayer: dismissTopRemoteLayer,
          offerSharedFiles,
          takeSharedFileSelection,
        });

        // ── Widget strip (ADR-0124) ─────────────────────────────────────
        // The desktop owns placement and every displayed value; this client
        // only draws what `/remote/v1/widgets` hands it. Nothing here computes
        // a percentage, picks a row or words a failure — two implementations of
        // those would let the same account read differently in a browser than
        // on the PC.
        const widgetStripEl = $("widgetStrip");
        const widgetStripLeftEl = $("widgetStripLeft");
        const widgetStripRightEl = $("widgetStripRight");
        const widgetStripToggle = $("widgetStripToggle");
        const edgeSwipeDrawersToggle = $("edgeSwipeDrawersToggle");
        const swipeCloseDrawersToggle = $("swipeCloseDrawersToggle");
        const rightSwipeViewSelect = $("rightSwipeView");
        const toolSwipeRightActionSelect = $("toolSwipeRightAction");
        const toolControlsBottomToggle = $("toolControlsBottomToggle");
        // Fixed and client-owned: the strip is a viewer, not probe demand, so it
        // has no business following `usage.*.refreshSeconds`. Fast enough for
        // the activity and notification counts, which are the parts that move.
        const WIDGET_POLL_MS = 5000;
        // Cadence while there is nothing to draw. Placement can change on the
        // desktop at any time, so the poll slows down instead of stopping.
        const WIDGET_IDLE_POLL_MS = 30000;
        const WIDGET_UNAVAILABLE_TEXT = "--";
        let widgetPollTimer = null;
        let widgetPollInFlight = false;
        let widgetPollActive = false;
        let widgetStripVisible = false;
        // Two independent inputs decide whether the chain runs (ADR-0132):
        // whether the session wants widgets at all (set at connect, cleared on
        // release/disconnect) and whether this device allows the row. Keeping
        // them apart is what lets the toggle work mid-session without inventing
        // a second notion of "connected".
        let widgetPollRequested = false;
        let widgetStripAllowed = loadWidgetStripAllowed();

        function loadWidgetStripAllowed() {
          try {
            return localStorage.getItem(widgetStripKey) !== "0";
          } catch (_) {
            return true;
          }
        }

        function saveWidgetStripAllowed(allowed) {
          try {
            localStorage.setItem(widgetStripKey, allowed ? "1" : "0");
          } catch (_) {}
        }

        function clampWidgetNumber(value, min, max, fallback) {
          const number = Number(value);
          if (!Number.isFinite(number)) return fallback;
          return Math.max(min, Math.min(max, Math.round(number)));
        }

        function widgetBar(percent, width, height, color, track) {
          const bar = document.createElement("span");
          bar.className = "widget-bar";
          bar.style.width = `${width}px`;
          bar.style.height = `${height}px`;
          bar.style.background = track;
          const fill = document.createElement("span");
          fill.className = "widget-bar-fill";
          // A missing percentage draws an empty track rather than a guess; the
          // number beside it (or the tooltip) is what says why.
          const value = typeof percent === "number" ? Math.max(0, Math.min(100, percent)) : 0;
          fill.style.width = `${value}%`;
          fill.style.background = color;
          bar.append(fill);
          return bar;
        }

        function buildUsageWidget(item) {
          const node = document.createElement("span");
          node.className = "widget-item";

          const label = document.createElement("span");
          label.className = "widget-muted";
          setRemoteText(label, item.label || "");
          node.append(label);

          // Unusable numbers are replaced, never papered over with the last good
          // capture — the same rule the desktop widget follows.
          if (item.unavailable) {
            const unavailable = document.createElement("span");
            unavailable.className = "widget-muted";
            setRemoteText(unavailable, WIDGET_UNAVAILABLE_TEXT);
            node.append(unavailable);
            return node;
          }

          const rows = Array.isArray(item.rows) ? item.rows : [];
          if (rows.length === 0) {
            const empty = document.createElement("span");
            empty.className = "widget-muted";
            setRemoteText(empty, WIDGET_UNAVAILABLE_TEXT);
            node.append(empty);
            return node;
          }

          const colors = item.colors || {};
          const used = colors.used || "var(--accent)";
          const pace = colors.pace || "var(--yellow)";
          const track = colors.track || "var(--border)";
          const barWidth = clampWidgetNumber(item.barWidth, 8, 200, 26);
          const barHeight = clampWidgetNumber(item.barHeight, 1, 10, 4);
          const elapsedHeight = clampWidgetNumber(item.elapsedHeight, 1, 10, 2);
          const display = item.display === "bar" || item.display === "number" ? item.display : "both";

          rows.forEach((row, index) => {
            if (index > 0) {
              const separator = document.createElement("span");
              separator.className = "widget-usage-separator";
              separator.setAttribute("aria-hidden", "true");
              node.append(separator);
            }
            const rowNode = document.createElement("span");
            rowNode.className = "widget-usage-row";
            if (display !== "bar") {
              const text = document.createElement("span");
              setRemoteText(text, row.text || WIDGET_UNAVAILABLE_TEXT);
              rowNode.append(text);
            }
            if (display !== "number") {
              const bars = document.createElement("span");
              bars.className = "widget-bars";
              bars.append(widgetBar(row.percent, barWidth, barHeight, used, track));
              if (typeof row.elapsed === "number") {
                bars.append(widgetBar(row.elapsed, barWidth, elapsedHeight, pace, track));
              }
              rowNode.append(bars);
            }
            node.append(rowNode);
          });

          return node;
        }

        function buildActivityWidget(item) {
          const node = document.createElement("span");
          node.className = "widget-item";
          const busy = Number(item.busy) || 0;
          const dot = document.createElement("span");
          dot.className = busy > 0 ? "widget-accent" : "widget-muted";
          setRemoteIcon(dot, "Circle", {
            size: 7,
            strokeWidth: 0,
            fill: "currentColor",
          });
          const count = document.createElement("span");
          setRemoteText(count, String(busy));
          const total = document.createElement("span");
          total.className = "widget-muted";
          setRemoteText(total, ` / ${Number(item.total) || 0}`);
          node.append(dot, count, total);
          return node;
        }

        function buildNotificationsWidget(item) {
          const unread = Number(item.unread) || 0;
          // Interactive, and it acts on *this* client: the drawer's own
          // notification panel, never the host's UI (ADR-0124).
          const node = document.createElement("button");
          node.type = "button";
          node.className = "widget-item";
          const icon = document.createElement("span");
          icon.className = "widget-muted";
          setRemoteIcon(icon, "Bell", { size: 13 });
          const count = document.createElement("span");
          count.className = unread > 0 ? "widget-accent" : "widget-muted";
          setRemoteText(count, String(unread));
          node.append(icon, count);
          keepInputSurfaceFocus(node);
          node.addEventListener("click", () => {
            setNavigationOpen(true);
            openDrawerSubview("notifications");
          });
          return node;
        }

        function buildTextWidget(item) {
          const text = document.createElement("span");
          text.className = "widget-cwd";
          setRemoteText(text, item.text || "");
          const copyText = typeof item.copyText === "string" ? item.copyText : null;
          if (!copyText) {
            const node = document.createElement("span");
            node.className = "widget-item";
            node.append(text);
            return node;
          }
          const node = document.createElement("button");
          node.type = "button";
          node.className = "widget-item";
          node.append(text);
          keepInputSurfaceFocus(node);
          node.addEventListener("click", () => {
            writeClipboardText(copyText)
              .then(() => setStatus(t("Copied the working directory.")))
              .catch((err) => setStatus(tr`Copy failed: ${err.message || err}`, true));
          });
          return node;
        }

        function buildWidgetItem(item) {
          if (!item || typeof item !== "object") return null;
          // `kind` is coarser than the desktop's widget `type` on purpose: a new
          // widget that maps onto an existing kind needs no change here. One this
          // build does not know draws nothing rather than a placeholder.
          const node =
            item.kind === "usage"
              ? buildUsageWidget(item)
              : item.kind === "activity"
                ? buildActivityWidget(item)
                : item.kind === "notifications"
                  ? buildNotificationsWidget(item)
                  : item.kind === "text"
                    ? buildTextWidget(item)
                    : null;
          if (node && typeof item.title === "string" && item.title) setRemoteAttribute(node, "title", item.title);
          return node;
        }

        function renderWidgetStrip(data) {
          const items = data && Array.isArray(data.items) ? data.items : [];
          const wasVisible = widgetStripVisible;
          // The row's own answer has arrived, so an attach no longer has to wait
          // for it to decide the grid (ADR-0133). "Absent" counts as an answer.
          widgetStripSettled = true;
          notifyAttachChromeSettled();
          widgetStripLeftEl.replaceChildren();
          widgetStripRightEl.replaceChildren();
          if (!data || data.enabled === false || items.length === 0) {
            widgetStripVisible = false;
            widgetStripEl.hidden = true;
            if (wasVisible) rebaseTerminalFit();
            return;
          }
          widgetStripEl.style.fontFamily = typeof data.fontFamily === "string" ? data.fontFamily : "";
          widgetStripEl.style.fontSize = `${clampWidgetNumber(data.fontSize, 6, 20, 9)}px`;
          for (const item of items) {
            const node = buildWidgetItem(item);
            if (!node) continue;
            (item.align === "right" ? widgetStripRightEl : widgetStripLeftEl).append(node);
          }
          widgetStripVisible = true;
          widgetStripEl.hidden = false;
          if (!wasVisible) rebaseTerminalFit();
        }

        /**
         * Show that the values stopped arriving, without hiding the row.
         *
         * Keeping the last drawn numbers would show a stale capture as current,
         * and hiding the strip would make a transient failure look like the
         * feature being off. Only a strip that was already up says anything —
         * one that never appeared has nothing to contradict.
         */
        function renderWidgetStripFailure(message) {
          // A failed poll is still an answer about the row's height: it keeps
          // whatever it had, so an attach can stop waiting for it (ADR-0133).
          widgetStripSettled = true;
          notifyAttachChromeSettled();
          if (!widgetStripVisible) return;
          widgetStripLeftEl.replaceChildren();
          widgetStripRightEl.replaceChildren();
          const node = document.createElement("span");
          node.className = "widget-item widget-muted";
          setRemoteText(node, WIDGET_UNAVAILABLE_TEXT);
          setRemoteAttribute(node, "title", message || t("Widget values are unavailable."));
          widgetStripLeftEl.append(node);
        }

        /**
         * One poll, then the next one is scheduled from what this one found.
         *
         * A chain of timeouts rather than an interval, because the cadence is
         * not constant: an empty answer means there is nothing on screen to keep
         * current, and asking every five seconds for a row that does not exist
         * is a bridge round trip spent on nothing. It cannot stop asking either
         * — placement can change at any time on the desktop, and the strip is
         * the only thing that would notice.
         */
        async function refreshWidgets() {
          if (!widgetPollActive || widgetPollInFlight) return;
          // A hidden tab draws nothing worth a bridge round trip. The chain
          // stays alive so returning does not depend on one event handler.
          if (document.hidden || (!androidE2eMode && !token())) {
            scheduleNextWidgetPoll(WIDGET_POLL_MS);
            return;
          }
          widgetPollInFlight = true;
          let nextDelayMs = WIDGET_POLL_MS;
          try {
            renderWidgetStrip(await remoteFetch("/remote/v1/widgets"));
            if (!widgetStripVisible) nextDelayMs = WIDGET_IDLE_POLL_MS;
          } catch (err) {
            // Token/permission answers are about this client, not the strip:
            // stop rather than retry into the same wall every interval.
            if (err && (err.status === 401 || err.status === 403)) {
              stopWidgetPolling();
              return;
            }
            renderWidgetStripFailure(err && err.message ? err.message : String(err));
          } finally {
            widgetPollInFlight = false;
          }
          scheduleNextWidgetPoll(nextDelayMs);
        }

        function scheduleNextWidgetPoll(delayMs) {
          if (!widgetPollActive || widgetPollTimer) return;
          widgetPollTimer = setTimeout(() => {
            widgetPollTimer = null;
            refreshWidgets().catch(() => {});
          }, delayMs);
        }

        /** Poll now, dropping whatever the chain had queued. */
        function refreshWidgetsNow() {
          if (!widgetPollActive) return;
          if (widgetPollTimer) {
            clearTimeout(widgetPollTimer);
            widgetPollTimer = null;
          }
          refreshWidgets().catch(() => {});
        }

        function startWidgetPolling() {
          widgetPollRequested = true;
          applyWidgetPolling();
        }

        function stopWidgetPolling() {
          widgetPollRequested = false;
          applyWidgetPolling();
        }

        /**
         * Bring the poll chain in line with the two gates.
         *
         * The device gate can flip at any time, so this is the single place
         * that decides whether the chain runs — a toggle that started its own
         * poll would leave two ways to be "polling" and only one way to stop.
         * A device that turned the row off asks for nothing at all (ADR-0132):
         * there is no placement change left for it to notice.
         */
        function applyWidgetPolling() {
          if (widgetPollRequested && widgetStripAllowed) {
            if (widgetPollActive) return;
            // A fresh chain has not answered yet, whatever the last one did:
            // an attach must wait for this run's answer, not a stale one from
            // before a disconnect (ADR-0133).
            widgetStripSettled = false;
            widgetPollActive = true;
            refreshWidgetsNow();
            return;
          }
          widgetPollActive = false;
          if (widgetPollTimer) {
            clearTimeout(widgetPollTimer);
            widgetPollTimer = null;
          }
          renderWidgetStrip(null);
        }

        function setWidgetStripAllowed(allowed) {
          widgetStripAllowed = allowed;
          saveWidgetStripAllowed(allowed);
          if (widgetStripToggle.checked !== allowed) widgetStripToggle.checked = allowed;
          applyWidgetPolling();
        }

        function renderNavigation(data) {
          // Keep every workspace's pane/workspace skip sets consistent before
          // drawing the drawer and header pressed states.
          reconcileWorkspaceSkips();
          renderNotificationPanel(data.notifications || [], data.unreadNotificationCount || 0);
          renderWorkspaceList(data.workspaces || []);
          renderDockList(data.docks || []);
          // Nav step keys gate on unread count — refresh their state and badge.
          updateKeyBarControls();
          updateHeaderPaneIdentity();
          paneManager.sync(remotePaneTargets());
        }

        function renderDockList(docks) {
          setRemoteHtml(dockListEl, "");
          const visibleDocks = docks.filter((dock) => dock.visible !== false);
          const terminalRows = visibleDocks.flatMap((dock) =>
            (dock.panes || [])
              .map((pane) => ({ dock, pane }))
              .filter(({ pane }) => pane.viewType === "TerminalView" && pane.terminalId)
          );
          dockBadge.hidden = terminalRows.length <= 0;
          if (terminalRows.length > 0) {
            setRemoteText(dockBadge, String(terminalRows.length));
          }
          if (!terminalRows.length) {
            emptyNav(dockListEl, t("No dock terminals."));
            return;
          }

          for (const dock of visibleDocks) {
            const panes = dock.panes || [];
            const terminalPanes = panes
              .map((pane) => ({ pane }))
              .filter(({ pane }) => pane.viewType === "TerminalView" && pane.terminalId);
            if (!terminalPanes.length) continue;

            const title = document.createElement("div");
            title.className = "dock-group-title";
            setRemoteText(title, dock.position || "dock");
            dockListEl.append(title);

            terminalPanes.forEach(({ pane }) => {
              dockListEl.append(renderDockTerminalRow(dock, pane));
            });
          }
        }

        function renderDockTerminalRow(dock, pane) {
          const isTerminal = isTerminalPane(pane);
          const isActive = Boolean(isTerminal && (pane.terminalId === activeTerminalId || pane.isFocused));
          const canSelectTerminal = Boolean(leaseId && isTerminal);
          const row = document.createElement(canSelectTerminal ? "button" : "div");
          if (canSelectTerminal) row.type = "button";
          row.className = `dock-terminal-row${isActive ? " active" : ""}`;
          if (canSelectTerminal) {
            row.addEventListener("click", () => {
              selectTerminal(pane.terminalId, {
                focusHost: true,
                focusDockHost: true,
                refreshNavigation: true,
              }).catch((err) => setStatus(err.message, true));
            });
          }

          const position = document.createElement("span");
          position.className = "dock-position-badge";
          setRemoteText(position, shortLabel(dock.position || "dock"));
          row.append(position);

          const main = document.createElement("div");
          main.className = "pane-row-main";
          row.append(main);

          const env = document.createElement("span");
          env.className = "pane-env";
          setRemoteText(env, shortLabel(pane.profile || pane.title || "TerminalView"));
          main.append(env);

          const activity = activityLabel(pane.activity, pane.commandRunning);
          if (activity) {
            const activityEl = document.createElement("span");
            activityEl.className = `pane-activity ${activityClass(pane.activity)}`;
            setRemoteText(activityEl, activity);
            main.append(activityEl);
          }

          if (pane.branch) {
            const branch = document.createElement("span");
            branch.className = "pane-branch";
            setRemoteText(branch, pane.branch);
            main.append(branch);
          }

          const path = document.createElement("span");
          path.className = "pane-path";
          setRemoteText(path, pane.cwd || pane.title || pane.terminalId);
          if (pathEllipsisMode() === "start") {
            path.style.direction = "rtl";
            path.style.textAlign = "left";
          }
          main.append(path);

          if ((pane.unreadCount || 0) > 0) {
            const unread = document.createElement("span");
            unread.className = "workspace-count-badge";
            fillCountBadge(unread, pane.unreadCount);
            main.append(unread);
          }

          return row;
        }

        function setVisibilityIcon(host, hidden, size = 14) {
          setRemoteIcon(host, hidden ? "EyeOff" : "Eye", { size });
        }

        function renderHiddenWorkspaceShelf(workspaces) {
          setRemoteHtml(hiddenWorkspaceShelf, "");
          hiddenWorkspaceCount = workspaces.length;
          hiddenWorkspaceToggle.hidden =
            drawerView !== "workspace" || hiddenWorkspaceCount === 0;
          hiddenWorkspaceToggle.classList.toggle(
            "status-indicator",
            hiddenWorkspaceCount > 0,
          );
          const label = tr`Open hidden workspaces (${hiddenWorkspaceCount})`;
          setRemoteAttribute(hiddenWorkspaceToggle, "aria-label", label);
          setRemoteAttribute(hiddenWorkspaceToggle, "title", label);
          if (hiddenWorkspaceCount === 0) {
            emptyNav(hiddenWorkspaceShelf, t("No hidden workspaces."));
            if (drawerView === "hidden") setDrawerView("workspace");
            return;
          }

          workspaces.forEach((workspace, index) => {
            const row = document.createElement("div");
            row.className = "hidden-workspace-row";
            row.dataset.hiddenWorkspace = workspace.id;

            const primary = document.createElement("button");
            primary.type = "button";
            primary.className = "hidden-workspace-primary";
            setRemoteText(primary, workspace.name || workspace.id || t("Workspace"));
            primary.disabled = !leaseId;
            setRemoteAttribute(primary, "aria-label", tr`Show and open ${workspace.name || workspace.id || "workspace"}`);
            primary.addEventListener("click", async () => {
              primary.disabled = true;
              try {
                await setWorkspaceVisibility(workspace.id, false);
                await switchWorkspace(workspace.id);
              } catch (err) {
                setStatus(err.message || String(err), true);
              } finally {
                primary.disabled = !leaseId;
              }
            });
            row.append(primary);

            const restore = document.createElement("button");
            restore.type = "button";
            restore.className = "visibility-button";
            restore.dataset.hiddenWorkspaceRestore = workspace.id;
            setVisibilityIcon(restore, false, 12);
            restore.disabled = !leaseId;
            setRemoteAttribute(restore, "aria-label", tr`Show ${workspace.name || workspace.id || "workspace"}`);
            setRemoteAttribute(restore, "title", t("Show in workspace list"));
            keepInputSurfaceFocus(restore);
            restore.addEventListener("click", async (event) => {
              event.stopPropagation();
              restore.disabled = true;
              try {
                const adjacentWorkspace =
                  workspaces[index + 1] || workspaces[index - 1] || null;
                await setWorkspaceVisibility(workspace.id, false);
                if (drawerView === "hidden") {
                  const adjacentRestore = Array.from(
                    hiddenWorkspaceShelf.querySelectorAll(
                      "[data-hidden-workspace-restore]",
                    ),
                  ).find(
                    (button) =>
                      button.dataset.hiddenWorkspaceRestore ===
                      adjacentWorkspace?.id,
                  );
                  (adjacentRestore || drawerBackButton).focus();
                } else if (drawerView === "workspace") {
                  const restoredVisibility = Array.from(
                    workspaceListEl.querySelectorAll(
                      "[data-workspace-manage]",
                    ),
                  ).find(
                    (button) =>
                      button.dataset.workspaceManage === workspace.id,
                  );
                  (restoredVisibility || newWorkspaceButton).focus();
                }
              } catch (err) {
                setStatus(err.message || String(err), true);
              } finally {
                restore.disabled = !leaseId;
              }
            });
            row.append(restore);
            hiddenWorkspaceShelf.append(row);
          });
        }

        function renderWorkspaceList(workspaces) {
          workspaceManager.sync(workspaces);
          setRemoteHtml(workspaceListEl, "");
          const hiddenWorkspaces = workspaces.filter(
            (workspace) => workspace.hidden === true,
          );
          const visibleWorkspaces = workspaces.filter(
            (workspace) => workspace.hidden !== true,
          );
          renderHiddenWorkspaceShelf(hiddenWorkspaces);
          if (!visibleWorkspaces.length) {
            emptyNav(workspaceListEl, t("No workspaces."));
            return;
          }
          for (let index = 0; index < visibleWorkspaces.length; index += 1) {
            const workspace = visibleWorkspaces[index];
            const panes = workspace.panes || [];
            const canHideWorkspace =
              !workspace.isActive || visibleWorkspaces.length > 1;
            workspaceListEl.append(
              renderWorkspaceItem(workspace, index, panes, canHideWorkspace),
            );
          }
        }

        function renderWorkspaceItem(
          workspace,
          index,
          panes,
          canHideWorkspace,
        ) {
          const item = document.createElement("div");
          item.className = `workspace-item${workspace.isActive ? " active" : ""}`;
          item.dataset.workspaceItem = workspace.id;
          item.addEventListener("click", () => {
            if (!leaseId) return;
            switchWorkspace(workspace.id).catch((err) =>
              setStatus(err.message, true),
            );
          });

          const content = document.createElement("div");
          content.className = "workspace-item-content";
          item.append(content);

          const row = document.createElement("div");
          row.className = "workspace-row-primary";
          content.append(row);

          const left = document.createElement("span");
          left.className = "workspace-primary-left";
          row.append(left);

          const indexEl = document.createElement("span");
          indexEl.className = "workspace-index";
          setRemoteText(indexEl, index < 9 ? String(index + 1) : "");
          left.append(indexEl);

          const nameEl = document.createElement("span");
          nameEl.className = "workspace-name";
          setRemoteText(nameEl, workspace.name || workspace.id || t("Workspace"));
          left.append(nameEl);

          const selectorSummary = workspace.selectorSummary || {};
          if ((selectorSummary.terminalCount || 0) > 0) {
            const count = document.createElement("span");
            count.className = "workspace-terminal-count";
            setRemoteText(count, String(selectorSummary.terminalCount));
            left.append(count);
          }

          const right = document.createElement("span");
          right.className = "workspace-primary-right";
          row.append(right);
          // Non-terminal panes have no terminal unread count in the payload.
          // Its complete notification list preserves their shared instance IDs.
          const unreadInstanceIds = new Set(
            (navigationState?.notifications || [])
              .filter((notification) =>
                notification.workspaceId === workspace.id && notification.readAt === null,
              )
              .map((notification) => notification.terminalId),
          );
          const unreadPaneCount = new Set(
            (workspace.panes || [])
              .filter((pane) => {
                if (!pane.id) return false;
                if ((pane.unreadCount || 0) > 0) return true;
                const instanceId = getPaneInstanceId({
                  id: pane.id,
                  view: { type: pane.viewType },
                });
                return instanceId !== null && unreadInstanceIds.has(instanceId);
              })
              .map((pane) => pane.id),
          ).size;
          if (unreadPaneCount > 0) {
            const badge = document.createElement("span");
            badge.className = "workspace-count-badge";
            fillCountBadge(badge, unreadPaneCount);
            right.append(badge);
          }
          const manage = document.createElement("button");
          manage.type = "button";
          manage.className = "workspace-manage-button";
          manage.dataset.workspaceManage = workspace.id;
          setRemoteIcon(manage, "Ellipsis");
          manage.disabled = !leaseId;
          manage.setAttribute("aria-haspopup", "dialog");
          manage.setAttribute("aria-controls", "workspaceManager");
          manage.setAttribute("aria-expanded", String(workspaceManager.isOpenFor(workspace.id)));
          setRemoteAttribute(manage, "aria-label", tr`Manage ${workspace.name || "workspace"}`);
          setRemoteAttribute(manage, "title", t("Manage workspace"));
          manage.addEventListener("click", (event) => {
            event.stopPropagation();
            workspaceManager.open(workspace, canHideWorkspace, manage, { canClose: (navigationState.workspaces || []).filter((item) => !item.hidden).length > 1 });
          });
          right.append(manage);
          installWorkspaceRenameGesture(item, () => workspaceManager.open(
            workspace, canHideWorkspace, manage,
            { rename: true, canClose: (navigationState.workspaces || []).length > 1 },
          ));
          // Whole-workspace skip toggle (issue #507). Only meaningful for
          // workspaces that contribute terminal panes to the spatial cycle.
          if ((workspace.terminalPaneCount || 0) > 0) {
            right.append(renderWorkspaceSkipButton(workspace));
          } else {
            const spacer = document.createElement("span");
            spacer.className = "navigation-action-spacer";
            right.append(spacer);
          }

          if (panes.length > 0) {
            const paneList = document.createElement("div");
            paneList.className = "workspace-pane-list";
            content.append(paneList);
            panes.forEach((pane) => {
              paneList.append(renderPaneRow(pane, panes, workspace));
            });
            if (workspaceLastInputMode() === "workspaceLatest") {
              const latestInput = latestWorkspaceInput(panes);
              const inputLine = document.createElement("div");
              inputLine.className = "workspace-last-input";
              inputLine.dataset.workspaceLastInput = workspace.id;
              setRemoteText(inputLine, latestInput ? latestInput.text : "\u00a0");
              setRemoteAttribute(inputLine, "title", latestInput ? latestInput.text : "");
              paneList.append(inputLine);
            }
          } else {
            const summary = document.createElement("div");
            summary.className = "workspace-summary-line";
            setRemoteText(summary, metaText([selectorSummary.branch, selectorSummary.cwd]));
            content.append(summary);
          }

          return item;
        }

        function applyWorkspaceSkipState(button, workspaceId) {
          const excluded = spatialExcludedWorkspaceIds.has(workspaceId);
          button.setAttribute("aria-pressed", String(excluded));
          const label = excluded
            ? t("Include this workspace in pane navigation")
            : t("Exclude this workspace from pane navigation");
          setRemoteAttribute(button, "aria-label", label);
          setRemoteAttribute(button, "title", label);
        }

        function renderWorkspaceSkipButton(workspace) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "workspace-skip-button";
          button.dataset.workspaceSkip = workspace.id;
          setRemoteIcon(button, "CircleMinus", { size: 13 });
          applyWorkspaceSkipState(button, workspace.id);
          // Keep the focused input surface/keyboard like every other remote
          // control button (#482); the click still toggles via the click path.
          keepInputSurfaceFocus(button);
          button.addEventListener("click", (event) => {
            // The row itself switches workspace on click — a skip toggle must
            // not also switch. Stop the bubble before it reaches the row.
            event.stopPropagation();
            const next = computeSkipStateAfterWorkspaceToggle({
              workspaceId: workspace.id,
              terminalPaneIds: workspaceTerminalPaneIds(workspace.id),
              excludedPaneIds: [...spatialExcludedPaneIds],
              excludedWorkspaceIds: [...spatialExcludedWorkspaceIds],
            });
            spatialExcludedPaneIds = new Set(next.paneIds);
            spatialExcludedWorkspaceIds = new Set(next.workspaceIds);
            saveSpatialExcludedPaneIds();
            saveSpatialExcludedWorkspaceIds();
            applyWorkspaceSkipState(button, workspace.id);
            updateHeaderPaneIdentity();
            if (navigationState) renderWorkspaceList(navigationState.workspaces || []);
            const wsLabel = workspace.name || workspace.id || t("Workspace");
            setStatus(
              next.willExclude
                ? tr`${wsLabel} excluded from pane navigation.`
                : tr`${wsLabel} included in pane navigation.`
            );
          });
          return button;
        }

        function renderPaneSkipButton(pane, workspace) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "workspace-skip-button";
          button.dataset.paneSkip = pane.id;
          setRemoteIcon(button, "CircleMinus", { size: 13 });
          const excluded = spatialExcludedPaneIds.has(pane.id);
          button.setAttribute("aria-pressed", String(excluded));
          const label = excluded
            ? t("Include this pane in pane navigation")
            : t("Exclude this pane from pane navigation");
          setRemoteAttribute(button, "aria-label", label);
          setRemoteAttribute(button, "title", label);
          keepInputSurfaceFocus(button);
          button.addEventListener("click", (event) => {
            event.stopPropagation();
            togglePaneSkip(pane, workspace.id);
          });
          return button;
        }

        function togglePaneSkip(pane, workspaceId) {
          const next = computeSkipStateAfterPaneToggle({
            workspaceId,
            terminalPaneIds: workspaceTerminalPaneIds(workspaceId),
            paneId: pane.id,
            excludedPaneIds: [...spatialExcludedPaneIds],
            excludedWorkspaceIds: [...spatialExcludedWorkspaceIds],
          });
          spatialExcludedPaneIds = new Set(next.paneIds);
          spatialExcludedWorkspaceIds = new Set(next.workspaceIds);
          saveSpatialExcludedPaneIds();
          saveSpatialExcludedWorkspaceIds();
          updateHeaderPaneIdentity();
          if (navigationState) renderWorkspaceList(navigationState.workspaces || []);
          const paneLabel = pane.title || pane.profile || t("This pane");
          setStatus(next.willExclude
            ? tr`${paneLabel} excluded from pane navigation.`
            : tr`${paneLabel} included in pane navigation.`);
        }

        function renderPaneRow(pane, panes, workspace) {
          const isTerminal = isTerminalPane(pane);
          const perPaneInput = workspaceLastInputMode() === "perPane";
          const isActive = Boolean(
            isTerminal && pane.terminalId === activeTerminalId,
          );
          const paneHidden = pane.hidden === true;
          const canSelectTerminal = Boolean(
            leaseId && isTerminal && !paneHidden,
          );
          const entry = document.createElement("div");
          entry.className = "workspace-pane-entry";
          const row = document.createElement(
            canSelectTerminal ? "button" : "div",
          );
          if (canSelectTerminal) row.type = "button";
          row.className = `workspace-pane-row${!perPaneInput ? " compact" : ""}${isActive ? " active" : ""}${paneHidden ? " hidden-item" : ""}`;
          row.dataset.paneRow = pane.id;
          // Pane stack (ADR-0297): every layer gets a row; layers under the
          // visible one stay selectable (focusing one shows it) but recede.
          const layerCount = Number(pane.layerCount) || 1;
          if (layerCount > 1) {
            row.classList.add("stacked-layer");
            if (pane.activeLayer === false) row.classList.add("stacked-inactive");
          }
          if (canSelectTerminal) {
            const paneNumber = pane.paneNumber || panes.findIndex((item) => item.id === pane.id) + 1;
            const viewLabel =
              pane.profile || pane.selectorDisplay?.environment || pane.title || "TerminalView";
            setRemoteAttribute(row, "aria-label", tr`Open ${workspace.name || workspace.id || t("Workspace")}, pane ${paneNumber}, ${viewLabel}`);
            row.addEventListener("click", (event) => {
              event.stopPropagation();
              selectTerminal(pane.terminalId, {
                focusHost: true,
                refreshNavigation: true,
              }).catch((err) => setStatus(err.message, true));
            });
          }

          const display = workspaceDisplaySettings();
          if (display.minimap) {
            const minimap = paneMinimapElement(panes, pane.id);
            row.append(minimap);
          } else {
            row.style.paddingLeft = "18px";
          }

          const main = document.createElement("div");
          main.className = "pane-row-main";
          const primary = document.createElement("div");
          primary.className = "pane-row-primary";
          main.append(primary);
          row.append(main);
          entry.append(row);

          if (layerCount > 1) {
            const badge = document.createElement("span");
            badge.className = "pane-stack-badge";
            setRemoteText(badge, `${(Number(pane.layerIndex) || 0) + 1}/${layerCount}`);
            setRemoteAttribute(badge, "title", pane.activeLayer === false ? t("Stacked layer (hidden)") : t("Stacked layer (shown)"));
            primary.append(badge);
          }

          if (isTerminal) {
            const selectorDisplay = pane.selectorDisplay || {};
            if (display.environment) {
              const env = document.createElement("span");
              env.className = "pane-env";
              setRemoteText(env, selectorDisplay.environment || shortLabel(pane.profile || pane.title || "TerminalView"));
              primary.append(env);
            }

            const computedActivity = selectorDisplay.activity || null;
            const activity = computedActivity
              ? pane.activity?.type !== "interactiveApp" && (pane.activity?.type === "running" || pane.commandRunning)
                ? t("Running") : computedActivity.label
              : activityLabel(pane.activity, pane.commandRunning);
            if (display.activity && activity) {
              const activityEl = document.createElement("span");
              activityEl.className = `pane-activity ${activityClass(pane.activity)}`;
              setRemoteText(activityEl, activity);
              if (computedActivity && computedActivity.color) {
                activityEl.style.color = computedActivity.color;
              }
              primary.append(activityEl);
            }

            if (display.path && pane.branch) {
              const branch = document.createElement("span");
              branch.className = "pane-branch";
              setRemoteText(branch, pane.branch);
              primary.append(branch);
            }

            if (display.path && pane.cwd) {
              const path = document.createElement("span");
              path.className = "pane-path";
              setRemoteText(path, selectorDisplay.cwd || pane.cwd);
              if (pathEllipsisMode() === "start") {
                path.style.direction = "rtl";
                path.style.textAlign = "left";
              }
              primary.append(path);
            }

            const statusIconName = commandStatusIconName(pane.selectorStatus);
            if (display.result && statusIconName) {
              const status = document.createElement("span");
              status.className = `pane-command-status${(pane.unreadCount || 0) > 0 ? " unread" : ""}`;
              setRemoteIcon(status, statusIconName, { size: 12 });
              if (pane.selectorStatus.color) status.style.color = pane.selectorStatus.color;
              status.setAttribute("role", "img");
              setRemoteAttribute(status, "aria-label", COMMAND_STATUS_LABELS[statusIconName] || pane.selectorStatus.label);
              primary.append(status);
            } else if (display.result && (pane.unreadCount || 0) > 0) {
              const unread = document.createElement("span");
              unread.className = "pane-notification-dot";
              setRemoteAttribute(unread, "aria-label", t("Unread notification"));
              primary.append(unread);
            }

            if (perPaneInput) {
              const lastInput = document.createElement("div");
              lastInput.className = "pane-last-input";
              lastInput.dataset.paneLastInput = pane.id;
              setRemoteText(lastInput, selectorDisplay.lastInput || pane.lastCommand || "\u00a0");
              setRemoteAttribute(lastInput, "title", selectorDisplay.lastInput || pane.lastCommand || "");
              main.append(lastInput);
            }
          } else {
            const label = document.createElement("span");
            label.className = "pane-view-label";
            setRemoteText(label, shortLabel(pane.viewType));
            primary.append(label);
          }

          const actions = document.createElement("div");
          actions.className = "pane-row-actions";
          const manage = document.createElement("button");
          manage.type = "button";
          manage.className = "workspace-manage-button";
          manage.dataset.paneManage = pane.id;
          manage.disabled = !leaseId;
          setRemoteAttribute(manage, "aria-label", tr`Manage pane ${pane.paneNumber || ""}`);
          manage.setAttribute("aria-haspopup", "dialog");
          manage.setAttribute("aria-controls", "paneManager");
          manage.setAttribute("aria-expanded", String(paneManager.isOpenFor(pane.id)));
          setRemoteIcon(manage, "Ellipsis");
          manage.addEventListener("click", (event) => {
            event.stopPropagation();
            const target = remotePaneTargets().find((item) => item.id === pane.id);
            if (target) paneManager.open(target, manage);
          });
          actions.append(manage);
          if (isTerminal) actions.append(renderPaneSkipButton(pane, workspace));
          else {
            const spacer = document.createElement("span");
            spacer.className = "navigation-action-spacer";
            actions.append(spacer);
          }
          entry.append(actions);

          return entry;
        }

        function paneMinimapElement(panes, highlightPaneId) {
          const width = 18;
          const height = 12;
          const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          svg.setAttribute("class", "pane-minimap");
          svg.setAttribute("width", String(width));
          svg.setAttribute("height", String(height));
          svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
          panes.forEach((pane) => {
            const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
            const highlighted = pane.id === highlightPaneId;
            rect.setAttribute("x", String((Number(pane.x) || 0) * width));
            rect.setAttribute("y", String((Number(pane.y) || 0) * height));
            rect.setAttribute("width", String((Number(pane.w) || 1) * width));
            rect.setAttribute("height", String((Number(pane.h) || 1) * height));
            rect.setAttribute("fill", highlighted ? "var(--accent)" : "var(--bg-surface)");
            rect.setAttribute("fill-opacity", highlighted ? "0.6" : "0.3");
            rect.setAttribute("stroke", "var(--border)");
            rect.setAttribute("stroke-width", "0.5");
            svg.append(rect);
          });
          const border = document.createElementNS("http://www.w3.org/2000/svg", "rect");
          border.setAttribute("x", "0");
          border.setAttribute("y", "0");
          border.setAttribute("width", String(width));
          border.setAttribute("height", String(height));
          border.setAttribute("fill", "none");
          border.setAttribute("stroke", "var(--text-secondary)");
          border.setAttribute("stroke-width", "1");
          border.setAttribute("rx", "1");
          svg.append(border);
          return svg;
        }

        function isDockTerminalId(terminalId) {
          if (!terminalId || !navigationState) return false;
          return (navigationState.docks || []).some((dock) =>
            (dock.panes || []).some((pane) => pane.terminalId === terminalId)
          );
        }

        function shortLabel(label) {
          if (!label) return "";
          const known = {
            PowerShell: "PS",
            WSL: "WSL",
            Ubuntu: "UBT",
            Debian: "DEB",
            Browser: "WEB",
            Empty: "---",
            EmptyView: "---",
          };
          return known[label] || String(label).slice(0, 3).toUpperCase();
        }

        function visibleDockItems(data) {
          return (data.docks || []).filter((dock) => dock.visible !== false);
        }

        // A pane is enterable because the desktop layout owns it as a terminal
        // pane, not because a PTY happens to exist right now. `terminalLive`
        // only reports the latter, and panes the desktop has not opened yet own
        // no session at all: workspaces mount lazily and terminal startup is
        // serialized behind one global slot. Gating selection on liveness made
        // those panes unreachable from Remote and dead-ended the page on "no
        // open terminal sessions" (issue #779) — the same trap ADR-0039 already
        // avoids for step navigation.
        function isTerminalPane(pane) {
          return Boolean(pane && pane.terminalId);
        }

        function isMainOutputTerminal(data, terminalId) {
          if (!terminalId) return false;
          const activePanes = (data.activeWorkspace && data.activeWorkspace.panes) || [];
          if (activePanes.some((pane) => pane.terminalId === terminalId)) {
            return true;
          }
          return visibleDockItems(data).some((dock) =>
            (dock.panes || []).some((pane) => pane.terminalId === terminalId)
          );
        }

        // Returns a terminal id, not a terminal info object: a queued pane has
        // no entry in `data.terminals` yet and must still be selectable.
        // Liveness stays a tie-breaker at every step — attaching to a running
        // session is instant, while a queued pane has to be opened first.
        function preferredTerminal(data, preferredTerminalId, options = {}) {
          if (quickSelection && preferredTerminalId === quickSelection.id) {
            if (terminalSessionLive(quickSelection.id)) return quickSelection.id;
            preferredTerminalId = quickSelection.previous;
          }
          if (preferredTerminalId && isMainOutputTerminal(data, preferredTerminalId)) {
            // A *remembered* selection resumes only onto a live session: after a
            // reconnect, a terminal that ended must fall back to a running pane
            // rather than be restarted behind the user's back. A pane the user
            // is entering right now is pinned instead, so the poll that waits
            // for it to open cannot drift onto another pane.
            const hintPane = paneByTerminalId(data, preferredTerminalId);
            if (options.pinned || (hintPane && hintPane.terminalLive)) return preferredTerminalId;
          }
          const activePanes = (data.activeWorkspace && data.activeWorkspace.panes) || [];
          const focusedNumber = data.activeWorkspace && data.activeWorkspace.focusedPaneNumber;
          const focusedPane = activePanes.find((pane) => pane.paneNumber === focusedNumber && isTerminalPane(pane));
          const activePane =
            focusedPane ||
            activePanes.find((pane) => isTerminalPane(pane) && pane.terminalLive) ||
            activePanes.find((pane) => isTerminalPane(pane));
          if (activePane) return activePane.terminalId;
          for (const dock of visibleDockItems(data)) {
            const dockPanes = dock.panes || [];
            const dockPane =
              dockPanes.find((pane) => isTerminalPane(pane) && pane.terminalLive) ||
              dockPanes.find((pane) => isTerminalPane(pane));
            if (dockPane) return dockPane.terminalId;
          }
          return null;
        }

        function paneByTerminalId(data, terminalId) {
          if (!data || !terminalId) return null;
          const activePanes = (data.activeWorkspace && data.activeWorkspace.panes) || [];
          const activePane = activePanes.find((pane) => pane.terminalId === terminalId);
          if (activePane) return activePane;
          for (const dock of visibleDockItems(data)) {
            const dockPane = (dock.panes || []).find((pane) => pane.terminalId === terminalId);
            if (dockPane) return dockPane;
          }
          return null;
        }

        function activeHiddenComposerAgentInputLines() {
          const agent = activeComposerAgentName();
          return agent ? hiddenComposerAgentInputLines(agent) : null;
        }

        function activeComposerAgentName() {
          const activity = paneByTerminalId(navigationState, activeTerminalId)?.activity;
          if (activity?.type !== "interactiveApp") return null;
          return Number.isInteger(DEFAULT_COMPOSER_HIDDEN_AGENT_INPUT_LINES[activity.name])
              ? activity.name
              : null;
        }

        function syncComposerOverlayGeometry() {
          const height = terminalComposer.hidden
            ? 0
            : terminalComposer.getBoundingClientRect().height;
          terminalHost.style.setProperty(
            "--remote-composer-overlay-height",
            `${Math.max(0, height)}px`
          );
        }

        function composerCoveredTerminalLines() {
          if (!terminal || terminalComposer.hidden) return 0;
          const metrics = terminalMetrics(terminal);
          if (!metrics || metrics.cellHeight <= 0) return 0;
          const composerRect = terminalComposer.getBoundingClientRect();
          const overlap = Math.max(
            0,
            Math.min(metrics.rect.bottom, composerRect.bottom) -
              Math.max(metrics.rect.top, composerRect.top)
          );
          // A partially covered row is no longer useful terminal input UI, so
          // it counts as covered instead of causing an extra viewport shift.
          return Math.ceil(overlap / metrics.cellHeight);
        }

        function composerHiddenInputBoundaryLines() {
          if (
            !composerHideAgentInputEnabled ||
            currentInputMode() !== "composer" ||
            composerCollapsed
          ) {
            return null;
          }
          const lines = activeHiddenComposerAgentInputLines();
          if (lines == null || lines <= 0) return null;
          return Math.max(0, lines - composerCoveredTerminalLines());
        }

        // Apply the hide at a user-visible Composer transition, initial
        // user-directed snapshot attach, or whenever Composer regains focus.
        // Composer is the active input surface, so the terminal-native footer
        // is redundant. Automatic reconnect/navigation refreshes never re-apply
        // the hide, so a person's later scroll position remains theirs.
        function composerAgentInputHideRequestIsCurrent(request) {
          return Boolean(
            request &&
              terminal === request.terminal &&
              activeTerminalId === request.terminalId &&
              leaseId === request.leaseId &&
              terminalSelectionRevision === request.selectionRevision &&
              terminalOutputGeneration === request.outputGeneration &&
              terminalViewportInteractionRevision === request.viewportInteractionRevision
          );
        }

        function scheduleComposerAgentInputHideFlush() {
          if (!composerAgentInputHideRequest || composerAgentInputHideFrame !== null) return;
          composerAgentInputHideFrame = requestAnimationFrame(() => {
            composerAgentInputHideFrame = null;
            // scheduleTerminalFit owns a two-pass measurement. Keep the request
            // pending until the newest scheduled generation finishes; that
            // final pass calls this flush again.
            if (terminalFitSettledRevision !== terminalFitRevision) return;
            const request = composerAgentInputHideRequest;
            if (!composerAgentInputHideRequestIsCurrent(request)) {
              if (composerAgentInputHideRequest === request) {
                composerAgentInputHideRequest = null;
              }
              return;
            }
            const lines = composerHiddenInputBoundaryLines();
            if (lines == null) {
              composerAgentInputHideRequest = null;
              return;
            }
            if (terminalViewportDistanceFromBottom(request.terminal) === lines) {
              updateScrollToBottomButton(request.terminal);
              return;
            }
            request.terminal.scrollToBottom();
            if (lines > 0) request.terminal.scrollLines(-lines);
            updateScrollToBottomButton(request.terminal);
          });
        }

        function hideActiveAgentInputForComposer() {
          if (!terminal) return;
          composerAgentInputHideRequest = {
            terminal,
            terminalId: activeTerminalId,
            leaseId,
            selectionRevision: terminalSelectionRevision,
            outputGeneration: terminalOutputGeneration,
            viewportInteractionRevision: terminalViewportInteractionRevision,
          };
          scheduleComposerAgentInputHideFlush();
        }

        // Direct input needs the agent-native footer, and a collapsed Composer
        // no longer replaces it. Explicitly return to the live tail when the
        // automatic hide stops applying.
        function revealActiveAgentInput() {
          cancelComposerAgentInputHide();
          if (!terminal || !activeComposerAgentName()) return;
          const terminalId = activeTerminalId;
          requestAnimationFrame(() => {
            if (!terminal || activeTerminalId !== terminalId || !activeComposerAgentName()) return;
            terminal.scrollToBottom();
            updateScrollToBottomButton(terminal);
          });
        }

        // Pane summaries carry the same title/profile/cwd fields as terminal
        // infos, so a queued pane still gets a real header instead of a raw id.
        function terminalMetaLabel(data, terminalId) {
          const source = terminalInfoById.get(terminalId) || paneByTerminalId(data, terminalId);
          return source ? terminalLabel(source) : terminalId;
        }

        function installNavigationSnapshot(data, { render = true } = {}) {
          navigationState = data;
          paneLinkUnderlines?.refresh();
          workspaceCloseToasts.sync(data.pendingWorkspaceCloses, data.workspaceCloseServerTime);
          const terminals = data.terminals || [];
          terminalInfoById = new Map(terminals.map((terminalInfo) => [terminalInfo.id, terminalInfo]));
          // drawer를 다시 그리지 않는 metadata 갱신도 CWD 소유권을 갱신한다.
          worktreeView.syncContext();
          terminals.forEach((terminalInfo) => ensureRemoteFont(terminalInfo.appearance));
          // Host rebinds arrive with every snapshot (ADR-0269).
          renderKeyboardShortcutList();
          if (render) {
            renderNavigation(data);
            if (activeTerminalId) {
              setRemoteText(terminalMetaEl, terminalMetaLabel(data, activeTerminalId));
            }
          }
          syncNavigationViewPolling();
        }

        function navigationViewPollingNeeded() {
          return Boolean(quickSelection) || document.querySelector(".app").classList.contains("nav-open") ||
            worktreeView.isOpen() || worktreeView.isSuspended() ||
            Boolean(activeTerminalId && navigationState?.paneLinkEnabled !== false);
        }

        // Pane 링크가 켜져 있으면 닫힌 drawer에서도 기존 2초 메타데이터 폴링을
        // 유지한다. 새 pane을 발견하되 출력 attach·포커스·drawer는 바꾸지 않는다.
        function syncNavigationViewPolling() {
          if (!leaseId || document.hidden || !navigationViewPollingNeeded()) {
            stopNavigationViewPolling();
          } else if (!navigationViewRefreshTimer) {
            startNavigationViewPolling();
          }
        }
        document.addEventListener("visibilitychange", syncNavigationViewPolling);

        async function refreshNavigationView() {
          if (
            navigationViewRefreshInFlight ||
            !leaseId ||
            document.hidden ||
            !navigationViewPollingNeeded()
          ) return;
          const selectedLeaseId = leaseId;
          const selectionRevision = terminalSelectionRevision;
          navigationViewRefreshInFlight = true;
          try {
            const data = await remoteFetch("/remote/v1/navigation");
            if (
              leaseId !== selectedLeaseId ||
              terminalSelectionRevision !== selectionRevision
            ) return;
            installNavigationSnapshot(data, {
              render: document.querySelector(".app").classList.contains("nav-open"),
            });
            if (quickSelection && !terminalSessionLive(quickSelection.id)) minimizeQuickTerminal();
          } finally {
            navigationViewRefreshInFlight = false;
          }
        }

        function stopNavigationViewPolling() {
          if (navigationViewRefreshTimer) {
            clearInterval(navigationViewRefreshTimer);
            navigationViewRefreshTimer = null;
          }
        }

        function startNavigationViewPolling() {
          stopNavigationViewPolling();
          if (!leaseId || document.hidden) return;
          refreshNavigationView().catch(() => {});
          navigationViewRefreshTimer = setInterval(() => {
            refreshNavigationView().catch(() => {});
          }, NAVIGATION_VIEW_REFRESH_MS);
        }

        async function loadNavigation(
          preferredTerminalId = activeTerminalId || lastSelectedTerminalId,
          options = {},
        ) {
          const selectionRevision = Number.isSafeInteger(options.selectionRevision)
            ? options.selectionRevision
            : ++terminalSelectionRevision;
          const data = await remoteFetch("/remote/v1/navigation");
          if (selectionRevision !== terminalSelectionRevision) return;
          installNavigationSnapshot(data, { render: false });
          const nextTerminalId = preferredTerminal(data, preferredTerminalId, {
            pinned: options.pinTerminal === true,
          });
          setActiveTerminal(nextTerminalId);
          renderNavigation(data);
          setConnected(Boolean(leaseId));
          if (activeTerminalId) {
            setRemoteText(terminalMetaEl, terminalMetaLabel(data, activeTerminalId));
            if (options.openOutput !== false) {
              // Establish the draft owner before xterm exists, but construct it
              // inside this awaited navigation transaction so constructor/asset
              // failures still unwind the claim and release its lease.
              const terminalInfo = terminalInfoById.get(activeTerminalId);
              ensureTerminal(terminalInfo && terminalInfo.appearance);
              attachTerminal(activeTerminalId, {
                focusInput: options.focusInput !== false,
                preserveViewport: options.preserveViewport === true,
              });
            }
          } else {
            // Only reachable when the active workspace and every visible dock
            // own no terminal pane at all — a queued pane is opened on entry
            // instead of being reported as missing (issue #779).
            // 빈 워크스페이스에서도 가장자리 제스처는 유지하고 이전 셸의 출력은 숨긴다.
            terminalSizer.style.visibility = "hidden";
            terminal?.clearSelection();
            if (quickTerminalAvailable()) ensureTerminal();
            setRemoteText(terminalMetaEl, t("No terminal panes to open."));
            setStatus(t("No terminal panes to open."), true);
            stopSocket();
          }
        }

        async function activateWorkspace(workspaceId) {
          if (!leaseId || !workspaceId) return;
          await remoteFetch("/remote/v1/workspaces/active", {
            method: "POST",
            body: JSON.stringify({ leaseId, id: workspaceId }),
          });
        }

        function renderWorkspaceLayouts() {
          setRemoteHtml(newWorkspacePanel, "");
          workspaceLayouts.forEach((layout) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "new-workspace-layout";
            setRemoteText(button, layout.name || layout.id);
            button.disabled = !leaseId;
            button.addEventListener("click", () => {
              createWorkspace(layout.id).catch((err) => setStatus(err.message || String(err), true));
            });
            newWorkspacePanel.append(button);
          });
        }

        async function loadWorkspaceLayouts() {
          const data = await remoteFetch("/remote/v1/layouts");
          workspaceLayouts = Array.isArray(data.layouts) ? data.layouts : [];
          renderWorkspaceLayouts();
        }

        async function createWorkspace(layoutId) {
          if (!leaseId || !layoutId) return;
          const selectedLeaseId = leaseId;
          newWorkspaceButton.disabled = true;
          setBusyStatus(t("Creating workspace…"));
          try {
            await remoteFetch("/remote/v1/workspaces", {
              method: "POST",
              body: JSON.stringify({ leaseId: selectedLeaseId, layoutId }),
            });
            if (leaseId !== selectedLeaseId) return;
            await loadNavigation(activeTerminalId, { openOutput: false });
            // Land back on the workspace list, where the new workspace is.
            if (drawerView === "create") returnToWorkspaceView();
            setStatus(t("Workspace created."));
          } finally {
            newWorkspaceButton.disabled = !leaseId;
          }
        }

        async function setWorkspaceVisibility(workspaceId, hidden) {
          if (!leaseId || !workspaceId) return;
          const selectedLeaseId = leaseId;
          const result = await remoteFetch(
            `/remote/v1/workspaces/${encodeURIComponent(workspaceId)}/visibility`,
            {
              method: "POST",
              body: JSON.stringify({
                hidden: Boolean(hidden),
                leaseId: selectedLeaseId,
              }),
            },
          );
          if (leaseId !== selectedLeaseId) return;
          // The frontend bridge owns the active-workspace fallback decision.
          // Its response is authoritative even when this page rendered a stale
          // navigation snapshot while another surface changed the active item.
          const movesActiveWorkspace = Boolean(
            hidden && result.data && result.data.fallbackWorkspaceId,
          );
          await loadNavigation(activeTerminalId, {
            openOutput: movesActiveWorkspace,
          });
          setStatus(hidden ? t("Workspace hidden.") : t("Workspace shown."));
        }

        async function setPaneVisibility(paneId, hidden, selectedLeaseId = leaseId) {
          if (!leaseId || !paneId) return;
          if (leaseId !== selectedLeaseId) return;
          await remoteFetch(
            `/remote/v1/panes/${encodeURIComponent(paneId)}/visibility`,
            {
              method: "POST",
              body: JSON.stringify({
                hidden: Boolean(hidden),
                leaseId: selectedLeaseId,
              }),
            },
          );
          if (leaseId !== selectedLeaseId) return;
          await loadNavigation(activeTerminalId, { openOutput: false });
          setStatus(
            hidden
              ? t("Pane hidden from workspace list.")
              : t("Pane shown in workspace list."),
          );
        }

        async function switchWorkspace(workspaceId) {
          if (!leaseId || !workspaceId) return;
          setBusyStatus(t("Switching workspace…"));
          await activateWorkspace(workspaceId);
          // Prefer the pane the user last stayed on in this workspace (issue
          // #508). preferredTerminal only restores it when the remembered
          // terminal is still a live pane of the now-active workspace; otherwise
          // it falls back to the host focused pane, then the first live pane.
          // A null hint (never visited) preserves the prior first-pane behavior.
          await loadNavigation(lastSelectedTerminalIdByWorkspace.get(workspaceId) || null);
          setNavigationOpen(false);
        }

        // --- Step navigation (issue #474, ADR-0039) ---
        const NAV_STEP_ENDPOINTS = {
          spatial: "/remote/v1/navigation/spatial",
          // Alt+Arrow (`pane.focus`) grid move inside the active workspace (ADR-0269).
          direction: "/remote/v1/navigation/direction",
          notification: "/remote/v1/navigation/notification",
        };
        const NAV_STEP_REASON_MESSAGES = {
          no_terminal_panes: t("No terminal panes to navigate."),
          no_included_panes: t("Every pane is excluded from pane navigation."),
          no_other_target: t("No other pane to move to."),
          no_focused_pane: t("Focus a workspace terminal pane first."),
          no_unread_notifications: t("No unread notifications."),
        };
        let navStepChain = Promise.resolve();
        let navStepPending = 0;
        // Pane/workspace moves still landing (clears on the chain don't count).
        // While one is landing the attached terminal is the one being left.
        let navMovePending = 0;
        let quickMovePending = false;

        // 인증용 셸을 오가는 동안에는 원래 셸과 새 셸 어느 쪽에도 입력을 예약하지 않는다.
        function rejectQuickMoveInput() {
          if (!quickMovePending) return false;
          setStatus(t("Moving to another pane — send again once it opens."));
          return true;
        }
        // Direct input typed while a move lands; it follows the move (ADR-0269).
        let landingInput = "";
        const LANDING_INPUT_MAX = 4096;

        async function performNavStep(kind, direction) {
          if (!leaseId) return;
          const requestBody =
            kind === "spatial"
              ? {
                  leaseId,
                  direction,
                  excludedPaneIds: [...spatialExcludedPaneIds],
                  excludedWorkspaceIds: [...spatialExcludedWorkspaceIds],
                }
              : { leaseId, direction };
          const data = await remoteFetch(NAV_STEP_ENDPOINTS[kind], {
            method: "POST",
            body: JSON.stringify(requestBody),
          });
          if (!data || data.moved !== true || !data.target) {
            const reason = data && data.reason;
            setStatus(NAV_STEP_REASON_MESSAGES[reason] || t("Nowhere to navigate."));
            return;
          }
          // Follow the landing: refresh navigation state and attach the
          // viewport to the reported target terminal.
          await loadNavigation(data.target.terminalId || null);
          // Landing indicator — socket reattach also sets this, but a step that
          // lands on the already-attached terminal never reopens the socket.
          const landingTitle = activeTerminalTitle();
          if (landingTitle) setStatus(landingTitle);
        }

        // Taps mutate host state sequentially, so they must not interleave:
        // serialize on a promise chain and cap the queue at one pending step
        // (rapid double-tap advances twice; anything faster is dropped).
        function enqueueNavStep(button, kind, direction) {
          enqueueRemoteNavigation(() => performNavStep(kind, direction), button);
        }

        // Keyboard workspace moves share the chain (ADR-0269): a key pressed
        // while an earlier move is still landing must not pick its target from
        // the stale snapshot.
        function enqueueRemoteNavigation(task, button = null, { move = true, quick = false } = {}) {
          if (!leaseId || navStepPending >= 2) return;
          if (quick) quickMovePending = true;
          navStepPending += 1;
          updateKeyBarControls();
          if (move) {
            navMovePending += 1;
            renderTerminalTransition();
          }
          if (button) {
            // Per-button counter: a queued double-tap must not lose its busy
            // dim when the first step's finally fires.
            button.dataset.busyCount = String((Number(button.dataset.busyCount) || 0) + 1);
            button.classList.add("busy");
          }
          navStepChain = navStepChain
            .then(task)
            .catch((err) => setStatus(tr`Navigation failed: ${err.message || err}`, true))
            .finally(() => {
              navStepPending -= 1;
              if (quick) quickMovePending = false;
              updateKeyBarControls();
              if (move) {
                navMovePending -= 1;
                if (navMovePending === 0) flushLandingInput();
                renderTerminalTransition();
              }
              if (button) {
                const remaining = (Number(button.dataset.busyCount) || 1) - 1;
                button.dataset.busyCount = String(remaining);
                if (remaining <= 0) button.classList.remove("busy");
              }
            });
        }

        // --- Physical keyboard shortcuts (ADR-0269) ---
        // The Remote runs the PC keybinding actions below with the PC's own
        // combos: defaults come from the shared keybinding core and user
        // rebinds from the navigation payload (`keybindings`). Actions that
        // change host state need the lease; the others only touch this view.
        // Table order breaks ties like the desktop: pane → workspace → UI.
        const ARROW_KEY_DIRECTIONS = {
          ArrowUp: "up",
          ArrowDown: "down",
          ArrowLeft: "left",
          ArrowRight: "right",
        };
        const REMOTE_SHORTCUT_ACTIONS = [
          {
            id: "pane.focus",
            label: t("Move to pane in direction"),
            needsLease: true,
            run: (event) => {
              const direction = ARROW_KEY_DIRECTIONS[event.key];
              if (!direction) return false;
              enqueueNavStep(null, "direction", direction);
              return true;
            },
          },
          {
            id: "pane.clearTerminal",
            label: t("Clear this terminal"),
            needsLease: true,
            run: () => {
              enqueueRemoteNavigation(() => runRemoteClear("pane"), null, { move: false });
              return true;
            },
          },
          {
            id: "workspace.clearTerminals",
            label: t("Clear workspace terminals"),
            needsLease: true,
            run: () => {
              enqueueRemoteNavigation(() => runRemoteClear("workspace"), null, { move: false });
              return true;
            },
          },
          ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
            id: `workspace.${n}`,
            label: tr`Workspace ${n}`,
            needsLease: true,
            run: () => switchRemoteWorkspaceTo(({ visible }) => visible[n - 1]),
          })),
          {
            id: "workspace.last",
            label: t("Last workspace"),
            needsLease: true,
            run: () => switchRemoteWorkspaceTo(({ visible }) => visible[visible.length - 1]),
          },
          {
            id: "workspace.next",
            label: t("Next workspace"),
            needsLease: true,
            run: () => cycleRemoteWorkspace(1),
          },
          {
            id: "workspace.prev",
            label: t("Previous workspace"),
            needsLease: true,
            run: () => cycleRemoteWorkspace(-1),
          },
          {
            id: "notifications.recent",
            label: t("Most recent unread alert"),
            needsLease: true,
            run: () => {
              enqueueNavStep(null, "notification", "recent");
              return true;
            },
          },
          {
            id: "notifications.oldest",
            label: t("Oldest unread alert"),
            needsLease: true,
            run: () => {
              enqueueNavStep(null, "notification", "oldest");
              return true;
            },
          },
          {
            id: "fileViewer.open",
            label: t("Open Files"),
            needsLease: true,
            run: () => {
              openCurrentFileExplorer();
              return true;
            },
          },
          {
            id: "terminal.toggleInputMode",
            label: t("Toggle Direct / Composer"),
            run: () => {
              setInputMode(currentInputMode() === "composer" ? "direct" : "composer");
              return true;
            },
          },
          {
            id: "pane.copyIdentifier",
            label: t("Copy pane ID"),
            run: () => copyActivePaneIdentifier(),
          },
          {
            id: "sidebar.toggle",
            label: t("Toggle menu"),
            run: () => {
              setNavigationOpen(navToggleButton.getAttribute("aria-expanded") !== "true");
              return true;
            },
          },
          {
            id: "notifications.toggle",
            label: t("Toggle alerts"),
            run: () => {
              toggleRemoteNotificationsView();
              return true;
            },
          },
          {
            id: "terminal.zoomIn",
            label: t("Larger terminal text"),
            run: () => stepRemoteTerminalFontSize(1),
          },
          {
            id: "terminal.zoomOut",
            label: t("Smaller terminal text"),
            run: () => stepRemoteTerminalFontSize(-1),
          },
          {
            id: "terminal.zoomReset",
            label: t("Reset terminal text size"),
            run: () => stepRemoteTerminalFontSize(0),
          },
        ];
        // Composer keys are handled by the Composer's own keydown (ADR-0269);
        // listed here only so the Settings reference shows them.
        const REMOTE_COMPOSER_SHORTCUTS = [
          { id: "composer.remote.send", label: t("Send Composer") },
          { id: "composer.remote.newline", label: t("Composer newline") },
        ];

        function hostKeybindingOverrides() {
          const list = navigationState?.keybindings;
          if (!Array.isArray(list)) return [];
          return list.filter(
            (entry) =>
              entry && typeof entry.keys === "string" && typeof entry.command === "string",
          );
        }

        function resolveRemoteKeybinding(actionId) {
          return resolveKeybindingFrom(hostKeybindingOverrides(), actionId);
        }

        function remoteKeybindingMatches(event, actionId) {
          return keybindingMatchesEvent(resolveRemoteKeybinding(actionId), event);
        }

        // A contenteditable's own default already inserts a newline for
        // Enter / Shift+Enter (composer-editor's beforeinput path).
        function editorInsertsNewline(event) {
          return event.key === "Enter" && !event.ctrlKey && !event.altKey && !event.metaKey;
        }

        // Editable surfaces other than the Composer and the terminal keep
        // their keys: the memo editor, path inputs, settings fields.
        function isForeignEditableTarget(target) {
          if (!(target instanceof HTMLElement)) return false;
          if (target === composerInput || (terminal && target === terminal.textarea)) return false;
          const tag = target.tagName;
          return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
        }

        function handleRemoteShortcutKeyDown(event) {
          if (event.defaultPrevented) return;
          if (event.isComposing || composerIsComposing || event.keyCode === 229) return;
          if (remoteOverlayOpen() || isForeignEditableTarget(event.target)) return;
          if ((navigationPanel.contains(event.target) || !navScrim.hidden) &&
              resolveRemoteNavigationKey(event, remoteKeyboardSettings)) return;
          handleRemoteNavigationKey(event);
          if (event.defaultPrevented) return;
          // As on the desktop terminal, Ctrl+letter/digit typed into the
          // terminal belongs to the shell even when an IDE action is bound to
          // it; only terminal-scoped actions (zoom) keep it.
          const shellOwned =
            Boolean(terminal) && event.target === terminal.textarea && isShellOwnedCombo(event);
          for (const action of REMOTE_SHORTCUT_ACTIONS) {
            if (!remoteKeybindingMatches(event, action.id)) continue;
            if (shellOwned && !action.id.startsWith("terminal.")) return;
            // An observer has no host to drive; the key keeps its usual path.
            if (action.needsLease && !leaseId) return;
            // A held key must not repeat host actions (a clear per repeat).
            const handled = action.needsLease && event.repeat ? true : action.run(event);
            if (handled === false) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
          }
        }

        function activeRemoteWorkspaceId() {
          return navigationState?.activeWorkspaceId || navigationState?.activeWorkspace?.id || null;
        }

        function remoteWorkspaceLists() {
          const all = (navigationState?.workspaces || []).filter((workspace) => workspace?.id);
          return { all, visible: all.filter((workspace) => workspace.hidden !== true) };
        }

        // Like the desktop handlers, a workspace key is consumed even when there
        // is no such workspace, so it never falls through to the PTY. The target
        // is picked when the move runs, after any move queued before it.
        function switchRemoteWorkspaceTo(pick) {
          enqueueRemoteNavigation(async () => {
            const target = pick(remoteWorkspaceLists());
            if (target && target.id !== activeRemoteWorkspaceId()) await switchWorkspace(target.id);
          });
          return true;
        }

        // Same cycle as the desktop `workspace.next`/`prev`: visible
        // workspaces wrap, and a hidden active workspace anchors by its
        // position in the full list.
        function cycleRemoteWorkspace(step) {
          return switchRemoteWorkspaceTo(({ all, visible }) => {
            if (visible.length === 0) return null;
            const activeId = activeRemoteWorkspaceId();
            const index = visible.findIndex((workspace) => workspace.id === activeId);
            if (index >= 0) return visible[(index + step + visible.length) % visible.length];
            const fullIndex = all.findIndex((workspace) => workspace.id === activeId);
            return step === 1
              ? visible.find((workspace) => all.indexOf(workspace) > fullIndex) ?? visible[0]
              : [...visible].reverse().find((workspace) => all.indexOf(workspace) < fullIndex) ??
                  visible[visible.length - 1];
          });
        }

        function summarizeRemoteClear(scope, data) {
          const count = (key) => (Array.isArray(data?.[key]) ? data[key].length : 0);
          const failed = Array.isArray(data?.failed) ? data.failed : [];
          if (failed.length > 0) {
            return { message: tr`Clear failed: ${failed[0]?.error || "write rejected"}`, error: true };
          }
          if (scope === "workspace") {
            const cleared = count("cleared");
            return {
              message: cleared > 0
                ? cleared === 1 ? tr`Cleared ${cleared} terminal.` : tr`Cleared ${cleared} terminals.`
                : t("Nothing to clear."),
              error: false,
            };
          }
          if (count("restarted") > 0) return { message: t("Terminal restarted."), error: false };
          if (count("interrupted") > 0) return { message: t("Interrupted and cleared."), error: false };
          if (count("cleared") > 0) return { message: t("Cleared."), error: false };
          const reason = data?.skipped?.[0]?.reason;
          const reasons = {
            busy: t("Clear skipped: the terminal is busy."),
            stateUnknown: t("Clear skipped: the agent's state is not known yet."),
            unsupportedApp: t("Clear skipped: this app has no clear command."),
            notReady: t("Clear skipped: the terminal is not ready."),
          };
          return { message: reasons[reason] || t("Nothing to clear."), error: false };
        }

        // pane.clearTerminal / workspace.clearTerminals: the PC owns what a
        // clear sends and when it is safe (ADR-0158, ADR-0137); this only asks.
        // It runs on the navigation chain, so a clear pressed while a move is
        // landing targets where the move lands, as on the desktop.
        async function runRemoteClear(scope) {
          if (scope === "pane" && !canRunRemotePaneAction("clear")) return;
          const workspaceId = activeRemoteWorkspaceId();
          const path =
            scope === "workspace"
              ? workspaceId && `/remote/v1/workspaces/${encodeURIComponent(workspaceId)}/clear`
              : activeTerminalId && `/remote/v1/terminals/${encodeURIComponent(activeTerminalId)}/clear`;
          if (!leaseId || !path) return;
          setBusyStatus(t("Clearing…"));
          await remoteFetch(path, { method: "POST", body: JSON.stringify({ leaseId }) })
            .then((data) => {
              const { message, error } = summarizeRemoteClear(scope, data);
              setStatus(message, error);
            })
            .catch((err) => setStatus(tr`Clear failed: ${err.message || err}`, true));
        }

        // The pane the open terminal belongs to, as the pane manager sees it:
        // its close availability follows the PC Delete pane / Close layer button.
        function activePaneTarget() {
          if (!activeTerminalId) return null;
          return remotePaneTargets().find((pane) => pane.terminalId === activeTerminalId) || null;
        }

        function quickTerminalAvailable() {
          return Boolean(leaseId && navigationState?.quickTerminalAvailable);
        }

        function requestQuickTerminal(button = null) {
          if (!quickTerminalAvailable() || navStepPending) return;
          const selectedLease = leaseId;
          const revision = terminalSelectionRevision;
          const previous = activeTerminalId;
          const tool = currentRemoteTool();
          const current = () => selectedLease === leaseId && revision === terminalSelectionRevision &&
            previous === activeTerminalId && tool === currentRemoteTool();
          enqueueRemoteNavigation(async () => {
            if (!current()) return;
            if (quickSelection) {
              if (tool !== "quickTerminal") performRemoteToolSwipe("close");
              return;
            }
            const result = await remoteFetch("/remote/v1/quick-terminal", {
              method: "POST",
              body: JSON.stringify({ leaseId: selectedLease, sourceTerminalId: previous }),
            });
            if (!current()) return;
            const data = await remoteFetch("/remote/v1/navigation");
            if (!current()) return;
            const id = result.terminalId;
            if (!id || !data.terminals?.some((terminal) => terminal.id === id)) {
              throw new Error(t("Terminal session ended. Refreshing navigation…"));
            }
            // Leave the previous tool and output intact until the new PTY is live.
            if (tool) performRemoteToolSwipe("close");
            installNavigationSnapshot(data, { render: false });
            quickSelection = { id, previous };
            ensureTerminal(terminalInfoById.get(id)?.appearance);
            await selectTerminal(id, { focusHost: false });
          }, button, { quick: true });
        }

        function minimizeQuickTerminal(nextTool = null) {
          if (!quickSelection || navStepPending) return;
          const selection = quickSelection;
          const selectedLease = leaseId;
          enqueueRemoteNavigation(async () => {
            if (quickSelection !== selection || selectedLease !== leaseId) return;
            const revision = ++terminalSelectionRevision;
            await loadNavigation(selection.previous, { selectionRevision: revision, focusInput: !nextTool });
            if (nextTool && selectedLease === leaseId && revision === terminalSelectionRevision && !quickSelection) {
              performRemoteToolSwipe(nextTool);
            }
          }, quickTerminalMinimize, { quick: true });
        }

        quickTerminalMinimize.addEventListener("click", () => minimizeQuickTerminal());

        function canRunRemotePaneAction(action) {
          // 퀵 셸에는 지우기·닫기·스택 작업의 대상이 되는 pane이 없다.
          if (quickSelection) return false;
          if (action === "close") return Boolean(activePaneTarget()?.canClose);
          // The PC stacks grid slots of the active workspace only.
          if (action === "stack") return Boolean(activeWorkspacePane());
          return true;
        }

        // Pane action keys (ADR-0327) run the PC pane control-bar actions on the
        // pane the open terminal belongs to. Like clear they ride the navigation
        // chain, so a key pressed while a move is landing targets where it lands.
        async function runRemotePaneAction(action) {
          if (action === "clear") return runRemoteClear("pane");
          if (!leaseId || !canRunRemotePaneAction(action)) return;
          const selectedLeaseId = leaseId;
          if (action === "close") {
            const pane = activePaneTarget();
            setBusyStatus(t("Closing pane…"));
            await closeRemotePane(pane.id, selectedLeaseId)
              .then(() => setStatus(t("Pane closed.")))
              .catch((err) => setStatus(tr`Close failed: ${err.message || err}`, true));
            return;
          }
          if (action === "stack") {
            const pane = activeWorkspacePane();
            setBusyStatus(t("Stacking…"));
            await remoteFetch(`/remote/v1/panes/${encodeURIComponent(pane.id)}/stack`, {
              method: "POST", body: JSON.stringify({ leaseId: selectedLeaseId }),
            })
              .then(async (data) => {
                if (leaseId !== selectedLeaseId) return;
                if (data.terminalId) {
                  await selectTerminal(data.terminalId, { focusHost: true, refreshNavigation: true });
                } else {
                  // Older hosts return only a layer id.
                  await loadNavigation(activeTerminalId, { openOutput: false });
                }
                setStatus(t("Stacked a new layer."));
              })
              .catch((err) => setStatus(tr`Stack failed: ${err.message || err}`, true));
          }
        }

        function copyActivePaneIdentifier() {
          const identifier = activePaneIdentifier();
          if (!identifier) return false;
          writeClipboardText(identifier)
            .then(() => setStatus(tr`Copied ${identifier}`))
            .catch((err) => setStatus(tr`Copy failed: ${err.message || err}`, true));
          return true;
        }

        function toggleRemoteNotificationsView() {
          const navigationOpen = navToggleButton.getAttribute("aria-expanded") === "true";
          if (navigationOpen && drawerView === "notifications") {
            returnToWorkspaceView();
            setNavigationOpen(false);
            return;
          }
          setNavigationOpen(true);
          openDrawerSubview("notifications");
        }

        // terminal.zoom*: this device's terminal text size (ADR-0209). 0 resets.
        function stepRemoteTerminalFontSize(delta) {
          const next =
            delta === 0
              ? DEFAULT_REMOTE_DISPLAY_SETTINGS.terminalFontSize
              : remoteDisplaySettings.terminalFontSize + delta;
          const normalized = normalizeRemoteDisplaySettings({
            ...remoteDisplaySettings,
            terminalFontSize: next,
          });
          const persisted = persistDeviceDisplaySettings(normalized);
          applyRemoteDisplaySettings(normalized);
          setStatus(
            persisted
              ? tr`Terminal text ${normalized.terminalFontSize}px`
              : t("Could not save on this device."),
            !persisted,
          );
          return true;
        }

        function renderKeyboardShortcutList() {
          keyboardShortcutListEl.replaceChildren();
          for (const action of [...REMOTE_SHORTCUT_ACTIONS, ...REMOTE_COMPOSER_SHORTCUTS]) {
            const keys = resolveRemoteKeybinding(action.id);
            const name = document.createElement("dt");
            const actionName = document.createElement("span");
            setRemoteText(actionName, action.label);
            name.append(actionName);
            const combo = document.createElement("dd");
            const overridden = isRemoteShortcutOverridden(keys, remoteKeyboardSettings);
            const keyText = keys && keys.trim()
              ? keys.endsWith("Arrow") ? tr`${keys.slice(0, -5)}${t("Arrows")}` : keys
              : t("Unassigned");
            if (overridden) {
              const note = document.createElement("span");
              note.className = "keyboard-shortcut-note";
              setRemoteText(note, t("PC shortcut overridden by Remote Nav"));
              name.append(note);
              const inactive = document.createElement("s");
              setRemoteText(inactive, keyText);
              combo.append(inactive);
            } else {
              setRemoteText(combo, keyText);
            }
            keyboardShortcutListEl.append(name, combo);
          }
        }

        async function markNotificationRead(notification) {
          if (!leaseId || !notification || !notification.id) return;
          await remoteFetch(`/remote/v1/notifications/${encodeURIComponent(notification.id)}/read`, {
            method: "POST",
            body: JSON.stringify({ leaseId }),
          });
        }

        async function markAllNotificationsRead() {
          if (!leaseId) return;
          setBusyStatus(t("Marking notifications read…"));
          await remoteFetch("/remote/v1/notifications/mark-all-read", {
            method: "POST",
            body: JSON.stringify({ leaseId }),
          });
          await loadNavigation(activeTerminalId, { openOutput: false });
          setStatus(t("Notifications marked read."));
        }

        async function clearNotifications() {
          if (!leaseId) return;
          setBusyStatus(t("Clearing notifications…"));
          await remoteFetch("/remote/v1/notifications", {
            method: "DELETE",
            body: JSON.stringify({ leaseId }),
          });
          await loadNavigation(activeTerminalId, { openOutput: false });
          setStatus(t("Notifications cleared."));
        }

        async function openNotification(notification) {
          if (!leaseId || !notification) return;
          setBusyStatus(t("Opening notification…"));
          if (notification.terminalId) {
            try {
              await focusTerminalOnHost(notification.terminalId);
            } catch (err) {
              await markNotificationRead(notification).catch(() => {});
              await loadNavigation(activeTerminalId, { openOutput: false }).catch(() => {});
              throw err;
            }
            await loadNavigation(notification.terminalId);
            setNavigationOpen(false);
            return;
          }

          if (notification.workspaceId) {
            await activateWorkspace(notification.workspaceId);
          } else {
            await markNotificationRead(notification);
          }
          await loadNavigation(null);
          setNavigationOpen(false);
        }

        async function focusTerminalOnHost(terminalId) {
          if (!leaseId || !terminalId) return;
          await remoteFetch(`/remote/v1/terminals/${encodeURIComponent(terminalId)}/focus`, {
            method: "POST",
            body: JSON.stringify({ leaseId }),
          });
        }

        const TERMINAL_OPEN_POLL_MS = 400;
        // Mirrors the desktop's terminal readiness ceiling: a queued pane can
        // sit behind one 10-second startup-slot watchdog before its own start
        // even begins.
        const TERMINAL_OPEN_TIMEOUT_MS = 20000;

        // `data.terminals` is the host's list of live PTY sessions, so its keys
        // are exactly the terminal ids that can be attached right now.
        function terminalSessionLive(terminalId) {
          return Boolean(terminalId && terminalInfoById.has(terminalId));
        }

        // Ask the desktop to open a pane it has not started yet, then wait for
        // the session to exist. Focus *is* the request: it activates the pane's
        // workspace and makes the pane focused, which mounts it and lets its
        // terminal start through the host's startup slot. The focus response is
        // deliberately not the verdict — the host answers as soon as focus is
        // applied, without waiting for a session, so a success there says
        // nothing about whether a PTY exists yet. Navigation is polled until
        // the session shows up (issue #779).
        async function openTerminalOnHost(terminalId, selectionRevision) {
          focusTerminalOnHost(terminalId).catch(() => {});
          const deadline = Date.now() + TERMINAL_OPEN_TIMEOUT_MS;
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, TERMINAL_OPEN_POLL_MS));
            if (selectionRevision !== terminalSelectionRevision || activeTerminalId !== terminalId) return false;
            await loadNavigation(terminalId, {
              openOutput: false,
              selectionRevision,
              pinTerminal: true,
            }).catch(() => {});
            if (terminalSessionLive(terminalId)) return true;
          }
          return false;
        }

        // Single entry point for putting a terminal on the main output surface.
        // A live session attaches straight away; a queued pane is opened first,
        // because attaching to a terminal that has no PTY only yields a 404.
        async function attachTerminal(terminalId, options = {}) {
          if (!terminalId) return false;
          // Asking again for a pane that failed to open is a fresh attempt.
          if (terminalOpenFailedId === terminalId) {
            terminalOpenFailedId = null;
            renderTerminalTransition();
          }
          if (terminalSessionLive(terminalId)) {
            openOutput(terminalId, options);
            return true;
          }
          const selectionRevision = terminalSelectionRevision;
          setBusyStatus(t("Opening the pane on the desktop…"));
          const opened = await openTerminalOnHost(terminalId, selectionRevision);
          if (selectionRevision !== terminalSelectionRevision || activeTerminalId !== terminalId) return false;
          if (!opened) {
            terminalOpenFailedId = terminalId;
            renderTerminalTransition();
            setStatus(t("The desktop has not opened this pane yet."), true);
            return false;
          }
          openOutput(terminalId, options);
          return true;
        }

        async function selectTerminal(terminalId, options = {}) {
          if (!terminalId) return;
          const selectionRevision = ++terminalSelectionRevision;
          const selectedLeaseId = leaseId;
          setActiveTerminal(terminalId);
          setRemoteText(terminalMetaEl, terminalMetaLabel(navigationState, terminalId));
          setConnected(Boolean(leaseId));
          // Output attach begins immediately; host focus/navigation refreshes
          // are independent and must not leave the old socket active meanwhile.
          const live = terminalSessionLive(terminalId);
          attachTerminal(terminalId);
          setNavigationOpen(false);
          // A queued pane is focused by the attach path itself — that is how it
          // gets opened — so focusing here too would only duplicate the request.
          const canFocusHost =
            live && options.focusHost !== false && (options.focusDockHost === true || !isDockTerminalId(terminalId));
          if (canFocusHost) {
            await focusTerminalOnHost(terminalId).catch((err) => setStatus(tr`Focus failed: ${err.message}`, true));
          }
          if (
            selectionRevision !== terminalSelectionRevision ||
            activeTerminalId !== terminalId ||
            leaseId !== selectedLeaseId
          ) return;
          // The attach path already re-reads navigation while it waits for a
          // queued pane, so only a live selection needs its own refresh.
          if (live && options.refreshNavigation) {
            await loadNavigation(terminalId, { openOutput: false, selectionRevision }).catch((err) => setStatus(tr`Refresh failed: ${err.message}`, true));
          } else if (live && navigationState) {
            renderNavigation(navigationState);
          }
        }

        function wsBaseUrl() {
          const protocol = location.protocol === "https:" ? "wss:" : "ws:";
          return `${protocol}//${location.host}`;
        }

        function createOutputSocket(url) {
          return androidE2eMode ? new AndroidE2eOutputSocket(url) : new WebSocket(url);
        }

        function resetHistoryExpansion(terminalId) {
          outputHistoryTerminalId = terminalId;
          outputHistoryKib = remoteDisplaySettings.snapshotMaxKib;
          outputHistoryExhausted = false;
          outputSnapshotBytes = 0;
          lastTerminalViewportY = 0;
          // A gesture made on the previous pane must not vouch for a row-0
          // arrival that this pane's own attach fit produces.
          lastTerminalUserScrollAt = 0;
        }

        // The current checkpoint size is the safest basis for widening the
        // device-owned initial budget: compression and row widths mean the
        // requested KiB alone does not tell us how much useful history landed.
        // Returns the request to make, or why there is none: `atCeiling` means
        // the desktop may still hold older output that this client cannot ask
        // for, which is a different thing to tell the user than "the screen did
        // not grow, so there is nothing older".
        function nextHistoryExpansion() {
          const currentKib = Math.ceil(outputSnapshotBytes / 1024);
          const derivedKib = Math.max(
            HISTORY_EXPANSION_MIN_KIB,
            currentKib * HISTORY_EXPANSION_GROWTH
          );
          const kib = Math.min(HISTORY_EXPANSION_MAX_KIB, derivedKib);
          if (kib > outputHistoryKib) return { kib, atCeiling: false };
          // The ceiling only hides history when the budget was the binding
          // limit. A checkpoint that came back well under the budget that asked
          // for it means the desktop, not this client, ran out of scrollback.
          const budgetWasBinding =
            outputSnapshotBytes + HISTORY_EXPANSION_BUDGET_SLACK_BYTES >= outputHistoryKib * 1024;
          return {
            kib: null,
            atCeiling: derivedKib > HISTORY_EXPANSION_MAX_KIB && budgetWasBinding,
          };
        }

        function finishHistoryExpansion() {
          if (!historyExpansion) return null;
          clearTimeout(historyExpansion.timer);
          const request = historyExpansion;
          historyExpansion = null;
          return request;
        }

        // Releases a pending request that its own attach can no longer answer
        // (superseded attach, early return, timeout) without deciding anything
        // about how much history exists. The budget rolls back with it: no
        // screen ever arrived at the raised budget, so leaving it raised would
        // make the next pull compute the same request, find it not greater, and
        // declare the pane exhausted on transport evidence.
        function cancelHistoryExpansion() {
          const request = finishHistoryExpansion();
          if (!request) return;
          outputHistoryKib = request.previousKib;
          // Only the expansion's own busy line may be cleared. A failure that
          // closed the socket has already put its message on the status bar.
          if (statusTextEl.textContent === String(HISTORY_EXPANSION_BUSY_STATUS)) {
            restoreStatusAfterHistoryExpansion();
          }
        }

        // Settles the pending expansion once its replacement screen is on the
        // surface. The comparison is on serialized snapshot bytes, not on
        // buffer rows: the replay runs at the checkpoint geometry and the fit
        // that follows reflows it, so row counts across the two attaches are
        // not comparable. A snapshot that is no bigger than the one it replaces
        // means the desktop has nothing older to give at this budget.
        function settleHistoryExpansion(terminalId, requestId, snapshotBytes) {
          // Only the attach this request started may settle it. A racing
          // reconnect attaches at the pre-expansion budget, so letting its
          // snapshot answer would mark the pane exhausted on false evidence.
          if (!historyExpansion || historyExpansion.id !== requestId) return;
          if (historyExpansion.terminalId !== terminalId) return;
          const request = finishHistoryExpansion();
          if (snapshotBytes > request.baselineSnapshotBytes) {
            restoreStatusAfterHistoryExpansion();
            return;
          }
          outputHistoryExhausted = true;
          reportHistoryExpansionLimit(t("No earlier output is available."));
        }

        // A transport interruption notice outranks anything this feature has to
        // say: it is describing the connection the user is waiting on.
        // Every "this is as far back as it goes" message goes through here so a
        // visible interruption notice — which describes the connection the user
        // is waiting on — is never replaced by a scrollback verdict.
        function reportHistoryExpansionLimit(message) {
          if (transientConnectionNoticeVisible) return;
          setStatus(message, false, true);
          if (historyExpansionLimitNoticeTimer) clearTimeout(historyExpansionLimitNoticeTimer);
          historyExpansionLimitNoticeTimer = setTimeout(() => {
            historyExpansionLimitNoticeTimer = null;
            if (statusTextEl.textContent === String(message)) {
              restoreStatusAfterHistoryExpansion();
            }
          }, HISTORY_EXPANSION_LIMIT_NOTICE_MS);
        }

        function restoreStatusAfterHistoryExpansion() {
          // A *visible* interruption notice outranks anything this feature has to
          // say, and its own recovery message replaces it. A notice that is only
          // scheduled has printed nothing yet, so the busy line must still go.
          if (transientConnectionNoticeVisible) return;
          setStatus(activeTerminalTitle() || t("Connected."));
        }

        // Scrolling above the attached screen asks the desktop for a deeper
        // screen checkpoint and replays it at the same distance from the live
        // tail, so the rows the user was reading stay put and older rows appear
        // above them (ADR-0182).
        function requestOlderTerminalHistory() {
          const term = terminal;
          if (!term || !leaseId || !activeTerminalId || historyExpansion) return;
          // A connector that predates the history budget would drop the field
          // and re-attach at the same budget for nothing.
          if (androidE2eMode && !androidOutputHistorySupported()) return;
          // While the transport is visibly down, a re-attach cannot land and its
          // busy line would bury the reconnection notice the user is reading.
          if (transientConnectionNoticeVisible) return;
          // Reset/replay and viewport restoration move the viewport on their
          // own. Only scrolls the user caused may ask for more history.
          if (terminalReplayDepth > 0 || restoringTerminalViewport) return;
          if (renderedTerminalId !== activeTerminalId) return;
          if (outputHistoryTerminalId !== activeTerminalId) resetHistoryExpansion(activeTerminalId);
          if (outputHistoryExhausted) return;
          // Alternate-buffer and mouse-reporting apps own the screen: the same
          // predicate that decides whether a gesture scrolls the scrollback at
          // all decides whether more of it may be requested.
          if (!isNormalScrollbackMode(term)) return;
          const buffer = term.buffer && term.buffer.active;
          if (!buffer) return;
          if ((buffer.viewportY ?? 0) > 0) return;
          const { kib: nextKib, atCeiling } = nextHistoryExpansion();
          if (nextKib === null) {
            outputHistoryExhausted = true;
            reportHistoryExpansionLimit(
              atCeiling
                ? t("Earlier output is beyond what Remote can load.")
                : t("No earlier output is available.")
            );
            return;
          }
          const terminalId = activeTerminalId;
          const requestId = ++nextHistoryExpansionId;
          historyExpansion = {
            id: requestId,
            terminalId,
            kib: nextKib,
            previousKib: outputHistoryKib,
            baselineSnapshotBytes: outputSnapshotBytes,
            timer: setTimeout(() => {
              if (historyExpansion && historyExpansion.id === requestId) cancelHistoryExpansion();
            }, HISTORY_EXPANSION_TIMEOUT_MS),
          };
          setBusyStatus(HISTORY_EXPANSION_BUSY_STATUS);
          openOutput(terminalId, {
            reconnect: true,
            historyKib: nextKib,
            historyRequestId: requestId,
          });
        }

        function outputReconnectDelayMs(attempt) {
          return Math.min(
            OUTPUT_RECONNECT_MAX_DELAY_MS,
            OUTPUT_RECONNECT_INITIAL_DELAY_MS * Math.pow(2, attempt)
          );
        }

        function scheduleOutputReconnect(terminalId, outputLeaseId) {
          if (androidRemoteBackground) return;
          if (!outputLeaseId || leaseId !== outputLeaseId || activeTerminalId !== terminalId) return;
          if (outputReconnectTimer) return;
          const delayMs = outputReconnectDelayMs(outputReconnectAttempt);
          outputReconnectAttempt += 1;
          scheduleTransientConnectionNotice("output");
          outputReconnectTimer = setTimeout(() => {
            outputReconnectTimer = null;
            if (leaseId !== outputLeaseId || activeTerminalId !== terminalId) return;
            openOutput(terminalId, { reconnect: true });
          }, delayMs);
        }

        async function openOutput(terminalId, options = {}) {
          const historyRequestId = Number.isSafeInteger(options.historyRequestId)
            ? options.historyRequestId
            : null;
          // Any attach that is not this request's own supersedes it: that
          // snapshot arrives at the pre-expansion budget and must not be read
          // as evidence about how much history the desktop still has.
          if (historyExpansion && historyExpansion.id !== historyRequestId) {
            cancelHistoryExpansion();
          }
          // Every path out of this function below releases the request it owns;
          // only a delivered snapshot may settle it.
          const releaseOwnHistoryExpansion = () => {
            if (historyExpansion && historyExpansion.id === historyRequestId) {
              cancelHistoryExpansion();
            }
          };
          const terminalInfo = terminalInfoById.get(terminalId);
          ensureRemoteFont(terminalInfo && terminalInfo.appearance);
          const term = ensureTerminal(terminalInfo && terminalInfo.appearance);
          // One PTY geometry per attach: wait (bounded) for the font and the
          // widget strip before the fit below measures, so a late cell width or
          // a late chrome row does not turn into a second SIGWINCH the TUI has
          // to redraw from (ADR-0133). Ahead of `stopSocket` on purpose — the
          // previous pane keeps streaming while this resolves.
          const settleLeaseId = leaseId;
          attachGeometryHolds += 1;
          stopResizeFlush();
          try {
            await awaitAttachChromeSettled(terminalInfo && terminalInfo.appearance);
          } finally {
            attachGeometryHolds -= 1;
          }
          if (leaseId !== settleLeaseId || activeTerminalId !== terminalId) {
            releaseOwnHistoryExpansion();
            return;
          }
          const reconnecting = options.reconnect === true;
          // Transport recovery restores bytes and geometry only. It must not
          // turn a dismissed mobile keyboard back into an active input surface.
          // Initial/user-directed attaches opt in; automatic reconnects do not.
          const focusInputOnOpen = !reconnecting && options.focusInput !== false;
          const preserveViewportOnOpen = reconnecting || options.preserveViewport === true;
          const outputLeaseId = leaseId;
          if (!outputLeaseId) {
            cancelHistoryExpansion();
            setStatus(t("Remote control is not active."), true);
            return;
          }
          // A history attach whose request was cancelled while it waited above
          // (a reconnect timer that fired inside the settle await) must not
          // re-raise the budget it no longer owns. The chrome settle held this
          // surface's geometry publishing for its whole duration, so hand the
          // fit back before dropping out.
          if (historyRequestId !== null && historyExpansion?.id !== historyRequestId) {
            scheduleTerminalFit(true);
            return;
          }
          // A pane switch starts over at this device's budget, and so does a
          // user-directed re-attach of the same pane — it lands at the live tail
          // anyway. Only automatic recovery keeps the history already paged in,
          // and only while the socket still opens.
          if (outputHistoryTerminalId !== terminalId) resetHistoryExpansion(terminalId);
          if (Number.isSafeInteger(options.historyKib)) {
            outputHistoryKib = options.historyKib;
          } else if (
            !reconnecting ||
            outputReconnectAttempt >= HISTORY_EXPANSION_MAX_FAILED_OPENS
          ) {
            outputHistoryKib = remoteDisplaySettings.snapshotMaxKib;
            // The device budget is a fresh start: whatever "nothing older" meant
            // at the raised budget no longer applies.
            outputHistoryExhausted = false;
          }
          const historyKib = outputHistoryKib;
          stopSocket(!reconnecting);
          if (!reconnecting) {
            stopInputFlush();
            stopResizeFlush();
          }
          const outputGeneration = terminalOutputGeneration;
          applyTerminalAppearance(terminalInfo && terminalInfo.appearance);
          composerReady = false;
          renderInputSurface();
          updateTerminalControls();
          lastResizeKey = "";

          // Establish the Remote grid as the PTY geometry before asking the
          // desktop renderer for a checkpoint. resizeTerminal waits for the
          // physical resize, so a geometry-only reflow or the resulting TUI
          // redraw is sequenced ahead of the snapshot target in both Direct
          // and Cloud paths.
          fitTerminalForAttach();
          stopResizeFlush();
          const attachCols = term.cols;
          const attachRows = term.rows;
          outputAttachGeometryGeneration = outputGeneration;
          try {
            await resizeTerminal(terminalId, outputLeaseId, attachCols, attachRows);
          } catch (err) {
            if (
              outputGeneration === terminalOutputGeneration &&
              outputLeaseId === leaseId &&
              activeTerminalId === terminalId
            ) {
              outputAttachGeometryGeneration = null;
              if (err.status === 404) {
                setBusyStatus(t("Terminal session ended. Refreshing navigation…"), true);
                loadNavigation(quickSelection?.previous ?? null, { focusInput: false }).catch((loadError) =>
                  setStatus(tr`Refresh failed: ${loadError.message}`, true)
                );
              } else {
                setStatus(tr`Resize before output attach failed: ${err.message}`, true);
                scheduleOutputReconnect(terminalId, outputLeaseId);
              }
            }
            releaseOwnHistoryExpansion();
            return;
          }
          if (
            outputGeneration !== terminalOutputGeneration ||
            outputLeaseId !== leaseId ||
            activeTerminalId !== terminalId
          ) {
            releaseOwnHistoryExpansion();
            return;
          }
          lastResizeKey = `${terminalId}:${attachCols}x${attachRows}`;
          const historyQuery = historyKib > 0 ? `&historyKib=${historyKib}` : "";
          const url = `${wsBaseUrl()}/remote/v1/terminals/${encodeURIComponent(terminalId)}/output?leaseId=${encodeURIComponent(outputLeaseId)}&token=${encodeURIComponent(token())}${historyQuery}`;
          const outputSocket = createOutputSocket(url);
          let outputTerminalMissing = false;
          // Keep the previous surface visible until the replacement snapshot
          // has actually arrived. A checkpoint bridge/reconnect delay must not
          // turn a workspace switch into an eagerly blank terminal.
          let resetOnNextPayload = true;
          let pendingOutputHeader = null;
          let outputPhase = "awaiting-snapshot";
          let expectedOutputSeq = null;
          let outputProtocolFailed = false;
          socket = outputSocket;
          outputSocket.binaryType = "arraybuffer";

          // A successful upgrade only establishes a transport. Recovery is not
          // complete until this attach's first screen has actually landed.
          const attachTitle =
            (terminalId === activeTerminalId && activeTerminalTitle()) ||
            tr`Connected to ${terminalId}`;
          const settleOutputAttach = () => {
            if (
              outputProtocolFailed ||
              outputGeneration !== terminalOutputGeneration ||
              socket !== outputSocket ||
              leaseId !== outputLeaseId ||
              activeTerminalId !== terminalId
            ) {
              return;
            }
            stopOutputAttachTimeout();
            outputReconnectAttempt = 0;
            clearTransientConnectionNotice("output", attachTitle);
            if (!reconnecting) setStatus(attachTitle);
          };
          outputAttachTimer = setTimeout(() => {
            outputAttachTimer = null;
            if (
              outputGeneration === terminalOutputGeneration &&
              socket === outputSocket &&
              outputPhase === "awaiting-snapshot"
            ) {
              outputSocket.close();
            }
          }, OUTPUT_ATTACH_TIMEOUT_MS);

          const failOutputProtocol = (message) => {
            if (outputProtocolFailed) return;
            outputProtocolFailed = true;
            outputPhase = "failed";
            composerReady = false;
            updateComposerControls();
            pendingOutputHeader = null;
            setStatus(tr`Output protocol error: ${message}`, true);
            outputSocket.close();
          };

          // `guardInput` marks replay writes (snapshot + synthetic mode) whose
          // onData replies must be swallowed rather than forwarded to the PTY.
          // Live deltas stay unguarded so real keystrokes typed during heavy
          // output are never dropped by a lingering replay window (issue #480).
          const queueTerminalWrite = (payload, guardInput = false) => {
            terminalOutputWriteChain = terminalOutputWriteChain.then(
              () =>
                new Promise((resolve) => {
                  if (
                    outputProtocolFailed ||
                    outputGeneration !== terminalOutputGeneration ||
                    socket !== outputSocket
                  ) {
                    resolve();
                    return;
                  }
                  if (guardInput) terminalReplayDepth += 1;
                  try {
                    term.write(payload, () => {
                      if (guardInput) terminalReplayDepth -= 1;
                      scheduleTerminalRefresh();
                      // A DEC 2026 frame mutates xterm's buffer before it lets
                      // the user see that state. Revalidate only at a stable
                      // frame boundary; otherwise a split Codex repaint would
                      // retire a still-rendered underline mid-frame (ADR-0220).
                      pathLinkScreenContextDirty = true;
                      if (term.modes?.synchronizedOutputMode !== true) {
                        revalidatePathLinkScopes();
                      }
                      schedulePathLinkIdleScan();
                      resolve();
                    });
                  } catch (_err) {
                    // A synchronous throw means the callback never fires; undo
                    // the guard and unblock the chain so input is not wedged.
                    if (guardInput) terminalReplayDepth -= 1;
                    resolve();
                  }
                })
            );
            return terminalOutputWriteChain;
          };

          const queueTerminalReset = () => {
            terminalOutputWriteChain = terminalOutputWriteChain.then(() => {
              if (
                !outputProtocolFailed &&
                outputGeneration === terminalOutputGeneration &&
                socket === outputSocket
              ) {
                // reset() only runs at attach/reconnect, never mid-stream, so
                // guarding it can't drop live keystrokes.
                clearPathLinkSelection();
                terminalReplayDepth += 1;
                try {
                  term.reset();
                } finally {
                  terminalReplayDepth -= 1;
                }
                scheduleTerminalRefresh();
              }
            });
            return terminalOutputWriteChain;
          };

          const queueTerminalGeometry = (geometry) => {
            terminalOutputWriteChain = terminalOutputWriteChain.then(() => {
              if (
                !outputProtocolFailed &&
                outputGeneration === terminalOutputGeneration &&
                socket === outputSocket &&
                (term.cols !== geometry.cols || term.rows !== geometry.rows)
              ) {
                term.resize(geometry.cols, geometry.rows);
              }
            });
            return terminalOutputWriteChain;
          };

          // Old hosts may still stream unsequenced bytes. Keep them viewable so
          // reconnect remains graceful, but never mark structured input ready:
          // paste and Composer stay fail-closed without authoritative state.
          const acceptLegacyOutput = (payload) => {
            const landingLegacySnapshot = resetOnNextPayload;
            const preservedViewportDistance =
              landingLegacySnapshot &&
              preserveViewportOnOpen &&
              renderedTerminalId === terminalId
                ? terminalViewportDistanceFromBottom(term)
                : 0;
            if (landingLegacySnapshot) {
              queueTerminalReset();
              resetOnNextPayload = false;
            }
            queueTerminalWrite(payload).then(() => {
              if (
                landingLegacySnapshot &&
                outputGeneration === terminalOutputGeneration &&
                socket === outputSocket &&
                leaseId === outputLeaseId &&
                activeTerminalId === terminalId
              ) {
                renderedTerminalId = terminalId;
                renderTerminalTransition();
                restoreTerminalViewport(term, preservedViewportDistance);
                updateScrollToBottomButton(term);
                if (!reconnecting && currentInputMode() === "composer") {
                  hideActiveAgentInputForComposer();
                }
                // An unsequenced host has no screen checkpoint and ignores the
                // history budget, so this surface can never page older output.
                const askedForHistory = historyExpansion?.id === historyRequestId;
                releaseOwnHistoryExpansion();
                outputHistoryExhausted = true;
                if (askedForHistory) {
                  reportHistoryExpansionLimit(t("No earlier output is available."));
                }
                settleOutputAttach();
              }
              if (outputAttachGeometryGeneration === outputGeneration) {
                outputAttachGeometryGeneration = null;
                scheduleTerminalFit(true);
              }
            });
          };

          const acceptOutputHeader = (header) => {
            if (
              !header ||
              header.type !== "terminal.output" ||
              header.version !== 1 ||
              (header.phase !== "snapshot" && header.phase !== "delta") ||
              !Number.isSafeInteger(header.seqStart) ||
              !Number.isSafeInteger(header.seqEnd) ||
              !Number.isSafeInteger(header.byteLength) ||
              header.seqStart < 0 ||
              header.seqEnd < header.seqStart ||
              header.byteLength !== header.seqEnd - header.seqStart
            ) {
              failOutputProtocol("invalid terminal.output v1 header");
              return;
            }
            if (pendingOutputHeader) {
              failOutputProtocol("header received before its binary payload");
              return;
            }

            if (header.phase === "snapshot") {
              const state = header.state;
              if (
                outputPhase !== "awaiting-snapshot" ||
                !state ||
                state.version !== 1 ||
                !Number.isSafeInteger(state.snapshotStartSeq) ||
                !Number.isSafeInteger(state.snapshotSeq) ||
                state.snapshotStartSeq !== header.seqStart ||
                state.snapshotSeq !== header.seqEnd ||
                !Number.isSafeInteger(state.protocolRevision) ||
                state.protocolRevision < 0 ||
                typeof state.modes?.bracketedPaste !== "boolean"
              ) {
                failOutputProtocol("invalid snapshot attach state");
                return;
              }
              // Extended state is mandatory for renderer checkpoints. Accept a
              // pre-extension raw V1 state only as the documented legacy path;
              // it replays at the geometry synchronously established above.
              const hasExtendedAttachState =
                state.generation !== undefined ||
                state.sourceStartSeq !== undefined ||
                state.sourceSeq !== undefined ||
                state.snapshotKind !== undefined ||
                state.geometry !== undefined;
              if (
                hasExtendedAttachState &&
                (
                  !Number.isSafeInteger(state.generation) ||
                  state.generation < 0 ||
                  !Number.isSafeInteger(state.sourceStartSeq) ||
                  !Number.isSafeInteger(state.sourceSeq) ||
                  state.sourceStartSeq < 0 ||
                  state.sourceSeq < state.sourceStartSeq ||
                  (state.snapshotKind !== "raw" && state.snapshotKind !== "screen") ||
                  !state.geometry ||
                  !Number.isSafeInteger(state.geometry.revision) ||
                  state.geometry.revision < 0 ||
                  !Number.isSafeInteger(state.geometry.cols) ||
                  state.geometry.cols <= 0 ||
                  !Number.isSafeInteger(state.geometry.rows) ||
                  state.geometry.rows <= 0
                )
              ) {
                failOutputProtocol("invalid extended snapshot attach state");
                return;
              }
              pendingOutputHeader = { ...header, trimPrefix: 0 };
              return;
            }

            if (outputPhase !== "attached" || expectedOutputSeq === null) {
              failOutputProtocol("delta received before snapshot");
              return;
            }
            if (header.state !== undefined) {
              failOutputProtocol("delta must not carry attach state");
              return;
            }
            if (header.seqStart > expectedOutputSeq) {
              failOutputProtocol("output sequence gap");
              return;
            }
            pendingOutputHeader = {
              ...header,
              trimPrefix: Math.min(header.byteLength, expectedOutputSeq - header.seqStart),
            };
          };

          const acceptOutputBinary = (payload) => {
            const header = pendingOutputHeader;
            pendingOutputHeader = null;
            if (!header || payload.byteLength !== header.byteLength) {
              failOutputProtocol("binary payload length mismatch");
              return Promise.resolve();
            }

            if (header.phase === "snapshot") {
              // The old surface intentionally remains interactive while the
              // replacement checkpoint is in flight. Capture its latest scroll
              // offset only now, immediately before reset/replay destroys it.
              const preservedViewportDistance =
                preserveViewportOnOpen && renderedTerminalId === terminalId
                  ? terminalViewportDistanceFromBottom(term)
                  : 0;
              outputPhase = "attached";
              expectedOutputSeq = header.seqEnd;
              // SerializeAddon output is geometry-sensitive: replay it only at
              // the exact grid that produced it. The pre-attach /resize should
              // already make these equal; this is the fail-safe for a racing
              // viewport or an older host.
              if (header.state.geometry) queueTerminalGeometry(header.state.geometry);
              if (resetOnNextPayload) {
                queueTerminalReset();
                resetOnNextPayload = false;
              }
              const syntheticMode = header.state.modes.bracketedPaste
                ? "\x1b[?2004h"
                : "\x1b[?2004l";
              return queueTerminalWrite(payload, true)
                .then(() => queueTerminalWrite(syntheticMode, true))
                .then(() => {
                if (
                  outputProtocolFailed ||
                  outputGeneration !== terminalOutputGeneration ||
                  socket !== outputSocket ||
                  leaseId !== outputLeaseId ||
                  activeTerminalId !== terminalId
                ) {
                  return;
                }
                renderedTerminalId = terminalId;
                renderTerminalTransition();
                // User-directed attaches land at the live tail. Same-terminal
                // transport/lease recovery restores the surface-local distance
                // from that tail instead of discarding a scrolled-up viewport.
                restoreTerminalViewport(term, preservedViewportDistance);
                updateScrollToBottomButton(term);
                if (!reconnecting && currentInputMode() === "composer") {
                  hideActiveAgentInputForComposer();
                }
                settleHistoryExpansion(terminalId, historyRequestId, header.byteLength);
                outputSnapshotBytes = header.byteLength;
                if (outputAttachGeometryGeneration === outputGeneration) {
                  outputAttachGeometryGeneration = null;
                }
                composerReady = true;
                updateComposerControls();
                scheduleTerminalFit(true);
                settleOutputAttach();
                });
            }

            const suffix = header.trimPrefix
              ? payload.subarray(header.trimPrefix)
              : payload;
            expectedOutputSeq = Math.max(expectedOutputSeq, header.seqEnd);
            return suffix.byteLength > 0
              ? queueTerminalWrite(suffix)
              : Promise.resolve();
          };

          outputSocket.onopen = () => {
            if (socket === outputSocket && leaseId === outputLeaseId && activeTerminalId === terminalId) {
              if (focusInputOnOpen) focusInputSurfaceAfterAwait();
              if (reconnecting) heartbeat().catch((err) => handleHeartbeatError(err));
            }
          };
          outputSocket.onmessage = (event) => {
            if (socket !== outputSocket || outputProtocolFailed) return;
            if (event.data instanceof ArrayBuffer) {
              const payload = new Uint8Array(event.data);
              let completion = Promise.resolve();
              if (pendingOutputHeader) {
                completion = acceptOutputBinary(payload);
              } else if (outputPhase === "attached") {
                failOutputProtocol("binary payload received without a header");
              } else {
                acceptLegacyOutput(payload);
              }
              if (typeof outputSocket.acknowledge === "function") {
                completion.finally(() => outputSocket.acknowledge());
              }
              return;
            }
            const payload = String(event.data);
            if (payload === "terminal session not found") {
              outputTerminalMissing = true;
              setBusyStatus(t("Terminal session ended. Refreshing navigation…"), true);
              outputSocket.close();
              return;
            }
            let header;
            try {
              header = JSON.parse(payload);
            } catch (_) {
              if (outputPhase === "attached") {
                failOutputProtocol("non-JSON text frame");
              } else {
                acceptLegacyOutput(payload);
              }
              return;
            }
            acceptOutputHeader(header);
            if (typeof outputSocket.acknowledge === "function") {
              outputSocket.acknowledge();
            }
          };
          outputSocket.onclose = () => {
            if (socket === outputSocket) {
              stopOutputAttachTimeout();
              socket = null;
              // A socket that dies before its snapshot cannot answer the
              // history request it was opened for.
              releaseOwnHistoryExpansion();
              if (outputAttachGeometryGeneration === outputGeneration) {
                outputAttachGeometryGeneration = null;
              }
              composerReady = false;
              updateComposerControls();
              if (outputTerminalMissing) {
                loadNavigation(quickSelection?.previous ?? null, { focusInput: false }).catch((err) =>
                  setStatus(tr`Refresh failed: ${err.message}`, true)
                );
                return;
              }
              scheduleOutputReconnect(terminalId, outputLeaseId);
            }
          };
          outputSocket.onerror = () => {
            if (socket === outputSocket) scheduleTransientConnectionNotice("output");
          };
        }

        async function claimRemoteControl(attemptRevision) {
          let claimReservationId = null;
          let reservationExpiresAt = null;
          while (attemptRevision === claimAttemptRevision) {
            try {
              // Presenting the resume capability lets the server replace this
              // tab's own zombie lease (or follow its release drain) after
              // back/reload instead of rejecting the claim with 409 until the
              // heartbeat timeout.
              return await remoteFetch("/remote/v1/session/claim", {
                method: "POST",
                body: JSON.stringify({
                  clientName: clientNameInput.value.trim() || "browser",
                  ...(resumeToken ? { resumeToken } : {}),
                  ...(claimReservationId ? { claimReservationId } : {}),
                }),
              });
            } catch (err) {
              const retryable =
                err.status === 409 &&
                err.code === "input_busy" &&
                typeof err.claimReservationId === "string" &&
                err.claimReservationId.length > 0;
              if (!retryable) throw err;
              if (claimReservationId && claimReservationId !== err.claimReservationId) {
                throw remoteError(t("Remote control claim reservation changed unexpectedly."));
              }
              claimReservationId = err.claimReservationId;
              const now = Date.now();
              const ttlMs = Number(err.reservationTtlMs);
              const retryAfterMs = Math.max(10, Number(err.retryAfterMs) || 25);
              if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
                throw remoteError(t("Remote control claim reservation expired."));
              }
              const reportedExpiry = now + ttlMs;
              reservationExpiresAt = reportedExpiry;
              if (now + retryAfterMs >= reservationExpiresAt) {
                throw remoteError(t("Remote control claim reservation expired."));
              }
              setBusyStatus(t("Waiting for input…"));
              await new Promise((resolve) => setTimeout(resolve, retryAfterMs));
            }
          }
          throw remoteError(t("Remote control claim was cancelled."));
        }

        // Reconnecting after a long background (issue #561). Leaving the page
        // releases the lease (ADR-0037 pagehide release) and a long absence expires
        // it anyway, so coming back always found a disconnected page and cost a
        // deliberate Connect tap. Arm the return trip instead: connecting once says
        // "I want this tab in control", pressing Release says the opposite.
        //
        // ADR-0027 refused to auto-claim after the server confirmed a loss, because a
        // hidden tab must not take control back from someone at the PC. That still
        // holds — every attempt here is tied to the document becoming *visible*, and
        // a definitive refusal (401/403/409: bad token, remote disabled, someone else
        // holds control, local reclaim lockout) disarms it until the user acts.
        // Arming keeps the backoff: a claim that succeeds only for its navigation
        // to fail must not reset the retry delay, or a host that stays unready is
        // reclaimed every few seconds forever. A usable connection resets it.
        function armAutoConnect() {
          try {
            sessionStorage.setItem(autoConnectKey, "1");
          } catch (_) {}
        }

        function disarmAutoConnect() {
          cancelAutoConnectRetry();
          autoConnectAttempt = 0;
          try {
            sessionStorage.removeItem(autoConnectKey);
          } catch (_) {}
        }

        function autoConnectArmed() {
          try {
            return sessionStorage.getItem(autoConnectKey) === "1";
          } catch (_) {
            return false;
          }
        }

        function cancelAutoConnectRetry() {
          if (autoConnectTimer) {
            clearTimeout(autoConnectTimer);
            autoConnectTimer = null;
          }
        }

        function autoConnectRetryDelayMs() {
          const delay = AUTO_CONNECT_RETRY_BASE_MS * 2 ** Math.min(autoConnectAttempt, 4);
          return Math.min(delay, AUTO_CONNECT_RETRY_MAX_MS);
        }

        function maybeAutoConnect() {
          cancelAutoConnectRetry();
          // Visibility is the whole safety argument: never claim from the background.
          if (document.visibilityState !== "visible") return;
          if (leaseId || claimInFlight || !autoConnectArmed() || (!androidE2eMode && !token())) return;
          autoConnectWhenFree().catch(() => {});
        }

        // Reconnecting is not a takeover. Another tab, another device, or the host
        // may legitimately hold control now, and racing them turns the other
        // session into a 409 fight the user did not ask for. Ask first, and stay out
        // of the way — except when we hold the resume capability, which can only
        // replace the lease this tab itself owned (ADR-0037).
        async function autoConnectWhenFree() {
          try {
            const status = await remoteFetch("/remote/v1/session/status");
            if (status && status.active && !resumeToken) {
              setStatus(t("Another client has control."));
              return;
            }
          } catch (err) {
            // Only a bad token or remote access being off are answers on their own.
            // Everything else — including a 409, which ownership-wise this endpoint
            // has no business emitting — is advisory: the claim is what judges
            // ownership, so a failed pre-check must not block or disarm the reclaim.
            if (err && (err.status === 401 || err.status === 403)) {
              disarmAutoConnect();
              setStatus(err.message, true);
              return;
            }
          }
          if (document.visibilityState !== "visible" || leaseId) return;
          await connect({ auto: true });
        }

        function scheduleAutoConnectRetry() {
          if (autoConnectTimer || !autoConnectArmed()) return;
          if (document.visibilityState !== "visible") return;
          const delay = autoConnectRetryDelayMs();
          autoConnectAttempt += 1;
          autoConnectTimer = setTimeout(() => {
            autoConnectTimer = null;
            maybeAutoConnect();
          }, delay);
        }

        // `focusInput` defaults to manual-connect behavior. A boot-time
        // autoConnect claim runs outside any user gesture: focusing the input
        // there leaves DOM focus WITHOUT a soft keyboard (mobile browsers only
        // raise the IME for gesture-driven focus), and the Keyboard toggle then
        // reads that stray focus as "keyboard is up" — its first tap dismisses
        // instead of raising.
        async function connect({ auto = false, focusInput = !auto } = {}) {
          if (!androidE2eMode && !token()) {
            setStatus(t("Remote token is required."), true);
            return;
          }
          // One claim at a time. The automatic reconnect and a user tapping Connect
          // aim at the same lease: two claims meant the loser saw a 409 for a lease
          // its own tab had just taken, and `claimAttemptRevision` then released the
          // winner as stale — so both failed and the page waited for a backoff retry.
          // Whoever is already trying will report the outcome (issue #561).
          if (claimInFlight) {
            if (!auto) setBusyStatus(t("Claiming remote control…"));
            return;
          }
          claimInFlight = true;
          const attemptRevision = ++claimAttemptRevision;
          connectButton.disabled = true;
          if (!androidE2eMode) localStorage.setItem(tokenKey, token());
          setBusyStatus(
            auto ? t("Reconnecting…") : t("Claiming remote control…"),
            false,
            auto,
          );
          try {
            const status = await claimRemoteControl(attemptRevision);
            if (attemptRevision !== claimAttemptRevision) {
              if (status.leaseId) await releaseLease(status.leaseId).catch(() => {});
              return;
            }
            leaseId = status.leaseId;
            if (androidE2eMode) window.LaymuxNative.setRemoteLease(leaseId);
            armAutoConnect();
            // Memory only — never in storage while the document is alive.
            resumeToken = status.resumeToken || null;
            fileViewerToken = status.fileViewerToken || null;
            setConnected(true);
            startHeartbeat(status.heartbeatTimeoutSeconds || DEFAULT_HEARTBEAT_TIMEOUT_SECONDS);
            applyRemoteAttachmentPolicy(status.attachments);
            // Star suggestions are optional enhancement data. A transient read
            // failure must not hold the controller claim or terminal attach.
            void loadComposerStars(leaseId).catch((error) =>
              console.warn(t("Failed to load Composer stars"), error)
            );
            // Widgets need the token, not the lease (ADR-0124): losing control
            // to the host later does not take the indicators away.
            startWidgetPolling();
            // `undefined`, not `null`: the parameter's default is the remembered
            // pane hint, and an explicit `null` opts out of it — a reconnect then
            // lands on the focused pane instead of the one this tab was on.
            await loadNavigation(undefined, {
              focusInput,
              preserveViewport: auto,
            });
            autoConnectAttempt = 0;
            setNavigationOpen(false);
          } catch (err) {
            if (attemptRevision !== claimAttemptRevision) return;
            const failedLease = leaseId;
            disconnect(false);
            if (failedLease) await releaseLease(failedLease).catch(() => {});
            // A definitive refusal is an answer, not a hiccup: the host reclaimed,
            // another client holds control, remote access is off, or the token is
            // wrong. Retrying cannot change any of those, and quietly hammering the
            // host would be exactly the takeover ADR-0027 refused. Requires the user.
            // The claim is where ownership is settled. A `409` while the previous
            // owner handoff drains is a "not yet", not a "no" — everything else
            // (another controller holds it, the host reclaimed, bad token, remote off)
            // cannot be changed by trying again.
            const drainInProgress = err && err.status === 409 && err.transitioning === true;
            if (isFatalRemoteControlError(err) && !drainInProgress) {
              disarmAutoConnect();
              setStatus(err.message, true);
              return;
            }
            // A successful manual claim already armed this tab's connection intent.
            // The host frontend can still be booting when initial navigation times
            // out; recover through the same visible-document retry as auto-connect.
            const transientStartupFailure = failedLease && err &&
              [502, 503, 504].includes(err.status);
            if (auto || transientStartupFailure) {
              scheduleAutoConnectRetry();
              // Transient (offline, relay still down): keep the reason visible but
              // do not paint it as a failure the user has to act on.
              setBusyStatus(tr`Reconnecting… ${err.message}`, false, true);
              return;
            }
            setStatus(err.message, true);
          } finally {
            claimInFlight = false;
          }
        }

        async function writeToTerminal(terminalId, activeLeaseId, data) {
          await remoteFetch(`/remote/v1/terminals/${encodeURIComponent(terminalId)}/write`, {
            method: "POST",
            body: JSON.stringify({ leaseId: activeLeaseId, data }),
          });
        }

        async function writeTerminalInput(terminalId, activeLeaseId, text, submit, signal) {
          await remoteFetch(`/remote/v1/terminals/${encodeURIComponent(terminalId)}/input`, {
            method: "POST",
            body: JSON.stringify({ leaseId: activeLeaseId, text, submit }),
            signal,
          });
        }

        function offerSharedFiles(offer) {
          if (!androidE2eMode || typeof window.LaymuxNative?.cancelSharedFiles !== "function" ||
              !offer || typeof offer.id !== "string" || !/^[\w-]{1,64}$/.test(offer.id) ||
              !Number.isInteger(offer.count) || offer.count < 1 || offer.count > 64) return false;
          if (lastSharedFileOfferId === offer.id) return true;
          lastSharedFileOfferId = offer.id;
          sharedFileOffer = { id: offer.id, count: offer.count };
          sharedTargetChanging = false;
          if (sharedFileSelection) sharedFileSelection.invalidated = true;
          $("sharedFilesDestinations").hidden = true;
          refreshSharedFilePrompt();
          return true;
        }

        function refreshSharedFilePrompt() {
          const visible = Boolean(sharedFileOffer && !sharedTargetChanging && leaseId &&
            activeTerminalId && composerReady && !attachmentUploadInFlight);
          const wasHidden = sharedFilesScrim.hidden;
          sharedFilesScrim.hidden = !visible;
          if (!visible) return;
          setRemoteText($("sharedFilesCount"), tr`공유받은 파일 ${sharedFileOffer.count}개`);
          setRemoteText($("sharedFilesTarget"), tr`첨부 대상: 현재 PC · ${activeTerminalTitle() || activeTerminalId}`);
          if (wasHidden) sharedFilesAttach.focus({ preventScroll: true });
        }

        function cancelSharedFileOffer() {
          const id = sharedFileOffer?.id;
          sharedFileOffer = null;
          sharedFileSelection = null;
          sharedTargetChanging = false;
          sharedFilesScrim.hidden = true;
          if (id) window.LaymuxNative?.cancelSharedFiles?.(id);
        }

        function takeSharedFileSelection() {
          const selection = sharedFileSelection;
          sharedFileSelection = null;
          if (!selection) return null;
          if (selection.invalidated) return false;
          if (attachmentChooserIsCurrent(selection.chooser)) return selection.offer.id;
          sharedFileOffer = selection.offer;
          refreshSharedFilePrompt();
          return false;
        }

        sharedFilesAttach.addEventListener("click", () => {
          if (!sharedFileOffer || attachmentButton.disabled) return;
          const chooser = beginAttachmentChooser();
          if (!chooser) return;
          sharedFileSelection = { offer: sharedFileOffer, chooser };
          sharedFileOffer = null;
          sharedFilesScrim.hidden = true;
          // Stay in the user's DOM gesture: native evaluateJavascript cannot
          // open a WebView file input without Chromium user activation.
          attachmentInput.click();
        });
        $("sharedFilesCancel").addEventListener("click", cancelSharedFileOffer);
        $("sharedFilesChange").addEventListener("click", () => {
          $("sharedFilesDestinations").hidden = !$("sharedFilesDestinations").hidden;
        });
        $("sharedFilesTerminal").addEventListener("click", () => {
          sharedTargetChanging = true;
          sharedFilesScrim.hidden = true;
          setNavigationOpen(true);
        });
        $("sharedFilesPc").addEventListener("click", () => {
          sharedTargetChanging = true;
          sharedFilesScrim.hidden = true;
          requestDesktopMode().catch((error) => {
            sharedTargetChanging = false;
            refreshSharedFilePrompt();
            setStatus(error.message, true);
          });
        });
        window.addEventListener("keydown", (event) => {
          if (sharedFilesScrim.hidden) return;
          // The modal owns keyboard input before terminal shortcuts run.
          event.stopImmediatePropagation();
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancelSharedFileOffer();
          } else if (event.key === "Tab") {
            const buttons = Array.from(sharedFilesScrim.querySelectorAll("button"))
              .filter((button) => !button.closest("[hidden]"));
            const index = buttons.indexOf(document.activeElement);
            if (index < 0 || (!event.shiftKey && index === buttons.length - 1) ||
                (event.shiftKey && index === 0)) {
              event.preventDefault();
              buttons[event.shiftKey ? buttons.length - 1 : 0]?.focus({ preventScroll: true });
            }
          }
        }, { capture: true });

        function attachmentSelectionSnapshot() {
          if (rejectQuickMoveInput()) return null;
          const terminalId = activeTerminalId;
          if (!terminalId || !leaseId) return null;
          const draft = composerDraft(terminalId);
          return {
            terminalId,
            leaseId,
            mode: currentInputMode(),
            revision: draft?.revision ?? 0,
            text: draft?.text ?? "",
            selectionStart: composerEditor.selectionStart ?? draft?.text.length ?? 0,
            selectionEnd: composerEditor.selectionEnd ?? draft?.text.length ?? 0,
          };
        }

        function clearAttachmentChooserRetryTimers() {
          for (const timer of attachmentChooserRetryTimers) window.clearTimeout(timer);
          attachmentChooserRetryTimers.clear();
        }

        function invalidateAttachmentChooser() {
          attachmentChooserRevision += 1;
          pendingAttachmentChooser = null;
          clearAttachmentChooserRetryTimers();
          attachmentInput.value = "";
        }

        function beginAttachmentChooser() {
          invalidateAttachmentChooser();
          const snapshot = attachmentSelectionSnapshot();
          if (!snapshot) return null;
          const chooser = {
            revision: attachmentChooserRevision,
            snapshot,
          };
          pendingAttachmentChooser = chooser;
          return chooser;
        }

        function attachmentChooserIsCurrent(chooser) {
          return (
            chooser &&
            pendingAttachmentChooser === chooser &&
            chooser.revision === attachmentChooserRevision &&
            chooser.snapshot.terminalId === activeTerminalId &&
            chooser.snapshot.leaseId === leaseId
          );
        }

        function formatAttachmentPath(path) {
          const normalized = String(path || "");
          if (!/\s/.test(normalized)) return normalized;
          return `"${normalized.replaceAll('"', '\\"')}"`;
        }

        function insertComposerAttachmentText(snapshot, insertion, attachments = []) {
          const draft = composerDraft(snapshot.terminalId);
          if (!draft) return;
          const snapshotStillCurrent =
            draft.revision === snapshot.revision && draft.text === snapshot.text;
          const start = snapshotStillCurrent
            ? Math.max(0, Math.min(snapshot.selectionStart, draft.text.length))
            : draft.text.length;
          const end = snapshotStillCurrent
            ? Math.max(start, Math.min(snapshot.selectionEnd, draft.text.length))
            : draft.text.length;
          const before = draft.text.slice(0, start);
          const after = draft.text.slice(end);
          const leadingSpace = before && !/\s$/.test(before) ? " " : "";
          const trailingSpace = after && !/^\s/.test(after) ? " " : "";
          const insertedLength = leadingSpace.length + insertion.length + trailingSpace.length;
          draft.attachments = [
            ...(draft.attachments || []).filter((item) => item.end <= start),
            ...attachments.map((item) => ({ ...item, start: start + leadingSpace.length + item.start, end: start + leadingSpace.length + item.end })),
            ...(draft.attachments || []).filter((item) => item.start >= end).map((item) => ({ ...item, start: item.start + insertedLength - (end - start), end: item.end + insertedLength - (end - start) })),
          ];
          draft.text = `${before}${leadingSpace}${insertion}${trailingSpace}${after}`;
          draft.revision += 1;
          if (activeTerminalId === snapshot.terminalId) {
            resetComposerSuggestions();
            renderInputSurface();
            const caret = before.length + leadingSpace.length + insertion.length;
            composerEditor.setSelectionRange(caret, caret);
          }
        }

        function blobBase64(blob) {
          return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () =>
              reject(reader.error || remoteError(t("Attachment could not be read.")));
            reader.onload = () => {
              const result = String(reader.result || "");
              const separator = result.indexOf(",");
              if (separator < 0) {
                reject(remoteError(t("Attachment encoding failed.")));
                return;
              }
              resolve(result.slice(separator + 1));
            };
            reader.readAsDataURL(blob);
          });
        }

        async function uploadRemoteAttachment(snapshot, file, signal) {
          if (file.size > remoteAttachmentMaxBytes) {
            throw new Error(remoteAttachmentTooLargeMessage(file.name));
          }
          const data = await blobBase64(file);
          return remoteFetch(
            `/remote/v1/terminals/${encodeURIComponent(snapshot.terminalId)}/attachments`,
            {
              method: "POST",
              signal,
              body: JSON.stringify({
                leaseId: snapshot.leaseId,
                fileName: file.name || "attachment.txt",
                mimeType: file.type || "application/octet-stream",
                data,
              }),
            },
          );
        }

        async function attachRemoteFiles(files, options = {}) {
          const snapshot = options.snapshot || attachmentSelectionSnapshot();
          if (
            !snapshot ||
            !composerReady ||
            attachmentUploadInFlight ||
            files.length === 0
          ) {
            return false;
          }
          const attempt = {
            token: Symbol("attachment-upload"),
            abortController: new AbortController(),
          };
          attachmentUploadAttempt = attempt;
          attachmentUploadInFlight = true;
          updateComposerControls();
          setBusyStatus(
            files.length === 1
              ? tr`Attaching ${files[0].name}…`
              : tr`Attaching ${files.length} files…`,
          );
          try {
            const paths = [];
            const attachments = [];
            let pathOffset = 0;
            for (const file of files) {
              const response = await uploadRemoteAttachment(
                snapshot,
                file,
                attempt.abortController.signal,
              );
              if (attachmentUploadAttempt?.token !== attempt.token) return false;
              const path = formatAttachmentPath(response.path);
              paths.push(path);
              attachments.push({ start: pathOffset, end: pathOffset + path.length, path, name: file.name, image: file.type.startsWith("image/") });
              pathOffset += path.length + 1;
            }
            if (
              snapshot.terminalId !== activeTerminalId ||
              snapshot.leaseId !== leaseId
            ) {
              throw remoteError(t("Terminal changed while the attachment was uploading."));
            }
            const insertion = paths.join(" ");
            if (snapshot.mode === "composer") {
              insertComposerAttachmentText(snapshot, insertion, attachments);
            } else {
              await writeTerminalInput(
                snapshot.terminalId,
                snapshot.leaseId,
                insertion,
                false,
                attempt.abortController.signal,
              );
              if (attachmentUploadAttempt?.token !== attempt.token) return false;
            }
            setStatus(
              files.length === 1
                ? tr`Attached ${files[0].name}.`
                : tr`Attached ${files.length} files.`,
            );
            return true;
          } catch (error) {
            if (
              attachmentUploadAttempt?.token !== attempt.token ||
              error?.name === "AbortError"
            ) {
              return false;
            }
            if (
              options.fallbackText &&
              snapshot.terminalId === activeTerminalId &&
              snapshot.leaseId === leaseId
            ) {
              try {
                if (snapshot.mode === "composer") {
                  insertComposerAttachmentText(snapshot, options.fallbackText);
                } else {
                  await writeTerminalInput(
                    snapshot.terminalId,
                    snapshot.leaseId,
                    options.fallbackText,
                    false,
                    attempt.abortController.signal,
                  );
                  if (attachmentUploadAttempt?.token !== attempt.token) return false;
                }
                setStatus(
                  tr`Attachment conversion failed; pasted the original text. ${error.message || error}`,
                  false,
                  true,
                );
                return false;
              } catch (fallbackError) {
                if (
                  attachmentUploadAttempt?.token !== attempt.token ||
                  fallbackError?.name === "AbortError"
                ) {
                  return false;
                }
                setStatus(tr`Paste failed: ${fallbackError.message || fallbackError}`, true);
                return false;
              }
            }
            setStatus(tr`Attachment failed: ${error.message || error}`, true);
            return false;
          } finally {
            if (attachmentUploadAttempt?.token === attempt.token) {
              attachmentUploadAttempt = null;
              attachmentUploadInFlight = false;
              attachmentInput.value = "";
              updateComposerControls();
              // Not gated on the pointer (ADR-0196 scopes the gate to attach):
              // this focus undoes a blur this flow caused itself — the editor is
              // disabled while the upload is in flight — and it lands one short
              // same-origin POST after the tap, not a multi-round-trip attach.
              focusCurrentInputSurface();
            }
          }
        }

        function cancelAttachmentUpload() {
          const attempt = attachmentUploadAttempt;
          if (!attempt) return;
          attachmentUploadAttempt = null;
          attachmentUploadInFlight = false;
          attempt.abortController.abort();
          attachmentInput.value = "";
          updateComposerControls();
        }

        function longTextAttachmentFile(text) {
          return new File([text], "pasted-text.txt", { type: "text/plain" });
        }

        function shouldConvertLongTextToAttachment(text) {
          return (
            attachmentTextByteLength(text) >
            REMOTE_LONG_TEXT_ATTACHMENT_THRESHOLD_BYTES
          );
        }

        function attachmentTextByteLength(text) {
          return attachmentTextEncoder.encode(text).byteLength;
        }

        function cancelComposerSubmissions() {
          for (const draft of composerDraftByTerminalId.values()) {
            draft.inFlight?.abortController?.abort();
            draft.inFlight = null;
          }
          updateComposerControls();
        }

        function commitComposer() {
          if (!leaseId || !activeTerminalId || !composerReady) return;
          // A pane/workspace move is still landing (ADR-0269): the draft belongs
          // to the pane being left, so sending now would hit the wrong terminal.
          if (navMovePending > 0) {
            setStatus(t("Moving to another pane — send again once it opens."));
            return;
          }
          const terminalId = activeTerminalId;
          const activeLeaseId = leaseId;
          const draft = composerDraft(terminalId);
          if (!draft || draft.inFlight) return;

          const submission = {
            token: Symbol("composer-submission"),
            terminalId,
            revision: draft.revision,
            text: draft.text,
            abortController: new AbortController(),
          };
          draft.inFlight = submission;
          updateComposerControls();

          writeTerminalInput(
            terminalId,
            activeLeaseId,
            submission.text,
            true,
            submission.abortController.signal
          )
            .then(() => {
              if (draft.inFlight !== submission) return;
              draft.inFlight = null;
              // Record the text that was actually sent for the recall popup /
              // autocomplete. Runtime Map only — never persisted (see the
              // composerHistoryByScopeKey declaration).
              pushComposerHistory(terminalId, submission.text);
              if (
                draft.revision === submission.revision &&
                draft.text === submission.text
              ) {
                draft.text = "";
                draft.attachments = [];
                draft.revision += 1;
              }
              if (activeTerminalId === terminalId) {
                resetComposerSuggestions();
                renderInputSurface();
              }
            })
            .catch((err) => {
              if (draft.inFlight !== submission) return;
              draft.inFlight = null;
              if (activeTerminalId === terminalId) renderInputSurface();
              setStatus(tr`Input failed: ${err.message || err}`, true);
            });
        }

        function handleDirectTerminalPaste(event) {
          if (currentInputMode() !== "direct") return;
          event.preventDefault();
          event.stopImmediatePropagation();
          if (rejectQuickMoveInput()) return;
          if (!leaseId || !activeTerminalId || !composerReady) {
            setStatus(t("Terminal input is not ready."), false, true);
            return;
          }
          const text = event.clipboardData?.getData("text/plain") || "";
          if (!text) return;
          const terminalId = activeTerminalId;
          const activeLeaseId = leaseId;
          if (shouldConvertLongTextToAttachment(text)) {
            if (attachmentTextByteLength(text) > remoteAttachmentMaxBytes) {
              setStatus(remoteAttachmentTooLargeMessage(t("Pasted text")), true);
              return;
            }
            if (attachmentUploadInFlight) {
              setStatus(
                t("A long paste was rejected because an attachment upload is already in progress."),
                false,
                true,
              );
              return;
            }
            void attachRemoteFiles([longTextAttachmentFile(text)], {
              snapshot: {
                terminalId,
                leaseId: activeLeaseId,
                mode: "direct",
                revision: 0,
                text: "",
                selectionStart: 0,
                selectionEnd: 0,
              },
              fallbackText: text,
            });
            return;
          }
          writeTerminalInput(terminalId, activeLeaseId, text, false).catch((err) =>
            setStatus(tr`Paste failed: ${err.message || err}`, true)
          );
        }

        function queueInputWrite(data, inputTerminalId, inputLeaseId, submit = false) {
          inputWriteChain = inputWriteChain
            .catch(() => {})
            .then(() => {
              if (inputTerminalId !== activeTerminalId || inputLeaseId !== leaseId) return;
              return submit
                ? writeTerminalInput(inputTerminalId, inputLeaseId, data, true)
                : writeToTerminal(inputTerminalId, inputLeaseId, data);
            })
            .catch((err) => setStatus(err.message, true));
        }

        function flushPendingInput() {
          if (inputFlushTimer) {
            clearTimeout(inputFlushTimer);
            inputFlushTimer = null;
          }
          const dataToSend = pendingInput;
          const inputTerminalId = pendingInputTerminalId;
          const inputLeaseId = pendingInputLeaseId;
          pendingInput = "";
          pendingInputTerminalId = null;
          pendingInputLeaseId = null;
          if (!dataToSend || !inputTerminalId || !inputLeaseId) return;
          queueInputWrite(dataToSend, inputTerminalId, inputLeaseId);
        }

        // Keys typed while a pane/workspace move lands belong to the pane the
        // user is moving to, as on the desktop; hold them until it opens.
        function holdLandingInput(data) {
          if (rejectQuickMoveInput()) return true;
          if (navMovePending === 0) return false;
          if (landingInput.length + data.length <= LANDING_INPUT_MAX) landingInput += data;
          return true;
        }

        function flushLandingInput() {
          const data = landingInput;
          landingInput = "";
          if (!data || !leaseId || !activeTerminalId) return;
          flushPendingInput();
          queueInputWrite(data, activeTerminalId, leaseId);
        }

        function enqueueInput(data) {
          if (!leaseId || !activeTerminalId) return;
          if (holdLandingInput(data)) return;
          if (
            pendingInput &&
            (pendingInputTerminalId !== activeTerminalId || pendingInputLeaseId !== leaseId)
          ) {
            flushPendingInput();
          }
          pendingInputTerminalId = activeTerminalId;
          pendingInputLeaseId = leaseId;
          pendingInput += data;
          if (!inputFlushTimer) inputFlushTimer = setTimeout(flushPendingInput, 12);
        }

        function enqueueDiscreteInput(data, repeat = 1) {
          if (
            terminalReplayDepth > 0 ||
            !leaseId ||
            !activeTerminalId ||
            !data ||
            repeat < 1
          ) {
            return;
          }
          if (holdLandingInput(data.repeat(repeat))) return;
          flushPendingInput();
          const inputTerminalId = activeTerminalId;
          const inputLeaseId = leaseId;
          for (let index = 0; index < repeat; index += 1) {
            queueInputWrite(data, inputTerminalId, inputLeaseId);
          }
        }

        // --- Special key toolbar (soft keys) ---
        // Each key sends a terminal control/escape sequence through the same
        // enqueueInput -> /remote/v1/terminals/{id}/write path the composer uses.
        // No new Remote API surface. Cursor keys (arrows/Home/End) are
        // DECCKM-aware. Built-in Ctrl combinations stay deliberately small — the
        // five that earn permanent shelf space — because anything else can be
        // registered as a user key instead of shipping as dead weight.
        const KEY_DEFS = {
          // Step-navigation keys (issue #474, ADR-0039): controller actions on
          // the lease-gated /remote/v1/navigation endpoints, not byte writes.
          // `nav: [kind, direction]` feeds enqueueNavStep; navPad is a 4-way
          // flick (up/down = pane spatial step, left/right = alert step).
          navPad: { label: "P↕N↔", navFlick: true, navBadge: true },
          navPrev: { label: "P↑", nav: ["spatial", "prev"], hint: t("Previous pane (spatial order)") },
          navNext: { label: "P↓", nav: ["spatial", "next"], hint: t("Next pane (spatial order)") },
          notifRecent: { label: "N←", nav: ["notification", "recent"], navBadge: true, hint: t("Most recent unread alert") },
          notifOldest: { label: "N→", nav: ["notification", "oldest"], navBadge: true, hint: t("Oldest unread alert") },
          q: { label: "Q", seq: "q" },
          esc: { label: "Esc", seq: "\x1b" },
          tab: { label: "Tab", seq: "\t" },
          stab: { label: "⇧Tab", seq: "\x1b[Z" },
          dpad: { label: "↕↔", flick: true },
          enter: { label: "⏎", seq: "\r", hint: "Enter" },
          bksp: { label: "⌫", seq: "\x7f", hint: "Backspace" },
          up: { label: "↑", cursor: "A" },
          down: { label: "↓", cursor: "B" },
          right: { label: "→", cursor: "C" },
          left: { label: "←", cursor: "D" },
          home: { label: "Home", cursor: "H" },
          end: { label: "End", cursor: "F" },
          ins: { label: "Ins", seq: "\x1b[2~" },
          del: { label: "Del", seq: "\x1b[3~" },
          pgup: { label: "PgUp", seq: "\x1b[5~" },
          pgdn: { label: "PgDn", seq: "\x1b[6~" },
          "c-c": { label: "^C", seq: "\x03", hint: t("Ctrl+C (interrupt)") },
          "c-j": { label: "^J", seq: "\n", hint: t("Ctrl+J (line feed)") },
          "c-u": { label: "^U", seq: "\x15", hint: t("Ctrl+U (kill line)") },
          "c-t": { label: "^T", seq: "\x14", hint: t("Ctrl+T (transpose)") },
          "c-l": { label: "^L", seq: "\x0c", hint: t("Ctrl+L (clear screen)") },
          // Pane actions run the PC pane control-bar actions, not key bytes
          // (ADR-0277, ADR-0327). The bar shows the PC icon; the label names it.
          clearPane: { label: t("Clear pane"), icon: "BrushCleaning", paneAction: "clear" },
          closePane: { label: t("Close pane"), icon: "X", paneAction: "close" },
          stackPane: { label: t("Stack"), icon: "Layers", paneAction: "stack" },
          quickTerminal: { label: t("Quick terminal"), icon: "PictureInPicture2", quickTerminal: true },
          f1: { label: "F1", seq: "\x1bOP" },
          f2: { label: "F2", seq: "\x1bOQ" },
          f3: { label: "F3", seq: "\x1bOR" },
          f4: { label: "F4", seq: "\x1bOS" },
          f5: { label: "F5", seq: "\x1b[15~" },
          f6: { label: "F6", seq: "\x1b[17~" },
          f7: { label: "F7", seq: "\x1b[18~" },
          f8: { label: "F8", seq: "\x1b[19~" },
          f9: { label: "F9", seq: "\x1b[20~" },
          f10: { label: "F10", seq: "\x1b[21~" },
          f11: { label: "F11", seq: "\x1b[23~" },
          f12: { label: "F12", seq: "\x1b[24~" },
        };
        // Stable listing order for the built-in keys.
        const KEY_ORDER = [
          "navPad", "navPrev", "navNext", "notifRecent", "notifOldest", "q",
          "esc", "tab", "stab", "dpad", "up", "down", "left", "right", "home", "end",
          "enter", "bksp", "ins", "del", "pgup", "pgdn",
          "c-c", "c-j", "c-u", "c-t", "c-l", "clearPane", "closePane", "stackPane", "quickTerminal",
          "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12",
        ];
        const KEY_ID_SET = new Set(KEY_ORDER);
        // Hidden-section grouping only. Membership no longer gates availability —
        // placement is the single activation signal, so there is nothing to
        // enable before a key can be used.
        const KEY_CATEGORIES = [
          { id: "step", name: t("Pane/Alert nav"), keys: ["navPad", "navPrev", "navNext", "notifRecent", "notifOldest"] },
          { id: "nav", name: t("Navigation"), keys: ["esc", "tab", "stab", "dpad", "up", "down", "left", "right", "home", "end"] },
          { id: "edit", name: t("Editing"), keys: ["q", "enter", "bksp", "ins", "del", "pgup", "pgdn"] },
          { id: "ctrl", name: t("Ctrl keys"), keys: ["c-c", "c-j", "c-u", "c-t", "c-l"] },
          { id: "pane", name: t("Pane actions"), keys: ["clearPane", "closePane", "stackPane", "quickTerminal"] },
          { id: "fn", name: t("Function"), keys: ["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12"] },
        ];
        // Every input action lives in one of the two visible rows, inside one of
        // three alignment segments, or nowhere at all (hidden). Segments are
        // what make a wide screen usable: order alone cannot express "these hug
        // the left edge, those hug the right".
        const INPUT_ACTION_ROWS = ["main", "expanded"];
        const INPUT_ACTION_SEGMENTS = ["left", "center", "right"];
        const INPUT_ROW_LABELS = { main: t("Main row"), expanded: t("Keys row") };
        const INPUT_SEGMENT_LABELS = { left: t("Left"), center: t("Center"), right: t("Right") };
        const FIXED_INPUT_ACTION_IDS = [
          "keyboard",
          "keys",
          "send",
          "composer",
          "attachment",
          "menu", "copyPane", "viewer", "skip",
        ];
        const HEADER_INPUT_ACTIONS = {
          menu: "navToggle", copyPane: "copyPaneId", viewer: "fileExplorerHeader",
          skip: "spatialExclusion",
        };
        const INPUT_ACTION_LABELS = {
          keyboard: t("Keyboard"),
          keys: t("Keys"),
          send: t("Send"),
          composer: t("Composer"),
          attachment: t("Attach file"),
          menu: t("Menu"), copyPane: t("Copy pane ID"), viewer: t("Viewer"), skip: t("Skip pane"),
        };
        // Icon an Add keys chip shows beside the action's name (ADR-0327).
        // The bar itself shows the action's own button content.
        const INPUT_ACTION_ICONS = {
          keyboard: "Keyboard",
          send: "Send",
          composer: "Pencil",
          attachment: "Paperclip",
          menu: "Menu", copyPane: "Copy", viewer: "FolderOpen", skip: "CircleMinus",
        };
        const softInputActionId = (keyId) => `soft:${keyId}`;
        const softKeyIdFromAction = (actionId) =>
          typeof actionId === "string" && actionId.startsWith("soft:")
            ? actionId.slice(5)
            : "";
        // User-registered keys. The `u-` namespace can never collide with a
        // built-in id (and never matches `__proto__`/`constructor`), and the
        // bounds keep a corrupt or hostile localStorage payload from growing the
        // toolbar without limit.
        const USER_KEY_ID_PATTERN = /^u-[a-z0-9]{1,24}$/;
        const USER_KEY_LABEL_MAX = 8;
        const USER_KEY_SEQ_MAX = 32;
        const USER_KEY_MAX = 24;
        const DEFAULT_USER_KEYS = remoteSettingsSchema.properties.inputBarUserKeys.default;
        const DEFAULT_KEYBAR = {
          expanded: false,
          userKeys: DEFAULT_USER_KEYS,
          zones: {
            main: {
              left: ["soft:c-c", "soft:q", "soft:esc", "soft:clearPane"],
              center: [],
              right: ["keyboard", "keys", "send"],
            },
            expanded: {
              left: ["composer", "soft:navPad", "soft:notifOldest", "soft:tab"],
              center: [],
              right: [
                "soft:c-u",
                "soft:c-l",
                "soft:c-t",
                "soft:dpad",
                "soft:pgup",
                "soft:pgdn",
                "attachment",
              ],
            },
          },
        };
        // 4-way nav flick mapping — mirrors the desktop shortcuts: vertical =
        // spatial pane step (Ctrl+Alt+Up/Down territory), horizontal = alert
        // step (Ctrl+Alt+Left/Right).
        const NAV_FLICK_TARGETS = REMOTE_NAV_TARGETS;
        const KEY_FLICK_THRESHOLD_PX = 18;
        const KEY_ORDER_HOLD_MS = 180;
        // Press-and-hold auto-repeat for cursor movement, the same shape a
        // hardware keyboard uses: one send on press, a pause long enough that a
        // deliberate tap never repeats, then a steady stream until release. The
        // interval stays well above the 12 ms input coalescing window so each
        // repeat reaches the terminal as its own write.
        const KEY_REPEAT_DELAY_MS = 400;
        const KEY_REPEAT_INTERVAL_MS = 60;
        let selectedInputActionId = "";

        function ownProperty(value, key) {
          return value &&
            typeof value === "object" &&
            Object.prototype.hasOwnProperty.call(value, key)
            ? value[key]
            : undefined;
        }

        function emptyInputZones() {
          const zones = {};
          for (const row of INPUT_ACTION_ROWS) {
            zones[row] = {};
            for (const segment of INPUT_ACTION_SEGMENTS) zones[row][segment] = [];
          }
          return zones;
        }

        function defaultInputZones(knownIds = null) {
          const zones = emptyInputZones();
          for (const row of INPUT_ACTION_ROWS) {
            for (const segment of INPUT_ACTION_SEGMENTS) {
              zones[row][segment] = DEFAULT_KEYBAR.zones[row][segment].filter(
                (actionId) => !knownIds || knownIds.has(actionId),
              );
            }
          }
          return zones;
        }

        function normalizeUserKeys(raw) {
          if (!Array.isArray(raw)) return DEFAULT_USER_KEYS.map((key) => ({ ...key }));
          const keys = [];
          const seen = new Set();
          for (const entry of raw) {
            if (keys.length >= USER_KEY_MAX) break;
            const id = ownProperty(entry, "id");
            const label = ownProperty(entry, "label");
            const seq = ownProperty(entry, "seq");
            if (typeof id !== "string" || !USER_KEY_ID_PATTERN.test(id) || seen.has(id)) continue;
            if (typeof label !== "string" || typeof seq !== "string") continue;
            const trimmed = label.trim();
            if (!trimmed || trimmed.length > USER_KEY_LABEL_MAX) continue;
            if (!seq || seq.length > USER_KEY_SEQ_MAX) continue;
            seen.add(id);
            keys.push({ id, label: trimmed, seq, submit: ownProperty(entry, "submit") === true });
          }
          return keys;
        }

        function knownActionIdSet(userKeys) {
          return new Set([
            ...FIXED_INPUT_ACTION_IDS,
            ...KEY_ORDER.map(softInputActionId),
            ...userKeys.map((key) => softInputActionId(key.id)),
          ]);
        }

        // Stored zones are `{row: {left, center, right}}`. Anything else — the
        // flat ADR-0186 arrays included — is not migrated: the layout falls back
        // to the defaults. Inside a well-formed payload, unknown or duplicated
        // ids are dropped individually so one stale entry cannot reset a whole
        // hand-arranged bar. Unplaced actions stay unplaced: hiding one is a
        // user decision, not a gap to backfill.
        function normalizeInputZones(raw, knownIds) {
          for (const row of INPUT_ACTION_ROWS) {
            const rawRow = ownProperty(raw, row);
            for (const segment of INPUT_ACTION_SEGMENTS) {
              if (!Array.isArray(ownProperty(rawRow, segment))) return defaultInputZones(knownIds);
            }
          }
          const zones = emptyInputZones();
          const seen = new Set();
          for (const row of INPUT_ACTION_ROWS) {
            for (const segment of INPUT_ACTION_SEGMENTS) {
              for (const actionId of raw[row][segment]) {
                if (typeof actionId !== "string" || !knownIds.has(actionId) || seen.has(actionId)) {
                  continue;
                }
                // Keys is the one structural toggle: it may sit in the main row
                // or hidden, never inside the row it opens.
                const targetRow = actionId === "keys" && row === "expanded" ? "main" : row;
                zones[targetRow][segment].push(actionId);
                seen.add(actionId);
              }
            }
          }
          return zones;
        }

        function normalizeInputLayoutConfig(raw) {
          const value = raw && typeof raw === "object" ? raw : {};
          const userKeys = normalizeUserKeys(ownProperty(value, "userKeys"));
          const zones = normalizeInputZones(ownProperty(value, "zones"), knownActionIdSet(userKeys));
          const floating = normalizeFloatingControls(ownProperty(value, "floating"), knownActionIdSet(userKeys));
          const keysPlaced = INPUT_ACTION_SEGMENTS.some((segment) =>
            zones.main[segment].includes("keys"),
          ) || (floating.enabled && floating.buttons.some((button) => button.enabled && button.actionId === "keys"));
          return {
            expanded: ownProperty(value, "expanded") === true && keysPlaced,
            userKeys,
            zones,
            floating,
          };
        }

        function loadKeyBarConfig() {
          try {
            return normalizeInputLayoutConfig(
              JSON.parse(localStorage.getItem(keyBarKey) || "null"),
            );
          } catch (_) {
            return normalizeInputLayoutConfig(null);
          }
        }

        let keyBarConfig = loadKeyBarConfig();
        let userKeyIndex = new Map();

        function rebuildUserKeyIndex() {
          userKeyIndex = new Map(keyBarConfig.userKeys.map((key) => [key.id, key]));
        }
        rebuildUserKeyIndex();

        // Single lookup for built-in and user-registered keys, so a user key is
        // indistinguishable from a built-in one everywhere downstream (render,
        // badge, send).
        function keyDef(id) {
          if (typeof id !== "string") return null;
          if (Object.prototype.hasOwnProperty.call(KEY_DEFS, id)) return KEY_DEFS[id];
          return userKeyIndex.get(id) || null;
        }

        function knownSoftKeyIds() {
          return [...KEY_ORDER, ...keyBarConfig.userKeys.map((key) => key.id)];
        }

        function isKnownInputAction(actionId) {
          if (FIXED_INPUT_ACTION_IDS.includes(actionId)) return true;
          const keyId = softKeyIdFromAction(actionId);
          return Boolean(keyId) && Boolean(keyDef(keyId));
        }

        function saveKeyBarConfig() {
          try {
            localStorage.setItem(keyBarKey, JSON.stringify(keyBarConfig));
          } catch (_) {}
        }

        function inputActionPlacement(actionId) {
          for (const row of INPUT_ACTION_ROWS) {
            for (const segment of INPUT_ACTION_SEGMENTS) {
              const index = keyBarConfig.zones[row][segment].indexOf(actionId);
              if (index >= 0) return { row, segment, index };
            }
          }
          return null;
        }

        function inputActionZone(actionId) {
          return inputActionPlacement(actionId)?.row || "hidden";
        }

        function placedInputActionIds(row) {
          return INPUT_ACTION_SEGMENTS.flatMap((segment) => keyBarConfig.zones[row][segment]);
        }

        // Hidden section: everything the user has not placed, in stable order.
        function unplacedInputActionIds() {
          const placed = new Set([
            ...placedInputActionIds("main"),
            ...placedInputActionIds("expanded"),
          ]);
          return [
            ...FIXED_INPUT_ACTION_IDS,
            ...knownSoftKeyIds().map(softInputActionId),
          ].filter((actionId) => !placed.has(actionId));
        }

        function commitInputLayout(rerenderSettings = true) {
          saveKeyBarConfig();
          renderInputActionRows();
          if (rerenderSettings) renderInputSettingsPreservingScroll();
          scheduleTerminalFit();
        }

        function removeInputAction(actionId) {
          for (const row of INPUT_ACTION_ROWS) {
            for (const segment of INPUT_ACTION_SEGMENTS) {
              keyBarConfig.zones[row][segment] = keyBarConfig.zones[row][segment].filter(
                (id) => id !== actionId,
              );
            }
          }
        }

        // The single placement mutator. `row === "hidden"` sends the action back
        // to the hidden section; `index < 0` appends to the segment.
        function moveInputActionTo(actionId, row, segment, index = -1, commit = true) {
          if (!isKnownInputAction(actionId)) return;
          if (
            row !== "hidden" &&
            (!INPUT_ACTION_ROWS.includes(row) || !INPUT_ACTION_SEGMENTS.includes(segment))
          ) {
            return;
          }
          const targetRow = actionId === "keys" && row === "expanded" ? "main" : row;
          removeInputAction(actionId);
          if (targetRow === "hidden") {
            if (actionId === "keys" && !hasFloatingKeysToggle()) keyBarConfig.expanded = false;
          } else {
            const list = keyBarConfig.zones[targetRow][segment];
            list.splice(index < 0 || index > list.length ? list.length : index, 0, actionId);
          }
          if (commit) commitInputLayout();
        }

        // Drop target for a drag: land next to `targetActionId`. Removing the
        // dragged chip first shifts later indices in the same segment by one.
        function moveInputActionRelative(actionId, targetActionId, afterTarget) {
          if (actionId === targetActionId) return;
          const target = inputActionPlacement(targetActionId);
          if (!target) return;
          const source = inputActionPlacement(actionId);
          let index = target.index + (afterTarget ? 1 : 0);
          if (
            source &&
            source.row === target.row &&
            source.segment === target.segment &&
            source.index < index
          ) {
            index -= 1;
          }
          moveInputActionTo(actionId, target.row, target.segment, index);
        }

        function moveInputActionBy(actionId, offset) {
          const placement = inputActionPlacement(actionId);
          if (!placement) return;
          const list = keyBarConfig.zones[placement.row][placement.segment];
          const target = placement.index + offset;
          if (target < 0 || target >= list.length) return;
          [list[placement.index], list[target]] = [list[target], list[placement.index]];
          commitInputLayout();
        }

        function moveInputActionToEdge(actionId, toStart) {
          const placement = inputActionPlacement(actionId);
          if (!placement) return;
          moveInputActionTo(actionId, placement.row, placement.segment, toStart ? 0 : -1);
        }

        function resetInputActionLayout() {
          selectedInputActionId = "";
          keyBarConfig.expanded = false;
          keyBarConfig.zones = defaultInputZones(knownActionIdSet(keyBarConfig.userKeys));
          commitInputLayout();
        }

        function createUserKeyId() {
          const base = Date.now().toString(36);
          let candidate = `u-${base}`;
          let suffix = 0;
          while (userKeyIndex.has(candidate)) {
            suffix += 1;
            candidate = `u-${base}${suffix.toString(36)}`;
          }
          return candidate;
        }

        // Returns an error message, or "" when the key was registered.
        function addUserKey(label, seq, submit = false) {
          if (keyBarConfig.userKeys.length >= USER_KEY_MAX) {
            return tr`At most ${USER_KEY_MAX} custom keys.`;
          }
          const trimmed = typeof label === "string" ? label.trim() : "";
          if (!trimmed || trimmed.length > USER_KEY_LABEL_MAX) {
            return tr`Label must be 1-${USER_KEY_LABEL_MAX} characters.`;
          }
          if (typeof seq !== "string" || !seq || seq.length > USER_KEY_SEQ_MAX) {
            return tr`Sequence must be 1-${USER_KEY_SEQ_MAX} characters.`;
          }
          const id = createUserKeyId();
          keyBarConfig.userKeys.push({ id, label: trimmed, seq, submit });
          rebuildUserKeyIndex();
          // A key nobody can reach is not registered in any useful sense, so a
          // fresh key lands exactly where a tapped hidden chip does.
          useInputAction(softInputActionId(id));
          return "";
        }

        function removeUserKey(id) {
          const actionId = softInputActionId(id);
          keyBarConfig.userKeys = keyBarConfig.userKeys.filter((key) => key.id !== id);
          rebuildUserKeyIndex();
          removeInputAction(actionId);
          keyBarConfig.floating.buttons = keyBarConfig.floating.buttons.filter((button) => button.actionId !== actionId);
          if (selectedInputActionId === actionId) selectedInputActionId = "";
          commitInputLayout();
        }

        // Ctrl+letter is that letter's C0 control byte; Alt prefixes ESC. Shift
        // only changes the bytes in the Alt case — Ctrl+Shift+X is
        // indistinguishable from Ctrl+X on the wire — so the picker offers Shift
        // only alongside Alt.
        function comboKeySequence(modifier, base, shift) {
          const letter = typeof base === "string" ? base.toLowerCase() : "";
          const ctrlByte = /^[a-z]$/.test(letter)
            ? String.fromCharCode(letter.charCodeAt(0) & 0x1f)
            : "";
          if (modifier === "ctrl") return ctrlByte;
          if (modifier === "alt") return `\x1b${shift ? letter.toUpperCase() : letter}`;
          return ctrlByte ? `\x1b${ctrlByte}` : "";
        }

        function comboKeyLabel(modifier, base, shift) {
          const prefix = modifier === "ctrl" ? "^" : modifier === "alt" ? "⌥" : "^⌥";
          const letter = typeof base === "string" ? base.toLowerCase() : "";
          const key = modifier === "alt" && !shift ? letter : letter.toUpperCase();
          return `${prefix}${key}`;
        }

        const KEY_SEQUENCE_ESCAPES = { e: "\x1b", r: "\r", n: "\n", t: "\t", "0": "\0", "\\": "\\" };

        // Accepts the escape spellings a terminal user already knows: \e, \xNN,
        // \r, \n, \t, \0, \\. An unknown escape is an error rather than a literal
        // backslash nobody meant to send.
        function parseKeySequenceInput(text) {
          let seq = "";
          for (let index = 0; index < text.length; index += 1) {
            const char = text[index];
            if (char !== "\\") {
              seq += char;
              continue;
            }
            const next = text[index + 1];
            if (next === undefined) return { error: t("Sequence ends with a lone \\.") };
            if (next === "x") {
              const hex = text.slice(index + 2, index + 4);
              if (!/^[0-9a-fA-F]{2}$/.test(hex)) return { error: t("\\x needs two hex digits.") };
              seq += String.fromCharCode(parseInt(hex, 16));
              index += 3;
              continue;
            }
            const mapped = Object.prototype.hasOwnProperty.call(KEY_SEQUENCE_ESCAPES, next)
              ? KEY_SEQUENCE_ESCAPES[next]
              : undefined;
            if (mapped === undefined) return { error: tr`Unknown escape \\${next}.` };
            seq += mapped;
            index += 1;
          }
          return { seq };
        }

        function keySequence(def) {
          if (def.cursor) {
            const appMode = Boolean(terminal && terminal.modes && terminal.modes.applicationCursorKeysMode);
            return (appMode ? "\x1bO" : "\x1b[") + def.cursor;
          }
          return def.seq || "";
        }

        // Do NOT focus the terminal — focusing raises the native soft
        // keyboard, which defeats the purpose of these no-keyboard helper keys.
        // Nav keys dispatch a step-navigation action instead of writing bytes.
        function sendKey(id, button = null) {
          const def = keyDef(id);
          if (!def) return;
          if (def.quickTerminal) {
            if (quickSelection) minimizeQuickTerminal();
            else requestQuickTerminal(button);
            return;
          }
          if (def.paneAction) {
            if (def.paneAction === "close") {
              if (navStepPending > 0) return;
              const pane = activePaneTarget();
              const selectedLeaseId = leaseId;
              if (!paneCloseKeyConfirmation.activate(button, pane, selectedLeaseId)) return;
              enqueueRemoteNavigation(() => {
                if (leaseId === selectedLeaseId && activePaneTarget()?.id === pane.id) {
                  return runRemotePaneAction("close");
                }
              }, button, { move: false });
              return;
            }
            enqueueRemoteNavigation(() => runRemotePaneAction(def.paneAction), button, { move: false });
            return;
          }
          if (def.nav) {
            enqueueNavStep(button, def.nav[0], def.nav[1]);
            return;
          }
          const seq = keySequence(def);
          if (!seq) return;
          // Text shortcuts edit the Composer draft; explicit Send Enter and
          // control sequences keep their existing terminal meaning (ADR-0338).
          if (
            currentInputMode() === "composer" && userKeyIndex.has(id) &&
            def.submit !== true && !/[\x00-\x1f\x7f-\x9f]/.test(seq)
          ) {
            if (!leaseId || !activeTerminalId || !composerReady ||
                navMovePending > 0 || composerIsComposing) return;
            composerEditor.replaceSelection(seq);
            return;
          }
          if (def.submit === true) {
            if (!leaseId || !activeTerminalId || !composerReady) return;
            // Like a Composer send, a submitting key never lands on the pane a
            // move is leaving (ADR-0269).
            if (navMovePending > 0) {
              setStatus(t("Moving to another pane — send again once it opens."));
              return;
            }
            flushPendingInput();
            queueInputWrite(seq, activeTerminalId, leaseId, true);
          } else {
            enqueueInput(seq);
          }
        }

        // A toolbar/key button must never pull focus off the active input
        // surface: blurring the composer or xterm helper textarea dismisses the
        // mobile soft keyboard (#482) and defeats these helper keys (ADR-0028).
        // WebKit/iOS only cancels the focus-moving default on `mousedown`
        // (`pointerdown` preventDefault is ignored there), so guard both. A
        // secondary button or non-primary pointer keeps native behavior, and
        // `click` still fires for pointer, keyboard, and assistive activation.
        function preventFocusSteal(event) {
          if (event.button !== 0 || event.isPrimary === false) return;
          event.preventDefault();
        }
        function keepInputSurfaceFocus(button) {
          button.addEventListener("mousedown", preventFocusSteal);
          button.addEventListener("pointerdown", preventFocusSteal);
        }

        function installSoftKey(button, id) {
          // Keep the focused input surface (and its open keyboard) while the key
          // is sent. Click remains the accessible activation path.
          keepInputSurfaceFocus(button);
          // Only cursor keys (arrows/Home/End) repeat while held: they are the
          // ones a single tap cannot finish. Everything else stays one-shot so a
          // resting thumb can never fire ^C, Enter or a user key twice.
          if (keyDef(id)?.cursor) {
            button.classList.add("key-repeat-btn");
            setRemoteAttribute(button, "title", tr`${button.title} — hold to repeat`);
            installKeyRepeat(button, () => sendKey(id, button));
            return;
          }
          button.addEventListener("click", () => sendKey(id, button));
        }

        // Hold-to-repeat for one soft key. `click` stays the one and only
        // one-shot path — pointer, keyboard and assistive activation all keep
        // sending exactly once — and the hold only adds the repeats that run
        // before the release. Pointer capture guarantees the matching pointerup
        // even when the finger slides off the key, and pointercancel (a pan on
        // the scrolling key row, an interrupted touch) stops the stream the same
        // way a release does.
        function installKeyRepeat(button, send) {
          let heldPointerId = null;
          let delayTimer = 0;
          let repeatTimer = 0;
          const stop = () => {
            window.clearTimeout(delayTimer);
            window.clearInterval(repeatTimer);
            delayTimer = 0;
            repeatTimer = 0;
            heldPointerId = null;
          };
          const repeat = () => {
            if (!button.isConnected || button.disabled || button.closest("[hidden]")) { stop(); return; }
            send();
          };
          button.addEventListener("pointerdown", (event) => {
            if (button.disabled || !event.isPrimary || event.button !== 0) return;
            stop();
            heldPointerId = event.pointerId;
            button.setPointerCapture(event.pointerId);
            delayTimer = window.setTimeout(() => {
              repeat();
              if (heldPointerId !== null) repeatTimer = window.setInterval(repeat, KEY_REPEAT_INTERVAL_MS);
            }, KEY_REPEAT_DELAY_MS);
          });
          const release = (event) => {
            if (heldPointerId === event.pointerId) stop();
          };
          button.addEventListener("pointerup", release);
          button.addEventListener("pointercancel", release);
          // A long press must not raise the platform context menu over the key.
          button.addEventListener("contextmenu", (event) => event.preventDefault());
          button.addEventListener("click", () => send());
        }

        function directionFromFlick(deltaX, deltaY) {
          if (Math.hypot(deltaX, deltaY) < KEY_FLICK_THRESHOLD_PX) return "";
          if (Math.abs(deltaX) > Math.abs(deltaY)) {
            return deltaX > 0 ? "right" : "left";
          }
          return deltaY > 0 ? "down" : "up";
        }

        function showKeyFlickHint(button, direction = "") {
          const rect = button.getBoundingClientRect();
          const radius = 48;
          const margin = 4;
          const centerX = Math.min(
            window.innerWidth - radius - margin,
            Math.max(radius + margin, rect.left + rect.width / 2)
          );
          const centerY = Math.min(
            window.innerHeight - radius - margin,
            Math.max(radius + margin, rect.top + rect.height / 2)
          );
          keyFlickHint.style.left = `${centerX}px`;
          keyFlickHint.style.top = `${centerY}px`;
          keyFlickHint.dataset.direction = direction;
          for (const arrow of keyFlickHint.querySelectorAll("[data-flick-direction]")) {
            const name = arrow.dataset.flickDirection;
            const icon = `${keyDef(button.dataset.key)?.navFlick ? "SquareChevron" : "Arrow"}${name[0].toUpperCase()}${name.slice(1)}`;
            if (arrow.firstElementChild?.dataset.remoteIconName !== icon) setRemoteIcon(arrow, icon, { size: 12 });
            arrow.classList.toggle("active", arrow.dataset.flickDirection === direction);
          }
          keyFlickHint.hidden = false;
        }

        function hideKeyFlickHint() {
          keyFlickHint.hidden = true;
          keyFlickHint.dataset.direction = "";
          for (const arrow of keyFlickHint.querySelectorAll("[data-flick-direction]")) {
            arrow.classList.remove("active");
          }
        }

        // A repeatable pad hold-repeats the direction the finger rests on. Only
        // the byte-writing arrow pad opts in; the nav pad's directions are
        // controller steps (a pane switch, an alert jump) where a stream of
        // repeats would be destructive, not faster.
        function installDirectionalFlick(button, onDirection, repeatable = false, floating = null) {
          let gesture = null;

          const stopFlickRepeat = () => {
            if (!gesture) return;
            window.clearTimeout(gesture.delayTimer);
            window.clearInterval(gesture.repeatTimer);
            gesture.delayTimer = 0;
            gesture.repeatTimer = 0;
          };

          // Resting on a direction repeats it like a held arrow key. Moving to a
          // different direction restarts the delay, so a slow flick across the
          // pad still sends exactly once on release.
          const armFlickRepeat = (direction) => {
            if (!repeatable || !gesture || gesture.direction === direction) return;
            stopFlickRepeat();
            gesture.direction = direction;
            if (!direction) return;
            gesture.delayTimer = window.setTimeout(() => {
              if (!gesture) return;
              if (!button.isConnected || button.disabled || button.closest("[hidden]")) { stopFlickRepeat(); return; }
              onDirection(direction);
              gesture.repeatTimer = window.setInterval(
                () => {
                  if (!button.isConnected || button.disabled || button.closest("[hidden]")) { stopFlickRepeat(); return; }
                  onDirection(direction);
                },
                KEY_REPEAT_INTERVAL_MS,
              );
            }, KEY_REPEAT_DELAY_MS);
          };

          // The gesture handler below cancels the pointerdown default; pair it
          // with the mousedown guard so WebKit/iOS also keeps the input surface
          // focused (#482) instead of dropping the keyboard on a flick key.
          button.addEventListener("mousedown", preventFocusSteal);

          button.addEventListener("pointerdown", (event) => {
            if (button.disabled || !event.isPrimary || event.button !== 0) return;
            event.preventDefault();
            stopFlickRepeat();
            gesture = {
              pointerId: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              direction: "",
              delayTimer: 0,
              repeatTimer: 0,
            };
            if (floating) {
              const rect = button.getBoundingClientRect();
              if (Math.hypot(event.clientX - rect.x - rect.width / 2,
                event.clientY - rect.y - rect.height / 2) <= rect.width / 4) {
                gesture.holdTimer = window.setTimeout(() => {
                  if (!gesture || !button.isConnected || button.disabled) return;
                  gesture.drag = { x: floating.x, y: floating.y,
                    left: button.parentElement.offsetLeft, top: button.parentElement.offsetTop };
                  stopFlickRepeat();
                  hideKeyFlickHint();
                  button.parentElement.classList.add("dragging");
                }, 450);
              }
            }
            button.setPointerCapture(event.pointerId);
            button.classList.add("flicking");
            showKeyFlickHint(button);
          });

          button.addEventListener("pointermove", (event) => {
            if (!gesture || event.pointerId !== gesture.pointerId) return;
            event.preventDefault();
            if (gesture.drag) {
              const element = button.parentElement;
              const layer = element.parentElement;
              floating.x = floatingNumber((gesture.drag.left + event.clientX - gesture.x) /
                Math.max(1, layer.clientWidth - element.offsetWidth), 0, 0, 1);
              floating.y = floatingNumber((gesture.drag.top + event.clientY - gesture.y) /
                Math.max(1, layer.clientHeight - element.offsetHeight), 0, 0, 1);
              positionFloatingControls();
              return;
            }
            if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) >= 8) {
              window.clearTimeout(gesture.holdTimer);
            }
            const direction = directionFromFlick(
              event.clientX - gesture.x,
              event.clientY - gesture.y
            );
            showKeyFlickHint(button, direction);
            armFlickRepeat(direction);
          });

          const finishFlick = (event, shouldSend) => {
            if (!gesture || event.pointerId !== gesture.pointerId) return;
            event.preventDefault();
            const direction = directionFromFlick(
              event.clientX - gesture.x,
              event.clientY - gesture.y
            );
            stopFlickRepeat();
            window.clearTimeout(gesture.holdTimer);
            const dragged = Boolean(gesture.drag);
            if (dragged) {
              if (shouldSend) saveKeyBarConfig();
              else { floating.x = gesture.drag.x; floating.y = gesture.drag.y; }
              button.parentElement.classList.remove("dragging");
              positionFloatingControls();
            }
            gesture = null;
            button.classList.remove("flicking");
            hideKeyFlickHint();
            if (shouldSend && !dragged && direction) onDirection(direction);
          };

          button.addEventListener("pointerup", (event) => finishFlick(event, true));
          button.addEventListener("pointercancel", (event) => finishFlick(event, false));
          button.addEventListener("lostpointercapture", (event) => finishFlick(event, false));
          button.addEventListener("contextmenu", (event) => event.preventDefault());
          // The pointer handlers own the whole flick, so the browser must not
          // run a gesture of its own. The key row is a scroll container, which
          // restarts the effective touch-action, so `touch-action: none` on the
          // pad does not hold: a fast flick leaves an invisible browser fling
          // and the next soft-key tap only stops it, with no click (#1204, the
          // same leak #1168 closed on the terminal viewport). Pointer
          // preventDefault cannot cancel browser gestures; touchmove can.
          button.addEventListener(
            "touchmove",
            (event) => {
              if (event.cancelable) event.preventDefault();
            },
            { passive: false }
          );
        }

        function updateKeyBarControls() {
          const canControl = Boolean(leaseId && activeTerminalId);
          quickTerminalMinimize.disabled = !leaseId || navStepPending > 0;
          const connected = Boolean(leaseId);
          const unread = unreadNotificationCount();
          if (!keyRowEl) return;
          for (const btn of document.querySelectorAll(
            "#mainActionRow button.key-btn, #keyRow button.key-btn, #floatingControls button.key-btn",
          )) {
            const def = keyDef(btn.dataset.key) || {};
            if (def.nav || def.navFlick) {
              // Nav step keys need only a lease (they can navigate away from a
              // terminal-less workspace); alert keys idle at zero unread.
              const isAlertKey = def.nav && def.nav[0] === "notification";
              btn.disabled = !connected || (isAlertKey && unread <= 0);
            } else if (def.quickTerminal) {
              btn.disabled = !quickTerminalAvailable() || navStepPending > 0;
              btn.setAttribute("aria-pressed", String(Boolean(quickSelection)));
            } else if (def.paneAction) {
              // The PC hides Delete pane / Stack where they cannot apply.
              btn.disabled = !canControl || !canRunRemotePaneAction(def.paneAction) ||
                (def.paneAction === "close" && navStepPending > 0);
            } else {
              btn.disabled = !canControl;
            }
          }
          paneCloseKeyConfirmation.update(activePaneTarget(), leaseId);
          updateNavKeyBadge(unread);
        }

        // Unread badge rides on the FIRST rendered badge-capable nav key
        // (flick pad or an alert key) so the count shows once, not per key.
        function updateNavKeyBadge(unread) {
          let assigned = false;
          for (const btn of document.querySelectorAll(
            "#mainActionRow button.key-btn, #keyRow button.key-btn, #floatingControls button.key-btn",
          )) {
            const def = keyDef(btn.dataset.key) || {};
            let badge = btn.querySelector(".key-nav-badge");
            if (!def.navBadge) continue;
            const show = !assigned && unread > 0;
            if (show && !badge) {
              badge = document.createElement("span");
              badge.className = "workspace-count-badge key-nav-badge";
              btn.append(badge);
            }
            if (badge) {
              badge.hidden = !show;
              if (show) fillCountBadge(badge, unread);
            }
            if (show) assigned = true;
          }
        }

        function inputActionLabel(actionId) {
          const keyId = softKeyIdFromAction(actionId);
          if (!keyId) return INPUT_ACTION_LABELS[actionId] || actionId;
          return keyDef(keyId)?.label || keyId;
        }

        // Accessible name for a chip/button whose visible label is a bare glyph.
        function inputActionHint(actionId) {
          const keyId = softKeyIdFromAction(actionId);
          if (!keyId) return INPUT_ACTION_LABELS[actionId] || actionId;
          const def = keyDef(keyId);
          return def?.hint || def?.label || keyId;
        }

        function inputActionIcon(actionId) {
          const keyId = softKeyIdFromAction(actionId);
          if (!keyId) return INPUT_ACTION_ICONS[actionId] || "";
          return keyDef(keyId)?.icon || "";
        }

        function fixedInputActionElement(actionId) {
          if (ownProperty(HEADER_INPUT_ACTIONS, actionId)) return $(HEADER_INPUT_ACTIONS[actionId]);
          return {
            keyboard: focusTerminalButton,
            keys: keyBarToggleButton,
            send: composerSendButton,
            composer: inputModeToggleButton,
            attachment: attachmentButton,
          }[actionId];
        }

        function createSoftKeyButton(id, tapOnly = false, floating = null) {
          const def = keyDef(id);
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "key-btn";
          btn.dataset.key = id;
          btn.dataset.inputAction = softInputActionId(id);
          setRemoteText(btn, def.label);
          if (def.icon) {
            setRemoteIcon(btn, def.icon);
            setRemoteAttribute(btn, "aria-label", def.hint || def.label);
          }
          if (def.navFlick) setRemoteIcon(btn, "GamepadDirectional");
          if (def.flick) setRemoteIcon(btn, "Move");
          setRemoteAttribute(btn, "title", def.hint || def.label);
          if (def.flick) {
            btn.classList.add("key-flick-btn");
            setRemoteAttribute(btn, "aria-label", t("Flick for arrow key: up, right, down, or left"));
            setRemoteAttribute(btn, "title", t("Flick up, right, down, or left — hold to repeat"));
            installDirectionalFlick(btn, (direction) => sendKey(direction), true, floating);
          } else if (def.navFlick) {
            btn.classList.add("key-flick-btn");
            setRemoteAttribute(btn, "aria-label", t("Flick to navigate: up/down previous/next pane, left/right recent/oldest alert"));
            setRemoteAttribute(btn, "title", t("Flick: ↑ prev pane · ↓ next pane · ← recent alert · → oldest alert"));
            installDirectionalFlick(btn, (direction) => {
              const target = NAV_FLICK_TARGETS[direction];
              if (target) enqueueNavStep(btn, target[0], target[1]);
            }, false, floating);
          } else if (tapOnly) {
            keepInputSurfaceFocus(btn);
            btn.addEventListener("click", () => sendKey(id, btn));
          } else {
            installSoftKey(btn, id);
          }
          return btn;
        }

        function floatingNumber(value, fallback, min, max) {
          return typeof value === "number" && Number.isFinite(value)
            ? Math.min(max, Math.max(min, value)) : fallback;
        }

        function normalizeFloatingControls(raw, knownIds) {
          const geometry = (value, x, y, enabled = false) => ({
            enabled: typeof value?.enabled === "boolean" ? value.enabled : enabled,
            size: floatingNumber(value?.size, 64, 44, 128),
            opacity: floatingNumber(value?.opacity, 0.5, 0, 1),
            x: floatingNumber(value?.x, x, 0, 1),
            y: floatingNumber(value?.y, y, 0, 1),
          });
          const pads = {
            dpad: geometry(raw?.pads?.dpad, 0.9108609136460442, 0.5274580464716007, true),
            navPad: geometry(raw?.pads?.navPad, 0.10478285610595374, 0.5206913907023182, true),
          };
          const seen = new Set();
          const buttons = [];
          for (const item of Array.isArray(raw?.buttons) ? raw.buttons : []) {
            if (!item || typeof item.id !== "string" || !/^f-[a-z0-9-]{1,50}$/.test(item.id) || seen.has(item.id)) continue;
            if (!knownIds.has(item.actionId) || ["soft:dpad", "soft:navPad"].includes(item.actionId)) continue;
            seen.add(item.id);
            buttons.push({ id: item.id, actionId: item.actionId, ...geometry(item, 0.85, 0.65, true) });
          }
          return { enabled: raw?.enabled !== false, pads, buttons };
        }

        function hasFloatingKeysToggle() {
          return keyBarConfig.floating.enabled && keyBarConfig.floating.buttons.some((item) => item.enabled && item.actionId === "keys");
        }

        // Header actions keep their original node and listeners. All copies,
        // including floating fixed actions, observe the same availability.
        const actionProxyMarkup = new WeakMap();
        function syncActionProxies() {
          for (const button of document.querySelectorAll("[data-action-proxy]")) {
            const actionId = button.dataset.actionProxy;
            const source = fixedInputActionElement(actionId);
            if (actionProxyMarkup.get(button) !== source.innerHTML) {
              button.replaceChildren(...[...source.childNodes].map((child) => child.cloneNode(true)));
              for (const child of button.querySelectorAll("[id]")) child.removeAttribute("id");
              actionProxyMarkup.set(button, source.innerHTML);
              if (actionId === "keyboard" && button.closest("#floatingControls")) setRemoteIcon(button, "Keyboard");
            }
            button.disabled = source.disabled ||
              (Boolean(ownProperty(HEADER_INPUT_ACTIONS, actionId)) && source.hidden) ||
              (actionId === "send" && currentInputMode() !== "composer");
            setRemoteAttribute(button, "title", remoteAttributeMessage(source, "title") || inputActionHint(actionId));
            setRemoteAttribute(button, "aria-label", remoteAttributeMessage(source, "aria-label") || inputActionHint(actionId));
            for (const attr of ["aria-pressed", "aria-expanded", "aria-controls"]) {
              const value = source.getAttribute(attr);
              if (value === null) button.removeAttribute(attr);
              else setRemoteAttribute(button, attr, value);
            }
            button.classList.toggle("active", source.classList.contains("active"));
          }
        }

        function createActionProxy(actionId) {
          const source = fixedInputActionElement(actionId);
          const button = document.createElement("button");
          button.type = "button";
          button.className = "action-proxy";
          button.dataset.actionProxy = actionId;
          button.dataset.inputAction = actionId;
          keepInputSurfaceFocus(button);
          button.addEventListener("click", () => {
            syncActionProxies();
            if (!button.disabled) source.click();
          });
          return button;
        }

        function floatingEntries() {
          return [
            ...Object.entries(keyBarConfig.floating.pads).map(([id, item]) => ({ id, item, actionId: `soft:${id}`, pad: true })),
            ...keyBarConfig.floating.buttons.map((item) => ({ id: item.id, item, actionId: item.actionId, pad: false })),
          ];
        }

        function positionFloatingControls() {
          const layer = $("floatingControls");
          if (!layer) return;
          const viewport = window.visualViewport;
          const width = viewport?.width || window.innerWidth;
          const height = viewport?.height || window.innerHeight;
          const viewportLeft = viewport?.offsetLeft || 0;
          // A pinned workspace menu owns the grid column left of the terminal
          // shell and paints above this layer, so the horizontal range starts
          // at the shell instead of the viewport edge.
          const left = Math.max(viewportLeft, terminalShell?.getBoundingClientRect().left || 0);
          layer.style.left = `${left + 8}px`;
          layer.style.top = `${(viewport?.offsetTop || 0) + 40}px`;
          layer.style.width = `${Math.max(0, viewportLeft + width - left - 16)}px`;
          layer.style.height = `${Math.max(0, height - 48)}px`;
          for (const { id, item } of floatingEntries()) {
            const element = layer.querySelector(`[data-floating-id="${id}"]`);
            if (!element) continue;
            const size = Math.max(0, Math.min(item.size, layer.clientWidth, layer.clientHeight));
            element.style.width = `${size}px`;
            element.style.setProperty("--floating-size", `${size}px`);
            element.style.setProperty("--floating-opacity", item.opacity);
            element.style.left = `${item.x * Math.max(0, layer.clientWidth - size)}px`;
            element.style.top = `${item.y * Math.max(0, layer.clientHeight - size)}px`;
          }
        }

        function installFloatingDrag(element, handle, item) {
          let gesture = null;
          let suppressClick = false;
          keepInputSurfaceFocus(handle);
          handle.addEventListener("pointerdown", (event) => {
            if (event.isPrimary === false || event.button !== 0) return;
            suppressClick = false;
            gesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
              left: element.offsetLeft, top: element.offsetTop, savedX: item.x, savedY: item.y, moved: false };
            event.target.setPointerCapture(event.pointerId);
          });
          handle.addEventListener("pointermove", (event) => {
            if (!gesture || event.pointerId !== gesture.pointerId) return;
            const dx = event.clientX - gesture.x;
            const dy = event.clientY - gesture.y;
            if (!gesture.moved && Math.hypot(dx, dy) < 8) return;
            gesture.moved = true;
            suppressClick = true;
            const layer = element.parentElement;
            item.x = floatingNumber((gesture.left + dx) / Math.max(1, layer.clientWidth - element.offsetWidth), 0, 0, 1);
            item.y = floatingNumber((gesture.top + dy) / Math.max(1, layer.clientHeight - element.offsetHeight), 0, 0, 1);
            element.classList.add("dragging");
            positionFloatingControls();
          });
          const finish = (event, cancelled) => {
            if (!gesture || event.pointerId !== gesture.pointerId) return;
            const touchTap = !cancelled && !gesture.moved && event.pointerType === "touch" && handle === element;
            if (cancelled) {
              item.x = gesture.savedX;
              item.y = gesture.savedY;
              suppressClick = true;
            } else if (gesture.moved) saveKeyBarConfig();
            gesture = null;
            element.classList.remove("dragging");
            positionFloatingControls();
            // Captured touch drags can suppress the browser's next synthesized
            // click. Commit a stationary touch on release, then consume any
            // native click; keyboard/assistive clicks still run normally.
            if (touchTap) {
              suppressClick = true;
              element.querySelector("button")?.click();
            }
          };
          handle.addEventListener("pointerup", (event) => finish(event, false));
          handle.addEventListener("pointercancel", (event) => finish(event, true));
          handle.addEventListener("lostpointercapture", (event) => finish(event, true));
          handle.addEventListener("click", (event) => {
            if (!suppressClick || event.detail === 0) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            suppressClick = false;
          }, true);
          handle.addEventListener("contextmenu", (event) => event.preventDefault());
        }

        function renderFloatingControls() {
          let layer = $("floatingControls");
          if (!layer) {
            layer = document.createElement("div");
            layer.id = "floatingControls";
            layer.setAttribute("role", "group");
            setRemoteAttribute(layer, "aria-label", t("Floating controls"));
            document.querySelector(".app").append(layer);
          }
          layer.replaceChildren();
          const visibility = keyboardControlVisibility();
          for (const { id, item, actionId, pad } of floatingEntries()) {
            if (!keyBarConfig.floating.enabled || !item.enabled || !visibility.floating) continue;
            const element = document.createElement("div");
            element.className = "floating-control";
            element.dataset.floatingId = id;
            const keyId = softKeyIdFromAction(actionId);
            const button = keyId ? createSoftKeyButton(keyId, !pad, pad ? item : null) : createActionProxy(actionId);
            if (pad) setRemoteAttribute(button, "title", tr`${remoteAttributeMessage(button, "title")}${t("; hold center to move")}`);
            else installFloatingDrag(element, element, item);
            element.append(button);
            layer.append(element);
          }
          positionFloatingControls();
          syncActionProxies();
        }

        function renderFloatingSettings() {
          const editor = $("floatingSettingsEditor");
          editor.replaceChildren();
          const update = () => {
            saveKeyBarConfig();
            renderFloatingControls();
            const keyBarWasHidden = keyBar.hidden;
            syncInputActionVisibility();
            if (keyBar.hidden !== keyBarWasHidden) scheduleTerminalFit();
            updateKeyBarControls();
          };
          const visibilityLabel = document.createElement("label");
          visibilityLabel.className = "nav-toggle-row";
          const visibility = document.createElement("input");
          visibility.type = "checkbox";
          visibility.checked = keyBarConfig.floating.enabled;
          visibility.addEventListener("change", () => {
            keyBarConfig.floating.enabled = visibility.checked;
            update();
          });
          const visibilityName = document.createElement("span");
          visibilityName.className = "nav-toggle-name";
          setRemoteText(visibilityName, t("Show floating controls"));
          visibilityLabel.append(visibility, visibilityName);
          editor.append(visibilityLabel);
          for (const { item, id, actionId, pad } of floatingEntries()) {
            const name = pad ? (id === "dpad" ? t("Arrow pad") : t("Pane / alert pad")) : inputActionLabel(actionId);
            const group = document.createElement("fieldset");
            group.className = "floating-setting";
            const legend = document.createElement("legend");
            setRemoteText(legend, name);
            group.append(legend);
            for (const [field, label, min, max] of [
              ["enabled", "enabled", 0, 1], ["size", "size", 44, 128], ["opacity", "opacity", 0, 100],
            ]) {
              const wrapper = document.createElement("label");
              const fieldLabel = label === "size" ? t("Size (px)") : label === "opacity" ? t("Opacity (%)") : t("Enabled");
              const caption = document.createElement("span");
              setRemoteText(caption, fieldLabel);
              const input = document.createElement("input");
              input.type = field === "enabled" ? "checkbox" : "number";
              setRemoteAttribute(input, "aria-label", tr`${name} ${fieldLabel}`);
              const factor = field === "opacity" ? 100 : 1;
              if (field === "enabled") input.checked = item.enabled;
              else {
                input.min = String(min);
                input.max = String(max);
                input.step = "1";
                input.value = String(Math.round(item[field] * factor));
              }
              input.addEventListener("change", () => {
                if (field === "enabled") item.enabled = input.checked;
                else {
                  item[field] = floatingNumber(input.valueAsNumber / factor, item[field], min / factor, max / factor);
                  input.value = String(Math.round(item[field] * factor));
                }
                update();
              });
              wrapper.append(caption, input);
              group.append(wrapper);
            }
            if (!pad) {
              const remove = document.createElement("button");
              remove.type = "button";
              setRemoteText(remove, t("Remove"));
              setRemoteAttribute(remove, "aria-label", t("Remove floating button"));
              remove.addEventListener("click", () => {
                keyBarConfig.floating.buttons = keyBarConfig.floating.buttons.filter((entry) => entry.id !== id);
                update();
                renderFloatingSettings();
              });
              group.append(remove);
            }
            editor.append(group);
          }
          const picker = document.createElement("select");
          setRemoteAttribute(picker, "aria-label", t("Floating button action"));
          for (const actionId of knownActionIdSet(keyBarConfig.userKeys)) {
            if (["soft:dpad", "soft:navPad"].includes(actionId)) continue;
            const option = new Option("", actionId);
            setRemoteText(option, inputActionHint(actionId));
            picker.add(option);
          }
          const add = document.createElement("button");
          add.type = "button";
          setRemoteText(add, t("Add floating button"));
          add.addEventListener("click", () => {
            const actionId = picker.value;
            let id = `f-${Date.now().toString(36)}`;
            while (keyBarConfig.floating.buttons.some((item) => item.id === id)) id += "x";
            keyBarConfig.floating.buttons.push({ id, actionId,
              enabled: true, size: 64, opacity: 0.5, x: 0.85, y: Math.max(0.1, 0.8 - (keyBarConfig.floating.buttons.length % 6) * 0.12) });
            update();
            renderFloatingSettings();
            $("floatingSettingsEditor").querySelector("select").value = actionId;
          });
          editor.append(picker, add);
        }

        function rowContainer(row) {
          return row === "main" ? mainActionRow : keyRowEl;
        }

        function rowSegmentContainer(row, segment) {
          return rowContainer(row).querySelector(`:scope > [data-segment="${segment}"]`);
        }

        function syncExpandedRowEmptyState() {
          const composerMode = currentInputMode() === "composer";
          const hasVisibleAction = placedInputActionIds("expanded").some(
            (actionId) => actionId !== "send" || composerMode,
          );
          const current = keyRowEl.querySelector(":scope > .key-row-empty");
          if (hasVisibleAction) {
            current?.remove();
            return;
          }
          if (current) return;
          const empty = document.createElement("div");
          empty.className = "key-row-empty";
          setRemoteText(empty, t("No actions in the Keys row. Open Remote Settings to restore them."));
          keyRowEl.append(empty);
        }

        function syncInputActionVisibility() {
          if (!keyBarConfig) return;
          const composerMode = currentInputMode() === "composer";
          for (const actionId of FIXED_INPUT_ACTION_IDS) {
            if (ownProperty(HEADER_INPUT_ACTIONS, actionId)) continue;
            const element = fixedInputActionElement(actionId);
            const placed = inputActionZone(actionId) !== "hidden";
            element.hidden = !placed || (actionId === "send" && !composerMode);
          }
          const keysVisible = inputActionZone("keys") === "main" || hasFloatingKeysToggle();
          if (!keysVisible && keyBarConfig.expanded) {
            keyBarConfig.expanded = false;
            saveKeyBarConfig();
          }
          keyBar.hidden = !keysVisible || !keyBarConfig.expanded;
          keyBarToggleButton.classList.toggle("active", !keyBar.hidden);
          keyBarToggleButton.setAttribute("aria-pressed", keyBar.hidden ? "false" : "true");
          syncExpandedRowEmptyState();
        }

        // Both rows render the same way: each segment container is filled in
        // placement order. A fixed action that is no longer placed keeps its DOM
        // node (and its listeners) wherever it last sat and is hidden by
        // syncInputActionVisibility.
        function renderInputActionRows() {
          hideKeyFlickHint();
          for (const item of document.querySelectorAll(
            "#mainActionRow .key-btn, #keyRow .key-btn, #keyRow .key-row-empty, #mainActionRow [data-action-proxy], #keyRow [data-action-proxy]",
          )) {
            item.remove();
          }
          for (const row of INPUT_ACTION_ROWS) {
            for (const segment of INPUT_ACTION_SEGMENTS) {
              const container = rowSegmentContainer(row, segment);
              if (!container) continue;
              for (const actionId of keyBarConfig.zones[row][segment]) {
                const keyId = softKeyIdFromAction(actionId);
                const element = keyId
                  ? createSoftKeyButton(keyId)
                  : ownProperty(HEADER_INPUT_ACTIONS, actionId)
                    ? createActionProxy(actionId)
                    : fixedInputActionElement(actionId);
                element.dataset.inputAction = actionId;
                container.append(element);
              }
            }
          }
          renderFloatingControls();
          syncInputActionVisibility();
          updateKeyBarControls();
        }

        function renderKeyRow() {
          renderInputActionRows();
        }

        function clearChipDropMarkers() {
          for (const chip of keyPopoverBody.querySelectorAll(".layout-chip")) {
            chip.classList.remove("drop-before", "drop-after");
          }
          for (const slot of keyPopoverBody.querySelectorAll(".drop-active")) {
            slot.classList.remove("drop-active");
          }
        }

        function inputSettingsScrollSurface() {
          return keyPopoverBody.closest(".drawer-view") || keyPopoverBody;
        }

        function renderInputSettingsPreservingScroll() {
          const scrollSurface = inputSettingsScrollSurface();
          const scrollTop = scrollSurface.scrollTop;
          renderKeyPopover();
          scrollSurface.scrollTop = scrollTop;
        }

        // Keys opens the expanded row, so it can never live inside it.
        function canPlaceInputAction(actionId, row) {
          return actionId !== "keys" || row === "main";
        }

        // Tapping a hidden chip means "use this". It lands at the end of the Keys
        // row and stays selected, so the position controls are already open next
        // to it — deciding to use a key and deciding where it goes are one
        // gesture apart, not two screens apart.
        function useInputAction(actionId) {
          const row = canPlaceInputAction(actionId, "expanded") ? "expanded" : "main";
          selectedInputActionId = actionId;
          moveInputActionTo(actionId, row, row === "expanded" ? "left" : "right");
          keyPopoverBody.querySelector(".key-order-actions")?.scrollIntoView({ block: "nearest" });
        }

        // Long-press drag (Pointer Events, never HTML native DnD — ADR-0040)
        // moves a chip anywhere: within a segment, across segments, across rows,
        // or into the hidden section. Tap remains the accessible path.
        function installChipDrag(chip, actionId) {
          let gesture = null;
          let suppressClick = false;

          const releaseCapture = (pointerId) => {
            if (chip.hasPointerCapture(pointerId)) chip.releasePointerCapture(pointerId);
          };

          const dropTargetAt = (clientX, clientY) => {
            const element = document.elementFromPoint(clientX, clientY);
            if (!element) return null;
            const targetChip = element.closest(".layout-chip");
            if (targetChip) {
              const targetId = targetChip.dataset.layoutAction || "";
              if (targetId === actionId) return null;
              const placement = inputActionPlacement(targetId);
              if (!placement) return { kind: "hidden" };
              if (!canPlaceInputAction(actionId, placement.row)) return null;
              const rect = targetChip.getBoundingClientRect();
              return {
                kind: "chip",
                element: targetChip,
                targetId,
                after: clientX >= rect.left + rect.width / 2,
              };
            }
            const slot = element.closest("[data-drop-segment]");
            if (slot) {
              const row = slot.dataset.dropRow;
              if (!canPlaceInputAction(actionId, row)) return null;
              return { kind: "segment", element: slot, row, segment: slot.dataset.dropSegment };
            }
            const hiddenSection = element.closest("[data-drop-hidden]");
            if (hiddenSection) return { kind: "hidden", element: hiddenSection };
            return null;
          };

          chip.addEventListener("pointerdown", (event) => {
            if (event.button !== 0 || event.isPrimary === false) return;
            event.stopPropagation();
            // A swipe that became a browser pan ends in pointercancel with no
            // click to consume the previous suppression.
            suppressClick = false;
            gesture = {
              pointerId: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              active: false,
              drop: null,
              timer: 0,
            };
            chip.setPointerCapture(event.pointerId);
            gesture.timer = window.setTimeout(() => {
              if (!gesture || gesture.pointerId !== event.pointerId) return;
              gesture.active = true;
              suppressClick = true;
              chip.classList.add("dragging");
            }, KEY_ORDER_HOLD_MS);
          });

          chip.addEventListener("pointermove", (event) => {
            if (!gesture || event.pointerId !== gesture.pointerId) return;
            if (!gesture.active) {
              if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 8) {
                window.clearTimeout(gesture.timer);
                suppressClick = true;
                const pointerId = gesture.pointerId;
                gesture = null;
                releaseCapture(pointerId);
              }
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            clearChipDropMarkers();
            const drop = dropTargetAt(event.clientX, event.clientY);
            gesture.drop = drop;
            if (drop?.kind === "chip") {
              drop.element.classList.add(drop.after ? "drop-after" : "drop-before");
            } else if (drop?.element) {
              drop.element.classList.add("drop-active");
            }
            const scrollSurface = inputSettingsScrollSurface();
            const surfaceRect = scrollSurface.getBoundingClientRect();
            if (event.clientY < surfaceRect.top + 28) scrollSurface.scrollTop -= 10;
            if (event.clientY > surfaceRect.bottom - 28) scrollSurface.scrollTop += 10;
          });

          const finishDrag = (event, shouldCommit) => {
            if (!gesture || event.pointerId !== gesture.pointerId) return;
            window.clearTimeout(gesture.timer);
            const completed = gesture;
            gesture = null;
            chip.classList.remove("dragging");
            clearChipDropMarkers();
            releaseCapture(completed.pointerId);
            if (!completed.active) return;
            event.preventDefault();
            event.stopPropagation();
            suppressClick = true;
            if (!shouldCommit || !completed.drop) return;
            const drop = completed.drop;
            if (drop.kind === "chip") {
              moveInputActionRelative(actionId, drop.targetId, drop.after);
            } else if (drop.kind === "segment") {
              moveInputActionTo(actionId, drop.row, drop.segment);
            } else {
              moveInputActionTo(actionId, "hidden");
            }
          };

          // The chip lets the browser pan so a swipe that starts on it scrolls
          // Settings. Once the long press has armed a drag, the
          // first move must not start that pan: it would cancel the pointer
          // mid-drag. Pointer preventDefault cannot stop a browser pan.
          chip.addEventListener(
            "touchmove",
            (event) => {
              if (gesture?.active && event.cancelable) event.preventDefault();
            },
            { passive: false }
          );
          chip.addEventListener("pointerup", (event) => finishDrag(event, true));
          chip.addEventListener("pointercancel", (event) => finishDrag(event, false));
          chip.addEventListener("click", (event) => {
            event.stopPropagation();
            if (suppressClick) {
              suppressClick = false;
              event.preventDefault();
              return;
            }
            if (!inputActionPlacement(actionId)) {
              useInputAction(actionId);
              return;
            }
            selectedInputActionId = selectedInputActionId === actionId ? "" : actionId;
            renderInputSettingsPreservingScroll();
          });
          chip.addEventListener("contextmenu", (event) => event.preventDefault());
        }

        function createLayoutChip(actionId) {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "key-chip layout-chip";
          chip.dataset.layoutAction = actionId;
          // An action with an icon reads as icon + muted name: the icon is what
          // the bar will show, the name says what it does (ADR-0327).
          const icon = inputActionIcon(actionId);
          if (icon) {
            const glyph = document.createElement("span");
            glyph.className = "layout-chip-icon";
            setRemoteIcon(glyph, icon, { size: 13 });
            const name = document.createElement("span");
            name.className = "layout-chip-name";
            setRemoteText(name, inputActionLabel(actionId));
            chip.classList.add("with-icon");
            chip.append(glyph, name);
          } else {
            setRemoteText(chip, inputActionLabel(actionId));
          }
          const hint = inputActionHint(actionId);
          setRemoteAttribute(chip, "title", tr`${hint} — hold and drag to move`);
          setRemoteAttribute(chip, "aria-label", hint);
          const selected = selectedInputActionId === actionId;
          chip.setAttribute("aria-pressed", selected ? "true" : "false");
          chip.classList.toggle("selected", selected);
          installChipDrag(chip, actionId);
          return chip;
        }

        // Controls for the tapped chip: where it goes (row + alignment, or the
        // hidden) and where it sits inside its segment. Rendered next to the
        // group holding the selection so the context stays visible.
        function createChipControls(actionId) {
          const placement = inputActionPlacement(actionId);
          const label = inputActionLabel(actionId);
          const hint = inputActionHint(actionId);
          const actions = document.createElement("div");
          actions.className = "key-order-actions";
          setRemoteAttribute(actions, "aria-label", t("Selected action controls"));

          const selected = document.createElement("span");
          selected.className = "key-order-selected";
          setRemoteText(selected, placement
            ? tr`${label} · ${INPUT_ROW_LABELS[placement.row]} ${INPUT_SEGMENT_LABELS[placement.segment]}`
            : tr`${label} · Hidden`);
          actions.append(selected);

          const select = document.createElement("select");
          select.className = "input-layout-zone";
          setRemoteAttribute(select, "aria-label", tr`Place ${hint}`);
          for (const row of INPUT_ACTION_ROWS) {
            if (!canPlaceInputAction(actionId, row)) continue;
            for (const segment of INPUT_ACTION_SEGMENTS) {
              const option = document.createElement("option");
              option.value = `${row}:${segment}`;
              setRemoteText(option, tr`${INPUT_ROW_LABELS[row]} · ${INPUT_SEGMENT_LABELS[segment]}`);
              select.append(option);
            }
          }
          const hiddenOption = document.createElement("option");
          hiddenOption.value = "hidden";
          setRemoteText(hiddenOption, t("Hidden"));
          select.append(hiddenOption);
          select.value = placement ? `${placement.row}:${placement.segment}` : "hidden";
          select.addEventListener("click", (event) => event.stopPropagation());
          select.addEventListener("change", () => {
            const [row, segment] = select.value.split(":");
            moveInputActionTo(actionId, row, segment);
          });
          actions.append(select);

          if (placement) {
            const list = keyBarConfig.zones[placement.row][placement.segment];
            const atStart = placement.index === 0;
            const atEnd = placement.index === list.length - 1;
            const actionDefs = [
              [t("First"), null, tr`Move ${hint} to start`, atStart, () => moveInputActionToEdge(actionId, true)],
              [null, "ArrowLeft", tr`Move ${hint} left`, atStart, () => moveInputActionBy(actionId, -1)],
              [null, "ArrowRight", tr`Move ${hint} right`, atEnd, () => moveInputActionBy(actionId, 1)],
              [t("Last"), null, tr`Move ${hint} to end`, atEnd, () => moveInputActionToEdge(actionId, false)],
            ];
            for (const [text, iconName, ariaLabel, disabled, action] of actionDefs) {
              const button = document.createElement("button");
              button.type = "button";
              button.className = "key-order-action";
              if (iconName) setRemoteIcon(button, iconName, { size: 12 });
              else setRemoteText(button, text);
              setRemoteAttribute(button, "aria-label", ariaLabel);
              button.disabled = disabled;
              button.addEventListener("click", (event) => {
                event.stopPropagation();
                action();
              });
              actions.append(button);
            }
          }

          const keyId = softKeyIdFromAction(actionId);
          if (keyId && userKeyIndex.has(keyId)) {
            const remove = document.createElement("button");
            remove.type = "button";
            remove.className = "key-order-action key-order-danger";
            setRemoteText(remove, t("Delete"));
            setRemoteAttribute(remove, "aria-label", tr`Delete custom key ${label}`);
            remove.addEventListener("click", (event) => {
              event.stopPropagation();
              removeUserKey(keyId);
            });
            actions.append(remove);
          }
          return actions;
        }

        // The panel already carries the section heading, so this row pairs the
        // usage hint with Reset instead of repeating the title.
        function renderInputLayoutHeading() {
          const heading = document.createElement("div");
          heading.className = "input-layout-heading";
          const help = document.createElement("div");
          help.className = "key-order-zone-label";
          setRemoteText(help, t("Your layout"));
          const reset = document.createElement("button");
          reset.type = "button";
          reset.className = "key-order-reset";
          setRemoteText(reset, t("Reset"));
          setRemoteAttribute(reset, "aria-label", t("Reset input action layout"));
          reset.addEventListener("click", (event) => {
            event.stopPropagation();
            resetInputActionLayout();
          });
          heading.append(help, reset);
          keyPopoverBody.append(heading);
        }

        function renderRowEditor(row) {
          const selectedPlacement = selectedInputActionId
            ? inputActionPlacement(selectedInputActionId)
            : null;
          const section = document.createElement("section");
          section.className = "layout-row-editor";
          const title = document.createElement("div");
          title.className = "key-order-zone-label";
          setRemoteText(title, INPUT_ROW_LABELS[row]);
          section.append(title);
          const description = document.createElement("span");
          description.className = "layout-row-description";
          setRemoteText(description, row === "main" ? t("Always visible") : t("Shown when Keys is open"));
          section.append(description);
          for (const segment of INPUT_ACTION_SEGMENTS) {
            const group = document.createElement("div");
            group.className = "layout-segment";
            const label = document.createElement("span");
            label.className = "layout-segment-label";
            label.id = `layoutSegment-${row}-${segment}`;
            setRemoteText(label, INPUT_SEGMENT_LABELS[segment]);
            const slot = document.createElement("div");
            slot.className = "layout-segment-slot";
            slot.dataset.dropSegment = segment;
            slot.dataset.dropRow = row;
            slot.setAttribute("role", "group");
            slot.setAttribute("aria-labelledby", label.id);
            for (const actionId of keyBarConfig.zones[row][segment]) {
              slot.append(createLayoutChip(actionId));
            }
            group.append(label, slot);
            section.append(group);
            if (selectedPlacement?.row === row && selectedPlacement.segment === segment) {
              section.append(createChipControls(selectedInputActionId));
            }
          }
          keyPopoverBody.append(section);
        }

        function hiddenGroups(unplaced) {
          const available = new Set(unplaced);
          const groups = [
            {
              name: t("Actions"),
              ids: FIXED_INPUT_ACTION_IDS.filter((actionId) => available.has(actionId)),
            },
          ];
          for (const category of KEY_CATEGORIES) {
            groups.push({
              name: category.name,
              ids: category.keys
                .map(softInputActionId)
                .filter((actionId) => available.has(actionId)),
            });
          }
          groups.push({
            name: t("Custom keys"),
            ids: keyBarConfig.userKeys
              .map((key) => softInputActionId(key.id))
              .filter((actionId) => available.has(actionId)),
          });
          return groups.filter((group) => group.ids.length > 0);
        }

        // Disclosure is transient editor state, never part of the saved layout.
        const inputSetupOpen = new Set();

        function createInputSetupDisclosure(id, label) {
          const section = document.createElement("details");
          section.id = id;
          section.className = "input-setup-disclosure";
          section.open = inputSetupOpen.has(id);
          const summary = document.createElement("summary");
          setRemoteText(summary, label);
          section.append(summary);
          return section;
        }

        function renderHiddenSection() {
          const unplaced = unplacedInputActionIds();
          const section = createInputSetupDisclosure("inputAvailableKeys", tr`Add keys · ${unplaced.length} available`);
          section.classList.add("layout-hidden");
          section.dataset.dropHidden = "true";
          const body = document.createElement("div");
          body.className = "input-setup-disclosure-body";
          const help = document.createElement("div");
          help.className = "key-order-help";
          setRemoteText(help, t("Tap to add to the Keys row. To hide a key, move it here or choose Hidden in its position menu."));
          body.append(help);
          for (const group of hiddenGroups(unplaced)) {
            const label = document.createElement("div");
            label.className = "layout-hidden-label";
            setRemoteText(label, group.name);
            body.append(label);
            const grid = document.createElement("div");
            grid.className = "key-chip-grid";
            for (const actionId of group.ids) grid.append(createLayoutChip(actionId));
            body.append(grid);
          }
          if (unplaced.length === 0) {
            const empty = document.createElement("div");
            empty.className = "key-order-help";
            setRemoteText(empty, t("Every action is on the bar."));
            body.append(empty);
          }
          if (selectedInputActionId && !inputActionPlacement(selectedInputActionId)) {
            section.open = true;
            body.append(createChipControls(selectedInputActionId));
          }
          section.append(body);
          keyPopoverBody.append(section);
        }

        let userKeyFormMode = "combo";
        let userKeyComboModifier = "ctrl";
        let userKeyComboShift = false;
        let userKeyComboBase = "a";
        let userKeyRawLabel = "";
        let userKeyRawSequence = "";
        let userKeyRawSubmit = false;
        let userKeyFormError = "";

        const COMBO_BASE_LETTERS = "abcdefghijklmnopqrstuvwxyz".split("");
        const COMBO_BASE_DIGITS = "0123456789".split("");

        function comboBaseChoices(modifier) {
          // Ctrl only has a byte for letters; Alt can prefix any printable key.
          return modifier === "alt"
            ? [...COMBO_BASE_LETTERS, ...COMBO_BASE_DIGITS]
            : COMBO_BASE_LETTERS;
        }

        function describeKeySequence(seq) {
          let out = "";
          for (const char of seq) {
            const code = char.codePointAt(0);
            if (char === "\x1b") out += "\\e";
            else if (char === "\r") out += "\\r";
            else if (char === "\n") out += "\\n";
            else if (char === "\t") out += "\\t";
            else if (code < 0x20 || code === 0x7f) {
              out += `\\x${code.toString(16).padStart(2, "0")}`;
            } else out += char;
          }
          return out;
        }

        // addUserKey re-renders the editor itself, so the form fields and the
        // error line have to reach their final values *before* it is called —
        // otherwise the rendered form still shows the previous attempt.
        function submitUserKeyForm() {
          userKeyFormError = "";
          if (userKeyFormMode === "combo") {
            const seq = comboKeySequence(userKeyComboModifier, userKeyComboBase, userKeyComboShift);
            if (!seq) {
              userKeyFormError = t("That combination has no terminal sequence.");
              renderInputSettingsPreservingScroll();
              return;
            }
            const error = addUserKey(
              comboKeyLabel(userKeyComboModifier, userKeyComboBase, userKeyComboShift),
              seq,
            );
            if (!error) return;
            userKeyFormError = error;
            renderInputSettingsPreservingScroll();
            return;
          }
          const parsed = parseKeySequenceInput(userKeyRawSequence);
          if (parsed.error) {
            userKeyFormError = parsed.error;
            renderInputSettingsPreservingScroll();
            return;
          }
          const label = userKeyRawLabel;
          const rawSequence = userKeyRawSequence;
          const submit = userKeyRawSubmit;
          userKeyRawLabel = "";
          userKeyRawSequence = "";
          userKeyRawSubmit = false;
          const error = addUserKey(label, parsed.seq, submit);
          if (!error) return;
          userKeyRawLabel = label;
          userKeyRawSequence = rawSequence;
          userKeyRawSubmit = submit;
          userKeyFormError = error;
          renderInputSettingsPreservingScroll();
        }

        // Registering a key is deliberately a client-side affair: it produces the
        // built-in key shape, with optional structured submit through the
        // existing input path. No new Remote endpoint is needed.
        function renderUserKeySection() {
          const section = createInputSetupDisclosure("inputCustomKey", t("Create custom key"));

          const form = document.createElement("div");
          form.className = "user-key-form input-setup-disclosure-body";
          const description = document.createElement("p");
          description.className = "key-order-help";
          setRemoteText(description, t("For a shortcut that isn't in Add keys. Choose a combination, or enter an advanced raw sequence."));
          form.append(description);

          const modeRow = document.createElement("div");
          modeRow.className = "user-key-row";
          const modeLabel = document.createElement("span");
          modeLabel.className = "user-key-label";
          setRemoteText(modeLabel, t("Kind"));
          const modeSelect = document.createElement("select");
          modeSelect.className = "input-layout-zone";
          setRemoteAttribute(modeSelect, "aria-label", t("Custom key kind"));
          for (const [value, text] of [["combo", t("Combination")], ["raw", t("Raw sequence")]]) {
            const option = document.createElement("option");
            option.value = value;
            setRemoteText(option, text);
            modeSelect.append(option);
          }
          modeSelect.value = userKeyFormMode;
          modeSelect.addEventListener("change", () => {
            userKeyFormMode = modeSelect.value;
            userKeyFormError = "";
            renderInputSettingsPreservingScroll();
          });
          modeRow.append(modeLabel, modeSelect);
          form.append(modeRow);

          if (userKeyFormMode === "combo") {
            const comboRow = document.createElement("div");
            comboRow.className = "user-key-row";
            const comboLabel = document.createElement("span");
            comboLabel.className = "user-key-label";
            setRemoteText(comboLabel, t("Keys"));

            const modifierSelect = document.createElement("select");
            modifierSelect.className = "input-layout-zone";
            setRemoteAttribute(modifierSelect, "aria-label", t("Custom key modifier"));
            for (const [value, text] of [
              ["ctrl", "Ctrl"],
              ["alt", "Alt"],
              ["ctrl-alt", "Ctrl+Alt"],
            ]) {
              const option = document.createElement("option");
              option.value = value;
              setRemoteText(option, text);
              modifierSelect.append(option);
            }
            modifierSelect.value = userKeyComboModifier;
            modifierSelect.addEventListener("change", () => {
              userKeyComboModifier = modifierSelect.value;
              if (!comboBaseChoices(userKeyComboModifier).includes(userKeyComboBase)) {
                userKeyComboBase = "a";
              }
              userKeyFormError = "";
              renderInputSettingsPreservingScroll();
            });

            const baseSelect = document.createElement("select");
            baseSelect.className = "input-layout-zone";
            setRemoteAttribute(baseSelect, "aria-label", t("Custom key base key"));
            for (const base of comboBaseChoices(userKeyComboModifier)) {
              const option = document.createElement("option");
              option.value = base;
              setRemoteText(option, base.toUpperCase());
              baseSelect.append(option);
            }
            baseSelect.value = userKeyComboBase;
            baseSelect.addEventListener("change", () => {
              userKeyComboBase = baseSelect.value;
              userKeyFormError = "";
              renderInputSettingsPreservingScroll();
            });

            const shiftWrap = document.createElement("label");
            shiftWrap.className = "user-key-shift";
            const shiftBox = document.createElement("input");
            shiftBox.type = "checkbox";
            shiftBox.checked = userKeyComboShift;
            // Ctrl+Shift+X sends the same byte as Ctrl+X, so Shift is only
            // meaningful when Alt is in the combination.
            shiftBox.disabled = userKeyComboModifier === "ctrl";
            setRemoteAttribute(shiftBox, "aria-label", t("Custom key uses Shift"));
            shiftBox.addEventListener("change", () => {
              userKeyComboShift = shiftBox.checked;
              userKeyFormError = "";
              renderInputSettingsPreservingScroll();
            });
            const shiftText = document.createElement("span");
            setRemoteText(shiftText, "Shift");
            shiftWrap.append(shiftBox, shiftText);

            comboRow.append(comboLabel, modifierSelect, baseSelect, shiftWrap);
            form.append(comboRow);

            const seq = comboKeySequence(userKeyComboModifier, userKeyComboBase, userKeyComboShift);
            const preview = document.createElement("div");
            preview.className = "user-key-preview";
            setRemoteText(preview, seq
              ? `${comboKeyLabel(userKeyComboModifier, userKeyComboBase, userKeyComboShift)} → ${describeKeySequence(seq)}`
              : t("No terminal sequence for this combination."));
            form.append(preview);
          } else {
            const labelRow = document.createElement("div");
            labelRow.className = "user-key-row";
            const labelName = document.createElement("span");
            labelName.className = "user-key-label";
            setRemoteText(labelName, t("Label"));
            const labelInput = document.createElement("input");
            labelInput.type = "text";
            labelInput.className = "user-key-input";
            labelInput.maxLength = USER_KEY_LABEL_MAX;
            setRemoteAttribute(labelInput, "placeholder", "^G");
            labelInput.value = userKeyRawLabel;
            setRemoteAttribute(labelInput, "aria-label", t("Custom key label"));
            labelInput.addEventListener("input", () => {
              userKeyRawLabel = labelInput.value;
            });
            labelRow.append(labelName, labelInput);
            form.append(labelRow);

            const seqRow = document.createElement("div");
            seqRow.className = "user-key-row";
            const seqName = document.createElement("span");
            seqName.className = "user-key-label";
            setRemoteText(seqName, t("Sequence"));
            const seqInput = document.createElement("input");
            seqInput.type = "text";
            seqInput.className = "user-key-input";
            setRemoteAttribute(seqInput, "placeholder", "\\e[1;5C");
            seqInput.value = userKeyRawSequence;
            setRemoteAttribute(seqInput, "aria-label", t("Custom key sequence"));
            seqInput.addEventListener("input", () => {
              userKeyRawSequence = seqInput.value;
            });
            seqRow.append(seqName, seqInput);
            form.append(seqRow);

            const escapeRow = document.createElement("div");
            escapeRow.className = "user-key-row";
            const escapeLabel = document.createElement("span");
            escapeLabel.className = "user-key-label";
            setRemoteText(escapeLabel, t("Insert"));
            const escapeButtons = document.createElement("div");
            escapeButtons.className = "user-key-escape-buttons";
            for (const [label, token] of [
              ["Esc", "\\e"],
              ["Enter", "\\r"],
              ["Tab", "\\t"],
              ["LF", "\\n"],
              [t("Hex"), "\\x"],
              ["\\", "\\\\"],
            ]) {
              const button = document.createElement("button");
              button.type = "button";
              button.className = "key-order-action";
              setRemoteText(button, label);
              setRemoteAttribute(button, "title", token);
              setRemoteAttribute(button, "aria-label", tr`Insert ${label === "\\" ? t("Backslash") : label} escape`);
              keepInputSurfaceFocus(button);
              button.addEventListener("click", (event) => {
                event.stopPropagation();
                const start = seqInput.selectionStart ?? seqInput.value.length;
                const end = seqInput.selectionEnd ?? start;
                seqInput.setRangeText(token, start, end, "end");
                userKeyRawSequence = seqInput.value;
                seqInput.focus({ preventScroll: true });
              });
              escapeButtons.append(button);
            }
            escapeRow.append(escapeLabel, escapeButtons);
            form.append(escapeRow);

            const enterRow = document.createElement("label");
            enterRow.className = "user-key-row";
            const enterCheckbox = document.createElement("input");
            enterCheckbox.type = "checkbox";
            enterCheckbox.checked = userKeyRawSubmit;
            enterCheckbox.addEventListener("change", () => {
              userKeyRawSubmit = enterCheckbox.checked;
            });
            const enterLabel = document.createElement("span");
            setRemoteText(enterLabel, t("Send Enter"));
            enterRow.append(enterCheckbox, enterLabel);
            form.append(enterRow);

            const hint = document.createElement("div");
            hint.className = "user-key-preview";
            setRemoteText(hint, t("Escapes: \\e \\xNN \\r \\n \\t \\0 \\\\"));
            form.append(hint);
            const enterHint = document.createElement("div");
            enterHint.className = "user-key-preview";
            setRemoteText(enterHint, t("Send Enter sends immediately, like Send. Leave off to insert plain text into Composer; Direct mode and control sequences send raw bytes."));
            form.append(enterHint);
          }

          const submitRow = document.createElement("div");
          submitRow.className = "user-key-row user-key-submit";
          const submit = document.createElement("button");
          submit.type = "button";
          submit.className = "key-order-action";
          setRemoteText(submit, t("Add key"));
          setRemoteAttribute(submit, "aria-label", t("Add custom key"));
          submit.addEventListener("click", (event) => {
            event.stopPropagation();
            submitUserKeyForm();
          });
          submitRow.append(submit);
          form.append(submitRow);

          if (userKeyFormError) {
            const error = document.createElement("div");
            error.className = "user-key-error";
            error.setAttribute("role", "alert");
            setRemoteText(error, userKeyFormError);
            form.append(error);
          }
          section.append(form);
          keyPopoverBody.append(section);
        }

        function renderInputLayoutEditor() {
          if (selectedInputActionId && !isKnownInputAction(selectedInputActionId)) {
            selectedInputActionId = "";
          }
          renderInputLayoutHeading();
          for (const row of INPUT_ACTION_ROWS) renderRowEditor(row);
          renderHiddenSection();
          renderUserKeySection();
        }
        // Composer settings own a Settings tab of their own; the section
        // heading is in the markup, so this renders only the controls.
        // Configuration is persisted surface-locally; input text itself remains
        // runtime-only except for explicit attachment policy.
        function renderComposerSettingsSection() {
          const makeToggle = (id, labelText, descText, enabled, onChange) => {
            const row = document.createElement("label");
            row.className = "key-set-row";
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.id = id;
            cb.checked = enabled;
            setRemoteAttribute(cb, "aria-label", labelText);
            cb.addEventListener("click", (event) => event.stopPropagation());
            cb.addEventListener("change", (event) => {
              event.stopPropagation();
              const scrollSurface = inputSettingsScrollSurface();
              const scrollTop = scrollSurface.scrollTop;
              onChange(cb.checked);
              renderKeyPopover();
              scrollSurface.scrollTop = scrollTop;
            });
            const name = document.createElement("span");
            name.className = "key-set-name";
            setRemoteText(name, labelText);
            const desc = document.createElement("span");
            desc.className = "key-set-desc";
            setRemoteText(desc, descText);
            row.append(cb, name, desc);
            composerSettingsBody.append(row);
          };

          // Scope picker (ADR-0055): which terminals share one recall bucket.
          const scopeRow = document.createElement("label");
          scopeRow.className = "key-set-row";
          const scopeName = document.createElement("span");
          scopeName.className = "key-set-name";
          setRemoteText(scopeName, t("History sharing"));
          const scopeSelect = document.createElement("select");
          scopeSelect.className = "key-set-select";
          scopeSelect.id = "composerHistoryScopeSelect";
          setRemoteAttribute(scopeSelect, "aria-label", t("Composer history sharing scope"));
          for (const [value, label] of [
            ["global", t("All workspaces")],
            ["workspace", t("This workspace")],
            ["pane", t("This pane only")],
          ]) {
            const option = document.createElement("option");
            option.value = value;
            setRemoteText(option, label);
            scopeSelect.append(option);
          }
          scopeSelect.value = composerHistoryScope;
          scopeSelect.addEventListener("click", (event) => event.stopPropagation());
          scopeSelect.addEventListener("change", (event) => {
            event.stopPropagation();
            const next = COMPOSER_HISTORY_SCOPES.includes(scopeSelect.value)
              ? scopeSelect.value
              : DEFAULT_COMPOSER_HISTORY_SCOPE;
            composerHistoryScope = next;
            saveComposerHistoryScope(next);
            // The visible bucket just changed; drop any open list so a stale
            // highlight cannot commit an entry from the previous bucket.
            resetComposerSuggestions();
            renderComposerSuggestions();
          });
          scopeRow.append(scopeName, scopeSelect);
          composerSettingsBody.append(scopeRow);

          makeToggle(
            "composerHistoryPopupToggle",
            t("Tab history"),
            t("Tab shows past input"),
            composerHistoryPopupEnabled,
            (checked) => {
              composerHistoryPopupEnabled = checked;
              saveLocalToggle(composerHistoryPopupKey, checked);
              if (!checked) composerHistoryOpen = false;
              renderComposerSuggestions();
            }
          );
          makeToggle(
            "composerAutocompleteToggle",
            t("Autocomplete"),
            t("Suggest as you type"),
            composerAutocompleteEnabled,
            (checked) => {
              composerAutocompleteEnabled = checked;
              saveLocalToggle(composerAutocompleteKey, checked);
              renderComposerSuggestions();
            }
          );
          makeToggle(
            "composerHideAgentInputToggle",
            t("Hide unused agent input"),
            t("While using Composer"),
            composerHideAgentInputEnabled,
            (checked) => {
              composerHideAgentInputEnabled = checked;
              saveLocalToggle(composerHideAgentInputKey, checked);
              if (checked) hideActiveAgentInputForComposer();
              else revealActiveAgentInput();
            }
          );
          for (const [agent, lines] of hiddenComposerAgentInputLineEntries()) {
            const row = document.createElement("label");
            row.className = "key-set-row";
            const name = document.createElement("span");
            name.className = "key-set-name";
            setRemoteText(name, tr`${agent} lines to hide`);
            const input = document.createElement("input");
            input.type = "number";
            input.className = "key-set-select";
            input.id = `composerHiddenAgentInputLines${agent}`;
            input.min = String(COMPOSER_HIDDEN_AGENT_INPUT_LINES_MIN);
            input.max = String(COMPOSER_HIDDEN_AGENT_INPUT_LINES_MAX);
            input.step = "1";
            input.inputMode = "numeric";
            input.value = String(lines);
            input.disabled = !composerHideAgentInputEnabled;
            setRemoteAttribute(input, "aria-label", tr`${agent} input lines to hide`);
            input.addEventListener("click", (event) => event.stopPropagation());
            input.addEventListener("change", (event) => {
              event.stopPropagation();
              const next = setComposerHiddenAgentInputLines(agent, input.value);
              input.value = String(next);
              if (composerHideAgentInputEnabled && activeComposerAgentName() === agent) {
                hideActiveAgentInputForComposer();
              }
            });
            row.append(name, input);
            composerSettingsBody.append(row);
          }
        }

        function renderKeyPopover() {
          for (const section of keyPopoverBody.querySelectorAll("details[id]")) {
            if (section.open) inputSetupOpen.add(section.id);
            else inputSetupOpen.delete(section.id);
          }
          setRemoteText(keyPopoverBody, "");
          setRemoteText(composerSettingsBody, "");
          renderInputLayoutEditor();
          renderComposerSettingsSection();
          renderFloatingSettings();
        }

        // Settings is paginated: only the selected panel is in the layout, so a
        // long section no longer buries the others under a scroll. The choice is
        // surface-local like the rest of the Remote display preferences.
        const SETTINGS_PANELS = ["inputBar", "floating", "composer", "display", "panels", "app"];

        function loadSettingsPanel() {
          try {
            const stored = localStorage.getItem(settingsPanelKey);
            return SETTINGS_PANELS.includes(stored) ? stored : SETTINGS_PANELS[0];
          } catch (_) {
            return SETTINGS_PANELS[0];
          }
        }

        let activeSettingsPanel = loadSettingsPanel();

        function settingsTabButtons() {
          return [...settingsTabsEl.querySelectorAll("[data-settings-panel]")];
        }

        function setSettingsPanel(panel, persist = true) {
          if (!SETTINGS_PANELS.includes(panel)) return;
          activeSettingsPanel = panel;
          for (const tab of settingsTabButtons()) {
            const selected = tab.dataset.settingsPanel === panel;
            tab.setAttribute("aria-selected", selected ? "true" : "false");
            tab.classList.toggle("active", selected);
            // Roving tabindex: the tablist is one tab stop, arrows move inside.
            tab.tabIndex = selected ? 0 : -1;
          }
          for (const element of drawerSettingsView.querySelectorAll(".settings-panel")) {
            element.hidden = element.dataset.settingsPanel !== panel;
          }
          // Panels differ in height, so a carried-over scroll offset drops the
          // reader into the middle of a page they have not seen yet.
          drawerSettingsView.scrollTop = 0;
          if (!persist) return;
          try {
            localStorage.setItem(settingsPanelKey, panel);
          } catch (_) {}
        }

        function installSettingsTabs() {
          for (const tab of settingsTabButtons()) {
            tab.addEventListener("click", () => setSettingsPanel(tab.dataset.settingsPanel));
            tab.addEventListener("keydown", (event) => {
              const tabs = settingsTabButtons();
              const index = tabs.indexOf(tab);
              // ARIA APG tablist keys: arrows wrap, Home/End jump to the ends.
              const target =
                event.key === "ArrowRight"
                  ? (index + 1) % tabs.length
                  : event.key === "ArrowLeft"
                    ? (index - 1 + tabs.length) % tabs.length
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? tabs.length - 1
                        : -1;
              if (target < 0) return;
              event.preventDefault();
              const next = tabs[target];
              setSettingsPanel(next.dataset.settingsPanel);
              next.focus();
            });
          }
          setSettingsPanel(activeSettingsPanel, false);
        }

        function setKeyBarVisible(visible, persist = true) {
          keyBarConfig.expanded = Boolean(visible) && (inputActionZone("keys") === "main" || hasFloatingKeysToggle());
          syncInputActionVisibility();
          if (persist) saveKeyBarConfig();
          scheduleTerminalFit();
        }

        function keyboardControlVisibility() {
          return remoteKeyboardVisibility(physicalKeyboardConnected, remoteKeyboardSettings);
        }

        function renderRemoteKeyboardPreferences() {
          for (const [key, value] of Object.entries(remoteKeyboardSettings)) {
            if (key === "remoteNavigationModifiers") $(key).value = value;
            else $(key).checked = value;
          }
          $("remoteNavigationModifiers").disabled = !remoteKeyboardSettings.useRemoteNavigationKeys;
          setRemoteText($("remoteNavigationShortcutNotice"), remoteKeyboardSettings.useRemoteNavigationKeys
            ? tr`Remote Nav: ${REMOTE_NAV_MODIFIERS[remoteKeyboardSettings.remoteNavigationModifiers].label} + ↑ / ↓ = previous / next pane; ← / → = recent / oldest unread alert. Crossed-out PC shortcuts are overridden. Change this in Input settings.`
            : t("Remote Nav is off. The PC keybindings below apply."));
          renderKeyboardShortcutList();
          setRemoteText($("physicalKeyboardStatus"), physicalKeyboardConnected === null
            ? androidE2eMode
              ? t("Automatic keyboard detection requires the updated Android app.")
              : t("Automatic keyboard detection is not supported in this browser. Keyboard shortcuts still work.")
            : physicalKeyboardConnected ? t("Physical keyboard connected.") : t("No physical keyboard connected."));
        }

        function applyRemoteKeyboardPreferences() {
          const wasHidden = keyBar.hidden;
          hideKeyFlickHint();
          syncInputActionVisibility();
          renderFloatingControls();
          updateKeyBarControls();
          renderRemoteKeyboardPreferences();
          if (wasHidden !== keyBar.hidden) rebaseTerminalFit();
        }

        function updatePhysicalKeyboard(next) {
          if (next === physicalKeyboardConnected) return;
          const previous = physicalKeyboardConnected;
          physicalKeyboardConnected = next;
          applyRemoteKeyboardPreferences();
          // Initial/unsupported snapshots are not attachment events. Native
          // callbacks and foreground refreshes share this transition check.
          if (typeof previous !== "boolean" || typeof next !== "boolean") return;
          const toast = $("physicalKeyboardToast");
          window.clearTimeout(physicalKeyboardToastTimer);
          setRemoteText(toast, next ? t("Physical keyboard connected.") : t("Physical keyboard disconnected."));
          toast.hidden = false;
          physicalKeyboardToastTimer = window.setTimeout(() => {
            toast.hidden = true;
            physicalKeyboardToastTimer = null;
          }, PHYSICAL_KEYBOARD_TOAST_DURATION_MS);
        }

        function refreshPhysicalKeyboard() {
          updatePhysicalKeyboard(androidE2eMode ? readPhysicalKeyboardConnected(window.LaymuxNative) : null);
        }

        function handleRemoteNavigationKey(event) {
          if (!leaseId || event.defaultPrevented || composerIsComposing ||
              remoteOverlayOpen() || !composerStarEditorScrim.hidden ||
              (!remoteNavigationPinnedForViewport() && navToggleButton.getAttribute("aria-expanded") === "true")) return;
          const target = event.target;
          if (target instanceof Element && (navigationPanel.contains(target) ||
              (target.closest("input, textarea, select, [contenteditable]") &&
               !composerInput.contains(target) && !terminalHost.contains(target)))) return;
          const action = resolveRemoteNavigationKey(event, remoteKeyboardSettings);
          if (!action) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          if (event.type === "keydown" && !event.repeat && !action.blocked) {
            enqueueNavStep(null, action.kind, action.direction);
          }
        }

        // Lowest row of the fitted screen that still carries live output: the
        // cursor row, or a lower non-blank row when a TUI draws below the
        // cursor (Claude Code's hint lines sit under its prompt). Everything
        // under it is blank filler, which only exists while the buffer has not
        // scrolled yet, so nothing above the screen is lost by cropping it out.
        function terminalTailRow(term, cursorRow) {
          const buffer = term.buffer?.active;
          if (!buffer || typeof buffer.getLine !== "function") return cursorRow;
          const viewportY = buffer.viewportY ?? 0;
          for (let row = term.rows - 1; row > cursorRow; row -= 1) {
            const line = buffer.getLine(viewportY + row);
            if (line && line.translateToString(true).trim() !== "") return row;
          }
          return cursorRow;
        }

        // A crop keeps the fitted (taller) screen inside a shorter host, so the
        // window has to pick which slice to show. Anchoring it at the screen
        // bottom strands short output above the window with blank rows filling
        // it, so anchor at the live tail instead and let the blank rows clip out
        // below. The cursor row also has to stay visible — right after `clear`
        // the prompt is on the top row — otherwise the IME/helper textarea is
        // stranded off-screen too. Without a crop the transform resets to
        // identity (ADR-0038, ADR-0056).
        function updateCropTransform() {
          if (!terminal || !terminalSizer) return;
          if (!cropActive) {
            if (terminalSizer.style.transform) terminalSizer.style.transform = "";
            return;
          }
          const hidden = terminalSizer.offsetHeight - terminalHost.clientHeight;
          if (hidden <= 1) {
            terminalSizer.style.transform = "";
            return;
          }
          const metrics = terminalMetrics(terminal);
          if (!metrics) return;
          // Both rects carry the current translate, so their difference is the
          // transform-independent layout offset of the screen inside the sizer.
          const screenTop = metrics.rect.top - terminalSizer.getBoundingClientRect().top;
          const cursorRow = Math.max(
            0,
            Math.min(terminal.rows - 1, terminal.buffer?.active?.cursorY ?? terminal.rows - 1),
          );
          const cursorTop = screenTop + cursorRow * metrics.cellHeight;
          // Rounding rows down leaves dead space under the screen, and .xterm
          // pads uniformly, so mirroring screenTop puts the tail row the same
          // distance above the host bottom that an uncropped surface has.
          const tailBottom = screenTop + (terminalTailRow(terminal, cursorRow) + 1) * metrics.cellHeight;
          const tailShift = terminalSizer.offsetHeight - screenTop - tailBottom;
          const shift = Math.round(Math.max(0, tailShift, hidden - cursorTop));
          terminalSizer.style.transform = shift > 0 ? `translateY(${shift}px)` : "";
        }

        // The tail moves with every render, not only with the cursor (output
        // below the cursor, scrollback scrolling), and the measurement forces
        // layout. Coalesce to one frame and stay free while no crop is active.
        function scheduleCropTransform() {
          if (!cropActive || cropTransformFrame !== null) return;
          cropTransformFrame = requestAnimationFrame(() => {
            cropTransformFrame = null;
            updateCropTransform();
          });
        }

        function fitTerminal(sendResize = true) {
          if (!terminal || !fitAddon) return;
          if (outputAttachGeometryGeneration !== null) return;
          const rect = terminalHost.getBoundingClientRect();
          if (rect.width < 20 || rect.height < 20) return;
          // PTY rows/cols are global state (ADR-0015) and Codex-class TUIs
          // reflow their entire scrollback on SIGWINCH, so every rows change
          // floods the output stream. Height-only shrinks (soft keyboard,
          // composer drag, URL bar) therefore stay surface-local: keep the
          // fitted geometry and crop the sizer bottom-anchored. Width changes
          // and height growth adopt the host geometry as before. Alternate
          // buffer has no scrollback to flood and full-screen apps need their
          // top rows, so it always adopts (ADR-0038).
          const widthChanged = Math.abs(rect.width - fittedHostWidth) >= 1;
          const normalBuffer = terminal.buffer?.active?.type !== "alternate";
          if (!widthChanged && normalBuffer && rect.height < fittedHostHeight - 0.5) {
            cropActive = true;
            terminalSizer.style.height = `${Math.round(fittedHostHeight)}px`;
            // Attach resets lastResizeKey, so even though fit is skipped the
            // preserved geometry must still reach the (possibly different or
            // externally resized) PTY of a fresh attach or terminal switch.
            if (sendResize && terminal.cols > 0 && terminal.rows > 0) {
              queueResize(terminal.cols, terminal.rows);
            }
            updateCropTransform();
            updateSelectionHandles(terminal);
            scheduleTerminalRefresh();
            return;
          }
          cropActive = false;
          fittedHostWidth = rect.width;
          fittedHostHeight = rect.height;
          terminalSizer.style.height = "100%";
          updateCropTransform();
          try {
            fitAddon.fit();
          } catch (err) {
            setStatus(tr`Fit failed: ${err.message}`, true);
            return;
          }
          if (sendResize && terminal.cols > 0 && terminal.rows > 0) {
            queueResize(terminal.cols, terminal.rows);
          }
          updateSelectionHandles(terminal);
          scheduleTerminalRefresh();
        }

        // xterm measures the cell once when the surface opens and then only when
        // it resizes. A surface opened before its font resolved therefore holds a
        // stale cell size, and the first fit proposes a grid from it — the fit's
        // own `resize()` is what re-measures, so the corrected grid only shows up
        // in the *next* fit, as a second PTY geometry right after attach. Fitting
        // until the proposal stops moving converges before attach publishes
        // anything (ADR-0133). Bounded: two passes is convergence, a third is a
        // fight between measurement and layout that one more pass will not win.
        function fitTerminalForAttach() {
          for (let pass = 0; pass < 3; pass += 1) {
            const cols = terminal.cols;
            const rows = terminal.rows;
            fitTerminal(false);
            if (terminal.cols === cols && terminal.rows === rows) return;
          }
        }

        // A chrome row appearing or disappearing is a permanent layout change,
        // not the transient height shrink the crop exists for: drop the fitted
        // baseline so the next fit adopts the real host instead of cropping to
        // a stale height (and so later refits are not suppressed by it).
        function rebaseTerminalFit() {
          fittedHostHeight = 0;
          cropActive = false;
          scheduleTerminalFit(Boolean(activeTerminalId));
        }

        function scheduleTerminalFit(sendResize = true) {
          if (!terminal || !fitAddon) return;
          const fitRevision = ++terminalFitRevision;
          requestAnimationFrame(() => {
            fitTerminal(sendResize);
            setTimeout(() => {
              fitTerminal(sendResize);
              if (fitRevision !== terminalFitRevision) return;
              terminalFitSettledRevision = fitRevision;
              scheduleComposerAgentInputHideFlush();
            }, 160);
          });
        }

        function scheduleTerminalRefresh() {
          if (!terminal || terminal.rows <= 0 || terminalRefreshFrame !== null) return;
          terminalRefreshFrame = requestAnimationFrame(() => {
            terminalRefreshFrame = null;
            if (terminal && terminal.rows > 0) {
              terminal.refresh(0, terminal.rows - 1);
              updateSelectionHandles(terminal);
            }
          });
        }

        function queueResize(cols, rows) {
          if (outputAttachGeometryGeneration !== null || attachGeometryHolds > 0) return;
          if (!leaseId || !activeTerminalId || !Number.isFinite(cols) || !Number.isFinite(rows) || cols < 1 || rows < 1) return;
          const resizeTerminalId = activeTerminalId;
          const resizeLeaseId = leaseId;
          const resizeKey = `${resizeTerminalId}:${cols}x${rows}`;
          if (resizeKey === lastResizeKey) return;
          if (resizeTimer) clearTimeout(resizeTimer);
          resizeTimer = setTimeout(() => {
            resizeTimer = null;
            if (resizeTerminalId !== activeTerminalId || resizeLeaseId !== leaseId) {
              return;
            }
            // A hold that began after this was queued still owns the geometry.
            if (outputAttachGeometryGeneration !== null || attachGeometryHolds > 0) return;
            lastResizeKey = resizeKey;
            resizeTerminal(resizeTerminalId, resizeLeaseId, cols, rows).catch((err) => {
              if (err.message === "destructive session finalization is in progress") {
                setTimeout(() => {
                  if (
                    resizeTerminalId !== activeTerminalId ||
                    resizeLeaseId !== leaseId ||
                    resizeTimer !== null ||
                    lastResizeKey !== resizeKey
                  ) return;
                  lastResizeKey = "";
                  queueResize(cols, rows);
                }, 500);
                return;
              }
              setStatus(tr`Resize failed: ${err.message}`, true);
            });
          }, 120);
        }

        async function resizeTerminal(terminalId, activeLeaseId, cols, rows) {
          await remoteFetch(`/remote/v1/terminals/${encodeURIComponent(terminalId)}/resize`, {
            method: "POST",
            body: JSON.stringify({ leaseId: activeLeaseId, cols, rows, exact: false }),
          });
        }

        async function exitRemote() {
          // Repeated native Back and Exit clicks share this release. A new
          // Connect attempt supersedes it even if that claim later fails.
          if (exitAttemptRevision === claimAttemptRevision) return;
          // Leaving always withdraws the standing intent to hold control, even
          // when the connection has already failed and no lease remains.
          disarmAutoConnect();
          const currentLease = leaseId;
          disconnect(false);
          const exitRevision = claimAttemptRevision;
          exitAttemptRevision = exitRevision;
          stopWidgetPolling();
          try {
            if (currentLease) await releaseLease(currentLease).catch(() => {});
          } finally {
            if (exitAttemptRevision === exitRevision) exitAttemptRevision = null;
          }
          // A manual reconnect supersedes this Exit while the old lease drains.
          // Never let its late continuation close or relabel the new surface.
          if (claimAttemptRevision !== exitRevision || leaseId) return;
          // Android's former Close button released this same lease and then
          // closed the native Remote surface. Exit is now the single path.
          if (androidE2eMode) {
            window.LaymuxNative.disconnectRemote();
            return;
          }
          if (localAppMode) {
            window.parent.postMessage({ type: "laymux:desktop-mode" }, "*");
            return;
          }
          setConnectionHint(t("Connect first to load workspaces and control the active terminal."), false);
          setStatus(t("Exited remote control."));
        }

        async function releaseLease(id) {
          await remoteFetch("/remote/v1/session/release", {
            method: "POST",
            body: JSON.stringify({ leaseId: id }),
          });
          if (id === leaseId || !leaseId) discardResumeToken();
        }

        // Best-effort release while the page is being torn down. Fired from
        // pagehide, so only sendBeacon (or a keepalive fetch fallback) can
        // outlive the document; auth rides the supported token query param
        // because a beacon cannot carry headers. The resume capability is
        // stashed for the successor document: if the beacon is lost the next
        // claim still takes the zombie over, and if it arrives the claim
        // follows the release drain through the server-side handoff.
        function releaseLeaseOnPageHide() {
          stashResumeTokenForUnload();
          clearPathLinkSelection();
          const currentLease = leaseId;
          if (androidE2eMode) {
            // Native performs the encrypted background transition. It reads
            // the current desktop setting atomically with retain/release, so
            // pagehide never makes a stale policy decision.
            return;
          }
          invalidateAttachmentChooser();
          cancelAttachmentUpload();
          if (!currentLease) return;
          const path = `/remote/v1/session/release?token=${encodeURIComponent(token())}`;
          const payload = JSON.stringify({ leaseId: currentLease });
          let sent = false;
          if (typeof navigator.sendBeacon === "function") {
            try {
              sent = navigator.sendBeacon(path, new Blob([payload], { type: "application/json" }));
            } catch (_) {}
          }
          if (!sent) {
            fetch(path, {
              method: "POST",
              headers: authHeaders(),
              body: payload,
              keepalive: true,
            }).catch(() => {});
          }
          // The server no longer considers this lease ours, so neither may we. A
          // bfcache restore brings the whole document back with its variables intact,
          // and a lingering `leaseId` reads as "we still hold control" — the auto
          // reconnect would skip its own return trip (issue #561). The stashed resume
          // capability above is what lets the reclaim follow the release drain.
          leaseId = null;
          workspaceManager.close();
          paneManager.close();
          resetComposerStars();
        }

        async function requestDesktopMode() {
          const currentLease = leaseId;
          let transitionRevision = null;
          if (currentLease) {
            disconnect(false);
            transitionRevision = claimAttemptRevision;
            await releaseLease(currentLease).catch(() => {});
            if (claimAttemptRevision !== transitionRevision || leaseId) return;
          }
          if (androidE2eMode) {
            window.LaymuxNative.disconnectRemote();
            return;
          }
          window.parent.postMessage({ type: "laymux:desktop-mode" }, "*");
        }

        function disconnect(clearStatus = true) {
          claimAttemptRevision += 1;
          invalidateAttachmentChooser();
          cancelAttachmentUpload();
          stopSocket();
          stopHeartbeat();
          stopInputFlush();
          stopResizeFlush();
          stopNavigationViewPolling();
          cancelComposerSubmissions();
          terminalSelectionRevision += 1;
          resetTransientConnectionNotice();
          // The next session must attach at this device's own budget, and a
          // pending request from this one can never be answered.
          finishHistoryExpansion();
          resetHistoryExpansion(null);
          leaseId = null;
          resetComposerStars();
          if (androidE2eMode) window.LaymuxNative.setRemoteLease(null);
          fileViewerToken = null;
          closeFileViewer();
          setActiveTerminal(null);
          setConnected(false);
          if (navigationState) renderNavigation(navigationState);
          if (clearStatus) {
            setConnectionHint(t("Connect first to load workspaces and control the active terminal."), false);
            setStatus(t("Disconnected."));
          }
        }

        function loseRemoteControl(message, { hostTookOver = false } = {}) {
          const lostLeaseId = leaseId;
          // Two very different losses arrive here. A definitive server answer means
          // someone at the host took control — the standing intent to reconnect is
          // over until the user says otherwise (ADR-0027). A heartbeat timeout means
          // *we* went away (backgrounded, radio asleep, relay down), which is the
          // case issue #561 is about: stay armed and take the lease back on return.
          // Deliberately not gated on visibility. Losing the lease while hidden is the
          // normal case — and painting the failure screen (red notice, navigation
          // menu popped open) into a page nobody is looking at only shows up as a
          // flash on the way back, right before the reconnect undoes it.
          // `maybeAutoConnect` keeps the "never claim from the background" rule; a
          // hidden document just waits for the visibilitychange to fire it.
          const reclaimingOurOwn = !hostTookOver && autoConnectArmed();
          if (hostTookOver) disarmAutoConnect();
          // The server confirmed the loss; the capability must not seed a takeover on
          // the next claim (ADR-0027: no auto reclaim after loss). Taking our own
          // lease back is the exception it was built for (ADR-0037) — the capability
          // can only replace the lease *this tab* owned, never one the host holds.
          if (!reclaimingOurOwn) discardResumeToken();
          disconnect(false);
          if (reclaimingOurOwn) {
            // Do not paint an expiry we are already undoing: the red notice used to
            // flash for the second before the reconnect replaced it. Skipping the
            // release matters too — it would add an unnecessary voluntary drain
            // before our next claim. A drain that outlives the server's bounded
            // wait now returns `transitioning: true` and keeps this intent armed,
            // but avoiding that round trip remains the fastest recovery path.
            setConnectionHint(t("Reconnecting..."), false);
            setBusyStatus(t("Reconnecting…"), false, true);
            // Leaves the navigation menu as the user had it: this is not a state that
            // needs their attention.
            maybeAutoConnect();
            return;
          }
          setRemoteText(terminalMetaEl, t("Host has control."));
          setConnectionHint(t("Host has control. Connect again to request control."), true);
          setStatus(message, true);
          setNavigationOpen(true);
          if (lostLeaseId) releaseLease(lostLeaseId).catch(() => {});
        }

        emptyNav(workspaceListEl, t("Not connected."));
        emptyNav(dockListEl, t("Not connected."));
        emptyNav(notificationListEl, t("Not connected."));
        setDockPanelOpen(false);
        // The drawer is the landing surface when the user has to connect by hand — it
        // holds Connect and the "Not connected." hints. With the reconnect intent
        // armed — or an autoConnect=1 load that is about to claim on its own
        // (the Android E2E entry always is) — it would open only to slide shut a
        // moment later, so start closed.
        setNavigationOpen(!(autoConnectArmed() || (autoConnectMode && (androidE2eMode || token()))));
        renderInputSurface();
        renderKeyRow();
        setKeyBarVisible(keyBarConfig.expanded, false);
        renderKeyPopover();
        installSettingsTabs();
        for (const [value, binding] of Object.entries(REMOTE_NAV_MODIFIERS)) {
          const option = document.createElement("option");
          option.value = value;
            setRemoteText(option, binding.label);
          $("remoteNavigationModifiers").append(option);
        }
        renderRemoteKeyboardPreferences();
        for (const [key, storageKey] of Object.entries(keyboardSettingKeys)) {
          $(key).addEventListener("change", () => {
            remoteKeyboardSettings[key] = key === "remoteNavigationModifiers"
              ? normalizeRemoteNavigationModifiers($(key).value) : $(key).checked;
            try {
              localStorage.setItem(storageKey, typeof remoteKeyboardSettings[key] === "boolean"
                ? (remoteKeyboardSettings[key] ? "1" : "0") : remoteKeyboardSettings[key]);
              setRemoteText($("remoteKeyboardSettingsStatus"), t("Saved on this device."));
            } catch {
              setRemoteText($("remoteKeyboardSettingsStatus"), t("Applied for now; device storage is unavailable."));
            }
            applyRemoteKeyboardPreferences();
          });
        }
        if (androidE2eMode) {
          window.laymuxPhysicalKeyboard = {
            onChanged(connected) {
              if (typeof connected === "boolean") updatePhysicalKeyboard(connected);
            },
          };
        }
        window.addEventListener("pageshow", refreshPhysicalKeyboard);
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") refreshPhysicalKeyboard();
        });
        window.addEventListener("keyup", handleRemoteNavigationKey, true);
        const actionProxyObserver = new MutationObserver(syncActionProxies);
        for (const actionId of FIXED_INPUT_ACTION_IDS) {
          actionProxyObserver.observe(fixedInputActionElement(actionId), {
            childList: true, subtree: true,
            attributes: true, attributeFilter: ["disabled", "hidden", "aria-pressed", "aria-expanded", "aria-label", "title", "class"],
          });
        }
        window.addEventListener("resize", positionFloatingControls);
        window.visualViewport?.addEventListener("resize", positionFloatingControls);
        window.visualViewport?.addEventListener("scroll", positionFloatingControls);
        // The markup ships checked; the stored choice is what actually holds
        // (ADR-0132). Applied before the first connect so a device that turned
        // the row off never flashes it.
        function renderHeaderIconPreferences() {
          for (const key of Object.keys(headerIconFields)) $(key).checked = headerIcons[key];
          renderFileViewerState();
          renderGithubEntryState();
          updateHeaderPaneIdentity();
          desktopModeHeaderButton.hidden = !localAppMode || !headerIcons.headerDesktopMode;
        }
        for (const [key, label] of Object.entries(headerIconFields)) {
          const row = document.createElement("label");
          row.className = "nav-toggle-row";
          row.htmlFor = key;
          const input = document.createElement("input");
          input.type = "checkbox";
          input.id = key;
          input.addEventListener("change", () => {
            headerIcons[key] = input.checked;
            saveLocalToggle(headerIconKeys[key], input.checked);
            renderHeaderIconPreferences();
          });
          const name = document.createElement("span");
          name.className = "nav-toggle-name";
          setRemoteText(name, label);
          row.append(input, name);
          $("headerIconSettings").appendChild(row);
        }
        renderHeaderIconPreferences();
        widgetStripToggle.checked = widgetStripAllowed;
        edgeSwipeDrawersToggle.checked = edgeSwipeDrawersEnabled;
        swipeCloseDrawersToggle.checked = swipeCloseDrawersEnabled;
        rightSwipeViewSelect.value = rightSwipeView;
        renderToolSwipePreferences();
        applyRemoteDisplaySettings(remoteDisplaySettings);
        updateRemoteDisplaySettingsControls();

        const floatingSettingFields = {
          floatingDpadEnabled: ["dpad", "enabled"], floatingNavPadEnabled: ["navPad", "enabled"],
          floatingDpadSize: ["dpad", "size"], floatingNavPadSize: ["navPad", "size"],
          floatingDpadOpacity: ["dpad", "opacity"], floatingNavPadOpacity: ["navPad", "opacity"],
          floatingDpadX: ["dpad", "x"], floatingDpadY: ["dpad", "y"],
          floatingNavPadX: ["navPad", "x"], floatingNavPadY: ["navPad", "y"],
        };
        const hiddenLineFields = { composerHiddenClaudeLines: "Claude", composerHiddenCodexLines: "Codex", composerHiddenGrokLines: "Grok" };
        const remoteSettingsAgentBridge = createRemoteSettingsBridge(
          () => ({
            ...remoteDisplaySettings,
            ...remoteKeyboardSettings,
            floatingEnabled: keyBarConfig.floating.enabled,
            floatingButtons: structuredClone(keyBarConfig.floating.buttons),
            inputBarZones: structuredClone(keyBarConfig.zones),
            inputBarUserKeys: structuredClone(keyBarConfig.userKeys),
            spatialExcludedPaneIds: [...spatialExcludedPaneIds],
            spatialExcludedWorkspaceIds: [...spatialExcludedWorkspaceIds],
            ...Object.fromEntries(Object.entries(hiddenLineFields).map(([key, agent]) => [key, hiddenComposerAgentInputLines(agent)])),
            ...Object.fromEntries(Object.entries(floatingSettingFields).map(([key, [pad, field]]) => [key, keyBarConfig.floating.pads[pad][field]])),
            inputMode: currentInputMode(),
            composerHistoryPopup: composerHistoryPopupEnabled,
            composerAutocomplete: composerAutocompleteEnabled,
            composerHideAgentInput: composerHideAgentInputEnabled,
            composerHistoryScope,
            widgetStrip: widgetStripAllowed,
            edgeSwipeDrawers: edgeSwipeDrawersEnabled,
            swipeCloseDrawers: swipeCloseDrawersEnabled,
            rightSwipeView,
            toolSwipeRightAction,
            toolControlsBottom,
            ...headerIcons,
          }),
          (candidate, patch) => {
            const display = Object.fromEntries(Object.keys(DEFAULT_REMOTE_DISPLAY_SETTINGS).map(key => [key, candidate[key]]));
            const keys = {
              inputMode: inputModeKey,
              composerHistoryPopup: composerHistoryPopupKey,
              composerAutocomplete: composerAutocompleteKey,
              composerHideAgentInput: composerHideAgentInputKey,
              composerHistoryScope: composerHistoryScopeStorageKey,
              widgetStrip: widgetStripKey,
              edgeSwipeDrawers: edgeSwipeDrawersKey,
              swipeCloseDrawers: swipeCloseDrawersKey,
              rightSwipeView: rightSwipeViewKey,
              toolSwipeRightAction: toolSwipeRightActionKey,
              toolControlsBottom: toolControlsBottomKey,
              ...headerIconKeys,
              ...keyboardSettingKeys,
            };
            const writes = [];
            const floatingChanged = Object.keys(patch).some(key => ["floatingEnabled", "floatingButtons", "inputBarZones", "inputBarUserKeys"].includes(key) || Object.hasOwn(floatingSettingFields, key));
            const updatedKeyBar = structuredClone(keyBarConfig);
            if (floatingChanged) {
              updatedKeyBar.floating.enabled = candidate.floatingEnabled;
              updatedKeyBar.floating.buttons = candidate.floatingButtons;
              updatedKeyBar.zones = candidate.inputBarZones;
              updatedKeyBar.userKeys = candidate.inputBarUserKeys;
              for (const [key, [pad, field]] of Object.entries(floatingSettingFields)) {
                updatedKeyBar.floating.pads[pad][field] = candidate[key];
              }
              writes.push([keyBarKey, JSON.stringify(updatedKeyBar)]);
            }
            const linesChanged = Object.keys(patch).some(key => Object.hasOwn(hiddenLineFields, key));
            const hiddenLines = Object.fromEntries(Object.entries(hiddenLineFields).map(([key, agent]) => [agent, candidate[key]]));
            if (linesChanged) writes.push([composerHiddenAgentInputLinesKey, JSON.stringify(hiddenLines)]);
            const skipsChanged = ["spatialExcludedPaneIds", "spatialExcludedWorkspaceIds"].some(key => Object.hasOwn(patch, key));
            if (skipsChanged) {
              if (!navigationState) throw remoteError(t("탐색 목록이 없습니다. 연결 후 다시 조회하세요."));
              for (const workspace of navigationState.workspaces || []) {
                const panes = workspaceTerminalPaneIds(workspace.id);
                if (panes.length && candidate.spatialExcludedWorkspaceIds.includes(workspace.id) !== panes.every(id => candidate.spatialExcludedPaneIds.includes(id))) {
                  throw remoteError(t("워크스페이스 제외와 소속 터미널 pane 제외를 일치시켜 두 목록을 함께 변경하세요."));
                }
              }
              writes.push([spatialExcludedPaneIdsKey, JSON.stringify(candidate.spatialExcludedPaneIds)], [spatialExcludedWorkspaceIdsKey, JSON.stringify(candidate.spatialExcludedWorkspaceIds)]);
            }
            if (Object.keys(patch).some(key => Object.hasOwn(DEFAULT_REMOTE_DISPLAY_SETTINGS, key))) {
              writes.push([remoteDisplaySettingsKey, JSON.stringify(display)]);
            }
            for (const key of Object.keys(patch)) {
              if (keys[key]) writes.push([keys[key], typeof candidate[key] === "boolean" ? (candidate[key] ? "1" : "0") : candidate[key]]);
            }
            const previous = writes.map(([key]) => [key, localStorage.getItem(key)]);
            try {
              for (const [key, value] of writes) localStorage.setItem(key, value);
            } catch (error) {
              for (const [key, value] of previous) {
                try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); }
                catch { /* Storage may remain unavailable; never report success. */ }
              }
              throw error;
            }
            applyRemoteDisplaySettings(display);
            remoteKeyboardSettings = Object.fromEntries(Object.keys(keyboardSettingKeys).map(key => [key, candidate[key]]));
            if (floatingChanged) {
              keyBarConfig = updatedKeyBar;
              rebuildUserKeyIndex();
              renderInputActionRows();
              renderFloatingSettings();
            }
            if (Object.hasOwn(patch, "inputMode")) setInputMode(candidate.inputMode, { persist: false, focus: false });
            composerHistoryPopupEnabled = candidate.composerHistoryPopup;
            composerAutocompleteEnabled = candidate.composerAutocomplete;
            composerHistoryScope = candidate.composerHistoryScope;
            composerHideAgentInputEnabled = candidate.composerHideAgentInput;
            if (linesChanged) composerHiddenAgentInputLines = hiddenLines;
            if (Object.hasOwn(patch, "composerHideAgentInput") || linesChanged) {
              if (composerHideAgentInputEnabled) hideActiveAgentInputForComposer();
              else revealActiveAgentInput();
            }
            resetComposerSuggestions();
            renderComposerSuggestions();
            if (Object.hasOwn(patch, "widgetStrip")) setWidgetStripAllowed(candidate.widgetStrip);
            edgeSwipeDrawersEnabled = candidate.edgeSwipeDrawers;
            swipeCloseDrawersEnabled = candidate.swipeCloseDrawers;
            rightSwipeView = candidate.rightSwipeView;
            toolSwipeRightAction = candidate.toolSwipeRightAction;
            toolControlsBottom = candidate.toolControlsBottom;
            headerIcons = Object.fromEntries(Object.keys(headerIconFields).map(key => [key, candidate[key]]));
            renderHeaderIconPreferences();
            edgeSwipeDrawersToggle.checked = edgeSwipeDrawersEnabled;
            swipeCloseDrawersToggle.checked = swipeCloseDrawersEnabled;
            rightSwipeViewSelect.value = rightSwipeView;
            renderToolSwipePreferences();
            applyRemoteKeyboardPreferences();
            if (skipsChanged) {
              spatialExcludedPaneIds = new Set(candidate.spatialExcludedPaneIds);
              spatialExcludedWorkspaceIds = new Set(candidate.spatialExcludedWorkspaceIds);
              updateHeaderPaneIdentity();
              renderWorkspaceList(navigationState.workspaces || []);
            }
            renderKeyPopover();
            updateRemoteDisplaySettingsControls(t("Saved on this device by agent."));
          },
          androidHttpDocumentId,
        );

        widgetStripToggle.addEventListener("change", () => {
          setWidgetStripAllowed(widgetStripToggle.checked);
        });
        edgeSwipeDrawersToggle.addEventListener("change", () => {
          edgeSwipeDrawersEnabled = edgeSwipeDrawersToggle.checked;
          saveLocalToggle(edgeSwipeDrawersKey, edgeSwipeDrawersEnabled);
        });
        swipeCloseDrawersToggle.addEventListener("change", () => {
          swipeCloseDrawersEnabled = swipeCloseDrawersToggle.checked;
          saveLocalToggle(swipeCloseDrawersKey, swipeCloseDrawersEnabled);
        });
        toolSwipeRightActionSelect.addEventListener("change", () => {
          toolSwipeRightAction = normalizeToolSwipeRightAction(toolSwipeRightActionSelect.value);
          try { localStorage.setItem(toolSwipeRightActionKey, toolSwipeRightAction); }
          catch { /* Device storage can be unavailable; retain the live preference. */ }
          renderToolSwipePreferences();
        });
        toolControlsBottomToggle.addEventListener("change", () => {
          toolControlsBottom = toolControlsBottomToggle.checked;
          saveLocalToggle(toolControlsBottomKey, toolControlsBottom);
          renderToolSwipePreferences();
        });
        rightSwipeViewSelect.addEventListener("change", () => {
          saveRightSwipeView(rightSwipeViewSelect.value);
        });
        remoteTerminalFontSizeInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        remoteComposerFontSizeInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        remoteMenuFontSizeInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        document.querySelectorAll("[data-button-scale]").forEach((button) => {
          button.addEventListener("click", () => {
            const field = button.dataset.buttonScale;
            remoteDisplaySettings[field] = normalizeRemoteButtonScale(
              remoteDisplaySettings[field] + Number(button.dataset.step),
            );
            saveRemoteDisplaySettings();
          });
        });
        $("resetButtonSizes").addEventListener("click", () => {
          remoteDisplaySettings.mainButtonScale = DEFAULT_REMOTE_DISPLAY_SETTINGS.mainButtonScale;
          remoteDisplaySettings.keysButtonScale = DEFAULT_REMOTE_DISPLAY_SETTINGS.keysButtonScale;
          saveRemoteDisplaySettings();
        });
        remoteNavigationPinnedInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        remoteNavigationWidthInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        remoteNavigationPinCutoffInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        remoteComposerIdleOpacityInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        remoteComposerFocusedOpacityInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        remoteComposerActiveOpacityInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        remoteSnapshotMaxKibInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        remoteScrollSensitivityInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        remoteFastScrollSensitivityInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        remoteTouchScrollSensitivityInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        remoteTwoFingerScrollSensitivityInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        remoteSelectionHandleSizeInput.addEventListener("change", () => {
          saveRemoteDisplaySettings();
        });
        checkPcUpdateButton.addEventListener("click", () => {
          pcUpdateDialog.open();
        });
        navToggleButton.addEventListener("click", (event) => {
          const open = navToggleButton.getAttribute("aria-expanded") !== "true";
          setNavigationOpen(open);
          if (open && event.detail === 0) navigationPinButton.focus({ preventScroll: true });
        });
        keepInputSurfaceFocus(navigationPinButton);
        navigationPinButton.addEventListener("click", () => {
          remoteNavigationPinnedInput.checked = !remoteNavigationPinnedInput.checked;
          saveRemoteDisplaySettings();
        });
        hiddenWorkspaceToggle.addEventListener("click", () => {
          openDrawerSubview("hidden");
        });
        newWorkspaceButton.addEventListener("click", () => {
          // A drawer subview like notifications/connection/settings — the
          // layout list loads first so the view never opens empty.
          loadWorkspaceLayouts()
            .then(() => openDrawerSubview("create"))
            .catch((err) => setStatus(err.message || String(err), true));
        });
        dockToggleButton.addEventListener("click", () => {
          setDockPanelOpen(!dockPanelOpen);
        });
        markAllNotificationsReadButton.addEventListener("click", () => {
          markAllNotificationsRead().catch((err) => setStatus(tr`Mark read failed: ${err.message}`, true));
        });
        clearNotificationsButton.addEventListener("click", () => {
          clearNotifications().catch((err) => setStatus(tr`Clear failed: ${err.message}`, true));
        });
        navScrim.addEventListener("click", () => setNavigationOpen(false));
        installHorizontalFlickDismiss(
          navigationPanel,
          -1,
          () => !remoteNavigationPinnedForViewport(),
          () => setNavigationOpen(false),
        );
        drawerBackButton.addEventListener("click", returnToWorkspaceView);
        drawerNotificationsButton.addEventListener("click", () => openDrawerSubview("notifications"));
        drawerConnectionButton.addEventListener("click", () => openDrawerSubview("connection"));
        drawerSettingsButton.addEventListener("click", () => openDrawerSubview("settings"));
        connectButton.addEventListener("click", () => connect().catch((err) => setStatus(err.message, true)));
        exitButton.addEventListener("click", () => exitRemote());
        refreshButton.addEventListener("click", () => {
          setBusyStatus(t("Refreshing…"));
          loadNavigation().catch((err) => setStatus(err.message, true));
        });
        fileViewerPathInput.addEventListener("input", () => {
          renderFileViewerState();
        });
        fileViewerPathInput.addEventListener("keydown", (event) => {
          if (
            event.key !== "Enter" ||
            event.isComposing ||
            event.keyCode === 229 ||
            openFileViewerButton.disabled
          ) return;
          event.preventDefault();
          openFileViewerOverlay(
            fileViewerPathInput.value.trim(),
            fileViewerDirectoryPath || fileViewerExplorerReturnPath,
          );
        });
        openFileViewerButton.addEventListener("click", () => {
          const path = fileViewerPathInput.value.trim();
          if (path) {
            openFileViewerOverlay(path, fileViewerDirectoryPath || fileViewerExplorerReturnPath);
          }
        });
        fileViewerCloseButton.addEventListener("click", () => closeFileViewer(true));
        fileViewerCopyPathButton.addEventListener("click", () => {
          const path = fileViewerPath || fileViewerDirectoryPath;
          if (!path) return;
          writeClipboardText(path)
            .then(() => setStatus(tr`Copied ${path}`))
            .catch((err) => setStatus(tr`Copy failed: ${err.message || err}`, true));
        });
        fileViewerDownloadButton.addEventListener("click", () => downloadCurrentFileViewerFile());
        fileViewerOpenButton.addEventListener("click", () => downloadCurrentFileViewerFile(true));
        fileExplorerHeaderButton.addEventListener("click", () => {
          if (hostViewerUnread()) {
            void openHostViewerFile();
            return;
          }
          // Open where the user is working. Without an attached terminal the
          // bridge falls back to the host home directory.
          openCurrentFileExplorer();
        });
        githubHeaderButton.addEventListener("click", openRemoteGithubView);
        $("worktreesHeader").addEventListener("click", () => worktreeView.open());
        githubIssuesTabButton.addEventListener("click", () => {
          githubTab = "issues";
          githubOpenMenu = null;
          githubConfirming = null;
          renderGithubView();
        });
        githubPullsTabButton.addEventListener("click", () => {
          githubTab = "pulls";
          githubOpenMenu = null;
          githubConfirming = null;
          renderGithubView();
        });
        githubRefreshButton.addEventListener("click", () => loadRemoteGithubSnapshot(true));
        githubCloseButton.addEventListener("click", closeRemoteGithubView);
        fileViewerBackButton.addEventListener("click", returnToFileExplorer);
        $("memoHeader").addEventListener("click", () => { void memoView.open(); });
        installRemoteToolSwipes({
          getCurrent: currentRemoteTool,
          enabled: () => mobileLayout && Boolean(leaseId) && (remoteOverlayOpen() || Boolean(quickSelection)),
          resolveAction: resolveRemoteToolSwipe,
          perform: performRemoteToolSwipe,
        });
        // Capture phase, and the event stops here: Escape otherwise reaches the
        // terminal and is written to the PTY as ESC while the user only meant to
        // dismiss the file they are reading.
        window.addEventListener(
          "keydown",
          (event) => {
            if (fileViewerOverlayElement.hidden || event.key !== "Escape") return;
            event.preventDefault();
            event.stopImmediatePropagation();
            closeFileViewer(true);
          },
          true,
        );
        fileViewerOverlayElement.addEventListener("click", (event) => {
          // Only the backdrop itself closes; a click inside the dialog is the
          // user reading, selecting or scrolling the file.
          if (event.target === fileViewerOverlayElement) closeFileViewer(true);
        });
        githubOverlayElement.addEventListener("click", (event) => {
          if (event.target === githubOverlayElement) closeRemoteGithubView();
        });
        window.addEventListener(
          "keydown",
          (event) => {
            if (githubOverlayElement.hidden || event.key !== "Escape") return;
            event.preventDefault();
            event.stopImmediatePropagation();
            closeRemoteGithubView();
          },
          true,
        );
        fileViewerZoomOutButton.addEventListener("click", () => adjustFileViewerZoom(-1));
        fileViewerZoomInButton.addEventListener("click", () => adjustFileViewerZoom(1));
        fileViewerZoomResetButton.addEventListener("click", () => {
          resetFileViewerZoom();
          applyFileViewerZoom();
        });
        fileViewerBodyElement.addEventListener("pointerdown", handleFileViewerPointerDown);
        fileViewerBodyElement.addEventListener("pointermove", handleFileViewerPointerMove);
        fileViewerBodyElement.addEventListener("pointerup", handleFileViewerPointerRelease);
        fileViewerBodyElement.addEventListener("pointercancel", handleFileViewerPointerRelease);
        // Not passive: the pinch and Ctrl+Wheel paths both call preventDefault
        // to stop the browser zooming the page instead of the file.
        fileViewerBodyElement.addEventListener("wheel", handleFileViewerWheel, { passive: false });
        terminalHost.addEventListener("pointerdown", handlePathLinkPointerDown, true);
        terminalHost.addEventListener("contextmenu", (event) => {
          // A native long-press menu reaches xterm's right-click handler even
          // when pointerdown was cancelled. That handler focuses/selects the
          // helper textarea. Touch selection and its handles already own copy.
          if (!isTouchPointer(event) && !touchGesture && !selectionHandleDrag &&
              !(coarsePointer && !event.pointerType)) return;
          event.preventDefault();
          event.stopImmediatePropagation();
        }, true);
        terminalHost.addEventListener("mousemove", handlePathLinkMouseMove);
        window.addEventListener("pointerup", handlePathLinkPointerUp, true);
        window.addEventListener("pointercancel", handlePathLinkPointerCancel, true);
        // ADR-0224: a tap outside the chip, or Escape, dismisses it. Both are
        // capture-phase so the terminal cannot swallow them first; the chip's own
        // taps are recognised by containment, not by stopPropagation.
        window.addEventListener("pointerdown", handleLinkChipOutsidePointerDown, true);
        window.addEventListener("keydown", handleLinkChipKeyDown, true);
        // Physical keyboard shortcuts (ADR-0269). Capture phase so xterm never
        // writes a bound combo to the PTY and the browser never acts on it.
        window.addEventListener("keydown", handleRemoteShortcutKeyDown, true);
        window.addEventListener("keydown", restorePhysicalKeyboardFocusForTyping, true);
        renderKeyboardShortcutList();
        // xterm completes a mouse selection from a document-level mouseup handler.
        // Listen at the same boundary so releasing an outside-terminal drag still
        // schedules the copy after every listener for this event has run.
        document.addEventListener("mouseup", handleSelectionMouseupAfterInteraction);
        keepInputSurfaceFocus(scrollToBottomButton);
        // Cancel a pending post-fit Composer hide at gesture start. Waiting for
        // click is too late on browsers that paint a frame between pointerdown
        // and click: the stale hide could consume this button's first stop.
        scrollToBottomButton.addEventListener("pointerdown", markTerminalViewportInteraction);
        scrollToBottomButton.addEventListener("click", scrollTowardComposerBottom);
        desktopModeHeaderButton.addEventListener("click", () => requestDesktopMode().catch((err) => setStatus(err.message, true)));
        desktopModeDrawerButton.addEventListener("click", () => requestDesktopMode().catch((err) => setStatus(err.message, true)));

        // --- Install affordance (ADR-0099) ---
        // The manifest (ADR-0091) makes installation possible; the browser hides
        // the path inside its own menu, so the drawer offers it. Whether it is
        // possible right now is the browser's judgement, not ours: Chromium says
        // so by firing `beforeinstallprompt`, and that event is also the only
        // handle to the prompt itself.
        let deferredInstallPrompt = null;
        const standaloneDisplay = window.matchMedia("(display-mode: standalone)");
        // iOS/iPadOS never fires the event and offers no programmatic install, so
        // the share sheet is the only route and an instruction is all we can give.
        const iosInstallOnly =
          !("onbeforeinstallprompt" in window) && /iphone|ipad|ipod/i.test(navigator.userAgent);

        function runningStandalone() {
          // `navigator.standalone` is iOS' pre-`display-mode` flag for a home
          // screen launch and is still what its older webviews report.
          return standaloneDisplay.matches || navigator.standalone === true;
        }

        function syncInstallSection() {
          // Direct Remote Mode is plain HTTP, so it is not a secure context and no
          // browser will install it. A button that cannot work is worse than none.
          const installable =
            window.isSecureContext &&
            !runningStandalone() &&
            (deferredInstallPrompt !== null || iosInstallOnly);
          installSection.hidden = !installable;
          if (!installable) installHint.hidden = true;
        }

        window.addEventListener("beforeinstallprompt", (event) => {
          // Letting it through spends Chromium's own mini-infobar and leaves the
          // drawer with nothing to trigger.
          event.preventDefault();
          deferredInstallPrompt = event;
          syncInstallSection();
        });
        window.addEventListener("appinstalled", () => {
          deferredInstallPrompt = null;
          syncInstallSection();
        });
        standaloneDisplay.addEventListener("change", syncInstallSection);

        installButton.addEventListener("click", () => {
          if (!deferredInstallPrompt) {
            installHint.hidden = !installHint.hidden;
            return;
          }
          const prompt = deferredInstallPrompt;
          // A prompt event cannot be replayed, so it is spent either way — drop it
          // before prompting so a second tap cannot reuse a dead handle.
          deferredInstallPrompt = null;
          prompt.prompt().catch(() => {});
          syncInstallSection();
        });

        syncInstallSection();
        // Same contract as the soft keys: the toggle must read the surface's
        // real focus state on click, so the button must not steal focus first
        // (#482). keepInputSurfaceFocus guards mousedown + pointerdown.
        keepInputSurfaceFocus(focusTerminalButton);
        focusTerminalButton.addEventListener("click", () => toggleInputSurfaceFocus());
        keepInputSurfaceFocus(copyPaneIdButton);
        copyPaneIdButton.addEventListener("click", () => copyActivePaneIdentifier());
        keepInputSurfaceFocus(spatialExclusionButton);
        spatialExclusionButton.addEventListener("click", () => {
          const pane = activeWorkspacePane();
          if (!pane) return;
          const workspaceId = terminalInfoById.get(activeTerminalId)?.workspaceId || null;
          togglePaneSkip(pane, workspaceId);
        });
        keepInputSurfaceFocus(attachmentButton);
        attachmentButton.addEventListener("click", () => {
          if (attachmentButton.disabled) return;
          if (!beginAttachmentChooser()) return;
          attachmentInput.click();
        });
        function uploadSelectedAttachmentFiles(chooser) {
          const files = Array.from(attachmentInput.files || []);
          if (files.length === 0) return false;
          if (!chooser || !attachmentChooserIsCurrent(chooser)) {
            if (pendingAttachmentChooser === chooser) invalidateAttachmentChooser();
            attachmentInput.value = "";
            return false;
          }
          // Foreground transport recovery still needs a fresh output snapshot.
          // Keep this FileList until updateComposerControls reports readiness.
          if (!composerReady || attachmentUploadInFlight) return false;
          pendingAttachmentChooser = null;
          clearAttachmentChooserRetryTimers();
          void attachRemoteFiles(files, { snapshot: chooser.snapshot });
          return true;
        }
        attachmentInput.addEventListener("change", () => {
          if (!attachmentInput.files?.length) {
            invalidateAttachmentChooser();
          } else {
            uploadSelectedAttachmentFiles(pendingAttachmentChooser);
          }
        });
        attachmentInput.addEventListener("cancel", invalidateAttachmentChooser);
        window.addEventListener("focus", () => {
          // Some older Android System WebView builds populate FileList after
          // the system picker returns but omit the input's change event.
          // The chooser identity pins retries to the lease and terminal that
          // opened it, so a late FileList can never cross a reconnect boundary.
          const chooser = pendingAttachmentChooser;
          if (!chooser) return;
          clearAttachmentChooserRetryTimers();
          for (const delay of [0, 250]) {
            const timer = window.setTimeout(() => {
              attachmentChooserRetryTimers.delete(timer);
              if (!attachmentChooserIsCurrent(chooser)) {
                if (pendingAttachmentChooser === chooser) invalidateAttachmentChooser();
                return;
              }
              // Focus can precede the result from a nested gallery activity.
              // Only change/cancel or an identity change ends this selection.
              uploadSelectedAttachmentFiles(chooser);
            }, delay);
            attachmentChooserRetryTimers.add(timer);
          }
        });
        inputModeToggleButton.addEventListener("click", () => {
          setInputMode(currentInputMode() === "composer" ? "direct" : "composer");
        });
        composerInput.addEventListener("input", () => {
          const draft = composerDraft();
          if (!draft) return;
          if (draft.text === composerEditor.value && JSON.stringify(draft.attachments || []) === JSON.stringify(composerEditor.attachments)) return;
          draft.text = composerEditor.value;
          draft.attachments = composerEditor.attachments;
          draft.revision += 1;
          // Manual editing closes the Tab recall popup and re-arms autocomplete
          // (undo a prior Escape), clearing any active selection so the fresh
          // suggestion list never steals the next Enter.
          if (composerHistoryOpen) composerHistoryOpen = false;
          if (composerAutocompleteDismissed) composerAutocompleteDismissed = false;
          if (composerAutocompleteIndex !== -1) composerAutocompleteIndex = -1;
          updateComposerControls();
          renderComposerSuggestions();
        });
        composerInput.addEventListener("paste", (event) => {
          if (currentInputMode() !== "composer") return;
          const text = event.clipboardData?.getData("text/plain") || "";
          if (!text || !shouldConvertLongTextToAttachment(text)) {
            event.preventDefault();
            composerEditor.replaceSelection(text);
            return;
          }
          if (attachmentTextByteLength(text) > remoteAttachmentMaxBytes) {
            setStatus(
              tr`${remoteAttachmentTooLargeMessage(t("Pasted text"))} The text was kept in the composer.`,
              false,
              true,
            );
            event.preventDefault();
            composerEditor.replaceSelection(text);
            return;
          }
          if (attachmentUploadInFlight) {
            event.preventDefault();
            event.stopImmediatePropagation();
            setStatus(
              t("A long paste was rejected because an attachment upload is already in progress."),
              false,
              true,
            );
            return;
          }
          const snapshot = attachmentSelectionSnapshot();
          if (!snapshot || !composerReady) {
            event.preventDefault();
            composerEditor.replaceSelection(text);
            return;
          }
          event.preventDefault();
          event.stopImmediatePropagation();
          void attachRemoteFiles([longTextAttachmentFile(text)], {
            snapshot,
            fallbackText: text,
          });
        });
        composerInput.addEventListener("compositionstart", () => {
          composerIsComposing = true;
          updateComposerOpacityState();
        });
        composerInput.addEventListener("compositionend", () => {
          composerIsComposing = false;
          updateComposerOpacityState();
        });
        composerInput.addEventListener("focus", () => {
          hideActiveAgentInputForComposer();
          updateComposerOpacityState();
        });
        // Leaving the editor (pane/mode switch, tapping away) closes both lists.
        // Recall items commit on mousedown+preventDefault, so a pick keeps focus
        // and this never fires mid-selection.
        composerInput.addEventListener("blur", () => {
          composerKeyboardVisibleBeforeTap = false;
          composerHistoryOpen = false;
          dismissComposerAutocomplete();
          renderComposerSuggestions();
        });
        // Touch path for the #504 recall popup (ADR-0207): the first tap that raises a
        // closed soft keyboard must leave the editor unobstructed. Only a later
        // tap while viewport geometry proves the keyboard is already visible
        // opens history. If either suggestion list is already visible, the tap
        // is instead a blank-area dismissal. A pointer tap is not a keyboard
        // shortcut, so this stays outside the keybinding rule
        // (api-contracts §15.5).
        composerInput.addEventListener("pointerdown", () => {
          // Capture before the browser's default focus action can start opening
          // the keyboard and shrinking VisualViewport during this same gesture.
          composerKeyboardVisibleBeforeTap = remoteSoftKeyboardVisible();
        });
        composerInput.addEventListener("click", () => {
          const keyboardWasVisibleBeforeTap = composerKeyboardVisibleBeforeTap;
          composerKeyboardVisibleBeforeTap = false;
          if (dismissVisibleComposerSuggestions()) return;
          // Mirror the keydown guard: never surface the popup mid-IME
          // composition (a click can land before the preedit reaches the
          // draft, so the empty-draft check alone is not enough).
          if (composerIsComposing) return;
          if (!keyboardWasVisibleBeforeTap) return;
          const historyEntries = currentComposerHistoryEntries();
          if (historyEntries.length === 0) return;
          composerHistoryIndex = 0;
          composerHistoryOpen = true;
          renderComposerSuggestions();
        });
        // Send and newline are the Remote Composer keybindings on every layout
        // (ADR-0269): `composer.remote.send` (default Ctrl+Enter) and
        // `composer.remote.newline` (default Enter). A soft keyboard has no
        // Ctrl, so its Enter stays a newline and the Send button submits. IME
        // candidate confirmation (isComposing / keyCode 229) never submits.
        composerInput.addEventListener("keydown", (event) => {
          const composing =
            event.isComposing || composerIsComposing || event.keyCode === 229;
          // Recall navigation only owns unmodified keys; modifier combos stay
          // available as editor/app gestures.
          const plainKey =
            !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;

          const historyEntries = currentComposerHistoryEntries();
          const historyVisible = composerHistoryOpen && historyEntries.length > 0;
          const suggestions = currentComposerSuggestions();
          const autocompleteVisible =
            !composerAutocompleteDismissed && suggestions.length > 0;
          const activeAutocompleteIndex =
            composerAutocompleteIndex >= 0 && composerAutocompleteIndex < suggestions.length
              ? composerAutocompleteIndex
              : -1;

          // (1) While the Tab recall popup is open (empty draft, issue #504) it
          // owns navigation/commit keys so they never leak to Send.
          if (historyVisible && !composing) {
            if (event.key === "ArrowDown" || (event.key === "Tab" && !event.shiftKey)) {
              event.preventDefault();
              composerHistoryIndex = (composerHistoryIndex + 1) % historyEntries.length;
              renderComposerSuggestions();
              return;
            }
            if (event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey)) {
              event.preventDefault();
              composerHistoryIndex =
                (composerHistoryIndex - 1 + historyEntries.length) % historyEntries.length;
              renderComposerSuggestions();
              return;
            }
            if (event.key === "Enter") {
              event.preventDefault();
              commitComposerHistoryEntry(historyEntries[composerHistoryIndex]);
              return;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              composerHistoryOpen = false;
              renderComposerSuggestions();
              return;
            }
          }

          // (2) While autocomplete is open (non-empty draft, issue #505) it owns
          // Tab/Escape and, once a suggestion is navigated to, Enter/arrows. With
          // no active selection it deliberately leaves Enter alone so the Composer keys
          // still sends. This block sits BEFORE the Tab-open block so a non-empty
          // draft's Tab always accepts a suggestion, never opens the recall popup.
          if (autocompleteVisible && !composing && plainKey) {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              composerAutocompleteIndex = Math.min(
                composerAutocompleteIndex + 1,
                suggestions.length - 1
              );
              renderComposerSuggestions();
              return;
            }
            if (event.key === "ArrowUp" && activeAutocompleteIndex >= 0) {
              event.preventDefault();
              // Leaving the list at the top (0 → −1) keeps it open but reselects
              // the draft, restoring the plain send/newline keys.
              composerAutocompleteIndex = activeAutocompleteIndex - 1;
              renderComposerSuggestions();
              return;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              dismissComposerAutocomplete();
              renderComposerSuggestions();
              return;
            }
            if (event.key === "Tab") {
              // Accept the active suggestion, or the top one if none is active —
              // the "type a prefix, Tab to complete" gesture.
              event.preventDefault();
              event.stopPropagation();
              commitComposerAutocompleteEntry(
                suggestions[activeAutocompleteIndex >= 0 ? activeAutocompleteIndex : 0]
              );
              return;
            }
            if (event.key === "Enter" && activeAutocompleteIndex >= 0) {
              event.preventDefault();
              commitComposerAutocompleteEntry(suggestions[activeAutocompleteIndex]);
              return;
            }
          }

          // (3) Tab on an empty, focused draft opens the recall popup instead of
          // forwarding \t (which has no text to complete). This is composer-local
          // UI navigation, not a global shortcut (api-contracts §15.5).
          if (
            !historyVisible &&
            !composing &&
            plainKey &&
            event.key === "Tab" &&
            historyEntries.length > 0
          ) {
            event.preventDefault();
            event.stopPropagation();
            composerHistoryIndex = 0;
            composerHistoryOpen = true;
            renderComposerSuggestions();
            return;
          }

          // (4) Send / newline follow the Remote Composer keybindings whatever
          // the layout (ADR-0269). IME candidate confirmation never submits.
          if (composing) return;
          if (remoteKeybindingMatches(event, "composer.remote.send")) {
            event.preventDefault();
            commitComposer();
            return;
          }
          if (remoteKeybindingMatches(event, "composer.remote.newline")) {
            // Enter / Shift+Enter already insert through the editor's own
            // beforeinput path; any other combo (e.g. Ctrl+J) inserts here.
            if (editorInsertsNewline(event)) return;
            event.preventDefault();
            composerEditor.replaceSelection("\n");
          }
        });
        composerSendButton.addEventListener("click", () => {
          commitComposer();
          focusCurrentInputSurface();
        });
        // Revealing the special-key toolbar must not blur the input surface and
        // drop the keyboard (#482) — showing keys should keep the keyboard up.
        keepInputSurfaceFocus(keyBarToggleButton);
        keyBarToggleButton.addEventListener("click", () => setKeyBarVisible(keyBar.hidden));
        // Auto-claim on load when autoConnect=1 is present. This is NOT gated on
        // localAppMode so the cloud dashboard flow (external browser) also grabs
        // control on connect — one fewer click. The remote-control enable toggle
        // still governs: if control is not allowed the claim fails and we stay an
        // observer with a status hint (no hard error). No input focus: this
        // claim runs outside a user gesture, so focusing would strand DOM focus
        // without a soft keyboard and flip the Keyboard toggle's first tap into
        // a dismiss.
        if (autoConnectMode && (androidE2eMode || token())) {
          setTimeout(
            () => connect({ focusInput: false }).catch((err) => setStatus(err.message, true)),
            0,
          );
        }
        // pagehide (not beforeunload) is the only teardown event mobile
        // browsers fire reliably, and it also covers bfcache entry.
        window.addEventListener("pagehide", releaseLeaseOnPageHide);
        // The mirror of the pagehide release: coming back re-claims. Three signals
        // for the same moment — a tab switch (visibilitychange), a bfcache restore
        // that fires no visibilitychange (pageshow), and a network that returns
        // while the page is already open (online).
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") {
            resumeControlOnReturn();
            // The poll skipped every tick while hidden, so the first thing a
            // returning viewer would otherwise see is the capture it left.
            refreshWidgetsNow();
          } else cancelAutoConnectRetry();
        });
        window.addEventListener("pageshow", () => resumeControlOnReturn());
        window.addEventListener("online", () => resumeControlOnReturn());
        // A bfcache restore resumes this same document: reclaim the stashed
        // capability so it is back in memory only, out of any clone's reach.
        window.addEventListener("pageshow", (event) => {
          if (!event.persisted) return;
          const stashed = consumeStashedResumeToken();
          if (stashed) resumeToken = stashed;
        });
        window.addEventListener("beforeunload", () => {
          if (pcUpdatePollTimer) clearTimeout(pcUpdatePollTimer);
          cancelAttachmentUpload();
          stopSocket();
          stopHeartbeat();
          stopInputFlush();
          if (resizeObserver) resizeObserver.disconnect();
          if (composerResizeObserver) composerResizeObserver.disconnect();
          window.removeEventListener("resize", syncRemoteViewportHeight);
          remoteVisualViewport?.removeEventListener("resize", syncRemoteViewportHeight);
          terminalHost.removeEventListener("pointerdown", handlePathLinkPointerDown, true);
          terminalHost.removeEventListener("mousemove", handlePathLinkMouseMove);
          window.removeEventListener("pointerup", handlePathLinkPointerUp, true);
          window.removeEventListener("pointercancel", handlePathLinkPointerCancel, true);
          window.removeEventListener("pointerdown", handleLinkChipOutsidePointerDown, true);
          window.removeEventListener("keydown", handleLinkChipKeyDown, true);
          window.removeEventListener("keydown", handleRemoteShortcutKeyDown, true);
          window.removeEventListener("keydown", restorePhysicalKeyboardFocusForTyping, true);
          window.removeEventListener("keyup", handleRemoteNavigationKey, true);
          window.removeEventListener("pageshow", refreshPhysicalKeyboard);
          clearPathLinkSelection();
          closeFileViewer();
          closeRemoteGithubView();
        });
      })();
