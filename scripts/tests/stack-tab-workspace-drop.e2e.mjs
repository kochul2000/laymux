// 기능 워크트리의 dev WebView에서 실제 포인터로 스택 이동 단위를 검증한다.
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../../ui/node_modules/playwright-core/index.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
async function api(route, method = "GET", body) {
  const response = await fetch("http://127.0.0.1:19281/api/v1" + route, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  return result;
}
const { instance } = await api("/health");
assert.equal(instance.buildKind, "dev");
assert.equal(path.resolve(root), path.resolve(instance.worktreeRoot));
const browser = await chromium.connectOverCDP(
  process.env.LAYMUX_FOCUS_CDP ?? "http://127.0.0.1:9339",
);
const page = browser
  .contexts()
  .flatMap((c) => c.pages())
  .find((p) => p.url() === "http://localhost:1420/");
assert.ok(page);
const original = (await api("/workspaces/active")).workspace.id;
const created = [];
async function workspace(name) {
  const { workspace } = await api("/workspaces", "POST", { name });
  created.push(workspace.id);
  return workspace.id;
}

async function drag(handle, anchor, placement) {
  await handle.scrollIntoViewIfNeeded();
  const from = await handle.boundingBox();
  const to = await anchor.boundingBox();
  assert.ok(from && to);
  const startX = from.x + from.width / 2;
  const startY = from.y + from.height / 2;
  const x = to.x + to.width / 2;
  const y =
    to.y +
    (placement === "before"
      ? 2
      : placement === "after"
        ? to.height - 2
        : to.height / 2);
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 8, startY, { steps: 4 });
  await page.mouse.move(x, y, { steps: 18 });
  await page.mouse.move(x + 1, y);
  await anchor
    .locator('[data-pane-drop="' + placement + '"]')
    .waitFor({ timeout: 5000 });
  await page.mouse.up();
  await page.waitForFunction(() => !document.querySelector("[data-pane-drop]"));
}
try {
  const src = await workspace("스택 드래그 검증");
  const dst = await workspace("드롭 목적지");
  await api("/workspaces/active", "POST", { id: src });
  const initial = (await api("/workspaces/active")).workspace.panes[0];
  const layers = [initial.id];
  for (const viewType of ["MemoView", "MemoView", "TerminalView"]) {
    const { newPane } = await api("/panes/stack", "POST", {
      paneId: initial.id,
      viewType,
    });
    layers.push(newPane.id);
  }
  const anchor = page.getByTestId("workspace-item-" + dst);
  const state = () => api("/workspaces");
  const ids = (ws) => ws.panes.map((p) => p.id);
  const tabs = (ws) => ids(ws).filter((id) => layers.includes(id));
  const currentTabs = async () =>
    tabs((await api("/workspaces/active")).workspace);
  const slot = page.getByTestId("workspace-pane-0");
  const activeTab = layers.at(-1);
  const host = await page
    .getByTestId("terminal-xterm-host-terminal-" + activeTab)
    .elementHandle({ timeout: 15000 });

  // 눌러 활성화하지 않고 첫 제목을 그대로 끈다. 원래 슬롯과 같은 ID인 탭이다.
  await drag(
    slot
      .getByTestId("pane-stack-tab-" + initial.id)
      .locator(".pane-stack-tab-title"),
    anchor,
    "into",
  );
  assert.deepEqual(await currentTabs(), layers.slice(1));
  assert.deepEqual(
    tabs((await state()).workspaces.find((ws) => ws.id === dst)),
    [initial.id],
  );

  await drag(slot.getByTestId("pane-control-drag-tab"), anchor, "before");
  const afterOne = await state();
  const solo = afterOne.workspaces.find((ws) => ids(ws).includes(activeTab));
  assert.ok(solo);
  created.push(solo.id);
  assert.deepEqual(ids(solo), [activeTab]);
  assert.equal(
    afterOne.workspaceDisplayOrder.indexOf(solo.id) + 1,
    afterOne.workspaceDisplayOrder.indexOf(dst),
  );
  assert.deepEqual(await currentTabs(), layers.slice(1, 3));
  assert.ok(await host.evaluate((el) => el.isConnected));

  await drag(slot.getByTestId("pane-stack-drag-all"), anchor, "after");
  const afterAll = await state();
  const entire = afterAll.workspaces.find((ws) => ids(ws).includes(layers[1]));
  assert.ok(entire);
  created.push(entire.id);
  assert.deepEqual(ids(entire), layers.slice(1, 3));
  assert.equal(entire.panes[0].slotId, entire.panes[1].slotId);
  assert.equal(
    afterAll.workspaceDisplayOrder.indexOf(entire.id),
    afterAll.workspaceDisplayOrder.indexOf(dst) + 1,
  );
  assert.deepEqual(await currentTabs(), []);
  console.log(
    "실제 탭 제목·현재 탭 그립·전체 스택 핸들 드롭과 터미널 DOM 보존 통과",
  );
} finally {
  await page.mouse.up().catch(() => {});
  await api("/workspaces/active", "POST", { id: original });
  for (const id of created.reverse()) await api("/workspaces/" + id, "DELETE");
  await browser.close();
}
