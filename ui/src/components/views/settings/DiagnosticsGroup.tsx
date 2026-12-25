import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { FolderOpenIcon } from "@/components/ui/icons";
import { exportDiagnostics, openInOs } from "@/lib/tauri-api";
import { SettingsField, SettingsGroup } from "./SettingsLayout";

/**
 * 진단 파일들을 한 묶음으로 내보낸다
 * ([ADR-0412](../../../../../docs/adr/0412-app-diagnostic-log-and-export.md)).
 *
 * 무엇을 묶고 어디에 만들지는 Rust가 정한다. 이 화면은 요청하고 결과 위치를 보여 준다.
 */
export function DiagnosticsGroup() {
  const { t } = useTranslation("settings");
  const [busy, setBusy] = useState(false);
  const [exported, setExported] = useState<string>();
  const [error, setError] = useState<string>();

  const run = async (action: () => Promise<void>) => {
    setError(undefined);
    try {
      await action();
    } catch (reason) {
      setError(String(reason));
    }
  };
  const exportNow = async () => {
    setBusy(true);
    await run(async () => setExported((await exportDiagnostics()).path));
    setBusy(false);
  };

  return (
    <SettingsGroup title={t("diagnostics.title")} description={t("diagnostics.description")}>
      <SettingsField label={t("diagnostics.export")} desc={t("diagnostics.exportDesc")}>
        <Button
          data-testid="diagnostics-export-btn"
          disabled={busy}
          onClick={() => void exportNow()}
        >
          {busy ? t("diagnostics.exporting") : t("diagnostics.exportAction")}
        </Button>
      </SettingsField>
      {exported && (
        <SettingsField
          label={t("diagnostics.exported")}
          desc={
            <span data-testid="diagnostics-export-path" className="break-all select-text">
              {exported}
            </span>
          }
        >
          <Button
            icon={<FolderOpenIcon />}
            data-testid="diagnostics-reveal-btn"
            onClick={() => void run(() => openInOs(exported, "reveal"))}
          >
            {t("diagnostics.reveal")}
          </Button>
        </SettingsField>
      )}
      {error && (
        <p
          role="alert"
          data-testid="diagnostics-error"
          className="settings-field text-xs"
          style={{ color: "var(--red)" }}
        >
          {t("diagnostics.failed", { error })}
        </p>
      )}
    </SettingsGroup>
  );
}
