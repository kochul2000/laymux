import {
  repairTerminalOutputEnvelope,
  type TerminalOutputEnvelopeRepairResponse,
  type TerminalOutputEnvelopeRepairStatus,
  type TerminalOutputV3RepairRequest,
} from "./tauri-api";

export type { TerminalOutputV3RepairRequest };
export type TerminalOutputIdleProbe = (
  request: Readonly<TerminalOutputV3RepairRequest>,
) => Promise<boolean>;

export type TerminalOutputV3RepairStatus = TerminalOutputEnvelopeRepairStatus;
export type TerminalOutputV3RepairResponse = TerminalOutputEnvelopeRepairResponse;
export type TerminalOutputV3Repairer = (
  request: Readonly<TerminalOutputV3RepairRequest>,
) => Promise<TerminalOutputV3RepairResponse>;

export type TerminalOutputV3RepairWaitOutcome =
  | { readonly kind: "response"; readonly response: TerminalOutputV3RepairResponse }
  | { readonly kind: "rejected" }
  | { readonly kind: "timeout" }
  | { readonly kind: "stale" };

/** Owns the one uncancellable bridge wait without owning output recovery. */
export class TerminalOutputV3RepairTransport {
  private cancelWait: (() => void) | undefined;
  private completeProbe: ((idle: boolean) => void) | undefined;

  constructor(
    private readonly timeoutMs: number,
    private readonly repair: TerminalOutputV3Repairer = invokeRepair,
    private readonly isCurrent: () => boolean = () => true,
  ) {}

  /** 직접 확인한 누락은 대기 없이 같은 요청의 복구 단계로 진입한다. */
  expedite(): void {
    this.completeProbe?.(false);
  }

  directWinner(): void {
    if (this.completeProbe) this.cancelWait?.();
  }

  wait(
    request: Readonly<TerminalOutputV3RepairRequest>,
    probe?: TerminalOutputIdleProbe,
  ): Promise<TerminalOutputV3RepairWaitOutcome> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (outcome: TerminalOutputV3RepairWaitOutcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.cancelWait === cancel) {
          this.cancelWait = undefined;
          this.completeProbe = undefined;
        }
        resolve(outcome);
      };
      const cancel = () => finish({ kind: "stale" });
      const timer = setTimeout(() => finish({ kind: "timeout" }), this.timeoutMs);
      this.cancelWait = cancel;
      const invoke = () => {
        if (!this.isCurrent()) return cancel();
        try {
          void Promise.resolve(this.repair(request)).then(
            (response) => finish({ kind: "response", response }),
            () => finish({ kind: "rejected" }),
          );
        } catch {
          finish({ kind: "rejected" });
        }
      };
      if (!probe) return invoke();
      // 같은 15초 타이머를 유지한다. 이전 묶음이 다음 요청을 건드릴 수 없다.
      const complete = (idle: boolean) => {
        if (this.completeProbe !== complete) return;
        this.completeProbe = undefined;
        if (idle) finish({ kind: "response", response: { status: "idle", envelope: null } });
        else invoke();
      };
      this.completeProbe = complete;
      const fallback = () => complete(false);
      try {
        void probe(request).then(complete, fallback);
      } catch {
        fallback();
      }
    });
  }

  dispose(): void {
    this.cancelWait?.();
    this.cancelWait = undefined;
  }
}

function invokeRepair(
  request: Readonly<TerminalOutputV3RepairRequest>,
): Promise<TerminalOutputV3RepairResponse> {
  return repairTerminalOutputEnvelope(
    request.terminalId,
    request.generation,
    request.token,
    request.envelopeId,
    request.grantId,
    request.seqStart,
  );
}
