import { useEffect, useState } from "react";
import { CheckIcon, CircleAlertIcon, LoaderCircleIcon } from "./icons";
import { closeActions } from "@/lib/close-progress";
import { paneLabel } from "@/lib/codex-checkpoint-error";
import {
  lifecycleCopy,
  activeLifecycleStep,
  lifecycleSteps,
  progressPercent,
  updateLine,
  type ExitProgress,
} from "@/lib/lifecycle-progress";
import "./lifecycle.css";

function CloseLine({
  progress,
  ko,
  failed,
}: {
  progress: ExitProgress;
  ko: boolean;
  failed: boolean;
}) {
  const { startedAt, detail, total, completed, stage } = progress;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (failed || startedAt === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [failed, startedAt]);
  if (!detail) return null;
  const [korean, english] = closeActions[detail.action];
  const timedOut = detail.outcome === "timeout";
  const label = ko
    ? `${korean} ${!failed ? "중" : timedOut ? "시간 초과" : "실패"}`
    : failed
      ? `${timedOut ? "Timed out" : "Failed"} · ${english}`
      : english;
  const pane = detail.terminalId ? paneLabel(detail.terminalId, true) : "";
  const round = detail.round && detail.round > 1 ? ` · ${detail.round}${ko ? "회" : "×"}` : "";
  const seconds = Math.max(0, Math.floor((now - (startedAt ?? now)) / 1000));
  const count =
    stage === "settling" || !total
      ? ""
      : `${stage === "interrupting" ? Math.min(total, completed + 1) : completed}/${total}`;
  return (
    <div
      className={`lifecycle-step-detail lifecycle-close-line${failed ? " is-failed" : ""}`}
      title={[label + round, pane, count].filter(Boolean).join(" · ")}
    >
      <span className="lifecycle-action">
        {label}
        {round}
      </span>
      {pane && <span className="lifecycle-pane">{pane}</span>}
      <span className="lifecycle-count">{count}</span>
      <span aria-live="off">
        {seconds}
        {ko ? "초" : "s"}
      </span>
    </div>
  );
}

export function LifecycleProgress({
  kind,
  cleanup,
  progress,
  ko = false,
  failed = false,
  skipPreparation = false,
  preparation,
}: {
  kind: "close" | "update";
  cleanup: boolean;
  progress: ExitProgress;
  ko?: boolean;
  failed?: boolean;
  skipPreparation?: boolean;
  preparation?: ExitProgress["stage"];
}) {
  const copy = lifecycleCopy[ko ? "ko" : "en"];
  const steps = lifecycleSteps(kind, { cleanup, skipPreparation, preparation });
  const active = steps.indexOf(activeLifecycleStep(progress.stage, skipPreparation));
  const percent = progress.stage === "interrupting" ? null : progressPercent(progress);
  const closeFailed = kind === "close" && failed;
  return (
    <ol className="lifecycle-steps" aria-live="polite">
      {steps.map((stage, index) => (
        <li
          key={stage}
          className={`lifecycle-step ${index === active ? "is-active" : ""} ${index < active ? "is-done" : ""}`}
          aria-current={index === active ? "step" : undefined}
        >
          <span className="lifecycle-step-icon">
            {index < active ? (
              <CheckIcon size={16} />
            ) : index === active && closeFailed ? (
              <CircleAlertIcon size={16} />
            ) : index === active ? (
              <LoaderCircleIcon size={16} className={failed ? "" : "lifecycle-spin"} />
            ) : (
              <span>{index + 1}</span>
            )}
          </span>
          <div className="lifecycle-step-body">
            <span>{copy[stage]}</span>
            {index === active && (
              <>
                {kind === "update" ? (
                  <div className="lifecycle-step-detail lifecycle-update-line">
                    {Object.entries(updateLine(progress, copy, failed)).map(([part, text]) =>
                      text ? (
                        <span key={part} className={`lifecycle-${part}`}>
                          {text}
                        </span>
                      ) : null,
                    )}
                  </div>
                ) : progress.detail ? (
                  <CloseLine key={progress.startedAt} progress={progress} ko={ko} failed={failed} />
                ) : (
                  <div className="lifecycle-step-detail">
                    {progress.stage === "settling"
                      ? copy.settling
                      : stage === "interrupting"
                        ? copy.interrupted
                        : ""}
                    <span>{percent !== null ? `${percent}%` : ""}</span>
                  </div>
                )}
                <div
                  hidden={closeFailed}
                  className="lifecycle-track"
                  role="progressbar"
                  aria-label={copy[stage]}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent ?? undefined}
                >
                  <div
                    className={
                      percent === null ? "lifecycle-bar is-indeterminate" : "lifecycle-bar"
                    }
                    style={{ width: percent === null ? "35%" : `${percent}%` }}
                  />
                </div>
              </>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
