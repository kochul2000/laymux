import { describe, expect, it, vi } from "vitest";
import {
  decodeTerminalOutputBinary,
  TerminalOutputBinaryReceiver,
  type TerminalOutputBinaryNotice,
} from "./terminal-output-binary";

const notice: TerminalOutputBinaryNotice = {
  transport: "binary",
  version: 3,
  generation: 1,
  leaseToken: "lease",
  envelopeId: 2,
  grantId: null,
  seqStart: 10,
  seqEnd: 13,
};
function frame(): ArrayBuffer {
  const header = new TextEncoder().encode(
    JSON.stringify({
      version: 3,
      generation: 1,
      leaseToken: "한글",
      envelopeId: 2,
      grantId: null,
      seqStart: 10,
      seqEnd: 13,
      deltaEnds: [3],
      geometryRuns: [{ deltaIndex: 0, geometry: { revision: 1, cols: 80, rows: 24 } }],
    }),
  );
  const result = new Uint8Array(4 + header.length + 3);
  new DataView(result.buffer).setUint32(0, header.length, true);
  result.set(header, 4);
  result.set([0, 128, 255], 4 + header.length);
  return result.buffer;
}

describe("terminal output binary delivery", () => {
  it("decodes UTF-8 metadata and views all byte values without copying", () => {
    const packet = frame();
    const decoded = decodeTerminalOutputBinary(packet);
    expect(decoded.leaseToken).toBe("한글");
    expect(decoded.data).toEqual(new Uint8Array([0, 128, 255]));
    expect((decoded.data as Uint8Array).buffer).toBe(packet);
  });
  it("rejects a truncated or out-of-bounds binary header", () => {
    expect(() => decodeTerminalOutputBinary(new ArrayBuffer(3))).toThrow();
    const packet = frame();
    new DataView(packet).setUint32(0, packet.byteLength, true);
    expect(() => decodeTerminalOutputBinary(packet)).toThrow();
  });
  it("keeps one binary pull in flight and only the newest notification hint", async () => {
    let complete!: (data: ArrayBuffer) => void;
    const pull = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<ArrayBuffer>((r) => {
            complete = r;
          }),
      )
      .mockResolvedValue(new ArrayBuffer(0));
    const receive = vi.fn();
    const invalid = vi.fn();
    const receiver = new TerminalOutputBinaryReceiver(pull, receive, invalid);
    receiver.accept(notice);
    receiver.accept({ ...notice, envelopeId: 3 });
    receiver.accept({ ...notice, envelopeId: 4 });
    expect(pull).toHaveBeenCalledTimes(1);
    complete(frame());
    await vi.waitFor(() => expect(pull).toHaveBeenCalledTimes(2));
    expect(pull.mock.calls[1][0].envelopeId).toBe(4);
    expect(receive).toHaveBeenCalledTimes(1);
    expect(invalid).not.toHaveBeenCalled();
  });
  it("ignores a late completion after disposal", async () => {
    let complete!: (data: ArrayBuffer) => void;
    const receive = vi.fn();
    const receiver = new TerminalOutputBinaryReceiver(
      () =>
        new Promise<ArrayBuffer>((r) => {
          complete = r;
        }),
      receive,
      vi.fn(),
    );
    receiver.accept(notice);
    receiver.dispose();
    complete(frame());
    await Promise.resolve();
    expect(receive).not.toHaveBeenCalled();
  });
});

/** Tauri가 postMessage로 폴백하면 `Vec<u8>` 응답이 JSON 숫자 배열로 온다. */
function fallback(packet: ArrayBuffer): number[] {
  return JSON.parse(JSON.stringify([...new Uint8Array(packet)])) as number[];
}

describe("terminal output binary delivery over the postMessage fallback", () => {
  async function deliver(packet: unknown) {
    const receive = vi.fn();
    const invalid = vi.fn();
    const receiver = new TerminalOutputBinaryReceiver(async () => packet, receive, invalid);
    receiver.accept(notice);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { receive, invalid };
  }

  it("숫자 배열로 온 봉투를 ArrayBuffer와 똑같이 읽는다", async () => {
    const { receive, invalid } = await deliver(fallback(frame()));
    expect(invalid).not.toHaveBeenCalled();
    expect(receive).toHaveBeenCalledTimes(1);
    expect(receive.mock.calls[0][0]).toEqual(decodeTerminalOutputBinary(frame()));
    expect(receive.mock.calls[0][0].data).toEqual(new Uint8Array([0, 128, 255]));
  });

  it("빈 숫자 배열은 이미 처리된 봉투이므로 터미널을 멈추지 않는다", async () => {
    const { receive, invalid } = await deliver([]);
    expect(receive).not.toHaveBeenCalled();
    expect(invalid).not.toHaveBeenCalled();
  });

  it.each([
    ["바이트가 아닌 값이 든 배열", () => [...fallback(frame()).slice(0, -1), 256]],
    ["소수가 든 배열", () => [...fallback(frame()).slice(0, -1), 1.5]],
    ["문자열이 든 배열", () => [...fallback(frame()).slice(0, -1), "1"]],
    ["상한을 넘는 배열", () => new Array(1024 * 1024).fill(0)],
    ["객체", () => ({ byteLength: 0 })],
    ["null", () => null],
  ])("%s은 잘못된 봉투로 알린다", async (_name, packet) => {
    const { receive, invalid } = await deliver(packet());
    expect(receive).not.toHaveBeenCalled();
    expect(invalid).toHaveBeenCalledTimes(1);
  });
});
