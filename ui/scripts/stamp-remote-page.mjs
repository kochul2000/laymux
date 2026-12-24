// Prepends the generated-file banner to the minified Remote page artifacts
// (ADR-0169). Runs after `vite build --config vite.remote-page.config.ts`
// because the minifier strips banner comments from the bundle itself.
import { createHash } from "crypto";
import { readFileSync, writeFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(SCRIPT_DIR, "../../src-tauri/src/remote_server/assets");
const REMOTE_ICONS_SOURCE = path.resolve(SCRIPT_DIR, "../src/remote/remote-icons.js");
const REMOTE_SETTINGS_SOURCE = path.resolve(SCRIPT_DIR, "../src/remote/remote-settings-mcp.js");
const REMOTE_SETTINGS_SCHEMA = path.resolve(
  SCRIPT_DIR,
  "../src/remote/remote-settings-schema.json",
);
const CODEX_TRANSCRIPT_WHEEL_SOURCE = path.resolve(
  SCRIPT_DIR,
  "../src/lib/codex-transcript-wheel.ts",
);
const PACKAGE_LOCK = JSON.parse(readFileSync(path.resolve(SCRIPT_DIR, "../package-lock.json")));

const fileHash = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 16);

const assetSourceHash = (file) => fileHash(path.join(ASSETS_DIR, file));

const packageInputHash = (packageName) => {
  const input = PACKAGE_LOCK.packages?.[`node_modules/${packageName}`];
  if (!input?.version || !input?.integrity) {
    throw new Error(`Missing lockfile identity for ${packageName}`);
  }
  return createHash("sha256")
    .update(JSON.stringify([input.version, input.resolved, input.integrity]))
    .digest("hex")
    .slice(0, 16);
};

const lines = [
  "GENERATED FILE - DO NOT EDIT.",
  `Pane-controls-SHA256: ${fileHash(path.resolve(SCRIPT_DIR, "../src/remote/remote-pane-controls.js"))}`,
  "Sources: src-tauri/src/remote_server/assets/remote-app.{js,css} + ui/src/remote/{composer-editor,remote-icons}.js + ui/src/lib/{codex-transcript-wheel,keybinding-core}.ts + lucide package-lock identity",
  "Rebuild: cd ui && npm run build:remote-page",
  `Source-SHA256: remote-app.js=${assetSourceHash("remote-app.js")} remote-app.css=${assetSourceHash("remote-app.css")} remote-icons.js=${fileHash(REMOTE_ICONS_SOURCE)} file-kind-icon.ts=${fileHash(path.resolve(SCRIPT_DIR, "../src/lib/file-kind-icon.ts"))} task-status-glyph.ts=${fileHash(path.resolve(SCRIPT_DIR, "../src/lib/task-status-glyph.ts"))} codex-transcript-wheel.ts=${fileHash(CODEX_TRANSCRIPT_WHEEL_SOURCE)} path-link-lines.ts=${fileHash(path.resolve(SCRIPT_DIR, "../src/lib/path-link-lines.ts"))} terminal-cell-map.ts=${fileHash(path.resolve(SCRIPT_DIR, "../src/lib/terminal-cell-map.ts"))} composer-editor.js=${fileHash(path.resolve(SCRIPT_DIR, "../src/remote/composer-editor.js"))} remote-settings-mcp.js=${fileHash(REMOTE_SETTINGS_SOURCE)} remote-settings-schema.json=${fileHash(REMOTE_SETTINGS_SCHEMA)} remote-memo.js=${fileHash(path.resolve(SCRIPT_DIR, "../src/remote/remote-memo.js"))} remote-tool-swipe.js=${fileHash(path.resolve(SCRIPT_DIR, "../src/remote/remote-tool-swipe.js"))} remote-workspace-manager.js=${fileHash(path.resolve(SCRIPT_DIR, "../src/remote/remote-workspace-manager.js"))} remote-workspace-close-toasts.js=${fileHash(path.resolve(SCRIPT_DIR, "../src/remote/remote-workspace-close-toasts.js"))} workspace-close-timing.ts=${fileHash(path.resolve(SCRIPT_DIR, "../src/lib/workspace-close-timing.ts"))} memo-document.ts=${fileHash(path.resolve(SCRIPT_DIR, "../src/lib/memo-document.ts"))} keybinding-core.ts=${fileHash(path.resolve(SCRIPT_DIR, "../src/lib/keybinding-core.ts"))} lucide-package=${packageInputHash("lucide")}`,
  `Keyboard-SHA256: ${fileHash(path.resolve(SCRIPT_DIR, "../src/remote/remote-keyboard.js"))}`,
  `Resume-SHA256: ${["remote/remote-agent-resume.ts", "lib/agent-resume-link.ts", "lib/agent-command.ts", "lib/pane-link.ts", "lib/pane-link-provider.ts", "remote/remote-pane-links.ts", "lib/terminal-url.ts"].map((file) => `${file}=${fileHash(path.resolve(SCRIPT_DIR, "../src", file))}`).join(" ")}`,
  `Worktrees-SHA256: ${["remote/remote-worktrees.js", "lib/worktree-presentation.ts", "lib/worktree-display.ts"].map((file) => `${file}=${fileHash(path.resolve(SCRIPT_DIR, "../src", file))}`).join(" ")}`,
  `View-instance-SHA256: ${fileHash(path.resolve(SCRIPT_DIR, "../src/lib/view-instance-id.ts"))}`,
  `I18n-SHA256: ${["remote/remote-i18n.js", "remote/remote-messages.json", "i18n/resolve-language.ts", "lib/lifecycle-progress.ts"].map((file) => `${file}=${fileHash(path.resolve(SCRIPT_DIR, "../src", file))}`).join(" ")}`,
  `Github-ref-SHA256: ${fileHash(path.resolve(SCRIPT_DIR, "../src/lib/github-ref.ts"))}`,
  `Path-link-detect-SHA256: ${fileHash(path.resolve(SCRIPT_DIR, "../src/lib/path-link-detect.ts"))}`,
  "Drift from the sources is caught by ui/src/remote/remote-page-bundle.test.ts",
];

const stamp = (file, banner) => {
  const target = path.join(ASSETS_DIR, file);
  writeFileSync(target, banner + "\n" + readFileSync(target, "utf8"));
};

stamp("remote-app.min.js", lines.map((line) => `// ${line}`).join("\n"));
stamp("remote-app.min.css", `/*\n${lines.map((line) => ` * ${line}`).join("\n")}\n */`);
console.log("stamped remote-app.min.{js,css}");
