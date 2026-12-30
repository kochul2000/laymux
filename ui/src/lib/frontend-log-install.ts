// 다른 모듈보다 먼저 평가되어야 한다. 모듈 최상위에서 난 오류도 진단 파일에 남는다 (ADR-0412).
import { installFrontendLog } from "./frontend-log";
import { installIpcFailureLog } from "./ipc-failure-log";

const uninstallConsole = installFrontendLog();
// 콘솔이 진단 파일로 이어진 뒤에 설치한다. IPC 실패는 콘솔 경고로 남는다 (ADR-0415).
const uninstallIpc = installIpcFailureLog();

/** 설치를 되돌린다. */
export function uninstallFrontendLog(): void {
  uninstallIpc();
  uninstallConsole();
}
