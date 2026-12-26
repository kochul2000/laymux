import { test, expect, type Page } from "./fixtures";

/**
 * A blank pace bar is something seen on screen, so it is checked where the bars
 * have real boxes: jsdom can only read an inline width back.
 */

const PANE = "[data-testid='workspace-pane-1']";

// Reset text is wall-clock time in the zone it names, so the page keeps its
// clock in that zone.
test.use({ timezoneId: "Asia/Seoul" });

/** When the snapshot below was captured: 3h 11m into a session ending 3:30pm. */
const CAPTURED_AT = new Date("2026-12-26T13:41:00+09:00");

/**
 * What a probe held on 2026-12-26, when the weekly reset fell in the next
 * calendar year: the dates carry their year and two rows append their own
 * progress after a `·`.
 */
const CAPTURED = {
  configDir: "",
  status: { type: "ready" },
  session: { percent: 16, reset: "3:30pm (Asia/Seoul) · 3h 11m of 5h" },
  weekAll: { percent: 22, reset: "Jan 1, 2027, 12pm (Asia/Seoul) · day 2 of 7" },
  weekModel: { percent: 0, reset: "Jan 1, 2027, 12pm (Asia/Seoul)" },
  weekModelLabel: "Fable",
  plan: null,
  model: null,
  capturedAtMs: CAPTURED_AT.getTime(),
  nextQueryAtMs: null,
  rawScreen: null,
};

async function openUsageViewInSecondPane(page: Page) {
  const firstPane = page.locator("[data-testid='workspace-pane-0']");
  await firstPane.hover();
  await expect(firstPane.locator("[data-testid='pane-control-bar']")).toBeVisible({
    timeout: 3000,
  });
  await page.getByTestId("pane-control-split-v").click();

  await page.locator(`${PANE} [data-testid='empty-view-usage']`).click();
  await expect(page.locator(`${PANE} [data-testid='usage-view']`)).toBeVisible();
}

/** Share of its track a pace meter has filled, as drawn. */
async function paceFill(page: Page, rowKey: string): Promise<number> {
  const track = page.locator(`${PANE} [data-testid='usage-meter-pace-${rowKey}']`);
  // A row whose pace is unknown draws no meter, which should read as that
  // rather than as a timeout on its box.
  await expect(track, `pace meter of the ${rowKey} row`).toBeVisible();
  const trackBox = await track.boundingBox();
  const fillBox = await track.locator("> div").boundingBox();
  if (!trackBox || !fillBox) throw new Error(`pace meter of the ${rowKey} row has no box`);
  return fillBox.width / trackBox.width;
}

test.describe("UsageView", () => {
  test("draws the weekly pace bars when the reset text names its year", async ({
    appPage: page,
  }) => {
    await page.clock.setFixedTime(CAPTURED_AT);
    await openUsageViewInSecondPane(page);

    // The view starts listening asynchronously, so the publish is repeated
    // until it lands.
    await expect(async () => {
      await page.evaluate((snapshot) => {
        (
          window as unknown as {
            __tauriMockEmit: (name: string, payload: unknown) => void;
          }
        ).__tauriMockEmit("usage-snapshot-changed", snapshot);
      }, CAPTURED);
      await expect(page.locator(`${PANE} [data-testid='usage-percent-week-all']`)).toHaveText(
        "22%",
        { timeout: 250 },
      );
    }).toPass({ timeout: 5000 });

    expect(await paceFill(page, "session")).toBeCloseTo(0.64, 2);
    expect(await paceFill(page, "week-all")).toBeCloseTo(0.15, 2);
    expect(await paceFill(page, "week-model")).toBeCloseTo(0.15, 2);
    await expect(page.locator(`${PANE} [data-testid='usage-detail-week-all']`)).toContainText(
      "15% elapsed",
    );
  });
});
