// 실제 빈 Codex가 실행 중인 격리 dev에서만 실행한다. 모델 요청·앱 종료는 하지 않는다.
// LAYMUX_CODEX_WORKSPACE, LAYMUX_CDP_URL(기본 9342), LAYMUX_DEV_URL(기본 1420).
// node scripts/tests/codex-empty-close.e2e.mjs [--delay-ms=26000]
import assert from "node:assert/strict";
import path from "node:path";
import { connectDevPage } from "./dev-cdp.mjs";

const workspace = process.env.LAYMUX_CODEX_WORKSPACE;
assert.ok(workspace, "격리 workspace ID를 지정한다");
const delayMs = Number(
  process.argv.find((arg) => arg.startsWith("--delay-ms="))?.split("=")[1] ??
    26000,
);
assert.ok(Number.isFinite(delayMs) && delayMs >= 0 && delayMs <= 35000);
const health = await (
  await fetch("http://127.0.0.1:19281/api/v1/health")
).json();
assert.equal(health.instance.buildKind, "dev");
assert.equal(
  health.instance.worktreeRoot.toLowerCase(),
  path.resolve(".").toLowerCase(),
);
const page = await connectDevPage(
  process.env.LAYMUX_CDP_URL || "http://127.0.0.1:9342",
  process.env.LAYMUX_DEV_URL || "http://localhost:1420",
);
try {
  const result = await page.evaluate(
    async ({ workspace, delayMs }) => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const { useWorkspaceStore } =
        await import("/src/stores/workspace-store.ts");
      const spaces = useWorkspaceStore.getState().workspaces;
      if (
        !spaces.length ||
        !spaces.every((w) => w.name.startsWith("laymux-codex-empty"))
      )
        throw Error("격리 검증 workspace만 허용한다");
      const target = spaces.find((w) => w.id === workspace);
      if (!target) throw Error("검증 workspace가 없다");
      const ids = target.panes.flatMap((p) =>
        p.layers
          .filter((l) => l.view.type === "TerminalView")
          .map((l) => `terminal-${l.id}`),
      );
      const { flushSessionCheckpoint } =
        await import("/src/lib/persist-session.ts");
      const before = await invoke("get_terminal_session_attributions");
      const unresolved = ids.filter((id) =>
        ["activeButUnidentified", "unknown"].includes(before[id]?.state),
      );
      if (!unresolved.length) throw Error("미확인 상태의 빈 대화가 필요하다");
      await invoke("begin_app_close", { interruptTerminals: false });
      try {
        const { token } = await invoke("begin_close_checkpoint");
        let committed = false;
        try {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          const saved = await flushSessionCheckpoint({ reason: "close" });
          committed = true;
          return {
            unresolved,
            revision: saved.checkpointCommitId,
            retry: saved.needsRetry,
          };
        } finally {
          await invoke("finish_close_checkpoint", { token, committed });
        }
      } finally {
        await invoke("cancel_app_close");
      }
    },
    { workspace, delayMs },
  );
  assert.ok(result.revision > 0);
  assert.equal(result.retry, true);
  console.log(
    "미확인 대화가 있어도 레이아웃을 저장하고 종료를 승인함",
    result.revision,
  );
} finally {
  page.close();
}
