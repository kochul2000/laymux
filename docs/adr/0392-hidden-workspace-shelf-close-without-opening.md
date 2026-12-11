# 0392. 숨긴 워크스페이스는 보관함과 MCP에서 열지 않고 닫는다 (0035 확장)

- Status: Accepted
- Date: 2026-12-10
- Source: 사용자 요구(숨긴 워크스페이스를 열어보지 않고 그대로 삭제, 되돌림 유지) · [ADR-0035](0035-workspace-only-shelf-per-pane-hide-toggle.md) · [ADR-0354](0354-workspace-close-undo-grace-period.md) · [data-flow.md §9](../architecture/data-flow.md)
- 관계: ADR-0035의 보관함 행 action 집합을 확장한다. ADR-0354의 닫기 유예 계약을 새 컨트롤에 그대로 적용한다.

## Context

ADR-0035의 숨김 보관함은 hidden workspace를 "다시 표시하고 열기"와 "표시만" 두 경로로만 다룬다. 더 이상 필요 없는 숨긴 workspace를 없애려면 먼저 다시 표시해 목록에 돌려놓고, 그 행의 X로 닫아야 한다. 이 과정에서 workspace가 잠시 목록에 나타나고, 열기 경로를 쓰면 활성 workspace와 focus까지 바뀐다. 사용자는 숨긴 workspace를 열어보지 않고 바로 삭제하되 실수는 기존처럼 되돌릴 수 있기를 원한다.

MCP에도 같은 공백이 있다. `delete_workspace`는 Automation의 즉시 제거(`workspaces.remove`)라 되돌릴 수 없고, ADR-0354의 유예 닫기·복원은 REST와 Remote에만 있다. `list_workspaces`는 어떤 workspace가 숨겨졌는지 알려 주지 않아 에이전트가 숨긴 workspace를 골라 낼 수도 없다.

비목표: Remote의 Hidden workspaces 하위 화면, REST·Remote 경로 변경, hidden raw state 저장 형식, 닫기 유예 시간과 타이머 소유권.

## Decision

보관함의 각 hidden workspace 행에 "열지 않고 닫기" 버튼을 두고, 이 버튼은 숨김 상태를 건드리지 않은 채 ADR-0354의 `requestWorkspaceClose`를 호출한다.

- 버튼은 휴지통 아이콘과 danger hover 색을 쓴다. 보관함 헤더의 X(보관함 닫기)와 시각적으로 구분하고, 대상 이름이 들어간 접근성 이름을 갖는다.
- 한 번 활성화로 호스트 닫기 유예를 시작한다. ADR-0354와 같이 사전 두 번 확인 대신 selector 하단의 닫기 토스트 복원이 실수를 되돌린다. `confirmDestructiveActions` 설정과 무관하다.
- 활성 workspace를 바꾸지 않고, workspace를 다시 표시하지 않는다. 대기 중 workspace는 기존 규칙대로 보관함·chip 개수·목록·이동 후보에서 빠진다.
- `hiddenWorkspaceIds`는 대기 동안 유지한다. 복원은 대기만 취소하므로 workspace는 숨긴 상태 그대로 보관함에 돌아온다. 유예가 만료되면 기존 `removeWorkspace`가 제거하고 `useHiddenItemsCoordinator`가 stale hidden ID를 정리한다.
- 포커스는 다른 행 action과 같은 규칙을 따른다. 다음 hidden 행으로 옮기고, 마지막 행이면 workspace 컨트롤로 옮긴다.
- MCP는 release·dev 공통 도구 `close_workspace`(`workspaces.requestClose`)와 `restore_workspace_close`(`workspaces.restoreClose`)를 제공한다. 둘은 REST `/api/v1/workspaces/{id}/close`·`restore-close`와 같은 bridge action이며 데스크톱 토스트와 같은 대기 목록을 공유한다. 성공하면 REST와 같은 `workspace-state-changed` 이벤트를 내보내 `workspace://` 리소스 구독자에게 알린다. `delete_workspace`는 즉시 제거 계약을 유지하고 설명에 복원 불가를 명시한다.
- bridge `workspaces.list`의 각 workspace는 `hidden` boolean을 싣는다. MCP `list_workspaces` summary와 `workspace://list` 리소스는 `hidden`과 최상위 `pendingWorkspaceCloses`·`workspaceCloseServerTime`을 함께 노출한다. 필드 추가만이므로 기존 소비자는 영향을 받지 않는다.

## Alternatives Considered

- **"표시"한 뒤 목록 행의 X로 닫기(현상 유지)** — 두 단계가 필요하고, 복원하면 숨김이 풀린 상태로 돌아와 사용자가 다시 숨겨야 한다.
- **보관함에서 즉시 `removeWorkspace`** — 되돌림이 불가능해 실행 중 터미널을 잃는다. ADR-0354가 닫기 유예를 도입한 이유와 충돌한다.
- **닫기 전에 숨김 flag를 지우기** — 복원 시 workspace가 목록에 나타나 "열어보지 않는다"는 요구와 어긋나고, 복원 결과가 닫기 이전 상태와 달라진다.
- **MCP는 `delete_workspace`만 유지** — 에이전트가 사용자 workspace를 지우면 사용자가 되돌릴 길이 없다. 데스크톱 닫기와 같은 유예 경로를 노출하는 편이 안전하고, bridge action이 이미 있어 비용이 작다.
- **두 번 활성화 확인 추가** — ADR-0354가 workspace 닫기의 사전 확인을 토스트 복원으로 대체했으므로 같은 대상에 다른 확인 정책을 두면 표면마다 규칙이 갈린다.

## Consequences

- 숨긴 workspace를 목록에 꺼내지 않고 한 번에 닫을 수 있으며, 5초 안에 복원하면 숨김 상태까지 그대로 돌아온다.
- 보관함 행의 action이 세 개로 늘어 이름 영역이 좁아진다. 좁은 selector에서 이름이 잘리면 행 레이아웃을 다시 검토한다.
- 에이전트도 `list_workspaces`로 숨긴 workspace를 찾아 `close_workspace`로 닫고 `restore_workspace_close`로 되돌릴 수 있다. MCP 도구가 두 개 늘어난다.
- selector 테스트가 유예 시작·숨김 유지·복원 후 보관함 복귀·만료 제거·포커스 이동을, bridge·MCP 테스트가 `hidden` 노출과 도구 등록을 검증한다. Remote 하위 화면에도 같은 action이 필요해지면 별도 결정으로 다룬다.
