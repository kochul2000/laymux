# 아키텍처 — 계약 · 규약 · 설계 원칙

> **이 문서는 living doc 이다.** HEAD 의 현재 계약을 반영하며, 모델·REST 경로·tool 이름·설정 키가 코드와 어긋나면 **같은 PR 에서** 갱신한다. 계약은 issue 가 아니라 **코드에서 떠라**.
> 정적 구조는 [overview.md](./overview.md), 런타임 흐름은 [data-flow.md](./data-flow.md), 결정 근거는 [ADR](../adr/) 를 본다.
>
> **이 문서가 담는 범위** — laymux 의 계약과 코드 규약: Settings(settings.json 계약) · Automation API(REST + 내장 MCP tool) · Rust 코드 설계 원칙 · UI 코드 설계 원칙.
> 섹션 번호(§10·§12·§14·§15)는 구 `ARCHITECTURE.md` 기준을 보존한다.

---
## 10. Settings

`terminal.checkpointWorker`(기본 `true`)는 Settings → 터미널 → 고급의 checkpoint 백그라운드 처리 옵션이다([ADR-0347](../adr/0347-terminal-output-binary-delivery-and-checkpoint-worker.md)). 끄면 동일한 checkpoint 모델을 메인 스레드에서 실행한다. 새 터미널 또는 앱 재실행부터 적용(`nextUse`)하고 기존 TerminalView의 모드는 출력 재연결에서도 유지한다. 설정 저장은 실행 중인 셸·파서를 교체하지 않는다.

`settings.json`은 **사용자가 의도적으로 편집·공유하는 구성**만 담는다. 재시작 간 유지돼야 하지만 구성이 아닌 pane별 컨트롤 바 모드·폰트 줌 등은 localStorage에 저장되는 인스턴스 오버라이드 레이어([overview.md](./overview.md) §4.2)에 들어간다. 전체 pane의 기본 컨트롤 바 모드인 `controlBar.defaultMode`는 `settings.json` 구성이다.

새 PC 설정의 `controlBar.defaultMode`는 `pinned`이고, 기본 Dock은 왼쪽 WorkspaceSelectorView와 오른쪽 MemoView / FileExplorerView / GitHubView(위부터 높이 1/3씩)다. 위·아래 Dock은 숨긴다. 이 기본 구성은 Rust `Settings::default()`와 프론트 store에 일치시키며, 기존에 저장된 컨트롤 바 모드·pane 오버라이드·Dock 배치는 그대로 적용한다. 새 값은 신규 또는 생략된 설정에만 적용한다([ADR-0265](../adr/0265-pc-remote-first-use-defaults.md)).

`paneStack.cycleOnBlockedArrow`(기본 `true`)는 `Alt+Arrow` 방향에 Pane 도 보이는 Dock 도 없을 때 포커스 슬롯의 스택 레이어를 넘길지 정한다. Settings → 인터페이스 → Pane 스택에서 끄고 켠다([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)). 워크스페이스 pane 은 스택이면 `{ id, x, y, w, h, layers: [{ id, view }], activeLayerId }` 로, 아니면 기존 `{ id, x, y, w, h, view }` 축약형으로 저장된다.

### 저장 경계와 로컬 상태 API

[ADR-0299](../adr/0299-portable-settings-and-local-sqlite-state.md)에 따라 디스크 `settings.json`과 IPC/Automation의 유효 `Settings`를 구분한다. JSON에는 이식 가능한 구성만 저장한다. PC 환경과 실제 workspace/dock/pane·CWD·대화 ID·복원할 파일은 로컬 SQLite가 소유하며 `load_settings[_validated]`는 두 저장 계층을 합성한다. `save_settings`·settings patch는 구성/PC 환경만 저장하며 열린 세션을 교체하지 않는다. 설정 초기화도 로컬 세션 행을 보존한다.

환경 영역은 `remote`, provider `command`, `paneClear.shellCommand`, `paste.imageDir`, `issueReporter.shell`, usage `configDirs`, `fileExplorer.extensionViewers`, `terminal.composerStarredEntries`, 프로필 `commandLine/startupCommand/startingDirectory`다. 프로필 환경은 논리 이름으로 결합하고 중복 이름은 거절한다. 템플릿 viewConfig는 type/profile/cwdSend/cwdReceive만 portable이며 다른 로컬 설정은 layout ID·pane index·portable pane fingerprint에 결합한다. 대화 ID·Fresh marker는 템플릿 저장에서 제외하고 lastCwd는 로컬 환경에만 보존한다. 다른 PC에서 환경이 없는 프로필은 현재 OS 기본 셸로 시작한다.

JSON이 없어도 일반 설정 변경은 기본 portable 구성과 기존 DB를 합성한 뒤 적용한다. frontend 구성 저장도 DB의 최신 backend 소유 cloud identity와 Composer 즐겨찾기를 보존한다. JSON 부재를 로컬 환경 초기화로 해석하지 않는다.

- `save_session_checkpoint(snapshot)` → `{revision, needsRetry, unresolvedTerminalIds, snapshot}`. snapshot에는 workspaces/docks/workspaceDisplayOrder/coverage/lookup 실패 플래그/uiState만 허용한다. DB가 실제 저장한 snapshot을 반환하며 Unknown과 쓰기 성공을 분리한다. 성공한 부분 commit은 호출 주체와 무관하게 native 재시도 worker를 깨운다.
- `load_session_checkpoint()` → 로컬 snapshot 또는 null. 환경 설정과 사용자 구성은 포함하지 않는다.
- `checkpoint_and_close_terminal_for_restart(id,generation?)` → 종료 완료 또는 오류. 기존 hidden eviction의 대상별 입력 차단·drain·critical checkpoint·close transaction을 재사용한다. `session-checkpoint-requested`의 `reason: restart`는 보이는 pane에도 허용하고 frontend는 대상의 확정된 DB commit 후에만 ACK한다. generation 불일치·확인·저장 실패는 대상 PTY를 유지한다([ADR-0348](../adr/0348-restart-view-reuses-agent-session-restore.md)).
- `export_portable_settings()`, `GET /api/v1/settings/export`, MCP `export_settings` → portable 구성. REST/MCP envelope는 `{settings}`다. 기존 Settings 조회/patch는 로컬 유효 모델이며 이식용 export와 다르다.
- DB 로드 실패는 `SettingsLoadResult{status:"parse_error",storageKind:"localState",settingsPath,error,...}`다. 원본 DB를 유지하고 startup/background/close 쓰기를 차단한다. DB 오류 모달에는 설정 초기화 버튼을 노출하지 않는다. `localUiState`는 유효 모델의 read-only 복원 필드이고 JSON에는 없다.

settings와 DB를 아우르는 원자적 구성 transaction은 없다. 계층별 실패를 호출자에 반환한다. 로더는 DB를 읽기 전용으로 열며 조회만으로 DB를 만들지 않는다. DB 쓰기는 main thread 밖에서 수행한다. settings write gate 뒤 초기 연결 gate를 취할 수 있지만 DB 초기화/transaction은 AppState 락을 획득하지 않는다. 테스트는 APPDATA/LOCALAPPDATA 또는 HOME/XDG_STATE_HOME을 모두 임시 경로에 격리한다. 기존 혼합 JSON의 수동 처리와 검증 절차는 [검증 문서](../local-state-sqlite-validation.md)에 있다.

### Codex 종료 확인

[ADR-0400](../adr/0400-codex-close-progress-and-status-dialog.md)의 내부 IPC `read_codex_status_checkpoint`는 기존 대기(null)·검증된 ID(문자열)에 더해, 확인한 Overview에서 Session 탭으로 이동하면 이동 직전의 `TerminalRenderCheckpointTarget`을 반환한다. 프론트는 그 다음 출력부터 다시 확인한다. Rust는 현재 Session 탭의 전체 ID를 읽은 뒤 상태 창을 닫는다. 입력 키를 호출자가 지정할 수 없다.

`record_close_diagnostic`는 명시적 종료 중 단계·결과와 숫자 지표만 허용하는 비동기 내부 IPC다. 기기별 `state.db` 옆에 `exit.jsonl`과 직전 `exit.previous.jsonl`을 각각 최대 512 KiB까지 둔다. Automation·Remote로 제공하지 않으며 기록 실패로 종료를 막지 않는다.

세션 체크포인트의 진단은 같은 위치의 `checkpoint.jsonl`과 직전 `checkpoint.previous.jsonl`(각 최대 512 KiB)에 남는다([ADR-0411](../adr/0411-bounded-checkpoint-waits.md)). 줄의 종류는 세 가지다. (1) Rust가 쓰는 요청 결과 `{atMs,requestId,reason,requireConclusive,daemonHandoff,terminalCount?,timeoutMs,elapsedMs,outcome,error?,preparation?,mainThreadResponsive?,suppressed?}`: 모든 업데이트 준비와 실패한 그 밖의 요청이 대상이다. 그 밖의 요청의 실패는 `reason`과 `outcome`이 같으면 5분에 한 줄만 남기고, 그 사이 생략한 수를 다음 줄의 `suppressed`에 싣는다. `outcome`은 `ok|failed|timeout|stopped`, `error`는 프론트가 응답한 실패 사유 원문(500자 이내), `preparation`은 업데이트가 마지막으로 보고한 `{stage,completed,total,action}`이다. `mainThreadResponsive`는 `timeout`일 때만 있으며 Rust가 메인 스레드에 맡긴 일이 2초 안에 실행됐는지다. (2) Rust가 포기한 뒤 도착한 프론트 응답 `{atMs,requestId,outcome:"lateAck",error?}`. (3) 프론트가 비동기 내부 IPC `record_checkpoint_stage({stage,outcome,elapsedMs})`로 남기는 `{atMs,stage,outcome,elapsedMs}`: 10초 기한을 넘긴 단계와 그 뒤의 늦은 응답이다. `stage`는 `receipt|cwd|attribution|settings|session|receiptCommit|outputs|progress|cleanup|display`, `outcome`은 `unanswered|lateOk|lateError`만 허용하고 모르는 필드는 거절한다. 프론트는 이 IPC의 응답을 기다리지 않는다. 요청 필드에는 터미널 ID, 워크스페이스 이름, 출력을 싣지 않는다. Rust의 기록은 2초만 기다리며 실패해도 요청 결과를 바꾸지 않는다. Automation·Remote로 제공하지 않는다.

앱 본체의 일반 기록은 같은 위치의 `app.jsonl`과 직전 `app.previous.jsonl`(각 최대 1 MiB)에 남는다([ADR-0412](../adr/0412-app-diagnostic-log-and-export.md)). 한 줄은 `{atMs,pid,level,target,src?,message,fields?,suppressed?}`다. `pid`는 쓴 프로세스, `level`은 `error|warn|info`, `src`는 호출 지점의 `크레이트 src 아래 경로:줄`(`frontend` 대상에는 없음), `fields`는 문자열 값의 객체(최대 16개, 값 2,000자), `message`는 사건의 문구이고 2,000자에서 자른다. 자른 자리에는 `…`가 붙고 가림은 그 뒤에 적용한다. 호출 지점이 `message`라는 필드를 따로 실으면 `fields.message`로 남는다. 모든 크레이트의 경고·오류를 받고, 정보 수준은 앱 자신의 모듈과 `lifecycle`·`frontend` 대상만 받는다. `lifecycle`은 시작(`app started`: 버전·빌드 종류), 업데이트 확인 결과, 설치 요청과 거절·다운로드·준비·설치 프로그램 실행 전 정리·재시작, 종료 선점·거절·취소·프로세스 종료다. 업데이트 실패는 그때의 상태 단계(`stage`: `Checking|Downloading|Preparing|Installing`)와 사유를 함께 남긴다. 상태를 바꾸지 못한 실패는 `stage` 없이 사유와 `lock_error`를 오류 수준으로 남긴다. `Downloading`은 설치 요청을 받은 직후부터라 다운로드 전의 재확인 실패도 이 값이다. 수명 주기 단계는 `lifecycle.jsonl`과 직전 `lifecycle.previous.jsonl`(각 최대 256 KiB)에도 같은 줄로 남는다. `lifecycle` 대상, 프론트가 `lifecycle:true`로 보낸 기록, 그 둘의 `records skipped` 줄, `entries dropped` 줄, 이 파일의 `entries not written` 줄이 여기에 든다. 같은 호출 지점은 1분 구간마다 20줄까지 남긴다. `frontend` 대상은 콘솔 기록 전체가 구간마다 120줄, `lifecycle:true`로 온 단계가 따로 60줄이다. `log` 크레이트를 거친 기록은 원래의 대상·파일·줄이 지점이다. 넘친 수는 그 지점의 `target`·`src`를 쓴 `records skipped` 줄(`fields.count`, 구간이 시작한 `fields.since_ms`)로 남는다. 구간이 끝난 뒤 그 지점이 다시 기록할 때, 1분에 한 번 모든 지점의 끝난 구간을 거둘 때, 큐를 비우는 지점에서 쓴다. 기록 전에 사용자 디렉터리(환경의 홈, `C:\Users\<이름>`, `/home/<이름>`, `/Users/<이름>`, `/mnt/<드라이브>/Users/<이름>`, `/cygdrive/<드라이브>/Users/<이름>`, `/<드라이브>/Users/<이름>`, `\\wsl.localhost\<배포판>` 아래의 `home\<이름>`과 `mnt\<드라이브>\Users\<이름>`)를 `~`로 바꾸고, URL의 사용자 정보·질의·조각과 이름에 `token`·`secret`·`password`·`passwd`·`passphrase`·`api_key`·`signature`·`credential`(복수형은 `secrets`·`passwords`·`credentials`·`cookies`)이 든 값, `authorization`·`cookie` 뒤의 줄 끝까지, `Bearer` 뒤의 8자 이상인 값, 그런 이름을 가진 필드의 값을 `***`로 가린다. 개수의 이름 아래에 있는 숫자만인 값(`token_count=5`, `secrets=3`)과 `token: expired at 12:00` 같은 문장은 그대로 둔다. 값이 끝나는 자리와 예외는 ADR-0412가 정한다. `LAYMUX_PTY_TRACE`·커서 추적의 사건은 `pty_trace` 대상이라 이 파일에 들어가지 않는다. 파일 쓰기는 전용 스레드가 256건 큐로 받아 수행한다. 큐가 가득 차 버린 수는 그 자리의 `entries dropped` 줄로, 디스크에 쓰지 못한 수는 파일마다 따로 세어 그 파일에 다음으로 쓴 줄 뒤의 `entries not written` 줄로 남는다(`fields.count`). Tauri의 커스텀 프로토콜 IPC 요청이 실패하면 `frontend` 대상에 `[ipc] custom protocol request failed {command,stage,error,status?,contentType?,tauriResponse?,bytes?,elapsedMs}` 경고를 남긴다([ADR-0415](../adr/0415-ipc-fallback-binary-output-and-failure-record.md)). `stage`는 `request|body`이고, `bytes`는 JSON으로 해석하지 못한 본문의 길이다. 본문과 오류 문구는 싣지 않고, Tauri가 콘솔에 찍는 해석 오류도 본문 조각이 없는 고정된 문구로 바꾼다.

`record_frontend_log({entry:{level,message,stack?,suppressed?,suppressedSinceMs?,atMs?,lifecycle?}})`는 WebView가 처리되지 않은 예외, 거부된 Promise, `console.error`·`console.warn`, 종료 저장 실패 사유와 사용자의 선택을 같은 파일에 `frontend` 대상으로 남기는 비동기 내부 IPC다. `level`은 `error|warn|info`만 허용하고 모르는 필드는 거절한다. `message` 1,000자, `stack` 2,000자로 자른다. `lifecycle:true`는 종료 단계이며 수명 주기 파일에도 남는다. `atMs`는 프론트가 사건을 잡은 시각이다. Rust에 닿은 시각이 그보다 1초 이상 늦으면 그 차이를 `late_ms` 필드로 남긴다. IPC는 앱 프로세스의 메인 스레드를 거쳐 들어오므로 그 스레드가 막혀 있거나 WebView가 바쁘면 이 값이 커진다. 프론트는 1분 구간마다 같은 문구를 5건, 전체를 60건까지 보낸다. 같은 문구인지는 수준과 앞의 두 인자(문자열은 앞 200자, 오류는 이름과 문구의 앞 200자, 그 밖의 값은 종류)로 가르고 숫자가 든 16진 토막은 같은 것으로 친다. `suppressed`는 그 문구가 건너뛴 수에, 전체 한도로 버린 수, 한 구간이 지나도록 다시 나오지 않은 다른 문구가 건너뛴 수, 기록을 만드는 동안 찍혀 보내지 않은 콘솔 출력의 수를 더한 값이다. `suppressedSinceMs`는 그 가운데 가장 이른 것의 시각이고 `suppressed_since_ms` 필드로 남는다. 수명 주기 단계는 이 한도에 들지 않고, 그때까지 싣지 못한 수를 모두 싣는다. Rust는 `lifecycle:true`인 기록을 콘솔 기록과 따로 센다. 값은 문구로 바꿀 때 값 하나에서 100개·깊이 4까지만 읽고 그 안의 문자열과 키는 200자로 자르며, 바이트 묶음과, 앞 16개가 모두 바이트 값(0–255의 정수)인 16개 초과의 배열은 종류와 크기(`[Uint8Array(19)]`, `[Array(19)]`)만 남긴다. 스택은 그 문구가 그 구간에 실은 직전 스택과 다를 때만 싣는다. 응답을 기다리지 않으며 실패해도 호출자의 흐름을 바꾸지 않는다.

`record_terminal_input_echo({report})`는 WebView가 사람 입력 뒤 첫 출력이 그려지기까지의 지연을 같은 파일에 `laymux::input_echo` 대상으로 남기는 비동기 내부 IPC다([ADR-0413](../adr/0413-terminal-input-echo-latency-record.md)). Automation·Remote·MCP로 제공하지 않는다. `report.kind`는 둘이다. (1) `slow`: `{terminalId,totalMs,keyMs?,hostMs,writeMs,ptyMs,deliveryMs,noticeMs,pullMs,queueMs,parseMs,renderMs?,queuedBytes,suppressed?}`. `totalMs`에서 `ptyMs`를 뺀 값이 150 ms 이상인 표본이고 경고 줄 `terminal input echo was slow`로 남는다. 필드는 `terminal_id`, `total_ms`, `key_ms`(입력 이벤트→처리기), `host_ms`(보냄→호스트 명령 시작), `write_ms`(→PTY 쓰기 끝), `pty_ms`(→호스트가 첫 출력을 읽음), `delivery_ms`(→봉투 생성. 크레딧·큐 자리·영수증 대기 포함), `notice_ms`(→알림 수신), `pull_ms`(→쓰기 큐), `queue_ms`(파서 차례 대기. 네이티브 Windows 셸의 출력 안정화 보류 포함), `parse_ms`(xterm 안에 있던 시간), `render_ms`(→프레임), `queued_bytes`, `suppressed`다. 구간을 모두 더하면 `total_ms`다. `key_ms`는 IME 확정처럼 이벤트 밖에서 나온 입력에, `render_ms`는 창이 가려져 있거나 프레임을 기다리는 사이에 가려졌을 때 없다. 프론트는 1분 구간마다 6건까지 보내고 보내지 않은 수를 다음 줄의 `suppressed`에 싣는다. (2) `summary`: `{windowMs,samples,slow,abandoned,p95Ms,ownP50Ms,ownP95Ms,ownMaxMs,ptyP95Ms}`. 정보 줄 `terminal input echo summary`로 남는다. 첫 표본이나 버린 표본이 연 구간을 10분 뒤에 닫고, 내보내기 직전에는 열려 있는 구간을 먼저 남긴다. `own`은 `ptyMs`를 뺀 지연이다. `abandoned`는 재기를 그만둔 입력의 수다. 출력이 10초가 지나도록 오지 않았거나, 닿은 출력이 60초가 지나도록 그려지지 않은 입력이다. Rust는 값을 0에서 3,600,000 사이의 정수 밀리초로 묶고 `terminalId`를 64자에서 자르며 모르는 필드가 든 보고를 거절한다. 입력과 출력의 내용은 싣지 않는다.

`write_to_terminal(id, data, echoProbe?)`의 `echoProbe`는 그 입력을 표본으로 삼았을 때 WebView가 붙이는 번호(u32)다. 없으면 이전과 같다. 호스트는 입력을 PTY에 넘기기 직전의 출력 순번을 기억하고, 그 뒤 첫 출력을 실은 봉투의 도착 알림(`terminal-output-v3-{id}`)에 `echo:{probe,startedAtMs,writtenMs,outputMs,emittedMs}`를 붙인다. `startedAtMs`는 명령이 시작된 벽시계 시각(ms)이고 나머지 셋은 그때부터 PTY 쓰기가 끝난 때, 호스트가 그 출력을 PTY에서 읽은 때, 봉투가 만들어진 때까지의 길이(ms)다. 읽은 출력이 파싱 크레딧과 전달 큐의 자리를 기다린 시간은 `outputMs`가 아니라 `emittedMs`까지에 든다. 입력보다 먼저 읽어 쥐고 있던 출력이면 `outputMs`는 0이다. 표시는 터미널마다 하나이고 새 입력이 기다리던 표시를 대신한다. 쓰기가 실패하거나 화면이 다시 부착하면 거둔다. 봉투와 `read_terminal_output_envelope_binary` 응답에는 싣지 않으므로 repair로 받은 봉투에는 없다.
실행되지 못한 동작과 터미널 회수는 같은 파일에 남는다([ADR-0414](../adr/0414-unexecuted-pane-actions-and-eviction-record.md)). 응답과 승인의 결과는 바꾸지 않는다.

- **브리지 동작.** Remote·Automation·MCP의 `action` 요청이 실행되지 못하면 경고 한 줄을 남긴다. 대상은 요청한 표면에 따라 `laymux::action::remote|automation|mcp`다. 문구는 셋이다. `bridge action was refused`는 409다. 세션 승인이 거절했거나 pane 생성이 발행되기 전에 취소된 것이고, 프런트엔드가 실행하지 않았다. `bridge action did not complete`는 그 밖의 오류이고 `status`를 싣는다. 응답 기한 5초를 넘긴 504가 여기 들며, 동작은 늦게 실행됐을 수 있다. `bridge action failed in the frontend`는 프런트엔드가 `success:false`로 답한 것이다. 필드는 `action`(`대상.메서드`), `subject`(매개변수의 `paneId`, `terminalId`, `workspaceId`, `id` 가운데 처음 있는 문자열, 64자), `error`(300자), `waited_ms`다. 앞의 두 문구는 기록하는 때에 돌고 있는 회수의 `eviction_reason`(`eviction|restart`), `eviction_phase`(`drain|checkpoint|close`), `eviction_ms`, `eviction_targets`, `eviction_failures`를 함께 싣는다. 도는 회수가 없으면 싣지 않는다. 조회와 실행된 동작은 남기지 않는다.
- **회수.** 숨김 자동 종료(`eviction`)와 다시 시작(`restart`)이 승인을 닫은 시도마다 `laymux::eviction` 대상으로 한 줄을 남긴다. 터미널을 하나라도 닫았으면 정보 줄 `terminal eviction finished`이고 `reason`, `targets`, `terminals`(대상 ID, 앞의 8개), `closed`, `kept`, `drain_ms`, `checkpoint_ms`, `close_ms`, `total_ms`, `refused`를 싣는다. 닫은 것이 없으면 경고 줄 `terminal eviction failed`이고 `stage`(`busy|drain|target|checkpoint|close`), `error`(300자), 지난 단계까지의 시간, `refused`를 싣는다. `kept`는 대상 가운데 닫지 못해 남은 수다. `refused`는 그 회수가 돌려보낸 승인 요청의 수다. 거절한 브리지 동작과 데스크톱 명령, 회수가 끝나기를 기다린 pane 생성, PTY 시작, 터미널 닫기를 요청마다 한 번씩 센다. 0인 값과 지나지 않은 단계의 시간은 싣지 않는다. 숨김 회수의 실패가 이어지면 첫 실패를 남기고, 같은 `stage`의 되풀이는 5분에 한 줄, 다른 `stage`는 바로 남긴다. 그 줄은 `failures`, `failing_ms`, `suppressed`를 싣는다. 회수가 끝난 줄은 앞선 연속 실패를 `after_failures`, `failing_ms`, `suppressed`로 싣는다. 실패한 뒤 5분 동안 다음 실패도 끝난 회수도 없으면 연속 실패는 거기서 끝나고, 그 뒤의 실패는 첫 실패로 남는다. 다시 시작의 실패는 매번 남기고 연속 실패에 넣지 않는다.
- **클리어.** 프런트엔드의 pane 클리어가 건너뛰거나 실패하면 `frontend` 대상의 경고로 남는다. 건너뜀은 `[pane clear] skipped: <사유> <pane ID> (remote|local, policy <busyPolicy>): <근거>`, 실패는 `[pane clear] failed <pane ID> (…): <오류>; judged: <판정 때의 근거>; now: <지금의 근거>`다. 판정 때의 근거는 판정한 때를 기준으로 적는다. 근거는 `ready`, `activity`, `task`, `observation`, `output`, 셸의 `liveness`, 작업 상태를 관측한 때(`observed Ns ago`)와 훅을 확인한 때(`hook verified Ns ago`)다. 워크스페이스 클리어는 아무것도 지우지 못했거나 일부를 건너뛰었을 때 `[workspace clear] <workspace ID>: …`를 남긴다. 요청한 표면과 무관하다. 숨김 자동 종료의 회수 요청이 실패하면 `[hidden-auto-close] …` 경고가 남는다. 같은 실패는 5분에 한 번이고, 사유에서 숫자만 다르면 같은 실패다.

`export_diagnostics()` → `{path,files}`는 진단 파일을 한 묶음으로 만드는 비동기 내부 IPC다. 인자가 없다. Rust가 `state.db` 옆 `diagnostics/laymux-diagnostics-<UTC YYYYMMDD-HHMMSS>.zip`(무압축)을 만든다. 동시에 온 요청은 차례로 만들고, 같은 초의 요청은 같은 이름을 새 묶음으로 바꾼다. 최근 3개만 남기되 방금 만든 것은 남기고, 이 형식의 이름이 아닌 파일은 건드리지 않으며, 만들다 만 `.partial` 파일은 한 시간이 지나면 지운다. 넣는 파일은 `app.jsonl`·`lifecycle.jsonl`·`exit.jsonl`·`checkpoint.jsonl`과 각각의 직전 파일, 설정 캐시의 `render-incidents.json`·`webview-recovery.json`, 설정 디렉터리의 `crash.log`, 데몬 세대별 `daemon/<세대>/daemon.log`, 그리고 `summary.json`(`{app,version,build,os,arch,exportedAtMs,files:[{name,bytes,truncated}],missing,unreadable:[{name,error}]}`)이다. 파일 하나는 끝 4 MiB에서 첫 줄바꿈 뒤부터 넣는다. 모든 파일에 `app.jsonl`과 같은 가림을 적용한다. 일반 텍스트인 `crash.log`와 `daemon.log`는 통째로, JSON과 JSONL은 문자열 값마다 적용하고 다시 직렬화한다. 비밀의 이름 아래에 있는 값은 문자열·배열·객체를 통째로 가린다. JSON으로 읽지 못한 줄은 사용자 디렉터리만 바꾼다. `settings.json`, `state.db`, 메모, 터미널 출력 캐시는 후보가 아니다. 두 IPC 모두 Automation·Remote·MCP로 제공하지 않는다.

[ADR-0396](../adr/0396-partial-session-checkpoints.md)에 따라 `begin_codex_status_checkpoint`는 `discoveryFailures`(terminal ID별 `{reason,confirmedCodex}`)를 함께 반환한다. `seal_codex_status_checkpoint(token, partial?)`의 부분 봉인은 같은 입력 차단에서 확인한 pane만 저장에 사용하고 완료 IPC를 거부한다. 부분 저장 뒤에도 종료 오류와 업데이트 실패 ACK를 유지한다. `save_session_checkpoint`는 Unknown과 ActiveButUnidentified를 미확인으로 보고한다. 에이전트 종류가 확인된 Unknown과 ActiveButUnidentified는 같은 제공자의 직전 기록만 보존한다. 제공자 충돌은 복원하지 않는다.

[ADR-0296](../adr/0296-committed-checkpoint-reuse-on-finalization.md)의 내부 IPC `capture_session_checkpoint_receipt`/`commit_session_checkpoint_receipt(token,coverage,checkpointRevision)`는 검증·저장 성공과 같은 runtime snapshot을 연결한다. `begin_codex_status_checkpoint(updateRequestId?,committedReceiptToken?)`는 fence/drain 후 변경 없는 receipt이면 입력 대상 없이 `reusedCheckpoint:true`를 반환한다. 명시적 종료의 frontend는 해당 성공 commit을 재사용하고 terminal 기록 정리를 계속한다. 업데이트는 ADR-0323에 따라 이 재사용 경로를 호출하지 않고 새 snapshot을 저장한다. 토큰·파일·입력·제목·catalog·frontend revision 변화는 기존 검증으로 fallback한다. Automation/Remote에 receipt 등록 API를 노출하지 않는다.

공유 서버의 resume 직후 새 훅·TUI 진단이 없어도, 해당 PTY generation에 실제 전달한 검증된 resume ID와 현재 live OSC 제목·최상위 rollout이 일치하면 현재 대화를 확인한다. 일반 입력 이후에는 미소비 요청의 RestorePending 유예를 재사용하지 않고 이 세 증거를 요구한다. 제목 부재와 파일 검증 실패는 Unknown, 다른 대화 제목은 이전 resume 후보를 거부한다. 따라서 재기동 뒤 대화가 보이는데도 일반 저장이 복원 ID를 지우는 현상을 막는다.

훅 우선 모드에서는 [ADR-0295](../adr/0295-codex-continuous-conversation-checkpoint.md)에 따라 일반 자동 저장과 종료 확인이 같은 Codex 대화 귀속을 사용한다. 실제 TUI 프로세스가 선택한 정확한 ID 또는 같은 저장소·배포판의 live OSC 제목과 유일하게 연결된 훅 ID를 검증한다. 프로세스 선택과 현재 제목이 충돌하면 Unknown이다. 훅 ID는 정확한 최상위 rollout을 요구하며 파일 부재를 Fresh로 합성하지 않는다. 프로세스 진단 ID는 시작 훅·제목 설정 없이도 사용할 수 있다. 이미 확인된 대화는 설치 helper의 현재 상태와 독립적이다. `begin_codex_status_checkpoint`는 검증한 pane을 입력 대상에서 제외하되 토큰에 보관하고, 저장 시 현재 선택·프로세스 incarnation·PTY 세대·제목·rollout을 다시 확인한다. 전체 조회는 pane마다 중첩하지 않고 batch로 공유한다. 작업 phase 만료는 대화 메타데이터 만료가 아니다. 현재 증거가 없거나 휴리스틱 모드이면 아래 `/status` 절차를 사용한다. 훅 수신과 제목 변경은 500ms 동안 합치는 일반 checkpoint 힌트이며 별도 ID 저장 경로를 만들지 않는다.

종료·업데이트 확인 실패 뒤 사용자가 손실을 감수하는 예외는 [ADR-0279](../adr/0279-lifecycle-explicit-loss-override.md)를 따른다. update snapshot의 `canForceInstall: boolean`은 준비 실패 후 한 번의 강행 가능 여부다. `install_app_update(force?: boolean)`와 `POST /api/v1/update/install`, `POST /remote/v1/update/install`의 선택 JSON `force`는 기본 false이며, true는 이 권한이 있는 같은 채널·후보에만 허용한다. Remote는 기존 `leaseId`/header 제어권 검사를 그대로 적용한다. 강행은 frontend 준비만 생략하고 다운로드·서명·입력 drain·설치기 정리를 유지한다. 새 확인과 설치 수락은 권한을 지우며 dev 설치 금지는 유지한다. Automation은 body 없는 기존 설치 요청도 허용한다.

수락한 설치의 `forceInstall: boolean`은 다운로드·준비·설치 snapshot에 유지된다. PC와 Remote는 true일 때 생략한 저장·작업 정리 단계를 완료로 표시하지 않고, 목록에서 제외하고 생략 사실을 안내한다. 새 확인 또는 일반 설치 수락은 false로 되돌린다. dev preview의 `force?: boolean`도 이 표시를 검증하며 실제 설치는 수행하지 않는다.

`codex.verifySessionOnExit`는 기본 true인 명시적 앱 종료 전용 세션 확인 설정이다([ADR-0270](../adr/0270-codex-status-checkpoint-probe.md)). 업데이트는 이 확인 IPC와 receipt 재사용을 호출하지 않는다([ADR-0323](../adr/0323-update-checkpoint-follows-pty-ownership.md)). `/status` fallback은 미전송 텍스트를 삭제하며 기본 Codex 편집 키와 대기 중 텍스트 composer를 요구한다. `begin_codex_status_checkpoint(updateRequestId?)`가 반환한 토큰에만 `codex_status_checkpoint_input(interrupt? | dismiss? | clear | typeStatus | submit)`, `read_codex_status_checkpoint(screen)`, `complete_codex_status_checkpoint`, `finish_codex_status_checkpoint`를 허용한다. `begin_app_close(interruptTerminals)`는 닫기를 확정할 때의 설정으로 앱 종료를 예약한다. `interrupt`는 그 예약에서 작업 중단을 켰고 종료 자체가 토큰을 소유할 때만 허용한다. 프런트엔드가 현재 입력창 위의 작업 중단 표시를 확인했을 때 Esc를 한 번 전송하고 유휴 상태를 확인한다([ADR-0390](../adr/0390-cancel-codex-task-before-close-verification.md)). submit은 제출 직전 `TerminalRenderCheckpointTarget`을 반환하고 다른 입력 단계는 null을 반환한다. read는 기존 xterm provider가 직렬화한 현재 viewport(`TerminalRenderCheckpoint`)를 받으며 generation·현재 출력 sequence·geometry와 마지막 카드의 완결성을 검증한다. 기존 테두리 카드와 Codex 0.160의 테두리 없는 카드를 지원하며, 후자는 현재 응답 헤더와 유일한 Session/Session ID 전체 UUID를 요구하고 부가 필드 추가·누락·순서 변경은 허용한다([ADR-0278](../adr/0278-codex-status-current-screen.md)). backend는 generation·프로세스·native update 요청·기한과 단계 순서를 검증한다. 임의 바이트 입력이나 상시 귀속 조회 API가 아니며 Automation·Remote raw write의 fence를 우회시키지 않는다. `cancel_app_close`는 준비 실패 후 사용자가 종료 취소를 선택했을 때 앱 종료 예약을 해제한다. 완료 IPC는 저장 후 기한과 fence 소유권을 다시 확인한다. 성공한 일반 종료는 창 파괴까지 입력 차단을 유지하고 terminal close 정리만 허용하며, 실패·종료 취소는 차단을 해제한다.

### 다국어(i18n) — 언어 설정

UI 다국어는 **react-i18next** 로 구현한다(이슈 #350).

- **설정 키:** `settings.json` 의 최상위 `language: "system" | "ko" | "en"` (Rust `Settings.language: String`, camelCase). 첫 실행 기본값은 `"system"`. serde `#[serde(default = "default_language")]` 로 구버전(키 없음) settings.json 도 `"system"` 으로 파싱된다(하위호환 목적 default 만 유지). 프론트 SSOT 는 `settings-store` 의 `language` 필드 + `setLanguage` 액션.
- **로케일 해석:** `ui/src/i18n/resolve-language.ts` 의 순수 함수 `resolveLanguage(setting, navigatorLang)` 가 단일 진실원. `"system"` 이면 `navigator.language` 가 `ko*` (대소문자 무시)일 때 한글, 그 외/빈 값은 영어로 폴백. `"ko"`/`"en"` 은 그대로. 명시적 시작 모달은 두지 않는다.
- **초기화/동기화:** `ui/src/i18n/index.ts` 가 import 시점에 i18next 를 동기 초기화(resources 번들, `fallbackLng:"ko"`, `interpolation.escapeValue:false`). 실제 언어는 설정 로드 후 `useLanguageSync` 훅이 `language` 변경을 구독해 `applyLanguage()`(→ `i18n.changeLanguage()`)로 적용. `main.tsx` 가 `import "./i18n"` 로 부트.
- **사전 구조:** `ui/src/i18n/locales/{ko,en}.json`. 네임스페이스 `common` · `settings` · `workspace`. 키는 `t("ns:path.to.key")`, 보간은 `{{name}}`.
- **누락 키 감지(dev):** `import.meta.env.DEV` 일 때만 i18next `saveMissing` + `missingKeyHandler` 활성화(`reportMissingKey()` 순수 함수). prod 번들에서는 트리셰이킹으로 제거. `locale-parity.test.ts` 가 ko/en 키 집합 대칭을 강제. 보간 변수는 i18next 예약어 `count` 대신 `num` 등 비예약어를 쓴다(불필요한 복수형 처리·거짓 누락키 경고 회피).
- **현재 번역 범위:** `WorkspaceSelectorView`, `SettingsView`(전체), `UpdateButton`(툴팁·접근성 라벨), `SettingsRecoveryModal`, `TerminalView`(붙여넣기 확인·스크롤 버튼). 설정의 업데이트 진입 문구와 상단 `UpdateButton` 라벨은 `settings.update` 사전에서 관리한다. 나머지 뷰의 하드코딩 영어 라벨까지 ko 로 보이게 하는 완전 양방향 번역은 후속 작업.
- **번역 용어 정책(글로사리):** ko 값은 (1) 자연스러운 한국어 우선(모양/커서/여백/불투명도/선택 시 복사 등), (2) 굳어진 IT 외래어는 음차(폰트·프로필·워크스페이스·독·테마), (3) 영어 유지 = ANSI 색상명(Black/Red/…)·브랜드/표준/포맷 고유명사(Claude Code·Codex·ANSI·ClearType·Grayscale·Aliased·settings.json)·제품 약어(Pane·CWD·Git). 외래어 표기는 국립국어원 기준(프로필/셸/디렉터리). 제목과 설명문은 같은 개념을 동일 용어로 표기한다. en 값은 일관된 Title Case.
- **Remote 언어:** [ADR-0380](../adr/0380-remote-device-language-and-message-boundaries.md). Remote는 PC i18next singleton과 독립적으로 `remote-i18n.js`·`remote-messages.json`을 사용하고 순수 `resolveLanguage()`만 공유한다. 메뉴·설정·파일/메모/GitHub/워크트리·공유 첨부·상태/오류·OAuth·물리 키보드·접근성 제품 문구를 같은 언어로 표시한다. 사용자 이름·경로·출력·메모·파일 내용·외부 오류 세부는 번역하지 않는다.

### 접근 방법

- 모달로 열기 (기본)
- SettingsView를 Dock에 배치하여 열기 (선택, Dock only)
- `settings.json` 직접 텍스트 편집

### 데스크톱 설정 화면 구성

- UI 기본 폰트는 앱에 동봉한 Pretendard Variable v1.3.9다([ADR-0241](../adr/0241-bundled-pretendard-default-ui-font.md)). `ui/public/fonts/pretendard/`의 WOFF2(2,057,688바이트)와 라이선스를 함께 배포하고 `index.css`의 `@font-face`가 로컬에서 로딩한다. `--ui-font-default`는 `"Pretendard Variable", sans-serif`이며 `appearance.uiFontFamily = ""`는 이 기본값을 뜻한다. 명시한 UI 폰트는 `useAppTheme`가 앞에 붙인다. 터미널·콘텐츠 폰트와 Remote 폰트 정책은 바뀌지 않는다.

- 내비게이션은 일반(시작·업데이트), 모양(폰트·인터페이스·워크스페이스·위젯), 터미널(동작·색상), 입력(붙여넣기·키 바인딩), 뷰, 에이전트, 원격, 프로필로 묶는다. 기존 Automation 섹션 ID는 유지한다.
- Windows Terminal의 [설정 화면](https://learn.microsoft.com/en-us/windows/terminal/images/portable-mode.png)을 기준으로 큰 페이지 제목(28px), 아이콘 내비게이션, 라벨·설명을 왼쪽에 묶고 컨트롤을 오른쪽에 놓는 개별 설정 행을 사용한다. 그룹 전체를 감싸는 테두리 없이 그룹 제목(14px)과 행 사이 간격으로 구분한다. 앱 테마의 CSS 변수와 각진 모서리는 유지한다.
- `SettingsNavigation`은 212px 사이드바와 하단 고정 JSON 열기를 렌더한다. 메뉴는 공용 Lucide 아이콘·13px 텍스트·짧은 선택 표시를 사용한다. 설정 뷰 폭 640px 이하에서는 최대 160px·뷰 폭 45%의 이름이 보이는 메뉴를 사용한다. 420px 이하에서는 본문 폭을 확보하도록 상단의 이름·그룹이 있는 네이티브 분류 선택과 프로필·JSON 액션으로 전환한다. 두 표현은 같은 `activeNav`·탐색 콜백을 사용하며 편집 초안을 유지한다. 같은 아이콘의 분류와 프로필을 텍스트로 구분하며, 긴 이름은 줄바꿈한다. 각 버튼의 `aria-label`·`title`도 유지한다. 메뉴와 본문은 독립 스크롤 영역이다.
- 설정 행의 라벨은 14px, 설명은 12px 보조 텍스트다. 일반 컨트롤 열은 최대 240px이고 콘텐츠 폭 600px 이하에서는 라벨·설명 다음 줄로 옮긴다. 스위치는 좁은 폭에서도 라벨 옆에 두고 상태 문구를 스위치 앞에 놓아 스위치가 같은 축에 정렬되게 한다. 입력·선택 상자는 최소 높이 34px, 숫자 입력은 104px, 여백 미니 입력은 72px을 사용한다. 프로필 이름처럼 공백 없는 긴 본문 제목도 가로로 잘리지 않도록 줄바꿈한다.
- 모달은 최대 1040px 폭·860px 높이에서 화면 크기에 맞춰 줄어든다. 저장·변경 취소와 변경 상태는 본문 아래에 항상 남고, 카테고리를 바꾸면 본문 스크롤을 맨 위로 돌린다. 기존 draft 저장 방식과 즉시 적용 항목은 유지한다. 저장은 사용자가 편집한(dirty) draft만 store에 반영해, 방문만 한 페이지의 오래된 draft가 Settings 밖에서 바뀐 값(예: 미설치 안내의 다시 보지 않기)을 되돌리지 않는다. 액션 버튼은 [ADR-0192](../adr/0192-standard-action-button-and-disabled-affordance.md)의 공통 Button을 사용한다.

설정 저장 실패는 지속되는 오류와 다시 저장 버튼으로 표시한다. 기존처럼 편집 draft는 store에 적용된 뒤 영속화되며, 실패한 값은 앱에 적용된 상태임을 안내한다. 추가 draft가 없어도 실패한 저장을 재시도할 수 있고 저장 중 중복 실행은 막는다. 실패 후 추가 편집의 변경 취소는 그 추가 draft만 되돌리고 기존 저장 오류와 재시도 상태를 지우지 않는다. 긴 오류는 저장 바 안에서 줄바꿈하고 높이가 제한된 스크롤 영역으로 표시해 편집 영역과 재시도 버튼을 유지한다. 오류 영역은 키보드 포커스로도 스크롤할 수 있다.

설정 모달은 닫힐 때 React Activity의 hidden 상태로 전환해 SettingsView의 로컬 초안·페이지 선택을 현재 앱 실행 동안 보존한다. 숨긴 동안 effects는 중지되고 대화상자는 포커스·접근성 대상에서 제외된다. 다시 열면 초안을 이어서 편집하며 명시적 변경 취소가 기존 reset 경로를 실행한다. 초안을 디스크에 저장하거나 다른 SettingsView 인스턴스와 공유하지 않는다.

언어 변경과 프로필 추가·삭제는 즉시 적용이며 저장·변경 취소의 draft 범위에서 제외됨을 동작 근처와 실행 결과로 안내한다. 프로필 삭제는 전역 `confirmDestructiveActions`와 공용 TwoClickConfirmButton을 사용하며 확인 단계에서 대상 이름과 삭제 확인 글자를 표시한다([ADR-0378](../adr/0378-settings-immediate-action-feedback.md)). 사이드바의 삭제 버튼은 항상 프로필 이름 아래 독립 행을 차지하므로 확인 문구가 이름을 덮거나 버튼 이동 때문에 확인이 취소되지 않는다.

### 로딩 실패와 부분 복구

`load_settings_validated`(`settings/mod.rs`)는 파일을 4가지 상태 중 하나로 판정해 프론트엔드에 넘긴다([ADR-0119](../adr/0119-settings-type-error-partial-recovery.md)).

| status | 언제 | settings 값 | 프론트 동작 |
| --- | --- | --- | --- |
| `ok` | 문제 없음 | 파일 그대로 | 정상 |
| `repaired` | 구조 문제를 `validate_and_repair` 가 고침 | 수정본 | 모달 알림, 저장 허용 |
| `recovered` | 타입 오류 경로를 드롭하고 기본값으로 대체 | 나머지는 파일 그대로 | 모달 알림 + **저장 차단**(확인 시 해제) |
| `parse_error` | JSON 구문 오류·중복 객체 키 또는 최상위가 객체가 아님 | 전부 기본값 | 모달 알림 + 저장 영구 차단 |

**타입 오류 부분 복구.** 값 하나의 타입이 틀렸다고 파일 전체를 버리지 않는다. `settings/lenient.rs` 는 객체 키 중복을 먼저 검사해 앞 값이 `serde_json::Value` 변환에서 조용히 덮이는 일을 막고, 중복이 없을 때만 `Value` 로 읽는다. 이후 `serde_path_to_error` 로 타입 실패 경로를 얻어 그 경로를 트리에서 **제거**한 뒤 재시도한다. 제거된 필드는 자신의 `#[serde(default)]` 로 채워지므로 복구 경로는 기본값 테이블을 따로 갖지 않는다. 값 보정(`"2"` → `2`)은 하지 않는다. 객체 필드는 키를, 배열 원소는 원소를 제거하며, 기본값이 없는 필수 필드가 깨지면 손실이 부모로 번진다(예: pane 의 `view.type` 타입 오류 → 그 pane 하나가 사라짐). 배열 원소가 여러 번 제거되어도 경고 경로의 인덱스는 축소된 중간 배열이 아니라 원본 파일 위치를 가리킨다. 제거 횟수 상한은 2,000이다.

**손실 정책.** 드롭이 한 건이라도 있으면 `recovered` 상태가 되고, `useSessionPersistence` 가 `setBlockPersist(true)` 로 공유 쓰기 차단 상태를 켠 채 기동한다. `saveSettings` 경계가 세션 영속과 Automation `settings.applySnapshot`을 포함한 모든 일반 `settings.json` 쓰기에 이 상태를 강제하며, 원본을 의도적으로 대체하는 `resetSettings`만 우회한다. 사용자가 `SettingsRecoveryModal` 에서 확인하면 backend가 그 시점의 파일을 다시 lenient-load해 atomic replace하고, 그 정확한 snapshot의 Remote access·cloud tunnel·update channel을 backend runtime에도 재조정한 뒤 반환한다. 프론트는 이 반환 snapshot을 구조 상태까지 전부 store에 적용한 뒤에만 쓰기 차단을 푼다. 따라서 모달을 연 채 사용자가 파일을 고친 경우에도 startup 때 읽은 오래된 복구본이 다음 checkpoint에서 수동 편집을 덮거나 backend가 과거 Remote 권한을 계속 적용하지 않는다. 그전까지는 레이아웃 변경도 저장되지 않으며 원본 파일은 손대지 않는다. 로더 자체는 어떤 경우에도 복구 결과를 디스크에 되쓰지 않는다. 모달은 드롭된 경로를 전부 나열한다(개수 요약만으로는 무엇을 잃었는지 알 수 없다).

### 터미널 capability 광고

```jsonc
{
  "terminal": {
    "advertiseTrueColor": true // 기본값. 새 PTY 자식에 COLORTERM=truecolor 광고
  }
}
```

`terminal.advertiseTrueColor`는 전역 Boolean 설정이며 Settings → Terminal에서 편집한다
([ADR-0052](../adr/0052-truecolor-capability-advertising-setting.md)). Rust serde와 프론트엔드
settings store 모두 누락값을 `true`로 보완한다. 저장 시점의 값은 터미널 세션 생성 때
`TerminalConfig.advertise_true_color`로 snapshot되므로 실행 중 PTY 환경은 바뀌지 않고,
저장 이후 새로 생성하거나 재시작한 PTY부터 적용된다. 프로필별 override는 없다.
Automation/MCP settings metadata의 apply mode도 이 경계를 그대로 나타내는 `nextUse`다.

`true`이면 PTY 환경 계획이 `COLORTERM=truecolor`를 Set한다. `false`이면 부모 프로세스나
명시적 세션 환경에서 상속된 값까지 Unset하여 opt-out을 결정적으로 적용한다. 어느 값이든
`TERM_PROGRAM=laymux`와 `TERM_PROGRAM_VERSION=<package version>`은 Set하고,
`WT_SESSION`/`WT_PROFILE_ID`는 Unset하며, `TERM`/`NO_COLOR`/`FORCE_COLOR`는 보존한다.
native 셸은 `CommandBuilder::env`/`env_remove`, WSL은 같은 mutation의 rcfile
`export`/`unset`을 사용한다. WSL rcfile은 `.bashrc` 전후에 계약을 적용하고 `WSLENV` 전체를
버리지 않고 제거 대상 항목만 정리한다.

### 터미널 프로그램의 클립보드 쓰기

`terminal.allowOsc52ClipboardWrite`는 기본값이 `true`인 Boolean 설정이다. 키가 없는 설정에는 기본값을 적용하고 저장된 `false`는 유지한다. Windows의 설정 → 터미널 → 복사·스크롤에서 편집하며 적용 시점은 `live`다. 메인 WebView의 `set_terminal_clipboard_focus(terminalId, generation)`는 허용 상태에서 실제 xterm 입력 요소에 포커스된 세션을 전달한다. 허용 해제나 입력 포커스 이탈 시 두 값을 비운다. Rust는 메인 창의 전경 여부와 PTY generation을 확인한 후 실시간 OSC 52 텍스트 쓰기를 적용한다. [ADR-0386](../adr/0386-osc52-clipboard-write-default-on.md)

### 출력 활동 감지 임계

```jsonc
{
  "terminal": {
    "outputActivityBurst": {
      "windowMs": 2000, // DEC 2026h 프레임을 세는 시간 윈도
      "threshold": 6, // 윈도 내 최소 프레임 수
      "throttleMs": 1000, // 검출기별 이벤트 최소 간격 (값만 공유, 카운터는 각자)
      "volumeWindowMs": 2000, // 원시 출력 바이트를 합산하는 시간 윈도 (100..=30000)
      "volumeThresholdBytes": 65536, // 윈도 내 누적 바이트 임계 (기본 64KiB)
    }
  }
}
```

한 블록에 **독립된 두 검출기**가 들어 있다([ADR-0147](../adr/0147-output-volume-activity-and-app-declared-idle.md)) — 협조하는 TUI 를 위한 DEC 2026 프레임 버스트와, 앱 협조가 전혀 필요 없는 원시 바이트 볼륨. 둘은 `throttleMs` **값**만 공유하고 서로의 판정에 개입하지 않는다 — throttle 카운터는 검출기마다 따로이므로 터미널당 실제 이벤트 상한은 `throttleMs` 당 2개(프레임 1 + 볼륨 1)다. 판정 결과와 사각 커버리지는 [data-flow.md §outputActive 감지](./data-flow.md)에 있다.

**Settings UI 는 없다** — settings.json 직접 편집 전용 튜닝 값이다. `validate_settings` 가 범위 밖 값을 `/terminal/outputActivityBurst/<field>` 경로로 `out_of_range` 보고하고, 실행 경로는 그와 별개로 `sanitized()` 에서 항상 clamp 한다(parserAdmission 과 같은 "보고 + clamp" 정책). 하한은 `windowMs`·`throttleMs`·`volumeWindowMs` 100, `threshold` 2, `volumeThresholdBytes` **4096** 이고, `volumeWindowMs` 만 상한 **30000** 이 있다. 두 윈도는 tumbling 이라 임계를 넘긴 윈도 안에서는 이후 청크마다 재발행되므로, 상한이 없으면 한 번의 버스트가 그 윈도 내내 pane 을 ⏳ 로 고정한다. 볼륨 하한이 1 이 아닌 이유는 계약이다 — 더 낮은 값은 "출력이 있으면 활성" 규칙이 되고 그것은 ADR-0147 이 계속 금지하므로, 설정으로 표현할 수 없게 막는다. 기본 64KiB(≈ 지속 32KiB/s)는 프롬프트 리드로·포커스 리드로·키 에코가 낼 수 있는 양보다 훨씬 위로 잡은 값이다. 타이핑 중 ⏳ 가 보이면 올리고, 명백히 바쁜 pane 이 유휴로 남으면 내린다.

적용 시점은 **nextUse** 다. 두 검출기는 PTY spawn 시점에 터미널당 하나씩 만들어지므로, 저장 이후 새로 생성한 터미널부터 새 값이 적용되고 실행 중인 pane 의 검출기는 그대로 남는다.

### xterm parser admission 클래스 몫

```jsonc
{
  "terminal": {
    "parserAdmission": {
      "focusedShare": 5, // 활성 workspace 의 focused pane
      "visibleShare": 3, // 활성 workspace 의 나머지 visible pane 전체
      "hiddenShare": 2 // hidden pane(비활성 workspace·0 px track) 전체
    }
  }
}
```

`terminal.parserAdmission`은 앱 전역 xterm parser admission turn 을 **pane 단위가 아니라 클래스 단위**로 나누는 비율이다([ADR-0101](../adr/0101-active-workspace-weighted-parser-admission.md)). 세 값은 상대값이고 합이 한 admission cycle 이므로 기본값 `5/3/2`는 focused 50%, 활성 workspace 의 나머지 visible 30%, hidden 전체 20%를 뜻한다. 클래스 안에서는 pane 들이 round-robin 으로 돌아가므로 hidden pane 이 3개든 300개든 활성 workspace 몫은 변하지 않는다.

### PTY 데몬 유예 시간

```jsonc
{
  "terminal": {
    "ptyDaemonGraceMinutes": 10 // GUI가 없을 때 데몬이 터미널을 유지하는 시간(분, 1~1440)
  }
}
```

**Settings UI 는 없다** — settings.json 직접 편집 전용 값이다([ADR-0312](../adr/0312-pty-daemon-grace-without-gui.md)). PTY 데몬은 GUI 연결이 하나도 없는 상태가 이 시간 동안 이어지면 터미널을 모두 끝내고 종료한다. 업데이트 설치와 새 GUI 기동을 넘길 시간이다. `validate_settings` 가 범위 밖 값을 `/terminal/ptyDaemonGraceMinutes` 로 `out_of_range` 보고하고, 실행 경로는 범위 안으로 clamp 한다. 적용 시점은 **nextUse** 다 — GUI는 터미널을 만들 때 값을 읽어 각 데몬의 presence 연결로 다시 알린다.

**Settings UI 는 없다** — settings.json 직접 편집 전용 튜닝 값이다. 각 값의 유효 범위는 `1..=1000`이고 `validate_settings`가 범위를 벗어난 값을 `/terminal/parserAdmission/<field>` 경로로 보고한다. `0`은 그 클래스의 parser 를 멈추는 뜻이 되므로 허용하지 않으며, Rust `ParserAdmissionSettings::sanitized()`와 프론트엔드 `sanitizeTerminalWriteClassShare()`가 같은 범위로 clamp 한다. 기본값·범위 상수는 Rust `constants.rs`(`PARSER_ADMISSION_*`)와 `terminal-write-fair-scheduler.ts`(`TERMINAL_WRITE_DEFAULT_CLASS_SHARE`, `TERMINAL_WRITE_MIN_CLASS_SHARE`, `TERMINAL_WRITE_MAX_CLASS_SHARE`)에 각각 한 곳씩 있다.

값 오류는 종류별로 처리가 다르다. **누락**은 `#[serde(default)]`와 프론트 기본값으로 채운다. **범위 밖 수치**는 양쪽에서 clamp 한다. **타입 오류**(`"2"`, `null`, 소수)는 이 필드만 드롭되어 기본값으로 대체되고 나머지 설정은 그대로 살아남는다 — 이 필드 전용 규칙이 아니라 `Settings` 전체에 균일하게 적용되는 로딩 정책이다(위 [로딩 실패와 부분 복구](#로딩-실패와-부분-복구), [ADR-0119](../adr/0119-settings-type-error-partial-recovery.md)). 프론트엔드 sanitizer 는 이미 로드된 snapshot 에 비수치 값이 들어 있을 때 그 항목만 기본값으로 되돌린다.

극단 비율을 넣어도 한 클래스가 무한정 밀리지 않는다. pending 클래스는 몫과 무관하게 `TERMINAL_WRITE_CLASS_MAX_SKIPPED_TURNS`(32) turn 안에 반드시 한 turn 을 받는다. 기본값에서는 몫이 만드는 간격(hidden 최대 5 turn)이 늘 먼저 도달하므로 이 floor 는 극단 설정과 클래스 drain/재진입에서만 작동한다.

적용 시점은 저장 직후 다음 admission turn 이다. 프론트엔드는 `useTerminalParserAdmissionSettings`가 store 변경을 구독해 scheduler 에 넣으며, 진행 중인 physical write 를 선점하거나 xterm 을 재생성하지 않는다. 클래스 몫이 바뀌면 이전 몫으로 계산된 balance 는 폐기해 새 비율로 다음 cycle 을 시작한다.

### 휠 스크롤 민감도

```jsonc
{
  "terminal": {
    "scrollSensitivity": 1, // 데스크톱 터미널 휠 배율. 기본 1(xterm 기본값)
    "fastScrollSensitivity": 5 // Alt 를 누른 채 굴릴 때의 배율. 기본 5
  }
}
```

Remote 기기는 같은 네 값을 PC 설정과 분리해 `localStorage["laymux.remote.displaySettings"]`에 둔다([ADR-0209](../adr/0209-remote-display-preferences-are-device-local.md)). `scrollSensitivity`(기본 1), `fastScrollSensitivity`(기본 5), `touchScrollSensitivity`(기본 1), `twoFingerScrollSensitivity`(기본 5)이며 Remote drawer에서 연결 전에도 편집할 수 있다. 따라서 데스크톱과 각 Remote 기기는 서로 상속·동기화하지 않는다([ADR-0142](../adr/0142-wheel-scroll-sensitivity-per-surface.md)).

유효 범위는 모두 `0.1..=20`이다. 데스크톱 상수는 Rust `constants.rs`와 프론트 `lib/scroll-sensitivity.ts`, Remote 상수와 기본값은 정적 Remote client가 각각 소유한다. **비양수·비수치는 clamp 대상이 아니라 기본값 fallback 대상**이다 — xterm 이 비양수 sensitivity 에 throw 하기 때문이며, 양수인데 범위를 벗어난 값만 경계로 clamp 한다. `validate_settings` 는 PC 설정인 `/terminal/scrollSensitivity`·`/terminal/fastScrollSensitivity`만 보고하고, Remote client는 localStorage를 읽고 저장할 때 자체 정규화한다.

일반 scrollback 은 xterm viewport 가 연속 휠 델타에 배율을 적용한다. 반면 alternate buffer의 커서키 fallback과 마우스 트래킹 TUI는 행 단위 입력만 받을 수 있으므로, 고정 xterm 6.0.0 번들은 `consumeWheelEvent`가 계산한 행 수를 버리지 않고 **그 수만큼 커서키/마우스 보고를 반복**한다. alternate-buffer 커서키는 반복 시퀀스를 한 `onData` 청크로 합치지 않고 행마다 따로 방출한다 — Windows ConPTY가 한 PTY write의 동일 커서키 반복을 하나의 console key event로 축약해 Codex transcript overlay가 1행만 움직이는 일을 막기 위해서다. `0.1` 같은 소수 배율은 pane별 remainder에 누적해 합이 한 행에 도달했을 때 전송한다. 이 보정은 postinstall exact-pattern patch로 데스크톱 ESM·CommonJS 번들과 Remote 정적 CommonJS 번들에 함께 적용하며, 패턴이 달라지면 설치를 실패시킨다. 실제 번들의 alternate-buffer·mouse-reporting 동작은 `xterm-semantics.screen.test.ts`가 고정한다.

Codex가 `alternate_screen = "never"`로 transcript pager를 normal buffer에 그리면 xterm의 일반 scrollback 판정만으로는 앱 소유 화면을 구분할 수 없다([ADR-0206](../adr/0206-codex-normal-buffer-transcript-wheel-routing.md), [ADR-0218](../adr/0218-codex-transcript-pointer-scroll-toggle.md)). `codex.transcriptScrollEnabled`가 켜진 경우 데스크톱 TerminalView와 Remote는 terminal activity가 Codex이고 현재 normal-buffer viewport에 `/ T R A N S C R I P T` 헤더(좁은 pane은 terminal 폭으로 잘린 prefix, 최소 `/ T R A N` 9열)가 보일 때만 포인터 스크롤을 방향키 입력으로 바꾼다. 데스크톱과 Remote 마우스 휠은 같은 `consumeWheelEvent`의 행 수와 DECCKM을 사용하고 각 커서키를 별도 user input/write로 방출한다. Remote 한 손가락·두 손가락 gesture는 각 기기의 기존 touch 감도로 픽셀을 행으로 바꾼 뒤 같은 별도 write 불변식을 지킨다. Ctrl+T나 Codex keymap은 하드코딩하지 않으며, 설정·헤더·activity·local control 또는 xterm 내부 계약이 없으면 기존 viewport 처리로 넘긴다. 따라서 일반 셸 scrollback과 alternate-buffer/mouse-reporting 경로는 바뀌지 않는다.

두 표면 모두 저장 즉시 현재 xterm 옵션에 live 적용하며 fit·레이아웃을 건드리지 않는다. Remote는 host `appearance` payload에 민감도를 싣지 않고 기기 로컬 값을 `normalizeAppearance`에서 합성한다.

`touchScrollSensitivity`와 `twoFingerScrollSensitivity`는 **xterm 옵션이 아니다**([ADR-0177](../adr/0177-remote-two-finger-touch-scroll-sensitivity.md)). Remote 페이지가 소유한 손가락 드래그의 픽셀→행 환산에서 입력 델타에 한 번 곱하며(`consumeTouchScrollLines(term, deltaY, sensitivity)`), 하위 셀 나머지(`scrollRemainderPx`)에는 다시 곱하지 않는다. 옵션 번들 대신 페이지 지역 상태(`adoptTouchScrollSensitivity`)가 두 값을 들고 저장 즉시 갱신한다. 정상 스크롤백 모드에서는 계산한 행 수를 xterm viewport에 적용한다. 마우스 트래킹이 꺼진 alternate buffer(Codex transcript overlay 등)에서는 같은 계산 결과를 위/아래 커서키로 바꾸고, ConPTY의 반복 축약을 피하도록 각 행을 별도 Remote write로 보낸다. **마우스 트래킹을 켠 전체화면 TUI에서는 한 손가락·두 손가락 모두 기기 로컬 `scrollSensitivity`가 적용된다**(두 배율을 겹쳐 곱하지 않는다).

### 경로 링크의 호스트 OS 열기


```jsonc
{
  "terminal": {
    "pathLinkOsOpenEnabled": true, // 기본값. Ctrl/Ctrl+Shift 클릭으로 호스트 OS 에 위임
    "pathLinkOsOpenConfirm": true // 기본값. 파일을 연결 프로그램으로 열 때마다 확인
  }
}
```

두 Boolean 모두 Settings → Terminal → 파일 경로 링크에서 편집하며, Rust serde 와 프론트엔드
settings store 가 누락값을 `true`로 보완한다([ADR-0100](../adr/0100-path-link-host-os-open-modifier-contract.md)).
`pathLinkOsOpenEnabled` 가 꺼져 있으면 수정자 클릭도 기존 동작(파일=뷰어, 디렉터리=CWD 전파)으로
떨어진다. `pathLinkOsOpenConfirm` 은 **완화만** 할 수 있다 — 꺼도 직접 실행·설치·스크립트 호스트·
레지스트리 병합 확장자(코드 상수 `HARD_CONFIRM_EXTENSIONS`)는 계속 확인을 받는다. 이 하드 클래스는
설정 키로 노출하지 않으므로 설정 patch 로 소거할 수 없다. 확인은 실행으로 이어지는 파일 `open` 에만
적용되고 `reveal` 과 디렉터리 열기에는 적용되지 않는다.

실행 커맨드 `open_in_os(path, wslDistro, mode)` 는 데스크톱 프론트엔드 전용이며 Automation API·MCP
툴·Remote 라우트 어디에도 노출하지 않는다. 원격이 파일 읽기 권한을 호스트 프로세스 실행으로 넓히지
못하게 하는 [ADR-0045](../adr/0045-remote-path-link-reuses-desktop-parser.md) 경계를 그대로 따른다.
`mode` 는 `"open"`/`"reveal"` 두 값만 허용하고 그 외는 오류다. 호스트 경로는 `stat_path` 와 같은
`resolve_address_path_following_symlinks` 로 산출하며, 커맨드는 프로세스 spawn 실패만 오류로
보고한다(Windows `explorer.exe` 는 성공해도 0 이 아닌 종료 코드를 반환하므로 종료 코드를 보지 않는다).

### 링크 실행 게이트 (activation)

```jsonc
{
  "terminal": {
    "urlLinkActivation": "immediate", // 기본값. "immediate" | "chip"
    "pathLinkActivation": "immediate" // 기본값. "immediate" | "chip"
  }
}
```

두 enum 은 **실행**만 게이트하고 발견(파싱·밑줄)은 어느 값에서도 게이트하지
않는다([ADR-0224](../adr/0224-link-activation-chip-gate.md)). `urlLinkActivation` 은 URL 로 귀결되는
링크 전부(OSC 8·평문 URL·들여쓰기 하드랩 결합·`#123` 이슈 토큰), `pathLinkActivation` 은 검증된
파일·디렉터리 밑줄을 담당한다. 대상별로 독립이므로 한쪽만 `chip` 으로 올릴 수 있고, 조합값을 가진
단일 키는 만들지 않는다. `chip` 에서 실행 제스처(클릭·탭)는 링크를 열지 않고 액션 칩을 띄우며 칩의
액션만 실행한다 — desktop 파일=뷰어·OS 로 열기·경로 복사, 디렉터리=CWD 이동·파일 관리자·복사,
URL=브라우저·복사이고, Remote 는 같은 목록에서 OS 열기와 CWD 전파가 빠진다(ADR-0045).

허용값은 `constants.rs` 의 `LINK_ACTIVATION_MODES` 가 소유하고 `validate_settings` 가
`/terminal/urlLinkActivation`·`/terminal/pathLinkActivation` 로 보고한다. 이미 디스크에 있는 값은
검증을 우회할 수 있으므로 프론트엔드 settings store 는 허용값 밖 문자열을 `"immediate"` 로 정규화한다
(fail closed 가 아니라 현행 동작으로 떨어뜨린다). 데스크톱 수정자 바이패스(ADR-0100 의 Ctrl 계열,
#352 의 Shift/Alt)는 두 값과 무관하게 즉발이다. Remote 는 두 값을 `/remote/v1/navigation` 응답의
`urlLinkActivation`·`pathLinkActivation` 로 받는다(ADR-0218 과 같은 전파 경로) — 호스트 설정이
정본이고 Remote 는 기기 로컬 사본을 갖지 않는다.

`terminal.paneLinkEnabled: boolean`(기본 true)은 터미널 > 링크 실행 방식의 `Pane 링크 인식` 토글이다. PC와 Remote가 함께 사용하는 호스트 설정이며 false이면 pane 식별자 밑줄·클릭을 모두 해제한다. URL/파일 링크 실행 방식과 독립이다. `/remote/v1/navigation`의 `paneLinkEnabled`로 전달하고 성공 heartbeat에도 같은 값을 실어 drawer를 닫은 연결 기기에서 다음 heartbeat에 밑줄을 갱신한다. 켜진 Remote는 연결·페이지 표시 중 drawer가 닫혀도 2초마다 navigation 메타데이터를 갱신해 새 pane을 발견한다. 꺼지면 drawer 전용 폴링으로 돌아간다. Remote 클릭은 최신 navigation을 조회해 설정·대상을 다시 검증하므로 이전 snapshot의 링크로 비활성 설정을 우회하지 않는다. [ADR-0370](../adr/0370-pane-identifier-navigation-links.md).

### 사용량 모니터 설정

```jsonc
{
  "usage": {
    "claude": {
      "profile": "", // claude 를 실행할 터미널 프로필. 빈 값이면 defaultProfile
      "refreshSeconds": 600, // 조회 간격. 600 미만은 적용되지 않는다
      "configDirs": [], // 추가로 모니터링할 CLAUDE_CONFIG_DIR 목록 (기본 config dir 은 항상 포함)
      "visibleRows": ["session", "weekAll", "weekModel"], // 모든 UsageView에 표시할 한도 행. 하나 이상 필수
      "colors": { "used": "#d97757", "pace": "#f9e2af", "track": "#585858" }
    },
    "codex": {
      "profile": "", // Codex 실행 환경과 terminal font profile. 빈 값이면 defaultProfile
      "refreshSeconds": 600, // 로컬 app-server 조회 간격. 600~3600으로 적용
      "configDirs": [], // 별도 로그인한 CODEX_HOME 목록. 기본 CODEX_HOME은 항상 포함
      "visibleRows": ["weekly", "sparkWeekly"], // Weekly limit / Spark Weekly limit. 하나 이상 필수
      "colors": { "used": "#10a37f", "pace": "#f9e2af", "track": "#585858" }
    },
    "grok": {
      "profile": "", // grok 를 실행할 터미널 프로필. 빈 값이면 defaultProfile
      "refreshSeconds": 600, // 프로세스 비용 clamp 600~3600
      "configDirs": [], // 추가 GROK_HOME. 기본 홈은 항상 포함
      "visibleRows": ["weekly"], // weekly/credits/payg. 하나 이상 필수
      "colors": { "used": "#c084fc", "pace": "#f9e2af", "track": "#585858" }
    }
  }
}
```

**에이전트별 수집 경로는 분리한다.** Claude는 profile/config dir를 가진 PTY probe를 쓰며, Codex는 CLI가 제공하는 app-server 계정 API를 쓰고, Grok은 `/usage` TUI를 읽는 headless PTY probe를 쓴다([ADR-0156](../adr/0156-grok-first-class-agent.md)). provider는 원시 snapshot만 만들고 화면 규칙은 공통 `UsagePresentation`이 소유한다.

Codex UsageView의 현재 rate-limit 원천은 `codex app-server`의 로컬 stdio JSON-RPC `account/rateLimits/read`다. 이 호출은 설정·네트워크 listener·사용자 대화 state를 만들지 않는다. 응답에서 직접 얻는 window와 reset epoch만 `get_codex_usage_snapshot` Tauri command로 WebView에 전달한다([ADR-0104](../adr/0104-codex-usage-app-server-probe.md)). `usage.codex.profile`은 실행 환경과 화면의 terminal font를, `refreshSeconds`는 app-server 재조회 간격을 정한다. Windows의 WSL 프로필은 해당 배포판·사용자로 Bash 초기화 후 실행하며, 다른 프로필은 기존 네이티브 실행을 쓴다. `configDirs`의 각 경로는 해당 실행 환경의 app-server 자식 프로세스에 `CODEX_HOME`으로 전달되며, 사용자는 같은 환경·경로에서 `codex login`을 먼저 실행한다. 매번 새 프로세스로 읽으므로 이후 로그인은 다음 조회에 반영된다([ADR-0247](../adr/0247-usage-profile-login-recovery.md)).

`usage.claude.profile` 은 `claude` 가 설치된 셸을 고른다 — WSL 에만 설치했다면 `"WSL"`. 존재하지 않는 프로필이면 구독이 오류로 실패하고 UsageView 푸터에 그대로 표시된다.

`refreshSeconds` 는 **적용 시점에 600~3600 으로 clamp** 된다. 600 초 하한은 Anthropic 의 rate limit 때문이며 설정으로 내릴 수 없다 — 스키마는 값을 거부하지 않고 조용히 올려 적용한다([ADR-0102](../adr/0102-claude-usage-probe-headless-pty.md)). metadata apply mode 는 `nextUse` 다(다음 워커 기동부터 적용).

편집 UI 는 Settings → **Views → 사용량**이다. view 의 데이터 소스 설정이므로 Integrations 의 Claude/Codex(연동 동작) 섹션이 아니라 Views 그룹에 둔다.

`visibleRows`는 같은 provider의 사용량을 그리는 **모든 표면**(UsageView pane 과 상태 위젯)이 공유하는 표시 선택이다. Claude는 session/weekAll/weekModel, Codex는 weekly/sparkWeekly, Grok는 weekly/credits/payg를 쓴다. UI는 마지막 행의 해제를 막고, 비어 있거나 잘못된 값은 provider별 기본값으로 정규화한다([ADR-0103](../adr/0103-usage-view-visible-rows.md), [ADR-0167](../adr/0167-grok-usage-drops-legacy-monthly.md)).

**`usage.<agent>.colors` 는 에이전트마다 따로 소유한다**([ADR-0105](../adr/0105-widget-slots-and-status-line.md)). 한 status line 에 두 provider 의 막대가 나란히 놓이면 색이 유일한 구분 수단이므로 공통 팔레트로는 읽을 수 없다. 기본값은 각 에이전트가 앱의 다른 곳에서 이미 쓰는 색을 그대로 가져온다 — Claude `#d97757`, Codex `#10a37f`, Grok `#c084fc`(워크스페이스 선택기의 에이전트 표기색과 같은 값). elapsed 는 provider 중립이라 Claude·Codex·Grok 모두 노랑 `#f9e2af` 를 기본값으로 쓰며, 바로 위에 놓이는 consumed 막대와 혼동되지 않을 만큼 브랜드색과 떨어져 있다. Grok은 weekly 행만 창이 있어 elapsed를 그린다. **기본값이 같을 뿐 CSS 토큰에 묶여 있지 않다** — 사용자가 Views → 사용량에서 에이전트별로 바꿀 수 있고, 테마 전환으로는 바뀌지 않는다.

### 상태 위젯 배치 (widgets)

```jsonc
{
  "widgets": {
    "fontFamily": "", // 빈 값이면 appearance.uiFontFamily 상속
    "fontSize": 9, // 모든 위젯의 공용 글자 크기(px), 6~20
    "topBar": {
      "left": [],
      "right": [
        { "id": "w1", "type": "claudeUsage", "options": { "configDir": "", "display": "both", "barWidth": 26 } }
      ]
    },
    "statusLine": {
      "enabled": false, // 창 최하단 위젯 줄 표시 여부. 꺼도 아래 배치는 보존된다
      "left": [],
      "right": []
    },
    "overflow": "collapse" // 폭 부족 시 정책. 현재 허용값은 collapse 뿐
  }
}
```

**배치의 SoT 는 네 슬롯의 순서 배열이다**([ADR-0105](../adr/0105-widget-slots-and-status-line.md)). 좌·우 붙임은 어느 슬롯에 넣었는지로만 표현하고, 배열 순서가 화면 순서다. 상단 바 슬롯은 항상 존재하며 `statusLine.enabled` 는 하단 영역의 표시 여부만 정한다. 네 슬롯의 기본값은 빈 배열이고 metadata apply mode 는 `live` 다.

`fontFamily`와 `fontSize`는 모든 위젯 표면이 공유하는 typography다([ADR-0107](../adr/0107-widget-typography-and-usage-bar-width.md)). `fontFamily` 기본값 `""`은 인터페이스 글꼴 상속이고, `fontSize` 기본값 9px·허용 범위 6~20px다. Settings 미리보기와 실제 슬롯은 같은 값을 적용하며, 슬롯의 요구 폭 계산도 `fontSize`를 입력으로 받아 큰 글자가 콘텐츠 폭을 넘기기 전에 접힘 예산에 반영한다.

`type` 은 프론트 위젯 레지스트리(`ui/src/components/widgets/registry.ts`)가 정의하는 이름이며 정본 목록은 Rust `constants.rs::WIDGET_TYPES` 다. 두 목록의 일치는 `registry.test.ts` 가 강제한다. 쓰기 경로는 미등록 `type` 과 중복 `id` 를 [ADR-0032](../adr/0032-llm-settings-introspection-and-safe-mutation.md) 대로 거부하고, 이미 디스크에 있던 위반은 `existingIssues` 로 보고하며 값은 보존한다 — 로드는 미등록 위젯을 지우지 않고 렌더만 건너뛴다.

`options` 는 위젯 타입별 값 도메인이다. `claudeUsage` 는 `configDir`(기본 config dir 은 빈 문자열)·`display`·`barWidth`·`barHeight`·`elapsedHeight`, `codexUsage` 는 `display`(`"bar" | "number" | "both"`)·`barWidth`·`barHeight`·`elapsedHeight`, `grokUsage` 는 `configDir`·`display`·`barWidth`·`barHeight`·`elapsedHeight`, `terminalActivity` 는 `scope`(`"workspace" | "all"`) 를 갖는다. 막대 너비(`barWidth` 기본 26, 8~200px)와 두께(`barHeight` 기본 4, `elapsedHeight` 기본 2, 둘 다 1~10px)는 **인스턴스마다** 정한다 — 같은 계정이라도 상단 바와 status line 은 보는 거리가 달라 같은 크기가 맞지 않는다. `barWidth`는 consumed·elapsed 두 track과 슬롯 요구 폭 계산에 함께 적용된다([ADR-0107](../adr/0107-widget-typography-and-usage-bar-width.md)). **사용량 위젯이 어떤 한도 행을 보이는지는 위젯이 소유하지 않고** 전역 `usage.*.visibleRows` 를 따르며, 막대 색도 해당 에이전트의 `usage.<agent>.colors` 를 그대로 쓴다.

`cwd` 위젯은 옵션을 갖지 않는다. 표시 대상은 키보드 입력과 같은 포커스 SoT 로 계산한다 — dock 포커스가 있으면 해당 dock pane, 아니면 활성 workspace 의 `focusedPaneIndex`가 가리키는 pane이며, 그 pane 이 `TerminalView`일 때만 live `terminalStore` CWD를 표시한다. workspace마다 남아 있는 `TerminalInstance.isFocused` 메타데이터는 chrome의 현재 포커스 판정에 사용하지 않는다. 데스크톱 위젯과 Remote snapshot은 이 계산 함수를 공유한다.

폭이 모자라면 위젯을 자르지 않는다. 상단 바의 우선순위는 **창 버튼 > 창 드래그 영역 최소 폭 > 앱 크롬 버튼·위젯** 이다([ADR-0123](../adr/0123-top-bar-window-controls-outrank-everything.md)). 창 버튼(최소화·최대화·닫기)은 어떤 폭에서도 46px 를 유지한 채 오른쪽 끝에 남고, 그 다음 드래그 최소 폭이 확보된다. 남은 폭 안에서 각 슬롯이 **화면 가장자리에서 먼 쪽부터**(left 슬롯은 배열 뒤쪽, right 슬롯은 배열 앞쪽) 오버플로 팝오버로 접는다. 앱이 소유하는 우선순위 값은 없다.

편집 UI 는 Settings → **Interface → 위젯** 한 곳이다. 위젯은 pane 에 놓는 view 가 아니라 앱 크롬이므로 Views 가 아닌 Interface 그룹에 둔다. 상단 바에는 배치 조작 버튼을 두지 않는다.

위젯 설정은 실제 컴포넌트 미리보기 → 네 위치의 개수 표시·선택 → 선택한 위치의 순서 목록·추가 → 선택한 위젯의 이동·제거·옵션 순서로 편집한다. 미리보기에서 위젯을 고르거나 다른 위치로 옮기면 해당 위치의 목록을 보여 준다. 공통 글꼴·글자 크기·status line 표시는 기본 접힌 공통 모양 영역에 둔다. 위치 선택과 펼침 상태는 편집기 로컬 UI 상태이며 설정 스키마에 저장하지 않는다. 꺼진 status line도 편집할 수 있고, 켜는 위치를 안내한다(ADR-0105·0107 직접 적용).

원격 클라이언트는 이 배치를 **미러**만 한다([ADR-0124](../adr/0124-remote-widget-strip-mirrors-desktop.md)). 원격 전용 배치·옵션은 없고, 데스크톱이 그리고 있는 위젯만 원격 스트립에 나타난다 — `statusLine.enabled` 가 꺼져 있으면 그 슬롯의 위젯은 원격에도 없다. 네 슬롯은 원격에서 좌(`topBar.left`+`statusLine.left`)·우(`topBar.right`+`statusLine.right`) 두 묶음으로만 접히고, 폭이 모자라면 접지 않고 가로 스크롤한다. 계약과 전송 형식은 §13.5 를 참고한다.

### Git 워크트리 목록과 개별 제거 (WorktreeView)

`WorktreeView`는 기존 pane의 CWD 수신 설정에 따라 SyncGroup CWD를 따른다. `view.repositoryPath`는 명시적인 마운트 초기 대상이며 이후 CWD 수신을 차단하지 않는다. 수신을 끄면 마지막 대상을 유지하고 별도의 저장소 핀이나 view override를 두지 않는다. Git 상태는 실행 환경별 Git이, 사용 정보는 `worktree_usage`의 live terminal·저장된 workspace layer/dock·daemon inventory 합성이 소유한다([ADR-0343](../adr/0343-worktree-view-and-guarded-removal.md)).

필터는 GitHub 도구와 같은 낮은 대비의 선택 배경·테두리를 사용한다. 필터 옆의 새로고침은 공용 `Button`에 툴바 전용 스타일을 적용한다. 크기는 `--btn-min-w`·`--btn-h`, 아이콘은 주변 pane 컨트롤과 같은 12px이다. pane의 기존 핀은 컨트롤바 표시 모드만 제어한다. 목록의 액션은 행 폭을 채우는 하나의 버튼 그룹으로 배치한다. 주 동작이 남은 폭을 차지하고 `상세`는 오른쪽 고정 폭에 두며, 그룹 안의 버튼 높이를 맞춘다. 터미널 미리보기는 두 줄의 높이를 확보하고 터미널이 없는 행의 `새 터미널`은 한 줄 높이를 유지한다. 제목은 워크스페이스 이름과 같은 `text-sm`(14px)·600 굵기의 주 정보, 디렉터리 상태는 11px, 브랜치와 기본 배지는 10px의 보조 정보로 표시해 아래 터미널 미리보기와 크기의 균형을 맞춘다.

PC의 목록은 첫 줄에 폴더 말단·브랜치, 둘째 줄에 디렉터리 공통 상태(변경·미추적·무시 파일 수, 정리 후보·보존 사유)를 표시하고 아래 액션 줄에 터미널 이동/선택·새 터미널·상세 버튼을 둔다. 터미널이 없으면 둘째 줄에 `터미널 없음`을 함께 표시한다. 행 자체는 상세로 진입하지 않는다. 터미널 수와 무관하게 주 버튼에는 usage 순서의 첫 항목 하나만 표시하며 클릭하면 그 pane으로 바로 이동한다. 두 개 이상일 때만 주 버튼 오른쪽에 별도 아래 화살표 버튼을 두고 클릭하면 전체 선택지를 연다. 개수는 화살표의 접근성 이름·tooltip에 포함한다. 한 개일 때는 화살표를 두지 않는다.

주 버튼과 메뉴 항목은 같은 2줄 표시를 사용한다. 첫 줄은 기존 selector의 `워크스페이스 번호·이름`, 둘째 줄은 해당 pane의 `미니맵·터미널 이름·활동 칩·경로·상태 아이콘` 한 줄이다. `WorkspaceIdentity`와 `WorkspaceTerminalSummary`를 WorkspaceSelectorView와 공유하므로 글꼴·굵기·크기·색상·간격·표시 설정을 동일하게 적용한다. 선택지의 활성색·밝기는 현재 포커스된 pane(슬롯의 활성 레이어 또는 dock pane)을 기준으로 적용하며 같은 workspace의 다른 pane을 함께 강조하지 않는다. 워크스페이스 번호는 selector의 정렬·숨김을 반영하며, 숨겨진 workspace나 dock에는 임의의 번호를 붙이지 않는다. pane 번호와 저장/백그라운드 상태는 tooltip에서 확인한다. pane별 정보를 디렉터리 상태 줄에 나열하지 않는다. 이동·새 터미널·상세에는 장식 아이콘을 두지 않고 상세에서 목록 복귀는 `목록` 텍스트 버튼으로 표시한다. pane이 없으면 이동할 수 없다. 전체 경로와 파일 검사 요약은 tooltip·상세에서 확인한다.

저장소 이름·CWD 수신 상태·필터·새로고침 버튼은 본문 스크롤 밖에 둔다. 좁은 영역은 목록과 상세를 전환하며 목록 복귀 시 스크롤과 상세 버튼의 키보드 포커스를 복구하고, 폭 640px 이상은 목록/상세를 나란히 배치한다. 상세의 식별·닫기·주요 작업·제거 확인은 내용 스크롤과 분리한다. workspace ID 변화만으로 재마운트하지 않고 실제 CWD·원본 terminal·초기 대상 변경에 검토 초기화를 결합한다. 같은 대상의 갱신 중 기존 목록은 참고용으로 유지하지만 후보 수·제거 적격성은 재검사 상태로 표시한다. 새 터미널 생성 직후 적격성을 보류하고 실제 terminal store의 `sessionReady` 관측 뒤 다시 검사한다. 복원·재연결도 등록 집합·세션 준비·준비된 세대·실제 CWD의 변경으로 재검사하며, 출력·활동·표시 정보만 바뀌면 Git을 다시 조회하지 않는다([ADR-0345](../adr/0345-worktree-dock-review-context.md)).

Git 실행에는 명령당 30초 상한을 적용한다. 파일 상태(`status --porcelain=v1 -z`)와 인덱스(`ls-files -v --stage -z`)는 stdout을 NUL 레코드 단위로 스트리밍 집계하므로 누적 목록 크기는 제한하지 않는다. 단일 레코드·미리보기 경로 합계·stderr는 각각 8 MiB로 제한하고 미리보기 항목 수는 최대 200개다. 전체 파일 수·서브모듈·index flag는 미리보기 제한 뒤에도 끝까지 검사한다. 다른 Git stdout은 기존 8 MiB 상한을 유지한다. EOF에서 잘린 레코드·비정상 형식·Git 실패·시간 초과는 검사 실패이며 부분 결과를 제거 승인에 쓰지 않는다([ADR-0381](../adr/0381-worktree-check-cache-and-observation-status.md)). 목록은 NUL 구분 porcelain을 우선 사용하고 `-z` 옵션 미지원일 때만 구버전의 줄 구분 형식으로 재조회한다. Git 2.34의 줄 구분 형식은 경로의 개행을 인용하지 않으므로 모호한 레코드를 거부한다. 공백·한글·탭·역슬래시는 원문대로 보존한다.

| Tauri command | 입력 | 결과 |
| --- | --- | --- |
| `get_worktree_snapshot` | `workingDir,sourceTerminalId?` | `{workingDir,repositoryPath,commonDir,worktrees:[{path,head,branch?,isMain,bare,locked?,prunable?,usage:[]}],usageWarnings:[]}` |
| `inspect_worktree` | `workingDir,path` | `{worktree,trackedChanges,untrackedFiles,ignoredFiles,files:[{kind,path}],filesTruncated,upstream?,ahead?,behind?,blockers:[],canRemove,usage:[],usageWarnings:[]}` |
| `remove_worktree` | `workingDir,path,expectedHead` | 성공 시 `null`, 상태 변경·차단 시 오류 |

CWD를 따라갈 때는 실제 전파 원본 `sourceTerminalId`를 보낸다. backend가 그 세션의 현재 CWD와 실행 환경을 검증해 응답 `workingDir`를 확정한다. Windows의 WSL guest CWD는 배포판이 포함된 경로로 바꾸며 UI의 이후 검사·제거는 이 확정된 `workingDir`를 사용한다. CWD 수신을 끈 같은 대상의 재조회도 이 주소를 사용하며 원본 terminal의 이후 이동·종료와 분리한다. 응답 `repositoryPath`는 기본 worktree의 실제 checkout 경로이며 현재 저장소 표시에 사용한다. 흡수된 서브모듈이 Git 목록의 기본 항목을 common dir(`.git/modules/...`)로 보고하면 해당 기본 항목만 `rev-parse --show-toplevel`로 해석해 목록·검사·사용 대응에 같은 checkout 경로를 쓴다. 원본의 CWD가 요청과 달라졌거나 Windows에서 원본 터미널 없이 `/home/...` 같은 경로를 보내면 조회를 거부한다. 명시적인 WSL 경로는 `//wsl.localhost/<배포판>/...`이며 SSH 원격 CWD는 로컬 저장소로 조회하지 않는다. 사용 CWD의 심볼릭 링크는 실제 실행 환경에서 해석하며 실패 시 제거를 차단한다.

`usage` 항목은 `{terminalId,paneId,workspaceId,workspaceName,cwd,kind,agentType}`이며 nullable 식별자·이름·에이전트 유형은 없는 경우 `null`이다. `kind`는 `live | saved | daemon`이다. live terminal은 같은 ID의 저장된 경로보다 우선하며 live CWD가 불명확해도 저장 경로로 되돌리지 않는다. 숨은 레이어와 dock도 포함한다. 저장된 터미널은 `lastCwd`, 이어서 해당 프로필(미지정이면 기본 프로필)의 시작 경로를 복원 참조로 사용한다. 원본과 사용 CWD의 WSL 배포판은 보고값 → 프로필의 명시적 선택 → WSL 프로필의 기본 배포판 순으로 해석한다. 기본 배포판은 기존 Lxss 레지스트리 조회를 사용하며 잘못된 명시적 값은 대체하지 않는다. 관측되지 않은 local CWD·불명확한 daemon 상태·사용 경로 확인 실패는 `usageWarnings`와 `usage_unknown`이 되며, 불완전한 사용 정보로는 어느 워크트리도 제거하지 않는다. 데몬 경고는 관측된 화면 연결 대기·복원 대상 없음·다른 클라이언트 연결·종료 확인 대기와 제공된 child PID를 구분한다. 사용 정보는 이 laymux build의 관측 범위이며 외부 프로세스가 미사용임을 보증하지 않는다.

후보는 검사가 끝나고 `canRemove=true`인 항목이다. 초기 목록 조회와 파일 검사는 분리하고 UI 검사 동시성을 3개로 제한한다. PC는 같은 조회 대상·사용 상태 신호의 진행 중 작업과 30초 이내 완료 결과를 최대 12대상까지 공유한다. 수동 새로고침은 캐시를 우회하며 행 선택은 별도의 최신 상세 검사를 수행한다. 연속 사용 상태 변경은 현재 검사 완료 후 한 번으로 합치고 대기 중에는 기존 제거 적격성을 보류한다([ADR-0381](../adr/0381-worktree-check-cache-and-observation-status.md)). 사용 관측 경고는 접힌 요약과 최대 120px의 세부 목록으로 표시하며 전역 관측 공백이 현재 저장소 사용의 증거는 아님을 설명한다. `usage_unknown`은 `사용 상태 미확인 · 제거 보류`로 표시하며 실제 검사 예외의 `검사 실패: 원인`과 구분한다. 터미널 이동 대상에 숨긴 작업 공간·터미널·독, 뒤쪽 레이어와 저장·연결 대기 상태를 표시한다. `표시·정리 기준`에서 보호·캐시·재검사 기준을 확인한다. 이 동작들은 다른 터미널 CWD를 바꾸지 않는다. `files`는 최대 200개 미리보기이며 더 있으면 `filesTruncated=true`다. `kind`는 `tracked | untracked | ignored`이고 파일 경로는 해당 worktree 기준이다.

새 터미널은 독립 스택 레이어로 생성한다. WSL UNC 대상은 같은 배포판임을 확인할 수 있는 프로필을 먼저 선택하고 실제 시작 CWD는 guest POSIX 경로로 전달한다. UI에 배포판 근거가 없는 `wsl.exe` 기본 프로필은 임의 선택하지 않으며 명시적인 배포판 프로필을 안내한다.

삭제 확인 후 backend가 정확한 목록 소속·HEAD·파일 상태·사용 정보를 재검사한다. `blockers`는 `main`, `bare`, `locked`, `prunable`, `detached`, `submodules`, `index_flags`(assume-unchanged/skip-worktree), `tracked_changes`, `untracked_files`, `ignored_files`, `current_directory`, `in_use`, `usage_unknown`을 사용한다. 일반 `git worktree remove`만 사용하므로 브랜치는 남으며 force/prune API는 없다. 후보 판정은 파일·사용 상태를 기준으로 하므로 병합 여부와 로컬 커밋 보존 판단은 별도로 확인한다. ahead/behind는 로컬 upstream 기준이며 원격 fetch는 수행하지 않는다.

Automation은 같은 서비스를 사용하고 기존 IP allowlist를 따른다. `GET /api/v1/worktrees?workingDir=...&sourceTerminalId=...`(`sourceTerminalId` 선택), `POST /api/v1/worktrees/inspect`(`{workingDir,path}`), `POST /api/v1/worktrees/remove`(`{workingDir,path,expectedHead}`)는 `{success:true,data}`를 반환하고 서비스의 조회·검사·제거 거부는 HTTP 409다. 입력은 알려진 필드만 허용한다. `POST /api/v1/ui/worktrees`는 `{paneId,action:"select"|"filter"|"refresh"|"status"|"disclosure",path?,filter?:"all"|"candidates",section?:"warnings"|"criteria",open?:boolean}`로 마운트된 뷰를 조작한다. `select`의 `path`는 현재 필터로 표시된 행의 정확한 경로여야 하며, 응답은 UI 조작 접수를 나타내고 비동기 검사 완료를 기다리지 않는다. `status`는 현재 busy·진행 문구·행 경로/요약·최초 alert 오류(`error`)·경고 요약·목록 높이·캐시 loads/hits/shared/targets를 읽는다. `disclosure`는 지정한 설명·경고 영역을 `open` 값으로 펼치거나 접는다. UI 제어 경로에는 제거 액션이 없다. Git 목록·검사·제거 MCP는 추가하지 않으며 에이전트는 자신의 Git 셸 도구를 사용한다. laymux 고유 사용 관측만 아래 읽기 전용 MCP로 제공한다.

#### Remote 워크트리 도구와 사용 관측 MCP

Remote의 `Worktrees`는 현재 active terminal의 CWD로 목록을 조회한다. 서버가 terminal registry의 raw CWD와 실행 환경을 결합하며 클라이언트의 임의 `workingDir`는 받지 않는다. 세 경로 모두 기존 Remote 인증과 활성 lease를 요구하고, Git I/O는 blocking worker에서 공통 서비스를 재사용한다([ADR-0344](../adr/0344-remote-worktrees-and-usage-mcp.md)).

모바일 목록은 폴더 이름을 우선 표시하고 상세 선택 시 목록을 숨겨 상세를 즉시 보여 준다. 상세 제목·닫기는 내용 스크롤 중에도 남으며 닫기는 목록 위치로 복귀한다. 같은 대상의 갱신은 선택을 유지하며 이전 검사·제거 확인을 폐기하고 후보 수를 검사 중으로 표시한다. Worktrees에서 연 파일 뷰어는 사용자 닫기/Back/Escape 때 같은 lease·terminal·CWD의 상세로 복귀한다. 다른 도구 열기·연결 상실·대상 변경은 메모리의 복귀 맥락을 폐기한다([ADR-0345](../adr/0345-worktree-dock-review-context.md)).

drawer를 그리지 않는 navigation metadata 갱신도 Worktrees의 CWD 맥락을 동기화한다. Worktrees 또는 그 파일 뷰어 복귀 맥락이 열려 있으면 pane 링크를 꺼도 기존 navigation metadata 폴링을 유지하고, 닫으면 기존 폴링 필요 조건으로 돌아간다. CWD 변화 뒤 이전 제거 확인을 화면에 남기지 않으며 새로운 Git 주기 폴링은 만들지 않는다.

| Remote route (POST) | 본문 | 응답 |
| --- | --- | --- |
| `/remote/v1/terminals/{id}/worktrees` | `{leaseId}` | `{success:true,cwd,data:<WorktreeViewSnapshot>}` |
| `/remote/v1/terminals/{id}/worktrees/inspect` | `{leaseId,cwd,path}` | `{success:true,data:<WorktreeViewInspection>}` |
| `/remote/v1/terminals/{id}/worktrees/remove` | `{leaseId,cwd,path,expectedHead}` | `{success:true}` |

`cwd`는 목록 응답의 raw CWD이며 검사·제거를 시작할 때 현재 terminal CWD와 다르면 HTTP 409로 거부한다. 알려지지 않은 입력 필드는 거부한다. 제거는 Remote lease mutation permit을 공통 제거가 끝날 때까지 유지하여 제어권 회수·소유권 인계가 완료를 기다리도록 한다. Desktop과 동일하게 변경/ignored·사용/복원 참조·불완전한 사용 관측·HEAD 변경 등을 보호하며 브랜치는 남는다. Android E2E는 세 POST 경로만 명시적으로 허용하고 같은 handler를 사용한다.

리모트 controller는 목록·전체/정리 후보·최신 상세·파일 내용·사용 터미널 이동·복사·2단계 확인 제거·수동 새로고침을 제공한다. lease 또는 terminal이 바뀌면 이전 비동기 응답과 확인을 무효화한다. 기존 도구 배타 열기/닫기·Back/Escape·상하 컨트롤바 배치·스와이프 순환·헤더 표시 설정을 따른다. 별도 저장소 핀은 없다.

MCP `get_worktree_usage({path})`는 명시적인 native 절대 경로 또는 배포판이 포함된 WSL UNC를 받아 `{path,scope:"current_build",complete,usage,warnings}`를 반환한다. `worktree_usage`의 같은 관측과 디렉터리 경계 비교를 사용하며 파일·HEAD·병합 여부·`canRemove`는 반환하지 않는다. `usage=[]`여도 `complete=false`이면 미사용으로 판단할 수 없다. 앱 밖 프로세스는 관측 범위가 아니며 별도의 Git 작업 전 에이전트가 함께 검토한다. release/dev 모두 노출하고 read-only/non-destructive annotation을 지정한다.

### GitHub 이슈/PR 목록 (GitHubView)

`GitHubView` 는 pane 이 sync group 에서 **받은 CWD** 로 대상 리포를 정한다. CWD → `owner/repo` 변환은 `git_watcher::resolve_github_base_from_working_dir` 단일 구현을 쓰며, GitHub `origin` 이 없으면 오류가 아니라 `notAGithubRepo` 표시 상태다. 이 뷰는 CWD 를 받기만 하므로 컨트롤 바에 receive 토글만 노출된다 — send/1회 전파 노출 여부는 `lib/view-cwd-capability.ts` 의 `supportsCwdSend`/`supportsCwdReceive` 가 결정한다.

Tauri command 는 두 개다([ADR-0106](../adr/0106-github-list-view-repo-registry.md)).

| Command | 인자 | 반환 |
|---|---|---|
| `get_github_repo_snapshot` | `workingDir`, `force` | `{ status, repo, repoUrl, issues[], pulls[], fetchedAtMs }` |
| `run_github_item_action` | `workingDir`, `action`, `number` | `Ok(())` 또는 `gh` 오류 메시지 |

- **스냅샷 소유자는 `owner/repo` 키 레지스트리다.** 갱신 주기는 10초이며, 그 창 안의 요청은 리포별 `fetch` 토큰으로 합쳐져 `gh` 를 한 번만 실행한다. 같은 리포를 보는 pane 이 몇 개든 비용은 동일하다. 이 레지스트리는 `AppState` 를 건드리지 않아 `state.rs` 락 순서에 참여하지 않는다.
- **만료는 캐시 미스가 아니다 — stale-while-revalidate.** 갱신 주기를 넘긴 읽기는 기억된 스냅샷을 그대로(만료 표시 없이, 저장 당시 `fetchedAtMs` 로) 즉시 반환하고 `gh` 재조회는 응답 뒤 백그라운드에서 돈다. 기억된 스냅샷이 없을 때만 인라인으로 기다린다. `force`(사용자 새로고침)는 stale 을 받지 않고 인라인 조회한다. 오랜만에 워크스페이스에 들어온 pane 이 빈 목록을 보지 않게 하는 정책이다([ADR-0110](../adr/0110-github-snapshot-stale-while-revalidate.md)).
- **토큰은 `try_lock` 으로만 잡는다 — 대기열이 없다.** 진행 중인 조회가 있으면 일반 호출자는 기다리지 않고 캐시된 스냅샷을, 캐시가 없으면 `pending` 상태를 즉시 받는다. `force` 호출자는 오래된 캐시를 받지 않고 `pending`을 받는다. `pending` 은 "아직 답이 없다"는 뜻이고 빈 목록이 아니다 — 프론트는 이를 표시하지 않고 1초 뒤 재조회한다(`GITHUB_PENDING_RETRY_MS`). 데스크톱 훅의 강제 갱신이 `pending`이면 재시도와 그 사이의 폴링도 실제 결과를 받을 때까지 `force`를 유지하며, 진행 중인 강제 조회를 폴링으로 덮어쓰지 않는다.
- **`gh` 는 마감을 넘기면 죽는다.** 목록 15초, 변경 조작 60초(`process::output_with_timeout`). 초과하면 `failed{message}` 로 내려온다.
- **행의 복사 버튼은 두 개다.** 링크 복사(`⧉`)는 모든 행에 상시 노출하고, 브랜치 복사(`⎇`)는 `headRefName` 이 있는 행 — 즉 PR — 에만 그 왼쪽에 붙는다. 이슈는 브랜치가 없어 필드가 빈 문자열이고 버튼도 그리지 않는다. 눌린 버튼만 1.2초 동안 `✓` 로 바뀐다(행 번호 + 버튼 종류로 구분).
- **조회는 항상 `gh {issue|pr} list --repo owner/repo --state open --limit 50 --json …`** 이며, PR 목록만 `isDraft`·`headRefName` 을 추가로 요청한다(둘 다 PR 전용 필드라 이슈 목록에 넣으면 `gh` 가 호출 전체를 거부한다). CWD 상속으로 실행하지 않으므로 레지스트리 키와 질의 대상이 어긋날 수 없고, `issueReporter.shell` 프리픽스(예: WSL)에서도 그대로 동작한다.
- **`action` 은 `issue.close`, `issue.closeNotPlanned`, `pr.merge`, `pr.squash`, `pr.rebase`, `pr.close` 만 허용**하며, 파싱 실패는 프로세스 기동 전에 거부된다. 머지 방식은 액션이 정하며 각각 `--merge`/`--squash`/`--rebase` 로 고정 전달한다(`gh pr merge` 는 방식 없이는 대화형이다).
- **성공한 조작은 해당 리포 캐시를 무효화하고 프론트가 즉시 강제 재조회**한다. 무효화 전에 시작한 조회 결과는 반환·캐시 저장하지 않고 `pending`으로 버려, 머지·닫기 전 목록이 캐시를 다시 채우지 못하게 한다. 프론트는 `⋯` 메뉴에서 조작을 장전한 뒤 별도 Confirm 클릭에서만 command 를 호출한다.
- `gh` 미설치·미인증은 각각 `ghMissing`/`unauthorized` 상태로 내려오며, 그 외 실패는 `failed{message}` 로 `gh` stderr 를 그대로 전달한다.

뷰의 기본값은 `settings.github` 이 소유한다 — `defaultTab`(`"issues"`|`"pulls"`, 기본 `issues`, 아직 탭을 고르지 않은 pane 에만 적용. 고른 뒤에는 `viewOverrides.githubTab` 이 이긴다 — [ADR-0115](../adr/0115-github-view-tab-per-pane-state.md)), `refreshSeconds`(기본 10, Settings UI 하한 10), `hideDraftPulls`(기본 false). 편집 UI 는 Settings → **Views → GitHub** 다. `refreshSeconds` 는 프론트가 폴링 간격으로만 쓰며 백엔드 갱신 창(10초 상수)은 바꾸지 않으므로, 10초 미만 값은 캐시를 다시 읽는 데 그친다. 손으로 0·음수를 넣은 settings.json 도 폴링이 타이트 루프가 되지 않도록 뷰에서 1초로 바닥을 잡는다.

행 표시도 같은 섹션이 소유한다(전역 전용 — pane 별 오버라이드 없음, [ADR-0111](../adr/0111-github-view-display-settings.md)).

| 키 | 기본 | 범위·의미 |
|---|---|---|
| `fontFamily` | `""` | 빈 문자열이면 앱 UI 글꼴(`var(--ui-font)`). 목록은 설치된 mono 글꼴 |
| `fontSize` | `11` | 번호·제목 크기(px), 8~24. 작성자·경과시각·라벨은 `fontSize - 2`(하한 7px)로 파생 |
| `numberColor` | `"yellow"` | `yellow`\|`accent`\|`green`\|`red`\|`primary`\|`secondary`\|`muted`. **이름만** 받는다 — 원시 색을 넣으면 기본값으로 되돌린다 |
| `showAuthor` | `true` | 작성자 열 |
| `showUpdated` | `true` | 경과시각 열 |
| `showDraftBadge` | `true` | DRAFT 배지. `hideDraftPulls` 는 행 자체를 없애므로 축이 다르다 |
| `labelMaxCount` | `2` | 행당 라벨 수, 0~5. **0 이 라벨 열의 off 스위치**다(별도 토글 없음) |
| `labelMaxWidth` | `80` | 라벨 한 개 최대 폭(px), 24~240 |

읽기 경로는 `lib/github-display.ts` 단일 clamp 를 지난다. 스키마는 값을 거부하지 않고 조용히 clamp 하며(`refreshSeconds` 하한 처리와 같은 방식), 뷰는 settings.json 의 원시 값을 style 로 직접 흘리지 않는다.

Remote도 같은 프로세스 전역 snapshot registry와 action allowlist를 사용한다([ADR-0257](../adr/0257-remote-github-view.md)). `GET /remote/v1/terminals/{id}/github?force=<bool>`는 terminal의 현재 CWD와 `{ status, repo, repoUrl, issues[], pulls[], fetchedAtMs }`를 반환하고, `POST /remote/v1/terminals/{id}/github/actions`는 `{ leaseId, cwd, action, number }`를 받는다. 변경 시 `cwd`는 사용자가 확인한 snapshot의 값이어야 하며 live terminal CWD와 다르면 `409`로 거부해 다른 repository의 같은 번호에 작업하는 것을 막는다. 읽기는 Remote bearer/IP/Origin gate를, 변경은 그 gate와 active controller lease를 모두 요구한다. handler는 terminal lock에서 CWD만 복사한 뒤 lock을 놓고 공용 command를 호출하므로 `.git` 탐색과 `gh` 실행 중 terminal registry를 잠그지 않는다. Android E2E 내부 HTTP allowlist도 이 두 exact terminal route만 허용한다.

Remote header는 File Explorer 옆에 GitHub 버튼을 두고 연결된 active terminal의 CWD로 overlay를 연다. Issues/PRs, 수동 새로고침, 링크·브랜치 복사와 데스크톱과 같은 두 단계 확인 action을 제공한다. 우측 가장자리 스와이프 대상은 기기 로컬 `localStorage["laymux.remote.rightSwipeView"]`(`"files" | "github" | "worktrees" | "memo" | "quickTerminal"`, 기본 `"files"`)가 정하고 Remote Settings → Panels와 Remote settings MCP가 함께 편집한다. 터미널의 좌측 가장자리 제스처는 계속 workspace menu를 연다. 열린 도구 안에서는 왼쪽이 표시·사용 가능한 Issues → PRs → Files → Worktrees → Memo → 퀵 터미널 순환이며, 오른쪽은 `toolSwipeRightAction`의 기본 닫기 또는 역순 순환이다([ADR-0261](../adr/0261-remote-visible-tool-swipe-cycle.md)).

Remote의 툴바(앱 최상단 헤더, workspace drawer 헤더, 파일 뷰어·GitHub·Worktrees·메모 헤더)는 `--toolbar-height` 40px(아래 테두리 포함), `--toolbar-control-size` 32px, `--toolbar-icon-size` 16px, `--toolbar-padding-x` 6px, `--toolbar-gap` 4px를 공유한다. 페이지의 모든 `<header>`와 `.drawer-header`가 한 규칙으로 행 기하와 툴바 버튼 아이콘 크기를 소유하고, 아이콘 버튼은 정사각형, 텍스트 버튼은 같은 높이에 폭만 내용에 맞춘다. 앱 헤더는 viewport 240px 이하에서, drawer 헤더는 `.navigation-panel` container 폭 240px 미만에서 제목을 숨기고 control을 24px로 압축해 모든 action을 한 행에 둔다. 사용자 배율을 가진 입력 행과 플로팅 컨트롤은 이 토큰을 따르지 않는다([ADR-0313](../adr/0313-remote-toolbar-shared-size-tokens.md)).

### Direct Remote Mode 설정

브라우저 원격 접속은 명시적 opt-in 설정이다. 기본값은 꺼짐이며, remote API는 Automation API/MCP의 IP allowlist와 별도 인증/Origin/IP 정책을 사용한다([ADR-0013](../adr/0013-direct-remote-mode.md)).

활성화에는 두 경로가 있다([ADR-0016](../adr/0016-remote-access-runtime-vs-startup-enable.md)).

- **이번 실행 동안 허용**: Remote Access 모달에서 켜는 런타임 상태다. `AppState` 에만 저장되며 앱 종료 시 사라지고 `settings.json` 에 기록하지 않는다.
- **시작 시 자동 허용**: `settings.remote.enabled` 를 `true` 로 저장하는 영속 설정이다. 다음 실행부터 remote entry 가 처음부터 열린다.

remote 의 실효 활성화 상태는 `settings.remote.enabled || runtimeRemoteAccess.enabled` 로 계산한다. 토큰은 `settings.remote.authToken` 을 우선 사용하고, 이 값이 비어 있을 때만 런타임 허용 토큰을 사용한다. IP allowlist, Origin 정책, heartbeat timeout 은 `settings.remote` 계약을 따른다.

Remote Access 모달은 런타임 성격의 조작만 담당한다: 이번 실행 동안 허용, URL/token 복사, 데스크톱 앱 내부 모바일 모드 열기, remote controller reclaim. PC Settings에는 `Remote Connection` 섹션 하나만 두고 시작 시 자동 허용, 인증·IP allowlist, 자동 모바일 폭, host·Cloud 연결 정책과 호스트 데이터 공개 정책(`serveTerminalFont`, `widgets`)을 편집한다. 별도 `Remote Display` 섹션은 없다. terminal/composer/menu 글자 크기, Composer 상태별 불투명도, checkpoint 예산, 네 가지 스크롤 민감도, workspace 메뉴 고정·너비·고정 컷오프는 각 Remote 기기 UI가 `localStorage["laymux.remote.displaySettings"]`에 저장한다([ADR-0209](../adr/0209-remote-display-preferences-are-device-local.md), [ADR-0233](../adr/0233-remote-workspace-menu-pinning.md)). 메뉴 고정은 drawer 설정과 메뉴 도구 줄 맨 왼쪽의 핀 버튼이 같은 `navigationPinned` 값을 편집한다. 데스크톱 앱 내부의 모바일 모드는 기존 `/remote/` Direct Remote UI를 `localApp=1&autoConnect=1` iframe으로 여는 로컬 전용 표시 모드이며, 이 iframe도 자기 WebView storage를 사용하는 하나의 Remote 기기다. 해당 iframe은 remote lease를 잡을 수 있으므로 PC WebView의 remote-control overlay는 로컬 모바일 모드가 활성인 동안 숨긴다. 오버레이의 종료 경로는 호스트가 소유한다([ADR-0215](../adr/0215-remote-page-frames-only-the-desktop-app.md)): iframe이 `localApp=1`로 부팅하면 `laymux:mobile-mode-ready`를 부모에게 보내고, 그 인사가 오지 않으면 호스트가 직접 "PC 모드로 돌아가기" 카드를 그린다. ESC는 인사가 오기 전까지 오버레이를 닫는다 — 인사한 뒤의 ESC는 살아 있는 모바일 뷰가 갖는다. 오버레이는 iframe origin에서 온 `laymux:mobile-mode-ready`·`laymux:desktop-mode`만 받고, 비교할 origin이 없으면 fail-closed로 무시한다. 인사·타임아웃 판정은 URL이 아니라 store의 진입 회차(`session`)로 키잉한다 — 같은 port·token은 매번 같은 URL을 만들고 오버레이는 언마운트되지 않으므로, URL로 키잉하면 재진입이 이전 회차의 판정을 물려받는다.

desktop WebView의 controller owner snapshot은 `lib/remote-control-status.ts` 전역 coordinator가 소유한다([ADR-0128](../adr/0128-app-global-remote-control-status-coordinator.md)). listener 설치 뒤 initial `get_remote_control_status`를 한 번 호출하고, Remote active 동안에만 이전 조회 완료 후 3초 fallback poll 하나를 예약한다. `TerminalView` 수와 무관하게 listener·조회는 window당 하나이며, 각 surface는 `useSyncExternalStore` snapshot만 구독한다. listener 또는 initial snapshot이 준비되지 않은 `null` 상태는 Local human input·resize를 fail-closed한다. event revision은 늦은 snapshot이 최신 owner event를 덮지 못하게 하고, Remote→Local `releaseRevision`은 React batch 안의 짧은 owner 전환도 terminal 복귀 reflow에 전달한다.

Remote Access 모달의 복사 URL 호스트는 `get_remote_host_candidates` Tauri IPC command가 반환하는 감지 후보와 `settings.remote.customHosts` 를 프론트엔드가 병합해 만든다([ADR-0021](../adr/0021-remote-host-candidate-discovery.md)). 감지 후보는 항상 loopback `127.0.0.1` 을 포함하고, 사용 가능하면 Tailscale IPv4/IPv6 주소와 LAN interface 주소를 추가한다. `settings.remote.preferredHost` 가 후보 목록에 있으면 URL host select 의 초기값으로 쓰고, 빈 문자열이면 첫 후보를 자동 선택한다. IPv6 host 는 복사 URL에서 `http://[addr]:port/...` 형태로 bracket 처리한다. 이 후보 목록은 URL 작성 편의용일 뿐이며 실제 접속 허용 여부는 계속 `settings.remote.allowedIps`, bearer token, Origin 정책이 결정한다.

Android 앱의 Tailscale Direct E2E는 browser Direct 인증과 분리한다([ADR-0160](../adr/0160-android-e2e-tailscale-direct-transport.md)). Cloud Android dashboard는 PC 선택 bridge에 현재 presence의 선택적 `tailscaleUrl`을 함께 넘기며, 앱은 `http` + Tailscale literal IP + 고정 release/dev port + exact `/remote/`만 routing hint로 받는다. 빈 hint는 Cloud-only를 뜻하지만 비어 있지 않은 invalid hint는 선택을 거부한다. Desktop `remote_guard`는 Tailscale source IP·Origin 부재·exact E2E route에 한해 bearer 없이 진입시킨 뒤 기존 pairing/session/AEAD 검증에 권한 판정을 맡긴다. 유효한 bearer가 있는 기존 browser·Python connector 요청은 이 우회로 분류하지 않고 common enabled/IP/Origin/token gate를 그대로 탄다. 일반 Remote 문서·vendor asset·`/remote/v1/*`는 계속 allowed IP·Origin·bearer를 모두 요구한다.

Android transport route mapping은 다음과 같다.

| 작업 | Cloud relay | Tailscale Direct |
|---|---|---|
| challenge | `POST /api/android/e2e/session/challenge` | `POST /remote/v1/e2e/session/challenge` |
| establish | `POST /api/android/e2e/session/establish` | `POST /remote/v1/e2e/session/establish` |
| control/resource RPC (binary 요청, [ADR-0351](../adr/0351-android-e2e-binary-rpc-streamed-through-relay.md)) | `POST /api/android/e2e/rpc/binary` | `POST /remote/v1/e2e/rpc` |
| encrypted output | `WSS /api/android/e2e/output` | `WS /remote/v1/e2e/output` |

Direct 네트워크 연결 실패에만 새 Cloud session으로 fallback한다. 최초 시도 중 generation/lifecycle이 바뀌면 Cloud 요청을 시작하지 않는다. 열린 Direct session의 RPC/output network failure는 그 session과 stream을 닫고 vault 보호 정책을 다시 적용한 새 Cloud handshake·page·snapshot으로 전환한다. RPC body 쓰기 실패 한 번은 같은 Direct로 바로 재시도하며 fallback 신호가 아니다. 같은 요청의 두 번째 쓰기 실패는 network failure가 아니라 세션 재수립으로 처리하고, 재수립의 Direct 우선 probe가 transport를 다시 고른다([ADR-0352](../adr/0352-android-e2e-early-rejection-drains-body.md)). HTTP 거절, 잘못된 response/proof, instance mismatch, AEAD·sequence 실패는 fail closed한다. `cloudAccessMode`는 Cloud tunnel만 제한하며 이 Direct E2E route에는 적용하지 않는다.

```jsonc
{
  "remote": {
    "enabled": false,                  // 시작 시 자동 허용 여부. 기본값: 비활성화
    "bindAddress": "0.0.0.0",          // 현재 구현은 Automation 서버 listener를 공유
    "allowedOrigins": [],              // 비어 있으면 Origin 필터 없음, 값이 있으면 Origin 일치 검사
    "allowedIps": ["127.0.0.1/32", "::1/128"],
    "tailscaleOnly": false,             // true면 Direct Remote source IP를 Tailscale 대역으로 추가 제한
    "authToken": "",                   // enabled=true일 때 필수
    "heartbeatTimeoutSeconds": 45,      // 기본 45초, 최소 30초로 clamp
    "autoMobileModeMinWidth": 720,      // 앱 창 폭이 이 값 이하이거나, 휴대폰(세로 화면+짧은 변이 이 값 이하)에서 RDP 접속 시 Remote Access 모달 자동 표시. 0 = 비활성
    "preferredHost": "",               // 복사 URL 기본 호스트. 빈 값 = 자동
    "customHosts": [],                  // 감지 후보 외에 URL host select 에 표시할 수동 호스트
    "cloudEnabled": false,              // 클라우드 연결 영속 설정. pairing 전 기본값 false
    "relayBaseUrl": "https://app.laymux.com",  // 기본값: release=https://app.laymux.com, dev(debug)=http://127.0.0.1:8000. 설정에서 변경 가능
    "cloudInstanceId": null,            // relay가 발급한 instance id. 미연결이면 null
    "cloudTunnelUrl": null,             // pairing complete 응답의 WSS tunnel URL. PR3 터널에서 사용
    "cloudServerBaseUrl": null,         // pairing complete 응답의 canonical server base URL
    "cloudAutoReconnect": true,         // 원격 제어가 켜져 있고 토큰이 있으면 시작 시 WSS tunnel 자동 재연결
    "cloudAccessMode": "browserAndE2e", // browserAndE2e(기본) | androidE2eOnly. Cloud WSS data plane만 제어
    "serveTerminalFont": false,         // 데스크톱 터미널 폰트 파일을 원격 브라우저로 전송(ADR-0077). 폰트 바이너리 재배포이므로 기본 off
    "widgets": true,                    // 데스크톱에 배치한 위젯을 원격 스트립에 미러(ADR-0124). 배치 SoT 는 settings.widgets 이며 이 값은 원격 표면 표시 여부만 정한다. 전역 게이트이고, 기기별 on/off 는 브라우저 localStorage 가 따로 갖는다(§13.5, ADR-0132)
    "attachmentMaxMib": 16,             // Remote 첨부 최대 크기(MiB, 1~16, 기본 16). Cloud relay 경로는 relay 상한이 더 작으면 그 값으로 제한(ADR-0227, ADR-0353)
    "attachmentAllowAllExtensions": false, // 모든 파일 형식을 내용 검사 없이 opaque binary 로 받음
    "attachmentExtraExtensions": []     // 기본 종류 외에 그대로 저장할 확장자(소문자, 점 없이)
  }
}
```

Remote 기기 로컬 표시 설정의 저장 형태는 다음과 같다. 이 객체는 `settings.json`, Settings IPC/MCP, Cloud tunnel로 동기화하지 않는다. 누락·타입 오류·범위 밖 값은 Remote client가 필드별 기본값 또는 경계값으로 정규화하며 별도 마이그레이션은 하지 않는다.

```jsonc
// localStorage["laymux.remote.displaySettings"]
{
  "terminalFontSize": 14,          // 6~72px
  "composerFontSize": 16,          // 6~72px
  "menuFontSize": 13,              // 6~72px
  "mainButtonScale": 100,         // Main 행 버튼 크기, 80~160%, 10 단위
  "keysButtonScale": 100,         // Keys 행 버튼 크기, 80~160%, 10 단위
  "composerIdleOpacity": 55,       // 20~100, 5 단위
  "composerFocusedOpacity": 80,    // Idle ≤ Focused ≤ Active
  "composerActiveOpacity": 100,
  "snapshotMaxKib": 4,             // 최초 checkpoint 요청 예산, 1~1024 KiB
  "scrollSensitivity": 1,          // 0.1~20
  "fastScrollSensitivity": 5,
  "touchScrollSensitivity": 1,
  "twoFingerScrollSensitivity": 5
}
```

클라우드 연결은 Direct Remote Mode와 additive 관계다([ADR-0022](../adr/0022-cloud-connection-foundation.md), [ADR-0023](../adr/0023-cloud-pairing-loopback-oauth.md), [ADR-0024](../adr/0024-cloud-native-wss-tunnel.md)). Tauri IPC 계약은 `get_cloud_status() -> { connected, instanceId, lastError }`, `cloud_connect_start() -> CloudStatus`, `cloud_disconnect() -> CloudStatus` 다. `cloud_connect_start` 는 `relayBaseUrl` 의 `/pair/desktop` 으로 시스템 브라우저를 열고, `http://127.0.0.1:<ephemeral>/pair/callback` loopback callback 에서 code/state 를 수신한 뒤 `/api/desktop/pair/complete` 로 device token을 교환한다. redirect URI는 `http`, host `127.0.0.1`, path `/pair/callback`, fragment/userinfo 없음으로 고정한다. pairing 성공 후 device token은 `settings.json` 에 저장하지 않고 OS keyring service `laymux`(`debug_assertions` 빌드는 `laymux-dev`), account `device-token` 에 저장한다. `settings.remote` 에는 `cloudEnabled=true`, `cloudInstanceId`, `cloudTunnelUrl`, `cloudServerBaseUrl`, `relayBaseUrl` 만 저장한다.

Pairing 성공 후와 앱 시작 시(원격 제어가 실효적으로 켜져 있고 `cloudAutoReconnect=true`이며 keyring token이 존재할 때) desktop은 `cloudTunnelUrl` 로 native Rust WSS outbound tunnel을 연다. WSS 접속에는 `Authorization: Bearer <device-token>` 를 사용한다. 터널 연결 수명주기는 원격 제어 게이트(`settings.remote.enabled || runtimeRemoteAccess.enabled`)에 종속된다([ADR-0030](../adr/0030-cloud-tunnel-follows-remote-control-gate.md)): 게이트가 꺼져 있으면 터널을 열지 않아 relay에 online으로 보고하지 않고 인스턴스가 대시보드에 노출되지 않는다. `set_remote_runtime_access` 로 게이트가 꺼지면 살아 있는 터널을 즉시 종료하고(`connected=false`, instance id는 유지) 다시 켜지면 재접속한다. `cloud_connect_start` 도 게이트가 꺼져 있으면 브라우저를 열거나 relay에 접속하기 전에 거절하고 `lastError` 를 남긴다 — 원격 제어가 꺼진 상태에서는 클라우드에 어떤 액션도 하지 않는다. relay가 첫 `ready` frame 또는 이후 `heartbeat.ack` frame으로 `{ instanceId }` 를 보내면 `AppState.cloud.connected=true` 와 instance id를 갱신하고, socket이 끊기면 `connected=false` 로 전환한 뒤 지수 backoff로 재접속한다. 단, relay가 4001 또는 401 계열 인증 실패 close를 보내거나 WSS handshake가 401로 실패하면 자동 재접속을 중단하고 재-pair가 필요한 `lastError` 를 남긴다. `cloud_disconnect` 는 tunnel worker를 중지하고 device token과 Android pairing record를 keyring에서 삭제하며, cloud 저장 필드 정리와 `AppState.cloud` 리셋을 best-effort 로 수행한다.

Cloud WSS data plane의 PC별 정책 정본은 `settings.remote.cloudAccessMode`다([ADR-0150](../adr/0150-desktop-owned-cloud-remote-access-policy.md)). 기본 `browserAndE2e`는 기존 Cloud browser HTTP/WebSocket과 Android E2E를 함께 허용한다. `androidE2eOnly`는 빈 query의 exact `POST /remote/v1/e2e/{pair/ack,session/challenge,session/establish,rpc}`와 exact encrypted output WebSocket `/remote/v1/e2e/output?instanceId=...&sessionId=...&streamNonce=...`만 허용한다. output query는 세 canonical field만, headers는 빈 목록만 허용한다. 일반 Remote 문서·자산·API와 다른 WebSocket은 desktop tunnel 입구에서 non-retryable `cloud_remote_policy_denied`로 거부한다. stream open 뒤 mode가 바뀌는 경계도 HTTP dispatch 직전에 다시 검사한다. mode 저장 시 실행 중인 tunnel만 즉시 중단·재연결해 기존 stream과 heartbeat를 닫고 새 첫 heartbeat에 정책을 싣는다. 연결 자원 guard는 상위 worker가 취소돼도 pending request body를 폐기하고 responding HTTP·WebSocket·writer·presence task를 모두 abort하며, 정책 재시작은 이 worker의 종료 완료 뒤에만 새 연결을 연다. tunnel이 없으면 설정 저장만으로 Cloud presence를 만들지 않는다. 이 설정은 Local/Tailscale Direct Remote, Cloud 로그인·등록·presence와 Android public E2E relay route를 끄지 않는다.

Tunnel M5 frame은 text JSON `{ stream_id, type, payload }` 를 사용한다. `stream.open{kind:"http.request"}` 는 후속 `stream.data` base64 body를 모아 `remote_server::build_router(ServerState).with_state(ServerState)` 로 내부 `oneshot` dispatch 한다. 이 내부 request에는 `ConnectInfo(127.0.0.1:0)`와 크레이트 내부 전용 `TunnelAuthorized` request extension을 삽입한다. `TunnelAuthorized` 요청은 WSS device token으로 transport 인증을 마친 요청이므로 bearer token, IP allowlist, Origin 검사를 우회하지만, 사용자 제어권 토글인 enabled gate는 계속 요구한다. 나아가 터널 연결 성립 자체가 같은 게이트를 따르므로(위 문단, [ADR-0030](../adr/0030-cloud-tunnel-follows-remote-control-gate.md)), `settings.remote.enabled || runtimeRemoteAccess.enabled` 가 false인 동안에는 요청이 도달하기 전에 터널이 존재하지 않는다. `/remote`, `/remote/`, `/remote/vendor/*`처럼 `remote_guard` middleware 밖에 있는 page/vendor route도 같은 정책을 적용한다. 터널은 `set_remote_runtime_access` 를 호출하지 않으므로 cloud 연결만으로 로컬 TCP `/remote` listener가 열리거나 persistent `settings.remote.authToken` 이 재활성화되지 않는다. 외부 `Authorization` 및 hop-by-hop header는 전달하지 않는다. 응답은 `stream.open{kind:"http.response",status,headers}` + `stream.data` + `stream.close` 로 relay에 돌려준다. HTTP stream은 request `stream.close` 이후에도 response `stream.close` 또는 `stream.error` 가 끝날 때까지 active map에 `Responding` 상태로 남아 stream id, active stream slot, socket pending bytes를 예약한다. response task completion은 stream id와 response generation id가 현재 `Responding` entry와 모두 일치할 때만 stream을 정리하며, cancel 후 재open된 stream에 도착한 stale completion은 무시한다. `stream.open{kind:"websocket"}` 중 `/remote/v1/terminals/{id}/output` 은 Direct와 같은 renderer checkpoint attach를 사용한다. desktop WebView의 rendererless xterm이 생성한 screen checkpoint를 현재 generation·PTY geometry·output ring prefix와 검증한 뒤, checkpoint 이후 raw suffix와 bounded subscriber 등록을 한 session lock 구간에서 원자적으로 묶는다. desktop은 같은 `srv-*` stream id로 `stream.open{kind:"websocket.accept",outputProtocol:"laymux-terminal-output.v1",attachState}` 를 먼저 보내고, screen checkpoint와 raw suffix를 합친 snapshot을 정확히 한 개의 `stream.data{encoding:"base64",data,output:{version,phase,seqStart,seqEnd,byteLength}}`로 보낸다. 이후 delta도 같은 wire sequence offset을 적용한다. 빈 snapshot도 metadata와 빈 data frame을 보내며 새 bytes가 없을 때는 delta frame을 만들지 않는다. checkpoint race는 최대 3회 다시 캡처하고, 안정화되지 않거나 subscriber ring gap이 발생하면 retryable `terminal_output_gap` stream error로 종료한다. Active stream 수, per-stream queue/body, socket 전체 pending body 한계를 넘으면 `stream.error` 로 종료한다. Malformed frame은 연결을 끊지 않고 stream id가 식별되면 해당 stream에 `stream.error` 를 보내며, 식별할 수 없으면 경고 후 무시한다.

Tailscale 직접 접속을 허용하려면 `allowedIps`에 Tailnet 범위(예: IPv4 `100.64.0.0/10`, IPv6 `fd7a:115c:a1e0::/48`) 또는 구체적인 peer IP/CIDR를 추가하고 `authToken`을 설정한다. Tailscale은 transport 격리일 뿐 인증을 대체하지 않는다. `tailscaleOnly=true`이면 TCP Direct Remote 요청의 관측 source IP가 위 Tailscale IPv4/IPv6 대역에 포함되어야 하며 기존 `allowedIps`, token, Origin 조건도 계속 모두 적용된다. Settings UI에서 이 토글을 켜면 표준 Tailscale CIDR를 allowlist에 추가하지만 끌 때는 기존 allowlist를 보존한다. WSS device token으로 이미 transport 인증된 `TunnelAuthorized` cloud 요청은 이 Direct 전용 IP gate를 우회한다([ADR-0139](../adr/0139-cloud-tunnel-tailscale-route-advertisement-and-direct-gate.md)).

Cloud tunnel heartbeat payload는 필수 `cloudAccessMode`와 선택 `tailscaleUrl`을 보낸다. 예: `{ "cloudAccessMode": "androidE2eOnly", "tailscaleUrl": "http://<tailscale-ip>:<19280|19281>/remote/" }`([ADR-0139](../adr/0139-cloud-tunnel-tailscale-route-advertisement-and-direct-gate.md), [ADR-0150](../adr/0150-desktop-owned-cloud-remote-access-policy.md)). `tailscaleUrl`은 `get_remote_host_candidates`의 Tailscale IP에서만 만들고 token·allowlist 같은 비밀은 싣지 않는다. Tailscale CLI probe는 family별 2초로 제한하고 tunnel I/O와 독립된 task에서 heartbeat 주기마다 다시 계산하며, 값이 바뀌면 즉시 갱신 frame을 보낸다. relay는 두 값을 현재 tunnel connection에만 보관한다. mode가 오기 전과 명시적으로 알 수 없는 값은 browser를 fail-closed하고, 필드가 없는 구버전 desktop heartbeat만 `browserAndE2e`로 해석한다. strict Tailscale IP/port/path 검증을 통과한 URL은 인스턴스 카드의 별도 Tailscale 버튼으로 노출하며 `androidE2eOnly`에서도 유지한다. 이는 주소 가용성 광고이지 브라우저에서의 reachability 보장이 아니며 relay 자동 fallback을 만들지 않는다.

### Windows Terminal 호환 항목

| 항목 | 설명 |
|---|---|
| `colorSchemes` | 색상 스킴 정의 |
| `profiles` | 터미널 프로파일 (WSL, PowerShell 등) |
| `keybindings` | 키 바인딩 |
| `font.face` / `font.size` | 폰트 설정 (프로파일별 오버라이드, profileDefaults에서 상속) |
| `defaultProfile` | 기본 프로파일 |

우리가 구현한 기능과 교집합이 되는 항목만 호환. Windows Terminal의 settings.json을 복붙했을 때 해당 항목은 동일하게 동작한다.

### File Explorer 외부 뷰어 설정

`settings.fileExplorer.extensionViewers`의 각 항목은 `{ extensions: string[], command: string, profile: string }` 계약을 사용한다. `profile`은 `settings.profiles[].name`을 명시적으로 참조하며 파일 경로나 기본 profile로 추론하지 않는다. 이전 설정의 역직렬화 호환을 위해 Rust serde는 누락된 `profile`을 빈 문자열로 읽지만, Settings UI와 실행 경로는 빈 값 또는 삭제·변경된 profile 참조를 명시 오류로 표시한다. 내부 개발 단계 정책에 따라 자동 마이그레이션은 제공하지 않는다([ADR-0031](../adr/0031-extension-viewer-profile-path-conversion.md)).

```jsonc
{
  "fileExplorer": {
    "extensionViewers": [
      { "extensions": [".md", ".markdown"], "command": "vi", "profile": "WSL" },
      { "extensions": [".log"], "command": "notepad", "profile": "PowerShell" }
    ]
  }
}
```

### File Viewer 폰트·여백 설정

`settings.viewer`(`ViewerSettings`)는 **열린 파일 내용**(FileViewer 본문)의 `fontFamily`/`fontSize`/padding 기본값을 소유한다. `settings.fileExplorer`의 `fontFamily`/`fontSize`는 디렉터리 **목록**(트리) 전용이라 서로 다른 필드다 — 하나가 다른 하나에 안 붙어 있다. 둘 다 비어 있으면 `appearance.font`(앱 기본 폰트)를 상속한다.

```jsonc
{
  "viewer": {
    "fontFamily": "",   // 빈 문자열 = appearance.font.face 상속
    "fontSize": 13,
    "paddingTop": 8,
    "paddingRight": 8,
    "paddingBottom": 8,
    "paddingLeft": 8
  }
}
```

FileViewer 안에서 Ctrl+Wheel 또는 툴바 A−/A+ 버튼으로 조정하는 폰트 줌은 이 설정값 자체가 아니라 `viewOverrides[viewerInstanceId].fontSize`(ADR-0004의 View 인스턴스 오버라이드 레이어, [overview.md](overview.md) §4.2)에 얹힌다 — TerminalView·MemoView와 같은 `settings → override` 해석 체인이다. `viewerInstanceId`는 워크스페이스/dock pane id가 아니라 파일 경로에서 파생된 값(`global-file-viewer:` 접두사, `lib/file-viewer.ts`)이라 앱 재시작 시 `gcStale`의 살아있는 pane 집합에 걸리지 않는다 — 이 접두사를 가진 `viewOverrides` 항목은 pane 생존 여부와 무관하게 gc 대상에서 예외 처리한다(`stores/overrides-store.ts`). 이미지(SVG preview 모드 포함)의 확대율(`imageZoom`, 25~400%)도 같은 맵의 같은 키에 저장되지만 대응하는 설정값은 없다 — 사진마다 "기본 줌"이라는 개념이 없기 때문이다.

html/markdown preview는 별도 문서(iframe)라 부모 페이지의 CSS를 상속하지 않으므로, 이 폰트는 `buildPreviewDocument`가 매번 iframe 자신의 `<style>`에 구워 넣는다(`lib/file-preview.ts`). 같은 이유로 iframe 안에서 발생한 Ctrl+Wheel도 부모로 버블링되지 않아 `PreviewFrame`이 `contentDocument`에 직접 `wheel` 리스너를 붙여 부모의 폰트 줌 핸들러로 전달한다.

이미지 확대는 CSS `transform: scale()`이 아니라 실측 자연 크기(`naturalWidth`/`naturalHeight`) 기반 실제 `width`/`height`로 구현한다(`components/ui/preview/ZoomableImage.tsx`) — transform은 레이아웃 박스를 키우지 않고 그리기만 키워서, 가운데 정렬된 flex 컨테이너의 위·왼쪽 오버플로가 `overflow: auto`로 스크롤 불가능한 음수 영역이 된다. 100%를 넘겨 확대하면 스크롤 컨테이너 정렬도 가운데에서 좌상단(`flex-start`)으로 전환해(`lib/image-zoom.ts`) 오버플로가 항상 한쪽 방향으로만 생기게 한다.

### Workspace selector 설정

`settings.workspaceSelector`는 workspace 목록의 표시·동작 정책을 소유한다. 파괴적 버튼의 두 번 확인은 이 섹션이 아니라 root `confirmDestructiveActions`가 소유한다(아래 "파괴적 action 확인 설정").

```jsonc
{
  "workspaceSelector": {
    "display": {
      "minimap": true,
      "environment": true,
      "activity": true,
      "path": true,
      "result": true
    },
    "sortOrder": "manual",
    "pathEllipsis": "start",
    "lastInputMode": "perPane",
    "hiddenAutoCloseSeconds": 0
  }
}
```

### 파괴적 action 확인 설정

root `settings.confirmDestructiveActions`(boolean, 기본 `true`)는 desktop 클릭 컨트롤의 두 번 활성화 gate다. 적용 대상은 `WorkspaceSelectorView`의 숨기기·터미널 지우기·layout 삭제와 pane 컨트롤 바의 Restart view·Clear view·Delete pane(stack이면 Close layer)이다. pane 컨트롤 바의 Clear terminal(빗자루), 키바인딩, Automation·MCP·Remote action은 우회한다([ADR-0211](../adr/0211-workspace-selector-destructive-actions-require-two-activations.md), [ADR-0333](../adr/0333-destructive-confirmation-global-and-pane-control-bar.md)). Workspace 닫기는 PC·Remote 모두 한 번 누르면 5초 복원 유예를 시작한다([ADR-0354](../adr/0354-workspace-close-undo-grace-period.md)).

```jsonc
{
  "confirmDestructiveActions": true // 파괴적 버튼은 같은 컨트롤을 두 번 활성화해야 실행
}
```

누락되거나 boolean이 아니면 `true`로 정규화한다. `false`이면 버튼의 첫 활성화가 기존 domain action을 즉시 호출한다. 설정 UI의 Interface → Confirmation 토글은 draft/save 흐름을 거쳐 이 값을 영구 저장한다.

### Claude Code 설정

갱신 알림의 **설치된 훅 모두 갱신** 버튼은 현재 알림에 표시된 `updateRequired` 대상들을 한 번의 사용자 동작으로 갱신한다. 경고만 있는 대상·닫은 대상·미설치 훅·MCP는 포함하지 않는다. 전체 작업을 기존 프런트엔드 관리 큐에 넣어 Settings의 설치·제거와도 직렬화하며, 각 대상에 원본 provider·distro·configDir로 기존 `update` API를 호출한다. 한 대상의 실패가 나머지 갱신을 중단하지 않는다. 성공 status는 즉시 반영하고 마지막 캐시 검사 뒤에도 대상별 갱신 실패를 보존한다. 성공한 대상은 알림에서 빠지고 남은 대상은 같은 버튼으로 다시 시도한다. 별도 확인 대화상자는 추가하지 않는다([ADR-0289](../adr/0289-agent-hook-update-notification.md), [ADR-0330](../adr/0330-agent-integration-missing-notice.md)의 기존 갱신·큐 정책 적용).

훅 갱신 검사의 20초 예산은 WSL 배포판 열거부터 공유한다. 각 WSL helper 호출의 제한은 8초와 남은 검사 예산 중 작은 값이며, 읽기 전용 `status`의 I/O 시간 초과만 남은 예산 안에서 한 번 재시도한다. 예산이 소진되면 추가 호출을 시작하지 않고 미확인 오류를 유지한다. 설치·갱신·제거, 설정 오류와 native 조회는 자동 재시도하지 않는다. 기본 폴더 검사에서 실제 `configDir`를 확인했다면 같은 provider·환경의 관찰 폴더가 그 경로와 일치할 때 추가 검사하지 않는다. Windows native 경로는 대소문자와 구분자를 정규화하고 WSL 경로의 대소문자는 구분한다.

설치 훅 갱신 검사는 [ADR-0289](../adr/0289-agent-hook-update-notification.md)를 따른다. 관리 status는 기존 설치 완료 여부와 별도로 `helperCurrent: boolean|null`, `currentRegistered`, `ownedCommands`, `updateRequired`, `updateReasons: [helper_missing|helper_outdated|registrations]`, `updateWarning`을 반환한다. 파일 존재만으로 최신 helper라고 판단하지 않으며 동봉된 바이너리와 바이트를 비교한다. 구버전 훅도 정상 수신할 수 있으므로 갱신 필요만으로 상태 감지를 차단하지 않는다.

Windows x86-64 PE32+ 비교는 [ADR-0368](../adr/0368-hook-helper-pe-build-metadata-comparison.md)에 따라 동봉 파일에서 검증한 COFF/Debug Directory 시각과 RSDS PDB GUID·age 범위만 제외한다. 설치 파일에서 읽은 포인터로 제외 범위를 넓히지 않는다. 나머지 코드·데이터·구조·경로·길이는 비교하고, 잘못된/미지원 PE 및 ELF는 전체 바이트 비교를 유지한다. 64 MiB 상한 안에서 동봉 파일을 읽고 설치 파일은 chunk로 비교하며 파일 길이 변화·I/O 오류는 warning으로 보존한다. 검사 과정은 helper와 CLI 설정을 수정하지 않는다.

`GET /api/v1/agent-hooks/updates`와 `get_agent_hook_updates` IPC는 `{targets:[{provider,distro,status}],errors:[{provider,distro,configDir,message}]}`를 반환한다. [ADR-0324](../adr/0324-agent-hook-inspection-on-discovery.md)에 따라 `AppState.agent_hook_inspections`가 앱 실행 동안 대상별 설치 결과·오류와 기본 폴더의 실제 경로 별칭을 보관한다. IPC의 선택 인자 `automatic: true`는 최초 실행에 native 및 실행 중 사용자 WSL 배포판(Docker 제외)의 기본 폴더를 검사하고, 이후에는 수신 관찰로 새로 발견한 설정 폴더만 검사한다. 검증된 최상위 훅 메타데이터의 첫 대상 발견과 명시적 관리 완료는 내용·토큰 없는 `agent-hook-inspection-needed` 이벤트를 발행한다. 관리 완료 이벤트는 캐시 안내를 갱신한다. 프런트는 이 이벤트와 시작에만 자동 검사를 요청하며 포커스·타이머로 검사하지 않는다. REST 조회와 인자 없는 IPC·명시적 다시 확인은 전체 재검사이고, status·설치·갱신·제거 결과는 같은 캐시를 갱신한다. 관리 뒤 안내 갱신은 캐시를 읽고 아직 검사하지 않은 발견 대상만 검사한다. 자동 검사는 정지한 WSL을 시작하지 않는다. 실패한 대상도 시도한 것으로 보관하며 수동 재검사나 앱 재시작까지 반복하지 않는다. 외부에서 설정 파일을 고친 경우도 수동 검사·재시작에 반영된다. 검사와 관리는 별도 gate로 직렬화하고, 캐시의 leaf lock은 I/O 동안 보유하지 않는다. 명시적 재검사·관리 시작 전에 해당 대상의 이전 설치 증거를 무효화한다. 경로 정규화는 조회 키에만 적용하고, 검사·갱신·제거 I/O에는 발견 요청 또는 성공 status의 원본 경로를 보존해 등록 명령의 소유권 비교를 유지한다. 캐시는 최대 512개 대상을 보관하며 초과 대상은 상태 증거로 사용하지 않고 오류로 알린다. 전체 검사는 초과 새 대상만 제외하며 기존 대상의 검사·결과 기록을 끝까지 수행한다. 나중에 닫기는 앱 실행 중의 안내만 숨기며, 조회 오류는 provider·distro·configDir로 대상을 구분해 시간 초과 등의 오류 문구가 바뀌어도 같은 대상의 안내를 다시 열지 않는다. 다른 대상의 새 경고와 내부 검사 결과는 유지한다. manage의 `update` operation은 기존 설치를 갱신하며 파일 락 안에서 설치 증거가 사라졌으면 재설치하지 않는다. 자동 설치·재설치 및 CLI 전체 비활성·신뢰 승인 변경은 하지 않는다.

**미설치 안내 ([ADR-0330](../adr/0330-agent-integration-missing-notice.md))** — 같은 응답에 `missing:[{provider,distro,hook,mcp}]`가 붙는다. 사용 근거는 `AppState.agent_usage`(leaf 락)다. interactive app 감지(`record_interactive_app_detection`·`sync_known_caches`·PTY Claude 진입)가 (터미널, Claude|Codex|Grok)를 한 번 기록하고 전용 notifier 스레드가 100ms로 묶어 `agent-hook-inspection-needed`를 발행한다. 터미널 종료 시 관찰을 지운다(해석된 대상은 유지). 이후 안내 조회가 기록을 복사해 락을 놓은 뒤 터미널 세션으로 실행 환경을 해석한다. 보고된 `wsl_distro`가 있으면 그 배포판, 없고 최초 실행 호스트가 native면 native, WSL 호스트면 배포판 보고(`set-wsl-distro`·UNC cwd)까지 미루며 첫 보고 때 `agent-hook-inspection-needed`를 발행한다. SSH·분류 불명 호스트는 제외한다. 해석된 (provider, distro)는 앱 실행 동안 유지되고 그 기본 폴더가 훅 자동 검사의 발견 대상이 된다. `hook`은 기본 폴더의 성공 검사에 소유 훅·helper가 없고 같은 provider·배포판의 다른 검사 결과에도 소유 증거가 없을 때, `mcp`는 기본 위치의 성공 검사가 `missing`일 때 참이다. 미검사·실패는 미설치로 합성하지 않고, 현재 실행에서 기본 폴더를 명시적으로 제거한 대상은 재설치 전까지 제외한다. IPC의 `missingNotice`(기본 true)가 false가 아니면 자동 조회 뒤 백그라운드(`mcp::check_usage`)에서 사용 대상 MCP 기본 위치를 대상마다 한 번(미확인 WSL 대상이 있을 때만 실행 중 배포판을 열거) 확인하고 끝나면 힌트를 발행한다. 실행 중 겹친 요청은 한 번 더 돌고, 시작 MCP 검사(`warm_up`)도 기록 후 힌트를 발행한다. REST 조회는 MCP를 캐시로만 판정한다. 기본 폴더 판정은 `None` 또는 그 기본 폴더가 해석된 경로(검사 캐시 별칭)이며, MCP 제거 제외는 `configDir` 생략 요청에만 적용한다. 안내 닫기 키는 provider·distro와 hook·mcp 플래그를 포함해 나중에 도착한 MCP 결과는 다시 보인다. 알림 패널은 미설치 줄과 대상별 훅·MCP 설치 버튼을 보이며, 알림과 Settings의 훅·MCP 변경은 같은 프런트 큐(`manageAgentHooksAndRefresh`·`manageAgentMcpAndRefresh`)로 직렬화한다. `settings.json` `notifications.agentIntegrationMissing`(기본 true)은 표시 전용 스위치다. 알림의 "다시 보지 않기"를 체크하고 닫으면 false로 저장되고 Claude·Codex·Grok 설정 화면의 "미설치 알림"에서 다시 켠다. false여도 갱신 필요·오류 안내는 표시된다. false에서 다시 켜지면 프런트가 자동 조회를 한 번 요청해 꺼져 있던 동안 생략된 MCP 확인을 시작한다.

선택형 생명주기 훅은 [ADR-0282](../adr/0282-optional-agent-hook-installation.md), 선택형 작업 상태 감지는 [ADR-0283](../adr/0283-opt-in-hook-task-state.md)를 따른다. Settings의 Claude·Codex·Grok 페이지에서 native와 각 WSL 배포판의 설정 폴더를 선택해 즉시 설치·제거한다. 실제 CLI 설정 파일이 설치 상태의 정본이며 Laymux 설정 저장과 독립이다. `claude.stateDetection`/`codex.stateDetection`/`grok.stateDetection`은 기본 `heuristic`, 선택값 `hooks`이며 일반 Settings 저장에 따라 적용한다. 설정 변경이 훅을 자동 설치하지 않는다. 훅 모드에서도 설치·비활성·미수신·정확한 귀속 실패·진행·입력 대기 이벤트 60초 만료는 기존 감지로 돌아간다.

관리 API는 `GET /api/v1/agent-hooks/environments`, `POST /api/v1/agent-hooks/manage {provider, operation, distro?, configDir?}`다. provider는 `claude|codex|grok`, operation은 `status|install|remove|update`, distro 미지정은 native이며 configDir 미지정은 해당 환경의 `CODEX_HOME`/`CLAUDE_CONFIG_DIR`/`GROK_HOME` 또는 사용자 홈의 기본 폴더다. 반환 `data`에는 설정 경로, 등록 이벤트 수, helper 존재 여부, 설치 완료 여부, CLI 전체 비활성 여부, 보조 설정 조회 경고가 포함된다. Codex는 `titleBinding: {configured, managed, warning}`도 반환한다([ADR-0284](../adr/0284-codex-title-hook-binding.md)). Codex 설치는 환경별 `config.toml`의 `tui.terminal_title` 앞에 `app-name`, `thread-id`를 추가하고 기존 항목·주석·다른 설정을 보존한다. `laymux-hooks/codex-title.json`에 변경 전/설치 항목을 기록하며 제거는 현재 값이 설치 값일 때만 복원한다. 사용자 편집·손상은 보존하고 경고하며 훅 제거를 막지 않는다. 실행 중인 TUI는 재시작 후 반영된다. 손상된 훅 JSON은 수정하지 않으며 Codex 보조 `config.toml` 조회 실패는 경고로 표시해 훅 제거를 막지 않는다. 같은 관리 동작은 `list_agent_hook_environments`, `manage_agent_hooks` IPC로 제공하고 파일·프로세스 I/O는 메인 스레드 밖에서 실행한다.

helper는 생명주기·프롬프트 제출·도구 진행·승인·응답 종료 등의 메타데이터를 `POST /api/v1/agent-hooks/events`로 전송한다. provider·session ID·이벤트 스키마, 32KiB 크기와 30초 수신 기한을 확인한다. 앱의 leaf lock 레지스트리는 최대 256개 대화 관찰을 보관하고 오래된 turn·subagent는 제외한다. `GET /api/v1/agent-hooks/connections`/`get_agent_hook_connections`는 최근 5분의 수신 진단이다. `terminalId`는 서버가 보고한 과거 pane일 수 있으므로 `paneIdentity: reported`로 표시하며 현재 실행의 증거로 사용하지 않는다. 토큰·대화 내용은 조회에 노출하지 않는다. 무관한 Notification이나 resume 수신이 이전 작업 상태의 60초 기한을 갱신하지 않는다.

`get_agent_hook_states(providers, refreshTerminalIds?)`와 `GET /api/v1/agent-hooks/states`는 검증된 같은 PTY 세대·앱 epoch·session/config/domain·root PID/생성 시각의 훅 연결을 메모리에서 조회한다([ADR-0362](../adr/0362-hook-driven-activity-fallback.md)). 새 연결은 대상 worker가 실제 귀속과 root를 확인한다. 같은 root의 새 훅 이벤트만 확인 시각을 갱신하며 단순 캐시 읽기는 갱신하지 않는다. snapshot은 선택적 `verifiedAtMs`를 추가한다. 6초 이후 마지막 상태를 stale로 보존하고 clear 권한은 주지 않는다. 명시적 `refreshTerminalIds`는 요청 이후 시작한 해당 대상의 관측을 수행한다. 설치 비활성·SessionEnd·root/session/config/title 충돌·세대/epoch 교체는 연결을 거부한다. REST는 저장된 hooks 설정 provider만 반환한다. 레지스트리/연결 캐시 락을 I/O 중 보유하지 않는다.

훅 event의 `ancestors[]`는 Linux/WSL에서 선택적 `startTicks`를 추가한다. 같은 PID의 절대 생성 시각이 시간 보정으로 변해도 커널 tick이 같으면 같은 root다. 필드가 없는 helper도 수용하며 기존 helper는 업데이트 안내로 갱신한다. 표시 캐시를 보존하는 LRU 접근 시각은 run의 관측 시작 시각 및 6초 입력 lease와 분리한다. 명시적 저장/종료와 `begin_agent_clear`는 항상 요청 이후의 실제 관측을 요구한다.

공유 app-server의 producer와 실제 TUI owner는 서로 다른 PID일 수 있다. producer fingerprint가 같으면 작업 이벤트를 적용하지만 같은 owner가 실제 조상에 있을 때만 owner 확인 lease를 연장한다. 조상에 owner가 없으면 저빈도 대상 확인을 유지하고 서버 이벤트만으로 shell을 agent로 바꾸지 않는다.

표시에서 만료된 훅은 더 새롭고 아직 유효한 확정 기록/휴리스틱 관측이 있으면 그 관측에 우선권을 넘긴다. 새 근거가 없으면 마지막 훅 상태를 stale로 보존한다. provider 조회 필터는 응답만 제한하며 다른 provider의 검증된 연결과 생존 증거를 비활성화하지 않는다.

Codex 기록으로 전환할 때 알려진 훅의 generation·session·turn과 다른 완료 기록은 배제한다. 미해결 waiting은 단순 running/idle 기록으로 해제하지 않는다.

native Codex의 저장 경로는 실제 TUI 환경에서 조회한다. 공유 서버의 훅 상태는 관리된 제목 연결로 확인하고, 연결이 불가능하면 휴리스틱을 유지한다. 설치나 감지 선택이 사용자의 실행 방식 또는 공유 서버 설정을 자동으로 변경하지 않는다.

훅 명령은 읽을 수 있는 평문으로 설치한다([ADR-0285](../adr/0285-readable-agent-hook-commands.md)). Windows Codex는 cmd 실행 경계를 거치는 `powershell.exe ... -Command`, Windows Claude는 `shell: powershell`과 `& '절대 경로' emit claude`, Linux/WSL은 POSIX 인용 명령을 사용한다. 설치·제거는 현재 설정 경로/provider의 신규 명령 및 정확히 일치하는 이전 EncodedCommand를 식별해 중복 등록을 정리한다. shell·args·commandWindows처럼 실행 의미를 바꾼 사용자 항목은 삭제하지 않는다. Settings는 감지 선택과 환경별 설치 패널을 분리하고 `expected`/`registered`를 기준으로 추가·누락 보완·갱신 개수를 버튼 위에 안내한다. 설치·제거의 즉시 적용 안내는 항상 표시하며 사용자 지정 폴더와 수신 진단은 펼칠 수 있는 상세 영역에 둔다.

Claude Code 관련 동작(sync-cwd 전파, 세션 복원, 셀렉터 상태 메시지 구성, 세션 리미트 자동 복귀)을 제어한다.

```jsonc
{
  "claude": {
    "syncCwd": "skip",                   // "skip" (기본) | "command"
    "command": "claude",                 // Claude Code 실행 명령. 플래그 포함 가능 (기본 "claude")
    "restoreSession": true,              // 앱 재시작 시 Claude 실행 중이던 pane을 `<command> --resume <id>`로 재개 (기본 true)
    "sessionMaxAgeHours": 24,            // 이보다 오래된 세션은 복원 제외 (0 = 나이 필터 해제, 기본 24)
    "statusMessageMode": "bullet-title", // 셀렉터 상태 메시지 구성: "bullet" | "title" | "title-bullet" | "bullet-title"
    "statusMessageDelimiter": " · ",     // bullet·title 병기 시 구분자
    "sessionLimitAutoResume": true,      // 세션 리미트 reset 시각 이후 복귀 메시지 자동 전송 (기본 true)
    "sessionLimitResumeDelaySeconds": 60, // reset 시각 이후 대기 시간(초, 기본 60)
    "sessionLimitResumeMessage": "go on" // 복귀 시 전송할 메시지 (기본 "go on", 제출은 단독 CR)
  }
}
```

`command` 는 복원이 사용할 실행 명령이며 플래그를 함께 적는다(예: `"claude --dangerously-skip-permissions"`). 값은 실행 파일 이름/경로와 플래그로만 이뤄져야 하고 셸 메타문자·줄바꿈이 있으면 무시되어 기본 `claude` 가 쓰인다 — 문법과 적용 규칙은 아래 "에이전트 실행 명령"에서 다룬다([ADR-0125](../adr/0125-configurable-agent-launch-command.md)). `restoreSession`/`sessionMaxAgeHours` 는 세션 영속([data-flow.md §13](./data-flow.md)) 복원 시 startup command 를 `<command> --resume` 으로 대체하는 경로를 제어하고, `statusMessageMode`/`statusMessageDelimiter` 는 WorkspaceSelectorView 의 Claude 상태 메시지([data-flow.md §9](./data-flow.md)) 구성을 제어한다. `sessionLimit*` 3종은 세션 리미트 배너(`You've hit your session limit · resets <time>`) 감지 후 자동 복귀([data-flow.md](./data-flow.md) "세션 리미트 자동 복귀") 를 제어한다. 이하는 `syncCwd` 상세.

| 모드 | 동작 |
|---|---|
| `skip` | Claude Code 감지 시 cd 전파하지 않음 (기본값) |
| `command` | Claude Code가 유휴(idle) 상태일 때 `! cd /path` 형식으로 전송 |

**감지 방식 (타이틀 접두사 기반)**:

Claude Code 실행 여부는 **터미널 타이틀(OSC 0/2)의 접두사**로 판단한다. Claude Code는 타이틀을 다음 패턴으로 설정한다:

| 상태 | 타이틀 패턴 | 예시 |
|------|------------|------|
| 초기 진입 | `"Claude Code"` 문자열 포함 | `Claude Code` |
| 유휴 (idle) | `✳` (U+2733) 접두어 | `✳ Claude Code` |
| 작업 중 | 스피너 문자 접두어 (`✶✻✽✢`, `◐◑`, 또는 Braille U+2800..U+28FF) | `✢ Working on task`, `⠐ Task description`, `◑ Honking…` |

**스피너 문자 집합은 빌드마다 다르다.** Claude Code v2.1 계열은 Braille(`⠂⠐⠋⠙` 등)을 썼고, 2.1.228 은 반원 두 개(`◐`/`◑`, U+25D0/25D1)를 960ms 주기로 교대한다. 정본 목록은 Rust `claude_activity.rs` 의 `WORKING_SPINNERS` 와 프론트 `claude-activity-handler.ts` 두 곳이며 **동기화 의무**가 있다. 이 목록은 편의이지 활성 판정의 근거가 아니다 — 목록이 낡거나 타이틀에 접두어가 없어도 출력 볼륨 경로가 판정을 받친다([ADR-0147](../adr/0147-output-volume-activity-and-app-declared-idle.md), [data-flow.md §outputActive 감지](./data-flow.md)).

**종료 판단**: 타이틀에 `"Claude Code"` 문자열이 없고 **동시에** 스피너 접두사 문자(위 working 집합 + `✳`)로도 시작하지 않을 때만 Claude Code가 종료된 것으로 판단한다. 스피너 접두사만 있는 타이틀(예: `✢ Working`, `⠐ Task`, `◑ Honking…`)은 여전히 Claude Code 실행 중이다. 목록에 없는 스피너 문자는 여기서 **거짓 종료**를 만든다 — 타이틀 rename 으로 `"Claude Code"` 문자열까지 사라진 경우 activity 가 shell 로 리셋된다. 최종 생존 판정은 프로세스 트리가 소유하므로([ADR-0009](../adr/0009-process-tree-interactive-app-liveness.md)) 이 오판은 reconcile 이 정정하지만, 목록 갱신을 미룰 이유는 아니다.

**`known_claude_terminals` 폴백**: 최초 `"Claude Code"` 타이틀 감지 시 `known_claude_terminals` 집합에 등록한다. 이후 스피너 타이틀이 오더라도 이 집합에 있으면 `interactiveApp: "Claude"`를 유지한다. 종료 판단 시에만 집합에서 제거한다.

**`! cd` 형식**: Claude Code는 프롬프트에서 `! <shell_command>` 구문으로 인라인 셸 실행을 지원. `command` 모드에서는 이 형식으로 cd를 전달하며, `LX_PROPAGATED` 래핑이 불필요하다.

Claude session 귀속은 PTY descendant PID와 `~/.claude/sessions/<pid>.json`의 PID가 직접 일치할 때만 허용한다. 여러 pane이 같은 CWD를 쓰더라도 CWD 최신 session으로 fallback하지 않으며, 서로 다른 pane에 같은 session ID가 귀속되면 충돌한 pane은 모두 복원하지 않는다. `restoreSession`이 꺼져도 현재 정확한 ID는 저장하고 다음 terminal 시작에서 resume 실행만 억제한다([ADR-0118](../adr/0118-codex-session-pid-attribution.md)).

### Codex 설정

Codex 관련 동작(세션 복원, transcript 포인터 스크롤, 셀렉터 상태 메시지 구성)을 제어한다.

```jsonc
{
  "codex": {
    "command": "codex",                  // Codex CLI 실행 명령. 플래그 포함 가능 (기본 "codex")
    "restoreSession": true,              // 앱 재시작 시 pane을 `<command> resume <id>`로 재개 (기본 true)
    "sessionMaxAgeHours": 24,            // lifecycle 없는 구버전 Codex 후보에만 적용 (0 = 나이 필터 해제, 기본 24)
    "transcriptScrollEnabled": true,      // normal-buffer transcript 포인터 스크롤을 방향키 탐색으로 변환 (기본 true)
    "statusMessageMode": "bullet-title", // "bullet" | "title" | "title-bullet" | "bullet-title"
    "statusMessageDelimiter": " · "      // bullet·title 병기 시 구분자
  }
}
```

`restoreSession`은 세션 영속([data-flow.md §13](./data-flow.md))에서 검증된 Codex thread ID를 다음 시작 명령 `codex resume <id>`로 사용할지를 제어한다([ADR-0118](../adr/0118-codex-session-pid-attribution.md)). `sessionMaxAgeHours`는 lifecycle 증거가 없는 native 구버전의 후보 조회에만 적용한다. 현재 프로세스의 명시적 선택 또는 유일한 미종료 최상위 loop로 확인한 대화는 rollout 나이로 만료시키지 않는다([ADR-0267](../adr/0267-codex-live-session-age-policy.md)). `transcriptScrollEnabled`는 위 normal-buffer transcript의 데스크톱 휠과 Remote 휠·터치 방향키 변환을 함께 gate한다([ADR-0218](../adr/0218-codex-transcript-pointer-scroll-toggle.md)). 저장 시에는 terminal PTY의 가장 얕은 Codex descendant PID를 얻고, Codex의 읽기 전용 `logs_*.sqlite`에서 그 PID의 현재 `process_uuid`와 thread ID를 연결한다. `state_*.sqlite`가 제공한 rollout 경로(없으면 정확한 ID가 파일명에 있는 rollout 검색)의 첫 `session_meta`를 대조해 최상위 interactive thread만 허용한다. terminal CWD와 최신 rollout은 귀속에 사용하지 않는다. 서로 다른 terminal이 같은 ID를 얻거나 DB·스키마·rollout 중 하나라도 검증되지 않으면 관련 pane은 복원하지 않는다.

rollout 나이 필터는 파일의 nanosecond 수정 시각만 사용하며, 생성일인 `sessions/YYYY/MM/DD` 디렉터리명으로 미리 pruning하지 않는다. 세션 ID는 영숫자로 시작하고 이후 영숫자·`-`·`_`만 허용한다. Rust의 비구조화 startup override도 `<claude.command> --resume <id>`와 `<codex.command> resume <id>`, `<grok.command> --resume <uuid>` 세 형태와 ADR-0238의 설정된 Codex 명령 그대로의 fresh 시작만 허용한다. `restoreSession`은 다음 시작에서 resume할지만 제어하므로 꺼져 있어도 Claude/Codex/Grok의 현재 ID를 수집·보존한다. native host의 `CODEX_HOME`(rollout, 기본 host OS 사용자 홈의 `.codex`)과 `CODEX_SQLITE_HOME`(DB, 기본 `CODEX_HOME`)을 지원한다. Windows host의 WSL terminal은 자신의 distro 안에서 `LX_TERMINAL_ID`와 현재 PTY 토큰 지문이 모두 일치하는 Linux provider PID를 선택한다. 후보의 소유 증거가 불완전하면 해당 창은 미확인으로 남긴다([ADR-0408](../adr/0408-wsl-pty-ownership.md)). Claude/Codex/Grok가 중첩 실행됐으면 provider별 최상위가 아니라 세 provider 전체에서 유일한 최상위 agent 하나만 활성 provider로 인정한다. Claude는 해당 PID 세션 파일을 읽고, Codex는 동봉 정적 Linux 도구가 해당 PID의 SQLite lifecycle을 읽고 선택된 ID의 rollout을 검증한다. 검증된 미영속 새 대화는 ADR-0238의 fresh로 저장한다. Grok는 guest `GROK_HOME`(없으면 guest `HOME/.grok`)의 `active_sessions.json`에서 그 PID와 일치하는 유효 UUID가 정확히 하나일 때만 저장한다([ADR-0120](../adr/0120-wsl-agent-session-attribution.md), [ADR-0156](../adr/0156-grok-first-class-agent.md)). native·WSL 결과를 모두 합친 뒤 같은 session ID가 둘 이상의 terminal에 귀속되면 충돌한 terminal을 전부 `null`로 만든다. 명시 distro가 잘못됐으면 bare WSL로 재해석하지 않으며, default-distro 조회와 여러 distro probe 대기는 하나의 3초 종료 예산을 공유한다. 같은 distribution의 귀속 스캔과 Codex 진단 실행은 호출자 사이에서 공유한다. `get_terminal_session_attributions`·종료 `/status` 확인·`get_*_session_ids`는 요청 이후 시작된 관측만 쓰고, 표시 폴링(`get_codex_turn_states`·`get_agent_hook_states`·`get_agent_session_states`)은 3초 안에 시작된 관측을 재사용한다([ADR-0335](../adr/0335-shared-wsl-guest-observations.md)). WSL live SQLite는 Windows UNC에서 열지 않고 Linux 안에서 읽는다. 동봉 도구는 Python·sqlite3 CLI를 요구하지 않는다. WSL에서도 CWD·최신 파일·다른 distro fallback은 허용하지 않는다.

한 TerminalView의 `lastClaudeSession`/`lastCodexSession`/`lastGrokSession`은 상호배타적으로 영속한다. 저장 시 새 provider ID를 얻으면 나머지 두 stale 키를 제거하고, `get_claude_session_ids`/`get_codex_session_ids`/`get_grok_session_ids`가 실행 중이지만 정확한 ID를 증명하지 못한 terminal을 `null`로 반환하면 세 stale 키를 모두 제거한다. backend 결과나 손편집 설정에 둘 이상이 동시에 귀속되면 provider를 추측하지 않고 셋 다 복원하지 않는다. 사용자가 누른 Restart View는 세 agent 복원을 모두 건너뛴다.

체크포인트용 통합 IPC `get_terminal_session_attributions(claudeSessionMaxAgeHours,codexSessionMaxAgeHours,grokSessionMaxAgeHours)`는 live terminal ID별 `{generation,state,provider?,sessionId?}`를 반환한다([ADR-0222](../adr/0222-agent-session-checkpoint-coordinator.md)). `state`는 `identified | fresh | restorePending | noAgent | activeButUnidentified | unknown`이다. provider별 command 결과와 fresh process-tree liveness를 Rust에서 합치므로 프론트 activity는 판정 입력이 아니다. exact ID·ADR-0238의 검증된 fresh·권위 있는 부재·ADR-0232의 입력 전 명시적 복원점은 conclusive이며, 조회 실패는 빈 map/`noAgent`로 축약하지 않는다. WSL의 명시 distro 파싱이나 default distro 결정부터 실패한 경우도 probe 대상 없음으로 축약하지 않고 조회 건강 실패로 전달해 `unknown`으로 만든다. provider 저장소 오류는 영향을 받은 terminal/live candidate/PID 집합에만 건강 실패가 되며, native process snapshot과 WSL probe 실패 범위도 host domain별로 분리한다. 따라서 native snapshot 실패가 정확한 WSL 귀속을 덮지 않고, 한 Claude PID의 손상이 다른 Claude PID·provider·shell terminal을 `unknown`으로 만들지 않는다. Claude는 live descendant PID 이름의 session file만 읽으므로 무관한 stale JSON도 판정에 참여하지 않는다. Claude·Codex·Grok provider lookup은 동시에 시작해 provider마다 독립인 최대 3초 WSL adapter budget을 직렬 합산하지 않는다. 저장된 session의 startup override를 선택하면 PTY 생성 완료(`sessionReady`)를 기다리지 않고 15초 attribution grace를 시작하며, 그 기간의 backend `noAgent`와 `activeButUnidentified`를 `unknown`으로 승격한다.

Rust는 내부 event `session-checkpoint-requested {requestId,reason,requireConclusive,terminalIds?,daemonHandoff?,timeoutMs,requestedAtMs}`로 WebView 조정기에 저장을 요청하고, 프론트는 디스크 commit 뒤 `acknowledge_session_checkpoint(requestId,checkpointCommitId,error?)`를 호출한다. 정리된 StrictMode listener가 이미 받은 request도 침묵하지 않고 오류 ACK한다. watchdog은 5분 cadence이다. `timeoutMs`는 Rust가 ACK를 기다리는 시간으로 일반 요청 20초, 출력 캐시를 포함하는 update 요청 40초다. `requestedAtMs`는 Rust가 요청을 보낸 시각(epoch ms)이다. 프론트는 Rust보다 5초 먼저 스스로 포기하고 `frontend session checkpoint timed out after Ns at <checkpoint|outputs|display> (arrived Ns late; pass N; unanswered: <단계 경과>…)`로 오류 ACK한다. 괄호 안은 해당할 때만 붙는다. 늦게 도착한 요청은 남은 시간만 기다리고, 도착했을 때 이미 기한이 지난 요청은 처리하지 않고 `session checkpoint request arrived Ns after it was sent`로 오류 ACK한다. 응답했거나 만료된 요청의 남은 단계는 ACK·준비 플래그·출력 큐를 건드리지 않는다. 프론트가 기다리는 각 응답(영수증, CWD·귀속 조회, 설정·세션 저장, 출력 쓰기·정리, 진행 보고, 표시 문맥)의 한도는 10초이며 넘으면 조회는 기존 조회 실패 경로로, 쓰기는 `session checkpoint stage "<단계>" (<대상>) did not respond within 10s` 오류로 끝난다. 그 호출이 응답하기 전에 같은 단계를 다시 요청하면 호출을 보내지 않고 `… is still unanswered after Ns`로 끝난다. Rust 기한까지 아무 응답이 없으면 `frontend session checkpoint timed out: no response within Ns`이고, Rust가 포기한 뒤의 ACK는 거절한다([ADR-0411](../adr/0411-bounded-checkpoint-waits.md)). 업데이트의 `terminalIds`는 Rust가 실제 handle에서 판정한 GUI 소유 PTY 목록이며 `requireConclusive`는 그 목록이 비어 있지 않을 때만 true다([ADR-0323](../adr/0323-update-checkpoint-follows-pty-ownership.md)). 업데이트 요청에서 `daemonHandoff=true`는 실제 PTY가 하나 이상이고 전부 데몬 소유이며 검증 대상이 빈 배열일 때만 허용한다([ADR-0403](../adr/0403-daemon-update-incremental-handoff.md)). 이 경우 커밋한 구조·표시 상태·CWD와 저장된 출력을 재사용하고 필요한 변경과 표시 문맥만 반영한 뒤 ACK한다. 기존 커밋을 재사용해도 실제 커밋 번호를 반환한다. 그 외에는 기존 전체 저장을 수행한다. update fence는 새 mutation admission을 거부하고 기존 permit, controller operation, fault 뒤에도 아직 종료되지 않은 live PTY worker와 registry에서 제거되어 격리 추적 중인 retired worker completion을 최대 16초 drain한 뒤 이 event를 보낸다. handle close는 fault 여부와 무관한 worker completion을 격리하므로 removal 뒤 fault로 바뀌는 worker도 놓치지 않는다. Windows process-tree helper는 별도 1초 deadline으로 실행해 정지한 `taskkill`이 hidden eviction의 전역 fence를 무기한 유지하지 못하게 한다. 여러 hidden target의 유계 teardown은 병렬 실행하고 scope guard가 오류·panic을 포함한 모든 command 반환에서 fence를 해제하므로 fence-held 시간이 pane 수에 선형으로 늘어나지 않는다. terminal create는 자신의 ID에 대한 회수나 전역 종료를 기다린다. TerminalView unmount close는 기존 generic 승인을 기다리며, fence가 풀리면 backend PTY 정리를 완료한다(update 성공 시 close는 process cleanup이 소유한다). Automation action request ID는 HTTP timeout과 별개로 늦은 `automation_response`까지 detached mutation으로 남는다. REST/MCP 입력뿐 아니라 lx group command, sync-CWD, xterm protocol reply도 같은 admission을 통과한다. 특히 sync-CWD permit은 PTY write뿐 아니라 propagation marker, backend `session.cwd`, frontend event까지 논리 mutation 전체를 덮으므로 fence가 과거 CWD를 commit한 뒤 tail이 늦게 적용될 수 없다(종료 전용 ETX만 명시적 예외다). critical barrier는 generation을 포함한 동일한 conclusive coverage를 150ms 간격으로 두 번 얻고 authoritative CWD 조회도 성공해야 한다. CWD IPC 실패를 빈 map으로 축약해 과거 `lastCwd`를 성공 commit하지 않는다. 숨김 pane 회수는 내부 command `checkpoint_and_close_hidden_terminals(terminalIds)`가 대상별 입력·생성 차단과 generic 변경 차단, 대상 critical checkpoint, backend PTY close를 연속 소유한다. 프론트는 ACK 직전에 대상이 여전히 숨김 회수 대상인지 재검증하고, backend가 실제로 닫았다고 반환한 ID만 unmount한다. 그 사이 설정·visibility가 바뀌어 이미 닫힌 pane은 eviction set에 먼저 반영하고 현재 hook이 그 전이를 즉시 재평가해 remount하므로, 정리된 과거 effect의 늦은 응답도 죽은 PTY를 다음 timer까지 참조하게 하지 않는다. 실패 ID는 다음 tick에서 재시도한다. 이 IPC는 Automation/Remote 외부 계약이 아니라 앱 내부 수명주기 계약이다.

Windows child wait와 PID 기반 `taskkill`은 하나의 handshake를 공유한다. kill이 live child를 claim한 뒤에는 종료를 관측한 wait thread도 kill 완료 전까지 OS process handle을 drop하지 않아 PID 재사용을 막는다. 숨김 회수의 ACK 전 재검증은 단순 visibility가 아니라 timer owner의 최신 만료 자격 집합을 사용한다. 따라서 현재 timeout 증가와 hidden→visible→hidden으로 연속 숨김 epoch가 바뀐 대상은 오류 ACK되어 PTY를 보존한다.

Codex의 fresh 귀속에서 모델 등 설정 변경만 담은 정확한 `ThreadSettings` submission은 턴 입력 증거가 아니다([ADR-0256](../adr/0256-codex-thread-settings-preserve-fresh.md)). 기존 새 대화 ID·rollout 부재 검증과 critical checkpoint 이중 관측은 유지하며, 실제 입력·중단·종료·미확인 기록이나 resume를 fresh로 바꾸지 않는다. 상태·IPC·저장 필드는 추가하지 않는다.

명시적 종료의 Codex 확인은 `begin_codex_status_checkpoint → (입력·현재 화면 판독) → seal_codex_status_checkpoint → 세션·기록 저장 → complete_codex_status_checkpoint → finish_codex_status_checkpoint` 순서다([ADR-0366](../adr/0366-codex-close-proof-lives-through-fenced-save.md)). seal은 내부 IPC이며 기한 내 전체 확인·입력 완료와 동일 token·fence를 요구한다. 저장 단계는 수집 기한으로 proof를 버리지 않으며 추가 입력·화면 판독은 거절한다. 현재 프로세스·대화·generation·rollout과 두 번의 귀속 검증은 계속 수행한다. 저장 실패·소유권 상실은 성공 완료로 처리하지 않는다.

### Grok 설정

Grok Build 관련 동작(세션 복원, 셀렉터 상태 메시지 구성)을 제어한다. 실행 명령·세션 복원·상태 메시지 필드는 Codex와 공유하지만, Codex 전용 transcript 설정과 Claude 전용 `syncCwd`·`sessionLimit*`는 두지 않는다([ADR-0156](../adr/0156-grok-first-class-agent.md)).

```jsonc
{
  "grok": {
    "command": "grok",
    "stateDetection": "heuristic", // "heuristic"(기본) | "hooks", live
    "restoreSession": true,
    "sessionMaxAgeHours": 24,
    "statusMessageMode": "bullet-title",
    "statusMessageDelimiter": " · "
  }
}
```

복원 override는 `<grok.command> --resume <uuid>` 만 허용한다. UUID는 `8-4-4-4-12` 십육진이다. 세션 ID SoT는 PTY descendant Grok PID와 `$GROK_HOME/active_sessions.json`의 `pid` 일치이며, `summary.json` mtime이 age 게이트를 통과해야 한다. `lastGrokSession`은 Claude/Codex 키와 상호배타적이다.

#### 에이전트 실행 명령 (`claude.command` / `codex.command` / `grok.command`)

복원 명령의 실행부는 설정이 소유한다([ADR-0125](../adr/0125-configurable-agent-launch-command.md), [ADR-0156](../adr/0156-grok-first-class-agent.md)). 값의 문법은 실행 파일 이름/경로 하나와 플래그이며, 허용 문자는 영숫자와 ` - _ . / \ : = ,` 뿐이고 첫 글자는 `-` 일 수 없다. 앞뒤 공백은 잘라내고 연속 공백은 하나로 접지만, 줄바꿈·탭은 접지 않고 값 전체를 거부한다. 문법을 어긴 값은 무시되어 기본 `claude`/`codex`/`grok` 가 쓰이고, `validate_settings` 가 `/claude/command`·`/codex/command`·`/grok/command` 이슈로 보고하며 설정 UI 는 미리보기 대신 경고를 표시한다. 정규화는 Rust `settings/agent_command.rs` 와 프론트 `ui/src/lib/agent-command.ts` 가 같은 규칙으로 수행한다.

프론트는 이 값으로 `<command> --resume <id>` / `<command> resume <id>` / `<command> --resume <uuid>` 를 만들어 `startupCommandOverride` 로 보내고, Rust 는 **디스크의 settings 에서 접두어를 다시 도출해** 그 형태와만 대조한다 — 호출자가 보낸 문자열에서 접두어를 추출하지 않으므로 사용자가 설정하지 않은 플래그는 통과하지 못한다. Claude는 `--resume`, Codex는 서브커맨드 `resume`, Grok는 플래그 `--resume`이며 Grok `<id>`는 하이픈 포함 UUID만 허용한다. 적용 시점은 `nextUse`(다음 자동 복원 또는 수동 복원 클릭)이며, 실행 중인 pane 의 명령은 바뀌지 않는다. 공백이 들어간 실행 파일 경로는 인용 문법을 두지 않아 지원하지 않는다. 이 설정은 세션 복원 경로에만 쓰이며 pane 신규 시작을 자동 기동하지 않는다.

종료 안내 복원 링크([ADR-0286](../adr/0286-clickable-agent-resume-hints.md))는 `codex resume <uuid>`, `claude --resume <uuid>`, `grok --resume <uuid>` 정형 줄에서 종류·UUID만 추출한다. 클릭 시 현재 `command`를 정규화해 옵션과 복원 인자를 조합하고 같은 셸에 `write_terminal_input`으로 제출한다. `restoreSession` 토글은 자동 복원에만 적용한다. 이 수동 입력은 새 PTY나 자동 세션 귀속을 만들지 않으며 기존 제어권·입력 fence를 따른다. Remote도 같은 파서를 번들에 포함하고 클릭 시 호스트 navigation 설정을 다시 조회한 뒤 기존 lease 전용 `/input`으로 제출한다. 조회 전후 terminal·lease·출력 generation·준비 상태·셀 유효성을 확인하며 실패를 자동 재전송하지 않는다. 셸 여부는 탭할 때 다시 조회한 호스트 상태(activity `shell`, 명령 실행 중 아님)로만 판정한다. Remote가 보관한 navigation 스냅샷은 폴링 간격 사이에 오래될 수 있고 pane 링크를 끄면 drawer가 닫힌 동안 갱신되지 않기 때문이다([ADR-0315](../adr/0315-remote-resume-shell-state-from-host.md)).

metadata apply mode는 `/codex/transcriptScrollEnabled`·`/codex/statusMessageMode`·`/codex/statusMessageDelimiter`가 부모 `/codex`의 `live`를 따르고, `/grok/statusMessageMode`와 `/grok/statusMessageDelimiter`는 부모 `/grok`의 `live`를 따른다. `/codex/restoreSession`·`/codex/sessionMaxAgeHours`·`/grok/restoreSession`·`/grok/sessionMaxAgeHours`·`/claude/command`·`/codex/command`·`/grok/command`는 `nextUse`다. transcript 스크롤은 데스크톱의 다음 휠 이벤트와 Remote의 다음 navigation snapshot부터, `restoreSession`은 다음 terminal 생성부터, 최대 나이는 다음 세션 ID 수집부터 적용된다.

Claude의 `syncCwd: "command"`는 Claude Code가 제공하는 `! cd` 부모 세션 변경 계약에 의존한다. Codex shell mode는 부모 TUI CWD 변경 계약이 아니므로 Codex 설정에 같은 옵션을 두지 않고, 실행 중인 Codex pane은 다른 일반 interactive app처럼 CWD 수신에서 제외한다. `sessionLimit*`도 현재 Claude 고유 배너 파서 계약이므로 Codex에 복제하지 않는다.

### 절전 방지(sleep prevention) 설정

OS 절전 진입을 막는 정책이다(issue #727·#733, [ADR-0114](../adr/0114-sleep-prevention-mode.md), [ADR-0116](../adr/0116-sleep-prevention-two-axes.md)). 시스템 절전만 막고 화면 절전은 막지 않는다.

```jsonc
{
  "power": {
    // 수동 스위치: 터미널 상태와 무관하게 재우지 않는다
    "keepAwake": false,
    // 정책: 실행 중인 터미널이 있을 때만 재우지 않는다
    "keepAwakeWhenBusy": false
  }
}
```

- **두 축은 독립이다**(ADR-0116). `keepAwake` 는 세션 동안 뒤집는 수동 override 이고 `keepAwakeWhenBusy` 는 한 번 정하고 잊는 정책이다. 수명이 다르므로 컨트롤도 나눈다 — 상단 바 버튼(`sleep-prevention-btn`)은 `keepAwake` 만 토글하고 `keepAwake` 만 그린다. `keepAwakeWhenBusy` 는 Settings ▸ Interface ▸ Power 에만 있다(`keep-awake-when-busy-toggle`). 버튼 클릭은 `persistSession()` 으로 즉시 저장하며 두 필드 모두 applyMode 는 `live`.
- **버튼은 백엔드의 `held` 를 그리지 않는다.** 자동 정책이 잡아 놓은 억제까지 그리면 사용자가 누르지 않은 상태가 보이고, 눌러도 그림이 안 바뀌는 순간이 생긴다. 아이콘은 달(off)/사선 그은 달(on) 두 상태뿐이며, 표시 축과 조작 축이 같다.
- **파생**: `shouldInhibitSleep(axes, hasBusyTerminal)`(`ui/src/lib/sleep-prevention.ts`)이 두 축과 busy 상태를 하나의 boolean 으로 접는 유일한 지점이다(ADR-0005). 두 축이 독립이므로 판정은 `keepAwake || (keepAwakeWhenBusy && hasBusyTerminal)` OR 이다. busy 판정 `isTerminalWorking()`(`ui/src/lib/terminal-working.ts`)는 원시 필드를 다시 조합하지 않고 그 터미널의 `ActivityHandler.computeStatus()` 아이콘이 `STATUS_ICON_WORKING`(⏳)인지만 본다 — Claude local-agent 경로(#225)와 Codex 스피너는 `outputActive === false` 로도 모래시계를 띄우므로, 원시 필드 조합은 페인 표시와 어긋난다. `terminalActivity` 위젯도 같은 함수를 쓴다. 집계 범위는 활성 워크스페이스가 아니라 전체 터미널이다.
- **적용**: `useSleepPrevention()`(AppLayout 에서 1회 마운트)이 두 스토어를 **구독**해(셀렉터가 아니다 — 호스트 컴포넌트가 이 값을 렌더하지 않으므로 busy 플래그 토글이 트리를 재조정하면 안 된다) 파생값을 `requestSleepInhibit()` 로 넘긴다. 훅은 파생만 하고, 백엔드와의 대화는 전부 `lib/sleep-inhibit-coordinator.ts` 가 소유한다.
- **커맨드 대화는 모듈 단일 coordinator 다.** in-flight 여부·확정 상태·보류 값은 *프로세스*의 상태이지 마운트된 React 트리의 상태가 아니다. hook ref 에 두면 재마운트가 두 번째 큐를 만들어 옛 release 와 새 request 가 서로 다른 큐에서 겹친다. 규칙: 동시에 하나만 in flight(커맨드가 async 라 겹치면 순서가 뒤집힌다), 그 사이 오간 중간 값은 접는다(latest wins), 거절된 값은 원하는 값이 바뀔 때까지 보류(항상 실패하는 머신에서 스핀 방지). 보류 판정을 무효화하는 "세대"(intent)는 **희망값이 실제로 바뀌거나 호출자가 떠날 때만** 올린다 — `whenBusy` 는 출력 이벤트마다 같은 값을 다시 넘기므로, 호출마다 올리면 모든 거절이 superseded 로 보여 보류가 기록되지 않고 같은 요청이 무한 재전송된다.
- **실패는 "모름"이지 "완료"가 아니다.** 실패한 요청을 적용된 것으로 확정하면, 해제에 실패한 뒤 마지막 release 까지 중복으로 보고 건너뛰어 OS 세션 내내 억제가 남는다. 실패하면 확정 상태를 `null` 로 둔다. 커맨드가 요청과 다른 상태를 돌려줘도 같은 규칙으로 보류하고 UI 에 실패로 표시한다.
- **release 는 dedupe 를 무시하는 별도 경로다**(`releaseSleepInhibit()`). 마지막으로 놓을 기회이므로 보류를 무시하고, 자기 자신의 실패로 취소되지 않으며, 같은 큐를 통과해 in-flight 요청을 추월하지 않는다. 다만 재시도는 유한하다(3회) — 놓지 못하는 머신에서 무한 루프가 되면 안 된다. 백엔드가 이미 해제를 확정한 상태면 아무것도 보내지 않는다.
- **실패는 축이 아니라 고장이다.** 커맨드 결과는 `useSleepInhibitStore`(`active`/`failed`)에 기록한다. 버튼은 그중 `failed` 만 읽어, 원인이 수동이든 정책이든 경고색(`--claude`)과 tooltip 사유를 올린다 — 감추면 `systemd-inhibit` 이 없는 머신에서 정책이 세션 내내 조용히 실패한다. `active` 는 coordinator 의 상태 조정용이며 UI 는 읽지 않는다(ADR-0116).
- **백엔드가 스스로 바꾼 상태는 이벤트로 되돌아온다.** watchdog 이 재획득하거나 잃는 전이는 요청이 없으므로 프론트의 dedupe 로는 영영 알 수 없다. `SleepInhibitor` 의 sink 가 `sleep-inhibit-changed`(`{active, satisfied}`)를 발행하고, 훅이 그것을 `observeSleepInhibitState()` 로 coordinator·표시 상태에 반영한다. 관측 결과가 원하는 값과 다르면 일반 경로가 그대로 재요청한다.
- **백엔드**: `AppState::sleep_inhibitor`(`src-tauri/src/power/mod.rs`, 플랫폼 구현은 `power/{windows,linux,unsupported}.rs`)가 프로세스 전체에서 유일한 억제 소유자다. 멱등이며 상태가 실제로 바뀔 때만 OS 를 건드린다. `set_sleep_inhibit` 는 async 커맨드로 `spawn_blocking` 에서 돈다 — Linux 획득이 짧게 블로킹하기 때문이다.
  - **Windows**: 전용 스레드에서 `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`.
  - **Linux**: `systemd-inhibit --what=idle:sleep --mode=block ... cat` 자식 + laymux 가 쥔 stdin 파이프(프로세스가 죽으면 EOF 로 자동 해제). `systemd-inhibit` 은 inhibit 호출이 실패해도 exec 자체는 성공하고 곧바로 종료하므로, spawn 후 300ms 동안 `try_wait()` 로 지켜본 뒤에야 lock 을 믿는다. stderr 는 전용 리더 스레드가 상한(4KiB)까지 계속 비운다 — 안 비우면 오래 사는 자식이 파이프 포화로 막히고, 실패 시점에 읽으면 억제 mutex 안에서 블로킹된다. 해제는 stdin 을 닫고 300ms 안에 정상 종료를 확인한 뒤, 안 죽으면 kill 한다. kill·wait 실패는 삼키지 않고 전파해 `held` 를 유지한다 — 자식이 살아 있는데 해제됐다고 기록하면 아무도 다시 알아차리지 못한다. 잡고 있던 자식이 나중에 죽으면 `needs_reapply()` 가 감지한다. 위 시간·크기 값은 §14.4 에 따라 `constants.rs` 의 `SLEEP_INHIBIT_SPAWN_GRACE`·`SLEEP_INHIBIT_POLL_INTERVAL`·`SLEEP_INHIBIT_RELEASE_GRACE`·`SLEEP_INHIBIT_STDERR_CAPTURE_LIMIT` 에 있다.
  - **desired 와 held 는 별개다.** `set` 은 요청을 `desired` 에 기록하고 `reconcile()` 로 실제 상태를 맞춘다. `held` 는 성공한 `apply` 에서만 바뀌므로, 획득 실패는 "안 잡힘"으로 남아 UI 가 거짓말하지 않고 watchdog 이 재시도할 거리가 된다. 해제 실패도 "아직 잡힘"으로 남는다. 커맨드는 요청값이 아니라 `held` 를 돌려준다.
  - **watchdog**: 프론트는 변화만 보고하므로 `keepAwake` 를 켠 채 두면 재확인 기회가 없다. 30초(`constants.rs` 의 `SLEEP_INHIBIT_WATCHDOG_INTERVAL`) 주기 스레드가 `reconcile()` 을 돌려 죽은 억제와 **한 번도 성공하지 못한 획득**을 모두 다시 시도한다(`SleepInhibitor::revalidate`). 앱 setup 에서 기동하고 `set_sleep_inhibit` 도 매번 `ensure_watchdog()` 을 호출한다(멱등) — 한쪽에만 묶으면 spawn 실패가 세션 내내 복구되지 않는다. 아무것도 원하지 않고 잡은 것도 없으면 no-op 이며, `Weak` 참조라 앱이 사라지면 스스로 끝난다.
  - 그 외 플랫폼은 `enabled=true` 요청에 에러를 반환한다.

### 업데이트 채널 설정

릴리스 번호의 증가 수준은 [릴리스 정책](../release-policy.md)과 [ADR-0281](../adr/0281-release-version-change-level.md)을 따른다. 직전 정식 이후 누적 변경 중 호환성 파괴는 major, 호환되는 기능 추가는 minor, 기능 추가 없는 수정은 patch이며, 다음에 서술하는 채널별 버전 문법과 전진성 검증은 별도로 유지한다.

이 설치본이 따라갈 릴리스 계열을 정한다([ADR-0190](../adr/0190-update-release-channels.md), [ADR-0174](../adr/0174-github-signed-desktop-self-update.md) 확장).

```jsonc
{
  "update": {
    // "stable" = 정식 릴리스만, "beta" = 정식보다 먼저 나오는 테스트 릴리스까지
    "channel": "stable"
  }
}
```

- **채널 선택의 SoT 는 디스크의 `settings.json`** 이다. `app_update::current_channel()` 이 확인마다 `load_settings()` 로 다시 읽으므로 저장되지 않은 Settings 초안은 확인에 반영되지 않는다. applyMode 는 `live`.
- **알 수 없는 값은 stable 로 해석한다.** 필드는 `String`(`UpdateSettings`)이라 손으로 넣은 값이 설정 전체를 부분 복구로 떨어뜨리지 않고, 저장 경로에서는 `semantic_validation` 의 `enum_value` 가 `/update/channel` 을 거절한다. 프론트도 같은 규칙(`normalizeUpdateSettings`)을 쓴다 — 오독이 사용자를 테스트 계열로 올리는 방향으로 기울지 않아야 한다.
- **채널을 바꾸는 표면은 데스크톱 Settings ▸ 일반 ▸ 업데이트(`nav-update` → `update-channel-select`)와 Automation 일반 설정 patch 뿐이다.** Remote drawer는 기기 로컬 표시 설정만 쓰므로 host 업데이트 채널을 바꾸지 않고, `/remote/v1/update` snapshot 의 `channel` 을 읽어 표시만 한다. beta 를 고르면 그 자리에서 경고를 띄운다(`update-channel-beta-warning`).
- **배포 대상은 당분간 Windows 설치·자동 업데이트와 Android APK다**([ADR-0240](../adr/0240-windows-android-release-targets.md)). 데스크톱 build job은 Windows x86_64 하나이며 Linux 데스크톱 빌드를 실행하지 않는다. Windows의 WSL 정적 동반 바이너리는 유지한다. 채널 검증은 `windows-x86_64`만 필수로 요구하고, 제공된 모든 플랫폼의 URL·서명·tag 검증은 유지한다. 새 채널에 과거 Linux 바이너리를 섞지 않으므로 중단 기간의 Linux 설치본에는 새 자동 업데이트가 제공되지 않는다. Android 선택 발행·채널 전진 조건은 기존대로다.
- **v2.1.0에는 Ubuntu 설치 패키지만 추가한다**([ADR-0349](../adr/0349-v210-supplemental-ubuntu-deb.md)). 공개 태그에 MCP 초기화 목록의 Linux 타입 명시 패치만 적용해 Ubuntu 22.04 x86_64에서 release 빌드한 deb·checksum·패치·출처 파일을 기존 Release에 첨부한다. Windows asset·`latest.json`·네 채널 파일은 보존하며 Linux updater 플랫폼은 추가하지 않는다. 실행 절차는 [릴리스 정책](../release-policy.md#v210-ubuntu-설치-패키지-추가)에 둔다.
- **채널 매니페스트가 "지금 최신"의 SoT 다.** 앱은 `https://raw.githubusercontent.com/kochul2000/laymux/release-channels/desktop-<channel>.json` 을 확인 시점에 `updater_builder().endpoints()` 로 주입한다(`app_update::channel_updater`). `tauri.conf.json` 의 정적 endpoint 는 stable 채널 파일과 같은 값이며, 채널을 아는 빌드에서는 런타임 주입이 항상 우선한다. GitHub 의 `latest` 지정과 `latest.json` asset 은 채널을 모르는 구버전 앱의 업데이트 경로로 계속 유지한다.
- **버전 계약은 채널별로 다르다.** stable 채널은 매니페스트 `version` 이 정확히 `x.y.z`, beta 채널은 `x.y.z` 또는 `x.y.z-beta.N`(`N >= 1`, 선행 0 금지)만 받는다. `alpha`·`rc`·build metadata 는 두 채널 모두 거절한다. download URL 의 tag(`v?<version>`)와 매니페스트 버전이 같아야 한다는 대조는 그대로다.
- **채널 전환의 경계는 install 수락 시점이다.** `begin_check(channel)` 은 채널이 바뀌면 이전 후보를 지우고, 확인이 끝난 시점에 채널이 또 바뀌었으면 결과를 버린다(`abandon_check` — 답도 실패도 아니므로 `lastError` 를 남기지 않는다). `begin_install(current_channel())` 은 후보가 속한 채널과 현재 채널이 다르면 거절한다. 반대로 수락된 설치는 수락 시점 채널로 완주한다(ADR-0174).
- **채널을 바꿔 저장하면 즉시 1회 확인한다.** `handleSave` 가 `persistSession()` 이후에 `check_app_update` 를 부른다 — 주기 확인은 6시간 뒤이고, 백엔드는 이 저장이 쓴 파일을 읽는다.
- **다운그레이드는 제안하지 않는다.** updater 기본 semver 비교를 유지하므로 beta → stable 로 되돌린 사용자는 정식이 자기 버전을 넘어설 때까지 업데이트가 없다. 이는 오류가 아니라 정상 상태다.
- **beta 는 deb/rpm 설치본에서 거절된다**(`unsupported_channel_install`). updater 는 `{os}-{arch}-{installer}` 가 없으면 맨 `{os}-{arch}`(AppImage) 로 폴백하므로, 그대로 두면 설치 단계에서 형식 오류가 난다. 확인·설치 둘 다 이유를 담은 오류로 거절한다.
- **업데이트 화면(`UpdateSection`)이 버전·채널·동작을 한자리에 모은다.** 현재 버전과 채널(`update-current-version`·`update-current-channel`), 채널 선택, 수동 확인(`update-check-btn`)과 마지막 확인 시각(`update-checked-at`), 발견된 버전의 릴리스 시각(`update-published-at`)·노트·설치(`update-install-btn`), GitHub 릴리스 페이지 링크를 제공한다. 채널은 다른 설정처럼 draft 라 저장해야 적용되고, 확인·설치는 설정이 아니라 action 이므로 즉시 실행된다. 상단 바 action 은 업데이트가 있을 때만 나타나는 설치 전용 버튼이라 수동 확인 수단이 되지 못했다 — 그 공백을 이 화면이 메운다. 프로세스 전역 `lastError` 중 시작·주기·채널 저장·설정 초기화가 일으킨 백그라운드 확인 오류는 Settings 본문에 표시하지 않고, 이 화면에서 사용자가 직접 시작한 확인·설치의 오류만 표시한다. 오류 문자열은 URL처럼 공백 없는 긴 값도 화면 폭 안에서 줄바꿈한다.
- **설정 초기화도 재확인을 건다.** `reset_settings` 는 디스크에 기본값을 쓰고 프론트는 페이지를 다시 로드할 뿐이라 설정 적용 경로를 타지 않는다. 커맨드가 `app_update::schedule_channel_recheck` 로 직접 재확인을 걸어, 프로세스 전역 매니저가 옛 채널과 후보를 들고 있지 않게 한다.
- **설치기를 띄우기 전에 앱이 자기 자식을 정리한다**([ADR-0201](../adr/0201-update-install-releases-child-file-locks.md)). updater 는 설치기를 실행한 뒤 `std::process::exit(0)` 하므로 소멸자가 돌지 않는다. 그래서 install 경로는 `channel_updater_builder(...).on_before_exit(...)` 로 `update_install_guard::release_installer_file_locks` 를 걸고, 그 안에서 `AppState::begin_update_handoff()` 로 데몬 세션 인계를 표시한 뒤 `AppState::terminate_child_processes()`(in-process 레지스트리 PTY + ADR-0102 probe PTY)를 먼저 돌린다. PTY 데몬 세션은 끝내지 않고 업데이트된 GUI가 재결합하도록 남긴다. 데몬은 설치기가 이름으로 끝내지 않는 `laymux-pty-daemon.exe` 사본으로 실행되고 설치 디렉터리의 파일을 쥐지 않는다([ADR-0308](../adr/0308-pty-daemon-generations-across-updates.md)). 설치가 실패하면 인계 표시를 지운다. Windows 는 이어서 설치 디렉터리의 `*.exe`/`*.dll` 중 이 프로세스가 스스로 매핑한 이미지를 뺀 전부가 쓰기로 열릴 때까지 최대 `UPDATE_INSTALL_LOCK_RELEASE_TIMEOUT_MS` 를 기다린다. 자기 실행 파일과, 이 프로세스가 PTY 를 직접 만든 적이 있으면 `conpty.dll` 이 매핑돼 있다. 이들은 프로세스가 끝나야 풀리므로 기다려도 쓰기로 열리지 않는다. 대기 대상이 되는 이유는 자식이다 — 번들 ConPTY 런타임(ADR-0066/0067)의 `OpenConsole.exe` 는 터미널이 살아 있는 동안 매핑돼 있어 설치기가 공유 위반으로 실패한다. 판정은 프로세스 열거가 아니라 설치기가 실제로 겪는 조건(쓰기 열기)이며, 상한을 넘겨도 경고만 남기고 설치는 진행한다.

#### Android 채널 매니페스트

Android 앱은 같은 브랜치의 별도 파일로 자기 채널을 따라가며, 설치는 하지 않고 릴리스 페이지로 넘긴다([ADR-0223](../adr/0223-android-release-advances-only-with-apk.md)).

```jsonc
// release-channels 브랜치의 android-stable.json / android-beta.json
{
  "version": "0.11.1",                    // 발행 버전. stable 파일은 x.y.z 만
  "versionCode": 110019,                  // ADR-0190 인코딩 결과
  "releaseUrl": "https://github.com/kochul2000/laymux/releases/tag/v0.11.1",
  "apkUrl": ".../releases/download/v0.11.1/Laymux-Android-0.11.1.apk",
  "apkSha256Url": ".../Laymux-Android-0.11.1.apk.sha256",
  "pubDate": "2026-08-24T00:00:00Z"       // 릴리스의 publishedAt
}
```

- **내용은 전부 실제 APK를 발행한 tag 에서 파생한다.** `scripts/release/android-channel-manifest.mjs` 의 `buildAndroidChannelManifest` 가 만들고 `validateAndroidChannelManifest` 가 커밋 전에 검증한다(버전↔tag, versionCode↔인코딩, 세 URL↔저장소·tag·asset 이름, `pubDate` 파싱). 릴리스 job 이 손으로 채우는 필드는 없다.
- **Android 채널은 APK를 발행할 때만 전진한다.** release dispatch의 `publish_android`는 기본 false다. false이면 Android job을 skip하고 `planReleaseChannelWrites`가 Android 쓰기를 빈 배열로 계산해 두 Android 파일을 그대로 둔다. true이면 기존 서명·단위 테스트·release build·signer fingerprint 검증이 모두 publish gate다. false인데 현재 Android 채널 tag 이후 `app/src/main`·Gradle release 설정·ProGuard·wrapper 입력이 바뀌었으면 prepare가 draft 생성 전에 거절한다.
- **네 파일은 한 트리 커밋에 보존한다.** `publish-channel-commit.sh`가 트리를 통째로 만들기 때문에 채널 job은 네 파일을 모두 내려받는다. Android 미발행 릴리스의 커밋에서는 desktop 파일만 전진하고 Android 파일 내용은 변하지 않는다. 부트스트랩 job은 `desktop-stable.json`과 `android-stable.json`이 모두 있을 때만 시딩을 건너뛰며, 복구할 때는 최신 desktop stable과 올바른 APK asset이 있는 최신 Android stable tag를 독립적으로 사용한다.
- **미변경 APK는 빌드 없이 재첨부한다.** prepare의 기존 Android 입력 변경 검사가 통과하면 같은 원본 매니페스트를 `reuse-android-apk.mjs`에 전달해 APK·체크섬을 원래 이름과 바이트로 새 릴리스에 복사한다([ADR-0367](../adr/0367-reuse-unchanged-android-apk-assets.md)). 원본 JSON과 릴리스 설명은 실제 Android 버전·원본 URL·SHA-256을 표시한다. 체크섬 실패·동명 다른 내용은 발행을 막는다. Android 채널·versionCode와 실제 새 APK 빌드의 서명 게이트는 유지하며, bootstrap의 태그와 정확히 일치하는 APK 파일명 검사에는 복사본이 포함되지 않는다.
- **클라이언트가 다시 검사한다.** `AndroidUpdateManifests.parse` 가 채널별 버전 문법(stable 은 `x.y.z` 만)과 `releaseUrl` 문법(`https://github.com/kochul2000/laymux/releases/tag/` + `v?<version>`, 경로·질의 추가 금지)을 확인하고, 어긋나면 후보 대신 확인 오류를 남긴다. `apkUrl`·`apkSha256Url` 은 이 클라이언트가 읽지 않으므로 없어도 통과한다.
- **채널 SoT 는 기기-로컬**(`SharedPreferencesUpdateStore`, 기본 stable, 알 수 없는 값은 stable)이며 데스크톱 `settings.json` 을 상속하지 않는다. 채널 변경은 즉시 1회 확인을 트리거하고, 확인 중 채널이 바뀌면 옛 채널의 응답은 버린다.
- **확인 주기는 6시간**(`UpdateSchedule`), 트리거는 `onStart` 와 설정 섹션의 수동 확인(throttle 무시)뿐이다. 실패는 확인 시각을 갱신하지 않는다. debug 빌드와 파싱 불가 `versionName` 은 비활성이며, 실기 검증은 `LAYMUX_ANDROID_UPDATE_CHECK=1` 빌드와 `laymux.previewUpdateBanner` intent extra 로 한다.
- **표면은 배너와 연결 설정의 업데이트 섹션**이다(`presentUpdateBanner`·`presentUpdateSection`). 배너는 Remote 표면에서 숨고, 닫기는 그 버전만 침묵하며, 확인 오류는 배너로 올리지 않는다.

### 종료 시 동작(kill-on-exit) 설정

PC 명시적 창 닫기는 `exit.confirmBeforeExit: boolean`(기본 true, 생략 시 true)에 따라 종료 준비 전에 확인한다([ADR-0372](../adr/0372-desktop-exit-confirmation.md)). Settings → 터미널 → 종료 시 동작에서 변경한다. 취소·Escape는 종료 준비를 시작하지 않는다. ‘다시 보지 않기’를 체크하고 종료를 확정하면 snapshot 저장·적용 경로로 이 설정을 false로 저장한 후 기존 종료를 진행한다. 저장 실패는 확인 창에 오류로 표시하고 종료하지 않는다. 업데이트·복구 재시작과 Remote·Android에는 이 확인을 적용하지 않는다. dev `POST /api/v1/ui/lifecycle`의 `action: request-close | cancel-close | confirm-close`, `dontShowAgain?: boolean`으로 실제 창 닫기 요청과 확인을 검증한다. release는 기존처럼 403이다.

앱 종료 시 실행 중인 터미널 작업을 정리하는 동작을 제어한다(issue #451, [ADR-0048](../adr/0048-kill-terminals-on-exit.md)). 켜면 창이 닫히는 흐름에서 모든 터미널에 Ctrl+C(ETX, `0x03`)를 여러 번 보낸다. 목적은 (A) cron/agent 등 장기 실행 작업을 우아하게 종료하고, (B) Claude Code·Codex 가 `--resume <session-id>` 힌트를 스크롤백에 출력하도록 유도하는 것이다. 출력된 힌트는 사용자 가시 기록으로 스크롤백 캐시에 남는다. 자동 복원에 쓰는 식별자는 이 텍스트를 파싱하지 않고 같은 저장 시점에 Claude session metadata 또는 Codex rollout metadata에서 별도로 조회한다(위 agent 설정, [data-flow.md §13](./data-flow.md#13-session-persistence--cache)).

```jsonc
{
  "exit": {
    "interruptTerminals": false,  // 종료 시 모든 터미널에 Ctrl+C 전송. 기본값: 꺼짐(opt-in, 파괴적)
    "interruptRounds": 3,         // 터미널당 Ctrl+C 전송 횟수. 1~10 으로 clamp
    "settleMs": 700               // 마지막 Ctrl+C 이후 창을 닫기 전 대기(ms). 0~10000 으로 clamp
  }
}
```

조율은 **프론트엔드 종료 흐름**이 담당한다([ADR-0048](../adr/0048-kill-terminals-on-exit.md)). `saveBeforeClose()` 는 스크롤백을 직렬화하기 **전에** `interruptTerminalsOnExit()`(`ui/src/lib/interrupt-terminals-on-exit.ts`)를 먼저 await 하므로, 세션 ID 가 캐시에 담긴다. 인터럽트는 종료 전용 커맨드 `interrupt_terminal_on_exit` 로 `0x03` 을 PTY FIFO 에 바로 써서 ConPTY/line discipline 이 포그라운드 앱에 실제 Ctrl+C 를 전달한다. 일반 `write_to_terminal`(`HumanControlOrigin::Local`) 경로는 원격 제어 lease/claim 활성 시 거부되므로, 종료 인터럽트는 owner 게이트를 우회하는 이 전용 경로(ETX 전용)를 쓴다. 특정 앱을 감지하지 않고 열린 모든 터미널에 보내며(유휴 셸에는 무해), 개별 write 실패는 나머지 인터럽트를 막지 않는다. Ctrl+C 사이 간격은 설정이 아니라 상수(120ms)다. Rust 는 `settings.exit` 스키마·기본값·범위 검증(applyMode `live`)만 소유하고 실제 인터럽트 실행에는 관여하지 않는다.

### 터미널 클리어

Ctrl+Alt+L(및 워크스페이스 행의 빗자루 버튼, `POST /api/v1/workspaces/{id}/clear`)은 한 워크스페이스의 `TerminalView` pane 전부에 Ctrl+L 키 입력 하나를 그대로 뿌린다(issue #726, [ADR-0137](../adr/0137-workspace-clear-ctrl-l-broadcast.md)) — pane마다 손으로 Ctrl+L을 누르는 것과 동일하고, 설정 항목은 없다.

Alt+L(`pane.clearTerminal`), terminal pane 컨트롤 바의 빗자루 버튼, `POST /api/v1/panes/{paneId}/clear`는 대상 terminal pane 하나에 activity별 실제 클리어를 적용한다([ADR-0158](../adr/0158-activity-aware-single-pane-clear.md)). 단축키는 포커스된 pane을, 버튼과 Automation은 명시한 pane을 대상으로 한다. shell은 `paneClear.shellCommand`, Claude·Codex·Grok은 `/clear`를 제출한다. 등록되지 않은 interactive app은 문자열을 잘못 입력하지 않도록 skip한다. 격자와 dock pane을 모두 지원하고, 비터미널 pane의 단축키는 no-op, Automation 호출은 오류다.

```jsonc
{
  "paneClear": {
    "shellCommand": "clear",      // cmd.exe는 "cls"
    "busyPolicy": "skip",         // "skip" | "interrupt" | "restart"
    "interruptRounds": 2,          // 1..10
    "settleMs": 400                // 0..10000
  }
}
```

`skip`은 busy pane을 그대로 두고, `interrupt`는 raw Ctrl+C를 `interruptRounds`회 보낸 뒤 `settleMs`를 기다려 실제 클리어 입력을 제출하며, `restart`는 새 PTY를 요청한다. 기본 `skip`만 비파괴적이다. Automation은 bridge 5초 예산 안에서 대기를 cap하고 응답의 `waitCapped`·`interruptRounds`·`settleMs`에 실제 적용값을 싣는다.

세션이 아직 없는 pane(`notReady`)은 건너뛴다. 쓰기가 거부된 pane(원격이 제어 lease를 쥐고 있거나 PTY가 이미 죽은 경우)은 결과의 `failed`에 담긴다. 워크스페이스 브로드캐스트에서는 dock을 제외하지만, 단일 pane 실제 클리어는 사용자가 직접 가리킨 dock terminal도 대상으로 삼는다.

### CWD 동기화 기본값

위치(workspace/dock)별로 CWD sync의 send/receive 기본값을 설정한다. 프로파일별 오버라이드도 지원한다.

**해상도 우선순위** (높은 순):
1. 개별 프로파일 `syncCwd`
2. `profileDefaults.syncCwd`
3. 위치별 `syncCwdDefaults` (workspace / dock)

값이 `"default"`이면 다음 단계로 위임한다.

```jsonc
{
  "syncCwdDefaults": {
    "workspace": { "send": false, "receive": false },  // 기본값
    "dock": { "send": false, "receive": false }        // 기본값
  },
  "profileDefaults": {
    "syncCwd": "default"    // "default" | { "send": bool, "receive": bool }
  },
  "profiles": [
    { "name": "WSL", "syncCwd": "default" },
    { "name": "Monitor", "syncCwd": { "send": false, "receive": false } }
  ]
}
```

per-pane `cwdSend`/`cwdReceive` 오버라이드는 cascade 결과보다 우선한다.

### CWD 전파 가드: 소스 activity 조건

OSC 7은 일부 셸(예: PowerShell의 `prompt` 함수)이 프롬프트가 재렌더될 때마다 재발행한다. 이 경우 interactive TUI 앱(OpenAI Codex, Claude Code, vim 등)이 활성 상태에서도 OSC 7이 흘러나올 수 있다. 또한 비대화형 명령이 실행 중일 때(`Running`)도 명령 자체가 OSC 7을 발행할 수 있다. 두 경우 모두 사용자가 직접 실행한 `cd`의 결과가 아니므로 그룹 터미널로 전파하지 않는다.

**가드는 OSC 유래 CWD 에만 적용된다.** `session.cwd` 를 채우는 경로는 둘이다: ① PTY 스폰 시점 시딩(아래), ② 가드를 통과한 OSC 7 / OSC 9;9. 가드는 "이 OSC 가 사용자 의도의 `cd` 인가" 를 판정하므로, 우리가 방금 지정한 스폰 시작 디렉터리에는 적용되지 않는다.

**스폰 시점 CWD 시딩 ([ADR-0130](../adr/0130-spawn-time-cwd-seed.md)).** `spawn_pty_for_generation` 은 시작 디렉터리를 한 번 계획(`plan_start_dir`)해 명령에 적용하고, **실제로 적용된** 디렉터리를 `SpawnedPty.resolved_cwd` 로 돌려준다(`wsl --cd <dir>` 의 인자 또는 자식 프로세스 OS 작업 디렉터리, 정규형은 `normalize_wsl_path`). `create_terminal_session` 이 이 값을 `session.cwd` 에 시딩하고 create 응답의 `cwd` 필드로도 실어 보내므로, 프론트 스토어는 이벤트 없이 같은 값을 받는다(`TerminalView` → `updateInstanceInfo({cwd})`). 시작 디렉터리가 없거나 존재하지 않아 적용을 건너뛴 경우에는 시딩하지 않는다 — 자식은 상속된 CWD 에서 시작하므로 요청값은 거짓이 된다. 이 시딩이 없으면 세션 복원으로 곧바로 `claude --resume` / `codex resume` 을 실행한 pane 은 첫 바이트부터 `InteractiveApp` 이라 수용되는 OSC 7 을 영구히 발행하지 못하고, `GitHubView`·`propagate_cwd_once`·MCP 요약이 모두 디렉터리를 모른 상태로 남는다.

`do_sync_cwd`는 다음 순서로 가드를 통과해야만 전파를 진행한다:

1. `is_propagated` — 최근 전파된 터미널(에코 루프)인지
2. **소스 activity가 `Shell`인지** (= `Running` 또는 `InteractiveApp`이 아닌지)
3. `cwd_send` 플래그가 켜져 있는지
4. 대상 필터링(`cwd_receive`, 대상 activity, Claude 모드, 동일 CWD 중복)

2번 가드는 `detect_terminal_state_for_control`(= activity + 영구 추적 `known_claude_terminals`/`known_codex_terminals` + grace/exit cache + PTY process-tree registry + authoritative ring 건강성)이 `TerminalActivity::Shell`인 경우에만 통과한다. `detect_terminal_activity`만으로는 Codex 스피너(브레일 문자) 타이틀이나 Claude Code 작업 타이틀처럼 `INTERACTIVE_APP_PATTERNS`에 직접 매칭되지 않는 상태를 놓치므로, 반드시 영구 추적을 경유한다. 표시용 detector는 degraded fallback을 유지하지만 strict detector는 ring과 activity cache·PTY registry를 detection 전후에 검사한다. 이들 mutex poison은 `Shell`로 축소하지 않고 자동 IPC에서는 로컬 CWD 갱신과 전파를 명시적으로 차단하며, 오류를 반환할 수 있는 경로는 그대로 전파한다. 가드가 차단 판정하면 session.cwd 로컬 업데이트도 건너뛴다(스테일/실행 중 값을 후속 전파가 재사용하지 못하도록). `Shell`만 신뢰하는 이유는, OSC 7이 사용자 의도의 `cd`를 반영하는 시점은 셸이 프롬프트를 다시 그린 직후 — 즉 `OSC 133;D` 이후 — 뿐이기 때문이다.

**대상 필터링 (`filter_targets_not_busy`)**도 동일한 strict control detector로 판정한다 (#239). terminals/output registry 또는 개별 ring poison이면 전체 대상을 idle로 복원하지 않고 전파 자체를 오류로 중단한다:

| 대상 activity | 처리 |
|---|---|
| `InteractiveApp { name: "Claude" }` | `claude.syncCwd`에 따름 — `skip`이면 제외, `command`이면 idle일 때만 `! cd '/path'` 주입 |
| `InteractiveApp { name: other }` (vim/codex/nvim...) | 제외 — `LX_PROPAGATED=1 cd`가 TUI 입력 버퍼에 타이핑되는 것을 방지 |
| `Running` | 제외 — 명령 실행 중 |
| `Shell` | 포함 — `cd` 전파 |

기존에는 대상 판정을 `is_claude_terminal_from_buffer` + `is_terminal_at_prompt_from_buffer` 조합으로 수행했지만, Claude 타이틀이 스캔 윈도우를 벗어나거나 `known_claude_terminals` 등록이 지연되면 누락이 발생했다. `detect_terminal_state`로 통일하여 모든 감지 경로(제목 패턴, 영구 추적, 전체 버퍼 스캔)가 한 곳에서 평가된다.

#### 1회성 CWD 전파 (`force` 경로, issue #293)

`do_sync_cwd`는 `force: bool` 인자를 받는다. 평소 동기화를 꺼둔 file explorer/viewer 등을 *지금 이 순간의* CWD로 한 번만 따라오게 만드는 것이 목적이다.

프론트 진입점은 두 가지로, 모두 `propagateCwdOnceForPane()`(`ui/src/lib/propagate-cwd-once.ts`) 한 경로를 거친다 (issue #324): ① 컨트롤 패널의 "Propagate CWD once" 버튼(좌측, pane 번호 배지 우측), ② `pane.propagateCwdOnce` 키바인딩(기본 `Ctrl+Alt+P`, 포커스 pane 대상 — Settings Keybindings UI에서 재바인딩 가능).

**소스가 무엇이냐에 따라 트리거 경로가 갈린다 (issue #293 리뷰 반영):**

- **TerminalView 소스** — 컨트롤 패널 버튼이 `propagate_cwd_once` 커맨드를 `terminal-${paneId}`로 호출 → `do_sync_cwd(force=true)`. 터미널은 PTY 세션이 있어 `session.cwd`를 백엔드가 안다.
- **FileExplorerView 소스** — file explorer는 PTY 세션이 없어 `propagate_cwd_once`가 `Session not found`로 실패한다(무음 no-op이었던 버그). 따라서 버튼은 백엔드 커맨드를 호출하지 않고, 프론트 요청 버스(`cwd-propagate-store`)를 통해 `FileExplorerView`가 자신이 아는 `currentCwd`로 `handleLxMessage({action:"sync-cwd", force:true})`를 직접 디스패치한다. `LxMessage::SyncCwd`는 `force: bool` 필드를 받는다(`lx` CLI는 항상 false).

`force=true`는 **소스 측 게이트만 우회**한다 — 위 가드 목록의 1(에코 루프), 2(소스 activity=Shell), 3(`cwd_send`). 즉 사용자가 직접 누른 명시적 의도이므로, 소스 측 자동 전파의 노이즈 차단 게이트는 적용하지 않는다.

**대상 측 게이트는 `force` 여부와 무관하게 항상 유지한다.** 여기에는 `filter_targets_not_busy`(`Running`/`InteractiveApp` 제외 — 입력 버퍼 오염 방지), `filter_targets_needing_cd`(동일 CWD 중복 제외), 그리고 **`filter_targets_cwd_receive`(각 대상의 `cwd_receive` 의사 존중)**가 포함된다. `cwd_receive`는 그 pane(특히 dock pane)이 "나는 CWD를 받지 않겠다"고 선언한 것이므로 force 1회 전파라도 존중해야 한다(**issue #375**). 옛 동작(issue #293)은 force 시 `cwd_receive` 필터를 우회했으나, dock 등 receive=off pane에도 강제 전파해 사용자 의사를 무시하는 버그가 되었다. 이제 force/non-force가 동일한 대상 필터 경로(`filter_targets_cwd_receive`)를 거친다.

**대상이 file explorer일 때의 추종(프론트 경로).** file explorer의 CWD 추종은 백엔드 `cd` 주입이 아니라 순수 프론트 경로다. `FileExplorerView`는 이벤트 리스너를 항상 등록하되 두 이벤트 모두 자신의 `cwdReceive` 게이트 뒤에서 처리한다: ① `terminal-cwd-changed`(일반 OSC 변경)는 `cwdReceive on` + 소스 `cwdSend !== false`일 때만 추종, ② `sync-cwd` 페이로드의 `force === true`이고 `groupId`가 자신의 syncGroup과 같으면 추종하되 **`cwdReceive`가 off면 force라도 무시**한다(백엔드 `filter_targets_cwd_receive`와 동일한 정책 — issue #375). `do_sync_cwd`는 `EVENT_SYNC_CWD` 페이로드에 `force`를 실어 보낸다.

`propagate_cwd_once`는 소스 터미널의 `session.cwd`가 비어 있으면(스폰 시딩도 OSC 7도 없음) no-op으로 `Ok`를 돌려준다. 세션 자체가 없으면(`file-explorer-${paneId}`) `resolve_propagate_source`가 `Err`를 반환하므로, file explorer 소스는 위 프론트 경로로만 전파한다.

**상태 갱신·이벤트 대상 = `arrived` = `written ∪ already_at_cwd` (3차 리뷰 P1, issue #296).** `do_sync_cwd`가 backend `session.cwd`를 갱신하고 `EVENT_SYNC_CWD.targets`에 싣는 집합은 "실제로 목적 CWD에 도착이 보장된 대상(`arrived`)"이다:

이 전체 경로는 하나의 session mutation permit을 보유한다. 대상 PTY의 `cd` write가 반환된 시점이 끝이 아니라, `mark_propagated`, `session.cwd` 갱신과 `EVENT_SYNC_CWD` 발행까지 완료돼야 permit을 놓는다. 따라서 update finalization은 승인된 CWD 전파의 후반 상태 갱신을 drain하기 전에 checkpoint하지 않는다([ADR-0222](../adr/0222-agent-session-checkpoint-coordinator.md)).

- `written` — `write_cd_to_group_terminals`가 **실제로 `cd`를 주입(write 성공)한 대상**. 이 함수는 ① PTY 핸들이 없는 대상(`file-explorer-*`처럼 백엔드 세션이 없는 경우), ② 대상 프로파일로 경로 변환이 불가능한 대상(예: file explorer의 순수 Linux `/home/...` 경로 → distro 미상의 PowerShell 대상 → `convert_path_for_target_with_distro` == `None`)을 조용히 스킵하고, 그 둘을 반환 집합에서 제외한다.
- `already_at_cwd` — `filter_targets_needing_cd`가 "이미 같은 CWD"라 제외한 대상(`idle_targets − target_terminals`). 새 `cd`는 안 나갔지만 이미 그 경로에 있으므로 도착 상태.

`mark_propagated`(에코 가드)는 실제로 새 `cd`를 주입한 `written`에만 적용한다(`already_at_cwd`는 새 명령을 안 보냈으므로 에코될 것이 없다).

이전(2차 리뷰)에는 도착 집합을 `idle_targets` 전체로 잡았는데, 이는 "idle이면 `cd`가 항상 도착한다"는 잘못된 전제였다. PTY 부재·경로 변환 실패로 실제 `cd`가 안 나간 대상을 도착으로 오기록하면, 그 대상이 같은 경로로 재시도해도 `filter_targets_needing_cd`가 "이미 동일 CWD"로 보고 `cd`를 영구히 건너뛴다. busy(`Running`/`InteractiveApp`)로 `filter_targets_not_busy`에서 제외된 대상은 애초에 `idle_targets`에 들지 않아 도착 집합에서 자동 제외된다. `FileExplorer(WSL/순수 Linux 경로) → PowerShell` 변환 불가는 "미적용 → 상태 미갱신 → 재시도 가능"으로 처리한다(distro를 프론트에서 넘기는 enhancement는 별도 범위).

**터미널 이동과 동기화 그룹.** 그룹 변경 시 카탈로그와 멤버십을 같은 임계 구역에서 갱신한다(락 순서 `terminals` → `sync_groups`). PTY 설치 전에 도착한 변경은 설치 시 적용한다. OSC와 `lx`의 기본 전파 대상은 실행 중인 터미널의 현재 그룹에서 구하며, 이미 열린 셸의 환경 변수에 남은 그룹 ID는 사용하지 않는다. 등록된 터미널이 없는 파일 탐색기 등은 호출자가 지정한 그룹을 사용한다. 명시적 대상 그룹과 전체 전파는 기존 계약을 따른다.

---

## 12. Automation API

외부 도구(Claude Code CLI 등)가 IDE를 프로그래밍 방식으로 제어할 수 있는 HTTP REST API.

### 12.1 아키텍처

```
[External Tool (curl)]
    │  HTTP request
    ▼
[Rust axum HTTP Server :19280]
    │
    ├─ Backend-only (터미널 write/output)
    │   → AppState 직접 접근
    │
    └─ Frontend 상태 필요 (워크스페이스, 그리드, 독)
        │  app.emit("automation-request")
        ▼
    [useAutomationBridge hook]
        │  Zustand store 조회/액션 실행
        │  invoke("automation_response")
        ▼
    [oneshot channel → HTTP response]
```

**브리지 리스너는 핸들러 세대에 묶인다.** `useAutomationBridge` 의 effect 는 dispatch 함수(`handleAsyncAutomationRequest`) identity 를 의존성으로 갖는다. 프로덕션 번들에서는 모듈이 한 번만 평가되므로 앱 수명 동안 등록 1회다. Vite dev 에서는 이 hook 모듈이 hook 외 함수도 export 해 React Fast Refresh 경계가 아니므로, 이 모듈이나 그 import(스토어 포함)를 고치면 교체가 `App.tsx` 까지 전파되고 App 은 **remount 없이 re-render** 된다. 의존성이 `[]` 이면 effect 가 다시 돌지 않아 최초 모듈 인스턴스의 리스너가 계속 응답하고, 앱이 이미 버린 모듈 그래프의 store singleton 을 읽는다 — HTTP 는 `200` 을 내므로 조용히 stale 한 값(예: `activity`)이 에이전트에게 전달된다(issue #771). dispatch identity 를 의존성으로 두면 구독이 항상 최신 세대를 따라간다.

**브리지 마감은 요청에 실려 간다.** `bridge_request`는 event emit 직전에 monotonic absolute deadline과 wall-clock `deadlineMs`를 같은 5초(`FRONTEND_RESPONSE_TIMEOUT`) 예산으로 잡고, emit 뒤 새 timeout을 시작하지 않고 그 absolute deadline까지만 기다린다. 초과 시 `504 Frontend response timeout`을 낸다. 같은 시각을 프론트도 알아야 하므로 `automation-request` payload에 `emittedAtMs`·`deadlineMs`를 함께 싣는다([ADR-0080](../adr/0080-output-backlog-coalescing-and-out-of-band-frontend-vitals.md)).

- 마감을 넘긴 **query** 는 계산하지 않고 `Frontend request expired` 로 즉시 거절한다 — 답이 닿을 상대가 없으므로 계산은 이미 밀린 메인 스레드의 시간만 빼앗고, 클라이언트 재시도가 같은 큐 뒤에 죽은 일감을 더 쌓는다.
- 마감을 넘긴 **action** 은 그대로 실행한다 — 부수효과는 여전히 호출자가 요청한 것이며, 조용히 버리면 "느린 resize" 가 "일어나지 않은 resize" 가 된다.
- 두 경우 모두 HTTP 호출자는 이미 `504` 를 받은 뒤이므로 **외부 계약은 바뀌지 않는다.**
- 프론트는 response IPC가 resolve된 뒤에만 `responsesSent`를 세고 IPC 거절은 `responsesFailed`로 센다. Rust도 map에서 sender를 찾은 것만으로 성공이라 하지 않고 oneshot send가 성공한 뒤 `responsesMatched`를 센다. receiver가 이미 없거나 send가 실패한 응답은 `responsesOrphaned`로 세고 누적 총계와 함께 경고 로그를 남긴다.

**프론트가 멈췄을 때 읽는 창구**: `GET /api/v1/diagnostics/frontend`. 이 라우트만은 브리지를 거치지 않고 Rust 상태에서 바로 서빙하므로, 다른 모든 프론트 경유 endpoint가 `Frontend response timeout`을 내는 동안에도 답한다. App-level bridge hook이 항상 켜진 250 ms self-rescheduling probe를 소유하고, 1초마다 또는 500 ms 이상 늦은 tick 직후 자기 vitals를 `report_frontend_health`로 밀어 넣는다. 첫 report 전에는 `frontend`와 report 시각/나이가 `null`이다. Rust health mutex 오류는 “아직 report 없음”으로 위장하지 않고 JSON HTTP 500으로 반환한다. 정상 응답은 이렇게 읽는다.

```jsonc
{
  "nowMs": 1780000000000,
  "lastReportAgeMs": 37421,   // null = 프론트가 아직 한 번도 보고하지 않음
  "lastReportAtMs": 1779999962579,
  "bridge": {                 // Rust 쪽 카운터
    "requestsEmitted": 128, "responsesMatched": 91,
    "responsesOrphaned": 12, "requestTimeouts": 37, "requestDisconnects": 0
  },
  "terminalOutput": [{       // Rust generation-local v3 transport/credit 상태
    "terminalId": "terminal-pane-xxxx", "generation": 7,
    "desktopOutputState": "backpressured", "reason": null,
    "leaseToken": "opaque", "parsedAck": 524288, "writeSeq": 524289,
    "ringStartSeq": 0, "ringEndSeq": 524289,
    "deliveryObservedSeq": 524289, "pendingDeliveryBytes": 1,
    "activeGrantId": null, "receiptSlot": null
  }],
  "frontend": {               // 프론트가 마지막에 보고한 내용(null 가능)
    "sentAtMs": 1779999962500,
    "probeLagMs": 0, "probeLagMaxMs": 41230, "stalls": 3,
    "bridge": { "requestsReceived": 128, "responsesSent": 91,
                "responsesFailed": 1,
                "queriesDroppedExpired": 25, "actionsRunAfterDeadline": 2,
                "maxDeliveryLagMs": 40980 },
    "pipeline": { "terminal-pane-xxxx": {
      "deltaEvents": 12000, "segmentsIn": 12000,
      "writeRequests": 11980, "xtermWrites": 340,
      "writeQueueMaxBytes": 248320, "xtermParseMaxMs": 18,
      "visibleWaitCount": 340, "visibleWaitTotalMs": 900, "visibleWaitMaxMs": 20,
      "checkpointWaitCount": 400, "checkpointWaitTotalMs": 810, "checkpointWaitMaxMs": 18,
      "workerRoundTripCount": 400, "workerRoundTripTotalMs": 605, "workerRoundTripMaxMs": 12,
      "writeCallbackFailures": 0, "writeCallbackRefreshFailures": 0, "…": 0
    } },
    "inputDelivery": { "terminal-pane-xxxx": {
      "attempts": 12, "succeeded": 11, "failed": 1,
      "attemptedBytes": 24, "succeededBytes": 23, "failedBytes": 1
    } },
    "inputEcho": {
      "samples": 812, "slow": 2, "abandoned": 1, "pending": 0,
      "p95Ms": 31, "ownP50Ms": 9, "ownP95Ms": 22, "ownMaxMs": 410, "ptyP95Ms": 12
    },
    "terminalOutputV3": { "terminal-pane-xxxx": {
      "state": "active", "reason": null, "generation": 7,
      "leaseToken": "opaque", "attachEpoch": 2,
      "snapshotSeq": 0, "admittedSeq": 524289, "parsedSeq": 524288,
      "nextEnvelopeId": 42, "activeGrantId": null
    } }
  }
}
```

개발 빌드의 `pipeline`은 화면·체크포인트가 각각 파싱 차례를 요청한 뒤 승인받기까지(`visibleWait`·`checkpointWait`)와 체크포인트 바이트를 Worker에 전송해 파싱 성공 응답을 받기까지(`workerRoundTrip`)를 분리한다. 즉시 이어가는 체크포인트 조각은 승인 대기 0으로 센다. 각 단계의 횟수(`Count`)·누적 밀리초(`TotalMs`)는 두 보고의 차로 비교하고, 최장 밀리초(`MaxMs`)는 세션 기준이다. 여러 터미널의 대기 구간은 겹치며 합계는 실제 경과 시간과 다르다. 릴리스 빌드에서는 이 항목을 수집하거나 전송하지 않는다.

`inputEcho`는 사람 입력 뒤 첫 출력이 그려지기까지의 지연이다([ADR-0413](../adr/0413-terminal-input-echo-latency-record.md)). `samples`·`slow`·`abandoned`는 WebView가 시작된 뒤의 누계, `pending`은 출력을 기다리는 표본의 수, 나머지는 아직 요약 줄로 남기지 않은 구간의 분포(ms)다. `own`은 프로그램이 답하는 데 쓴 시간을 뺀 값이다.

내부 `report_frontend_health`의 선택적 `render` 집계는 Rust가 보고 도착 시 분리한다. `terminals`·`visibleTerminals`·`webglLosses60s` 수치는 [ADR-0397](../adr/0397-render-incident-history.md)의 로컬 사건 기록에만 사용하며 Automation 응답에 추가하지 않는다. 새 보고를 기다리거나 브리지를 거치지 않는다.

마지막 report의 **도착 시각**은 진단 밖에서 한 곳만 읽는다. Windows GUI는 WebView2가 renderer 무응답을 보고했을 때 이 시각부터 30초 넘게 report가 없었으면 GUI를 다시 시작한다([ADR-0336](../adr/0336-webview2-process-failure-gui-restart.md), [data-flow.md §13.9](data-flow.md#139-webview2-프로세스-실패-복구-windows)). report 내용은 어떤 제어 경로도 읽지 않는다.

판정 순서는 `lastReportAgeMs` 먼저다 — **큰 값이면 WebView 메인 스레드 자체가 멈춘 것**이고, **작은 값 옆에서 `bridge.requestTimeouts`만 오르면** 스레드는 살아 있고 `automation-request` 이벤트가 큐에 밀린 것이다. `terminalOutput[]`은 WebView를 거치지 않고 현재 Rust `TerminalOutputSession`에서 합성한 backend SoT라 프론트가 멈춰도 `healthy | backpressured | failStopped`, reason, generation/token, parsed/write/ring/delivery bounds, active grant와 receipt slot을 읽을 수 있다. `frontend.terminalOutputV3`는 마지막 health report가 전달한 mount-local surface identity/frontier이므로 report age와 함께 읽고 backend 상태를 대체하지 않는다. 두 쪽 모두 terminal payload bytes를 담지 않는다. 프론트의 `responsesSent`는 Rust가 IPC command를 받아들였다는 뜻이고 실제 HTTP waiter와의 결합은 Rust의 `responsesMatched`/`responsesOrphaned`가 구분한다. `writeBackpressure`는 xterm이 아직 받아들이지 않은 batch를 같은 byte로 재시도한 횟수이고, `writeCallbackFailures`와 source/stage별 하위 카운터는 xterm이 이미 받아들인 byte 뒤 embedder 완료 작업의 실패다. 후자는 sequence gap이 아니며 callback에서 절대 재시도하지 않는다([ADR-0084](../adr/0084-desktop-terminal-output-parsed-credit.md)). `frontend.inputDelivery`는 human raw input의 한 번 제출과 IPC completion만 기록한다. 실패는 backend 미수락의 증명이 아니므로 counter나 health report가 retry/recovery 결정을 만들지 않으며 payload는 절대 포함하지 않는다([ADR-0096](../adr/0096-terminal-human-input-write-failure-observability.md)). `frontend.pipeline`과 v3 terminal state의 나머지 terminal별 의미는 [data-flow.md §8.8](data-flow.md)이 소유한다. 응답은 identity·상태·카운터·지연·sequence 수치뿐이며 터미널 바이트·경로·설정을 담지 않고, 기존 IP allowlist 아래 있다.

### 12.2 포트 규칙

**고정 포트**: release = `19280`, dev = `19281`. 각 빌드 타입은 하나의 인스턴스만 실행 가능하며, 포트 충돌 시 시작 실패한다.

**서버 실패 복구**([ADR-0374](../adr/0374-mcp-server-failure-recovery.md)): `AppState.automation_server`가 공유 HTTP 리스너(MCP·Automation·Remote)의 `starting | running | failed`, 오류·포트·revision과 실행 핸들을 소유한다. 초기 bind 실패와 serve task 종료(오류·panic·취소)를 데스크톱 상단 알림으로 표시한다. `get_automation_server_status` 네이티브 IPC를 3초마다 조회하므로 HTTP 서버가 없어도 알림이 동작한다. `retry_automation_server` IPC는 초기 시작과 같은 비동기 게이트로 직렬화하고, 정상 실행 중이면 기존 상태를 반환한다. 실패 알림의 **MCP 서버 다시 시작** 버튼은 같은 고정 포트의 공유 서버만 복구하며 앱·PTY는 유지한다. 복구 성공 후 에이전트 재연결을 안내한다. MCP 리소스 이벤트 브리지는 앱 수명에 한 번만 설치한다. 발견 파일은 bind 성공 후 게시하고 서버 종료 시 자기 PID 파일만 삭제한다. dev 전용 `POST /api/v1/dev/automation-server/fail-stop`은 응답 후 실제 서버 task를 중단해 복구 경로를 검증한다(release 403).

- **Windows**: `%APPDATA%\laymux\automation.json` (dev: `%APPDATA%\laymux-dev\automation.json`)
- **Linux**: `~/.config/laymux/automation.json` (dev: `~/.config/laymux-dev/automation.json`)
- 환경변수: `LX_AUTOMATION_PORT` (터미널 spawn 시 자동 주입)

```jsonc
{
  "port": 19280,  // release=19280, dev=19281
  "pid": 12345,
  "version": "0.1.0"
}
```

Bearer 토큰(`key`) 필드는 없다 — 인증은 IP allowlist 미들웨어가 대체한다(§12.6, [ADR-0002](../adr/0002-automation-api-fixed-port-ip-allowlist.md)).

포트가 응답한다는 사실만으로는 같은 빌드 종류의 어느 워크트리인지 알 수 없다. `/api/v1/health`는
[ADR-0083](../adr/0083-automation-health-instance-identity.md)에 따라 실제 응답 프로세스와 빌드 신원을 함께 반환한다.

```jsonc
{
  "status": "ok",
  "version": "0.8.1",
  "port": 19281,
  "instance": {
    "pid": 12345,
    "buildKind": "dev", // "dev" | "release"
    "executablePath": "D:\\trees\\laymux\\target\\debug\\laymux.exe",
    "worktreeRoot": "D:\\trees\\laymux",
    "gitCommit": "0123456789abcdef0123456789abcdef01234567",
    "gitBranch": "fix/625-dev-instance-identity"
  }
}
```

- `pid`는 이 응답을 만든 프로세스, `buildKind`는 포트와 같은 debug/release 판정이다.
- `gitCommit`은 Git checkout에서 빌드하면 dev/release 공통으로 제공하며, Git 관리 정보가 없는 source archive 빌드는 `null`이다.
- `executablePath`·`worktreeRoot`·`gitBranch`는 로컬 경로·사용자명·작업명을 포함할 수 있어 **dev에서만 값**이고 release에서는 명시적 `null`이다.
- build identity는 빌드 시점 스냅샷이다. `gitCommit`은 uncommitted diff를 나타내지 않으므로 dev 측정 도구는 기대 `worktreeRoot`·commit과 필요하면 checkout dirty 상태를 별도로 대조한다.
- 고정 포트는 발견 수단이지 인스턴스 신원이 아니다. 측정 전에 한 번의 health 응답에서 기대 PID/워크트리/commit을 검증한다.

### 12.3 엔드포인트

서버 복구 시 구세대 MCP 취소 토큰을 취소하고 리소스 구독·peer를 비운 뒤 재시도를 허용한다. 새 터미널의 `LX_AUTOMATION_PORT`는 현재 리스너 가용 상태와 독립적으로 빌드의 고정 포트를 전달하므로, 서버 중단 중 시작한 셸도 복구 후 재시작 없이 훅 요청을 보낼 수 있다.

> **전체·정본 엔드포인트 목록은 `REGISTERED_ROUTES`(`automation_server/types.rs`)와 `GET /api/v1/docs`(JSON 자기설명)가 SoT** 다. e2e 테스트가 `build_router()` ↔ `/docs` 일치를 강제한다(현재 `REGISTERED_ROUTES` 62개 = REST 61 + `/mcp` 와일드카드). 아래 표는 대표 엔드포인트 요약이며 전수 목록이 아니다.

| Method | Path | 설명 |
|--------|------|------|
| GET | `/api/v1/docs` | API 자기 설명 (전체 엔드포인트, 파라미터, 사용법을 JSON으로 반환) |
| GET | `/api/v1/health` | 헬스체크 + 응답 프로세스·빌드 신원(`instance`) |
| GET | `/api/v1/diagnostics/frontend` | Rust terminal-output v3 상태 + 마지막 프론트엔드 vitals 합성 (브리지 미경유 — 프론트가 멈춘 동안에도 답한다) |
| GET | `/api/v1/update` | PC updater 공통 상태 snapshot 조회. 따라가는 채널(`channel`: `stable` 또는 `beta`)을 함께 실어 보낸다(ADR-0190) (`Cache-Control: no-store`) |
| POST | `/api/v1/update/check` | 현재 채널 매니페스트 즉시 확인. 실행 중인 작업이 있으면 그 snapshot 반환 |
| POST | `/api/v1/update/install` | 발견된 update 다운로드·서명 검증·설치·재시작 예약. 프로세스 종료 전에 수락 snapshot 반환 |
| GET | `/api/v1/workspaces` | 워크스페이스 목록. 각 workspace에 selector 숨김 여부 `hidden`을 싣는다 |
| GET | `/api/v1/workspaces/active` | 활성 워크스페이스 |
| POST | `/api/v1/workspaces/active` | 워크스페이스 전환 |
| POST | `/api/v1/workspaces` | 워크스페이스 생성 (layoutId로 Layout 지정) |
| PUT | `/api/v1/workspaces/:id` | 이름 변경 |
| DELETE | `/api/v1/workspaces/:id` | 삭제 |
| POST | `/api/v1/workspaces/:id/close` | 5초 복원 유예 시작. `{closing,pendingWorkspaceCloses,workspaceCloseServerTime}` 반환 (ADR-0354) |
| POST | `/api/v1/workspaces/:id/restore-close` | 유예 중 닫기 취소. `{restored}` 반환. 만료·없는 요청은 오류 (ADR-0354) |
| POST | `/api/v1/workspaces/:id/clear` | 워크스페이스의 모든 TerminalView pane에 Ctrl+L 브로드캐스트. 응답은 pane별 결과(`cleared`/`skipped`/`failed`) |
| POST | `/api/v1/panes/:paneId/clear` | 격자 또는 dock의 TerminalView pane 하나에 activity별 실제 클리어. busy 정책 결과와 Automation wait cap을 함께 반환 |
| POST | `/api/v1/layouts/export` | 현재 워크스페이스를 레이아웃으로 내보내기 (새로 생성 또는 덮어쓰기) |
| GET | `/api/v1/grid` | 그리드 상태 |
| POST | `/api/v1/grid/edit-mode` | 편집 모드 설정 |
| POST | `/api/v1/grid/focus` | Pane 포커스 |
| POST | `/api/v1/panes/split` | Pane 분할 |
| POST | `/api/v1/panes/stack` | 슬롯 활성 레이어 뒤에 새 레이어(기본 `TerminalView`)를 쌓되 기존 표시 레이어와 키보드 포커스를 유지한다. 생성 도중에도 새 레이어를 활성화하지 않으며 숨겨진 PTY도 준비·입력 가능하다. `cwd` 생략 시 활성 레이어 CWD 상속, 응답은 `{stacked, newPane{id,terminalId,paneIndex,paneNumber,layerIndex,layerCount,ready}}` — split 과 달리 rect(`x/y/w/h`)·`totalPanes` 는 없다(슬롯 기하가 그대로이므로) ([ADR-0328](../adr/0328-automation-stack-keeps-visible-layer.md)) |
| POST | `/api/v1/panes/layers/activate` | `layerId` 또는 `terminalId`로 레이어 하나를 표시하며 워크스페이스·포커스를 유지한다. `focus` 인자는 제거됐으며 알 수 없는 필드는 거부한다. 입력 중인 슬롯의 다른 레이어 교체는 사전 거부한다. 이동은 별도 `/api/v1/terminals/{id}/focus`로 요청한다 ([ADR-0342](../adr/0342-automation-layer-activation-explicit-focus.md)) |
| POST | `/api/v1/panes/layers/move` | `{layerId/terminalId, targetPaneIndex, index?}` — 스택 탭 드래그와 같다. 활성 워크스페이스 안에서 자기 슬롯이면 순서 변경, 다른 슬롯이면 그 스택으로 옮겨 표시. 빈 슬롯은 제거·재분배. 같은 자리면 `moved:false`. 응답 `{moved,paneIndex,layerIndex,layerCount,totalPanes}` ([ADR-0298](../adr/0298-pane-rearrangement-automation-parity.md)) |
| POST | `/api/v1/panes/layers/extract` | `{layerId/terminalId, direction: horizontal/vertical}` — 탭 메뉴 Split out 과 같다. 단일 레이어 슬롯이면 오류. 응답 `{extracted,slotId,paneIndex,totalPanes}` ([ADR-0298](../adr/0298-pane-rearrangement-automation-parity.md)) |
| POST | `/api/v1/panes/merge` | `{sourceIndex, targetIndex}` — 컨트롤 바를 스택 띠에 떨어뜨리기와 같다. 소스 슬롯의 모든 레이어를 대상 스택에 쌓고 소스 슬롯 제거. 응답 `{merged,paneIndex,layerCount,totalPanes}` ([ADR-0298](../adr/0298-pane-rearrangement-automation-parity.md)) |
| POST | `/api/v1/panes/:index/move-to-workspace` | `{workspaceId, placement?, layerId?}`. `layerId` 지정 시 해당 탭 한 장만 이동한다. 기본 `into`는 대상의 가장 큰 슬롯을 분할한다. `before`·`after`는 기준 워크스페이스 앞·뒤에 이 슬롯만 담은 워크스페이스를 생성한다. 마지막 슬롯을 옮기면 출발지에는 EmptyView가 남는다. 응답 `{moved,workspaceId,paneIndex,paneNumber,totalPanes}`의 ID는 실제 도착지다. [ADR-0391](../adr/0391-pane-workspace-drop-placement.md) |
| DELETE | `/api/v1/panes/:index` | Pane 제거. 스택 슬롯이면 `?layerId=` 레이어(기본 활성 레이어) 하나만 닫고 슬롯은 남는다. 마지막 레이어를 닫으면 슬롯이 사라진다. 응답 `{removed,slotRemoved,remainingLayers}` |
| PUT | `/api/v1/panes/:index/view` | View 변경 |
| GET | `/api/v1/docks` | 독 상태 |
| PUT | `/api/v1/docks/:position/active-view` | 독 View 변경 |
| POST | `/api/v1/docks/:position/toggle` | 독 가시성 토글 |
| PUT | `/api/v1/docks/:position/size` | 독 크기 설정 (px) |
| PUT | `/api/v1/docks/:position/views` | 독 View 목록 설정 |
| GET | `/api/v1/terminals` | 터미널 목록 |
| POST | `/api/v1/terminals/:id/write` | 터미널 입력 |
| GET | `/api/v1/terminals/:id/output?lines=N` | 터미널 출력 읽기 |
| GET | `/api/v1/usage` | Claude 사용량 스냅샷 목록 (config dir 당 1개 → `{ usage: [...], count }`). 각 항목은 `session` · `weekAll` · `weekModel`(+`weekModelLabel`, 예 `Fable`) 3행. 읽기 전용·부작용 없음 — probe 를 기동시키지 않으므로 빈 목록은 "구독 없음"을 뜻한다. `status.type === "ready"` 일 때만 숫자가 유효하고, `reset` 은 Claude Code 원문 그대로다 |
| GET | `/api/v1/usage/grok` | Grok 사용량 스냅샷 목록 (GROK_HOME 당 1개 → `{ usage: [...], count }`). 읽기 전용·부작용 없음 — probe 를 기동시키지 않는다. 행 키는 `weekly`/`credits`/`payg` ([ADR-0156](../adr/0156-grok-first-class-agent.md), [ADR-0167](../adr/0167-grok-usage-drops-legacy-monthly.md)) |
| GET | `/api/v1/memos` | 모든 메모 목록 조회 (`cache/memo.json` → `{ memos: [{ key, content }, ...], count }`) |
| GET | `/api/v1/memos/:key` | 특정 키의 메모 내용 조회 (없으면 404) |
| GET | `/api/v1/notifications` | 알림 목록 |
| GET | `/api/v1/layouts` | 레이아웃 목록 |
| POST | `/api/v1/screenshot` | 스크린샷 캡처 → `.screenshots/`에 저장 |
| POST | `/api/v1/ui/file-viewer` | 통합 파일 뷰어 오버레이 열기 (`path` 필수, `newWindow` 선택) — #277/#279/#404 |
| POST | `/api/v1/workspaces/reorder` | 워크스페이스 순서 변경 |
| POST | `/api/v1/grid/hover` | hover 시뮬레이션 |
| POST | `/api/v1/panes/:index/resize` | Pane 크기 조정 — 공유 경계를 이웃과 함께 이동 (`dw`/`dh` 상대 delta, 해당 축에 경계가 없으면 오류. [data-flow §5](./data-flow.md), [ADR-0071](../adr/0071-pane-resize-single-boundary-owner.md)) |
| POST | `/api/v1/docks/:position/split` | 독 분할 |
| GET | `/api/v1/terminals/:id/buffer` | 터미널 출력 버퍼 덤프 |
| POST | `/api/v1/terminals/:id/focus` | 터미널 포커스 |
| GET | `/api/v1/terminals/states` | 전 터미널 활동 상태 |
| POST | `/api/v1/notifications` | 알림 생성 |
| DELETE | `/api/v1/notifications` | 알림 제거 (`ids` 또는 `before`) |
| POST | `/api/v1/ui/settings` | 설정 모달 토글 |
| POST | `/api/v1/ui/remote-access` | Remote Access 모달 토글. `{ "open": true/false }` 로 상태를 강제할 수 있음 |
| POST | `/api/v1/ui/settings/navigate` | 설정 화면 내비게이션 |
| PUT | `/api/v1/settings/app-theme` | 앱 테마 설정 |
| POST | `/api/v1/ui/quick-terminal` | 퀵 터미널 표시·숨김. 필수 불리언 `open`을 받고 `open`, `terminalId`(없으면 null)를 반환한다. 숨겨도 셸은 유지한다. |
| POST | `/api/v1/ui/hidden-items` | 숨긴 항목 보관함 open 상태 설정. body는 `{ "open": true/false }`의 strict boolean 필수 |

> 위 표 외에도 `docks/{position}/active-view·toggle·panes/{paneId}`, `settings/profile-defaults·profiles/{i}`, `workspaces/{id}/summary`, `ui/notifications`, `ui/hidden/{workspace,pane}/{id}/toggle` 등이 등록돼 있다. 전수는 위 각주의 정본을 본다.

### 데스크톱 스프레드시트 IPC

[ADR-0242](../adr/0242-readonly-spreadsheet-viewer.md): `read_spreadsheet_for_viewer(path: string, sheet?: string)`는 main thread 밖에서 공통 경로 해석과 파일 파싱을 수행한다. 응답은 `{sheetNames: string[], sheet: string, cells: {row: number, column: number, value: string}[], totalRows: number, totalColumns: number, truncated: boolean}`이다. 좌표는 0부터 시작하고 totalRows/totalColumns는 관측한 비어 있지 않은 셀의 마지막 절대 좌표+1이다. [ADR-0244](../adr/0244-spreadsheet-selection-and-windowed-scroll.md)에 따라 표시 상한 초과 시 셀 순회를 중단하므로 truncated 응답의 크기는 전체 시트 크기를 보장하지 않는다. sheet 생략 시 첫 워크시트를 선택한다. 존재하지 않는 시트·손상·암호화·읽기 상한 초과는 오류다. 캐시나 AppState를 사용하지 않는다. Remote bridge는 이 커맨드를 호출하지 않는다. 기존 `/api/v1/ui/file-viewer`로 데스크톱 열기와 screenshot 검증을 수행한다.

[ADR-0246](../adr/0246-spreadsheet-demand-driven-reading.md): UI는 `open_spreadsheet_for_viewer(path,sheet?)` / `next_spreadsheet_for_viewer(sessionId)` / `close_spreadsheet_for_viewer(sessionId)`를 사용한다. open/next 응답은 `{sessionId,content: SpreadsheetContent,loadedRows,hasMore}`이며 content.cells는 이번 구간의 절대 좌표 셀만 포함한다. loadedRows는 누적 읽기 행 수, hasMore는 추가 요청 가능 여부다. 세 커맨드는 main thread 밖에서 실행한다. Rust 작업자가 파서 소유권을 유지하고 UI가 닫기 책임을 가진다. UI는 동일 sessionId에 next 하나만 진행하며 늦은 응답은 현재 sessionId와 대조한다. 원본 파일 스냅샷은 open 때 고정되고 디스크/세션에 영속하지 않는다.


### 12.4 터미널 출력 버퍼

- 터미널별 1MB 링 버퍼 (AppState에 저장)
- PTY 리더 스레드에서 자동 수집
- `close_terminal_session` 시 자동 정리
- `GET /api/v1/terminals/:id/output?lines=100`으로 조회

### 12.5 스크린샷

- `POST /api/v1/screenshot` → 프론트엔드 `html2canvas`로 DOM 캡처
- xterm WebGL canvas는 후처리로 합성하되, `data-screenshot-occluder="true"` 오버레이와 겹치는 canvas는 다시 그리지 않는다
- `.screenshots/` 디렉터리에 `screenshot_{timestamp}.png`로 저장
- 응답: `{ "path": ".../.screenshots/screenshot_xxx.png", "size": 12345, "captureStartedAtMs": 123, "terminalOutputV3AtCaptureStart": { ... } }`. `captureStartedAtMs`와 v3 frontier snapshot은 WebView main thread가 실제 capture handler에 진입한 직후, `html2canvas` 전에 함께 고정한다. 따라서 backend가 요청 전 읽은 오래된 health report가 아니라 캡처 시작 시점의 parser backlog를 판정할 수 있다. payload byte는 포함하지 않는다.
- `.screenshots/*.png`는 `.gitignore`에 의해 버전 관리 제외

### 12.6 보안

- `0.0.0.0` 바인딩 (WSL2에서 Windows 호스트 접근 허용)
- IP allowlist 미들웨어: loopback, RFC 1918 사설 대역(10.x, 172.16-31.x, 192.168.x), link-local(169.254.x, fe80::)만 허용
- 인증 헤더 불필요 — 로컬/사설 네트워크 IP 제한만으로 보안 확보 (Chrome DevTools, Jupyter 등과 동일 모델)
- 외부 공인 IP에서 접근 시 403 Forbidden 반환
- `/api/v1/health`의 dev 응답은 대상 검증을 위해 로컬 실행 파일·워크트리 절대 경로와 브랜치명을 공개한다. release 응답은 이 세 필드를 `null`로 redaction하고 PID·version·commit만 공개한다([ADR-0083](../adr/0083-automation-health-instance-identity.md)).
- IP allowlist 거절 응답은 laymux 가 관측한 클라이언트 주소를 포함한다: `{ "error": "... client IP: <ip>", "clientIp": "<ip>" }`
- **등록되지 않은 경로는 404** 다. Automation 라우터와 remote 라우터를 merge 한 뒤 서버 전체가 명시적 fallback 하나를 소유하며, 응답은 `{ "error": "no such route: <METHOD> <path>", "method", "path", "docs": "/api/v1/docs" }` 다. 라우트 인증 게이트가 미등록 경로를 대신 답하면 경로 오타가 인증 실패로 오진된다([#591](https://github.com/kochul2000/laymux/issues/591)) — `axum::Router::layer` 는 fallback 까지 감싸고 `merge` 는 그 fallback 을 합쳐진 라우터에 넘기므로, 라우트 인증은 반드시 `route_layer` 로 붙인다.
- 이 404 fallback 에도 IP allowlist 는 그대로 적용한다. IP allowlist 는 라우트 인증이 아니라 네트워크 경계이므로, 허용 밖 peer 가 404/401 차이로 라우트 존재 여부를 스캔하지 못하게 한다. 즉 허용 밖 peer 는 미등록 경로에서도 403 을 받는다.
- 합성 라우터는 fallback 을 등록한 뒤 최외곽에 `CorsLayer`를 적용한다. 따라서 등록 라우트뿐 아니라 공용 404와 allowlist 403도 `Access-Control-Allow-Origin`을 포함해 브라우저·WebView가 JSON 본문을 읽을 수 있다([ADR-0070](../adr/0070-unmatched-route-boundary-ownership.md)).

### 12.7 내장 MCP 서버

공식 `rmcp` SDK를 사용하여 MCP (Model Context Protocol) 서버를 Automation API에 직접 내장한다. 별도 바이너리 없이 `/mcp` 엔드포인트로 Streamable HTTP MCP 프로토콜을 제공한다. Stateful 세션 기반으로, `POST`(JSON-RPC 요청), `GET`(SSE 알림 스트림), `DELETE`(세션 종료)를 지원하며, `initialize` 후 `Mcp-Session-Id` 헤더를 유지해야 한다.

#### 아키텍처

```
변경 전: Claude Code (WSL) → stdio → laymux-mcp 바이너리 (빌드 필요) → HTTP → axum
변경 후: Claude Code (WSL) → HTTP → axum /mcp (빌드 불필요)
```

#### 기술 스택

| 항목 | 선택 |
|------|------|
| SDK | `rmcp` v1.4 (공식 MCP Rust SDK) |
| 프로토콜 | Streamable HTTP (JSON-RPC 2.0) |
| 라우팅 | `nest_service("/mcp", StreamableHttpService)` |
| Tool 정의 | `#[tool]` derive 매크로 — JSON Schema 자동 생성 |
| 인증 | IP allowlist 미들웨어 자동 적용 (인증 헤더 불필요) |

#### Tool 노출 정책

설정 탐색·변경은 [ADR-0243](../adr/0243-settings-mcp-scoped-discovery-and-remote-device-bridge.md)을 따른다. `get_settings`의 경로 생략은 전체 마스킹 snapshot이다. `describe_settings`의 경로 생략은 섹션 안내이며, 경로 지정 시 해당 값에 필요한 스키마만 반환한다. Remote 기기 선호는 별도 도구로 현재 controller 문서에 전달하며 기존 heartbeat의 기기 snapshot·요청·적용 응답으로 확인한다. 값은 기기 localStorage가 소유하고 호스트의 중계 상태는 메모리에만 둔다. 입력 문자열과 인증정보는 기기 설정 snapshot에 포함하지 않는다.

MCP handler 는 `automation_port()` 결과로 dev 여부를 주입받는다. release(`19280`)에서는 운영·사용자 상태 조작에 필요한 안정 툴만 노출하고, laymux-dev(`19281`)에서는 UI 검증/설정 모달/hover 시뮬레이션처럼 기능 개발 e2e 구동에 필요한 dev 전용 툴을 추가 노출한다. dev 전용 툴은 release 의 `tools/list` 결과에서 숨기며, 이름을 직접 호출해도 `tool not found` 로 거부한다([ADR-0017](../adr/0017-mcp-dev-only-tools.md)).

#### 에이전트 설명과 이미지 표시 안내

MCP `initialize`의 `instructions`와 `tools/list`의 개별 description은 기존 기능을 사용자의 요청과 연결한다. 공통 안내 첫머리와 표시 도구 설명에는 한국어·영어로 이미지·차트·파일을 화면에 보여 달라는 요청(`이미지를 화면에 보여줘`, `띄워줘`, `show me the chart`)의 선택 기준과 실제 호출 의무를 둔다. 호스트가 읽을 수 있는 파일은 `open_file_viewer({path})`, 파일 없이 이미지 바이트만 있으면 `show_image({data,mime_type?})`를 사용한다. 생성한 이미지도 파일로 저장돼 있으면 경로 전달을 우선한다. 실제 표시 도구의 성공 응답을 받기 전에는 열었다고 보고하지 않도록 명시한다. `take_screenshot`은 현재 화면을 에이전트에게 반환하는 캡처이고, 에이전트 전용 이미지 읽기나 채팅의 경로·링크·Markdown 이미지·data URI·표시 완료 문구만으로는 laymux 뷰어가 열리지 않는다. 사용자가 특정 앱이나 표시 위치를 명시하면 그 요청을 따른다.

두 표시 도구는 데스크톱 공용 FileViewer를 열며, 기본은 떠 있는 오버레이, `new_window=true`는 기존 앱 창 안에서 최대화다. Remote는 자동으로 오버레이를 열지 않고 Files 버튼의 unread dot을 눌러 진입한다([ADR-0291](../adr/0291-remote-host-viewer-unread-signal.md)). 표시 요청으로 연 뷰어는 사용자가 볼 수 있도록 유지하고, 닫기 요청이나 임시 검증 정리 때 `close_file_viewer`를 쓴다. 성공 응답은 뷰어 열기 요청이 적용됐다는 뜻이며 파일 읽기·렌더 완료를 증명하지 않는다.

설명은 클라이언트의 도구 선택을 강제하지 않는다. 실제 Codex 검증에서는 설명을 강화해도 내장 `view_image`만 호출하고 표시 완료라고 답하는 경우가 재현됐다. 이 저장소의 `AGENTS.md`에도 같은 표시 규칙을 두어 내장 도구와 MCP 도구를 구분한다. 다른 저장소·클라이언트까지 이 지침이 적용되는 것은 아니므로, 실제 MCP 호출과 뷰어 렌더를 각각 확인한다.

2026-10-17 설명 전수 점검과 Claude·Codex의 CLI·TUI·Remote E2E 결과, 대조군 및 검증 범위는 [검증 기록](../mcp-description-e2e-2026-10-17.json)에 남긴다. 71개 도구의 설명 점검과 대표 시나리오의 실제 기능 검증은 구분한다.

`path`는 URL이 아닌 호스트 접근 가능한 절대 파일 경로다. Windows에서 `/mnt/c/...`는 `C:/...`로 변환되고 `/home/...`는 기본 WSL 배포판에서 해석되므로, 다른 배포판의 파일은 `\\wsl.localhost\<distro>\...` 같은 역슬래시 UNC 경로로 지정한다. 확장자 외부 뷰어 설정은 기존 우선순위를 유지한다. 새 도구·입출력·권한·경로 해석 정책을 추가하지 않는다.

#### Tool 목록 (release 52개 + dev 전용 20개)

**설정 (10)** — release/dev 공통. PC는 frontend snapshot bridge, Remote 기기는 controller heartbeat bridge를 사용한다([ADR-0032](../adr/0032-llm-settings-introspection-and-safe-mutation.md), [ADR-0243](../adr/0243-settings-mcp-scoped-discovery-and-remote-device-bridge.md)):

| Tool | 구현 방식 | 설명 |
|------|-----------|------|
| `get_settings` | `settings.getSnapshot` bridge | 현재 store에서 합성한 설정과 revision 조회. `paths`는 RFC 6901 JSON Pointer 배열이며, `remote.authToken`은 항상 마스킹 |
| `export_settings` | portable settings export | 로컬 실행 환경·복원 상태를 제외한 이식용 사용자 설정을 `{settings}`로 반환 |
| `get_settings_context` | 현재 human-control owner | 설정 작업 시작·변경 직전에 기본 범위(`pc`/`remoteDevice`/null), `targetReady`, `clientId`, `ownerEpoch` 조회. 명시적 사용자 대상이 우선하며 전환·만료는 미확정. 프로세스 OS나 localhost로 사용자 표면을 추측하지 않음 |
| `describe_settings` | Rust settings contract + 필요한 runtime catalog | 경로 생략은 34개 섹션 안내. 경로 지정은 해당 필드만 포함하는 독립 스키마·기본값·의미·허용값·권한·적용 시점 조회. `/keybindings`는 frontend의 실제 command·label·defaultKeys·group, `/widgets`는 실제 위젯의 type·기본 옵션·옵션 제약도 반환 |
| `validate_settings` | snapshot bridge + Rust strict validator | 부분 patch dry-run. 객체는 재귀 병합, 배열은 전체 교체하며 오류·기존 위반(`existingIssues`)·diff·후보 revision을 반환하고 저장하지 않음 |
| `update_settings` | strict validator → `settings.applySnapshot` bridge | 검증된 구성/로컬 환경 후보만 각 저장 계층에 저장하고 store에 적용. 선택적 `expected_revision`/`expectedRevision` 충돌 검사 지원 |
| `describe_remote_settings` | PC·Remote 공용 기기 설정 schema | 기기 로컬 표시·스크롤·입력·플로팅·배치·탐색 제외 44개 최상위 키의 타입·기본값·범위·의미·적용 시점, 액션 목록과 제외 이유를 연결 없이 조회 |
| `get_remote_settings` | 현재 controller의 heartbeat snapshot | `clientId`, `revision`, `settings` 반환. 미연결·15초 이상 지난 snapshot·구버전 기기는 오류 |
| `validate_remote_settings` | 공용 기기 schema 검증 | 최상위 키별 교체 patch의 dry-run(그 안의 객체·배열은 전체 교체). 미지원 키·타입·범위·필수 필드·입력바 중복/참조·플로팅 액션과 `idle ≤ focused ≤ active` 순서를 거부. 탐색 제외의 현재 workspace/pane 관계는 기기에서 쓰기 전에 추가 검사 |
| `update_remote_settings` | heartbeat 명령 → 기기 저장·적용 → 응답 확인 | `client_id`와 `expected_revision` 필수. 최대 20초 동안 대상 기기의 저장·적용 확인을 기다린다. 충돌·만료·기기 전환·저장 실패는 tool error. 시간 초과 시 실제 값 재조회 후 재시도 |

`get_settings`의 경로 생략은 전체 마스킹 snapshot을 반환한다. 경로 지정 결과와 설명의 `schema.properties`·`defaults` 키는 JSON Pointer다. 타입에는 존재하지만 현재 생략된 optional 값은 `null`로 조회된다. PC `patch`는 중첩 객체이며 JSON Pointer map이 아니다. 프로필 폰트는 현재 터미널에도 즉시 반영되지만 프로필별·pane별 override가 우선한다. PC 메뉴 크기는 현재 설정으로 제공하지 않으며 비터미널 본문 크기를 대체 변경하지 않도록 안내한다.

맥락의 기본값은 현재 제어 표면이며 개별 채팅 메시지 출처 증명은 아니다. 명시적 대상이 우선하고 외부 채팅·자동화는 출처가 다르면 확인한다. Remote에서 요청해도 연결·보안 정책은 PC `/remote`를 사용한다. 전체 필드 대조는 [설정 MCP 전수 대조](../settings-mcp-coverage-2026-09-08.md)에 기록한다.

Remote heartbeat의 선택적 `deviceSettings`는 `{clientId, revision, settings, result?}`다. 서버는 활성 lease를 갱신한 동일 락 안에서 이를 받아들이고, 대기 중인 변경을 `deviceSettingsCommand: {requestId, leaseId, clientId, expectedRevision, patch, validForMs}`로 반환한다. 기기는 대상·revision·유효기간을 재검사하고 기존 UI 함수로 적용한다. 저장을 먼저 수행하고 실패 시 이전 저장값 복원을 시도하며 성공으로 보고하지 않는다. 다음 즉시 heartbeat의 `result: {requestId, success, error?}`와 실제 snapshot이 후보와 일치해야 MCP 성공이다. 중복 요청은 다시 적용하지 않는다. 중계는 `RemoteControlState.device_settings` 하나의 메모리 상태이며 호스트 설정 파일과 입력 내용·인증정보를 다루지 않는다. Direct·Android E2E 기존 heartbeat 인증·allowlist는 유지한다.

lease 갱신에 성공한 heartbeat 응답은 항상 경로 없는 PC 뷰어 신호 `fileViewer: {open, epoch, revision}`을 포함한다([ADR-0291](../adr/0291-remote-host-viewer-unread-signal.md)). 진실원은 데스크톱 `useFileViewerStore`의 `openEpoch`(store 생성 시 1회 정하는 UUID)·`openRevision`(경로가 있는 `openFileViewer` 성공마다 +1, 같은 경로 재열기 포함, 빈 뷰어·닫기·최대화는 제외)이다. `App`의 `useRemoteFileViewerSignal`(세션 로딩 게이트 밖, `useAutomationBridge` 옆)이 `{open: open && path, epoch, revision}`이 바뀔 때마다(마운트 시 1회 포함, 보고 실패 시 다음 store 변경에 재전송) 동기 Tauri 커맨드 `report_file_viewer_signal`로 보고하고, Rust `AppState.file_viewer_signal`(`remote_server/file_viewer_signal.rs`, 자기 자신만 지키는 leaf mutex)이 마지막 값을 덮어쓴다. heartbeat는 `remote_control` 락을 놓은 뒤 이 미러만 읽으므로 프론트 bridge 왕복에 묶이지 않으며, 미러를 읽지 못하면 heartbeat를 실패시키지 않고 필드만 뺀다. 경로·이름·크기는 싣지 않는다 — 경로는 `/remote/v1/file-viewer/status`의 capability 게이트 뒤에만 있다. 실패(409) 응답에는 신호가 없다.

일반 설정 patch에서 `workspaces`·`layouts`·`docks`·`workspaceDisplayOrder`와 cloud pairing 소유 필드는 읽기 전용이다. revision도 이 필드를 제외한 쓰기 가능한 구성만 해시한다. 이 경로 집합은 Rust metadata의 단일 상수에서 읽기 전용 판정·revision 계산·frontend `revisionIgnoredPaths`를 모두 파생한다. 알 수 없는 키, 타입/범위/enum 오류, profile 등 교차 참조 오류는 자동 보정하지 않고 거부한다. 단, 현재 설정부터 존재하고 후보에서도 값·오류가 변하지 않은 의미 위반은 무관한 patch를 막지 않고 `existingIssues`로 보고하며, 새 위반 또는 기존 값을 다른 잘못된 값으로 바꾼 경우만 `errors`로 거부한다. 민감값 전체 응답·diff·마스킹 sentinel 보존은 metadata의 `sensitive` 경로 목록을 공통 사용한다. `remote.authToken`의 `***REDACTED***` 값은 기존 secret 유지 표식이며 새 문자열 또는 빈 문자열만 실제 값을 변경한다. 쓰기 요청은 `AppState` 공용 설정 락으로 snapshot 조회부터 적용까지 직렬화하고, frontend가 저장 전후 기대 snapshot을 재검사해 Settings UI와의 경쟁도 충돌로 반환한다. 비교용 frontend snapshot은 CWD·Claude session IPC를 생략한다. 이 충돌 정책은 기존 app-theme/profile-defaults/profile REST·MCP setter에도 의도적으로 적용되며, 경쟁 시 REST는 `409 Conflict`, MCP는 tool error를 반환하므로 호출자는 최신 설정을 다시 읽고 재시도해야 한다.

**터미널**

| Tool | 구현 방식 | 설명 |
|------|-----------|------|
| `list_terminals` | bridge_request | 터미널 목록 조회 (워크스페이스 필터). 전역 퀵 셸은 필터 없는 목록에 `quickTerminal: true`로 표시한다. |
| `open_quick_terminal` | bridge_request | 인자 없이 PC 퀵 터미널을 표시한다. 셸 준비 후 `terminalId`·`profile`·`reused`를 반환한다. 시작 실패·교체·대기 시간 초과는 오류이며 명령을 전송하지 않는다. 프로필 교체 확인 중에는 열기와 `focus_terminal`을 거부한다. [ADR-0395](../adr/0395-quick-terminal-mcp-id.md) |
| `identify_caller` | bridge_request | 터미널 위치·이웃 정보 조회 (단일 터미널 상세는 `list_terminals`/`terminal://{id}` 리소스로 대체). `pane.stack = {position,count,active,layerIds}` 를 싣고, 이웃은 슬롯 기준으로 그 슬롯의 활성 레이어를 보고한다 ([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)) |
| `write_to_terminal` | AppState 직접 | PTY 입력 전송 (기본 `enter: true`로 제출, 타이핑만 하려면 `enter: false`). 에이전트 간 메시징은 `reply_to`에 발신자 terminal ID를 주면 표준 회신 푸터를 본문 뒤에 부착 |
| `write_to_neighbor` | bridge + AppState | 방향 기반 이웃 팬에 입력 전송 (identify + write 단축). `reply_to` 동일 지원 |
| `read_terminal_output` | AppState 직접 | 출력 버퍼 읽기 (raw/text 포맷) |
| `focus_terminal` | bridge_request | 터미널 포커스 — `terminal_id`/`pane_ref`/`pane_number` 해석 후 `terminals.setFocus` (안정 식별자·공간 번호 기반). 대상이 숨은 스택 레이어면 그 레이어를 표시까지 한다 ([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)) |
| `get_terminal_states` | AppState 직접 | 전 터미널 활동 상태 감지 |
| `execute_command` | AppState 직접 | 명령 실행 + 출력 수집 (per-terminal 세마포어, sequence number). exec lock 획득 뒤 실제 PTY write 직전에 공용 strict activity detector로 ring·known app·grace/exit cache·PTY registry 건강성과 `Shell` 상태를 다시 검증하며, 오류/TUI/실행 중 상태는 0-byte tool error로 차단 |

`write_to_terminal`·`write_to_neighbor`·`broadcast_write`·`execute_command`는 exec lock을 선택할 때 terminal output generation을 함께 캡처한다. async lock 대기 뒤 실제 write admission은 `terminals → terminal-output session registry → pty_handles` 순서의 한 임계구역에서 generation 일치와 handle 존재를 재검증하고 그 `PtyHandle`을 clone한다. operation의 body·제출 CR은 이 clone만 사용하며 terminal id로 handle table을 다시 조회하지 않는다. admission 뒤 close가 이기면 old handle 종료로 남은 write가 실패하고, 같은 id로 생성된 새 terminal에는 입력하지 않는다([ADR-0088](../adr/0088-pty-output-fatal-generation-teardown.md)).

**워크스페이스 (8)**:

| Tool | 구현 방식 | 설명 |
|------|-----------|------|
| `list_workspaces` | bridge_request | 워크스페이스 목록 (summary 옵션). 각 항목의 `hidden`은 selector 숨김 여부, 최상위 `pendingWorkspaceCloses`는 복원 가능한 닫기 대기 목록이며 남은 유예는 `expiresAt - workspaceCloseServerTime`이다. summary 의 `paneCount` 는 **레이어 수**다(스택 레이어마다 1, [ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)) — `create_workspace`·`identify_caller`·`move_pane_to_workspace` 등의 `paneCount`/`totalPanes` 는 슬롯 수라 스택이 있으면 값이 다르다 |
| `get_active_workspace` | bridge_request | 활성 워크스페이스 상세. `panes` 는 레이어마다 한 항목(`id`·`view`·`terminalId`·`paneNumber` 는 레이어, `paneIndex`·rect 는 슬롯)이고 `slotId`·`layerIndex`·`layerCount`·`activeLayer` 를 함께 싣는다. 스택이 없으면 항목은 이전과 같다 ([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)) |
| `switch_workspace` | bridge_request | 워크스페이스 전환 |
| `create_workspace` | bridge_request | 워크스페이스 생성 (레이아웃/프로필 지정). 새 워크스페이스로 전환하지 않는다 — 이동은 `switch_workspace` ([ADR-0324](../adr/0324-automation-never-navigates-user.md)) |
| `delete_workspace` | bridge_request | 워크스페이스 즉시 삭제(복원 불가). Automation `workspaces.remove`/DELETE와 같다 |
| `close_workspace` | bridge_request | 사용자 닫기와 같은 5초 복원 유예 시작(`workspaces.requestClose`, [ADR-0354](../adr/0354-workspace-close-undo-grace-period.md)). 숨긴 workspace도 표시·전환 없이 닫으며 복원하면 숨김 상태로 돌아온다([ADR-0392](../adr/0392-hidden-workspace-shelf-close-without-opening.md)). 마지막 표시 workspace는 거부 |
| `restore_workspace_close` | bridge_request | 유예 중인 닫기 취소(`workspaces.restoreClose`). 만료·없는 요청은 오류 |
| `rename_workspace` | bridge_request | 워크스페이스 이름 변경 |

**그리드/팬 (13)**:

| Tool | 구현 방식 | 설명 |
|------|-----------|------|
| `get_grid_state` | bridge_request | `workspace_id`로 비활성 workspace의 pane 매핑도 조회. `workspaceId`는 조회 대상, `activeWorkspaceId`·`focused*`는 실제 사용자 포커스의 전역 값 |
| `focus_pane` | bridge_request | `pane_id` 또는 `workspace_id` + `pane_index`로 명시적 탐색·포커스 |
| `split_pane` | bridge_request | 팬 분할 (`ready` 필드로 렌더 완료 여부 표시). `cwd` 생략 시 분할 대상 팬의 CWD 를 상속하고, 주면 그 값이 이긴다 ([ADR-0140](../adr/0140-split-pane-inherits-source-cwd.md)). 키보드 포커스는 사용자가 보던 슬롯에 남는다 ([ADR-0324](../adr/0324-automation-never-navigates-user.md)) |
| `stack_pane` | bridge_request | 슬롯에 레이어 쌓기(`view_type` 기본 `TerminalView`, `profile`, `cwd`, `ready`). 기존 표시 레이어·포커스를 유지하며 `write_to_terminal`은 표시 전환 없이 준비를 기다린다. 표시하려면 `activate_pane_layer`를 명시적으로 호출한다 ([ADR-0328](../adr/0328-automation-stack-keeps-visible-layer.md)) |
| `activate_pane_layer` | bridge_request | `layer_id` 또는 `terminal_id`로 스택 레이어를 표시하며 워크스페이스·포커스를 유지한다. `focus` 인자는 제거됐으며 알 수 없는 인자는 거부한다. 입력 중인 슬롯의 다른 레이어 교체는 사전 거부한다. 이동은 별도 `focus_terminal`로 요청한다 ([ADR-0342](../adr/0342-automation-layer-activation-explicit-focus.md)) |
| `remove_pane` | bridge_request | 팬 제거. 스택 슬롯은 `layer_id`(기본 활성 레이어) 하나만 닫는다 ([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)) |
| `resize_pane` | bridge_request | 팬 크기 조정 — 공유 경계를 이웃과 함께 이동 (`dw`/`dh` 상대 delta, 해당 축에 경계가 없으면 오류. [ADR-0071](../adr/0071-pane-resize-single-boundary-owner.md)) |
| `swap_panes` | bridge_request | 두 팬 위치 교환 (atomic 단일 상태 업데이트) |
| `move_pane_layer` | bridge_request | 스택 탭 드래그 — 레이어 순서 변경 또는 다른 슬롯 스택으로 이동(`layer_id`/`terminal_id`, `target_pane_index`, `index`). 단일 레이어 pane 도 레이어이므로 pane 하나를 다른 pane 에 쌓는 데도 쓴다 ([ADR-0298](../adr/0298-pane-rearrangement-automation-parity.md)) |
| `extract_pane_layer` | bridge_request | 탭 메뉴 Split out — 스택 레이어를 `direction` 으로 분할한 새 슬롯으로 꺼낸다 ([ADR-0298](../adr/0298-pane-rearrangement-automation-parity.md)) |
| `merge_panes` | bridge_request | 컨트롤 바 → 스택 띠 — `source_index` 슬롯의 모든 레이어를 `target_index` 스택에 쌓고 소스 슬롯 제거 ([ADR-0298](../adr/0298-pane-rearrangement-automation-parity.md)) |
| `move_pane_to_workspace` | bridge_request | 선택적 `layer_id`는 탭 한 장을 지정하고 생략하면 슬롯 전체를 옮긴다. `placement`로 기존 워크스페이스 안(`into`) 또는 기준 앞·뒤의 새 워크스페이스(`before`·`after`)로 이동한다. 위치 지정은 수동 정렬로 고정한다. [ADR-0391](../adr/0391-pane-workspace-drop-placement.md) |
| `list_layouts` | bridge_request | 저장된 레이아웃 목록 |

MCP `split_pane`·`stack_pane`과 대응하는 REST 요청은 원본 슬롯의 터미널 중 회수 대상이 있을 때만 승인을 최대 10초 기다린다. 프런트엔드의 대상 확인과 생성에는 합계 5초의 별도 응답 예산을 사용한다. 회수 대상과 무관하면 새 PTY를 준비하고 MCP·REST에서 입력할 수 있다. 승인 대기 만료, 창 닫기·전역 finalization, 발행 전 MCP 요청 취소 시 pane을 생성하지 않는다. [ADR-0389](../adr/0389-scope-pane-creation-to-eviction-targets.md)

**화면과 독립적인 대상 지정 ([ADR-0350](../adr/0350-automation-targets-background-workspaces.md))**

`split_pane`·`stack_pane`·`remove_pane`·`resize_pane`·dev의 `set_pane_view`는 `pane_id` 또는 `workspace_id` + `pane_index`를 받는다. `pane_id`는 슬롯 ID 또는 해당 슬롯의 레이어 ID이며 슬롯을 지정한다. 삭제할 특정 레이어는 기존 `layer_id`로 지정한다. 인덱스는 0부터 시작하며 공간 번호(`pane_number`)와 다르다. ID가 있으면 전역에서 소유 workspace를 찾고, 함께 준 workspace·인덱스는 반드시 같은 대상을 가리켜야 한다. 명시한 알 수 없는 workspace·ID·음수·소수·범위 밖 인덱스는 활성 workspace로 fallback하지 않는다. 지속 작업은 ID나 workspace를 명시한다.

`swap_panes`·`merge_panes`의 두 인덱스는 `workspace_id` 범위다. `move_pane_layer`·`extract_pane_layer`는 레이어 ID로 소유 workspace를 찾으며 선택적 `workspace_id`는 그 소유권을 검증한다. 레이어 이동의 목적 인덱스는 그 workspace 안에서 해석한다. `move_pane_to_workspace`는 안정적인 `pane_id` 또는 `source_workspace_id` + `pane_index`로 출발 슬롯을 지정하고, 기존 `workspace_id`는 목적지 의미를 유지한다. `layer_id` 단독으로도 출발지를 찾으며, 슬롯 인자와 함께 주면 소속이 일치해야 한다. [ADR-0393](../adr/0393-stack-tab-and-slot-drag.md) workspace를 지정하지 않은 인덱스 호출만 활성 workspace를 기본값으로 쓴다. 같은 동작의 REST 요청은 `workspaceId`·`paneId`·`sourceWorkspaceId`를 사용한다. 경로 인덱스와 ID를 함께 주면 일치 여부를 검사한다.

생성·읽기·쓰기·정리를 위해 `switch_workspace`·`focus_pane`·`focus_terminal`을 선행 호출하지 않는다. 비활성 대상에 직접 적용하고 현재 사용자 workspace·살아남은 grid 슬롯·dock 포커스를 유지한다. 마지막 pane 삭제 등 실제 적용 불가 요청은 성공으로 위장하지 않고 오류다. 명시적 탐색 도구는 여전히 사용자 요청에 따른 화면 이동을 수행한다.

MCP 공통 `bridge_raw`는 frontend 거부 본문(`success:false`)을 `CallToolResult::error`로 변환한다. 거부 사유를 유지하며 빈 오류 문구만 일반 거부 메시지로 대체한다. REST의 기존 실패 본문 형식은 유지한다.

**MCP 72종 대상 범위 전수 조사 (2026-10-20, release 52 + dev 20)**

| 범위 | 도구 | 판정 |
| --- | --- | --- |
| 단일 pane 대상 6 | `split_pane`, `stack_pane`, `remove_pane`, `resize_pane`, `focus_pane`, dev `set_pane_view` | 안정 ID·workspace 범위 추가. 앞의 비탐색 연산은 전환 없음, focus만 명시적 탐색 |
| 재배치·격자 조회 6 | `swap_panes`, `merge_panes`, `move_pane_layer`, `extract_pane_layer`, `move_pane_to_workspace`, `get_grid_state` | 대상 workspace 직접 지정 또는 레이어 소유권 해석으로 활성 한정 제거 |
| 레이어 표시 1 | `activate_pane_layer` | 이미 안정적인 레이어 ID로 전역 해석. 현재 입력 중인 콘텐츠를 숨기지 않는 ADR-0342 불변식 유지 |
| 터미널·입출력·실행 10 | `list_terminals`, `identify_caller`, `write_to_terminal`, `write_to_neighbor`, `read_terminal_output`, `get_terminal_states`, `execute_command`, `search_terminal_output`, `broadcast_write`, `focus_terminal` | 이미 ID·workspace·caller 기반. focus만 명시적 탐색, 입출력에 탐색 불필요. 실행은 살아 있는 shell 검증 유지 |
| workspace·layout 7 | `list_workspaces`, `get_active_workspace`, `create_workspace`, `rename_workspace`, `delete_workspace`, `switch_workspace`, `list_layouts` | 목록은 전체 구조 제공, CRUD는 ID 기반, active 조회·switch만 현재 화면을 명시적으로 다룸. 활성 workspace 자체 삭제 시 대체 선택은 필요 |
| 설정 10 | `get_settings_context`, `describe_settings`, `get_settings`, `export_settings`, `validate_settings`, `update_settings`, `describe_remote_settings`, `get_remote_settings`, `validate_remote_settings`, `update_remote_settings` | PC·Remote 대상 및 revision·권한 경계를 유지. workspace 활성화 불필요 |
| 관측·알림·메모 10 | `list_profiles`, `list_memos`, `read_memo`, `get_claude_usage`, `get_grok_usage`, `get_worktree_usage`, `list_notifications`, `send_notification`, `clear_notifications`, `take_screenshot` | 전역·안정 ID·명시 경로 기반. screenshot은 현재 표시 화면 캡처라는 본래 범위 유지 |
| 파일 표시 3 | `open_file_viewer`, `show_image`, `close_file_viewer` | 사용자가 요청한 공유 뷰어 표시·닫기. 백그라운드 pane 접근과 별개 |
| dev 설정·기기·표시 제어 15 | `create_android_pairing_payload`, `set_app_theme`, `update_profile`, `set_profile_defaults`, `open_settings`, `close_settings`, `toggle_settings`, `navigate_settings`, `toggle_remote_access`, `open_remote_access`, `close_remote_access`, `toggle_notification_panel`, `set_hidden_items_open`, `toggle_pane_hidden`, `toggle_workspace_hidden` | 전역 UI 또는 안정 ID 대상. UI를 조작하려는 명시적 도구의 표시 동작 유지 |
| dev 화면·터미널 계측 4 | `simulate_hover`, `set_edit_mode`, `scroll_terminal`, `dump_terminal_buffer` | 앞의 두 도구는 실제 표시 중인 UI 계측, 뒤의 터미널 둘은 안정 ID. `set_pane_view`는 첫 행에 포함 |

고유 72종을 대조했다. 대상 범위 외의 인증·shell 실행 허용·Remote 제어권·포커스 중인 콘텐츠 교체 거부 같은 의미 있는 불변식은 유지한다.

**유틸리티 (10)**:

| Tool | 구현 방식 | 설명 |
|------|-----------|------|
| `take_screenshot` | bridge_request → image content | 현재 화면을 PNG로 에이전트에게 반환 (팬 단위 가능). 사용자 화면에 파일을 표시하려면 `open_file_viewer`/`show_image` |
| `list_notifications` | bridge_request | 알림 목록 (최신순 정렬, limit 지원) |
| `send_notification` | bridge_request | 알림 생성 (terminal→workspace 자동 매핑) |
| `clear_notifications` | bridge_request | 알림 제거 — `ids` 또는 `before`(타임스탬프) 중 정확히 하나. `before`와 `read_only=true`를 함께 주면 이미 읽은 오래된 알림만 삭제하고 미확인 알림은 보존 |
| `search_terminal_output` | AppState 직접 | 출력 패턴 검색 (`max_lines` 조절 가능) |
| `broadcast_write` | AppState 직접 | 다중 터미널 동시 입력 — 각 터미널을 `write_to_terminal`과 동일 경로(`write_input`)로 전송하므로 `enter`(기본 true) 제출 시 #314 paste-burst 방지 body→CR 지연·per-terminal 직렬화 적용 |
| `list_profiles` | AppState 직접 | 사용 가능한 터미널 프로필 목록 |
| `get_worktree_usage` | 공통 `worktree_usage` 관측 | 명시한 절대 경로의 live/저장/daemon 참조와 `complete`·경고만 조회. Git 상태·제거 기능은 제공하지 않음 ([ADR-0344](../adr/0344-remote-worktrees-and-usage-mcp.md)) |
| `open_file_viewer` | bridge_request | 사용자에게 이미지·차트·파일을 화면에 표시 (`path` 필수, `new_window` 선택). 기존 파일·파일로 저장한 생성 이미지의 우선 경로. File Explorer와 동일한 데스크톱 뷰어이며 Remote는 Files dot으로 진입 (#277/#279) |
| `show_image` | base64 디코드 → 임시 파일 → bridge_request | 호스트 파일 없이 이미지 바이트만 있을 때 사용자에게 표시 (`data` 필수: base64 또는 `data:` URI, `mime_type`·`new_window` 선택). cache `mcp-images/`에 임시 저장 후 동일 뷰어 재사용. 기존 파일은 `open_file_viewer` 우선 (#287) |
| `close_file_viewer` | bridge_request | 파일 뷰어 오버레이 닫기 (`ui.closeFileViewer`). 열려 있지 않으면 no-op — `open_file_viewer`/`show_image`와 짝 |

**FileViewer preview 정책 (#404/#446, [ADR-0109](../adr/0109-file-viewer-typed-preview-renderers.md))** — File Explorer, `Ctrl+Shift+O`, REST `/api/v1/ui/file-viewer`, MCP `open_file_viewer`/`show_image`는 모두 `ui/src/components/ui/FileViewer.tsx`의 단일 렌더 경로를 재사용한다.

렌더러 선택은 두 축이고 소유자가 다르다. **내용 종류(`kind`)는 Rust `read_file_for_viewer`가 소유**하며 `text | image | pdf | archive | binary` 중 하나다. **preview 종류는 프론트엔드가 경로 확장자로 소유**하고(`ui/src/lib/file-preview-kind.ts`), 내용 스니핑은 하지 않는다. 둘 중 어느 쪽보다 `settings.fileExplorer.extensionViewers` 매핑이 우선하므로, 사용자가 확장자에 외부 터미널 뷰어를 걸어 두면 내장 렌더러가 그것을 빼앗지 않는다.

preview 종류는 신뢰 경계로 두 계열로 갈리고, 계열이 렌더 방식을 강제한다.

| 계열 | previewKind | 확장자 | 렌더 |
|---|---|---|---|
| document | `html`, `markdown` | `.html .htm` / `.md .markdown` | sanitizer → 제한 CSP → `sandbox` iframe `srcdoc` |
| structured | `json` | `.json .jsonc` | 접이식 트리 (React DOM) |
| structured | `jsonl` | `.jsonl .ndjson` | 행 목록, 펼치면 JSON 트리 재사용 |
| structured | `diff` | `.diff .patch` | 파일/헝크 단위 색상 diff |
| structured | `csv` | `.csv .tsv .tab` | sticky 헤더 테이블 |
| structured | `log` | `.log` | ANSI SGR 색상 + 레벨 하이라이팅 |
| structured | `code` | 문법이 있는 소스 확장자 | shiki 토큰 하이라이팅 |

**structured 계열은 HTML 문자열을 만들지 않는다.** 순수 파서(`ui/src/lib/preview/`)가 텍스트를 값으로 바꾸고 컴포넌트(`ui/src/components/ui/preview/`)가 그 값을 React 로 그린다. 이 경로에는 `dangerouslySetInnerHTML`·`innerHTML`·`DOMParser` 가 없으며, 그래서 sanitizer 도 없다. 문법 하이라이터는 토큰 배열을 돌려주는 API 로만 호출하고 HTML 을 돌려주는 API 는 쓰지 않는다. document 계열만 아래의 sanitizer/CSP 경로를 탄다.

`kind: "image"` 중 `.svg` 는 이미지↔소스 토글을 갖는다. 소스는 재요청 없이 backend 가 보낸 base64 를 디코드해 얻고, 렌더 측은 `<img>` 를 유지한다(마크업을 문서에 인라인하면 내부 스크립트가 실행된다). `kind: "pdf"` 는 blob URL 을 `<iframe>` 에 실어 호스트 WebView 의 내장 뷰어에 위임한다. `<object>` 가 아닌 이유는 실측이다 — WebView2 는 `<object>`(type 유무 무관)로는 PDF 를 렌더하지 않고 곧장 fallback 으로 떨어지지만 같은 blob 을 iframe 에 실으면 Chromium 뷰어가 뜬다. iframe 에는 fallback 슬롯이 없고 렌더 실패를 감지할 방법도 없으므로(`load` 는 양쪽에서 발화) 외부 열기 버튼을 상시 노출한다. 엔진에 PDF 뷰어가 없는 플랫폼(Linux WebKitGTK)에서는 프레임이 비고 그 버튼이 출구다 — 플랫폼 간 렌더 동등성은 비목표다. `kind: "archive"`(zip 계열·tar·tar.gz)는 압축을 풀지 않고 중앙 디렉터리/헤더 메타데이터만 나열한다.

Rust 의 `TEXT_EXTENSIONS`(`commands/file_viewer.rs`)는 표시 힌트가 아니라 **분류 게이트**다. 목록에 없는 확장자는 크기 상한(`DEFAULT_FILE_VIEWER_BYTES`, 1 MiB)을 넘는 순간 `binary` 가 되어 preview 경로에 도달하지 못하므로, 렌더러가 주장하는 확장자는 이 목록에도 있어야 한다.

모든 structured 렌더러는 표시량 상한을 가지며 **잘렸으면 화면에 전체 개수와 함께 그 사실을 표시한다**. 절단은 두 층에서 일어나며 둘 다 표시 대상이다 — 렌더러 자신의 상한(행·레코드 수)과, 그보다 앞서는 backend 의 `truncated`(읽기 바이트 상한). 후자는 렌더러가 알 수 없으므로 `FileViewer` 가 structured 분기 위에 공통 배너로 붙인다. 붙이지 않으면 잘린 CSV 가 완전한 것처럼 보이고, 잘린 JSON 은 파일에 없는 구문 오류를 보고한다(그래서 JSON 은 절단 시 오류 문구 자체를 바꾼다).

`.jsonc` 의 관용 범위는 **주석과 trailing comma 까지**다. `.json5` 는 unquoted key·single-quote 문자열·`Infinity` 등 그 범위를 넘으므로 **claim 하지 않고** plain source 로 떨어뜨린다 — claim 한 뒤 실패시키면 멀쩡한 JSON5 파일을 "invalid JSON" 이라고 고발하게 된다.

파싱 실패·손상 아카이브·하이라이터 로드 실패는 뷰어 실패가 아니라 원문 표시 폴백이며 사유를 함께 보여준다.

이하 document 계열 세부:

`.html`/`.htm`과 `.md`/`.markdown`은 기본 `preview` 모드로 열리지만, `settings.fileExplorer.extensionViewers`에 해당 확장자 매핑이 있으면 외부 터미널 뷰어가 우선한다. 이때 프론트엔드는 `create_terminal_session`에 profile과 구조화된 `viewer: { command, path }`를 전달하고, Rust가 현재 settings의 확장자·command·profile 조합 및 profile 존재를 다시 검증한다. Rust는 `profile.commandLine`의 대상 환경에 맞춰 `path_utils`로 경로를 변환하고 path 인자를 WSL/POSIX 또는 PowerShell 규칙으로 quote한다. explicit `\\wsl.localhost\<distro>` pure-Linux 경로를 WSL profile에 전달할 때는 unquoted `-d`/`--distribution` 선택 distro와 source distro가 일치해야 하며, mismatch·bare WSL·quoted distro는 거부한다(`/mnt/<drive>`는 distro 공용 예외). 일반 `startupCommandOverride`는 `<claude.command> --resume <session-id>`와 `<codex.command> resume <session-id>` 두 정확한 세션 복원 형식만 허용하며(접두어는 디스크 settings 에서 재도출, [ADR-0125](../adr/0125-configurable-agent-launch-command.md)) raw viewer 문자열은 거부한다([ADR-0117](../adr/0117-codex-session-restore.md)). 내장 preview의 `source` 토글은 Rust `read_file_for_viewer`가 반환한 기존 raw text를 그대로 표시한다. HTML preview는 `srcdoc` iframe + `sandbox="allow-same-origin"` + 제한 CSP를 사용한다. Markdown은 `marked`의 동기 GFM 모드로 HTML을 만들고 `github-markdown-css`의 `markdown-body` 스타일을 iframe 문서에 내장한 뒤, HTML preview와 동일한 sanitizer/CSP 경로를 탄다. 스크립트, 이벤트 핸들러, 폼, iframe/object/embed, 위험 URL은 제거하며, 링크 클릭은 부모가 `openExternal`로 처리한다. 상대 이미지/CSS 등 로컬 상대 리소스는 이번 설계에서 지원하지 않고 차단한다. 임의 파일 노출을 피하기 위한 보수적 기본값이며, 상대 리소스가 필요해지면 별도 allowlist/custom endpoint/custom protocol 설계와 경계 테스트를 추가한다.

**사용량 (2)** — probe를 시작하지 않는 캐시 조회:

| Tool | 구현 방식 | 설명 |
|------|-----------|------|
| `get_claude_usage` | 백엔드 상태 | Claude 사용량 스냅샷 (config dir 당 1개). 최대 10분 낡을 수 있고(`capturedAtMs`) 조회가 probe 를 기동시키지 않는다 |
| `get_grok_usage` | 백엔드 상태 | Grok 사용량 스냅샷 (`GROK_HOME` 당 1개). 조회가 probe 를 기동시키지 않는다 |

**메모 (2)** — `cache/memo.json` 파일 시스템 기반, 읽기 전용:

| Tool | 구현 방식 | 설명 |
|------|-----------|------|
| `list_memos` | 파일 시스템 | `cache/memo.json`의 모든 `{ key, content }` 항목 (key 알파벳 정렬) |
| `read_memo` | 파일 시스템 | 특정 키의 메모 내용 조회 (없으면 에러) |

**Dev 전용 (20)** — laymux-dev(`19281`)에서만 `tools/list`와 `tools/call`에 노출:

| Tool | bridge method | 설명 |
|------|---------------|------|
| `set_app_theme` | 공통 settings snapshot/apply 경로 | 앱 테마 변경 |
| `update_profile` | 공통 settings snapshot/apply 경로 | 특정 프로필 부분 갱신 |
| `set_profile_defaults` | 공통 settings snapshot/apply 경로 | 프로필 기본값 부분 갱신 |
| `open_settings` | `ui.openSettings` | Settings 모달 열기 |
| `close_settings` | `ui.closeSettings` | Settings 모달 닫기 |
| `toggle_settings` | `ui.toggleSettings` | Settings 모달 토글 |
| `navigate_settings` | `ui.navigateSettings` | Settings 내부 섹션 이동 |
| `toggle_remote_access` | `ui.toggleRemoteAccess` | Remote Access 모달 토글 |
| `open_remote_access` | `ui.openRemoteAccess` | Remote Access 모달 열기 |
| `close_remote_access` | `ui.closeRemoteAccess` | Remote Access 모달 닫기 |
| `toggle_notification_panel` | `ui.toggleNotificationPanel` | 알림 패널 토글 |
| `set_hidden_items_open` | `ui.setHiddenItemsOpen` | 숨긴 항목 보관함 open 상태를 strict boolean으로 설정 |
| `toggle_pane_hidden` | `ui.togglePaneHidden` | pane hide 상태 토글 |
| `toggle_workspace_hidden` | `ui.toggleWorkspaceHidden` | workspace hide 상태 토글 |
| `simulate_hover` | `grid.simulateHover` | hover UI 검증용 pane hover 상태 시뮬레이션 |
| `set_edit_mode` | `grid.setEditMode` | grid edit mode 설정 |
| `set_pane_view` | `panes.setView` | pane view config 직접 변경 |
| `scroll_terminal` | `terminals.scroll` | live xterm viewport 상대 스크롤. PTY 입력 없이 `cols`/`rows`/`baseY`/`viewportY`/`isAtBottom` 반환 ([ADR-0025](../adr/0025-dev-terminal-viewport-automation.md)) |
| `dump_terminal_buffer` | `terminals.dumpBuffer` | live xterm의 reflow 완료 line model(`text`, `isWrapped`) 조회. WebGL 화면과 실제 버퍼 손상을 분리 진단 ([ADR-0025](../adr/0025-dev-terminal-viewport-automation.md)) |
| `create_android_pairing_payload` | 백엔드 상태 (`android_pairing::create_with_payload`) | Android 페어링 세션 생성 + QR payload 텍스트(`laymux://pair/v2?...`) 반환. **payload 는 페어링 시크릿을 포함**하며 debug 앱 딥링크 주입용(에뮬레이터, 카메라 스캔 불가). 뒷받침 함수가 `cfg!(debug_assertions)` 아니면 즉시 거부해 release 는 목록 은닉+호출 차단 이중 게이트 ([ADR-0176](../adr/0176-dev-android-pairing-payload-injection.md)) |

#### MCP Resources — 구독형 read-only 상태 (issue #202)

tool 폴링 대신 구독 가능한 read-only 상태를 MCP Resources 로 노출한다. 구현은 `automation_server/mcp_resources.rs`(URI 모델·구독 레지스트리) + `mcp.rs`(list/read/subscribe 핸들러).

| URI | 내용 |
|---|---|
| `workspace://active` | 활성 워크스페이스 (panes + activity) |
| `workspace://list` | 워크스페이스 요약 목록. `paneCount` 는 `list_workspaces(summary)` 와 같이 레이어 수. 각 항목의 `hidden`, 최상위 `pendingWorkspaceCloses`·`workspaceCloseServerTime`을 함께 싣는다. 갱신 알림은 Automation·MCP 경로의 변경만 보내므로 데스크톱 조작과 닫기 유예 만료 뒤에는 다시 읽는다 |
| `profile://list` | 터미널 프로파일 목록 |
| `terminal://{id}` | 단일 터미널 상태 |
| `terminal://{id}/output` | 최근 터미널 출력 (ANSI 제거 텍스트) |

- `resources/subscribe` 를 지원한다(`ServerCapabilities.enable_resources_subscribe`). 백킹 상태가 바뀌면 `notifications/resources/updated` 가 GET SSE 스트림으로 발행된다.
- `terminal://{id}` 계열은 resource template 로 노출된다. 대응하는 `list_*` tool 은 하위 호환으로 유지한다.

#### 구현 패턴

```rust
#[derive(Clone)]
pub struct McpHandler {
    state: ServerState,           // Arc<AppState> + AppHandle
    tool_router: ToolRouter<Self>,
    is_dev: bool,                 // release/dev tool gating
}

#[tool_router]
impl McpHandler {
    // 공용 헬퍼: 입력 본문 준비 (escape 변환 + enter 시 후행 개행 제거).
    // 제출용 CR은 포함하지 않는다 — write_input이 별도 write로 보낸다(#314).
    // 후행 개행을 제거하는 이유: 남으면 별도 CR과 합쳐져 `...\n\r`가 되어
    // Windows ConPTY/PSReadLine에서 줄바꿈만 되고 제출 안 됨. 내부 개행은 보존.
    fn prepare_input_body(data: &str, escape: bool, enter: bool) -> String { ... }
    // 공용 헬퍼: 입력 전송 — 본문 write 후, enter면 ENTER_CR_DELAY_MS(300ms)
    // 지연 뒤 제출용 CR(\r)을 별도 write. Codex TUI는 텍스트+CR을 한 번에 받으면
    // paste로 간주해 CR을 줄바꿈 처리하므로, CR을 분리해 보내야 Enter로 제출된다
    // (#314). WSL PTY는 ~40ms로도 됐으나 Windows ConPTY는 더 큰 간격이 필요.
    // 쓰기 직전 pane activity 와 (capture 시) 출력 버퍼 seq 를 per-terminal exec
    // 락 안에서 원자적으로 샘플링해 WriteOutcome{ bytes, activity, before_seq }로
    // 반환한다. 락 밖 샘플링이면 같은 세션의 다른 write 가 끼어들어 판정이 오염된다.
    async fn write_input(&self, terminal_id: &str, data: &str, escape: bool, enter: bool,
                         reply_to: Option<&str>, capture: bool)
        -> Result<WriteOutcome, CallToolResult> { ... }
    // 공용 헬퍼: PTY 쓰기
    fn write_pty(&self, terminal_id: &str, data: &[u8]) -> Result<usize, CallToolResult> { ... }

    // bridge 패턴: 프론트엔드 상태 조회/변경
    #[tool]
    async fn list_terminals(&self) -> Result<CallToolResult, ErrorData> {
        self.bridge("query", "terminals", "list", json!({})).await
    }

    // AppState 직접 접근 패턴: PTY 입력
    #[tool]
    async fn write_to_terminal(&self, p: WriteTerminalParam) -> Result<CallToolResult, ErrorData> {
        // 리턴: { written, bytes, terminalId, activity, (capture_ms 시) captureMs/response/responseTruncated }
        let out = self.write_input(&p.terminal_id, &p.data, p.escape, p.enter,
                                   p.reply_to.as_deref(), p.capture_ms.is_some()).await...
    }
}
```

**`write_to_terminal` / `write_to_neighbor` 리턴 계약** (#426):
- 대상 `terminalId`가 workspace layout에는 할당됐지만 전역 terminal startup queue 뒤에 있어
  PTY가 아직 없으면 404로 실패하지 않는다. 프론트엔드 내부
  `terminals.prepareForAutomation` 브리지가 해당 pane을 다음 순서로 우선한다. 대상이 비활성
  workspace에 있어도 활성 workspace·포커스는 바꾸지 않고, 그 workspace를 숨긴 채 마운트해
  대상 pane만 rendererless로 시작한다([ADR-0324](../adr/0324-automation-never-navigates-user.md)). REST
  `POST /terminals/{id}/write`와 MCP `write_to_terminal` 모두 세션 준비를 최대 20초 기다린 뒤 쓴다.
  이미 시작 중인 terminal은 선점하지 않으며 Automation 요청도 전역 동시 시작 수를 늘리지
  않는다([ADR-0043](../adr/0043-global-terminal-ready-startup-slot.md)).
- `focus_terminal`은 terminal store 등록 전에도 deterministic terminal id를 workspace
  layout에서 해석해 workspace 전환 + pane focus를 먼저 적용하고, PTY 준비 완료 후
  응답한다. 따라서 여러 pane을 순차 시작하는 중이거나 시작 완료 전에 다른
  workspace로 전환한 경우에도 focus/write 계약이 유지된다.
- `activity`: 쓰기 **직전** 대상 pane 상태. `{"type":"shell"}` | `{"type":"running"}` |
  `{"type":"interactiveApp","name":"Codex"}`. codex/claude 인 줄 알고 보냈는데 shell 로
  빠진 경우를 호출 즉시 감지하기 위한 필드. 락 안에서 샘플링해 write 와 원자적.
- `capture_ms`(opt-in): 주면 write 후 그만큼(상한 10000ms) 대기했다가 대상이 새로 낸
  출력을 ANSI 제거 + tail 절단(상한 2000자)해 반환한다. 정상 성공은 `captureMs` +
  `response` + `responseTruncated`를 포함한다. pre-write registry/ring sampling 실패는 PTY write
  전에 tool error다. write 성공 뒤 capture가 실패하면 빈 성공으로 바꾸지 않고 `written=true`,
  byte count, target id, `captureFailed=true`, `captureError`, `sideEffect`를 보존한 tool error를
  반환하므로 호출자가 이미 적용된 입력을 맹목적으로 재시도하지 않는다. 대기는 exec 락 밖에서
  하므로 같은 pane의 다른 write를 블록하지 않는다.
- 교차 MCP 세션 write도 `AppState.exec_locks`의 terminal id·generation별 공용 락으로 직렬화한다(#427). MCP handler마다 별도 락을 만들지 않는다.

#### Tool 추가 시

1. `mcp.rs`에 파라미터 구조체 추가 (`#[derive(Deserialize, JsonSchema)]`)
2. `#[tool_router] impl McpHandler` 블록에 `#[tool(description = "...")]` 메서드 추가
3. bridge_request 또는 AppState 직접 접근으로 구현
4. JSON Schema가 매크로에 의해 자동 생성됨 — 수동 정의 불필요

#### 설정

**앱 내 등록 ([ADR-0325](../adr/0325-agent-mcp-registration.md))** — Settings의 Claude·Codex·Grok 페이지 "Laymux MCP 연결"에서 실행 환경(Windows·WSL 배포판)별로 등록 상태를 확인하고 등록·제거한다. Tauri 명령 `manage_agent_mcp({request: {provider, operation: status|install|remove, distro, configDir, cached}})`가 처리한다. Windows(native)는 helper 라이브러리 `laymux_agent_hook::mcp::manage`를 프로세스 안에서 호출하고, WSL은 `wsl.exe -d <distro> --exec laymux-agent-hook-wsl mcp <provider> <operation> <name> <port> [configDir]`를 실행한다(대기 20초). `configDir`는 `CLAUDE_CONFIG_DIR`/`CODEX_HOME`/`GROK_HOME`와 같은 의미의 절대 경로이며 비우면 프로세스 환경 변수, 그다음 기본 위치를 쓴다.

| provider | 파일 | 항목 |
|---|---|---|
| claude | `$CLAUDE_CONFIG_DIR/.claude.json` (기본 `~/.claude.json`) | `mcpServers.<name> = {"type":"http","url":...}` |
| codex | `$CODEX_HOME/config.toml` (기본 `~/.codex`) | `[mcp_servers.<name>] url` |
| grok | `$GROK_HOME/config.toml` (기본 `~/.grok`) | `[mcp_servers.<name>] url` |

- 이름·포트는 빌드가 정한다: release `laymux`·19280, dev `laymux-dev`·19281.
- 검사 시점(ADR-0324와 같은 수명): `request.cached = true`인 `status`는 앱 실행 동안의 `AppState.agent_mcp_inspections` 결과(성공·오류)를 그대로 반환하고, 없을 때만 한 번 검사한다. `cached`가 없거나 false인 `status`(Settings "다시 확인")와 `install`·`remove`는 항상 파일을 읽고 캐시를 갱신한다. `install`·`remove`가 실패하면 대상을 캐시에서 지운다. 상대 `configDir`는 캐시 전에 거부한다. Settings는 설정 폴더 입력을 blur·Enter에서만 확정한다. `get_agent_hook_updates({automatic: true})`가 처음 불릴 때 백그라운드로 native와 실행 중인 WSL 기본 위치를 한 번 채운다. WSL은 `laymux-agent-hook-wsl mcp all status <name> <port>` 한 번으로 세 CLI를 확인한다. 정지한 WSL은 시작하지 않는다.
- 응답: `{provider, configPath, name, url, currentUrl, state: missing|installed|different|unverified, installed, disabled, reachable}`. `url`은 해당 환경에서 닿는 주소이고 WSL에서 응답하는 호스트가 없으면 `null`이다(설치 거부, 기존 항목은 `unverified`). stdio 전용 필드(`command`·`args`·`env`·`env_vars`·`cwd`)가 남았거나 Claude `type`이 `http`가 아니면 주소가 같아도 `different`다.
- WSL 호스트 후보: `127.0.0.1` → `/proc/net/route` 기본 게이트웨이 → `/etc/resolv.conf` nameserver, 각각 `GET /api/v1/health` 200 확인.
- 결과 문서를 다시 파싱해 변경이 적용됐는지 확인하고, 새 파일과 백업(`<파일>.laymux-backup`)을 임시 파일로 기록·fsync한 뒤 원본과 같을 때만 rename한다. `config.toml`은 훅 설치기와 같은 `.laymux-hooks.lock`을 `try_lock`으로 잡는다(경합 시 즉시 실패). 같은 이름 항목의 다른 필드(Codex 도구 승인 등)와 나머지 키 순서·TOML 서식은 보존한다.

**스크립트 등록** — `scripts/setup-mcp.sh` (WSL/Linux) 또는 `scripts/setup-mcp.ps1` (Windows PowerShell)을 실행하면 `claude mcp add-json`으로 MCP 설정을 자동 등록한다. 인증 불필요 — URL만 등록하면 영구 유효 (laymux 재시작해도 재등록 불필요).

```bash
# 전역 등록
./scripts/setup-mcp.sh

# 프로젝트별 등록
./scripts/setup-mcp.sh --project

# dev 인스턴스 대상
./scripts/setup-mcp.sh --dev

# laymux가 꺼져있어도 강제 등록
./scripts/setup-mcp.sh --force
```

#### Troubleshooting

**WSL에서 MCP 연결 안 됨**

WSL2 네트워킹 모드에 따라 Windows 호스트 접근 IP가 다르다:

| WSL2 모드 | Windows 호스트 IP | `ip route` 게이트웨이 |
|-----------|-------------------|----------------------|
| NAT (기본) | `172.x.x.x` (Hyper-V 게이트웨이) | `172.x.x.x` ✅ |
| 미러링 (networkingMode=mirrored) | `127.0.0.1` | 공유기 IP (192.168.0.1 등) ❌ |

`setup-mcp.sh`는 `127.0.0.1` → 게이트웨이 → 네임서버 순으로 health check하여 연결 가능한 IP를 자동 선택한다. 수동 확인:

```bash
# WSL에서 직접 연결 테스트
curl -s http://127.0.0.1:19280/api/v1/health    # 미러링 모드
curl -s http://$(ip route show default | awk '{print $3}'):19280/api/v1/health  # NAT 모드
```

연결 가능한 IP를 확인한 후 수동 등록:

```bash
claude mcp add-json -s user laymux '{"type":"http","url":"http://<IP>:19280/mcp"}'
```

**Windows에서 MCP 연결 안 됨**

1. laymux가 실행 중인지 확인: `curl -s http://127.0.0.1:19280/api/v1/health`
2. Claude Code에서 `/mcp`로 등록 상태 확인
3. `~/.claude.json`의 `mcpServers.laymux` 항목에 불필요한 `headers` 필드가 있으면 제거

**공통 체크리스트**

- 포트: release=19280, dev=19281 (고정)
- URL 형식: `http://<IP>:<PORT>/mcp` (trailing slash 없음)
- 인증 헤더 불필요 — `headers` 필드가 있으면 오히려 문제 가능
- Claude Code 재시작 필요 (MCP 설정 변경 후)

## 13. Remote UI API

Remote UI API는 사람이 브라우저에서 laymux를 조작하기 위한 Direct Remote Mode 계약이다. 같은 axum 서버에 붙지만 Automation API/MCP와 route namespace, 인증, Origin/CORS, 세션 모델을 분리한다([ADR-0013](../adr/0013-direct-remote-mode.md)). Automation API의 `REGISTERED_ROUTES`/docs 검증 대상이 아니며 브라우저 entry는 `/remote/`, 제어 API는 `/remote/v1/*` 네임스페이스를 사용한다.

### 13.0 Browser Entry

| Endpoint | Method | 용도 |
|---|---|---|
| `/remote` | GET | `/remote/`로 redirect |
| `/remote/` | GET | 브라우저에서 직접 여는 Direct Remote Mode entry |
| `/remote/vendor/xterm.css` | GET | `/remote/` 전용 xterm.js 스타일 |
| `/remote/vendor/xterm.js` | GET | `/remote/` 전용 xterm.js 브라우저 빌드 |
| `/remote/vendor/addon-fit.js` | GET | `/remote/` 전용 xterm fit 애드온 |
| `/remote/vendor/addon-web-links.js` | GET | `/remote/` 전용 xterm 평문 URL 링크 애드온 |
| `/remote/font/{token}.{ttf\|otf}` | GET | 데스크톱 터미널 폰트 사본 (ADR-0077). `token` = 콘텐츠 sha256 앞 16 hex |
| `/remote/manifest.webmanifest` | GET | 홈 화면 설치용 web app manifest (ADR-0091) |
| `/remote/pwa/{file}` | GET | manifest launcher 아이콘과 `apple-touch-icon` PNG |

`/remote`와 `/remote/`는 remote가 실효적으로 켜져 있고(`settings.remote.enabled || runtimeRemoteAccess.enabled`), 실효 remote token이 있으며, remote IP allowlist를 통과할 때 응답한다. Cloud tunnel 내부 요청은 크레이트 내부 전용 `TunnelAuthorized` marker가 있을 때 token/IP/Origin 검사를 우회하지만, 이 page route도 실효 enabled gate는 반드시 통과해야 한다. 이 HTML 문서 자체는 토큰 값을 요구하지 않지만, 페이지가 호출하는 `/remote/v1/*` 제어 API는 아래 인증 정책을 그대로 따른다. 사용자는 브라우저 주소창에서 `http://<laymux-host>:19280/remote/` 또는 dev의 `:19281/remote/`를 열고 remote token을 입력해 controller lease를 claim한다. 편의를 위해 `/remote/#token=<url-encoded-token>`도 허용하며, 이 값은 remote 페이지의 token 입력란을 미리 채우는 용도다. fragment는 HTTP 요청에 포함되지 않으므로 링크 공유용 prefill에는 query string보다 이 형태를 우선 사용한다.

`state.db`의 machine 영역은 Remote 설정의 영속 정본이다. Rust는 앱 시작 시 `settings.remote`를 `AppState.remote_access`의 메모리 snapshot으로 적재하고, `save_settings`/`reset_settings` 및 cloud pairing/disconnect 설정 저장이 디스크에 성공한 뒤 같은 snapshot을 갱신한다. `save_settings`/`reset_settings`가 실효 enabled 상태를 바꾸면 snapshot 교체와 owner gate 전환을 한 트랜잭션으로 시작하고 `remote-control-changed`를 발행하며, 전환 결과에 맞춰 cloud tunnel lifecycle도 reconcile한다. 실효 enabled는 그대로지만 `cloudAccessMode`가 바뀌면 실행 중인 Cloud tunnel만 재시작한다. cloud pairing/disconnect는 access gate와 access mode를 건드리지 않고 pairing 소유 필드만 snapshot에 반영한다. human-control permit 생성과 resize/write 입력 핫패스는 이 snapshot에 runtime access override만 합성하며 설정 파일을 다시 읽거나 JSON migration·validation을 수행하지 않는다. loader 결과가 `Recovered`이면 frontend save와 backend patch는 모두 원본을 보존하며 실패한다. loader가 원문에 결부한 `recoveryRevision`과 현재 원문의 revision이 일치하는 복구 모달 승인만 `acknowledge_settings_recovery(expectedRecoveryRevision)`로 lenient recovery 결과를 atomic replace할 수 있다. 오류는 `{kind:"recoveryDocumentRejected",message}`와 `{kind:"runtimeReconcileFailed",message}`로 구분한다. document 거절만 최신 dropped path를 다시 로드하고, commit 뒤 runtime 실패는 모달과 write-block을 유지해 같은 command로 재조정을 재시도한다. 프론트는 성공 반환본을 store에 적용한 뒤 persistence를 재개한다. `reset_settings`는 사용자가 선택한 별도 초기화 경로다.

현재 브라우저 entry는 Rust remote server가 self-hosted xterm.js 자산을 콘텐츠 해시 `/remote/asset/*`(호환용 `/remote/vendor/*` 병행, [ADR-0169](../adr/0169-remote-client-hashed-immutable-assets-and-gzip.md))에서 제공하는 중간 구현이다. CDN이나 Vite dev server에 의존하지 않으며, 출력 WebSocket의 PTY byte stream을 xterm에 그대로 기록하고 xterm 입력/resize 이벤트를 Remote UI API로 다시 보낸다. ADR-0013의 최종 목표인 같은 React bundle 기반 Full UI/Focused UI 전환과 `RemoteHttpWsClient` adapter 추출은 후속 리팩터링 대상이다.

#### Android Cloud entry, native Google login과 QR v2

Cloud dashboard에서 instance를 선택해 pairing 표면에 진입하면 실제 Cloud WebView는 하위 레이어에서 계속 `VISIBLE`로 렌더링되고, 네이티브 Material bottom sheet가 그 위의 modal pairing UI를 소유한다([ADR-0178](../adr/0178-android-pairing-native-material-bottom-sheet.md), [ADR-0179](../adr/0179-android-connection-settings-from-dashboard-menu.md), [ADR-0212](../adr/0212-android-pairing-invitation-copy-paste.md)). sheet는 현재 선택의 상태·session open/취소·QR scan/clipboard 붙여넣기/재pairing·dismiss만 표시하고 저장된 pairing/보호 설정을 포함하지 않는다. 정적 dashboard 복제나 snapshot을 사용하지 않는다. sheet 동안 Cloud WebView는 disabled·focus 제외 상태이고 접근성 descendants도 숨기며 Cloud bridge action도 거부한다. native dialog가 scrim·drag·swipe/system back dismiss·inset·modal 접근성을 담당하고, pairing·생체·E2E action은 JavaScript bridge 없이 Kotlin 함수에 직접 연결한다. 뒤 Cloud JavaScript가 계속 실행되더라도 native는 현재 전면 surface가 Cloud일 때만 account bridge 호출을 받는다. Cloud 배경은 비신뢰 문맥이며 dialog의 modal 차단과 Cloud WebView 비활성화를 함께 강제한다. sheet를 닫으면 Cloud 입력·접근성을 복구하고, PC Remote 표면으로 전환하면 sheet와 Cloud WebView를 숨긴 뒤 secure WebView를 표시한다.

`apps/android`는 [ADR-0149](../adr/0149-android-thin-wrapper-runs-desktop-owned-remote-ui.md)에 따라 Cloud account WebView와 E2E Remote secure WebView를 분리하고, 그 사이의 pairing 단계는 [ADR-0178](../adr/0178-android-pairing-native-material-bottom-sheet.md)의 native UI로 둔다. Cloud WebView entry는 빌드에 설정된 public HTTPS origin의 `/app/android`다. 이 WebView는 그 exact origin의 top-level navigation만 허용하고 기존 Cloud landing/dashboard와 HttpOnly `laymux_session` cookie를 사용한다. JavaScript interface는 `LaymuxCloud.signInWithGoogle(nonce)`, `selectInstance(instanceId)`, `selectInstanceRoute(instanceId,tailscaleUrl)`와 `openConnectionSettings(instanceId)`만 제공하며 pairing metadata·QR·seed·session key·Remote HTTP/output bridge를 제공하지 않는다. 모든 instance ID는 canonical UUID validation을 거치며, settings 호출도 현재 전면 surface가 Cloud일 때만 처리한다. Android app-mode HTML은 `frame-src 'none'`·`frame-ancestors 'none'` CSP와 `X-Frame-Options: DENY`를 보내 all-frame JavaScript interface가 nested document에 노출되지 않게 한다. dashboard의 Android app mode는 기존 instance 목록을 그대로 렌더하되 online Connect form만 canonical instance UUID 선택 호출로 바꾸고 browser `/app/connect`와 Tailscale action은 표시하지 않는다. 각 PC 카드의 `…`에는 Android app-mode에서만 `연결 설정`을 추가하고 bridge capability가 없으면 JavaScript가 이 항목을 숨긴다([ADR-0179](../adr/0179-android-connection-settings-from-dashboard-menu.md)).

Google authorization endpoint는 embedded WebView에서 열지 않는다. `/app/android`는 anonymous signed session에 32-byte CSPRNG nonce를 저장하고 정확히 43자 base64url 값으로 native bridge에 제공한다. Android Credential Manager는 이 값을 `nonce`로, server Web client ID를 audience로 사용해 명시적 Sign in with Google ID token을 받는다. native는 token을 JavaScript 또는 WebView request에 반환하지 않는다. Android cookie store에서 Cloud WebView의 anonymous HttpOnly session cookie를 읽어 별도 native HTTPS stack의 같은 exact Cloud origin 고정 `POST /api/android/auth/google`에 결합하고, `application/x-www-form-urlencoded`의 단일 `id_token` 필드로 제출한다. redirect를 자동 추적하지 않으며 성공은 정확한 `303 /dashboard?client=android`와 CR/LF 없는 bounded `Set-Cookie`가 함께 있을 때뿐이다. 그 cookie를 Android cookie store에 비동기로 설치하고 성공 callback을 모두 받은 뒤 동기 flush를 마쳐야 dashboard를 GET하며, 설치 거부 시 navigation 없이 실패 닫힘한다. Cloud는 body를 16 KiB, token을 12 KiB로 제한하고 IP별 기본 60초당 10회 rate limit을 적용한다. Google 서명·issuer·audience·expiry와 session-bound single-use nonce를 모두 검증한 뒤 기존 user를 upsert하고 기존 HttpOnly session cookie를 발급한다. nonce mismatch와 재사용은 거부한다.

pairing manager는 연결용 native Material bottom sheet와 관리용 native Material alert dialog로 나뉘며 각 typed Kotlin raw state에서 단일 presentation을 계산한다([ADR-0179](../adr/0179-android-connection-settings-from-dashboard-menu.md), [ADR-0212](../adr/0212-android-pairing-invitation-copy-paste.md)). sheet의 scan/clipboard 붙여넣기/재pairing과 session open, 설정 dialog의 instance별 ACK 재시도·생체 보호 설정·key 확인/삭제는 기존 native 함수에 직접 연결하고 pairing 전용 HTML·JavaScript interface를 두지 않는다. 설정 dialog는 dashboard `…`에서 받은 instance 하나만 표시하고 dismiss 시 기존 dashboard 문서의 입력·접근성과 Cloud bridge를 복구한다. secure WebView는 아래 AEAD resource용 synthetic origin의 PC Remote 문서만 표시한다. `LaymuxNative` interface는 E2E HTTP/output transport, 현재 session disconnect, 외부 링크 열기만 제공하며 secret byte·pairing ID·client nonce를 반환하지 않는다. native는 숨겨진 이전 문서가 권한을 유지하지 않도록 현재 전면 surface가 Remote일 때만 이 interface의 transport·output·disconnect·외부 링크 동작을 처리한다. secure WebView는 다중 창을 켜지 않고 off-origin navigation을 거부하므로 Remote 문서의 터미널 링크는 `openExternalUrl(url)` 하나로 native에 넘긴다. native는 공백·제어문자 부재, `http`/`https` scheme, 비어 있지 않고 userinfo 없는 authority를 다시 검증하고 scheme만 소문자로 정규화한 뒤, `ACTION_VIEW`+`CATEGORY_BROWSABLE`+`FLAG_ACTIVITY_NEW_TASK`로 OS 브라우저를 시작한다. path·query·fragment는 검증하지 않고 그대로 넘긴다. `java.net.URI`는 WHATWG URL이 이스케이프하지 않는 문자를 거부해 정상 링크를 삼키므로 사용하지 않는다. 검증 실패는 무시하고 처리할 activity가 없으면 toast로 실패 닫힘하며, 앱은 `http`/`https` intent filter를 선언하지 않는다([ADR-0162](../adr/0162-android-remote-link-opens-os-browser.md)). Cloud dashboard가 선택한 instance가 있으면 그 instance와 정확히 일치하는 저장된 confirmed pairing 또는 새로 스캔/붙여넣은 초대만 ACK와 session open에 사용한다. 선택한 PC의 confirmed 레코드가 없으면 다른 저장 pairing을 대체 선택하지 않고 새 초대를 요구하며, 기존 pending 레코드의 ACK 재시도는 해당 PC의 연결 설정에서만 제공한다. 선택 변경은 기존 native E2E session을 먼저 닫는다([ADR-0154](../adr/0154-android-multi-instance-pairing-vault.md)).

Remote 전면 surface gate는 bridge 권한의 필요조건일 뿐 충분조건이 아니다. APK는 Remote에서 Cloud·pairing으로 나갈 때 secure WebView를 폐기하고 새 문서 세대를 설치한다. 다음 session은 그 새 세대만 승인하며 JavaScript interface, encrypted resource loader와 binary output listener는 호출을 만든 문서 세대가 현재 설치·승인 세대와 모두 일치할 때만 동작한다. 따라서 이전 PC 문서의 지연 callback이나 in-flight resource 요청은 다음 PC session에 도달하지 않는다.

Android secure WebView는 인증된 Remote 문서 로드가 끝나 로딩 overlay를 내린 다음 UI turn에 touch 기반 view focus를 복원한다. 이 지연 callback은 실행 직전에 Remote 전면 surface·secure WebView identity·문서 세대를 다시 검증한다. native view focus만 준비하고 DOM editor를 자동 focus하거나 IME를 열지는 않으며, 첫 `Keyboard` 사용자 gesture가 Remote Composer editor의 유효한 InputConnection을 만들 수 있게 한다. APK가 띄우는 Remote 문서도 coarse pointer이므로 §13의 pointer 축 focus 계약([ADR-0196](../adr/0196-remote-coarse-pointer-attach-defers-input-focus.md))이 그대로 적용된다 — 페이지 역시 물리 키보드 미연결·미지원 상태에서는 attach 완료 시 입력 surface를 focus하지 않으므로 native와 DOM 양쪽이 같은 첫 gesture를 기다린다. 연결이 확인된 물리 키보드는 ADR-0275의 안전한 포커스 복구 예외를 적용한다.

Android system back은 secure WebView보다 위에 표시된 native Remote loading/cancel overlay를 먼저 `cancelRemoteConnection()`으로 취소하고, 없으면 Remote 문서를 벗어나기 전에 고정된 `window.laymuxRemoteUi.dismissTopLayer()`를 평가한다([ADR-0219](../adr/0219-android-back-defers-to-remote-ui-stack.md)). 이 함수는 OAuth relay modal → FileViewer overlay → Composer 별표 편집기 → drawer 하위 화면 → 열린 Dock disclosure → drawer → Composer recall/autocomplete 순서로 현재 보이는 최상위 레이어 하나만 닫고 소비 여부만 반환한다. Composer popup의 자체 z-index는 부모 stacking context 안에 있으므로 drawer·scrim보다 아래이며, focus를 유지한 채 drawer를 여는 widget 경로에서도 실제 적층 순서를 따른다. Android native는 DOM·drawer view·viewer mode를 해석하지 않으며, 문서 세대와 Remote 전면 surface가 callback 시점에도 유효할 때만 그 결과를 받는다. OAuth modal을 닫으면 진행 중인 begin·forward revision도 무효화해 늦은 응답이 새 relay session을 지우거나 native relay·OS browser·browser popup·현재 modal 상태를 다시 만들지 못하게 한다. native overlay나 문서 레이어가 닫히면 이전 disconnect 경고와 표시 중인 경고 Toast를 해제하고, 닫을 레이어가 없을 때만 첫 back 경고·2초 안의 두 번째 back disconnect 정책을 적용한다. Remote surface 이탈과 실제 disconnect에서도 과거 Toast를 취소한다. 연속 back 평가가 진행 중인 동안 중복 평가는 시작하지 않는다.

Android가 QR scan 또는 명시적 clipboard 붙여넣기로 입력받는 초기 초대 계약은 다음 한 줄 URI다.

```text
laymux://pair/v2?endpoint=<percent-encoded-origin>&instance=<id>&pairing=<base64url-16-byte-id>&expires=<unix-seconds>&secret=<base64url-32-byte-seed>&label=<optional>
```

| 필드 | 계약 |
|---|---|
| `endpoint` | userinfo/query/fragment/path가 없는 HTTPS origin. debug의 loopback `http://127.0.0.1[:port]`·`http://[::1][:port]`만 예외 |
| `instance` | `[A-Za-z0-9][A-Za-z0-9._-]{0,127}` |
| `pairing` | 정확히 16바이트를 padding 없이 인코딩한 22자 base64url 초대 식별자 |
| `expires` | 발급 시각에서 300초 뒤인 양의 Unix epoch seconds. Android와 desktop 모두 `now >= expires`를 만료로 처리 |
| `secret` | 정확히 32바이트를 padding 없이 인코딩한 43자 base64url |
| `label` | 선택, 비어 있지 않은 제어문자 없는 80자 이하 표시 이름 |

scheme=`laymux`, authority=`pair`, path=`/v2`가 정확해야 하며 필수 필드 누락, 중복 key, 알 수 없는 key, fragment, 잘못된 길이·문자·만료 시각은 전부 거부한다. clipboard 입력은 사용자가 native sheet의 action을 누를 때만 첫 text item을 읽고 trim하며, 빈 값과 4 KiB 초과 값을 URI parse 전에 거부한다. 앱은 clipboard를 자동 감시·읽기·삭제하지 않는다. QR/clipboard seed는 Android private preferences의 `pairing:<instanceId>`별 storage version 4 envelope에 AES-256-GCM ciphertext로만 저장한다. 같은 instance를 다시 스캔하거나 붙여넣으면 그 envelope만 교체하고 다른 PC 레코드는 보존한다. 표시용 endpoint·instance·pairing·expires·client nonce·confirmed-at·label은 비밀이 아닌 metadata로 분리해 `loadMetadata()` 목록 조회가 wrapping key 초기화나 seed decrypt를 유발하지 않으며 앱 backup은 비활성화한다. native pairing sheet는 표시하는 endpoint·instance·confirmed-at·label만 사용하고 protocol 재시도 값인 pairing id와 client nonce는 UI 계층에 전달하지 않는다. 이전 version 3 `pairing` singleton은 migration·fallback read 없이 vault 초기화 때 폐기한다([ADR-0212](../adr/0212-android-pairing-invitation-copy-paste.md)).

보호 정책의 저장값은 `biometric`(미설정 시 기본)과 명시적 opt-out인 `keystoreOnly`뿐이다. `biometric`은 alias `com.laymux.android.pairing-wrap.v2.biometric`의 auth-per-use AES key와 `BIOMETRIC_STRONG`만 허용하는 `BiometricPrompt.CryptoObject`를 사용한다. PIN·패턴 fallback은 없고 생체 hardware/등록이 없으면 QR 저장과 seed 사용을 막는다. 이 차단 상태의 pairing 화면은 `보호 설정 열기`로 별도 연결 설정 dialog에 이동해 `keystoreOnly` opt-out 방법을 표시하되 정책을 자동 변경하지 않는다. `keystoreOnly`는 alias `com.laymux.android.pairing-wrap.v2.keystore-only`의 사용자 인증 없는 AES key를 사용한다. wrapping key는 PC별이 아니라 보호 정책별 하나이며 해당 정책의 모든 envelope가 공유한다. 개별 pairing 삭제는 envelope만 지우고 alias를 유지한다. 정책을 바꾸면 모든 pairing과 두 alias를 삭제하고 모든 PC의 재pairing을 요구한다. 생체 등록 집합 변경도 biometric alias를 무효화해 그 alias를 공유하는 pairing을 사용할 수 없게 한다. 앱 시작·metadata 목록 조회에는 인증을 요구하지 않고 QR seed 저장, instance별 키 보호 확인, 실제 seed 사용에만 요구한다.

생체 프롬프트는 activity가 resume 상태일 때만 띄운다. API 28의 `androidx.biometric`은 내부적으로 AppCompat dialog를 사용하므로 host Activity는 AppCompat에서 파생된 `Theme.Material3`를 사용한다. QR 스캐너는 별도 activity라 결과 callback이 host resume보다 먼저 도착할 수 있고, 그 시점의 `BiometricPrompt`는 표시도 callback도 없이 사라져 pairing 상태가 영구히 pending으로 남는다. paused 상태에서 요청한 프롬프트는 host의 FragmentManager가 resume을 dispatch한 뒤(`onPostResume`) 실행한다. 대기 슬롯은 하나뿐이라 이미 대기 중이면 새 요청을 거부하고 그 요청이 준비한 비밀을 즉시 닫으며, 앱이 백그라운드로 가면 `onStop`에서 대기 요청을 폐기하고 보관 중인 seed·decryption을 닫는다. 스캔 결과 Task는 listener에서 즉시 버려 QR 문자열의 seed가 activity 수명 동안 heap에 남지 않게 하고, 이미 파괴된 activity로 도착한 스캔 결과는 seed를 닫고 버린다. QR scan을 시작하면 `ModuleInstallClient.installModules`로 Google Code Scanner module을 요청하고 already-installed 응답 또는 install completed 상태 뒤에만 기존 scanner를 연다. 설치 실패·취소·일시 중지는 현재 시도를 끝내고 인터넷 연결 후 재시도하라고 안내하며, 설치 중 앱이 background로 가면 자동 scanner 실행을 취소한다. Google Play services 구버전과 카메라 권한 거부는 각각 업데이트와 권한 허용으로 구분해 안내한다. 진행 중인 작업 때문에 스캔·확인·세션 열기·보호 설정 변경을 거부할 때는 반드시 사유 문구를 함께 보내 현재 native pairing surface가 비활성화한 action을 다음 render에서 복구한다. Cloud/Remote WebView container는 system bar와 display cutout inset을 padding으로 흡수하고 native Material dialog는 자체 window inset을 적용한다. targetSdk 36은 창을 항상 edge-to-edge로 그리므로 이 처리가 없으면 PC 소유 Remote page의 상단 메뉴나 pairing action이 system bar에 가려진다.

데스크톱 Tauri IPC는 `get_android_pairing_status() -> { paired, phase, endpoint, instanceId, expiresAt, confirmedAt }`, `create_android_pairing_qr() -> { status, qrSvg, pairingPayload }`, `revoke_android_pairing() -> AndroidPairingStatus` 세 개다. `phase`는 `none | pending | confirmed`이고 기존 `paired`는 record 존재 여부와 호환되는 필드라 pending에서도 `true`다. create command는 UI 인자를 받지 않고 현재 `cloudServerBaseUrl`과 `cloudInstanceId`만 사용한다. Rust가 OS CSPRNG로 32바이트 seed와 독립된 16바이트 pairing id를 생성하고 QR SVG를 만든 뒤, v2 pending record를 OS keyring service `laymux`(debug는 `laymux-dev`), account `android-pairing-v1`에 저장한다. 저장이 성공해야 SVG와 동일 초대 URI를 반환하며, 새 발급은 기존 record를 회전한다. payload는 zeroizing Rust field에 두고 `Debug`에서 redaction하지만 Tauri IPC를 지난 JavaScript 문자열과 system clipboard는 zeroize할 수 없다. status는 계속 비밀이 아닌 metadata만 포함한다. Remote Access 모달은 cloud identity가 있을 때만 생성 버튼을 활성화하고, payload를 DOM 텍스트·접근성 이름·로그에 넣지 않은 채 pending 초대의 명시적 copy action에만 사용한다. 새 발급·폐기 요청을 시작한 즉시 이전 QR SVG와 payload를 숨기고, pending 동안 2초 간격으로 status를 갱신해 confirmed·expired에서도 메모리의 QR SVG와 payload를 함께 폐기하며, 모달을 닫을 때는 component lifetime과 함께 폐기한다. 명시적 revoke와 `cloud_disconnect`, 다른 instance 또는 server origin으로 cloud pairing이 성공한 경우는 기존 keyring record를 삭제한다. 초대 생성의 identity snapshot 조회부터 record 저장까지, ACK 확정, 상태 조회의 만료 삭제와 이 세 폐기 경로는 pairing lifecycle mutex로 직렬화한다. 이 mutex는 `AppState.remote_access`보다 먼저 잡아 폐기 완료 뒤 옛 identity의 생성 작업이 record를 되살리지 못하게 한다([ADR-0212](../adr/0212-android-pairing-invitation-copy-paste.md)).

Android는 저장과 같은 작업에서 만든 16바이트 client nonce를 metadata에 보존하고 `POST <endpoint>/api/android/pair/ack`에 `{version:1,instanceId,pairingId,clientNonce,clientProof}`를 보낸다. `clientProof`는 seed를 key로 하고 `laymux.android-pair.request.v1` domain과 pairing id·instance id·client nonce를 length-prefix framing한 HMAC-SHA-256이다. 응답 `{version:1,instanceId,pairingId,clientNonce,confirmedAt,serverProof}`의 echo field와 `laymux.android-pair.response.v1` domain HMAC을 모두 검증한 뒤에만 Android metadata를 confirmed로 바꾼다. 네트워크 실패 시 같은 nonce를 유지하며, 재시도는 저장된 seed 사용이므로 기본 정책에서 다시 강한 생체 인증을 요구한다.

cloud server의 `/api/android/pair/ack`는 browser session·relay cookie 없이 public origin에서만 받는 좁은 전달 route다. exact schema, 2 KiB request, 8 KiB response, IP·instance별 rate/concurrency limit를 적용하고 body의 `instanceId`로 온라인 tunnel만 찾은 뒤, caller가 바꿀 수 없는 `POST /remote/v1/e2e/pair/ack`·빈 query·고정 JSON header로 전달한다. relay는 seed를 받거나 proof를 검증·저장하지 않는다. desktop route는 기존 `remote_guard`와 enabled gate를 따르고 lifecycle mutex 안에서 HMAC·pairing id·instance·expiry를 검증한다. 첫 유효 nonce를 confirmed로 저장하고 같은 nonce 재시도는 같은 confirmed-at 응답을 재현하며, 다른 nonce는 `409`, 없는/불일치/잘못된 proof는 `401`, 일치하지만 만료된 pending 초대는 삭제 후 `410`이다.

#### Android E2E data session과 encrypted RPC

확정된 pairing은 [ADR-0146](../adr/0146-android-e2e-session-and-encrypted-remote-rpc.md)의 challenge→establish handshake로 15분 비활성 timeout을 가진 메모리 전용 session을 연다. challenge 응답에는 proof에 실리지 않는 표시 전용 `compatVersion`이 붙는다([ADR-0172](../adr/0172-android-e2e-compat-version-gate.md)) — desktop과 앱이 공유하는 호환 번호로, 비호환 계약 변경이 실릴 때만 1씩 올린다(현재 2 — binary RPC 요청 envelope([ADR-0351](../adr/0351-android-e2e-binary-rpc-streamed-through-relay.md))에서 1→2, 정본은 `android_e2e/mod.rs`와 `E2eProtocol.COMPAT_VERSION`). 앱은 자기 번호와 다르면 "PC를 업데이트하세요"/"앱을 업데이트하세요" 안내로 연결을 거부하고, 필드 부재는 버저닝 도입 전 desktop = PC 구버전으로 취급한다. 앱의 strict 응답 검증에서 이 필드만 optional이다. `POST /api/android/e2e/session/challenge`는 `{version:1,instanceId,pairingId,clientNonce,clientSessionNonce}`를 고정 desktop path `/remote/v1/e2e/session/challenge`로 전달한다. desktop은 OS CSPRNG 16바이트 `challengeId`, 32바이트 `serverNonce`, 정확히 60초 뒤 `challengeExpiresAt`을 만들고 `laymux.android-e2e.challenge.response.v1` domain HMAC으로 모든 echo와 challenge를 인증한다. `now >= challengeExpiresAt`은 만료다.

`POST /api/android/e2e/session/establish`는 위 필드에 `challengeId`와 `clientProof`를 더한다. client proof의 domain은 `laymux.android-e2e.establish.request.v1`이고 pairing id·instance id·client nonce·client session nonce·challenge id·server nonce·decimal challenge expiry를 기존 `u32-be length || UTF-8 bytes` framing한다. desktop 성공 응답은 같은 echo와 server nonce, OS CSPRNG 16바이트 `sessionId`, 최초 비활성 deadline인 900초 뒤 `expiresAt`, `laymux.android-e2e.establish.response.v1` HMAC이다. Android의 로컬 key deadline은 인증된 desktop expiry와 응답 수신 시점+900초 중 이른 값이다. 같은 challenge·같은 proof의 응답 유실 재시도만 60초 challenge 수명 안에서 재현하며 Android도 transport 실패 시 exact body를 한 번 재전송한다. 예외: Tailscale Direct의 첫 challenge는 도달성 프로브라 단일 시도·짧은 connect timeout으로 제한하고, 실패 시 새 nonce의 Cloud handshake로 폴백한다(ADR-0160 적용 세부 — establish의 유실 재전송은 Direct에서도 유지). 다른 proof와 소비된 challenge는 거부한다.

HKDF-SHA-256 IKM은 pairing seed다. salt는 `SHA-256("laymux.android-e2e.hkdf.salt.v1" || frame(pairingId,instanceId,clientNonce,clientSessionNonce,serverNonce,sessionId))`, info는 요청 방향 `laymux.android-e2e.a2d.v1`, 응답 방향 `laymux.android-e2e.d2a.v1`이며 각각 32바이트 AES key를 만든다. Android와 desktop은 handshake 직후 seed 평문을 지우고 session key만 메모리에 둔다. Android는 app background에서 session을 suspend해 RPC와 deadline 갱신을 멈추고 현재 expiry를 고정 상한으로 삼아 최대 15분간 key를 보존한다. 전환 직전 Android는 인증된 `backgroundTransition` RPC 하나로 PC의 현재 `remote.androidBackgroundLeaseSeconds`를 읽고 같은 트랜잭션에서 controller lease를 유지하거나 반납한다. 기본·상한은 900초이며 `0`은 즉시 voluntary release다. pagehide는 이 설정을 독자적으로 판단하지 않고 native 전환 결과만 따른다. 전환 중 보낸 pending 응답이 나중에 성공해도 그 상한을 늘리지 않으며 각 transport retry 직전에 suspend를 다시 검사한다. foreground 복귀·새 요청은 exact expiry를 먼저 검사하며, 명시적 disconnect와 pairing 변경·삭제에서는 즉시 session을 닫는다. desktop은 pairing revision이 바뀌거나 session이 만료되면 challenge·key·cached response를 버리고, 같은 pairing revision의 새 establish가 성공하면 기존 session을 revoke해 단일 활성 session으로 교체한다.

RPC 요청 body는 binary envelope다([ADR-0351](../adr/0351-android-e2e-binary-rpc-streamed-through-relay.md)). `Content-Type: application/octet-stream`으로 `[형식 번호 u8=2][sessionId 22자 base64url ASCII][sequence u64-be][AES-256-GCM ciphertext‖tag raw]`를 보내며 Cloud는 `POST /api/android/e2e/rpc/binary`, Tailscale Direct는 `POST /remote/v1/e2e/rpc`다. 형식 번호는 handshake·응답 envelope의 `version`(1)·`compatVersion`과 별개이고 desktop은 2만 받는다. JSON 요청 envelope는 더 이상 받지 않는다(relay의 구 JSON route `POST /api/android/e2e/rpc`는 구 앱+구 desktop 조합용으로만 남는다). `instanceId`는 body에 없다. Android는 두 transport 모두 `X-Laymux-E2e-Instance` header로 보내고 relay만 이를 라우팅·rate limit에 쓴다. desktop은 이 header를 무시하고 AAD의 instance를 `sessionId`로 찾은 세션의 instance로 채운다. relay는 body를 버퍼·파싱·재직렬화하지 않고 24 MiB 누적 상한 안에서 chunk로 흘린다([ADR-0353](../adr/0353-remote-attachment-16mib-default.md)). desktop은 세션 검증 전 버퍼를 host `attachmentMaxMib`에서 유도한 상한(`android_e2e_rpc_body_limit` = 첨부 JSON 상한 + wrapper slack 16 KiB + tag 16 B + prefix 31 B, 최소 2 MiB)으로 묶고, Cloud tunnel stream 누적 상한과 Direct route body 상한이 같은 값이다. 31 B가 도착하면 형식 번호, 세션 존재·만료, sequence가 직전 sequence 이상인지 확인하고 아니면 body를 다 받기 전에 route와 같은 JSON 오류(`400`/`401`/`410`/`409`, 상한 초과는 `413`)로 거부를 판정한다. 이 확인은 인증이 아니며 sequence를 소비하거나 세션 수명·lease를 갱신하지 않는다. 판정은 일찍 내리되 응답 완료는 남은 body를 저장하지 않고 끝까지 읽어 버린 뒤로 미룬다([ADR-0352](../adr/0352-android-e2e-early-rejection-drains-body.md)) — Android `HttpURLConnection`은 body를 다 쓴 뒤에야 status를 읽으므로, 읽지 않은 body를 남긴 채 연결을 닫으면 앱은 status 대신 쓰기 실패만 본다. Tailscale Direct route는 desktop이 직접 버린다. 버리는 바이트는 누적 `ANDROID_E2E_RPC_MAX_BODY_BYTES`(host 설정 최대치 16 MiB 첨부의 envelope 상한, 약 21.4 MiB — host 상한이 세션 중 낮아져도 앱이 `413`을 받게 host 상한이 아닌 최대치를 쓴다), chunk 간 30초 idle, 총 300초 안에서 읽고, 하나라도 넘으면 그 응답에 `Connection: close`를 붙여 보낸 뒤 연결을 닫는다. Cloud 경로의 버리기는 relay 몫이다. Cloud tunnel은 조기 `http.response`와 `stream.close`를 보낸 뒤 그 stream의 늦은 body frame을 버리고, E2E rpc body 수신이 40초 idle이면 `stream_idle_timeout` `stream.error`로 끊어 `MAX_ACTIVE_STREAMS` 슬롯을 돌려받는다. 이 backstop은 relay의 body idle deadline(30초, `CLOUD_RELAY_ANDROID_E2E_RPC_BODY_IDLE_TIMEOUT_SECS` 미러)보다 길어서 정상 relay에서는 relay의 `408`이 먼저 나간다. tunnel socket 전체의 pending body 상한은 relay가 instance당 동시에 허용하는 binary RPC 4개(`CLOUD_RELAY_ANDROID_E2E_RPC_INSTANCE_MAX_REQUESTS` 미러) × 최대 envelope에 browser 요청 하나(24 MiB)를 더한 값(약 109.5 MiB)이라 최대 크기 업로드 4개가 겹쳐도 backpressure로 끊기지 않는다. 최종 판정은 body 전체를 받은 뒤의 AEAD 검증이다. 응답 envelope는 그대로 JSON `{version:1,instanceId,sessionId,sequence,ciphertext}`(ciphertext base64url)다. sequence는 0부터 시작하며 `0..9007199254740991`만 허용한다. 방향마다 nonce는 `0x00000000 || u64-be(sequence)`, tag는 128비트다. AAD는 방향별 `laymux.android-e2e.{a2d|d2a}.aad.v1`, version byte, framed instance/session, u64-be sequence다. Android는 한 요청만 in-flight로 두고 desktop은 exact next sequence만 실행한다. 요청을 복호화하기 직전 `now >= expiresAt`이면 만료시키고, 처리가 성공하면 desktop deadline을 인증 시각+900초로 갱신해 plaintext `{version:1,expiresAt,response}`를 암호화한다. Android는 AEAD 검증 뒤 이 expiry와 로컬 수신 시각+900초 중 이른 값으로 key deadline을 갱신하되, background 전환이 한 번이라도 pending 요청 사이에 끼면 캡처한 전환 시점 deadline을 추가 상한으로 사용한다. 바로 직전 sequence의 동일 ciphertext digest는 cached encrypted response와 당시 expiry를 재현하되 deadline을 다시 갱신하지 않는다. Android는 retryable transport 실패 때 같은 pending envelope만 로컬 deadline까지 재전송하고 새 plaintext/sequence를 만들지 않는다. 단 연결은 열렸지만 body 쓰기가 실패한 경우는 한 요청당 2회(재시도 1회)까지만 허용한다([ADR-0352](../adr/0352-android-e2e-early-rejection-drains-body.md)). 두 번째 쓰기 실패에서 그 요청을 재시도 불가·세션 무효 오류로 끝내 화면에 오류를 보이고 세션을 다시 수립한다. socket 송신 버퍼에 다 들어가는 작은 body는 쓰기 단계에서 실패하지 않으므로 이 상한은 사실상 큰 첨부 업로드에만 걸린다. background는 retry와 새 RPC를 suspend하되 pending envelope와 key를 deadline까지 보존한다. foreground 복귀는 pending을 exact 재전송해 sequence를 확정하고 원래 document request-id에 응답한 뒤, 현재 WebView main document가 정확한 synthetic Remote origin이고 foreground callback을 지원하면 문서를 유지한 채 native transport 복구를 통지한다. callback은 pagehide stash를 즉시 consume하고 native 실행 전에 취소되거나 queue에서 폐기된 나머지 HTTP Promise를 transient 실패로 종료하며 stale output peer를 닫은 뒤 retained lease를 heartbeat로 검증한다. origin·surface가 다르거나 callback이 없거나 실패하면 PC 소유 Remote 시작 문서를 다시 적재한다. 두 경로 모두 기존 browser Remote와 같은 auto-connect/status/claim 계약으로 lease를 재검증·재확보하고 새 output snapshot에 부착한다([ADR-0163](../adr/0163-android-foreground-preserves-remote-document.md)). 다른 ciphertext, 과거 sequence, gap, invalid tag는 `409` 또는 `401`로 fail closed한다.

RPC plaintext `kind=resource`는 PC Laymux가 소유한 `/remote/` main document와 그 문서가 참조하는 자산(콘텐츠 해시 `/remote/asset/*`, 고정 vendor/PWA/viewer/font)만 읽는다. `/remote/asset/*`의 allowlist는 desktop의 해시 자산 레지스트리 자체다 — 서빙 페이지가 참조하는 정확한 파일 집합이며 호출자가 이름을 지어낼 수 없다([ADR-0169](../adr/0169-remote-client-hashed-immutable-assets-and-gzip.md)). desktop은 기존 Remote resource route를 내부 호출하되 `Accept-Encoding: gzip`을 붙여 정적 자산을 압축본으로 받고, status, 제한된 security/cache/encoding/content-type header, 최대 2 MiB body를 base64url로 암호화한다. Android는 AEAD 검증 뒤 `content-encoding: gzip`이면 네이티브에서 bounded 해제(평문 2 MiB 상한, 미지원 인코딩은 fail closed)한 뒤에만 이를 `https://remote.laymux.invalid/remote/` synthetic origin의 `WebResourceResponse`로 제공한다. redirect, 외부 origin, caller header·cookie·query, path traversal와 E2E route 재귀는 허용하지 않는다. APK 자체에는 xterm이나 terminal UI를 포함하지 않는다.

resource 응답 중 desktop이 `Cache-Control: max-age>0`으로 명시하고 `no-store`/`no-cache`가 없는 200만 Android가 `instanceId + path` 키의 메모리 전용 LRU 캐시(총량 상한, TTL은 max-age를 1년으로 상한)에 보관해 재연결 전송을 줄인다([ADR-0168](../adr/0168-android-remote-resource-memory-cache-and-transfer-overlay.md)). 대상은 콘텐츠 해시 폰트(ADR-0077)·PWA 아이콘·해시 클라이언트 자산(ADR-0169)이며, `no-store` 셸 문서는 휴리스틱 없이 매번 다시 받는다. 캐시는 디스크에 쓰지 않고 프로세스 종료로 소멸하며 해당 pairing 해제 시 그 인스턴스 항목을 비운다. Remote 문서 적재 동안에는 네이티브 오버레이가 수신 개수·바이트·현재 파일·캐시 적중을 표시하고 main document `onPageFinished` 또는 표면 이탈에서 사라진다.

RPC plaintext `kind=http`는 session status/claim/heartbeat/release, navigation/widgets/notification/workspace/terminal Remote 동작의 exact method/path만 desktop 내부 Remote router에 재주입한다. PC page가 async request id와 JSON body를 native bridge에 넘기며 Kotlin은 terminal·workspace·lease 의미를 해석하지 않는다. terminal output은 RPC가 아니며 `terminalOutputOpen`과 `terminalOutputPoll` tag를 거부한다.

FileViewer는 이 일반 HTTP 재주입 위에 목적 제한 capability 경계를 하나 더 둔다([ADR-0208](../adr/0208-android-e2e-file-viewer-typed-capability.md)). Android Remote page는 caller header를 만들지 않고 exact FileViewer POST의 body에 `fileViewerAuthorization: {leaseId,fileViewerToken}`을 포함한다. desktop dispatcher가 strict parse 후 이를 body에서 제거하고, 현재 E2E session 객체와 claim owner epoch에 결합된 crate-private proof extension으로 바꾼다. `/status`는 browser GET 계약과 별도로 Android E2E POST alias를 쓰며, 내부 proof 없는 public POST는 거부한다. 성공한 FileViewer 응답의 exact-retry cache는 non-secret replay guard를 보관하고 재전송 직전 원래 요청과 현재 session/lease/capability를 다시 검증한다. 권한이 바뀌었으면 cached ciphertext를 내보내지 않고 session을 revoke한다. Android FileViewer source read는 2 MiB, inner JSON 응답은 3 MiB로 제한하며 일반 inner HTTP의 1 MiB 상한은 그대로다. outer wire와 4인자 native bridge는 변하지 않으므로 이 기능 자체는 `compatVersion` 증가를 요구하지 않는다.

E2E 경로의 claim 은 lease 를 그 세션에 결합한다([ADR-0170](../adr/0170-android-e2e-lease-dies-with-its-session.md), [ADR-0208](../adr/0208-android-e2e-file-viewer-typed-capability.md)). rpc 핸들러가 AEAD 검증을 마친 exact session 객체를 opaque crate 내부 request-context extension으로 싣고, claim 핸들러는 context가 registry의 현재 객체인지 확인한 뒤 lease 설치와 같은 owner lock 구간에서 `{leaseId,ownerEpoch,instanceId,sessionId}` 태그를 기록한다. 이후 claim 전처리에서 태그된 세션이 registry 에 살아있지 않으면(새 establish 의 revoke, 15분 만료, pairing revision 변경) 그 lease 를 heartbeat 만료와 같은 owner transition 으로 즉시 해제해, 재접속이 자기 자신의 죽은 lease 와 heartbeat timeout 까지 409 로 싸우지 않게 한다. browser claim(태그 없음)과 살아있는 세션의 lease 의미론은 불변이다.

RPC plaintext의 field 이름은 tag와 마찬가지로 camelCase가 정본이다. `resource`는 `path`, `http`는 `method`·`path`·`body`, `backgroundTransition`은 `leaseId`를 보낸다. desktop은 알 수 없는 tag와 field를 거부하며 Rust field 철자(`lease_id` 등)는 계약이 아니다.

cloud server의 세 public POST route는 public origin에서만 받고 challenge/establish는 4 KiB request·8 KiB response, RPC는 2 MiB request·6 MiB response로 제한한다. exact Pydantic schema, IP·instance별 rate limit, 기존 user/IP concurrency limit을 적용하고 caller가 desktop path/header/query를 고르지 못하게 하며 모든 desktop E2E HTTP 응답은 `Cache-Control: no-store`다. challenge/establish는 body parsing 전부터 기존 인증 시도 제한(기본 60초당 30회)을 쓰고, control/resource RPC는 별도 bounded limiter `ANDROID_E2E_RPC_RATE_LIMIT_ATTEMPTS`(기본 같은 60초 window당 1200회)를 IP와 instance 각각에 적용한다.

terminal output의 public WSS는 `/api/android/e2e/output` 하나다([ADR-0159](../adr/0159-android-e2e-websocket-output-transport.md)). browser session·relay cookie 없이 public origin에서 받고 query는 exact canonical `instanceId`(1..128 identifier), `sessionId`(16-byte base64url), `streamNonce`(32-byte base64url)만 허용한다. relay는 이를 빈 header와 고정 desktop path `/remote/v1/e2e/output`으로 열고 encrypted binary record를 그대로 중계한다. Python connector는 local Remote 인증을 위한 `token` query만 이 canonical query 뒤에 덧붙여 guarded local Axum WebSocket에 연결하고, native tunnel은 local HTTP upgrade 없이 직접 transport adapter를 호출한다. connector 내부 hop은 loopback·exact path·Origin 없음·Remote enabled·exact token을 모두 요구하지만 public direct client의 IP/Tailscale/Origin 정책에서는 분리한다. 두 adapter는 같은 Rust output core를 호출하므로 session·stream nonce·lease·renderer checkpoint·AEAD sequence와 Remote v1 header/body pair 계약은 전달 방식과 무관하게 하나다. public caller의 input은 첫 encrypted `OPEN` binary message 한 개와 4 KiB 상한만 허용하며 text·초과 크기·두 번째 message는 tunnel base64 직렬화 전에 거부하고, production ASGI WebSocket parser도 모든 ingress message를 protocol 최대 2,629,658 bytes로 제한한다. record wire는 `version:u8 || sequence:u64-be || AES-256-GCM ciphertext+tag`다. protocol 최대 plaintext record는 type byte와 1 MiB renderer checkpoint 및 bounded output-ring suffix를 합친 2,629,633 bytes이고 encrypted record는 25-byte wire overhead를 더한 2,629,658 bytes다. Python connector와 native desktop sender는 64 KiB보다 큰 WebSocket message를 같은 `fragment {index,count,messageBytes}` tunnel frame 계약으로 나누며 relay receiver는 순서·총 길이·최대 64 fragments를 검증해 public WebSocket에 exact 한 binary message로만 내보낸다. session 방향 key에서 output domain·instance/session/stream nonce를 HKDF salt에 묶어 stream별 a2d/d2a key를 파생하며 desktop은 session 안에서 stream nonce 재사용을 거부한다. 한 session이 기억하는 single-use output nonce 1,024개를 모두 쓰면 이미 복호화한 nonce를 회수하지 않고 session 자체를 폐기해 다음 control RPC가 새 session 수립을 요구하게 한다. 첫 a2d plaintext는 `OPEN(1) || {terminalId,leaseId}`이고 d2a plaintext는 `TEXT(2) || TerminalOutputFrameHeaderV1 JSON` 또는 `BINARY(3) || exact bytes`다. Android native는 encrypted record를 최대 wire 크기보다 큰지 복사·복호화 전에 검사하고, `WebViewCompat.addWebMessageListener`를 `https://remote.laymux.invalid` main frame에만 설치해 `JavaScriptReplyProxy.postMessage(ByteArray)` ArrayBuffer로 TEXT/BINARY를 전달한다. queue는 protocol 최대 plaintext record 한 건과 추가 2 MiB backlog로 제한하고 header parse와 xterm write callback ACK로 한 record씩 진행하며 pending/active output open은 합계 8개로 제한한다. output byte 경로에는 base64·JSON envelope·`evaluateJavascript`가 없다. relay는 routing metadata와 ciphertext·fragment 크기·타이밍 외에 terminal id·lease·header·output bytes를 해석하거나 저장하지 않는다. 장기 WebSocket은 초기 `websocket.accept`/opening frame에 bounded handshake timeout을 적용한 뒤 누적 수명 byte·HTTP next-frame·방향별 read timeout을 적용하지 않고 frame·queue·pending byte·concurrency·write timeout·underlying ping/pong 상한을 적용한다. 한 stream의 backpressure 실패는 tunnel 전체가 아닌 해당 stream에 격리하며, bridge는 stream cancellation을 즉시 관찰하고 fragment 검증 실패를 peer에 stream error로 알린다. desktop은 malformed·초과 크기·queue-full input으로 active WebSocket을 제거할 때 해당 task를 즉시 취소하고, renderer checkpoint attach 대기 중에도 peer close와 adapter shutdown을 함께 관찰하며, 자연 종료 task completion을 generation-safe id로 active stream map에서 회수한다. APK WebView는 `connect-src 'none'`이고 network/key/sequence는 Kotlin native 계층이 소유한다. xterm.js·fit addon·CSS는 PC Laymux가 제공하고 AEAD 검증된 resource bridge를 통해서만 WebView에 들어온다.

기존 browser `/remote/v1/*`와 terminal WebSocket은 호환을 위해 평문 relay 경로를 유지하므로 E2E로 표시하지 않는다. 기존 PC Cloud login/registration도 유지한다. Android의 Cloud login cookie, instance별 QR pairing과 현재 선택 PC의 열린 E2E session은 독립 수명이며 Cloud logout은 pairing 목록을 지우지 않고 E2E disconnect/expiry도 Cloud session을 지우지 않는다. Android도 보안 session이 닫혀 있으면 pairing confirmation만 가진 상태이며 terminal E2E 연결 완료로 표시하지 않는다.

`/remote/vendor/*`도 `/remote/`와 같은 base access 조건(실효 enabled, 실효 token 존재, IP allowlist)을 통과해야 응답한다. Cloud tunnel 내부 요청은 token/IP/Origin 대신 `TunnelAuthorized` marker를 신뢰하지만, vendor route도 실효 enabled gate는 공유한다. 실제 controller 권한은 vendor asset이 아니라 `/remote/v1/*` API의 bearer token + lease 검사에서 결정된다.

`/remote/asset/<stem>-<sha256 앞 16 hex>.<js|css>`는 서빙 페이지가 실제로 참조하는 클라이언트 자산 route다([ADR-0169](../adr/0169-remote-client-hashed-immutable-assets-and-gzip.md)). main document는 마크업 셸만 남아 `no-store`를 유지하고, minified 앱 번들(`remote-app.min.{js,css}` — 앱/CSS 소스는 같은 디렉터리의 `remote-app.{js,css}`, Lucide DOM 경계는 `ui/src/remote/remote-icons.js`, 재생성은 `cd ui && npm run build:remote-page`, 드리프트는 세 소스의 해시와 `lucide` lockfile identity를 포함한 ui 테스트가 검증)과 vendor xterm 파일을 이 route의 해시 URL로 참조한다. URL이 곧 내용이므로 `Cache-Control: private, max-age=31536000, immutable`(폰트와 같은 근거)이고, gate는 vendor asset과 동일하다. 셸·해시 자산은 기동 시 사전 압축한 gzip 본을 `Accept-Encoding` 협상으로 서빙하며 `Vary: Accept-Encoding`을 보낸다. 기존 `/remote/vendor/*` 고정 route는 호환용으로 유지되지만 서빙 페이지는 더 이상 참조하지 않는다.

Remote 범용 픽토그램은 [ADR-0210](../adr/0210-remote-lucide-icon-boundary.md)에 따라 vanilla `lucide` named icon을 `ui/src/remote/remote-icons.js` 한 경계에서 DOM SVG로 만든다. 셸의 정적 아이콘은 `data-remote-icon` placeholder를 앱 시작 시 hydration하고 동적 파일·가시성·입력 모드·이동·widget 아이콘은 같은 경계의 `setRemoteIcon`을 사용한다. 기본 `size=14`, `strokeWidth=2`, `currentColor`, 장식 아이콘 접근성 속성은 데스크톱 공용 래퍼와 같다. pane 명령 상태의 `⏳`·`✓`·`✗`·`⊘`·`○`·`—`·`·`·`!` projection은 호환 데이터로 유지하되 Remote 렌더링 경계에서 Lucide로 바꾸고, 상태 wrapper의 `role=img`·`aria-label`로 의미를 접근성 트리에 보존한다. 터미널 keycap label, 단위·수학 기호, 앱 로고와 제품 고유 데이터 시각화는 이 아이콘 경계의 대상이 아니다.

`/remote/` 셸 문서는 `Cache-Control: no-store`·`Vary: Accept-Encoding`과 함께 CSP, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`를 보낸다([ADR-0183](../adr/0183-remote-page-content-security-policy.md)). 정책 본문의 SoT는 `src-tauri/src/remote_server/page-csp.txt` 한 파일이며 Rust route가 `include_str!`로 내장하고 `ui/e2e/remote-client-assets.ts`가 같은 파일을 읽어 mock 응답에 실으므로 Playwright Remote 스위트는 서빙되는 정책 아래에서 돈다. 기본은 `default-src 'none'`이고 `script-src 'self'`에는 `'unsafe-inline'`/`'unsafe-eval'`을 넣지 않는다 — ADR-0169 이후 셸에는 inline script·inline handler·`eval`이 없다. `style-src`만 `'self' 'unsafe-inline'`인데 xterm DOM 렌더러가 셀 크기·테마·decoration용 `<style>` 요소를 주입하기 때문이다. 설치형 클라이언트(ADR-0091)를 위해 `manifest-src 'self'`와 `img-src 'self' data:`를 명시한다. `connect-src`는 `'self'`에 요청 `Host`로 만든 `ws://<authority>`·`wss://<authority>`를 더하며, `Host`는 클라이언트가 정하므로 bare authority 문법(`host[:port]`, IPv6는 대괄호 유지, port는 최대 5자리 숫자)을 통과할 때만 반영하고 실패하면 WebSocket source를 생략한다. Android 앱 경로는 resource RPC가 이 세 헤더를 전달하므로 같은 정책을 받고, `Host` 없는 RPC 요청에서는 WebSocket source가 생략된다(앱은 네이티브 transport를 쓴다). Cloud relay 경유 시에는 relay 정책과 교집합으로 적용된다. `frame-ancestors`는 데스크톱 앱 WebView origin만 담은 닫힌 허용목록이며(`tauri://localhost`·`http://tauri.localhost`, debug 빌드에 한해 `http://localhost:1420`), `page-csp.txt`의 `__APP_FRAME_ANCESTORS__` 자리를 `page.rs`의 빌드 고정 상수가 채운다 — 모바일 모드가 같은 셸을 앱 WebView 안 iframe으로 띄우므로 `'none'`은 앱 자신의 뷰를 막고 `'self'`는 임베더가 remote origin이 아니라 성립하지 않는다([ADR-0215](../adr/0215-remote-page-frames-only-the-desktop-app.md)). 그 밖의 모든 origin은 계속 거부된다.

`/remote/font/{token}.{ttf|otf}`는 vendor asset과 같은 gate를 쓰는 폰트 route다([ADR-0077](../adr/0077-remote-terminal-font-serving.md)). `settings.remote.serveTerminalFont`가 켜져 있을 때만 appearance payload가 이 URL을 광고하며, route 자체는 등록되지 않은 token에 `404`를 돌려준다. `token`은 폰트 콘텐츠 sha256의 앞 16 hex이므로 URL이 곧 내용이며 `Cache-Control: public, max-age=31536000, immutable`과 `Vary: Accept-Encoding`을 보낸다. `Accept-Encoding`에 `br`이 있으면 한 번 만들어 캐시한 brotli 본을 `Content-Encoding: br`로, `br` 없이 `gzip`만 있으면 같은 규칙의 gzip 본을 보낸다 — Android E2E resource dispatch는 gzip만 협상하며, MB급 sfnt 원본은 2 MiB resource wire 상한을 넘어 압축본이 그 경로의 유일한 통로다. 그 외에는 원본 sfnt 바이트를 그대로 보낸다. Android의 gzip 해제 상한은 4 MiB(wire 상한 2 MiB와 별개인 로컬 압축폭탄 가드)다. woff2 컨테이너 변환은 하지 않는다.

`/remote/manifest.webmanifest`와 `/remote/pwa/*`는 vendor asset과 같은 base access gate를 쓰는 설치 자산이다([ADR-0091](../adr/0091-remote-client-standalone-web-app-manifest.md)). manifest는 `display: standalone`과 `scope`=`start_url`=`id`=`/remote/`를 선언하고 `application/manifest+json`, `Cache-Control: no-store`로 응답한다 — 컴파일 내장이라 revalidation 근거가 없고, 이미 설치된 앱 안에 stale한 `start_url`/아이콘 목록이 남으면 안 된다. 아이콘은 `image/png`, `Cache-Control: private, max-age=86400`이며 등록되지 않은 파일 이름은 404다. `page.html`의 manifest link는 `crossorigin="use-credentials"`를 반드시 갖는다 — manifest fetch는 기본적으로 credential을 생략하므로 gate 안쪽에서는 이 속성이 없으면 401이다. iOS/iPadOS도 manifest를 지원하지만 `apple-touch-icon`이 manifest 아이콘보다 우선하고 오래된 설치 경로는 `apple-mobile-web-app-*` 메타를 사용하므로 두 계열을 함께 둔다. 아이콘 PNG는 `ui/public/logo.svg`에서 `cd ui && npm run build:pwa-icons`로 생성해 커밋한 자산이다. service worker는 등록하지 않는다(오프라인 캐싱 비목표, cloud remote origin CSP는 `worker-src 'none'`). 설치 자체는 HTTPS origin(cloud relay, 또는 HTTPS 앞단을 둔 direct)에서만 성립하며 평문 HTTP direct에서는 브라우저가 manifest를 무시한다.

설치 권유 UI는 내비게이션 드로어 Settings 화면 최하단의 `#installSection` 하나다([ADR-0100](../adr/0099-remote-client-install-affordance-in-drawer.md)). 상시 배너나 헤더 버튼을 두지 않는다 — ADR-0091이 되찾으려던 터미널 행을 다시 먹기 때문이다. 이 섹션은 기본 `hidden`이고, `window.isSecureContext`가 참이며 standalone 실행(`display-mode: standalone` 또는 iOS `navigator.standalone`)이 아니고, Chromium이 `beforeinstallprompt`를 발생시켰거나 iOS/iPadOS로 식별될 때만 나타난다. 클릭은 보관한 `beforeinstallprompt` 이벤트의 `prompt()`를 호출하고 그 이벤트를 즉시 버린다(재사용 불가); 이벤트가 없는 iOS에서는 "공유 → 홈 화면에 추가" 안내를 토글한다. `appinstalled` 이후에는 다시 숨는다 — 단 이 이벤트는 Chromium 경로에만 오고, iOS 는 공유 시트 설치로 이를 발생시키지 않으므로 그 탭에서는 다음 방문의 standalone 판정으로만 사라진다. 프롬프트를 자동으로 띄우지 않는다.

FileViewer는 별도 문서가 아니라 Remote 셸 문서 안 오버레이(`#fileViewerOverlay`)에서 렌더한다([ADR-0184](../adr/0184-remote-file-viewer-in-page-overlay.md)). `/remote/viewer/`·`/remote/viewer/viewer.js` route와 자격 증명을 두 번째 문서로 넘기던 `window.open` + `laymux:file-viewer-ready`/`-session` 핸드셰이크는 없다 — 래퍼 WebView는 두 번째 창이 없고 설치형 PWA는 opener 관계를 잃으므로 새 탭 전제가 주 표면에서 성립하지 않았다. 셸 문서의 정책은 §13 앞부분의 CSP([ADR-0183](../adr/0183-remote-page-content-security-policy.md))가 담당한다.

### 13.1 인증과 접근 제어

- `settings.remote.enabled` 또는 런타임 remote 허용 상태가 `true`일 때만 응답한다.
- 실효 remote token은 필수다. `settings.remote.authToken`을 우선 사용하고, 이 값이 비어 있을 때만 런타임 허용 토큰을 사용한다. HTTP 요청은 `Authorization: Bearer <token>` 또는 `X-Laymux-Remote-Token`을 사용할 수 있고, WebSocket은 브라우저 제약 때문에 URL-encoded `?token=<token>`도 허용한다.
- Cloud tunnel이 내부 `oneshot` dispatch로 삽입하는 `TunnelAuthorized` marker는 wire에서 위조할 수 없는 크레이트 내부 marker다. 이 marker가 있으면 token/IP/Origin 검사는 우회하지만, `settings.remote.enabled || runtimeRemoteAccess.enabled` enabled gate와 controller lease 검사는 그대로 적용한다.
- `settings.remote.allowedIps`는 IP/CIDR allowlist다. 기본값은 loopback only이며 Tailscale 직접 접속은 예를 들어 IPv4 `100.64.0.0/10`, IPv6 `fd7a:115c:a1e0::/48`를 명시해야 한다.
- remote IP allowlist 거절 응답은 laymux 가 관측한 주소와 현재 allowlist를 포함한다: `{ "error": "... <ip>", "remoteIp": "<ip>", "allowedIps": [...] }`
- `remote_guard` 는 등록된 `/remote/v1/*` 라우트에만 적용한다(`route_layer`). 미등록 경로는 guard 를 거치지 않고 §12.6 의 공용 404 fallback 이 답한다. cloud tunnel 이 remote 라우터를 단독으로 서빙할 때도 미등록 경로는 401 이 아니라 404 다.
- `settings.remote.allowedOrigins`가 비어 있지 않으면 `Origin` 헤더가 존재할 때 정확히 일치해야 한다. 브라우저의 same-origin fetch가 `Origin`을 생략한 경우에 한해 `Sec-Fetch-Site: same-origin`과 `Host`가 허용 origin의 authority와 맞으면 허용한다. 이 예외는 브라우저 호환성용이며 보안 경계는 IP allowlist와 bearer token이다.

### 13.2 Controller Lease

원격 제어는 다중 클라이언트 동기화가 아니라 exclusive controller lease다.

| Endpoint | Method | 용도 |
|---|---|---|
| `/remote/v1/session/status` | GET | 현재 lease 상태 조회 |
| `/remote/v1/session/claim` | POST | remote controller lease 획득. active lease·reclaim lockout·input reservation 충돌은 `409`. optional `resumeToken`(비밀 capability)이 현재 lease의 것과 일치하면 같은 컨트롤러의 takeover/handoff로 통과 |
| `/remote/v1/session/heartbeat` | POST | lease heartbeat 갱신. 성공 응답에 경로 없는 PC 뷰어 신호 `fileViewer: {open, epoch, revision}` ([ADR-0291](../adr/0291-remote-host-viewer-unread-signal.md)) |
| `/remote/v1/session/release` | POST | remote가 lease 반납. pagehide beacon 경로는 `token` query parameter 인증 사용 |

`claim` 성공 응답의 `leaseId`가 이후 제어 요청의 권한이다. 기존 Local input permit이 아직 남아 있으면 server는 `409 { code:"input_busy", claimReservationId, retryAfterMs, reservationTtlMs }`를 반환하고 one-shot reservation을 설치한다. 예약은 짧은 bounded TTL을 가지며, active Local 작업이 남은 동안 인증된 client가 같은 `claimReservationId`로 재시도할 때만 TTL을 다시 시작한다. 따라서 긴 PTY 작업은 연속 재시도로 기다릴 수 있지만 탭 종료·네트워크 단절로 claimant가 사라지면 새 Local 입력 차단은 마지막 재시도 뒤 한 TTL 이내에 끝난다. reservation이 살아 있는 동안 새 Local permit과 다른 claim은 앞지르지 못한다. Remote page는 이 `input_busy` 응답만 동일 token을 사용하는 claim 요청 내부에서 자동 재시도하고 서버가 갱신해 준 만료 시각을 사용한다. 자발적 owner handoff는 서버의 bounded wait 뒤에도 drain이 남으면 `active`/`transitioning: true` 상태 409를 반환하고 상위 auto-connect backoff가 새 claim으로 재시도하며, 그 외 409는 자동 재 claim하지 않는다.

claim 성공 응답은 status에 더해 비밀 `resumeToken`을 포함한다([ADR-0037](../adr/0037-remote-lease-takeover-and-pagehide-release.md)). 서버는 토큰 원문이 아니라 process-random 키의 이중 SipHash digest만 lease 옆에 보관하며, status·충돌 응답 어디에도 이 값을 노출하지 않는다 — 공개 `leaseId`는 takeover 증명이 될 수 없다. claim body의 optional `resumeToken`이 현재 **Active** lease의 capability와 일치하면(owner transition 없음) 기존 lease가 있어도 claim이 통과하고, reclaim lockout·input-busy reservation·owner epoch 전진을 기존 경로 그대로 거쳐 lease를 교체한 뒤 새 `leaseId`/`resumeToken`을 발급한다(옛 capability는 즉시 무효). 자발적 release의 owner transition은 만료·reclaim·disable과 달리 capability를 revoke하지 않고 drain 동안 유지하므로, drain 중 도착한 claim이 올바른 `resumeToken`을 제시하면 서버가 bounded transition budget 안에서 drain 완료를 기다린 뒤 이어서 처리한다(handoff). capability가 없거나 틀리면 기존대로 `409`이고, reclaim lockout은 takeover/handoff보다 우선하며, 만료·reclaim·disable로 시작된 transition은 capability를 즉시 revoke한다.

claim 성공 응답은 FileViewer 전용 비밀 `fileViewerToken`도 포함한다([ADR-0042](../adr/0042-remote-file-viewer-secret-capability.md)). 이 값도 원문 대신 process-random keyed digest만 현재 lease id와 결합해 저장하고 status·충돌 응답에는 노출하지 않는다. 새 claim과 모든 owner transition은 이를 즉시 revoke하며, `resumeToken`과 달리 자발적 release handoff 중에도 보존하지 않는다. claim 성공 응답과 `/remote/v1/session/status` 응답은 host 첨부 정책 `attachments:{maxBytes,hostMaxBytes,relayMaxBytes,allowAllExtensions,extraExtensions}`도 포함한다([ADR-0227](../adr/0227-remote-document-attachments.md)). `maxBytes`는 요청이 들어온 transport의 실효 상한 `min(host, relay)`이고 `relayMaxBytes`는 Cloud relay 경로일 때만 값이 있다(브라우저 경로·Android E2E 경로 모두 17 MiB — laymux-server 24 MiB 상한의 desktop 미러에서 MiB 내림으로 유도. 어느 경로도 host 최대 16 MiB를 구속하지 않는다, [ADR-0351](../adr/0351-android-e2e-binary-rpc-streamed-through-relay.md), [ADR-0353](../adr/0353-remote-attachment-16mib-default.md)). page는 이 값으로 사전 크기 검사·오류 문구·`input[type=file]` `accept`를 맞추고, relay가 구속하면 Tailscale(direct Remote) 접속을 안내한다. 서버 판정은 항상 현재 settings와 요청 transport를 따른다.

Remote page에서 `resumeToken`은 문서가 살아 있는 동안 메모리에만 존재한다. `pagehide` 시점에만 탭 단위 `sessionStorage`(`laymux.remote.resumeToken`)에 stash하고 문서 load·bfcache 복원(`pageshow`)에서 즉시 consume(get+remove)한다. Android가 같은 문서를 foreground에서 유지하는 경우에도 native 복구 callback이 즉시 consume한다. 따라서 Duplicate Tab/`window.open`이 복제하는 살아 있는 원본의 저장소는 항상 비어 있어 복제 탭이 capability를 제시할 수 없다. 서버가 lease 상실을 확정하면(`401`/`403`/`409`) 메모리와 저장소의 capability를 모두 폐기한다. 또한 일반 browser의 `pagehide`에서는 `navigator.sendBeacon`(불가 시 keepalive fetch)으로 `/remote/v1/session/release`를 호출해 lease를 즉시 반납한다. Android pagehide는 ADR-0155의 native background 전환에 lease 판단을 맡긴다. 명시적 시스템 뒤로가기로 대시보드에 복귀할 때는 native가 PC 문서의 Exit를 호출해 release를 먼저 마치고, 문서의 완료 bridge 뒤에 E2E 세션을 닫는다. 따라서 백그라운드 lease 유예를 대시보드 복귀에 적용하지 않는다. beacon은 헤더를 실을 수 없으므로 WebSocket과 동일한 `token` query parameter 인증을 사용한다.

PC WebView는 `remote-control-changed` Tauri event를 받아 local input overlay를 표시하고, `reclaim_remote_control` Tauri command로 언제든 lease 종료를 요청할 수 있다. reclaim·Remote release·access disable·heartbeat expiry는 owner epoch을 먼저 전환해 새 양쪽 permit을 막고, 기존 Remote I/O의 bounded cancellation acknowledgement 후에만 Local owner를 공개한다. 이 동안 status는 `active=true, transitioning=true`로 fail-closed한다. PC reclaim 완료 후에는 `heartbeatTimeoutSeconds` 동안 새 remote claim을 `409`로 거절한다. Lease timeout 기본값은 45초이고 30초 미만의 설정도 런타임에서는 30초로 clamp한다. 성공한 claim/heartbeat 시점에 현재 timeout으로 absolute monotonic deadline을 고정하며, 만료가 한 번 관측된 lease는 timeout 증가나 늦은 heartbeat로 부활하지 않는다([ADR-0027](../adr/0027-remote-connection-graceful-recovery.md), [ADR-0029](../adr/0029-detached-terminal-input-composer.md)).

### 13.3 Navigation Metadata

업데이트·일시 단절 뒤 Cloud 복귀는 [ADR-0326](../adr/0326-remote-return-through-dashboard.md)의 기존 대시보드 연결 경로를 사용한다. 웹은 이전 resume capability와 연결 의도를 폐기하고 PC 소스가 필요 없는 Cloud `GET /remote/reconnect`로 이동한다. Cloud는 유효한 relay 쿠키와 현재 소유권으로 인스턴스 ID만 확인하여 public `/dashboard#reconnect=<id>`로 전달하며, 확인할 수 없으면 일반 대시보드로 돌아간다. 복귀 endpoint는 인증을 발급·갱신하지 않는다. Android는 기존 세션을 닫고 실패 후 대시보드 복귀에 선택 ID를 `#reconnect=<id>`로 전달한다. native의 Cloud 문서 READY 알림 후 기존 버튼이 실행된다. 대시보드의 기존 온라인 목록 갱신을 기다려 정확한 한 인스턴스의 연결 버튼만 한 번 누른다. 다른 연결·로그아웃은 대기 의도를 취소하고, 선택 전 의도를 소비한다. 키·lease·새 인증 우회·별도 복구 poll은 추가하지 않으며 설정된 지문과 소유권 검증은 기존 새 연결 절차를 다시 수행한다. 명시적 Exit·취소는 복귀 의도를 만들지 않는다. Cloud 서버를 클라이언트보다 먼저 배포한다.

템플릿 저장 POST 성공 후 목록 GET만 실패하면 저장 완료로 처리해 입력창을 닫고 목록 조회 재시도를 안내한다. 저장 POST 자체가 실패한 경우에만 입력을 유지한다. 목록 갱신 오류를 저장 실패로 취급해 동일 템플릿을 다시 생성하지 않는다.

Remote 관리 메뉴의 `Save as template`은 `POST /remote/v1/layouts`에 `{workspaceId,name,leaseId?}`를 보낸다. 이름·source id를 검증하고 기존 Remote 인증과 active lease를 요구한 뒤 `layouts.exportNew` bridge를 사용한다. 명시적 source가 없으면 실패하고 활성 workspace로 대체하지 않는다. store의 기존 복사·영속 경로가 새 템플릿 id를 만들고, Remote는 목록만 다시 읽어 현재 output·workspace를 유지한다. Android E2E exact allowlist에도 해당 POST를 허용한다([ADR-0311](../adr/0311-remote-save-workspace-template.md)).

Remote 워크스페이스 행의 `⋯` 버튼은 현재 터미널을 전환하지 않고 이름 변경·숨김 관리 dialog를 연다. 롱탭은 사용하지 않는다. 이름 변경은 `PUT /remote/v1/workspaces/{id}`에 `{name, leaseId?}`를 보내며 기존 Remote 인증과 active controller lease(body 또는 `x-laymux-remote-lease`)를 요구한다. 공백뿐인 이름은 `400`으로 거부하고, 호스트 `workspaces.rename` bridge가 기존 store의 이름 정규화·중복 처리와 영속을 소유한다. 성공 시 `workspace-state-changed`를 발행하고 navigation만 새로 읽어 output 연결을 유지한다. 실패 시 dialog에 오류와 입력을 보존하고, 제어권 상실 시 창을 닫는다. Escape와 Android system back은 이 창을 먼저 닫으며 기존 숨김 제한·fallback은 유지한다. Android E2E exact allowlist는 이 PUT을 허용하며 삭제 route는 추가하지 않는다([ADR-0310](../adr/0310-remote-workspace-management-menu.md)).

`GET /remote/v1/navigation`의 최상위 `codexTranscriptScrollEnabled`는 호스트 `codex.transcriptScrollEnabled`의 현재 boolean 투영이며 Remote의 normal-buffer Codex transcript 휠·터치 라우팅을 gate한다([ADR-0218](../adr/0218-codex-transcript-pointer-scroll-toggle.md)).

최상위 `agentCommands`는 `{claude:{command:string}, codex:{command:string}, grok:{command:string}}`으로 호스트의 현재 실행 명령 설정을 전달한다([ADR-0286](../adr/0286-clickable-agent-resume-hints.md)). Remote의 수동 복원 링크는 입력 FIFO 안에서 navigation을 다시 조회하고 공유 정규화 함수로 명령을 조립한다. 미지원 호스트에서 이 필드가 없으면 제출하지 않는다. 새 endpoint나 Android wire 버전 변경은 없다.

최상위 `keybindings`는 호스트 `settings.json`의 `keybindings` 재정의 배열(`[{keys, command}]`)을 그대로 싣는다. 기본값은 싣지 않는다 — Remote 번들이 PC와 같은 `ui/src/lib/keybinding-core.ts`를 포함하므로 기본값과 매칭 규칙이 한 벌이다([ADR-0269](../adr/0269-remote-physical-keyboard-shortcuts.md)).

`GET /remote/v1/layouts`는 PC에 정의된 layout 목록을 읽어 Remote drawer의 생성 하위 패널에 제공한다. `POST /remote/v1/workspaces`는 `{ "layoutId": "...", "leaseId": "..." }`의 layout id를 PC 목록에서 다시 검증하고 active controller를 확인한 뒤 선택한 layout으로 워크스페이스를 생성한다. 성공 뒤에는 navigation snapshot만 다시 읽어 현재 workspace·terminal focus를 유지한다. 이 변경은 `workspace-state-changed`를 발행하고 Android E2E 내부 HTTP exact allowlist에도 포함된다([ADR-0166](../adr/0166-remote-workspace-create-action.md)).

Focused remote UI는 전체 React layout을 복제하지 않고, workspace/dock/pane 요약과 single terminal stream을 분리한다. 이 요약은 frontend Zustand store가 알고 있는 workspace/dock 구조를 Rust remote server가 bridge로 조회한 뒤 remote 전용 계약으로 축약한 값이다. Remote client는 raw settings나 전체 store를 직접 읽지 않는다.

Remote drawer 본문은 workspace 기본 화면과 Hidden workspaces·Notifications·Connection·Settings 하위 화면을 가진다. 연결된 상태에서 drawer를 열면 매번 workspace 기본 화면으로 시작하며 workspace 목록과 Dock terminals를 렌더한다. 파일 탐색과 직접 경로 열기는 drawer가 아니라 메인 헤더 폴더 버튼이 여는 Remote Explorer가 소유한다. Hidden workspaces·Notifications는 헤더의 각 버튼으로, Connection은 Settings → App 세부 설정의 Connection 버튼으로, 기기-로컬 Display와 설치 권유는 Settings 버튼으로 진입하고 뒤로가기는 workspace 기본 화면으로 돌아가 진입 버튼에 focus를 복원한다. Hidden workspaces와 Notifications의 상태는 Settings 업데이트 표시와 같은 5px 점으로만 나타내며 숫자 badge를 그리지 않는다. exact hidden/unread 개수는 각 버튼의 접근성 이름과 title에 유지한다([ADR-0187](../adr/0187-remote-drawer-status-dots-and-hidden-subview.md)). 기본은 기존 floating drawer이며 상단 메뉴 버튼이나 바깥 scrim으로 닫는다. drawer 설정과 메뉴 도구 줄 맨 왼쪽의 핀 버튼은 같은 `navigationPinned` 요청값을 토글하며, `window.innerWidth > navigationPinCutoff`일 때만 drawer를 terminal 옆 열에 고정하고 scrim·메뉴 버튼·close 동작을 비활성화한다. 컷오프 이하에서는 요청값을 보존한 채 floating drawer로 폴백한다. `navigationWidth`는 두 모드에 공통 적용하며 이 세 값은 연결·lease와 무관한 기기 로컬 표시 설정이다([ADR-0233](../adr/0233-remote-workspace-menu-pinning.md)). 아직 lease가 없거나 확정적으로 제어권을 잃어 drawer가 열릴 때만 Connection을 바로 표시한다. 하위 화면 선택은 ADR-0015의 surface-local drawer 상태이며 Remote API나 host 설정에 저장하지 않는다.

| Endpoint | Method | 용도 |
|---|---|---|
| `/remote/v1/navigation` | GET | workspace 목록과 모든 workspace pane 표시 요약, dock pane 요약, terminal 표시 메타데이터 |
| `/remote/v1/workspaces/{id}`            | PUT    | workspace 이름 변경 (`name`, active controller lease 필요)                              |
| `/remote/v1/workspaces/{id}/visibility` | POST | workspace의 목표 숨김 상태 설정 (`hidden`, active controller lease 필요) |
| `/remote/v1/panes/{id}/visibility` | POST | workspace pane의 목표 숨김 상태 설정 (`hidden`, active controller lease 필요) |
| `/remote/v1/notifications/{id}/read` | POST | active `leaseId`로 단일 notification id를 읽음 처리 |
| `/remote/v1/notifications/mark-all-read` | POST | active `leaseId`로 모든 unread notification을 읽음 처리 |
| `/remote/v1/notifications` | DELETE | active `leaseId`로 모든 notification 제거 |
| `/remote/v1/layouts` | GET | PC에 정의된 workspace layout 목록 |
| `/remote/v1/workspaces` | POST | 선택한 `layoutId`로 workspace 생성 (active controller lease 필요) |
| `/remote/v1/workspaces/active` | POST | active `leaseId`로 PC WebView의 active workspace 전환 |
| `/remote/v1/terminals/{id}/focus` | POST | active `leaseId`로 PC WebView의 terminal focus 전환 |
| `/remote/v1/navigation/spatial` | POST | active `leaseId`로 공간순서 스텝 이동 (`direction: "prev"\|"next"`) |
| `/remote/v1/navigation/notification` | POST | active `leaseId`로 알림순서 스텝 이동 (`direction: "recent"\|"oldest"`) |
| `/remote/v1/navigation/direction` | POST | active `leaseId`로 활성 workspace 안에서 격자 방향 이동 (`direction: "up"\|"down"\|"left"\|"right"`) |
| `/remote/v1/terminals/{id}/clear` | POST | active `leaseId`로 그 터미널의 activity별 실제 클리어 (ADR-0158) |
| `/remote/v1/panes/{id}/close` | POST | active `leaseId`로 콘텐츠 ID의 레이어 하나 닫기, 마지막 pane 보호 (ADR-0322) |
| `/remote/v1/panes/{id}/stack` | POST | active `leaseId`로 열린 터미널의 프로필·CWD를 이어받는 TerminalView를 쌓고 포커스. 응답 `{stacked,layerId,terminalId}` (ADR-0339) |
| `/remote/v1/workspaces/{id}/close` | POST | active `leaseId`로 5초 닫기 유예 시작, 마지막 표시 workspace 보호 (ADR-0354) |
| `/remote/v1/workspaces/{id}/restore-close` | POST | active `leaseId`로 닫기 유예 취소 (ADR-0354) |
| `/remote/v1/workspaces/{id}/clear` | POST | active `leaseId`로 그 workspace 터미널들에 Ctrl+L 브로드캐스트 (ADR-0137) |

`/remote/v1/navigation`은 bearer token과 IP/Origin gate를 통과해야 하며 lease는 요구하지 않는다. 응답의 `workspaces`는 PC WebView `WorkspaceSelectorView`와 같은 `workspaceSelector.sortOrder`/`workspaceDisplayOrder` 규칙으로 정렬된 `{id,name,isActive,hidden,collapsed,paneCount,terminalPaneCount,liveTerminalCount,unreadCount,panes,selectorSummary}` 요약이다([ADR-0151](../adr/0151-remote-workspace-selector-information-parity.md)). ADR-0018의 remote payload 호환성과 focused remote surface를 위해 숨김 워크스페이스와 숨김 pane도 제거하지 않고 `hidden`/`collapsed` 플래그로 전달한다. 다만 desktop selector는 ADR-0033 이후 숨김 행을 DOM 목록에서 필터하고 별도 보관함에서 복원하므로, remote의 `collapsed`는 remote 전용 표시 계약이지 desktop DOM 접힘 모델과의 1:1 일치를 뜻하지 않는다. 현재 active workspace는 전환 중인 raw snapshot에서도 `collapsed=false`로 유지해 현재 터미널 문맥을 잃지 않는다. `workspaces[].panes`는 선택 여부와 무관하게 모든 workspace에서 채운다. 각 pane 요약은 `{id,location,workspaceId,paneIndex,paneNumber,viewType,terminalId,terminalLive,title,profile,cwd,branch,activity,outputActive,commandRunning,lastCommand,lastExitCode,lastCommandAt,activityMessage,selectorDisplay,selectorStatus,isFocused,unreadCount,hidden,collapsed,x,y,w,h}` 형태이며, `unreadCount`는 terminal pane에만 부여하고 non-terminal pane은 항상 `0`이다. `selectorDisplay`는 frontend가 PC와 같은 formatter와 현재 path ellipsis로 계산한 `{environment,activity:{label,color},cwd}`이고, `selectorStatus`는 같은 activity handler 및 현재 Claude/Codex 상태 문구 설정으로 계산한 `{icon,color,text?}`다. Remote는 이 표시값을 재판정하지 않는다. `selectorSummary`는 `{branch,cwd,terminalCount,lastCommand,latestNotification}`이고 `lastCommand`에는 `{command,timestamp,status}`가 들어간다. 모든 `workspaces[].panes`와 `activeWorkspace.panes`는 PC selector와 동일하게 `paneNumber` 오름차순으로 정렬하며 `paneIndex`는 정렬 후 위치가 아니라 원본 `WorkspacePane[]` 인덱스를 유지한다. `docks[]`는 workspace 목록과 섞지 않는 앱 전역 요약이며, `docks[].panes`는 `location="dock"`과 `workspaceId=null`을 사용해 workspace 소속 pane이 아님을 명확히 한다. Dock pane의 `unreadCount`는 workspace filter 없이 `terminalId` 기준으로만 계산하고, dock pane의 `isFocused`는 terminal store의 focus flag가 아니라 desktop dock focus SoT인 `focusedDock`/`focusedDockPaneId`에서 계산한다. `visible=false` dock은 remote page의 dock panel에서 렌더하지 않고 preferred terminal 후보에서도 제외한다. 즉 `preferredTerminalId` short-circuit과 fallback 모두 active workspace pane terminal 또는 visible dock pane terminal만 메인 출력으로 열 수 있다. 다만 `terminalLive`는 진입 조건이 아니다([ADR-0138](../adr/0138-remote-opens-queued-panes-on-entry.md)) — workspace lazy mount와 직렬 startup slot([ADR-0127](../adr/0127-terminal-startup-slot-follows-eligibility.md)) 때문에 아직 데스크톱에서 열리지 않은 pane은 정상 상태에서도 `terminalLive=false`이므로, `terminalId`가 있는 pane은 모두 선택 가능하고 live는 후보 자격이 아니라 동순위 tie-breaker다. Remote 폴백 순서는 focused pane → active workspace live pane → active workspace 미시작 pane → visible dock live pane → visible dock 미시작 pane이며, 셋 다 없을 때(= terminal pane 자체가 없을 때)만 열 터미널이 없다고 표시한다. 최상위 `workspaceSelector`는 remote drawer가 PC selector의 표시 토글/경로 ellipsis와 맞출 수 있게 하는 현재 selector 설정이며, `unreadNotificationCount`는 전체 unread 수다. `terminals`는 `/remote/v1/terminals` 항목에 frontend bridge의 `workspaceId`, `paneNumber`, `activity`, `selectorDisplay`, `selectorStatus`, `isFocused` 등 탐색·표시에 필요한 메타데이터를 병합한 목록이다.

**스택 레이어 행**([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)). frontend bridge 가 레이어마다 pane 항목을 주므로 `workspaces[].panes`·`activeWorkspace.panes` 도 레이어마다 한 행이다. 같은 슬롯의 행은 같은 `paneIndex` 를 공유하고, 각 행은 `layerIndex`·`layerCount`·`activeLayer` 를 싣는다(필드가 없으면 단일 레이어 `0`·`1`·`true`). `paneCount`·`terminalPaneCount` 는 레이어 단위로 센다. Remote drawer 는 스택 행에 `n/m` 배지를 붙이고 숨은 레이어 행은 흐리게 그리지만 선택은 막지 않는다 — 선택하면 `terminals.setFocus` 가 그 레이어를 표시까지 한다. 공간 스텝(ADR-0039)은 (슬롯 읽기순 × 레이어순)의 모든 터미널 레이어를 지나고, 방향 스텝은 슬롯 단위로 각 슬롯의 활성 레이어만 본다.

ADR-0194에 따라 위 `selectorDisplay` shape에는 runtime-only `{lastInput:string|null,lastInputAt:number|null}`이 additive로 포함된다. frontend bridge가 `lastUserInput/lastUserInputAt`과 `lastCommand/lastCommandAt`에서 최신 값과 timestamp를 계산하며 Remote JavaScript는 provider 출력이나 prompt를 역파싱하지 않는다. 최상위 `workspaceSelector.lastInputMode`는 `"perPane" | "workspaceLatest"`이고 누락·유효하지 않은 값의 기본은 `"perPane"`이다. 기존 `selectorSummary`는 Automation/Remote payload 호환성을 위해 유지한다.

**재결합 표시 문맥([ADR-0329](../adr/0329-daemon-retains-workspace-display-context.md)).** GUI 전용 IPC `save_terminal_display_context(id,generation,context)`·`get_terminal_display_context(id,generation)`·`load_terminal_display_contexts(profiles)`가 마지막 입력·표시 원시 정보·작업 관측 이력을 데몬의 메모리와 교환한다. 문맥은 version 1, 최대 64 KiB이며 입력 앞부분 2048 code point·다른 문자열 512 code point만 보관한다. 마지막 입력은 설정·세션 DB·localStorage·handoff 파일에 쓰지 않는다. getter와 setter는 현재 PTY generation을 확인하고, 데몬 갱신은 attach epoch로 소유권을 확인한다. 비활성 workspace의 문맥 읽기는 실제 세션·프로파일이 맞을 때만 수행하며 PTY를 attach하지 않는다. 기존 Automation/Remote 필드 shape는 유지한다. `selectorStatus.observation=stale`인 복원 작업은 표시 이력으로만 사용하고 현재 작업의 권위·clear·sleep·알림 판단에는 사용하지 않는다.

Remote drawer는 PC selector의 `display.minimap/environment/activity/path/result`, `pathEllipsis`, `lastInputMode`를 직접 gate로 사용한다. 기본 `perPane`은 각 terminal pane의 첫째 줄에 환경·activity·경로·결과를, 둘째 줄에 `selectorDisplay.lastInput`을 표시한다. `workspaceLatest`는 pane을 한 줄로 줄이고 non-hidden terminal pane의 `selectorDisplay.lastInputAt` 중 최신 입력 하나를 workspace pane 목록 아래 한 줄에 표시한다. 과거의 마지막 명령/최신 unread 알림 통합 상태 행은 빈 placeholder까지 어느 모드에서도 복원하지 않는다([ADR-0194](../adr/0194-workspace-pane-last-input-second-line.md)). 열린 drawer의 정보는 2초 주기로 다시 읽으며 drawer close, disconnect, document hidden에서 폴을 멈춘다. 선택 revision이나 lease가 달라진 늦은 응답은 적용하지 않는다.

Remote page는 같은 HTML 문서 생명주기에서 사용자가 마지막으로 선택해 attach한 `terminalId`를 메모리 hint로 유지한다. release, disconnect, 또는 서버가 확정한 lease 상실 뒤 사용자가 다시 연결하면 이 hint를 focused pane fallback보다 먼저 검토하되, 최신 navigation snapshot에서 active workspace의 live terminal 또는 visible dock의 live terminal인 경우에만 복원한다. terminal이 종료·삭제되었거나 inactive workspace/hidden dock으로 이동했으면 위 폴백 순서를 그대로 사용한다. 기억된 hint에만 live 요구가 남는 이유는, 재접속 시 이미 종료된 terminal을 사용자가 요청하지 않았는데 다시 시작해버리지 않기 위해서다 — 사용자가 방금 탭해서 진입한 pane은 반대로 열리는 동안 pinned로 고정해, 대기 중 실행되는 navigation 재조회가 다른 pane으로 표류하지 않게 한다([ADR-0138](../adr/0138-remote-opens-queued-panes-on-entry.md)). 이 hint는 surface-local 편의 상태이므로 `localStorage`/`sessionStorage`에 저장하지 않는다. Android의 in-place foreground transport 복구는 같은 문서 생명주기이므로 hint를 보존하고, 혼합 버전·origin 불일치 fallback reload에서만 host navigation 상태로 다시 선택한다.

Remote page는 이 hint의 workspace별 변형도 유지한다(issue #508). 각 workspace에서 사용자가 마지막으로 attach한 workspace terminal의 `terminalId`를 workspace ID별로 기억하고, 접힌 workspace로 진입할 때(`/remote/v1/workspaces/active` 뒤 navigation 재조회) 그 workspace의 hint를 preferred terminal로 먼저 검토해 첫 pane 대신 마지막으로 머문 pane을 복원한다. host는 여전히 workspace별이 아닌 단일 focused pane만 노출하므로(§13.3 `focusedPaneNumber`) 이 workspace별 복원은 Remote surface에서만 이뤄진다. 복원 판정은 단일 hint와 동일하게 최신 navigation snapshot에서 해당 pane이 now-active workspace의 live terminal일 때만 적용하고, hint가 없거나(최초 진입) 무효하면 위 폴백 순서를 그대로 쓴다. dock terminal(`workspaceId` 없음)은 이 map에 기록하지 않으며, 단일 hint와 마찬가지로 surface-local이고 `localStorage`/`sessionStorage`에 저장하지 않는다.

Workspace 전환의 착지 계약(issue #578, [ADR-0081](../adr/0081-pane-focus-transition-single-owner.md)). `focusedPaneIndex`는 활성 workspace를 기준으로 해석되는 단일 전역 grid 인덱스이므로 전환 시 그대로 물려받으면 대상 workspace의 엉뚱한 pane을 가리키거나(작은 workspace로 이동하면) 마지막 pane을 넘어간다. frontend bridge action `workspaces.switchActive`는 그래서 desktop selector·키보드 전환과 같은 상태 전환(`ui/src/lib/workspace-transition.ts`)을 호출하고, 그 안에서 순수 규칙(`ui/src/lib/workspace-switch.ts`의 `resolveWorkspaceLandingPane`)으로 착지 pane을 다시 계산한다 — dock focus 중이거나 focus가 없으면 첫 pane, 범위를 넘으면 마지막 pane으로 clamp, 그 밖에는 현재 위치 유지, pane이 없는 workspace는 focus 없음. 응답에 `{switched, landingPaneIndex, landingPaneNumber, landingTerminalId}`를 담아 착지 지점을 호출자가 되읽을 수 있게 한다(`workspaces.getActive`의 `focusedPaneNumber`와 일치). 존재하지 않는 workspace id는 어떤 store도 건드리지 않고 `Workspace '<id>' not found` 에러로 답한다 — 성공 응답의 `landing*` 필드가 null인 것(pane 없는 workspace로 정상 전환)과 구분되며, `workspaces.remove`/`rename`과 같은 계약이다. 또한 workspace는 lazy mount이고 terminal 시작은 직렬화되므로([ADR-0043](../adr/0043-global-terminal-ready-startup-slot.md)) 전환 직후에는 대상 workspace의 pane에 아직 세션이 없다. 그 순간 상태를 읽은 Remote client는 active workspace에 live terminal이 하나도 없다고 보고 메인 출력을 dock terminal로 폴백해버리므로, `workspaces.switchActive`는 [ADR-0039](../adr/0039-remote-spatial-notification-step-navigation.md)의 스텝 착지와 동일하게 착지 terminal의 세션 준비를 기다린 뒤 응답한다. 대기 상한은 **3.5초**(`WORKSPACE_SWITCH_LANDING_READY_TIMEOUT_MS`)로 `terminals.setFocus`(20초)보다 짧다 — Rust bridge의 요청 예산 5초(`helpers.rs`의 `FRONTEND_RESPONSE_TIMEOUT`) 안에 lazy mount·React 렌더까지 들어가야 하기 때문이다. 두 숫자는 언어가 달라 서로를 상수로 미러링하고 양쪽 테스트가 여유를 단정하므로, 한쪽만 옮기면 테스트가 깨진다. 상한을 넘겨도 전환은 이미 일어났으므로 실패로 바꾸지 않고 `landingReady`로만 알린다. `landingReady`는 3-상태다: 기다릴 세션이 없었으면(착지 pane이 terminal이 아니거나 pane이 없는 workspace) `null`, 세션이 준비됐으면 `true`, 상한을 넘겼으면 `false`.

`/remote/v1/workspaces/active` body는 `{ "id": "...", "leaseId": "..." }`, `/remote/v1/terminals/{id}/focus` body는 `{ "leaseId": "..." }`다. 둘 다 `X-Laymux-Remote-Lease` 헤더도 허용하며, 성공 시 `workspace-state-changed` event를 발행해 MCP resource 구독자와 Automation resource cache가 stale 상태에 머물지 않게 한다. Remote workspace 전환은 해당 workspace의 unread notification을 읽음 처리하고, remote terminal focus는 해당 terminal의 unread notification을 읽음 처리한다.

`/remote/v1/workspaces/{id}/visibility`와 `/remote/v1/panes/{id}/visibility` body는 `{ "hidden": true|false, "leaseId": "..." }`이며 같은 lease header 대체를 허용한다([ADR-0153](../adr/0153-remote-hidden-item-visibility-controls.md), [ADR-0187](../adr/0187-remote-drawer-status-dots-and-hidden-subview.md)). 재시도에도 상태가 뒤집히지 않도록 toggle이 아니라 목표 상태를 받는다. workspace 요청은 frontend bridge `ui.setWorkspaceHidden`을 통해 PC의 `setWorkspaceHiddenWithFallback`을 호출하므로 active workspace를 숨기기 전 다음 visible workspace로 착지하고 마지막 visible workspace 숨김을 거부한다. pane 요청은 존재하는 workspace pane만 `ui.setPaneHidden`으로 바꾸며 dock pane은 대상이 아니다. 복원 시 기존 store가 관련 auto-close eviction을 함께 지운다. 둘 다 성공 시 `workspace-state-changed`를 발행하고 Android E2E 내부 HTTP exact allowlist에도 포함된다. Remote drawer는 visible workspace quick-hide eye, 드로어 최상단의 작은 상태 점을 가진 crossed-eye action으로 진입하는 workspace-only 하위 화면, pane별 eye를 그리며 성공 뒤 navigation snapshot을 다시 읽는다. 일부 hidden workspace만 복원하면 다음 또는 이전 hidden eye로 focus를 옮기고, 마지막 hidden workspace를 복원하면 workspace 기본 화면으로 돌아가 방금 복원된 workspace eye에 focus를 둔다. PC/Automation 호환용 `ui.toggle*Hidden`은 유지하지만 Remote API는 사용하지 않는다.

Remote의 terminal focus·workspace 전환·공간/방향/알림 탐색과 이에 수반되는 workspace/terminal 읽음 처리는 숨김 터미널 회수 중에도 승인한다([ADR-0365](../adr/0365-navigation-admission-during-hidden-eviction.md)). 다른 숨김 항목의 저장 실패가 반복되어도 정상 pane 전환을 차단하지 않는다. 업데이트의 전역 finalization은 이 탐색도 신규 차단하고 기존 요청 완료를 기다리며, 회수 대상 PTY의 입력·생성·종료 보호는 유지한다.

숨김 워크스페이스 목록의 이름 버튼은 최소 높이 32px, 복원 eye 버튼은 32×32px로 맞춘다. 두 버튼의 크기는 `--hidden-workspace-control-size`를 공유하며, 이 규칙은 숨김 목록에만 적용한다. 일반 workspace·pane 행의 관리·스킵 버튼과 공통 툴바 크기는 그대로 유지한다.

`/remote/v1/navigation`은 최상위 `notifications` 목록도 포함한다. 각 항목은 `{id,title,message,level,createdAt,readAt,isRead,workspaceId,workspaceName,terminalId,terminalLabel,requiresAction}` 형태이며 desktop `NotificationPanel`과 같은 규칙으로 정렬한다. 즉 unread notification을 먼저 두고, unread/read 각 그룹 내부는 최신 삽입 순서를 따른다. Remote page는 이 정렬된 목록에서 처음 등장한 workspace 순서대로 그룹화해 표시한다. 알림 tap은 연관 대상이 있으면 기존 navigation action을 재사용한다: workspace 대상은 `/remote/v1/workspaces/active`, terminal 대상은 `/remote/v1/terminals/{id}/focus`를 호출하고, 대상이 없는 알림은 `/remote/v1/notifications/{id}/read`로 해당 id만 읽음 처리한다. Mark-all-read는 frontend bridge `notifications.markAllRead`를 사용하고, clear-all은 `notifications.list`로 id를 수집한 뒤 기존 `notifications.clear`에 ids를 넘긴다. 이 notification endpoint들은 remote controller action이므로 active lease를 요구하지만, `/remote/v1/navigation`은 계속 token-gated read-only query다.

`/remote/v1/navigation/spatial`과 `/remote/v1/navigation/notification`은 스텝 내비게이션 controller action이다([ADR-0039](../adr/0039-remote-spatial-notification-step-navigation.md)). 공통 body는 `{ "leaseId": "...", "direction": "..." }`이며 `X-Laymux-Remote-Lease` 헤더도 허용한다. direction은 spatial이 `"prev"|"next"`, notification이 `"recent"|"oldest"`(데스크톱 `notifications.recent/oldest` 액션과 동일 명명)이고 그 외 값·누락은 `400`이다. Spatial body는 Remote 클라이언트가 관리하는 선택적 `excludedPaneIds: string[]`와 `excludedWorkspaceIds: string[]`를 추가로 받으며 각각 누락은 빈 배열과 같다([ADR-0046](../adr/0046-remote-spatial-pane-exclusions.md), [ADR-0047](../adr/0047-remote-spatial-workspace-exclusions.md)). Rust 핸들러는 lease 검증과 중계만 수행하고, 순회 계산·store 조작은 frontend bridge action `navigation.spatialStep`/`navigation.notificationStep`이 담당한다. 공간순서는 (표시순 visible workspace) × (workspace 내 `paneNumber` 오름차순 TerminalView pane)의 순환 1D 리스트다 — hidden workspace 제외(active-hidden은 앵커로만), hidden pane 포함, non-terminal pane 제외, dock 제외, `terminalLive` 무관. Spatial step은 이 eligible 목록에서 자기 ID가 `excludedPaneIds`에 있거나 소속 workspace ID가 `excludedWorkspaceIds`에 있는 pane을 제거하며 stale/non-eligible ID는 무시한다. 두 제외 목록이 모두 없으면 모든 eligible pane이 기본 포함되고, 그 결과 남는 pane이 없으면 전체 폴백 없이 `no_included_panes` no-op을 반환한다. 알림 스텝은 제외 목록과 무관하게 데스크톱 키보드와 같은 `findNotificationNavTarget` 규칙(unread만, `createdAt` 정렬, 동일 terminal 연속 그룹 소비)을 공유한다. 성공 응답은 `{moved:true, target:{workspaceId, workspaceName, terminalId, paneId, paneIndex, paneNumber, switchedWorkspace}}`(notification은 `consumedNotificationIds` 추가)이고, 이동할 곳이 없으면 에러가 아닌 `{moved:false, reason:"no_terminal_panes"|"no_included_panes"|"no_other_target"|"no_unread_notifications"}`를 반환한다. `navigation.spatialStep`은 착지 터미널의 세션 준비를 기다린 뒤 응답하며(async bridge 경로), Rust는 spatial 성공 시 착지 터미널 unread를 `notifications.markTerminalRead`로 best-effort 읽음 처리하고 성공 시 `workspace-state-changed`를 발행한다. Remote page는 응답 `target.terminalId`로 메인 출력 attach를 follow한다.

`/remote/v1/navigation/direction`은 데스크톱 `pane.focus`(Alt+Arrow)의 Remote 형태다([ADR-0269](../adr/0269-remote-physical-keyboard-shortcuts.md)). body는 `{ "leaseId": "...", "direction": "up"|"down"|"left"|"right" }`이고 그 외 값은 `400`이다. bridge action `navigation.directionStep`이 데스크톱과 같은 `findPaneInDirection` 기하로 계산하되 후보는 활성 workspace의 TerminalView pane뿐이다. 호스트 포커스 pane이 기준이며 dock이나 non-terminal pane이 포커스면 `no_focused_pane`, 그 방향에 pane이 없으면 `no_other_target` no-op이다. workspace 경계를 넘지 않고 dock에 들어가지 않으며 Remote 순회 제외 목록은 적용하지 않는다. 응답 모양과 착지 처리(세션 준비 대기, best-effort 읽음 처리, `workspace-state-changed`)는 spatial step과 같다.

`/remote/v1/terminals/{id}/clear`와 `/remote/v1/workspaces/{id}/clear`는 데스크톱 `pane.clearTerminal`(Alt+L)·`workspace.clearTerminals`(Ctrl+Alt+L)의 Remote 형태다. body `{ "leaseId": "..." }`는 비워도 되고 `X-Laymux-Remote-Lease` 헤더도 허용한다. Rust는 lease를 검증한 뒤 terminal id를 pane id로 바꿔 bridge `panes.clear`·`workspaces.clear`에 `remoteLeaseId`와 함께 넘기고, 응답은 Automation `POST /api/v1/panes/{paneId}/clear`·`/api/v1/workspaces/{id}/clear`와 같은 결과 객체다. 클리어 입력·busy 정책은 PC 실행기가 소유하며([ADR-0158](../adr/0158-activity-aware-single-pane-clear.md), [ADR-0137](../adr/0137-workspace-clear-ctrl-l-broadcast.md)), `remoteLeaseId`가 있으면 실행기의 쓰기는 `write_to_terminal_for_remote`/`write_terminal_input_for_remote` Tauri 명령으로 그 lease를 싣는다. lease가 쥐어져 있으면 Local 쓰기는 거부되기 때문이다([ADR-0271](../adr/0271-remote-requested-desktop-writes-carry-lease.md)).

**물리 키보드 단축키.** 기본 활성 Remote Nav는 아래 PC 공유 키보다 먼저 선택된 보조키+방향키를 Nav 패드의 spatial/notification 이동으로 처리하며, PC Alt/Ctrl+Alt 방향키를 소비한다([ADR-0273](../adr/0273-remote-physical-keyboard-and-navigation-keys.md), §13.4). Nav 옵션을 끄면 PC 공유 방향키가 그대로 적용된다. Remote 페이지는 window capture 단계 keydown 하나로 PC 키바인딩 액션을 실행한다([ADR-0269](../adr/0269-remote-physical-keyboard-shortcuts.md)). 조합은 공유 코어의 기본값에 navigation `keybindings` 재정의를 얹은 값이다. 실행 액션은 `pane.focus`(direction step), `pane.clearTerminal`·`workspace.clearTerminals`(위 clear route), `workspace.1~8`·`last`·`next`·`prev`(`/remote/v1/workspaces/active`, 데스크톱과 같은 visible 순환), `notifications.recent`·`oldest`(notification step), `fileViewer.open`(Remote Explorer), `terminal.toggleInputMode`, `pane.copyIdentifier`, `sidebar.toggle`(drawer), `notifications.toggle`(drawer 알림 화면), `terminal.zoomIn`·`zoomOut`·`zoomReset`(이 기기 `terminalFontSize`)이다. 나머지 PC 액션은 무시하고 키를 그대로 흘려보낸다. 호스트를 바꾸는 액션은 lease가 필요하고 키 반복(`repeat`)은 무시한다. IME 조합 중, Remote 도구(Files·GitHub·Worktrees·Memo)가 열려 있을 때, Composer·터미널이 아닌 입력칸에 포커스가 있을 때는 처리하지 않는다. 매치되면 `preventDefault`와 `stopImmediatePropagation`으로 PTY와 브라우저 기본 동작을 막는다. 키보드 pane·workspace 이동과 클리어는 소프트키 스텝 이동과 같은 체인에서 순서대로 실행하며, 대상은 앞선 이동이 끝난 뒤의 navigation 스냅샷으로 계산한다. 이동이 착지하는 동안에는 Composer 전송을 거부하고(초안이 아직 떠나는 pane에 묶여 있다), Direct 입력(키·소프트키)은 최대 4 KiB까지 모아 두었다가 착지한 터미널로 보낸다 — PC에서 이동 직후의 키가 새 pane으로 가는 것과 같다. 클리어는 체인에서 순서만 지키며 이 대기에는 포함하지 않는다. Settings의 "Keyboard shortcuts"는 목록 앞에서 현재 Remote Nav 보조키와 방향별 동작을 안내한다. 실제 키 매처·Nav 우선순위로 덮어써진 PC 조합은 취소선과 해당 행의 사유로 구분하고, Nav 변경·해제와 호스트 재정의에 즉시 갱신한다. 공유 조합은 PC Settings에서, 기기 전용 Nav 보조키는 Remote Input bar 설정에서 변경한다.

Remote 공간순회 제외 상태의 SoT는 PC가 아니라 각 Remote 페이지의 `localStorage`다. pane 단위 제외는 키 `laymux.remote.spatialExcludedPaneIds`(Set&lt;paneId&gt;), workspace 단위 제외는 키 `laymux.remote.spatialExcludedWorkspaceIds`(Set&lt;workspaceId&gt;)에 문자열 배열로 저장하며, 저장값이 없거나 잘못되면 각각 빈 집합으로 복구해 모든 eligible pane을 포함한다. 왼쪽 drawer의 workspace 행과 pane 행은 `[⋯ 관리] [건너뛰기]` 순서로 두 버튼을 표시한다([ADR-0322](../adr/0322-remote-item-management-menus.md)). 스킵 대상이 아닌 비터미널 행은 스킵 칸을 비우고 관리 메뉴를 제공한다. 숨기기·복원·닫기는 해당 대상의 관리 메뉴에서 실행한다. pane의 마지막 입력이 두 번째 줄에 표시돼도 버튼은 첫 줄에 맞춘다. 제외된 pane은 목록에 남고 같은 버튼으로 다시 포함하며, 숨긴 pane은 선택 불가·저강조 행으로 남고 자신의 관리 메뉴에서 복원한다. pressed 상태 pane ID는 `excludedPaneIds`, workspace ID는 `excludedWorkspaceIds`에 싣는다. 메인 헤더에는 현재 pane의 선택형 건너뛰기 버튼을 제목 바로 오른쪽에 둔다. 기존 선택형 key-bar/floating `skip` 단축 액션과 `headerSpatialExclusion` 표시 설정은 현재 출력이 active workspace TerminalView일 때의 단축 동작으로 유지하며 drawer 버튼에는 적용하지 않는다. Dock/no-terminal 문맥에서는 이 단축 액션을 숨기고 PC `PaneControlBar`, `paneOverrides`, settings/layout에는 관련 상태나 표시를 두지 않는다([ADR-0047](../adr/0047-remote-spatial-workspace-exclusions.md)).

두 granularity는 승격/강등 규칙으로 일관성을 유지한다(issue #507): 최신 navigation snapshot의 모든 workspace에 대해 **그 workspace ID가 workspace 제외 집합에 있음 ⟺ 그 workspace의 모든 terminal pane이 pane 제외 집합에 있음**을 불변식으로 둔다([ADR-0151](../adr/0151-remote-workspace-selector-information-parity.md)). pane 토글로 마지막 남은 pane까지 제외하면 workspace가 자동 승격되고, 한 pane이라도 다시 포함하면 자동 강등된다. drawer의 workspace 토글은 active 여부와 무관하게 그 workspace의 모든 pane ID를 pane 집합에 함께 추가/제거한다. 과거 snapshot에서 workspace 단위로만 저장된 제외 상태는 다음 전체 snapshot에서 pane 집합으로 add-only 확장한다. stale ID, 삭제된 pane/workspace ID는 순회에 영향이 없고 별도 호스트 정리 수명주기가 필요 없다.

워크스페이스·페인의 `⋯`는 동일한 native dialog 형태의 관리 메뉴를 연다. `remote-workspace-manager.js`는 이름 변경·템플릿 저장·숨김·닫기를, `remote-pane-controls.js`의 `createPaneManager`는 대상 이름과 숨기기/복원·닫기를 표시한다. 스택은 선택한 레이어 하나가 대상이다. 메뉴는 콘텐츠 ID와 활성 lease에 묶고 같은 대상의 navigation 갱신은 확인 상태를 유지한다. 닫기는 기본색으로 시작하고, 첫 활성화에만 위험 색상·테두리를 표시하며 둘째 활성화가 실행한다. blur·마우스/펜 pointerleave·Escape·다른 컨트롤 클릭·메뉴 재열기·대상/lease 변경은 해제하고 터치 pointerleave는 유지한다. 마지막 pane·dock pane·workspace는 닫기를 비활성화한다.

워크스페이스 행의 버튼 아닌 영역을 450ms 누르면 전환 없이 관리 dialog의 이름 변경 입력에 즉시 포커스한다. 8px 초과 움직임이나 pointerup/cancel/leave는 대기를 취소하고, 버튼 클릭·스크롤은 이름 변경을 시작하지 않는다. 롱클릭 후의 click은 workspace 전환을 실행하지 않는다.

`POST /remote/v1/panes/{id}/close`와 `/remote/v1/workspaces/{id}/close`는 bearer/IP/Origin gate 및 활성 controller lease(body `leaseId` 또는 lease header)를 요구한다. `pane_routes.rs`가 각각 `panes.closeById`·`workspaces.requestClose` frontend bridge를 호출하고 성공 뒤 workspace-state-changed를 발행한다. 같은 gate의 `POST /remote/v1/panes/{id}/stack`은 `panes.stackById`를 호출하며, bridge는 활성 workspace에서 대상 터미널 레이어의 슬롯을 찾아 해당 터미널의 프로필·CWD를 이어받는 `TerminalView`를 `stackPaneAt`으로 생성·활성화·포커스한다. 비활성 원본 레이어도 그 레이어에서 상속하며 비터미널·없는 ID는 거부한다. 응답 `{stacked,layerId,terminalId}`의 새 터미널은 Remote의 기존 선택·readiness 경로로 연결되어 진입·스킵을 제공한다. lease가 바뀌면 연결하지 않는다([ADR-0339](../adr/0339-remote-stack-creates-enterable-terminal.md)). Android E2E 내부 allowlist도 같은 정확한 POST 경로를 허용한다. 실행 시 workspace-store의 `removePaneById`가 콘텐츠 ID로 현재 소유자를 찾아 레이어 하나만 제거하며, dock은 기존 `removeDockPane`을 사용한다. 마지막 슬롯의 마지막 레이어·마지막 dock pane·마지막 workspace·없는 ID는 오류로 거부한다. 비활성 workspace 삭제로 활성 workspace를 전환하지 않고 활성 grid/dock focus는 기존 전환 소유자를 통해 수선한다. Remote는 성공 뒤 navigation을 갱신하되 비활성 대상 닫기는 현재 출력 연결을 유지하고, 활성 대상이 사라진 때만 남은 터미널로 착지한다. 실패 시 현재 선택과 목록을 보존하고 확인 상태를 해제한다.

Remote page는 workspace navigation과 dock navigation을 별도 토글 패널로 렌더한다. Dock terminal 선택은 workspace 전환을 수행하지 않고 `/remote/v1/terminals/{id}/focus`만 호출한다. 이 endpoint의 frontend bridge `terminals.setFocus`는 dock terminal을 감지하면 desktop dock과 같은 전역 focus(`focusedDock`, `focusedDockPaneId`)를 설정하고 grid focus를 비운다. workspace terminal focus나 workspace 전환 경로는 dock focus를 비워 workspace pane focus가 dock focus에 의해 억제되지 않게 한다. 이어서 기존 remote terminal focus 경로와 동일하게 `notifications.markTerminalRead`로 해당 terminal unread를 읽음 처리한다.

Workspace 닫기는 호스트가 5초 동안 유예하며 `{closing,pendingWorkspaceCloses,workspaceCloseServerTime}`를 반환한다([ADR-0354](../adr/0354-workspace-close-undo-grace-period.md)). 같은 lease gate의 `POST /remote/v1/workspaces/{id}/restore-close`는 `workspaces.restoreClose`로 유예를 취소하고 `{restored}`를 반환한다. 만료·없는 요청은 오류다. navigation의 `pendingWorkspaceCloses`는 `{id,name,expiresAt}` 배열이며 대기 workspace는 선택 목록에서 제외한다. navigation과 workspace 목록 조회는 호스트의 현재 시각 `workspaceCloseServerTime`도 제공한다. Remote는 `expiresAt - workspaceCloseServerTime`을 로컬 만료 시각으로 변환하므로 단말 벽시계 차이로 복원 기회가 사라지거나 늘어나지 않는다. 같은 요청의 재조회는 타이머를 다시 시작하지 않는다. PC·Remote 토스트는 같은 호스트 만료 시각을 사용하고 Remote 연결 종료는 실제 종료 타이머를 취소하지 않는다. 대기 workspace의 terminal/grid focus 요청은 무변경 오류로 반환해 성공 후 알림 읽음 처리로 이어지지 않는다. Automation `workspaces.remove`/DELETE는 즉시 제거 계약을 유지한다.

### 13.3.1 Remote File Viewer

Android system back은 Files 내부 탐색 깊이를 따른다([ADR-0259](../adr/0259-remote-file-viewer-system-back-to-explorer.md), ADR-0219의 FileViewer 정책 부분 대체). Explorer 복귀 경로가 있으면 헤더 Back과 같은 함수로 직전 디렉터리를 다시 조회하고, 목록 표시 중이거나 복귀 경로가 없는 파일 링크 열람에서는 오버레이를 닫는다. 파일 로딩·오류 중에도 복귀 경로를 사용하며, 복귀 요청은 기존 revision으로 늦은 파일 응답을 무효화한다. 목록 복귀도 `dismissTopLayer()`가 `true`로 소비하므로 native disconnect guard로 넘어가지 않는다. Escape·명시적 닫기·backdrop은 기존대로 오버레이 전체를 닫는다.

메인 헤더의 폴더 버튼은 lease+FileViewer capability 보유 시에만 노출되며 활성 터미널 cwd에서 Remote Explorer 오버레이를 연다([ADR-0198](../adr/0198-remote-file-explorer-overlay.md)). Explorer 디렉터리 모드는 목록 위에 host file path 입력과 `Open` action을 표시하며 workspace drawer에는 파일 열기 UI를 두지 않는다([ADR-0042](../adr/0042-remote-file-viewer-secret-capability.md), [ADR-0044](../adr/0044-remote-file-viewer-explicit-host-path.md), [ADR-0184](../adr/0184-remote-file-viewer-in-page-overlay.md), [ADR-0208](../adr/0208-android-e2e-file-viewer-typed-capability.md)). 연결·heartbeat는 FileViewer status를 자동 조회하거나 입력을 변경하지 않는다. 대신 heartbeat의 경로 없는 `fileViewer` 신호로 PC 뷰어의 미확인 열림을 안다([ADR-0291](../adr/0291-remote-host-viewer-unread-signal.md)): 신호가 `open=true`이고 그 키 `epoch:revision`이 이 문서가 마지막으로 소비한 키(문서 메모리, 재접속에도 유지)와 다르면 폴더 버튼에 unread dot(`host-viewer-unread`, 드로어 알림 표시와 같은 5px 노란 점)을 켜고 aria-label을 "Open the file shown on PC"로 바꾼다. 새 키를 처음 관측하면 8초(`HOST_VIEWER_BLINK_MS`) 동안 깜빡이고(`host-viewer-blink`) 그 뒤 켜진 채 남으며, `prefers-reduced-motion`에서는 깜빡이지 않는다. 점은 절대 배치 pseudo-element라 헤더 크기와 PTY 크기를 바꾸지 않는다. 신호가 `open=false`면 끄고, 신호가 없거나 형식이 틀리면 상태를 유지한다. dot이 켜진 상태의 폴더 버튼은 탭 즉시 오버레이를 "PC viewer" 로딩 상태로 연 뒤(`showBlankFileViewerOverlay`, 헤더·터미널 입력 차단) `/status`를 조회해 응답의 `path`를 파일 모드로 열고(돌아가기 경로는 응답 `parent`, 루트 파일이면 없음) 응답 키를 소비 키로 기록한다. 응답은 탭 때의 file viewer request revision·lease·capability가 모두 그대로일 때만 적용하므로 그 사이 닫기·다른 오버레이 동작이 있었으면 버린다. status가 열린 파일이 없다고 답하면 탭 시점의 신호 키를 소비하고(그 사이 도착한 더 새 열림은 미확인으로 남는다) 활성 터미널 cwd의 Explorer를 연다. 이 흐름은 host path 입력을 읽거나 쓰지 않는다. `Open`과 일반 Enter는 클릭 시점의 trim된 입력값을 exact path snapshot으로 전달하며 데스크톱 FileViewer store를 변경하지 않는다. 성공하면 입력 UI를 숨기고 같은 오버레이의 파일 모드로 전환하며 Back은 직전 Explorer 디렉터리를 다시 조회한다. 실패하면 입력 UI와 Back을 유지한다. Remote terminal의 선택 파일 링크도 사용자 selection/click을 명시적 host path action으로 취급하고 desktop parser를 재사용해 같은 viewer로 연다([ADR-0045](../adr/0045-remote-path-link-reuses-desktop-parser.md)).

| Endpoint | Method | 용도 |
|---|---|---|
| `/remote/v1/file-viewer/status` | GET (browser) / POST (Android E2E) | active lease + FileViewer capability로 데스크톱 `useFileViewerStore`의 `{open,path,epoch,revision,parent}` 조회(`parent`는 데스크톱이 계산한 부모 디렉터리, 루트·닫힘이면 `null`, [ADR-0291](../adr/0291-remote-host-viewer-unread-signal.md)). Android POST는 내부 E2E proof extension이 없는 public 호출을 거부 |
| `/remote/v1/file-viewer/render` | POST | active lease + FileViewer capability로 현재 viewer 파일 또는 명시한 호스트 경로를 bounded web payload로 렌더 |
| `/remote/v1/file-viewer/download` | POST | active lease + FileViewer capability로 명시한 호스트 경로의 원본 바이트를 bounded payload로 반환 (ADR-0185) |
| `/remote/v1/file-viewer/path-link` | POST | active lease + FileViewer capability로 terminal의 `selection`·`point`·`screen` 원문을 desktop path-link parser/CWD/stat 경로에서 검증 |
| `/remote/v1/file-viewer/list` | POST | active lease + FileViewer capability로 호스트 디렉터리 하나를 bounded 엔트리 목록으로 조회 (ADR-0198) |

이 file-viewer endpoint 들은 모두 Remote bearer token/IP/Origin gate와 active controller lease에 더해 claim 성공자 전용 FileViewer capability를 요구한다. browser/Cloud Remote는 lease를 `X-Laymux-Remote-Lease`, capability를 `X-Laymux-Remote-File-Viewer` 헤더로 전달하며 둘 다 현재 lease에 결합돼 일치해야 한다. Android E2E Remote는 caller header를 주입하지 않고 각 FileViewer POST body에 `fileViewerAuthorization: { leaseId, fileViewerToken }`을 넣는다. E2E dispatcher는 exact FileViewer method/path에서만 이 객체를 strict parse해 business body에서 제거하고, 인증된 exact session 객체로 만든 crate-private proof extension으로 변환한다. body proof를 다른 route에 싣거나, proof를 빠뜨리거나, unknown field를 넣거나, 내부 proof와 browser 헤더를 섞으면 browser 방식으로 fallback하지 않고 동일한 `403`으로 실패한다.

Android claim은 현재 pairing revision/session 확인부터 lease 설치까지 `pairing lifecycle → E2E registry → remote_access → remote_control` 순서로 진행하는 짧은 authorization commit이다. 따라서 pairing create/revoke나 새 establish가 확인과 설치 사이에 끼지 못하며, owner lock 안에서 `{leaseId, ownerEpoch, instanceId, sessionId}` binding까지 함께 기록한다. pairing create/revoke는 revision 변경과 registry clear를 같은 lifecycle 구간에 두고, challenge/establish도 미리 읽은 material의 revision이 lifecycle 재획득 시점에 여전히 current일 때만 registry를 변경한다. FileViewer 호출은 active/non-transitioning lease, capability digest와 generation, 현재 E2E registry의 exact session 객체, claim binding이 모두 일치해야 통과한다. 서버는 frontend bridge 전과 응답 직전에 같은 권한 receipt를 검증하며, 그 사이 expiry·release·reclaim·disable·새 claim/session으로 하나라도 바뀌면 bridge 결과를 버리고 `403`으로 fail closed한다. 성공한 Android FileViewer 응답의 AEAD cache에는 raw token이 아닌 이 receipt의 replay guard를 함께 저장한다. 직전 exact ciphertext를 재시도할 때도 원래 요청을 다시 복호화해 현재 권한과 guard를 검증하고, 실패하면 session을 revoke한 뒤 outer `401`로 끝낸다. 같은 nonce/sequence로 새 오류 평문을 암호화하지 않는다. browser와 Android 모두 bridge 이후 응답에 `Cache-Control: no-store`를 보낸다. 이 변경은 기존 4인자 Android bridge와 outer `PlainRequest::Http` wire를 유지하므로 그 자체로는 E2E `compatVersion` 증가를 요구하지 않는다.

render body의 business field는 `{ "source": "current" }` 또는 `{ "source": "path", "path": "..." }`다. `current`는 client가 보낸 path를 무시하고 desktop `useFileViewerStore`의 현재 path만 사용한다. 닫힌 current viewer, 빈 path, 알 수 없는 source는 실패한다.

클라이언트는 이 `403` 을 파일 수준 에러로 취급하지 않는다. FileViewer/Explorer 요청이 `401`·`403`·`409` 로 실패하면 `/remote/v1/session/status` 로 소유권을 한 번 되묻고, 응답의 `leaseId` 가 자기 lease 와 다르면 heartbeat `409` 와 같은 등급(`hostTookOver: false`)으로 제어권 상실을 처리해 재연결 의사를 유지한 채 오버레이를 닫는다. 프로브가 실패하거나 lease 가 살아 있으면 원래 에러를 그대로 보여준다. 또한 `visibilitychange`(visible)·`pageshow`·`online` 은 lease 를 쥔 채 돌아온 경우 `maybeAutoConnect()`(없는 lease 를 claim 하는 경로)로 빠지지 않고 즉시 heartbeat 로 그 lease 를 프로브하며, 이때 진행 중이던 heartbeat 는 은퇴시킨다 — `heartbeat()` 의 self-dedup 이 그대로면 얼어 있는 동안 매달려 있던 요청의 abort timeout 뒤로 프로브가 밀린다 — 얼린 탭에서는 heartbeat 인터벌 자체가 멈추므로 복귀 직후의 첫 조작이 죽은 lease 를 만나지 않게 한다 ([ADR-0204](../adr/0204-remote-lease-recovery-on-control-failure.md)).

`path-link` body는 `{ "terminalId": "...", "mode": "selection" | "point" | "screen", "lines": ["..."], "caret"?: { "lineIndex": 0, "index": 0 } }`이며 client CWD·조합된 path는 받지 않는다([ADR-0188](../adr/0188-path-link-ambient-detection-triggers.md)). Rust route는 빈 필드와 Unicode scalar 256자 초과 terminal id를 거르고, mode별로 `selection` 8줄·4,096 scalar, `point` 1줄·4,096 scalar, `screen` 64줄·8,192 scalar를 상한으로 둔다. `caret`은 `point`에만 필수이고 브라우저 원문의 UTF-16 offset으로 해당 줄 안을 가리켜야 한다. `lines`는 trim하지 않고 `fileViewer.pathLink` async bridge에 전달한다. frontend는 mode별 bounded parser로 selection의 maximal-munch 후보, point의 caret을 덮는 후보, screen의 strong 후보를 만들고 해당 terminal의 최신 store CWD와 `terminal.pathLinkEnabled`/후보별 `pathLinkMaxLength`를 적용해 `joinCwdPath` 뒤 중복 절대경로를 제거한 `statPaths` 한 번으로 검증한다. 설정 off, 부적합/초과 입력, CWD 없음, 존재하는 경로 없음은 `{valid:false}`이고 성공은 `{valid:true,matches:[{token,path,kind,lineIndex,startIndex,endIndex}]}`다. `kind`는 `"file" | "directory"`이며 클라이언트는 file 클릭을 render로, directory 클릭을 explorer mode list로 라우팅한다([ADR-0198](../adr/0198-remote-file-explorer-overlay.md)). 각 범위는 요청 원문 기준 UTF-16 offset이고 page는 최신 xterm 셀 원문과 exact match인지 다시 확인한 뒤 실제 셀 폭으로 밑줄 좌표를 만든다. revision·terminal·lease·capability가 하나라도 바뀐 응답은 버린다. `screen` decoration은 [ADR-0220](../adr/0220-path-link-stable-frame-lifetime.md)에 따라 write 자체가 아니라 안정 프레임에서 검증된 셀 원문으로 수명을 정한다. DEC 2026 중간 프레임에서는 판정을 보류하고, 같은 live marker·좌표·token·path·kind 결과는 DOM identity를 재사용하며, 성공 적용된 decoration 집합만 화면 signature를 소유하며 일부 decoration 생성 실패는 scope와 signature를 함께 폐기한다. OSC 7 CWD는 화면 문자열에 없고 서버가 소유하므로 모든 physical write 뒤 안정 프레임의 유휴 스캔은 같은 화면도 최신 CWD로 한 번 재검증하며, signature는 그 사이 write가 없었던 중복 평가만 생략한다. live selection 때문에 dirty screen을 검증할 수 없으면 기존 screen scope를 fail closed로 폐기하고 selection change가 유휴 스캔을 다시 예약한다. resize/reflow와 buffer 전환은 전면 폐기하지만 일반 write와 scroll은 살아 있는 marker를 유지한다. 좌표/decoration은 ADR-0015의 surface-local 상태이며 검증은 stat만 수행하고 파일 내용은 prefetch하지 않는다.

줄바꿈 경로의 후보 입력·표시 좌표는 [ADR-0235](../adr/0235-wrapped-path-link-logical-lines.md)를 따른다. Remote `path-link`의 `lines`와 응답 offset은 surface 공통 복원기가 만든 **논리 줄** 기준이다. 물리 줄별 셀 매핑은 클라이언트에만 남기며, 여러 줄 조각은 같은 경로와 수명을 공유한다.

[ADR-0385](../adr/0385-terminal-path-link-foreground-boundaries.md)에 따라 browser·Cloud·Android E2E는 기존 `path-link` 요청에 선택적인 `foregroundRanges: [{lineIndex, startIndex, endIndex}]`를 보낼 수 있다. 각 요소는 요청 `lines` 안에서 0부터 시작하는 UTF-16 반개구간이다. Rust는 최대 64개, 줄·시작 오프셋 순서와 비중첩, 줄 안의 범위와 정상 서로게이트 경계를 확인한다. 필드를 생략하거나 형식·범위가 유효하지 않으면 같은 요청의 텍스트를 기존 규칙으로 평가한다. 이 필드는 후보 발견만 보조하며 호스트가 CWD·홈·파서·stat을 소유한다. Android body proof를 비롯한 권한 검사와 응답 형태는 기존 계약을 따른다. 페이지는 안정 프레임에서 원문과 색 경계를 확인하며, 영향을 받은 모든 조각과 클릭 캡처·액션 칩을 함께 폐기한다.

`render`는 Rust route가 transport에 맞춰 고정한 `maxBytes`를 frontend async bridge에 전달한다. browser는 기존 8 MiB, Android E2E는 2 MiB source read 상한을 사용한다. Android E2E route는 추가로 `maxResponseBytes=3 MiB`를 내부 bridge params에만 주입한다. frontend는 JSON escape와 UTF-8 직렬화 바이트 수를 큰 JSON 문자열로 만들지 않고 먼저 계산해 초과 결과를 작은 viewer-limit 오류로 치환하므로, Tauri `automation_response` IPC가 2 MiB NUL text를 약 12 MiB 문자열로 팽창시키지 않는다. Android E2E dispatcher는 FileViewer inner JSON에 같은 3 MiB 상한을 다시 적용하고 일반 inner HTTP는 기존 1 MiB를 유지한다. 초과 응답은 작은 inner `413`으로 치환해 4 MiB AEAD 응답 plaintext와 6 MiB public RPC envelope 안에 머문다. 요청 plaintext 상한은 이와 별도로 Remote 첨부 cap 기준(16 MiB 첨부의 base64 JSON, 약 21.4 MiB, [ADR-0353](../adr/0353-remote-attachment-16mib-default.md))이며 envelope body 상한은 host의 `attachmentMaxMib`에서 매 요청 계산한다([ADR-0227](../adr/0227-remote-document-attachments.md)). `readFileForViewer`는 image·PDF에도 상한을 적용한 bounded read를 수행한다. archive는 확장자 분류 뒤 parser보다 먼저 compressed source를 같은 `maxBytes`로 bounded read하고 tar.gz inflate도 같은 상한으로 제한한다. bounded ZIP은 최종 EOCD가 선언한 중앙 디렉터리를 CDFH 고정·가변 길이로 먼저 순회해 entry가 5,000개를 넘으면 entry allocation 전에 거부한다. 이후에도 전체 source를 복구형 ZIP parser에 넘기지 않고 그 exact 중앙 디렉터리만 직접 읽으며, raw 파일명은 UTF-8 flag 또는 CP437 표를 직접 적용해 선형 시간으로 디코딩한다. 따라서 더 앞의 미검증 EOCD로 backtrack할 입력이 없고, 파일명·extra·payload에 들어 있는 EOCD signature도 변조하지 않는다. Android native save는 decoded 2 MiB에 대응하는 padded base64 문자 수를 decode 전에 검사하고 디코딩 뒤 byte 상한도 다시 확인한다. 일반 text 응답은 `{path,kind:"text",content,truncated}`, HTML/Markdown preview 응답은 원문 중복을 제거한 `{path,kind:"text",truncated,previewKind,previewDocument}`, 그 밖에는 `{path,kind:"image",dataUrl}`, `{path,kind:"pdf",dataUrl}`, `{path,kind:"archive",format,entries,totalEntries,totalBytes,truncated}`, `{path,kind:"binary",size}`다. HTML/Markdown `previewDocument`는 데스크톱 FileViewer와 같은 sanitizer/CSP builder의 결과이며 오버레이는 sandbox iframe `srcdoc`으로만 표시하고 `truncated=true`이면 잘림 경고를 함께 표시한다. 일반 text는 `textContent`, image는 `data:image/*`만 사용한다. Remote에서는 settings의 `extensionViewers` shell 매핑을 실행하지 않고 항상 이 built-in web renderer를 사용한다.

`list`는 호스트 디렉터리 하나를 오버레이의 explorer 모드로 내려준다([ADR-0198](../adr/0198-remote-file-explorer-overlay.md)). body는 `{ "path": "/abs/dir" }` 또는 `{ "source": "terminalCwd", "terminalId": "..." }`이며 후자는 헤더 폴더 버튼의 진입점이다 — `terminalId`는 선택 사항이고(256자 상한), 없거나 해당 터미널이 cwd를 보고하지 않았으면 bridge가 홈 디렉터리로 fallback한다. Rust route는 형식 검증만 하고 `maxEntries`(1,000)를 고정 주입해 `fileViewer.list` bridge에 위임한다. bridge는 `list_directory(path, maxEntries+1)`를 호출하므로 Rust의 `read_dir` 열거와 entry metadata 조회 자체가 1,001개에서 멈춘다. 그 bounded sample만 디렉터리 우선 + 이름순으로 정렬한 뒤 데스크톱 explorer와 같은 순수 함수(`joinPath`/`parentPath`)로 엔트리 절대경로와 부모 경로를 완성해 `{path,parent,entries:[{name,path,isDirectory,isSymlink,size}],truncated}`를 반환한다 — Remote 클라이언트는 경로 문법을 소유하지 않는다. look-ahead 한 건이 있으면 1,000개로 잘라 `truncated:true`로 알린다. 따라서 매우 큰 디렉터리의 Remote 목록은 전체 디렉터리의 전역 정렬 prefix가 아니라 bounded sample의 정렬 결과이며, 전체 스캔보다 자원 상한을 우선한다. 오버레이의 디렉터리 모드는 zoom/download를 숨기고 엔트리 이름을 항상 `textContent`로만 그리며, 디렉터리 탭은 list 재요청, 파일 탭은 기존 render 경로다. 헤더 경로의 선택 영역은 남는 헤더 폭이 아니라 경로 텍스트의 고유 폭까지만 차지하며, 검증된 현재 경로는 옆의 copy 버튼으로 클립보드에 복사한다. explorer를 경유해 연 파일에만 back 버튼이 보이고 back은 마지막 디렉터리를 다시 list 요청한다(목록 캐시 없음). 탐색 상태는 표시 상태라 어디에도 저장하지 않으며, 늦게 도착한 응답은 render와 같은 revision + lease/capability 스냅샷 규칙으로 버린다. 헤더 폴더 버튼은 lease+capability 보유 시에만 노출된다(비활성 대신 숨김).

**Remote 는 데스크톱의 typed preview 렌더러를 확장하지 않는다([ADR-0109](../adr/0109-file-viewer-typed-preview-renderers.md)).** `previewDocument`를 만들 수 있는 것은 document 계열(`html`/`markdown`)뿐이며, bridge 는 그 판정에 데스크톱 분류기(`filePreviewKind`)가 아니라 document 전용 분류기(`documentPreviewKind`)를 쓴다. JSON/CSV/diff/log/source 같은 structured 종류는 Remote 에서 지금까지와 동일하게 원문 text 로 내려가고 오버레이가 `textContent` 로 표시한다 — structured 렌더러는 React 컴포넌트라 프레임워크 없는 임베드 자산인 `remote-app.js` 로 옮길 수 없고, 두 벌을 동기화하는 비용이 이득을 넘는다. 데스크톱과 Remote 의 표시 능력 격차는 의도된 것이며 Remote 클라이언트 통합 시 재검토한다. 공유 커맨드가 만들어 Remote 에도 도달하는 `pdf`/`archive` 는 오버레이에서 렌더하지 않고 파일 종류와 개수를 알리는 플레이스홀더로 표시한다(알 수 없는 응답으로 실패하지 않도록).

오버레이는 반드시 사용자의 button/일반 Enter action 또는 검증된 path link 클릭에서 열린다. IME 조합 중 Enter와 legacy `keyCode=229`는 제출하지 않고, host path 입력은 모바일 키보드가 대소문자를 바꾸지 않도록 자동 대문자화를 끈다. 열기 요청은 revision으로 무효화하며 닫힌 뒤 또는 lease/capability가 바뀐 뒤 도착한 응답은 그리지 않는다. 닫기는 `Escape`(capture 단계에서 소비 — 그러지 않으면 ESC가 PTY로 흘러간다)·닫기 버튼·backdrop 클릭이고 파일 본문 클릭은 닫지 않는다. 오버레이는 자기 줌을 가진다: 이미지는 실제 width, 텍스트는 font-size로 확대하며(transform은 스크롤 컨테이너가 확대분에 닿지 못해 쓰지 않는다) 두 손가락 pinch·툴바 버튼·Ctrl+Wheel로 조작하고 파일마다 100%로 초기화되며 저장하지 않는다. 비동기 MCP/desktop viewer 변경은 Remote 입력을 자동 갱신하거나 오버레이를 자동으로 열지 않는다. 폴더 버튼의 unread dot으로만 알리고 사용자가 그 버튼을 눌러 연다([ADR-0291](../adr/0291-remote-host-viewer-unread-signal.md)).

다운로드는 표시 payload를 재사용하지 않고 `POST /remote/v1/file-viewer/download`로 원본 바이트를 받는다([ADR-0185](../adr/0185-remote-file-viewer-download.md)). `render`는 HTML/Markdown을 원문 대신 sanitize된 preview document로 내려주고 `binary`/`archive`에는 바이트가 없으므로, 오버레이가 들고 있는 것으로 저장하면 사용자가 요청한 파일이 아니게 된다. 데스크톱 커맨드는 `read_file_for_download`이며 응답은 `{path,name,mediaType,base64,size}`다 — `name`은 **파일 이름만**이고 호스트 경로는 요청에만 존재한다. route는 render와 같은 lease+capability 게이트를 쓰며 browser는 8 MiB, Android E2E는 2 MiB 상한을 적용한다. 상한을 넘으면 잘린 본문이 아니라 에러를 반환한다(잘린 다운로드는 손상 파일이다). 브라우저는 `Blob`+`<a download>`로 저장하며 object URL은 지연 해제한다(클릭 직후 동기 해제는 방금 시작된 저장을 취소할 수 있다). 안드로이드 래퍼는 WebView에 `DownloadListener`가 없어 같은 코드가 조용히 실패하므로 `LaymuxNative.saveRemoteFile(name, mediaType, base64)`로 네이티브가 `MediaStore.Downloads`에 쓴다 — 런타임 권한이 필요 없고 `IS_PENDING`으로 바이트를 다 쓴 뒤에만 공개되며, `MediaStore.Downloads`가 없는 Android 9 이하에서는 저장 대신 안내 메시지를 표시한다. 브리지 메서드가 없는 구버전 APK도 같은 방식으로 안내한다. 저장 이름은 호스트가 정한 값이므로 네이티브가 `RemoteDownloadPolicy`로 다시 만든다: 경로 구분자·제어문자·예약문자 치환, 디렉터리를 가리키는 이름은 대체 이름, 길이는 확장자를 보존하며 96자로 절단, 바이트 수는 저장 전 같은 상한으로 재확인.

파일 모드의 Download 옆 Open은 같은 원본 바이트 endpoint·lease·capability·상한을 재사용한다([ADR-0266](../adr/0266-remote-file-open-on-device.md)). Android는 `LaymuxNative.openRemoteFile(name, mediaType, base64)`로 현재 문서 세대와 크기를 검증한 뒤 전용 `cache/remote-open` 하위에 파일별 사본을 만들고 FileProvider URI + 임시 읽기 권한의 ACTION_VIEW로 연결 앱을 연다. 새 열기 시 24시간 지난 캐시를 정리하며 앱 없음·쓰기 실패는 안내한다. 구버전 APK는 업데이트 안내를 표시한다. 브라우저는 클릭 안에서 빈 탭을 예약해 opener를 제거하고 PDF는 Blob으로 이동, 표시 가능한 HTML·텍스트·JSON·XML·이미지는 스크립트·동일 origin 권한 없는 sandbox iframe으로 표시한다. ZIP·일반 바이너리 등 지원 MIME 목록 밖의 파일은 빈 탭을 닫고 Download 사용을 안내한다. CSP frame-src만 blob:을 추가 허용한다. HTML 상대 리소스와 스크립트 실행은 보장하지 않는다. 열기와 다운로드는 전송 상태를 공유하고 전환·인증 변경 후 늦은 응답은 버린다.

Android 저장·열기 호출은 주입된 `LaymuxNative` 객체의 메서드로 실행한다. 메서드만 분리해 호출하면 Java bridge가 수신 객체를 확인하지 못해 `non-injected object` 오류로 거부한다. 다운로드 응답을 기다리는 동안에도 브리지 객체 참조를 보존한다.

### 13.3.2 OAuth Loopback Relay

데스크톱 CLI 의 OAuth "installed app" 플로우(`redirect_uri=http://localhost:{port}`)를 Remote 기기에서 완주시키는 중계다([ADR-0175](../adr/0175-remote-oauth-loopback-relay.md)). Remote 페이지가 열려는 터미널 링크가 loopback `redirect_uri` 를 가진 https auth URL 이고 active lease 를 쥐고 있을 때만 진입하며, 탭 시에는 대상 호스트·포트를 설명하는 확인 모달만 뜨고 사용자가 명시적으로 시작해야 `begin` 이 호출된다.

| Endpoint | Method | 용도 |
|---|---|---|
| `/remote/v1/oauth-relay/begin` | POST | body `{authUrl, leaseId}`. `redirect_uri` 에서 파싱한 loopback 포트(≥1024)·경로를 단일 슬롯 1회용 세션(TTL 10분)으로 등록. `{sessionId, port, expiresInSeconds}` 반환. 새 begin 은 이전 세션 대체 |
| `/remote/v1/oauth-relay/forward` | POST | body `{sessionId, pathAndQuery, leaseId}`. 세션을 요청 전에 소비하고, 등록 경로와 정확히 일치(+`?query`)하는 pathAndQuery 만 등록된 loopback 호스트(`127.0.0.1` 또는 `[::1]`, redirect 주소 패밀리 보존)로 redirect 미추적 GET(3s/10s timeout, 스트리밍 64KB 캡). `{status, contentType, body}` 반환 |

두 라우트 모두 기존 remote guard + active controller lease(body `leaseId` 또는 `X-Laymux-Remote-Lease`) 필수이며 Android E2E exact allowlist 에 이 두 POST 만 추가돼 있다. 범용 localhost 프록시가 되지 않도록 forward 대상 호스트·포트·경로는 오직 begin 시점의 auth URL 이 결정하고, 검증 실패·만료·id 불일치는 모두 `409`/`400` 으로 fail closed 한다. Android 앱은 네이티브 `beginOauthRelay` 가 auth URL 의 `redirect_uri` 를 다시 파싱해 전달받은 포트·경로와 일치하는지 확인하고, `localhost`/`127.0.0.1`은 IPv4 loopback, `[::1]`은 IPv6 loopback 에 1회용 리스너(절대 deadline 10분, 비일치 요청으로 연장 불가)를 연다. redirect 도착 즉시 브라우저에 "앱으로 돌아가라" 정적 페이지를 응답한 뒤 콜백을 보관한다 — OS 브라우저 전면 동안 E2E 세션이 suspend 라 새 RPC 가 거부되므로(ADR-0146) `forward` 는 앱 복귀(onStart) 후 Remote 문서가 backoff 재시도로 수행한다. 일반 브라우저 Remote 는 Start 클릭 시 동기로 연 빈 창을 begin 후 auth URL 로 이동시키고(팝업 차단 회피), 로그인 후 주소창의 `http://localhost:{port}/...` 전체를 붙여넣는 수동 폴백 모달로 같은 `forward` 를 태운다.

### 13.3.3 Localhost 웹서비스 접근

v1.9.0의 내장 localhost 프리뷰는 v1.9.1에서 철회했다([ADR-0318](../adr/0318-revert-remote-localhost-preview.md)). 프리뷰 API·bootstrap·Android bridge와 Cloud의 프리뷰 CSP 예외는 제공하지 않는다. 일반 URL 열기와 OAuth 전용 loopback 중계는 기존 계약을 따른다. PC의 로컬 웹서비스는 사용자가 구성한 Tailscale 등 별도 네트워크 경로로 접근한다.

### 13.4 Terminal Control

데스크톱 내부 v3 live 전달은 도착 알림 뒤 `read_terminal_output_envelope_binary(id,generation,token,envelopeId,grantId,seqStart,seqEnd)`로 기존 frozen envelope를 읽는다([ADR-0347](../adr/0347-terminal-output-binary-delivery-and-checkpoint-worker.md)). 응답은 `u32-le metadata byte 길이 + UTF-8 JSON metadata(data 제외) + raw bytes`인 `ArrayBuffer`이며, stale identity/range·retired session은 빈 바이너리다. 읽기는 receipt·parsed ACK·repair budget·deadline을 바꾸지 않는다. 도착 알림은 그 봉투가 사람 입력 뒤의 첫 출력을 실었을 때 선택 필드 `echo`를 함께 싣는다([ADR-0413](../adr/0413-terminal-input-echo-latency-record.md), §10의 `write_to_terminal(id, data, echoProbe?)` 항). 알림에만 있고 읽기 응답에는 없다. terminal별 읽기 하나와 최신 알림 힌트 하나만 보유하고 읽기 손실은 기존 exact repair를 따른다. rendererless checkpoint provider는 같은 xterm/Unicode 모델을 Worker에서 실행하며 기존 weighted admission이 승인한 quantum의 parse 완료 뒤에만 진행을 보고한다. 이 내부 표현은 아래 Remote API의 JSON/binary pair 계약을 바꾸지 않는다. Tauri가 커스텀 프로토콜 실패 뒤 `postMessage`로 폴백하면 같은 바이트가 숫자 배열로 오며, 수신기가 `ArrayBuffer`로 바꾸어 같은 검증을 거친다. 빈 배열은 빈 응답과 같다([ADR-0415](../adr/0415-ipc-fallback-binary-output-and-failure-record.md)).

Remote 터미널 host(`#terminal`)는 `-webkit-tap-highlight-color: #00000000`를 지정해 탭할 때 브라우저 기본 강조색이 출력 영역 전체를 덮지 않게 한다. 이 속성은 내부 xterm 요소에 상속되며, 기존 터치 스크롤·길게 눌러 선택·선택 핸들 동작은 유지한다.

새 기기의 기본 구성은 [ADR-0265](../adr/0265-pc-remote-first-use-defaults.md)를 따른다. 설정 진입은 PC 상단 톱니바퀴 또는 `Ctrl+,`, Remote drawer → Settings이며 Remote의 표시·입력 선호는 PC `settings.json`이 아니라 기기별 `localStorage`가 소유한다. 호스트 `settings.remote`는 연결·보안과 폰트·위젯 공개 정책을 소유한다.

Remote Settings → App의 언어는 `localStorage["laymux.remote.language"]`에 JSON 문자열 `"system" | "ko" | "en"`으로 저장한다([ADR-0380](../adr/0380-remote-device-language-and-message-boundaries.md)). 기본·손상 값은 `system`이며 브라우저 `ko*`만 한국어, 나머지는 영어로 해석한다. 선택은 PC·API·lease 없이 `document.documentElement.lang`과 열린 DOM에 즉시 적용하고 초안·포커스·도구·연결을 보존한다. 저장 불가 시 문서에서 적용하고 상태를 알린다. origin별 선호이며 PC 설정에 전송하지 않는다. 정적 `data-remote-i18n*`과 `t()`/보간 제품 토큰만 번역하고 일반 문자열은 같은 단어라도 그대로 둔다. DOM setter의 WeakMap 바인딩과 현재 관리 노드 순회로 갱신하며 임의 텍스트 관찰·치환은 하지 않는다.

번역의 `textContent` 바인딩은 문구 전용 leaf 요소에 둔다. 입력 컨트롤을 가진 `label`은 별도 `span`만 번역해 언어 전환 때 자식을 지우지 않으며, `option`도 문구 토큰을 명시적으로 바인딩해 선택값과 번역을 함께 보존한다. DOM `append`·`new Option`의 암묵적 문자열 변환으로 제품 토큰을 소실시키지 않는다.

| 항목 | PC 기본 | 새 Remote 기기 기본·설정 경로 |
|---|---|---|
| 입력 | Direct, 기존 터미널 즉시 입력 | 포인터 종류와 무관하게 Composer · 터미널 입력 모드 토글 |
| 입력바 | PC 기존 키바인딩 | Main `^C · Q · Esc · Clear pane(빗자루)` / `Keyboard · Keys · Send`; Expanded 왼쪽 `Composer · NavPad · Notifications oldest · Tab`, 오른쪽 `^U · ^L · ^T · DPad · PgUp · PgDn · Attachment` · Settings → Input bar |
| 표시 | PC 기존 프로필·터미널 설정 | Main/Keys 버튼 각 100%, Composer 불투명도 idle/focused/active 50/70/100%, 탐색 너비 300px, 최초 checkpoint 요청 8 KiB · Settings → Input bar/Display/Panels |
| 플로팅 | PC 터미널 표면과 별도 | 왼쪽 탐색·알림 패드와 오른쪽 방향 패드 모두 활성, 각 64px·불투명도 0.5, 화면 중간 높이; 일반 플로팅 버튼 없음 · Settings → Floating |
| 위젯·복원 | PC 위젯 배치 빈 상태·status line 꺼짐, 에이전트 세션 복원 켜짐 | 호스트에 배치된 위젯을 미러링하며 호스트 공개 게이트와 기기 로컬 토글이 모두 켜져야 표시 |

`Q`는 기존 raw `/write` 경로를 쓰는 내장 `soft:q`이고, Clear pane은 내장 `soft:clearPane`이다([ADR-0277](../adr/0277-remote-pane-clear-soft-key.md)). Settings → Input bar → Add keys의 Pane actions에는 Clear pane(BrushCleaning)·Stack(Layers)·Close pane(X)이 있다. 아이콘은 PC pane 컨트롤 바와 같다([ADR-0327](../adr/0327-remote-pane-action-keys-mirror-pc-control-bar.md)). 세 키 모두 키 바이트가 아니라 동작이며, 물리 키보드 액션과 같은 navigation queue에서 열린 터미널의 pane을 대상으로 실행한다. Clear pane은 `runRemoteClear("pane")`로 기존 pane clear API를 호출하고, activity·busy 정책과 lease 검사는 기존 PC 실행기가 소유한다. Close pane은 기본행·확장행·플로팅에서 같은 버튼을 두 번 활성화해야 `/remote/v1/panes/{id}/close`로 열린 레이어 하나를 닫는다([ADR-0369](../adr/0369-remote-close-key-two-activations.md)). 첫 활성화는 위험 색상·테두리와 접근성 이름만 바꾸고 포커스·초안을 유지한다. 다른 컨트롤 활성화·blur·Escape·마우스/펜 이탈·창 비활성·문서 숨김·버튼 제거/숨김/비활성·pane/lease 변경은 해제하며 터치 이탈과 같은 대상의 navigation 갱신은 유지한다. PC 확인 설정과 독립적으로 항상 확인하며 저장하지 않는다. navigation 작업 중이거나 pane manager `canClose`가 거짓이면 비활성이다. 두 번째 활성화에서 확인한 pane ID·lease가 queue 실행 때도 같아야 요청하고 실패 후에는 다시 두 번 활성화한다. Stack은 `/remote/v1/panes/{id}/stack`으로 열린 터미널의 프로필·CWD를 이어받는 TerminalView 레이어를 쌓고 새 출력에 연결한다(ADR-0339). 열린 터미널이 활성 workspace의 grid pane일 때만 활성이다. 아이콘이 있는 입력 동작(Keyboard·Send·Composer·Attach file·Menu·Copy pane ID·Viewer·Skip pane·pane action 키)은 Add keys와 행 편집기 칩에서 아이콘 + `--muted` 이름으로 표시하고, 바와 플로팅에는 아이콘만 올린다. 이름은 `aria-label`·`title`로 둔다. PC 모드는 입력 동작이 아니므로 키바 선택지에 없다. 기본 사용자 키는 미배치 `Ctrl+T` 한 개다. 설정을 저장하거나 불러올 때 명령을 보내지 않는다. 개인용 `u-p1-mg`, pane/workspace 제외 ID, 인증정보는 배포 기본값에 포함하지 않는다. 유효하게 저장된 `direct`·`false`·빈 사용자 키 목록·완전한 빈 행 배치·커스텀 순서/좌표와 기존 `/clr` 사용자 키는 새 기본보다 우선한다. 누락되거나 잘못된 값만 정규화하며, 잘못된 행 구조를 기본 배치로 대체할 때는 현재 사용자 키 목록에 없는 액션을 걸러낸다. 완전하고 유효한 배치에는 새 액션을 자동 삽입하지 않는다. Remote runtime과 `describe_remote_settings`가 노출하는 공유 스키마 기본값은 일치한다.

활성 플로팅 `Keys`가 있으면 행의 `Keys`를 숨겨도 확장행을 열 수 있고, 마지막 토글을 숨기면 확장행을 닫고 fit을 갱신한다. 일반 플로팅 버튼의 터치 탭은 `pointerup`에서 기존 click 액션을 호출하고 뒤따르는 native click은 소비해 한 번만 실행한다. 마우스·키보드·보조기기 click 경로는 유지한다.

Remote Settings의 `Floating` 탭은 커서·패널/알림 플릭 패드 2종을 각각 켜고 크기·불투명도를 조절하며, 기존 입력 액션에서 일반 탭 버튼을 여러 개 추가·삭제한다([ADR-0239](../adr/0239-remote-pad-hold-move-opacity.md), [ADR-0265](../adr/0265-pc-remote-first-use-defaults.md)). 배치는 `laymux.remote.keybar.floating = { pads: { dpad, navPad }, buttons: [{ id, actionId, enabled, size, opacity, x, y }] }`에 기기 로컬로 저장한다. 각 패드도 `enabled, size, opacity, x, y`를 가지며 새 기기 기본은 둘 다 활성이다. 방향 패드는 `(x: 0.9108609136460442, y: 0.5274580464716007)`, 탐색·알림 패드는 `(x: 0.10478285610595374, y: 0.5206913907023182)`에 둔다. 두 패드 모두 기본 64px·불투명도 0.5이며 일반 플로팅 버튼 목록은 비어 있다. 크기는 44–128px, 불투명도는 0–100%(저장값 0–1)다. X/Y는 드래그 위치를 저장하는 가용 화면 안의 0–1 좌표이며 설정 입력에서 제외한다. 설정에는 중앙을 길게 눌러 이동한다는 안내를 표시한다. 플로팅 컨트롤은 브라우저 기본 탭 하이라이트를 제거하고 Composer보다 위, 메뉴·뷰어보다 아래에 쌓인다. 사용자 요청에 따라 플로팅 버튼은 원형으로 표시하며 일반 방향 패드는 기본 Lucide Move와 사용 중 ArrowUp/Down/Left/Right를, pane/알림 패드는 공용 아이콘 경계에서 항상 `fill="currentColor"`로 채운 GamepadDirectional과 사용 중 SquareChevronUp/Down/Left/Right를 사용한다. 사용 중 아이콘은 각 방향에 맞춰 기존 플릭 힌트에 배치한다. 키보드는 Keyboard 아이콘을 사용한다. 일반 버튼은 직접 드래그, 패드는 중앙 반경 25% 안에서 450ms 길게 누른 뒤 드래그로 움직인다. 길게 누르기 전에 8px 이상 움직이면 플릭으로 처리한다. 이동·취소는 입력을 보내지 않고 취소는 원래 위치를 복원한다. 일반 플로팅 방향키도 탭만 실행하며 패드의 기존 플릭/반복은 유지한다. 가용 화면의 가로 범위는 고정된 워크스페이스 메뉴 오른쪽의 터미널 영역부터 시작해 메뉴가 왼쪽 컨트롤을 가리지 않으며, visual viewport 변화와 메뉴 고정·해제 시 화면 안으로 재배치한다([ADR-0237](../adr/0237-remote-floating-input-controls.md)). 메뉴·pane 식별자 복사·파일 탐색·스킵은 Hidden 목록과 플로팅 선택지에 제공하며(PC 모드는 헤더 전용, ADR-0327) 기존 원본 버튼의 활성 조건과 실행을 공유한다. API 추가 없이 브라우저 DOM 조작과 스크린샷으로 설정·이동을 검증한다.

SquareChevron 방향 힌트는 공통 Remote CSS에서 사각형을 `currentColor`로 채우고 내부 꺾쇠는 힌트 배경 토큰 `--panel` 색의 선으로 표시한다. 선택된 방향의 사각형은 기존 강조색을 상속한다. Lucide 원본 도형과 일반 Arrow 힌트는 유지한다.

Remote terminal control은 상태 소유권을 세 범주로 나눈다([ADR-0015](../adr/0015-remote-terminal-state-ownership.md)).

| 범주 | 예 | 소유/동기화 규칙 |
|---|---|---|
| PTY 전역 상태 | PTY process, stdin, output byte stream, CWD/title/activity, terminal escape state, 현재 `cols/rows` | 한 terminal session에 하나만 존재한다. 현재 controller owner만 변경할 수 있다. |
| surface 로컬 상태 | DOM pixel size, devicePixelRatio, xterm canvas/WebGL atlas, cell metrics cache, scroll viewport, selection, focus, IME/composition, drawer state | PC WebView와 browser remote가 각자 보유한다. Remote API 계약에 섞지 않는다. |
| controller owner 상태 | active input writer, active resize writer, workspace/pane focus request 권한 | active lease가 있으면 remote가 owner이고, lease가 없으면 PC가 owner다. owner가 아닌 surface는 PTY write/resize를 보내지 않는다. |

Remote 표시·조작 선호의 SoT는 각 기기의 `localStorage["laymux.remote.displaySettings"]`다([ADR-0209](../adr/0209-remote-display-preferences-are-device-local.md), [ADR-0265](../adr/0265-pc-remote-first-use-defaults.md)). terminal/composer/menu 글자 크기(기본 14/16/13, 6~72), Composer Idle/Focused/Active 불투명도(50/70/100, 20~100, 5 단위, `Idle ≤ Focused ≤ Active`), checkpoint 최초 예산(8 KiB, 1~1024), wheel/fast wheel/한 손가락/두 손가락 민감도(1/5/1/5, 0.1~20)를 한 JSON 객체로 저장한다. terminal 값은 Remote xterm cell에만 적용하고 desktop profile 크기는 바꾸지 않으며, composer 값은 Composer editor와 history/autocomplete 목록에 함께 적용한다. menu 값은 drawer의 기준 글자 크기로 `--fs-xs/--fs-sm/--fs-md` 토큰과 em 기반 텍스트·배지를 비례 스케일한다. 저장은 controller lease나 연결을 요구하지 않고 현재 문서의 CSS 변수, xterm option, 터치 지역 상태에 즉시 적용한다. `snapshotMaxKib`는 다음 최초·사용자 지시 attach부터 `historyKib`로 전송된다.

Main·Keys 행의 버튼 크기는 `mainButtonScale`·`keysButtonScale`(기본 100%, 80~160%, 10 단위)로 같은 기기 로컬 표시 설정에 저장한다. `Settings → Input bar`의 −/+/기본값 복원은 연결 전에도 동작하며 글자·아이콘·높이·최소 너비·버튼 안쪽 여백을 즉시 조절한다. 버튼은 배치된 행의 배율을 상속하고 좌·중·우 배치와 행 내부 가로 스크롤을 유지한다. 저장 실패 시 현재 화면에는 적용하고 같은 탭에 오류를 표시한다. 기존 fit/resize 경로가 변경된 터미널 영역을 반영한다. 높이만 줄면 normal buffer는 ADR-0038에 따라 rows를 유지하고 crop하며, 폭 변경·높이 증가·alternate buffer는 기존처럼 fit한다. 새 100%의 실제 크기는 직전 110%와 같다. 저장된 배율 숫자는 마이그레이션하지 않으므로 기존 110% 저장값은 새 기준의 110%로 렌더되어 직전보다 실제 크기가 10% 커진다. 허용 범위(80~160%)와 10 단위는 유지한다. PC 설정·Remote API 계약은 바꾸지 않는다([ADR-0209](../adr/0209-remote-display-preferences-are-device-local.md), [ADR-0265](../adr/0265-pc-remote-first-use-defaults.md)).

불투명도 입력은 `Idle ≤ Focused ≤ Active` 순서와 연동 조정을 설명한다. 정규화로 다른 입력도 바뀌면 해당 입력 근처의 status에 조정된 상태와 값을 표시하고, 저장 실패는 성공 안내와 구분한다.

보이는 Remote Composer의 불투명도 상태는 raw 상태를 한 함수에서 다음 우선순위로 계산한다. 입력이 disabled면 `idle`, 초안·history/autocomplete 목록·IME 조합·전송 중 하나라도 활성화되면 `active`, 빈 Composer editor가 DOM focus를 가지면 `focused`, 나머지는 `idle`이다. `.terminal-composer[data-opacity-state]`가 이 결과를 반영하고 surface 전체에 해당 CSS 변수 값을 적용한다. Composer는 terminal shell의 별도 행을 차지하지 않고 terminal host 하단 위에 겹치는 overlay다. terminal cell surface는 Composer 뒤까지 전체 높이로 렌더되므로 낮은 opacity에서 실제 출력이 비치며, Composer 표시·숨김과 높이 조절은 terminal geometry를 바꾸지 않는다([ADR-0203](../adr/0203-remote-composer-overlays-terminal-output.md)). Direct mode와 접힌 Composer는 계속 `hidden`이다. Active 기본값은 100%라 입력과 추천 목록을 완전히 불투명하게 유지한다.

`/remote/v1/display-settings` 계약은 제거됐고 Android E2E native HTTP allowlist에도 포함하지 않는다. host는 terminal 목록의 `appearance`로 font family/assets, cursor, theme만 제공한다. 폰트 바이너리 전송과 위젯 데이터 공개는 기기 표현이 아니라 host 데이터 공개 정책이므로 각각 `settings.remote.serveTerminalFont`와 `settings.remote.widgets`가 계속 소유한다.

PC updater도 Remote enabled + transport/auth gate 뒤에 좁은 계약으로 노출한다([ADR-0174](../adr/0174-github-signed-desktop-self-update.md)). 세 endpoint는 모두 process-global `UpdateStatus`를 반환하며 응답을 캐시하지 않는다. status/check는 observer가 업데이트 유무를 알 수 있도록 lease를 요구하지 않지만, install은 PC 바이너리 교체와 재시작을 유발하므로 active controller lease가 필요하다. 권한은 install 요청 수락 때 owner mutation permit으로 선형화하고, 수락된 signed install은 이후 lease 만료와 독립적으로 진행한다.

| Endpoint | Method | 권한·동작 |
|---|---|---|
| `/remote/v1/update` | GET | 기존 Remote 인증 gate, lease 불필요. 채널·현재/가용 버전·notes/date·operation/progress/check/error snapshot. 채널은 표시 전용이며 Remote 는 바꾸지 못한다(ADR-0190) |
| `/remote/v1/update/check` | POST | 같은 인증 gate, lease 불필요. PC 가 따라가는 채널의 매니페스트 즉시 확인 |
| `/remote/v1/update/install` | POST | 같은 인증 gate + active controller `leaseId`. 다운로드·검증·설치·재시작을 예약하고 즉시 응답. 후보를 찾은 채널이 현재 채널과 다르면 409 |

Android E2E inner exact allowlist에도 위 GET/POST 세 조합만 추가한다. 이는 Android 앱을 업데이트하는 API가 아니라 연결된 PC updater를 같은 PC 소유 Remote 문서에서 조작하는 API다. debug build는 세 endpoint에서 상태 조회만 가능하고 check/install은 `501`로 거절한다.

Remote 업데이트 모달의 기본 제목은 `Connected PC update`로 표시한다. Android의 synthetic origin이나 브라우저·relay 주소를 PC 이름으로 표시하지 않는다.

브라우저 remote의 모바일 터치 스크롤/선택은 surface-local 처리다. Remote HTML은 Pointer Events 기반 gesture layer를 두고 일반 한 손 드래그를 텍스트 선택에 쓰지 않는다. normal buffer이며 mouse tracking mode가 꺼진 shell/log 화면에서는 한 손 세로 스와이프가 xterm scrollback을 움직이고, alternate buffer 또는 mouse tracking mode에서는 한 손 스와이프를 TUI 앱 내부 스크롤 입력으로 전달한다. scrollback을 위로 올리면 데스크톱 TerminalView와 같은 하단 이동 버튼을 띄우고, 누르면 해당 remote xterm viewport만 live tail로 이동한 뒤 버튼을 숨긴다. 움직임 없이 long-press가 성립하면 xterm의 단어 선택 서비스를 직접 호출해 누른 셀의 단어 전체를 seed로 선택 모드에 들어가며, 공백 셀은 같은 행의 연속 공백을 선택한다. 이 경로는 `mousedown`을 만들지 않으므로 xterm helper textarea에 대한 focus 요청도 만들지 않는다. 이후 드래그 또는 표시된 선택 핸들 이동은 그 단어를 유지한 채 셀 단위로 선택 범위를 확장한다. 선택 핸들은 선택 경계를 가리키는 위쪽 꼭짓점과 둥근 몸체를 가진 물방울 모양이며 기본 크기는 22px이다. 사용자는 Display 설정에서 14~32px로 조절하고, 값은 다른 Remote 표시 설정과 함께 surface-local `localStorage`에 저장한다. double/triple tap의 단어/줄 선택과 링크 활성화를 위해 합성하는 `mousedown`/`mouseup`은 현재 포커스된 입력 표면(composer 에디터 또는 xterm helper textarea)을 빼앗지 않는다. xterm의 element `mousedown`이 helper textarea로 포커스를 옮기면 이미 열린 소프트 키보드가 내려가고 visualViewport·IME padding·crop 창이 바뀌어 처음 고른 셀 좌표가 무너진다. Android도 Linux로 판정되어 xterm의 primary selection 경로가 `textarea.select()`로 포커스를 옮길 수 있으므로, 합성 구간에서는 helper `textarea.focus`와 `textarea.select`를 함께 막고 합성 전에 포커스돼 있던 노드만 되돌린다. 롱프레스의 selection service 직접 경로도 `refresh()`로 화면만 갱신하고 Linux primary selection 등록은 요청하지 않는다 — 선택 제스처가 IME를 올리지 않는 기존 동작은 유지한다(#482와 같은 입력 표면 불변식). 첫 단일 탭은 `.xterm-screen`의 링크 hit-test로 전달하며 평문/OSC 8 HTTP(S) 링크 셀일 때만 Linkifier의 mouse down/up 활성화 경로를 합성한다. 링크가 아닌 plain 단일 탭은 기존 선택을 해제하고 Direct mode에서는 xterm helper, Composer mode에서는 보이는 Composer editor에 같은 gesture focus를 준다. double tap은 단어 선택, triple tap은 줄 선택으로 처리하며 Composer·Direct 모두 입력 포커스를 바꾸지 않는다. `pointercancel`은 미완료 탭을 실행하지 않는다. 터치·펜의 `contextmenu`와 진행 중 선택 제스처의 네이티브 메뉴 이벤트는 terminal host의 capture 단계에서 차단해 xterm 우클릭 처리의 helper focus/select를 막는다. pointer 종류를 제공하지 않는 coarse-pointer 메뉴 이벤트도 같은 경로로 처리한다. 두 손가락 세로 스와이프는 현재 surface에서 가능한 스크롤 경로로 라우팅한다. mouse tracking mode에서 선택 또는 링크 활성화 합성 이벤트를 만들면 force-selection modifier를 실어 TUI로 입력이 전달되지 않게 한다. 선택된 텍스트는 별도 버튼 없이 선택 interaction이 끝나는 시점에 브라우저 클립보드로 복사한다. 마우스 선택을 terminal 밖까지 끌고 놓는 경우도 xterm의 document-level `mouseup` 선택 확정 뒤 복사를 예약한다. Clipboard API가 없거나 거절되면 `execCommand("copy")`가 발생시킨 네이티브 `copy` 이벤트의 `clipboardData`에 `text/plain`을 설정하고 기본 복사를 취소한다. 이 capture listener는 호출 구간에만 설치하고 성공·실패 모두 제거한다. 임시 textarea 생성·focus·blur·select는 하지 않는다 — 포커스를 잠깐 빌렸다 복원해도 열린 IME가 내려가거나 시스템 Back으로 닫힌 IME가 다시 올라올 수 있기 때문이다. 이 규칙은 롱프레스 시작·드래그·양쪽 핸들 이동·손을 뗀 뒤 자동 복사까지 동일하며, 컴포저의 초안·선택 범위·조합 상태도 보존한다. 브라우저가 복사를 거절하면 기존 오류 표시로 끝내고 입력 포커스로 우회하지 않는다. Chromium의 실제 xterm·네이티브 copy 이벤트로 포커스 무변경을 검증하며, Android/iOS 실제 OS 키보드는 별도 실기 검증 대상이다. 로컬 모바일 iframe은 `clipboard-write` 권한을 명시한다. 이 동작은 Remote API 계약이나 PTY 전역 상태를 바꾸지 않는다.

평문 `#123` GitHub 이슈/PR 링크는 [ADR-0050](../adr/0050-remote-github-reference-links.md)을 따르고, `repo#123`·`owner/repo#123` 해석은 [ADR-0410](../adr/0410-sibling-repo-github-references.md)을 따른다(브라우저가 `repoBase`에서 URL을 만들며 API 응답은 그대로다). `GET /remote/v1/terminals/{id}/github-repo`는 client path를 받지 않고 server-side terminal session의 CWD를 스냅샷해 기존 git `origin` resolver로 `{cwd,repoBase}`를 반환한다. 기존 Remote bearer token/IP/Origin gate는 적용하지만 host 상태를 바꾸지 않는 observer 조회라 controller lease는 요구하지 않는다. terminal lock은 CWD 복사까지만 잡고 filesystem 조회는 blocking worker에서 수행한다. terminal 없음은 `404`, CWD 없음·비-GitHub repo·해석 실패는 `repoBase:null`이며 성공 응답은 `Cache-Control: no-store`다. 브라우저는 active terminal/CWD/request revision 및 응답 CWD가 모두 일치할 때만 base를 적용하고, 전환·실패 시 즉시 null로 복구한다.

Remote 입력 action은 기본행(`main`)과 `Keys` 확장행(`expanded`) 각각의 `left`·`center`·`right` 정렬 구역에 배치하며, 어느 구역에도 없으면 `Hidden` 이다([ADR-0213](../adr/0213-remote-input-action-segment-placement-and-user-keys.md), [ADR-0186](../adr/0186-remote-input-action-three-zone-layout.md), [ADR-0265](../adr/0265-pc-remote-first-use-defaults.md)). 구역은 폭이 남는 기기에서 순서만으로 표현할 수 없는 좌·우 정렬을 표현하기 위한 것이며, 폭이 모자라면 행 내부 가로 스크롤로 자연히 되돌아간다. 새 기기 기본값은 기본행 `left: ^C · Q · Esc · Clear pane` / `right: Keyboard · Keys · Send`, 확장행 `left: Composer 전환 · P↕N↔ · 가장 오래된 알림 · Tab` / `right: ^U · ^L · ^T · ↕↔ · PgUp · PgDn · Attach file`이다. Send는 저장된 배치와 무관하게 Composer mode일 때만 렌더한다. `Keys`는 기본행의 세 구역 또는 `Hidden` 만 가능하고 자기가 여는 확장행에는 둘 수 없는 구조 토글이다. Keys를 숨기면 열린 확장행을 즉시 닫아 `expanded=false`로 저장하되 확장행 구성과 순서는 보존한다. 그 밖의 고정 action(`Keyboard`, `Send`, `Composer`, `Attach file`)과 모든 소프트키는 두 행의 여섯 구역과 `Hidden` 사이를 자유롭게 오간다. 배치 편집은 key bar 안의 팝오버가 아니라 항상 접근 가능한 Remote drawer의 Settings → `Input bar` 탭에 둔다.

`laymux.remote.keybar`의 `zones`(`{main:{left,center,right}, expanded:{left,center,right}}`)가 배치와 구역 내 순서의 SoT다. **배치가 곧 활성화다** — 두 행 중 어딘가에 배치된 action만 렌더하고, 배치되지 않은 것이 `Hidden` 이다. `Hidden` 목록은 저장하지 않고 미배치에서 파생하며, 세트/커스텀 선택(`sets`/`custom`/`usedCustom`)과 전역 `order` projection은 없다(ADR-0040의 사용자 순서는 구역 내 순서가 계승한다). 저장값이 이 shape이 아니면 — ADR-0186의 평탄 배열 포함 — 마이그레이션 없이 기본 배치로 되돌리되 현재 내장 액션과 사용자 키 목록의 `knownIds`에 없는 기본 사용자 키 참조도 걸러낸다. 정상 shape의 명시적 빈 배치·커스텀 순서는 보존하고 미지·중복 ID만 항목 단위로 버린다. 미배치 action을 기본값으로 채워 넣지 않으며 버전 필드도 두지 않는다. 배치·확장 상태와 사용자 등록 키는 `localStorage`에만 저장하는 surface-local UI 상태이며 `settings.json`, Remote API와 PTY 계약은 바꾸지 않는다([ADR-0004](../adr/0004-settings-vs-ui-state-separation.md), [ADR-0028](../adr/0028-remote-soft-key-toolbar.md), [ADR-0213](../adr/0213-remote-input-action-segment-placement-and-user-keys.md), [ADR-0265](../adr/0265-pc-remote-first-use-defaults.md)).

내장 Ctrl 조합은 `^C ^J ^U ^T ^L` 다섯 개이고 라벨 표기는 전부 `^X` 계열로 통일한다(전용 `Ctrl+C` 버튼은 없다 — 같은 `\x03`을 보내는 `^C` 소프트키가 그 자리를 대신한다). 기본 `Q` 소프트키는 단일 바이트 `q`를 보낸다. 그 밖의 조합키는 사용자가 등록한다: `userKeys: [{id,label,seq,submit}]`에 저장하고 `id`는 `/^u-[a-z0-9]{1,24}$/`, `label` 1–8자, `seq` 1–32 code unit, 최대 24개를 정규화가 항목 단위로 강제한다. 등록 경로는 조합 피커(Ctrl / Alt / Ctrl+Alt + 베이스 키, Shift는 Alt를 포함할 때만 유효 — `Ctrl+Shift+X`는 `Ctrl+X`와 같은 바이트다)와 raw 시퀀스 입력(`\e \xNN \r \n \t \0 \\`)이다. 역슬래시 키가 없는 모바일 키보드를 위해 raw 입력은 `\e`·`\r`·`\t`·`\n`·`\x`·`\\`를 현재 선택 범위에 넣는 보조 버튼도 제공한다. 등록된 키는 `keyDef()` 단일 조회를 거친다. raw 폼의 `Send Enter` 체크박스는 기본 off이며 `submit`이 정확히 `true`일 때만 파싱된 seq를 text로 기존 `/input`의 `submit:true`에 보낸다. 누락·다른 타입은 false로 정규화한다. 체크 시 기존 Send와 같이 끝 줄바꿈 제거·본문 정규화·bracketed paste·별도 Enter 쓰기를 백엔드에 맡긴다. 클라이언트는 pending raw 입력을 flush하고 같은 write chain에 제출을 넣어 앞뒤 키의 요청 순서를 보존하며, terminal/lease가 바뀐 queued 입력은 폐기한다. 새 API나 OS 추측 분기를 만들지 않는다([ADR-0234](../adr/0234-remote-user-key-explicit-submit.md)).

저장된 `userKeys` 배열이 없으면 `설정 → 입력 → 키 추가 → 사용자 키`에 `Ctrl+T` 하나가 있다([ADR-0401](../adr/0401-remote-ctrl-t-custom-key.md)). Remote와 MCP가 공유하는 `inputBarUserKeys.default`의 `u-defaultctrlt`는 처음에는 어느 행에도 배치하지 않는다. 사용자가 배치해 누르면 내장 `^T`와 같은 `\x14` 한 바이트만 보낸다(`submit:false`). 내장 키와 별도로 삭제할 수 있으며 저장된 `userKeys` 배열은 빈 배열이어도 유지한다.

Composer에서 `submit:false`인 사용자 등록 키의 seq에 C0·DEL·C1 제어 문자가 없으면 기존 editor의 선택 범위를 대체하고 커서를 삽입 끝으로 옮긴다. input 이벤트로 초안 revision·첨부·자동완성을 갱신하며 포커스를 강제로 바꾸지 않는다. editor가 blur 상태면 DOM Range만 편집하고 다음 삽입 위치를 editor 내부에 기억한다. 명시적으로 focus할 때만 Selection을 복원해 닫힌 소프트 키보드를 다시 열지 않는다. lease·활성 terminal·입력 준비가 없거나 pane 이동·IME 조합 중이면 삽입하지 않고 raw 전송으로도 우회하지 않는다. `Send Enter`가 켜진 키는 현재 초안을 보존한 채 기존 structured input을 즉시 제출한다. 별도 설정 없이 현재 입력 모드와 기존 submit 의도로 구분한다([ADR-0338](../adr/0338-remote-text-keys-edit-composer-draft.md)).

확장행의 방향키·Tab·Esc·PgUp/PgDn·Ctrl 조합·F 키와 내장 Q, 그리고 `submit:false`인 사용자 등록 키 중 Direct 모드이거나 제어 문자를 포함한 키는 `enqueueInput` → `/remote/v1/terminals/{id}/write` 로 escape 시퀀스를 보낸다(새 endpoint 없음). 방향키·Home·End는 `terminal.modes.applicationCursorKeysMode`를 반영해 SS3(`\x1bO`)/CSI(`\x1b[`)를 고른다. 키 버튼과 `Keys`·`Keyboard`, header pane 복사 버튼은 pointer activation의 기본 포커스 이동을 `mousedown`·`pointerdown` 양쪽에서 막아 현재 포커스된 입력 표면(composer 에디터 또는 xterm helper textarea)과 열린 모바일 소프트 키보드를 유지하되 실제 전송은 `click`으로 처리한다. WebKit/iOS는 `pointerdown` preventDefault만으로 포커스 이동을 막지 못하므로 `mousedown`도 함께 막는다(공유 `preventFocusSteal`/`keepInputSurfaceFocus`, [#482](https://github.com/kochul2000/laymux/issues/482)). Navigation 세트의 `↕↔` 방향 패드는 누르는 동안 상·우·하·좌 힌트를 표시하고 18px 이상 flick한 우세 방향을 기존 입력 경로로 보낸다. 임계거리 미만 탭과 취소 pointer는 입력을 보내지 않는다. 커서 키(`cursor` 속성: 방향키·Home·End)와 `↕↔` 방향 패드는 누르고 있으면 400ms 뒤 60ms 간격으로 자동 반복한다 — 패드는 손가락이 머무는 방향을 반복하고 방향이 바뀌면 지연을 다시 잰다. 반복은 1회 입력 경로를 대체하지 않고 그 위에 얹으므로 총 전송은 반복 n회 + 릴리스의 기존 1회이며, 릴리스·`pointercancel` 이 스트림을 멈춘다. 반복하는 키는 flick 패드와 같이 `touch-action: none`(`.key-repeat-btn`)으로 제스처를 소유한다 — 가로 스크롤되는 키 행이 몇 px 드리프트를 팬으로 가져가면 `pointercancel` 로 반복이 끊긴다. flick 패드(`↕↔`·`P↕N↔`)는 cancelable `touchmove`도 preventDefault한다. 키 행이 scroll container라 `touch-action: none`이 이어지지 않아, 빠른 flick이 남긴 보이지 않는 브라우저 fling이 다음 소프트 키 탭을 click 없이 소비하기 때문이다(#1204, terminal viewport의 같은 불변식과 동일). 나머지 소프트 키·사용자 등록 키와 `P↕N↔` navigation 패드는 1회 입력을 유지한다([ADR-0228](../adr/0228-remote-cursor-key-hold-repeat.md)).

Remote drawer Settings는 헤더 아래 tablist로 `Input bar` · `Floating` · `Composer` · `Display` · `Panels` · `App`(업데이트·설치) 여섯 페이지로 나뉜다([ADR-0214](../adr/0214-remote-settings-paginates-into-tabs.md)) — 한 화면에 전부 쌓으면 짧은 화면에서 뒤쪽 섹션이 스크롤에 묻힌다. 선택한 탭만 layout에 남기고(`hidden`) 나머지는 렌더 트리에 두되 감춘다. tablist는 roving tabindex(선택된 탭만 `tabindex=0`, ←/→ 순환과 Home/End 이동)를 쓰고 스크롤 중에도 보이도록 sticky다. 탭을 바꾸면 drawer 스크롤을 맨 위로 되돌린다. 선택은 다른 Remote 표시 설정과 같은 surface-local 값으로 `localStorage["laymux.remote.settingsPanel"]`에 저장하며, 알 수 없는 값은 첫 탭으로 되돌린다 — 이는 [ADR-0187](../adr/0187-remote-drawer-status-dots-and-hidden-subview.md)이 영속하지 않는다고 정한 *최상위 drawer 하위 화면 선택*이 아니라 [ADR-0209](../adr/0209-remote-display-preferences-are-device-local.md)의 기기 로컬 표시 선호다(최상위 화면은 여전히 매번 workspace 기본 화면에서 시작한다). Settings 진입점의 상태 점이 특정 탭 내용을 가리키면 그 탭에도 같은 점을 찍는다(현재는 PC 업데이트 → `App`). Composer 설정은 더 이상 `#inputLayoutEditor` 안이 아니라 자기 탭의 `#composerSettingsEditor`에 렌더한다.

Remote 설정 화면도 Windows Terminal형 개별 행과 제목 계층을 사용한다. 본문 섹션 제목(`Composer`, `App` 등)은 기본 16px이며, 기기 메뉴 글자 크기가 더 크면 그 값을 따른다. 설정 drawer 안에서만 시스템 UI 폰트·최소 14px 라벨·12px 설명·36px 입력 높이를 적용하며, 터미널 글꼴과 키 바·워크스페이스 밀도는 변경하지 않는다. 설명은 라벨 아래에서 줄바꿈하고 토글은 오른쪽 같은 축에 정렬한다. Input은 입력 바 편집과 기본으로 접힌 Physical keyboard·단축키 도움말을 묶는다. Composer는 글자 크기·불투명도의 Appearance와 recall·에이전트 출력의 Behavior를 함께 제공한다([ADR-0379](../adr/0379-remote-settings-by-input-task.md)). Display는 터미널 글자 크기·워크스페이스 메뉴·히스토리/스크롤·선택/위젯으로 묶는다. 설정 탭은 가용 폭에 맞춰 줄바꿈하여 모든 분류를 가로 스크롤 없이 표시하고, 각 탭은 최소 44px 높이와 기존 키보드 탐색을 유지한다. 기기 로컬 저장·즉시 적용·연결 전 편집·기존 DOM ID는 그대로다.

설정 탭의 최소 열 너비도 글자 크기를 따르며, 큰 글자에서 `Composer`·`Floating` 같은 단어를 중간에서 쪼개기 전에 열 수를 줄인다. 각 탭의 최소 터치 높이는 44px이다.

메뉴 폭에 비해 글자가 큰 경우 숫자 설정의 이름·설명을 먼저 전폭으로 표시하고, 입력값·단위 또는 선택 컨트롤을 다음 줄에 둔다. 버튼 크기 조절 묶음도 같은 다음 줄을 사용해 Composer와 Display의 이름이 한 글자 폭으로 압축되지 않게 한다. 기본 300px 메뉴·13px 글자에서는 이름 옆에 입력을 두는 기존 밀도를 유지한다.

Panels 탭의 `Swipe to open`과 `Swipe to close`는 모바일 Remote의 열기·닫기 제스처를 독립적으로 켠다. 열기 선택은 기존 surface-local `localStorage["laymux.remote.edgeSwipeDrawers"]`에 저장하며 키가 없거나 값이 `"0"`이 아니면 기본 on이다. 닫기 선택은 `localStorage["laymux.remote.swipeCloseDrawers"]`에 저장하며 열기와 동일하게 명시적인 `"0"`만 off이고 기본 on이다. 열기가 켜진 `mobileLayout`에서 terminal viewport 전체(하단 정렬 crop으로 xterm 위에 드러난 빈 배경 포함)의 왼쪽 24px 안에서 시작해 오른쪽으로 56px 이상 이동하고 수평 이동이 수직 이동의 1.25배를 넘으면 기존 workspace drawer를 연다. 오른쪽 24px 안에서 시작한 대칭 제스처는 rightSwipeView의 Files/GitHub/Worktrees/Memo/퀵 터미널을 각 lease/capability 조건 아래 연다. Files는 현재 terminal CWD(terminal이 없으면 host home)에서 연다. 닫기가 켜져 있으면 열린 floating workspace drawer는 패널을 왼쪽으로, 열린 도구는 toolSwipeRightAction=close일 때 헤더·안내 줄 또는 GitHub/Files/Worktrees 목록에서 오른쪽으로 같은 임계값만큼 flick하면 닫힌다. 열린 도구의 왼쪽/설정된 역방향 순환은 아래 ADR-0261 절을 따른다. drawer 안쪽의 workspace/dock 목록·숨긴 workspace 목록·알림 목록·업데이트 노트도 각각 `touch-action: pan-y`를 지정해 브라우저가 가로 드래그를 스크롤로 가져가 pointer를 취소하지 않도록 한다. 반대 방향 또는 수직 우세 이동은 기존 한 손가락 스크롤 경로로 되돌리고, 데스크톱 pointer에서는 이 제스처를 적용하지 않는다. terminal viewport의 모든 touch 제스처는 pointer 핸들러가 소유하므로 viewport는 cancelable `touchmove`를 preventDefault해 브라우저 제스처를 시작하지 않는다. viewport와 xterm scroller가 scroll container라 `touch-action: none`이 이어지지 않고, 빠른 flick이 남긴 보이지 않는 브라우저 fling은 약 1초 안의 다음 탭을 click 없이 소비하기 때문이다(엣지 flick 직후 drawer pane 탭 무반응)([ADR-0209](../adr/0209-remote-display-preferences-are-device-local.md), [ADR-0198](../adr/0198-remote-file-explorer-overlay.md)).

`Input bar` 편집기는 배치와 순서를 하나의 칩 모델로 다룬다. Main 행·Keys 행의 각 구역과 `Hidden` 목록이 모두 드롭 대상이고, 고정 action과 소프트키를 구분 없이 칩으로 보여 준다. long-press Pointer Events drag(HTML native DnD 아님)와 삽입 표시선으로 구역·행·`Hidden` 경계를 넘어 옮기며, `Keys` 칩만은 확장행 구역을 drag target으로 받지 않는다. 칩은 `touch-action: pan-y`라 칩에서 시작한 스와이프도 Settings 패널을 스크롤한다. long-press로 drag가 활성화된 뒤에만 칩의 cancelable `touchmove`를 preventDefault해 브라우저 팬이 drag pointer를 취소하지 못하게 하고, 팬으로 끝난 스와이프가 남긴 click 억제는 다음 `pointerdown`에서 해제한다. **숨겨진 칩을 탭하면 곧바로 Keys 행 끝(`Keys`는 main 행)에 배치되고 선택 상태로 남는다** — 새로 등록한 사용자 키도 같은 자리에 놓인다. 배치된 칩을 탭하면 선택만 토글한다. 선택 시 행·구역 select(`Main · Left` … `Keys · Right`, `Hidden`)와 구역 내 `First`·`←`·`→`·`Last`가 열리고, 사용자 등록 키에는 `Delete`가 함께 붙는다 — drag는 enhancement이고 이 탭 경로가 정본이다. `Hidden` 목록은 미배치 action을 카테고리(Actions / Pane·Alert nav / Navigation / Editing / Ctrl keys / Function / Custom keys)로 묶어 보여 준다. `Reset`은 배치와 확장 상태만 기본값으로 되돌리고 등록된 사용자 키는 지우지 않는다. 두 행은 CSS grid 3열 + `justify-content: space-between`으로 그리며, 구역 컨테이너에는 `min-width: 0`을 주지 않는다(트랙의 자동 최소 크기가 0이 되면 구역이 내용보다 좁아져 이웃과 겹친다). 화면 폭보다 길면 각 행 내부에서만 좌우 스크롤하며 한 줄을 유지하고 scrollbar track은 노출하지 않는다. app/header/main/footer/key-bar 경계는 `min-width: 0`을 유지해 문서 outer overflow를 만들지 않는다.

`Input bar`는 Main·Keys 배치 카드를 먼저 보여 주고, 미배치 키 목록은 기본 접힌 `Add keys`, 사용자 키 등록은 `Create custom key`, 행별 배율은 `Button sizes`에서 펼친다. 선택한 키의 이동 조작만 해당 구역 옆에 표시하며, 새로 추가한 키는 조작부까지 스크롤한다. 펼침 상태와 미완성 등록 입력은 편집 중 재렌더에 유지하지만 별도 영속하지 않는다. 접힌 `Add keys`도 숨김 드롭 대상이고, `Hidden` 이동·한 번 탭해 Keys 행에 추가·드래그·키 시퀀스 계약은 그대로다(ADR-0213 직접 적용).

모바일 remote의 app 높이는 `visualViewport.height`를 CSS 변수 `--remote-viewport-height`로 반영한다. 브라우저가 지원하면 viewport meta의 `interactive-widget=resizes-content`도 함께 사용한다. 같은 관측값은 터치 Composer의 keyboard-visible 판정에도 쓰되, DOM focus를 proxy로 삼지 않는다. `VirtualKeyboard.boundingRect`가 있으면 이를 우선하고, 없으면 폭별 keyboard-closed 최대 높이와 현재 높이의 차이가 80px 및 기준 높이의 15% 이상일 때만 열린 것으로 본다. 폭 변경은 기준 높이를 재설정해 회전을 키보드로 오인하지 않는다([ADR-0207](../adr/0207-remote-composer-recall-observes-soft-keyboard-geometry.md)). footer는 viewport 폭과 무관하게 입력 action 버튼만 시각적으로 표시한다. terminal title/profile/CWD 상태 문구는 기존 상태 계산·갱신에는 유지하되 live region으로 만들지 않고 `sr-only`로 두어, 반복 알림이나 가로 화면 버튼 행의 공간 점유를 만들지 않는다. 이 값들은 모두 surface-local DOM geometry이며 Remote API/PTY 소유권 계약을 바꾸지 않는다.

terminal host의 geometry 변화는 fit 정책([ADR-0038](../adr/0038-remote-height-shrink-surface-crop.md))을 거친다. xterm은 host 내부의 clipping wrapper 속 sizer 요소에 마운트되고, 폭 변경 또는 높이 증가만 fit + PTY resize를 전파한다. 폭이 그대로인 높이 축소(native keyboard 열림, 키바 표시, URL bar)는 normal buffer에서 PTY geometry를 유지한 채 sizer를 마지막 fit 픽셀 높이로 고정해 crop한다 — scrollback reflow형 TUI(Codex CLI 0.128.0+)가 SIGWINCH마다 전체 트랜스크립트를 재출력하는 flood를 막기 위해서다. Composer는 terminal 위의 overlay라 표시·숨김이나 높이 조절이 host 높이를 줄이지 않으며 이 crop 분기를 만들지 않는다([ADR-0203](../adr/0203-remote-composer-overlays-terminal-output.md)). crop 창은 화면 바닥이 아니라 **live tail 행**(커서 행과, 커서 아래 마지막 비어 있지 않은 렌더 행 중 아래쪽)에 정렬한다([ADR-0056](../adr/0056-remote-crop-window-anchors-live-tail.md)). tail 아래의 빈 행은 창 밖으로 밀려나므로 출력이 화면보다 적어도 프롬프트가 composer 바로 위에 붙는다. 이동량이 잘린 높이를 넘어 sizer 상단이 host 상단보다 내려가면 clipping wrapper가 노출되므로, wrapper 배경은 활성 터미널 appearance의 xterm 테마 배경을 따르는 `--terminal-surface-bg`로 칠한다. 커서와 tail 사이가 창 높이보다 길어 tail 정렬로도 커서 행이 창 위에 남는 경우에는 커서 가시성 보정이 우선해 커서·IME UI가 화면 밖에 남지 않게 한다. tail 재계산은 crop이 활성일 때만 렌더·스크롤·커서 이동에 대해 프레임당 한 번으로 합친다. 터치 선택 핸들은 host에 직접 붙어 clipping 밖에 남는다. 시작 핸들은 선택 경계의 왼쪽 아래, 끝 핸들은 오른쪽 아래로 벌어지는 물방울 모양이며 경계에 닿는 윗모서리만 각지다. 첫·끝 열처럼 바깥 공간이 부족하면 경계 꼭짓점은 유지하고 물방울 몸체만 안쪽으로 반전해 터치 영역이 화면 밖으로 잘리지 않게 한다. 핸들을 잡은 위치와 선택 경계의 오프셋을 유지해 첫 이동에서 선택이 튀지 않게 한다. 직접 핸들을 끄는 동안만 손가락 위에 1.8배 확대경을 표시한다. 확대경은 기존 xterm DOM 행과 선택 표시 중 보이는 주변 행만 복제해 글꼴·ANSI 색상·전각 폭을 유지하고, 입력 요소나 별도 터미널 인스턴스를 만들지 않는다. 갱신은 드래그·렌더·스크롤을 animation frame당 한 번으로 합친다. 확대경은 포커스·포인터·접근성 탐색을 받지 않으며 릴리스·취소·pointer capture 상실·창 blur·문서 숨김에서 제거한다. 화면 가장자리에서는 visualViewport 안으로 제한하고 위쪽 공간이 부족하면 손가락 아래에 배치한다. crop 중에도 새 attach·터미널 전환은 보존된 `cols/rows`를 PTY에 재전송한다(fit 생략과 resize 전송은 별개). alternate buffer는 scrollback flood가 없고 전체 화면 앱이 상단 행을 필요로 하므로 항상 fit을 전파하며, crop 중 buffer 전환이 일어나면 즉시 재평가한다. 높이 축소가 입력 표면이 아니라 **chrome 행**(위젯 스트립)의 등장 때문이면 crop이 아니라 fit 기준선 재설정이다([ADR-0129](../adr/0129-remote-chrome-row-rebases-fit-baseline.md)): 표시 상태가 뒤집힐 때 `fittedHostHeight`를 버리고 refit해 새 host geometry를 채택한다. 재설정하지 않으면 attach fit이 기록한 스트립 없는 높이가 기준선으로 남아, 폰트 로드처럼 나중에 도착하는 refit이 전부 crop 분기에서 막힌다.

attach 는 이 fit 정책 위에서 geometry 를 **한 번만** 게시한다([ADR-0133](../adr/0133-remote-attach-publishes-one-pty-geometry.md)). PTY geometry 변경은 앱에 창 크기 이벤트로 전달되고, 프레임을 상대 커서로 다시 그리는 TUI(Claude/Ink)는 이전 폭에서 센 줄 수만 지우므로 폭 변경마다 옛 프레임의 감싸진 나머지가 화면에 남는다. 그래서 `openOutput` 은 첫 fit 전에 늦게 도착하는 두 chrome 원인 — 원격 폰트 상태(`loading` 이 아님)와 위젯 스트립의 첫 응답 — 이 정착할 때까지 `REMOTE_ATTACH_CHROME_SETTLE_MS`(900ms) 상한으로 기다린다. 포기한 폰트·빈 스트립도 정착으로 센다. 대기 동안 `attachGeometryHolds` 가 올라가 surface fit 은 계속하되 `queueResize` 는 게시하지 않고 예약된 resize 도 취소한다. 대기가 끝나면 `fitTerminalForAttach()` 가 제안 격자가 멈출 때까지(최대 3 pass) fit 을 반복한다 — xterm 은 surface 를 열 때와 resize 할 때만 셀을 재므로 첫 fit 은 낡은 셀 크기로 격자를 제안하고, 그 fit 의 `resize()` 가 재측정을 유발해 다음 pass 에서 교정된다. 확정된 `cols/rows` 하나만 `/resize` 로 나가고 그 geometry 에서 checkpoint 를 받는다. 백엔드 `resize_terminal_inner` 는 소유권 게이트 뒤에서 요청 크기가 현재 세션 크기와 같으면 물리 resize 를 생략한다(게이트가 먼저이므로 권한 판정은 불변).

`cols/rows`는 surface 로컬 값이 아니라 SIGWINCH로 process에 반영되는 PTY 전역 상태다. 따라서 remote lease가 active인 동안 browser remote의 xterm geometry가 PTY 크기를 결정하고, PC WebView는 로컬 renderer를 유지하되 backend PTY resize를 보내지 않는다. PC가 `reclaim_remote_control`로 제어권을 회수하거나 remote lease가 끝나면 visible `TerminalView`는 공통 write-drain fit을 실행하면서 그 fit의 일반 `onResize` backend 전송을 억제하고, 최종 `cols/rows`를 명시적 resize 하나로 동기화한다. backend resize가 성공해야 pending dirty를 지우며, 거부되거나 1초 안에 완료되지 않으면 최신 geometry revision을 100ms 뒤 재시도한다. renderer atlas rebuild와 `refresh()`는 이 fit에 합쳐진다. hidden `TerminalView`는 복구를 dirty로 보류하고 다시 visible이 되는 순간 같은 경로로 소비한다.

| Endpoint | Method | 용도 |
|---|---|---|
| `/remote/v1/terminals` | GET | 현재 backend terminal session 목록 |
| `/remote/v1/terminals/{id}/github-repo` | GET | server-side terminal CWD의 GitHub `origin` base 조회 (`{cwd,repoBase}`, observer read, no-store) |
| `/remote/v1/terminals/{id}/write` | POST | active `leaseId`로 raw key/protocol/soft-key bytes 전송 |
| `/remote/v1/terminals/{id}/input` | POST | active `leaseId`로 `{text, submit}` structured input 전송 |
| `/remote/v1/terminals/{id}/resize` | POST | active `leaseId`로 PTY 크기 변경 |
| `/remote/v1/terminals/{id}/output?leaseId=...&token=...` | WS | V1 snapshot header/binary pair + sequenced delta pair |

`/remote/v1/terminals` 응답의 각 terminal 항목은 `appearance`를 포함한다. 이 값은 remote
브라우저가 settings 전체를 직접 읽지 않도록 backend가 profile/profileDefaults/colorSchemes와
host 데이터 공개 설정에서 해석한 표시 전용 계약이다. 포함 범위는 profile의 `fontFamily`, xterm
option으로 바로 적용 가능한 `cursorStyle`, 선택적 `cursorWidth`, `theme`, 그리고 정책상 허용된
선택적 `fontAssets`다. `fontSize`와 스크롤 민감도는 포함하지 않고 Remote client가 기기 로컬 값을
합성한다. Windows Terminal 색상 스킴의
`purple`/`brightPurple`은 xterm.js의 `magenta`/`brightMagenta`로 매핑한다. 색상 스킴을 찾을 수
없으면 로컬 `TerminalView`의 기본 테마와 동일한 CampbellClear 기반 fallback을 사용한다.

`settings.remote.serveTerminalFont`가 켜져 있고 데스크톱이 해당 face 를 실제로 서빙할 수 있으면
appearance 에 선택적 `fontAssets: { family, faces: [{ url, weight, style }] }`가 추가된다
([ADR-0077](../adr/0077-remote-terminal-font-serving.md)). `family`는 `LxRemoteFont-<12 hex>` 별칭이고
`url`은 위 폰트 route, `weight`는 400/700, `style`은 `normal`/`italic`이다. regular 와 같은 파일로
해석되는 bold/italic 은 목록에 넣지 않고 브라우저 합성에 맡긴다. 토글이 꺼져 있거나 face 해석 실패·
폰트 컬렉션(`ttcf`)·페이스당 8 MiB 초과이면 필드를 생략하고 remote 는 이름-only `fontFamily` 스택으로
폴백한다. Remote 클라이언트는 `FontFace` 객체로 등록하고 실제 로드가 확인된 뒤에만 `family` 를
`fontFamily` 스택 맨 앞에 붙인다 — xterm `OptionsService`는 값이 바뀔 때만 셀을 다시 재기 때문에,
로드 완료가 곧 문자열 변경이어야 재계측과 재fit 이 일어난다. 로드 실패는 다음 navigation 갱신이나
attach 에서 재시도하며 face 당 3 회로 제한한다.

`write`/`input`/`resize`는 JSON body의 `leaseId` 또는 `X-Laymux-Remote-Lease` 헤더가 현재 active lease와 일치해야 한다. resize body는 `{leaseId,cols,rows,exact?:boolean}`이며 현재 page는 `exact:false`를 명시한다. `exact:true`도 bearer/IP/Origin 인증과 sticky-expiry를 포함한 active lease 검증을 먼저 통과해야 하며, missing/bogus/stale lease는 기존처럼 409다. 유효한 active lease일 때만 현재 backend가 HTTP 501을 반환하고, 이 fail-closed 분기는 human-control permit 등록·terminal FIFO·physical/logical resize보다 앞선다. `exact:false`의 최종 소유권 검사는 route의 선행 status 확인이 아니라 Local Tauri command와 공유하는 backend human-control operation permit 등록 시점에 수행한다. permit은 등록 시점의 absolute deadline·owner epoch·operation id와 enqueue phase를 가지며, structured input은 protocol-state gate에서 mode를 캡처한 뒤 PTY control worker 큐 진입 직전에 소유권을 재검증한다. 동일 terminal의 작업은 permit 등록 순서대로 enqueue되므로 structured input 준비 중 뒤에 등록된 raw write/resize가 먼저 PTY에 도착하지 않는다. owner 전환은 아직 enqueue되지 않은 등록 요청을 취소·분리하고, 이미 queued/running인 요청은 per-terminal worker cancel과 completion acknowledgement까지 장벽에 남긴다. PTY handle table/protocol gate/owner gate는 queue wait나 물리 write 동안 잡지 않으며, worker는 physical operation 전후에 owner token을 재검증한다. 취소 adapter가 grace 안에 종료를 증명하지 못하면 해당 PTY를 종료·input-fault 격리하고 worker lifecycle completion을 확인할 때까지 Local owner를 공개하지 않는다. 출력 WebSocket도 `leaseId` 쿼리를 요구한다. post-attach 자동 resize가 전역 session finalization fence와 겹쳐 거절되면 bundled Remote page는 사용자 오류를 띄우지 않고 500ms 뒤 같은 geometry를 재시도한다. 그 사이 terminal·lease 또는 최신 resize key가 바뀌면 stale 재시도는 버리며, 다른 resize 오류는 그대로 표시한다.

Structured input body는 `{ "leaseId": "...", "text": "...", "submit": true|false }`다. Rust는 LF/CRLF/CR을 CR로 정규화하고 terminal별 authoritative bracketed-paste state가 켜진 경우 text 부분을 `CSI 200~`/`CSI 201~`로 감싼다. `submit=true`의 최종 CR은 bracketed envelope 뒤에 둔다. 최종 인코딩 payload는 공통 1 MiB 상한을 적용한다. Composer는 Send action 하나만 노출하며 항상 `submit=true`를 사용한다. 전송·줄바꿈 키는 surface별 키바인딩이다: PC WebView는 `composer.pc.send`(기본 Enter)·`composer.pc.newline`(기본 Shift+Enter), Remote는 layout과 무관하게 `composer.remote.send`(기본 Ctrl+Enter)·`composer.remote.newline`(기본 Enter)이며 터치 기기의 Send 버튼도 제출한다([ADR-0269](../adr/0269-remote-physical-keyboard-shortcuts.md)). IME 조합 중에는 어느 surface에서도 전송·줄바꿈 키가 action이 아니다. `Send Enter`를 켠 사용자 키는 같은 `/input`의 `submit:true`를 사용하며, 나머지 Remote soft key(`^C` 포함)는 raw `/write`를 사용하되 Composer의 일반 텍스트 사용자 키는 초안만 편집한다([ADR-0338](../adr/0338-remote-text-keys-edit-composer-draft.md))([ADR-0234](../adr/0234-remote-user-key-explicit-submit.md)). Direct clipboard paste는 `submit=false`로 `/input`을 사용해 browser xterm의 stale bracketed-paste mirror를 권위 상태로 사용하지 않는다([ADR-0034](../adr/0034-single-send-terminal-composer.md)).

Direct WebSocket output은 첫 frame부터 공통 pair 계약을 쓴다. `TerminalOutputFrameHeaderV1 { type:"terminal.output", version:1, phase:"snapshot"|"delta", seqStart, seqEnd, byteLength, state? }` JSON text frame 바로 뒤에 정확히 한 개의 binary frame을 보낸다. snapshot만 `state { version, generation, snapshotStartSeq, snapshotSeq, sourceStartSeq, sourceSeq, snapshotKind, protocolRevision, modes:{bracketedPaste}, geometry:{revision,cols,rows} }`를 포함하고, 빈 snapshot도 길이 0 binary frame을 보낸다. Remote snapshot의 `snapshotKind`는 `screen`이다. desktop WebView의 rendererless xterm은 visible xterm과 같은 sequenced PTY bytes, authoritative PTY geometry, Unicode provider를 사용해 normal/alternate buffer·cursor·mode를 직렬화한다. Remote browser는 output WebSocket을 열기 전에 현재 viewport를 fit하고 같은 lease의 `/resize` 완료를 기다린다. attach 중 surface fit은 잠그며, snapshot은 `state.geometry`로 xterm을 먼저 resize한 뒤 reset/replay하고 나서 일반 viewport fit을 재개한다. Server는 요청 시점의 `{generation,seq,geometry}`를 frontend bridge에 제시하고, 반환 checkpoint가 같은 generation/geometry인지와 그 뒤 raw suffix가 ring에 남아 있는지를 검증한다. 검증과 suffix 캡처, bounded subscriber 등록은 같은 session lock 구간에서 원자적으로 이뤄진다. 경합하면 최대 3회 새 target으로 다시 시도하고, 안정화되지 않으면 연결을 닫아 client가 재attach하게 한다. frontend bridge가 끝난 뒤에는 첫 header/binary를 보내기 전에 active lease를 다시 검사해 attach 대기 중 release·expiry·reclaim된 controller에 화면을 보내지 않는다.

screen checkpoint의 직렬화 길이는 원본 PTY sequence에 없으므로 V1 wire sequence에는 그 길이만큼 offset을 둔다. snapshot header의 `seqEnd - seqStart`와 binary 길이는 계속 같고 후속 delta도 같은 offset을 적용한다. 원본 PTY 경계는 `sourceStartSeq`/`sourceSeq`가 따로 나타낸다. 기기 로컬 `snapshotMaxKib`는 scrollback 보존량을 고르는 최초 요청 소프트 예산이며 현재 viewport·alternate buffer·복원 mode를 담은 최소 checkpoint는 이를 넘을 수 있다. 값을 보내지 못하는 구형 client에는 서버가 4 KiB fallback을 사용하고, 모든 checkpoint에는 1 MiB 절대 상한을 적용한다. slow consumer queue overflow·generation retire·sequence gap이면 socket을 닫는다. Cloud host도 같은 checkpoint/subscription 경로와 wire offset을 쓰고 공통 계약을 relay에 전달한다. 일시적인 checkpoint bridge/race/gap은 retryable `terminal_output_gap`, terminal 소멸은 `terminal_not_found`, malformed/절대 상한 위반은 `terminal_output_unavailable`로 전달한다. Remote page는 재접속이나 workspace 전환 시작에 기존 xterm을 먼저 비우지 않고, 새 snapshot header/binary pair를 완전히 검증한 직후 reset하고 적용한다. 그 사이 이전 pane 화면이 새 pane 이름 아래 멈춰 보이지 않도록, 표시 중인 terminal(`renderedTerminalId`)이 선택된 terminal과 다르거나 host가 step 이동을 아직 해석 중이면 terminal host에 `data-transition="pending"`을 걸어 이전 화면만 약하게 딤한다(문구·카드 없음). 상태는 이 원시 상태들에서만 계산하고, 딤은 150ms 지연 뒤 700ms에 걸쳐 opacity 0.6까지 천천히 내려가 빠른 전환에서는 깜빡이지 않으며 새 화면이 오면 150ms에 걸쳐 복귀한다. 포인터 입력은 막지 않는다. 같은 terminal 재접속은 화면이 이미 맞는 pane이므로 띄우지 않는다(transport 알림이 담당). desktop이 대기 pane을 끝내 열지 못하면 `data-transition="failed"`로 바꿔 딤은 유지하되 busy가 아님을 나타내고(실패 문구는 상태줄이 담당), 다른 pane으로 옮기거나 같은 pane을 다시 요청하면 해제한다. 사용자 주도 최초 연결·pane 전환은 replay 뒤 live tail에 착지하지만, 같은 terminal의 Output WebSocket 재접속과 자동 lease reclaim은 replay 전 surface-local viewport의 live tail 기준 행 오프셋을 복원한다. 새 checkpoint가 보존한 scrollback보다 오프셋이 크면 xterm 경계에서 clamp한다. 확장 metadata가 없는 과거 raw V1 snapshot은 pre-attach resize geometry에서만 legacy 호환으로 재생하고, `snapshotKind:"screen"`은 generation/source/geometry 전체를 필수 검증한다.

scroll-top history expansion([ADR-0182](../adr/0182-remote-scroll-top-history-expansion.md)): output attach는 선택적 history 예산을 함께 보낼 수 있다. Direct/Cloud는 output WebSocket 쿼리 `historyKib`, Android E2E는 암호화 open record의 선택 필드 `historyKib`다. bundled Remote page는 최초 attach부터 기기 로컬 `snapshotMaxKib`를 보낸다. 서버가 쓰는 실제 예산은 `max(4 KiB fallback, clamp(historyKib, 1..=1024))`이며 파싱 불가능하거나 누락된 값은 세 transport 모두 fail-open으로 4 KiB attach가 된다. 1 MiB 절대 상한과 checkpoint 검증 경로는 그대로다. Remote page는 normal buffer이면서 mouse tracking이 아닐 때, 스크롤 제스처(위쪽 wheel·위쪽 드래그·Shift+PageUp)가 viewport를 최상단으로 *도달*시키거나 그 상태로 위쪽 드래그/wheel이 오면 재attach하며(제스처 없이 출력이 밀어낸 최상단 도달과 포인터 누름은 무시, 연결 중단 알림 중에는 요청 안 함), 요청 예산은 지금 들고 있는 화면에서 유도한다 — `clamp(현재 snapshot bytes × 4, 64 KiB, 1024 KiB)`. 재attach는 재접속 경로와 동일하게 live tail 기준 행 오프셋을 복원해 읽던 줄을 유지한다. 각 요청은 요청 id로 자기 attach의 snapshot만 정산하고, 끼어든 attach(재접속·pane 전환·조기 실패·소켓 종료·타임아웃)는 요청을 취소하면서 예산을 요청 직전 값으로 되돌린다. 전달된 snapshot의 binary 길이가 직전보다 크지 않으면 그 terminal에서는 더 이상 요청하지 않는다(행 수는 replay geometry와 이후 fit reflow 때문에 attach 간 비교 불가). 이미 client 상한(1024 KiB)으로 요청한 뒤 다음 요청이 다시 상한을 넘게 계산되고 직전 checkpoint가 그 예산을 실제로 채웠다면, attach 없이 "더 큰 checkpoint를 요구할 수 없다"는 별도 문구로 알리고 같은 상태로 들어간다(예산을 못 채운 checkpoint는 데스크톱이 먼저 바닥난 것이므로 "이전 출력 없음"으로 알린다). 두 한계 문구는 2초 동안만 표시한 뒤 현재 terminal 제목으로 돌아가며, 그 사이 다른 상태가 표시되면 덮어쓰지 않는다. 예산·소진 상태는 attach 대상 terminal에 귀속되어 pane 전환·연결 해제 시 초기화되고, 사용자가 직접 다시 attach하는 경우(같은 pane 재선택 포함)도 기기 예산에서 시작한다. 자동 재접속만 확장 예산을 유지하며, 소켓이 연속으로 열리지 않으면 기기 예산으로 내려가면서 소진 상태도 함께 푼다. `LaymuxNative.supportsOutputHistoryBudget()`이 없는 구버전 Android 커넥터에는 예산 필드를 보내지 않는다. 커넥터는 범위 밖 `historyKib`를 stream 실패가 아니라 "확장 없음"(0)으로 떨어뜨린다. `snapshotKind`가 없는 legacy 무순번 host는 attach 전에 알 수 없어 요청 1회를 쓴 뒤 확장 대상에서 제외된다.

Remote 입력 UI의 명시적 선호는 `laymux.remote.inputMode`에만 저장한다. 저장값이 없으면 포인터 종류와 관계없이 composer가 기본이다([ADR-0265](../adr/0265-pc-remote-first-use-defaults.md)). terminal별 현재 모드와 draft/revision/in-flight token은 페이지 runtime Map에만 있고 reload 시 사라진다. Android의 in-place foreground transport 복구는 문서를 reload하지 않으므로 draft/revision을 보존한다. Background 전에 native 실행에 들어간 단일 HTTP는 exact 재개 응답으로 성공·실패를 확정하고, 실행 전에 취소되거나 queue에서 폐기된 요청만 transient 실패 처리한다. V1 snapshot state와 synthetic 최종 mode 적용이 끝나기 전에는 composer action과 Direct clipboard paste를 fail-closed한다. 입력 포커스는 사용자가 시작한 진입만 변경하며, 그 진입도 pointer 축으로 한 번 더 갈린다([ADR-0196](../adr/0196-remote-coarse-pointer-attach-defers-input-focus.md)). fine pointer에서는 Connect·terminal 선택으로 시작한 attach가 완료 시 입력 surface를 `focus()`한다. coarse pointer에서는 물리 키보드 연결이 확인되지 않으면 attach 완료가 `focus()`하지 않는다. 연결이 확인된 경우 사용자 진입의 attach는 열린 오버레이·모달·navigation과 다른 편집기의 포커스를 보호하면서 현재 Direct/Composer 입력 표면에 포커스를 돌린다([ADR-0275](../adr/0275-remote-physical-keyboard-focus-recovery.md)). 소프트 키보드만 사용하는 기기의 입력 포커스는 `Keyboard` 버튼, 입력 surface 직접 탭, 명시적 모드 전환, Send 직후 복귀, 파일 뷰어 닫기처럼 gesture의 transient user activation 창(같은 task 또는 그 직후 `requestAnimationFrame`) 안에서만 만든다. 최초 claim 뒤 navigation이 active terminal id를 확정하기 전에는 draft 소유자를 정할 수 없으므로 xterm을 만들지 않는다. Composer mode의 terminal touch bridge는 plain 단일 탭을 보이는 Composer editor로 같은 pointerup에서 동기 라우팅하고, 바로 다음 `requestAnimationFrame`에서 xterm helper 또는 그 blur가 남긴 body만 한 번 재조정한다. 링크·선택 gesture의 focus는 훔치지 않으며, xterm helper textarea만 blur해 native keyboard는 열렸지만 입력 대상은 없는 상태를 만들지 않는다. 첨부 업로드 완료의 focus 복원은 pointer와 무관하게 유지한다 — 업로드 중 editor `disabled`가 만든 blur를 되돌리는 것이고 대기도 동일 오리진 POST 하나다. 소프트 키보드는 그 창 안의 focus로만 열리므로, `await` 뒤의 focus는 DOM focus만 남기고 IME는 닫힌 상태를 만들어 DOM focus를 키보드 상태 proxy로 쓰는 `Keyboard` 버튼의 위상을 뒤집는다. Output WebSocket 재접속, snapshot replay 완료, heartbeat 만료 뒤 visible-document 자동 reclaim 같은 복구 경로는 pointer와 무관하게 bytes·geometry·lease만 복원하고 입력 surface를 `focus()`하지 않는다. 따라서 사용자가 시스템 키보드나 브라우저 동작으로 내린 키보드는 transport 복구 때문에 다시 열리지 않는다. PC WebView도 동일한 입력 상태 전이 계약을 사용하되 선호 키는 `laymux.desktop.inputMode`, 최초 기본값은 direct이며 Tauri `write_terminal_input`과 아래 desktop output v3 계약을 사용한다.

PC WebView는 `terminal-output-v3-{id}` listener를 `attach_terminal_output(id)`보다 먼저 등록한다. attach 응답은 raw state/snapshot과 `flowControl:{token:string,windowBytes:number,nextEnvelopeId:number}`를 함께 반환한다. token은 generation-local desktop lease의 불투명 문자열이고, `nextEnvelopeId`는 선등록 listener에 도착한 event 중 attach snapshot 다음에 소비할 첫 envelope를 지정한다. generation당 활성 desktop lease는 하나다. envelope는 `{version:3,generation,leaseToken,envelopeId,grantId,seqStart,seqEnd,data,deltaEnds,geometryRuns}` 형태이며 `data` 최대 64 KiB, `deltaEnds` 최대 8,192개, JSON wire payload 1 MiB 미만을 모두 만족해야 한다. frontend는 envelope 전체를 검증하고 backing과 descriptor를 bounded ingress/physical queue에 넘긴 뒤 `acknowledge_terminal_output_envelope(id,generation,token,envelopeId,grantId,seqEnd)`로 receipt를 보낸다. opener/closing transition을 실은 envelope는 hold/close command가 먼저 수락되어야 receipt로 다음 slot을 연다. receipt는 ownership 인수일 뿐 parsed ACK가 아니다.

parsed frontier는 visible xterm callback과 rendererless checkpoint xterm이 같은 contiguous source prefix를 모두 완료한 교집합이다. `TerminalWriteBatchQueue`가 visible physical byte FIFO, zero-copy `Uint8Array.subarray()` descriptor의 materialization, callback/discard를 계속 소유한다. 두 xterm parser lane은 pane당 하나의 app-global owner를 공유하며 focused visible 4 / visible unfocused 2 / hidden 1의 latest-state weight와 age promotion으로 admission된다. 정상 mounted 생명주기의 desktop physical parser admission은 동시에 최대 하나이며, unmount/profile replacement가 dispose한 old generation에는 상태를 바꿀 수 없는 stale callback이 최대 하나 늦게 끝나는 lifecycle 예외가 있다([ADR-0092](../adr/0092-app-wide-terminal-write-round-robin.md), [ADR-0098](../adr/0098-terminal-parser-weighted-starvation-free-admission.md)). 이 교집합만 기존 `acknowledge_terminal_output(id,generation,token,seq)`를 전진시킨다. 같은 identity/payload 재전송은 idempotent하고 stale generation/token/envelope/grant completion은 현재 slot·grant·frontier를 바꾸지 않는다.

`probe_terminal_output_envelopes({requests})`는 데스크톱 v3 주기적 확인 전용이다([ADR-0399](../adr/0399-batched-idle-output-probes.md)). 요청은 `{terminalId,generation,token,envelopeId,grantId,seqStart}` 1~16개의 배열이고 응답은 같은 순서의 `("idle" | "repair")[]`다. Rust는 등록부 → 해당 세션의 제어 게이트 → 전달 상태를 `try_lock`으로만 확인한다. 세대·리스·grant가 유효하고 전달 중인 봉투가 없으며 다음 번호·순번까지 일치해야 `idle`이다. 나머지는 잠금 경합·손상을 포함해 `repair`다. 서버는 이 확인으로 출력·시도 횟수·기한을 바꾸지 않는다. 응답 개수가 다르거나 호출이 실패하면 각 항목을 개별 확인하고, 응답 원소만 잘못됐으면 해당 항목만 개별 확인한다.

`repair_terminal_output_envelope(terminalId,generation,token,envelopeId,grantId,seqStart)`는 receipt 전 frozen in-flight v3 envelope를 조회한다. 응답은 `{status:"idle"|"eventPending"|"exact"|"stale"|"alreadyReceipted"|"receiptAdvanced"|"mismatch"|"exhausted",envelope?:TerminalOutputEnvelopeV3}`다. `idle`은 유효 session에 아직 다음 in-flight가 없는 정상 상태다. 여기에는 직전 receipt가 끝났지만 parsed ACK가 뒤처져 있고 다음 byte가 worker의 pending queue에서 아직 envelope로 동결되지 않은 구간도 포함하며, 이때 요청 `seqStart`는 전체 admitted tail이 아니라 첫 pending delta의 시작점과 비교한다. `eventPending`은 full identity와 sequence가 일치하지만 in-flight 생성 뒤 최대 1초이자 configured receipt timeout의 절반인 direct-event grace가 아직 남은 상태다. emit 성공 여부와 무관하며 envelope는 `null`이고 repair attempt와 receipt deadline을 바꾸지 않는다. `exact`는 grace가 끝났고 요청 identity와 sequence가 모두 같은 frozen envelope, `alreadyReceipted`는 직전 exact identity, `receiptAdvanced`는 활성 세대·리스에서 직전 정상 receipt의 봉투 번호와 종료 순번이 각각 요청의 번호와 시작 순번을 앞선 경우, `stale`은 retired/다른 generation 또는 token, `mismatch`는 현재 in-flight와 identity/range가 다른 경우, `exhausted`는 generation-local bounded repair 회수 소진이다. command는 event를 emit하거나 envelope ID·receipt slot·parsed frontier를 전진시키지 않는다. 이 명령은 개별 잠금 대기를 GUI 스레드 밖에서 처리한다. frontend는 v3 주기적 확인에서 유휴로 확인되지 않은 경우와 관측된 gap/overlap에서 이 명령을 터미널마다 하나만 진행한다. `exact`만 일반 v3 pipeline에 once-only splice하고 `idle`은 no-op이다. well-formed `eventPending`도 payload를 적용하지 않지만 delayed-tick grace를 해제해 다음 interval callback을 반드시 poll한다. `receiptAdvanced`는 `envelope: null`이고 해당 요청과 정확히 일치하는 직접 이벤트 원본을 보관 중이며 후속 봉투까지 번호와 바이트 순번이 연속으로 전진한 경우에만 무시한다. 이 증거가 없으면 `repair:receipt_advanced_unknown`으로 중단한다. 나머지 상태는 직전 immutable payload가 동일한 `alreadyReceipted` duplicate를 제외하고 typed fail-stop한다. `terminal-output-v2-{id}`, `resume_terminal_output`과 v2 gap repair/auto-reattach는 구 backend와 fixture를 위한 staged fallback이며 production PC v3 경로에 섞지 않는다.

base parsed credit은 512 KiB다. healthy active/re-attach surface가 live stream의 정상 DECSET 2026 opener를 관측한 경우에만 `hold_terminal_output_continuation(id,generation,token,envelopeId,grantId,frameStartSeq)`로 frame 시작부터 최대 1 MiB bounded continuation을 연다. 이때 `envelopeId`는 opener envelope다. bootstrap lease에는 surface가 없어 grant가 없다. terminator·malformed·진행할 때마다 갱신되는 5초 no-progress timeout·1 MiB+1 oversized는 bytes를 버리지 않는 fail-open이며, `close_terminal_output_continuation(id,generation,token,envelopeId,grantId,closeSeq,reason)`으로 closing envelope와 불변 payload를 결합한다. 이 5초 credit observer는 native 화면 transaction의 기존 50 ms fail-open과 별개다. close의 `envelopeId`는 active grant를 실은 closing envelope다. hold와 close는 각각 이 전체 identity를 검증한다. desktop ring과 attach snapshot 상한은 `512 KiB + 1 MiB + 2 * TERMINAL_OUTPUT_MAX_READ_CHUNK_BYTES`이고 snapshot은 `[parsedAck,writeSeq)` 전체다. capacity와 정확히 같아도 ACK 전 byte를 eviction하지 않으며 다음 append를 mutation 전에 막는다([ADR-0095](../adr/0095-terminal-output-bounded-envelope-and-frame-continuation.md)).

receipt/hold/close 호출은 각각 5초 watchdog 뒤 같은 identity/payload로만 retry한다. exact repair invoke만 일반 control과 분리된 선언 상수의 15초 watchdog을 사용한다. WebView/window-scoped registry는 세 종류가 공유하는 delivery FIFO와 terminal-local 6개·WebView-global 6개 orphan hard cap을 소유하고, attach와 parsed ACK의 기존 독립 budget은 유지한다([ADR-0086](../adr/0086-terminal-output-control-epoch-watchdog.md)). parsed ACK의 정상 composite capacity 경쟁은 같은 terminal generation·lease token의 logical sender 하나를 FIFO waiter로 유지하며, 대기 중 도착한 contiguous parsed prefix는 그 sender의 최신 prefix로 coalesce한다. slot을 얻기 전에는 command Promise나 watchdog을 만들지 않고 reset/replay/replacement attach도 하지 않는다. unmount·stale owner는 waiter와 미사용 reservation을 반환한다. 이미 호출된 command의 실제 timeout과 timed-out orphan hard cap만 비정상 fail-stop 경계이며, hard cap 도달은 capacity waiter도 깨워 즉시 다시 판정한다([ADR-0094](../adr/0094-terminal-output-control-capacity-admission.md)). orphan hard cap에는 watchdog이 실제 timeout으로 표시한 미정산 Promise만 세며, 정상 in-flight가 capacity를 점유한 경우에는 새 호출을 fail-stop하지 않고 FIFO에서 기다린다. backend는 receipt와 continuation grant의 server-side expiry를 선언 상수의 40초로, parsed-progress expiry·synchronous emitter call·delivery worker shutdown을 각각 5초로 소유하고 retire/유효 completion/expiry 때 모든 delivery·credit waiter를 깨운다([ADR-0126](../adr/0126-terminal-output-repair-timeout-budget.md)). frontend control watchdog·repair watchdog·server expiry를 분리해 한 번의 5초 WebView stall, 최대 3초 repair poll, 15초 repair invoke, 공유 FIFO의 `hold → close → receipt` 호출별 5초와 2초 scheduling margin을 수용한다. exact repair는 envelope 생성 시 정한 receipt deadline을 갱신하지 않는다. receipt의 delivery 수락 뒤 flow projection이 실패하면 그 최초 오류를 exact identity/payload의 terminal result로 보존하므로 같은 retry가 duplicate success로 바뀌지 않는다. production v3 lease의 parsed ACK range/monotonicity 검증 실패는 legacy prefix ACK로 fallback하지 않는다. v3 delivery worker가 시작되지 않은 실제 v2-only compatibility lease만 prefix ACK를 사용할 수 있다.

`fail_stop_terminal_output_surface(id,generation,token,reason,surfaceDisposed?)`은 frontend lifecycle owner가 판정한 surface 실패를 backend SoT에 게시한다. `reason`은 `surface_unavailable | control_orphan_cap`만 허용한다. 최초 원인이 화면 해제인 경우에만 `surface_unavailable`에 `surfaceDisposed: true`를 붙여 [ADR-0397](../adr/0397-render-incident-history.md)의 로컬 기록에서 제외한다. 표시를 생략한 기존 호출은 일반 실패로 처리하며 `control_orphan_cap`에는 표시가 영향을 주지 않는다. 공개 알림과 상태는 원래 사유를 유지한다. current generation/token이면 typed delivery fail-stop 후 `true`, stale identity면 무변경 `false`, 잘못된 reason이면 오류다. delivery close owner는 이 command와 backend 자체 receipt/grant/progress/identity 실패를 모두 `terminal-output-fail-stopped` event의 camelCase `{terminalId,generation,leaseToken,reason}` payload로 정확히 한 번 알린다. attach 전 bootstrap 실패에는 lease가 없으므로 `leaseToken`은 `null`이다. listener-first frontend는 이 notice만으로 generation을 추측하지 않고 후보로 보관한다. current generation이 이미 fail-stopped여서 `attach_terminal_output`이 lease를 만들 수 없으면 command는 string reject 대신 `{kind:"failStopped",terminalId,generation,reason}`을 정상 응답한다(정상 attach 응답 shape는 유지). 이 typed 결과가 현재 generation의 SoT이며 후보 notice와 generation이 달라도 typed reason으로 수렴한다. identity conflict, orphan cap, receipt/grant/progress expiry 또는 surface unavailable은 typed fail-stop이다. PC WebView는 readiness를 false로 하고 pane 상단의 지속 경고 바에 output-stopped reason과 명시적 재시작 버튼을 표시하며 예약된 retry timer까지 취소하고 reset/replay/repair/replacement attach를 하지 않는다. 출력 실패 세대 안에서의 reset/replay 금지는 유지하되 데몬 PTY에는 ADR-0346의 별도 재연결을 허용한다. pane 복귀 시 자동 시도는 방문당 한 번이고 실패하면 수동 재연결과 빨간색 재시작 버튼을 제공한다. 재시작은 기존 fresh-terminal 경로로 자식을 교체하며 실행 중인 작업과 내용이 보존되지 않음을 바로 표시한다. 이 계약은 desktop Tauri surface에만 적용하며 Remote/Cloud screen checkpoint, 1 MiB snapshot 절대 상한, bounded subscriber overflow/gap/reconnect 계약은 변경하지 않는다.

`reconnect_terminal_session(id,generation,cols,rows) -> u64`는 desktop Local 소유권과 현재 PTY generation을 확인하고 daemon의 동일 session id에 새 출력 generation으로 재연결한다([ADR-0346](../adr/0346-preserve-daemon-session-on-output-reconnect.md), [data-flow §8.23](data-flow.md)). 세션별 claim으로 중복 실행을 거절하며 Local PTY·stale generation·종료/교체 경합은 오류다. 새 프로세스 spawn과 fallback은 허용하지 않고 실패 시 원래 작업의 재시도·종료 소유권을 남긴다. 이전 출력 세대는 retire하고 늦은 event/ACK는 새 세대를 변경하지 않는다. frontend의 20초 watchdog은 요청을 취소하지 않으며 미정산 요청은 하나만 보관해 수동 시도가 공유한다. 재연결 invoke는 frontend create/close 큐를 막지 않는다. backend close는 blocking worker의 테이블 락 밖에서 동일 lifecycle claim을 최대 20초 기다리고 timeout이면 catalog/handle을 보존한다. attach 응답 유실 뒤 종료의 superseded는 `takeOver:false` 재확보와 확인된 epoch의 종료 ACK로만 복구하며 다른 활성 client를 빼앗지 않는다. 재연결 후 PID·대화는 유지하지만 daemon redraw는 전체 scrollback 복원을 보장하지 않는다. dev 검증 API `POST /api/v1/dev/terminal-output/{id}/fail-stop`은 현재 lease를 `surface_unavailable`로 닫고 `/reconnect`는 frontend의 같은 수동 동작을 시작해 `{started:true}`를 반환한다. 두 endpoint는 release에서 403이며 완료는 diagnostics로 관측한다.

ADR-0085가 제안하는 exact geometry cutover의 transaction ACK는 위 desktop credit ACK와 별도 계약이다. Local owner는 PC visible xterm과 rendererless checkpoint가 old `boundarySeq`를 모두 파싱한 교집합, 그리고 두 grid가 new revision을 모두 채택한 교집합을 ACK한다. Remote owner는 active lease의 Remote browser xterm과 rendererless checkpoint가 같은 두 교집합을 만들며, browser parsed ACK는 V1 wire offset이 아니라 원본 `sourceSeq`를 사용한다. Remote lease 중 PC visible xterm은 PC surface geometry를 유지하고 Remote transaction ACK에 참여하거나 Remote geometry를 채택하지 않는다([ADR-0015](../adr/0015-remote-terminal-state-ownership.md), [ADR-0069](../adr/0069-remote-render-checkpoint-attach.md)). participant 집합은 prepare 때 owner epoch와 함께 고정되며 disconnect·lease expiry·response/ACK loss로 축소하지 않는다. stored status를 사용하는 transaction-aware reattach가 동일 역할의 ACK를 완성하거나 terminal teardown이 끝날 때까지 output과 owner publication을 fail-stop한다. current Remote의 viewport fit→one-shot `/resize`→output attach 순서는 browser가 old prefix를 보지 못하므로 exact path가 아니다. exact Remote attach는 proposed viewport geometry만 계산한 뒤 current PTY geometry checkpoint+suffix에 먼저 attach하고, browser가 source prefix를 ACK해 participant가 된 뒤 prepare/apply/adoption을 수행한다.

Local `get_terminal_geometry_capabilities()`는 `{exactGeometryCutover:false,interruptibleRead:true,followUpIssue:643}`을 반환하고, `resize_terminal(id,cols,rows,exact?)`는 `exact:true`를 terminal config/geometry 변경이나 PTY enqueue 전에 오류로 거절한다. Remote `/remote/v1/terminals`의 각 terminal도 같은 `geometryCapabilities`를 포함하며 `/remote/v1/terminals/{id}/resize`의 `exact:true`는 HTTP 501이다. `exact` 생략은 기존 guarded one-shot과 호환되고 bundled page는 `exact:false`를 명시한다. 현재 Remote V1 output WebSocket에는 prepare/apply/status token, browser source-prefix ACK, adoption ACK가 없고 Automation/MCP/HTTP caller도 parser surface가 아니므로 스스로 ACK할 수 없다. `pty_geometry` pure core에는 ADR-0085의 Local/Remote participant, source boundary, phase, result, latest-token idempotence가 구현돼 있으나 production adapter는 `Unsupported`다. #636의 pinned `portable-pty` fork는 `Data | Wake(generation) | EOF | Failure` reader liveness를 Windows ConPTY와 Linux PTY에 제공한다. wake는 provenance·byte sequence·geometry revision을 만들지 않으며 terminal generation이 다른 control은 fail-closed한다. #643이 Windows OpenConsole/Linux kernel provenance를 실제로 증명하기 전에는 core를 public prepare/apply/status나 output release에 연결하지 않고 one-shot fallback으로 exact를 위장하지 않는다([ADR-0089](../adr/0089-interruptible-pty-reader-is-not-provenance.md)).

Remote composer도 데스크톱과 동일하게 두 가지 과거 입력 recall 경로를 노출한다(issues #504/#505, [data-flow §8.8](./data-flow.md)). (1) 빈·포커스 초안에서 **Tab** 은 최신순·중복 제거·blank skip·최대 N개(기본 8)로 만든 listbox 를 에디터 위에 띄우고, (2) 비어 있지 않은 초안 타이핑 중에는 prefix(대소문자 무시)·최신순·중복 제거·`value` 완전 일치 제외이되 `send:true` 별표는 유지·cap 자동완성 dropdown 을 같은 자리에 띄운다. 두 목록은 초안 길이(0 vs >0)로 상호 배타이며, keydown 에서 자동완성 블록을 Tab-open 블록보다 앞에 둬 비어 있지 않은 초안의 Tab 이 팝업을 열지 않고 추천을 채우게 한다. 자동완성은 초기 강조가 없어(activeIndex=−1) Composer 키(`composer.remote.send`·`composer.remote.newline`, [ADR-0269](../adr/0269-remote-physical-keyboard-shortcuts.md))가 그대로 동작하고, ↑/↓ 로 강조가 생겨야 Enter 가 선택으로 바뀐다. **과거 입력 텍스트(history)와 일반 초안은 페이지 runtime Map(history 는 `Map<scopeKey, string[]>`, 버킷당 최대 200개)에만 두고 `localStorage`/`sessionStorage`/디스크 어디에도 영속하지 않는다. 단, 사용자가 선택한 text 파일과 5 KiB 초과 clipboard paste는 ADR-0181의 명시적 첨부 정책에 따라 bounded host cache 파일이 된다.** 이외의 초안은 ADR-0029 의 미전송·전송 문자열 비영속 경계를 Remote 로 그대로 확장한 것으로, 셸에 입력한 비밀번호 등 민감 문자열이 recall 표면이나 페이지 unload 뒤로 새지 않게 하는 보안 경계다. `commitComposer` 성공 콜백에서 전송된 텍스트만 이 Map 에 append 한다.

[ADR-0226](../adr/0226-composer-stars-are-host-global-persistent-state.md)·[ADR-0229](../adr/0229-composer-starred-entries-have-label-and-send.md)에 따라 사용자가 recall/자동완성 행의 별표 버튼을 명시적으로 누르거나 Desktop Settings의 Terminal 섹션에서 직접 추가·편집한 항목만 비영속 경계의 예외다. SoT는 로컬 SQLite 환경 영역의 backend-owned `terminal.composerStarredEntries: {value,label,send}[]`이며 workspace·pane·history scope와 무관한 호스트 전역 ordered set이다. 정체성은 `value`다. 레거시 `string[]`은 `{value,label:"",send:false}`로 읽는다. 최대 200개, `value` UTF-8 16 KiB, `label` 256바이트이고 빈 `value`·중복·한도 초과는 거절한다. 일반 settings patch에서는 `/terminal/composerStarredEntries`가 sensitive read-only이고 frontend checkpoint는 디스크 최신값을 보존한다. Desktop Settings는 전체 목록을 표시하며 추가·삭제·행 클릭 편집을 일반 Save 초안과 분리해 즉시 전용 IPC로 반영한다. Desktop IPC `set_composer_starred_entry(text,starred,label?,send?,previousText?)` 반환과 `composer-starred-entries-changed` event payload는 객체 배열이다. bearer/IP/origin guard + active controller lease를 모두 요구하는 `GET /remote/v1/composer/starred?leaseId=...`, `POST /remote/v1/composer/starred`만 Remote 진입점이다. POST 본문은 `value`(JSON `text`는 alias)·`starred`·선택적 `label`/`send`/`previousValue`다. `text`와 `value`가 둘 다 있고 다르면 400이다. 생략된 `label`/`send`는 기존 항목이면 유지하고 신규면 `""`/`false`다. `previousValue`가 있으면 그 항목을 제자리에서 이름 변경하고, 새 `value`가 다른 항목과 겹치면 400이다. GET/POST 응답은 `{revision:number,entries?:{value,label,send}[]}`이고 mutation은 atomic replace 뒤 event를 내보낸다. Remote는 claim 직후 목록을 읽고 `localStorage` 사본을 만들지 않는다. 자동완성은 별표 최신순을 runtime history보다 먼저 합성하고 value/label prefix로 매칭한다. exact-query 제외는 `value` 완전 일치이며 `send:true`면 제외하지 않는다. 수락 시 초안을 `value`로 채우고 send면 Composer Send를 이어서 호출한다. 자동완성 롱클릭(500ms)은 Settings 행과 같은 편집기를 연다. 롱클릭 문턱을 넘긴 pointer는 pick/Send를 소비한다. 별표 버튼 pointer action은 행 선택을 막고 editor focus를 유지한다. 아래의 “Remote는 host settings를 읽지 않는다”는 설명은 이 좁은 별표 전용 endpoint를 제외한 범용 settings surface가 없다는 뜻이다.

자동완성 항목과 그 별표 버튼은 공용 `keepInputSurfaceFocus`로 `mousedown`·`pointerdown`의 기본 포커스 이동을 모두 막는다. 따라서 터치로 값을 채우거나 별표를 토글해도 Composer가 포커스와 열린 소프트 키보드를 유지한다. 실제 동작은 계속 `pointerup`/`click`이 담당한다.

Remote 별표 GET/POST 응답은 runtime 단조 revision과 선택적 전체 목록 `{revision:number, entries?:{value,label,send}[]}`을 반환한다. GET의 `revision` query가 현재값과 같으면 `entries`를 생략한다. Remote는 claim 직후 전체 목록을 읽고 heartbeat 성공 뒤 조건부 GET으로 Desktop 변경을 수렴시키며, 더 낮은 revision의 늦은 응답은 적용하지 않는다. lease를 잃으면 surface revision과 목록을 함께 폐기한다. `dismissTopLayer()` 순서는 OAuth relay modal → FileViewer overlay → Composer 별표 편집기 → drawer 하위 화면 → Dock disclosure → drawer → Composer recall/autocomplete 다.

터치 입력에서 빈 editor 탭으로 history 목록을 여는 보조 경로는 탭 시작 시점에 소프트 키보드가 이미 보였을 때만 동작한다. 따라서 focus만 남고 키보드가 내려간 상태에서 키보드를 올리는 첫 탭은 목록을 열지 않는다. history 또는 자동완성 목록이 보일 때 editor의 빈 영역을 탭하면 목록만 닫고 초안은 바꾸거나 보내지 않는다([ADR-0207](../adr/0207-remote-composer-recall-observes-soft-keyboard-geometry.md)).

Remote 는 host `settings.json` 을 읽지 않으므로(설정 endpoint 없음) 두 recall 기능 on/off 는 surface-local `localStorage` 키 `laymux.remote.composerHistoryPopup`·`laymux.remote.composerAutocomplete`(기본 on, 없거나 `"0"` 이 아니면 on)에만 저장하며, 토글 UI는 Remote drawer Settings의 "Composer" 섹션에 둔다. 같은 섹션의 `Hide unused agent input`은 **Remote Composer가 입력 surface인 동안 중복되는 에이전트 고유 입력부를 숨기는** 시각 전용 선택이며, surface-local `laymux.remote.composerHideAgentInput`에 저장하고 기본 on(명시적 `"0"`일 때만 off)이다. Claude/Codex/Grok별 숨길 줄 수는 `laymux.remote.composerHiddenAgentInputLines`에 각각 저장하며 기본값은 3/4/2, 허용 범위는 0~24다. Composer를 열 때 현재 pane activity가 해당 에이전트면 설정된 줄 수에서 overlay가 실제로 덮는 terminal 행 수를 차감하고, 남는 줄만 live tail에서 위로 이동해 사용되지 않는 에이전트 입력부를 viewport 밖으로 제외한다. 따라서 overlay가 설정된 줄을 이미 모두 덮으면 viewport는 live tail에 머문다. Composer를 접거나 Direct input으로 전환하거나 이 선택을 끄면 live tail로 돌아가 에이전트 입력부를 즉시 다시 표시한다. 이 전이는 PTY 크기·출력·activity 상태·Remote API에는 관여하지 않는다. 같은 섹션의 `History sharing` select 는 데스크톱 `terminal.composerHistoryScope` 와 같은 세 값(`global`(기본)/`workspace`/`pane`)을 `laymux.remote.composerHistoryScope` 에 저장하며([ADR-0055](../adr/0055-composer-history-scope-setting.md)), 알 수 없는 값은 `global` 로 해석한다. Remote 의 버킷 키 도출도 `composerHistoryBucketKey()` 한 곳뿐이고 workspace 를 모르는 dock 터미널은 `pane:` 키로 좁게 fallback 한다. 스코프를 바꾸면 열려 있던 recall 목록을 닫고 새 버킷에서 다시 읽는다(병합·이관 없음). 데스크톱 설정과 자동 동기화하지 않는다 — 별개 surface 계약이다. 이 recall 은 새 Remote API/endpoint 를 만들지 않고 기존 `/input` 전송 경로만 사용한다.

위 숨김이 적용된 Remote Composer에서 `N = max(0, 설정 줄 수 - overlay가 덮는 행 수)`줄 위의 viewport는 **Composer 전용 숨김 경계**다. `N > 0`이고 사용자가 그보다 위의 scrollback을 보는 중 최하단 버튼을 누르면 먼저 이 경계로 이동하고, 버튼은 실제 live tail이 아니므로 계속 표시한다. 경계에서 다시 누르면 실제 live tail로 이동해 버튼을 숨긴다. 버튼의 bottom offset은 현재 Composer 높이를 반영해 overlay 상단보다 위에 유지한다. Composer editor의 수직 resize는 surface-local ResizeObserver가 Composer 높이·가린 행 수·숨김 경계를 다시 계산한다. 실제 tail을 본 뒤에도 Composer가 다시 focus를 받으면 숨김 경계로 자동 복귀하고 버튼을 다시 표시한다. `N = 0`이거나 Direct input·접힌 Composer·숨김 off·지원하지 않는 activity에서는 이 2단계 경계를 만들지 않고 기존처럼 한 번에 live tail로 이동한다.

터미널 종료는 control worker를 먼저 닫고 graceful window 동안 PTY master close를 bounded 재시도한다. resize 같은 control 작업이 master mutex를 잠시 보유해 첫 `try_lock`이 실패해도 이후 close로 EOF/HUP를 전달할 기회를 유지하며, window 안에 child가 종료되지 않을 때만 process-tree 강제 종료로 진행한다.

Remote page는 heartbeat와 output WebSocket을 별도 failure domain으로 취급한다. Heartbeat가 `401`/`403`/`409`처럼 권한·lease 상실을 명시하면 즉시 local control로 돌려주지만, 일시적 fetch 실패는 `heartbeatTimeoutSeconds`가 지날 때까지 재시도한다. Heartbeat는 최대 5초마다 보내고 실패 시 1초 뒤 빠르게 재시도하며, 개별 request는 최대 4초에 abort하므로 pending request 하나가 lease 유예 전체를 소진하지 않는다. Output WebSocket close/error는 곧바로 lease를 반납하지 않고, heartbeat가 active lease를 유지하는 동안 같은 terminal output stream을 지수 backoff로 다시 연다. 두 경로의 일시 오류 표시는 2초간 보류해 그 안에 복구되면 기존 연결 문구와 terminal surface를 그대로 유지한다. Output 재접속 중에도 기존 surface를 보존하고, 서버가 보내는 첫 V1 snapshot header/binary pair를 검증한 뒤 적용 직전에만 reset하여 tail 중복을 막는다. WebSocket `open`만으로는 복구 완료가 아니며, 첫 snapshot(legacy host는 첫 output)이 surface에 적용돼야 연결 문구와 backoff를 정상 상태로 정산한다. 열린 socket이 첫 snapshot을 20초 안에 주지 않으면 client가 닫고 같은 재attach backoff로 되돌린다. 헤더/바이너리 길이·phase·state 범위·sequence가 어긋나면 stream 전체를 버리고 재attach한다. 서버가 기존 lease 상실을 확정한 뒤에는 새 lease를 자동 claim하지 않는다 — 단 **문서가 보이는 순간**은 예외다([ADR-0027](../adr/0027-remote-connection-graceful-recovery.md), [ADR-0063](../adr/0063-remote-foreground-auto-reclaim.md)). 페이지는 떠날 때 lease를 반납하고(ADR-0037) 긴 백그라운드는 어차피 만료시키므로, 복귀는 항상 끊긴 상태로 시작한다. Connect 성공이 "이 탭이 제어권을 갖겠다"는 의사를 `laymux.remote.autoConnect`(**sessionStorage** — 의도는 탭 범위다. localStorage면 다른 탭이 상속해, 살아 있는 옛 탭이 lease를 계속 재확보하고 새 진입이 `409`를 맞는다)에 남기고 Release가 철회한다. 자동 경로는 claim 전에 `session/status`를 조회해 다른 클라이언트가 제어권을 가지고 있으면(`active`) 물러나며, 예외는 이 탭이 소유했던 lease만 대체할 수 있는 resume capability를 보유한 경우다. 이 조회는 자문이므로 실패해도 claim을 막지 않으며 `401`/`403`만 의사를 해제한다. `pagehide` release는 로컬 `leaseId`도 비운다 — bfcache 복원이 문서 변수를 되살리므로 남은 `leaseId`가 복귀를 건너뛰게 만든다. 의사가 남아 있으면 `visibilitychange`(보임)·`pageshow`(bfcache 복귀)·`online` 세 신호에서 자동으로 claim을 시도하며, 배경 탭에서는 어떤 경로로도 시도하지 않는다. `401`/`403`/`409`는 확정적 거절이므로 의사를 해제하고 사용자 조작을 기다리고, 일시 오류만 1초→최대 15초 지수 backoff로 보이는 동안 재시도한다. heartbeat의 `409`("lease is not active")는 **누가 제어권을 가졌는지 말하지 않으므로** 확정으로 취급하지 않는다 — 자리를 비운 사이의 만료와 호스트 탈취가 같은 응답을 낸다. heartbeat 단계의 확정은 `401`(토큰)·`403`(원격 비활성)뿐이고, 소유권은 재claim의 응답이 판정한다. claim의 `409`는 소유권 handoff drain 중(`transitioning: true`)이면 backoff 후 재시도하고, 그 외(다른 controller 보유, PC reclaim lockout)는 의사를 해제한다. 이를 위해 conflict 본문의 `active`/`transitioning`을 클라이언트 오류 객체로 올린다. 되찾는 경로에서는 만료를 오류로 표시하지 않고 `Reconnecting...`만 보여주며(가시성과 무관하게 — 배경에서 빨간 문구·네비게이션 열기를 해두면 복귀 시 깜빡임으로만 드러난다), 만료된 lease를 반납하지 않는다 — 반납은 서버를 `transitioning` drain으로 만들어 자신의 재claim이 `409`를 받게 하고 의사가 해제된다. resume capability도 이 경로에서만 유지한다(자기 lease 대체 한정, ADR-0037).

수동 Connect의 claim이 성공한 뒤 최초 navigation 조회가 `502`/`503`/`504`로 실패하면, 이미 저장한 연결 의사를 유지하고 실패한 lease를 반납한 후 위 visible-document 재접속 타이머를 시작한다. 백엔드가 열렸지만 호스트 프론트엔드가 아직 준비되지 않은 콜드 스타트도 이 경로로 복구한다. 최초 claim 자체의 실패에는 이 보완을 적용하지 않으며, `401`/`403`/`409`의 확정적 거절은 기존대로 의사를 해제한다.

위 output attach 20초는 WebSocket constructor 직후 시작하므로 handshake와 첫 snapshot 전달 시간을 모두 포함한다.

Android E2E wrapper는 native bridge가 지원하면 위 heartbeat의 `AbortSignal`을 `cancelRemoteHttp(requestId)`로 전달한다. 이 메서드는 혼합 버전의 기존 APK가 최신 desktop 제공 페이지를 계속 열 수 있도록 E2E mode 진입 조건이 아닌 선택적 capability다. 이미 순차 AEAD의 in-flight가 된 exact ciphertext는 ADR-0146대로 응답·suspend·만료까지 소유권을 유지하지만, 최신 bridge에서 취소된 대기 heartbeat는 native 단일 executor에서 RPC를 시작하지 않아 뒤의 status/claim 재연결 요청을 막지 않는다. 문서별 난수 request-id prefix와 generation/session 검증으로 이전 WebView 문서의 늦은 완료도 새 요청에 전달하지 않는다.

Android native는 `onStop`에서 현재 Remote 문서의 `laymuxAndroidE2e.onNativeBackground()`를 호출해 heartbeat·output 재접속과 로컬 첨부 준비를 중지하고 chooser·lease·terminal identity는 유지한다([ADR-0290](../adr/0290-android-attachment-picker-and-share-inbox.md)). 이어 E2E RPC registry와 output stream을 폐기한다. background lease 유지/반납은 native·PC 정책이 소유하며, 멈춘 transport의 로컬 heartbeat 경과 시간으로 lease를 폐기하지 않는다. Foreground 복구는 순차 AEAD의 pending RPC를 exact ciphertext로 먼저 완료하고, 그 응답을 원래 document request-id에 전달한 뒤 callback을 호출한다. callback은 로컬 heartbeat 시간 기준을 다시 시작하고 native 실행 전에 취소되거나 queue에서 폐기된 나머지 Android HTTP Promise만 transient 실패로 끝내며 stale JS output socket을 close 상태로 전환해 위 snapshot 재접속을 시작한다. retained `leaseId`에 heartbeat를 즉시 보내 PC가 확인한 lease 반납·만료는 기존 reclaim 경로로 보낸다. 이 foreground callback을 처리할 수 없는 혼합 버전 문서는 native가 reload한다([ADR-0163](../adr/0163-android-foreground-preserves-remote-document.md)).

Remote Composer 첨부 표시([ADR-0236](../adr/0236-remote-composer-inline-attachments.md))는 contenteditable의 파일별 인라인 칩이며, 기존 `/attachments` 응답과 `/input` 요청은 변경하지 않는다. 전송·복사 시 칩은 원래 quoting된 경로로 직렬화한다. 네이티브 편집의 Backspace/Delete·선택 삭제에 첨부 원자성을 적용하고 새 단축키는 추가하지 않는다. 칩 글자는 활성 `Keys` 버튼과 같은 theme accent를 사용해 surface 배경과 구분한다. Remote의 수직 resize와 ResizeObserver는 contenteditable 표면에 적용되며 Desktop textarea는 그대로다.

Android 첨부 선택과 공유 수신([ADR-0290](../adr/0290-android-attachment-picker-and-share-inbox.md), [ADR-0293](../adr/0293-android-attachment-direct-system-picker.md))은 `RemoteAttachmentPicker`가 소유한다. 첨부 버튼은 메뉴 없이 OPENABLE·accept MIME·multiple을 반영한 GET_CONTENT 시스템 선택기를 바로 연다. 갤러리·다른 앱은 선택기 drawer에서 고른다. MainActivity는 단일 task에서 SEND/SEND_MULTIPLE의 EXTRA_STREAM·ClipData content URI(중복 제거, 최대 64개)를 메모리로 받는다. 이미 접속 중이면 현재 PC·터미널을 그대로 쓰고, 미접속이면 PC 연결과 터미널 준비를 기다린다. native는 무작위 공유 ID·개수만 `laymuxRemoteUi.offerSharedFiles({id,count})`로 보내고 페이지는 준비 완료 후 대상 이름을 표시하는 확인창을 자동 연다. `여기에 첨부` 클릭은 원래 chooser snapshot을 고정하고 file input을 같은 사용자 gesture 안에서 연다. native는 같은 문서의 `takeSharedFileSelection()`가 돌려준 ID만 기존 file callback으로 전달하며, 오래된 chooser/lease/terminal은 거절한다. `대상 변경`은 터미널 drawer 또는 PC 선택으로 이동하면서 파일을 유지하고, 새 대상 준비 후 재확인한다. 취소·system back은 문서 세대를 검증하는 `LaymuxNative.cancelSharedFiles(id)`로 해당 ID만 폐기한다. 새 공유는 이전 미첨부 공유를 대체한다. 일반 첨부 버튼은 공유를 소비하지 않으며, `offerSharedFiles`가 없는 구 PC 문서에서는 공유 첨부가 불가하다. URI·바이트·지속 접근 권한을 저장하지 않는다. 최근 파일은 시스템 제공 목록이고 앱 자체 첨부 이력은 아니다. 모든 파일은 기존 WebView file callback과 PC 업로드 정책을 따른다. onStop 동안 선택 결과는 유예하고 같은 문서의 foreground 복구 완료 후 한 번 전달한다. 문서 교체와 종료는 유예 결과를 즉시 취소한다. Remote 페이지는 focus 후 빈 FileList를 취소로 간주하지 않고 change·cancel 또는 lease/terminal 교체까지 chooser identity를 유지한다.

#### Remote 물리 키보드와 Nav 단축키 (ADR-0273)

단축키 도움말은 메뉴 폭과 글자 크기에 맞춰 설명 다음 줄에 키 조합을 표시한다. 좁은 메뉴나 큰 글자에서도 설명과 키 조합이 겹치거나 가로로 잘리지 않으며, 넓은 메뉴에서는 두 열을 유지한다.

설정의 감지 상태 안내는 일반 브라우저의 자동 감지 미지원과 구형 Android 앱의 업데이트 필요를 구분한다. 브라우저에서도 단축키와 수동 Nav 설정은 감지 여부와 무관하게 사용할 수 있다.

닫힌 Remote navigation은 `inert`로 포커스·접근성 탐색 대상에서 제외한다. 고정 상태나 열린 상태에서만 해제하며, 내부 포커스를 가진 메뉴를 닫으면 메뉴 버튼으로 복귀한다. 키보드로 메뉴 버튼을 실행해 열면 첫 메뉴 컨트롤에 포커스를 둔다. 터치로 열 때 입력기에 자동 포커스를 주지 않는다.

물리 키보드 연결이 확인된 동안, 비동기 사용자 진입 attach와 단축키에서 소비되지 않은 일반 문자/조합 시작 키는 현재 입력 표면으로 포커스를 복구한다([ADR-0275](../adr/0275-remote-physical-keyboard-focus-recovery.md)). lease·활성 terminal·visible 문서가 필요하며, 열린 도구·모달·navigation, 다른 편집기 포커스, 진행 중 IME 조합을 보호한다. Ctrl/Alt/Meta 및 제어·탐색 키는 복구를 시작하지 않는다. 복구는 keydown capture에서 focus만 바꾸고 원래 브라우저 입력을 유지하므로 첫 글자를 합성하거나 PTY에 중복 전송하지 않는다. 접힌 Composer는 펼치지 않으며 자동 재접속·snapshot의 기존 no-focus 규칙도 유지한다.

Android `PhysicalKeyboardMonitor`는 `InputManager`의 비가상 문자 키보드를 조회하고 장치 변경·foreground 복귀에 상태를 갱신한다. secure Remote bridge의 `isPhysicalKeyboardConnected()`와 `window.laymuxPhysicalKeyboard.onChanged(boolean)`만 현재 승인 문서 세대에 제공한다. `keyboard|keyboardHidden` 구성 변경은 Activity를 유지한다. 브라우저·구형 앱은 감지 미지원이며 입력 이벤트나 IME 크기로 연결을 추정하지 않는다.

Remote UI는 이미 확인된 연결 상태가 바뀔 때 화면 상단에 3초간 연결·해제 토스트를 표시한다. native 변경 통지와 foreground snapshot 갱신은 같은 전이 함수를 사용하므로 동일 상태의 중복 통지는 토스트를 다시 띄우거나 표시 시간을 늘리지 않는다. 빠른 연결·해제는 최신 메시지로 교체하고 표시 시간을 다시 센다. 최초 snapshot과 감지 미지원(`unknown`) 전이는 연결·해제 알림을 만들지 않는다. 문구는 기존 Remote OAuth relay와 같은 기기 언어 정책(`navigator.language`가 `ko*`이면 한국어, 나머지는 영어)을 따르며 토스트의 `lang`에도 반영한다. 토스트는 입력 포커스·터미널 레이아웃·설정을 변경하지 않는다(ADR-0273의 기존 감지 계약 직접 적용).

기기 로컬 `hideFloatingWithKeyboard`는 기본 true다. 연결 확인 시 플로팅 표시만 숨기고 keybar의 원래 배치·enabled·expanded를 보존한다. 분리 시 저장된 상태로 돌아간다. Keys 행과 토글은 물리 키보드 연결과 무관하게 기존 배치·펼침 설정을 따른다. `hideKeysWithKeyboard`는 설정 UI·Remote settings MCP에서 제거했으며 이전 localStorage 값도 읽지 않는다([ADR-0276](../adr/0276-remote-keys-ignore-physical-keyboard.md)). 설정 UI와 Remote settings MCP는 플로팅 숨김 선호를 노출하며 감지 결과는 저장·전송하지 않는다.

`useRemoteNavigationKeys`(기본 true)와 `remoteNavigationModifiers`(기본 `alt`, `ctrlAlt|altShift|ctrlShift` 선택 가능)는 감지와 독립이다. `ui/src/remote/remote-keyboard.js`가 중앙 키바인딩과 Nav 패드의 방향 매핑을 소유하고, Remote 입력 표면의 capture handler가 기존 `enqueueNavStep`을 호출한다. ↑/↓는 spatial prev/next, ←/→는 notification recent/oldest다. 활성 시 선택 조합과 기존 Alt/Ctrl+Alt 방향키를 소비해 PC 입력으로 보내지 않는다. 반복·keyup은 소비만 하고 설정·도구 편집·IME·AltGraph는 기존 처리에 맡긴다. PC 키바인딩·host API·E2E wire 계약은 유지한다.

### 13.5 Widget Strip

원격 클라이언트는 데스크톱에 배치된 위젯을 header 아래 한 줄 스트립에 미러한다([ADR-0124](../adr/0124-remote-widget-strip-mirrors-desktop.md)). 배치·옵션의 SoT 는 `settings.widgets` 하나이며(§10 상태 위젯 배치) 원격 전용 배치 설정은 없다.

| Endpoint | Method | 용도 |
|---|---|---|
| `/remote/v1/widgets` | GET | 데스크톱이 그리고 있는 위젯의 표시 모델 |

`/remote/v1/navigation` 과 같이 bearer token·IP/Origin gate 만 요구하고 **lease 는 요구하지 않는다** — 스트립은 호스트를 조작하지 않으므로 열람만 하는 접속에서도 지표가 보인다. `settings.remote.widgets` 가 `false` 면 frontend bridge 를 거치지 않고 `{"enabled": false, "items": []}` 를 돌려준다.

스트립이 실제로 보이는 조건은 **호스트 게이트 AND 기기-로컬 게이트**의 논리곱이다([ADR-0132](../adr/0132-remote-widget-strip-device-local-toggle.md)). 기기 게이트는 drawer Settings 화면의 `Display` 섹션 토글(`#widgetStripToggle`)이며 브라우저별 `localStorage["laymux.remote.widgetStrip"]`(`"0"` 만 끔, 기본 켬)에 산다 — 호스트로 전송되지 않고 다른 클라이언트에 영향을 주지 않으며, 연결 전에도 조작할 수 있다. 끄면 표시뿐 아니라 **폴 자체가 멈추고**(끈 기기는 `/remote/v1/widgets` 요청을 전혀 만들지 않는다) 다시 켜면 재개한다. 반대 방향은 없다 — 호스트 게이트가 꺼져 있으면 기기 토글로 되살릴 수 없다.

응답은 `{ enabled, fontFamily, fontSize, items[] }` 다. `fontFamily`/`fontSize` 는 `widgets.fontFamily`/`widgets.fontSize` 를 그대로 미러하며(빈 `fontFamily` = 인터페이스 글꼴 상속), 각 item 은 `{ id, type, align, title, kind, ... }` 형태다. `align` 은 `"left"|"right"` 뿐이고 데스크톱의 두 표면은 여기서 사라진다 — 원격 좌측은 `topBar.left`+`statusLine.left`, 우측은 `topBar.right`+`statusLine.right` 를 각 슬롯 배열 순서대로 이어 붙인 것이다. `statusLine.enabled` 가 꺼져 있거나 `type` 이 미등록이면 데스크톱이 그리지 않으므로 item 도 만들어지지 않는다.

`kind` 는 원격이 분기하는 그리기 단위이며 `type` 보다 의도적으로 성기다 — 기존 `kind` 로 사상되는 새 위젯은 원격 코드를 바꾸지 않는다. `kind: "usage"` 는 `{ label, display, unavailable, rows[{key,text,percent,elapsed}], colors{used,pace,track}, barWidth, barHeight, elapsedHeight }`, `"activity"` 는 `{ busy, total }`, `"notifications"` 는 `{ unread }`, `"text"` 는 `{ text, copyText }` 를 갖는다. **행 선택·퍼센트 문자열·색·실패 문구·툴팁(`title`)은 모두 데스크톱이 계산해 보낸다** — 원격은 계산하지 않는다. `unavailable` 이 non-null 이면 숫자를 마지막 성공값으로 대체하지 않고 그대로 사용 불가로 표시한다([ADR-0102](../adr/0102-claude-usage-probe-headless-pty.md)).

값은 데스크톱 프론트 bridge(`query`/`widgets`/`snapshot`)에서 오며 **원격 폴은 probe 수요를 만들지 않는다**. Claude 스냅샷은 backend 가 마지막으로 캡처한 값을 읽을 뿐 probe 를 띄우지 않고, Codex 는 데스크톱의 계정별 단일 폴러가 가진 스냅샷을 공유한다([ADR-0104](../adr/0104-codex-usage-app-server-probe.md)). 폴 주기는 원격 클라이언트가 소유하며 `usage.*.refreshSeconds` 와 무관하다 — 그릴 항목이 있으면 5초, 없으면 30초로 늦추되 멈추지 않는다(배치는 데스크톱에서 언제든 늘어난다). 폴이 멈추는 경우는 셋뿐이다 — 기기 토글을 끈 경우, 연결을 해제한 경우, `401`/`403` 을 받은 경우. 문서가 숨겨진 동안에는 요청을 보내지 않는다(체인은 살아 있다). 폭이 모자라면 접지 않고 가로 스크롤한다 — `widgets.overflow` 의 `collapse` 는 데스크톱 표면 정책이다. 상호작용은 원격 자신의 표면에서 끝난다: 알림 위젯은 원격 drawer 의 알림 패널을 열고, CWD 위젯은 브라우저 클립보드에 복사한다.

---

### Remote 공유 메모와 패널 설정 (ADR-0260)

- `GET /remote/v1/memos?leaseId=<id>`: active lease 검증 후 `{memos:[{key,content}],count}`를 반환한다. 키는 알파벳 정렬이다. 아직 저장되지 않은 빈 MemoView는 기존 navigation의 pane 정보로 보완한다.
- `POST /remote/v1/memos`: `{leaseId,key,content,expectedContent}`를 받고 같은 파일 잠금 아래 비교·저장한다. `memo-` 접두사의 ASCII 영숫자·`-`·`_` 키(6–256자)만 허용한다. 성공 `{ok:true}`, 원본 불일치 409, 저장소 읽기/파싱/쓰기 실패 500이다. 원격 bearer/Origin gate와 active lease를 모두 요구하며 성공 응답은 no-store다. Android E2E allowlist는 위 exact GET/POST 경로만 확장한다.
- Desktop `save_memo` IPC도 `expectedContent`를 필수로 받아 같은 비교 저장을 사용한다. 원본 불일치는 실패로 반환하며 자동 덮어쓰기 재시도는 하지 않는다. `load_memo`는 읽기/파싱 오류를 빈 내용으로 숨기지 않는다.
- Remote settings MCP에 `headerFiles`, `headerGithub`, `headerWorktrees`, `headerMemo`, `headerSpatialExclusion`, `headerDesktopMode` boolean(모두 기본 true, live)을 추가한다. localStorage 키는 `laymux.remote.<field>`다. `rightSwipeView`는 `files | github | worktrees | memo`이며 기본 files를 유지한다. UI는 `Panels` 탭에서 이 설정과 스와이프 열기/닫기를 편집한다. 아이콘 표시는 기존 연결·가용성 조건 AND 기기 표시 설정으로 계산한다.

### Remote 퀵 터미널 ([ADR-0394](../adr/0394-quick-terminal.md))

navigation의 `quickTerminalAvailable`이 true인 호스트에서 활성 lease로 `POST /remote/v1/quick-terminal`을 호출한다. 본문은 leaseId(기존 헤더 대체 가능)와 선택 sourceTerminalId이며 실행할 명령이나 경로를 받지 않는다. 호스트는 기존 셸을 재사용하거나 선택한 터미널의 프로필·CWD를 기준으로 생성하고 준비된 terminalId를 반환한다. 일반 출력·입력 권한을 그대로 적용한다.

기본 진입은 오른쪽 도구 순환(Memo 다음)이다. 첫 도구 기본값은 Files다. Panels의 오른쪽 도구 선택과 Input bar → Pane actions 및 Floating의 `soft:quickTerminal`은 선택 사항이며 새 버튼을 자동 배치하지 않는다. 하단의 최소화, 같은 버튼 재선택 또는 도구 닫기로 이전 터미널에 복귀한다. 기존 대상이 없으면 일반 탐색의 기본 착지 규칙을 적용한다.

퀵 터미널에서 다음 도구를 선택할 때는 복귀할 화면에서 열 수 있는 도구만 순환한다. 퀵 터미널 진입·복귀 중에는 다른 셸에 인증 정보가 전달되지 않도록 일반 pane 이동의 입력 대기열을 사용하지 않는다. Direct 키 입력과 붙여넣기, 새 첨부 요청은 전환 후 다시 시도하도록 안내한다.

### Remote 도구 순환 (ADR-0261)

`toolSwipeRightAction`은 `close | previous`(기본 close, live)이며 `laymux.remote.toolSwipeRightAction`에 저장한다. Panels와 Remote settings MCP가 함께 편집하며 host settings/API에는 보내지 않는다. close 모드에서 PRs의 오른쪽 플링은 먼저 Issues로 돌아가며, Issues와 다른 도구에서만 `swipeCloseDrawers`가 켜져 있을 때 닫는다. PRs → Issues는 같은 패널 내부 탭 이동이므로 GitHub 아이콘 숨김과 닫기 토글에 관계없이 동작한다([ADR-0332](../adr/0332-remote-tool-bottom-controls-and-github-back.md)). previous와 왼쪽 다음 도구 순환도 그 토글과 독립이다. 미지 저장값은 close로 복구한다.

`remote-tool-swipe.js`는 고정 Issues → PRs → Files → Worktrees → Memo → 퀵 터미널 순서에서 헤더 표시 설정 AND 가용성(lease, GitHub/Worktrees active terminal, Files capability)에 맞는 다음 항목을 계산한다. 현재 항목이 숨겨져 있어도 원래 위치를 기준으로 찾으며 다른 항목이 없으면 no-op이다. 기존 `rightSwipeView`는 숨긴 도구도 직접 열 수 있다. 탐색 제외·PC 모드는 도구가 아니므로 순환 대상이 아니다.

문서 단일 포인터 소유자가 `data-remote-tool-swipe` 표면(도구 헤더, GitHub/Worktrees 목록, Files 디렉터리 목록, 메모 본문 textarea)을 처리한다. 모바일 touch/pen에서 56px·수직 대비 1.25배 수평 이동을 확인하고 pointerup에서 한 단계 전환하며 후속 클릭을 소비한다. 메모 본문은 입력칸 제외 규칙의 유일한 예외이며 본문의 `touch-action: pan-y`로 세로 스크롤을 보존한다. 다른 입력 요소·파일 렌더러·문서 선택 또는 포커스된 메모의 선택 범위는 제외하고 수직 이동·다중 포인터·취소는 전환하지 않는다([ADR-0331](../adr/0331-remote-memo-body-tool-swipe.md)). 도구 상단에 별도 스와이프 안내 줄을 표시하지 않는다([ADR-0263](../adr/0263-remote-tool-swipe-hint-removal.md)). Memo 초안은 기존 문서에 남고 자동 저장하지 않는다. Files Back은 현재 파일에서 폴더 복귀를 유지하며 다른 도구에서 Files를 다시 열면 기존 terminal CWD 경로를 사용한다.

### Remote 우측 도구 컨트롤바 배치 (ADR-0332)

`toolControlsBottom`은 boolean(기본 true, live)이며 `laymux.remote.toolControlsBottom`에 `1 | 0`으로 저장한다. 값이 없거나 저장소 읽기가 실패하면 true다. Settings → Panels의 **Tool controls at bottom**과 Remote settings MCP가 같은 값을 읽고 편집하며 PC 설정으로 동기화하지 않는다. 브라우저·PWA·Android wrapper 모두 같은 기본값이다.

메모·GitHub·Worktrees·파일 뷰어/탐색기의 기존 컨트롤바 전체가 공통 배치 설정을 따른다. true에서는 flex 본문 뒤에 컨트롤바를 놓고 하단 안전 영역을 확보하며, false에서는 기존 상단 배치다. 하단 배치의 overlay 높이는 기존 `--remote-viewport-height`를 따라 키보드로 줄어든 표시 영역 안에 컨트롤바를 유지한다. 컨트롤바는 본문을 덮지 않고 기존 40/32/16px 툴바 토큰과 DOM/이벤트 처리기를 보존한다. 옵션 변경은 연결 전후 즉시 적용하고 메모 초안·목록 상태·파일 미리보기를 초기화하거나 저장하지 않는다([ADR-0332](../adr/0332-remote-tool-bottom-controls-and-github-back.md)).

## 14. Rust 코드 설계 원칙

> 추가: 2026.04.05

### 14.1 모듈 구조 원칙

**단일 책임**: 하나의 파일은 하나의 명확한 책임을 갖는다. 파일이 500줄을 넘으면 분할을 고려한다.

**디렉토리 = 도메인**: 관련 코드가 3개 이상의 파일로 분할될 때 디렉토리로 승격한다. `mod.rs`는 `pub use` 재수출 허브로만 사용하며, 로직을 포함하지 않는다.

**의존 방향**: 유틸리티(`error`, `lock_ext`, `constants`, `path_utils`, `osc`) → 도메인(`terminal`, `settings`, `activity`) → 진입점(`commands`, `automation_server`). 역방향 의존 금지.

> **목표 구조**: 리팩토링 완료 후 최종 형태. 현재 코드베이스는 이 구조로 점진적으로 전환 중이다.

```
src-tauri/src/
├── lib.rs                    # Tauri 앱 초기화, 모듈 선언
├── error.rs                  # AppError — 통합 에러 타입
├── lock_ext.rs               # MutexExt — 락 헬퍼
├── constants.rs              # 이벤트명, 환경변수명, 공통 상수
├── path_utils.rs             # 경로 변환 (WSL ↔ Windows ↔ Linux)
├── osc.rs                    # OSC 이스케이프 시퀀스 파싱 (iter_osc_events)
├── osc_hooks.rs              # OSC 훅 시스템 (조건/액션 모델, 프리셋, match_hooks)
├── activity.rs               # 터미널 활동 상태 감지
├── claude_activity.rs        # Claude 앱 전용 활동 분기 (타이틀 상태머신 등)
├── codex_activity.rs         # Codex 앱 전용 활동 분기
├── claude_bullet.rs          # Claude Code 상태 메시지 추출 + ANSI 스트리핑
├── activity_reconcile.rs     # 주기 재판정 + 변경분 push 워커 (ADR-0135)
├── activity_order.rs         # activity 생산자 간 파생 시점 stamp (ADR-0136)
├── process_tree.rs           # PTY 자식 프로세스 트리 liveness (ADR-0009)
├── wsl_liveness.rs           # WSL pane 게스트 프로브 liveness (ADR-0134)
├── wsl_probe.rs              # WSL distribution 해석/검증 + wsl.exe --exec 실행
├── wsl_probe/snapshot.rs     # WSL 게스트 관측 공유 run·신선도 계약 (ADR-0335)
├── pty_trace.rs              # PTY/커서 트레이스 (LAYMUX_PTY_TRACE / LAYMUX_CURSOR_TRACE)
├── crash_reporter.rs         # 크래시 리포트
├── state.rs                  # AppState — 전역 상태
├── cli/                      # lx CLI 서브커맨드 파서/로직
├── bin/lx.rs                 # lx CLI 바이너리 진입점
├── commands/                 # Tauri IPC 커맨드 (프론트엔드 진입점)
│   ├── mod.rs                # pub use 허브 (로직 없음)
│   ├── terminal.rs           # 터미널 생명주기 (create/close/resize/write)
│   ├── viewer_startup.rs     # 외부 viewer 매핑 검증·경로 변환·shell quoting
│   ├── ipc_dispatch.rs       # LX CLI 메시지 라우팅 + CWD 동기화
│   ├── claude_session.rs     # Claude Code 세션 감지 + 프로세스 트리
│   ├── file_ops.rs           # 파일 뷰어, 디렉토리 목록
│   └── misc.rs               # 설정, 알림, 클립보드, GitHub, 캐시 등
├── settings/                 # 설정 모델·로드 복구·LLM용 엄격 쓰기 계약
│   ├── mod.rs                # pub use 허브 (io/migration/memo 로직 일부 포함)
│   ├── models.rs             # 구조체/enum 정의
│   ├── validation.rs         # 기존 settings.json 로드 복구·경고
│   ├── contract.rs           # patch 병합·revision·diff·마스킹·schema 응답
│   ├── schema.rs             # 의미·권한·민감도·적용 시점 메타데이터
│   ├── semantic_validation.rs # MCP/Automation 쓰기용 엄격 의미 검증
│   └── (목표) io.rs · migration.rs · memo.rs  # 아직 분할 전 — 점진 전환 대상
├── automation_server/        # Automation HTTP API (axum)
│   ├── mod.rs                # 서버 시작, Automation 라우트 빌드
│   ├── surface_router.rs     # 표면 합성, 공용 fallback, IP allowlist, 최외곽 CORS
│   ├── types.rs              # 요청/응답 타입, REGISTERED_ROUTES
│   ├── handlers_backend.rs   # 백엔드 직접 처리 핸들러
│   ├── handlers_bridge.rs    # 프론트엔드 브릿지 핸들러
│   ├── helpers.rs            # bridge_request, JSON 응답 헬퍼
│   ├── settings_bridge.rs    # frontend settings snapshot/apply 공통 브리지·쓰기 직렬화
│   ├── mcp.rs                # 내장 MCP 서버 (release tool 52종 + resource 핸들러, §12.7)
│   └── mcp_resources.rs      # MCP Resources URI 모델·구독 레지스트리
├── terminal/mod.rs           # 터미널 모델 (TerminalSession, Config, Notification)
├── pty.rs                    # PtyHandle (I/O·terminate)
├── pty/spawn.rs              # 명령 구성·PtyBackend(Local/Daemon) spawn
├── pty_daemon/               # PTY 데몬 (ADR-0300·0301, data-flow §8.23)
│   ├── mod.rs                # 공개 재수출
│   ├── backend.rs            # PtyBackend 선택·DaemonEndpoint·세션 key
│   ├── server.rs             # 데몬: 연결·세션 catalog
│   ├── handshake.rs          # 데몬: 인증 handshake(전체 deadline·proof)
│   ├── refusals.rs           # 데몬: 연결 거절 로그 묶기
│   ├── idle.rs               # 데몬: idle 종료·GUI 없음 유예 종료 판정 (ADR-0312)
│   ├── presence.rs           # GUI: 데몬마다 presence 연결 유지 (ADR-0312)
│   ├── session.rs            # 데몬 세션: attach/detach·backlog·놓친 출력 전달(ADR-0309)
│   ├── modes.rs              # 데몬 세션: 출력에서 추적한 터미널 모드·재결합 preamble
│   ├── screen.rs             # 데몬 세션: 재결합 redraw용 화면 모델(vt100, panic 격리, ADR-0307)
│   ├── inventory.rs          # GUI: 세션 목록 분류·분리 세션 epoch 종료 (ADR-0306)
│   ├── client.rs             # GUI: 원격 PtySystem proxy
│   ├── control.rs            # GUI: 인증 연결·세션 목록·id 기반 종료
│   ├── client_queue.rs       # GUI: 유계 수신 queue·exit slot
│   ├── launcher.rs           # discovery probe·데몬 기동·세대 조회·안 쓰는 세대 정리 (ADR-0308)
│   ├── staging.rs            # Windows: 데몬 실행 파일(`laymux-pty-daemon.exe`)·ConPTY 사본
│   ├── entry.rs              # `laymux --pty-daemon` 진입점
│   ├── wire.rs / transport.rs / discovery.rs  # frame·로컬 socket·token
│   └── tests.rs / adoption_tests.rs / handshake_tests.rs  # 실제 PTY·셸 기반 데몬 테스트
├── webview_recovery/         # WebView2 프로세스 실패 복구 (ADR-0336, data-flow §13.9)
│   ├── policy.rs             # 순수 정책: 실패 종류 판단·프론트 침묵·재시작 예산
│   ├── history.rs            # 재시작 기록 파일(fail closed claim)
│   ├── notice.rs             # 재시작하지 않을 때의 대화상자 문구
│   ├── process_failed.rs     # Windows: ProcessFailed 구독·인계·대화상자
│   └── relaunch.rs           # Windows: 상속 없는 다음 GUI 기동·이전 GUI 종료 대기
├── clipboard.rs              # 클립보드 (smart paste, 이미지)
├── ipc_server.rs             # IPC 소켓 (lx CLI ↔ IDE)
├── local_socket.rs           # 현재 사용자 전용 Unix domain socket (ADR-0305). windows.rs는 상대의 닫힘을 놓치지 않는 읽기
├── win_acl.rs                # Windows: 파일 DACL 을 현재 사용자·SYSTEM 으로 제한
├── lx_endpoint.rs            # lx endpoint 파일 게시·해석 (ADR-0304)
├── output_buffer.rs          # 터미널 출력 링 버퍼
├── port_detect.rs            # 리스닝 포트 감지
├── git_watcher.rs            # Git 브랜치 감지
└── process.rs                # headless_command (Windows CREATE_NO_WINDOW) · headless_wsl_command (콘솔 없는 lifted wsl.exe, ADR-0334)
```

### 14.2 에러 처리

**통합 에러 타입**: `AppError` enum을 사용한다. `thiserror`로 파생하며, Tauri command 호환을 위해 `Into<String>` 변환을 제공한다.

```rust
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("Lock poisoned: {0}")]
    Lock(String),
    #[error("Session '{0}' not found")]
    SessionNotFound(String),
    #[error("IO: {0}")]
    Io(#[from] std::io::Error),
    #[error("JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    Other(String),
}
```

**`unwrap()` 정책**:
- 프로덕션 코드: `unwrap()` 금지. `?` 연산자 또는 `unwrap_or_default()` 사용
- 테스트 코드: `unwrap()` 허용 (실패 시 명확한 panic이 테스트 의도)
- 초기화 코드(lib.rs setup): `expect("이유 설명")` 허용 (복구 불가능한 상태)

### 14.3 락 관리

**`MutexExt` 트레이트**: 모든 `Mutex::lock()` 호출은 이름 있는 `MutexExt` 헬퍼를 사용한다. 정상 운영 경로는 `lock_or_err()`로 poison을 오류 처리한다.

```rust
// ❌ 금지 — 보일러플레이트 반복
state.terminals.lock().map_err(|e| format!("Lock error: {e}"))?;

// ✅ 사용
use crate::lock_ext::MutexExt;
state.terminals.lock_or_err()?;
```

**poison 정책**([ADR-0087](../adr/0087-mutex-poison-fail-closed-discard-only.md)):

| 분류 | helper / 형태 | 허용 동작 | 금지 동작 |
|---|---|---|---|
| 정상 운영 | `lock_or_err()` | 오류 전파, 또는 보수적 실패 결론 | 빈 값·not-found·기존 state를 성공으로 합성 |
| recoverable diagnostic | 범용 helper 없음 | 제어 경로와 분리된 소유 타입의 typed snapshot이 poison/degraded를 함께 표시하는 경우만 별도 근거로 허용 | recovered guard나 clone을 권한·sequence·credit·activity 판정에 사용 |
| discard-only cleanup | `lock_or_recover_for_discard(context)` / owner `Drop`의 `get_mut_or_recover_for_discard(context)` / Condvar의 `recover_poison_for_discard(error, context)` | explicit close·creation rollback·generation retirement에서 entry 제거, clear/overwrite, waiter wake, 추출한 OS resource terminate/drop | 새 작업 승인, 정상 registry/lease 재개, poison 해제 |

discard helper는 좁은 allowlist다. 현재 호출자는 terminal-output session registry/protocol/runtime/desktop-flow retirement, compatibility projection 제거, explicit 또는 fatal generation terminal catalog/PTY handle close, `AppState::drop`의 남은 PTY drain, 그리고 `SleepInhibitor::drop`의 OS 절전 억제 해제([ADR-0114](../adr/0114-sleep-prevention-mode.md))뿐이다. 마지막 항목은 owner `Drop`에서 보유 중인 OS 자원 하나를 해제하고 끝나며, 회수한 state 로 어떤 작업도 재개하지 않는다. fatal PTY callback은 poisoned Condvar 안에서 close를 기다리지 않고 generation-local atomic request를 claim한 뒤 reader에 `Stop`을 반환하며, cleanup coordinator가 discard-only retirement를 수행하고 독립 reaper가 handle을 종료한다([ADR-0088](../adr/0088-pty-output-fatal-generation-teardown.md)). `exec_locks` cleanup은 다른 AppState 락과 겹치지 않으며 entry generation이 retired generation과 같을 때만 제거한다. 회수 뒤에도 mutex poison은 유지되어 후속 `lock_or_err()`가 계속 실패해야 하며, 모든 회수는 정적 `context`와 `tracing::warn!`을 남긴다. sequenced output ring, MCP `exec_locks`, memo serialization gate, frontend health를 포함한 일반 읽기·쓰기는 fail-closed한다.

activity bulk snapshot은 `terminals → output_buffers → per-ring → known app/grace/exit caches → pty_handles` 순서로 읽고 오류를 `Result`로 반환한다. strict control detector는 표시용 detector 전후에 이 건강성을 검증해 registry/ring/activity cache/PTY poison을 빈 states, `Shell`, 전체 sync-CWD target 또는 MCP `null`/빈 capture로 합성하지 않는다. MCP의 PTY 존재 확인도 poison을 not-found로 바꾸지 않으며, 입력 side effect 뒤의 관찰 실패는 side-effect metadata를 가진 tool error로 구분한다.

checkpoint runtime의 terminal permit·eviction guard `Drop`도 discard-only cleanup으로 승인 카운트 제거와 대상 집합 해제만 수행한다([ADR-0231](../adr/0231-hidden-eviction-target-scoped-input-admission.md)). poison은 유지하여 후속 admission은 계속 실패한다. admission mutex를 보유한 채 다른 AppState 락을 획득하지 않는다.

Frontend bridge action은 `session_checkpoint/mutation.rs`가 요청 ID별 종류와 진행 수를 소유한다([ADR-0365](../adr/0365-navigation-admission-during-hidden-eviction.md)). `terminals.setFocus`, `workspaces.switchActive`, `grid.focusPane`, `navigation.spatialStep/directionStep/notificationStep`, `notifications.markRead/markTerminalRead`는 숨김 회수와 독립적으로 승인하는 탐색이다. 분할·스택과 개별 터미널 입력 준비에는 대상별 승인을 쓰고, 나머지 action에는 generic admission을 사용한다. 회수 drain은 기존 generic 변경과 대상에 겹치는 작업을 기다린다. 업데이트 drain은 모든 종류를 기다리며 신규 요청을 거부한다. HTTP timeout만으로 진행 수를 해제하지 않고 늦은 `automation_response`도 해당 ID를 한 번만 해제한다. 탐색으로 회수 대상이 활성화되면 ACK 직전 적격성 검사 또는 close 후 즉시 remount 경로가 처리하며, PTY 입력·생성·종료 보호와 Remote lease는 유지한다.

`panes.split`·`panes.stack`은 프런트엔드에서 원본 슬롯과 소속 터미널 ID를 확인한 뒤 해당 ID들을 함께 승인한다. 실행 직전에 워크스페이스·슬롯 ID·위치·기존 레이어를 재확인한다. 원본을 확인할 수 없으면 거절한다. 같은 슬롯의 터미널 집합만 달라졌으면 레이아웃을 바꾸기 전에 범위를 다시 조회한다. 조회 도중 취소되면 읽기 응답 채널을 해제한다. 대기 요청은 회수 drain에 포함하지 않으며, 승인된 요청은 성공·실패 응답을 받을 때까지 추적한다. 창 닫기와 전역 finalization 시작은 발행 전 요청을 깨워 거절한다. 발행 직전의 취소나 종료는 응답 채널과 변경 등록을 함께 해제한다. [ADR-0389](../adr/0389-scope-pane-creation-to-eviction-targets.md)

**락 획득 순서**: `state.rs`에 문서화된 번호 순서를 반드시 따른다. 역순 획득은 데드락을 유발한다.

```
1. terminals → 2. terminal-output session registry →
3. terminal_protocol_states / per-terminal protocol gate →
4. output_buffers / per-terminal output ring →
5. known_claude_terminals → 6. known_codex_terminals →
7. last_detected_interactive_app → 8. recently_exited_interactive_app →
9. notifications → 10. sync_groups → 11. propagated_terminals →
12. pty_handles / automation_channels / ipc_socket_path →
13. remote_access → 14. remote_control → 15. cloud_tunnel →
16. cloud → 17. exec_locks(table mutex only)
```

Android pairing lifecycle mutex는 `AppState` 밖에 있지만 QR 생성과 cloud identity 전환을 직렬화하면서 `remote_access`를 읽을 수 있다. 따라서 다른 `AppState` 락을 잡지 않은 상태에서 이 mutex를 먼저 획득하고, 그 안에서는 위 번호 순서를 그대로 따른다. `AppState` guard를 보유한 채 pairing lifecycle에 진입하는 역방향은 금지한다([ADR-0144](../adr/0144-android-signed-hybrid-client-e2e-foundation.md)).

Android E2E 세션 레지스트리도 `AppState`의 번호 락보다 앞서는 외부 predecessor다. 일반 검증은 레지스트리 guard를 놓고 `remote_access`/`remote_control`을 읽지만, E2E claim 커밋은 세션 교체와 소유권 설치 사이의 TOCTOU를 없애기 위해 짧은 구간 동안 `Android E2E registry → remote_access → remote_control` 순서로 중첩한다. pairing lifecycle까지 함께 잡는 경로의 전체 상대 순서는 `pairing lifecycle → Android E2E registry → remote_access → remote_control`이다. 어떤 번호 락을 보유한 상태에서도 E2E 레지스트리로 역진입하지 않는다([ADR-0208](../adr/0208-android-e2e-file-viewer-typed-capability.md)).

설정 쓰기 게이트(`settings::SETTINGS_WRITE_LOCK`)와 메모 게이트(`settings::MEMO_LOCK`)는 `AppState` 밖에 있다. 이들 게이트 안에서는 `AppState` 락을 획득하지 않는다. 설정 게이트는 SQLite 초기 연결 gate를 뒤에 취할 수 있고, DB 초기화와 transaction은 `AppState` 락이나 설정 게이트를 역으로 획득하지 않는다([ADR-0299](../adr/0299-portable-settings-and-local-sqlite-state.md)). 실제 runtime reconcile은 설정 저장이 끝나 게이트를 놓은 뒤 수행한다. 메모 게이트는 기존 leaf 규칙을 유지한다.

terminal-output session 내부에서 둘 이상의 세부 락을 중첩할 때는 `per-terminal protocol gate → session runtime → output ring → desktop flow` 순서를 따른다. retirement처럼 일부 락을 건너뛰는 경로도 남은 락의 상대 순서는 유지한다.

poison recovery도 이 순서를 바꾸지 않는다. discard helper는 역순 획득이나 상위 registry 재진입을 허용하지 않으며, 잠재적으로 blocking인 PTY `terminate()`는 모든 AppState guard를 놓은 뒤 실행한다.

**콜백 내 락**: PTY 콜백 등 비동기 콜백에서는 독립적으로 락을 획득한다. 호출자의 락을 전달하지 않는다.

### 14.4 상수 관리

**`constants.rs`에 중앙화**: Tauri 이벤트명, 환경변수명, 타임아웃, 버퍼 크기 등 모든 매직 값을 `constants.rs`에 정의한다.

```rust
// ❌ 금지 — 문자열 리터럴 직접 사용
app.emit("terminal-cwd-changed", payload);
env.push(("LX_ENDPOINT_FILE".to_string(), path));

// ✅ 사용
use crate::constants::*;
app.emit(EVENT_TERMINAL_CWD_CHANGED, payload);
env.push((ENV_LX_ENDPOINT_FILE.to_string(), path));
```

**예외**: 해당 모듈에서만 사용되는 내부 상수는 모듈 내에 정의해도 된다.

### 14.5 코딩 스타일

**네이밍**:
- 모듈/파일: `snake_case` (Rust 표준)
- 구조체/enum: `PascalCase`
- 함수/변수: `snake_case`
- 상수: `SCREAMING_SNAKE_CASE`

**Serde 규칙**:
- 프론트엔드와 교환하는 모든 타입에 `#[serde(rename_all = "camelCase")]` 적용
- Option 필드에 `#[serde(skip_serializing_if = "Option::is_none")]`
- 기본값이 있는 필드에 `#[serde(default)]` 또는 `#[serde(default = "fn_name")]`

**플랫폼 분기**: `#[cfg(target_os = "windows")]` / `#[cfg(not(target_os = "windows"))]`를 사용한다. 긴 플랫폼별 코드는 별도 함수로 추출하고 `cfg` 어트리뷰트를 함수 수준에 적용한다.

**프로세스 실행**: `std::process::Command::new()` 대신 반드시 `crate::process::headless_command()`를 사용한다. (Windows 콘솔 창 깜빡임 방지) laymux가 띄우는 파이프 기반 `wsl.exe` 실행(probe·helper·`--list`·usage app-server, Windows에서 첫 프로그램이 WSL 클라이언트인 issue reporter gh prefix)은 `crate::process::headless_wsl_command()`만 쓴다. lifted WSL(`HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Lxss\MSI` `InstallLocation`)이 있으면 그 `wsl.exe`를 `DETACHED_PROCESS`로 직접 띄워 콘솔을 만들지 않고, 없으면 inbox 런처를 `headless_command`로 띄운다. inbox 런처는 콘솔 없이 띄우면 클라이언트에 보이는 콘솔을 새로 붙이고 리다이렉트한 출력을 잃는다. 소스 가드 테스트가 `headless_command("wsl.exe")` 호출 형식의 재유입을 막는다(다른 형식까지 보증하지는 않는다). PTY pane의 WSL 셸은 대상이 아니다([ADR-0334](../adr/0334-console-less-wsl-runs.md)). inbox 런처로 해석되고(`crate::process::wsl_client_is_inbox()`) `initial_execution_host == Wsl`인 터미널 세션이 열려 있으면 `get_legacy_wsl_notice` IPC가 `true`를 돌려주고, 데스크톱은 좌하단 `LegacyWslNotice`로 `wsl --update` 설치를 권한다. 닫으면 그 실행 동안만 숨기며 콘솔 누수 감지·차단은 하지 않는다([ADR-0337](../adr/0337-legacy-wsl-client-warning.md)). 게스트 에이전트 프로세스 스캔과 Codex 진단은 직접 실행하지 않고 `AppState.wsl_guest_snapshots`(`wsl_probe::snapshot`)의 공유 run으로만 요청하며, 호출자는 `GuestObservation`으로 신선도를 밝힌다. 세션 영속·종료 확인처럼 관측이 저장·파괴 결정을 바꾸는 경로는 `StartedAfter`, 표시 폴링만 `Reusable`이다([ADR-0335](../adr/0335-shared-wsl-guest-observations.md)). 예외: Windows PTY 데몬 기동(`pty_daemon/launcher.rs` `windows_spawn`)은 handle 상속을 끄기 위해 `CreateProcessW`(`bInheritHandles = FALSE`, `CREATE_NO_WINDOW`)를 직접 호출한다. std `Command`는 상속을 끌 수 없어 오래 사는 데몬이 GUI의 pipe 끝을 쥐게 된다([ADR-0300](../adr/0300-detached-pty-daemon-core.md)). WebView 복구의 다음 GUI 기동(`webview_recovery/relaunch.rs`)도 같은 이유로 `CreateProcessW`(`bInheritHandles = FALSE`)를 직접 호출한다. 상속하면 다음 GUI가 이전 GUI의 Automation listen 소켓을 쥐어 포트를 잡지 못한다([ADR-0336](../adr/0336-webview2-process-failure-gui-restart.md)).

**로깅**: `eprintln!()` 대신 `tracing` 매크로를 사용한다.
```rust
// ❌ 금지
eprintln!("[claude-session] PID tree match failed: {e}");

// ✅ 사용
tracing::warn!(terminal_id, error = %e, "PID tree match failed, using CWD fallback");
```

### 14.6 Tauri Command 패턴

**반환 타입**: 모든 `#[tauri::command]`는 `Result<T, String>`을 반환한다. 내부에서 `AppError`를 사용하되, Tauri 경계에서 `String`으로 변환한다.

**State 접근**: `State<Arc<AppState>>`로 받는다. 커맨드 함수는 얇은 진입점으로, 핵심 로직은 `&AppState`를 받는 내부 함수로 분리하여 테스트 가능하게 한다.

```rust
// Tauri command — 얇은 진입점
#[tauri::command]
pub fn get_terminal_summaries(
    terminal_ids: Vec<String>,
    state: State<Arc<AppState>>,
) -> Result<Vec<TerminalSummaryResponse>, String> {
    get_terminal_summaries_inner(&terminal_ids, &state)
        .map_err(|e| e.to_string())
}

// 내부 함수 — 테스트 가능
pub fn get_terminal_summaries_inner(
    terminal_ids: &[String],
    state: &AppState,
) -> Result<Vec<TerminalSummaryResponse>, AppError> { ... }
```

**실행 컨텍스트**: 커맨드 본문이 파일시스템·프로세스 spawn·시스템 자원 열거(폰트·포트 등)에 닿으면 `#[tauri::command(async)]` 로 선언한다. sync 함수에 붙인 plain `#[tauri::command]` 는 `tauri-macros` 에서 `ExecutionContext::Blocking` 이라 본문이 앱의 main/event-loop 스레드에서 인라인 실행되고, 느린 대상(UNC·네트워크 경로, 차가운 `wsl.exe`, `netstat`)이 그대로 창 정지가 된다. `(async)` 는 sync 함수를 `sync_threadpool` 로 보내며 `invoke` 계약은 그대로다. 인메모리 상태만 만지는 커맨드와 터미널 입력/프로토콜 쓰기처럼 IPC 도착 순서가 곧 직렬화인 커맨드는 plain 으로 남긴다. 예외로 세션 체크포인트가 응답을 기다리는 `get_terminal_cwds` 는 인메모리 조회지만 `(async)` 다 — 터미널 카탈로그 락은 다른 스레드의 프로세스 열거 구간에서도 잡히고, 메인 스레드가 그 락에 묶이면 체크포인트 요청 이벤트 전달까지 멈춘다 ([ADR-0411](../adr/0411-bounded-checkpoint-waits.md)). 이 선택은 런타임에 관측되지 않으므로 `commands::main_thread_io` 의 표가 소스에서 어트리뷰트를 고정한다 — 커맨드를 추가·개명하면 표도 갱신한다 (ADR-0202).

**xterm binary mouse 입력**: desktop 전용 `write_terminal_binary_input(id, generation, data: number[])`은 xterm 6.0.0 DEFAULT mouse `onBinary`의 `CSI M Pb Px Py`를 문자열 UTF-8 경계 없이 전달한다([ADR-0216](../adr/0216-xterm-legacy-mouse-binary-input-boundary.md)). UI는 각 code unit이 `0x00..0xff`인지 검사하고 Rust는 정확한 6바이트 형식, current PTY generation과 Local human-control owner를 다시 검증한다. command는 입력 IPC/FIFO 순서를 유지하는 plain command이며 Automation/Remote API에는 노출하지 않는다. Linux는 payload의 모든 바이트를 보존하고, Windows는 UTF-8인 ConPTY 경계에서 바뀌는 `0x80..0xff` payload를 enqueue 전에 거부한다. 실패는 재시도하지 않는 human-input delivery failure이며 SGR `onData`, protocol reply, replay와 최근 사용자 입력 모델에는 영향을 주지 않는다.

**메인 스레드 직렬화에 기대지 않기**: threadpool 로 옮긴 커맨드는 동시에 실행될 수 있다. 같은 파일을 쓰는 경로는 명시적 게이트가 필요하다 — settings.json 은 `SETTINGS_WRITE_LOCK` 으로 직렬화하고 임시 파일 + `fs::rename` 으로 교체한다(이 게이트는 AppState 락을 획득하지 않는다 — DB 초기 연결 gate만 뒤에 취할 수 있다). pane 별 출력 캐시나 창 지오메트리처럼 파일당 writer 가 하나인 경로는 게이트를 두지 않는다.

**`pub use` 재수출**: `commands/mod.rs`는 서브모듈을 `pub use *`로 재수출하여, `lib.rs`의 `generate_handler![]` 매크로가 `commands::function_name`으로 참조할 수 있게 한다. 서브모듈 분할 시에도 외부 인터페이스는 변하지 않는다.

### 14.7 Automation API 패턴

**핸들러 분류**:
- **Backend-only**: AppState를 직접 조작 (터미널 write/output, 헬스체크)
- **Frontend-bridge**: Tauri 이벤트로 프론트엔드에 위임 후 oneshot 채널로 응답 수신

**응답 헬퍼**: `ok_json()`, `err_json()`, `ok_json_data()` 헬퍼를 사용하여 응답 형식을 통일한다.

**라우트 등록**: `REGISTERED_ROUTES` 상수와 `build_router()`의 라우트가 1:1 대응해야 한다. e2e 테스트로 이 일치를 검증한다.

### 14.8 테스트 전략

**단위 테스트**: 각 모듈 파일 하단의 `#[cfg(test)] mod tests` 블록에 작성한다. 모듈이 분할되면 테스트도 해당 모듈로 이동한다.

**e2e 테스트**: `src-tauri/tests/` 디렉토리에 작성한다. Settings round-trip, 터미널 상태, 클립보드 등 통합 시나리오를 검증한다.

**테스트 격리**: `tempfile::tempdir()`로 파일시스템 테스트를 격리한다. 전역 상태에 의존하는 테스트는 `#[serial_test::serial]`을 사용한다.

**Rust strict lint 게이트**: Rust 변경을 PR로 보내기 전 `src-tauri/`에서
`cargo clippy --workspace --all-targets -- -D warnings`를 실행한다. `--all-targets`는
라이브러리뿐 아니라 unit/integration test target의 lint 부채도 같은 게이트에 포함하며, 일반
`cargo clippy` 성공은 이를 대체하지 않는다. 불가피한 `#[allow(clippy::...)]`는 crate나 모듈
전체가 아니라 최소 항목에만 붙이고, 해당 위치에 구조 변경보다 예외가 적합한 구체적 이유를
남긴다. 현재 GitHub Actions는 release build만 수행하므로 이 명령은 로컬 PR 검증 의무다.
향후 일반 PR CI를 추가할 때 Rust lint job도 동일 명령을 사용하며 target 축소나 warning 허용으로
완화하지 않는다.

---

## 15. UI 코드 설계 원칙

퀵 터미널은 다음 생성부터 terminal.quickTerminalProfile(빈 문자열이면 현재 프로필, 없으면 기본 프로필)과 terminal.quickTerminalInheritCwd(기본 true)를 적용한다. 직접 고른 프로필이 우선한다.

[ADR-0409](../adr/0409-quick-terminal-daemon-handoff.md)에 따라 Tauri `create_terminal_session`의 `quickExit` 채널은 프로필 시작 명령을 생략하고 실제 자식 종료 코드를 전달한다. 데몬 연결이 끊겼을 때는 종료로 보고하지 않고 출력 재연결 시 채널을 유지한다. 선택 인자 `resumeQuick: true`는 이 채널과 함께 사용하며 같은 퀵 ID·프로필의 분리된 데몬 세션에만 붙는다. 대상이 없거나 채택에 실패하면 생성 없이 실패한다. 일반 생성과 재결합 모두 업데이트 대상은 실제 PTY 소유권으로 판단한다.

### 분할·stack 프로필 설정 (ADR-0361)

분할 CWD에는 별도 `terminal.useMainWorktreeCwdOnSplit: boolean`(기본 true, 적용 `nextUse`)이 있다([ADR-0363](../adr/0363-split-stack-main-worktree-cwd.md)). `create_terminal_session`의 선택적 `inheritCwdFromProfile`은 원본 프로필 이름이며, 분할·stack의 일회성 CWD 요청에서만 전달한다. Rust는 해당 프로필의 Git 환경에서 linked worktree의 원본과 같은 하위 경로(없으면 원본 루트)를 선택한다. 원본·비저장소·조회 실패·SSH는 원래 CWD를 유지한다. 표식 없는 명시 CWD와 복원·재시작은 변환하지 않는다. 새 설정은 기존 프로필 상속 토글과 독립이다.

`terminal.inheritProfileOnSplit: boolean`은 기본 true이며 설정 화면의 터미널 > 일반에서 편집한다. Rust serde와 UI snapshot은 필드 누락 시 true로 보완하고 명시 false는 유지한다. MCP 설정 스키마의 적용 시점은 `nextUse`이다. 가로·세로 분할과 stack에서 원본 활성 터미널 레이어의 실행 중 프로필(없으면 저장된 프로필)을 선택한다. 프로필 이름만 선택하며 세션과 pane별 override를 복사하지 않는다. CWD 시드는 기존 ADR-0140 경로로 옵션과 독립이다. UI에서 끄면 EmptyView, Automation split·stack과 Remote stack은 기존 계약대로 터미널을 만든다. Automation의 명시 view·profile·cwd가 우선하며 Remote stack은 슬롯 활성 레이어가 달라도 선택한 터미널을 기준으로 한다. Remote에서 끄면 기본 프로필 터미널과 선택 터미널 CWD를 사용한다. [ADR-0361](../adr/0361-split-stack-inherit-terminal-profile.md).

### 15.1 스타일링

| 규칙 | 설명 |
|------|------|
| CSS 변수 우선 | 모든 공통 값(색상, 간격, 반경, 폰트 크기, hover overlay)은 `index.css` `:root`에 CSS 변수로 정의한다. 하드코딩된 매직 넘버를 직접 사용하지 않는다. |
| Tailwind + CSS 변수 하이브리드 | 레이아웃(flex, grid, spacing)은 Tailwind 유틸리티 클래스, 테마 의존 값(색상, 배경)은 `style={{ }}` 내 CSS 변수로 지정한다. |
| 인라인 스타일 제한 | 인라인 `style`은 CSS 변수 참조, 동적 계산값, 조건부 스타일에만 사용한다. 정적 값은 Tailwind 클래스 또는 CSS 클래스를 사용한다. |
| `color-mix()` 금지 | html2canvas가 파싱하지 못해 스크린샷 API가 깨진다. `var(--accent-50)` 등 사전 정의된 CSS 변수를 사용한다. 상대 색상 문법(`rgb(from …)`)도 같은 이유로 금지다. |
| 색상은 색상 코드로 | 손으로 적는 색상은 `#rrggbb`, 반투명은 8자리 `#rrggbbaa` 로만 쓴다. `rgb()`/`rgba()` 채널 표기는 쓰지 않는다 — 알파는 `round(a * 255)` 로 양자화한 한 바이트다. ([ADR-0112](../adr/0112-hex-color-code-authoring.md)) |
| **각진 모서리가 기본** | laymux 는 각진 UI 를 채용한다. 새 표면·요소는 모서리 반경 없이 그리는 것을 기본값으로 하고, 둥글릴 때만 이유가 있어야 한다. |

#### 각진 디자인

터미널 IDE 의 밀도 높은 격자와 어울리도록 **모서리는 각지게** 유지한다. 이는 취향이 아니라 제품의 시각적 정체성이므로 새 컴포넌트가 임의로 부드러운 모서리를 들여오지 않는다.

- 모바일 터치 선택 핸들과 드래그 확대경은 사용자가 요청한 플랫폼 선택 affordance를 따르므로 물방울·둥근 렌즈 형태를 예외로 둔다.
- 기본은 반경 0 이다. 사용량 막대, 위젯 표면, 상태 줄처럼 정보를 조밀하게 늘어놓는 요소는 반경을 주지 않는다.
- 반경이 정말 필요하면 `--radius-sm`(2px)·`--radius-md`(3px)·`--radius-lg`(6px) 토큰만 쓴다. 숫자 하드코딩(`borderRadius: 2`)은 금지다 — 토큰을 안 쓴 값은 나중에 정체성을 조정할 때 잡히지 않는다.
- `--radius-lg` 는 모달처럼 배경에서 확실히 떠 있어야 하는 큰 표면에 한정한다. 버튼·칩·막대에는 쓰지 않는다.

### 15.2 호버/인터랙션

- `onMouseEnter`/`onMouseLeave`에서 `e.currentTarget.style.background`를 직접 조작하지 않는다.
- CSS 호버 클래스(`.hover-bg`, `.hover-bg-strong` 등)를 사용한다.
- 상태 기반 스타일(active, selected 등)은 조건부 className 또는 CSS 변수로 처리한다.

### 15.3 공유 컴포넌트

- **액션 버튼은 `components/ui/Button`으로 그린다**([ADR-0192](../adr/0192-standard-action-button-and-disabled-affordance.md)). `variant`는 `primary`(그 화면이 권하는 단 하나의 동작 — 채워진 accent 배경)와 `secondary`(나머지 전부) 둘이며, 변종·hover·`:active`·`:disabled`는 `index.css`의 `.ui-btn`/`.ui-btn-primary`/`.ui-btn-secondary`가 소유한다. 인라인 스타일에 `cursor: "pointer"`를 쓰지 않는다 — 그렇게 쓰면 `disabled`에서도 클릭 가능해 보인다.
- **비활성 컨트롤은 이유를 포인터 자리에서 말한다.** 비활성으로 만드는 쪽이 i18n 이유 문자열을 함께 계산해 `title`로 준다(예: 업데이트 확인 버튼의 상태 미도착·dev 빌드 게이트·진행 중 3갈래). 별도 문단의 설명은 유지하되 유일한 통로로 쓰지 않으며, 이유를 만들 수 없는 컨트롤은 비활성이 아니라 숨긴다.
- **앱을 떠나는 버튼은 external-link 아이콘을 단다.** OS 브라우저로 클릭을 넘기는 버튼은 `ExternalLinkIcon`과 "브라우저에서 엽니다" `title`을 함께 쓴다.
- **범용 애플리케이션 아이콘은 Lucide로 통일한다**([ADR-0205](../adr/0205-lucide-application-icon-source.md), [ADR-0210](../adr/0210-remote-lucide-icon-boundary.md)). 데스크톱 호출부는 `lucide-react`를 직접 import하지 않고 `components/ui/icons.tsx`의 공용 아이콘을 사용하며, Remote 호출부는 vanilla `lucide`를 직접 import하거나 SVG path를 복사하지 않고 `ui/src/remote/remote-icons.js`를 사용한다. 두 진입점이 기본 크기·선 굵기·`currentColor`·장식 아이콘 접근성 속성을 동일하게 소유한다. pane 명령 상태의 문자열 값은 계산·절전 억제·Automation/Remote 호환 계약으로 유지하되 각 최종 렌더링 경계에서 Lucide `Hourglass`·`Check`·`X`·`Ban`·`Circle`·`Minus`·`Dot`·`CircleAlert`로 변환한다([ADR-0341](../adr/0341-task-result-glyphs-and-powershell-interrupt.md)). 레이아웃 미니맵처럼 입력 데이터에 따라 그려지는 SVG, Remote terminal keycap label·단위·제품 고유 데이터 시각화만 예외이며, dock 위치 토글처럼 Lucide가 의미를 그대로 제공하는 정적 도식은 예외가 아니다.
- 재사용 가능한 UI 요소(Modal, FormControls, Separator 등)는 `components/ui/`에 배치한다.
- **설정 화면은 `components/views/settings/SettingsLayout.tsx`의 공통 컴포넌트로 조립한다.** `SettingsPageTitle`(페이지 제목) → `SettingsGroup`(그룹 제목 + 설정 목록) → `SettingsField`(개별 설정 행) / `SettingsToggleField`(불리언 설정 — 상태 문구 + 스위치; 체크박스는 다중 선택 목록용)를 쓴다. `SettingsField`의 `layout="inline"`은 라벨·설명을 한 텍스트 블록으로 묶고 컨트롤을 오른쪽에 가운데 정렬하며, `layout="stack"`은 그 아래에 전폭 컨트롤을 배치한다(목록·명령줄·여백 격자용). 작은 입력 묶음은 `SettingsInlineFields`/`SettingsMiniField`를 쓴다. 섹션별로 행·카드·입력 폭을 직접 만들지 않으며 스타일과 반응형 배치는 `index.css`의 `.settings-*`가 소유한다. 내비게이션은 `SettingsNavigation.tsx`가 표시만 담당하고 선택·프로필 동작·설정 draft는 기존 `SettingsView`가 소유한다.
- **3곳 이상** 동일 패턴이 반복되면 공통 컴포넌트로 추출한다.
- 새 View 추가 시 기존 공유 컴포넌트를 우선 검토하고, 없으면 인라인으로 작성 후 반복이 확인되면 추출한다.

### 15.4 컴포넌트 설계

프로덕션 UI의 정적 import 청크는 500 KiB 예산을 유지한다. `ui/src/build/chunk-groups.ts`는 Settings·GitHub와 같은 기존 분리 방식으로 `TerminalView.tsx`도 `terminal-view` 청크에 둔다. 정적 import와 모듈 평가 순서는 유지하며, 의존성을 재귀 흡수하거나 런타임 상태 소유권을 바꾸지 않는다. 실제 번들 검증은 `production-bundle.test.ts`가 담당한다.

파일 항목의 표시 규칙은 `ui/src/lib/file-kind-icon.ts`를 PC·Remote가 함께 import한다([ADR-0205](../adr/0205-lucide-application-icon-source.md), [ADR-0210](../adr/0210-remote-lucide-icon-boundary.md) 직접 적용). 탐색기·FileViewer 내부 탐색기·압축파일 목록은 `FolderUp`/`Folder`/`Link`/`File`을 13px로 표시한다. 아이콘과 이름 모두 디렉터리(상위 폴더·디렉터리 링크 포함)는 `--accent`, 파일 링크는 `--green`, 일반 파일은 `--text-primary`를 쓴다. PC의 선택된 포커스 행은 기존 선택 대비색을 아이콘과 이름에 함께 적용한다. React의 `FileKindIcon`과 Remote의 Lucide DOM 경계는 같은 매핑·크기를 소비하고, Remote 생성 번들 드리프트 검사에는 이 공용 모듈도 포함한다.

- View 내부의 로컬 서브 컴포넌트(`BarBtn`, `Sep` 등)는 같은 파일 내에 정의한다. 단, 2개 이상의 파일에서 사용되면 공유 모듈로 승격한다.
- Props에 `data-testid`를 전달할 수 있도록 `testId` prop을 지원한다.
- 스타일 상수(높이, 반경 등)는 컴포넌트 파일 상단에 `const`로 선언하되, CSS 변수로 정의된 토큰이 있으면 그것을 사용한다.
- **Pane 포커스 전환은 컴포넌트가 조립하지 않는다**([ADR-0081](../adr/0081-pane-focus-transition-single-owner.md)). workspace/grid/dock의 raw state SoT는 각 Zustand store에 두되, 둘 이상의 store를 함께 바꾸는 workspace pane·dock pane 전환은 `lib/workspace-transition.ts`만 소유한다. UI 이벤트, 키보드, Automation/Remote adapter와 공유 navigation은 이 액션을 호출하고 `setActiveWorkspace`·`setFocusedDock`·`setFocusedPane` 조합을 직접 만들지 않는다.

### 15.5 키보드 단축키 설계 원칙

**기능 구현에 키 조합을 하드코딩하지 않는다.** 단축키는 사용자가 언제든 재바인딩할 수 있으므로, 기능 코드에서 특정 키 조합(예: `e.ctrlKey && e.key === 'c'`)을 직접 검사하면 커스터마이징이 불가능해진다.

| 규칙 | 설명 |
|------|------|
| 이벤트/액션 기반 설계 | 기능은 **액션(이벤트)에 반응**하도록 구현한다. 키 입력 → 액션 변환은 중앙 키바인딩 시스템(`useKeyboardShortcuts`, `lx-shortcuts`)이 담당한다. |
| 컴포넌트 내 `e.key` 직접 검사 금지 | `onKeyDown`에서 `e.ctrlKey && e.key === 'x'` 같은 수정자+키 조합을 직접 검사하지 않는다. 네비게이션 키(`ArrowUp/Down`, `Enter`, `Escape`, `Tab`)만 컴포넌트 내에서 허용한다. |
| 새 단축키 추가 시 | `settings.json`의 `keybindings` 배열에 기본값을 등록하고, 키바인딩 시스템에서 액션을 디스패치한다. 컴포넌트는 그 액션만 구독한다. |
| 모든 단축키는 오버라이드 가능 | 모든 단축키는 `settings.json`의 `keybindings`에서 사용자가 재바인딩할 수 있어야 한다. 새 단축키 추가 시 **SettingsView의 Keybindings UI에도 반드시 반영**한다 (`defaultKeybindings` 배열 + 표시 라벨). Settings UI에 나타나지 않는 단축키는 존재하지 않는 것과 같다. |

#### 키바인딩 vs 시스템 이벤트 구분

입력을 처리할 때 **키바인딩**과 **시스템 이벤트**를 구분한다. 두 가지는 설계 경로가 완전히 다르다.

| 구분 | 키바인딩 | 시스템 이벤트 |
|------|---------|-------------|
| 결정 주체 | 사용자 (오버라이드 가능) | OS (오버라이드 대상 아님) |
| 구현 | `keybinding-registry` + `matchesKeybinding()` | 브라우저 이벤트 리스너 (`copy`, `paste` 등) |
| Settings UI | 반드시 표시 | 표시하지 않음 |
| 예시 | `Ctrl+Enter` 이슈 제출, `Ctrl+Alt+N` 새 워크스페이스 | 복사(`copy` event), 붙여넣기(`paste` event) |

```typescript
// ❌ 금지 — 키 조합으로 시스템 동작 감지
if (e.ctrlKey && e.key === "v") { smartPaste(); }
if (e.ctrlKey && e.key === "c") { copySelectedPaths(); }

// ✅ 시스템 이벤트 — OS가 트리거하는 이벤트를 리슨
container.addEventListener("paste", (e) => { smartPaste(); });
container.addEventListener("copy", (e) => { copySelectedPaths(); });

// ✅ 키바인딩 — 레지스트리에 등록, Settings UI에 반영
if (matchesKeybinding(e, "issueReporter.submit")) { handleSubmit(); }
```

##### Remote 페이지 적용 범위

Direct Remote 페이지도 이 원칙을 따른다. 기본 조합과 매칭 규칙은 PC와 Remote가 함께 쓰는 순수 모듈 `ui/src/lib/keybinding-core.ts`에 있고, 사용자 재정의는 PC `settings.json` `keybindings` 한 벌이 navigation payload로 Remote에 전달된다. 기본 활성 Remote Nav 방향키는 기기 전용 `remote-keyboard.js` 레지스트리·설정 UI의 보조키 선택이 먼저 처리한다([ADR-0273](../adr/0273-remote-physical-keyboard-and-navigation-keys.md), §13.4). 이를 끄면 PC 공유 방향키로 돌아가며, 나머지 액션은 계속 PC에서 재바인딩한다. 입력 조건이 다른 Composer 전송·줄바꿈만 `composer.pc.*`와 `composer.remote.*`로 나눈다([ADR-0269](../adr/0269-remote-physical-keyboard-shortcuts.md)). Ctrl 또는 Alt 조합에서 `e.key`가 영문·숫자가 아니면, 그 입력이 문자를 치는 게 아닐 때만 물리 키 `e.code`(`KeyL`, `Digit1`)로 다시 맞춘다 — 아직 문자가 없는 키(`Dead`·`Process` 등), 한글 IME 자모, Ctrl 단독 조합(러시아어 Ctrl+С)이 그렇다. Windows AltGr(Ctrl+Alt로 보고됨, 예: 독일어 `{`)와 Mac Option 문자(예: 독일어 `@`)는 사용자가 치는 문자이므로 맞추지 않는다([ADR-0272](../adr/0272-physical-key-fallback-never-takes-typed-text.md)). 영문·숫자 `e.key`는 그대로 우선해 Dvorak 같은 배열의 뜻을 지킨다. Remote의 터미널에 친 Ctrl+영문·숫자 한 글자는 PC 터미널과 같이 IDE 액션이 바인딩돼 있어도 셸이 받는다(터미널 전용 zoom 제외). 조합은 Meta(Cmd/Win)를 표현할 수 없으므로 Meta를 누른 이벤트는 어떤 바인딩과도 맞지 않는다(Cmd+Alt+화살표는 브라우저 탭 전환으로 남는다). 이 보강은 PC에도 같다.

##### 예외: 터미널 copy/paste는 키바인딩으로 통합

터미널(xterm.js)에서는 전통적으로 Linux 환경에서 `Ctrl+Shift+C`/`Ctrl+Shift+V`를
복사/붙여넣기로 쓰는 관행이 있어, 복사/붙여넣기도 **키바인딩으로 재바인딩할 수
있어야 한다**. 따라서 터미널은 시스템 `copy`/`paste` 이벤트 리스너를 두지 않고,
`terminal.copy` / `terminal.paste` 키바인딩 한 경로로 통합한다.

- `terminal.copy`/`terminal.paste`를 키바인딩 레지스트리에 등록(기본 `Ctrl+C`/`Ctrl+V`).
- `attachCustomKeyEventHandler`에서 `matchesKeybinding("terminal.copy/paste")`로
  감지하여 `smartPaste`/`clipboardWriteText`를 직접 호출한다 — 기본값/오버라이드
  구분 없이 동일 경로.
- `Ctrl+C`는 선택 영역이 없을 때만 xterm에 위임해 SIGINT를 그대로 전달한다(선택 상태로만
  판단, 키 조합을 하드코딩하지 않음).
- 우클릭 경로(`handleContextMenu`)도 같은 헬퍼(`runTerminalPaste`)를 재사용한다.
- **다중 파일 붙여넣기 (#325):** 클립보드에 파일이 여러 개(CF_HDROP)면 Rust
  `smart_paste`가 `SmartPasteResult.paths`로 전체 경로 목록(WSL 프로파일이면 경로
  변환 적용)을 반환하고, 프론트(`formatPastePaths`)가
  `paste.pathSeparator`("space" 기본 | "newline" | "comma" |
  "semicolon") 구분자로 연결한다. `paste.pathQuote`가 켜져 있으면 각
  경로를 큰따옴표로 감싼다(공백 포함 경로 대응). 두 설정 모두 Settings UI
  Paste 섹션에 노출된다.
- 이 예외는 터미널에 한정한다. 파일 탐색기 등 다른 컴포넌트의 copy/paste는 여전히
  시스템 이벤트 전용이다.

### 15.6 앱 전용 관측과 공통 작업 정책

[ADR-0250](../adr/0250-terminal-task-state-and-notification-transitions.md)에 따라 앱별 핸들러는 메시지 포맷·기존 타이틀 해석·clear 입력(`/clear` 또는 셸 설정값)의 어댑터다. 최종 표시·알림·절전·clear 보호는 `terminal-task.ts`와 공통 전이 구독자가 소유한다. 워크스페이스 Ctrl+L은 기존 방송 동작을 유지한다.

`get_codex_turn_states`는 인자 없이 `Record<terminalId, { generation, sessionId?, selectionKey?, turnId?, state }>`를 반환한다. `state`는 `running | completed | failed | interrupted | idle | unknown`이고 정확 귀속·읽기 실패는 unknown이다. 프로세스별 selectionKey는 호출자가 합성하거나 재사용하지 않는다. blocking I/O는 Tauri threadpool에서 실행하며 전후 generation을 검증한다. Windows·Linux·WSL 파일 경로와 /review 부모 턴 경계는 ADR-0248·0249를 그대로 따른다. 프론트 조회 실패는 직전 상태를 지우지 않고 지연으로 처리한다.

`get_agent_session_states`는 `claudeTerminalIds`, `grokTerminalIds`를 받아 `Record<terminalId, { generation, sessionId, status, result?, turnId? }>`를 반환한다([ADR-0321](../adr/0321-agent-session-record-fills-unconfirmed-task.md), [ADR-0356](../adr/0356-grok-hook-task-state-and-safe-clear.md)). `status`는 `running | idle | waiting | ended`, `result`는 ended의 `success | interrupted`다. Grok 완료의 `turnId`는 기록의 `prompt_id`다. 세션 귀속이나 기록을 확인하지 못한 터미널은 결과에 없다. blocking I/O는 Tauri threadpool에서 실행하며 전후 generation을 검증한다.

`begin_claude_turns`는 `requests: { terminalId, key }[]`를 받아 기준점을 기록한 요청만 같은 모양으로 돌려준다([ADR-0340](../adr/0340-claude-transcript-turn-result.md)). 기준점은 현재 generation과 Claude 세션 귀속으로 찾은 대화 기록의 길이다. 파일이 아직 없으면(세션 첫 요청 전) 파일 시작을 기준점으로 두고 조회 때 다시 찾는다. 귀속 실패·디렉터리 읽기 실패·중복 일치는 기록하지 않는다. 같은 키의 재요청은 처음 기준점을 유지한 채 기록됐다고 답한다. `get_claude_turn_results`는 같은 요청을 받아 `{ terminalId, key, outcome }[]`를 반환한다. `outcome`은 `pending | success | failure | interrupted | unknown`이다. 기준점이 없거나 generation이 바뀐 요청은 결과에 없다. 기준점 때 연 파일 핸들로만 읽으며, 확정하면 핸들과 누적 기록을 해제하고 확정 결과만 남겨 같은 키의 재조회에 다시 답한다. 닫히거나 generation이 바뀐 terminal의 키, 마지막 조회 뒤 60초가 지난 키는 호출마다 버린다. 레지스트리는 terminal당 최근 4개 키만 두는 leaf mutex이며 AppState 락을 잡은 채 취하지 않는다. 두 명령 모두 Tauri threadpool에서 실행한다.

정상 Codex 응답은 6초 지연 후에도 구독·pane·앱·제출 입력·generation 검사를 통과하면 반영한다([ADR-0255](../adr/0255-codex-delayed-observation-recovery.md)). 지연 기준은 결과 폐기 기한이 아니며, 실제 오류·unknown과 영구 미응답에는 기존 보호가 유지된다. 확인된 `idle`의 아이콘은 출력과 관계없이 대시다([ADR-0254](../adr/0254-confirmed-idle-before-output-activity.md)).

**이벤트 계약**: 기존 `command-status`의 command/exitCode 메타데이터와 별도로 OSC 133 lifecycle 발행에는 `phase: start | end | prompt`와 `generation`이 있다. D 결과를 읽지 못하면 exitCode를 생략한다. D의 데이터는 `종료 코드[;옵션...]`이며 첫 칸이 정수일 때만 종료 코드다. 옵션 `lx=interrupted`(laymux PowerShell 통합이 Ctrl+C로 멈춘 명령에 보냄)가 있으면 exitCode 없이 `result: "interrupted"`를 싣는다([ADR-0341](../adr/0341-task-result-glyphs-and-powershell-interrupt.md)). title 이벤트에는 `generation`과 `appSession`(기존 process detection epoch)이 추가되며, 이전 generation/낡은 activity sequence의 작업 관측은 수락하지 않는다. 출력 활동 이벤트는 frame/volume만 발행하고 타이틀로 출력 활동 타이머를 갱신하지 않는다.

PowerShell의 PSReadLine 통합은 [ADR-0262](../adr/0262-powershell-command-lifecycle.md)에 따라 이 기존 C/D/A 경로를 사용한다. `exitCode`는 PowerShell 파이프라인의 성공 여부(0/1)이며, 중단·결과 미관측은 생략한다. PSReadLine이 없거나 제한 언어 모드인 PowerShell은 OSC 7만 제공하고 작업 lifecycle은 미확인으로 남긴다. reader 래핑은 `FullLanguage`에서만 설치한다. ADR-0373에 따라 C 다음에 OSC 133 E로 PSReadLine의 실제 제출 명령을 전달한다. C0/C1을 공백으로 정규화한 최대 16,384 UTF-16 단위의 표시 사본이며 실행 원문은 유지한다. Rust의 기존 command-status.command 계약을 사용하고 endpoint/이벤트 필드를 추가하지 않는다.

현재 generation은 output attach가 확정한다. generation이 미확정인 instance의 lifecycle/title 이벤트는 처리하지 않고 보류하며, attach 후 일치하는 generation만 수신 순서대로 적용한다. 이벤트 자체로 현재 generation을 시딩하지 않는다. instance 제거 또는 구독 종료 시 보류 이벤트를 폐기한다.

**메모리 모델**: terminal instance의 `taskObservation`은 source·taskId·sequence·state·선택적 result·입력 해소 여부·타이틀 만료 시간을 담는다. `task`는 공통 계산 결과와 마지막 유효 관측 시각·알림 전이 번호를 보관한다. 입력 관측은 `kind: input`으로 구분하며 다른 source/taskId는 거부한다. live 작업·관측 상태와 중복 제거 이력은 세션 파일에 영속하지 않는다. ADR-0371의 로컬 SQLite uiState.terminalDisplayContexts는 표시 전용 stale 이력이며 제어 정책에 사용하지 않는다. 마지막 제출 입력도 이 로컬 표시 이력에 보존하고 상태 재확인은 입력을 갱신하지 않는다. 표시 메시지는 상태 마커를 담지 않는다.

`deferredTaskInput`은 Codex 종료 뒤 제출 경계(source·이전 taskId·inputAt)와 선택적 보류 입력 관측을 보관하는 메모리 전용 어댑터 입력이다. 새 턴 확인 전에는 기존 task를 변경하지 않으며, 같은 source의 새 running 턴에 한 번 재귀속한 뒤 소모한다. 표시/정책 소비자는 이 버퍼를 입력 대기 상태로 읽지 않는다.

**외부 투영**: Desktop·Automation terminals.list·Remote selectorStatus는 다음 필드를 공유한다.

| 필드 | 값 |
| --- | --- |
| taskState | idle / running / waiting / ended, 미확인이면 생략 |
| taskResult | success / failure / interrupted, 관측한 종료 결과만 포함 |
| observation | confirmed / unknown / stale |
| outputActive | 독립 출력 활동 boolean |
| icon, color, label, text | 표시 호환 필드와 접근성 문구; 정책의 입력이 아님 |

[ADR-0251](../adr/0251-single-terminal-status-icon.md)·[ADR-0254](../adr/0254-confirmed-idle-before-output-activity.md)에 따라 Desktop과 Remote는 `task-status-glyph.ts`로 다섯 아이콘 중 하나만 선택한다. 작업 없음·입력 대기·진행·종료 결과가 출력보다 우선하며, 작업 미확인에서만 출력 활동을 모래시계로 표현한다. 지연·출력 보조 배지와 상태 툴팁은 없고 미확인 알림 테두리는 유지한다. 내부 필드와 알림·절전·clear 정책은 바꾸지 않는다. 기존 REST/MCP 조회 경로의 확장이며 인증·포트·제어 endpoint는 바꾸지 않는다.

핸들러별 메시지 포맷은 `claude/codex/grok.statusMessageMode/statusMessageDelimiter`를 유지한다. 테스트는 앱 어댑터의 파싱·메시지/clear 입력과 공통 상태·알림/정책을 각각 검증한다. 표시 조합과 신호별 제한은 [data-flow.md §9](./data-flow.md)에 둔다.

### 종료·업데이트 진행 계약 (ADR-0264)

명시적 pane·정상 앱 종료는 [ADR-0364](../adr/0364-graceful-terminal-close-before-pty-hangup.md)에 따라 PTY를 끊기 전에 foreground 작업에 정상 종료를 요청한다. Linux/WSL은 SIGTERM, Windows는 해당 PTY 전용 콘솔에만 연결한 별도 helper의 CTRL_C_EVENT를 사용한다. GUI가 이 단계를 소유하므로 이전 daemon에 재연결한 경우에도 적용된다. 최대 12초 후 기존 teardown으로 진행하며, 업데이트·WebView 복구 handoff에서는 이 단계를 건너뛴다. Docker detached 자원이나 공유 서버의 수명은 관리하지 않는다. 내부 `--terminal-close-console <pid> <creation-time>` helper는 Tauri 초기화 전에 실행하고 PID 생성 시각이 다르면 신호를 보내지 않는다.

`UpdateStatus.operation`은 idle/checking/downloading/preparing/installing이다. `preparation`은 nullable `{stage: handoff|checkpoint|caching, completed, total: number|null, warning: string|null, activity?}`이다. 소유권 확정 전에는 null이고, 전부 데몬이면 `handoff` 진행률로 변경된 기록 수를 표시한다. 그 외에는 `checkpoint → caching` 순서다. 업데이트는 터미널을 인터럽트하지 않으므로 종료 설정(`exit`)을 싣지 않는다([ADR-0314](../adr/0314-update-never-interrupts-terminals.md)). Tauri `report_app_update_preparation(requestId,progress)`는 native request가 pending이고 update가 preparing일 때만 수락한다. 기존 Remote GET `/remote/v1/update`는 같은 진행 정보를 포함한 snapshot을 반환한다. 설치 요청은 기존 active controller lease를 유지한다.

[ADR-0404](../adr/0404-update-progress-activity.md)의 표시 전용 `activity`는 `{action: observe|recheck|write|partial|outputs|cleanup|display, pane?: {number, workspace?, dock?}}`이다. `outputs`에서 실행 중인 쓰기 대상의 공간 순서 번호와 워크스페이스 이름(최대 80자) 또는 독 위치(`left|right|top|bottom`)를 보낸다. 매핑하지 못하면 위치를 생략한다. `completed`와 `total`은 기존 처리 건수여서 같은 pane을 가리키는 여러 등록 키가 각각 한 건일 수 있다. 새 필드 없이도 기존 단계와 진행률이 유효하다.

Dev POST `/api/v1/ui/lifecycle`는 `{action:"open"}`으로 실제 업데이트 모달을 열고, `{action:"close"}`로 preview를 해제한다. `{kind:"close"|"update",stage:"ready"|"downloading"|"handoff"|"checkpoint"|"interrupting"|"settling"|"caching"|"installing"|"closing",completed?,total?,cleanup?,error?}`는 지정한 진행 상태의 preview를 표시한다. `handoff`는 update에만 쓴다. `interrupting`·`settling`과 `cleanup`은 close에만 적용되며 update preview에 주면 거부한다. preview는 실제 정리나 설치를 수행하지 않고 동일한 컴포넌트를 렌더한다. `action: request-close | cancel-close | confirm-close`는 실제 PC 창 닫기와 확인을 제어한다(§10, ADR-0372). Rust debug gate와 frontend DEV gate를 모두 적용한다.

Dev POST `/api/v1/dev/update-handoff`는 설치기 없이 업데이트 인계(ADR-0308)를 실행한다. `{mode:"installer"}`는 설치 직전 teardown(`release_installer_file_locks`)을 실행한 뒤 `process::exit(0)`으로 끝나고, `{mode:"restart"}`는 인계를 표시한 뒤 `app.restart()`를 부른다. `installer`·`restart`는 설치 뒤의 경로만 실행하고 응답(202) 직후 프로세스가 끝난다. `{mode:"prepare"}`는 실제 설치 준비 함수의 입력 fence/drain → native checkpoint 요청 → 데몬 전용 증분 인계 또는 기존 전체 저장 → ACK를 실행한다(ADR-0323·0403). 200 응답의 `result`는 `{checkpointCommitId,preparation}`이며 마지막 인계 또는 캐시 진행 상태를 포함한다. 검증이 소유한 fence와 직전 업데이트 snapshot은 성공·실패 뒤 복구하고 설치하거나 종료하지 않는다. 다른 종료·업데이트·입력 fence가 진행 중이면 409로 거절하며 HTTP 호출자가 끊겨도 시작한 준비는 끝낸 뒤 해제한다. release는 모든 모드에서 403이다.

Dev POST `/api/v1/ui/key`는 `{key,ctrl?,alt?,shift?}`로 포커스된 요소에서 `keydown` 하나를 발생시켜, 실제 키 입력과 같은 터미널 패스스루 → 문서 단축키 경로를 자율 검증 루프에서 재현한다(OS 키 주입이 불가능한 비대화형 세션 대비). 응답은 `{dispatched,defaultPrevented,target}`이다. Rust debug gate와 frontend DEV gate를 모두 적용한다.

Dev 전용 GET `/api/v1/dev/activity-metrics`는 실제 native OS snapshot 횟수, 배포판/프로브별 guest 실행 횟수와 최근 대상 검사 목록을 반환한다. release에서는 403이다. 입력·설정·프로세스를 변경하지 않는다.

### 에이전트 상태 재확인 (ADR-0358)

호스트는 workspace/pane 진입·재선택, PTY 준비, foreground 복귀에서 대상 ID만 `request_terminal_activity_refresh({ids})`로 요청한다([ADR-0362](../adr/0362-hook-driven-activity-fallback.md)). 60초 전체 재조회·전량 재발행과 3초 전체 생존 검사는 없다. 250ms 메모리 확인 뒤 domain별 요청을 합치고 실제 검사 사이를 최소 2초 띄운다. 정상 훅 외의 대상만 120~150초에 분산 fallback한다. 일반 턴/기록/훅 조회는 새 OS/guest scan을 시작하지 않는다. `HookStateSnapshot.verifiedAtMs` 외의 기존 응답은 유지한다. Remote는 호스트의 동일한 상태·clear 정책을 사용한다.

기존 terminal activity tagged union은 `unknown | shell | running | interactiveApp`이다. 버퍼/lifecycle 근거가 없는 activity는 `{type:"unknown"}`이며 agent 부재만으로 shell을 반환하지 않는다. unknown은 자동 CWD·MCP shell 실행·clear를 허용하지 않는다. 제목의 앱 종료/리셋만으로 frontend shell을 만들지 않고 OSC 133 또는 backend 판정을 기다린다.

`command-status`는 선택적인 `activitySequence`를 포함한다. 제목·command/lifecycle 발행 뒤 해당 PTY callback의 관측 sequence가 증가하며, 재판정은 activity 값이 같아도 새 관측이 있던 pane만 보정한다. 미확인으로 보류한 관측은 정상 복구 때까지 소비하지 않는다. frontend는 낡은 activity 변경을 거절하지만 command metadata/task 관측은 별도로 처리한다. 앱 내부의 자식 명령은 현재 앱 소유권을 바꾸지 않는다.

Codex 턴 조회는 프로세스 선택 키가 없는 경우에 한해 현재 PTY 세대의 live 관리 제목 UUID/축약 UUID와 실제 프로세스의 Codex 홈 안의 유일한 최상위 rollout을 대조할 수 있다. backend가 `title:<generation>:<revision>` 선택 키를 발급하고 파일 I/O 전후 제목·세대를 검증한다. 훅 메모리·resume 요청이 없어도 사용할 수 있으나 저장된 복원 ID만으로는 사용할 수 없다. 중복·보조 스레드·손상·충돌은 미확인으로 유지한다. 일반/종료 checkpoint에는 적용하지 않는다([ADR-0358](../adr/0358-agent-task-state-entry-and-periodic-recovery.md)).

상태 복구의 프로세스 선택 내부 결과는 증거 부재와 명시적 차단을 구분한다. 미완료 전환·종료 loop·복수 최상위 후보·검증 거부는 제목 fallback으로 덮지 않는다. 외부 응답은 기존 unknown을 유지한다(ADR-0358, ADR-0258·0267 불변식 유지).

### 에이전트 상태·clear 보완 (ADR-0355)

검증된 `HookStateSnapshot`은 선택적인 CLI `turnId`를 포함한다. Codex 종료 결과는 같은 generation·session ID·turn ID의 확정된 rollout 결과만 합친다. 유휴·종료 입력 권한은 실제 귀속 증거의 6초 lease를 사용하고, 진행·입력 대기 phase는 60초 기한을 사용한다. 이후 마지막 훅 상태를 stale로 표시하며 캐시 읽기로 신선도를 연장하지 않는다. `CommandStatus.outputActivityFallback=false`는 Claude·Codex 및 ADR-0356이 추가한 Grok의 원시 출력 활동을 작업 표시 근거에서 제외한다. Desktop·Remote는 같은 값을 사용하고 원시 `outputActive`를 보존한다.

`POST /api/v1/panes/{paneId}/clear` 및 Remote clear는 Claude·Codex·Grok에서 interrupt 후 남은 기한 안에서 idle 관찰을 기다리고 현재 화면의 지원하는 텍스트 입력창을 확인한다. 과거 응답·초안 문구는 모드 판정에서 제외하고 footer 앞의 모든 연속 행을 검사한다. Grok은 둥근 테두리와 입력 prompt, 취소·확인 footer를 검사한다. 초안을 제한된 Backspace/Delete 배치로 삭제하고 180ms 동안 빈 입력창을 확인한 뒤 제출한다. 최대 32회·3초이며 bridge hard deadline을 우선한다. 지원하지 않는 화면·미확인 작업·세대 교체·삭제 실패는 기존 `failed` 배열로 반환하고 `/clear`를 제출하지 않는다.

화면 근거는 실제 PTY geometry로 파싱하는 rendererless checkpoint 미러의 현재 viewport이며 PC visible 격자를 사용하지 않는다([ADR-0382](../adr/0382-agent-clear-pty-grid-inspection.md)). Worker/inline `inspect`는 수락한 출력 FIFO 뒤에서 viewport와 generation·sequence를 반환한다. 판독 전후 대상·작업 상태·deadline과 generation을 확인하며, 미러 부재·실패·재구성 불가에 visible inspector로 대체하지 않는다. 이 내부 판독 계약은 기존 REST/Remote 응답 shape와 Rust 입력 권한을 바꾸지 않는다.

리모트 등에서 실제 PTY가 27~39열이면 Claude는 입력창 위아래 경계선이 전체 폭을 채워야 한다. Codex는 입력창과 상태줄 사이의 빈 행을 확인하고 상태줄 바로 다음 행에만 알려진 단축키 안내나 경고를 허용한다. 확인·취소 안내는 자동 줄바꿈을 이어서 판독한다. 27열 미만과 Grok의 40열 미만 화면에서는 지우기 입력을 보내지 않는다.

- `begin_agent_clear({id,generation,remoteLeaseId?})`는 현재 입력 소유권·PTY 세대와 요청 이후의 해당 대상 에이전트 생존 귀속을 검증하고 `{generation,inputRevision}`을 반환한다. 검증 중 다른 입력이나 세대 변경은 거부한다. 표시의 오래된 positive는 이 입력 허가의 근거가 아니다([ADR-0362](../adr/0362-hook-driven-activity-fallback.md)).
- PTY별 `input_enqueue_gate`는 revision 비교·증가와 FIFO enqueue를 직렬화하는 leaf mutex다. human-control 게이트 밖의 Automation·MCP 직접 쓰기도 공유하며 이 게이트 안에서는 AppState 락이나 물리 I/O 완료를 기다리지 않는다. clear의 입력 receipt는 이 게이트 안에서 자신의 enqueue 직후 읽는다.
- `agent_clear_input({id,expected,step,remainingMs,remoteLeaseId?})`는 고정된 `deleteDraft`(Backspace/Delete 128쌍) 또는 `submitClear`(`/clear`의 bracketed-paste 인코딩과 별도 CR)만 허용한다. 기존 human-control enqueue 게이트 안에서 `expected.inputRevision`을 현재 PTY revision과 비교한 뒤 같은 FIFO에 enqueue하며 자신의 쓰기로 증가한 revision을 반환한다. 완료를 기다린 뒤 revision을 다시 읽어 다른 입력을 흡수하지 않는다. Local·Remote·Automation의 중간 입력·Remote lease 변경·기한 초과는 후속 쓰기를 거부한다. 물리 I/O 실패는 기존 quarantine·소유권 barrier 처리를 공유한다.

### Grok 훅과 턴 완료 (ADR-0356)

훅 provider는 `claude | codex | grok`이다. Grok의 기본 루트는 `GROK_HOME` 또는 사용자 홈 `.grok`이며 `hooks/laymux.json`과 `laymux-hooks` helper를 선택 설치·갱신·제거한다. 사용자·Claude·Cursor 호환 훅은 보존한다. Settings Grok에도 같은 훅 설치·상태 선택 UI와 native/WSL 환경 선택을 제공하고 갱신·미설치 알림도 Grok을 구분한다. `grok.stateDetection`은 기본 heuristic이고 hooks 선택은 live다.

Grok 관리 훅 제한은 루트의 `config.toml`·`managed_config.toml`·`requirements.toml`, Unix의 `/etc/grok` 관리 파일과 Linux `/etc/claude-code/managed-settings.json` 또는 macOS `/Library/Application Support/ClaudeCode/managed-settings.json`을 읽어 합산한다. `allow_managed_hooks_only`·`allowManagedHooksOnly` 중 어느 pin이든 false 이외 값이면 비활성으로 보고하며 정책 파일을 수정하지 않는다.

helper는 Grok `sessionId`, `promptId`, `toolName`, `notificationType`을 공통 식별자에 사상하며 본문·인자·응답은 전송하지 않는다. `StopFailure`·`StopCancelled`는 명시적 실패·중단이고 `Stop`만으로는 종료를 확정하지 않는다. `get_agent_session_states`의 선택적 `turnId`는 Grok `turn_completed.prompt_id`다. 현재 generation·정확한 session ID·턴이 훅과 같을 때만 완료 표시와 결과를 결합한다. Grok 기록은 훅 모드에서 1초마다 확인하며 제목·출력량은 완료 증거가 아니다. CLI 세션 귀속·환경·설치 검증과 기존 lease는 유지한다.

### 훅 설정의 에이전트 설치 확인 (ADR-0357)

Settings의 명시적 환경별 조회는 `manage_agent_hooks({request:{provider,operation:"agent-status",distro,configDir:null}})`로 CLI 설치 여부를 먼저 확인한다. 기존 Automation hook 관리 경로도 같은 연산을 제공한다. 응답은 `{status:installed|missing|unknown,detail?}`다. Windows는 프로세스 PATH 및 사용자 `.local/bin`·`.bun/bin`·AppData npm·WinGet Links를, Linux·WSL은 해당 환경의 로그인 `sh` PATH 및 `.local/bin`·`.npm-global/bin`·`.bun/bin`을 확인한다. CLI를 실행하거나 설정 폴더로 설치 여부를 추정하지 않는다. WSL은 headless launcher와 8초 제한을 사용하며 성공한 명시적 부재 응답만 missing이다. 권한·실행·timeout·응답 형식 오류는 unknown이다.

installed일 때 기존 훅 status를 조회한다. missing은 에이전트 이름·설치 후 재확인을 표시하고, unknown은 확인 불가·진단을 표시한다. 두 경우 훅 설치 버튼을 비활성화한다. 환경 전환·재확인은 재검사하며 이전 응답은 폐기한다. 이 연산은 훅 설치 캐시·자동 검사·작업 상태·설정 파일을 변경하지 않는다.

dev 전용 `POST /api/v1/ui/agent-hooks/environment`의 `{environment:"native"|"wsl:<distribution>"}`는 열린 Settings 훅 패널에서 기존 선택지로 전환하고 같은 change 이벤트 경로로 재검사한다. 미마운트·비활성·없는 선택지는 거부한다. Rust debug와 frontend DEV gate로 release에서는 차단하며 설치·설정 저장을 실행하지 않는다. 이 경로와 기존 Settings 열기·navigate·screenshot을 조합해 환경별 안내를 자율 검증한다.


### 마지막 입력의 clear 경계 (ADR-0373)

표시 문맥 version 1에는 선택적 `lastInputClearedAt: number`를 포함한다. 기존 데몬 opaque 문맥과 로컬 SQLite checkpoint를 그대로 사용하며 마지막 입력 계산은 이 경계 이하 시각의 `lastUserInput`/`lastCommand`를 제외한다. 복원 병합은 큰 경계를 보존하고 새 제출은 경계보다 큰 시각을 기록한다. 명시적 Ctrl+L·clear/cls/Clear-Host·/clear 제출과 기존 pane/workspace clear의 성공 경로가 공통 표시 초기화를 수행한다. 실패/skip·일반 PTY 화면 지우기는 초기화하지 않는다. 활동별 실제 clear 입력과 권한·busy 정책, REST/Remote 응답 shape는 유지한다. 셸 명령 본문 없는 시작/종료 이벤트는 기존 본문의 제출 시각을 갱신하지 않는다. 임의 TUI 자동완성은 관측 계약이 없어 정확성을 보장하지 않는다.

[ADR-0387](../adr/0387-remote-direct-clear-display-history.md)의 Remote raw 쓰기가 명시적 clear를 관측하면 호스트는 main WebView에 내부 `terminal-display-cleared` 이벤트를 보낸다. payload는 `{terminalId, generation, submittedAt, discardDraft}`이며 입력 시각은 호스트 Unix 밀리초다. 데스크톱은 같은 PTY 세대의 더 오래된 표시만 지운다.


**에이전트 제출 본문 보정(ADR-0373).** 기존 `get_agent_session_states`는 선택적 `inputTerminalIds`를 받아 해당 Claude/Grok 응답에 `submittedInput?: {text:string,timestamp:string}`을 포함한다. 사용자 제출 뒤 15초 동안만 요청하며 이미 귀속된 파일의 마지막 1 MiB를 읽고 텍스트 앞 2048 code point를 반환한다. Claude는 실제 user의 문자열/텍스트 블록을, Grok은 같은 promptIndex의 user_message_chunk를 사용한다. tool_result·메타·sidechain·요약·미완성/손상/불일치는 제외한다. `get_codex_turn_states`도 같은 선택적 본문을 기존 증분 reader의 user_message 또는 item_completed/UserMessage에서 얻는다. 새 OS/WSL probe는 없다. 프론트는 generation·task/input/clear 경계를 확인하고 제출 이전·clear 이전·미래 5초 초과 기록을 거절한다. 실제 제출 문자열만 보정하며 제출 시각·작업 권위·상태를 바꾸지 않는다. 입력 보정 때문에 추가된 조회에는 기존 상태 적용 권한을 부여하지 않아 확정된 제목 작업을 오래된 idle 기록으로 종료하지 않는다. 본문은 로그에 남기지 않는다. 기록을 읽을 수 없거나 지원하지 않는 TUI는 기존 입력 조립을 유지한다.


ADR-0373의 입력 보정은 런타임 `lastInputSubmissionAt`으로 성공한 Enter를 문자열 유무와 별개로 추적한다. 이력/Tab으로 채운 입력의 기록도 이 경계와 비교하며, 빈 Enter는 실제 본문이 확인되기 전에는 표시·작업을 만들지 않는다. 이 제출 경계와 실제 초안 폐기를 알리는 `inputDraftResetRevision`은 영속하지 않는다. Ctrl+L/workspace clear는 조립 초안을 보존하고 pane의 실제 clear만 초안을 폐기한다. 지연 clear 완료는 그사이 새 사용자 제출과 새 OSC 명령을 모두 보호하며 자신이 제출한 설정 clear 명령의 본문만 예외로 허용한다.
