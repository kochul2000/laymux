/**
 * Tauri IPC mock for Playwright e2e tests.
 * Injected via page.addInitScript() before the app loads.
 * Simulates __TAURI_INTERNALS__ so @tauri-apps/api works without the Rust backend.
 */
export const TAURI_MOCK_SCRIPT = `
(function() {
  var cbId = 0;
  var callbacks = {};
  var eventListeners = {};
  var checkpointRevision = 0;
  var localSession = null;
  var emptyOutputGeometry = { revision: 0, cols: 80, rows: 24 };

  var SETTINGS_DATA = {
    appearance: { themeId: 'catppuccin-mocha', font: { face: 'Consolas', size: 14, weight: 'normal' } },
    defaultProfile: 'PowerShell',
    // Legacy view-switch/grid fixtures explicitly exercise empty split panes.
    // The product default (true) is covered by settings-store/profile tests.
    terminal: { inheritProfileOnSplit: false },
    controlBar: { hoverIdleSeconds: 2, defaultMode: 'hover' },
    profiles: [
      { name: 'PowerShell', commandLine: 'powershell.exe', colorScheme: '', startingDirectory: '', hidden: false },
      { name: 'WSL', commandLine: 'wsl.exe', colorScheme: '', startingDirectory: '', hidden: false },
    ],
    colorSchemes: [],
    keybindings: [],
    layouts: [
      {
        id: 'default-layout',
        name: 'Default',
        panes: [{ x: 0, y: 0, w: 1, h: 1, viewType: 'TerminalView' }],
      },
      {
        id: 'dev-split',
        name: 'Dev Split',
        panes: [
          { x: 0, y: 0, w: 1, h: 0.6, viewType: 'TerminalView' },
          { x: 0, y: 0.6, w: 0.5, h: 0.4, viewType: 'TerminalView' },
          { x: 0.5, y: 0.6, w: 0.5, h: 0.4, viewType: 'TerminalView' },
        ],
      },
    ],
    workspaces: [
      {
        id: 'ws-default',
        name: 'Default',
        panes: [
          { id: 'pane-e2e-1', x: 0, y: 0, w: 1, h: 1, view: { type: 'TerminalView', profile: 'PowerShell', syncGroup: 'ws-default' } },
        ],
      },
    ],
    docks: [
      { position: 'left', activeView: 'WorkspaceSelectorView', views: ['WorkspaceSelectorView', 'SettingsView'], visible: true },
      { position: 'right', activeView: null, views: [], visible: true },
      { position: 'top', activeView: null, views: [], visible: true },
      { position: 'bottom', activeView: null, views: [], visible: true },
    ],
  };

  // Mock for @tauri-apps/api/event internals (used by _unlisten)
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: function(_event, _eventId) {
      // no-op: event cleanup handled by invoke('plugin:event|unlisten')
    }
  };

  window.__TAURI_INTERNALS__ = {
    transformCallback: function(callback, once) {
      var id = ++cbId;
      callbacks[id] = function(payload) {
        callback(payload);
        if (once) delete callbacks[id];
      };
      return id;
    },

    unregisterCallback: function(id) {
      delete callbacks[id];
    },

    invoke: function(cmd, args, options) {
      // Event system
      if (cmd === 'plugin:event|listen') {
        var event = args.event;
        var handler = args.handler;
        if (!eventListeners[event]) eventListeners[event] = [];
        if (callbacks[handler]) {
          eventListeners[event].push({ id: handler, fn: callbacks[handler] });
        }
        return Promise.resolve(handler);
      }
      if (cmd === 'plugin:event|unlisten') {
        var ev = args.event;
        var eid = args.eventId;
        if (eventListeners[ev]) {
          eventListeners[ev] = eventListeners[ev].filter(function(l) { return l.id !== eid; });
        }
        return Promise.resolve();
      }
      if (cmd === 'plugin:event|emit' || cmd === 'plugin:event|emit_to') {
        return Promise.resolve();
      }

      // App commands
      switch (cmd) {
        // The read-only startup audit has no installed hooks in this fixture.
        case 'get_agent_hook_updates':
          return { targets: [], errors: [] };
        case 'load_settings':
          return Promise.resolve(SETTINGS_DATA);

        case 'load_settings_validated':
          return Promise.resolve({ status: 'ok', settings: SETTINGS_DATA, warnings: [] });

        case 'save_settings':
          return Promise.resolve(undefined);

        case 'save_session_checkpoint':
          localSession = args.snapshot;
          return Promise.resolve({ revision: ++checkpointRevision, needsRetry: false, unresolvedTerminalIds: [], snapshot: localSession });

        case 'load_session_checkpoint':
          return Promise.resolve(localSession);

        // No daemon receipt is available in the browser fixture.
        case 'capture_session_checkpoint_receipt':
          return Promise.resolve(null);

        // Terminal lookups return maps even before any runtime data is known.
        case 'get_terminal_cwds':
        case 'get_terminal_states':
        case 'get_terminal_session_attributions':
        case 'load_terminal_display_contexts':
          return Promise.resolve({});

        case 'list_system_monospace_fonts':
          return Promise.resolve([]);

        // Same idle V2 stream as the TerminalView fixture. No PTY bytes are produced.
        case 'attach_terminal_output':
          return Promise.resolve({
            state: {
              version: 1, generation: 1,
              snapshotStartSeq: 0, snapshotSeq: 0, sourceStartSeq: 0, sourceSeq: 0,
              snapshotKind: 'raw', protocolRevision: 0,
              modes: { bracketedPaste: false },
              geometry: emptyOutputGeometry,
            },
            snapshot: [],
            flowControl: { token: 'mock-' + args.id, windowBytes: 524288 },
          });
        case 'acknowledge_terminal_output':
          return Promise.resolve(args.generation === 1 && args.token === 'mock-' + args.id && args.seq === 0);
        case 'resume_terminal_output':
          // An idle ring still bridges its current frontier. Null forces a full reattach.
          if (args.generation !== 1 || args.seq !== 0) return Promise.resolve(null);
          return Promise.resolve({
            generation: 1, seqStart: 0, seqEnd: 0, data: [], geometry: emptyOutputGeometry,
          });

        case 'create_terminal_session':
          return Promise.resolve({
            id: (args && args.id) || 'mock-terminal',
            title: 'Mock Terminal',
            config: {
              profile: (args && args.profile) || 'PowerShell',
              cols: 80, rows: 24,
              sync_group: (args && args.syncGroup) || '',
              env: [],
            },
          });

        case 'write_to_terminal':
        case 'resize_terminal':
        case 'close_terminal_session':
        case 'send_os_notification':
          return Promise.resolve(undefined);

        case 'get_sync_group_terminals':
          return Promise.resolve([]);

        // A CWD event reaches every mounted FileExplorerView, which then lists
        // the new directory. Without a listing shaped like the real one it
        // renders against null and takes the whole app down with it.
        case 'list_directory':
          return Promise.resolve([]);

        // A narrow viewport auto-opens the remote access panel, which maps over
        // the candidate list. The default null takes the whole app down before
        // any narrow-width assertion can run.
        case 'get_remote_host_candidates':
          return Promise.resolve([]);

        case 'handle_ide_message':
          return Promise.resolve({ success: true, data: null, error: null });

        case 'get_listening_ports':
          return Promise.resolve([
            { port: 3000, pid: 1234, process_name: 'node' },
            { port: 8080, pid: 5678, process_name: 'java' },
          ]);

        case 'get_git_branch':
          return Promise.resolve('main');

        // Enough rows that the list scrolls inside a pane, which is what makes
        // the row menu's placement observable at all.
        case 'get_github_repo_snapshot':
          var issues = [];
          for (var n = 1; n <= 30; n++) {
            issues.push({
              number: n,
              title: 'Issue number ' + n,
              author: 'kochul2000',
              url: 'https://github.com/owner/repo/issues/' + n,
              updatedAt: '2026-08-01T00:00:00Z',
              labels: [],
              isDraft: false,
            });
          }
          return Promise.resolve({
            status: { type: 'ready' },
            repo: 'owner/repo',
            repoUrl: 'https://github.com/owner/repo',
            issues: issues,
            pulls: [],
            fetchedAtMs: 1,
          });

        case 'run_github_item_action':
          return Promise.resolve(undefined);

        case 'get_automation_info':
          return Promise.resolve({ port: 19280, key: 'mock-key' });

        case 'get_automation_server_status':
        case 'retry_automation_server':
          return Promise.resolve({ phase: 'running', port: 19281, error: null, revision: 1 });

        case 'load_terminal_output_cache':
          // Return test cache data if configured, otherwise empty
          return Promise.resolve(window.__testCacheData || '');

        case 'save_terminal_output_cache':
        case 'clean_terminal_output_cache':
        case 'load_window_geometry':
        case 'save_window_geometry':
        case 'load_memo':
          return Promise.resolve('');
        case 'mark_claude_terminal':
        case 'mark_notifications_read':
        case 'set_terminal_cwd_send':
        case 'set_terminal_cwd_receive':
        case 'update_terminal_sync_group':
        case 'record_frontend_log':
        case 'record_terminal_input_echo':
          return Promise.resolve(null);

        case 'export_diagnostics':
          return Promise.resolve({
            path: 'C:/mock/diagnostics/laymux-diagnostics-20261225-000000.zip',
            files: 4,
          });

        default:
          console.warn('[tauri-mock] Unknown command:', cmd, args);
          return Promise.resolve(null);
      }
    },

    convertFileSrc: function(filePath) { return filePath; },
    metadata: { currentWebview: { label: 'main' }, currentWindow: { label: 'main' } },
  };

  // Expose emit function for tests to simulate backend events
  window.__tauriMockEmit = function(eventName, payload) {
    var listeners = eventListeners[eventName] || [];
    for (var i = 0; i < listeners.length; i++) {
      listeners[i].fn({ event: eventName, id: listeners[i].id, payload: payload });
    }
  };
})();
`;
