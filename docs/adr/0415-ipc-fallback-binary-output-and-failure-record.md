# 0415. 터미널 출력은 Tauri IPC의 폴백 표현도 받고, 폴백을 부른 실패를 기록한다

- Status: Accepted
- Date: 2026-12-30
- Source: 사용자 신고(2026-12-30, v3.29.0. 모든 터미널이 `malformed_binary_envelope`로 멈춤), architecture/data-flow.md §8.8, architecture/api-contracts.md, ADR-0347·0412
- Extends: ADR-0347의 바이너리 읽기 응답 표현, ADR-0412의 프런트엔드 기록 대상. envelope의 형식과 검증, receipt·ACK·repair 계약은 바꾸지 않는다.

## Context

Tauri 2의 데스크톱 IPC는 `fetch`로 커스텀 프로토콜(`ipc:`)을 부른다. 요청이나 응답 해석이 한 번이라도 실패하면 `customProtocolIpcFailed`를 세우고, 그 페이지가 사는 동안 모든 명령을 `postMessage`로 보낸다. 되돌리는 길은 없다. 폴백에서 `tauri::ipc::Response`의 바이트는 `ArrayBuffer`가 아니라 JSON 숫자 배열로 온다.

ADR-0347의 출력 읽기는 `ArrayBuffer`만 받는다. 그래서 다른 명령의 응답 하나가 깨진 것만으로 이후의 모든 봉투가 잘못된 봉투로 판정되어 출력이 있는 터미널부터 차례로 멈췄다. 재연결도 같은 폴백을 지나므로 다시 멈췄고, 앱을 다시 시작해야 풀렸다. 신고된 실행의 `app.jsonl`에는 첫 정지 16 ms 앞에 `IPC custom protocol failed … SyntaxError: Unexpected end of JSON input`이 있다. Tauri의 이 경고에는 명령의 이름도 응답의 상태나 길이도 없어서 어느 응답이 왜 깨졌는지는 알 수 없다.

범위는 폴백 뒤에도 터미널이 계속 동작하는 것과, 다음에 같은 일이 나면 첫 실패를 특정할 수 있는 것이다. 첫 실패의 원인 자체와 Tauri의 폴백 정책은 비목표다.

## Decision

터미널 출력 읽기는 `ArrayBuffer`와 바이트 숫자 배열을 같은 응답으로 받고, 커스텀 프로토콜의 실패는 명령 단위로 진단 기록에 남긴다.

- `TerminalOutputBinaryReceiver`가 응답을 받는 자리에서 숫자 배열을 `ArrayBuffer`로 바꾼다. 그 뒤의 디코더와 검증은 하나다. 빈 배열은 빈 바이너리 응답과 같이 stale 읽기로 친다.
- 0~255 정수가 아닌 원소가 하나라도 있거나 기존 패킷 상한(1 MiB)에 닿는 배열, 그 밖의 값은 바꾸지 않고 디코더가 거절한다. 잘못된 바이너리가 surface contract fault라는 ADR-0347의 판정은 그대로다.
- 앞으로 바이트를 돌려주는 IPC 명령을 더하면 그 호출자도 두 표현을 모두 받아야 한다.
- 진입점은 콘솔 기록을 설치한 바로 뒤에 전역 `fetch`를 감싼다. IPC 주소의 요청만 지켜보고, 요청 거절·본문 읽기 실패·JSON 해석 실패를 `[ipc] custom protocol request failed` 경고로 남긴다. 싣는 값은 명령, 단계(`request|body`), 오류의 종류, 상태 코드, `content-type`, `Tauri-Response`, 본문의 바이트 길이, 걸린 시간이다. 본문과 오류 문구는 싣지 않는다. 문구는 본문의 일부를 담을 수 있다.
- 감싼 `fetch`는 응답의 값과 오류를 바꾸지 않고 다시 시도하지 않는다. 폴백할지는 계속 Tauri가 정한다. IPC가 아닌 요청은 응답 객체까지 그대로 지나간다.

## Alternatives Considered

- 폴백을 막거나 플래그를 되돌리기: 플래그는 Tauri 초기화 스크립트의 클로저 안에 있어 밖에서 바꿀 수 없다. 스크립트를 고친 Tauri를 유지하는 비용이 크고, 커스텀 프로토콜이 정말로 막힌 환경에서는 폴백이 필요하다.
- 폴백을 감지하면 WebView를 다시 로드하기: 화면 상태와 입력 중인 내용을 잃는다. 폴백에서도 나머지 명령은 동작한다.
- 감싼 `fetch`에서 깨진 응답을 다시 요청해 폴백을 피하기: 명령이 이미 실행되었을 수 있어 입력 쓰기 같은 명령을 두 번 실행한다. Tauri의 폴백도 같은 위험이 있지만 횟수를 늘리지 않는다.
- Rust에서 봉투를 언제나 JSON으로 보내기: ADR-0347이 없앤 직렬화와 재할당 비용이 돌아온다.

## Consequences

IPC 응답 하나가 깨져도 터미널은 멈추지 않는다. 폴백 뒤의 출력은 숫자 배열의 직렬화와 검사를 거치므로 느려지고, 그 상태는 페이지를 다시 로드할 때까지 이어진다. 기록에 `custom protocol request failed`가 있으면 그 실행은 그 뒤로 느린 경로에 있었던 것이다.

JSON 응답은 문자열로 읽은 뒤 해석한다. 성공한 응답에는 문자열 하나가 더 생긴다. 측정된 지연이 있으면 길이를 포기하고 원래 `json()`으로 돌린다. Tauri가 `fetch`를 쓰지 않게 되거나 폴백의 바이트 표현이 바뀌면 이 결정을 다시 본다.
