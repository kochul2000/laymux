import { expect, test } from "./fixtures";

test("기본 터미널이 빈 출력 스냅샷을 연결한다", async ({ appPage: page }) => {
  const id = "terminal-pane-e2e-1";
  await expect(page.getByTestId(`terminal-view-${id}`)).toBeVisible();
  await expect(async () => {
    const screen = await page.evaluate(async (terminalId) => {
      const registryPath = "/src/lib/terminal-serialize-registry.ts";
      const { getTerminalPtyInspector } = await import(registryPath);
      const snapshot = await getTerminalPtyInspector(terminalId)?.();
      return snapshot && { generation: snapshot.generation, seq: snapshot.seq };
    }, id);
    expect(screen).toEqual({ generation: 1, seq: 0 });
  }).toPass({ timeout: 5000 });
  const resumed = await page.evaluate(async (terminalId) => {
    const apiPath = "/src/lib/tauri-api.ts";
    const { resumeTerminalOutput } = await import(apiPath);
    return {
      current: await resumeTerminalOutput(terminalId, 1, 0),
      replaced: await resumeTerminalOutput(terminalId, 2, 0),
      beyondEnd: await resumeTerminalOutput(terminalId, 1, 1),
    };
  }, id);
  expect(resumed).toEqual({
    current: {
      generation: 1,
      seqStart: 0,
      seqEnd: 0,
      data: [],
      geometry: { revision: 0, cols: 80, rows: 24 },
    },
    replaced: null,
    beyondEnd: null,
  });
});

test("기본 IPC 모의 환경에서 터미널 세션을 저장하고 다시 읽는다", async ({ appPage: page }) => {
  await expect(page.getByTestId("terminal-view-terminal-pane-e2e-1")).toBeVisible();
  const saved = await page.evaluate(async () => {
    const persistPath = "/src/lib/persist-session.ts";
    const sessionPath = "/src/lib/local-session.ts";
    const { flushSessionCheckpoint } = await import(persistPath);
    const { loadLocalSession } = await import(sessionPath);
    await flushSessionCheckpoint({ reason: "mutation" });
    return loadLocalSession();
  });
  expect(saved).toMatchObject({
    cwdLookupFailed: false,
    attributionLookupFailed: false,
    workspaces: [
      {
        id: "ws-default",
        panes: [{ id: "pane-e2e-1", view: { type: "TerminalView", profile: "PowerShell" } }],
      },
    ],
  });
});
