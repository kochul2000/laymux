import { test, expect } from "./fixtures";

/** Helper: hover over pane to reveal PaneControlBar. */
async function hoverPane(page: import("@playwright/test").Page, index: number) {
  const pane = page.locator(`[data-testid='workspace-pane-${index}']`);
  await pane.hover();
  await expect(pane.locator("[data-testid='pane-control-bar']")).toBeVisible({ timeout: 3000 });
}

test.describe("TerminalView", () => {
  test("terminal view renders in default pane", async ({ appPage: page }) => {
    // Default workspace has a TerminalView pane
    await expect(page.getByTestId("view-terminal")).toBeVisible();
  });

  test("terminal view has xterm container", async ({ appPage: page }) => {
    // The terminal container div should be present (even if xterm can't fully render)
    const terminalView = page.locator("[data-testid^='terminal-view-']");
    await expect(terminalView.first()).toBeVisible();
  });
});

test.describe("EmptyView", () => {
  test("empty view shows view selection buttons", async ({ appPage: page }) => {
    // Split to get an empty pane
    await hoverPane(page, 0);
    await page.getByTestId("pane-control-split-v").click();

    const emptyView = page.locator("[data-testid='workspace-pane-1'] [data-testid='empty-view']");
    await expect(emptyView).toBeVisible();
    await expect(emptyView).toContainText("Select a view");
  });

  test("empty view has terminal and memo options", async ({ appPage: page }) => {
    await hoverPane(page, 0);
    await page.getByTestId("pane-control-split-v").click();

    const emptyView = page.locator("[data-testid='workspace-pane-1'] [data-testid='empty-view']");
    // Terminal profiles (PowerShell, WSL) and Memo
    await expect(emptyView.getByTestId("empty-view-terminal-PowerShell")).toBeVisible();
    await expect(emptyView.getByTestId("empty-view-memo")).toBeVisible();
  });

  test("clicking terminal option in EmptyView switches to TerminalView", async ({
    appPage: page,
  }) => {
    await hoverPane(page, 0);
    await page.getByTestId("pane-control-split-v").click();

    // Click PowerShell terminal in the empty view
    const emptyView = page.locator("[data-testid='workspace-pane-1'] [data-testid='empty-view']");
    await emptyView.getByTestId("empty-view-terminal-PowerShell").click();

    // Should now have a terminal view in pane 1
    await expect(
      page.locator("[data-testid='workspace-pane-1'] [data-testid='view-terminal']"),
    ).toBeVisible();
  });

  test("clicking Memo in EmptyView switches to MemoView", async ({ appPage: page }) => {
    await hoverPane(page, 0);
    await page.getByTestId("pane-control-split-v").click();

    const emptyView = page.locator("[data-testid='workspace-pane-1'] [data-testid='empty-view']");
    await emptyView.getByTestId("empty-view-memo").click();

    await expect(
      page.locator("[data-testid='workspace-pane-1'] [data-testid='view-memo']"),
    ).toBeVisible();
  });
});

test.describe("IssueReporterView", () => {
  test("capture button takes screenshot and shows preview", async ({ appPage: page }) => {
    // Intercept the screenshot API call
    await page.route("**/api/v1/screenshot", (route) => {
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          path: "/tmp/test-screenshot.png",
          dataUrl:
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        }),
      });
    });

    // Switch pane to IssueReporterView
    await hoverPane(page, 0);
    await page.getByTestId("pane-control-view-select").selectOption("IssueReporterView");
    await expect(page.getByTestId("issue-reporter-view")).toBeVisible();

    // Initially shows "No screenshot"
    await expect(page.getByText("No screenshot")).toBeVisible();

    // Click Capture button
    await page.getByRole("button", { name: /Capture/ }).click();

    // Screenshot should be captured
    await expect(page.getByText("Screenshot captured")).toBeVisible({ timeout: 5000 });

    // Preview image should be visible
    await expect(page.locator("img[alt='Screenshot preview']")).toBeVisible();
  });

  test("capture button can re-take screenshot", async ({ appPage: page }) => {
    let captureCount = 0;
    await page.route("**/api/v1/screenshot", (route) => {
      captureCount++;
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          path: `/tmp/screenshot-${captureCount}.png`,
          dataUrl:
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        }),
      });
    });

    // Switch pane to IssueReporterView
    await hoverPane(page, 0);
    await page.getByTestId("pane-control-view-select").selectOption("IssueReporterView");

    // First capture — wait for transition from "No screenshot" to "Screenshot captured"
    await page.getByRole("button", { name: /Capture/ }).click();
    await expect(page.getByText("Screenshot captured")).toBeVisible({ timeout: 5000 });
    expect(captureCount).toBe(1);

    // Second capture — button click triggers "Capturing..." then back to "Screenshot captured"
    const [response] = await Promise.all([
      page.waitForResponse("**/api/v1/screenshot"),
      page.getByRole("button", { name: /Capture/ }).click(),
    ]);
    expect(response.ok()).toBe(true);
    await expect(page.getByText("Screenshot captured")).toBeVisible({ timeout: 5000 });
    expect(captureCount).toBe(2);
  });
});

test.describe("SettingsView (via dock)", () => {
  const dockTest = test.extend<{ settings: import("@playwright/test").Locator }>({
    settings: async ({ appPage }, use) => {
      // 420px 이하에서는 사이드바 대신 작은 화면용 선택기가 표시된다.
      const handle = appPage.getByTestId("dock-resize-handle-left");
      await handle.hover();
      const box = (await handle.boundingBox())!;
      await appPage.mouse.down();
      await appPage.mouse.move(box.x + 360, box.y + box.height / 2);
      await appPage.mouse.up();
      await appPage.getByTestId("dock-icon-SettingsView").click();
      const settings = appPage.getByTestId("dock-left").getByTestId("settings-view");
      await expect(settings).toBeVisible();
      await use(settings);
    },
  });

  dockTest("renders settings view with sidebar navigation", async ({ settings }) => {
    // Settings view uses sidebar navigation, not h2 headings
    await expect(settings.locator("[data-testid='sidebar-open-json']")).toBeVisible();
    await expect(settings.locator("[data-testid='nav-profile-defaults']")).toBeVisible();
  });

  dockTest("toggles Codex transcript pointer scrolling", async ({ settings }) => {
    await settings.getByTestId("nav-codex").click();
    const toggle = settings.getByTestId("codex-transcript-scroll-toggle");
    await expect(toggle).toBeVisible();
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
  });

  dockTest("font face select has default value", async ({ settings }) => {
    // Font inputs are in Profile Defaults section
    await settings.getByTestId("nav-profile-defaults").click();
    const fontSelect = settings.getByTestId("font-face-input");
    await expect(fontSelect).toBeVisible();
    const value = await fontSelect.inputValue();
    expect(value).toBeTruthy();
  });

  dockTest("font size input has numeric value", async ({ settings }) => {
    await settings.getByTestId("nav-profile-defaults").click();
    const sizeInput = settings.getByTestId("font-size-input");
    await expect(sizeInput).toBeVisible();
    const value = await sizeInput.inputValue();
    expect(parseInt(value)).toBeGreaterThan(0);
  });

  dockTest("changing font size updates the input", async ({ settings }) => {
    await settings.getByTestId("nav-profile-defaults").click();
    const sizeInput = settings.getByTestId("font-size-input");
    await expect(sizeInput).toBeVisible();
    await sizeInput.fill("18");
    await expect(sizeInput).toHaveValue("18");
  });

  dockTest("default profile selector has options", async ({ settings }) => {
    const select = settings.getByTestId("default-profile-select");
    await expect(select).toBeVisible();

    const options = select.locator("option");
    const count = await options.count();
    expect(count).toBeGreaterThanOrEqual(1);
  });

  dockTest("profiles section shows profile nav in sidebar", async ({ settings }) => {
    // Profiles are listed in the sidebar navigation
    await expect(settings.getByTestId("add-profile-btn")).toBeVisible();
  });

  dockTest("add profile button creates a new profile entry", async ({ settings }) => {
    const profiles = settings.locator("[data-testid^='remove-profile-']");
    const profilesBefore = await profiles.count();

    await settings.getByTestId("add-profile-btn").click();

    await expect(profiles).toHaveCount(profilesBefore + 1);
  });

  dockTest("remove profile button removes the profile", async ({ settings }) => {
    // Add a new profile
    await settings.getByTestId("add-profile-btn").click();

    // Count profiles before removal
    const profiles = settings.locator("[data-testid^='remove-profile-']");
    const countBefore = await profiles.count();

    // Hover the parent row to make the remove button visible (group-hover:inline)
    const lastProfile = profiles.last();
    await lastProfile.locator("..").hover();
    await lastProfile.click();
    await lastProfile.click();

    await expect(profiles).toHaveCount(countBefore - 1);
  });

  dockTest("save button exists", async ({ settings }) => {
    const saveBtn = settings.getByTestId("save-settings-btn");
    await expect(saveBtn).toBeVisible();
  });

  dockTest("color schemes section has add button", async ({ settings }) => {
    // Navigate to Color Schemes section
    await settings.getByTestId("nav-colorSchemes").click();
    await expect(settings.getByTestId("add-color-scheme-btn")).toBeVisible();
  });

  dockTest("add color scheme creates an entry", async ({ settings }) => {
    await settings.getByTestId("nav-colorSchemes").click();
    const schemes = settings.getByRole("combobox").locator("option:not(:disabled)");
    const before = await schemes.count();
    await settings.getByTestId("add-color-scheme-btn").click();
    await expect(schemes).toHaveCount(before + 1);
  });

  dockTest("keybindings section has add button", async ({ settings }) => {
    // Navigate to Keybindings section
    await settings.getByTestId("nav-keybindings").click();
    await expect(settings.getByTestId("add-keybinding-btn")).toBeVisible();
  });

  dockTest("add keybinding creates an entry", async ({ settings }) => {
    await settings.getByTestId("nav-keybindings").click();
    await settings.getByTestId("add-keybinding-btn").click();
    await expect(settings.locator("[data-testid='remove-keybinding-0']")).toBeVisible();
  });
});

test.describe("SettingsView (via modal with Ctrl+,)", () => {
  test("Ctrl+, opens settings modal", async ({ appPage: page }) => {
    await page.keyboard.press("Control+,");
    await expect(page.getByTestId("settings-modal")).toBeVisible();
    await expect(page.getByTestId("settings-modal").getByTestId("settings-view")).toBeVisible();
  });

  test("clicking modal backdrop closes settings modal", async ({ appPage: page }) => {
    await page.keyboard.press("Control+,");
    await expect(page.getByTestId("settings-modal")).toBeVisible();

    await page.getByTestId("settings-modal-backdrop").click({ position: { x: 10, y: 10 } });
    await expect(page.getByTestId("settings-modal")).not.toBeVisible();
  });
});
