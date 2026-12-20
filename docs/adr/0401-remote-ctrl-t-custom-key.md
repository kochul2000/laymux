# 0401. 모바일 Remote의 기본 사용자 키에 Ctrl+T를 제공한다

- Status: Accepted
- Date: 2026-12-20
- Source: 사용자 요청(Codex에서 자주 쓰는 Ctrl+T를 모바일 사용자 키로 제공), [Remote 입력 바](../architecture/api-contracts.md#134-terminal-control), [ADR-0213](0213-remote-input-action-segment-placement-and-user-keys.md), [ADR-0265](0265-pc-remote-first-use-defaults.md)
- Amends: [ADR-0277](0277-remote-pane-clear-soft-key.md)의 빈 사용자 키 기본값만 변경한다.

## Context

확장행에는 이미 내장 `^T`가 있다. 이 키를 유지하면서 다른 위치에서도 같은 조합을 쓰려면 사용자가 직접 조합을 등록해야 한다. 한 동작 ID는 입력 바 한 곳에만 배치할 수 있다.

## Decision

**새 Remote 설정의 사용자 키 목록에 `Ctrl+T` 한 개를 미배치 상태로 제공한다.**

내장 `^T`와 독립적으로 배치·삭제할 수 있고, 탭하면 같은 제어 바이트 `0x14`만 보낸다. 기본행과 확장행의 배치는 유지한다. 기기에 저장된 사용자 키 배열이 있으면 빈 배열까지 그대로 존중한다. Remote 클라이언트와 MCP는 공유 설정 스키마에서 이 기본값을 읽는다.

## Alternatives Considered

- 기본행에도 즉시 배치하면 좁은 화면에서 같은 입력 버튼 두 개가 공간을 차지한다.
- 내장 `^T`를 옮기면 확장행에서 기존 위치를 쓸 수 없고 별도 사용자 키도 생기지 않는다.

## Consequences

`userKeys` 배열이 저장되지 않은 기기에서는 키 추가 목록에서 바로 선택할 수 있다. 사용자 키 24개 중 한 자리를 쓰며 삭제하면 그 자리를 다시 쓸 수 있다. 저장된 배열에는 자동으로 추가하지 않는다. 기본 배치 유지, 키 추가·삭제와 재접속, 제어 바이트 전송을 검증한다.
