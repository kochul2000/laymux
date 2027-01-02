// 격리 dev의 실제 Codex를 검증한다. 모델 요청과 앱 종료는 하지 않는다.
// LAYMUX_CODEX_WORKSPACE, LAYMUX_CODEX_HOMES={terminalId:{root,distro}},
// LAYMUX_DEV_URL(기본 1439), LAYMUX_CDP_URL(기본 9342)을 지정한다.
// LAYMUX_EXPECT_NO_HOOKS=1이면 새 훅 없는 resume도 검증한다.
import { connectDevPage } from "./dev-cdp.mjs";
import { codexCloseFixture } from "./codex-close-fixture.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import os from "node:os";

const workspace = process.env.LAYMUX_CODEX_WORKSPACE;
const homes = JSON.parse(process.env.LAYMUX_CODEX_HOMES || "{}");
assert.ok(
  workspace && Object.keys(homes).length,
  "격리 workspace와 CODEX_HOME을 지정한다",
);
const base = "http://127.0.0.1:19281/api/v1";
async function api(route, body) {
  const response = await fetch(base + route, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  assert.ok(response.ok && data.success !== false, JSON.stringify(data));
  return data;
}
const health = await api("/health");
assert.equal(health.instance.buildKind, "dev");
assert.equal(
  health.instance.worktreeRoot.toLowerCase(),
  path.resolve(".").toLowerCase(),
);
assert.equal(
  health.instance.gitBranch,
  execFileSync("git", ["branch", "--show-current"], {
    windowsHide: true,
    encoding: "utf8",
  }).trim(),
);
const page = await connectDevPage(
  process.env.LAYMUX_CDP_URL || "http://127.0.0.1:9342",
  process.env.LAYMUX_DEV_URL || "http://localhost:1439",
);
assert.ok(page, "dev WebView가 필요하다");
const terminals = (await api("/terminals")).instances.filter(
  (t) => t.workspaceId === workspace,
);
const ids = Object.keys(homes);
const { invoke, mode, checkAutomaticSave, checkClose } = codexCloseFixture(
  page,
  workspace,
  ids,
);
const original = await invoke("load_settings");
const manage = (id, operation) =>
  api("/agent-hooks/manage", {
    provider: "codex",
    configDir: homes[id].root,
    distro: homes[id].distro,
    operation,
  });
for (const id of ids) {
  assert.ok(
    terminals.some((t) => t.id === id),
    "사용자 terminal은 다루지 않는다",
  );
  const home = homes[id].root.replaceAll("\\", "/").toLowerCase();
  assert.ok(
    home.startsWith(
      homes[id].distro
        ? "/tmp/laymux-"
        : os.tmpdir().replaceAll("\\", "/").toLowerCase() + "/laymux-codex",
    ) ||
      (!homes[id].distro && /^[a-z]:\/(?:lm|laymux)-codex-[^/]+$/.test(home)),
  );
}
const results = [];
try {
  await api("/workspaces/active", { id: workspace });
  await mode("hooks");
  const sessions = await invoke("get_terminal_session_attributions");
  const observations = (await api("/agent-hooks/connections")).data;
  for (const id of ids) {
    assert.equal(sessions[id]?.provider, "codex");
    assert.equal(sessions[id]?.state, "identified");
    if (process.env.LAYMUX_EXPECT_NO_HOOKS === "1")
      assert.ok(
        !observations.some(
          (o) =>
            o.sessionId === sessions[id].sessionId && o.event !== "SessionEnd",
        ),
        "새 훅이 없는 resume를 재현해야 한다",
      );
  }
  const expected = ids.map((id) => sessions[id].sessionId);
  assert.ok(expected.every(Boolean), "복원한 대화 ID가 필요하다");
  await checkAutomaticSave(expected);
  const started = performance.now();
  const committed = await checkClose(expected);
  const checkpointMs = Math.round(performance.now() - started);
  results.push(
    `복원한 대화가 입력 없이 자동 저장되고 종료 저장도 완료됐다 (리비전 ${committed.checkpointCommitId}, ${checkpointMs}ms)`,
  );
  for (const id of ids) {
    try {
      await checkClose(expected, () => manage(id, "remove"));
      await checkClose(expected);
    } finally {
      await manage(id, "install");
    }
  }
  results.push("설치 파일을 제거해도 복원된 대화 ID가 유지된다");
  await mode("heuristic");
  await checkClose();
  results.push("휴리스틱 모드에서도 터미널 입력이 발생하지 않는다");
  console.log(
    JSON.stringify(
      {
        results,
        sessions: ids.map((id) => ({
          terminalId: id,
          distro: homes[id].distro,
          sessionId: sessions[id].sessionId,
        })),
      },
      null,
      2,
    ),
  );
} finally {
  await mode(original.codex.stateDetection);
  await page.close();
}
