# 0395. 퀵 터미널은 셸 수명에 묶인 ID로 복사하고 MCP에서 연다

- Status: Accepted
- Date: 2026-12-15
- Source: 퀵 터미널 ID 복사 및 MCP 호출 요청. [ADR-0394](0394-quick-terminal.md)를 확장한다.

## Context

인증 작업을 맡길 때 에이전트가 사용자의 기존 pane이나 나중에 열린 다른 셸에 명령을 보내면 안 된다. 전역 퀵 터미널에는 워크스페이스와 공간 번호가 없다.

## Decision

PC와 Remote는 퀵 터미널의 전체 `quick-<UUID>`를 복사한다. 최소화와 재표시 동안 유지하고 셸을 닫거나 교체하면 이전 ID를 재사용하지 않는다.

MCP `open_quick_terminal`은 PC에 퀵 터미널을 열고 같은 셸이 준비된 뒤 `terminalId`, `profile`, `reused`를 반환한다. 명령은 실행하지 않는다. `focus_terminal`은 해당 ID의 셸만 다시 표시한다. 입력과 출력은 기존 MCP 도구와 접근 정책을 따른다.

## Alternatives Considered

고정 별칭은 지난 요청을 새 셸에 전달할 수 있다. 가상 pane 번호는 기존 공간 순서와 충돌한다.

## Consequences

ID는 길지만 그대로 MCP에 붙여 넣을 수 있다. 호출자는 셸 교체 후 ID를 다시 얻고 재사용한 셸에 입력하기 전에 진행 중인 작업을 확인해야 한다.
