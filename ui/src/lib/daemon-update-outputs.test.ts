import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getTerminalSerializeMap,
  registerTerminalSerializer,
  unregisterTerminalSerializer,
} from "./terminal-serialize-registry";
import {
  cacheDaemonUpdateOutputs,
  cacheTerminalOutputs,
  cancelUpdateOutputCache,
  startUpdateOutputCache,
} from "./persist-session";
import { createUpdateActivity } from "./update-activity";
import { setBlockPersist } from "./settings-write-guard";

import {
  CHECKPOINT_STAGE_TIMEOUT_MS,
  CHECKPOINT_UNANSWERED_HOLD_MS,
  _resetCheckpointWaits,
} from "./checkpoint-deadline";

// 응답을 기다리는 쓰기가 있을 때는 기한(ADR-0411)보다 짧게만 시간을 흘린다.
const SETTLE_MS = 100;

const { save, clean, defaults } = vi.hoisted(() => ({
  save: vi.fn<(id: string, data: string) => Promise<void>>(),
  clean: vi.fn().mockResolvedValue(0),
  defaults: { maxOutputCacheKB: 256 },
}));
vi.mock("./tauri-api", () => ({ saveTerminalOutputCache: save, cleanTerminalOutputCache: clean }));
vi.mock("@/stores/workspace-store", () => ({
  useWorkspaceStore: {
    getState: () => ({
      workspaces: [{ name: "작업", panes: [{ layers: [{ id: "a" }, { id: "b" }] }] }],
    }),
  },
}));
vi.mock("@/stores/dock-store", () => ({
  useDockStore: { getState: () => ({ docks: [{ position: "left", panes: [{ id: "dock" }] }] }) },
}));
vi.mock("@/stores/settings-store", () => ({
  useSettingsStore: { getState: () => ({ profileDefaults: defaults }) },
}));

function mount(id: string, initial: string) {
  let data = initial;
  let revision = 0;
  const serialize = Object.assign(
    vi.fn(() => data),
    { revision: () => revision },
  );
  registerTerminalSerializer(id, serialize);
  return {
    serialize,
    write(value: string) {
      data = value;
      revision++;
    },
  };
}

describe("데몬 인계 출력 캐시", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    save.mockReset().mockResolvedValue(undefined);
    clean.mockClear();
    defaults.maxOutputCacheKB = 256;
  });
  afterEach(() => {
    cancelUpdateOutputCache();
    setBlockPersist(false);
    _resetCheckpointWaits();
    for (const id of getTerminalSerializeMap().keys()) unregisterTerminalSerializer(id);
    vi.useRealTimers();
  });

  it.each([true, false])(
    "먼저 시작한 요청이 끝나면 쓰기 중인 레이어와 독만 표시한다 (인계=%s)",
    async (handoff) => {
      mount(handoff ? "a" : "terminal-a", "secret");
      mount("b", "secret");
      mount("dock", "secret");
      const resolve: (() => void)[] = [];
      save.mockImplementation(() => new Promise<void>((done) => resolve.push(done)));
      const send = vi.fn().mockResolvedValue(undefined);
      const activity = createUpdateActivity(handoff, send);
      const writing = handoff
        ? cacheDaemonUpdateOutputs(activity.report, activity)
        : cacheTerminalOutputs(activity.report, true, activity);
      await vi.advanceTimersByTimeAsync(0);
      expect(save).toHaveBeenCalledTimes(3);
      const stage = handoff ? "handoff" : "caching";
      expect(send).toHaveBeenLastCalledWith({
        stage,
        completed: 0,
        total: 3,
        activity: { action: "outputs", pane: { workspace: "작업", number: 1 } },
      });
      resolve[0]();
      await vi.advanceTimersByTimeAsync(0);
      expect(send).toHaveBeenLastCalledWith({
        stage,
        completed: 1,
        total: 3,
        activity: { action: "outputs", pane: { workspace: "작업", number: 2 } },
      });
      resolve[1]();
      await vi.advanceTimersByTimeAsync(0);
      expect(send).toHaveBeenLastCalledWith({
        stage,
        completed: 2,
        total: 3,
        activity: { action: "outputs", pane: { dock: "left", number: 1 } },
      });
      resolve[2]();
      await writing;
      expect(send.mock.calls.at(-1)?.[0].activity?.pane).toBeUndefined();
      expect(JSON.stringify(send.mock.calls)).not.toContain("secret");
      expect(JSON.stringify(send.mock.calls)).not.toContain("terminal-a");
      expect(clean).toHaveBeenCalledTimes(handoff ? 0 : 1);
    },
  );

  it("일부 복원 정보 저장 후에도 실패 응답 전 마지막 쓰기 대상을 갱신한다", async () => {
    mount("a", "first");
    mount("b", "second");
    let finish!: () => void;
    save.mockResolvedValueOnce(undefined).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const send = vi.fn().mockRejectedValue(new Error("알림 실패"));
    const writing = cacheTerminalOutputs(undefined, true, createUpdateActivity(false, send));
    await vi.advanceTimersByTimeAsync(0);
    const current = send.mock.calls.at(-1)?.[0];
    finish();
    await writing;
    expect(current).toEqual({
      stage: "caching",
      completed: 1,
      total: 2,
      activity: { action: "outputs", pane: { workspace: "작업", number: 2 } },
    });
    expect(clean).toHaveBeenCalledOnce();
  });

  it("다운로드 중 각 레이어와 독을 분산 저장하고 인계 때 변경된 항목만 직렬화한다", async () => {
    const a = mount("a", "A");
    const b = mount("b", "B");
    const dock = mount("dock", "D");
    const alias = mount("terminal-a", "alias");
    startUpdateOutputCache();
    startUpdateOutputCache();
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersToNextTimerAsync();
    expect(save).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect(save.mock.calls).toEqual([
      ["a", "A"],
      ["b", "B"],
      ["dock", "D"],
    ]);
    b.write("B2");
    const report = vi.fn();
    await cacheDaemonUpdateOutputs(report);
    expect(save.mock.calls.slice(3)).toEqual([["b", "B2"]]);
    expect(report).toHaveBeenLastCalledWith({ stage: "handoff", completed: 1, total: 1 });
    await cacheDaemonUpdateOutputs(report);
    expect(report).toHaveBeenCalledTimes(1);
    expect(a.serialize).toHaveBeenCalledTimes(1);
    expect(b.serialize).toHaveBeenCalledTimes(2);
    expect(dock.serialize).toHaveBeenCalledTimes(1);
    expect(alias.serialize).not.toHaveBeenCalled();
    expect(clean).not.toHaveBeenCalled();
  });

  it("새 마운트, 신규 레이어, 저장 상한 변경과 지워진 출력은 재사용하지 않는다", async () => {
    mount("a", "A");
    const b = mount("b", "B");
    startUpdateOutputCache();
    await vi.runAllTimersAsync();
    unregisterTerminalSerializer("a");
    mount("a", "A2");
    mount("dock", "d".repeat(1200) + "\nend");
    b.write("");
    await cacheDaemonUpdateOutputs(vi.fn());
    expect(save).toHaveBeenCalledWith("a", "A2");
    expect(save).toHaveBeenCalledWith("b", "");
    expect(save).toHaveBeenCalledWith("dock", "d".repeat(1200) + "\nend");
    defaults.maxOutputCacheKB = 1;
    await cacheDaemonUpdateOutputs(vi.fn());
    expect(save).toHaveBeenCalledWith("dock", "end");
  });

  it.each([true, false])(
    "사전 쓰기를 기다리는 동안 해당 pane을 알린다 (인계=%s)",
    async (handoff) => {
      let release!: () => void;
      save.mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      mount("b", "before");
      startUpdateOutputCache();
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      expect(save).toHaveBeenCalledWith("b", "before");
      const send = vi.fn().mockResolvedValue(undefined);
      const activity = createUpdateActivity(handoff, send);
      const writing = handoff
        ? cacheDaemonUpdateOutputs(activity.report, activity)
        : cacheTerminalOutputs(activity.report, true, activity);
      const waiting = send.mock.calls.at(-1)?.[0];
      release();
      await writing;
      expect(waiting).toEqual({
        stage: handoff ? "handoff" : "caching",
        completed: 0,
        total: null,
        activity: { action: "outputs", pane: { workspace: "작업", number: 2 } },
      });
      expect(save).toHaveBeenCalledTimes(handoff ? 1 : 2);
    },
  );

  it("빈 첫 화면은 기록 저장 중으로 가리키지 않는다", async () => {
    mount("a", "");
    mount("b", "live");
    const send = vi.fn().mockResolvedValue(undefined);
    const activity = createUpdateActivity(true, send);
    await cacheDaemonUpdateOutputs(activity.report, activity);
    expect(save).toHaveBeenCalledOnce();
    expect(
      new Set(
        send.mock.calls.filter(([p]) => p.activity?.pane).map(([p]) => p.activity.pane.number),
      ),
    ).toEqual(new Set([2]));
  });

  it("진행 중 사전 쓰기보다 늦게 최신 출력을 기록하며 다음 예약은 취소한다", async () => {
    let release!: () => void;
    save.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const a = mount("a", "before");
    mount("b", "pending");
    startUpdateOutputCache();
    await vi.advanceTimersToNextTimerAsync();
    a.write("after");
    const committing = cacheDaemonUpdateOutputs(vi.fn());
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(save.mock.calls).toEqual([["a", "before"]]);
    release();
    await committing;
    await vi.runAllTimersAsync();
    expect(save.mock.calls).toEqual([
      ["a", "before"],
      ["a", "after"],
      ["b", "pending"],
    ]);
  });

  it("사전 저장 실패를 재시도하고 최종 실패는 숨기지 않는다", async () => {
    mount("a", "A");
    save.mockRejectedValueOnce(new Error("warm")).mockRejectedValueOnce(new Error("commit"));
    startUpdateOutputCache();
    await vi.runAllTimersAsync();
    await expect(cacheDaemonUpdateOutputs(vi.fn())).rejects.toThrow();
    await cacheDaemonUpdateOutputs(vi.fn());
    expect(save).toHaveBeenCalledTimes(3);
  });

  it("미리 저장한 기록을 지울 때 쓰기가 실패하면 다음 인계에서 다시 비운다", async () => {
    const a = mount("a", "A");
    startUpdateOutputCache();
    await vi.runAllTimersAsync();
    a.write("");
    save.mockRejectedValueOnce(new Error("disk full"));
    await expect(cacheDaemonUpdateOutputs(vi.fn())).rejects.toThrow();
    await cacheDaemonUpdateOutputs(vi.fn());
    expect(save.mock.calls).toEqual([
      ["a", "A"],
      ["a", ""],
      ["a", ""],
    ]);
  });

  it("마운트의 수정 여부를 알 수 없으면 최신 데이터를 매번 직렬화한다", async () => {
    let data = "before";
    registerTerminalSerializer("a", () => data);
    await cacheDaemonUpdateOutputs(vi.fn());
    data = "after";
    await cacheDaemonUpdateOutputs(vi.fn());
    expect(save.mock.calls).toEqual([
      ["a", "before"],
      ["a", "after"],
    ]);
  });

  it("혼합 PTY와 명시적 종료는 늦은 사전 저장 뒤에 전체 기록을 다시 쓴다", async () => {
    let release!: () => void;
    save.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const a = mount("a", "A");
    mount("terminal-a", "alias");
    startUpdateOutputCache();
    await vi.advanceTimersToNextTimerAsync();
    a.write("B");
    cancelUpdateOutputCache();
    const full = cacheTerminalOutputs();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(save.mock.calls).toEqual([["a", "A"]]);
    expect(clean).not.toHaveBeenCalled();
    release();
    await full;
    expect(save.mock.calls).toEqual([
      ["a", "A"],
      ["a", "B"],
      ["terminal-a", "alias"],
    ]);
    expect(clean).toHaveBeenCalledTimes(1);
  });

  it("취소 후 예약 작업과 해제된 serializer는 실행하지 않고 기존 전체 저장은 유지한다", async () => {
    const a = mount("a", "A");
    const b = mount("b", "B");
    startUpdateOutputCache();
    cancelUpdateOutputCache();
    await vi.runAllTimersAsync();
    expect(save).not.toHaveBeenCalled();
    startUpdateOutputCache();
    unregisterTerminalSerializer("b");
    await vi.runAllTimersAsync();
    expect(b.serialize).not.toHaveBeenCalled();
    await cacheTerminalOutputs();
    expect(a.serialize).toHaveBeenCalledTimes(2);
    expect(clean).toHaveBeenCalledWith(["a", "b", "dock"]);
  });

  it("응답 없는 사전 쓰기는 큐를 붙잡지 못하고, 끝나기 전에는 같은 기록을 다시 쓰지 않는다", async () => {
    let finish!: () => void;
    save.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const a = mount("a", "old");
    mount("b", "B");
    startUpdateOutputCache();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(save.mock.calls).toEqual([["a", "old"]]);

    // 기한이 지나면 사전 저장은 다음 레이어로 넘어가고 인계도 차례를 얻는다.
    a.write("new");
    const handoff = cacheDaemonUpdateOutputs(vi.fn());
    const refused = expect(handoff).rejects.toThrow(
      'session checkpoint stage "outputs" (a) is still unanswered',
    );
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await refused;
    // 오래된 내용이 늦게 도착해 최신 기록을 덮지 못하도록 a는 다시 보내지 않았다.
    expect(save.mock.calls).toEqual([
      ["a", "old"],
      ["b", "B"],
    ]);

    finish();
    await vi.advanceTimersByTimeAsync(0);
    await cacheDaemonUpdateOutputs(vi.fn());
    expect(save.mock.calls.at(-1)).toEqual(["a", "new"]);
  });

  it("끝내 응답하지 않는 쓰기는 보류 상한 뒤 잃어버린 것으로 보고 다시 쓴다", async () => {
    save.mockReturnValueOnce(new Promise<void>(() => {}));
    const a = mount("a", "old");
    const first = cacheDaemonUpdateOutputs(vi.fn());
    const timedOut = expect(first).rejects.toThrow('stage "outputs"');
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await timedOut;
    a.write("new");
    await expect(cacheDaemonUpdateOutputs(vi.fn())).rejects.toThrow("still unanswered");

    // 재시작 전까지 영영 막히는 상태를 만들지 않는다.
    await vi.advanceTimersByTimeAsync(CHECKPOINT_UNANSWERED_HOLD_MS - CHECKPOINT_STAGE_TIMEOUT_MS);
    await cacheDaemonUpdateOutputs(vi.fn());
    expect(save.mock.calls).toEqual([
      ["a", "old"],
      ["a", "new"],
    ]);
  });

  it("만료된 요청의 인계와 전체 저장은 차례가 와도 아무것도 쓰지 않는다", async () => {
    mount("a", "A");
    await expect(cacheDaemonUpdateOutputs(vi.fn(), undefined, () => false)).rejects.toThrow(
      "update preparation request expired",
    );
    await expect(cacheTerminalOutputs(undefined, true, undefined, () => false)).rejects.toThrow(
      "update preparation request expired",
    );
    expect(save).not.toHaveBeenCalled();
    expect(clean).not.toHaveBeenCalled();
  });

  it("응답 없는 진행 보고는 단계 이름으로 인계를 끝내고 큐를 풀어 준다", async () => {
    mount("a", "A");
    const handoff = cacheDaemonUpdateOutputs(() => new Promise<void>(() => {}));
    const failure = expect(handoff).rejects.toThrow(
      'session checkpoint stage "progress" did not respond within 10s',
    );
    await vi.advanceTimersByTimeAsync(CHECKPOINT_STAGE_TIMEOUT_MS);
    await failure;
    mount("b", "B");
    await cacheDaemonUpdateOutputs(vi.fn());
    expect(save).toHaveBeenLastCalledWith("b", "B");
  });

  it("설정 복구 대기 중에는 사전 저장하지 않는다", async () => {
    mount("a", "A");
    setBlockPersist(true);
    startUpdateOutputCache();
    await vi.runAllTimersAsync();
    expect(save).not.toHaveBeenCalled();
  });
});
