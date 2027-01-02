// 실제 Codex를 띄운 격리 dev workspace에서 실행한다. release에는 연결하지 않는다.
// LAYMUX_CODEX_WORKSPACE, LAYMUX_DEV_URL, LAYMUX_CDP_URL을 지정한다.
// 각 CLI는 /tmp/laymux-codex* 또는 OS temp/laymux-codex* CODEX_HOME을 사용하고
// 훅을 신뢰한 뒤 한 번의 응답을 완료해야 한다. 사용자 CLI에 실행하지 않는다.
import { connectDevPage } from "./dev-cdp.mjs";
import { codexCloseFixture } from "./codex-close-fixture.mjs";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

const base = "http://127.0.0.1:19281/api/v1";
const workspace = process.env.LAYMUX_CODEX_WORKSPACE;
assert.ok(workspace, "격리 dev workspace ID를 지정해야 한다");
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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
  health.instance.worktreeRoot.replaceAll("\\", "/").toLowerCase(),
  path.resolve(".").replaceAll("\\", "/").toLowerCase(),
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
const terminals = (await api("/terminals")).instances.filter(
  (t) => t.workspaceId === workspace,
);
const ids = terminals.map((t) => t.id);
const { invoke, mode, checkAutomaticSave, checkClose } = codexCloseFixture(
  page,
  workspace,
  ids,
);
const originalSettings = await invoke("load_settings");
const connections = (await api("/agent-hooks/connections")).data.filter((c) =>
  ids.includes(c.terminalId),
);
assert.equal(
  connections.length,
  2,
  "Windows와 WSL Codex의 실제 훅 수신이 필요하다",
);
assert.ok(connections.some((c) => c.distro === null));
assert.ok(connections.some((c) => c.distro !== null));
for (const c of connections) {
  const normalized = c.configDir.replaceAll("\\", "/").toLowerCase();
  const temp = os.tmpdir().replaceAll("\\", "/").toLowerCase();
  assert.ok(
    normalized.startsWith(
      c.distro ? "/tmp/laymux-codex" : temp + "/laymux-codex",
    ),
  );
  assert.equal(c.event, "Stop");
}
const manage = (c, operation) =>
  api("/agent-hooks/manage", {
    provider: "codex",
    configDir: c.configDir,
    distro: c.distro,
    operation,
  });
const expected = ids.map(
  (id) => connections.find((c) => c.terminalId === id)?.sessionId,
);
assert.ok(expected.every(Boolean), "각 테스트 터미널의 대화 ID가 필요하다");
const results = [];
try {
  await api("/workspaces/active", { id: workspace });
  await mode("hooks");
  await checkAutomaticSave(expected);
  await checkClose(expected);
  results.push(
    "Windows와 WSL의 훅 대화가 자동 저장되며 종료 확인 중 입력이 없다",
  );

  // phase 기한 경과와 다른 대화 수신 뒤에도 lifecycle 메타데이터를 유지한다.
  const newest = Math.max(...connections.map((c) => c.receivedAtMs));
  const remaining = Math.max(0, newest + 61_000 - Date.now());
  if (remaining) await pause(Math.min(remaining, 30_000));
  if (newest + 61_000 > Date.now()) await pause(newest + 61_000 - Date.now());
  await api("/agent-hooks/events", {
    terminalId: "lifecycle-unrelated",
    token: "fixture",
    provider: "codex",
    sessionId: "00000000-0000-4000-8000-000000000001",
    event: "Stop",
    emittedAtMs: Date.now(),
    ancestors: [],
    distro: null,
    configDir: connections.find((c) => c.distro === null).configDir,
  });
  await checkClose(expected);
  results.push(
    "작업 상태가 만료되고 무관한 훅이 도착해도 대화 귀속이 유지된다",
  );

  for (const c of connections) {
    try {
      await checkClose(expected, () => manage(c, "remove"));
      await checkClose(expected);
    } finally {
      await manage(c, "install");
    }
  }
  results.push("현재 대화는 훅 설치 파일을 제거해도 유효하다");

  await mode("heuristic");
  await checkClose();
  results.push("휴리스틱 모드에서도 입력 없이 종료 저장을 마친다");
  console.log(JSON.stringify({ results }, null, 2));
} finally {
  await mode(originalSettings.codex.stateDetection);
  await page.close();
}
