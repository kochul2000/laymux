import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { FolderOpenIcon } from "@/components/ui/icons";
import { useOsHandoff } from "@/hooks/useOsHandoff";
import { exportDiagnostics } from "@/lib/tauri-api";
import { SettingsField, SettingsGroup } from "./SettingsLayout";

/**
 * 진단 파일들을 한 묶음으로 내보낸다
 * ([ADR-0412](../../../../../docs/adr/0412-app-diagnostic-log-and-export.md)).
 *
 * 무엇을 묶고 어디에 만들지는 Rust가 정한다. 이 화면은 요청하고 결과 위치를 보여 준다.
 */
export function DiagnosticsGroup() {
  const { t } = useTranslation("settings");
  const { t: tCommon } = useTranslation("common");
  const { request, failureFor } = useOsHandoff();
  const [busy, setBusy] = useState(false);
  const [exported, setExported] = useState<string>();
  const [error, setError] = useState<string>();

  const exportNow = async () => {
    setBusy(true);
    setError(undefined);
    // 이전 묶음의 경로가 방금 결과로 읽히지 않게 한다.
    setExported(undefined);
    try {
      setExported((await exportDiagnostics()).path);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  };
  const revealFailure = exported ? failureFor(exported) : null;

  return (
    <SettingsGroup title={t("diagnostics.title")} description={t("diagnostics.description")}>
      <SettingsField
        label={t("diagnostics.export")}
        desc={
          <>
            {t("diagnostics.exportDesc")}
            {/* 늘 있는 자리여야 새로 생긴 결과를 화면 읽기 프로그램이 알린다. */}
            <span role="status" className="sr-only">
              {exported ? `${t("diagnostics.exported")}: ${exported}` : ""}
            </span>
            {error && (
              <span
                role="alert"
                data-testid="diagnostics-error"
                className="mt-1 block"
                style={{ color: "var(--red)" }}
              >
                {t("diagnostics.failed", { error })}
              </span>
            )}
          </>
        }
      >
        <Button
          data-testid="diagnostics-export-btn"
          disabled={busy}
          title={busy ? t("diagnostics.exporting") : undefined}
          onClick={() => void exportNow()}
        >
          {busy ? t("diagnostics.exporting") : t("diagnostics.exportAction")}
        </Button>
      </SettingsField>
      {exported && (
        <SettingsField
          label={t("diagnostics.exported")}
          desc={
            <>
              <span data-testid="diagnostics-export-path" className="break-all select-text">
                {exported}
              </span>
              {revealFailure && (
                <span
                  role="alert"
                  data-testid="diagnostics-reveal-error"
                  className="mt-1 block"
                  style={{ color: "var(--red)" }}
                >
                  {revealFailure}
                </span>
              )}
            </>
          }
        >
          <Button
            icon={<FolderOpenIcon />}
            data-testid="diagnostics-reveal-btn"
            onClick={() => request(exported, "reveal")}
          >
            {tCommon("osHandoff.reveal")}
          </Button>
        </SettingsField>
      )}
    </SettingsGroup>
  );
}
