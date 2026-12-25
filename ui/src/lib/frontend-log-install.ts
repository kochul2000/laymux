// 다른 모듈보다 먼저 평가되어야 한다. 모듈 최상위에서 난 오류도 진단 파일에 남는다 (ADR-0412).
import { installFrontendLog } from "./frontend-log";

/** 설치를 되돌린다. */
export const uninstallFrontendLog = installFrontendLog();
