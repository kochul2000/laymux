import type { TerminalOutputEnvelopePayload } from "./terminal-output-envelope";
import type { TerminalInputEchoMark } from "./terminal-input-echo";

export interface TerminalOutputBinaryNotice {
  transport: "binary";
  version: number;
  generation: number;
  leaseToken: string;
  envelopeId: number;
  grantId: string | null;
  seqStart: number;
  seqEnd: number;
  /** 이 봉투가 사람 입력 뒤의 첫 출력을 실었을 때 호스트가 붙인다 (ADR-0413). */
  echo?: TerminalInputEchoMark;
}

const MAX_PACKET_BYTES = 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });

function isByte(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}

/**
 * Tauri의 커스텀 프로토콜은 바이너리 응답을 `ArrayBuffer`로 주지만, 한 번 실패해 postMessage로
 * 폴백한 뒤에는 같은 바이트를 숫자 배열로 준다 (ADR-0415). 그 밖의 값은 그대로 돌려주어
 * 디코더가 거절하게 한다.
 */
function packetOf(response: unknown): unknown {
  if (!Array.isArray(response) || response.length >= MAX_PACKET_BYTES) return response;
  return response.every(isByte) ? new Uint8Array(response).buffer : response;
}

/** Metadata is decoded once; raw data remains a view of the IPC buffer. */
export function decodeTerminalOutputBinary(packet: unknown): TerminalOutputEnvelopePayload {
  if (
    !(packet instanceof ArrayBuffer) ||
    packet.byteLength < 5 ||
    packet.byteLength >= MAX_PACKET_BYTES
  ) {
    throw new Error("invalid terminal output binary packet size");
  }
  const headerBytes = new DataView(packet).getUint32(0, true);
  if (headerBytes === 0 || 4 + headerBytes >= packet.byteLength) {
    throw new Error("invalid terminal output binary metadata boundary");
  }
  const metadata: unknown = JSON.parse(decoder.decode(new Uint8Array(packet, 4, headerBytes)));
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new Error("invalid terminal output binary metadata");
  }
  // The existing v3 normalizer validates identity, geometry and ranges.
  return {
    ...metadata,
    data: new Uint8Array(packet, 4 + headerBytes),
  } as TerminalOutputEnvelopePayload;
}

function isNotice(value: unknown): value is TerminalOutputBinaryNotice {
  return (
    !!value && typeof value === "object" && "transport" in value && value.transport === "binary"
  );
}

/** 알림에 붙어 온 입력 표본. 봉투를 통째로 실은 이벤트에는 없다. */
export function inputEchoOf(
  payload: TerminalOutputEnvelopePayload | TerminalOutputBinaryNotice,
): TerminalInputEchoMark | undefined {
  return isNotice(payload) ? payload.echo : undefined;
}

/** Notifications are hints; immutable bytes remain in the bounded Rust slot. */
export class TerminalOutputBinaryReceiver {
  private pending: TerminalOutputBinaryNotice | undefined;
  private reading = false;
  private disposed = false;

  constructor(
    private readonly pull: (notice: TerminalOutputBinaryNotice) => Promise<unknown>,
    private readonly receive: (envelope: TerminalOutputEnvelopePayload) => void,
    private readonly invalid: (error: Error) => void,
  ) {}

  accept(payload: TerminalOutputEnvelopePayload | TerminalOutputBinaryNotice): void {
    if (this.disposed) return;
    if (!isNotice(payload)) {
      this.receive(payload);
      return;
    }
    this.pending = payload;
    if (!this.reading) void this.drain();
  }

  dispose(): void {
    this.disposed = true;
    this.pending = undefined;
  }

  private async drain(): Promise<void> {
    this.reading = true;
    try {
      while (this.pending && !this.disposed) {
        const notice = this.pending;
        this.pending = undefined;
        let packet: unknown;
        try {
          packet = packetOf(await this.pull(notice));
        } catch {
          // The exact watchdog repairs notification/read loss. Do not start
          // timeout retries beside an uncancellable physical read.
          continue;
        }
        if (this.disposed) return;
        if (packet instanceof ArrayBuffer && packet.byteLength === 0) continue; // receipt/retirement won the race
        try {
          this.receive(decodeTerminalOutputBinary(packet));
        } catch (error) {
          this.invalid(error instanceof Error ? error : new Error(String(error)));
        }
      }
    } finally {
      this.reading = false;
    }
  }
}
