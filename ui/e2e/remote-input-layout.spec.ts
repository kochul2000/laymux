import { expect, test } from "@playwright/test";

import { remoteClientMarkupWithoutXterm } from "./remote-client-assets";

const STORAGE_KEY = "laymux.remote.keybar";
const defaultCtrlT = { id: "u-defaultctrlt", label: "Ctrl+T", seq: "\x14", submit: false };

type Page = import("@playwright/test").Page;

async function openMarkup(page: Page) {
  await page.route("http://remote.test/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><title>remote test</title>" }),
  );
  await page.goto("http://remote.test/");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent(remoteClientMarkupWithoutXterm());
}

function segment(page: Page, row: "mainActionRow" | "keyRow", name: "left" | "center" | "right") {
  return page.locator(`#${row} > [data-segment="${name}"]`);
}

/** Visible placed action ids of a row, in render order. */
function renderedActions(page: Page, row: "mainActionRow" | "keyRow") {
  return page.evaluate(
    (rowId) =>
      [...document.querySelectorAll(`#${rowId} [data-input-action]`)]
        .filter((element) => !(element as HTMLElement).hidden)
        .map((element) => (element as HTMLElement).dataset.inputAction),
    row,
  );
}

function renderedSegmentActions(
  page: Page,
  row: "mainActionRow" | "keyRow",
  name: "left" | "center" | "right",
) {
  return segment(page, row, name)
    .locator("[data-input-action]:visible")
    .evaluateAll((elements) =>
      elements.map((element) => (element as HTMLElement).dataset.inputAction),
    );
}

function storedConfig(page: Page) {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "{}"), STORAGE_KEY);
}

function chip(page: Page, actionId: string) {
  return page.locator(`#inputLayoutEditor .layout-chip[data-layout-action="${actionId}"]`).first();
}

/** Selecting a chip is a toggle, so only click when it is not already selected. */
async function openSetup(page: Page, id: string) {
  if ((await page.locator(`#${id}`).getAttribute("open")) === null) {
    await page.locator(`#${id} > summary`).click();
  }
}

async function selectChip(page: Page, actionId: string) {
  const target = chip(page, actionId);
  if (!(await target.isVisible())) await openSetup(page, "inputAvailableKeys");
  if ((await target.getAttribute("aria-pressed")) !== "true") await target.click();
}

async function place(page: Page, actionId: string, hint: string, value: string) {
  await selectChip(page, actionId);
  await page.getByLabel(`Place ${hint}`).selectOption(value);
}

/** Long-press drag: the chip editor commits on pointerup, never via native DnD. */
async function dragChipOnto(page: Page, sourceId: string, targetId: string, toRightHalf = false) {
  const from = chip(page, sourceId);
  if (!(await from.isVisible())) await openSetup(page, "inputAvailableKeys");
  await from.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const fromBox = await from.boundingBox();
  expect(fromBox).not.toBeNull();
  await page.mouse.move(fromBox!.x + fromBox!.width / 2, fromBox!.y + fromBox!.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(250);
  // A cross-row drag can span more than one viewport. Keep capture while the
  // target scrolls into view, and keep both endpoints below the sticky tabs.
  const to = chip(page, targetId);
  await to.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const toBox = await to.boundingBox();
  expect(toBox).not.toBeNull();
  await page.mouse.move(
    toBox!.x + (toRightHalf ? toBox!.width - 2 : 2),
    toBox!.y + toBox!.height / 2,
    { steps: 4 },
  );
  await page.mouse.up();
}

test.describe("Remote input action layout", () => {
  test("Add keys에서 Clear pane을 다시 배치하고 저장한다", async ({ page }) => {
    await openMarkup(page);
    await expect(page.locator('#mainActionRow [data-key="clearPane"]')).toHaveAttribute(
      "aria-label",
      "Clear pane",
    );
    await page.locator("#drawerSettingsButton").click();
    await place(page, "soft:clearPane", "Clear pane", "hidden");
    await openSetup(page, "inputAvailableKeys");
    await expect(
      page.locator('#inputAvailableKeys [data-layout-action="soft:clearPane"]'),
    ).toBeVisible();
    await place(page, "soft:clearPane", "Clear pane", "expanded:center");
    await page.reload();
    await page.setContent(remoteClientMarkupWithoutXterm());
    await page.locator("#keyBarToggle").click();
    await expect(
      segment(page, "keyRow", "center").locator('[data-key="clearPane"]'),
    ).toHaveAttribute("aria-label", "Clear pane");
    await page.locator("#drawerSettingsButton").click();
    await page.screenshot({ path: "test-results/remote-pane-clear-layout.png" });
  });

  test("Add keys는 아이콘 동작을 아이콘과 흐린 이름으로 보여 주고 PC mode는 없다", async ({
    page,
  }) => {
    await openMarkup(page);
    await page.locator("#drawerSettingsButton").click();
    await openSetup(page, "inputAvailableKeys");
    for (const [actionId, name] of [
      ["menu", "Menu"],
      ["copyPane", "Copy pane ID"],
      ["viewer", "Viewer"],
      ["skip", "Skip pane"],
      ["soft:stackPane", "Stack"],
      ["soft:quickTerminal", "Quick terminal"],
      ["soft:closePane", "Close pane"],
    ]) {
      const target = page.locator(`#inputAvailableKeys [data-layout-action="${actionId}"]`);
      await expect(target.locator(".layout-chip-icon svg")).toHaveCount(1);
      await expect(target.locator(".layout-chip-name")).toHaveText(name);
    }
    const name = page.locator('#inputAvailableKeys [data-layout-action="menu"] .layout-chip-name');
    const icon = page.locator('#inputAvailableKeys [data-layout-action="menu"] .layout-chip-icon');
    const colors = await Promise.all(
      [name, icon].map((item) => item.evaluate((el) => getComputedStyle(el).color)),
    );
    expect(colors[0]).not.toBe(colors[1]);
    await expect(page.locator('[data-layout-action="desktop"]')).toHaveCount(0);
    await expect(
      page.locator('#inputAvailableKeys [data-layout-action="soft:tab"] .layout-chip-icon'),
    ).toHaveCount(0);
    await page.screenshot({ path: "test-results/remote-add-keys-icons.png" });
  });

  test("터치 화면에서 추가한 키의 조작부를 바로 보여 주고 접힘 상태를 유지한다", async ({
    browser,
  }) => {
    const context = await browser.newContext({ isMobile: true, hasTouch: true });
    const page = await context.newPage();
    try {
      await openMarkup(page);
      await page.setViewportSize({ width: 320, height: 568 });
      await page.locator("#drawerSettingsButton").tap();
      await page.locator("#inputAvailableKeys > summary").tap();
      await chip(page, "soft:f1").tap();
      await expect(page.getByLabel("Place F1")).toBeInViewport();
      await expect(page.getByLabel("Place F1")).toHaveValue("expanded:left");
      await page.locator("#inputAvailableKeys > summary").tap();
      await page.getByLabel("Place F1").selectOption("main:center");
      await expect(page.locator("#inputAvailableKeys")).not.toHaveAttribute("open");
      await page.locator("#inputCustomKey > summary").tap();
      await page.getByLabel("Custom key kind").selectOption("raw");
      await page.getByLabel("Custom key label").fill("Test");
      await page.getByLabel("Custom key sequence").fill("test");
      await page.locator("#inputCustomKey > summary").tap();
      await page.locator("#inputCustomKey > summary").tap();
      await expect(page.getByLabel("Custom key sequence")).toHaveValue("test");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
      await page.screenshot({ path: "../.screenshots/widget-keys-remote-touch-320.png" });
    } finally {
      await context.close();
    }
  });

  test("키 배치를 먼저 보여 주고 추가·등록·크기는 필요할 때 펼친다", async ({ page }) => {
    await openMarkup(page);
    await page.locator("#drawerSettingsButton").click();
    await expect(page.locator(".layout-row-editor")).toHaveCount(2);
    await expect(chip(page, "soft:f1")).toBeHidden();
    await expect(page.getByLabel("Custom key kind")).toBeHidden();
    await expect(page.locator("#remoteMainButtonScale")).toBeHidden();
    await page.locator("#inputAvailableKeys > summary").click();
    await openSetup(page, "inputAvailableKeys");
    await chip(page, "soft:f1").click();
    await expect(page.getByLabel("Place F1")).toHaveValue("expanded:left");
    await expect(page.locator("#inputAvailableKeys")).toHaveAttribute("open", "");
    await page.locator("#inputCustomKey > summary").click();
    await page.getByLabel("Custom key base key").selectOption("g");
    await expect(page.locator("#inputCustomKey")).toHaveAttribute("open", "");
    await expect(page.getByLabel("Custom key base key")).toHaveValue("g");
    await page.locator("#inputButtonSizes > summary").click();
    await expect(page.locator("#remoteMainButtonScale")).toBeVisible();
    for (const width of [320, 390, 720]) {
      await page.setViewportSize({ width, height: 700 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(
        await page.locator("#inputLayoutEditor").evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
    }
  });

  test("행별 버튼 크기를 즉시 적용하고 이동·복원·기본값을 유지한다", async ({ page }) => {
    await openMarkup(page);
    await page.locator("#keyBarToggle").click();
    const mainKey = page.locator('#mainActionRow [data-key="c-c"]');
    const keysKey = page.locator('#keyRow [data-key="tab"]');
    const height = (target: ReturnType<Page["locator"]>) =>
      target.evaluate((element) => element.getBoundingClientRect().height);
    const mainHeight = await height(mainKey);
    const keysHeight = await height(keysKey);
    await page.locator("#drawerSettingsButton").click();
    await openSetup(page, "inputButtonSizes");
    await expect(page.locator("#remoteMainButtonScale")).toHaveText("100%");
    for (let i = 0; i < 6; i++)
      await page.getByRole("button", { name: "Increase Main button size", exact: true }).click();
    for (let i = 0; i < 2; i++)
      await page.getByRole("button", { name: "Decrease Keys button size", exact: true }).click();
    await expect(page.locator("#remoteMainButtonScale")).toHaveText("160%");
    await expect(page.locator("#remoteKeysButtonScale")).toHaveText("80%");
    await expect(
      page.getByRole("button", { name: "Increase Main button size", exact: true }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Decrease Keys button size", exact: true }),
    ).toBeDisabled();
    expect(await height(mainKey)).toBeGreaterThan(mainHeight * 1.4);
    expect(await height(keysKey)).toBeCloseTo(keysHeight * 0.8, 0);
    await place(page, "soft:c-c", "Ctrl+C (interrupt)", "expanded:center");
    expect(await height(page.locator('#keyRow [data-key="c-c"]'))).toBeCloseTo(keysHeight * 0.8, 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.reload();
    await page.setContent(remoteClientMarkupWithoutXterm());
    await expect(page.locator("#remoteMainButtonScale")).toHaveText("160%");
    await expect(page.locator("#remoteKeysButtonScale")).toHaveText("80%");
    await page.locator("#drawerSettingsButton").click();
    await openSetup(page, "inputButtonSizes");
    await page.getByRole("button", { name: "Reset button sizes", exact: true }).click();
    await expect(page.locator("#remoteMainButtonScale")).toHaveText("100%");
    await expect(page.locator("#remoteKeysButtonScale")).toHaveText("100%");
    expect(
      await page.evaluate(() => JSON.parse(localStorage.getItem("laymux.remote.displaySettings")!)),
    ).toMatchObject({ mainButtonScale: 100, keysButtonScale: 100 });
  });

  test("defaults to segment-aligned rows and keeps 390px chrome on one row", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("laymux.remote.inputMode", "composer"));
    await openMarkup(page);

    await expect
      .poll(() => renderedSegmentActions(page, "mainActionRow", "left"))
      .toEqual(["soft:c-c", "soft:q", "soft:esc", "soft:clearPane"]);
    await expect.poll(() => renderedSegmentActions(page, "mainActionRow", "center")).toEqual([]);
    await expect
      .poll(() => renderedSegmentActions(page, "mainActionRow", "right"))
      .toEqual(["keyboard", "keys", "send"]);
    await expect(page.locator('#mainActionRow [data-key="c-c"]')).toHaveText("^C");
    await expect(page.locator('#mainActionRow [data-key="q"]')).toHaveText("Q");

    // ^C hugs the left edge and the input controls hug the right — the whole
    // point of segments once the row is wider than its contents.
    const geometry = await page.evaluate(() => {
      const row = document.querySelector("#mainActionRow")!.getBoundingClientRect();
      const first = document
        .querySelector('#mainActionRow [data-input-action="soft:c-c"]')!
        .getBoundingClientRect();
      const last = document.querySelector("#composerSend")!.getBoundingClientRect();
      return {
        leftGap: Math.round(first.left - row.left),
        rightGap: Math.round(row.right - last.right),
        spread: Math.round(last.left - first.right),
      };
    });
    expect(geometry.leftGap).toBeLessThanOrEqual(1);
    expect(geometry.rightGap).toBeLessThanOrEqual(1);
    expect(geometry.spread).toBeGreaterThan(40);

    await page.locator("#keyBarToggle").click();
    await expect(page.locator("#keyBar")).toBeVisible();
    await expect
      .poll(() => renderedSegmentActions(page, "keyRow", "left"))
      .toEqual(["composer", "soft:navPad", "soft:notifOldest", "soft:tab"]);
    await expect.poll(() => renderedSegmentActions(page, "keyRow", "center")).toEqual([]);
    await expect
      .poll(() => renderedSegmentActions(page, "keyRow", "right"))
      .toEqual([
        "soft:c-u",
        "soft:c-l",
        "soft:c-t",
        "soft:dpad",
        "soft:pgup",
        "soft:pgdn",
        "attachment",
      ]);
    await expect(page.locator("#keyBarSettings")).toHaveCount(0);
    await expect(page.locator("#keyPopover")).toHaveCount(0);

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    // Segments are independent grid items, so "still one row" is a statement
    // about shared vertical centres, not about equal button heights.
    const buttonCentres = await page
      .locator("#mainActionRow button:not([hidden])")
      .evaluateAll((buttons) =>
        buttons.map((button) => {
          const rect = button.getBoundingClientRect();
          return rect.top + rect.height / 2;
        }),
      );
    expect(Math.max(...buttonCentres) - Math.min(...buttonCentres)).toBeLessThanOrEqual(1);
  });

  test("moves an action across rows, segments, and the hidden section from Settings", async ({
    page,
  }) => {
    await openMarkup(page);
    await page.locator("#drawerSettingsButton").click();
    await expect(page.locator("#inputLayoutEditor")).toBeVisible();

    await place(page, "keyboard", "Keyboard", "expanded:center");
    await expect(segment(page, "keyRow", "center").locator("#focusTerminal")).toHaveCount(1);

    await place(page, "soft:c-c", "Ctrl+C (interrupt)", "main:right");
    await expect
      .poll(() => renderedActions(page, "mainActionRow"))
      .toEqual(["soft:q", "soft:esc", "soft:clearPane", "keys", "send", "soft:c-c"]);

    // Hidden round trip: unplacing hides the button, replacing restores it.
    await place(page, "soft:c-c", "Ctrl+C (interrupt)", "hidden");
    await expect(page.locator('#mainActionRow [data-input-action="soft:c-c"]')).toHaveCount(0);
    await place(page, "soft:c-c", "Ctrl+C (interrupt)", "main:left");
    await expect(segment(page, "mainActionRow", "left")).toContainText("^C");

    const zones = (await storedConfig(page)).zones;
    expect(zones.main.left).toEqual(["soft:q", "soft:esc", "soft:clearPane", "soft:c-c"]);
    expect(zones.main.right).toEqual(["keys", "send"]);
    expect(zones.expanded.center).toEqual(["keyboard"]);

    await page.reload();
    await page.setContent(remoteClientMarkupWithoutXterm());
    await expect(segment(page, "mainActionRow", "left")).toContainText("^C");
    await expect(segment(page, "keyRow", "center").locator("#focusTerminal")).toHaveCount(1);
  });

  test("reorders inside a segment and drags across segment and row boundaries", async ({
    page,
  }) => {
    await openMarkup(page);
    await page.locator("#drawerSettingsButton").click();

    await selectChip(page, "soft:tab");
    await page.getByRole("button", { name: "Move Tab to start" }).click();
    await expect
      .poll(async () => (await storedConfig(page)).zones.expanded.left[0])
      .toBe("soft:tab");
    await expect(page.getByRole("button", { name: "Move Tab left" })).toBeDisabled();

    // Segment and row boundaries are no longer walls: one drag crosses both.
    await dragChipOnto(page, "soft:tab", "soft:c-l", true);
    await expect
      .poll(async () => (await storedConfig(page)).zones.expanded.right)
      .toContain("soft:tab");

    await dragChipOnto(page, "soft:tab", "soft:c-c", true);
    await expect
      .poll(() => renderedActions(page, "mainActionRow"))
      .toEqual([
        "soft:c-c",
        "soft:tab",
        "soft:q",
        "soft:esc",
        "soft:clearPane",
        "keyboard",
        "keys",
        "send",
      ]);
  });

  test("keeps Keys out of the row it opens and closes the bar when it is unplaced", async ({
    page,
  }) => {
    await openMarkup(page);
    await page.locator("#keyBarToggle").click();
    await expect(page.locator("#keyBar")).toBeVisible();
    await page.locator("#drawerSettingsButton").click();

    await selectChip(page, "keys");
    await expect
      .poll(() =>
        page
          .getByLabel("Place Keys")
          .locator("option")
          .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)),
      )
      .toEqual(["main:left", "main:center", "main:right", "hidden"]);

    // A drag into the Keys row must be refused, not silently accepted.
    await dragChipOnto(page, "keys", "soft:esc", true);
    await expect(page.locator("#keyRow #keyBarToggle")).toHaveCount(0);

    await place(page, "keys", "Keys", "hidden");
    await expect(page.locator("#keyBarToggle")).toBeHidden();
    await expect(page.locator("#keyBar")).toBeHidden();
    await expect.poll(async () => (await storedConfig(page)).expanded).toBe(false);
  });

  test("tapping a hidden key uses it at once and opens its position controls", async ({ page }) => {
    await openMarkup(page);
    await page.locator("#drawerSettingsButton").click();

    // One tap is "use this": it lands at the end of the Keys row and stays
    // selected, so choosing to use a key and choosing where it goes are one
    // gesture apart rather than two screens apart.
    await openSetup(page, "inputAvailableKeys");
    await chip(page, "soft:f1").click();
    await expect
      .poll(async () => (await storedConfig(page)).zones.expanded.left.at(-1))
      .toBe("soft:f1");
    await expect(page.getByLabel("Place F1")).toHaveValue("expanded:left");
    await expect(page.getByRole("button", { name: "Move F1 to end" })).toBeDisabled();
    await expect(segment(page, "keyRow", "left")).toContainText("F1");

    // Keys cannot enter the row it opens, so it lands on the main row instead.
    await place(page, "keys", "Keys", "hidden");
    await chip(page, "keys").click();
    await expect.poll(async () => (await storedConfig(page)).zones.main.right).toContain("keys");
  });

  test("treats placement as activation, with no set or custom toggles left", async ({ page }) => {
    await openMarkup(page);
    await page.locator("#drawerSettingsButton").click();

    // Nothing gates a key any more: the sets checklist and the custom-key
    // custom-key toggle are gone, leaving placement as the only signal.
    await expect(page.locator("#inputLayoutEditor").getByText("Key sets")).toHaveCount(0);
    await expect(page.locator("#inputLayoutEditor .layout-hidden")).toBeVisible();

    await place(page, "soft:f1", "F1", "main:center");
    await expect(segment(page, "mainActionRow", "center")).toContainText("F1");

    await place(page, "soft:f1", "F1", "hidden");
    await expect(segment(page, "mainActionRow", "center")).not.toContainText("F1");
    await expect(
      page.locator('#inputLayoutEditor .layout-hidden [data-layout-action="soft:f1"]'),
    ).toHaveCount(1);
  });

  test("falls back to defaults for legacy and malformed storage", async ({ page }) => {
    await page.addInitScript((key) => {
      localStorage.setItem(
        key,
        JSON.stringify({
          expanded: true,
          sets: ["nav"],
          custom: ["c-a"],
          order: ["esc", "tab"],
          zones: {
            main: ["ctrl-c", "keyboard", "keys", "send"],
            expanded: ["composer", "soft:c-a"],
            hidden: ["attachment"],
          },
        }),
      );
    }, STORAGE_KEY);
    await openMarkup(page);

    // The flat ADR-0186 arrays are not a v2 layout, so the bar resets instead of
    // inventing an alignment the user never chose.
    await expect
      .poll(() => renderedActions(page, "mainActionRow"))
      .toEqual(["soft:c-c", "soft:q", "soft:esc", "soft:clearPane", "keyboard", "keys", "send"]);
    await expect(page.locator('[data-input-action="soft:c-a"]')).toHaveCount(0);
    await expect(page.locator("#composerSend")).toBeVisible();

    // `expanded` is validated on its own, so the bar stays open across the
    // zones reset.
    await expect(page.locator("#keyBar")).toBeVisible();
    await expect(page.locator('#keyRow [data-input-action="soft:tab"]')).toHaveCount(1);
    await page.locator("#inputModeToggle").click();
    await expect(page.locator("#composerSend")).toBeHidden();
    await page.locator("#inputModeToggle").click();
    await expect(page.locator("#composerSend")).toBeVisible();
  });

  test("rejects prototype names and out-of-bounds custom keys from storage", async ({ page }) => {
    await page.addInitScript((key) => {
      localStorage.setItem(
        key,
        JSON.stringify({
          expanded: true,
          userKeys: [
            { id: "__proto__", label: "x", seq: "x" },
            { id: "constructor", label: "y", seq: "y" },
            { id: "u-blank", label: "  ", seq: "z" },
            { id: "u-toolong", label: "abcdefghij", seq: "z" },
            { id: "u-noseq", label: "^N", seq: "" },
            { id: "u-good", label: "^G", seq: "" },
          ],
          zones: {
            main: {
              left: ["soft:constructor", "soft:__proto__", "soft:u-good", "soft:u-noseq"],
              center: [],
              right: ["keys"],
            },
            expanded: { left: [], center: [], right: [] },
          },
        }),
      );
    }, STORAGE_KEY);
    await openMarkup(page);

    await expect(
      page.locator('[data-input-action="soft:constructor"], [data-input-action="soft:__proto__"]'),
    ).toHaveCount(0);
    await expect
      .poll(() => renderedActions(page, "mainActionRow"))
      .toEqual(["soft:u-good", "keys"]);

    // Blank labels, over-long labels, and empty sequences are dropped one by
    // one — a single bad entry must not take the whole list with it.
    await page.locator("#drawerSettingsButton").click();
    await expect(page.locator('#inputLayoutEditor [data-layout-action^="soft:u-"]')).toHaveCount(1);
    await openSetup(page, "inputCustomKey");
    await page.getByLabel("Custom key kind").selectOption("raw");
    await page.getByLabel("Custom key label").fill("^Q");
    await page.getByLabel("Custom key sequence").fill("\\x11");
    await page.getByRole("button", { name: "Add custom key" }).click();
    await expect
      .poll(async () =>
        ((await storedConfig(page)).userKeys || []).map((entry: { id: string }) => entry.id),
      )
      .toHaveLength(2);
    await expect
      .poll(async () =>
        ((await storedConfig(page)).userKeys || []).map((entry: { id: string }) => entry.id),
      )
      .toContain("u-good");
  });

  test("기본 사용자 키 Ctrl+T는 내장 ^T와 별도로 배치하고 삭제할 수 있다", async ({ page }) => {
    await openMarkup(page);
    await expect(page.locator('#keyRow [data-key="c-t"]')).toHaveText("^T");
    await expect(page.locator('[data-input-action="soft:u-defaultctrlt"]')).toHaveCount(0);

    await page.locator("#drawerSettingsButton").click();
    await openSetup(page, "inputAvailableKeys");
    const key = chip(page, "soft:u-defaultctrlt");
    await expect(key).toHaveText("Ctrl+T");
    await key.click();
    await expect(page.locator('#keyRow [data-key="u-defaultctrlt"]')).toHaveText("Ctrl+T");
    expect((await storedConfig(page)).userKeys).toEqual([defaultCtrlT]);

    await page.getByRole("button", { name: "Delete custom key Ctrl+T" }).click();
    await page.reload();
    await page.setContent(remoteClientMarkupWithoutXterm());
    await page.locator("#drawerSettingsButton").click();
    await expect(key).toHaveCount(0);
    await expect(page.locator('#keyRow [data-key="c-t"]')).toHaveText("^T");
    expect((await storedConfig(page)).userKeys).toEqual([]);
  });

  test("registers a Ctrl combination custom key and deletes it again", async ({ page }) => {
    await openMarkup(page);
    await page.locator("#drawerSettingsButton").click();

    await openSetup(page, "inputCustomKey");
    await page.getByLabel("Custom key kind").selectOption("combo");
    await page.getByLabel("Custom key modifier").selectOption("ctrl");
    await page.getByLabel("Custom key base key").selectOption("g");
    await expect(page.locator(".user-key-preview")).toContainText("^G → \\x07");
    // Ctrl+Shift+X is the same byte as Ctrl+X, so Shift is offered only with Alt.
    await expect(page.getByLabel("Custom key uses Shift")).toBeDisabled();
    await page.getByRole("button", { name: "Add custom key" }).click();

    const registered = page.locator('#keyRow [data-input-action^="soft:u-"]');
    await expect(registered).toHaveCount(1);
    await expect(registered).toHaveText("^G");
    await expect
      .poll(async () =>
        ((await storedConfig(page)).userKeys || []).map((entry: { seq: string }) => entry.seq),
      )
      .toEqual([defaultCtrlT.seq, "\u0007"]);

    await page.getByRole("button", { name: "Delete custom key ^G" }).click();
    await expect(page.locator('[data-input-action^="soft:u-"]')).toHaveCount(0);
    await expect.poll(async () => (await storedConfig(page)).userKeys).toEqual([defaultCtrlT]);
  });

  test("registers a raw escape sequence and reports invalid input", async ({ page }) => {
    await openMarkup(page);
    await page.locator("#drawerSettingsButton").click();
    await openSetup(page, "inputCustomKey");
    await page.getByLabel("Custom key kind").selectOption("raw");

    await page.getByLabel("Custom key label").fill("C→");
    await page.getByLabel("Custom key sequence").fill("\\q");
    await page.getByRole("button", { name: "Add custom key" }).click();
    await expect(page.locator(".user-key-error")).toHaveText("Unknown escape \\q.");

    await page.getByLabel("Custom key sequence").fill("\\e[1;5C");
    await page.getByRole("button", { name: "Add custom key" }).click();
    await expect(page.locator(".user-key-error")).toHaveCount(0);
    await expect(page.locator('#keyRow [data-input-action^="soft:u-"]')).toHaveText("C→");
    await expect
      .poll(async () =>
        ((await storedConfig(page)).userKeys || []).map((entry: { seq: string }) => entry.seq),
      )
      .toEqual([defaultCtrlT.seq, "\u001b[1;5C"]);

    await page.reload();
    await page.setContent(remoteClientMarkupWithoutXterm());
    await expect(page.locator('#keyRow [data-input-action^="soft:u-"]')).toHaveText("C→");
  });

  test("persists explicit Send Enter independently from raw newline bytes", async ({ page }) => {
    await openMarkup(page);
    await page.locator("#drawerSettingsButton").click();
    await openSetup(page, "inputCustomKey");
    await page.getByLabel("Custom key kind").selectOption("raw");
    await expect(page.getByLabel("Send Enter")).not.toBeChecked();
    await page.getByLabel("Custom key label").fill("Run");
    await page.getByLabel("Custom key sequence").fill("run\\n");
    await page.getByLabel("Send Enter").check();
    await page.getByRole("button", { name: "Add custom key" }).click();
    await expect(page.getByLabel("Send Enter")).not.toBeChecked();
    const [, key] = (await storedConfig(page)).userKeys;
    expect(key).toMatchObject({ label: "Run", seq: "run\n", submit: true });
    await page.reload();
    await page.setContent(remoteClientMarkupWithoutXterm());
    await page.locator("#drawerSettingsButton").click();
    await openSetup(page, "inputCustomKey");
    await page.getByLabel("Custom key kind").selectOption("raw");
    await page.getByLabel("Custom key label").fill("Raw");
    await page.getByLabel("Custom key sequence").fill("run\\n");
    await page.getByRole("button", { name: "Add custom key" }).click();
    expect((await storedConfig(page)).userKeys).toEqual([
      defaultCtrlT,
      key,
      expect.objectContaining({ label: "Raw", seq: "run\n", submit: false }),
    ]);
    await page.screenshot({ path: "test-results/remote-raw-send-enter.png" });
  });

  test("inserts common raw escapes without requiring a backslash key", async ({ page }) => {
    await openMarkup(page);
    await page.locator("#drawerSettingsButton").click();
    await openSetup(page, "inputCustomKey");
    await page.getByLabel("Custom key kind").selectOption("raw");

    const sequence = page.getByLabel("Custom key sequence");
    await page.getByLabel("Custom key label").fill("Run");
    for (const [name, value] of [
      ["Esc", "\\e"],
      ["Enter", "\\r"],
      ["Tab", "\\t"],
      ["LF", "\\n"],
      ["Hex", "\\x"],
      ["Backslash", "\\\\"],
    ]) {
      await sequence.fill("");
      await page.getByRole("button", { name: `Insert ${name} escape` }).click();
      await expect(sequence).toHaveValue(value);
      await expect(sequence).toBeFocused();
    }
    await sequence.fill("run");
    await page.getByRole("button", { name: "Insert Enter escape" }).click();
    await expect(sequence).toHaveValue("run\\r");
    await page.getByRole("button", { name: "Add custom key" }).click();

    await expect
      .poll(async () =>
        ((await storedConfig(page)).userKeys || []).map((entry: { seq: string }) => entry.seq),
      )
      .toEqual([defaultCtrlT.seq, "run\r"]);
  });

  test("updates the Keys-row empty state when Send becomes visible in Composer", async ({
    page,
  }) => {
    await page.addInitScript((key) => {
      localStorage.setItem("laymux.remote.inputMode", "direct");
      localStorage.setItem(
        key,
        JSON.stringify({
          expanded: true,
          userKeys: [],
          zones: {
            main: { left: [], center: [], right: ["keys", "composer"] },
            expanded: { left: [], center: [], right: ["send"] },
          },
        }),
      );
    }, STORAGE_KEY);
    await openMarkup(page);

    const emptyState = page.locator("#keyRow > .key-row-empty");
    await expect(page.locator("#keyBar")).toBeVisible();
    await expect(page.locator("#composerSend")).toBeHidden();
    await expect(emptyState).toBeVisible();

    await page.locator("#mainActionRow #inputModeToggle").click();
    await expect(page.locator("#composerSend")).toBeVisible();
    await expect(emptyState).toHaveCount(0);

    await page.locator("#mainActionRow #inputModeToggle").click();
    await expect(page.locator("#composerSend")).toBeHidden();
    await expect(emptyState).toBeVisible();
  });

  test("paginates Settings and remembers the chosen tab", async ({ page }) => {
    await openMarkup(page);
    await page.locator("#drawerSettingsButton").click();

    // Input bar first, everything else out of the layout — that is the point of
    // paginating: one subject at a time instead of one long scroll.
    await expect(page.locator("#settingsPanelInputBar")).toBeVisible();
    for (const panel of ["floating", "composer", "display", "panels", "app"]) {
      await expect(
        page.locator(`#drawerSettingsView [data-settings-panel="${panel}"].settings-panel`),
      ).toBeHidden();
    }
    // Composer settings render in their own panel, no longer inside Input bar.
    await expect(page.locator("#inputLayoutEditor")).not.toContainText("History sharing");

    const displayTab = page.locator('#settingsTabs [data-settings-panel="display"]');
    await displayTab.click();
    await expect(displayTab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#displaySection")).toBeVisible();
    await expect(page.locator("#settingsPanelInputBar")).toBeHidden();

    // Roving tabindex: arrows move within the tablist.
    await displayTab.press("ArrowRight");
    await expect(page.locator("#settingsPanelPanels")).toBeVisible();
    const panelsTab = page.locator('#settingsTabs [data-settings-panel="panels"]');
    await expect(panelsTab).toBeFocused();
    await panelsTab.press("ArrowRight");
    await expect(page.locator("#settingsPanelApp")).toBeVisible();
    await expect(page.locator('#settingsTabs [data-settings-panel="app"]')).toBeFocused();

    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("laymux.remote.settingsPanel")))
      .toBe("app");

    await page.reload();
    await page.setContent(remoteClientMarkupWithoutXterm());
    await page.locator("#drawerSettingsButton").click();
    await expect(page.locator("#settingsPanelApp")).toBeVisible();
  });

  test("keeps the Settings tab strip visible above a long Input bar panel", async ({ page }) => {
    await openMarkup(page);
    await page.setViewportSize({ width: 390, height: 390 });
    await page.locator("#drawerSettingsButton").click();

    const settingsView = page.locator("#drawerSettingsView");
    const settingsTabs = page.locator("#settingsTabs");
    const readGeometry = () =>
      settingsTabs.evaluate((tabs) => {
        const tab = tabs.querySelector<HTMLElement>("[data-settings-panel]");
        const view = tabs.parentElement;
        const tabsRect = tabs.getBoundingClientRect();
        const viewRect = view?.getBoundingClientRect();
        return {
          tabsHeight: tabsRect.height,
          firstTabHeight: tab?.getBoundingClientRect().height ?? 0,
          tabsTop: tabsRect.top,
          viewTop: viewRect?.top ?? 0,
        };
      });

    const initial = await readGeometry();
    expect(initial.tabsHeight).toBeGreaterThan(30);
    expect(initial.firstTabHeight).toBeGreaterThan(20);

    await settingsView.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const scrolled = await readGeometry();
    expect(scrolled.tabsHeight).toBe(initial.tabsHeight);
    expect(scrolled.firstTabHeight).toBe(initial.firstTabHeight);
    expect(Math.abs(scrolled.tabsTop - scrolled.viewTop)).toBeLessThanOrEqual(1);
  });

  test("240px에서도 설정 탭이 여러 줄로 배치되고 입력·플로팅 설정이 잘리지 않는다", async ({
    page,
  }) => {
    await openMarkup(page);
    await page.setViewportSize({ width: 240, height: 844 });
    await page.locator("#drawerSettingsButton").click();

    const strip = await page.locator("#settingsTabs").evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      rows: new Set([...element.children].map((tab) => tab.getBoundingClientRect().top)).size,
      minHeight: Math.min(
        ...[...element.querySelectorAll("[data-settings-panel]")].map(
          (tab) => tab.getBoundingClientRect().height,
        ),
      ),
    }));
    expect(strip.rows).toBeGreaterThan(1);
    expect(strip.minHeight).toBeGreaterThanOrEqual(44);
    expect(strip.scrollWidth).toBeLessThanOrEqual(strip.clientWidth);

    const overflowingLabels = await page
      .locator("#settingsTabs [data-settings-panel]")
      .evaluateAll((tabs) =>
        tabs.filter((tab) => tab.scrollWidth > tab.clientWidth).map((tab) => tab.textContent),
      );
    expect(overflowingLabels).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(240);
  });

  test("falls back to the first Settings tab for an unknown stored panel", async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem("laymux.remote.settingsPanel", "__proto__"),
    );
    await openMarkup(page);
    await page.locator("#drawerSettingsButton").click();

    await expect(page.locator("#settingsPanelInputBar")).toBeVisible();
    await expect(page.locator('#settingsTabs [data-settings-panel="inputBar"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  test("preserves the Settings scroll position while placement changes rerender", async ({
    page,
  }) => {
    await openMarkup(page);
    await page.locator("#drawerSettingsButton").click();

    const settingsView = page.locator("#drawerSettingsView");
    await settingsView.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const before = await settingsView.evaluate((element) => element.scrollTop);
    expect(before).toBeGreaterThan(0);

    await place(page, "attachment", "Attach file", "expanded:right");
    await expect
      .poll(() => settingsView.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    await expect(segment(page, "keyRow", "right").locator("#attachFile")).toHaveCount(1);
  });
});

/** Native touch through CDP so the browser, not the page, decides about panning. */
async function touchPath(
  page: Page,
  points: { x: number; y: number }[],
  { holdMs = 0, restMs = 0 }: { holdMs?: number; restMs?: number } = {},
) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const [first, ...rest] = points;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ ...first, id: 1 }],
    });
    if (holdMs) await page.waitForTimeout(holdMs);
    for (const point of rest) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ ...point, id: 1 }],
      });
    }
    if (restMs) {
      // Resting before lifting releases the finger at zero velocity: no fling.
      await page.waitForTimeout(restMs);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ ...points.at(-1)!, id: 1 }],
      });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await cdp.detach();
  }
}

function verticalPath(x: number, fromY: number, toY: number, steps = 10) {
  return Array.from({ length: steps + 1 }, (_, step) => ({
    x,
    y: fromY + ((toY - fromY) * step) / steps,
  }));
}

test.describe("Remote input action layout touch", () => {
  test("a swipe that starts on a key chip scrolls the Settings panel", async ({ page }) => {
    await openMarkup(page);
    await page.setViewportSize({ width: 390, height: 640 });
    await page.locator("#drawerSettingsButton").click();
    await openSetup(page, "inputAvailableKeys");

    const settingsView = page.locator("#drawerSettingsView");
    const target = page.locator("#inputAvailableKeys .layout-chip").first();
    await target.evaluate((element) => element.scrollIntoView({ block: "center" }));
    const box = (await target.boundingBox())!;
    const before = await settingsView.evaluate((element) => element.scrollTop);

    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await touchPath(page, verticalPath(x, y, y - 200));

    await expect
      .poll(() => settingsView.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(before + 50);
  });

  test("a chip still answers its next tap after a swipe started on it", async ({ page }) => {
    await openMarkup(page);
    await page.setViewportSize({ width: 390, height: 640 });
    await page.locator("#drawerSettingsButton").click();
    await openSetup(page, "inputAvailableKeys");

    const target = page.locator("#inputAvailableKeys .layout-chip").first();
    const actionId = (await target.getAttribute("data-layout-action"))!;
    await target.evaluate((element) => element.scrollIntoView({ block: "center" }));
    let box = (await target.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const settingsView = page.locator("#drawerSettingsView");
    const before = await settingsView.evaluate((element) => element.scrollTop);
    // Rest before lifting: a fling would make the next tap only stop it,
    // which is native behavior and not what this test is about.
    await touchPath(page, verticalPath(x, y, y - 120), { restMs: 300 });
    // The swipe must have become a browser pan, or the tap below proves nothing.
    await expect
      .poll(() => settingsView.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(before);

    box = (await target.boundingBox())!;
    await touchPath(page, [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }]);
    await expect(
      page.locator(`#inputAvailableKeys [data-layout-action="${actionId}"]`),
    ).toHaveCount(0);
  });

  test("a long-press touch drag still moves a chip", async ({ page }) => {
    await openMarkup(page);
    await page.locator("#drawerSettingsButton").click();
    await openSetup(page, "inputAvailableKeys");

    const from = page.locator("#inputAvailableKeys .layout-chip").first();
    const actionId = (await from.getAttribute("data-layout-action"))!;
    // The nearest placed chip keeps both ends of the drag on screen.
    const to = page
      .locator("#inputLayoutEditor .layout-chip:not(#inputAvailableKeys .layout-chip)")
      .last();
    await from.evaluate((element) => element.scrollIntoView({ block: "end" }));
    const fromBox = (await from.boundingBox())!;
    const toBox = (await to.boundingBox())!;
    expect(toBox.y).toBeGreaterThan(80);

    const fromX = fromBox.x + fromBox.width / 2;
    const fromY = fromBox.y + fromBox.height / 2;
    const toX = toBox.x + toBox.width - 2;
    const path = verticalPath(fromX, fromY, toBox.y + toBox.height / 2).map((point, step, all) => ({
      x: fromX + ((toX - fromX) * step) / (all.length - 1),
      y: point.y,
    }));
    await touchPath(page, path, { holdMs: 300 });

    await expect(
      page.locator(`#inputAvailableKeys [data-layout-action="${actionId}"]`),
    ).toHaveCount(0);
  });
});
