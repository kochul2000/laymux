# 0397. 출력 중단과 WebView2 실패 시점의 진단 요약을 한정된 로컬 기록으로 남긴다

- Status: Accepted
- Date: 2026-12-19
- Source: [#1355](https://github.com/kochul2000/laymux/issues/1355), [data-flow §8.8·§13.9](../architecture/data-flow.md), [api-contracts §12.1](../architecture/api-contracts.md)
- 관계: [ADR-0080](0080-output-backlog-coalescing-and-out-of-band-frontend-vitals.md)의 상태 보고를 재사용하고 [ADR-0336](0336-webview2-process-failure-gui-restart.md)의 GUI 교체와 [ADR-0346](0346-preserve-daemon-session-on-output-reconnect.md)의 출력 세대 재연결 정책을 유지한다.

## Context

출력 재연결은 실패한 세대를 교체한다. WebView2 복구는 GUI 프로세스 전체를 교체한다. 복구 뒤 현재 상태만 보면 두 실패를 구별하거나 첫 사건의 원인을 알기 어렵다. 실패한 UI에 새 응답을 요구할 수도 없다.

## Decision

**Rust GUI가 복구를 시작하기 전에 확정된 출력 중단과 메인 WebView의 ProcessFailed를 구분해 최근 진단 요약을 로컬에 보관한다.**

- 모든 플랫폼에서 세대당 첫 출력 중단 알림에만 연결한다. 유휴·일시적 적체·정상 종료에는 기록하지 않는다. Windows에서 WebView2가 보고한 무응답과 프로세스 종료는 별도 종류로 남긴다. 복구 중 무시한 후속 보고는 제외한다.
- [ADR-0095](0095-terminal-output-bounded-envelope-and-frame-continuation.md)의 화면 해제도 기존 fail-stop과 `surface_unavailable` 알림을 유지한다. 내부 IPC의 선택적 `surfaceDisposed` 표시로 해제가 최초 원인일 때만 로컬 사건에서 제외한다. 표시가 없거나 이미 다른 실패가 확정됐다면 그 실패를 기록한다.
- 사건 시각, 고정 사유 코드, 마지막 UI 상태 보고의 경과 시간·전체/표시 터미널 수·최근 60초 WebGL 손실 횟수와 해당 출력 세대의 미처리 바이트·마지막 파싱 진행 시각만 사용한다. 미관측은 null이다. 원문, 제목, 명령, 경로, 식별자 문자열, 토큰, 오류 상세 등 자유 텍스트는 받지 않는다.
- GUI 한 개가 설정 캐시 안의 별도 파일 하나를 소유한다. 최신 32건과 8 KiB를 모두 지키며 초과하면 오래된 사건부터 버린다. 재시작 예산과 분리하며 외부로 전송하지 않는다.
- 캡처는 마지막 보고를 재사용하며 다음 보고나 디스크를 기다리지 않는다. 한정된 큐와 전용 기록 스레드가 파일을 교체한다. 기록 실패·포화는 복구를 차단하지 않는다. 이 정보로 경고, 시간 제한, 재시작, 재연결을 판단하지 않는다.

## Alternatives Considered

- 실패 직후 자동화 API를 다시 호출하면 UI 정지 중 응답을 보장할 수 없고 세대 교체와 경합한다.
- 일반 로그 또는 전체 진단 응답을 보존하면 식별자·경로·토큰·오류 문자열을 걸러야 하고 보관 상한을 독립적으로 강제하기 어렵다.
- 복구 전에 디스크 기록 완료를 강제하면 파일 시스템 문제까지 복구 지연으로 이어진다.

## Consequences

GUI가 바뀌어도 최근 사건을 비교할 수 있다. 보고가 오래된 경우 집계도 같은 만큼 과거를 가리킨다. 파일 오류, 큐 포화, 기록 직전 프로세스 종료로 사건이 누락될 수 있으며 기록은 복구 성공의 근거가 아니다. 누락이 실제 분석을 방해하면 기록 전달 방식을 재검토한다. 개수·크기·민감 정보 제외·정상 상태 제외와 dev 재연결 뒤 이전 세대 보존을 검증한다.
