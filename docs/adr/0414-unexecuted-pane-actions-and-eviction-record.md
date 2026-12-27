# 0414. 실행되지 못한 pane 동작과 그 원인이 되는 터미널 회수를 진단 기록에 남긴다

- Status: Accepted
- Date: 2026-12-27
- Source: 사용자 신고(Remote에서 pane 닫기가 `hidden terminal eviction is in progress`로 자주 거절된다, 클리어 버튼이 자주 듣지 않는다), [API 계약](../architecture/api-contracts.md), [데이터 흐름](../architecture/data-flow.md)
- 관계: [ADR-0412](0412-app-diagnostic-log-and-export.md)의 `app.jsonl`에 줄을 더한다. [ADR-0231](0231-hidden-eviction-target-scoped-input-admission.md), [ADR-0365](0365-navigation-admission-during-hidden-eviction.md), [ADR-0389](0389-scope-pane-creation-to-eviction-targets.md)가 정한 승인 범위와 [ADR-0158](0158-activity-aware-single-pane-clear.md)의 클리어 판정은 바꾸지 않는다. [ADR-0411](0411-bounded-checkpoint-waits.md)의 `checkpoint.jsonl`은 그대로 둔다.

## Context

Remote에서 pane 닫기를 누르면 `hidden terminal eviction is in progress`가 자주 뜨고, 클리어 버튼이 자주 듣지 않는다는 신고가 있다. 둘 다 터미널의 상태를 확인한 뒤 실행하는 동작이다. 왜 실행되지 않았는지 가릴 자료가 앱에 남지 않는다.

Remote·Automation·MCP의 동작은 한 길로 프런트엔드에 간다. 그 길에서 동작은 세 군데에서 멈춘다.

- **승인.** 숨김 자동 종료나 다시 시작이 터미널을 닫는 동안(회수)에는 세션을 바꾸는 동작을 409로 거절한다. 대상이 겹치지 않아도 거절한다. 입력([ADR-0231](0231-hidden-eviction-target-scoped-input-admission.md)), 탐색([ADR-0365](0365-navigation-admission-during-hidden-eviction.md)), pane 생성([ADR-0389](0389-scope-pane-creation-to-eviction-targets.md))만 범위를 좁혔다. pane 닫기와 클리어는 그대로다.
- **응답 기한.** 프런트엔드가 5초 안에 답하지 않으면 504다. 동작은 늦게 실행됐을 수도 있다.
- **프런트엔드의 판단.** 프런트엔드가 받아서 스스로 거절하면 `success:false`다. 클리어는 터미널의 준비 여부, activity, 작업 상태, 그 관측이 얼마나 새것인지를 읽고 보낼지 정한다. 건너뛴 클리어는 성공 응답에 사유 한 단어만 싣는다.

호출자는 문구 하나를 받는다. Remote 화면의 문구는 다음 동작에 지워진다.

회수는 대상에 표시를 걸고, 진행 중인 입력이 빠지기를 기다리고(최대 16초), 프런트엔드 체크포인트를 받고(최대 20초), PTY를 닫는다. 그 사이 내내 승인이 닫혀 있다. 실패한 숨김 회수는 프런트엔드가 5초마다 다시 요청한다. 기다리는 간격을 늘리지 않고, 횟수의 끝도 없다. 회수가 얼마나 자주, 얼마나 오래 돌고 어느 단계에서 실패했는지는 남지 않는다. 체크포인트 단계의 실패만 `checkpoint.jsonl`에 5분에 한 줄 남는다.

범위는 기록이다. 닫기와 클리어의 승인 범위를 좁히는 일, 실패한 회수의 재시도 간격을 바꾸는 일은 다루지 않는다. 그 수정은 이 기록으로 원인을 확인한 뒤 따로 정한다.

## Decision

**실행되지 못한 브리지 동작, 터미널 회수의 시도, 터미널을 건드리지 않은 클리어의 판정 근거를 `app.jsonl`에 남긴다.**

- **실행되지 못한 동작.** 프런트엔드 브리지가 `action` 요청의 결과를 보고 남긴다. 조회와 실행된 동작은 남기지 않는다.

  | 문구 | 멈춘 곳 |
  |---|---|
  | `bridge action was refused` | 승인(409). 프런트엔드에 닿지 않았다 |
  | `bridge action did not complete` | 그 밖의 오류. 5초 안에 답이 없었거나(504) 전달하지 못했다. `status`를 싣는다 |
  | `bridge action failed in the frontend` | 프런트엔드가 `success:false`로 답했다 |

  줄마다 `action`(`대상.메서드`, 예: `panes.closeById`), `subject`, `error`(300자), `waited_ms`를 싣는다. `subject`는 매개변수의 `paneId`, `terminalId`, `workspaceId`, `id` 가운데 처음 있는 문자열이다(64자). 없으면 싣지 않는다.

  앞의 두 문구는 기록하는 때에 돌고 있는 회수를 함께 싣는다. `eviction_reason`(`eviction`은 숨김 자동 종료, `restart`는 다시 시작), `eviction_phase`(`drain|checkpoint|close`), `eviction_ms`(그 회수가 시작한 뒤로 지난 시간), `eviction_targets`(대상 수), `eviction_failures`(그 앞까지 이어진 숨김 회수의 실패 수)다. 도는 회수가 없으면 싣지 않는다.

- **표면마다 대상이 다르다.** `laymux::action::remote`, `laymux::action::automation`, `laymux::action::mcp`다. 기록 한도는 대상과 호출 위치로 센다. 에이전트가 같은 동작을 되풀이해 실패해도 사람이 Remote에서 누른 동작의 줄이 그 한도에 밀리지 않는다.

- **회수의 시도.** 승인을 닫은 시도마다 `laymux::eviction` 대상으로 한 줄을 남긴다. 닫을 PTY가 없어 승인을 닫지 않은 요청은 남기지 않는다.
  - 터미널을 하나라도 닫았으면 정보 줄 `terminal eviction finished`다. `reason`, `targets`, `terminals`(대상 ID, 앞의 8개), `closed`, `kept`(닫지 못해 남은 수), `drain_ms`, `checkpoint_ms`, `close_ms`, `total_ms`를 싣는다.
  - 닫은 것이 없으면 경고 줄 `terminal eviction failed`다. 멈춘 단계 `stage`와 `error`(300자), 지난 단계까지의 시간을 싣는다. `stage`는 `busy`(다른 회수나 종료가 이미 돌고 있었다), `drain`, `target`(다시 시작할 터미널이 그사이 바뀌었다), `checkpoint`, `close`다.
  - `refused`는 그 회수가 돌려보낸 승인 요청의 수다. 거절한 브리지 동작과 데스크톱 명령, 회수가 끝나기를 기다린 pane 생성과 PTY 시작을 요청마다 한 번씩 센다.

- **숨김 회수의 되풀이되는 실패는 접는다.** 첫 실패는 남긴다. 같은 단계의 실패가 이어지면 5분에 한 줄만 남기고, 단계가 달라지면 바로 남긴다. 줄은 `failures`(이어진 실패 수), `failing_ms`(첫 실패부터 지난 시간), `suppressed`(남기지 않은 수)를 싣는다. 회수가 끝나면 그 줄이 `after_failures`, `failing_ms`, `suppressed`를 싣고 연속 실패를 지운다. 다시 시작은 사용자가 요청한 한 번이다. 매번 남기고 연속 실패에 넣지 않는다.

- **클리어의 판정 근거.** 프런트엔드의 pane 클리어가 건너뛰거나 실패하면 `console.warn`으로 남긴다. [ADR-0412](0412-app-diagnostic-log-and-export.md)의 길로 `frontend` 대상에 들어간다. 다 된 클리어는 남기지 않는다.
  - 건너뜀: `[pane clear] skipped: <사유>`와 `<pane ID> (remote|local, policy <busyPolicy>): <근거>`.
  - 실패: `[pane clear] failed`와 `<pane ID> (…): <오류>; judged: <판정 때의 근거>; now: <지금의 근거>`.
  - 근거는 판정이 읽는 값이다. `ready`, `activity`(종류와 앱 이름), `task`, `observation`(작업 상태 관측의 확실함), `output`(출력이 흐르는지), 셸이면 `liveness`, 작업 상태를 관측한 때와 훅을 확인한 때가 몇 초 전인지를 적는다.
  - 워크스페이스 클리어는 아무것도 지우지 못했거나 일부를 건너뛰었을 때 `[workspace clear] …` 줄을 남긴다. 데스크톱, Remote, Automation 어디서 요청했든 남긴다.

- **프런트엔드의 숨김 자동 종료는 같은 실패를 한 번만 남긴다.** 회수 요청이 실패할 때마다 찍던 경고를, 사유가 달라질 때와 회수가 온전히 끝난 뒤의 첫 실패에만 찍는다.

- **싣지 않는 것.** 터미널의 입력과 출력, 경로는 싣지 않는다. ID는 앱이 만든 pane, terminal, workspace ID다.

- **기록이 동작을 바꾸지 않는다.** 응답과 승인의 결과는 이전과 같다. 기록은 응답이 정해진 뒤에 남긴다.

## Alternatives Considered

- **거절 문구에 사유를 더 싣는다.** 호출자가 받는 문구가 길어질 뿐 앱에는 남지 않는다. Remote 화면의 문구는 곧 지워지고, 신고는 그 뒤에 온다. 문구는 Automation과 MCP 호출자가 읽는 계약이기도 하다.
- **모든 동작을 남긴다.** 에이전트는 동작을 초에 여러 번 부른다. 1 MiB 파일이 실행된 동작으로 찬다. 가릴 것은 실행되지 못한 동작이다.
- **표면을 필드로만 구분한다.** 대상이 하나면 한도도 하나다. 에이전트의 되풀이되는 실패가 1분 20건을 다 쓰면 사람이 누른 동작이 남지 않는다.
- **회수의 실패를 `checkpoint.jsonl`에 더한다.** 그 파일은 체크포인트 요청의 기록이다. 입력이 빠지기를 기다리다 실패한 회수, 닫기에서 실패한 회수는 체크포인트 요청이 아니다. 동작의 거절과 회수를 한 파일에서 시간순으로 읽어야 둘을 잇는다.
- **회수의 실패를 시도마다 남긴다.** 5초마다 다시 시도하므로 한 시간에 700줄이 넘는다. 호출 지점의 일반 한도(1분 20건)는 1분 12건을 막지 못한다.
- **클리어의 판정을 호스트가 응답을 보고 남긴다.** 응답에는 사유의 이름만 있다. 관측한 때와 관측의 확실함은 프런트엔드의 상태에만 있다.
- **데스크톱 명령의 거절도 한 줄씩 남긴다.** 승인을 받는 지점이 명령마다 흩어져 있다. 데스크톱 화면은 실패한 명령을 콘솔 경고로 남기므로 이미 `frontend` 대상에 들어간다. 규모는 회수 줄의 `refused`로 본다.
- **닫기와 클리어의 승인 범위를 먼저 좁힌다.** 왜 회수가 자주 도는지 확인하지 못했다. 범위를 좁혀도 회수가 계속 실패하고 있다면 그 원인은 남는다. 범위를 좁히는 일은 [ADR-0231](0231-hidden-eviction-target-scoped-input-admission.md)과 [ADR-0389](0389-scope-pane-creation-to-eviction-targets.md)처럼 동작마다 회수와 겹칠 때의 안전을 따져야 한다.

## Consequences

- 눌렀는데 안 됐다는 신고에서 줄 하나가 어느 동작이 어디서 멈췄는지 말한다. `bridge action was refused`의 `eviction_*`가 그때 돌던 회수를, `terminal eviction failed`의 `stage`, `error`, `terminals`가 그 회수가 왜 끝나지 못하는지를 말한다. 건너뛴 클리어는 판정이 읽은 값이 남으므로 판정이 옳았는지, 상태 관측이 낡았는지를 가른다.
- 개발 빌드에서 유휴 셸 하나로 잰 값(2026-12-27)이다. 온전한 회수는 승인을 약 1초 닫는다. 체크포인트의 귀속 조회를 5초씩 늦추면 한 번의 시도가 승인을 15초 닫고 실패한 뒤 5초 뒤에 다시 시작해, 31초 가운데 26초가 닫혀 있었다. 귀속 조회가 곧바로 실패하게 하면 시도는 0.2초 만에 끝나고 5초마다 되풀이돼, 1초마다 보낸 동작 60건 가운데 1건만 거절됐다. 그렇게 이어진 17번의 실패는 첫 실패의 줄과 회복한 줄, 두 줄로 남았다. 거절이 잦으려면 회수가 느리게 실패해야 한다.
- `eviction_*`는 기록하는 때의 회수다. 409는 거절과 기록 사이가 짧다. 504는 5초를 기다린 뒤이므로 요청 때 돌던 회수가 끝났으면 비어 있고, 그사이 시작한 다른 회수일 수도 있다.
- `bridge action did not complete`는 실행되지 않았다는 뜻이 아니다. 프런트엔드가 기한 뒤에 실행했을 수 있다.
- Remote 화면이 보내지 않은 누름은 남지 않는다. 버튼이 꺼져 있었거나, 제어권이 없었거나, 앞선 탐색을 기다리던 누름은 호스트에 닿지 않는다. 제어권이 낡은 요청은 호스트에 닿아도 브리지에 오기 전에 거절되므로 남지 않는다.
- 데스크톱 명령이 승인에서 거절된 일은 한 줄씩 남지 않는다. 회수 줄의 `refused`에 수로만 든다. 이 수에는 거절되지 않고 기다렸다가 통과한 pane 생성과 PTY 시작도 든다.
- 클리어의 줄은 프런트엔드 기록의 한도(같은 문구 1분 5건)를 따른다. 같은 문구인지는 사유와 근거의 앞부분으로 가르고 pane ID와 숫자는 같은 것으로 친다. 같은 사유와 같은 모양의 근거로 건너뛴 클리어는 pane이 달라도 1분에 5건까지 남는다.
- 프런트엔드의 숨김 자동 종료가 남기던 실패 경고가 줄어든다. 시도마다의 단계와 시간은 호스트의 회수 줄이 싣는다.
- 회수의 연속 실패는 앱 프로세스의 메모리에만 있다. 앱을 다시 시작하면 처음부터 센다.
- 이 기록이 든 버전부터 쌓인다. 그 전의 거절은 남아 있지 않다.
- 재검토 조건: 기록에서 회수가 거절의 원인으로 확인되면, 닫기와 클리어의 승인을 대상 터미널로 좁히는 결정과 실패한 회수의 재시도 간격을 늘리는 결정을 따로 쓴다. 건너뛴 클리어의 근거에서 낡은 관측이 되풀이되면 그 관측의 갱신을 따로 다룬다.
