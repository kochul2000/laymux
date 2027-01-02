import assert from "node:assert/strict";

// 실제 dev의 사용자 입력 시도 횟수와 저장한 대화 ID를 비교한다.
// Rust 자체의 PTY 입력은 close_checkpoint의 쓰기 리비전 테스트에서 별도 검증한다.
// 종료 정리(Ctrl+C, 출력 캐시)는 실행하지 않고 항상 입력 차단을 해제한다.
export function codexCloseFixture(page, workspace, ids) {
  const invoke = (command, args = {}) =>
    page.evaluate(
      ({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args),
      { command, args },
    );
  const mode = (stateDetection) =>
    page.evaluate(async (stateDetection) => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const current = await invoke("load_settings");
      const codex = { ...current.codex, stateDetection };
      const { useSettingsStore } =
        await import("/src/stores/settings-store.ts");
      useSettingsStore.setState({ codex });
      await invoke("save_settings", { settings: { ...current, codex } });
    }, stateDetection);
  const inputCounts = () =>
    page.evaluate(async (ids) => {
      const { terminalInputDeliveryCounters } =
        await import("/src/lib/terminal-input-delivery-metrics.ts");
      return ids.map((id) => terminalInputDeliveryCounters(id).attempts);
    }, ids);
  const saved = async () => {
    const snapshot = await invoke("load_session_checkpoint");
    const panes = snapshot?.workspaces.find((w) => w.id === workspace)?.panes;
    const layers = panes?.flatMap((p) => (p.layers?.length ? p.layers : [p]));
    return ids.map((id) => {
      const proof = snapshot?.coverage.find((c) => c.terminalId === id);
      const view = layers?.find((l) => `terminal-${l.id}` === id)?.view;
      return proof?.state === "identified" &&
        proof.provider === "codex" &&
        proof.sessionId === view?.lastCodexSession
        ? proof.sessionId
        : null;
    });
  };
  const checkAutomaticSave = async (expected) => {
    const before = await inputCounts();
    const deadline = Date.now() + 20_000;
    let current;
    do {
      current = await saved();
      if (current.every((id, i) => id === expected[i])) break;
      await new Promise((resolve) => setTimeout(resolve, 300));
    } while (Date.now() < deadline);
    assert.deepEqual(
      current,
      expected,
      "종료 전에 각 대화가 자동 저장되어야 한다",
    );
    assert.deepEqual(
      await inputCounts(),
      before,
      "자동 저장 중 사용자 입력 시도 발생",
    );
  };
  const checkClose = async (expected, duringClose) => {
    const before = await inputCounts();
    const { token, reusedCheckpoint } = await invoke("begin_close_checkpoint");
    let commit;
    try {
      assert.equal(reusedCheckpoint, false);
      await duringClose?.();
      commit = await page.evaluate(async () => {
        const { flushSessionCheckpoint } =
          await import("/src/lib/persist-session.ts");
        return flushSessionCheckpoint({ reason: "close" });
      });
      assert.ok(commit.checkpointCommitId > 0);
      if (expected) assert.deepEqual(await saved(), expected);
    } finally {
      await invoke("finish_close_checkpoint", { token, committed: false });
    }
    assert.deepEqual(
      await inputCounts(),
      before,
      "종료 저장 중 사용자 입력 시도 발생",
    );
    return commit;
  };
  return { invoke, mode, checkAutomaticSave, checkClose };
}
