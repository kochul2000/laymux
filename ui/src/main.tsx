import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./index.css";
import "./i18n";
import { installFrontendLog } from "./lib/frontend-log";

// 렌더 전에 설치해야 시작 중의 오류도 진단 파일에 남는다 (ADR-0412).
installFrontendLog();

// Dev builds mount under StrictMode, which re-runs effects and therefore
// closes and reopens every TerminalView PTY once. `VITE_LAYMUX_STRICT_MODE=0`
// mounts like a release build, for verifying PTY lifetime on a dev instance
// (e.g. PTY daemon session adoption, docs/dev-repro-methodology.md).
const strictMode = import.meta.env.VITE_LAYMUX_STRICT_MODE !== "0";

createRoot(document.getElementById("root")!).render(
  strictMode ? (
    <StrictMode>
      <App />
    </StrictMode>
  ) : (
    <App />
  ),
);
