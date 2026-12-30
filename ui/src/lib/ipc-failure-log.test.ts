import { describe, expect, it, vi } from "vitest";
import { installIpcFailureLog } from "./ipc-failure-log";

const COMMAND_URL = "http://ipc.localhost/get_terminal_states";

function setup(respond: () => Promise<Response>) {
  const original = vi.fn<typeof fetch>(respond);
  const target = { fetch: original as typeof fetch };
  const report = vi.fn();
  let tick = 100;
  const uninstall = installIpcFailureLog(target, report, () => (tick += 5));
  return { original, target, report, uninstall };
}

function json(body: BodyInit) {
  return new Response(body, {
    headers: { "content-type": "application/json", "tauri-response": "ok" },
  });
}

describe("IPC 실패 기록", () => {
  it("비어 있는 JSON 응답의 명령, 상태, 길이를 남기고 해석 실패로 거절한다", async () => {
    const { target, report } = setup(async () => json(""));
    const response = await target.fetch(COMMAND_URL, { method: "POST" });

    await expect(response.json()).rejects.toBeInstanceOf(SyntaxError);

    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith("[ipc] custom protocol request failed", {
      command: "get_terminal_states",
      stage: "body",
      error: "SyntaxError",
      status: 200,
      contentType: "application/json",
      tauriResponse: "ok",
      bytes: 0,
      elapsedMs: 5,
    });
  });

  it("글자 중간에서 잘린 응답도 받은 바이트 길이를 남긴다", async () => {
    const body = new TextEncoder().encode('{"a":"값').slice(0, -1);
    const { target, report } = setup(async () => json(body));
    await expect((await target.fetch(COMMAND_URL)).json()).rejects.toBeInstanceOf(SyntaxError);
    expect(report.mock.calls[0][1]).toMatchObject({ bytes: body.length });
  });

  it("본문의 내용은 기록에도, Tauri가 콘솔에 찍을 오류에도 싣지 않는다", async () => {
    const { target, report } = setup(async () => json('secret-pw-1234 {"a":1}'));
    const response = await target.fetch(COMMAND_URL);
    const error: unknown = await response.json().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(SyntaxError);
    expect(String(error) + String((error as Error).stack)).not.toContain("secret");
    expect(JSON.stringify(report.mock.calls)).not.toContain("secret");
  });

  it("보내지 못한 요청을 남기고 같은 오류로 거절한다", async () => {
    const failure = new TypeError("Failed to fetch");
    const { target, report } = setup(() => Promise.reject(failure));
    await expect(target.fetch("ipc://localhost/plugin%3Aevent%7Clisten")).rejects.toBe(failure);
    expect(report).toHaveBeenCalledWith("[ipc] custom protocol request failed", {
      command: "plugin:event|listen",
      stage: "request",
      error: "TypeError",
      elapsedMs: 5,
    });
  });

  it.each(["json", "text", "arrayBuffer"] as const)(
    "본문을 읽다 끊기면 남긴다 (%s)",
    async (method) => {
      const failure = new TypeError("network error");
      const { target, report } = setup(async () => {
        const body = new ReadableStream({ start: (controller) => controller.error(failure) });
        return new Response(body, { status: 200 });
      });
      const response = await target.fetch(COMMAND_URL);
      await expect(response[method]()).rejects.toBe(failure);
      expect(report).toHaveBeenCalledTimes(1);
      expect(report.mock.calls[0][1]).toMatchObject({ stage: "body", error: "TypeError" });
      expect(report.mock.calls[0][1]).not.toHaveProperty("bytes");
    },
  );

  it("성공한 응답의 값과 버퍼를 바꾸지 않고 아무것도 남기지 않는다", async () => {
    const parsed = setup(async () => json('{"a":[1,"한"]}'));
    expect(await (await parsed.target.fetch(COMMAND_URL)).json()).toEqual({ a: [1, "한"] });
    const raw = setup(async () => new Response(new Uint8Array([0, 255])));
    const buffer = await (await raw.target.fetch(COMMAND_URL)).arrayBuffer();
    expect(buffer).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(buffer)]).toEqual([0, 255]);
    expect(parsed.report).not.toHaveBeenCalled();
    expect(raw.report).not.toHaveBeenCalled();
  });

  it("IPC가 아닌 요청은 응답 객체까지 그대로 넘긴다", async () => {
    const response = json("");
    const { target, original, report } = setup(async () => response);
    const init = { method: "GET" };
    const result = await target.fetch("http://127.0.0.1:19280/api", init);
    expect(result).toBe(response);
    expect(Object.hasOwn(result, "json")).toBe(false);
    expect(original).toHaveBeenCalledWith("http://127.0.0.1:19280/api", init);
    await expect(result.json()).rejects.toBeInstanceOf(SyntaxError);
    expect(report).not.toHaveBeenCalled();
  });

  it("기록이 실패해도 호출자가 받는 오류는 그대로다", async () => {
    const failure = new TypeError("Failed to fetch");
    const { target, report } = setup(() => Promise.reject(failure));
    report.mockImplementation(() => {
      throw new Error("log failed");
    });
    await expect(target.fetch(COMMAND_URL)).rejects.toBe(failure);
  });

  it("되돌리면 원래 fetch로 돌아가고, 그 위에 올라간 래퍼는 두고 간다", () => {
    const first = setup(async () => json("{}"));
    first.uninstall();
    expect(first.target.fetch).toBe(first.original);

    const second = setup(async () => json("{}"));
    const above = vi.fn() as unknown as typeof fetch;
    second.target.fetch = above;
    second.uninstall();
    expect(second.target.fetch).toBe(above);
  });
});
