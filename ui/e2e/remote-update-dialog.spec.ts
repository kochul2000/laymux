import { expect, test } from "@playwright/test";

import { installRemoteClientRoutes } from "./remote-client-assets";

test("좁은 화면에서 데몬 인계 중 실제 단계와 진행률만 표시한다", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await installRemoteClientRoutes(page);
  await page.route("http://remote.test/remote/v1/update", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        currentVersion: "1.0.0",
        availableVersion: "1.1.0",
        channel: "stable",
        operation: "preparing",
        preparation: {
          stage: "handoff",
          completed: 6,
          total: 12,
          activity: {
            action: "outputs",
            pane: { number: 12, workspace: "mdb-workspace-with-a-long-name-for-mobile" },
          },
        },
      },
    }),
  );
  await page.goto("http://remote.test/remote/");
  await page.locator("#drawerBack").click();
  await page.locator("#drawerSettingsButton").click();
  const dialog = page.locator(".remote-update-dialog");
  await expect(
    dialog.getByRole("progressbar", { name: "Prepare terminal handoff" }),
  ).toHaveAttribute("aria-valuenow", "50");
  await expect(dialog.locator(".lifecycle-step")).toHaveCount(3);
  await expect(dialog).not.toContainText("Save restore information");
  await expect(dialog).not.toContainText("Save terminal history");
  const line = dialog.locator(".lifecycle-step-detail");
  await expect(line.locator(".lifecycle-action")).toHaveText("Saving history");
  await expect(line.locator(".lifecycle-pane")).toHaveText("pane 12");
  await expect(line.locator(".lifecycle-count")).toHaveText("6/12");
  await expect(line.locator(".lifecycle-percent")).toHaveText("50%");
  await page.locator("#remoteLanguage").evaluate((select: HTMLSelectElement) => {
    select.value = "ko";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(line.locator(".lifecycle-action")).toHaveText("기록 저장 중");
  await expect(line.locator(".lifecycle-location")).toHaveText(
    "mdb-workspace-with-a-long-name-for-mobile",
  );
  expect(
    await line.evaluate((row) =>
      [...row.children].every(
        (item) =>
          item.classList.contains("lifecycle-location") || item.scrollWidth <= item.clientWidth,
      ),
    ),
  ).toBe(true);
  await page.screenshot({ path: "test-results/remote-update-pane.png" });
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test("언어를 바꿔도 다운로드 진행률과 막대를 보존한다", async ({ page }) => {
  await installRemoteClientRoutes(page);
  await page.route("http://remote.test/remote/v1/update", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        currentVersion: "1.0.0",
        availableVersion: "1.1.0",
        channel: "stable",
        operation: "downloading",
        downloadedBytes: 50,
        totalBytes: 100,
      },
    }),
  );
  await page.goto("http://remote.test/remote/");
  await page.locator("#drawerBack").click();
  await page.locator("#drawerSettingsButton").click();
  const dialog = page.locator(".remote-update-dialog");
  const bar = dialog.getByRole("progressbar");
  await expect(bar).toHaveAttribute("aria-valuenow", "50");
  const afterChange = await page
    .locator("#remoteLanguage")
    .evaluate((select: HTMLSelectElement) => {
      select.value = "ko";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return {
        bars: document.querySelectorAll('.remote-update-dialog [role="progressbar"]').length,
        action: document.querySelector(".remote-update-dialog .lifecycle-action")?.textContent,
        percent: document.querySelector(".remote-update-dialog .lifecycle-percent")?.textContent,
      };
    });
  await page.screenshot({ path: "test-results/remote-update-language.png" });
  expect(afterChange).toEqual({ bars: 1, action: "다운로드 중", percent: "50%" });
  await expect(bar).toHaveAttribute("aria-valuenow", "50");
  await expect(dialog.locator(".lifecycle-count")).toHaveText("50 B");
  await expect(dialog.locator(".lifecycle-percent")).toHaveText("50%");
  await expect(bar).toHaveAccessibleName(/[가-힣]/);
});

for (const origin of ["https://remote.laymux.invalid", "http://remote.test"]) {
  test(`업데이트 제목은 내부 주소나 물음표 없이 연결된 PC를 가리킨다: ${origin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installRemoteClientRoutes(page, origin);
    await page.route(`${origin}/remote/v1/update`, (route) =>
      route.fulfill({
        json: {
          enabled: true,
          currentVersion: "1.0.21",
          availableVersion: null,
          channel: "beta",
          operation: "idle",
        },
      }),
    );
    await page.goto(`${origin}/remote/`);
    await page.locator("#drawerBack").click();
    await page.locator("#drawerSettingsButton").click();
    await page.getByRole("tab", { name: "App", exact: true }).click();
    await page.getByRole("button", { name: "Open update", exact: true }).click();

    const dialog = page.getByRole("dialog", { name: "Connected PC update" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading")).toHaveText("Connected PC update");
    await expect(dialog.locator(".lifecycle-version")).toContainText("1.0.21");
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await page.screenshot({
      path: `../.screenshots/remote-update-${new URL(origin).hostname}.png`,
    });
  });
}
