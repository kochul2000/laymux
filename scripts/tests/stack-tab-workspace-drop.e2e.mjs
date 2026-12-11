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
  assert.ok(response.ok && result.success !== false, JSON.stringify(result));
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

async function drag(handle, anchor, placement, unit) {
  await handle.scrollIntoViewIfNeeded();
  // 목록이 길면 목적지가 화면 밖이므로 드래그 전에 보이게 한다.
  await anchor.scrollIntoViewIfNeeded();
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
  // 놓을 곳 문구가 드래그를 시작한 단위를 말한다(ADR-0392).
  await anchor
    .locator(
      '[data-pane-drop-hint="' + placement + '"][data-unit="' + unit + '"]',
    )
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
  for (const viewType of [
    "MemoView",
    "TerminalView",
    "MemoView",
    "TerminalView",
  ]) {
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
  await slot.getByTestId("pane-stack-tab-" + activeTab).click();
  const originalOrder = await currentTabs();
  const remaining = originalOrder.filter(
    (id) => id !== initial.id && id !== activeTab,
  );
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
    "tab",
  );
  assert.deepEqual(
    await currentTabs(),
    originalOrder.filter((id) => id !== initial.id),
  );
  assert.deepEqual(
    tabs((await state()).workspaces.find((ws) => ws.id === dst)),
    [initial.id],
  );

  // 활성 탭도 위 탭에서 끌면 그 탭 한 장만 움직인다.
  await drag(
    slot.getByTestId("pane-stack-tab-" + activeTab),
    anchor,
    "before",
    "tab",
  );
  const afterOne = await state();
  const solo = afterOne.workspaces.find((ws) => ids(ws).includes(activeTab));
  assert.ok(solo);
  created.push(solo.id);
  assert.deepEqual(ids(solo), [activeTab]);
  assert.equal(
    afterOne.workspaceDisplayOrder.indexOf(solo.id) + 1,
    afterOne.workspaceDisplayOrder.indexOf(dst),
  );
  assert.deepEqual(await currentTabs(), remaining);
  assert.ok(await host.evaluate((el) => el.isConnected));

  // 아래 바는 활성 탭을 보여주므로 제목을 끌면 그 탭 한 장만 움직인다.
  const lowerTitleTab = remaining[1];
  await slot.getByTestId("pane-stack-tab-" + lowerTitleTab).click();
  await page.evaluate(async (id) => {
    const { handleLxMessage } = await import("/src/lib/tauri-api.ts");
    const reply = await handleLxMessage(
      JSON.stringify({
        action: "set-tab-title",
        terminal_id: "terminal-" + id,
        title: "코드 리뷰",
      }),
    );
    if (!reply.success) throw new Error(reply.error);
  }, lowerTitleTab);
  // 제목은 pinned 바에만 그려지므로 사용자 기본 모드와 무관하게 이 슬롯만 고정한다.
  const slotId = (await api("/workspaces/active")).workspace.panes[0].slotId;
  await page.evaluate(async (id) => {
    const { useOverridesStore } =
      await import("/src/stores/overrides-store.ts");
    useOverridesStore
      .getState()
      .setPaneOverride(id, { controlBarMode: "pinned" });
  }, slotId);
  await drag(
    slot.getByTestId("terminal-pinned-info-title-terminal-" + lowerTitleTab),
    anchor,
    "into",
    "tab",
  );
  const retained = remaining.filter((id) => id !== lowerTitleTab);
  assert.deepEqual(await currentTabs(), retained);
  assert.ok(
    tabs((await state()).workspaces.find((ws) => ws.id === dst)).includes(
      lowerTitleTab,
    ),
  );

  // 탭 줄 왼쪽 그립은 남은 탭을 순서와 활성 선택을 유지한 채 함께 옮긴다.
  await drag(slot.getByTestId("pane-stack-drag-all"), anchor, "after", "stack");
  const afterAll = await state();
  const entire = afterAll.workspaces.find((ws) =>
    ids(ws).includes(retained[0]),
  );
  assert.ok(entire);
  created.push(entire.id);
  assert.deepEqual(ids(entire), retained);
  assert.equal(entire.panes[0].slotId, entire.panes[1].slotId);
  assert.equal(
    afterAll.workspaceDisplayOrder.indexOf(entire.id),
    afterAll.workspaceDisplayOrder.indexOf(dst) + 1,
  );
  assert.deepEqual(await currentTabs(), []);
  console.log(
    "위 탭·아래 바 한 장, 그립 스택 전체 드롭, 단위 문구와 터미널 DOM 보존 통과",
  );
} finally {
  await page.mouse.up().catch(() => {});
  await api("/workspaces/active", "POST", { id: original });
  for (const id of created.reverse()) await api("/workspaces/" + id, "DELETE");
  await browser.close();
}
