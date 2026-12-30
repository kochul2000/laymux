# 아키텍처 — 데이터 흐름 (런타임)

> **이 문서는 living doc 이다.** HEAD 의 현재 동작을 반영하며, 코드 변경이 서술과 어긋나면 **같은 PR 에서** 갱신한다.
> 정적 구조는 [overview.md](./overview.md), 결정 근거는 [ADR](../adr/), 계약·코드 규약은 [api-contracts.md](./api-contracts.md) 를 본다.
>
> **이 문서가 담는 범위** — laymux 의 런타임 흐름: Grid 편집 UX · TerminalView(OSC 파이프라인 · 렌더러 reflow) · WorkspaceSelectorView(상태 계산) · 전체 데이터 흐름 · 세션 영속/캐시.
> 섹션 번호(§5·§8·§9·§11·§13)는 구 `ARCHITECTURE.md` 기준을 보존한다.

---

## 워크트리 조회·검사·제거

`WorktreeView`는 SyncGroup CWD를 `get_worktree_snapshot`으로 조회한다. `useSyncGroupCwdContext`는 명시적인 `view.repositoryPath`가 있으면 마운트 초기 경로로 사용하고, 없으면 같은 그룹의 초기 terminal CWD와 ID를 함께 시딩한다. 이후에는 기존 pane의 CWD 수신 설정에 따라 경로와 실제 `sourceTerminalId`를 갱신한다. 수신을 끄면 마지막 대상을 유지한다. 별도의 저장소 고정 상태는 없다. backend는 원본 terminal의 현재 CWD와 실행 환경을 검증해 응답 `workingDir`를 확정한다. Windows의 bare POSIX CWD에는 해당 WSL 배포판을 결합하며, 이후 모든 검사·제거는 응답의 `workingDir`를 사용한다.

Rust `worktree` 서비스가 해당 native/WSL 환경의 Git으로 목록을 읽고 `worktree_usage`가 live terminal, 저장된 모든 workspace layer와 dock, daemon inventory를 결합한다. 조회 시 AppState 락 아래에서는 필요한 필드만 복사하며 Git·파일·daemon IPC 작업 중 registry 락을 유지하지 않는다. 사용 CWD는 같은 실행 환경에서 실제 경로를 해석하고 하나라도 관측을 완료할 수 없으면 경고와 `usage_unknown`으로 제거를 차단한다.

원본 CWD와 사용 CWD의 WSL 배포판은 같은 해석 함수를 사용한다. 세션/저장된 보고값 → 프로필의 명시적 배포판 → `wsl`/`wsl.exe` 프로필의 기본 배포판 순이며, 기본값은 기존 Windows Lxss 레지스트리 조회로 읽는다. 잘못된 보고값·명시적 선택은 기본 배포판으로 대체하지 않고, 기본 배포판을 확인하지 못하면 경고와 제거 차단을 유지한다. native 프로필의 불명확한 POSIX 경로에는 기본 WSL 배포판을 붙이지 않는다. `node scripts/verify-worktree-wsl.mjs --bare-default`는 기본 WSL의 실제 CWD 수신·변경·수신 중지/재개·숨은 복원 대상·상세·사용 보호를 dev에서 검증한다.

파일·인덱스 검사는 Git stdout을 스트리밍으로 파싱해 전체 수와 차단 사유를 집계하며, 목록 전체를 메모리에 모으지 않는다. 미리보기만 최대 200개·경로 합계 8 MiB까지 보관하고 단일 NUL 레코드와 stderr도 각각 8 MiB로 제한한다. 명령 종료·EOF·형식을 모두 검증한 결과만 사용한다. 목록 이후 UI가 최대 3개씩 각 항목을 검사한다. PC는 요청 CWD·원본 terminal ID·CWD 유지 모드와 사용 상태 무효화 신호별 메모리 작업을 공유한다. 화면 이탈 후에도 진행 중 작업을 완료하고 완료 결과는 30초·최대 12대상까지 재사용한다. 수동 새로고침은 캐시를 우회하고 조회 실패는 캐시하지 않는다. 복원 중 연속 무효화는 현재 작업이 끝난 뒤 200ms 동안 최신 신호로 합쳐 한 번 더 검사하며, 대기 즉시 과거 후보·제거 적격성은 보류한다. 성공한 현재 검사에서만 후보 여부를 도출하고 실패·미검사는 별도 상태로 표시한다. 상세 선택은 캐시와 무관하게 최신 검사를 요청하며 CWD나 원본 terminal이 바뀌면 이전 선택·확인 상태와 늦게 도착한 화면 응답을 폐기한다. 같은 POSIX CWD의 다른 원본 terminal을 합치지 않는다([ADR-0381](../adr/0381-worktree-check-cache-and-observation-status.md)).

PC dock의 검토 맥락은 workspace ID만으로 초기화하지 않는다. CWD 수신이 꺼져 있으면 마지막 경로·발신 환경과 선택·필터·스크롤을 유지한다. 같은 대상의 재조회는 최초 응답에서 확정한 `workingDir`를 사용하므로 원본 terminal의 이동·종료 뒤에도 유지한 native/WSL 저장소를 갱신할 수 있다. 수신 중 그룹이 바뀌면 해당 그룹의 현재 경로 또는 빈 대상으로 전환한다. 같은 대상의 갱신 중에는 목록과 선택을 남기되 과거 적격성을 폐기한다. terminal store의 등록 집합·실제 세션 준비·준비된 세대·실제 CWD 변경은 갱신 신호이며, 뷰가 만든 터미널뿐 아니라 앱 시작의 복원·PTY 재연결 뒤에도 Git/사용 검사를 다시 수행한다. 시작 중의 daemon 경고를 연결 완료 뒤 계속 표시하지 않는다. 출력·활동·제목·포커스 변화나 등록 순서만 바뀌는 것은 재조회 신호가 아니다. store의 표시 상태는 사용 여부의 근거로 삼지 않고 backend 관측을 다시 요청한다([ADR-0345](../adr/0345-worktree-dock-review-context.md)).

PC 바깥 목록의 액션 줄은 usage의 첫 터미널로 직접 이동하고, 여러 개일 때 별도 화살표로 전체 선택지를 연다. 첫 항목과 메뉴 항목은 `WorkspaceIdentity`·`WorkspaceTerminalSummary`로 selector의 번호·이름과 pane 한 줄을 공유한다. `useWorktreeTerminalTargets`는 selector와 같은 workspace 정렬·숨김, `projectWorkspaceTerminals`·`computeWorkspaceSummary`와 terminal display context를 구독한다. 저장된 pane도 같은 프로필·표시 맥락을 사용하고 에이전트 식별이 없을 때만 backend의 `agentType`으로 보완한다. 표시 모델을 사용 여부·제거 보호의 근거로 삼지 않으며 backend 관측을 계속 사용한다. 상세는 별도 버튼으로 열고 변경 파일을 기존 파일 뷰어에서 확인한다. 이동은 숨은 workspace와 해당 layer/dock을 드러낸 뒤 공통 포커스 전환을 사용한다. 새 터미널은 목록과 상세 모두 현재 workspace의 슬롯에 레이어로 추가하며 명시적 CWD 시드와 `syncGroup:"none"`, CWD 송수신 해제로 기존 터미널의 경로를 보존한다. WSL UNC 경로는 같은 배포판의 프로필을 확인한 뒤 guest POSIX 경로로 바꾸어 시작 CWD에 전달하고, 배포판을 확인할 수 없으면 오류를 표시한다. native Windows 경로의 프로필별 변환은 기존 터미널 시작 경로가 처리한다.

제거는 상세 검사 이후 경로를 다시 보여 주는 2단계 확인을 거친다. 요청에는 저장소·경로·HEAD가 결합되고 backend의 직렬화된 제거 경로가 Git과 사용 정보를 재검증한 뒤 일반 `git worktree remove`를 실행한다. 성공 후 목록을 다시 읽고, 거부되면 기존 상세 검사와 확인 상태를 무효화한다. 이 검사는 파일 변경·terminal CWD 이동·새 PTY 생성과 원자적인 트랜잭션을 제공하지 않는다([ADR-0343](../adr/0343-worktree-view-and-guarded-removal.md)).

Remote의 navigation metadata 설치는 drawer 재렌더 여부와 무관하게 Worktrees의 현재 terminal/CWD를 갱신한다. Worktrees가 열려 있거나 파일 뷰어에 검토 복귀 맥락을 보관한 동안은 pane 링크 설정과 무관하게 기존 navigation metadata 폴링을 공유한다. 이 폴링은 drawer·출력 attach·호스트 포커스를 바꾸지 않는다. live PTY ID 집합의 변경도 같은 CWD의 사용 관측을 재검사하며, 이 경우 선택과 파일 뷰어 복귀 맥락은 유지하고 이전 제거 확인은 폐기한다. 출력·제목·활동만 바뀌면 Git을 다시 조회하지 않는다. 같은 terminal의 CWD 변화는 이전 상세·제거 확인을 폐기한다([ADR-0344](../adr/0344-remote-worktrees-and-usage-mcp.md), [ADR-0345](../adr/0345-worktree-dock-review-context.md)).

`scripts/verify-worktree-matrix.mjs`는 Windows·기본 WSL·명시적 WSL의 원본/워크트리 루트·하위 CWD를 PC와 Remote 두 폭에서 비교하고, GUI 재결합과 데몬 없는 디스크 복원을 별도 단계로 검증한다. 셸 PID와 메모리 표식을 함께 비교해 두 재시작 종류를 구분하며, 실제 미연결 PTY의 `usage_unknown` 보호는 경고가 해소된 상태와 구분한다. PTY 수명을 비교하는 재시작은 [재현 방법론 §4.7](../dev-repro-methodology.md#47-pty-수명은-strictmode-없이-잰다)에 따라 `VITE_LAYMUX_STRICT_MODE=0`인 dev에서 실행하며 스크립트가 이를 검사한다. 기본 StrictMode의 정상 CWD 검증과 PTY 보존 검증을 혼동하지 않는다.

워크트리의 파일 주소는 배포판이 포함된 forward-slash UNC를 그대로 전달한다. Windows의 공통 파일 주소 해석(`resolve_address_path`)은 이 주소를 먼저 native UNC로 정규화하고 기본 WSL 배포판 추론을 하지 않는다. PC·Remote 파일 뷰어, 파일 stat·디렉터리 조회가 같은 해석을 사용하며 다른 배포판을 중복해서 붙이지 않는다.

Remote는 활성 lease와 선택 terminal을 결합하여 같은 서비스를 호출한다. 요청의 raw CWD와 현재 terminal CWD를 대조하고 실행 환경을 서버에서 확정한다. 제거는 Remote lease mutation permit을 공통 제거 완료까지 보유한다. Remote controller는 연결/terminal 세대가 바뀐 응답을 버리고 기존 도구 overlay·스와이프·컨트롤바 설정을 사용한다. Worktrees에서 파일을 열면 controller를 일시 숨김 상태로 유지하며 같은 대상의 진행 중 검사만 수용한다. 사용자 닫기는 기존 상세·파일 목록·스크롤로 돌아가고, 대상 변경이나 다른 도구 열기는 복귀 상태를 폐기한다([ADR-0345](../adr/0345-worktree-dock-review-context.md)). MCP `get_worktree_usage`는 이 흐름의 laymux 관측만 읽는다. Git 목록·파일·병합·제거는 에이전트의 기존 도구에 맡기며 `complete=false`를 미사용으로 해석하지 않는다([ADR-0344](../adr/0344-remote-worktrees-and-usage-mcp.md)).

## 5. Grid 편집 UX

### 편집 모드 토글

- 툴바에 토글 버튼 하나로 ON/OFF (사용자가 자유롭게 유지)
- **OFF (기본)**: 레이아웃 완전 잠금, 실수 변경 불가
- **ON**: 경계선 핸들 표시, 분할/병합 조작 가능

### 분할

| 방법               | 동작                              |
| ------------------ | --------------------------------- |
| 경계선 핸들 드래그 | 드래그 방향으로 신규 분할         |
| 툴바 버튼          | 현재 포커스 Pane을 가로/세로 분할 |
| settings.json      | 직접 비율 정의                    |

**새 Pane 은 분할한 그 Pane 의 CWD를 상속하며, linked worktree에서는 기본적으로 원본 저장소의 같은 하위 경로에서 첫 세션을 시작한다**([ADR-0140](../adr/0140-split-pane-inherits-source-cwd.md), [ADR-0363](../adr/0363-split-stack-main-worktree-cwd.md)).

`terminal.useMainWorktreeCwdOnSplit`(기본 true)은 터미널 > 일반에서 편집한다. 가로·세로 분할과 stack의 일회성 요청은 원본 프로필 표식을 CWD와 함께 보유하고, 첫 `create_terminal_session` IPC에 전달한다. Rust가 원본 프로필의 native/WSL Git에서 main worktree와 상대 경로를 해석한 뒤 스폰 인자를 결정한다. 원본에 같은 하위 디렉터리가 없으면 원본 루트이며, 옵션 false·원본 checkout·비저장소·조회 실패는 기존 CWD를 보존한다. 명시한 API CWD·일반 재시작·세션 복원에는 표식이 없어 이 변환을 거치지 않는다. Remote stack도 선택한 레이어의 원본 프로필을 전달한다. 실제 CWD는 기존 PTY 응답이 확정한다.

생성자는 새 pane을 store에 공개하기 전에 CWD 요청을 준비한다. `splitPane`의 선택적 초기 view와 `stackPane`의 명시 `view.lastCwd`는 상속 표식 없이 먼저 시딩하며, WorktreeView에서 직접 여는 터미널도 이 경로를 사용한다. Remote는 내부 `sourceLayerId`로 선택한 레이어를 지정하므로 활성 레이어의 경로를 나중에 덮어쓰는 창이 없다. 취소된 초기 effect는 첫 세션 요청을 소비하지 않으며 StrictMode 재실행도 같은 CWD·프로필 표식을 유지한다.

Git 조회용 WSL UNC 경로는 대상 프로필이 WSL인 경우에만 POSIX 시작 경로로 정규화한다. native 자식은 호스트 경로를 유지하며, PTY의 `wsl --cd`에는 UNC를 넘기지 않는다.

원본 후보가 현재 checkout 루트와 다르면 후보 저장소의 `rev-parse --show-toplevel`로 실제 작업 트리 루트를 재확인한다. absorbed submodule에서 `worktree list`의 첫 항목이 `.git/modules/<name>`이어도 Git 관리 디렉터리를 시작 CWD로 사용하지 않는다. 서브모듈 원본은 현재 경로를 유지하며, 그 linked worktree는 실제 서브모듈 원본의 같은 하위 폴더(없으면 실제 원본 루트)로 매핑한다.

- 시드 CWD 는 `lib/pane-cwd.ts` 의 `resolvePaneCwd(pane)` 로 **분할 대상 Pane 하나에서만** 뽑는다 — 살아 있는 세션이 보고한 값이 먼저이고 `view.lastCwd` 는 차선이다(`Restart View` 도 같은 함수를 쓴다). 분할한 Pane 에 CWD 가 없으면(Memo 등) 시드 없이 프로파일 기본 디렉터리이고, 다른 Pane 이나 포커스 상태로 우회하지 않는다. 분할한 슬롯이 스택이면 기준은 그 슬롯의 활성 레이어다([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)).
- 시드는 `terminal-restart-store` 의 요청으로 실린다("다음 세션을 이 CWD 로 새로 시작하라"). 첫 세션 생성에서 소비되고, Pane 이 사라지면 `forgetRestart`/`gcStale` 이 정리한다. `terminal.inheritProfileOnSplit`(기본 true)이 켜져 있고 원본 활성 레이어가 터미널이면 `lib/pane-profile.ts`가 실행 중 인스턴스 → 저장된 view 순으로 프로필을 선택해 즉시 `TerminalView`를 만든다. 프로필만 선택하며 대화·출력 캐시·pane별 override는 복사하지 않는다. 옵션을 끄거나 비터미널에서 분할하면 `EmptyView`에서 선택을 기다린다([ADR-0361](../adr/0361-split-stack-inherit-terminal-profile.md)). CWD 경로는 이 옵션과 프로파일의 `restoreCwd` 설정과 무관하다.
- Automation `split_pane` 은 `cwd` 를 주면 그 값으로 시드를 덮어쓰고(명시값 우선), 주지 않으면 UI 분할과 같은 상속을 받는다. Dock 분할은 상속 대상이 아니다.
- Automation의 split·stack·삭제·resize·swap·재배치·view 변경은 비활성 workspace도 직접 대상으로 삼는다([ADR-0350](../adr/0350-automation-targets-background-workspaces.md)). 단일 슬롯은 `pane_id`(슬롯 또는 그 슬롯의 레이어 ID) 또는 `workspace_id` + `pane_index`로 해석한다. 명시 대상이 없을 때만 기존 활성 workspace 기본값을 사용하며, 지정이 잘못되거나 서로 불일치하면 변경 전에 거부한다. store의 인덱스 기반 액션은 선택적 workspace ID를 받고, 레이어 이동·꺼내기·슬롯 합치기는 안정적인 ID의 소유 workspace를 직접 찾아 갱신한다. bridge는 작업 전후 활성 workspace를 임시 전환하지 않는다. source workspace 이동은 `source_workspace_id`와 목적지 `workspace_id`를 분리한다.

### 스택

Automation 레이어 표시는 포커스를 옮기지 않으며 `focus` 인자를 받지 않는다([ADR-0342](../adr/0342-automation-layer-activation-explicit-focus.md)). MCP·REST의 요청 타입과 bridge는 제거된 인자를 오류로 거부한다. `workspace-transition.activatePaneLayer`는 내부 `focus: false` 요청이 현재 입력 중인 grid 슬롯의 활성 레이어를 숨기려 하면 어떤 store도 갱신하기 전에 거부한다. 같은 레이어의 재표시, 다른 슬롯·비활성 워크스페이스의 표시와 dock 포커스 중 grid 표시는 허용한다. 사용자 입력 콘텐츠를 전환하려면 별도 `focus_terminal` 등 탐색 도구를 호출한다. UI·Remote 직접 탐색의 기본 포커스 동작은 유지한다.

**Pane 하나에 여러 view 를 겹쳐 두고 전환한다**([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)). 슬롯은 기하를, 레이어는 콘텐츠를 소유하며 활성 레이어 하나만 보인다. 터미널뿐 아니라 어떤 view 든 레이어가 된다. dock pane 은 스택 대상이 아니다.

| 방법 | 동작 |
| --- | --- |
| 컨트롤 바 Stack 버튼(split 버튼 옆, Lucide `Layers`) · `pane.stack`(`Ctrl+Alt+S`) | 슬롯 활성 레이어 바로 뒤에 프로필 상속 설정에 따른 새 레이어를 추가하고 표시·포커스 |
| 전환 줄 `+` | 활성 레이어 위치와 관계없이 스택의 가장 오른쪽에 새 레이어를 추가하고 표시·포커스. 프로필·CWD는 누르기 전 활성 레이어에서 상속 ([ADR-0377](../adr/0377-stack-strip-plus-appends.md)) |
| Remote Stack 키 | 열린 터미널의 프로필·CWD를 이어받는 `TerminalView`를 쌓고 표시·포커스한 뒤 Remote 출력을 새 터미널에 연결. 대상이 비활성 레이어여도 그 레이어에서 상속하며 프로필 상속을 끄면 기본 프로필을 선택 ([ADR-0339](../adr/0339-remote-stack-creates-enterable-terminal.md), [ADR-0361](../adr/0361-split-stack-inherit-terminal-profile.md)) |
| Automation `stack_pane` · REST `/api/v1/panes/stack` | 활성 레이어 뒤에 새 레이어(기본 `TerminalView`)를 추가하되 기존 표시·포커스를 유지. 생성 도중에도 새 레이어를 활성화하지 않음 ([ADR-0328](../adr/0328-automation-stack-keeps-visible-layer.md)) |
| 전환 줄 탭 클릭 | 그 레이어 표시·포커스 |
| 전환 줄 × · 탭 가운데 클릭 · 컨트롤 바 Delete · `pane.delete` | 그 레이어(컨트롤 바·단축키는 활성 레이어) 하나 닫기. 마지막 레이어면 슬롯이 사라지고 공간 재분배 |
| `pane.layer`(`Alt+Shift+Arrow`) | 포커스 슬롯 레이어 순환. 오른쪽/아래 = 다음, 왼쪽/위 = 이전, 링 |
| `pane.focus`(`Alt+Arrow`) 막힌 방향 | 이웃 슬롯 → (`dock.arrowNav`) 보이는 dock → (`paneStack.cycleOnBlockedArrow`, 기본 켬) 스택 순환 |
| 탭 드래그 → 같은 전환 줄의 다른 탭 | 순서 변경(탭 앞/뒤 절반으로 위치 결정). 활성 레이어는 그대로 |
| 탭 드래그 → 다른 슬롯(본문 또는 그 전환 줄) | 그 슬롯 스택으로 이동하고 표시·포커스. 원래 슬롯이 비면 사라지고 공간 재분배 |
| 탭 우클릭 → Split out right / down | 레이어를 원래 슬롯에서 꺼내 그 슬롯을 반으로 가른 새 슬롯에 둔다. 새 슬롯 id 는 비어 있으면 레이어 id 를 그대로 쓴다 |
| 컨트롤 바 드래그 → 다른 슬롯 위쪽 띠(`--pane-stack-drop-band-h`, 40px, 슬롯 높이 1/3 이하) | 끌어온 슬롯의 레이어 전부를 대상 스택 활성 레이어 뒤에 합치고 끌어온 슬롯의 활성 레이어를 표시. 원래 슬롯은 사라진다. 띠 아래로 떨어뜨리면 기존 swap |

- **전환 줄(`PaneStackStrip`)**: 레이어가 둘 이상인 슬롯의 활성 박스 최상단에 `--pane-stack-strip-h`(= `--bar-h`, 28px) 높이로 고정된다. 탭 글자는 컨트롤 바와 같은 `--fs-sm`·굵기 500 이고, 선택 탭 밑줄은 pane 포커스 테두리와 같은 `--pane-focus-border-w`(1px) 다. 컨트롤 바와 view 는 그 아래 칸에 놓이므로 hover 오버레이 바가 전환 줄을 가리지 않는다. 탭은 레이어 번호·상태 점(미읽음 알림 우선, 그다음 출력 활동)·제목을 보여준다. 터미널 제목은 OSC 제목 → 라벨 → 프로파일 순, 그 밖의 view 는 `lib/view-labels.ts` 이름이다.
- **재마운트 없음**: 박스 안의 열(column) 래퍼와 내용 칸은 단일 레이어일 때도 항상 렌더한다. 슬롯이 스택이 되는 순간에는 전환 줄만 끼어들고 컨트롤 바·view 는 같은 자리에 남아 터미널이 재마운트되지 않는다.
- **소유권**: 쌓기·순환은 `lib/pane-stack-actions.ts`(`stackPaneAt`, `stackFocusedPane`, `cycleFocusedLayer`)가, 레이어 표시+포커스 commit 은 `workspace-transition.activatePaneLayer` 가 소유한다. 컴포넌트와 단축키는 이 둘만 부른다. 전환 줄 `+`는 슬롯 레이어 수를 삽입 인덱스로 전달하며, `workspace-store.stackPane`가 기존 `insertLayer`의 인덱스 옵션으로 한 번에 끝 삽입한다.
- **CWD 시드**: 새 레이어의 첫 터미널 세션은 누른 슬롯 활성 레이어의 CWD 에서 시작한다(분할과 같은 재시작 요청 버스).
- **Automation 비활성 생성**: `workspace-store.stackPane`의 내부 `activate: false` 옵션이 삽입과 기존 활성 레이어 보존을 한 번에 반영한다. 비활성 터미널도 기존 시작 큐에서 렌더러 없이 PTY를 준비하므로 생성·readiness 대기·입력에 화면 전환이 필요 없다. UI/Remote Stack 조작은 기본 활성 삽입을 사용한다.
- **경계 병합**: 경계선 병합(드래그 끝·더블클릭)은 스택 슬롯을 지우지 않고 최소 크기로 남긴다. 단일 레이어 슬롯의 병합은 슬롯을 통째로 지운다(`removeSlot`).
- **재배치**: 레이어 이동·꺼내기·합치기는 `workspace-store` 의 `moveLayer`·`extractLayer`·`mergeSlotIntoStack` 이 기하·레이어 불변식을 한 번에 갱신하고, `pane-stack-actions` 의 `moveLayerTo`·`extractLayerToSplit`·`mergeSlotIntoStack` 이 포커스를 commit 한다. 레이어 박스가 레이어 id 로 key 되므로 슬롯을 옮겨 다녀도 터미널은 재마운트되지 않는다. 사라진 슬롯은 pane 오버라이드(`controlBarMode`)만 지우고, 옮겨 간 레이어의 view 오버라이드·hidden flag 는 그대로 따라간다.

### 크기 조절

- 경계선 드래그 (자유 비율, 0.0~1.0 백분율로 저장)
- Pane 최소 크기: 100px (이하 드래그 불가)

**리사이즈는 언제나 "공유 경계를 옮기는 것"이고 판정은 `ui/src/hooks/usePaneResize.ts` 한 곳이 소유한다**([ADR-0071](../adr/0071-pane-resize-single-boundary-owner.md)). 경계선 드래그(`PaneBoundaryHandles`)와 Automation `panes.resize`(`POST /api/v1/panes/:index/resize`, MCP `resize_pane`)가 같은 순수 함수를 부르며, 각자의 산술을 갖지 않는다.

- `boundaryResizeUpdates(boundary, rawDelta, panes)` 가 단위 연산이다. `calcResizeDelta` 로 `PANE_MIN_RATIO` 클램프를 건 뒤 경계의 left/top 그룹에 `w+delta`(`h+delta`), right/bottom 그룹에 `x+delta, w-delta`(`y+delta, h-delta`) 를 담은 절대 rect 목록을 만든다. 양쪽이 같은 델타를 쓰므로 두 면이 항상 맞닿아 겹침·틈이 생기지 않는다. 클램프 후 델타가 무시할 수준이면 빈 목록이다.
- 경계는 `findPaneBoundaries` 가 만든 **병합된 세그먼트**다. T-junction(한 이웃이 여러 pane 에 걸친 경우)에서는 한쪽 그룹에 여러 인덱스가 들어가고 그 pane 들이 함께 움직인다.
- Automation 의 `dw`/`dh` 는 `planPaneResize` 가 축→경계로 해석한다. 대상 pane 의 **trailing 경계**(오른쪽/아래)를 먼저 쓰고, 그리드 끝에 붙어 없으면 **leading 경계**(왼쪽/위)를 부호 반전해 쓴다. 두 축은 독립이며 두 번째 축은 첫 축을 반영한 상태에서 경계를 다시 찾는다. 해당 축에 경계가 하나도 없으면(그 축으로 그리드 전체를 차지) 조용히 깨뜨리지 않고 **오류를 반환**한다.
- `workspace-store.resizePane` 은 계산하지 않는 setter 다 — 인덱스 하나에 절대 rect 를 쓰는 것이 전부이고, 불변식 보장은 호출자(위 함수)의 몫이다.

### 병합 (Pane 제거)

| 방법                              | 동작                            |
| --------------------------------- | ------------------------------- |
| 경계선 끝까지 드래그              | 인접 Pane이 흡수                |
| 경계선 더블클릭                   | 작은 쪽 Pane 제거, 큰 쪽이 흡수 |
| 편집 모드에서 Pane 선택 후 Delete | 인접 Pane 중 가장 큰 것이 흡수  |

### Pane 컨트롤바의 적응형 배치

- 신규 설정은 `controlBar.defaultMode = "pinned"`로 pane 컨트롤을 바로 보인다. 저장된 `hover`·`minimized` 기본 모드와 pane별 오버라이드는 우선 적용한다. Dock 신규 기본값은 왼쪽 선택기와 오른쪽 Memo / Files / GitHub의 3등분이며 저장된 Dock 구성은 바꾸지 않는다([ADR-0265](../adr/0265-pc-remote-first-use-defaults.md)).
- 메뉴 진입은 `⋯`, 컨트롤바를 최소화하는 내부 액션은 `−` 아이콘과 “컨트롤바 숨기기” 툴팁으로 구분한다.
- `ViewHeader`를 쓰는 View는 pane 폭의 고정 임계값만으로 inline 가능 여부를 추측하지 않는다. 전체 pane 컨트롤이 나타난 커밋에서 헤더 콘텐츠의 실제 `scrollWidth/clientWidth`를 측정하고, 제목·탭처럼 축소되지 않는 원본 정보가 넘칠 때 `PaneControlBar`에 충돌을 보고한다. 한 번 실패한 필요 폭은 캐시해 작은 `⋯` anchor로 바뀐 직후 다시 inline으로 진동하지 않으며, pane이 그 폭 이상으로 넓어지면 전체 컨트롤을 다시 측정한다.
- 충돌한 컨트롤은 hover/pinned 모드 모두 작은 `⋯` anchor로 접는다. pane이나 anchor에 마우스를 올리는 것만으로는 메뉴를 열지 않고, `⋯`를 클릭하거나 키보드로 활성화할 때만 `document.body`의 `position: fixed` toolbar portal을 연다. 헤더 높이와 View 작업영역의 rect·스크롤 위치는 변하지 않는다.
- floating toolbar의 첫 가로 경계는 viewport가 아니라 소유 pane의 실제 폭이다. 메뉴는 콘텐츠에 필요한 폭만 차지하며 pane 전체 폭으로 늘리지 않는다. 불투명한 overlay 배경과 각진 테두리, 내부 여백으로 헤더와 구분한다. 전체 액션은 가로 flex-wrap으로 1~여러 줄에 유지한다. wrapped flex는 `safe flex-end`로 정렬해 pane보다 넓은 단일 컨트롤의 overflow가 측정·스크롤 가능한 inline-end 방향으로 나가게 하고, 그 컨트롤만 필요한 만큼 viewport 안에서 가로로 빠져나온다. viewport 자체가 그 최소 폭보다 작으면 가로 스크롤을 최종 fallback으로 둬 액션을 버리거나 화면 밖에 고정하지 않는다. 기본 margin 두 배 이하인 양의 viewport 축에서는 margin을 0으로 양보해 0px surface를 만들지 않고 해당 축 전체를 최종 스크롤 영역으로 쓴다. 세로는 먼저 anchor 바로 아래에서 **pane 안에 전부 들어가는지** 보고, 부족하면 viewport의 위쪽으로 flip한 뒤, 위도 부족할 때만 pane 경계를 넘어 아래쪽을 사용한다. 좌우는 가용 viewport margin 안으로 clamp한다. 어느 방향도 물리적으로 전체 높이를 제공하지 못하는 경우에만 더 넓은 쪽에 최대 높이와 내부 스크롤을 둬 모든 액션을 계속 접근 가능하게 한다. 이때 제약된 border box 높이를 다음 배치의 자연 높이로 되먹이지 않는다. 자연 바깥 높이는 `scrollHeight + (offsetHeight - clientHeight)`로 보존해 테두리와 가로 스크롤바까지 포함하므로, ResizeObserver가 정확한 1~2px 경계를 다시 측정해도 스크롤 배치가 진동하지 않는다. placement 계산의 SoT는 `ui/src/lib/floating-toolbar-placement.ts`다.
- 열린 portal은 포인터 이동이나 hover 만료로 닫지 않는다. `⋯` 재클릭·바깥 클릭·Escape로 닫는다. hover 해제로 anchor가 언마운트되어도 메뉴 수명 동안 마지막 anchor의 pane-relative 위치를 유지해 점프를 막는다. 소유 workspace나 `persistState`로 DOM에 남은 dock이 비활성화되면 portal·열린 상태·hover 원시 상태를 즉시 폐기해 재활성화만으로 되살아나지 않게 한다. 메뉴를 열면 첫 액션으로 focus를 옮긴다. Escape로 닫을 때는 살아 있는 trigger로 focus를 돌리고, trigger가 이미 언마운트됐다면 프로그램적으로 focus 가능한 소유 pane으로 복원한다.

### 위치 교환 (드래그&드롭, issue #377, 재설계 #386)

- **Pane 컨트롤바(PaneControlBar)의 버튼 없는 빈 영역을 드래그**해 다른 Pane 위로 드롭하면 두 Pane의 `{ x, y, w, h }` 가 교환된다(view/콘텐츠는 그대로, 슬롯 위치만 swap). 스택은 컨트롤바가 활성 탭 한 장을 옮기므로, 탭 줄 맨 왼쪽 그립 아이콘이나 탭 줄 빈 곳을 드래그해 슬롯을 옮긴다. 좌하단/우상단 floating 핸들은 콘텐츠와 겹쳐(issue #386) 폐기했다.
- 바 컨테이너 자체가 `draggable` 이며, `onDragStart` 에서 `e.target !== e.currentTarget` 이면(= 버튼/select 등 자식 위에서 시작) `preventDefault` 로 드래그를 취소한다 — 빈 영역(바 배경)에서 시작한 드래그만 swap 으로 처리하고, 버튼 클릭/포커스는 정상 동작한다.
- 컨트롤바는 모드별로 다른 바(hover 오버레이 / pinned / adaptive floating / minimized)와 ViewHeader 기반 바를 렌더하므로, 동일한 draggable 속성을 공통 헬퍼(`barDragProps`)로 만들어 현재 보이는 바 컨테이너에 일관 적용한다. ViewHeader 를 쓰는 View 는 `PaneControlContext.barDragProps` 로 전달받아 자기 바에 펼친다.
- 네이티브 HTML5 DnD(`draggable` + `dataTransfer`)를 사용 — WorkspaceSelectorView 의 워크스페이스 재정렬과 동일 패턴. 별도 DnD 라이브러리 없음.
- UI(`PaneGrid`)는 `onSwapPanes(srcPaneId, tgtPaneId)` 콜백만 노출하고, 실제 교환은 기존 `workspace-store.swapPanes(srcIndex, tgtIndex)`(MCP `swap_panes` 와 공유) 한 곳에서 수행한다. `WorkspaceArea` 가 paneId→paneIndex 로 변환해 연결.
- 드래그는 활성 워크스페이스(`dndEnabled = isActive && !!onSwapPanes`)에서 바가 보일 때만 동작하며, dock(PaneGrid 재사용)은 `onSwapPanes` 미제공으로 비활성. 같은 Pane 위로 드롭하면 무시. minimized(버튼 1개)처럼 빈 영역이 거의 없는 모드는 swap 시작점이 사실상 없다.
- `lib/pane-dnd.ts`는 슬롯 ID와 레이어 ID를 서로 다른 MIME으로 운반한다. 드롭 대상은 드래그가 시작될 때 선택한 단위를 유지한다.

### 다른 워크스페이스로 이동 (드래그&드롭, issue #380)

- 탭 또는 슬롯을 **WorkspaceSelectorView의 워크스페이스 항목**에 드롭하면 해당 단위가 도착지에 독립 슬롯으로 추가된다.
- 한 탭만 꺼내어 출발 슬롯에 다른 탭이 남으면 출발지의 격자를 유지한다. 슬롯을 비울 때는 `removePane`과 동일한 `removePaneAndRedistribute`(인접 Pane 이 공간 흡수). 대상 추가는 대상의 **가장 큰 Pane 을 반으로 분할**(긴 축 기준)해 그 자리에 옮겨온 Pane 을 둔다 — Pane id 와 view 설정은 보존.
- 스택 탭, 스택의 아래 컨트롤바(활성 탭), 선택 목록의 레이어 행은 레이어 MIME으로 탭 한 장을, 탭 줄의 그립과 빈 곳은 슬롯 MIME으로 스택 전체를 운반한다. 이동 단위는 `lib/pane-drag-label.ts`가 드래그 이미지(`탭: 제목`·`스택 · 탭 N개`)와 목록의 놓을 곳 문구로 알린다. 단일 pane 드래그는 기존 스냅숏을 유지한다. [ADR-0393](../adr/0393-stack-tab-and-slot-drag.md) 항목 본문에서는 안쪽 가로선이 나타나고, 항목 위·아래 6px 이내(짧은 항목은 높이의 1/4 이내)와 마지막 항목 아래 여백에서는 경계선이 나타난다. 경계에 놓으면 해당 위치에 전체 크기의 단일 슬롯 워크스페이스를 만든다. 알림순이라면 현재 순서를 수동 정렬로 고정한다.
- UI와 Automation 모두 `dropPaneOnWorkspace`를 거쳐 스토어에서 출발·도착 레이아웃을 한 번에 갱신한다. 마지막 슬롯의 자리는 새 EmptyView가 차지한다. 활성 워크스페이스를 유지하며 닫기 대기 중인 대상은 거부한다. 워크스페이스 레이어는 하나의 PaneGrid에서 ID를 키로 렌더하여 미방문 도착지에서도 실행 중인 셸과 터미널 화면을 보존한다. [ADR-0391](../adr/0391-pane-workspace-drop-placement.md)


---

## 8. TerminalView

### CLI 종료 안내의 수동 복원 링크

Remote는 `remote-agent-resume.ts`로 같은 링크 provider를 등록한다. 클릭 시 pending을 설정하고 기존 `inputWriteChain`에 작업을 추가한다. navigation을 다시 조회해 호스트의 `agentCommands`와 셸 상태를 읽은 후, terminal·lease·출력 generation·출력 준비·셀 유효성을 다시 확인하고 기존 구조화 `/input`에 제출한다. 기기에는 명령 설정을 저장하지 않는다. 미지원 metadata·pane 전환·출력 재연결·제어권 상실이면 제출하지 않으며 실패 시 상태 오류를 표시하고 자동 재전송하지 않는다. 터치에는 hover가 없으므로 Remote는 `installAgentResumeUnderlines`로 같은 셀 파서가 찾은 viewport의 안내마다 xterm decoration 밑줄을 상시 둔다. 출력 파싱·스크롤·크기 변경·buffer 전환 뒤 frame 하나로 묶어 다시 읽고, 같은 위치의 밑줄은 유지하며 alternate buffer에서는 두지 않는다([ADR-0316](../adr/0316-remote-resume-hint-persistent-underline.md)).

Remote `activateTouchLink`는 인접 행의 mousemove→실제 탭 셀의 mousemove→mousedown→mouseup→mouseleave를 합성한다. xterm이 같은 셀·행에 남긴 hover cache를 공개 이벤트 경로로 다시 조회하게 하므로 화면이 교체된 같은 좌표의 연속 탭도 최신 링크를 실행한다. 이동 지점은 screen grid 안의 다른 행으로 계산하며 xterm의 사설 상태는 수정하지 않는다.

`node scripts/verify-remote-agent-resume-links.mjs`와 `--narrow --touch`는 dev의 실제 Remote 번들을 Edge에서 열어 PowerShell·WSL 세 provider의 마우스 클릭/좁은 화면 터치 → 설정 옵션·UUID·CWD·단일 제출을 검증한다. 터치는 사전 mouse hover 없이 실행한다. 하네스가 취득한 lease만 자발적으로 반납하고 호스트의 설정·런타임 Remote 상태·workspace를 개별 정리 단계로 복구하며 결과와 스크린샷을 `.screenshots/remote-agent-resume-links/`에 저장한다.

`agent-resume-link.ts`의 xterm 추가 링크 provider는 normal buffer의 정형 `codex resume <uuid>`·`claude --resume <uuid>`·`grok --resume <uuid>` 줄을 읽는다([ADR-0286](../adr/0286-clickable-agent-resume-hints.md)). ANSI가 제거된 셀과 좌표를 함께 읽고 최대 16개 물리 줄·512문자 안에서 자동 wrap만 결합한다. 실제 개행은 명령 경계이며 옵션이나 셸 문자가 추가된 줄은 링크가 아니다. 클릭 직전에 원문·범위·buffer·폭을 다시 확인한다. `TerminalView`는 셸 상태·출력 준비·로컬 제어권을 확인하고 현재 provider.command 설정을 기존 정규화 함수로 조립해 같은 terminal에 한 번 제출한다. 제출 중 중복 클릭을 막고 실패를 알리며 자동 재시도하지 않는다. 이 ID는 자동 복원 checkpoint 증거로 사용하지 않는다. 실제 클릭 검증은 기존 API로 셸 출력 준비 → dev WebView 포인터 클릭 → 출력 조회·스크린샷으로 수행한다.

Windows dev에서 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9339`와 dev 전용 `WEBVIEW2_USER_DATA_FOLDER`를 지정해 실행한 뒤 `node scripts/verify-agent-resume-links.mjs` 및 `node scripts/verify-agent-resume-links.mjs --narrow`로 PowerShell·WSL의 실제 클릭을 검증한다. 하네스는 health의 워크트리·dev 신원을 확인하고 별도 검증 workspace에서 셸 함수로 세 provider의 인자·CWD·제출 횟수를 기록한다. 런타임 명령 설정만 잠시 교체하고 종료 시 설정·workspace·viewport를 복구하며 `.screenshots/agent-resume-links/`에 결과와 hover 스크린샷을 남긴다. 실제 CLI의 인증·업데이트·훅 검토 화면은 이 결정적 하네스와 별도로 확인한다. Grok의 정형 명령은 지원하지만 CLI가 종료 안내를 출력하지 않는 버전에서는 링크가 생기지 않는다.

### 8.1 기능

- WSL, PowerShell 프로파일 지원
- 환경변수 접근 및 설정 가능
- xterm.js 렌더링, node-pty로 실제 PTY 연결
- PTY 생성 시 `TerminalEnvPlan`이 laymux 소유 환경변수의 `Set`/`Unset`을 한 번 계산한다. native
  `CommandBuilder`와 WSL rcfile은 같은 계획을 적용하며, `terminal.advertiseTrueColor`는 세션
  생성 시 `TerminalConfig`에 snapshot되어 새 PTY에만 반영된다([ADR-0052](../adr/0052-truecolor-capability-advertising-setting.md)).
- Windows 자식은 in-box conhost 가 아니라 실행 파일 옆에 배치한 Microsoft ConPTY
  재배포본(`conpty.dll` + `OpenConsole.exe`)으로 뜬다. `portable-pty` 가
  `LoadLibrary("conpty.dll")` 로 사이드로드본을 kernel32 보다 먼저 찾으므로 PTY 코드에는
  분기가 없다. PTY 데몬은 실행 파일과 이 두 파일을 데몬 디렉터리의 `runtime/` 사본으로
  복사해 그곳에서 실행되므로, 같은 규칙으로 사본 옆의 ConPTY를 쓴다(§8.23). 벤더 트리 `src-tauri/vendor/conpty/<version>/`가 정본이고, `build.rs`가
  dev·`cargo run`용 `target/<profile>/`과 installer용 `gen/conpty/`에 바이트가 정확히
  같은 파일만 배치한다. build script 내부의 `tauri-build` resource 재복사는 제외하고
  부모 Tauri CLI bundling만 `tauri.windows.conf.json` resource map을 사용한다. 지원하지
  않는 Windows 아키텍처나 벤더 누락은 빌드 실패이며 in-box conhost로 조용히 폴백하지
  않는다. in-box conhost는 자식이 보낸 `OSC 10/11` 색상 질의를 소비하고 응답하지 않아
  WSL 안의 앱이 터미널 색을 알 방법이 없었다. 사이드로드본에서는 질의가 xterm까지
  도달하며, 같은 이유로 `CSI 6n`·`CSI c` 응답 주체도 conhost가 아닌 xterm.js다
  ([ADR-0067](../adr/0067-bundled-conpty-output-and-staging-contract.md), issue #580).

### 8.2 `lx` CLI

IDE가 TerminalView를 spawn할 때 아래 환경변수를 자동 주입한다(`commands/terminal.rs` + `pty.rs`).
`lx` 는 이 변수들로 현재 터미널/그룹과 IDE 엔드포인트를 식별한다.

```bash
# IDE가 터미널 spawn 시 자동 주입
LX_ENDPOINT_FILE=...     # build kind별 고정 endpoint 파일 경로(로컬 상태 디렉터리의 사용자 전용 lx/endpoint.json, ADR-0304·0305). lx 가 호출마다 읽어 현재 GUI 의 IPC 엔드포인트(같은 디렉터리의 사용자 전용 Unix domain socket lx-{pid}.sock)를 얻는다
LX_TERMINAL_ID=...       # 현재 터미널 인스턴스 ID (terminal-pane-{uuid8})
LX_GROUP_ID=...          # 현재 SyncGroup ID
LX_AUTOMATION_PORT=...   # Automation API 포트 (release 19280 / dev 19281)
TERM_PROGRAM=laymux      # 실제 terminal emulator 정체성
TERM_PROGRAM_VERSION=... # 현재 laymux package version
COLORTERM=truecolor      # terminal.advertiseTrueColor=true(기본값)일 때만 광고
```

PATH 는 수정하지 않는다 — `lx` 바이너리(진입점 `src-tauri/src/bin/lx.rs`, 파서 `src-tauri/src/cli/`)는 셸의 PATH 에서 찾을 수 있게 별도로 배치돼 있어야 한다.

`TERM_PROGRAM`/`TERM_PROGRAM_VERSION`은 설정과 무관하게 laymux 값으로 덮어쓰고, 바깥
Windows Terminal에서 상속될 수 있는 `WT_SESSION`/`WT_PROFILE_ID`는 제거한다.
`terminal.advertiseTrueColor=false`이면 `COLORTERM`을 단순 미주입하지 않고 부모·세션 환경의
기존 값까지 제거한다. `TERM`, `NO_COLOR`, `FORCE_COLOR`는 보존한다. WSL은 Windows 환경
전체를 복사하지 않고 같은 mutation만 rcfile에서 `.bashrc` 전후로 `export`/`unset`하며,
`WSLENV`에서는 제거 대상 두 키의 항목만 대소문자·flag를 고려해 정리한다.

**커맨드 목록**

```bash
lx sync-cwd [path]                     # 그룹 내 CWD 동기화
lx sync-cwd [path] --all               # 모든 터미널에 전파
lx sync-cwd [path] --group [name]      # 특정 그룹에 전파
lx sync-branch [branch]                # 그룹 내 브랜치 동기화
lx notify "[message]"                  # IDE 알림
lx notify --level error "[message]"    # 레벨 지정 알림 (info|error|warning|success)
lx set-tab-title "[title]"             # 탭 제목 변경
lx set-command-status --command "[cmd]" # 실행 중인 명령 기록
lx set-command-status --exit-code N    # 명령 종료 코드 기록
lx open-file [path]                    # 에디터에서 파일 열기
lx send-command "[cmd]" --group [name] # 그룹 터미널에 명령 전송
lx get-cwd                             # 현재 CWD 조회
lx get-branch                          # 현재 브랜치 조회
lx get-terminal-id                     # 현재 터미널 ID 조회
```

### 8.3 OSC 처리 파이프라인

OSC 이스케이프 시퀀스는 **Rust PTY 콜백에서 단일 패스로 처리**한다. 프론트엔드는 Rust가 발행한 Tauri 이벤트만 구독하며, OSC 파싱이나 훅 매칭 로직을 포함하지 않는다.

#### 설계 원칙

- **OSC 파싱은 Rust 전용**: `osc.rs`의 `iter_osc_events()`가 PTY 출력에서 모든 OSC 시퀀스를 단일 패스로 추출한다. 프론트엔드에서 OSC regex를 사용하거나 파싱하지 않는다.
- **훅 매칭은 Rust 전용**: `osc_hooks.rs`의 선언적 `OscCondition`/`OscAction` 모델과 `match_hooks()`가 이벤트를 액션으로 변환한다. 프론트엔드에 `when` 조건 평가 로직을 두지 않는다.
- **액션 디스패치는 Rust 전용**: `dispatch_osc_action()`이 `do_sync_cwd()`, `do_notify()` 등 공유 함수를 직접 호출한다. IPC 라운드트립(프론트엔드→lx→Rust) 없이 즉시 실행된다.
- **프론트엔드는 이벤트 리스너만**: `useSyncEvents`에서 `terminal-title-changed`, `terminal-cwd-changed`, `sync-cwd`, `lx-notify` 등 구조화된 Tauri 이벤트를 구독하여 UI를 갱신한다.
- **터미널 에뮬레이터 응답은 xterm.js 책임**: Rust 단일 패스는 laymux가 의미를 부여하는
  semantic 훅·액션의 소유권이다. OSC 10/11 색상 질의처럼 terminal emulator가 생성하는
  응답은 xterm.js core가 처리하고 기존 PTY 입력 경로로 돌려보내며, Rust에 중복 응답기를
  추가하지 않는다([ADR-0052](../adr/0052-truecolor-capability-advertising-setting.md)).

#### 데이터 흐름

```
[PTY 출력]
    │
    ▼
[Rust PTY 콜백]
    │  iter_osc_events() — 단일 패스 OSC 파싱
    │  match_hooks() — 프리셋 매칭
    │  dispatch_osc_action() — do_sync_cwd/do_notify/... 직접 호출
    │  app.emit() — 구조화 이벤트 발행
    ▼
[Frontend: useSyncEvents]
    │  Tauri 이벤트 리스너 → Zustand store 갱신
    ▼
[UI 반영]
```

Windows 데스크톱의 OSC 52 쓰기는 기본으로 허용하며 설정에서 끌 수 있다([ADR-0386](../adr/0386-osc52-clipboard-write-default-on.md)). Rust의 세션별 스트림 파서가 청크를 이어 OSC 프레임을 완성한다. WebView는 실제 xterm 입력 포커스만 Rust에 전달하며, Rust는 전경 전환과 페이지 로드 시작에서 권한을 회수한다. PTY 콜백 입구에서 확인한 포커스 권한을 실제 쓰기 시점에 다시 확인하여, 동일 포커스 구간에 받은 실시간 출력만 기존 Windows 클립보드 쓰기 함수로 전달한다. 재결합 누락 출력과 렌더러 재생은 쓰기를 일으키지 않는다.

#### 새 OSC 동작 추가 시

1. `osc_hooks.rs`에 `OscAction` variant 추가
2. `default_presets()`에 `OscHookDef` 추가 (OSC 코드, param, 조건, 액션)
3. `commands/terminal.rs`의 `dispatch_osc_action()`에 매칭 분기 추가
4. 필요시 `commands/ipc_dispatch.rs`에 `do_*()` 공유 함수 추가
5. 프론트엔드가 새 이벤트를 소비해야 하면 `tauri-api.ts`에 리스너 추가 + `useSyncEvents`에서 구독

**금지 사항**: 프론트엔드에서 OSC regex 파싱, 훅 조건 평가(`new Function()`), IPC를 통한 라운드트립 OSC 처리를 하지 않는다.

#### Notify Gate

WSL Bash의 DEBUG preexec 훅은 빈 Enter·주석 입력 후 실행되는 `__laymux_prompt_pre`를
사용자 명령으로 보고하지 않는다. 이때 OSC 133;C/E를 보내지 않아 마지막 명령을 보존하고,
기존 프롬프트 훅의 OSC 133;D와 OSC 7 처리는 계속 수행한다.

셸 초기화 시 발생하는 OSC 133;D가 불필요한 알림을 유발하는 것을 방지한다.

- `TerminalSession.notify_gate_armed` (기본값 `false`)로 게이팅
- OSC 133;C (preexec) 또는 133;E (command text) 수신 시 게이트 활성화
- 시작 신호를 관측하지 못하는 셸은 `NOTIFY_GATE_FALLBACK_MS`(3초) 후 자동 활성화. PSReadLine 통합 PowerShell은 C로 즉시 활성화한다. 이 타이머는 작업 시작·종료를 합성하지 않는다.
- Notify 액션은 게이트가 활성화된 후에만 디스패치됨

#### 프리셋 목록

| Preset                 | OSC                       | 동작                                      |
| ---------------------- | ------------------------- | ----------------------------------------- |
| `sync-cwd`             | OSC 7                     | 그룹 내 터미널 CWD 동기화                 |
| `set-wsl-distro`       | OSC 9;9                   | WSL distro 이름 추출                      |
| `sync-branch`          | OSC 133;E (git 명령 감지) | 그룹 내 터미널 브랜치 동기화              |
| `notify-on-fail`       | OSC 133;D (exitCode ≠ 0)  | 실패 알림                                 |
| `notify-on-complete`   | OSC 133;D (exitCode = 0)  | 성공 완료 알림                            |
| `set-title-cwd`        | OSC 7, OSC 9;9            | 탭 제목을 CWD로 변경                      |
| `notify-osc9`          | OSC 9 (sub-code 없음)     | 터미널 알림                               |
| `notify-osc99`         | OSC 99                    | 터미널 알림                               |
| `notify-osc777`        | OSC 777                   | 터미널 알림                               |
| `track-command`        | OSC 133;E                 | 실행된 명령을 워크스페이스 요약에 기록    |
| `track-command-result` | OSC 133;D                 | 명령 종료 코드를 워크스페이스 요약에 기록 |
| `track-command-start`  | OSC 133;C                 | 명령 시작(preexec) 기록                   |

> **논리 프리셋 12종 vs 훅 13개.** `osc_hooks.rs` 의 `default_presets()` 는 **13개** `OscHookDef` 를 반환한다(테스트 `assert_eq!(default_presets().len(), 13)` 로 고정). `set-title-cwd` 가 OSC 7용·OSC 9;9용 **2개 훅**으로 등록되기 때문이며, 위 표는 이를 논리적으로 한 행에 묶었다.

### 8.4 Terminal renderer reflow / WebGL atlas 원칙

TerminalView의 xterm.js WebGL 렌더러는 **셀 geometry 변경**과 **옵션/상태 변경**을 엄격히 분리한다. WebGL texture atlas는 글리프를 현재 cell width/height 및 devicePixelRatio 기준으로 rasterize하므로, atlas invalidation은 실제 셀 geometry가 바뀌는 경우에만 수행한다.

atlas 는 이 pane 만의 것이 아니다 — 같은 render config 의 터미널끼리 공유되므로 아래의 모든 `clearTextureAtlas()` 는 **다른 pane 의 렌더 모델까지 무효화한다.** 그 파급 처리는 §8.20 이 소유한다.

터미널 스크롤바 geometry는 설정으로 노출하지 않는다([ADR-0217](../adr/0217-fixed-terminal-scrollbar-layout.md)). `TerminalView`는 xterm v6의 `overviewRuler.width=0`을 고정한다. 현재 고정된 xterm v6와 FitAddon은 이 값을 기본 스크롤바 폭 14px로 fallback하므로 셀 격자는 같은 우측 gutter를 계속 예약하지만, overview-ruler canvas와 그 구분선은 렌더하지 않는다. 이 고정 geometry는 런타임 설정 변경이나 추가 reflow 원인이 아니다.

#### WebGL 애드온 할당과 회수 ([ADR-0398](../adr/0398-terminal-webgl-pool.md), [ADR-0402](../adr/0402-foreground-webgl-priority.md), [ADR-0407](../adr/0407-hidden-webgl-timeout.md))

`TerminalView`는 처음 양의 크기에서 xterm을 열고 `terminal-webgl-pool.ts`에 등록한다. 같은 ResizeObserver가 양축의 표시 상태를 갱신한다. WebView별 타이머 하나가 실제 생성 시도 사이 150ms를 보장하고 실행 시 보이는 대기자 중 현재 포커스를 우선한다. 스택에서는 활성 레이어만 표시되며 숨긴 레이어는 포커스 여부와 관계없이 배정 대상에서 제외한다. 포커스 변경은 크기가 그대로여도 풀에 통지한다.

12개가 모두 사용 중이고 전경 대기자가 있으면 가장 오래 숨은 애드온을 다음 생성 차례에 회수한다. 모두 보이는 경우에는 150ms 이상 포커스된 대기자에게만 자리를 양보한다. 포커스 없는 소유자 중 배정 또는 마지막 포커스 획득이 가장 오래된 터미널을 대기열로 돌려보낸다. 같은 우선순위끼리 교체하지 않는다. 배정 직전에 호스트 크기를 다시 확인하며 포커스나 표시가 달라지면 다시 판단한다.

전경 수요가 없어도 WebGL 소유자의 호스트가 30초 연속 숨겨지면 해당 애드온을 회수한다. 숨길 때 한 번 예약하고 표시 복귀·조기 회수·폐기 시 취소한다. 실행 직전에 호스트가 이미 보이면 해제하지 않고, 표시 알림이 생략되는 짧은 전환에 대비해 유예를 다시 건다. 숨은 채 출력이 들어와도 PTY와 xterm 버퍼를 유지하고, 다시 보일 때 같은 터미널로 재배정을 요청한다.

해제 시 xterm이 DOM 렌더러로 교체하고 공유 atlas 소유권을 반납한다. 기존 캔버스 분리 후에만 `WEBGL_lose_context`를 호출하므로 의도한 반환은 호스트의 손실 진단에 들어가지 않는다. 초기화 오류와 xterm의 3초 복구 실패는 해당 xterm 수명 동안 DOM으로 남긴다. 정상 회수 뒤 차례가 오면 같은 xterm에 새 애드온을 붙인다. 렌더러 교체는 xterm의 선택 갱신과 전체 다시 그리기를 사용하며 fit·PTY resize·atlas clear를 별도로 요청하지 않는다. 숨김 복귀의 기존 reflow와 §8.20 공유 무효화는 계속 적용한다.

WebGL은 셀 폭을 장치 픽셀 단위로 내림하고 DOM은 소수 폭을 사용한다. 회수 후 WebGL 재할당을 기다릴 때 호스트가 직전 양의 크기와 같고 마지막 WebGL fit의 행·열이 유지되면 임시 DOM의 격자 제안 차이만으로 재조정하지 않는다. 미완료 resize와 보류된 reflow, checkpoint와 원격 제어 변경에는 이 예외를 적용하지 않는다. 복귀 시 다시 그리기와 공유 atlas 처리는 동일하다.

#### Reflow 허용 조건

`fit()` + `clearTextureAtlas()` + `refresh()` 조합은 비용이 크고 WebGL renderer 내부 atlas를 재생성한다. 이 경로는 다음 경우에만 호출한다.

- `fontSize` / `fontFamily` 변경: cell width/height가 바뀌므로 `fit()` 후 atlas를 재생성한다.
- 브라우저 zoom 또는 monitor DPR 변경: glyph rasterization 해상도가 바뀌므로 atlas를 재생성한다.
- 숨김(`display: none`, 0×0) 상태에서 실제 크기로 복귀: 숨겨진 동안 남은 stale canvas를 `clearTextureAtlas()` + `refresh()`로 즉시 복구한다. `FitAddon.proposeDimensions()`가 현재 xterm `cols/rows`와 같고 hidden 중 보류된 reflow가 없으면 buffer를 건드리는 `fit()`은 수행하지 않는다. geometry 변경이나 보류된 reflow가 있으면 guarded fit 뒤 새 geometry용 atlas를 한 번 더 재생성한다.

#### Reflow 금지 조건

다음 변경은 xterm option 또는 overlay 상태만 바꾸며 cell geometry를 움직이지 않는다. 따라서 `fit()`, `clearTextureAtlas()`, `refresh()`를 직접 호출하지 않는다.

- activity 변경(Codex/Claude 시작·종료, shell 복귀)
- native cursor hidden 토글 및 overlay caret 활성화/비활성화
- cursor shape / cursor blink / cursor color 변경
- theme 색상 변경
- focus 변경 및 단순 overlay caret 위치 갱신

#### 비활성 워크스페이스의 reflow 지연 (dirty flag)

WorkspaceArea는 비활성 워크스페이스를 `display: none`으로 숨기므로 해당 TerminalView의 컨테이너는 0×0이 된다. 그러나 폰트/DPR 변경 effect와 matchMedia DPR 리스너는 모든 마운트된 인스턴스에서 실행되므로, 가드 없이 두면 다음 두 부작용이 발생한다.

1. `fit()`이 0×0 컨테이너에서 cols/rows=0을 계산해 `terminal.onResize` → PTY resize ioctl로 전파된다 → 비활성 워크스페이스의 셸이 잘못된 크기로 SIGWINCH를 받는다.
2. `clearTextureAtlas()` + `refresh()`는 paint가 일어나지 않는 hidden 캔버스에서 무의미하며, 진짜로 보일 때의 atlas는 여전히 stale이다.

따라서 TerminalView는 두 개의 ref로 상태를 추적한다.

- `isContainerHiddenRef` — ResizeObserver 콜백 종료 시 마지막 entry의 `isNowHidden` 값으로 갱신. 현재 hidden 여부를 폰트/DPR effect에서 동기적으로 조회할 수 있다.
- `reflowDirtyRef` — hidden 상태에서 위 트리거가 실행되면 즉시 reflow 대신 `true`로 마킹.

ResizeObserver의 hidden→visible 분기에서는 `FitAddon.proposeDimensions()`가 계산한 grid와 dirty 상태를 먼저 구분한다. 제안된 `cols/rows`가 현재 xterm grid와 같고 `reflowDirtyRef` 및 remote-return backend dirty가 없으면 `clearTextureAtlas()` + `refresh()`만 동기적으로 수행한다. 이 경로는 xterm buffer/PTY 크기를 바꾸지 않으며 Windows output quiet gate도 기다리지 않는다. 제안 grid가 달라졌거나 hidden 중 font/DPR reflow가 보류됐으면 stale canvas를 `clearTextureAtlas()` + `refresh()`로 먼저 제거하되, buffer를 바꾸는 `fit()`은 write queue drain과 기존 ConPTY quiet window를 모두 거친 뒤 단일 atlas 재생성과 함께 수행한다. 늦게 도착한 이전 폭의 ConPTY repaint를 새 grid에 파싱하지 않기 위해서다. reflow dirty는 fit이 끝난 뒤 `false`로 클리어한다. 같은 integer 크기 가드도 dirty 플래그를 함께 검사해 보류된 reflow가 누락되지 않도록 한다. 이 복구 요청의 atlas 재생성 플래그는 queue drain을 기다리는 동안 뒤의 일반 resize 요청과 OR 병합되므로 유실되지 않는다. 대기 중 다시 hidden으로 전환되면 atlas 재생성과 remote-return backend resize 플래그를 각각 dirty ref로 이관한 뒤 fit 요청만 취소한다. remote-return backend dirty는 resize가 성공한 뒤에만 지우며, 거부 또는 timeout이면 visible 상태에서 최신 geometry로 재시도한다.

이 메커니즘은 §8.4의 "0×0 hidden 상태에서 실제 크기로 복귀할 때만 atlas 재생성" 원칙을 위반하지 않는다. 오히려 hidden 동안 발생한 폰트/DPR 변경을 그 단일 transition에 합류시켜 reflow 호출을 추가하지 않는다.

최초 마운트의 0축 크기는 renderer 시작만 막고 terminal session 시작은 막지 않는다([ADR-0161](../adr/0161-rendererless-terminal-session-startup.md)). `TerminalView`는 xterm의 기본 `80×24` grid로 PTY를 만들고 output listener·cache/snapshot replay·rendererless checkpoint를 연결한다. xterm parser와 buffer는 `terminal.open()` 전에도 byte를 처리하므로 그 사이 출력과 Remote checkpoint가 보존된다. `ResizeObserver`가 최초 양의 폭과 높이를 보고하면 같은 xterm instance에 DOM renderer를 정확히 한 번 열고 fit/WebGL/focus를 수행하고, 그 첫 fitted grid를 authoritative PTY geometry로 동기화한다. 이 동기화는 PTY 생성 또는 초기 local-control 판정과 순서가 뒤집혀도 dirty 상태를 유지하고 성공할 때까지 기존 backend resize retry 경로를 사용한다. 0축 entry 자체로는 `fit()`이나 PTY resize를 보내지 않는다.

**워크스페이스 전환은 remount 가 아니다.** `WorkspaceArea` 는 공통 `PaneGrid`에서 비활성 pane 박스를 `display:none`으로 감추고, `TerminalView` 의 xterm/PTY 수명은 `[instanceId, profile, …]` 에 달려 있으며 `resizePane` 은 pane id 를 보존한다. 따라서 전환도 pane resize 도 `TerminalView` 를 unmount 하지 않고, `TERMINAL_ATTACH_SNAPSHOT_MAX_BYTES` snapshot replay 는 두 경로 어디에도 없다 — 남는 것은 위 hide→show 복귀의 atlas 재생성과 공통 스케줄러를 통과하는 fit 하나다. 프로필 변경이나 숨은 pane 회수(#269)는 컴포넌트를 해제한다. 워크스페이스 간 이동은 레이어 ID와 마운트를 유지한다([ADR-0391](../adr/0391-pane-workspace-drop-placement.md)). 폭주 중 레이아웃 변경이 프론트를 수십 초 무응답으로 만드는 비용은 이 replay 가 아니라 §8.8 의 출력 백로그이며, `attaches`/`attachReplayBytes` 카운터가 이 판정을 실기에서도 반증 가능하게 한다([ADR-0080](../adr/0080-output-backlog-coalescing-and-out-of-band-frontend-vitals.md)).

**스택 레이어 전환도 remount 가 아니다**([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)). `PaneGrid` 는 슬롯을 레이어 박스로 평탄화해 그린다. 각 박스는 슬롯 rect 를 그대로 쓰는 그리드 형제이고 **레이어 id 로 key** 하며, 활성 레이어만 보이고 나머지는 `display:none` 이다. 그래서 활성 레이어 전환·순서 변경·슬롯 간 레이어 이동은 `TerminalView` 를 unmount 하지 않고, 비활성 레이어는 비활성 워크스페이스 pane 과 같은 hide→show 복귀 경로(atlas 재생성 + fit 한 번)와 parser admission background 클래스를 탄다. 비활성 워크스페이스의 hidden 회수(#269)는 레이어 단위로 걸러지고 레이어가 모두 회수된 슬롯은 그리지 않는다. 시작 코디네이터는 활성 워크스페이스의 보이는 레이어 → 보이는 dock → 숨은 스택 레이어 순으로 연다.

Windows output quiet window 는 **delta 도착 시각**으로 잰다. "최근에 PTY 출력이 도착하지 않았다"는 뜻이므로 write 시점이 아니라 `applyOutputSegments` 진입에서 기록한다 — write 시점에 기록하면 stabilizer나 §8.8의 physical write FIFO에 붙들린 byte가 침묵으로 읽힌다. grid를 바꾸는 fit은 quiet window뿐 아니라 attach parser·exact repair·native stabilizer transaction과 open lexical sequence·in-flight/queued xterm write가 모두 끝날 때까지 기다린다. standalone split ESC/CSI prefix는 완결 byte가 오거나 lifecycle reset이 일어날 때까지 보류하고, xterm에 fail-open된 partial sequence도 실제 final/terminator가 올 때까지 fit barrier로 남긴다. 유한 timeout으로 한 제어 시퀀스를 old grid와 new grid 사이에 쪼개지 않는다. 이전 grid용 byte가 FIFO에 남은 채 새 grid로 넘어가는 것보다 fit 지연을 우선하므로 불완전한 시퀀스나 sustained flood에서는 fit이 오래 굶을 수 있다. exact physical boundary의 선택 설계는 [ADR-0085](../adr/0085-provenance-barrier-three-phase-geometry-cutover.md)에 있다. `pty_geometry`의 platform-independent core는 provenance capability, 고정 participant quorum, prepare/apply/adoption phase, token/status/idempotence와 lexical-neutral gate를 실행한다. 이 gate는 bundled xterm의 streaming `Utf8ToUtf32` 규칙(불완전 scalar 보류, invalid sequence 폐기·재동기화)을 먼저 적용한 codepoint만 VT transition에 넘긴다. 따라서 `ESC ] 0 ; 한`의 마지막 raw continuation `9C`는 ST가 아니고 BEL/encoded U+009C/7-bit ST만 OSC를 닫으며, decoded non-ASCII의 CSI·DCS·SOS/PM/APC 전이는 xterm VT500 table과 같은 상태를 따른다. 현재 pinned `portable-pty` fork는 Windows 전용 Read thread+`CancelSynchronousIo` handshake와 Linux PTY fd+wake pipe `poll`로 generation-scoped interruptible reader를 제공한다. native event는 `Data | Wake(generation) | EOF | Failure`를 구분하고 callback `Stop` 또는 handle teardown은 idle read를 먼저 깨운 뒤 그 terminal generation의 reader completion을 기다린다. wake는 control liveness일 뿐 byte provenance나 geometry revision을 만들지 않는다. 실제 ConPTY/Linux PTY 대조군에서도 resize 전에 이미 queued 된 byte가 resize/get-size 뒤 도착하고, `PeekNamedPipe`/`poll`이 empty를 관측한 뒤에도 보유 중인 writer가 새 byte를 만들 수 있으므로 quiet/empty는 producer barrier가 아니다. 모든 producer freeze+authoritative drain 또는 kernel byte epoch는 여전히 증명되지 않아 `exactGeometryCutover`는 false이고, Windows OpenConsole/Linux kernel 수준의 exact primitive는 issue [#643](https://github.com/kochul2000/laymux/issues/643)이 추적한다. pinned reader seam의 upstream 제안과 fork 제거는 별도 issue [#657](https://github.com/kochul2000/laymux/issues/657)이 추적한다([ADR-0089](../adr/0089-interruptible-pty-reader-is-not-provenance.md)).

#### Burst collision 방지

Codex/Claude 같은 TUI는 종료 시 `ESC[?1049l`, scrollback 재방출, footer repaint 등 많은 출력과 cursor/renderer 상태 전환을 짧은 시간에 발생시킨다. 이 시점에 activity 변경까지 겹쳐 `fit()` + `clearTextureAtlas()` + `refresh()`가 반복 호출되면 WebGL atlas rebuild가 TUI exit burst와 충돌하여 인접 pane의 glyph corruption으로 나타날 수 있다.

따라서 reflow 요청은 반드시 `requestAnimationFrame` 단위로 coalesce하고, 같은 tick 안에서 여러 번 발생해도 마지막 요청만 실행한다. activity/cursor/theme 변경 effect는 terminal option만 갱신하고, 필요한 overlay caret 갱신은 별도 updater로 처리한다. 셀 geometry reflow는 font/DPR/실제 size transition을 담당하는 전용 effect에만 둔다.

Pane divider의 ResizeObserver burst는 80ms trailing debounce로 한 번의 `fit()`으로 합친다. ResizeObserver뿐 아니라 폰트, DPR, remote control 복귀를 포함해 geometry를 바꾸는 모든 fit은 공통 스케줄러를 통과한다. PTY 출력과 세션 복원을 포함해 `terminal.write(data, callback)`로 전달할 데이터는 single-flight FIFO를 거친다. 모든 non-stabilized `Uint8Array`는 live/replay source와 무관하게 최대 64 KiB 조각으로 enqueue한다. 단독 live owner는 compatible 조각을 최대 256 KiB로 다시 합치되 다른 owner가 기다리는 turn은 최대 64 KiB만 합친다. replay는 각 64 KiB entry가 callback barrier라 단독이어도 합치지 않는다. cursor 안정화가 원자성을 부여한 frame은 자체 1 MiB 상한 안에서 한 write로 유지하고 string도 기존 원자 경계를 유지한다. xterm parser callback, 재시도 batch, native stabilizer transaction deadline/open lexical sequence, attach parser, exact repair가 남아 있으면 reflow를 실행하지 않고, 모두 끝나면 보류된 최신 fit을 한 번 실행한다. xterm이 backlog 제한으로 write를 동기 거부하면 materialize된 같은 batch와 buffer를 FIFO 선두에 그대로 유지하고 16ms 뒤 재시도한다. 구 v2 fallback의 screen-losing reattach는 queued old-epoch request를 폐기하고 그 waiter를 `onDiscard`로 종결하되 이미 수락된 parse callback은 기다린 뒤 `reset()`한다. production v3 fail-stop은 이 경로를 호출하지 않는다. checkpoint await 뒤 visible enqueue 전에도 attach epoch를 재검사하므로 clear 이후 stale segment가 다시 들어오지 않는다. 대기 중 fit 요청의 atlas 재생성 및 backend resize 플래그는 OR 병합한다. Windows에서는 이전 폭을 기준으로 만들어진 ConPTY 청크가 끝나도록 마지막 PTY 출력 뒤 최대 120ms의 quiet window를 추가하며, quiet-window 조건 자체만 최초 보류 시점부터 500ms 뒤 완화한다. 이 500ms는 parser/stabilizer/repair/FIFO 정확성 gate를 우회하는 전체 resize deadline이 아니다. Linux는 quiet window만 생략하고 같은 정확성 gate를 사용한다. 이는 xterm buffer reflow와 write parser가 서로 다른 grid에서 같은 active buffer를 갱신하는 충돌을 피하기 위한 순서다.

Remote control 복귀 fit은 `onResize`가 만드는 일반 backend 전송을 잠시 억제하고, fit이 확정한 최종 `cols/rows`를 명시적 resize 하나로 보낸다. backend resize가 성공해야 remote-return dirty를 지운다. resize가 거부되거나 1초 동안 pending이면 in-flight 상태를 해제하고 100ms 뒤 최신 geometry revision을 재시도한다. 재시도 대기 중 폰트나 container 크기가 다시 바뀌면 이전 geometry가 아니라 가장 최근 revision을 동기화한다.

`FileViewer`는 두 축으로 렌더러를 고른다([ADR-0109](../adr/0109-file-viewer-typed-preview-renderers.md)). Rust `read_file_for_viewer`가 바이트에서 정한 `kind`(`text | image | pdf | archive | binary`)와, 프론트엔드가 경로 확장자에서 정한 preview 종류다. preview 종류는 다시 두 계열로 갈린다 — document(`html`/`markdown`)는 sanitizer+CSP+sandbox iframe 을 타고, structured(`json`/`jsonl`/`diff`/`csv`/`log`/`code`)는 `ui/src/lib/preview/`의 순수 파서가 만든 값을 `ui/src/components/ui/preview/`의 컴포넌트가 React DOM 으로 그린다. structured 경로는 HTML 문자열을 만들지 않으므로 sanitizer 가 없다. 아래 확장자 외부 뷰어 매핑은 두 축 모두보다 우선한다. HTML은 sanitizer 처리 후 DOM과 인라인 CSS에서 표시할 콘텐츠가 남는지 검사한다. 크기·여백만 지정한 빈 컨테이너와 `display:none`·`opacity:0`인 하위 트리는 제외하고, `content-visibility:hidden`은 요소 자신의 배경·테두리를 보존한 채 자손만 제외한다. 상속된 `visibility:hidden/collapse` 및 0 글꼴 크기를 텍스트 판정에 반영한다. 자손의 명시적 visibility·글꼴 복원은 허용한다. 텍스트, 이미지·체크박스·기본 장식 요소, 배경·테두리·그림자 등 CSS 도형의 단서가 없으면 PC의 브라우저 등 외부 프로그램으로 열라는 안내를 문서에 넣는다. 데스크톱과 Remote가 같은 판정을 사용하며 Markdown에는 적용하지 않는다. 로딩 문구는 콘텐츠로 보존한다. 픽셀·렌더 크기를 측정하지 않는 보수적 휴리스틱이므로 클리핑·가림·배경과 같은 색 등 모든 빈 화면을 판별하지는 않는다. Remote의 빈 sandbox 경계를 유지하기 위해 부모의 iframe DOM 접근이나 측정용 추가 iframe은 도입하지 않는다. [ADR-0245](../adr/0245-empty-html-preview-os-handoff.md)에 따라 같은 함수가 빈 판정과 안전한 문서를 함께 반환하며, 데스크톱은 빈 결과를 iframe 대신 React 안내와 `OsHandoffActions` 본문 버튼으로 표시한다. HTML 원본 경로를 기존 확인 정책을 거쳐 PC 연결 프로그램에 전달하고 Source 전환은 유지한다. Remote는 안내 문서와 기존 Download를 유지하며 호스트 실행 권한을 얻지 않는다.

### 데스크톱 스프레드시트 뷰어

ODS는 calamine 호출 전에 전체 통합 문서의 반복 셀 영역(100,000셀)과 공백·문자열·문단·문자 참조의 반복 확장량(8 MiB)을 검사한다. ZIP 해제 바이트 상한만으로는 XML의 반복 지시가 만드는 할당을 제한할 수 없기 때문이다.

[ADR-0242](../adr/0242-readonly-spreadsheet-viewer.md): `.xls`, `.xlsx`, `.xlsb`, `.ods`는 외부 뷰어 매핑 다음에 전용 `SpreadsheetPreview`로 연결한다. Rust calamine이 시트 목록과 선택 시트의 sparse 셀 값을 반환하고 React가 현재 시트 검색·TSV 복사를 담당한다. [ADR-0244](../adr/0244-spreadsheet-selection-and-windowed-scroll.md)에 따라 고정 28px 행 높이·144px 열 너비와 스크롤 위치로 보이는 행·열+여유 영역만 렌더링하며 페이지 UI는 없다. 작은 시트는 창 너비로 늘리지 않는다. 행·열 머리글 클릭/드래그, 셀 직사각형 드래그와 Shift 확장으로 선택한다. 선택은 필터 결과 좌표로 유지하고 검색·시트 변경 시 초기화한다. 표 포커스의 브라우저 `copy` 이벤트는 화면 밖을 포함한 선택 범위를 TSV로 제공한다. 가장자리 드래그는 자동 스크롤한다. 긴 셀은 한 줄 생략하고 툴팁에 전체 값을 표시한다. Rust는 표시 상한을 처음 초과하면 셀 순회를 중단하며, 잘린 응답의 크기는 중단 시점까지 관측한 좌표 기준이다. 파일 변경/시트 전환의 늦은 응답은 폐기한다. XLSX/XLSB 원본 16 MiB, ZIP 해제 64 MiB(XLS/ODS 제한은 아래), 표시 10,000행·256열·100,000셀·값 4 MiB 상한을 두며 잘림은 화면에 알린다. 기존 Remote 파일 읽기와 FileViewerContent는 바꾸지 않는다.

[ADR-0246](../adr/0246-spreadsheet-demand-driven-reading.md): `SpreadsheetStreams`는 Tauri managed state로 최대 4개 reader 작업자를 소유한다. open은 첫 100행을, next는 같은 reader에서 다음 100행을 반환하며 구간 사이에는 채널에서 대기한다. XLSX/XLSB 셀은 look-ahead 하나 외에 요청 전 파싱하지 않는다. 파일 ZIP 안전 검사와 공유 문자열 준비는 선행한다. XLS/ODS는 calamine 선행 파싱 때문에 원본 2 MiB까지만 허용하며 ODS는 압축 해제/반복 문자열 8 MiB·반복 셀 100,000셀까지다. UI는 하단 접근에서 단일 next 요청을 보내고 기존 총량 상한 안에서 읽은 구간만 누적한다. 검색·복사는 읽은 범위에 한정된다고 표시한다. 파일·시트 전환/닫기와 늦은 open 응답에서 close로 reader를 해제한다. 스크롤 뷰포트 padding은 0으로 하여 sticky 헤더 위 틈을 막는다.


`FileViewer`는 열려 있는 파일을 호스트 OS로 넘기는 두 동작(`open`/`reveal`)을 버튼으로도 노출한다([ADR-0193](../adr/0193-viewer-os-handoff-buttons.md)). 대상 파일은 콘텐츠 종류와 무관하게 하나뿐이므로 버튼은 본문 렌더러가 아니라 오버레이 헤더(`FileViewerOverlay`)가 소유하고 — 바이너리·archive·PDF·외부 터미널 뷰어·읽기 실패에서도 같은 자리에 있다 — 미리보기가 없는 `kind: "binary"` fallback에서만 콘텐츠 자리에 라벨 버튼을 한 벌 더 그려 다음 행동을 유도한다. 터미널 path-link의 Ctrl/Ctrl+Shift 클릭과 **같은 백엔드 커맨드**(`open_in_os`)와 **같은 확인 정책**(`os-handoff.ts`)을 쓰며, 확인 대화상자·커맨드 호출·실패 상태는 `useOsHandoff` 훅이 소유한다. 확인은 `terminal.pathLinkOsOpenConfirm`을 따르지만 `terminal.pathLinkOsOpenEnabled`는 적용하지 않는다 — 그 키는 밑줄 위 수정자 클릭의 입력 소유권 스위치이고 버튼에는 그 충돌이 없다. spawn 실패는 pane에 귀속되는 알림 대신 버튼 옆 인라인 오류로 보여 주고, 그 상태는 경로로 스코프해 다른 파일로 이동하면 따라붙지 않는다. 아직 파일을 고르지 않은 prompt 모드에는 대상이 없으므로 버튼을 그리지 않는다.

`FileViewer`의 확장자 외부 뷰어는 `ExtensionViewer { extensions, command, profile }` 매핑에서 실행 프로필을 명시적으로 선택한다([ADR-0031](../adr/0031-extension-viewer-profile-path-conversion.md)). 프론트엔드는 shell 문자열을 조립하지 않고 `{ command, path }` 구조화 요청과 선택된 profile 이름을 `create_terminal_session`에 전달한다. Rust는 확장자·command·profile이 현재 settings 매핑과 정확히 일치하고 profile이 존재하는지 검증한 뒤, `profile.commandLine`으로 WSL/PowerShell 환경을 판별한다. Windows drive ↔ `/mnt/<drive>` 및 Linux path ↔ `\\wsl.localhost\<distro>` 변환은 `path_utils`에서 수행하고, 대상 shell 규칙으로 path 인자 하나를 quote한 뒤 startup command를 만든다. explicit WSL pure-Linux UNC를 WSL profile의 로컬 경로로 축약할 때는 `commandLine`의 unquoted distro 선택과 source distro가 일치해야 하며, mismatch·bare WSL·quoted distro는 오류로 거부한다. `/mnt/<drive>`는 distro 공용이므로 이 검증에서 제외하고 Windows profile에는 explicit UNC distro를 보존한다. profile 누락·삭제 또는 startup 주입을 지원하지 않는 shell은 추론 없이 오류로 종료하며, 일반 문자열 `startupCommandOverride`는 `claude --resume <id>`와 `codex resume <id>` 두 정확한 세션 복원 형식만 허용한다([ADR-0117](../adr/0117-codex-session-restore.md)).

Remote FileViewer는 데스크톱 overlay를 복제하거나 외부 프로세스를 실행하지 않고 Remote 셸 문서 안의 Explorer 오버레이로 표시한다([ADR-0042](../adr/0042-remote-file-viewer-secret-capability.md), [ADR-0044](../adr/0044-remote-file-viewer-explicit-host-path.md), [ADR-0045](../adr/0045-remote-path-link-reuses-desktop-parser.md), [ADR-0184](../adr/0184-remote-file-viewer-in-page-overlay.md), [ADR-0198](../adr/0198-remote-file-explorer-overlay.md), [ADR-0208](../adr/0208-android-e2e-file-viewer-typed-capability.md)). 직접 경로 입력도 workspace drawer가 아니라 Explorer의 디렉터리 목록 위에서 수행한다. 연결·heartbeat는 FileViewer status를 자동 조회하지 않는다. PC 뷰어 열림은 `useFileViewerStore`의 열림 순번(`openEpoch`·`openRevision`) → `useRemoteFileViewerSignal` → `report_file_viewer_signal` → Rust `AppState.file_viewer_signal` 미러 → heartbeat 응답 `fileViewer: {open, epoch, revision}`으로 경로 없이 흐르고, Remote는 미확인 열림이면 헤더 폴더 버튼에 unread dot을 켠다([ADR-0291](../adr/0291-remote-host-viewer-unread-signal.md)). dot이 켜진 버튼을 누를 때만 active lease와 claim 성공 때 발급된 `fileViewerToken`으로 `fileViewer.status`를 조회해 응답 path를 파일 모드로 열고 Back은 응답 `parent` 디렉터리 목록으로 간다. host file path 입력은 PC 경로로 채워지지 않는다. 사용자가 `Open` action을 실행하면 클릭 시점의 trim된 경로를 스냅샷으로 고정한다. 성공하면 path controls를 숨기고 파일 본문으로 전환하며 Back은 직전 Explorer 디렉터리를 다시 요청한다. 실패하면 controls와 Back을 유지해 경로를 고치거나 목록으로 돌아갈 수 있다. browser는 lease/capability 전용 헤더를 사용하고, Android E2E는 caller 헤더를 주입하지 않은 채 business body에 `fileViewerAuthorization: {leaseId,fileViewerToken}`을 더한다. E2E dispatcher가 이를 exact FileViewer POST에서만 제거·타입화하고, 현재 session 객체와 claim의 `{leaseId,ownerEpoch,instanceId,sessionId}`에 결합된 내부 proof로 Rust route에 전달한다. claim은 pairing lifecycle이 E2E registry의 현재 session 확인부터 `remote_access → remote_control`의 lease/binding 설치까지 유지되는 짧은 authorization commit이므로 pairing revision·session replace/revoke가 중간에 끼지 못한다. challenge/establish도 lifecycle 재획득 뒤 material revision을 다시 확인하고 registry를 변경한다. route는 frontend async bridge 전과 완료 직후 같은 receipt를 검증한다. owner/session transition이나 새 claim으로 capability가 폐기·회전되면 이미 계산한 payload도 버리고 `403`으로 fail closed하며 bridge 이후 응답은 `Cache-Control: no-store`를 사용한다. 성공 응답의 exact AEAD retry도 저장된 비밀 payload를 바로 반환하지 않고 원래 요청을 다시 복호화해 현재 receipt와 replay guard를 검증하며, 불일치하면 session을 revoke하고 outer `401`로 끝낸다. bridge는 browser에서 `readFileForViewer(path, 8 MiB)`, Android E2E에서 `readFileForViewer(path, 2 MiB)`를 호출한다. Android FileViewer inner JSON 상한은 3 MiB이고 일반 inner HTTP의 1 MiB 상한은 그대로다. frontend가 automation IPC envelope 전체의 escape 포함 JSON UTF-8 크기를 비할당 방식으로 먼저 검사한 뒤 Rust dispatcher가 같은 상한을 다시 적용한다. archive는 compressed source와 tar.gz inflate를 각각 source 상한으로 제한하고 ZIP entry scan은 5,000개에서 거부한다. directory list는 Rust가 표시 상한 1,000개에 look-ahead 한 건만 더 열거·metadata 조회한 bounded sample을 정렬한다. HTML/Markdown이면 기존 `file-preview.ts` sanitizer로 완성된 preview document를 만들고, Markdown은 데스크톱과 Remote 모두 같은 `marked` 동기 GFM 렌더러와 내장된 `github-markdown-css`를 사용한다. Preview 응답은 원문 `content`를 중복하지 않으며, 오버레이는 일반 text를 `textContent`, image를 제한된 data URL, preview document를 sandbox iframe `srcdoc`으로만 렌더하고 잘린 preview에는 경고를 함께 표시한다. 문서 제목은 host path를 포함하지 않는 일반 이름으로 유지하고, 직접 경로 입력은 모바일 자동 대문자화를 끈다. Remote 표면은 `extensionViewers` 매핑을 의도적으로 무시한다. 호스트 터미널에서 실행되는 외부 viewer는 Remote 오버레이로 투영할 수 없고, remote 파일 읽기가 새 호스트 프로세스 실행 권한으로 확장되어서는 안 되기 때문이다.

Remote xterm의 세 경로 발견 트리거도 같은 FileViewer 권한 경계와 명시적 host path action을 사용한다([ADR-0148](../adr/0148-bounded-multi-path-selection-links.md), [ADR-0188](../adr/0188-path-link-ambient-detection-triggers.md), [ADR-0220](../adr/0220-path-link-stable-frame-lifetime.md)). 브라우저는 `{terminalId, mode, lines, caret?}`만 `/remote/v1/file-viewer/path-link`로 보내며 CWD나 조합된 path를 제안하지 않는다. `mode`는 `selection`(드래그, route 상한 8줄·4,096자), `point`(탭·클릭, 1줄과 UTF-16 `{lineIndex,index}` caret), `screen`(유휴 viewport, 64줄·8,192자)이다. 서버(`viewer_routes.rs`)가 mode별 상한과 caret 범위를 검사하고 원문을 trim하지 않으며, `fileViewer.pathLink` frontend bridge가 desktop `useTerminalStore`의 최신 CWD와 `useSettingsStore.terminal` 설정을 읽어 위 §8.6과 같은 bounded 후보 추출 → `joinCwdPath` → 중복 제거 → `statPaths` 흐름을 실행한다. 존재하는 파일과 디렉터리를 `{token,path,kind,lineIndex,startIndex,endIndex}`로 반환하고 Remote는 파일을 viewer render, 디렉터리를 explorer list로 연다([ADR-0198](../adr/0198-remote-file-explorer-overlay.md)). page는 드래그 selection을 trailing debounce하고 pointer-up에서 최종 검증하며, URL이나 기존 밑줄이 아닌 단일 탭만 `point`로 평가한다. 출력이 500ms 멈추면 `screen`을 한 번 평가한다. write 완료 시 모든 scope의 저장 token을 안정된 xterm 셀 원문과 비교해 바뀐 항목만 폐기하며, DEC 2026 mode 중에는 아직 표시되지 않은 중간 버퍼 판정을 reset 또는 안전 timeout 뒤까지 보류한다. 살아남은 `screen` decoration은 요청 중에도 유지하고 동일한 live marker·좌표·token·path·kind 결과는 DOM identity까지 재사용한다. 성공 적용된 decoration 집합만 화면 signature를 소유한다. 모든 physical write는 화면에 없는 서버 CWD가 바뀌었을 가능성 때문에 `screen` 검증 context를 dirty로 만들고, 다음 안정 프레임 유휴 스캔은 같은 화면도 최신 CWD로 한 번 재검증한다. 취소된 요청은 새 signature를 얻지 않으며 기존 성공 집합이 살아 있으면 그 signature를 유지하고, malformed·부분 매핑 응답·decoration 일부 생성 실패나 기존 집합의 항목 탈락은 scope와 signature를 무효화한다. live selection 때문에 dirty screen을 검증할 수 없으면 기존 screen scope를 fail closed로 폐기하고 selection change가 유휴 스캔을 다시 잡는다. resize/reflow·buffer 전환·terminal/lease/capability 전환·xterm reset은 좌표나 권한이 바뀌므로 전면 폐기하지만, 일반 write와 scroll은 marker를 유지한 채 유휴 스캔만 다시 잡는다. `point`·`screen` 응답은 `mapPathLinkParts`와 `pathLinkPartsCurrent`가 최신 줄의 같은 셀에 같은 token이 남았는지 확인하고, 각 범위는 실제 xterm cell width(CJK·전각 포함)로 surface-local 좌표에 매핑한다. revision·terminal·lease·capability가 바뀐 늦은 응답은 버리고, 실제 파일 내용은 검증된 밑줄 클릭 뒤 기존 render 요청에서만 읽는다.

`FileViewer`의 외부 터미널 뷰어 root는 flex 부모 안에서 `min-width: 0`과 `flex: 1`을 유지해 사용 가능한 폭을 terminal host까지 전달한다(#446). 최초 관찰 폭이 0이어도 ADR-0161에 따라 vi 프로세스와 output attach는 시작하지만 DOM renderer는 양의 폭을 기다리므로, flex 경계가 올바르지 않으면 화면만 계속 보류된다. `PaneControlBar`의 root/content slot, `ViewRenderer`의 terminal wrapper, `TerminalView`의 최상위 wrapper도 모두 `min-width: 0`과 overflow clipping을 유지한다. xterm canvas의 이전 고정 폭이 flex item의 intrinsic minimum으로 역전파되면 pane이 좁아져도 관찰 대상 host가 줄지 않아 `ResizeObserver`와 `fit()`이 새 열 수를 계산하지 못하고, 오래된 넓은 canvas가 잘리면서 scrollback이 좌우에 반복된 것처럼 보인다. 각 flex 경계가 실제 pane 폭까지 줄어들어야 buffer reflow와 renderer 크기 갱신이 같은 geometry를 사용한다.

Legacy in-box ConPTY는 폭 변경 뒤 현재 화면을 `ESC[?25l (ESC[8;<rows>;<cols>t)? ESC[H ... ESC[?25h` 프레임으로 다시 출력했지만, 번들 `1.23.251008001`은 normal buffer+scrollback 폭 변경에서도 이 host repaint를 내보내지 않는다. 지원 Windows 빌드는 번들 배치를 필수로 하므로 legacy 런타임은 제품 경로에서 도달할 수 없고, ADR-0026의 resize repaint 필터와 그 arm 배선은 제거했다. live PTY 출력은 어떤 repaint 필터도 거치지 않고 xterm write FIFO로 들어간다. legacy in-box 런타임을 명시적으로 다시 지원한다면 스트리밍 필터 알고리즘을 git 이력(`ui/src/lib/conpty-resize-repaint-filter.ts`)에서 되살리는 것이 선행 작업이다. Rust OSC 파이프라인과 raw output ring, Linux와 alternate buffer 동작은 변경하지 않는다([ADR-0067](../adr/0067-bundled-conpty-output-and-staging-contract.md)).

xterm 6.0.0의 wider reflow는 제거된 soft-wrap 행 주변에 stale `isWrapped`를 남길 수 있다. dependency는 6.0.0으로 고정하고 upstream commit `e9c648f`의 수정 패치를 `postinstall`에서 적용한다. 이 패치는 완전히 합쳐진 줄만 wrap을 해제하며, 여전히 여러 행에 걸친 문단의 마지막 유지 행은 continuation을 보존한다. 연속 폭 변경으로 문단이 끊어지지 않도록 데스크톱 ESM·CJS와 Remote CJS에 같은 보정을 적용한다. 셀 격자 스위트는 제품 ESM을 사용하고 세 번들의 실제 셀·wrap 상태를 함께 검증한다. patch target이 달라지면 설치를 실패시켜 검토 없이 다른 bundle에 부분 적용되지 않게 한다.

#### Native Windows synchronized-output transaction / WSL strict park metadata

PC WebView의 live PTY 출력은 공통 tracked xterm write FIFO에 들어가기 직전에 terminal별 host 정책을 적용한다([ADR-0076](../adr/0076-codex-in-frame-cursor-park.md), [ADR-0078](../adr/0078-wsl-in-frame-cursor-park-metadata.md), [ADR-0221](../adr/0221-codex-position-first-in-frame-cursor-park.md), 선행 [ADR-0053](../adr/0053-native-windows-synchronized-output-cursor-transaction.md)). Rust는 실제 PTY spawn에 사용한 `cmd_path`의 basename과 target OS로 `InitialExecutionHost`를 한 번 분류해 `create_terminal_session` 결과의 `initialExecutionHost`로 반환한다. `nativeWindows`만 byte stabilizer를 활성화한다. `wsl`은 byte-for-byte pass-through를 유지하면서 아래 strict in-frame park의 reset metadata만 판정하고, `directSsh`, `nonWindows`, `unknown` 및 별도 browser Remote renderer는 metadata 판정도 하지 않는 pass-through다. UI가 user agent·profile 이름·런타임 activity로 이 값을 재추론하지 않는다.

stabilizer는 문자열 디코딩이나 정규식 치환이 아니라 `Uint8Array` 스트림 상태 머신이다. 7-bit `CSI ? 2026 h/l`, `CSI ? 25 h/l`, CUP/HVP(`H`/`f`), CHA(`G`)만 의미 토큰으로 분류하고, OSC(BEL/ST)와 DCS/APC/PM/SOS(ST)는 framing만 추적해 payload 안의 CSI 모양 바이트를 해석하지 않는다. singleton `?2026h`부터 출력 후보를 보류하고 legacy out-of-frame 문법 하나와 strict in-frame 두 순서만 성공으로 인정한다.

- **legacy out-of-frame restore**: `?2026l` 직후 정확한 `?25l` → 하나 이상의 CUP/HVP/CHA → `?25h`. frame 안의 singleton `?25h`만 제거한 frame+restore를 **tracked write 하나**로 enqueue한다.
- **Codex 0.145 in-frame park**: 열린 frame의 singleton `?25h` 뒤에 하나 이상의 CUP/HVP/CHA가 연속하고 `?2026l`로 즉시 닫힌다. final show는 xterm의 앱 DECTCEM 상태를 위해 보존하고 frame을 즉시 **tracked write 하나**로 enqueue하며, `frameEndCursorAuthoritative` metadata를 함께 보낸다. show/position/reset 사이에 다른 byte·control·CSI가 끼면 이 문법으로 인정하지 않는다.
- **Codex 0.150+ position-first in-frame park**: 열린 frame의 하나 이상의 연속 CUP/HVP/CHA 뒤에 singleton `?25h`가 오고 `?2026l`로 즉시 닫힌다. final position과 show를 모두 보존한 채 위와 같은 atomic write와 metadata를 보내며, position/show/reset 사이에 다른 byte·control·CSI가 끼면 인정하지 않는다([ADR-0221](../adr/0221-codex-position-first-in-frame-cursor-park.md)).

세 정상 문법은 이미 1 MiB 상한으로 제한되므로 일반 tracked writer의 청크 분할을 적용하지 않고 `terminal.write` 한 번으로 전달한다. legacy는 frame end와 restore 사이, 두 in-frame park 순서는 final show와 position 사이에 parser callback 경계가 생기지 않는다. cache·snapshot·복원 구분선·backend mode 합성은 stabilizer를 통과하지 않는다.

WSL의 terminal별 `WslInFrameCursorParkRecognizer`는 두 strict in-frame 문법을 읽기 전용으로 판정한다. 청크 사이에는 CSI/control-string lexical state만 유지하고, 바이트를 보류·삭제·치환·재정렬하지 않으며 받은 모든 바이트를 같은 호출에서 반환한다. strict `?2026l`이 완결되면 그 token만 별도 tracked write가 되도록 현재 청크를 나누고 해당 write에 `frameEndCursorAuthoritative`를 붙인다. 따라서 같은 PTY 청크 안의 앞선 legacy reset까지 metadata가 번지지 않으며, split CSI는 다음 write의 parser 연속 상태에서 정확한 reset handler가 metadata를 소비한다. 불완전 문법은 metadata 없이 즉시 fail-open하고 legacy out-of-frame restore는 원자화하지 않는다. 최초 attach, 사용자 terminal recreate, unmount와 구 v2 fallback 재부착은 partial token과 열린 frame을 폐기한다. production v3 transport/credit failure는 stream 교체 없이 fail-stop한다.

첫 frame-start 바이트의 monotonic 시각부터 50ms인 `D_hold`를 frame body와 restore 대기가 공유하며 `?2026l`에서 다시 시작하지 않는다. 보류 상한은 1 MiB다. 문법 불일치·timeout·상한 초과는 보류한 원본을 순서와 바이트 그대로 fail-open한다. 이때 OSC/DCS/APC/PM/SOS 내부였다면 해당 control string의 실제 terminator까지 추가 바이트를 보류 없이 통과시키면서 lexical state만 유지하고, 끝난 뒤에만 새 transaction을 탐색한다. 최초 attach·사용자 recreate·unmount와 구 v2 fallback의 gap/교체는 이전 generation의 보류 바이트, parsed callback, timeout, 후속 animation frame을 폐기한다. 폐기된 parsed callback은 실행하지 않되 이전 attach 체인이 영구 대기하지 않도록 별도 lifecycle 취소 waiter만 해제한다.

정상 transaction write callback 뒤에는 public `terminal.refresh(0, rows - 1)`를 즉시 한 번, 다음 `requestAnimationFrame`에 한 번 더 호출한다. 이 settle은 geometry를 바꾸지 않으므로 `fit()`, `clearTextureAtlas()`, xterm private renderer API를 호출하지 않는다. xterm의 helper textarea와 composition view는 기존 `CompositionHelper`/public render 경로가 계속 소유하며 stabilizer가 DOM 위치·focus·value·composition event를 조작하지 않는다.

#### 테스트 요구사항

TerminalView renderer 경로를 수정할 때는 다음 회귀 테스트를 유지하거나 추가한다.

- font 변경은 한 프레임에 coalesce된 reflow를 예약하고 `clearTextureAtlas()`를 호출한다.
- activity 토글(Codex 시작/종료)은 reflow를 호출하지 않는다.
- cursor shape/blink 변경은 option만 갱신하고 reflow를 호출하지 않는다.
- 같은 integer size의 ResizeObserver entry는 `fit()`을 호출하지 않는다.
- 0×0 hidden 상태에서 제안 xterm grid가 현재 `cols/rows`와 같게 복귀하면 `fit()`/PTY resize 없이 atlas clear + refresh만 수행한다.
- hidden(0×0) 컨테이너에서 font/DPR 변경이 발생해도 `fit()` 및 `clearTextureAtlas()`를 즉시 호출하지 않는다 (dirty 마킹만 수행).
- hidden→visible 전환 시 stale canvas는 즉시 atlas clear + refresh하고, 실제 geometry 변경 또는 보류된 dirty는 guarded 단일 `fit() + clearTextureAtlas() + refresh()`로 소비한다. 뒤의 일반 fit이 합류하거나 대기 중 다시 hidden이 되어도 atlas/backend sync 요구를 유지한다.
- PTY 출력 또는 세션 복원 write callback이 남아 있는 동안 ResizeObserver, font, DPR reflow를 실행하지 않고, queue drain 뒤 누적 플래그를 포함한 fit을 정확히 한 번 실행한다.
- xterm backlog가 write를 동기 거부하면 거부된 원본 청크를 유실하지 않고 parser 진행 뒤 재시도하며, 그동안 fit을 차단한다.
- 구 v2 fallback의 screen-losing reattach는 queued old-epoch write를 폐기하면서 parsed/replay waiter를 종결하고, checkpoint await 뒤 epoch를 재검사하며, accepted in-flight parse가 끝난 뒤에만 reset하여 snapshot byte를 중복 적용하거나 attach chain을 멈추지 않는다. production v3 fail-stop은 이 reset 경로를 사용하지 않는다.
- Windows의 120ms output quiet 조건은 최초 보류 뒤 500ms에 완화하지만 parser/stabilizer/repair/FIFO가 남아 있으면 fit을 계속 차단한다. Linux는 quiet 조건만 생략하고 같은 정확성 gate를 적용한다.
- remote control 복귀는 visible/hidden과 same/changed geometry 모두에서 최종 크기를 보호된 backend resize 하나로 동기화하고, 거부·1초 timeout·in-flight geometry 변경 시 dirty를 유지해 최신 revision을 재시도한다.
- Windows normal buffer의 scrollback 폭을 줄이거나 넓힐 때 청크 경계에서 분할된 직접 home marker와 `CSI 8;<rows>;<cols>t` 삽입형 marker를 인식하고, 탐색 창 끝에서 start marker가 완성된 frame에도 별도 완료 창을 적용한다. fit 중 `baseY`가 1에서 0으로 줄어드는 얕은 scrollback도 보호한다. start 전 또는 split start 보류 중 여러 번 재무장하면 arm 수만큼 frame을 제거하고, 제거 중 재무장하면 현재 frame의 완료 또는 만료 뒤 다음 frame을 탐색한다. 실패한 backend resize의 arm을 취소해도 앞선 arm의 자체 deadline은 유지한다.
- Native Windows live delta만 DEC 2026 transaction으로 안정화한다. WSL은 byte-for-byte pass-through를 유지하면서 Codex 0.145의 `?25h` → position → `?2026l`과 Codex 0.150+의 position → `?25h` → `?2026l` strict tail reset에만 metadata를 붙이고 legacy frame은 보류하지 않는다. 직접 SSH/Linux/unknown, cache/snapshot replay는 metadata 없는 pass-through다. native legacy exact restore 성공 시 transient in-frame singleton `?25h`만 빠지고, 두 strict tail은 final show를 보존한 채 다음 청크 대기 없이 즉시 방출한다. native의 정상 transaction은 일반 write 청크보다 큰 frame도 `terminal.write` 한 번으로 전달되며 write callback 뒤 public refresh가 정확히 두 번 실행된다. 활성 IME preedit의 focus/value는 유지되고 composition commit은 human-input 경로로 정확히 한 번만 전달되며, in-frame park의 final buffer cursor가 IME 앵커로 채택된다. WSL 통합 테스트는 두 strict reset 모두 legacy settle timeout을 만들지 않고, frame-open과 reset 사이에 animation frame이 끼어도 조합이 없을 때 이미 그린 overlay caret의 opacity·geometry를 유지하는지 고정한다. 같은 열린 frame 안의 활성 조합은 public buffer가 footer로 이동해도 컨트롤러 앵커를 기준으로 preview·composition caret·helper 앵커를 다음 음절까지 갱신하고, 조합 종료는 preview를 즉시 지우고 helper를 원복하면서 non-composition caret 동결을 유지해야 한다.
- split CSI/control string, payload 안의 fake marker, 문법 불일치, 50ms timeout, 1 MiB 초과, unterminated control string, attach generation 교체를 각각 회귀 테스트로 고정한다. fail-open 결과는 원본 바이트와 순서가 같아야 한다. transaction 밖 standalone lone ESC/partial CSI는 자체 deadline 없이 실제 final까지 보류한 뒤 원본을 방출하며 attach reset에서만 폐기한다. prefix를 이미 방출한 뒤 transaction timeout·상한 fail-open이 발생하면 재출력하지 않는 `passEscape`/`passCsi`/`passControl` lexical 상태로 이어가 실제 terminator/final까지 payload 안의 marker 모양 바이트를 다시 해석하지 않는다. CSI를 취소하는 새 ESC는 timeout·상한 뒤 pass 상태에서도 현재 바이트를 아직 방출하지 않은 다음 escape opener로 재소비해 실제 frame reset을 놓치거나 후속 프레임 밖 tail을 권위화하지 않아야 한다. `awaitingRestore`에서 이 ESC가 다음 `?2026h`를 시작하면 이전 transaction은 그 ESC 직전까지만 fail-open하고 새 frame transaction이 해당 ESC를 소유한다. 2026을 포함한 결합 private-mode reset은 실제 frame latch를 닫되 singleton strict reset metadata를 받지 않는다. 두 strict tail과 결합 reset은 Native/WSL 모두 one-chunk와 모든 split boundary를 고정하고, strict tail은 복수 position, interruption, position-only 거부를 추가로 검증하며 native는 position-first 성공 시 final show 보존·즉시 metadata·deadline 부재를 검증한다. WSL recognizer는 같은 청크의 legacy+strict reset metadata 범위와 lifecycle reset도 별도로 고정한다.
- terminal을 감싼 각 flex 경계는 `min-width: 0`과 overflow clipping을 가져 xterm canvas의 intrinsic width가 pane 축소를 막지 않는다.

### 8.5 Shadow cursor / DECTCEM 주차 상태

Codex overlay caret의 DEC 2026 프레임 안/밖 판정은 xterm.js 렌더 모드가 아니라 parser 경계가 권위 소스다.

- `CSI ? 2026 h/l` parser handler가 activity 분류와 무관하게 `ShadowCursorState.isDec2026FrameOpen`을 열고 닫는다. 웹뷰 리로드나 초기 감지 중 `?2026h`가 shell/미분류 상태에서 먼저 와도 같은 프레임의 `?25h`를 park로 오인하지 않는다.
- `terminal.modes.synchronizedOutputMode`와 `syncOutputActiveRef`는 xterm의 표준 렌더 억제 구간 판정, 헬퍼 textarea caret 숨김, 중복 repaint 차단에 사용한다. 별도 `syncOutputCursorGateActive`는 DOM focus·blur·selection의 직접 renderer 우회가 프레임 내부 cursor를 그리지 못하게 raw gate reason을 유지한다(§8.22, [ADR-0079](../adr/0079-dec2026-cursor-gate-lifecycle-bypass.md)). xterm.js는 1초 safety timeout 뒤 mode를 `false`로 바꿀 수 있으므로 DECTCEM `?25h` 주차 분류나 parser frame-open settle 판정에는 사용하지 않는다.
- DEC 2026이 활성이고 IME composition이 없을 때는 **non-composition overlay caret의 마지막 opacity·geometry를 그대로 동결**한다([ADR-0008](../adr/0008-shell-cursor-shadow-cursor.md)). 포커스 상실·미오픈·scrollback 이동처럼 즉시 가시성을 잃어야 하는 상태는 동결보다 우선한다. native Windows stabilizer는 정상 transaction을 한 xterm write로 전달해 중간 paint가 보통 없지만, WSL byte pass-through는 `?2026h`와 strict park/reset 사이에 PTY write·animation frame 경계를 허용한다. 이때 sync 상태를 단순 hidden으로 계산하면 Codex `Working` 갱신마다 overlay가 사라졌다 reset 뒤 다시 나타나므로 두 host 모두 같은 "last committed frame" 규칙을 적용한다.
- **활성 IME composition은 DEC 2026 동결보다 우선한다.** xterm native composition view를 항상 숨기므로 Laymux preview가 preedit의 유일한 renderer다. 열린 frame에서도 컨트롤러가 소유한 조합 text·anchor·caret offset으로 preview와 composition caret을 갱신하고 같은 caret cell에 helper textarea를 유지한다. frame body가 옮긴 public buffer cursor는 footer일 수 있으므로 이 좌표 계산에 채택하지 않는다. `active=false` 전이는 동결 조기 반환보다 먼저 preview opacity/text를 지우고 helper의 원래 inline 위치를 복원하며, 이미 그린 non-composition caret의 opacity·geometry는 건드리지 않는다.
- 프레임 set 시 기존 trusted shadow가 있으면 그대로 유지하고, 없으면 pre-frame buffer 좌표를 임시 `hasSyncFramePosition`으로 승격한다. safety timeout 뒤 overlay가 다시 그려져도 frame body의 footer 좌표를 live buffer에서 읽지 않게 하기 위함이다.
- `isDectcemShowPark()`는 `isDec2026FrameOpen === false`이고 normal buffer일 때만 참이다. 따라서 장시간 프레임에서 모드 timeout이 발생해도 프레임 안 `?25h`는 visibility-only repaint tail로 남는다.
- native Windows stabilizer 또는 WSL metadata-only recognizer가 strict in-frame park를 확인한 write에는 `frameEndCursorAuthoritative`가 붙는다. 이 경우 `?2026l` handler 시점의 buffer cursor는 strict tail의 final position을 이미 적용했으므로 pre-frame snapshot보다 우선하고, `parkPending`을 세우지 않으며 남은 settle timer를 해제한다. metadata가 없는 legacy frame은 pre-frame snapshot을 fallback으로 쓰고 out-of-frame park 또는 timeout을 기다린다.
- settle 재무장 상한은 `parkPending` fallback 동결만 해제한다. `isDec2026FrameOpen`은 타이머나 activity 전환이 닫지 않으며 실제 `?2026l` parser 경계에서만 닫힌다.
- **`ShadowCursorState` 는 xterm 에 밀어넣는 바이트 스트림 소유다 — 스트림이 교체되면 상태도 다시 세운다**(issue #596). 구 v2 fallback에서 `TerminalOutputAttachCoordinator.consume` 이 `seqStart > expectedSeq` 로 gap 을 내면 프론트는 먼저 잃어버린 구간을 ring 에서 당겨와 이어 붙이고, ring 이 그 구간을 더 이상 보존하지 못하거나 구간이 resize 를 가로지를 때만 `terminal.reset()` + snapshot replay 로 재부착한다([ADR-0072](../adr/0072-terminal-output-gap-sequence-exact-repair.md)). 그래서 `terminal.reset()` 바로 옆에서 `createShadowCursorState()` 로 상태를 다시 만들고, park settle 타이머를 해제한다. production v3는 이 gap-repair/재부착 경로를 쓰지 않고 §8.8의 typed fail-stop을 사용한다. 조합 스크롤 회계는 여기서 손대지 않는다 — reset 이 이미 동기 `onScroll` 을 발행하고 지나간 뒤라 여기서의 재시드는 fallback 경로의 no-op 이고, 그 창의 소유자는 §8.15 아래 #602 항목의 재구축 창이다. 초기 부착에서도 같은 코드가 돌지만 그때는 상태가 이미 초기값이라 무해하다 — live 바이트는 attach 완료까지 coordinator 가 붙들고 있으므로 reset 앞에서 프레임이 열릴 수 없다.
  - **테스트는 이 "coordinator 가 붙들어 준다" 전제를 못 쓴다.** `TerminalView.test.tsx` 는 parser handler(`csiHandlers`/`oscHandlers`/`escHandlers`)를 직접 호출해 shadow 상태를 심으므로 attach reset 과 순서 경쟁을 한다. 그래서 개별 테스트가 대기를 기억하는 대신 **xterm mock 이 등록된 모든 handler 를 attach reset 게이트로 감싼다**(issue #603). 게이트는 event-loop turn 수를 세지 않고 `terminal.reset()` 호출 자체로 열리므로 attach 경로의 await 개수가 바뀌어도 유효하다. 게이트 자체는 `holds parser handlers until the stream attach reset lands` 테스트가 attach 를 인위적으로 붙들어 고정한다. 재무장은 **파일 수준 `beforeEach`** 다 — 플래그가 모듈 전역이라 `describe` 단위로 걸면 나중에 추가된 `describe` 가 이미 열린 게이트를 물려받아 규칙이 조용히 사라진다. 1초 bail 로 떨어진 경우도 조용히 통과시키지 않고 `afterEach` 가 그 테스트를 실패시킨다(이 프로젝트의 vitest 실행은 테스트측 console 출력을 표면화하지 않으므로 경고로는 드러나지 않는다).
  - **반대로 복구(repair) 경로는 이 상태를 절대 다시 세우지 않는다.** 복구는 visible 버퍼를 보존하고 스트림을 byte-exact 로 유지하므로 `cursorAbsY`·`commandStartLine`·프레임 snapshot 이 모두 살아 있는 행을 계속 가리킨다. `isDec2026FrameOpen` 도 열린 채 유지해야 맞다 — 프레임의 `?2026l` 은 파괴된 것이 아니라 전달되지 않았을 뿐이고 복구 구간 안에 실재하므로, 같은 parser handler 에 도달해 gap 이 없었을 때와 똑같이 래치를 닫는다. 여기서 상태를 다시 세우면 프레임 안 `?25h` 가 권위 cursor park 로 승격되는 정반대 결함이 생긴다. 이 불변식은 `TerminalView.test.tsx` 의 "keeps the shadow cursor across a repaired sequence gap" 가 고정한다.
  - 구 v2 fallback 재부착이 남기는 스테일 값 두 종류가 각각 다른 방식으로 문다. `isDec2026FrameOpen` 은 재부착이 프레임의 `?2026l` 을 버리면 위 규칙 때문에 되돌릴 방법이 없어 **영구**다 — 이후 모든 sync 가 `dec-2026-frame-open` 으로 막히고, Codex 의 권위 park 가 `isDectcemShowPark === false` 로 visibility-only 로 격하되고, `getSettledCursor()` 가 계속 `null` 을 돌려주며, overlay caret 이 프레임이 열린 열에 박힌다(실측: 한글 확정 직후 열 20 에 고정, 실제 커서는 열 39). `cursorAbsY` 는 reset 이 지운 scrollback 행을 가리켜 무효다. 이것이 production v3가 reset/replay/replacement attach를 liveness 수단으로 금지하는 직접적인 이유다.
  - **팩토리는 optional 필드까지 전부 열거해야 한다.** 적용이 `Object.assign` 이라 빠뜨린 키는 지워지지 않고 reset 이전 값을 유지한다. replay 되는 링 snapshot 은 줄 경계에서 잘려 그 첫 `?2026l` 이 고아 reset 이므로, `applyDec2026ResetToShadowCursor` 의 `state.frameSavedCursorX ?? bufferCursorX` 가 gap 이전 프레임 snapshot 을 채택해 `hasSyncFramePosition` + 존재하지 않는 행을 세우고 이후 sync 를 `row-mismatch` 로 막는다(Codex 다음 park 가 덮으므로 1프레임 과도 현상). 필드 집합은 `shadow-cursor-state.test.ts` 가 `toStrictEqual` 로 고정한다 — `toEqual` 은 값이 `undefined` 인 속성과 없는 속성을 같다고 보므로 누락을 못 잡는다.
- 열린 DEC 2026 frame이나 `?2026l` 뒤 `parkPending`이 overlay 좌표 repaint를 동결하더라도, IME composition이 종료되어 `active=false`가 되면 프리뷰 DOM의 opacity와 text를 동결 검사 전에 즉시 정리하고 helper 앵커를 원복한다. 완료된 조합 문자열이나 후보창 앵커가 frame reset·settle timeout까지 남아서는 안 된다.
- 활성 IME composition preview는 터미널 셀 행별 fragment로 렌더링한다. 첫 fragment는 조합 anchor 열에서 시작하고 soft-wrap 이후 fragment는 다음 버퍼 행의 0열에서 시작한다. 폭 2 문자가 남은 한 셀에 걸치지 않도록 preview 행 배치와 composition caret 좌표는 같은 셀 폭 순회를 사용하며, xterm helper textarea의 focus·value·composition lifecycle 소유권은 변경하지 않는다. 이 순회의 폭·grapheme 경계는 §8.10 의 단일 provider 에서 온다.
- **조합 체인의 확정 접두부는 preview 에 남기지 않는다**(issue #546). CJK IME 는 다음 음절을 시작하는 자모가 앞 음절을 확정하기도 하므로 `compositionend` → `compositionstart` 가 **같은 틱**에 온다. 지연 finalize 가 `setTimeout(0)` 이라 이 carry-over 는 평범한 타이핑에서 발동한다. 이때 확정된 음절은 이미 xterm finalizer 가 PTY 로 보냈으므로, carry-over 시 `compositionBaseText` 를 현재 textarea 값으로 재기준화해 preview 가 **활성 음절만** 담게 한다. 재기준화하지 않으면 확정 텍스트가 계속 밑줄로 남고 preview 폭이 문장 전체로 자라 실제 버퍼 내용을 덮어 그린다.
- carry-over 앵커는 **shadow cursor 가 echo 했는지**로 결정한다. 판정 기준은 `compositionAnchor` 가 아니라 **직전에 실제로 읽은 `getAnchor()` 값**이다 — `compositionAnchor` 는 앞선 carry-over 의 산술값일 수 있어 그것과 비교하면 "PTY 가 echo 했나" 와 "앵커가 산술값인가" 가 한 식에 엉킨다. 값이 바뀌었으면 echo 된 것이므로 live 를 채택하고(방향 무관 — 스크롤·clear 로 뒤로 간 경우도 권위다), 안 바뀌었으면 확정 텍스트의 셀 폭만큼 산술 전진한다. 같은 틱에는 PTY 왕복이 없어 shadow cursor 가 확정 전 셀을 보고하므로 그것을 그대로 쓰면 새 음절을 앞 음절 위에 그린다.
- **교정 시점은 다음 음절이다.** `getAnchor()` 는 fresh start 와 carry-over 두 곳에서만 호출되고 `syncPreview` 는 앵커를 재조회하지 않는다. 따라서 산술 앵커의 오차는 프레임 단위가 아니라 **음절 단위**로 남고, 체인의 마지막 음절에는 교정 기회가 없다(다음 이벤트가 finalize). wide glyph 가 행 끝에 들어가지 않아 xterm 이 클러스터를 통째로 다음 행으로 밀는 경우가 그 예다 — 산술값은 `cols` 를 넘고 레이아웃이 다음 행 0열로 정규화하는데 실제 커서는 다음 행 2열이라 2셀 왼쪽으로 어긋난다. 다음 carry-over 에서 shadow cursor 가 이미 다른 행이므로 live 채택으로 교정된다.
- carry-over 시점의 `update` 는 텍스트도 함께 비운다. 이전 음절이 `state` 에 남은 채 **새 앵커**로 한 프레임 그려지면 확정 텍스트가 실제 위치보다 한 음절 오른쪽에 나타난다.
- legacy 문법은 stabilizer가 `?2026l`을 관찰한 시각으로 `D_park = frameEndAt + 50ms`를 write metadata에 기록한다. parser hook이 늦게 frame end를 보더라도 park settle은 이 deadline까지의 **남은 시간**만 사용하며 새 50ms를 시작하지 않고, 같은 write 안의 최종 out-of-frame `?25h`가 권위 park를 확정해 timer를 즉시 해제한다. strict in-frame park는 reset 시 이미 권위 좌표가 있으므로 `D_park`나 settle timer를 만들지 않는다. stabilizer를 거치지 않은 출력의 기존 parser settle 동작은 그대로 유지한다.
- normal buffer의 `viewportY < baseY`이면 사용자가 scrollback을 보는 중이므로 Codex overlay caret과 composition preview를 숨긴다. shadow cursor 좌표 자체는 유지하고, `terminal.onScroll`에서 표시 상태만 다시 계산해 live bottom으로 복귀하면 즉시 복원한다. live 화면 기준 shadow 좌표를 과거 viewport에 고정 표시하지 않기 위함이다.

상태 전이는 `ui/src/lib/shadow-cursor-state.ts`, parser hook·settle timer·overlay paint 순서는 `TerminalView.tsx`가 담당한다.

### 8.6 링크 활성화 (평문 / OSC 8 / TUI 우회)

**Pane 식별자 링크**([ADR-0370](../adr/0370-pane-identifier-navigation-links.md))는 `terminal.paneLinkEnabled`(기본 true)로 켜고 끈다. `pane-link.ts`가 `lx:pane:<workspaceName>:<paneNumber>`, `terminal-pane-<uuid8>`, `pane-<uuid8>`를 독립 토큰으로 탐지하고 현재 레이아웃에서 확인된 터미널 레이어만 링크한다. locator는 마지막 콜론으로 분리하며 실제 workspace 이름을 리터럴로 매칭해 괄호·쉼표 같은 유효한 이름 문자를 보존한다. Remote는 pane 링크가 켜진 연결·표시 상태에서 drawer가 닫혀도 기존 2초 navigation 메타데이터 폴링을 유지하고, 닫힌 drawer·출력 attach·포커스를 바꾸지 않는다. `pane-link-provider.ts`가 자동 wrap만 연결하고 공용 Unicode 셀 매핑으로 밑줄·히트 범위를 계산한다. OSC 8 셀과 URL/파일 경로의 일부는 제외한다. 보이는 viewport에 상시 밑줄을 그리고 출력·스크롤·크기·buffer·설정·레이아웃 변경 때 갱신하며 숨은 DOM에서는 그리지 않는다. PC는 `pane-link-navigation.ts`에서 공용 공간 번호를 계산하고 `activatePaneLayer`로 이동·포커스한다. Remote는 `remote-pane-links.ts`가 클릭 뒤 최신 navigation의 설정·번호를 재해석하고 원본 PTY·lease·출력 세대·셀이 유지될 때만 기존 `selectTerminal`로 host focus와 출력 attach를 수행한다. 설정 끔·대상 삭제·닫는 중·모호한 workspace 이름은 탐색하지 않는다.

**줄바꿈 경로**([ADR-0235](../adr/0235-wrapped-path-link-logical-lines.md)): `path-link-lines.ts`는 desktop selection·point와 Remote 3 mode가 공유한다. 실제 셀에서 논리 줄을 복원하며 `isWrapped`는 출력된 공백을 보존해 결합하고, hard wrap은 오른쪽 끝 경로 토큰·같은 들여쓰기·후속 경로 토큰 조건으로 제한한다. 완성된 확장자·새 절대경로·URL·빈 줄은 hard 결합하지 않는다. 물리 줄 64·UTF-16 8192자 이내에서 읽고 경계에서 잘린 그룹은 제외한다. point는 앞뒤 8줄, Remote screen은 viewport 앞뒤 8줄 문맥을 포함한다. 선택은 복원 결과와 실제 선택 원문의 비공백 문자 순서를 대조하고, 직사각형 선택처럼 범위가 모호하면 제외한다. 실제 선택 셀만 읽으며 8개 물리 줄·1024자 상한을 먼저 적용한다. 파싱·stat·논리 offset 겹침 해소 후 `mapPathLinkParts`가 각 물리 줄의 셀 범위로 나누며 모든 조각은 동일한 전체 경로를 연다. `pathLinkPartsCurrent`가 조각 하나의 원문·폭·wrap 또는 hard-wrap 연결 조건 변경에도 전체 밑줄과 액션 칩을 폐기한다. selection 응답은 최신 선택 좌표로 재매핑한다.

**실행 게이트가 모든 분기 앞에 있다**([ADR-0224](../adr/0224-link-activation-chip-gate.md)). `terminal.urlLinkActivation`·`terminal.pathLinkActivation`(각각 `"immediate"`(기본) | `"chip"`)이 아래 분기를 **언제** 실행할지 정한다. 발견(파싱·밑줄·hover dwell·유휴 스캔)은 어느 값에서도 게이트되지 않는다 — 아래 표의 "무엇을 여는가"는 그대로이고, `chip` 에서는 그 액션이 클릭 즉시가 아니라 액션 칩의 버튼에서 일어난다.

| 대상 | `immediate`(기본) | `chip` |
| --- | --- | --- |
| URL(평문·OSC 8·들여쓰기 결합·`#123`) | 클릭 즉시 브라우저 | 칩 → 브라우저 열기 · URL 복사 |
| 파일 밑줄 (desktop) | 클릭 즉시 뷰어 | 칩 → 뷰어 · OS 로 열기 · 경로 복사 |
| 디렉터리 밑줄 (desktop) | 클릭 즉시 CWD 전파 | 칩 → CWD 이동 · 파일 관리자 · 경로 복사 |
| 파일·디렉터리 밑줄 (Remote) | 탭 즉시 뷰어 / 탐색기 | 칩 → 뷰어 또는 탐색기 · 경로 복사 |
| URL (Remote) | 탭 즉시 브라우저 | 칩 → 브라우저 열기 · URL 복사 |
| **Ctrl / Ctrl+Shift 밑줄 클릭** | OS 열기 / reveal(ADR-0100) | **동일 — 칩 없이 직행** |
| **#352 Shift/Alt 클릭** | 즉시 브라우저 | **동일 — 즉발 유지** |

- 제스처→결과 매핑은 `ui/src/lib/link-activation.ts`(`decideLinkActivation`)가 소유한다. 수정자 바이패스가 모드보다 앞선 판정이고, 그 결과 `chip` 모드에서도 파워유저 경로는 한 번에 실행된다. `pathLinkOsOpenEnabled` 가 꺼져 있으면 칩에서도 OS 액션이 빠진다 — 칩은 기존 액션의 표시 방식일 뿐 새 실행 표면이 아니다.
- desktop 칩은 `createLinkChip`(DOM 뷰, `.terminal-link-chip`)과 `createLinkChipSession`(수명·라우팅)으로 나뉘고, `TerminalView` 는 배선만 한다. URL 활성화 네 경로(xterm `linkHandler`, `WebLinksAddon`, 들여쓰기 provider, `#123` provider)는 모두 `activateUrlLink` 관문 하나를 지난다. 칩의 "OS 로 열기"는 클릭 경로와 같은 `passOsHandoffGate`(하드 클래스 확인 포함)를 통과한다.
- **한 번에 칩 하나.** 새 실행 제스처가 기존 칩을 교체한다. 소멸 조건은 Esc, 칩 밖 클릭/탭, 스크롤, 선택 시작, resize/reflow, terminal·lease·워크스페이스 전환, 그리고 대상 원문이 폐기될 때다. 수명 판정은 밑줄과 같은 안정 프레임 계약([ADR-0220](../adr/0220-path-link-stable-frame-lifetime.md))을 공유한다 — 칩 생성 시점의 (버퍼 라인, 컬럼 범위, 원문)을 캡처하고 그 프레임마다 같은 범위를 다시 읽어 비교한다(`readCellRangeText`). **라인의 정본은 칩마다 등록한 마커다** — scrollback trim 이 절대 라인 번호를 밀어내므로 동결된 번호로 재검사하면 밑줄과 칩이 서로 다른 줄을 본다(밑줄의 `tokenStillAtRange` 와 같은 규칙). 마커가 폐기됐으면 좌표 자체가 무효이므로 캡처 번호로 되돌아가지 않고 칩을 거둔다. URL 은 밑줄 엔트리가 없어 이 캡처가 엔트리를 대신하고, **셀 범위를 확정하지 못하면 칩을 아예 띄우지 않는다** — `WebLinksAddon` 은 범위를 주지 않아 클릭한 줄에서 URL 을 되찾는데, 못 찾았다고 클릭한 셀 한 칸만 캡처하면 그 한 글자가 아무 줄에서나 우연히 일치해 재검사를 통과한다(순수 규칙은 `ui/src/lib/link-chip-capture.ts`). 칩은 settings 에도 localStorage 에도 저장하지 않는 surface-local 상태다.
- **칩 자신의 클릭/탭은 밑줄 press 를 무장시키지 않는다.** 칩은 링크 바로 아래에 절대 좌표로 떠 있고 밑줄 hit-test 는 z-order 를 보지 않는 사각형 검사(`getHit`/`pathLinkAtPoint`)라, 칩 버튼이 다음 줄의 밑줄과 겹칠 수 있다. 그 상태의 버튼 클릭은 밑줄 press 를 무장시키고, 무장된 press 는 window 단계에서 칩의 click 보다 **먼저** 실행된다(`immediate` 모드면 엉뚱한 대상이 열리고, `chip` 모드면 칩 대상이 교체된 뒤 눌린 버튼의 액션이 새 대상에 적용된다). 두 surface 모두 밑줄 조회 앞에서 칩 containment 로 물러난다(desktop `isChipEvent`, Remote `linkChipContains`) — 칩의 `stopPropagation` 은 bubble 단계라 capture·window 리스너보다 늦으므로 소유권 근거가 되지 못한다.
- `chip` 모드에서는 칩이 액션 목록을 직접 보여 주므로 ADR-0100 의 hover 힌트 라벨을 표시하지 않는다. `immediate` 모드의 라벨은 그대로다.
- Remote 는 같은 계약을 `remote-app.js` 의 chip 모듈로 구현한다(모듈 경계를 넘는 손복사이므로 액션 목록은 `remote-page-bundle.test.ts` 가 `decideLinkActivation` 의 remote 응답에 고정한다). Remote 칩에 OS 열기·CWD 전파는 없고(ADR-0045), "브라우저 열기"는 기존 `openRemoteUrl`(Android `LaymuxNative` bridge 포함, [ADR-0162](../adr/0162-android-remote-link-opens-os-browser.md))을 그대로 부른다. 미검증 문구 탭 = `point` 발견, 롱프레스·더블탭 = 단어 선택은 불변이다. 두 모드 값은 `/remote/v1/navigation` 응답에 실려 온다([ADR-0218](../adr/0218-codex-transcript-pointer-scroll-toggle.md)과 같은 경로).

데스크톱 터미널 내 URL 클릭은 모두 `openExternal`(`@/lib/tauri-api`)로 OS 브라우저를 연다(webview 내 `window.open` 금지).

- **평문 URL** — `WebLinksAddon`의 핸들러가 `openExternal`로 라우팅. URL 경계는 addon 기본 정규식이 아니라 `urlRegex`로 넘기는 `TERMINAL_URL_REGEX`(`ui/src/lib/terminal-url.ts`)다: RFC 3986 ASCII 문자만 URL 로 보므로 바로 붙은 한글 조사(`…/a에서`)·전각 구두점에서 끝나고, 문장 구두점·마크다운 `*`·감싸는 괄호는 빼며, 짝이 맞는 괄호·대괄호(`…/Rust_(programming_language)`, IPv6 호스트 `http://[::1]:3000`, 배열 쿼리 `?filter[name]=x`)는 포함하고, 작은따옴표는 URL 문자가 아니다(`'url1','url2'`). 퍼센트 인코딩되지 않은 한글 경로는 한글 앞까지만 링크된다(Windows Terminal·VS Code 와 같은 선택). 여러 줄 URL provider·TUI 우회 클릭도 같은 정규식을 쓴다.
- **OSC 8 hyperlink** — xterm `Terminal.linkHandler.activate`가 `openExternal`로 라우팅(#345). `WebLinksAddon`은 정적 import.
- **Remote 브라우저 URL**(#516) — self-hosted `WebLinksAddon`이 평문 HTTP(S) URL을, xterm `linkHandler`가 OSC 8 HTTP(S) URL을 활성화하며 둘 다 `openRemoteUrl`로 라우팅한다. 마우스 클릭뿐 아니라 터치·펜 단일 탭도 Pointer Events 선택 브리지가 `.xterm-screen`에 `mousemove` hit-test를 먼저 전달하고, 실제 링크 셀일 때만 xterm Linkifier가 요구하는 `mousedown`→`mouseup`을 같은 user activation 안에서 합성해 동일 경로를 사용한다. 터치에는 지속 hover가 없으므로 활성화 직후 합성 `mouseleave`로 underline/cursor 상태를 지운다. `openRemoteUrl`은 URL을 다시 파싱해 `http:`/`https:`만 `_blank` + `noopener,noreferrer`로 열고, 비-HTTP 스킴과 잘못된 URL은 무시한다. 들여쓰기 하드랩(#145)과 TUI 마우스 트래킹 우회(#352)는 기존 데스크톱 전용 동작을 복제하지 않는다.
- **TUI 하드랩 URL**(Claude Code 답변·OAuth, Codex 입력창 등) — `createIndentedLinkProvider`가 TUI 가 진짜 개행으로 나눈 행들을 이어 URL 을 탐지한다(설정 `paste.linkJoin`). 어느 행이 URL 의 연속인지는 스마트 복사와 같은 **화면 폭 줄바꿈 판정**(아래)이 정하며, 단어 중간 연속(구분자 `""`)만 따라간다. 한 논리 줄(단일 행·soft-wrap) 안의 URL 은 `WebLinksAddon` 몫이다. 이 provider 는 `WebLinksAddon` **보다 먼저** 등록한다 — xterm Linkifier 는 먼저 등록된 provider 의 링크를 우선하고 겹치는 뒤 링크를 버리므로, 그래야 첫 행에서 `WebLinksAddon` 이 잡은 잘린 머리 대신 결합 URL 이 열린다. 링크 범위는 셀 좌표로 낸다(#696, 아래 §8.6 와이드 문자 항목).
- **화면 폭 줄바꿈 판정**(`ui/src/lib/tui-wrap-join.ts`, [ADR-0302](../adr/0302-tui-screen-width-wrap-join.md)) — Claude Code·Codex 는 긴 문단을 터미널 auto-wrap 에 맡기지 않고 행마다 진짜 개행과 내어쓰기(2칸, 목록 4칸)를 넣으므로 버퍼 행은 `isWrapped=false` 다. `detectTuiWrap`은 줄바꿈기의 불변식으로 판정한다: 다음 행의 첫 토큰이 이전 행 남은 칸에 들어갔다면 줄바꿈기가 그 행에 놓았을 것이므로, `이전 행 끝 셀 + 1 + 다음 첫 토큰 셀 > cols` 이고 다음 행이 이전 문단의 내어쓰기(마커 뒤 내용 시작 또는 들여쓰기)에 정렬될 때만 연속 행이다. 빈 행, 목록 마커로 시작하는 행, 박스·표 테두리(U+2500–U+259F)가 있는 행, 말줄임(`…`)으로 잘린 행은 잇지 않는다. 잇는 구분자는 한 행보다 긴 토큰이 줄바꿈 폭(cols, Codex 입력창 cols-1, Claude OAuth cols-2)까지 채운 뒤 잘린 경우 `""`, 그 밖은 `" "` 이다. Codex 는 한글을 음절 사이에서도 자르므로(`레이|아웃으로`) 활동이 Codex 인 pane 은 `anywhere` 스타일로 와이드 문자끼리 맞닿은 행 끝 경계를 `""` 로 잇는다(줄바꿈 폭 cols-1 을 허용하는 1셀 여백) — 원래 공백이 있었던 경계(`복사하게| 되며`)는 버퍼에 남지 않아 공백 없이 이어진다. 앱 종료 뒤 scrollback 은 `word` 스타일이고 산문을 잇지 않으며, 스타일은 선택 전체에 pane 의 현재 활동 하나로 적용된다(Codex 실행 전 셸 scrollback 을 함께 선택해도 `anywhere`). 경로 링크의 hard wrap 판정(ADR-0235)은 경로 토큰 문법에 묶인 별도 판정으로 유지한다. 판정은 현재 cols 를 쓰므로, TUI 가 더 좁은 폭에서 그린 scrollback 은 pane 을 넓힌 뒤에는 잇지 않는다(복사·링크 모두). 근거는 dev 88 cols 실측(`__fixtures__/tui-wrap-capture.ts`)이다.
- **스마트 복사** — `runTerminalCopy`(Ctrl+C·우클릭·copy-on-select 공유)는 `paste.removeLineBreak` 가 켜져 있으면 `joinTuiWrappedSelection`으로 선택 범위의 버퍼 행을 읽어 위 판정으로 화면 폭 개행과 연속 행 내어쓰기를 먼저 지우고, 그 뒤 문자열 변환(`prepareSelectionForCopy`: 끝 공백, `paste.removeIndent` 공통 들여쓰기, URL 복원)을 적용한다. 어절 경계(`" "`) 결합은 활동이 Claude/Codex 인 pane 에서만 하고, 그 밖(셸, 앱 종료 뒤 scrollback)에서는 행 끝에서 잘린 URL 꼬리(`""` 이고 이어 붙일 앞 토큰이 `http(s)://` 를 담음)만 잇는다 — 같은 깊이의 코드 줄이 행 끝 근처에서 끝난 `cat` 출력, 폭을 채운 들여쓴 PEM 블록을 합치지 않기 위해서다. soft-wrap(`isWrapped`)으로 이어진 논리 줄 다음 행과 새 URL 로 시작하는 행은 복사·링크 모두 잇지 않는다. 0열에서 시작하는(내어쓰기 없는) 연속 행은 잇지 않는다 — 폭을 채운 셸 출력(pytest 진행 줄, 폭에서 잘린 `ps aux`, 긴 경로 목록)을 합치지 않기 위해서다. 논리 줄 수나 줄 텍스트가 일반 선택으로 버퍼 행에서 나온 것과 맞지 않으면(첫 줄 접미·가운데 줄 전체·마지막 줄 접두, 열 선택 등) 버퍼 결합을 건너뛰고 원문을 쓴다. 비교는 xterm `selectionText` 규칙(빈 셀만 잘리고 앱이 쓴 끝 공백은 남음, NBSP→공백)에 맞춰 양쪽 끝 공백·탭을 지운 뒤 하며, soft-wrap 경계 칸의 공백처럼 셀 재구성으로 구분되지 않는 불일치는 원문으로 폴백한다. 선택이 `MAX_JOIN_ROWS`(2000행)를 넘으면 버퍼를 읽지 않고 원문을 쓴다. 붙여넣기는 버퍼가 없으므로 문자열 휴리스틱만 쓰며, URL 꼬리로 볼 연속 줄은 URL 이 시작한 줄보다 깊게 들여써져 있어야 한다(같은 깊이의 `src/x.ts` 를 `…/pull/12` 에 붙이지 않는다). 단 URL 이 그 줄 전체(들여쓰기 + URL 토큰 하나)면 같은 깊이도 꼬리로 본다 — 자기 행을 차지한 URL 은 내어쓰기 그대로 잘린다(Claude OAuth, Codex 입력창). `paste.removeIndent` 는 복사 시점에만 적용된다.
- **평문 `#123` 이슈/PR 참조**(#439, [ADR-0050](../adr/0050-remote-github-reference-links.md)) — codex는 `#123`을 OSC 8로 감싸 xterm이 네이티브로 클릭 가능하게 만들지만, Claude Code는 **평문**으로 출력해 링크가 없다. desktop `createPrLinkProvider`(`ui/src/lib/pr-link-provider.ts`)와 Remote `createRemotePrLinkProvider`가 공용 `ui/src/lib/github-ref.ts`의 `findGithubRefs`로 탐지해(색상 `#fff`·`v1.2#3` 오탐 회피), 해당 terminal의 GitHub repo를 `{repoBase}/issues/{n}`로 연다. `repo#123`은 같은 owner의 형제 리포로, `owner/repo#123`은 명시한 owner의 리포로 연다([ADR-0410](../adr/0410-sibling-repo-github-references.md)). 앞 단어 전체가 GitHub 리포 이름(owner 포함 시 owner 이름) 규칙을 통과해야 하며, `PR#123`·`issue#123`의 라벨은 현재 리포로 읽는다. 자동 줄바꿈으로 잘린 참조는 `findGithubRefsInRow`가 이웃 행을 문맥으로 읽어 제외한다(GitHub이 issues↔pull을 번호로 리다이렉트하므로 이슈·PR 모두 열림). 공용 Rust `resolve_github_base_from_working_dir`가 CWD의 git `origin`을 `https://github.com/{owner}/{repo}`로 정규화한다. desktop은 CWD effect가 `repoBaseRef`를 채우고, Remote는 path를 client에서 받지 않는 `GET /remote/v1/terminals/{id}/github-repo`로 server-side terminal CWD와 함께 조회한다. Remote는 terminal/CWD/revision이 모두 일치한 응답만 메모리에 적용하고 전환 즉시 이전 base를 비운다. GitHub repo가 아니면 링크를 만들지 않으며 별도 설정 토글은 없다. 두 provider 모두 wide cell 이전의 offset→column 보정을 수행한다.
- **TUI 마우스 트래킹 우회**(#352) — codex 등 풀스크린 TUI가 마우스 리포팅을 켜면 클릭이 앱으로 전달되어 위 경로들이 트리거되지 않는다. 다수 터미널의 관례대로 **Shift 또는 Alt + 좌클릭**(Ctrl이 함께 눌린 조합은 제외 — path-link의 호스트 OS 열기가 소유한다, [ADR-0100](../adr/0100-path-link-host-os-open-modifier-contract.md)) 시 wrapper DOM의 capture-phase `mousedown` 리스너가 가로채, 좌표를 셀로 변환해 OSC 8 → 들여쓰기 결합 → 평문 URL → `#123` 이슈/PR(repoBase 있을 때) 순으로 링크를 찾아 `openExternal`로 연다. 링크를 찾으면 `stopImmediatePropagation`으로 클릭이 TUI에 전달되지 않게 막고, 없으면 그대로 흘려보내 기존 선택/드래그를 해치지 않는다.
  - 순수 탐지 로직은 `ui/src/lib/terminal-link-click.ts`(`resolveLinkAtCell`/`findPlainUrlAtCol`/`isModifierLinkClick`). 평문 URL 정규식은 `WebLinksAddon`에 넘기는 `TERMINAL_URL_REGEX`를 그대로 쓰고, `#123` 판별은 `github-ref`의 `findGithubRefsInRow`를 재사용한다.
  - 좌표→셀 변환(`_mouseService.getCoords`)과 OSC 8 uri 조회(`_oscLinkService.getLinkData`)는 xterm 코어 내부 API이므로 `TerminalView.tsx`에서 try/catch + optional 접근으로 감싼다. 평문·들여쓰기 경로는 공개 buffer API만으로 동작하므로 내부 접근이 실패해도 폴백된다.
- **파일/디렉토리 경로 → viewer·cwd 전파**(#363, **bounded 복수 선택·데코레이션**, [ADR-0148](../adr/0148-bounded-multi-path-selection-links.md), [ADR-0165](../adr/0165-desktop-path-link-validates-on-pointer-release.md), [ADR-0188](../adr/0188-path-link-ambient-detection-triggers.md)) — URL이 아닌 "스킴 없는 파일/디렉토리 경로"(예: `ui/src/index.css`, `Cargo.toml`, `/etc/hosts`, `laymux`, `v3`)는 `createPathLinkController`(`ui/src/lib/path-link-provider.ts`)가 처리한다.
  - **발견 트리거 3종과 비용 상한**(ADR-0188). 각 트리거는 자기 **scope**(`selection`/`point`/`screen`)의 데코레이션만 교체·해제하고, hit-test 만 전체를 함께 본다. 트리거당 filesystem 조회는 배치 1회로 고정된다.
    - `selection` (desktop·Remote) — 드래그한 최대 1,024자·8줄에서 기본 후보 최대 16개. 기본 후보가 상한을 넘으면 부분 결과 없이 검사를 생략한다. 공백 확장 후보(ADR-0191, 아래)는 이 all-or-nothing 대상이 아니라 기본 후보 뒤에 배치 총량 64까지 best-effort 로 덧붙는다.
    - `point` (desktop hover dwell 300ms·이동 없는 클릭, Remote 단일 탭·데스크톱 모드 클릭) — 포인터 아래 **maximal token 하나(+ 한글 꼬리 변형, ADR-0288) + 그 지점을 덮는 앵커들의 공백 확장 접두(앵커당 ≤ 8, ADR-0191)와 그 변형**을 후보로 만들어 `stat_paths` 배치 1건. 후보는 배치 상한 64 를 넘지 않는다(확장은 가까운 앵커부터). 지목된 토큰이므로 맨이름(`laymux`)도 받는다. 이미 밑줄이 있는 지점, 버튼이 눌린 동안(드래그), 같은 (라인·후보 집합·cwd) 재방문에서는 조회하지 않는다. **클릭은 발견이지 실행이 아니다** — 미검증 문구의 클릭은 밑줄만 켜고, 열기는 밑줄 위 클릭에서만 일어난다.
    - `screen` (Remote 전용, [ADR-0220](../adr/0220-path-link-stable-frame-lifetime.md)) — 출력이 500ms 멈추면 보이는 화면 1장(최대 64줄·8,192자)에서 strong candidate 와 공백 확장 후보(ADR-0191)를 합쳐 최대 64개. 상한을 넘으면 뒤쪽을 버린 **부분 결과**를 낸다(선택의 all-or-nothing과 의도적으로 다르다). write는 기존 밑줄의 셀 원문을 재검증해 바뀐 항목만 폐기하고 타이머를 다시 잡되, DEC 2026 synchronized-output mode 중에는 표시되지 않은 중간 버퍼이므로 재검증과 스캔을 안정 프레임까지 보류한다. 화면 signature는 요청 시작이 아니라 성공 적용된 decoration 집합에만 결속한다. physical write가 없고 그 signature와 화면 텍스트가 같으며 해당 밑줄이 온전히 남아 있을 때만 요청을 생략한다. write는 OSC 7의 비가시 CWD 변경을 포함할 수 있으므로 매번 context를 dirty로 만들고, 안정 프레임에서 같은 화면도 서버의 최신 CWD로 한 번 재검증한다. 취소된 요청은 새 signature를 얻지 않고 살아 있는 기존 성공 집합의 signature를 유지하며, 일부 원문 탈락이나 불완전 응답은 scope와 signature를 무효화한다. 달라져 재검증하더라도 좌표·token·path가 같은 live marker/decoration은 재사용한다. resize·buffer 전환은 셀 좌표계가 바뀌므로 scope를 즉시 폐기하고, 스크롤은 marker를 유지한 채 새 viewport를 스캔한다. 선택이 살아 있으면 dirty screen scope를 fail closed로 폐기하고, selection change가 유휴 스캔을 다시 예약한다.
  - 데스크톱 hover dwell/클릭 평가는 `createPathLinkPointEvaluator`(`ui/src/lib/path-link-point.ts`)가 소유하고 `TerminalView`는 설정·버퍼·좌표 변환(`getClickCellCoords`)·IPC 만 주입한다. 밑줄 아래 원문이 재출력으로 바뀌면 `onWriteParsed` 의 `pathLink.revalidate()` 가 그 항목만 폐기한다(`VerifiedPathSelection.token` 이 판정 기준, 마커가 살아 있으면 마커의 현재 라인을 읽는다). 단, DEC 2026 synchronized-output 중에는 아직 렌더되지 않은 중간 버퍼이므로 재검증을 보류하고, 정상 reset 뒤 write 완료 또는 xterm 안전 timeout을 감지한 mode monitor에서 안정 프레임을 한 번 판정한다([ADR-0220](../adr/0220-path-link-stable-frame-lifetime.md)). 같은 write 에서 point 재조회 memo 도 잊되 진행 중 조회는 살린다. 재조회 방지는 끝난 지점과 조회 중인 지점 둘 다 대상이며, click slop 안의 포인터 이동은 dwell 타이머를 다시 잡지 않는다.
  - `stat_paths` 배치 상한은 64다(한 배치가 만들 수 있는 최대 fs 조회 수 — 선택 후보 상한 16과 별개).
  - **전경색으로 경계가 드러난 공백 경로**([ADR-0385](../adr/0385-terminal-path-link-foreground-boundaries.md)) — `path-link-lines.ts`는 xterm 공개 셀 API에서 색을 읽어 논리 줄의 UTF-16 구간을 만든다. 기본색·팔레트·RGB를 구분하고 ANSI 16색·256색의 같은 팔레트 인덱스는 같게 본다. 양끝이 관측되고 한쪽 이상에 색 전환이 있는 비기본색 구간만 쓴다. 사용자가 일부만 선택했으면 잘린 구간은 후보에 넣지 않는다. 기존 명시적 줄바꿈 조건을 만족할 때 같은 구간이 이어지는 실제 출력 공백도 보존한다. 공통 파서는 세 트리거에서 구간의 공백과 이름 끝 괄호를 보존하고 대응하는 인용부호와 행 위치 표기를 덜어낸다. 기존 평문 후보를 유지하고 새 후보는 같은 64개 배치의 남은 자리에 추가한다. 존재가 확인된 겹침 후보는 색 구간 원문·장식 정리 경로·평문 순으로 살피고 같은 우선순위는 최장 경로가 이긴다. Remote는 논리 줄과 선택적 색 경계 오프셋을 호스트에 보낸다.
  - **색 경계의 수명** — 새 응답은 확인한 논리 줄 원문과 경계가 안정 프레임에서도 동일할 때 적용한다. 적용된 밑줄은 전체 물리 조각과 겹치는 색 경계의 범위를 보관한다. 원문 또는 범위가 바뀌면 클릭 캡처와 액션 칩에도 같은 판정을 적용한다. 색상값만 바뀌고 범위가 같으면 링크가 유지된다. DEC 2026 중간 프레임에는 새 응답 적용과 색 경계를 캡처한 링크의 실행을 보류한다.
  - `extractPathCandidatesFromSelection`은 왼쪽부터 maximal token을 소비하고 `:line:col`·문장부호를 정리한다. Markdown/file-link 계열이 Windows 드라이브 절대경로 앞에 슬래시를 하나 붙인 `/D:/...` 형태도 `D:/...`로 정규화하며, 제거한 슬래시는 원문 후보 범위의 시작 offset에 반영한다. 확정하거나 버린 긴 token 내부의 suffix/basename은 다시 후보로 만들지 않으며 긴 후보의 stat 실패도 내부 fallback을 일으키지 않는다. 단일 token 선택은 `laymux` 같은 맨이름을 계속 받지만, 넓은 선택은 절대경로·구분자·확장자가 있는 strong candidate만 받는다. `terminal.pathLinkMaxLength`(기본 256)는 후보별 상한이다. 전체 길이·줄·후보 상한을 넘으면 부분 링크 없이 검사를 생략한다.
  - **공백이 든 경로**([ADR-0191](../adr/0191-path-link-space-extended-candidates.md)) — 공백은 토큰 경계이므로 `G:/내 드라이브/...` 같은 경로는 토큰만으로는 잡히지 않는다. 줄을 공백 단위 raw chunk 로 나눠, 앞 장식을 뗀 텍스트가 절대경로로 시작하는 chunk 를 앵커로 삼고 이어지는 chunk 끝(cut)마다 접두 후보를 만든다(앵커당 ≤ `PATH_LINK_MAX_SPACE_EXTENSIONS`=8, 스페이스 간격만 잇고 탭은 끊음, 상대경로는 앵커 불가). chunk 는 괄호를 경계로 삼지 않아 `C:\Program Files (x86)\...` 도 이어진다. 경로의 끝은 문법으로 판정하지 않는다 — 문장 꼬리가 붙은 cut 도 후보로 나가고 `stat_paths` 가 게이트다. 존재하는 후보 중 같은 줄의 겹치는 범위는 `resolveOverlappingRanges` 가 색 경계 우선순위를 적용한 뒤 **같은 우선순위에서 가장 긴 경로**를 남긴다. 평문끼리는 접두 디렉토리보다 전체 파일 경로가 우선한다. 이 겹침 해소는 세 트리거의 stat 이후 공통이다(desktop selection = `TerminalView`, point = `path-link-point.ts`, Remote 3 mode = `remote-file-viewer.ts`).
  - **홈 상대경로 `~`**([ADR-0288](../adr/0288-path-link-home-and-hangul-tail.md)) — `~`·`~/...`·`~\...` 는 cwd 가 아니라 pane 셸의 홈에 붙는다(`joinCwdPath(cwd, path, home)`, 홈을 모르면 그 후보는 버린다). 홈은 데스크톱 내부 커맨드 `get_terminal_home_directory(terminalId)`(`commands/terminal_home.rs`)가 세션의 spawn 호스트로 정한다 — WSL pane 은 그 배포판(`wsl_distro` → 프로필 `-d` → 기본 배포판)의 Linux `$HOME`(`wsl_probe::home_dir_cached`, 배포판별 60초 캐시·실패도 캐시), PowerShell·cmd·git-bash·Linux 호스트 pane 은 호스트 홈, direct SSH·미분류 pane 은 `null`. pane cwd 는 PowerShell 도 `/mnt/c/...` 로 정규화돼 오므로 판별 근거로 쓰지 않는다. 세 트리거는 후보에 `~` 가 있을 때만 홈을 묻고(조회 실패는 `~` 후보만 잃고, point 의 홈 조회가 겹치면 마지막에 시작한 평가만 이어간다), 조합된 구체 경로가 stat·viewer·cwd 전파·OS 열기로 흐른다. `~/` 토큰은 공백 확장 앵커이고, hard wrap 결합에서 `~/` 로 시작하는 다음 줄은 새 경로로 본다.
  - **한글 조사·어미 꼬리**(ADR-0288) — `.../메모.docx다.`, `/tmp/abc에` 처럼 경로 뒤에 띄어쓰기 없이 붙은 한글 음절 연속은, 그 앞 글자가 한글·공백·구분자가 아닐 때 떼어 낸 변형을 원 후보와 **함께** 낸다(시작 offset·원문 범위 동일, 떼고 난 뒤 꼬리 정리 재적용). 기본 토큰과 공백 확장 cut 마다 최대 1개이고, 떼고 남은 결과가 공백으로 끝나면 버린다. point 는 지목 토큰·변형을 먼저 넣고 확장은 지점에 가까운 앵커부터 세어 `stat_paths` 배치 상한 64 에서 자른다. selection 에서는 공백 확장과 같은 best-effort 추가 후보이며 넓은 선택이면 변형이 strong 일 때만, screen 은 strong 변형만 64 상한 안에서 센다. 실제 이름이 한글로 끝나면(`v2최종`) 원문이 존재하고 더 길어 longest-existing-wins 로 이긴다.
  - 후보는 `planPathLinkStat`(`joinCwdPath`)로 CWD·홈과 조합하고 동일 절대경로를 deduplicate한 뒤 bounded `stat_paths` 한 번으로 검증한다. desktop은 존재하는 파일과 디렉터리를 모두 후보별 decoration으로 그리고 pointer 아래 정확한 후보를 파일=`openFile`, 디렉터리=`changeDir`로 분기한다. 새 pointerdown은 이전 검증 revision을 즉시 무효화하되 기존 링크 click의 mousedown 캡처가 끝나도록 decoration은 유지하고, click slop을 넘는 첫 pointermove가 이를 지운다. xterm의 document mouseup이 최종 선택을 확정하고 `onSelectionChange`를 낸 다음 window mouseup이 현재 선택을 정확히 한 번 평가한다. 호환 mouseup이 없는 release는 pointerup의 다음-task fallback이 같은 최종화를 수행하고, pointercancel은 검증 없이 gesture를 폐기한다. 이 중간 경로들은 후보 파싱·filesystem stat을 하지 않는다. Remote는 자체 trailing debounce와 pointer-up 최종 평가를 유지한다.
  - **밑줄은 xterm 데코레이션으로 직접 그린다**(linkifier hover 의존 안 함). xterm `ILinkProvider`/Linkifier는 mousemove 시점에만, 같은 셀이면 재질의를 건너뛰어, 비동기 stat 검증이 끝난 뒤 마우스가 정지해 있으면 밑줄/클릭이 안 켜졌다("나갔다 돌아와야 동작"). 그래서 검증되면 `setVerifiedSelections`가 후보마다 `registerMarker`+`registerDecoration`(둘 다 xterm **proposed API** → `Terminal` 생성 시 `allowProposedApi: true` 필수)을 만들고, 선택이 바뀌거나 해제되면 `clear()`가 모두 dispose한다. `readPathLinkLines`와 `mapPathLinkParts`는 논리 줄·UTF-16 offset과 `getSelectionPosition()`의 **0-based·end exclusive** 모델 좌표를 데코레이션의 **1-based 절대 버퍼 셀 좌표**로 보정한다.
  - **커서·클릭은 `TerminalView`가 hit-test로 처리한다.** 데코레이션 요소는 `pointer-events: none`(순수 시각)이라 클릭·드래그가 그대로 xterm으로 전달된다 → ⓐ 포인터(손가락) 커서는 `mousemove` 시 `getHit(clientX,clientY)`로 **후보 밑줄 사각형 안일 때만** 켜고(벗어나면 원래 커서), ⓑ 클릭은 `mousedown`(capture) 시점에 그 좌표 아래의 정확한 후보를 캡처해 두고 이동 없이 `mouseup`이면 `activate`로 연다 — 클릭 시 xterm이 선택을 지워 current 목록이 비기 때문이다. **드래그면 무시**해 일반 재선택이 되게 두고, 첫 drag 이동은 이전 링크를 지우며 release 최종화가 새 선택을 평가한다.
  - **수정자 클릭 → 호스트 OS 위임**(#687, [ADR-0100](../adr/0100-path-link-host-os-open-modifier-contract.md)) — 밑줄 사각형 안에서 **Ctrl+좌클릭**은 대상을 호스트 OS로 넘기고(파일=연결 프로그램, 디렉토리=파일 관리자), **Ctrl+Shift+좌클릭**은 파일 관리자에서 부모 폴더를 열고 대상을 선택 표시한다(부모가 없는 드라이브/공유 루트는 열기로 낮춘다). WSL 경로도 호스트 맥락으로 열린다 — 백엔드 `open_in_os`가 `stat_path`와 같은 `resolve_address_path_following_symlinks`로 호스트 경로를 만든다.
    - 이 두 조합만은 **관찰이 아니라 소유**다. mousedown(capture)에서 `preventDefault` + `stopImmediatePropagation`으로 종결해 xterm 선택 확장·TUI 마우스 리포팅 전달·#352 우회가 같은 클릭을 함께 처리하지 못하게 한다. `isModifierLinkClick`이 Ctrl 조합을 배제하는 것과 이중 안전이다. Alt나 Meta가 끼면(`Ctrl+Alt`/`Ctrl+Meta`) 소유하지 않는다 — 정확히 `Ctrl`과 `Ctrl+Shift` 두 조합만 소유한다.
    - 액션은 mousedown 시점에 `decidePathLinkClickAction`으로 확정하고, mouseup에서 확인 판정 후 실행한다. 확인은 실행으로 이어지는 **파일 `open`** 에만 적용된다 — `terminal.pathLinkOsOpenConfirm`(기본 켬)이면 확장자 무관 매번, 꺼도 하드 클래스(`HARD_CONFIRM_EXTENSIONS`: 직접 실행·설치·스크립트 호스트·레지스트리 병합. Windows가 WSH로 실행하는 `.js` 포함)는 계속 확인한다. `reveal`과 디렉토리 열기는 확인하지 않는다. `terminal.pathLinkOsOpenEnabled`가 꺼져 있으면 수정자 클릭도 아래 기본 분기로 떨어진다.
    - 순수 로직은 두 곳으로 나뉜다([ADR-0193](../adr/0193-viewer-os-handoff-buttons.md)) — **트리거 고유 입력 계약**(`decidePathLinkClickAction`/`isOsHandoffAction`/`osHandoffModeForAction`/`pathLinkHintKey`)은 `ui/src/lib/path-link-os-open.ts`, **트리거와 무관한 확인 정책**(`HARD_CONFIRM_EXTENSIONS`/`requiresHardConfirm`/`needsOsHandoffConfirm`/`osHandoffConfirmKey`)은 `ui/src/lib/os-handoff.ts`가 소유한다(FileViewer 버튼이 같은 정책을 공유한다). mousedown·mouseup 상태 기계는 주입형 `createPathLinkClickHandlers`(`path-link-click.ts`), 라우팅은 `createPathLinkController.activate(sel, action)`, 실행은 데스크톱 전용 커맨드 `open_in_os`다(Automation/MCP/Remote 미노출). `TerminalView`는 스토어·i18n·포커스만 주입해 배선한다.
    - **발견성**: 밑줄 위에 포인터가 있는 동안 `createPathLinkHint`(`path-link-hint.ts`)가 `Ctrl`/`Ctrl+Shift`로 무엇을 할 수 있는지 라벨(`.terminal-path-link-hint`)로 알린다. 라벨은 `pointer-events: none`이고 위쪽 공간이 없으면 아래로 뒤집으며 host 폭 안으로 클램프한다. `pathLinkOsOpenEnabled`가 꺼져 있으면 표시하지 않는다.
    - **Windows `explorer.exe` 인자**: `reveal`은 `/select,"<path>"` 형태를 **raw 커맨드라인**으로 넘긴다. explorer는 `CommandLineToArgvW`를 쓰지 않아 표준 이스케이프가 `/select,<공백 포함 경로>` 전체를 따옴표로 묶으면 스위치를 인식하지 못하고 기본 폴더를 연다(실기 확인). `open`은 인자 하나뿐이라 표준 이스케이프로 충분하다. 후행 구분자는 `normalize_target`이 루트를 제외하고 정리한다.
  - 클릭 분기(수정자 없음, `pathLinkActivation: "immediate"`): 파일이면 `useFileViewerStore.openFileViewer`로 통합 뷰어를 연다. 디렉토리면 그 경로를 새 cwd로 **제안**해 기존 중앙화 전파 경로(`do_sync_cwd`)에 그대로 태운다 — `FileExplorer.navigateTo`와 동일하게 ① origin으로 **비-터미널 sentinel**(`${instanceId}__pathlink`)을 넘겨 백엔드가 소스의 tracked cwd를 발명(`ipc_dispatch.rs`의 `update_terminal_cwd`)하거나 소스를 대상에서 제외하지 않게 하고(클릭한 pane도 특별취급 없이 일반 대상), ② **`force`를 넣지 않아** `filter_targets_cwd_receive`가 적용되어 **`cwd_receive`를 켠 pane(클릭한 pane 포함)만** 이동한다(dock·다른 pane 동일 정책). `force: true`는 `cwd_receive`를 무시하므로 쓰지 않는다. 셸별 경로 변환(POSIX↔UNC↔Windows)은 백엔드 `write_cd_to_group_terminals`가 프로파일별로 처리한다.
  - 순수 로직은 `ui/src/lib/path-link-detect.ts`(`extractPathCandidatesFromSelection`/`trimSelectionToPath`/`joinCwdPath`/`normalizeMsysCwd`/`mapSelectionCandidateToPathRange`/`decidePathLinkAction`)에 분리해 단위 테스트로 덮는다.
  - **Windows cwd 처리**: git-bash/MSYS 셸이 cwd를 `/d/PycharmProjects/...` 형태로 보고하면, 상대경로 조합 후 백엔드 `resolve_address_path`가 선행 `/`를 WSL로 오인(`\\wsl.localhost\...`)해 검증이 실패한다. 이를 막기 위해 `joinCwdPath`가 조합 직전 `normalizeMsysCwd`로 MSYS cwd(`^/<drive>/...`, 단 `/mnt/` 제외)를 Windows 드라이브 경로(`X:\...`)로 변환한다(백엔드 전역 동작은 변경하지 않음). PowerShell cwd(`D:\...`)·POSIX(`/home/...`)·WSL UNC(`\\wsl.localhost\...`)는 그대로 동작한다(단위 테스트로 보장).
  - **와이드 문자 보정**(#691) — 밑줄 폭의 단위는 문자 수가 아니라 **셀 수**다. 한글·CJK·전각은 한 글자가 2셀, 이모지는 UTF-16 2칸이 1셀 쌍이라 UTF-16 길이로 계산하면 밑줄이 절반만 그어지거나(경로가 한글일 때) 왼쪽으로 밀린다(앞에 한글이 있을 때). `TerminalView`가 각 후보 줄의 실제 셀(`readLineCells`)을 `mapSelectionCandidateToPathRange`에 넘기고, 그 안에서 `reconstructLine`의 `columns`(시작 셀)·`endColumns`(끝 셀, 와이드는 +1)로 원문 offset을 셀 범위로 바꾼다. 기존 exact 단일 선택용 `mapSelectionToPathRange`도 같은 셀 맵을 유지한다.
  - **하드랩 선택은 미보정**이다. xterm `selectionText` 는 `isWrapped` 물리 행을 개행 없이 이어 붙이므로, 좁은 pane 에서 줄바꿈된 경로를 선택하면 토큰이 시작 행의 셀에 없어 문자열 계산으로 폴백하고 #691 증상(절반 폭·밀림)이 그대로 남는다. 고치려면 `isWrapped` 체인을 따라 셀을 이어 읽고 범위를 여러 행에 걸쳐 계산해야 한다.
  - 셀↔오프셋 매핑은 `ui/src/lib/terminal-cell-map.ts`(`CellInfo`/`reconstructLine`/`readLineCells`)가 단일 소유자이며 `pr-link-provider`(#441)·`indented-link-provider`(#696)와 공유한다. 실제 xterm 이 어느 셀에 무엇을 놓는지는 폭 판정 provider(ADR-0058) 소관이므로, 밑줄 범위는 `path-link-wide-cell.screen.test.ts`·`indented-link-wide-cell.screen.test.ts`(ADR-0074 화면 스위트)에서 진짜 터미널 버퍼로 검증한다.
  - **들여쓰기 하드랩 URL 도 같은 보정을 쓴다**(#696). 이 provider 는 여러 줄을 결합하므로 매핑도 **행별**로 필요하다: `readIndentedLine`이 줄마다 `reconstructLine` 결과(`text`/`columns`/`endColumns`)를 `IndentedLineInfo` 에 담고, 결합할 때 문자열과 함께 오프셋마다의 `(행, 시작 셀, 끝 셀)`을 같은 루프에서 쌓아 둔다. `ILink.range.start` 는 `columns`, `end` 는 `endColumns`(와이드는 +1)를 쓴다. 결합 문자열은 줄 끝 패딩을 뗀 내용을 이어 붙이므로 좌표도 같은 내용 기준으로 쌓아야 끝점이 마지막 행에 찍힌다 — 패딩 포함 길이로 세면 오프셋이 첫 줄 안에서 소진된다. 줄을 만드는 곳은 provider 와 `TerminalView` 의 #352 우회 경로 둘 다 `readIndentedLine` 을 쓴다.
  - #352 우회 경로의 **평문 URL·`#123`** 판정은 여전히 문자열 오프셋을 클릭 셀 컬럼과 비교한다(`terminal-link-click.ts`). 그 경로는 마우스 트래킹 TUI 전용이고 codex 는 두 형태를 OSC 8 로 이미 링크하므로 실질 트리거가 드물다 — 필요해지면 `IndentedLineInfo` 가 이미 들고 있는 컬럼 맵으로 보정한다.

### 8.7 맨 아래로 이동 버튼 (issue #349)

사용자가 스크롤백 위로 올라가 있을 때 우측 하단에 플로팅 "맨 아래로 이동" 버튼(`.terminal-scroll-to-bottom`)을 띄운다.

- 표시 판정은 `isTerminalScrolledUp(terminal)` 순수 함수로 도출한다. xterm `buffer.active.viewportY < baseY`이면 스크롤백을 보는 중이므로 버튼을 노출하고, 같으면(또는 `viewportY` 미제공 시) 라이브 최하단으로 보고 숨긴다.
- viewport 상태 갱신은 `terminal.onScroll` 단일 소스에서 일어난다. 휠 스크롤·`scrollToBottom()`·출력 추가 모두 xterm의 onScroll을 발생시키므로 별도 폴링 없이 버튼 표시와 §8.5 overlay caret 표시를 함께 다시 계산한다. disposable은 메인 effect cleanup에서 해제한다.
- 클릭 시 `terminal.scrollToBottom()`을 호출하고 즉시 버튼을 숨긴다(후속 onScroll이 동일 결론을 재확인).
- laymux-dev MCP의 `scroll_terminal`은 같은 live xterm에 `scrollLines(lines)`를 호출해 viewport를 상대 이동하고 현재 `baseY`/`viewportY`를 반환한다. PTY 입력을 합성하지 않으며 release MCP에는 노출하지 않는다([ADR-0025](../adr/0025-dev-terminal-viewport-automation.md)).
- 버튼은 overlay caret / loading 레이어보다 위(`z-index: 5`)에 두어 클릭 가능성을 보장하고, overlay 스크롤바 거터를 피해 우측 16px 여백을 둔다.

### 8.8 분리 입력 컴포저와 sequenced output attach

`terminal.checkpointWorker`는 기본 true이며 TerminalView 생성 시 고정한다. false이면 같은 공통 모델을 메인 스레드에서 실행한다. 설정 저장은 기존 파서를 바꾸지 않고 새 터미널 또는 앱 재실행부터 적용한다. ADR-0346의 데몬 보존 재연결이 새 출력 generation을 받으면 이전 checkpoint 객체를 폐기하고 고정된 같은 모드로 새 객체를 만든다. capture provider는 현재 객체를 참조하므로 종료된 Worker의 실패 상태가 새 세대에 남지 않는다.

Checkpoint는 pane별 `TerminalRenderCheckpointWorker`가 요청하고 Worker 안의 기존 `TerminalRenderCheckpointModel`이 실제 xterm·sequence·geometry·serializer를 유지한다([ADR-0347](../adr/0347-terminal-output-binary-delivery-and-checkpoint-worker.md)). 메인 스레드의 기존 weighted parser admission이 승인한 slice만 복사·transfer하고 Worker parse 완료 응답 뒤 release한다. snapshot도 같은 quantum으로 나누며, capture는 접수된 write FIFO를 기다리되 target 도달에 필요한 후속 write를 막지 않는다. Worker error·messageerror·4초 response timeout·dispose는 pending 요청을 거절하고 기존 surface 실패 처리로 이어진다. Worker는 화면용 xterm과 동일한 6.0.0의 공식 headless 빌드와 공통 모델 core를 쓴다. capture 호출부터 admission 대기와 Worker 응답까지 포함한 기존 3초 deadline·snapshot budget·Unicode provider·Remote 계약은 유지한다.

데스크톱 live v3 전달은 [ADR-0347](../adr/0347-terminal-output-binary-delivery-and-checkpoint-worker.md)에 따라 작은 binary 도착 알림과 `read_terminal_output_envelope_binary`로 나뉜다. 알림은 full identity·source 범위만 담고, 읽기는 기존 delivery의 동일 immutable in-flight envelope만 반환한다. `u32-le metadata 길이 + UTF-8 JSON metadata(data 제외) + raw bytes`를 `ArrayBuffer`로 받아 payload를 복사 없이 view한다. terminal별 physical read 하나와 최신 알림 힌트 하나만 유지하며 읽기는 receipt·parsed ACK·repair budget·deadline을 바꾸지 않는다. stale은 빈 바이너리이고 알림/읽기 실패는 기존 exact watchdog이 복구한다. 잘못된 packet은 surface fail-stop이다. attach·repair·Remote 표현과 parser 공정성은 유지한다. Tauri IPC는 커스텀 프로토콜 요청이 한 번 실패하면 페이지가 사는 동안 `postMessage`로 폴백하고 바이트를 숫자 배열로 준다. `TerminalOutputBinaryReceiver`는 두 표현을 모두 받으므로 폴백은 출력을 멈추지 않는다. 폴백을 부른 실패는 `ui/src/lib/ipc-failure-log.ts`가 전역 `fetch`에서 기록한다([ADR-0415](../adr/0415-ipc-fallback-binary-output-and-failure-record.md)).

Remote controller owner의 frontend 배포는 `lib/remote-control-status.ts` 하나가 소유한다([ADR-0128](../adr/0128-app-global-remote-control-status-coordinator.md)). 첫 React 구독자가 window 전역 listener를 설치한 뒤 initial snapshot을 요청하고, Remote active 동안 이전 조회가 끝난 뒤에만 3초 fallback poll을 하나 예약한다. inactive workspace의 `TerminalView`를 포함한 모든 surface는 같은 `useSyncExternalStore` snapshot을 읽으므로 pane 수가 늘어도 Tauri listener·status invoke 수는 늘지 않는다. event revision은 owner event 뒤 늦게 끝난 query를 버리고, Remote→Local `releaseRevision`은 같은 React batch 안에서 active/inactive가 연속돼도 각 terminal의 protected reflow·resize를 한 번 깨운다. 마지막 구독자가 사라지면 listener와 timer를 정리한다.

Android entry는 Cloud 계정 표면과 E2E Remote 표면을 서로 다른 WebView/bridge로 분리한다([ADR-0149](../adr/0149-android-thin-wrapper-runs-desktop-owned-remote-ui.md)). Cloud WebView는 설정된 public HTTPS origin의 `/app/android`와 기존 landing/dashboard만 표시하고, native Google Credential Manager login, instance UUID 선택과 PC별 연결 설정 진입만 요청한다. Cloud가 anonymous session에 저장한 32-byte nonce를 Google ID token에도 넣고 Cloud가 서명·issuer·audience·expiry와 nonce를 검증한 뒤 기존 HttpOnly session cookie를 발급한다. 선택한 instance와 confirmed pairing 또는 새로 스캔/붙여넣은 초대의 instance가 정확히 일치해야 secure 표면으로 넘어간다. Cloud WebView에는 pairing metadata·key·E2E transport bridge가 없다.

Cloud main document의 `loading`·`ready`·`unavailable`은 Kotlin이 원시 상태로 소유한다. native가 시작하는 모든 top-level navigation은 WebView `loadUrl`보다 먼저 `loading`을 발행하고 불투명 진행 표면을 띄운다. 재시도·dashboard 복귀·Google login 완료는 fresh Cloud WebView generation을 설치한 뒤 적재하므로 이전 WebView가 같은 URL의 늦은 `onPageFinished`나 오류를 보내도 현재 generation과 active URL을 모두 만족하지 못해 표시를 바꾸지 못한다. 현재 main-frame의 DNS/TLS/HTTP 실패만 `unavailable`로 바꿔 Chromium 오류 문서를 가리고 `다시 시도`를 제공하며, 하위 자원 실패는 무시한다. 현재 generation과 URL의 성공한 `onPageFinished`만 `ready`로 전환하며, Cloud bridge action은 `Cloud 전면 surface ∧ ready`에서만 허용한다. 따라서 Cloud가 오프라인이어도 앱 프로세스를 재시작하지 않고 native layer에서 복구할 수 있다.

PC 선택 뒤 pairing 표면은 네이티브 Material bottom sheet다([ADR-0178](../adr/0178-android-pairing-native-material-bottom-sheet.md), [ADR-0179](../adr/0179-android-connection-settings-from-dashboard-menu.md), [ADR-0212](../adr/0212-android-pairing-invitation-copy-paste.md)). Cloud WebView는 실제 dashboard 문서를 아래에서 계속 렌더링하지만 native layer policy가 입력·focus·접근성 descendants와 Cloud bridge action을 비활성화한다. Kotlin은 vault metadata·선택 instance·생체 가용성·연결 진행 상태를 raw state로 모으고 단일 presentation 계산을 거쳐 sheet의 상태·QR scan/clipboard 붙여넣기/재pairing·session open/취소만 갱신한다. 진행 상태는 action 재진입을 막는 판정(scan·ACK·생체 unwrap·session open)을 그대로 쓰므로 "다른 작업이 진행 중이라 거부됨"과 "진행 중으로 보임"이 어긋나지 않고, sheet 는 안내 문구 줄에 indeterminate spinner 를 함께 띄운다. 안내 문구 없이 새로고침된 진행 중 상태에서도 그 줄은 유지된다. QR과 clipboard 결과는 같은 parser·instance gate·Keystore·ACK 경로로 수렴하고 Cloud WebView에는 전달하지 않는다. 등록 지문 추가·삭제 등으로 정책별 공유 biometric alias가 영구 무효화되면 vault는 그 alias로 감싼 모든 PC envelope와 alias를 함께 폐기한다. 기존 seed 복호화 중이면 전체 재pairing 필요를 반환하고, 새 초대 암호화 준비 중이면 같은 QR/붙여넣기 입력을 보존한 채 fresh alias를 한 번 생성해 저장을 계속한다. Material dialog의 바깥 터치·swipe·system back dismiss는 Cloud 복귀 경로로 수렴하고, session 성공은 dialog를 닫은 뒤 Cloud를 숨기고 secure WebView에 PC Remote 문서를 적재한다.

Remote를 떠나는 전환은 현재 secure WebView 문서 세대의 권한을 먼저 회수하고 WebView를 폐기한 뒤 빈 새 세대를 설치한다. 다음 보안 session이 열릴 때 그 새 세대만 승인하며, Remote bridge·encrypted resource loader·binary output listener는 `Remote 전면 surface ∧ 현재 설치 세대 ∧ 승인 세대`가 모두 일치해야 동작한다. 이전 PC 문서에서 늦게 도착한 callback과 resource/output 요청은 새 PC session을 사용할 수 없다.

Android app-mode dashboard의 각 PC `…` 메뉴는 `openConnectionSettings(instanceId)` capability가 있을 때만 연결 설정 action을 노출한다([ADR-0179](../adr/0179-android-connection-settings-from-dashboard-menu.md)). native는 canonical instance UUID와 현재 Cloud foreground gate를 확인한 뒤 별도 Material alert dialog를 열고, 해당 PC의 confirmed/pending metadata·ACK 재시도·key 확인/삭제와 전역 생체 보호 정책을 표시한다. dialog 동안 Cloud WebView는 pairing sheet와 같은 비활성 layer policy를 적용하고, dismiss하면 문서를 다시 적재하지 않고 기존 dashboard 입력·접근성과 bridge만 복구한다. 생체 문제로 pairing이 차단됐을 때의 `보호 설정 열기`도 sheet 안에 설정을 펼치지 않고 이 dialog로 전환한다. 모든 설정 action은 native callback으로 직접 이어지며 Cloud JavaScript에는 instance UUID 이외의 vault 상태를 반환하지 않는다.

Android PC 선택 action은 선택적 `tailscaleUrl`도 native에 routing hint로 넘긴다([ADR-0160](../adr/0160-android-e2e-tailscale-direct-transport.md)). native는 Tailscale literal CIDR·고정 port·exact `/remote/`를 검증하고, 빈 hint은 Cloud-only로 보되 비어 있지 않은 invalid hint는 선택을 fail closed한다. 후보가 있으면 Cloud public route 대신 PC의 `/remote/v1/e2e/*`에서 새 challenge/establish를 먼저 수행한다. Direct 네트워크 실패만 새 client session nonce를 만든 Cloud handshake로 이어지고, cancel/background generation이 바뀌면 Cloud 요청 전에 중단하며 HTTP/proof/AEAD 실패는 경로를 바꾸지 않는다. 열린 `RemoteSession`은 선택 transport 하나를 고정하며 RPC와 output WebSocket은 같은 transport adapter의 route mapping을 사용한다. Direct session의 RPC 또는 output socket network failure는 중복 요청이 하나의 UI-thread coordinator로 수렴하게 하고, 기존 session·stream을 닫은 뒤 vault 보호 정책을 다시 적용해 Cloud-only handshake와 PC 문서·snapshot reload를 수행한다.

E2E Remote 표면은 browser Remote의 **기능 코드**를 재사용하되 native transport를 사용한다. 사용자의 생체 승인으로 seed를 한 번 복호화하면 Kotlin이 challenge→establish를 수행하고 방향별 session key와 exact sequence를 단독 소유한다. APK에는 xterm·terminal 목록·navigation을 복제하지 않는다. Kotlin은 먼저 PC Laymux의 `/remote/` 문서와 정적 자산을 encrypted `kind=resource` RPC로 가져와 AEAD 검증한 뒤 synthetic HTTPS origin에 제공한다. 그 문서의 기존 `remoteFetch`와 output socket seam만 각각 async native HTTP bridge와 binary output adapter로 전환되므로 workspace·pane·terminal 선택, controller claim·heartbeat·release, 입력·resize와 V1 output parsing은 계속 PC가 배포한 동일 Remote page가 소유한다. native는 request id·method·allowlisted path·JSON body와 stream별 crypto/queue만 다루고 Remote 도메인 상태를 해석하지 않는다.

Android Remote의 확인된 시스템 뒤로가기는 PC 문서의 기존 Exit 버튼을 실행한다. 이 경로가 자동 재연결 의도와 입력 작업을 취소하고 controller lease 반납 요청을 마친 뒤 `disconnectRemote` bridge로 완료를 알릴 때만 native가 session key를 폐기하고 대시보드로 이동한다. PC 문서가 진행 중인 Exit의 claim revision으로 중복 종료를 합치고 작업 완료 시 해제한다. 수동 Connect는 성공 여부와 무관하게 이전 Exit를 대체하므로 실패한 재연결 뒤에도 다시 뒤로가기로 종료할 수 있다. 아직 Remote 문서가 준비되지 않은 경우는 기존 native 세션 정리로 돌아간다. 반납 통신 실패는 기존 Exit의 best-effort 정책을 따르며 서버 lease 만료가 최종 회수를 보장한다([ADR-0149](../adr/0149-android-thin-wrapper-runs-desktop-owned-remote-ui.md), [ADR-0155](../adr/0155-android-background-remote-lease-grace.md)).

control/resource encrypted RPC는 Kotlin의 한 요청 in-flight FIFO에 직렬화되고 desktop의 기존 controller/lease 검사를 통과한 Remote router를 재사용한다. 요청 body는 31 B prefix 뒤에 raw ciphertext를 붙인 binary envelope라 relay가 버퍼 없이 흘리고, desktop은 host 첨부 상한에서 유도한 바이트 상한과 prefix 조기 거부로 인증 전 버퍼를 묶는다([ADR-0351](../adr/0351-android-e2e-binary-rpc-streamed-through-relay.md)). 조기 거부와 상한 초과는 판정만 일찍 하고, 응답은 남은 body를 저장 없이 읽어 버린 뒤에 끝낸다. Direct는 desktop이, Cloud는 relay가 버린다. 그래야 body를 다 쓴 뒤에 status를 읽는 앱이 `401`/`410`을 받고 세션을 다시 수립한다([ADR-0352](../adr/0352-android-e2e-early-rejection-drains-body.md)). terminal output은 별도 장기 WSS다. Android가 32-byte `streamNonce`를 만들고 session 방향 key에서 stream key를 파생해 encrypted `OPEN {terminalId,leaseId}`를 보내면 relay가 단 한 개의 binary message와 4 KiB 상한을 base64 직렬화 전에 강제하고 desktop이 renderer checkpoint를 attach한다. Python connector 경로는 guarded local Axum `/remote/v1/e2e/output` WebSocket으로 전달하고 native tunnel 경로는 transport adapter에서 직접 전달하지만, 둘 다 같은 Rust output core가 session·nonce·lease·checkpoint·AEAD sequence를 검증하고 browser와 동일한 V1 JSON text header와 binary snapshot/delta를 각각 AEAD record로 즉시 만든다. connector의 내부 hop은 loopback·exact path·Origin 없음·Remote enabled·exact token을 요구하되 public direct client용 IP/Tailscale/Origin 정책에서는 분리한다. Python connector와 native desktop sender는 64 KiB보다 큰 record를 같은 bounded opaque tunnel fragment 계약으로 나누고 relay receiver가 protocol 최대 encrypted record 2,629,658 bytes 안에서 exact binary message로 복원하므로 1 MiB tunnel frame 상한을 넘지 않는다. WebSocket은 초기 opening acknowledgement timeout을 유지하지만 그 뒤에는 단방향으로 영구 idle일 수 있어 HTTP next-frame/방향별 read timeout을 적용하지 않고 cancellation·bounded queue·write timeout·ping/pong으로 종료와 자원을 관리한다. relay는 outer instance/session/stream nonce와 ciphertext·fragment 크기·타이밍만 보며 plaintext terminal metadata·bytes·lease는 보지 못한다. Android native는 최대 encrypted record 크기를 복사·AEAD 전에 검사하고 복호화한 TEXT/BINARY만 exact local origin의 `WebMessage` ArrayBuffer로 넘기며, 페이지는 표준 output socket parser를 그대로 사용한다. header 수락과 xterm binary write 완료 ACK 사이에는 native가 한 record만 bridge에 두며 queue는 protocol 최대 plaintext record 2,629,633 bytes 한 건과 추가 2 MiB backlog로 제한한다. pending/active output open은 합계 8개로 제한한다. output bytes에는 base64/JSON/`evaluateJavascript`를 쓰지 않는다([ADR-0159](../adr/0159-android-e2e-websocket-output-transport.md)).

desktop은 성공한 control/resource RPC 응답 안에 인증된 새 `expiresAt`을 넣고 Android는 이를 검증해 15분 비활성 deadline을 갱신하므로 foreground의 heartbeat가 session을 유지한다. background 전환은 output WebSocket과 새 bridge 요청을 닫고 session을 suspend해 deadline이 더 늘지 않게 하며, key와 pending exact RPC ciphertext는 현재 deadline까지 보존한다. 15분 안의 foreground 복귀는 pending response를 먼저 확정한 뒤 같은 PC 문서를 유지한 채 native transport만 복원하고, 페이지가 자기 sessionStorage의 auto-connect 의도와 resume capability로 lease를 재검증·재확보해 새 stream nonce와 output snapshot에 부착한다. 문서가 foreground callback을 지원하지 않을 때만 다시 로드한다([ADR-0163](../adr/0163-android-foreground-preserves-remote-document.md)). 명시적 disconnect와 pairing revision 변경은 session key와 output stream key를 폐기하고 Cloud dashboard로 돌아간다. 15분 비활성 만료는 key를 폐기한 뒤 선택한 PC와 Remote surface에서 보호 정책에 따른 재인증을 시작하며, 진행 중인 재인증을 foreground의 session 부재 복구가 dashboard 전환으로 취소하지 않는다. 재인증이 불가능하거나 사용자가 취소하거나 새 session 열기가 실패한 때만 Cloud dashboard로 돌아간다. 연결 실행은 네이티브 pairing sheet, 저장된 pairing·보호 정책 관리는 dashboard `…`에서 여는 별도 native dialog가 담당한다.

Cloud tunnel의 접속 표면은 PC 설정 snapshot의 `cloudAccessMode`에서 파생한다([ADR-0150](../adr/0150-desktop-owned-cloud-remote-access-policy.md)). `browserAndE2e`는 기존 stream을 유지하고, `androidE2eOnly`는 고정 E2E `POST` 네 경로와 exact `/remote/v1/e2e/output` encrypted WebSocket만 stream open에서 허용하며 HTTP는 dispatch 직전에 다시 검사한다. 설정 저장에서 mode 변화가 관측되면 실행 중 worker를 abort해 이미 열린 browser HTTP/output stream을 함께 정리하고 같은 credential로 재연결한다. 새 worker의 첫 heartbeat가 mode를 relay registry에 게시하고, Cloud dashboard와 browser session/credential 검사는 그 live 값을 매 요청 재확인한다. Android app-mode PC 선택과 public E2E relay, Cloud account/presence, 별도 Local/Tailscale Direct 경로는 이 분기 밖이다.

Terminal surface는 [ADR-0029](../adr/0029-detached-terminal-input-composer.md)와 이를 대체한 [ADR-0034](../adr/0034-single-send-terminal-composer.md)에 따라 `direct`와 `composer` 두 입력 모드를 가진다. Direct는 xterm helper textarea와 raw `terminal.onData` 경로를 유지한다. Composer의 입력 editor가 아직 전송하지 않은 초안의 진실원이며, Desktop은 textarea, Remote는 [ADR-0236](../adr/0236-remote-composer-inline-attachments.md)의 contenteditable을 사용한다. 사용자 action은 text 뒤에 CR 제출 의도를 보내는 Send 하나만 제공한다. 전송·줄바꿈 키는 surface별 키바인딩이다([ADR-0269](../adr/0269-remote-physical-keyboard-shortcuts.md)). PC Composer는 `composer.pc.send`(기본 Enter)·`composer.pc.newline`(기본 Shift+Enter), Remote Composer는 layout과 무관하게 `composer.remote.send`(기본 Ctrl+Enter)·`composer.remote.newline`(기본 Enter)을 따른다. Remote 기본값은 Ctrl이 없는 소프트 키보드에서 Enter가 줄바꿈으로 남아 실수 전송이 없고, 터치 기기 footer 우측의 Send 버튼은 그대로 제출한다. Enter/Shift+Enter 줄바꿈은 editor의 기본 삽입을 쓰고, 다른 조합으로 재바인딩한 줄바꿈만 코드가 `\n`을 넣는다. 바인딩과 수식키가 다른 조합(예: PC의 Ctrl+Enter)은 전송도 줄바꿈도 하지 않는다. 모든 surface에서 IME 조합 중(`isComposing`·keyCode 229)에는 전송·줄바꿈 키가 동작하지 않는다. Composer가 차지하는 높이는 xterm host와 겹치지 않고 flex sibling으로 배치되며 모드 전환 뒤 공통 guarded fit을 실행한다. Composer 중에는 xterm native cursor, shadow overlay caret, composition preview를 숨기고 xterm keyboard event를 차단하지만, xterm이 생성한 protocol reply용 `onData`는 유지한다.

Remote direct 모드의 IME 조합 텍스트(preedit)는 확정 후 점유할 셀 위에 놓인다([ADR-0171](../adr/0171-remote-preedit-laid-out-on-committed-cells.md)). 위치는 xterm 소유 그대로다 — `updateCompositionElements`가 `.composition-view`를 커서 셀에 앵커하고 helper textarea를 그 rect로 미러링한다([ADR-0061](../adr/0061-native-ime-candidate-anchor.md)). 내용만 remote client가 다시 깐다: `remote-app.js`의 `installCompositionCellLayout`이 xterm 다음 순서로 textarea의 `compositionstart`/`update`/`end`를 구독해, view를 클러스터당 `셀 수 × cellWidth` 폭의 inline-block 박스 하나로 교체한다. 클러스터와 셀 수는 `unicode-provider.js`가 노출하는 `splitCellClusters`에서 오며 desktop과 같은 표를 쓴다([ADR-0058](../adr/0058-single-terminal-cell-width-provider.md)). 이렇게 하지 않으면 view는 폰트의 자연 advance로 흘러(한글 ≈1셀) 확정 시 2셀로 벌어진다. 오른쪽 끝 wrap은 여전히 xterm의 `white-space: nowrap` 동작이다.

PC의 명시적 기본 모드 선호만 `laymux.desktop.inputMode`에 저장하고 최초 기본값은 `direct`다. 현재 모드와 `ComposerDraftState { text, revision, inFlight }`는 terminal id별 runtime Map에만 둔다. Send 시작 시 `{ terminalId, revision, text, token }`을 캡처하고 같은 terminal의 중복 action을 막는다. 전송 중 editor 편집은 허용하며 성공 응답도 현재 text/revision이 캡처와 같을 때만 비운다. 실패·결과 불명확·stale token은 초안을 보존한다. 데스크톱 surface는 이 runtime Map 을 React state 로 복제하지 않고 `useSyncExternalStore`로 직접 구독한다(현재 모드는 `subscribeRuntimeInputMode`, 초안은 `subscribeRuntimeComposerDraft`). 따라서 `instanceId` 가 바뀌면 재구독 한 번으로 모드·초안이 새 terminal 것으로 갈아끼워지고, 별도의 seeding effect 가 없다. `laymux.desktop.inputMode` 기본값은 terminal 별 **최초 읽기 시점에 고정**된다 — 다른 pane 에서 기본값을 바꿔도 이미 살아 있는 pane 의 모드를 소급해서 뒤집지 않으며, 외부 store snapshot 이 render 마다 흔들리지 않는다. output protocol readiness 도 boolean 이 아니라 "준비를 알린 terminal id" 로 들고 있어 terminal 을 갈아끼우면 파생으로 곧바로 미준비가 된다(issue #567). Remote page는 별도 키 `laymux.remote.inputMode`를 사용하고 저장값이 없으면 포인터 종류와 관계없이 composer를 기본으로 하며([ADR-0265](../adr/0265-pc-remote-first-use-defaults.md)), 초안/현재 모드는 마찬가지로 runtime terminal Map에만 둔다.

전송한 초안은 `pushComposerHistory`로 **scope 버킷별** runtime Composer history(oldest→newest, runtime Map, 버킷당 최대 200개)에 쌓인다. 버킷 키는 `composerHistoryScopeKey(scope, { terminalId, workspaceId })` 한 곳에서만 도출하며([ADR-0055](../adr/0055-composer-history-scope-setting.md)), `settings.json` 의 `terminal.composerHistoryScope`(`global`(기본)/`workspace`/`pane`)가 스코프를 고른다 — `global` → 고정 키 `global`, `workspace` → `ws:{workspaceId}`(데스크톱은 `resolveWorkspaceId` 로 해석), `pane` → `pane:{terminalId}`. workspace 를 해석할 수 없으면(dock 등) 공유 버킷으로 승격하지 않고 `pane:` 키로 좁게 fallback 한다. 읽기 세 경로와 쓰기가 모두 이 함수를 거치므로 쓰기와 읽기가 다른 버킷을 보는 일이 없다. 스코프를 바꿔도 병합·이관은 없고 다른 버킷을 읽기 시작할 뿐이며, 열려 있던 recall 목록은 버킷 키에 태깅된 상태 파생으로 자동 닫힌다(`historyScopeKey` prop). 수명은 pane 종료 시 그 pane 버킷만(`clearRuntimeComposerState(terminalId)`), 워크스페이스 삭제 시 그 워크스페이스 버킷만(`clearComposerHistoryForWorkspace`), reload 시 전부다. `global` 은 앱 전체가 200 cap 을 공유하므로 오래된 항목이 더 빨리 밀린다. cap 은 스코프와 무관하게 버킷당 200 이다. **별표를 누르지 않은 입력 내용(초안 텍스트·history 항목·자동완성 후보)은 비밀번호 등 민감정보 누출 방지를 위해 엄격히 in-memory only 다.** 이 history 는 draft 와 마찬가지로 `settings.json`·`localStorage`·`sessionStorage`·서버·로그 어디에도 영속·전송하지 않으며, WebView reload(= `clearRuntimeComposerState`)로 흔적 없이 사라진다([ADR-0029](../adr/0029-detached-terminal-input-composer.md)의 미전송 문자열 비영속 경계 유지). 이 비영속 불변식은 시크릿 문자열이 어떤 web storage/설정 스냅샷에도 새지 않음을 단언하는 회귀 테스트(`terminal-input-composer-state.test.ts`)로 고정했다. 리모트 대응판도 같은 in-memory only 원칙을 따른다. 세 가지 recall 경로가 이 history 를 읽는다. (1) shell prompt 에서 초안 edge 의 ↑/↓ 는 항목을 하나씩 draft 로 불러온다. (2) issue #504: 비어 있고 포커스된 초안에서 **Tab** 을 누르면 `selectComposerHistoryEntries`(최신순·중복 제거·최대 N개, 기본 8)로 만든 목록을 composer 위에 뜨는 listbox 로 보여준다. 각 항목은 한 줄 ellipsis 이고 목록은 `max-h` 로 제한해 화면을 과하게 가리지 않는다. 목록이 열린 동안 ↑/↓·Tab 은 선택 이동, Enter/클릭은 선택 항목을 draft 로 채우기, Escape·편집·blur 는 닫기이며, 이 동안 edge ↑/↓ recall·passthrough·Send 로 키가 새지 않는다. history 가 없으면 Tab 은 기존대로 통과한다. 이 팝업은 `settings.json`의 `terminal.composerHistoryPopup`(기본 on, 설정 UI 토글 제공)로 끌 수 있다. (3) issue #505: 비어 있지 **않은** 초안을 타이핑하는 동안 `selectComposerAutocompleteSuggestions`(prefix 대소문자 무시·최신순·중복 제거·`value` 완전 일치 제외이되 `send:true` 별표는 유지·최대 N개, 기본 8)가 만든 자동완성 dropdown 을 같은 자리에 띄운다. 초기에는 강조 항목이 없어(activeIndex=−1) 일반 Enter 는 계속 Send 로 동작하고, **Tab** 은 강조 항목(없으면 첫 항목)을 draft 로 채운다. ↑/↓ 로 항목을 오가며 강조가 생기면 그때만 Enter 가 선택으로 바뀌고, 강조가 없는 ↑ 는 소비하지 않아 edge recall 로 넘어간다. Escape·편집·blur 는 닫기이며, 짧은 클릭/pointerup 은 채우기(또는 `send`면 Send)다. 자동완성 행 롱클릭은 별표 편집기를 열고 그 pointer의 수락/Send를 소비한다. (2)의 Tab 팝업(빈 초안)과 (3)의 자동완성(비어 있지 않은 초안)은 초안 길이로 상호 배타이므로 키/포커스가 충돌하지 않는다. 자동완성은 `settings.json`의 `terminal.composerAutocomplete`(기본 on, 설정 UI 토글 제공)로 끌 수 있다. history 데이터 자체는 설정이 아니므로 두 키 모두 기능 on/off 만 담고 기록은 runtime 에 남긴다. Remote 정적 페이지도 (2)·(3) 두 recall 경로를 동일 설계로 이식했다. 추가로 Remote 는 소프트 키보드에 Tab 키가 없는 터치 기기를 위해, 비어 있는 초안 editor 를 탭/클릭해도 (2)와 같은 recall 팝업을 연다(포인터 제스처라 키바인딩 규칙([api-contracts §15.5](./api-contracts.md)) 밖이고, history 가 없거나 토글 off 면 no-op). 다만 Remote 는 일반 `settings.json` 을 노출하지 않으므로 두 토글과 공유 스코프는 surface-local `localStorage`(`laymux.remote.composerHistoryPopup`/`laymux.remote.composerAutocomplete`, 기본 on / `laymux.remote.composerHistoryScope`, 기본 `global`)에 두고, history 는 페이지 runtime Map 에만 유지해 데스크톱과 동일하게 in-memory only 로 어떤 storage 에도 영속·전송하지 않는다([api-contracts §13.4](./api-contracts.md)).

[ADR-0226](../adr/0226-composer-stars-are-host-global-persistent-state.md)·[ADR-0229](../adr/0229-composer-starred-entries-have-label-and-send.md)의 별표는 이 비영속 history와 분리된 명시적 opt-in이다. `state.db` machine 영역의 backend-owned `terminal.composerStarredEntries` ordered set은 workspace·pane·history scope와 무관하게 호스트 전역이며 Desktop과 Remote가 공유한다. 원소는 `{ value, label, send }`이고 정체성은 `value`다. 레거시 `string[]`은 `{ value, label: "", send: false }`로 읽는다. 전용 IPC/lease-gated Remote API만 원자적으로 바꾸고, 일반 settings patch는 이 필드를 read-only로 본다. 자동완성은 value 또는 label prefix가 맞는 별표 항목을 최신 별표부터 먼저 내고 남은 자리를 현재 runtime history로 채운다. exact-query 제외는 `value` 완전 일치에만 적용하며 `send: true`인 별표는 초안이 이미 그 값이어도 남아 고르면 Send 한다. 수락(클릭·Tab·강조 후 Enter)은 초안을 `value`로 채운 뒤 `send`가 켜져 있고 비활성·전송 중이 아니면 이어서 Composer Send를 호출한다. 별표 버튼은 행 선택과 Composer editor focus를 건드리지 않는다. 최대 200개, `value` UTF-8 16 KiB, `label` 256바이트이고 한도 초과는 기존 별표를 지우지 않고 거절한다. Desktop Settings의 Terminal 섹션 행 클릭과 자동완성 롱클릭(500ms)은 같은 편집기를 열고 전용 mutation으로 즉시 저장한다. 롱클릭 문턱을 넘긴 pointer는 그 제스처의 pick/Send를 소비한다. 아직 별표가 아닌 행을 저장하면 별표가 된다. 별표 목록은 일반 Settings 초안에서 분리되어 다른 미저장 Terminal 설정과 서로 되돌리지 않는다.

Remote 소프트키의 사용자 등록 일반 텍스트(`submit:false`, C0·DEL·C1 없음)는 Composer 모드에서 editor의 현재 선택 영역에 삽입한다. input 이벤트가 초안 revision·첨부·추천을 갱신하며 Send 전에는 네트워크 입력을 만들지 않는다. 명시적 `Send Enter` 키는 현재 초안과 별도로 제출하고, 제어 시퀀스·내장 키·Direct는 기존 PTY 입력 경로를 따른다([ADR-0338](../adr/0338-remote-text-keys-edit-composer-draft.md)).

호스트는 전용 별표 mutation마다 runtime revision을 증가시킨다. Remote는 claim 응답 이후 heartbeat 성공 시 현재 revision으로 조건부 GET을 보내고, revision이 달라 전체 목록이 온 경우에만 메모리 목록을 교체한다. 더 낮은 revision 응답은 무시하므로 늦은 초기 GET이 이후 토글 결과를 되돌리지 않으며, lease 종료 시 목록과 revision을 함께 버린다.

Remote의 editor 탭 recall에는 **탭 시작 전에 소프트 키보드가 이미 열려 있어야 한다**는 전제가 추가된다. 키보드를 올리는 첫 탭은 DOM focus가 남아 있더라도 목록을 열지 않는다. 판정은 `VirtualKeyboard.boundingRect`를 우선하고, 이를 지원하지 않는 브라우저에서는 현재 폭별 keyboard-closed `VisualViewport` 최대 높이와 현재 높이의 유의미한 차이를 사용한다. 열린 history/자동완성 목록 상태에서 editor의 빈 영역을 탭하면 초안은 유지한 채 목록만 닫는다([ADR-0207](../adr/0207-remote-composer-recall-observes-soft-keyboard-geometry.md)).

Remote 표시 설정도 같은 surface-local 원칙을 따른다([ADR-0209](../adr/0209-remote-display-preferences-are-device-local.md)). Remote page는 `localStorage["laymux.remote.displaySettings"]`의 terminal/composer/menu 글자 크기, Composer Idle·Focused·Active 불투명도, checkpoint 예산, wheel/fast wheel/한 손가락/두 손가락 민감도를 연결·lease와 무관하게 읽고 쓴다. 저장 성공 시 CSS 변수와 xterm options·터치 지역 상태를 즉시 갱신하고 guarded fit/resize로 현재 surface에 반영한다. 다음 최초 attach에는 로컬 checkpoint 예산을 `historyKib`로 보낸다. 이 경로는 PC settings store, settings bridge/CAS, `/remote/v1/display-settings`, Android E2E HTTP allowlist를 사용하지 않는다. host appearance는 font family/assets·cursor·theme만 보내고, font binary 및 widget 데이터 공개 여부는 PC의 `settings.remote.serveTerminalFont`·`settings.remote.widgets`가 계속 결정한다. Composer opacity 상태는 disabled → active raw 상태(초안·추천·IME·전송) → DOM focus → idle 우선순위를 한 계산 함수에서 `data-opacity-state`로 투영한다.

Main·Keys 행의 버튼 크기는 `mainButtonScale`·`keysButtonScale`(기본 100%, 80~160%, 10 단위)로 같은 기기 로컬 표시 설정에 저장한다. `Settings → Input bar`의 −/+/기본값 복원은 연결 전에도 동작하며 글자·아이콘·높이·최소 너비·버튼 안쪽 여백을 즉시 조절한다. 버튼은 배치된 행의 배율을 상속하고 좌·중·우 배치와 행 내부 가로 스크롤을 유지한다. 저장 실패 시 현재 화면에는 적용하고 같은 탭에 오류를 표시한다. 기존 fit/resize 경로가 변경된 터미널 영역을 반영한다. 높이만 줄면 normal buffer는 ADR-0038에 따라 rows를 유지하고 crop하며, 폭 변경·높이 증가·alternate buffer는 기존처럼 fit한다. 새 100%의 실제 크기는 직전 110%와 같다. 저장된 배율 숫자는 마이그레이션하지 않으므로 기존 110% 저장값은 새 기준의 110%로 렌더되어 직전보다 실제 크기가 10% 커진다. 허용 범위(80~160%)와 10 단위는 유지한다. PC 설정·Remote API 계약은 바꾸지 않는다([ADR-0209](../adr/0209-remote-display-preferences-are-device-local.md), [ADR-0265](../adr/0265-pc-remote-first-use-defaults.md)).

새 Remote 문서는 포인터 종류와 관계없이 Composer, Main/Keys 버튼 100%, Composer 불투명도 50/70/100%, 탐색 너비 300px, 최초 checkpoint 예산 8 KiB를 기기 로컬 기본값으로 사용한다([ADR-0265](../adr/0265-pc-remote-first-use-defaults.md)). Keybar의 기본 Main은 `^C · Q · Esc · Clear pane`과 `Keyboard · Keys · Send`, Expanded는 왼쪽 `Composer · NavPad · Notifications oldest · Tab`와 오른쪽 `^U · ^L · ^T · DPad · PgUp · PgDn · Attachment`다. Q와 Clear pane은 내장 키다. 저장된 `userKeys` 배열이 없으면 미배치 사용자 키 `Ctrl+T` 한 개를 제공한다. 확장행의 내장 `^T`와 별도로 배치·삭제할 수 있다([ADR-0401](../adr/0401-remote-ctrl-t-custom-key.md)). 두 플로팅 패드는 기본 활성으로 왼쪽 탐색·알림/오른쪽 방향에 놓고, 일반 플로팅 버튼은 비워 둔다. 초기화는 유효한 저장 `direct`·꺼진 패드·빈 사용자 키/완전한 빈 행·커스텀 순서/좌표를 보존한다. 행 구조가 잘못되어 기본 배치로 돌아갈 때는 현재 사용자 키 목록으로 `knownIds`를 계산해 존재하지 않는 기본 사용자 키 액션을 제거한다. 설정 로드는 키 입력을 실행하지 않으며 PC Direct·위젯 빈 배치/꺼진 status line·에이전트 세션 복원 기본값과 호스트 연결·보안/공개 정책을 변경하지 않는다.

PTY output callback은 `TerminalProtocolState`로 전체 output의 `CSI ? 2004 h/l`과 reset을 chunk 경계에 걸쳐 추적한다. callback은 terminal별 protocol gate 뒤 generation-scoped sequenced ring과 desktop delivery ledger에 같은 source bytes를 한 번만 기록하고, production PC surface에는 `terminal-output-v3-{id}` bounded envelope를 발행한다([ADR-0095](../adr/0095-terminal-output-bounded-envelope-and-frame-continuation.md)). 현재 guarded one-shot resize 경로는 logical `{revision,cols,rows}`를 갱신한 뒤 별도 control worker에서 physical `MasterPty::resize()`를 호출한다. 그러므로 callback 진입 순서에 대한 logical geometry는 제공하지만, queued-but-unread bytes와 concurrent producer를 포함한 exact physical provenance boundary는 보장하지 않는다. 이 한계의 three-phase 계약과 pure transaction core는 [ADR-0085](../adr/0085-provenance-barrier-three-phase-geometry-cutover.md)/`pty_geometry`가 소유하고 실제 production adapter는 OS/OpenConsole primitive를 추적하는 #643 전까지 fail-closed한다. #636의 interruptible reader는 `Data | Wake(generation) | EOF | Failure`를 구별해 idle control liveness를 제공하지만 provenance boundary나 geometry revision을 만들지 않는다([ADR-0089](../adr/0089-interruptible-pty-reader-is-not-provenance.md)). desktop create는 PTY spawn 전에 sequence 0의 512 KiB bootstrap credit lease를 활성화하고 bootstrap에는 surface가 없으므로 continuation grant를 발급하지 않는다. Remote-only session에는 desktop lease가 없어 기존 bounded subscriber 동작을 유지한다.

ADR-0085의 exact transaction은 resize owner를 고정한 시점의 권위 parser 집합 전체가 old prefix와 new geometry adoption을 각각 ACK해야 한다. Local owner에서는 source PTY stream을 실제 소비하는 PC visible xterm과 rendererless checkpoint의 교집합이 ACK이고, Remote owner에서는 active Remote browser xterm과 rendererless checkpoint의 교집합이 ACK이다. Remote browser ACK는 checkpoint 직렬화 길이가 더해진 wire sequence가 아니라 원본 `sourceSeq`를 사용한다. `PtyGeometryCoordinator`는 owner kind별 정확히 이 두 role만 허용하고 participant disconnect·waiter timeout으로 quorum을 줄이지 않으며, apply/adoption ACK 재전송과 stored latest status를 idempotent하게 처리한다. split ESC/CSI/OSC/DCS/APC/PM/SOS, incomplete UTF-8 scalar 또는 열린 DECSET 2026 frame이면 physical call 없이 `NotApplied`로 abort한다. physical adapter가 `Applied`를 증명한 뒤에는 별도 `commit_authoritative_geometry` seam이 terminal config와 output geometry revision을 권위 있게 commit해야만 `AppliedAwaitingAdoption`으로 간다. 이 logical commit이 실패하면 이미 적용된 physical resize를 rollback했다고 가장하지 않고 즉시 best-effort teardown 후 `Indeterminate` transaction을 quarantine하며, 동일 apply/status 재시도는 physical 또는 logical call을 반복하지 않는다. `NotApplied`는 logical commit을 호출하지 않는다. exact Remote 최초 연결은 현재의 viewport fit→one-shot resize→attach 순서를 사용할 수 없고, Remote lease 중 PC visible xterm도 Remote participant로 승격할 수 없다. production adapter capability가 false인 동안 Local/Remote public `exact` 요청은 logical/physical resize 전에 거절되고 기존 guarded request만 `exact:false`로 동작한다. Remote `exact:true`도 active lease를 먼저 검증하지만 operation permit/FIFO는 만들지 않는다. #643이 양 플랫폼의 실제 provenance primitive를 증명하기 전에는 prepare/apply/status surface protocol과 output release를 production에 연결하지 않는다.

protocol/runtime/ring 기록이 실패하면 그 byte에는 sequence가 없어서 repair할 수 없다. callback은 legacy event·activity·OSC로 우회하지 않고 generation-local fatal request를 claim한 뒤 reader loop에 `Stop`을 반환한다. `AppState` 생성 때 선기동한 cleanup coordinator가 해당 generation만 discard-only retirement하고 handle을 분리하며, reaper coordinator가 handle별 독립 thread에서 모든 락 밖 종료를 수행한다([ADR-0088](../adr/0088-pty-output-fatal-generation-teardown.md)). 정상 attach·ACK·capacity 경로와 authoritative ring의 읽기·쓰기는 mutex poison을 성공 상태로 복구하지 않는다. close/creation rollback/fatal teardown의 retirement는 `lock_or_recover_for_discard`로 poisoned guard를 회수해 `retired`를 공표하고 subscriber/lease와 compatibility projection을 폐기한다([api-contracts §14.3](./api-contracts.md), [ADR-0087](../adr/0087-mutex-poison-fail-closed-discard-only.md)). 회수한 mutex의 poison은 지우지 않아 운영 경로가 조용히 재개되지 않는다.

`attach_terminal_output`은 같은 protocol → runtime 경계에서 raw `{ state: { version, generation, snapshotStartSeq, snapshotSeq, sourceStartSeq, sourceSeq, snapshotKind:"raw", protocolRevision, modes, geometry }, snapshot, flowControl:{token,windowBytes,nextEnvelopeId} }`을 원자 캡처하고 bootstrap/이전 desktop lease를 교체한다. generation당 활성 desktop lease는 하나뿐이고 동일 terminal의 복수 desktop surface는 지원하지 않는다. `token`은 JavaScript `number`로 바꾸지 않는 불투명 문자열이며 `nextEnvelopeId`는 listener가 attach 전에 받아 둔 v3 event와 attach snapshot의 정확한 인계 경계다. recent ring이 오래된 DECSET을 버려도 backend protocol state는 유지된다.

PC attach 순서는 다음과 같다.

```
terminal-output-v3 listener 등록
    → PTY session 생성 + cache load 병렬 시작
    → create 결과의 immutable initialExecutionHost로 renderer gate 확정
    → attach_terminal_output
    → 새 flow token + nextEnvelopeId 설치 → xterm reset
    → cache → restored 구분선 → 한 화면 CRLF → CUP 1;1 → live snapshot
    → visible + rendererless checkpoint가 snapshotSeq까지 parse → parsed ACK
    → backend bracketed-paste state를 xterm parser에 최종 합성
    → nextEnvelopeId 이전 buffered envelope 정리
    → contiguous v3 envelope ownership 인수(receipt)
    → visible + rendererless checkpoint 교집합 parse → parsed ACK
```

최초 attach의 원본 snapshot을 두 파서가 소비한 뒤에도 같은 세대의 ACK 송신자는 살아 있다. `TerminalView`는 송신자와 콜백을 재생 함수 밖의 `createOutputFlowAcknowledger`에서 만들고, attach별로 epoch·generation·snapshot 시작 순번·리스 토큰·v3 여부만 넘긴다. 호환용 v2 폴링 타이머의 취소 콜백도 별도 함수에서 만든다. 그러면 후속 ACK나 타이머가 재생 클로저의 `attachment.snapshot`을 붙잡지 않는다. 화면과 Worker의 스크롤백은 각각 1만 행까지 그대로 유지한다([메모리 재현 방법](../dev-repro-methodology.md#461-화면과-worker의-스크롤백-메모리)).

네이티브 Windows Codex 세션 복귀에는 startup 색상 응답 guard가 붙는다([ADR-0131](../adr/0131-native-windows-codex-startup-color-reply-guard.md)). Rust는 settings에서 재검증한 exact Codex 복귀 override, 바깥 PTY spawn 대상 `nativeWindows`, configured Codex launcher의 첫 실행 대상 `nativeWindows`가 함께 성립할 때만 공유 guard를 PTY spawn 전에 만들고 명령은 기존처럼 즉시 실행한다. guard는 output callback과 그 generation의 `PtyHandle`에 결합하며 terminal catalog·직렬화 상태에는 넣지 않는다. output callback은 desktop delivery에 bytes를 게시하기 전에 raw stream에서 chunk 경계를 넘는 exact OSC 10/11 `?` query를 코드별로 관측한다. 이후 ADR-0054가 live parser의 non-human data로 확정한 `write_terminal_protocol_reply(id, generation, data)` ingress에서 frontend가 physical live parse generation을 보내고, Rust는 기존 PTY handle lookup의 generation이 일치할 때만 관측된 코드에 대응하는 well-formed RGB reply를 최초 한 번 제거한다. stale reply는 guard 접근과 PTY write 전에 거절하고 한 callback에 섞인 다른 bytes는 보존한다. 두 query/reply 쌍을 모두 소비하면 atomic inactive가 되어 이후 응답에는 내부 lock을 잡지 않는다. fixed color 값·wall-clock cutoff·attach readiness는 판정에 쓰지 않고, guard lock 손상은 reply를 통과시키지 않는 fail-closed 오류다. xterm은 계속 현재 renderer 색상의 유일한 응답 생성자이며 Rust는 색상을 합성하지 않는다. WSL·SSH·비-Windows Codex launcher, Claude, viewer, 일반 profile startup에는 guard가 없다.

cache는 과거 출력이며 새 PTY의 현재 화면 좌표를 소유하지 않는다([ADR-0075](../adr/0075-session-restore-live-screen-origin.md)). 복원 구분선 뒤에 현재 `rows`만큼 CRLF를 써서 cache viewport를 scrollback으로 완전히 밀고 `CUP 1;1`로 xterm cursor를 새 PTY의 화면 원점에 맞춘 뒤 live snapshot을 쓴다. 따라서 ConPTY나 셸이 1행을 절대 좌표로 다시 그려도 복원 프롬프트와 입력 echo가 갈라지지 않는다. 이 합성 blank screen은 runtime 경계이므로 cache serializer는 normal buffer의 live cursor 또는 그 아래 마지막 의미 있는 행까지만 명시적 range로 저장한다. alternate buffer와 live terminal mode는 계속 제외하며, 이미 저장된 cache 내부의 반복 구분선·빈 줄은 사용자 출력과 구분할 metadata가 없어 파괴적으로 정리하지 않는다.

attach snapshot과 각 v3 envelope는 generation/token/source sequence를 clamp하거나 보간하지 않는다. envelope는 physical bytes 최대 64 KiB, logical delta 최대 8,192개, 직렬화 payload 1 MiB 미만을 모두 만족해야 하고 하나라도 넘거나 metadata·geometry·sequence가 모순이면 그 generation을 typed fail-stop한다. frontend ingress는 envelope backing과 logical descriptor를 bounded ownership 안으로 넘긴 뒤 receipt를 보내지만, opener/closing transition이 있으면 해당 hold/close가 먼저 수락되어야 receipt로 다음 envelope slot을 열 수 있다. receipt는 parser 완료를 뜻하지 않는다. 원래 delta 경계는 native Windows stabilizer, WSL recognizer, §8.5 cursor/OSC/alternate-buffer/activity 경로에 그대로 전달하고 rendererless checkpoint만 같은 generation과 동일한 geometry(`revision`·`cols`·`rows`)의 contiguous segment를 최대 256 KiB까지 합친다. 같은 revision에 서로 다른 dimensions가 오면 합치지 않아 checkpoint validation의 typed fail-stop을 보존한다([ADR-0080](../adr/0080-output-backlog-coalescing-and-out-of-band-frontend-vitals.md)).

Rust delivery worker는 receipt 전 envelope 전체(`data`, `deltaEnds`, `geometryRuns`, envelope/grant identity)를 frozen in-flight 값으로 보존하고 그동안 다음 envelope를 만들지 않는다. bounded event emit 재시도가 실패하거나 emit 성공 뒤 WebView callback이 유실돼도 이 값을 폐기하지 않는다. 데스크톱 v3의 1초 watchdog은 WebView에서 숨은 터미널까지 최대 16개씩 묶고, 묶음별 위상을 250ms 단위로 나눠 `probe_terminal_output_envelopes`를 호출한다([ADR-0399](../adr/0399-batched-idle-output-probes.md)). `idle`은 여기서 마친다. 미정산 묶음이 4개에 도달하거나 100ms를 넘겨도 개별 확인이 진행된다. 터미널마다 대기부터 복구까지 한 번의 15초 예산을 적용한다. 직접 관측한 gap/overlap은 대기 중인 확인을 즉시 개별 복구로 전환한다. 직접 이벤트가 먼저 처리되거나 소유자가 교체·폐기되면 뒤늦은 묶음 응답을 무시한다. 각 개별 확인은 `(generation,token,expectedEnvelopeId,grantId,expectedSeqStart)`로 `repair_terminal_output_envelope`를 호출한다. production repair invoke는 일반 control watchdog과 분리된 선언 상수의 15초 deadline을 사용한다. watchdog은 500 ms 이상 늦은 tick을 관측하면 같은 main-thread stall 동안 queued된 Tauri event보다 timer repair가 앞서지 않도록 그 시점부터 정상 watchdog 한 주기의 grace를 둔다. 다만 grace deadline은 직전 관측 tick에서 3초를 넘지 않게 고정한다. 타이머가 원래 위상으로 돌아오면서 grace 안에 일찍 도착한 callback도 deadline을 연장하지 않고 보류한다. v3 묶음 타이머는 다음 정규 시점과 터미널별 유예 기한 중 가장 이른 시점에 실행되며, 정규 시점보다 이른 확인에서는 기한이 된 터미널만 조회한다. 따라서 관측 poll 간격은 최대 3초이고 server-side receipt expiry는 40초라 정상 timer 구간에 최소 37초의 여유를 남긴다. 정상 idle은 아무 작업도 하지 않는다. 특히 receipt 완료 뒤 parsed ACK가 느려 producer pending queue가 쌓인 동안 worker가 아직 다음 envelope를 동결하지 않은 상태도 정상 idle이며, 이 구간의 next frontier는 pending queue tail인 `observedSeq`가 아니라 첫 pending delta의 `seqStart`다. 반대로 emit edge가 실제로 유실됐다면 frozen in-flight가 남으므로 같은 요청은 `exact`를 반환한다. `exact` 응답만 동일 preflight·continuation·queue·visible/checkpoint parser 경로에 정확히 한 번 적용한다. 현재와 직전 immutable envelope만 보관하는 bounded ledger가 event/repair 중복을 byte·delta geometry까지 비교해 dedupe하며 payload가 다르면 identity conflict다. 비동기 개별 복구보다 직접 이벤트의 후속 receipt까지 앞서면 Rust가 유효 세대·리스와 수신 진행을 확인해 `receiptAdvanced`로 응답한다. 이때 요청과 일치하는 직접 이벤트 원본과 후속 봉투까지 처리된 연속 순번이 UI에 모두 있어야 완료로 인정한다. stale session, 현재 in-flight와의 mismatch, malformed 응답 또는 bounded repair 회수 소진은 reset/replay/replacement attach 없이 typed fail-stop한다. exact repair는 생성 시 정한 receipt deadline을 갱신하지 않고 generation당 회수 횟수도 제한하며, receipt 또는 생성 시점 기준 유한 expiry가 delivery/credit waiter를 깨운다. production v3 repair는 기존 raw v2 `resume_terminal_output`을 섞지 않는다. `terminal-output-v2`, `acknowledge_terminal_output`, `resume_terminal_output`과 그 gap-repair/auto-reattach 로직은 구 backend와 fixture를 위한 staged fallback일 뿐 production v3의 liveness 또는 정확성 경로가 아니다([ADR-0126](../adr/0126-terminal-output-repair-timeout-budget.md)).

새 frozen in-flight envelope는 생성 시점부터 최대 1초이자 configured receipt timeout의 절반인 direct-event grace를 가진다. 이 grace 안에서 full identity와 `seqStart`가 일치하는 repair 요청은 emit 성공 여부와 무관하게 typed `eventPending`을 반환한다. 이는 build→emit과 emit→WebView listener 사이에서 watchdog이 정상 event를 선점하지 않게 하며, envelope·repair attempt·receipt deadline을 전혀 바꾸지 않는다. worker는 synchronous emitter 호출 직전 같은 state lock에서 current identity를 재검증하고 독립적인 5초 emitter-call deadline을 arm한 경우에만 호출한다. receipt가 먼저 slot을 비우면 emit을 생략하고, arm 뒤 receipt가 이기면 이미 설치한 deadline이 hung emitter를 유한하게 닫는다. frontend는 `eventPending`을 받으면 보류 중인 delayed-tick grace를 해제하고 다음 interval callback을 반드시 poll한다. 정상 1초 timer 위상에서는 실제 유실이 생성 뒤 2초 이내 `exact`로 복구되어 production 40초 receipt expiry에 약 38초가 남는다. main thread 자체가 지연되면 복귀한 첫 callback이 즉시 poll하며, server-side expiry는 한 번의 5초 stall·최대 3초 repair poll·15초 repair invoke·공유 FIFO의 `hold → close → receipt` 호출별 5초와 2초 scheduling margin을 수용한다([ADR-0126](../adr/0126-terminal-output-repair-timeout-budget.md)). grace가 끝난 뒤 같은 요청은 `exact`이고 mismatch/stale 판정은 grace보다 먼저다.

visible xterm 앞의 `TerminalWriteBatchQueue`는 계속 pane-local single-flight physical byte FIFO, batch materialization, callback과 discard의 유일한 소유자다([ADR-0092](../adr/0092-app-wide-terminal-write-round-robin.md), [ADR-0098](../adr/0098-terminal-parser-weighted-starvation-free-admission.md)). v3 ingress는 backing을 semantic pipeline에 넘기고 queue에는 그 backing의 zero-copy `Uint8Array.subarray()` descriptor를 전달한다. rendererless checkpoint도 pane-local Promise FIFO를 유지하되 physical `xterm.write`는 아래 같은 parser admission을 통과하고, 경쟁 중에는 최대 64 KiB·단독일 때는 최대 256 KiB로 나눈다. queue가 materialize한 visible write와 checkpoint write가 모두 같은 contiguous source prefix를 완료했을 때만 parsed ACK가 전진한다. native stabilizer가 bytes를 보류하면 parsed ACK도 보류되고, receipt나 queue enqueue만으로 ACK하지 않는다. replay/string, stabilized frame, cursor park deadline, authoritative frame end, composition-active write는 barrier이며, hard 상한 128 part·256 KiB와 경쟁 시 64 KiB fairness quantum은 유지된다.

여러 pane의 visible FIFO와 rendererless checkpoint FIFO는 앱 전역 `TerminalWriteFairScheduler`(`terminal-write-fair-scheduler.ts`)에서 physical parser turn을 얻는다([ADR-0092](../adr/0092-app-wide-terminal-write-round-robin.md), [ADR-0098](../adr/0098-terminal-parser-weighted-starvation-free-admission.md)). owner key는 `instanceId`가 아니라 xterm 생성 effect마다 새로 만드는 opaque `Symbol`이며 pane당 하나다. `TerminalParserAdmission`이 이 owner 아래 visible/checkpoint 두 lane을 각각 future callback 하나로 dedupe하고, 둘 다 계속 pending이면 교대한다. 따라서 checkpoint도 global gate를 우회하지 않으며 pane 지분을 두 배로 만들지 않는다. profile 변경으로 같은 id의 replacement effect가 생겨도 old effect의 늦은 callback·pending 취소·unmount release는 새 세대 turn을 건드리지 않는다.

정상 mounted 생명주기의 active admission lease는 앱 전체에 하나다. visible lane의 한 turn은 physical batch 하나이고, checkpoint lane의 한 turn은 Promise FIFO의 인접한 작은 segment callback을 합계 byte quantum과 128-callback 상한 안에서 하나 이상 처리할 수 있다. owner 선택은 dequeue 시점의 최신 committed raw state를 읽는다. owner 선택은 **2단**이다([ADR-0101](../adr/0101-active-workspace-weighted-parser-admission.md)). 1단은 클래스 선택이고 2단은 그 클래스 안의 pane 선택이다. 클래스는 실제 container가 `display:none` 또는 0 px이면 focus 표시보다 우선해 background, 보이면서 focused면 focused, 그 밖의 visible pane은 foreground다. 1단은 pending pane이 있는 클래스만 참여하는 smooth weighted round-robin이며 몫은 `terminal.parserAdmission`(기본 focused 5 · visible 3 · hidden 2, 합이 한 cycle)이다. 2단은 그 클래스의 pending FIFO 선두 pane을 고르고 서비스된 pane은 꼬리로 돌아간다. 따라서 클래스 몫은 pane 수와 무관하고 pane 수는 그 클래스 안에서만 몫을 나눈다 — 비활성 workspace의 pane은 `WorkspaceArea`가 `display:none`으로 두므로 hidden 몫이 곧 "비활성 workspace 전체"의 몫이다. 이전 pane 단위 가중치(4:2:1 + 등급 무관 age promotion)는 hidden pane이 많을수록 활성 workspace 몫이 희석되고 floor가 배분을 지배해 균등 round-robin으로 무력화됐다(issue #686). starvation floor는 두 겹이며 둘 다 클래스 단위다 — 경쟁 클래스 집합이 고정된 구간에서는 몫이 bound를 만들고(pane 최대 대기 `ceil(cycle / 자기 클래스 몫) × 자기 클래스 pane 수`, 기본값에서 hidden N개면 `5N`), 그와 별도로 pending 클래스는 몫과 무관하게 32 turn 안에 반드시 한 turn을 받는다. 절대 floor는 클래스 drain/재진입 구간과 설정이 허용하는 극단 비율(`1000/1000/1`)에서 몫 bound가 성립하지 않기 때문에 필요하다. floor로 구제된 클래스는 balance를 0으로 되돌리고, 경쟁에서 빠진 클래스는 balance·skip 카운터를 버려 재진입이 다른 클래스의 bound를 깨지 않게 한다. pane 단위 age promotion은 없다. 몫 변경은 다음 dequeue부터 반영되며 이전 몫으로 계산된 클래스 balance는 폐기한다. 두 local lane이 모두 saturated이면 특정 lane은 첫 owner 대기 `B`, sibling 한 turn, 다시 owner 대기 `B`를 거칠 수 있으므로 보수적 최대 대기는 `2B + 1` turn이다. 이미 active인 write는 priority 변경으로 선점하지 않는다. checkpoint physical callback 뒤 pane-local host-task lease 안에서 같은 owner가 다시 pending이 되면 두 quantum의 남은 범위에서 즉시 이어 처리하고 weighted balance를 유지한다. byte 또는 callback quantum을 먼저 소진한 owner는 같은 microtask에서 future turn을 requeue한 뒤 global lease를 반환하며, pending이 없는 drained owner만 과거 debt와 owner `Symbol`을 제거한다.

scheduler는 turn을 꺼낸 뒤 **다른 pane owner**가 pending인지 함께 알려 준다. 다른 owner가 기다리면 non-stabilized fresh visible dequeue와 checkpoint turn의 누적 callback bytes는 64 KiB fairness quantum을 사용하고, 없으면 compatible live/checkpoint bytes를 256 KiB까지 처리해 단독 pane 처리량을 유지한다. checkpoint lease는 contention과 무관하게 최대 128 physical callback이며 byte/callback 상한 중 먼저 닿는 경계에서 handoff한다. replay entry는 이 contention 판정과 무관하게 항상 64 KiB 이하의 한 callback barrier다. stabilized string/frame의 최대 1 MiB 원자 write와 materialized retry는 경쟁 중에도 다시 자르지 않는 기존 예외다. 전역 idle 최초 request는 기존 대화형 latency를 보존하려 즉시 제출하지만 active write 뒤의 다음 owner/lane은 새 macrotask에서 시작한다. 브라우저 scheduler는 재사용 `MessageChannel`에서 메시지 하나당 callback 하나를 FIFO로 실행해 xterm parser timer와의 timer nesting clamp를 피하고, 채널이 없거나 생성에 실패하면 `setTimeout(0)`으로 폴백한다. checkpoint Promise chain의 다음 operation이 callback 직후 microtask에서야 보이면 pane-local admission이 global lease를 한 host-task edge 동안 유지한다. visible sibling이 이미 pending이어도 그 sibling은 다음 owner turn에 남겨 두고, 현재 checkpoint turn은 남은 byte·callback quantum에 operation 전체가 들어갈 때만 같은 lease에서 계속한다. byte 수가 불명확하거나 일부만 들어가거나 quantum을 소진하면 same-owner future turn을 먼저 requeue한 뒤 lease를 반환한다. lease를 재사용할 때는 보류한 release timer를 취소해 다음 xterm parser timer 앞에 stale no-op task를 남기지 않는다. 동기 backpressure면 이미 만든 같은 visible batch/buffer를 local FIFO head에 복원하고 전역 lease를 반환한 뒤 16 ms 후 새 turn으로 재시도한다. 전역 scheduler는 payload를 읽지 않고 owner와 contention만 소유하며, pane-local admission이 checkpoint의 실제 requested byte 수와 callback 수를 quantum에서 차감한다. 따라서 v3 ingress와 attach가 정한 byte 전순서 및 local batch barrier는 그대로다. 최초 attach, 사용자 recreate와 구 v2 fallback reattach는 아직 제출하지 않은 old-epoch turn/request를 폐기하되 accepted write의 전역 lease와 parse callback은 유지하고, unmount만 active lease까지 취소한다. unmount/profile replacement에서는 이미 dispose한 old xterm의 accepted callback이 generation마다 최대 하나 늦게 끝날 수 있지만 그 idempotent release는 replacement owner를 건드리지 않는다. production v3 fail-stop은 replacement turn을 만들지 않는다. parsed/replay waiter는 `onDiscard`로 종결하고 이미 drain된 stabilizer callback 묶음도 parsed와 discard 중 하나로만 정확히 한 번 settle한다.

연속 `MessageChannel` handoff가 Tauri event·input·paint task source를 장시간 추월하지 않도록 scheduler는 7개 handoff 뒤 여덟 번째를 `setTimeout(0)` gate를 거쳐 다시 `MessageChannel`로 제출한다. timer는 parser turn을 직접 실행하지 않아 실제 xterm write와 그 내부 parser timer가 non-timer task에서 시작한다. timer fallback은 채널을 사용할 수 없는 경우 모든 handoff에 적용하지만, 정상 browser의 주기적 gate는 channel queue를 비운 채 한 번만 삽입되어 timer nesting clamp를 연속시키지 않는다.

xterm 6.0.0은 accepted write의 callback을 호출한 **뒤에** 내부 pending byte를 차감하고 다음 parser drain을 예약한다. 따라서 callback은 예외가 xterm으로 빠져나가지 않는 완료 경계다([ADR-0084](../adr/0084-desktop-terminal-output-parsed-credit.md)). parse metric, sync-output monitor, logical `onParsed`, stabilized refresh, 다음 FIFO/fit hand-off는 단계별로 독립 실행하며 한 단계 실패가 나머지를 막지 않는다. callback 뒤 실패는 이미 파싱된 byte를 다시 쓰거나 `onDiscard`로 바꾸지 않는다. 실패는 전체·`live`/`replay` source·단계별 카운터에 모두 누적하고, 같은 pane mount의 동일 source+stage 경고는 최초 한 번만 남겨 출력 폭주가 console 폭주로 증폭되지 않게 한다.

desktop producer credit은 coordinator의 `expectedSeq`가 아니라 위 **실제 parse 완료 교집합**이다. 기본 credit `B=512 KiB`를 유지하고, healthy active/re-attach surface가 live stream에서 정상 DECSET 2026 opener를 관측한 경우에만 그 frame의 `frameStartSeq`부터 최대 `F=1 MiB`까지 단 하나의 bounded continuation을 허용한다. bootstrap snapshot에는 surface가 없으므로 grant가 없고 base credit만 쓴다. terminator, malformed, 진행할 때마다 갱신되는 5초 no-progress timeout, `F+1` oversized는 raw bytes를 버리지 않는 fail-open으로 frame 추적을 닫되 다른 frame으로 grant를 옮기지 않는다. 이 credit observer의 5초는 §8.4 native 화면 transaction의 기존 50 ms fail-open과 별개다. surface가 unavailable이거나 grant가 열린 채 dispose/parser failure/stale identity가 되면 reset/replay/replacement attach를 시도하지 않고 generation을 fail-stop한다.

surface 상태의 진실원은 mount-local lifecycle owner 하나다. 같은 generation/token의 visible xterm과 rendererless checkpoint가 모두 alive/ready이고 dispose·parser failure·explicit fail-stop이 없을 때만 `healthy`다. stabilizer hold나 bounded capacity 대기는 healthy backpressure이지 unavailable이 아니다. dispose, 어느 parser의 failure, stale generation/token, delivery-control fail-stop은 `unavailable`이며 backend registry나 queue 길이 같은 간접 신호로 이 판정을 덮어쓰지 않는다.

desktop retained ring과 attach snapshot 상한은 `M = B + F + 2 * R`(`R = TERMINAL_OUTPUT_MAX_READ_CHUNK_BYTES`, 현재 `PTY_READ_BUFFER_BYTES`와 같음) 하나에서 파생한다. active/re-attach snapshot은 정확한 `[parsedAck, writeSeq)` 전체이며 tail clamp나 frame 중간 절단을 하지 않는다. retained length가 `M`과 정확히 같을 때도 ACK 전 oldest byte를 eviction하지 않고 다음 append를 mutation 전에 막는다. eviction은 parsed ACK보다 작은 prefix에만 허용한다. 링은 필요할 때 확장하며 두 배 확장이 이 상한을 넘기는 마지막 단계에서만 남은 용량을 정확히 예약한다. Automation·MCP의 최근 N줄 조회는 마지막 줄바꿈을 제외하고 뒤에서 LF 경계를 찾아 해당 범위만 복사하며, 링 잠금을 놓은 뒤 기존 UTF-8 손실 변환과 줄바꿈 정규화를 적용한다. Remote의 screen-checkpoint snapshot, 1 MiB 절대 상한, subscriber overflow/gap/reconnect 계약은 이 desktop 상한과 별개이며 변경하지 않는다.

receipt·hold·close는 모두 `(terminal id,generation,lease token,envelope id,grant id)` 전체 identity와 immutable payload를 사용한다. hold는 DECSET opener를 실은 envelope와 `frameStartSeq`에 결합하고, close는 active grant를 실은 closing envelope와 `closeSeq`·reason에 결합한다. 같은 identity/payload retry는 idempotent하며 stale completion은 현재 receipt slot, grant, parsed frontier를 바꾸지 않는다. 같은 identity의 다른 payload, 잘못된 opener/closing envelope 또는 sequence 범위는 typed identity conflict다. frontend는 호출마다 5초 watchdog을 두고 같은 identity/payload로만 retry한다. WebView/window-scoped registry가 receipt/hold/close의 공유 delivery FIFO와 terminal-local 6개·WebView-global 6개 orphan hard cap을 소유하며, attach와 parsed ACK의 기존 독립 budget은 유지한다([ADR-0086](../adr/0086-terminal-output-control-epoch-watchdog.md)). parsed ACK sender는 정상 composite capacity가 찼을 때 generation/token을 바꾸지 않는 logical waiter 하나로 FIFO에 남고, 대기 중 contiguous parsed prefix를 최신 prefix까지 coalesce한다. slot 전에는 command watchdog을 시작하지 않으며 screen reset/replay나 replacement attach를 만들지 않는다. registry는 unmount·stale owner의 waiter와 미사용 reservation을 반환하고 다음 eligible waiter를 깨운다. 실제 command timeout과 timed-out orphan hard cap은 기존 fail-stop 경계를 유지하며, cap 도달도 waiter를 깨워 정상 포화와 구분한다([ADR-0094](../adr/0094-terminal-output-control-capacity-admission.md)). cap의 orphan 수에는 watchdog이 실제 timeout으로 표시한 미정산 Promise만 포함한다. 정상 in-flight가 capacity를 채운 동안 새 호출은 fail-stop하지 않고 공유 FIFO에서 lease 반환을 기다린다. backend는 receipt와 active grant의 server-side expiry를 각각 선언 상수의 40초로, synchronous emitter call·delivery worker shutdown·hard ceiling에서의 parsed-progress expiry를 각각 5초로 소유하고 expiry·retire·유효 ACK/close 때 delivery·credit waiter를 반드시 깨운다([ADR-0126](../adr/0126-terminal-output-repair-timeout-budget.md)). 어떤 hard ceiling도 영구 대기가 될 수 없다.

contract violation, receipt/grant/progress expiry, control orphan cap 또는 surface unavailable은 `healthy | backpressured | failStopped` backend 상태와 reason, generation/token, ring/delivery/parsed bounds로 남고 pane readiness를 false로 만든다. mount-local lifecycle owner가 `unavailable`을 확정하면 current generation/token과 허용 reason만 `fail_stop_terminal_output_surface`로 backend SoT에 게시한다. stale identity는 상태를 바꾸지 않고 `false`, 잘못된 reason은 오류다. backend가 receipt/grant/progress/identity 실패를 먼저 확정한 경우에도 같은 delivery close owner가 `terminal-output-fail-stopped`를 camelCase `{terminalId,generation,leaseToken,reason}`로 정확히 한 번 emit한다. UI는 pane 상단의 지속 경고 바로 명시적인 “output stopped” 상태와 typed reason을 표시하며 자동 screen reset, snapshot replay, replacement attach로 숨기지 않는다. 출력 실패 세대 안에서는 reset/replay를 하지 않는다. 데몬 PTY에는 아래의 새 출력 세대 재연결을 허용한다([ADR-0346](../adr/0346-preserve-daemon-session-on-output-reconnect.md)). 빨간색 재시작 버튼은 기존 fresh-terminal 경로로 현재 CWD를 우선 보존해 새 자식을 만들고, 실행 중인 작업과 터미널 내용이 보존되지 않음을 경고한다. 이 fail-stop은 transport/credit 경계이고 authoritative protocol/ring 기록 자체가 실패한 경우에는 ADR-0088의 generation teardown을 따른다.

**복구 전 진단([ADR-0397](../adr/0397-render-incident-history.md)).** Rust GUI는 세대당 첫 fail-stop 알림을 보내기 전 그 세대의 delivery 관측값을 캡처한다. 미처리 바이트는 큐 정리 뒤에도 남는 `observed_seq - parsed_seq`이고, 마지막 파싱 진행 시각은 parsed ACK가 전진할 때만 바뀐다. 유휴·일시적 적체·정상 retire는 사건을 만들지 않는다. 화면 해제가 최초 원인이면 내부 IPC의 `surfaceDisposed: true` 표시로 해당 종료를 구분해 로컬 기록만 생략한다. 기존 fail-stop·`surface_unavailable` 알림은 유지하며 앞서 발생한 실제 실패를 해제 사유로 덮지 않는다. Windows에서는 §13.9의 메인 WebView2 무응답·종료 등 ProcessFailed도 종류별로 구분하며 특정 터미널 세대를 추정하지 않는다.

공통 기록은 사건 시각과 사유 코드, 마지막 UI 보고 경과 시간·마운트된 TerminalView 수·그중 양쪽 크기가 양수인 수·보고 시점 최근 60초 WebGL 컨텍스트 손실 수를 담는다. TerminalView는 xterm 호스트의 캡처 단계에서 캔버스의 비버블링 `webglcontextlost`를 발생 즉시 한 번 센다. 3초 안에 복구된 손실도 포함하며 xterm의 지연된 `onContextLoss`는 기존 애드온 해제만 수행한다. 언마운트 시 캡처 리스너를 제거한다.

시각은 Unix ms이며 미관측은 `null`이다. 원문·명령·제목·경로·토큰·자유 텍스트를 저장하지 않는다. GUI의 단일 기록 스레드가 설정 캐시의 `render-incidents.json`을 임시 파일과 rename으로 교체한다. 오래된 순서의 JSON 배열에 최신 32건·8 KiB까지 남긴다. 큐 포화·파일 실패·기록 직전 종료로 누락될 수 있다. UI 응답이나 파일 쓰기를 기다리지 않으며 경고·복구·재시작 예산에 관여하지 않는다.

production v3 lease의 parsed ACK 검증 실패는 구 v2 prefix ACK로 보간하지 않고 identity fail-stop한다. v2-only backend처럼 v3 delivery worker가 시작되지 않은 compatibility lease만 legacy ring prefix ACK를 사용할 수 있다. receipt는 delivery ownership 수락 뒤 flow projection까지 하나의 terminal result를 가진다. 두 번째 projection이 실패하면 그 오류를 exact receipt identity에 보존하고 delivery를 fail-stop하며, 이후 같은 payload retry도 성공 duplicate가 아니라 최초와 같은 오류를 반환한다.

파이프라인 비용은 `terminal-output-pipeline-metrics.ts`의 terminal별 카운터로 센다(`deltaEvents`·`deltaBytes`·`segmentsIn`·`writeRequests`·`xtermWrites`·`xtermWriteBytes`·`writeQueueMaxDepth`·`writeQueueMaxBytes`·`writeBatchMaxParts`·`writeBackpressure`·`writeCallback*Failures`·`writeSubmitMaxMs`·`xtermParseMaxMs`·`checkpointApplies`·`fits`·`fitDeferredMaxMs`·`atlasRebuilds`·`attaches`·`attachReplayBytes`). callback failure 묶음은 전체와 source(`live`/`replay`), stage(`metrics`/`monitor`/`consumer`/`refresh`/`drain`/`unknown`)를 각각 센다. 이 값은 진단 전용이고 수명은 백엔드 세션 하나다. 읽는 곳은 `GET /api/v1/diagnostics/frontend`이며, 그 경로는 프론트를 경유하지 않으므로 **메인 스레드가 멈춰 있는 동안에도 답한다**([api-contracts.md §12](api-contracts.md)). `writeRequests / xtermWrites`와 `writeBatchMaxParts`가 visible batching 효과, queue depth/bytes와 submit/parse max가 stall 위치, `writeBackpressure`가 미수락 batch 재시도, `writeCallback*Failures`가 accepted byte 뒤 embedder 완료 실패, `attachReplayBytes`/`attaches`가 "레이아웃 변경이 snapshot replay를 유발하는가"의 직접 반증, `fitDeferredMaxMs`가 정확성 gate 뒤에서 fit이 기다린 시간이다.

기존 v2 fallback의 gap/repair/re-attach 카운터와 screen test는 구 backend/fixture 호환성만 검증한다. production v3 완료 판정은 envelope/receipt/parsed frontier, frozen-envelope exact repair와 once-only dedupe, retention equality, continuation 정상/timeout/malformed/oversized, fail-stop reason을 직접 검증한다. event를 한 번 버린 fault injection에서도 repair 후 marker·retained ring·visible/checkpoint cell grid와 serialized screen state가 lossless 경로와 같은 source prefix와 내용을 가리키는지 실제 xterm screen tier에서 비교하고, 같은 repair를 두 번 적용하는 sabotage가 양성 대조로 실패해야 한다([ADR-0074](../adr/0074-xterm-cell-grid-screen-test-tier.md)). 실제 앱 screenshot은 hidden parser의 source-prefix oracle이 아니라 active-flood 중 현재 workspace의 응답성·blank/reset/foreign-pane 표시를 확인하는 별도 observer이며 [ADR-0098](../adr/0098-terminal-parser-weighted-starvation-free-admission.md)의 capture-start frontier와 시각 검토 계약을 따른다.

tracked xterm write는 각 요청에 `replay` 또는 `live` source를 붙이고 xterm callback FIFO와 같은 순서로 parse context와 output generation을 유지한다. cache·snapshot·복원용 합성 write 중 xterm이 만든 terminal reply는 폐기하고, contiguous live PTY delta를 parse하며 만든 reply만 Tauri `write_terminal_protocol_reply(id, generation, data)`로 같은 generation의 PTY FIFO에 전달한다. backend는 현재 `PtyHandle` generation과 다른 요청을 write 전에 거절한다. 이 전용 경로는 human-control owner permit을 요구하지 않으므로 Remote lease가 활성 또는 Local owner 상태가 아직 unknown이어도 OSC 10/11 같은 emulator response가 유실되지 않는다. Rust가 같은 query에 중복 응답하거나 response byte allowlist로 출처를 추정하지 않는다. 단, [ADR-0141](../adr/0141-conpty-bootstrap-da-reply.md)의 Windows PTY bootstrap 예외는 raw current-generation output에서 exact `ESC[c`를 최근 관측한 one-shot guard가 있을 때, generation을 보존한 attach replay가 만든 고정 xterm의 exact `ESC[?1;2c`만 `write_terminal_bootstrap_protocol_reply`로 허용한다. guard는 관측 query 수와 claim한 reply 수를 결속해 live가 먼저 오면 bootstrap을 거절하고, bootstrap이 먼저 오면 새 query 없는 뒤늦은 exact live reply를 폐기한다. 다른 replay reply와 Windows 외 handle은 계속 폐기하며 Rust는 DA 응답을 합성하지 않는다. 또한 ADR-0131의 backend-validated native Windows Codex 복귀 guard는 이 origin 분류가 끝난 전용 live 경로에서만 선행 exact startup query와 대응하는 최초 OSC 10/11 RGB reply를 제거한다. 두 예외는 출처 추정이나 대체 응답 생성이 아니라 generation-local query/lifecycle 증명을 추가하는 경계다.

Remote 브라우저 xterm은 display mirror이고 PC xterm만 terminal protocol query에 응답할 수 있다([ADR-0068](../adr/0068-remote-terminal-query-single-responder.md)). snapshot·replay 중 생긴 `onData`는 전부 폐기하고, live output의 CSI DSR·DA·DECRQM·XTVERSION과 query slot을 하나라도 포함한 OSC 4/10/11/12 색상 payload는 parser handler가 원천 차단한다. Remote lease·input mode와 무관하게 reply를 `/write`로 보내지 않는다. PC xterm surface가 unmount된 동안에는 responder가 0개일 수 있으며, backend surface election을 도입하기 전까지 duplicate stdin 방지를 우선한다. OSC parser handler는 payload 전체를 claim해야 하므로 혼합 payload의 query slot만 제거하고 setter slot은 고정 xterm 6.0.0의 private color setter handler를 현재 parser 위치에서 동기 호출한다. 색상 index·target offset·상대 순서를 보존하며 `terminal.write()` 재진입은 금지하므로 같은 delta 뒤쪽의 setter/reset이 항상 이긴다. setter-only payload는 xterm 기본 handler로 넘기고, 혼합 payload에서 private adapter가 없으면 reply 또는 비동기 재생으로 fallback하지 않고 loud failure로 처리한다.

keyboard·IME·paste·mouse·focus에서 생기는 human input은 xterm data emission 전에 막는다. remote owner snapshot을 알기 전과 Remote 활성 중에는 xterm `disableStdin`을 켠다. 고정 버전 xterm 6.0.0의 ESM·CommonJS 번들은 postinstall에서 gate를 `disableStdin && wasUserInput`으로 좁혀 human data만 차단하고 parser-generated reply는 유지하며, exact pattern이 바뀌면 설치를 실패시킨다. custom key handler와 structured paste/composer도 같은 fail-closed 상태를 확인한다. 공개 `onData`가 버리는 `wasUserInput` origin은 고정 버전 private `CoreService.onUserInput` 동기 신호로 복원해 timer로 지연된 IME commit도 human으로 분류하고, wrapper capture event는 xterm이 user bit 없이 만드는 focus/mouse report를 보완한다. private origin adapter가 없으면 ambiguous live data도 human으로 fail-closed한다. replay reply는 원칙적으로 폐기하고 신뢰 가능한 live parser reply만 전용 `write_terminal_protocol_reply`를 사용한다. 유일한 replay 예외인 Windows bootstrap Primary DA도 frontend allowlist만으로 쓰지 않고 recent exact query·current generation·one-shot을 backend가 다시 증명한다([ADR-0141](../adr/0141-conpty-bootstrap-da-reply.md)). human route는 전송 직전에 Local owner 상태를 다시 확인한 뒤 owner-gated `write_to_terminal`을 사용하며 backend permit이 최종 권한 경계다([ADR-0054](../adr/0054-xterm-human-and-protocol-data-origin.md)).

xterm DEFAULT mouse encoding의 고정 6바이트 `CSI M Pb Px Py`는 `onData`가 아니라 `onBinary`로 나온다([ADR-0216](../adr/0216-xterm-legacy-mouse-binary-input-boundary.md)). TerminalView는 current output generation을 캡처하고 각 binary-string code unit을 한 바이트 값으로 직렬화해 desktop 내부 `write_terminal_binary_input(id, generation, data)`에 정확히 한 번 제출한다. backend는 exact report 형식·generation·Local owner를 검증한 뒤 기존 human-input FIFO에 `Vec<u8>` 그대로 enqueue한다. Linux PTY는 high-bit payload도 보존한다. Windows ConPTY는 UTF-8 채널이므로 payload 중 `0x80..0xff`가 있으면 잘못된 좌표로 변환하지 않고 enqueue 전에 거부하며, `0x00..0x7f`만 그대로 전달한다. SGR mouse의 `onData` 경로는 변하지 않는다. binary mouse attempt는 human 입력 전달 counter·coalesced 실패 알림에 포함하지만 parser reply/replay와 Direct 최근 입력 line model에는 포함하지 않는다.

Composer와 clipboard paste는 Tauri `write_terminal_input(id, text, submit)` 또는 Remote `/remote/v1/terminals/{id}/input`으로 intent만 보낸다. Composer Send는 항상 `submit=true`, Direct clipboard paste는 `submit=false`다. 비동기 smart-paste 결과를 PTY로 보내기 직전에도 현재 모드가 `direct`인지 다시 확인하므로, clipboard 조회 중 Composer로 전환된 입력은 draft 경계를 우회하지 않는다. Rust가 줄바꿈을 CR로 정규화하고 authoritative bracketed-paste 상태가 켜져 있으면 text 부분만 `CSI 200~`/`CSI 201~`로 감싼 뒤 선택적 submit CR을 붙인다. 사용자 키·SGR/SGR-pixels mouse·focus reporting·Remote soft key는 기존 raw write 경로를 사용한다. 단, `Send Enter`를 켠 Remote 사용자 키는 파싱된 sequence를 text로 `/input`의 `submit:true`에 보내 기존 백엔드 제출 처리를 재사용한다. raw 큐를 먼저 flush하고 동일한 클라이언트 write chain에서 직렬화한다([ADR-0234](../adr/0234-remote-user-key-explicit-submit.md)). Local/Remote raw write, structured write, resize는 모두 backend human-control owner permit을 등록한 뒤 PTY table lock을 놓고 실제 I/O를 수행하므로 frontend lease status는 UX fail-closed 장벽이고 backend permit이 최종 권한 경계다. live parser가 생성한 terminal protocol reply만 위 전용 non-human 경로를 사용한다.

Remote 파일 첨부는 browser `File`/긴 clipboard text를 곧바로 PTY에 넣지 않는다([ADR-0181](../adr/0181-remote-terminal-file-attachments.md)). page가 파일 하나씩 base64 JSON으로 `/remote/v1/terminals/{id}/attachments`에 보내면 Rust는 active controller non-PTY mutation permit을 먼저 등록하고 terminal profile을 복사한 뒤 AppState lock 없이 blocking worker에서 종류·`remote.attachmentMaxMib` 상한(1~16 MiB, 기본 16 — [ADR-0353](../adr/0353-remote-attachment-16mib-default.md))·그 16배의 cache quota(기본 256 MiB)·1,024-file 상한을 검증해 사용자별 private cache에 UUID `create_new` 파일로 저장한다. Android System WebView가 native chooser 복귀 때 `FileList`를 채우고도 `change`를 누락하는 호환 경로는 window focus 복귀 직후의 bounded retry가 같은 선택을 처리한다. retry identity는 chooser open 시점의 generation·lease·terminal snapshot을 소유하고 disconnect·새 chooser·terminal 변경 때 timer와 input을 함께 폐기하므로 이전 선택이 새 lease로 넘어가지 않으며, upload in-flight guard와 완료 시 input clear가 정상 `change` 경로와의 중복을 막는다. 응답 path는 WSL profile이면 guest path로 변환된다. page는 Composer의 캡처한 selection/revision에 path를 삽입하거나 Direct의 기존 structured `submit=false` 경로로 path를 전달한다. 업로드 중 editor/Send/attach를 잠그고 terminal/lease가 바뀐 응답은 입력에 반영하지 않는다. 하나의 attempt와 `AbortSignal`은 upload, Direct path 입력, 긴 paste 실패 fallback 입력을 함께 감싼다. disconnect와 non-Android BFCache `pagehide` release는 lease release를 기다리기 전에 chooser와 이 attempt의 controller/identity를 폐기하며 각 await 뒤 identity를 재검증하므로 이전 attempt의 catch/finally나 늦은 입력 completion이 새 lease의 UI를 다시 잠그거나 입력 fallback을 만들지 않는다. release drain 중 새 claim이 시작되면 이전 Exit/Desktop 전환 continuation도 claim revision 불일치로 폐기한다. UTF-8 5 KiB 초과 paste는 `pasted-text.txt`로 이 흐름에 들어가며 upload busy이면 raw input 대신 거절하고 실제 업로드 실패 시에만 원문 paste로 되돌아간다. 파일 저장과 PTY 입력은 분리되어 전자만 성공한 orphan은 startup age cleanup이 회수한다.

terminal output의 생성·attach·retire는 id-only table 조합이 아니라 generation-scoped `TerminalOutputSession` 하나가 protocol state, sequenced ring, authoritative geometry, subscriber 목록, retirement를 함께 소유한다. PC `TerminalView`는 visible renderer와 별도로 open하지 않은 rendererless xterm checkpoint model을 등록하고, raw attach가 seq 0부터 재구성 가능한 경우에만 동일 snapshot/delta와 geometry를 순서대로 적용한다. 모델은 visible renderer와 동일한 Unicode provider를 사용한다.

에이전트 지우기는 같은 미러의 `inspect()`로 실제 PTY 격자의 viewport를 읽는다([ADR-0382](../adr/0382-agent-clear-pty-grid-inspection.md)). `TerminalView`가 terminal ID별 비동기 PTY inspector를 등록하며 Worker·inline 모두 수락한 출력 FIFO 뒤의 셀·generation·sequence를 반환한다. 교체된 미러는 기존 closure의 현재 모델을 사용하고 unmount 시 등록을 제거한다. `prepareAgentClear`는 각 판독 전후 대상·작업 상태·기한과 세대를 확인한다. Remote 화면과 다른 크기의 PC visible inspector, 미러 오류·재구성 불가·fail-stop 화면은 입력 허가의 대체 근거가 아니다.

PTY output callback은 `PtyOutputControl::Continue | Stop`을 reader loop에 명시적으로 반환한다([ADR-0088](../adr/0088-pty-output-fatal-generation-teardown.md)). authoritative protocol/runtime/ring 기록이 실패하면 캡처한 `TerminalOutputSession`의 generation-local atomic request를 정확히 한 번 claim하고 `Stop`을 즉시 반환하므로 이후 master read, legacy event, activity·OSC 처리가 없다. desktop transport·credit·timeout 실패는 해당 output surface를 관측 가능한 fail-stop으로 만들고 reader를 중단하지만 정상 capacity 문제를 데이터 손상으로 승격해 terminal generation을 자동 삭제하지 않는다. attach 전 실패는 lease token 없는 backend notice와 current-generation typed attach 결과로 수렴하고, frontend는 후자를 확인하면 대기 중인 retry timer를 취소해 구 v2 replacement attach를 시작하지 않는다. cleanup coordinator가 terminal catalog 락 아래 current session의 `Arc` identity를 확인한 뒤 그 generation의 registry/protocol/ring compatibility projection과 PTY handle만 분리하고, handle별 독립 reaper가 `PtyHandle::terminate()`를 callback과 모든 AppState 락 밖에서 수행한다. reaper thread 생성 실패는 handle을 잃지 않고 재시도하며 하나의 platform terminate 지연은 다른 terminal cleanup/reaper를 막지 않는다. handle 설치 전 fatal은 registration retirement와 create rollback이 아직 미설치 handle을 종료하고, 설치 후 fatal은 cleanup이 map에서 handle을 한 번 추출한다. `exec_locks`는 generation을 entry identity에 포함하므로 모든 AppState 락을 놓은 뒤 old generation entry만 지워 같은 id의 새 generation을 건드리지 않는다. write/execute는 async exec lock 선택 때의 generation을 끝까지 보존하고, 실제 write 직전 `terminals → output session registry → pty_handles` 임계구역에서 generation을 재검증해 해당 handle을 clone한다. 이후 body·CR은 clone만 사용하므로 close 뒤 same-id generation이 생겨도 id 재조회로 입력이 전이되지 않는다. explicit close·rollback·stale job은 같은 조건부 retirement로 수렴한다. sequenced ring에 기록된 뒤의 v3 event emit 실패는 frozen in-flight envelope의 exact pull로 복구하는 delivery loss라 이 fatal 경로에 들어가지 않는다.

Remote Direct/Cloud attach 순서는 다음과 같다([ADR-0069](../adr/0069-remote-render-checkpoint-attach.md)).

```
Remote가 xterm을 현재 viewport에 fit
    → 같은 lease로 PTY resize 완료를 기다린 뒤 output attach 요청
    → backend가 현재 { generation, source seq, geometry } target 캡처
    → frontend bridge가 checkpoint model의 write FIFO가 target까지 도달하기를 기다림
    → xterm SerializeAddon으로 screen checkpoint 생성
       (normal/alternate buffer + viewport + cursor/mode, scrollback은 soft budget)
    → backend가 generation/geometry/ring suffix를 검증
    → 같은 session lock에서 checkpoint 뒤 raw suffix 캡처 + subscriber 등록
    → frontend bridge 대기 동안 lease가 유지됐는지 재검증
    → screen checkpoint + raw suffix를 첫 snapshot으로 전송
    → browser가 attach state geometry에서 reset + replay한 뒤 viewport fit 재개
    → checkpoint byte 길이를 더한 wire sequence로 contiguous live delta 전송
```

checkpoint가 캡처되는 동안 resize·출력·재생성이 경계를 바꾸면 최대 3회 새 target으로 재시도한다. raw suffix가 ring에서 밀렸거나 안정화되지 않으면 부분 화면을 보내지 않고 stream을 닫아 새 attach를 유도한다. Remote 브라우저는 WebSocket을 열기 전에 자신이 사용할 `cols/rows`의 `/resize`가 끝나기를 기다리고, attach 중 ResizeObserver fit을 보류한다. snapshot geometry가 그 사이 viewport와 달라져도 serialized ANSI를 반드시 `state.geometry`에서 먼저 파싱한 뒤 일반 fit을 재개한다. checkpoint bridge는 최대 수 초가 걸릴 수 있으므로 Direct와 Cloud 모두 subscriber를 얻은 직후 첫 snapshot을 보내기 전에 active lease를 다시 확인하며, 이 사이 release·expiry·reclaim이 이기면 생성한 attachment를 폐기한다. Remote 기기의 `snapshotMaxKib` 요청은 scrollback의 소프트 예산이고, 요청이 없거나 4 KiB보다 작으면 서버 fallback 4 KiB를 쓴다. 현재 viewport·alternate buffer·복원 mode는 최소 checkpoint로 보존하며, 전체 직렬화에는 1 MiB 절대 상한을 둔다. Direct와 Cloud는 이 단일 attach 경로를 공유하고 Cloud도 첫 snapshot을 한 data frame으로 유지한다. Cloud에서 checkpoint 준비·geometry/ring 경합 같은 일시 오류는 retryable `terminal_output_gap`, terminal 소멸은 non-retryable `terminal_not_found`, malformed/상한 초과는 non-retryable `terminal_output_unavailable`로 구분한다. 큐 overflow는 `Gap`, terminal close/재생성은 `Retired`로 전달되며 consumer는 두 경우 모두 기존 stream을 닫고 새 generation snapshot에 attach한다. terminal create는 session generation을 먼저 reserve하고 PTY spawn·table install 후 commit하며, 생성 중 close가 들어오면 reservation을 취소해 뒤늦은 commit이 고아 PTY를 남기지 못하게 한다.

human-control permit은 등록 시점의 owner epoch·absolute deadline·operation id와 pre-enqueue/enqueued phase를 가진다. 같은 terminal의 PTY enqueue는 permit 등록 순서를 따르므로, 먼저 등록된 structured input이 protocol mode를 캡처하는 동안 뒤의 raw Enter·Ctrl+C·soft key·resize가 FIFO를 앞지를 수 없다. Structured input이 protocol gate를 기다리는 동안 owner 전환이 시작되면 아직 물리 큐에 들어가지 않은 permit을 취소·분리해 transition barrier가 protocol lock 소유자를 기다리지 않는다. PTY enqueue는 owner gate에서 phase 전환과 함께 직렬화하여 transition이 pre-enqueue 취소와 queued cancellation 중 하나를 반드시 선택한다. 이미 queued/running인 작업은 terminal별 bounded FIFO worker가 owner token을 각 physical operation 전후에 확인하고, 취소가 grace를 넘기면 PTY를 input-fault 격리한 뒤 worker completion을 owner barrier에 quarantine한다. reclaim·release·access disable·sticky lease expiry는 epoch을 먼저 올리고 이 acknowledgement가 drain된 뒤에만 lease를 제거해 Local owner를 공개한다.

#### Remote Composer 첨부 편집

[ADR-0236](../adr/0236-remote-composer-inline-attachments.md)에 따라 Remote의 입력 표면은 contenteditable이다(Desktop은 textarea 유지). terminal별 draft의 raw `text`와 `attachments`(원문 offset 범위·path·원래 파일명·이미지 여부)가 SoT이며, 편집 중 DOM을 raw text와 범위로 직렬화한다. 첨부 span은 `contenteditable=false`이고 이미지는 Image/번호, 그 외는 파일명으로 표시한다. Backspace/Delete·선택 삭제는 칩 전체를 제거하고 별도 제거 버튼·undo 바인딩은 없다. 일반 붙여넣기는 plain text만 수용하고 직접 입력한 경로는 칩으로 바꾸지 않는다. Send에는 원래 경로를 기존 quoting 그대로 보내며 성공 시 동일 revision의 text와 metadata만 함께 비운다. history는 실제 전송 원문을 보관하고 recall은 일반 텍스트다. 업로드와 전송 실패·terminal 전환·취소는 기존 draft 격리와 보존 규칙을 따른다. 칩을 제거해도 서버 파일은 기존 cache 정리 정책을 따른다.

DOM 직렬화는 editor 끝의 caret용 `<br>`를 초안에서 제외한다. 전체 삭제 뒤 브라우저가 남긴 `<br>` 하나도 빈 초안으로 읽으므로 Focused·Idle 반투명 표시와 빈 입력의 Tab·탭 recall이 복구된다. Enter로 삽입한 텍스트 노드의 실제 줄바꿈은 그대로 보존한다.

#### Windows Codex 복원 최초 색상 응답 위임

색상 setter/reset의 OSC 번호는 선행 0을 정규화해 판정한다. 예를 들어 `OSC 011` setter와 `OSC 0111` reset도 초기 snapshot을 무효화한다. 응답을 위임하는 startup query 자체의 exact marker 제한은 유지한다.

[ADR-0375](../adr/0375-codex-startup-color-owner-reply.md)은 위 일반 응답 경로에 한정된 예외다. `TerminalView`는 visible xterm을 만드는 초기 theme의 foreground/background에서 OSC 10/11 RGB 응답 쌍을 만들어 내부 create IPC의 선택적 `startupColors`로 전달한다. backend는 기존 startup plan이 native Windows shell + native Codex 복원/빈 세션 복귀임을 검증한 경우에만 형식이 맞는 쌍을 사용한다. 일반 실행·viewer·WSL/SSH launcher와 reconnect에는 권한을 주지 않는다.

실제 native PTY owner의 reader가 시작하기 전에 `StartupColorResponder`를 writer FIFO와 연결한다. exact ST-terminated 최초 색상 질의를 chunk 경계를 넘어 관측하면 미리 확정한 해당 응답을 코드별 한 번 전달하며, 50ms write deadline 이후 실행·재시도하지 않는다. daemon은 spawn metadata의 `codex_startup_colors`를 읽고 세션 catalog에 넣기 전에 제거한다. GUI의 daemon proxy·adoption·reconnect에는 responder가 없다. native fallback은 자기 reader에 설치한다. 초기 snapshot 뒤 OSC 10/11 setter 또는 OSC 110/111 reset을 관측하면 snapshot 권위를 잃었으므로 최적화를 포기한다. snapshot이 없거나 유효하지 않은 기존 내부 caller는 기존 guard 동작을 유지한다.

질의 인식·owner write 대기·output callback·socket backpressure의 누적 처리 예산을 startup 전체에서 50ms로 공유하고 write마다 남은 예산만 사용한다. 무출력 native read 대기는 차감하지 않는다. 여러 짧은 callback이나 분할된 두 질의가 누적 예산을 소진해도 남은 위임을 해제한다. 이 뒤에 읽는 query는 이미 app-side probe가 끝났을 수 있기 때문이다. 만료된 queued snapshot은 폐기하고, active native write는 `PtyHandle::write_startup_color_reply`가 기존 exact-job OS 취소·완료 확인·실패 시 input fault/종료 정책으로 처리한다. 진행 중인 Win32 `WriteFile`을 atomic flag만으로 취소한 것으로 간주하지 않는다. malformed OSC 내부의 ESC는 ST 이외에는 후보를 취소하며 payload에서 ESC를 지워 query를 합성하지 않는다.

visible xterm에서 뒤늦게 생성된 최초 대응 응답은 ADR-0131 guard가 계속 폐기하므로 WebView stall 뒤에도 중복 응답이 composer로 들어가지 않는다. frontend의 초기 테마가 색상 SoT이며 Rust가 다른 색을 합성하거나 모든 terminal 질의의 responder를 대체하지 않는다. OS scheduling의 hard deadline이나 실행 중 테마 변경 전파는 보장하지 않는다. Windows dev Codex 0.166.0에서 수정 전 일반 실행은 입력창 배경 `#292929`, 복원 실행은 기본 배경이었다. 실제 dev에서 daemon/local 양쪽의 일반·복원·WebView 1.6초 stall 복원 모두 입력창 배경 `#292929`가 같고 composer 오염이 없음을 확인했다. 회귀 테스트는 앞선 callback 지연과 실제 Win32 full pipe의 active write 취소까지 포함한다.

### 8.9 앱 blur/focus 왕복의 helper textarea focus 소유권 (issue #530)

pane focus 는 store 가 소유하고 `TerminalView` 의 focus effect 는 `isFocused` **변화**에만 `terminal.focus()`/`blur()` 를 호출한다. 앱이 Alt-Tab 으로 비활성화되면 WebView 가 xterm helper textarea 의 실제 DOM focus 를 `body`/`null` 로 떨어뜨릴 수 있는데, store 값은 그대로이므로 복귀 시 어떤 effect 도 재실행되지 않아 첫 키/첫 한글 조합이 유실된다. 이를 pane-local focus 소유권 기록으로 좁혀 복구한다([ADR-0057](../adr/0057-terminal-helper-focus-ownership.md)).

- 판정 로직은 `ui/src/lib/terminal-focus-ownership.ts` 의 `createTerminalFocusOwnership` 이 전부 소유한다(DOM 이벤트 등록 없음, 순수 컨트롤러). `TerminalView` 는 window `blur`/`focus`/capture `pointerdown` + surface `focusout` 배선, helper의 입력 활동 통지, helper 재바인딩·pane focus 해제 통지만 담당하며, IME 조합 컨트롤러(`ime-composition-controller.ts`)는 focus 소유권을 알지 않는다.
- **기록(window blur)**: `document.activeElement` 가 helper textarea 이고 그 helper 가 이 pane 의 surface(`wrapperRef`) 안에 있을 때 identity 를 기억한다. store 의 pane focus 만으로는 기록하지 않으므로 composer 모드(focus 가 composer textarea)는 이 경로가 no-op 다.
- **blur 이전 focus 소실 순서**: webview 가 window `blur` 보다 먼저 DOM focus 를 `body` 로 되돌리는 순서도 있어, surface `focusout` 중 `relatedTarget` 이 없는 것만 fallback 후보로 들고 있다가 blur 시점 focus 가 주인 없는 상태일 때 채택한다. `relatedTarget` 이 실제 요소인 focusout(다른 pane·composer 로의 이동)은 후보로 남기지 않고, surface 밖 pointer press·helper 교체·dispose 에서 후보를 버린다. 실기에서 어느 순서인지 미확인이므로 양쪽을 방어한다.
- **복원(window focus)**: focus 시점에 다른 요소가 focus 를 쥐고 있으면 기록을 버리고 아무것도 하지 않는다. focus가 주인 없는 상태(`null`/`body`/`documentElement`)이면 다른 UI가 focus를 정할 시간을 주도록 다음 animation frame에 재확인한 뒤 `helper.focus({ preventScroll: true })`로 복원한다. Windows WebView2에서 helper가 여전히 `activeElement`면 same-helper `blur()` → `focus()`가 DOM에서는 성공해도 네이티브 IME/TSF 문맥이 stale인 재발 경로가 실측됐다. 이 stale-active 분기는 다음 물리 입력 task보다 앞선 window-focus microtask에서 helper를 blur하고, 같은 surface의 tab/pointer 비접근 빈 textarea `.terminal-ime-focus-relay`가 실제 focus를 한 번 소유했다가 놓은 뒤 원래 helper로 돌아온다([ADR-0108](../adr/0108-windows-ime-editable-focus-relay.md), [ADR-0082](../adr/0082-terminal-helper-ime-focus-refresh.md) 대체). 이는 Alt+방향키 pane 왕복에서 회복을 만든 **서로 다른 editable identity** 전환만 재현하며 store pane focus는 바꾸지 않는다. relay는 평소 disabled + `aria-hidden`이고 handoff 중에만 enabled + 접근 가능한 이름 상태가 된다. helper/relay focus 이벤트마다 generation·dispose·현재 surface의 helper/relay identity와 연결을 다시 확인하며, pane 전환·unmount·모달·검색창·설정 입력·다른 pane helper가 끼어들면 기술 focus를 놓고 복원을 취소한다. 같은 window-focus 호출 스택에서 합성 입력이 이미 시작된 경우만 예약을 취소하고, handoff 진입 뒤 기술 blur/focus가 만든 동기 input 통지는 자기 복구를 취소하지 않으며, 다음 task의 실제 입력 이벤트는 stale 문맥이 건강하다는 증거로 취급하지 않는다. Linux의 DOM-active helper는 cycle하지 않고, 진행 중 조합은 §8.16의 기존 blur 확정 경로가 소유한다 — 앱 활성화 시 전역 `terminal.focus()` 는 어디에서도 호출하지 않는다.
- **stale 정리**: helper 미연결/surface 밖, xterm 의 helper 교체(`bindHelperTextareaEvents`), pane focus 해제(다른 pane·워크스페이스 전환·앱 비활성 중 automation 변경), surface 밖 pointer press(재활성화 클릭의 handoff), unmount(dispose) 중 하나라도 발생하면 기록을 버리고 되살리지 않는다. 멀티-pane 에서는 각 pane 이 자기 helper 만 복원하므로 DOM 순서상 첫 helper 로 잘못 돌아가지 않는다.
- **같은 pane의 view/profile 전환**: `PaneControlBar`의 native view selector는 option 확정 직후에도 DOM focus를 계속 소유하므로, 선택값을 store에 반영하기 전에 selector를 blur한다. 같은 pane에서 profile만 바뀌면 grid의 `isFocused`가 변하지 않은 채 xterm과 PTY가 재생성되므로 새 `TerminalView`가 open 시 helper를 다시 focus하고, 중립값으로 다시 등록된 terminal-store의 `isFocused` projection도 현재 pane focus에서 즉시 복원한다. selector에 focus가 남거나 다음 pane focus transition만 기다리면 새 WSL shell은 준비됐어도 실제 키보드 입력을 받지 못한다.
- **진단**: `focus-ownership-captured`/`-reclaim-scheduled`/`-reclaimed`/`-reclaim-declined`/`-relay-skipped`/`-cleared` 이벤트를 기존 cursor-trace 채널(§8.5 와 동일 sink)에 `activeElement` 문자열과 함께 남긴다. `-reclaimed`는 DOM-active helper cycle 여부(`refreshedActiveHelper`)와 distinct relay의 실제 focus 소유 여부(`usedFocusRelay`)를 구분한다. helper blur·relay focus/blur 중 다른 UI가 focus를 얻으면 단계별 reason으로 거절한다. DOM trace만으로 네이티브 IME 복구를 확정하지 않고, 외부 foreground 탈취 뒤의 headful Windows 조합까지 확인한다.

### 8.10 Unicode 셀 폭 / grapheme 계약

터미널 셀 폭과 grapheme 클러스터 경계는 `ui/src/lib/terminal-unicode-width.ts` 한 곳이 소유한다([ADR-0058](../adr/0058-single-terminal-cell-width-provider.md)). 이 모듈이 xterm 의 `IUnicodeVersionProvider`(`wcwidth` + `charProperties`)를 구현하고, `TerminalView` 는 `new Terminal()` 직후 — `terminal.open()`·PTY write·세션 restore write 보다 앞에서 — `activateTerminalUnicodeProvider(terminal)` 로 등록·활성화한다. `allowProposedApi` 가 필요하며 실패를 삼켜 기본 provider 로 되돌아가지 않는다. 프로덕션 xterm 인스턴스는 `TerminalView` 한 곳에서만 만들어지므로 모든 데스크톱 pane 이 같은 provider 를 쓴다.

IME composition preview 는 같은 모듈의 `stringCellWidth`(총 폭)와 `splitCellClusters`(클러스터+폭)만 사용한다. `getCompositionPreviewLayout` 은 코드포인트가 아니라 이 클러스터를 분할 단위로 삼으므로 ZWJ sequence·variation selector·combining mark·skin tone modifier·regional indicator pair 가 행 경계에서 쪼개지지 않고, 남은 셀보다 넓은 클러스터는 통째로 다음 행으로 내려간다. 정확히 줄을 채운 폭 2 문자는 같은 행에 남고 caret 만 다음 행 0열로 정규화하는 기존 규칙은 유지한다.

폭 규칙: Unicode 11 기준 East Asian Wide/Fullwidth = 2, `\p{Mn}`/`\p{Me}`/`\p{Cf}` 와 conjoining Hangul jamo(`U+1160`–`U+11FF`) = 0, ambiguous = 1. **`\p{Mc}` 는 zero-width 집합에 넣지 않는다** — `Mc` 는 Spacing_Combining_Mark 라 정의상 커서를 전진시키고, wcwidth 관례도 `Mn`/`Me` 만 0 으로 둔다. 실측: `Mc` 471개 중 467개가 폭 1 이고 xterm V6 와 정확히 일치한다(데바나가리 `U+0903`/`U+093B`/`U+093E`, 타이 `U+0E33`, 라오 `U+0EB3`, 발리 `U+1B44` 등). 나머지 4개(`U+302E`/`U+302F` Hangul tone mark, `U+16FF0`/`U+16FF1` Vietnamese reading mark)는 EAW W 로 `WIDE_RANGES` 안에 있어 폭 2 다 — V6 는 `U+302A`–`U+302F` 를 `Mn`/`Mc` 구분 없이 뭉텅이로 0 처리해 이 둘에서 갈린다. V6 에 맞추려고 `Mc` 를 0 으로 접으면 467개 Indic/SEA 마크의 폭이 조용히 바뀌므로 하지 않는다. 네 개를 테스트가 고정한다(issue #547).

이 판정을 지배하는 기준은 정의(`Mc` = spacing)가 아니라 **ADR-0058 의 불변식 — PTY 반대편 프로그램이 계산하는 폭과 같은가**다.
Kuhn/glibc 계열 `wcwidth` 는 combining 테이블에 `Mn`/`Me` 만 담고 나머지는 EAW 로 넘기므로 셸·TUI 는 `Mc` 를 EAW 값으로 센다 —
우리 답이 그쪽과 같고 xterm V6 의 0 이 이상치다. 폰트가 이 글리프를 advance 0 으로 그리는 것은 **다른 축**이다:
글리프는 어긋나 보여도 열 산술은 셸과 일치하고, 폰트에 맞춰 폭을 0 으로 접으면 오히려 그 일치가 깨진다.
폰트 확인은 시각 QA 이고 폭 결정을 뒤집는 근거가 아니다.

`WIDE_RANGES` 는 UCD 대조로 **`EastAsianWidth=W ∪ F` 의 부분집합**임이 확인됐다 — 멤버 전부가 Unicode 17 에서 W/F 이고,
W/F 이면서 `gc=Mc` 인데 테이블에 없는 코드포인트는 0개다. `Mc` 근거가 이 부분집합 성질에 의존하므로 테이블을 편집할 때 지켜야 하는 불변식이다.
헤더 주석이 한때 "Unicode 11 baseline plus later emoji blocks" 라고 적었는데 **틀렸다** — 719개가 Unicode 11 에서 W/F 가 아니고 전부 emoji 도 아니다
(IDC `U+2FFC`–`U+2FFF`, `U+31BB`–`U+31BF`, `U+16FE2`–`U+16FE4`, `U+16FF0`–`U+16FF1`, Tangut Components, Khitan, Kana Ext-B, Nushu/Kana).
특히 `U+16FF0`/`U+16FF1` 은 Unicode 13 의 비-emoji 추가라 그 주석으로는 자기 존재가 설명되지 않는다.
반대로 Unicode 17 에서 W/F 인데 테이블에 없는 349개(Yijing `U+4DC0`–`U+4DFF`, Tai Xuan Jing, trigram, counting rod)는 EAW 값이 11 이후 바뀐 것이며,
추가는 별 결정이다 — 코드포인트를 넓히면 모든 표면의 wrap 열이 한꺼번에 바뀐다. `emoji + VS16` 은 클러스터 폭 2 로 승격하고 VS15 는 승격하지 않는다.

extender 승격·결합은 **앞 셀의 base 속성을 본다**. VS16 은 앞이 `\p{Emoji}` 일 때만 폭 2 로 승격하고(키캡 base 인 ASCII 숫자·`#`·`*` 가 여기 들어오므로 `\p{Extended_Pictographic}` 이 아니라 `\p{Emoji}` 다), 그 밖에서는 폭 0 selector 로 결합만 한다 — `a` + VS16 은 1 셀이다. 스킨톤 modifier 는 앞이 `\p{Emoji_Modifier_Base}` 일 때만 결합하고, 아니면 자기 몫 2 셀을 갖는 독립 클러스터가 된다(`a` + 스킨톤 = 3 셀). 이 판정에 필요한 앞 코드포인트 속성은 property value 의 state 필드 상위 비트로 실어 보낸다 — `charProperties` 는 앞 코드포인트 자체를 받지 않기 때문이다.

grapheme 결합은 별도 segmenter 없이 `charProperties` 의 `shouldJoin` 비트로만 표현하며, property value 비트 배치는 xterm 내부 `UnicodeService` 와 호환을 유지해야 한다(xterm 버전 상향 시 확인 대상). `charProperties` 는 출력 코드포인트마다 호출되므로 조회는 Unicode 전 범위를 덮는 lazy `Uint8Array` 캐시(엔트리당 폭 + emoji base 속성)로 상시 O(1) 을 유지한다. 캐시 상한을 SMP 아래로 두면 CJK 확장 B–D 가 캐시를 우회해 코드포인트마다 정규식을 돌게 된다. 판정 순서는 **zero-width 카테고리 먼저, wide 나중**이어야 한다 — 두 집합은 서로소가 아니고 `U+302A`–`U+302D`·`U+3099`·`U+309A`·`U+16FE4` 7개가 `Mn` 이면서 wide 구간 안에 있다(`U+3099`/`U+309A` 는 NFD 일본어의 濁点/半濁点이다). wide 를 먼저 보면 이 7개가 폭 2 가 되고 `charProperties` 의 `width === 0` 결합 조건도 통과하지 못해 독립 클러스터가 된다. 순서를 바꿔 얻을 성능 이득은 없다 — `computeCacheEntry` 가 폭 0 이 아닌 엔트리마다 emoji property escape 2개를 무조건 돌아 wide 코드포인트는 어느 순서에서도 first touch 에 정규식을 내고, 전 범위 캐시가 코드포인트당 1회로 묶는다. 교차 집합은 unit test 가 전수 순회로 고정한다.

Direct Remote Mode 의 브라우저 클라이언트도 **같은 provider 를 받는다**(issue #538). 브라우저는 TypeScript 를 import 할 수 없고 Rust 서버는 asset 을 `include_str!` 로 임베드하므로, `ui/src/remote/unicode-provider-entry.ts` 를 `npm run build:remote-provider` 로 빌드해 `src-tauri/src/remote_server/assets/unicode-provider.js` 로 커밋하고 `/remote/vendor/unicode-provider.js` 로 서빙한다. `page.html` 은 xterm 다음에 이 스크립트를 로드하고 `ensureTerminal` 에서 **첫 write 보다 앞에** `unicode.register` + `activeVersion` 을 세팅한다. asset 이 없으면 xterm 기본 폭으로 degrade 하되 터미널은 계속 쓸 수 있다.

폭 테이블을 `page.html` 에 복제하지 않는다 — 그러면 ADR-0058 이 없애려던 이중 진실원이 되살아난다. 생성 asset 은 커밋되므로 소스만 고치고 재빌드하지 않으면 조용히 갈릴 수 있어, `remote-unicode-provider.test.ts` 가 **커밋된 asset 을 실행해** TS 소스와 폭·`charProperties` 결과를 비교한다(바이트 비교가 아니라 동작 비교라 번들러 상향에 깨지지 않는다). 수정 전 실측 불일치는 BMP 89개(Unicode 9+ 기호 + `U+A960`–`U+A97C` Hangul Jamo Extended-A)와 보조 평면 emoji 사실상 전부였다.

remote 표면은 composition preview overlay 를 쓰지 않는다.

회귀 테스트는 `terminal-unicode-width.test.ts`(폭·클러스터 경계, provider 등록)와 `ime-composition-controller.test.ts`(실제 `Terminal` 에 같은 텍스트를 write 해 buffer 커서와 preview layout 을 직접 비교), `TerminalView.test.tsx`(open/write 앞 활성화 순서)로 나눠 고정한다.

### 8.11 OS 입력 소스 전환 chord 와 PTY 입력 분리 (issue #533)

OS 입력 소스(키보드 레이아웃) 전환 chord 는 키바인딩 레지스트리의 `terminal.osInputSourceSwitch` 액션 하나로 표현하고 **기본값은 미할당**이다. 사용자가 실제로 바인딩한 경우에만 그 물리 키에서 파생된 이벤트를 xterm 에 넘기지 않는다([ADR-0059](../adr/0059-os-input-source-chord-pty-exclusion.md)).

- 판정은 `ui/src/lib/os-input-source-chord.ts` 의 `createOsInputSourceChordGuard` 가 전부 소유한다(DOM 이벤트 등록 없음, 순수 상태 기계). `TerminalView` 는 xterm 키 핸들러와 helper `beforeinput`/`blur` 배선만 한다.
- **왜 keydown 만으로는 부족한가**: 설치된 xterm 은 `attachCustomKeyEventHandler` 를 `_keyDown`·`_keyPress`·`_keyUp` 모두에서 호출하는데 기존 핸들러는 `e.type !== "keydown"` 에서 즉시 `true` 를 반환한다. 그래서 (a) `_keyPress` 가 `triggerDataEvent` 로 literal Space/숫자를 보내고(우리가 keydown 에 `false` 를 반환하면 `_keyDownHandled` 가 `false` 로 남아 keypress 가 계속 진행된다), (b) textarea `input` 게이트 `(!e.composed || !_keyDownSeen)` 는 `_keyUp` 이 `_keyDownSeen` 을 커스텀 핸들러보다 **먼저** 내리므로 keyup 이후 삽입을 통과시킨다. guard 는 `e.type !== "keydown"` 조기 반환보다 **앞**에 놓인다.
- **물리 키 범위**: 매칭된 keydown 에서 `code` 와 `key` 를 둘 다 기억하고(어느 쪽이든 일치하면 같은 press) 같은 press 의 keypress·keyup 만 삼킨다.
- **해제는 keydown 쪽에만**: 수식키를 먼저 떼면 DOM 이 그 키의 keyup 을 발행하는데 우리 것도 아니고 해제 신호도 아니다(chord 키는 아직 눌려 있다). 같은 물리 키의 non-matching keydown(Shift 를 뗀 뒤의 auto-repeat)도 같은 press 의 연속이다. 소유권을 버리는 것은 다른 물리 키의 keydown + blur·helper 교체·unmount 뿐이다.
- **preventDefault 경계**: 키 이벤트에는 걸지 않는다(OS 가 전환을 수행해야 한다). helper `beforeinput` 은 `inputType === "insertText"` + `data` 가 무장된 press 자신의 문자일 때만 취소한다 — 무장 구간이 무관한 삽입과 겹칠 수 있고, 특히 한글 IME 가 토글 시점에 커밋하는 음절까지 취소하면 사용자 텍스트가 사라진다. `isComposing` 인 삽입은 IME 소유이므로 애초에 막지 않는다.
- **정리**: helper blur, helper 교체, unmount, 다른 물리 키에서 진행 중이던 press 를 버린다. 시간 기반 timeout 은 두지 않는다.
- **미할당 계약**: `isAssignedKeybinding()`(`keybinding-registry.ts`)이 빈 combo 를 걸러 `matchesKeybinding` 이 어떤 이벤트와도 매치하지 않게 한다. 설정 UI 는 빈 칸 대신 `keybindings.unassigned` 를 표시한다. 조합 종료 직후 Space/숫자 보호는 이 절이 아니라 #528 소관이다.
- **진단**: `os-input-source-chord-armed`/`-released`/`-text-input-blocked` 를 기존 cursor-trace 채널(§8.5 와 동일 sink)에 남긴다.

### 8.12 Linux IME 후보 선택 키 억제 (issue #528)

Sogou/fcitx 계열 Linux IME 는 후보를 선택하는 데 쓴 Space/숫자를 `compositionend` 전후에 일반 키 이벤트로 다시 내보낸다(전체 trio 또는 keydown 없는 orphan keyup). xterm 의 조합 가드는 그 시점에 이미 끝나 있어 literal 문자가 PTY 로 새므로, **Linux 에서만** 두 신호로 판정해 억제한다([ADR-0060](../adr/0060-linux-ime-candidate-key-suppression.md)).

- 판정은 `ui/src/lib/linux-ime-candidate-guard.ts` 의 `createLinuxImeCandidateGuard` 가 전부 소유한다(DOM 등록 없음, 순수 상태 기계). `TerminalView` 는 xterm 키 핸들러와 helper 의 `compositionstart`/`compositionupdate`/`compositionend`/`input`/`blur` **관찰**만 배선하며, 조합 문자열·commit 경로·xterm `CompositionHelper` 소유권은 건드리지 않는다(§8.5, ADR-0053/0054 경계 유지).
- **신호 1 — IME 소비 표식**: `keyCode === 229`(또는 `key === "Process"`). 사용자가 실제 누른 키는 자기 코드(Space 32, 숫자 48–57)를 보고한다.
- **신호 2 — orphan companion**: window 안에서 `keydown` 을 관측하지 못한 물리 키의 `keypress`/`keyup`.
- **그 밖은 통과**: 완전한 `keydown(32) → keypress → keyup` 은 실제 press 이므로 건드리지 않는다. "확정 직후 사용자가 누른 Space 를 잃지 않는다" 가 여기서 나온다. `compositionend` 이후 첫 printable 키를 버리는 방식은 채택하지 않았다.
- **window 는 안전 상한**: `compositionend` 에서 열리고 실제 비조합 텍스트 삽입 / 실제 후보 keydown / 무관한 실제 키 / blur·unmount / timeout 중 먼저 오는 것에서 닫힌다. 어떤 동작도 IME 지연 ms 값에 의존하지 않는다.
- **조합 commit 의 `input` 은 window 를 닫지 않는다**: 확정 텍스트 삽입은 모든 조합에서 발생하고 Chromium 은 `compositionend` 뒤에 보낼 수 있다(그 시점 `isComposing === false`). `isComposing` 만 보면 window 가 열린 프레임에서 바로 닫혀 guard 가 no-op 이 된다. 판정은 `ui/src/lib/ime-composition-events.ts` 의 `isCompositionSideInput`(네 조건) 한 곳이 소유하고 `ime-composition-controller.ts` 와 공유한다.
- **빈 `compositionupdate` 는 종료가 아니다**. 관측 keydown 초기화는 `compositionstart` 에서 한다 — `compositionend` 에서 지우면 조합 시작 전부터 눌려 있던 키의 정상 release 를 orphan 으로 오판한다.
- **preventDefault 경계**: 차단된 후보 `keydown` 과 차단된 orphan `keypress` 에만 건다(helper textarea 를 변형시키는 경우). `keyup` 에는 걸지 않는다.
- **플랫폼 게이트**: `isLinuxHost()` = user agent 에 `Linux` 포함 + `Windows` 제외. WSL 은 Windows WebView 라 Windows 를 보고하므로 제외 조건이 필요하다. 비활성 시 전 경로 no-op.
- **이벤트열 fixture**: `ui/src/lib/__fixtures__/linux-ime-candidate-traces.ts`. 업스트림 보고(orca#7543/#7634) 재구성이며 Linux 실기 캡처가 아니다 — 각 trace 가 `platformClaim` 으로 자신의 주장을 기록하므로 실기 캡처 확보 시 조용히 교체하지 말고 diff 한다.
- **진단**: `linux-ime-candidate-window-opened`/`-closed`/`-blocked` 를 기존 cursor-trace 채널(§8.5 와 동일 sink)에 남긴다.

### 8.13 native IME 후보창 앵커 (issue #532)

composition preview 는 shadow cursor 로 그리지만, OS 후보창은 포커스된 helper textarea 의 DOM rect 에서 위치를 잡고 xterm 은 그 textarea 를 **public buffer cursor** 에 둔다. TUI repaint 로 두 커서가 갈리면 preview 는 맞아도 후보창만 다른 행·열에 뜬다. 두 커서가 **실제로 갈릴 때만** helper 의 위치를 앵커 셀로 옮긴다([ADR-0061](../adr/0061-native-ime-candidate-anchor.md), ADR-0053 의 "helper 를 이동하지 않음" 을 _무조건 이동 금지_ 로 정정).

- 기하 판정은 `ui/src/lib/ime-anchor.ts` 가 전부 소유한다(DOM 접근 없음). `TerminalView` 는 rect 읽기와 `left`/`top` 쓰기만 한다.
- **게이트**: `shouldSyncHelperAnchor(publicCell, anchorCell)` — 조합 활성 + 두 셀 불일치. 일반 셸은 두 커서가 일치하므로 style 을 아예 쓰지 않는다.
- **앵커 계약은 하나**: `updateOverlayCaret` 가 해결한 `cursorX`/`cursorY` 를 그대로 넘긴다. preview caret 셀과 후보창 앵커 셀이 같은 값이다 — 두 번 계산하면 wrap 규칙이 한쪽만 바뀌는 순간 갈라진다.
- **좌표**: cell 크기는 렌더 rect 유도(`targetWidth / cols`, overlay caret 과 동일 식), 원점은 `.xterm-screen` 기준 캔버스 offset, 최종 px 는 device pixel grid 에 snap(후보창이 device-pixel rect 로 배치되므로 분수 offset 은 분수 DPR 에서 1px 어긋남을 만든다), 뷰포트 밖 앵커는 마지막 가시 셀로 clamp.
- **위치만 건드린다**: value·focus·composition 이벤트·크기는 읽지도 쓰지도 않는다(ADR-0053/0054 경계).
- **한 번 쓰는 것으로는 부족하다**: xterm 의 `CompositionHelper.updateCompositionElements()` 가 `_isComposing` 동안 같은 `left`/`top` 을 `buffer.x`/`buffer.y` 로 `onRender` 마다 + 자기 재예약 `setTimeout(0)` 으로 다시 쓴다(실측: 우리 값 뒤에 xterm 값이 남는다). `ime-anchor-keeper.ts` 가 `style` 속성 변경을 감시해 앵커를 재적용한다 — 쓰기 전에 비교하므로 자기 재트리거가 없고, 해제하면 관찰도 멈춘다. mock 터미널에는 이 두 번째 writer 가 없어 실제 `Terminal` 테스트로만 관측된다.
- **sync 는 viewport 체크 뒤**: 앞에 두면 shadow cursor 행이 뷰포트 밖일 때 매 프레임 이동 → 원복이 반복된다.
- **원복 의무**: 조합 종료 · 두 커서 재일치 · overlay 가 숨는 모든 경로(비포커스·scrollback·geometry 미확정) · helper 교체 · unmount 에서 저장해 둔 원래 inline 값으로 되돌린다.
- **진단**: `ime-anchor-hold-started`/`-reapplied`/`-restored` 를 기존 cursor-trace 채널(§8.5 와 동일 sink)에 남긴다. native 후보창의 실제 위치는 OS 창이라 스크린샷에 잡히지 않아 이 trace 로 사람이 확인한다.

### 8.14 조합 commit 과 세대별 input·keypress 경합 (issues #527, #660, xterm.js #6049)

xterm 의 `CompositionHelper._finalizeComposition(true)` 는 확정 텍스트를 즉시 보내지 않는다 — 조합 범위를 캡처하고 `_isSendingComposition = true` 로 표시한 뒤 `setTimeout(0)` 안에서 textarea 최종값을 읽는다. Windows WebView2에서는 그 사이 `input(insertText)`가 legacy `keypress`보다 먼저 오거나 단독으로 올 수 있다. input을 즉시 보내면 finalizer가 같은 candidate를 다시 보내고, 단일 pending 상태를 공유하면 timer 전에 연속된 조합 세대가 서로를 덮어 문자 유실·순서 변경을 만든다([ADR-0093](../adr/0093-xterm-composition-keypress-reconciliation-owner.md), [ADR-0062](../adr/0062-composition-commit-keypress-race.md) 대체). 또한 Windows TSF IME가 이미 전송된 문자열이 남은 helper textarea 전체를 새 조합값으로 교체하면 캡처한 시작 위치가 낡아, 확정 문자열의 앞부분 또는 전체를 substring 단계에서 잃는다([ADR-0230](../adr/0230-xterm-compositionend-data-recovers-replaced-textarea.md)).

- **상태 소유자는 CompositionHelper 하나다**: exact bundle patch가 xterm 6.0.0 ESM/CJS의 CompositionHelper에 generation FIFO를 둔다. 각 delayed finalizer는 캡처 범위·다음 composition 직전의 textarea 문자열 스냅샷·이미 전송된 길이·`compositionend.data` 확정 후보·순서 있는 input/keypress 관측 목록·취소/완료 상태와 즉시 송신 기록의 참조를 별도 record로 소유한다. 새 `compositionstart`와 새 delayed generation은 직전 generation의 candidate 문자열 자체를 먼저 고정하므로 이후 textarea 교체가 이전 timer에 섞이지 않는다.
- **input·keypress·finalizer가 같은 generation에 합류한다**: CoreBrowserTerminal의 `_inputEvent`와 `_keyPress`는 계산한 텍스트를 helper에 먼저 제안한다. pending generation이 있으면 즉시 PTY로 보내지 않고 최신 미완료 record에 보류한다. 이때 소비한 legacy `keypress`는 `cancel(event, true)`로 기본 textarea 삽입까지 막는다 — 관측만 보류하고 DOM 기본 동작을 남기면 WebView2가 같은 확정 음절을 textarea candidate에 다시 넣어 finalizer가 `면 면`처럼 오염된 전체 문자열을 보낸다. pending generation과 native 종료를 기다리는 즉시 송신 기록이 모두 없으면 ordinary input/keypress를 기존처럼 즉시 보낸다. timer는 자기 record만 완료하고 FIFO 선두의 완료 세대부터 한 번씩 flush한다. 일반 keydown immediate finalize도 pending FIFO를 먼저 비운 뒤 자기 키를 보낸다. native 종료를 기다리는 즉시 송신 기록이 있을 때의 input·keypress 처리는 아래 ADR-0274 문단을 따른다.
- **textarea candidate와 확정 이벤트를 먼저 합친 뒤 관측을 하나씩 조정한다**: finalizer는 취소되지 않은 generation의 textarea slice와 `compositionend.data`를 기존 양방향 포함 및 suffix-prefix 최장 overlap 함수로 합쳐 accumulator를 만든다. 시작점이 스냅샷 범위를 넘고 스냅샷이 확정값을 포함하면 전체 스냅샷을 교체 candidate로 사용한다. 따라서 전체 교체나 비어 있는 스냅샷으로 slice가 비거나 확정값의 suffix만 남아도 이벤트의 전체 확정값이 복구되고, propagation 중 붙은 비조합 suffix는 확정값 뒤에 보존된다. `compositionend.data`가 비었거나 없는 합성 호출은 기존 slice로 떨어진다. CoreBrowserTerminal의 blur handler는 textarea를 비우기 전에 현재 조합을 event-data 비허용 상태로 만들고 이미 끝난 pending generation을 모두 FIFO flush한다. 각 세대의 slice·event data·input/keypress 관측은 clear 전에 정확히 한 번 전송된다. §8.16의 TerminalView fallback은 이미 끝난 세대를 보내지 않고, 아직 `compositionend`가 없는 진행 중 조합만 맡는다. blur 뒤 늦게 생성된 generation은 취소되고 새 input·keypress 관측을 받지 않으므로 refocus 뒤 일반 입력은 즉시 경로로 전달된다. candidate에 이미 포함된 첫 input/keypress 관측이 정렬 기준을 세울 때까지 unmatched 관측은 도착 순서대로 shortest-merge prefix로 모으고, 기준이 생기면 prefix를 candidate와 병합한 뒤 나머지 관측을 하나씩 같은 함수에 fold한다. 기준 뒤에는 양방향 overlap 길이가 같은 관측을 accumulator 뒤쪽에 둔다. 끝까지 기준이 없으면 prefix 전체를 기존처럼 candidate와 병합한다. 관측끼리 무조건 먼저 합치지 않으므로 separator `" "`와 propagated syllable `"면"`의 출처 경계가 사라져 `" 면"`이 된 뒤 candidate `"면 "`에 덧붙는 일을 막으면서, candidate `"한a"` 뒤의 비중첩 단문자 관측 `"a"`, `"b"`는 `"한ab"`, anchor 없는 `"a"`, `"b"` 뒤 candidate `"한"`은 기존처럼 `"ab한"`으로 유지한다. 다만 겹치는 다문자 관측이나 의도적 반복 occurrence의 엄격한 시간 순서는 ADR-0093과 마찬가지로 보장하지 않는다. queue가 빌 때까지 `_isSendingComposition`은 유지된다.
- **229 textarea-diff는 스냅샷 이후 조합이 시작되면 침묵한다**: Windows IME는 `compositionstart`보다 먼저 `keydown` 229를 보내 `_handleAnyTextareaChanges`의 `setTimeout(0)`을 예약한다. 메인 스레드가 그 창을 수 초로 늘리면 `compositionend`가 먼저 끝나고, stock 타이머는 `!_isComposing`만 보고 같은 음절을 finalizer와 따로 보낸다. `_isSendingComposition`만 막으면 이후 일반 keydown의 immediate finalize가 플래그를 내린 뒤 타이머가 `가`를 다시 보낸다. 패치는 `compositionstart` epoch가 예약 시점과 다르거나 `_isComposing`/`_isSendingComposition`이면 보내지 않는다. 조합이 시작되지 않은 229 삽입은 그대로 보낸다([ADR-0164](../adr/0164-ime-textarea-diff-skip-while-sending.md)).
- **외부 guard는 없다**: TerminalView는 `compositionend` 시작 위치를 캡처하거나 input/keypress를 억제하지 않는다. 조합 관측 보류와 consumed keypress의 기본 동작 취소는 같은 candidate를 소유한 patched CompositionHelper/CoreBrowserTerminal 경계에서 함께 결정한다. blur fallback도 완료 세대의 pending 상태를 읽거나 확정 텍스트를 보관하지 않는다. 완료 세대 전송은 xterm, 진행 중 조합의 blur 확정은 controller가 맡는다(§8.16).
- **설치가 계약 관문이다**: `ui/scripts/patch-xterm-reflow.mjs`는 pristine bundle을 선행 keypress patch 형태로 만든 뒤 generation correction과 229 textarea-diff skip을 적용한다. 이미 선행 patch 또는 최종 patch인 설치도 각각 upgrade/idempotent 성공한다. ESM·데스크톱 CJS·배포 Remote CJS의 helper state·`compositionend.data` handoff·input/keypress owner·consumed keypress 강제 취소·delayed/immediate flush·composition epoch·sending 중 textarea-diff skip이 모두 맞지 않으면 postinstall이 실패하고 조용한 부분 적용은 없다. 두 CJS 번들은 `commonJsCompositionPatches` 한 목록을 공유한다([ADR-0268](../adr/0268-remote-ime-shares-composition-reconciliation.md)). Remote의 이전 wheel·textarea-diff·epoch 부분 패치도 전체 조합 처리로 올린다. Remote `/write` 큐는 받은 바이트를 기존 순서로 보내며 문자열·시간창 중복 제거를 하지 않는다.
- **결정적 테스트는 실제 xterm 대상이다**: 기존 6개 조합 이벤트열과 `compositionend → input → keypress`, separator 뒤 propagated keypress의 조건부 기본 삽입, input-only, timer 전 연속 두 generation, input/keyPress 뒤 일반 keydown 교차, 229가 compositionstart보다 먼저 온 뒤 compositionend가 timer보다 앞서는 stall, 잔여 textarea 전체가 새 확정값으로 교체되는 순서, 연속 두 확정 및 확정 뒤 일반 입력이 blur와 만나는 FIFO 결합을 `Terminal.onData`까지 검증한다. pending이 없는 ordinary input·keypress와 조합 없는 229 삽입도 즉시 전송을 고정한다. 순수 mock 판정으로 이 상태 전이를 대체하지 않는다.
- **인간 입력 전달 실패**: local owner의 xterm `onData`, DEFAULT mouse `onBinary`와 IME blur fallback은 각 raw 입력을 정확히 한 번만 해당 human-input command로 제출한다. IPC 거절은 Rust 미수락의 증명이 아니므로 재전송하지 않으며, terminal별 `attempts`/`succeeded`/`failed` 및 byte 합계를 `frontend.inputDelivery`로 내보낸다. `onData`는 UTF-8 길이, `onBinary`는 code unit 수가 전송 byte 수다. completion은 제출 session token과 one-shot attempt token이 현 entry와 같을 때만 한 번 정산한다. close 요청은 backend close IPC를 기다리지 않고 즉시 entry를 fence해 close/replacement 뒤 late completion을 버리며, 반복 실패의 수치는 모두 누적하되 action-required 오류 알림은 session당 하나로 coalesce해 사용자가 새 입력을 명시적으로 만들게 한다. protocol reply와 owner permit에 의해 막힌 입력은 이 카운터에 포함하지 않는다([ADR-0096](../adr/0096-terminal-human-input-write-failure-observability.md), [ADR-0216](../adr/0216-xterm-legacy-mouse-binary-input-boundary.md)).
- **미검증과 후속 경계**: Windows WebView2/한국어 IME 실기와 다중 pane flood 조건의 재현률·key-to-PTY exact byte는 dev 19281에서 확인해야 하며 release 19280은 건드리지 않는다. 반복 가능한 Windows IME 실기 자동화는 [#666](https://github.com/kochul2000/laymux/issues/666)이 추적한다.

Remote의 별도 배포 번들도 `xterm-ime-composition-reconcile.test.ts`의 같은 실제 Terminal 이벤트열을 실행한다. **선행 PR #1086의 검증**에서 `remote-ime-preedit.spec.ts`는 실제 Remote 페이지에서 조합 확정 뒤 insertText가 finalizer보다 먼저 도착하는 순서와 `/write` 본문을 함께 검증했다. 당시 수정 전 `키보드를키보드를`였던 본문은 수정 후 `키보드를`이며, 응답 지연 0ms·150ms를 분리해 확인했다. 실제 dev 서버·ConPTY stdin에서도 그 선행 수정의 전후 결과와 별도 세대의 정상 반복 보존을 확인했다([재현 기록](../remote-ime-duplicate-input-repro-2026-09-27.md)). 이 결과는 아래 ADR-0274의 수정 후 ConPTY 검증을 뜻하지 않는다. 합성 DOM 이벤트 재현은 사용자의 OS IME·소프트웨어/하드웨어 키보드별 실기 이벤트 trace를 대신하지 않는다.

**진행 중 조합의 즉시 확정도 native 종료와 송신 기록을 공유한다**([ADR-0274](../adr/0274-immediate-composition-delivery-ledger.md)): 일반 keydown이 `_finalizeComposition(false)`로 먼저 보낸 조합은 CompositionHelper의 `_immediateComposition`에 불변 `prefix`와 후속 송신 관측 `observed`를 남긴다. native `compositionend`는 이 기록을 자기 generation에 넘긴 뒤 현재 조합과의 연결을 해제한다. 새 `compositionstart`와 helper blur도 연결을 해제하므로 다음 조합의 같은 단어는 별도 입력이다. delayed flush는 textarea·확정 이벤트 복구와 관측 fold를 끝낸 다음 native 관측의 불변 prefix를 제외하고, 나머지 후보를 기존 ordered merge로 `observed`와 조정해 아직 보내지 않은 부분만 전송한다.

native 종료 전 `input`은 이벤트마다 기존 FIFO의 임시 generation을 만들고, 해당 input의 `isComposing`과 당시 textarea 스냅샷을 즉시 고정한다. 각 generation은 생성 시점의 송신 기록을 참조한다. 따라서 native input과 일반 input이 timer 전에 교차해도 같은 record의 native 여부나 textarea 후보를 덮어쓰지 않는다. 새 delayed generation을 만들기 전에 이전 pending 스냅샷을 확정하는 경계도 유지한다. Enter·Ctrl-C가 실제 Core textarea를 비우기 직전에 `textareaCleared()`를 호출한다. helper는 새 record의 `observed`를 비우고 `textareaCleared: true`로 표시하되, `native: previous.native || previous`로 원래 native 조합 기록을 보존하고 `nativeAtClear: native.observed`에 당시 관측의 불변 스냅샷을 둔다. clear 전 pending은 이전 record를 계속 보유하고, 반복 clear도 원래 native 기록을 공유한다. clear 전 보낸 native suffix는 뒤늦은 종료에서 다시 보내지 않으며, clear 뒤 같은 일반 입력은 새 record로 처리해 보존한다.

Core input이 전달한 `isComposing`과 native 종료 데이터의 유무로 `stripImmediatePrefix`를 정한다. native 관측은 원래 native 기록부터 갱신한 뒤, 갱신된 누적 관측에서 `nativeAtClear`만 제외한 후보를 clear 이후 기록과 조정한다. 직전 native 호출의 차이만 전달하면 `글` → `글글`의 두 차이가 모두 `글`이어서 두 번째 글자를 지우므로, clear 뒤의 누적 후보를 전달한다. clear 이후 일반 input에는 원래 prefix 제외를 적용하지 않는다.

이 구간의 일반 `keypress`는 helper가 즉시 전송하고 consumed를 반환해 CoreBrowserTerminal이 기본 삽입을 취소한다. 따라서 실제 브라우저 Space의 기본 삽입이 textarea에 공백을 남겨 뒤늦은 확정과 함께 재전송되는 경로를 차단한다. 구현 메서드는 `ui/scripts/xterm-composition-lifecycle.mjs`에서 공통 번들 패치에 삽입하며 ESM·데스크톱 CJS·Remote CJS가 공유한다.

수정 전 dev 19281의 실제 ConPTY에서 `Space → compositionend`는 `이미 이미 `, 역순은 `이미 `로 재현했다. 수정 후 `remote-ime-keydown-commit.spec.ts`는 브라우저가 실행한 배포 Remote 자산의 `onData`와 mock HTTP 서버의 `/write` 본문을 검증한다. 별도 자체 dev 19281에서도 수정된 자산 해시를 확인하고 두 순서 모두 실제 `/write`·ConPTY raw stdin이 `이미 `인 것을 확인했다. 입력 문장 외의 focus report `ESC [ I`는 별도로 구분한다([조사·수정 기록](../remote-direct-ime-keydown-duplicate-investigation-2026-09-27.md#수정-후-검증)). Android 실기 이벤트 순서·발생 빈도, native 종료 이벤트 자체에 포함된 separator의 출처, 모호한 다문자 overlap은 이 검증만으로 확정하지 않는다. helper blur의 검증과 데스크톱 TerminalView fallback을 포함한 전체 앱 blur의 전달 보장은 구분한다.

### 8.15 조합 프리뷰 가시성은 activity 와 무관하다 (issue #551)

조합 프리뷰는 **caret 이 아니라 사용자가 입력 중인 텍스트**다. 두 결정이 한 게이트에 묶여 있어서, Codex 아닌 모든 페인(맨 셸 포함)에서 조합 중 자모가 **아무 데도 렌더되지 않았다** — 글리프도 밑줄도 없었다.

- **렌더러가 하나뿐이다**: `ui/src/index.css` 의 `.xterm .composition-view { visibility: hidden !important }` 는 xterm 네이티브 조합 표시를 **무조건** 끈다(조합 활성 클래스에 묶으면 compositionend 누락 시 stale 텍스트가 노출되므로 의도된 무조건이다). 따라서 조합 중 텍스트를 그릴 주체는 laymux 오버레이(`.terminal-composition-preview`) **하나뿐**이고, 그것이 꺼지면 대체 렌더러가 없다.
- **게이트가 두 겹이었다**: `TerminalView.tsx` 의 오버레이 rAF 조기 반환이 `stabilizeInteractiveCursor`·`isOverlayCaretActivity` 로 끊고, 통과해도 `resolveVisualCaretOwner` 안에서 같은 두 조건이 `compositionActive` 검사 **위**에 있어 `"hidden"` 으로 떨어졌다. 한쪽만 고치면 증상이 남는다.
- **판정**: `compositionActive → "composition-preview"` 를 caret 정책 게이트 **위로** 올린다. `stabilizeInteractiveCursor`·`overlayActivity` 는 laymux 가 **caret** 을 소유하는지에 대한 정책이고(Codex 가 repaint 중 커서를 footer 로 주차하므로 shadow cursor 캐럿이 필요한 것), 조합 텍스트 가시성과는 다른 종류의 질문이다.
- **경계를 종류별로 나눈다**: `opened`/`focused`/`viewportScrolledUp`은 실제 가시성·뷰포트 조건이므로 composition보다 우선한다. 반면 `syncOutputActive`와 `isAltBufferActive`는 앱/non-composition caret 좌표의 신뢰·소유권 조건이므로 composition 아래에 둔다. 활성 조합은 컨트롤러가 캡처한 앵커를 소유해 sync frame 중간의 raw buffer 좌표를 읽지 않고도 정확히 그릴 수 있고, 이것이 xterm native composition view가 꺼진 동안의 유일한 preedit 표면이다.
- **부수 효과(의도됨)**: 비-Codex 페인이 조합 중일 때 `caretOwner === "composition-preview"` 가 되므로 (1) 오버레이 캐럿이 프리뷰 커서에 그려지고 — 조합 중에는 `hideNativeCursor` 가 네이티브 커서를 렌더러 게이트에서 끄므로(§8.21) 이게 없으면 캐럿이 사라진다 — (2) `syncHelperAnchor` 가 실행되어 OS 후보창이 조합 커서에 앵커된다(§8.13 의 확장).
- **결함이 테스트로 못박혀 있었다**: `ime-composition-controller.test.ts` 의 `"hides composition preview when overlay caret activity is off (non-Codex)"` 가 `"hidden"` 을 정답으로 단정하고 있었다. 교체했다.
- **역검증**: 우선순위를 되돌리면 새 단위 테스트 2건이 실패하고(`expected 'hidden' to be 'composition-preview'`), 조기 반환을 되돌리면 컴포넌트 테스트에서 `preview.textContent` 가 `''` 로 떨어진다 — 신고된 증상 그대로다.
- **미검증**: alt 버퍼는 건드리지 않았다. 확인된 두 케이스(맨 셸·Claude Code)는 모두 normal 버퍼이고, 전체화면 TUI(vim 등)에서 조합이 보이는지는 확인하지 않았다. `isAltBufferActive` 가 먼저 잡으므로 **거기서는 여전히 안 보인다** — 별 판정이 필요하다.
- **앵커 출처는 `computeUseShadowCursor` 가 정한다**: 게이트를 열자 앵커가 틀린 것이 드러났다. `getAnchor` 가 **무조건** shadow cursor 를 읽고 있었는데 그 근거("TUI 가 repaint 중 커서를 footer 로 옮긴다")는 Codex 계열에만 성립한다. 계측으로 확인: `ls` 뒤의 PowerShell 프롬프트는 OSC 133 `D` 만 보내고 `B` 를 안 보내므로 `isInputPhase` 가 false 로 남고, `shadow-sync-skip { reason: "inactive" }` 가 찍히며 shadow 가 버퍼보다 **한 행 뒤처진다**(shadowAbsY 256 / bufferAbsY 257). 프리뷰는 이전 행 열 0 에 그려졌다 — 숨은 게 아니라 **엉뚱한 곳에 그려진 것**이고, 사용자에게는 "안 보인다" 로 보였다. 깨끗한 프롬프트에서 되던 이유는 그때 두 값이 우연히 같았기 때문이다. 판정은 이 리포의 기존 술어 `computeUseShadowCursor = (hasPromptBoundary && isInputPhase) || hasSyncFramePosition` 를 따르고, false 면 라이브 버퍼 커서를 쓴다. 실측이 두 케이스를 정확히 가른다 — 셸은 false, Codex 는 `hasSyncFramePosition: true` 로 true.
- **carry-over 앵커는 체인 시작에서 유도하고, 행이 바뀌면 원점을 다시 잡는다**: #546 수정(PR #548)이 넣은 `echoed` 판정에 결함이 있었다. 그 판정은 "shadow 가 움직였다" 를 "shadow 가 확정분을 다 따라잡았다" 로 취급한다. Codex 실측: `ㄱㄱㄱ` 에서 두 번째 carry-over 시점에 PTY 는 **첫 자모만** 에코했으므로 shadow 는 열 2 인데 확정분은 두 자모(4 셀)였다. 그걸 채택하며 산술로 맞춰둔 4 가 **뒤로 끌려가** 세 번째 자모가 두 번째 위에 겹쳐 그려졌고, 프리뷰가 `ㄱㄱ` 에 멈춘 것처럼 보였다.
  - **판정**: 앵커는 `chainAnchor + width(체인 시작 이후 확정분)` 로 유도한다. lag 거부는 **같은 행 안에서만** 한다 — 늦게 도착한 에코는 같은 텍스트가 더 큰 열에 앉는 것이라 행을 바꾸지 않는다.
  - **행 변화 = 산술 원점 무효 신호**이며 방향을 묻지 않는다. 채택할 때 `chainAnchor`·`chainBaseText` 를 **다시 잡는다**. 재기준화가 빠지면 wrap 경계를 넘은 직후부터 `derived` 가 죽은 원점에서 계산돼 조건이 영구 참이 되고, 위에서 없앤 "한 에코 뒤진 값 채택" 이 그대로 되살아난다(cols 75, 원점 열 74, 에코 1개 지연 → 2차에서 정답 (4,6) 대신 (2,6) 채택 → 세 번째 음절이 두 번째 위에 겹친다). 오른쪽 여백 근처 한글 입력에서 닿는다.
  - 행이 **위로** 가는 경우도 전부 유효한 조합이므로 같이 따라간다 — 셸이 입력행을 한 줄 위에서 재출력(CUP·`ESC[A`; PSReadLine 멀티라인, 2줄 zsh 프롬프트), 스크롤 리전 내 IL/DL/RI, scrollback 상한 도달로 오래된 행 폐기 시 고정 행의 절대 인덱스 감소. 한때 "절대 행이라 스크롤로 안 변한다" 를 근거로 이 셋을 거부했는데, 그 근거는 **뷰포트 스크롤만** 배제한다.
  - **행 전진 규칙의 단일 소유자는 `advanceCells(originColumn, text, cols)` 다**: 처음에는 carry-over 가 `원점 + 폭` 로 앵커를 구하고 레이아웃이 `% cols` 로 접었는데, 그 둘은 **같은 규칙의 두 구현**이고 실제로 갈라져 있었다.
    리뷰가 커밋된 xterm 번들을 실행해 측정한 표가 근거다 — 남은 칸이 글리프 폭보다 작으면 xterm 은 **마지막 열을 pad 하고 글리프를 통째로 다음 행에** 놓는다:

    | cols   | 원점   | xterm 실측              | `% cols` 예측              |
    | ------ | ------ | ----------------------- | -------------------------- |
    | 75     | 73     | `(75, 0)` pending-wrap  | 일치                       |
    | 150    | 148    | `(150, 0)` pending-wrap | 일치                       |
    | 150    | 147    | `(149, 0)`              | 일치                       |
    | **75** | **74** | **`(2, +1)`**           | `(1, +1)` — **1셀 불일치** |
    | **80** | **79** | **`(2, +1)`**           | `(1, +1)` — **1셀 불일치** |

    그 1셀은 다음 carry-over 의 라이브 채택이 덮어주므로 **경계 음절이 체인의 마지막일 때만** 드러난다 — 오른쪽 여백에서 한 음절 치고 스페이스로 확정하는 평범한 흐름이다. `advanceCells` 가 클러스터·pad 를 함께 인식해 이 케이스를 없애고, 그 결과 wrap 경계에서 **라이브 값을 아예 참조하지 않는다**. 실측 표 5행을 그대로 단위 테스트로 고정했다.

  - **행 변화의 분류**: `derivedRow = chainRow + advance.rowOffset` 와 라이브 행이 같으면 wrap 으로 설명된 것이라 산술을 유지하고, 다르면 원점이 실제로 움직인 것(셸의 상향 redraw, 스크롤 리전 `IL/DL/RI`, scrollback 상한)이라 라이브를 새 원점으로 삼는다. 뒤로 간 라이브가 wrap 으로 오분류될 수 없다 — `advance.rowOffset >= 0` 이므로 `live.absY < chainRow` 는 `derivedRow` 와 같아질 수 없다.
  - **리사이즈는 원점과 함께 `cols` 를 캡처해 강제 rebase 한다**: xterm 이 reflow 하면 원점이 가리키던 행 자체가 이동하고, 행 델타를 옛 `cols` 로 누적한 값에 새 `cols` 를 곱하게 된다. 분류가 우연히 `originMoved` 로 떨어져 자기치유하던 것을 `chainCols` 비교로 결정적으로 만들었다(`shadow-cursor-rebase-resize`).
  - **정규화된 앵커는 레이아웃이 반환한다**: `anchorColumn` / `anchorRowOffset` 를 함께 돌려주고 렌더러의 컨테이너와 행이 **둘 다 그것을** 쓴다. 한때 컨테이너만 렌더러에서 따로 정규화했다가 행 오프셋을 이중 계산해 프리뷰가 자기 캐럿보다 한 행 아래로 떨어졌다. 위험은 값이 아니라 암묵적 계약이었다 — `anchorBufferX` 를 화면 열로 직접 읽는 소비자가 생기면 즉시 틀린다. 이제 원시 앵커가 컴포넌트로 새지 않는다.
    - 예외 한 곳: `cols <= 0` 조기 반환은 정규화 기준이 없어 원시 앵커를 그대로 통과시킨다. 렌더러는 그 경로에 닿지 않는다.
      캐럿 경로(`getCompositionPreviewCursor`)는 `% cols` · `Math.floor(/ cols)` 로 정규화했지만 rows 루프는 안 했다 — wrap 분기가 **무조건 열 0** 으로 접으므로 범위 밖 앵커가 전부 다음 행 열 0 에 그려졌다. 앵커 150 은 우연히 맞고 152 는 **그 위에 겹쳐서**, 경계를 걸치는 체인의 두 번째 음절이 첫 번째 아래로 사라졌다.
      실측으로 잡았다 — cols 150, 앵커 150 → 152 → 재기준화 (2,186), 사용자 관측은 1번째 보임 / 2번째 안 보임 / 3번째에 2개. 이제 루프 진입에서 앵커를 정규화하고(`anchorRowOffset` / `anchorColumn`), TerminalView 의 프리뷰 컨테이너 배치도 같은 정규화를 쓴다 — 원시 열로 두면 컨테이너가 터미널 박스 밖에 놓이고 행별 translate 로 끌어오는 데 의존해 클리핑 위험이 있다.
  - 이것이 리뷰가 "`cols` 를 모르는 한 불가피한 한 음절 구간" 이라고 적은 구멍의 실제 정체였다. **컨트롤러에 `cols` 를 넘길 필요가 없다** — 레이아웃이 이미 받는다. #541 에서 기각된 API 확장 없이 닫혔다. 그리고 에코 지연과 무관하다: 천천히 입력해도 재현된다.
  - **적용 범위**: shadow cursor 를 앵커로 쓰는 페인에서는 조합 중 `getShadowSyncEligibility` 가 `composition-preview-active` 를 먼저 돌려주어 라이브가 얼어 있으므로 행 변화 분기가 사실상 발생하지 않는다. 재기준화를 실제로 태우는 것은 버퍼 커서(셸) 경로다.
  - **앱이 자기 입력상자를 소유하면 산술은 틀린다 — 정착한 커서를 채택한다 (issue #569)**: 앵커 산술은 **터미널이** 텍스트를 어디 놓을지를 예측한다. 자기 입력상자를 소유하는 앱은 그럴 의무가 없다 — Codex 는 상자 안에서 자기 폭으로 랩하고 연속행을 **2칸 들여쓴다**. 실측(cols 150): `도` 가 줄 끝을 채우면 `레미` 가 다음 행에 `"  레미"` 로 온다. 산술은 열 0 을 가리키므로 프리뷰가 2칸 왼쪽에 그려지고, 다음 음절은 앞 음절 **위에 겹쳐** 그려져 지운다(`도시라` 는 `도`⏎`라시` 가 된다).
    - **판정: 조합 중 음절의 앵커는 마지막으로 정착한 에코의 버퍼 커서다.** 실측으로 커서가 들여쓰기를 정확히 반영한다 — 랩 너머로 한 글자 쓰면 `(4, row+1)`, 두 글자면 `(6, row+1)` 이고 화면의 `"  시라"` 와 일치한다. 한때 "커서도 모른다(149에 고정)" 고 기록했는데 **그 측정이 틀렸다**. 조합 이벤트 시점에서 읽었고, 그건 앱이 다시 그리기 **전**이다.
    - **shadow 가 아니라 원시 버퍼 커서다.** shadow 는 조합 동안 얼어 있고(`composition-preview-active`) 에코 한 박자 뒤진다 — 같은 순간 버퍼 6, shadow 4.
    - **양쪽으로 막는다 — "커서가 앞으로 갔다" 는 그 자체로 입력 캐럿의 증거가 아니다.**
      - **뒤면 거부**: 확정분을 PTY 가 아직 다 에코하지 않았다는 뜻이고, 채택하면 이미 그려진 텍스트 위로 앵커가 끌려간다 — 위쪽이 기록한 #551 회귀 그대로다.
      - **한 행 넘게 앞서도 거부**: 이 경로는 **모든 파싱 write** 가 탄다. transcript 를 흘리는 앱(Claude Code 는 DEC 2026 도 OSC 133 도 안 써서 아래 보류 조건이 하나도 안 걸린다)은 커서를 transcript 꼬리에 남기고, 그건 언제나 "앞" 이다. 그대로 두면 프리뷰가 출력을 따라 끌려 내려가 §8.15 아래의 #570 고정이 무효가 된다. 정당한 전진은 **앱이 자기 상자 안에서 다시 랩한 것**뿐이고 그것은 연속행 하나를 넘지 못한다.
    - **정착하지 않은 커서는 아예 주지 않는다**: DEC 2026 프레임 열림, save/restore repaint 진행 중, **`parkPending`**(legacy Codex 는 `?2026l` 을 cursor가 footer에 있는 채로 닫고 진짜 park를 ~15ms 뒤 다음 청크에 보낸다), alt 버퍼(행 좌표계가 다르다), sync-output. Codex 0.145의 strict `?25h` → position → `?2026l`과 Codex 0.150+의 position → `?25h` → `?2026l` tail은 reset buffer cursor 자체가 final park이므로 `parkPending`을 세우지 않고 이 정착 경로를 즉시 연다([ADR-0076](../adr/0076-codex-in-frame-cursor-park.md), [ADR-0221](../adr/0221-codex-position-first-in-frame-cursor-park.md)).
    - **`pending-finalize` 단계에서는 채택하지 않는다.** 확정된 음절이 커서보다 앞인데 `compositionBaseText` 에는 아직 없어서, 채택하면 origin 은 음절 뒤·base 는 음절 앞이 되고 다음 carry-over 가 그 폭을 한 번 더 더한다.
    - **`pending-finalize`의 논리 수명과 가시 프리뷰 수명은 다르다.** `compositionend` 직후의 `setTimeout(0)` 전에는 같은 tick의 다음 `compositionstart`를 carry-over로 받아야 하므로 컨트롤러 phase·체인 원점·textarea residue는 그대로 둔다. 그러나 그 창에 `isComposing`/`keyCode 229`/`Process`가 아닌 새 키(영문·Backspace 포함)나 non-composition `beforeinput`/`input`이 들어오면 조합 체인이 끝났다는 권위 신호다. 이때 프리뷰가 계속 `active`이면 xterm은 새 키를 처리하는데 네이티브 커서는 억제된 채 완료 음절의 overlay caret만 남아, WSL처럼 PTY echo가 별도 왕복하는 셸에서 캐럿이 입력을 따라가지 않는 것처럼 보인다. 새 입력 시에는 **가시 상태만 즉시** `active=false`·빈 text/caret로 넘겨 xterm 네이티브 커서를 복구하고, deferred reset은 예정대로 residue와 내부 체인을 정리한다. IME 소유 키는 가시 상태를 유지해 같은 tick carry-over를 끊지 않는다. MCP로 PTY에 직접 보낸 한글·영문과 Backspace burst는 최종 버퍼와 렌더된 텍스트가 일치했으므로, 이 수정은 WSL 출력·로컬 echo·커서 좌표 예측을 추가하지 않고 브라우저 IME handoff에만 한정한다.
    - **DEC 2026은 가시 프리뷰 수명을 연장하지 않는다.** `pending-finalize`의 논리 상태가 남아 있어도 `active=false`가 되면 열린 sync frame이나 `parkPending`의 caret 동결보다 먼저 preview를 지우고 helper 앵커를 원복한다. 다음 carry-over를 받을 내부 체인은 예정된 deferred reset까지 유지한다.
    - **채택하면 그것이 새 체인 원점이고, 이후 분류기가 라이브로 되돌리지 않는다**(`chainAnchorMeasured`). 앱 소유 상자에서는 커서와 산술이 정당하게 갈리므로, 관측된 원점을 "고쳐" 주는 것은 관측을 버리는 것이다. 리사이즈는 예외로 강제 재기준화 — reflow 는 관측한 행 자체를 옮긴다.
    - **텍스트 검색은 기각했다.** 확정분을 버퍼에서 찾아 위치를 재는 안을 먼저 만들었다가 버렸다: 같은 문자열이 두 번 나오면 어느 쪽인지 모르고, 앱이 확정분을 행 경계로 쪼개 놓으면(`도`/`시`) 연속 문자열로 존재하지도 않는다. 커서는 이 두 문제를 다 안 만든다.
  - **앵커는 스크롤을 따라간다 — 재기준화가 닿지 않는 구간이 있다 (issue #570)**: 위 분기는 전부 **조합 이벤트**에서만 돈다. 키를 누르지 않는 동안에는 앵커를 다시 잡는 주체가 없는데, 프리뷰의 화면행은 `anchorBufferAbsY - baseY` 다. 입력 상자를 바닥에 두는 TUI(Claude Code·Codex)가 출력하면 `baseY` 만 커지므로 **가만히 있는 앵커가 출력한 줄 수만큼 위로 밀린다.** 실측: Claude 스트리밍 중 앵커 1683 고정, 확정 시점 입력줄 1692 — 프리뷰가 9행 위. `onScroll` 에서 `baseY` 증가분을 앵커(`compositionAnchor`·`chainAnchor`)에 더해 **화면행에 고정**한다. 스크롤백 상한에 닿으면 delta 가 0 인데, 그때는 위에서 행이 버려지고 바닥 앵커 입력줄의 절대행도 그대로이므로 앵커도 움직이면 안 된다 — 같은 규칙이 두 경우를 모두 맞춘다. 뷰포트 스크롤(사용자가 위로 스크롤)은 별개 축이고 `viewportScrolledUp` 가 프리뷰를 이미 숨긴다.
  - **스트림 재구축은 스크롤이 아니다 — 창 전체를 하나의 net 으로 청구한다 (issue #602)**: 최초 attach와 구 v2 fallback 재부착은 `terminal.reset()` + snapshot replay 다. production v3의 transport/credit failure는 이 경로로 복구하지 않는다(§8.8). `reset()` 은 `baseY` 를 이미 0 으로 만든 채 **동기적으로** `onScroll` 을 발행하고(실물 계약은 `ui/src/test/screen/xterm-semantics.screen.test.ts` 가 고정), replay 는 await 여러 번에 걸쳐 `baseY` 를 다시 키운다. 그 두 반쪽을 각각 청구하면 앵커가 먼저 scrollback 높이만큼(실측 시나리오 1000행) 음수로 튀고 replay 가 그것을 나중에 갚는다 — 한글 음절은 그 사이에 확정되므로 **그 조합이 끝날 때까지 프리뷰가 화면 밖 위쪽에 앵커된다.** 그래서 attach write chain 전체를 `withCompositionScrollRebuild` 창으로 감싸 그 안의 `onScroll` 을 **baseline 을 동결한 채** 건너뛰고, 창이 닫힐 때 동결된 baseline 대비 현재 `baseY` 라는 net 한 번만 청구한다. 청구 규칙 자체는 live 스크롤과 같은 함수(`chargeCompositionBaseYMove`)가 소유하므로 net 은 입력줄이 차지한 화면행을 보존하는 값이고, 위 #570 규칙을 재부착 단위로 적용한 것과 같다. baseline 을 기준으로 재는 덕에 **창 안에서 새로 시작한 조합**도 맞는다 — 그 `compositionstart` 가 baseline 을 자기 좌표계로 재시드했기 때문이다. reset 만 억제하고 replay 를 그대로 청구하면 부호가 반대로 어긋나므로 두 반쪽을 함께 감싸는 것이 요점이다. 창 안에서는 `shadowCursorRef` 를 함께 옮기지 않는다 — 같은 창에서 `createShadowCursorState()` 로 비워졌고(§8.5, #596), 비워진 상태에서는 `computeUseShadowCursor` 가 false 라 컨트롤러가 라이브 버퍼 커서를 읽으므로 동결된 shadow 와 비교되는 경로가 없다. 재현은 컴포넌트 계층이 소유한다 — xterm mock 의 `reset` 이 실제 시맨틱(버퍼 비움 + 동기 `onScroll`)을 흉내 내고, `TerminalView.test.tsx` 의 `composition anchor across a stream rebuild (issue #602)` 가 창 **안**에서 관측한 청구 목록이 비어 있음과 창이 닫힌 뒤 net 한 번만 청구됨을 함께 고정한다. mock 이 버퍼를 비우게 되었으므로 **버퍼 상태를 심는 테스트는 attach reset 뒤에 심어야 한다** — #603 의 parser handler 게이트와 같은 순서 규칙이 버퍼 상태에도 적용된다.

- **여기서도 결함이 테스트로 못박혀 있었다**: `"adopts a shadow cursor that moved backwards"` 와 helper 앵커 테스트 2건이 그렇다. 후자는 "TUI 가 커서를 footer 에 주차했고 shadow 가 진값" 이라는 상태를 **단정만** 하고 그 상태를 만드는 DEC 2026 프레임을 구동하지 않아서, `computeUseShadowCursor` 가 false 인 합성 상태였다. 실측이 보여준 실제 흐름(프레임 열기 → 커서 주차 → 프레임 닫기)을 구동하도록 고쳤다 — 단정이 아니라 재현이다.
- **해소됨(issue #598)**: "`active` 가 true 인데도 네이티브 커서가 계속 보인다" 는 관측은 WebGL 이 커서 색을 무시한 것이 아니라 **숨김 수단 자체의 결함**이었다. §8.21 참조 — 배경색 위장과 옵션 경합을 버리고 렌더러 게이트로 옮겼다.

### 8.16 조합 중 포커스 아웃은 확정이다 (issue #555)

조합 중에 페인 포커스를 잃으면 조합 중이던 글자가 **영구 유실**됐다. PTY 로 보낸 적이 없으므로 되살릴 데이터가 없고, 다시 포커스해도 방향키를 눌러도 나타나지 않는다. 한국어(그리고 CJK 일반)에서 포커스 이동은 취소가 아니라 **확정**이며 Windows IME 자체도 그렇게 동작한다.

실제 `Terminal`과 controller를 jsdom에 함께 띄워 측정한 현재 계약:

| 순서 | xterm blur 처리 | 최종 결과 |
| --- | --- | --- |
| blur만 (`compositionend` 없음) | 완료 generation이 없어 **onData 없음** | TerminalView가 보이던 조합을 확정 |
| `compositionend` → blur → timer | pending FIFO를 clear 전에 동기 flush | `onData ["가"]`, fallback 없음 |
| stale start → `compositionend` → `input("a")` → blur | 전체 교체값과 관측을 함께 동기 flush | `onData ["가a"]`, suffix 역전·유실 없음 |
| `compositionend` → timer → blur | 이미 pending이 없음 | 기존 `onData ["가"]`만 유지 |
| 조합 없는 잔여물 | — | blur에서 **무조건** 비움 |

- **xterm은 끝난 세대와 진행 중 조합을 나눈다.** CoreBrowserTerminal의 blur listener는 먼저 완료된 generation FIFO를 flush한 뒤 textarea를 비운다. 아직 `compositionend`가 없는 조합은 generation이 없으므로 xterm이 보내지 않고, 뒤따르는 TerminalView listener가 프리뷰를 확정한다. blur 뒤 늦은 `compositionend`는 취소 세대로 소비하되 그 세대가 새 관측을 받지 않게 하므로 refocus 뒤 일반 입력은 즉시 전달된다.
- **controller는 진행 중 조합만 보낸다.** `phase === "composing"`일 때만 `state.text || latestCompositionDisplayText`를 보낸다. WebView2 + Windows IME가 blur 전에 `compositionend`를 보내 `pending-finalize`가 되면, xterm의 앞선 blur listener 또는 finalizer가 완료 세대의 전송을 맡는다. controller는 완료 문자열을 별도로 저장하거나 xterm의 private pending 플래그를 읽지 않고 reset만 한다.
- **carry-over도 소유권을 나눈다.** 같은 tick에 끝난 세대들은 xterm이 FIFO로 먼저 보내고, 아직 진행 중인 최신 조합만 controller가 이어 보낸다. `가` 확정 뒤 `나` 조합 중 blur라면 결합 전송은 `가나`이고 각각 한 번만 보낸다.
- **controller의 텍스트 출처는 textarea가 아니다.** xterm이 자기 blur handler에서 값을 비우므로 controller는 진행 중 프리뷰와 동기 표시 문자열만 사용한다. 완료 세대의 textarea snapshot·event data·input/keypress 관측은 xterm generation record가 소유한다.
- **리셋은 유지한다.** 진행 중 blur는 xterm의 `_isComposing`을 true로 남기므로 프리뷰가 다음 포커스 사이클까지 살아 있는 것을 막아야 한다.
- **결정적 테스트는 양쪽 소유자를 함께 구동한다.** 진행 중 blur, end 뒤 blur·refocus, 연속 generation, 확정 뒤 보류된 일반 입력을 실제 `Terminal.onData`와 controller `onCommit` 결합 결과로 고정한다.
- **Esc 키만으로 취소를 단정하지 않는다.** 실측(Windows 한글 IME)에서는 조합 중 Esc가 조합을 **확정하고** `compositionend.data`에 그 음절을 실어 보냈다. 실제 종료 이벤트와 textarea 후보는 xterm이 §8.14의 계약으로 조정한다. controller는 키 이름이나 이전 프리뷰로 완료 문자열을 다시 만들지 않는다.
  - 관측 시 주의: PowerShell(PSReadLine)은 Esc 를 **줄 전체 삭제**로 해석하므로 확정이 일어났는지 화면으로 알 수 없다. WSL(readline)에서는 지우지 않으므로 그쪽이 정보가 있는 관측이다.
- **확정되는 것은 "IME 가 들고 있던 것" 이 아니라 "화면에서 본 것" 이다.** `syncPreview` 의 previewText 분기가 `latestCompositionDisplayText` 를 승격하므로 `state.text` 는 textarea 변경 범위보다 긴 IME 표시 문자열일 수 있다. 한국어에서는 둘이 같고, 일본어 변환 중 blur 도 Windows IME 동작(확정)과 맞으므로 이 선택이 맞다. 반대 방향 보강도 필요하다 — `state.text` 는 deferred sync 대기값이라 마지막 `compositionupdate` 의 sync 전에 end/blur 가 오면 비어 있다. `latestCompositionDisplayText` 는 동기로 들어오고 위 의미론상 같은 소스라 `state.text || latestCompositionDisplayText` 로 받는다.
- **빈 확정 데이터 뒤 blur도 controller가 재주입하지 않는다.** 과거 보조 분기는 `compositionend.data === ""`를 읽지 않으면 낡은 `lastFinalizedText`를 보내 취소한 음절을 되살렸다. 현재 controller에는 그 캡처와 보조 전송이 없으며, `compositionend` 뒤에는 데이터 유무와 관계없이 `pending-finalize`로 이동해 blur에서 재전송하지 않는다. 확정 이벤트와 textarea 후보의 조정은 §8.14의 xterm 계약을 따른다.
- **연속 세대의 blur 경계도 FIFO다.** 한 태스크에 `compositionend`가 여러 번 와도 xterm은 generation별 스냅샷을 소유한다. blur가 타이머들보다 먼저 오면 xterm blur handler가 모든 완료 세대를 동기적으로 FIFO flush하고 pending을 내린다. 이어 실행되는 TerminalView fallback은 확정 세대를 다시 보내지 않으며, controller에 별도 다중 슬롯을 만들지 않는다.
- **finalizer와 controller reset 사이의 blur도 재전송하지 않는다.** xterm 타이머가 먼저 전송하고 controller의 deferred reset 전에 blur가 끼어들어도, `pending-finalize`에서는 controller가 보내지 않는다. 회귀 테스트는 타이머 전·후 두 순서에서 결합 전송이 정확히 한 번인지 고정한다.
- **구형 보조 분기 제거 근거**: [ADR-0230](../adr/0230-xterm-compositionend-data-recovers-replaced-textarea.md)의 blur FIFO flush가 들어가기 전 `f141124c`에서 보조 분기를 끄면 확정 한 음절·확정 뒤 다음 조합·연속 확정의 세 사례가 유실로 RED였다. 적용 직후 `872829f6`와 Tauri 갱신 PR #1208의 `c38e657d`에서는 같은 분기를 꺼도 GREEN이었다. 이 차이는 Tauri 2.12의 IME 변경이 아니라 기존 laymux xterm 패치의 결과다. 그 패치의 설치 관문과 실제 번들 회귀 테스트가 완료 세대 전송 계약을 보호하므로, 구형 경로 전용 `lastFinalizedText`·`getXtermPendingSend`·private pending adapter를 유지하지 않는다.
- **검증 범위**: 위 비교는 실제 xterm 번들에 합성 DOM 이벤트를 보내 controller와 결합한 결과다. OS IME 실기 이벤트 순서·후보창 위치나 Windows focus relay 제거 가능성을 입증하지 않는다.

### 8.17 조합 프리뷰는 alt 버퍼에서도 그린다 (issue #553)

전체화면 TUI(vim)에서 조합 중 자모가 **아예 보이지 않았다.** 스크롤과 무관하게, 라이브 하단에서 타이핑하는 동안이다.

- **§8.15 와 같은 구조**: `.xterm .composition-view` 가 무조건 꺼져 있어 조합 텍스트의 렌더러는 laymux 오버레이 하나뿐인데, `resolveVisualCaretOwner` 가 `isAltBufferActive` 를 `compositionActive` **앞**에서 잡아 `hideOverlay()` 로 보냈다. PR #552 가 caret 정책 게이트를 열었지만 alt 버퍼는 그 위에 남아 있었다.
- **판정**: `isAltBufferActive` 를 `compositionActive` **아래**로 내린다. alt 버퍼는 caret 정책과 같은 종류의 질문이다 — 전체화면 TUI 는 자기 커서를 직접 관리하므로 shadow cursor 캐럿이 의미 없다. 그것은 사용자가 입력 중인 **텍스트**에 대해 아무 말도 하지 않는다.
- **앵커는 오히려 더 단순하다**: alt 버퍼는 스크롤백이 없어 `baseY` 가 항상 0 이므로 절대 행 변환이 항등이다. vim 은 OSC 133 프롬프트도 sync frame 도 내지 않으므로 `computeUseShadowCursor` 가 거짓이 되어 앵커가 **라이브 버퍼 커서**에서 오고, 그것이 vim 이 커서를 둔 자리다.
- **스크롤 분기는 의도적으로 조합보다 위에 남긴다.** 실측으로 확인했다 — 조합 중 스크롤백을 올리면 프리뷰가 사라지지만 최하단으로 돌아오면 그대로 복귀하고 텍스트도 유실되지 않는다. 그리고 **숨기는 것이 옳다**: 프리뷰는 버퍼 행에 앵커돼 있어 히스토리를 보는 뷰포트 좌표로 그리면 엉뚱한 행에 찍히고, 사용자는 입력 줄을 보고 있지도 않다. 테스트로 못 박아 뒤집히지 않게 했다.
- **일괄 탈출구는 넣지 않았다.** "프리뷰가 안 그려지는 프레임이면 네이티브 조합 표시를 되살린다" 는 형태는 스크롤 중에도 발동하고, 네이티브 표시는 xterm textarea 위치에 뜨므로 스크롤백 중 위치 보장이 없다 — 지금 무해한 분기에 위치 오류를 만든다.
- **결함이 테스트로 못박혀 있던 다섯 번째 사례**: `"prioritizes alt buffer before all other visual owners"` 가 alt 버퍼가 조합보다 우선한다고 단정했다. 교체하고, caret 쪽(조합 없으면 여전히 `"alt-buffer"`)은 따로 고정했다.
- **alt 버퍼에서는 버퍼 커서가 언제나 권위다.** `baseY === 0` 은 행 변환이 항등이라는 뜻일 뿐 **어느 커서를 읽느냐**를 정하지 않는다. `computeUseShadowCursor` 는 `hasSyncFramePosition` 이면 참이 되는데, `getShadowSyncEligibility` 는 alt 버퍼에서 `"alt-buffer"` 를 돌려주며 **sync 를 통째로 스킵한다** — 포기한 값을 앵커로 쓰는 건 앞뒤가 안 맞는다. 그래서 `getAnchor` 에 `!shadow.isAltBufferActive` 를 더했다. vim 이 이 문제를 안 겪은 것은 OSC 133 도 DEC 2026 도 내지 않기 때문이고, 그건 **vim 의 성질이지 alt 버퍼의 성질이 아니다** — 처음에 "TUI 종류와 무관" 이라고 적은 것이 틀렸다.
  - 역검증: 조건을 빼면 alt 버퍼 안에서 DEC 2026 프레임을 낸 TUI 의 프리뷰가 얼어붙은 shadow 위치(`translate(100px, 100px)`)에 그려진다. 정답은 라이브 버퍼 커서(`translate(50px, 60px)`)다. 테스트 순서가 중요하다 — alt 버퍼 진입이 `hasSyncFramePosition` 을 초기화하므로 프레임은 진입 **뒤**에 와야 하고, 실제 TUI 순서도 그쪽이다.
- **버퍼 전환 경계는 안전하게 실패한다**(미검증 아님): normal 버퍼에서 잡은 앵커는 절대 행이고 alt 버퍼는 `baseY` 를 0 으로 만들므로 뷰포트 행이 `rows` 를 넘는다 → 뷰포트 가드가 **숨긴다**. 이탈은 부호가 반대(alt 의 작은 절대 행 − normal 의 큰 `baseY` → 음수)로 같은 가드에 걸린다. 양방향 모두 엉뚱한 행에 그리는 것이 아니라 숨기고, 다음 carry-over 가 새 버퍼 커서로 재기준화하므로 오차는 한 음절의 비가시성이다. 테스트로 고정했다.
- **불변식 — 네이티브 커서를 끄는 조건과 오버레이를 켜는 조건이 갈리면 캐럿이 사라진다.** `applyNativeCursorVisibility` 의 `hideNativeCursor` 는 `compositionPreview.active` 만으로 켜지고 alt 버퍼 항이 없다. 그래서 이 수정 전에는 alt 버퍼 조합 중 vim 커서가 (당시 수단인) 배경색으로 죽고 오버레이는 `"alt-buffer"` 에 막혀 **캐럿이 아무것도 없었다.** §8.15(#551), §8.16 에 이어 세 번째 같은 모양이다 — 한쪽 조건을 좁힐 때 반드시 다른 쪽을 함께 본다.
- **네 분기 판정 (이 이슈 종료 시점)**:

  | 분기                 | 사용자 상황                             | 판정                                                              |
  | -------------------- | --------------------------------------- | ----------------------------------------------------------------- |
  | `isAltBufferActive`  | 라이브 하단에서 입력 중, 영구히 안 보임 | **고쳤다** (조합이 우선)                                          |
  | `viewportScrolledUp` | 스크롤백 보는 중, 복귀 시 그대로 돌아옴 | 숨김 유지 — 버퍼 행 앵커라 뷰포트 좌표로 그리면 틀린 행           |
  | `syncOutputActive`   | DEC 2026 프레임 단위, 입력 중 누적 가능 | **고쳤다** (조합이 우선, non-composition caret만 동결)            |
  | `!focused`           | 다른 곳을 보는 중                       | 숨김 유지 — **#556 이 blur 를 확정으로 처리하므로 유실이 아니다** |

  구조 진단(CSS 무조건 hide × 렌더러 하나)은 참이지만 결론은 "일괄 차단" 이 아니라 **분기마다 의미를 나눠 판정**하는 것이다. 실제 가시성 조건인 scrollback·focus는 숨김을 유지하고, caret 소유권 조건인 alt buffer·sync output은 활성 조합보다 아래에 둔다. sync frame은 WSL PTY 경계에서 여러 IME event에 걸칠 수 있으므로 단순한 한-frame 깜빡임으로 취급하지 않는다(§8.5).

- **미검증**: 다른 전체화면 TUI(less, htop, tmux)에서 실기 확인은 하지 않았다. 판정이 `isAltBufferActive` 하나에 걸려 있고 앵커도 버퍼 커서로 고정됐으므로 TUI 종류와 무관해졌지만, 실측은 vim 뿐이다.

---

### 8.18 프록시 모드에서는 조합 결과를 보내고 키를 보내지 않는다 (issue #558)

composer 모드로 vim 을 쓰면 `가나다라` 를 친 뒤 **Enter 도 Backspace 도 듣지 않았다.** 초안에 글자는 남아 있는데 제출도 삭제도 안 되는 고아가 된다. 같은 자리에서 `abcd` 는 Enter 없이 `a` 를 누르는 순간 vim 에 들어간다.

- **원인은 두 규칙의 교차**다. alt 화면에서 `passthroughComposerKey` 는 **모든 키**를 PTY 로 넘긴다(`if (!altScreen && !emptyPassthrough) return false;`) — 그래서 ASCII 가 타이핑하는 대로 앱에 들어간다. 반면 `TerminalInputComposer` 의 keydown 은 `isComposing || keyCode === 229` 인 동안 passthrough 를 **의도적으로 건너뛴다** — 조합은 textarea 소유라 키 단위로 중계할 수 없기 때문이다. 결과적으로 조합만 초안에 쌓이고, 그 다음부터 Enter·Backspace 는 초안이 아니라 앱으로 가서 초안에 손이 닿지 않는다.
- **판정: 키가 아니라 결과를 보낸다.** `compositionend` 에서 확정 텍스트를 PTY 로 바로 쓰고 초안에서 그만큼 덜어낸다(`resolveComposerCompositionCommit`). 한글이 ASCII 와 같은 경로·같은 타이밍이 되므로, 조합을 키로 쪼개려는 시도(자모 단위 중계, 조합 중 초안 우회) 없이 대칭이 회복된다.
- **판정 근거는 사용자가 이미 본 대비**다 — 같은 pane 에서 ASCII 는 즉시 들어가고 한글만 고아가 됐다. 즉 프록시 자체는 옳고 조합만 그 규칙 밖에 있었다.
- **빈 `data` 는 취소이므로 아무것도 쓰지 않는다.** composer는 IME가 준 `event.data`를 그대로 host로 넘기며, 빈 값이면 이전 초안으로 확정 텍스트를 만들지 않는다.
- **조합 전에 초안이 비어 있었을 때만 보낸다** (#560 에서 좁힘). 조합 구간은 캐럿 = 초안 끝이므로 확정 텍스트를 덜어내면 그 이전 초안이 나온다. 그것이 비어 있지 않으면 사용자가 작성 중이라는 뜻이고, 그때 키보드는 초안 것이므로(§8.19) 음절을 가로채면 한 문장이 두 목적지로 찢어진다. 그래서 그 경우는 초안에 남긴다 — 예전처럼 초안을 비우면 사용자 텍스트를 조용히 버리는 것이 된다.
- **초안이 확정 텍스트의 앞부분이면 그것은 이벤트 순서 지연이다.** 일부 IME 는 마지막 `input` 을 `compositionend` **뒤**에 보내므로 초안이 한 키 뒤처진 상태로 보인다(초안 `가나`, `data` `가나다`). 사용자 텍스트가 아니므로 "이전 초안 비어 있음" 으로 취급한다 — 아니면 그 음절이 초안에 갇힌다.
- **normal 버퍼는 건드리지 않는다.** 거기서 초안은 진짜 작성 표면이고 Enter 가 제출이므로(§8.8), 확정을 가로채면 "한 줄 다 쓰고 보내기" 가 깨진다. 판정을 `altScreen` 하나로 분기시켜 두 모드가 서로를 침범하지 않게 했다.
- **불변식 — 프록시 모드에서 초안은 목적지가 아니다.** 키가 PTY 로 흐르는 동안 초안에 쌓이는 텍스트는 그것을 꺼낼 키가 없으므로 도달 불가 상태가 된다. 초안에 무엇이든 넣는 경로를 alt 화면에서 열 때는 **꺼내는 경로가 같이 있는지** 반드시 확인한다.
- **역검증(3종)**: (1) composer 가 `onCompositionCommit` 을 안 부르면 → 확정이 PTY 로 가지 않고 초안에 남는다(고아 재현). (2) `altScreen` 가드를 빼면 → normal 버퍼 초안에서 글자가 새어나가 Enter 제출이 깨진다. (3) 초안을 덜어내지 않으면 → PTY 와 초안에 같은 글자가 이중으로 남는다. 셋 다 해당 테스트가 실패함을 확인했다.
- **남은 한계였던 부분은 §8.19(#560)에서 닫았다**: 붙여넣기·Tab recall·Shift+Enter 로 채운 초안도 고아가 되지 않는다.
- **미검증**: 실기 확인은 vim + Windows IME 한 조합만이다. macOS/Linux IME 의 `compositionend.data` 도 같은 계약이라고 보지만 측정하지 않았다.

---

### 8.19 빈 초안은 키보드를 빌려주고, 비어 있지 않은 초안은 쥔다 (issue #560)

#558 은 조합이 초안에 고아를 만드는 경로를 닫았지만, 같은 고아를 만드는 경로가 셋 더 남아 있었다 — **붙여넣기**, **Shift+Enter 줄바꿈**, **Tab recall 팝업**. 셋 다 keydown passthrough 를 거치지 않으므로 alt 화면에서도 초안에 텍스트를 넣고, 그 뒤 Enter·Backspace 는 앱 것이라 제출도 삭제도 안 된다.

- **판정: 규칙을 하나로 모은다.** `isComposerKeyProxyActive({ altScreen, draftEmpty })` — **빈 초안은 키보드를 빌려주고, 비어 있지 않은 초안은 쥔다.** 새 규칙이 아니라 §8.8 이 이미 쓰던 규칙(`ctx.empty` 일 때만 nav 키·제어 chord 를 넘김)을 alt 화면까지 일관되게 적용한 것이다. 전체화면 앱은 화면을 독점하므로 "빌려주는 키 집합" 이 전체 키로 넓어질 뿐이다.
- **비어 있지 않은 쪽이 규칙을 안전하게 만든다.** 초안에 있는 텍스트는 **화면에 보이고**, 그것을 제출하는 키(Enter)와 지우는 키(Backspace)가 초안에 남으므로 언제나 탈출구가 있다. #560 은 이 절반이 없어서 생긴 이슈다.
- **유입 경로마다 같은 판정을 묻는다.** passthrough 를 안 거치는 세 제스처가 각각 `isKeyProxyActive` 를 호출한다 — Shift+Enter 는 프록시 중이면 Enter 로 넘어가고, Tab 은 팝업을 열지 않고 `\t` 로 나가고, 붙여넣기는 Direct 모드 네이티브 붙여넣기와 **같은 쓰기 경로**로 앱에 들어간다. 판정 소유자가 하나라 keydown 게이트와 세 제스처가 갈라지지 않는다.
- **잔여 초안은 실제로 존재한다** — shell 에서 초안을 쓰고 Direct 로 토글, 그 상태로 앱을 띄우고 Composer 로 돌아오면 alt 화면에 초안이 남는다. 유입을 막는 것만으로는 이 경로가 닫히지 않으므로, 비어 있지 않은 초안에 키를 돌려주는 절반이 반드시 필요하다. 테스트로 고정했다(Backspace 는 PTY 로 안 가고, Enter 는 초안을 제출한다).
- **전체화면 앱에서 초안을 새로 만들 수는 없다** — 빈 초안에서는 인쇄 문자도 앱으로 가기 때문이다. 이는 손실이 아니라 프록시의 정의다. 실제로 #558 이전에도 alt 화면에서 타이핑은 앱으로 갔으므로 동작 변화가 없고, 오히려 "긴 프롬프트를 붙여넣어 Claude Code TUI 에 넣기" 는 초안에 갇히지 않고 앱에 들어가게 됐다.
- **대가: 초안이 비어 있지 않으면 Ctrl+C 도 앱에 가지 않는다.** 전체화면 앱이 멈춘 상태에서 초안에 글자가 남아 있으면 먼저 초안을 지워야 인터럽트가 된다. 예외를 두지 않은 이유는 **shell 쪽 규칙이 이미 그렇기 때문**이다 — `emptyPassthrough` 는 제어 chord 도 `ctx.empty` 에 묶어 두었으므로, alt 화면에만 chord 예외를 만들면 규칙이 다시 둘로 갈린다. 초안은 이제 사용자 것이므로 지우는 것은 한 번의 Backspace 범위 안에 있다.
- **붙여넣기 chord 자체는 절대 프록시하지 않는다.** 실기에서 Ctrl+V 가 다른 키처럼 넘어가 앱에 `^V`() 가 찍히고, `preventDefault` 때문에 클립보드 텍스트를 실어오는 `paste` 이벤트가 아예 생성되지 않았다. keydown 단계가 이기므로 onPaste 는 호출될 기회가 없다. `matchesKeybinding(event, "terminal.paste")` 는 프록시에서 제외해 기본 동작을 살리고, 뒤따르는 `paste` 이벤트가 라우팅을 맡는다(재바인딩 인식). Ctrl+C 는 그대로 앱에 간다 — alt 화면에서 그것은 SIGINT 다.
- **붙여넣기의 "비었나" 는 textarea 의 live value 로 판단한다.** controlled `text` prop 은 편집보다 한 렌더 뒤처지므로, 그것으로 판정하면 composer 는 프록시로 보고 이벤트를 소비하는데 host 는 비어 있지 않다고 보아 아무 데도 쓰지 않는다 — 붙여넣기가 사라진다. 그래서 host 쪽 `pasteComposerProxy` 는 비어 있음을 **다시 계산하지 않고** 소유권·alt 화면만 확인한다. 판정 하나, 소유자 하나.
- **불변식(§8.18 에서 이어짐) — 초안에 넣는 경로를 열 때는 꺼내는 경로를 같이 본다.** 이제 그 확인이 판정 함수 하나로 표현된다: 넣기 전에 `isComposerKeyProxyActive` 를 물어라. 참이면 목적지는 초안이 아니라 PTY 다.
- **역검증(4종)**: (1) 판정에서 `draftEmpty` 를 빼면 → 잔여 초안이 다시 고아가 되고 #558 의 "조합만 확정" 동작도 무너진다. (2) Shift+Enter 의 프록시 검사를 빼면 → alt 화면에서 줄바꿈이 초안에 들어간다. (3) Tab 의 프록시 검사를 빼면 → 앱이 `\t` 를 못 받고 팝업이 열린다. (4) 붙여넣기 검사를 빼면 → 붙여넣기가 초안에 남는다. 넷 다 해당 테스트가 실패함을 확인했다.
- **미검증**: 붙여넣기는 bracketed paste(`ESC[200~`) 로 감싸지 않는다 — Direct 모드 네이티브 붙여넣기와 동일한 동작이므로 의도적으로 맞췄지만, 그래서 vim insert 모드에 여러 줄을 붙여넣으면 autoindent 가 개입한다. 두 모드 공통 문제이므로 이 이슈에서 손대지 않았다.

### 8.20 WebGL atlas 는 pane 사이에서 공유된다 — 지운 쪽이 전원에게 알린다 (issue #571, #573)

`@xterm/addon-webgl` 의 texture atlas 는 render config(폰트·셀 크기·색·DPR)가 같은 **Terminal 인스턴스끼리 공유**된다(`CharAtlasCache.acquireTextureAtlas`). §8.4 가 부르는 `clearTextureAtlas()` 는 그 공유 atlas 를 지우면서 **호출한 터미널의 모델만** 다시 맞춘다. 나머지 터미널의 vertex 에는 지워진 페이지의 옛 좌표가 남고, 그 자리에 다른 문자가 다시 rasterize 되면 옛 좌표는 경계에 걸친 **glyph 조각**을 그린다.

- **판정 소유자는 `webgl-atlas-rebuild.ts` 하나다.** "atlas 가 지워졌다 → 누가 다시 그려야 하는가" 를 이 모듈만 답한다. `TerminalView` 는 마운트에서 재구성 콜백을 등록(instance id 키)하고, `rebuildTerminalRenderer()` 에서 보고만 한다.
- **리페인트로는 못 고친다.** `WebglRenderer._updateModel()` 은 code·색이 모델 캐시와 같은 셀을 건너뛴다. `refresh(0, rows-1)` 은 행을 훑되 vertex 를 다시 쓰지 않으므로 stale 좌표가 살아남는다. 그래서 재구성은 **`clearTextureAtlas()` + 전체 refresh** 다 — 모델을 비워야 모든 셀이 `updateCell()` 을 다시 통과한다. 이미 비어 있는 atlas 에 대한 `clearTexture()` 는 early-return 이라 전원 호출이 안전하다.
- **왜 조용한 pane 만 깨지나.** 워크스페이스 복귀에서는 pane 들이 한 task 안에서 함께 지우므로 서로를 해치지 않는다. 문제는 출력이 많은 pane 의 fit 이 write drain 을 기다리다 **뒤늦게 혼자 지울 때**다(계측: 일괄 clear 3건 뒤 525ms 만에 1건 추가). 그 시점에 이미 리페인트를 끝낸 pane 이 stale 이 되고, 바쁜 pane 은 스스로 계속 다시 그려 낫는다. `watch` 처럼 부분만 갱신하는 pane 이 가장 오래 깨진 채 남는다.
- **coalesce 는 microtask 하나.** 같은 task 의 clear 여러 건을 한 pass 로 덮고 다음 paint 전에 끝낸다. pane 마다 `ResizeObserver` 가 따로 있으므로 워크스페이스 복귀는 여전히 **pane 당 pass 하나**다. rAF 로 넓히면 pass 는 줄지만 clear 와 재구성 사이에 깨진 프레임이 한 번 보인다 — 막으려던 그 화면이다.
- **pass 는 많아도 재구성은 프레임당 터미널 하나** (#573). 이번 프레임에 이미 응답한 터미널은 다음 pass 가 건너뛰므로 N pane 복귀는 O(N²) 가 아니라 **O(N)** 이다. 근거는 모델 상태다 — 재구성 직후 모델은 비어 있고, 그것을 다시 채우는 것은 `renderRows` 뿐이며 xterm 은 그것을 항상 rAF 에서 돌린다. 프레임 집합은 **다음 animation frame 에 비우고**, 그 전에 그린 터미널은 `noteTerminalRendered()`(xterm `onRender` → `TerminalView`) 로 즉시 빠진다. rAF 없는 호스트에서는 skip 하지 않는다. 집합 등록은 `rebuild()` **앞**이다 — 동기 paint 가 보고한 delete 를 뒤늦은 add 가 덮으면 안 되므로, 던진 콜백만 `catch` 에서 되돌린다.
- **"터미널당 1회" 는 조용한 pane 기준이다.** 복귀 중에도 계속 그리는 pane 은 `onRender` 마다 집합에서 빠지므로 다음 pass 의 대상이 된다. paint 로 모델이 다시 채워졌으니 필요한 재구성이고, 계측이 pane 수를 넘어도 회귀가 아니다.
- **숨은 pane 은 팬아웃에서 빠진다** (#573). §8.4 가 hidden 터미널을 건드리지 않는 것과 같은 규약이고, hide→show 복귀가 `recoveringFromHidden` 에서 무조건 재구성하므로 **복귀 시 정확히 한 번**이 유지된다. 여기서 `reflowDirtyRef` 를 세우면 복귀가 guarded-fit 분기로 넘어가 재구성이 두 번이 되므로 세우지 않는다. "숨었나" 는 `TerminalView` 판정이라 코디네이터가 아니라 등록된 콜백이 답한다.
- **단독 보고자는 건너뛰되, 자기 재구성이 실패했으면 보고자로 안 쳐준다.** wipe 는 공유 atlas 에 닿았는데 자기 모델만 안 비워진 상태라 남들과 똑같이 stale 이기 때문이다. 건너뛴 보고자는 프레임 집합에 **넣지 않는다** — 넣으면 프레임당 재구성 1회를 아끼지만, "두 번째 wipe 가 이미 빈 atlas 에 닿아도 무해하다" 는 추론을 한 pass 에서 프레임 전체로 넓히게 된다. 위 보수적 판단과 같은 이유로 뺐다. pass 중에 올라온 보고는 무시한다(재구성 콜백이 되보고하면 microtask 무한 재예약).
- **범위: 공유 여부를 우리가 계산하지 않는다.** xterm 은 "누가 이 atlas 를 쓰는가" 를 노출하지 않고, `configEquals` 를 재현하면 같은 질문의 소유자가 둘이 된다(§8.19 의 실패 패턴). 통보는 등록된 전 터미널에 보낸다.
- **역검증**: `notifyTextureAtlasCleared()` 를 제거하면 같은 재현 스크립트에서 조용한 pane 전체가 다시 조각난다(실기 확인). 단위 테스트도 실패한다. hidden 가드를 빼면 숨은 pane 이 팬아웃에서 `clearTextureAtlas()` 를 받고, 프레임 집합을 빼면 6 pane / 6 pass 호출 횟수가 6 에서 30 으로 돌아간다(둘 다 해당 테스트 실패 확인).
- **미검증**: 저사양 GPU·소프트웨어 렌더링 폴백, 폰트 config 가 서로 다른 pane 이 섞인 구성, 원격(브라우저) 렌더러. #573 의 비용 축소는 단위 테스트로만 고정했고 #571 실기 재현은 사람이 다시 확인해야 한다.

판정과 대안 비교는 [ADR-0064](../adr/0064-shared-webgl-atlas-clear-fanout.md).

---

### 8.21 네이티브 커서 숨김은 렌더러 게이트에서 한다 (issue #598)

overlay caret 이 켜져 있는데도 codex 입력박스에 **어두운 1셀 블록이 하나 더** 보였다. #596 캡처의 픽셀 측정: 열 20 은 의도된 `.terminal-overlay-caret`(`#FFFFFF`), 열 39 는 꽉 찬 `#0C0C0C` — 즉 "숨겼다" 고 가정한 네이티브 커서가 테마 배경색으로 그려진 블록이었다.

- **원인은 소유권이다.** 예전 `hideNativeCursor` 는 앱이 언제든 되돌릴 수 있는 두 채널에 숨김을 걸고 있었다.
  - **색**: `theme.cursor`/`cursorAccent` 를 테마 배경색으로 칠하는 것은 "커서 셀의 배경 = 테마 배경" 일 때만 성립한다. codex 는 입력박스 행을 `ESC[48;2;41;41;41m`(`#292929`)로 칠하므로 `#0C0C0C` 커서가 **대비로 드러난다**. 밝은 스킴은 반대 방향으로 튄다.
  - **모양**: `options.cursorStyle` 은 권위가 아니다. xterm 6.0.0 의 두 렌더러 모두 `coreService.decPrivateModes.cursorStyle ?? options.cursorStyle` 순서로 읽고 DECSCUSR(`CSI Ps SP q`)가 그 DEC 모드를 쓴다 — 계약 테스트로 고정했다(`ESC[2 q` → `decPrivateModes.cursorStyle === "block"` 이고 `options.cursorStyle` 은 `"bar"` 그대로, `ESC[0 q` → `undefined`). 해결된 모양이 `block` 이면 렌더러는 셀을 커서 색으로 칠하고 글리프를 `cursorAccent` 로 그리므로, 위 색 위장과 겹쳐 **배경색으로 꽉 찬 1셀**이 된다. 캡처의 열 39 가 그것이고, `terminal.refresh()` 로 덮어도 다음 프레임에 되돌아온다.
- **판정: `coreService.isCursorHidden` 게이트에서 끈다.** 두 렌더러가 커서를 그릴지 정하는 유일한 조건이 `isCursorInitialized && !isCursorHidden` 이다(WebGL 은 model 빌드에서, DOM 렌더러는 row factory 에서 같은 필드를 읽는다). SGR·DECSCUSR·테마는 여기에 닿지 못하므로 경합이 없어진다. 포커스 없는 커서도 같은 게이트 아래라 `cursorInactiveStyle` 을 따로 맞출 필요가 없다.
- **계약**: 셀 배경이 무엇이든, 앱이 DECSCUSR 를 몇 번 보내든, 포커스가 있든 없든 숨김 구간에서 네이티브 커서는 그려지지 않는다.
- **앱의 DECTCEM 은 여전히 권위다.** 같은 필드를 DECTCEM(`?25h/l`)이 쓰고, §8.5/[ADR-0011](../adr/0011-dectcem-cursor-park-fifth-layer.md) 은 프레임 밖 `?25h` 를 앱의 최우선 커서 신호로 쓴다. 그래서 `ui/src/lib/native-cursor-suppression.ts` 는 필드를 accessor 로 감싸 **앱의 쓰기를 기록**하고 우리가 숨기는 동안만 hidden 을 보고한다. 앱 값은 `appCursorHidden` 으로 보존되고 해제·`dispose()` 시 그대로 복원된다. 우리 쓰기는 파서를 거치지 않으므로 shadow cursor 의 DECTCEM CSI 추적에 보이지 않는다 — 보여서는 안 된다.
- **테마·모양·`cursorWidth` 는 숨김 여부와 무관하게 사용자 설정이다.** 숨김 구간에서 달라지는 유일한 옵션은 `cursorBlink = false` 다(안 보이는 커서의 깜빡임은 repaint 낭비).
- **base 조건의 소유자는 하나다.** `applyNativeCursorVisibility`만 `baseHideNativeCursor`(composer 모드 · 조합 중 · `stabilizeInteractiveCursor` + overlay caret activity)를 계산한다. 조합 상태는 ref에만 있어 React가 볼 수 없으므로 React는 `nativeCursorVisibilityRef`를 **호출만** 하고 조건을 다시 계산하지 않는다. DEC 2026은 별도 `syncOutputCursorGateActive` reason을 소유하고, 최종 `applyNativeCursorGate`가 둘을 OR한다. 어느 reason의 전이도 다른 reason을 덮지 않는다.
- **`isCursorHidden`은 옵션이 아니다.** base 전이만 사용자 cursor option을 동기화하고 `refresh(0, rows-1)`를 한 번 호출한다. sync set/reset은 option을 바꾸지 않으며 정상 reset에는 xterm의 기존 전체 flush만 사용한다. safety timeout에서만 monitor가 gate 해제 후 corrective refresh를 한 번 요청한다 — §8.4의 폭주 중 repaint 제한을 유지한다.
- **실패하면 스스로 꺼진다.** private 필드 형태가 달라지면 `supported: false` 로 아무것도 하지 않고 네이티브 커서가 사용자 설정대로 보인다(overlay 와 겹친 이중 캐럿). #598 을 만든 배경색 위장으로 되돌아가지 않는다. `XTERM_NATIVE_CURSOR_FIELDS` 와 실제 `Terminal` 계약 테스트가 xterm 상향 시 읽을 수 있는 실패를 만든다.
- **DOM renderer용 CSS는 base gate를 미러링할 때만 둔다.** `.terminal-native-cursor-hidden .xterm-cursor { opacity: 0 }`는 `onContextLoss` fallback의 방어선이고(§8.4) composer/IME selector도 같은 base reason의 입력을 미러링한다. synchronized-output은 raw gate reason은 있지만 CSS cursor rule은 두지 않는다. CSS는 WebGL의 마지막 paint에 닿지 않아 DOM만 즉시 숨기는 비대칭을 만들기 때문이다(issue #610).
- **synchronized-output은 lifecycle 우회용 raw reason이다.** 표준 write/refresh는 xterm `RenderService`가 보류하지만 DOM focus·blur·selection은 renderer를 직접 호출한다. `setSyncOutputActive`는 frame boundary 공표와 sync raw reason을 함께 소유하고, 정상 reset 전에 해제한다(아래 §8.22, [ADR-0079](../adr/0079-dec2026-cursor-gate-lifecycle-bypass.md)).
- **미검증**: 실기 확인은 하지 않았다(테스트만). codex pane 에서 열 39 블록이 실제로 사라지는지, 그리고 DECRQM 25 조회 응답이 숨김 구간에 "hidden" 으로 바뀌는 것(게이트가 필드 하나이므로 불가피)에 반응하는 앱이 있는지는 사람이 확인해야 한다.

판정과 대안 비교는 [ADR-0073](../adr/0073-native-cursor-renderer-level-suppression.md).

---

### 8.22 DEC 2026 cursor gate와 renderer lifecycle 우회 (issue #610)

`.terminal-sync-output-active .xterm-cursor { opacity: 0 }`는 DOM fallback에만 닿는다. 실제 xterm 6.0.0은 표준 행 갱신을 DEC 2026 frame 동안 보류하지만, 그 사실만으로 cursor가 안전하지는 않다.

- **표준 경로는 보류된다.** `RenderService.refreshRows`와 `_renderRows`는 mode가 켜져 있으면 범위만 `SynchronizedOutputHandler`에 누적한다. write, 공개 `terminal.refresh()`, WebGL cursor redraw는 정상 reset 또는 1초 safety timeout의 전체 flush까지 기다린다.
- **DOM lifecycle은 이 gate를 우회한다.** `handleFocus`, `handleBlur`, `handleSelectionChanged`는 DOM renderer의 `renderRows()`를 직접 호출한다. 실번들에서 frame 내부 buffer를 `OLD`→`NEW`와 다른 CUP 위치로 바꾼 뒤 blur/focus하면 mode가 여전히 true이고 `onRender`가 0회인데도 DOM row와 cursor가 새 위치로 이동했다. 따라서 `onRender === 0`은 화면 전체 동결의 증거가 아니다.
- **sync raw reason이 xterm native cursor만 보호한다.** `?2026h` parser handler가 `syncOutputCursorGateActive=true`를 먼저 적용하므로 직접 DOM paint는 새 내용을 그릴 수 있어도 `isCursorHidden`을 읽어 미확정 native cursor는 만들지 못한다. Laymux가 소유한 활성 composition preview·composition caret·helper 앵커의 의미 상태를 동결하는 gate는 아니며, 이들은 §8.5의 컨트롤러 앵커 계약을 따른다. 이 계약은 전체 frame content atomicity를 보장하지 않는다.
- **정상 reset에는 추가 repaint가 없다.** `?2026l` custom handler가 xterm mode reset보다 먼저 sync reason을 해제하고, 바로 뒤 xterm 전체 flush가 최종 cursor를 그린다. base suppression이 남아 있으면 OR 결과는 계속 hidden이다.
- **safety timeout만 recovery refresh를 요청한다.** xterm이 parser reset 없이 mode를 내리고 full render를 요청하면 rAF monitor가 그 전이를 감지해 sync reason을 해제하고 full refresh를 정확히 한 번 요청한다. xterm의 debounced render와 monitor의 실행 순서는 보장하지 않으며 같은 frame에서는 두 요청이 coalesce될 수 있다.
- **CSS 역할을 분리한다.** sync class는 실제 DOM helper textarea의 OS caret와 frame boundary 소비자를 위해 유지한다. `.xterm-cursor` sync rule은 제거한다. DOM cursor의 CSS blink는 frame 중 계속될 수 있고 직접 lifecycle paint가 없으면 pre-frame cursor가 남을 수 있지만, 잘못된 새 위치를 노출하지 않는 것이 보장 범위다.
- **검증 계층**: `ui/src/test/screen/dec2026-render-suppression.screen.test.ts`는 실제 DOM renderer에서 표준 refresh 보류, blur/focus 우회, gate 적용, 정상 reset, xterm safety timeout을 검증한다. `TerminalView.test.tsx`는 option churn 없음, timeout corrective refresh 1회, base/sync reason의 독립성을 검증한다. jsdom에는 WebGL context가 없으므로 canvas pixel parity는 주장하지 않는다([ADR-0074](../adr/0074-xterm-cell-grid-screen-test-tier.md)).

판정과 대안 비교는 [ADR-0079](../adr/0079-dec2026-cursor-gate-lifecycle-bypass.md).

### 8.23 PTY 소유자와 PTY 데몬

사용자 터미널의 OS PTY와 자식 프로세스를 누가 소유할지는 생성 시점의 `PtyBackend`가 정한다([ADR-0300](../adr/0300-detached-pty-daemon-core.md)). 기본값은 `Daemon`이다. 같은 실행 파일의 `laymux --pty-daemon <dir>` 프로세스가 PTY를 소유한다([ADR-0301](../adr/0301-pty-daemon-default-adoption.md)). `LAYMUX_PTY_DAEMON=0`이면 `Local`이 되어 GUI 프로세스가 `portable-pty` native PTY를 직접 소유한다. 되돌리기용 스위치다. usage probe PTY는 항상 GUI가 소유한다.

```
[create_terminal_session]
    │  pty_daemon::terminal_backend(id)   (spawn_blocking: 필요 시 데몬 기동·인증 probe,
    │                                      같은 terminal id의 분리 세션이 있으면 adopt)
    │  pty::spawn_pty_on(backend, session, generation, on_output)
    │    명령 구성(argv·전체 env·cwd)은 backend와 무관하게 동일
    │    Local  → native_pty_system()
    │    Daemon → DaemonPtySystem::spawn(새 자식) / ::adopt(살아 있는 세션 attach,
    │             명령 미실행) — 터미널마다 연결 1개
    ▼
[pty::spawn_command_on]  ← in-process·데몬 세션·GUI proxy가 공유하는 spawn
    │  PtyHandle(제어 FIFO·reader lifecycle·terminate) — 계약 동일
    ▼
[on_output 콜백]  protocol mode → output ring/delivery → OSC 단일 패스 (§8.3, 변경 없음)
```

**데몬은 PTY와 그 출력에서 도출한 터미널 모드만 소유한다.** 데몬 세션(`pty_daemon/server.rs`)은 받은 명령을 native PTY에 그대로 spawn하고, 자식 대기·출력 중계·입력·resize·terminate와 재결합용 모드 추적(`pty_daemon/modes.rs`, ADR-0303)만 수행한다. 출력 바이트는 변형하지 않는다. OSC, protocol reply, 출력 ring, 설정, DB는 계속 GUI의 PTY 콜백이 처리한다.

명시적 pane·workspace·정상 앱 종료는 [ADR-0364](../adr/0364-graceful-terminal-close-before-pty-hangup.md)에 따라 GUI의 `PtyHandle::terminate_gracefully`가 PTY 단절 전에 foreground 작업에 정상 종료를 요청한다. Linux/WSL은 SIGTERM, native Windows는 생성 식별자를 검증한 해당 콘솔의 CTRL_C_EVENT를 사용한다. foreground 작업이 끝날 때까지 최대 12초 대기한 뒤 기존 PTY 단절·강제 종료 fallback을 수행한다. 대기와 외부 프로세스 실행은 모든 AppState guard 밖에서 수행하며, 같은 handle의 정상 종료 요청은 한 번만 실행한다. 이전 세대 데몬을 채택한 GUI도 이 단계를 먼저 수행하므로 daemon protocol 변경에 의존하지 않는다. 앱 종료는 대상들을 병렬로 정리하고, UI의 기존 종료 예산에도 PTY 정리 예산 18초를 더한다. 업데이트·WebView 복구 handoff에서는 이 정상 종료 단계를 실행하지 않고 기존 daemon 인계를 유지한다. detached Docker·공유 Codex 서버처럼 PTY 밖에서 수명이 분리된 자원은 이 경로가 정리하지 않는다.

명시적 종료는 출력 세대의 논리적 retirement 전에 generation-local discard-drain을 설정한다. retired callback은 UI·OSC·활동 갱신 없이 계속 읽어 버리므로 정리 로그가 PTY 버퍼를 채워 작업을 막지 않는다. 기존 PTY teardown이 최종 reader 종료를 담당한다. raw fault retirement·reconnect는 계속 `Stop`이며 이 예외를 사용하지 않는다.

GUI proxy(`pty_daemon/client.rs`)는 `PtySystem`·`MasterPty`·`Child`·`InterruptiblePtyReader`를 구현한다. 출력 frame이 4 KiB 이하이면 받은 `Vec`의 소유권을 추가 복사 없이 queue에 넘기고, 더 큰 redraw frame만 4 KiB chunk로 나눈다. 약 64 KiB queue(검사 시점 기준 + chunk 하나)를 거쳐 기존 reader loop에 들어간다. queue가 차면 socket 읽기를 멈추므로 backpressure가 데몬의 PTY reader까지 전달된다.

**수명 규칙:**

| 사건 | 데몬 세션 |
| --- | --- |
| 연결 종료(GUI crash·강제 종료 포함) | detach. 계속 실행하며 최근 1 MiB 출력을 backlog로 유지한다(초과분은 `droppedBytes`로 센다) |
| GUI 없음이 유예 시간 지속 | 세션이 있고 열린 연결(터미널·presence)이 하나도 없는 상태가 `terminal.ptyDaemonGraceMinutes`(기본 10분) 이어지면 새 세션을 거절하고 세션을 모두 끝낸 뒤 종료한다([ADR-0312](../adr/0312-pty-daemon-grace-without-gui.md)). GUI는 시작하자마자 살아 있는 데몬마다 presence 연결(`presence { graceMs }`)을 열고 2분마다 다시 확인하므로, 아직 열지 않은 워크스페이스의 세션은 GUI가 떠 있는 동안 남는다. 세션이 없을 때의 idle 종료는 presence 연결을 세지 않는다 |
| 명시적 `PtyHandle` teardown(터미널 삭제·재시작·checkpoint 후 eviction) | GUI의 정상 종료 단계 후 master drop·kill → 새 연결로 `terminateSession`을 보내고 `terminating` 응답까지 기다린다(실패는 `kill` 오류로 전파된다). 데몬이 기존 PTY close와 process tree kill을 수행한다. spawn 완료 전에 온 요청은 handle이 생기는 즉시 적용한다. 입력 fault 등 raw PTY retirement에는 정상 종료 단계를 추가하지 않는다 |
| 앱 정상 종료 | `RunEvent::Exit` → `AppState::terminate_daemon_sessions_on_exit()`가 등록된 daemon·in-process 터미널에 정상 종료와 기존 teardown을 병렬로 수행한다. 작업 대기는 12초, helper는 14초, 앱 전체는 18초 deadline으로 묶는다(best-effort). 업데이트·WebView 복구 handoff 종료는 이 단계를 건너뛴다(아래) |
| 자식 스스로 종료 | 데몬이 입력·master를 닫아 남은 출력과 EOF를 받는다(ConPTY는 master를 닫아야 EOF). EOF·exit를 모두 관측하면 세션을 제거하고, attach된 client에는 `Eof`·`Exit`를 보낸다 |
| `Attach` | 기존 client를 닫고 대체한다. `replay`가 켜져 있으면 새 client는 `Attached` → backlog → live 순서로 받는다. 꺼져 있으면 backlog를 버리고 `droppedBytes`에 센 뒤 `Attached` → 화면 redraw와 모드 단언(ADR-0303·0307) → live 순서로 받는다. 선택 필드 `missedOutput`이면 backlog를 세지 않고 `Attached` 다음 표지 사이로 넘긴다(ADR-0309). 선택 필드 `size`가 있으면 그 전에 PTY를 그 크기로 바꾼다 |
| 업데이트 설치 | 데몬 세션은 끝내지 않고 업데이트된 GUI에 넘긴다(ADR-0308). 설치 guard와 Linux 재시작 경로가 `AppState::begin_update_handoff()`를 표시하면, in-process PTY·probe만 끝내고 데몬 터미널의 handle은 terminate 없이 놓는다(master drop이 종료 요청을 보내지 않도록 leak). 앱 종료 경로도 데몬 세션 종료를 건너뛴다. 설치가 실패하면 표시를 지운다. 프로세스가 끝나면 연결이 닫혀 세션은 detach되고, 재시작한 GUI가 재결합한다. Windows 설치기는 `laymux.exe`를 이미지 이름으로 찾아 끝내므로 데몬은 다른 이름의 사본으로 실행한다(아래 기동) |
| WebView2 실패 복구(Windows) | 업데이트와 같은 인계로 GUI만 바꾼다(ADR-0336, §13.9). 같은 순서(인계 표시 → title 선택 → `terminate_child_processes` → title 저장)로 정리하고, 다음 GUI를 handle 상속 없이 `--relaunch-after <pid>`로 띄운 뒤 정상 종료한다. 다음 GUI는 이전 GUI가 끝난 뒤 시작해 재결합한다. 사용자가 대화상자에서 종료를 고르면 인계만 하고 끝나며, 유예 시간 안에 다시 연 GUI가 재결합한다 |

GUI는 데몬 자식의 PID를 직접 kill하지 않는다(`ChildKillOwner::Backend`). handle을 가진 데몬이 tree kill을 수행한다. 데몬 연결이 끊기면 GUI reader는 `Failure`로 끝나고 child는 종료로 처리된다. 데몬 안의 작업은 계속 실행되지만, 그 터미널을 teardown하거나 앱을 종료하면 `terminateSession`으로 정리된다.

**IPC:** 데몬 root는 `%LOCALAPPDATA%\laymux[-dev]\pty-daemon` 또는 `$XDG_STATE_HOME/laymux[-dev]/pty-daemon`이다. `LAYMUX_PTY_DAEMON_DIR`로 바꿀 수 있다. 실행 파일 build마다 세대 디렉터리 `<root>/g<protocol>-<build>`(build = 실행 파일 크기·수정 시각의 digest 12자리)가 있고 세대마다 데몬이 하나다(ADR-0308). 새 세션은 현재 build의 세대에만 만들고, 이전 세대 데몬은 남은 세션이 끝나면 idle 종료한다. 세대 디렉터리에는 다음 파일이 있다.

- `daemon.json`: `pid`·`endpoint`·`token`·`protocolVersion` discovery
- `daemon.lock`: kernel file lock으로 단일 인스턴스를 보장한다. GUI도 이 lock이 잡혀 있는지로 데몬 생존을 판정한다
- `daemon.sock`: 현재 사용자만 연결할 수 있는 Unix domain socket(Linux 0600, Windows AF_UNIX + 사용자·SYSTEM 전용 protected DACL, ADR-0305). 디렉터리 자체도 사용자 전용(Linux 0700, Windows 상속 DACL)이라 안의 파일은 생성 순간부터 사용자 전용이다. Windows의 AF_UNIX는 상대가 닫는 순간 이미 기다리던 `recv`를 드물게 깨우지 않는다. 그래서 `local_socket::Stream`의 읽기는 `WSAPoll`로 읽을 것이 생기기를 기다린 뒤에만 `recv`를 부른다. 또 로컬 `shutdown`은 다른 스레드에서 막혀 있는 `send`·`recv`를 깨우지 않으므로, `Stream::shutdown(Both)`이 `CancelIoEx`로 함께 끝낸다. 멈춘 클라이언트를 밀어내는 attach가 이 동작에 기댄다. 자식 프로세스가 소켓의 사본을 물려받으면 그 자식이 끝날 때까지 상대가 닫힘을 보지 못한다. 그래서 연결하는 소켓은 처음부터 상속되지 않게 만들고, `try_clone`은 핸들을 복제하지 않고 나눠 쓰며, 마지막 `Stream`은 닫기 전에 `shutdown(Both)`을 부른다. `lx` IPC도 같은 스트림을 쓴다. `uds_windows`의 스트림을 직접 읽지 않는다
- `daemon.log`: 데몬이 시작할 때 4 MiB를 넘었으면 비우고 다시 쓴다. 연결 상한의 거절은 첫 건을 곧바로, 그 뒤는 1분에 한 줄로 묶어 수(`refused`)와 함께 남긴다. 밀린 수는 다시 연결을 받아들일 때도 내보낸다

endpoint는 두 플랫폼 모두 이 socket이며, 다른 로컬 계정은 OS가 연결을 거부한다. frame은 `u32 LE 길이 | kind(0=JSON control, 1=raw data) | payload`이고 최대 1 MiB다. 인증 전 frame은 4 KiB, 동시 연결은 256개로 제한하고, handshake 전체에 5초 deadline을 건다. 첫 frame `hello`의 token과 protocol version이 맞지 않으면 연결을 닫는다. `hello`에는 연결마다 새 nonce가 있고, `helloOk`는 token을 key로 한 HMAC-SHA256 `proof`로 답한다. GUI는 proof가 맞지 않는 endpoint에 아무것도 보내지 않으며, `daemon.lock`이 잡혀 있지 않으면 discovery가 남아 있어도 연결하지 않는다. client → daemon data frame은 출력과 달리 앞 4바이트에 GUI가 직전 입력 쓰기 이후 쉰 시간(u32 LE ms, 최대 1초)을 싣는다. 데몬은 자신의 직전 PTY 쓰기 시각을 기준으로 그 휴지를 재현하므로, frame이 자식 앞에 쌓여도 submit CR gap(#490)이 유지된다. 입력 완료 응답은 없다. 응답이 출력 뒤에 줄을 서면 출력 credit이 막힐 때 입력도 막히기 때문이다. 읽기를 멈춘 client가 있어도 attach는 출력 lock을 기다리기 전에 그 client를 닫고, 목록 조회는 출력 lock을 쓰지 않는다. 메시지 종류는 다음과 같다.

- client → daemon: `presence`(`graceMs`, GUI가 떠 있는 동안 유지하는 연결, ADR-0312)·`spawn`(terminal id·metadata 포함)·`attach`(`replay`·`takeOver`, 선택 `size`·`missedOutput`)·`list`·`resize`·`terminate`·`terminateSession`(아무 연결에서나 id로 종료한다. GUI의 모든 종료 요청이 이 경로를 쓴다)·`shutdown`
- daemon → client: `helloOk`·`spawned`·`attached`(metadata 포함)·`sessions`(terminal id·attached·exited·terminating)·`terminating`·`missedOutputBegin`·`missedOutputEnd`·`eof`·`exit`·`error`

**기동:** GUI는 Linux에서 `headless_command`와 독립 process group으로 데몬을 띄운다. Windows에서는 먼저 실행 파일과 ConPTY 파일을 `<데몬 디렉터리>/runtime/<크기-수정시각>/`에 복사하고, 그 사본을 handle 상속을 끈 `CreateProcessW`(`CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP`, 가능하면 job breakaway)로 띄운다. 그래서 업데이트와 dev 재빌드가 원본을 교체할 수 있다. 사본의 실행 파일 이름은 `laymux-pty-daemon.exe`(dev build는 `laymux-dev-pty-daemon.exe`)다. Tauri NSIS 설치기는 실행 중인 `laymux.exe`를 경로가 아니라 이미지 이름으로 찾아 끝내기 때문이다. 설치 제거(`/UPDATE`가 아닌 제거기)는 installer hook(`src-tauri/windows/installer-hooks.nsh`)이 release 데몬을 끝낸다(ADR-0308). ConPTY 파일이 없으면 staging을 실패시킨다. 데몬 실행 파일을 지울 수 있는(실행 중이 아닌) 다른 사본은 그때 삭제한다. 데몬의 작업 디렉터리는 GUI의 것이 아니라 자기 세대 디렉터리다. 그래야 오래 사는 데몬이 GUI를 띄운 디렉터리(설치 디렉터리, dev 워크트리)를 잡고 있지 않는다. 시작 디렉터리를 정하지 않은 터미널은 portable-pty 규칙대로 홈에서 시작한다. 상대 경로 시작 디렉터리는 GUI가 자기 기준으로 절대 경로로 바꿔 보내고, `LAYMUX_PTY_DAEMON_DIR`도 GUI가 절대 경로로 바꿔 쓴다. 그래서 어느 쪽도 데몬의 작업 디렉터리에 영향받지 않는다. 데몬은 세션도 없고 GUI presence 말고는 연결도 없는 상태가 60초 지속되면 종료한다. GUI는 처음 데몬을 쓸 때 한 번, lock이 풀려 있고 60초보다 오래된 이전 세대 디렉터리와 세대 이전 구조(root 바로 아래의 `daemon.lock`·`daemon.json`·`runtime/` 등)를 지운다. 데몬을 띄우거나 연결할 수 없으면 그 터미널은 경고를 남기고 in-process PTY로 만든다. instance lock을 쥔 데몬이 handshake에 답하지 않으면 새 데몬을 띄우지 않고 기동 timeout까지만 기다린다. 기동이 실패하면 30초 동안은 데몬을 시도하지 않고 바로 in-process로 만든다(`PTY_DAEMON_UNAVAILABLE_RETRY_MS`). 반쯤 지워진 현재 build의 runtime 사본은 한 번 지우고 다시 publish한다.

**새 GUI의 재결합:** GUI 프로세스 안에서 그 terminal id를 처음 만들 때만 시도한다(`AppState.pty_daemon_adoption_seen`). 이후의 생성은 재시작·프로필 변경·remount이므로 항상 새 자식을 띄운다. 현재 세대와 살아 있는 같은 protocol의 다른 세대 데몬 모두의 `list`(5초 deadline)에서 같은 terminal id이고, attach되지 않았고, 종료되지도 종료 요청을 받지도 않은 후보를 찾는다(현재 세대 목록을 읽지 못하면 adopt하지 않고, 다른 세대 목록 실패는 건너뛴다. 다른 세대 목록은 30초 동안 재사용한다). 현재 세대를 먼저, 다른 세대는 데몬이 늦게 시작한 순서로, 같은 세대 안에서는 생성 순서상 가장 최근 후보를 고르고, 그 후보가 같은 프로필로 시작했으면 adopt하고, 나머지 후보는 종료한다. adopt attach(`takeOver: false`)는 데몬이 원자적으로 판정해 이미 attach됐거나 종료 중이면 거절하며, 이때 GUI는 새 세션을 만든다. 이때 다음과 같이 처리한다.

- GUI가 만든 명령·resume 복원 요청·Codex 시작 guard는 적용하지 않는다.
- spawn 때 metadata로 맡긴 agent hook token을 다시 써서 살아남은 자식의 훅을 계속 인증하고, 맡긴 WSL relay 여부로 귀속 도메인을 복원한다.
- 세션은 bind마다 attach epoch를 올린다. GUI의 종료 요청은 자신의 epoch를 싣고, 그 뒤 다른 client가 bind했으면 데몬은 `superseded`로 답하고 세션을 남긴다.
- backlog replay 없이 attach한다. attach 요청에 GUI grid 크기를 실어 데몬이 PTY를 그 크기로 먼저 resize하고(이 필드를 모르는 이전 빌드 데몬에는 attach 뒤 resize를 따로 보낸다), 데몬 세션이 모든 출력으로 유지한 화면 모델(`vt100`, scrollback 없음)로 그 크기의 현재 화면을 다시 그린다([ADR-0307](../adr/0307-pty-daemon-adoption-screen-redraw.md)). `Attached` 직후 첫 data(필요하면 여러 frame)는 alt screen 진입 → 화면 지우기·셀·속성·커서로 이루어진 redraw(OSC·query 없음) → 데몬 세션이 출력 전체에서 추적한 나머지 터미널 모드(DECCKM·autowrap·focus·bracketed paste·마우스 추적과 SGR 인코딩·IRM·keypad, 모두 xterm.js 시맨틱) 중 기본값과 다른 것 → 커서 표시 여부 순서다. redraw는 새 터미널의 autowrap·replace 모드를 전제로 하므로 그 모드를 바꾸는 단언이 뒤에 온다. 모드 단언은 DECSET/DECRST·IRM·`ESC =`만 담고 query는 담지 않으며(focus 보고가 켜지면 xterm.js가 현재 포커스를 한 번 보고한다), GUI는 이를 일반 출력으로 처리하므로 Rust `TerminalProtocolState`와 xterm이 같은 단일 패스로 맞춰진다([ADR-0303](../adr/0303-pty-daemon-mode-tracking-and-adoption-preamble.md)). replay 있는 attach에는 붙이지 않는다. alt screen 앱은 alt 화면이 복원되고, 그 뒤의 main buffer와 scrollback은 복원되지 않는다.
- **놓친 출력의 OSC 사실([ADR-0309](../adr/0309-adopted-terminal-takes-missed-osc-facts.md)):** adopt attach는 `missedOutput`을 요청한다. 데몬은 버릴 backlog를 `missedOutputBegin`·data·`missedOutputEnd`로 redraw보다 먼저 보내고, 데몬 client는 그 바이트 수를 센다(`MissedOutput`). 출력 callback은 읽은 바이트의 앞부분 그만큼을 떼어 ring·delivery·`TerminalProtocolState`·startup guard·activity 없이 OSC 단일 패스(`TerminalOscPass`)에만 넘긴다. 재결합을 시도하는 터미널의 OSC 패스는 `AppState.terminals` 등록이 끝날 때까지 출력을 순서대로 모아 두었다가 등록 직후 처리한다(`OscOutputGate`). 놓친 출력에서는 `SyncCwd`(같은 group의 다른 터미널에 `cd` 입력)를 실행하지 않는다. 놓친 출력에 기대는 판정(CWD 수락, interactive app, 끝난 작업의 메시지)은 live ring 대신 놓친 출력을 쌓은 별도 ring으로 하고, 그 ring은 live 출력이 시작되면 버린다. 재결합한 터미널은 등록할 때 알림 gate를 무장한다. 이전 build 데몬은 이 필드를 무시하고 지금처럼 backlog를 버린다.
- CWD는 요청된 시작 디렉터리로 시작해, 놓친 출력의 OSC 7과 그다음 OSC 7을 따른다.
- **인계된 title([ADR-0319](../adr/0319-update-handoff-carries-terminal-title.md)):** 업데이트 인계를 시작하는 GUI는 에이전트(Claude·Codex·Grok)가 실행 중인 데몬 터미널마다 마지막 OSC 0/2 title(`TerminalSession.osc_title`)을 자식 pid와 함께 cache의 `update-handoff-titles.json`에 남긴다. 대상은 handle 정리 전에 고르고, title은 프로세스가 끝나기 직전 값으로 쓴다. 새 GUI는 시작할 때 파일을 읽고 지운다. 재결합한 터미널의 id와 자식 pid가 같으면 그 title을 `OSC 2`로 만들어 OSC gate가 모은 출력의 맨 앞에 놓친 출력으로 넣는다. 대기 중인 Claude의 `✳` title처럼 인계 전에 설정되어 backlog에 없는 title도 새 GUI가 받는다.

**실행 중 출력 재연결(ADR-0346):** `TerminalOutputReconnect`는 포커스 복귀 또는 hidden→visible 방문마다 출력 fail-stop의 자동 복구를 한 번만 시도한다. 정상 무출력이나 일반 backpressure에는 작동하지 않는다. 실패 후에는 상단 바의 재연결 버튼으로 다시 요청하며, 진행 중에는 재연결·재시작을 비활성화한다. `reconnect_terminal_session(id,generation,cols,rows)`은 해당 generation의 정확한 daemon owner를 사용한다. 기존 출력 세대를 retire해 credit 대기를 깨우고 이전 proxy socket·reader를 terminate 없이 닫은 뒤 같은 session id에 `takeOver:false`로 붙인다. 새 출력 세대는 기존 OSC gate·missed-output·redraw·listener-first attach 경로를 사용한다. strict reconnect는 새 셸·in-process fallback·agent resume를 만들지 않는다. 실패 시 기존 catalog/handle과 shared attach epoch를 보존해 재시도와 명시적 종료를 지원하며 close/profile 교체가 이기면 설치를 거부한다. GUI의 기존 hook/title/task/CWD 상태는 유지한다. 재연결은 프로세스·대화를 보존하지만 daemon redraw의 scrollback/모델 한계를 바꾸지 않는다. frontend는 20초 watchdog 뒤 실패 UI로 돌아가고 아직 정산되지 않은 backend 요청은 하나만 보관해 수동 재시도가 그 요청을 공유한다. 늦게 성공한 요청의 generation은 다음 시도를 위해 기록하고 이전 세대 event는 버린다. dev 전용 API `POST /api/v1/dev/terminal-output/{id}/fail-stop`과 `/reconnect`는 동일 실패·수동 복구 경로를 조작한다(release는 403).

재연결 invoke는 frontend create/close 큐에 넣지 않는다. 미정산 IPC 때문에 명시적 재시작까지 막히지 않게 backend의 terminal별 lifecycle claim이 close와 재연결을 직렬화한다. close는 blocking worker에서 테이블 락을 잡기 전에 최대 20초 기다려 claim을 얻고, timeout이면 catalog/handle을 보존한다. attach 응답 유실로 epoch가 불확실한 보존 handle의 종료가 superseded되면 같은 세션에 `takeOver:false`로 다시 붙어 확인한 epoch로 종료한다. 이 연결의 redraw는 배출하고 종료 ACK까지 연결을 유지한다. 활성 client의 attach 거절·불확실한 응답·재차 superseded된 종료는 오류다.

**표시 문맥 인계([ADR-0329](../adr/0329-daemon-retains-workspace-display-context.md), [ADR-0371](../adr/0371-durable-workspace-display-history.md)):** GUI는 마지막 입력·상태 메시지·명령 결과와 표시용 작업 관측을 별도 제어 연결로 해당 데몬 세션 메모리에 전달한다. attach epoch가 소유권을 제한하고 attach metadata와 사설 문맥 읽기 요청으로 돌려준다. 같은 표시 문맥을 로컬 SQLite checkpoint의 `uiState.terminalDisplayContexts`에도 저장해 데몬 종료 후 복원한다. portable 설정과 세션 목록에는 입력을 포함하지 않는다. 새 GUI는 최신 관측을 우선하며 이전 작업 관측을 표시용 stale 이력으로만 사용한다. unknown 관측 동안에는 마지막 앱 표시를 유지하고 실제 앱·작업 관측(유휴 포함)이 오면 교체한다. 마지막 제출 입력은 상태 재확인과 별개이며 새 제출 전까지 원래 값·시각을 유지한다. 창 기하는 move/resize 때 기존 저장소에 반영하며 업데이트 준비에서 중복 수집하지 않는다.

`useTerminalDisplayContext`가 `terminal-store`의 준비된 generation만 구독하고 `terminal-display-context.ts`가 바뀐 문맥을 터미널별로 500ms 간격에 묶어 전송한다. 변경 없는 pane이나 출력 활동만 바뀐 경우에는 쓰지 않는다. 업데이트 체크포인트는 남은 문맥 전송을 기다린 뒤 ACK한다. 별도 `terminal-display-store`는 미방문 workspace의 표시 이력도 담지만 실제 `TerminalInstance`나 PTY를 만들지 않는다. `projectWorkspaceTerminals`가 PC·Remote에 같은 표시 모델을 만들며, 명시적으로 지운 필드·새 입력·새 관측이 과거 정보보다 우선한다. 데몬의 사설 `readDisplayContexts`는 최대 2개씩 읽고 일반 `list`에는 문맥을 싣지 않는다. `updateDisplayContext`·읽기 요청은 별도 연결에 유한 deadline을 사용하므로 출력 연결에 응답을 끼워 넣지 않는다.

dev 빌드의 StrictMode는 TerminalView를 한 번 닫았다 다시 열어서, 재결합한 세션을 바로 종료한다. PTY 수명을 dev에서 확인할 때는 `VITE_LAYMUX_STRICT_MODE=0`으로 띄운다([dev-repro-methodology.md §4.7](../dev-repro-methodology.md)).

**분리 세션 관리:** 전송이 끊겨도 GUI에 재연결 가능한 핸들이 남아 있으면 현재 데몬 인스턴스·터미널 ID·세션 ID·연결 세대가 일치하는 자식을 계속 `pane`으로 분류한다. 최소화한 퀵 터미널도 해당한다. 같은 ID의 다른 자식은 이 보호를 받지 않는다. 설정 › 터미널 › PTY 세션 패널이 데몬 세션을 `pane`(이 GUI의 터미널)·`awaitingPane`(client는 없지만 저장된 레이아웃의 터미널이고 이 GUI가 아직 만들지 않아 adopt할 기회가 남은 것, 예: 아직 열지 않은 워크스페이스)·`detached`(client도, 복원할 pane도 없음)·`otherClient`·`ending`으로 보여 준다. 종료는 `detached`만 가능하며, backend가 직전에 다시 분류해 다른 상태면 `notDetached`로 답하고, 목록에서 본 attach epoch를 실어 사이에 다시 attach된 세션은 `superseded`로 남긴다. GUI는 시작 2분 뒤부터 2분마다 `detached` 세션을 목록의 epoch로 자동 종료한다. 저장된 상태가 file viewer를 다시 열면 viewer 터미널도 `awaitingPane`으로 본다(ADR-0312). 목록은 살아 있는 모든 세대의 세션을 합치고, 항목마다 소유 세대(`daemon`)를 싣는다. 현재 build의 세대는 `currentDaemon`이며, 다른 세대의 세션은 "다른 빌드"로 표시된다. 응답 없는 세대와 다른 protocol의 세대는 `unavailableDaemons`(`notAnswering`·`incompatible`+`protocolVersion`)로 따로 보고한다(ADR-0308). 읽을 수 없는 저장 레이아웃은 빈 목록이 아니라 오류이며 자동 정리는 하지 않는다. 같은 동작을 `list_pty_sessions`·`terminate_pty_session`·`terminate_detached_pty_sessions` IPC와 `GET /api/v1/pty-sessions`·`POST /api/v1/pty-sessions/terminate {daemon, sessionId, attachEpoch}`·`POST /api/v1/pty-sessions/terminate-detached {sessions: [{daemon, sessionId, attachEpoch}]}`로 제공한다. `daemon`은 세대 key 형식만 받는다([ADR-0306](../adr/0306-pty-daemon-session-inventory.md)).

**아직 없는 것:** scrollback 복원과 GUI 미접속 중 훅 처리. 업데이트 인계는 ADR-0308, 놓친 OSC는 ADR-0309가 다룬다. 분리 세션을 새 pane에 붙이는 adopt는 하지 않는다. 데몬은 업데이트 재시작만을 위한 것이라, 분리 세션은 GUI가 자동으로 끝낸다(ADR-0312).

---

## 9. WorkspaceSelectorView (cmux 클론)

### 터미널 구독과 행 갱신

`terminal-store.instances` 배열이 원본이다. `terminalIndex`는 배열 참조를 키로 하는 `WeakMap`에서 스냅샷별 ID 인덱스를 한 번만 파생한다. TerminalView의 CWD·제목·활동 구독, 스택 탭, 작업·표시 문맥 구독과 워크스페이스 요약이 이를 공유한다. 이전 배열과 현재 배열의 인덱스는 독립적이다.

목록은 순서와 가시성을 정하고, 각 `WorkspaceItem`은 자기 레이어의 인스턴스·저장된 표시 문맥·미읽음 알림·숨김 상태를 구독한다. 다른 행의 터미널만 바뀌면 이 행의 요약과 렌더를 건너뛴다. 활성 행만 그리드 포커스와 탐지한 포트 목록을 반영한다. PC와 Remote는 같은 레이어별 표시 함수를 사용하며, 실행 전에는 저장한 프로필과 마지막 CWD, 해당 프로필에 맞는 표시 이력을 사용한다([ADR-0371](../adr/0371-durable-workspace-display-history.md)).

### 워크스페이스 닫기 유예

PC 숨김·닫기 토스트와 Remote 닫기 토스트는 하단의 얇은 진행 막대로 남은 유예 시간을 표시한다. 표시만 CSS 선형 애니메이션으로 갱신하며, 실제 만료와 복원 처리는 기존 소유자가 유지한다. 닫기 막대는 호스트 만료 시각과 공통 `WORKSPACE_CLOSE_GRACE_MS`를 사용해 늦은 표시·재마운트도 실제 남은 비율부터 시작하고, Remote는 시계 차이를 보정한 남은 기간을 사용한다. 같은 요청의 재조회는 막대를 다시 시작하지 않는다.

Selector와 `workspace.close` 단축키는 `requestWorkspaceClose`를 호출한다. 호스트의 `pendingWorkspaceCloses`에 `{id,name,expiresAt}`를 추가하고 활성 대상이면 공통 전환으로 남은 표시 workspace에 착지한다. 대기 대상은 목록·숨김 shelf·이동 후보에서 제외되지만 실제 `workspaces`와 마운트된 pane은 유지한다. 숨긴 live pane의 자동 종료도 유예한다. PC 닫기 토스트는 `WorkspaceSelectorView` 하단에서 숨김 복원 토스트와 같은 `UndoSnackbar` 모양과 `undo-snackbar-stack`을 공유한다. Remote는 화면 하단 가로 토스트로 같은 대기 목록을 표시한다. 복원은 대기만 취소한다. 각 호스트 타이머는 5초 후 기존 `removeWorkspace`를 호출해 workspace 및 부속 상태를 정리하고 pane unmount로 PTY를 닫는다. 화면 이동·토스트 컴포넌트 unmount·모바일 연결 해제는 이 타이머를 취소하거나 연장하지 않는다. 대기 목록은 영속 스냅샷에 포함하지 않는다([ADR-0354](../adr/0354-workspace-close-undo-grace-period.md)).

### UI 구조

```
┌───────────────────────────────┐
│  + New Workspace              │
│  ▤ Default            [default]│  ← 레이아웃 카드(클릭 시 그 레이아웃으로 생성)
│  + 현재 레이아웃을 새로 저장  │  ← 현재 워크스페이스 pane 배치 → 새 레이아웃
├───────────────────────────────┤
│ WORKSPACES     [Hidden 2] [≡] │  ← 섹션 헤더: 유효 hidden workspace chip + 정렬 토글
│  (chip 클릭 시 바로 아래에    │
│   workspace 전용 보관함 전개) │
├───────────────────────────────┤
│ 🔵 프로젝트A              [2] │  ← 이름 + 읽지 않은 배지 + 알림 링
│ ▤ PS Codex feature · ~/proj ⏳│  ← pane 환경·activity·경로·결과
│      selector를 2줄로 바꿔줘  │  ← 해당 pane의 마지막 제출 입력
├───────────────────────────────┤
│    main · ~/dev/api           │  ← 비활성: 이름+브랜치+CWD만
└───────────────────────────────┘
```

- 워크스페이스 이름·여백을 클릭하면 `switchActiveWorkspace`가 기존 포커스 위치를 기준으로 유효한 착지 pane을 계산한다. 반대로 pane 요약 행을 클릭하면 행이 상위 workspace 클릭을 중단하고 `focusWorkspacePane(workspaceId, paneIndex)`로 **그 pane을 정확히 활성화**한다. TerminalView 행은 OS-native 알림 읽음 동기화도 해당 terminal 하나에만 적용한다([ADR-0081](../adr/0081-pane-focus-transition-single-owner.md)).
- PC·Remote의 workspace 이름 옆 알림 배지는 **읽지 않은 알림이 있는 현재 pane 수**다. 같은 pane에 여러 알림이 있어도 1로 세며, 숨긴 pane과 비활성 stack layer도 각각 포함한다. 해당 pane의 마지막 미읽음 알림을 읽으면 집계에서 빠진다. 다른 workspace·삭제된 pane·pane에 귀속되지 않은 알림은 제외한다. PC는 현재 layer의 instance ID와 알림을 대조한다. Remote는 navigation의 pane별 미읽음 여부에 더해, payload의 전체 알림 목록을 PC와 같은 `getPaneInstanceId` 매핑으로 대조하여 FileExplorer 등 비터미널 pane도 포함한다([ADR-0151](../adr/0151-remote-workspace-selector-information-parity.md)). 알림 이력, 알림 목록의 건수 및 Automation·Remote API의 원시 `unreadCount`/`unreadNotificationCount` 의미는 그대로다.
- Remote drawer도 visible workspace의 숨기지 않은 TerminalView pane 행을 active 여부와 무관하게 선택 가능하게 렌더한다. 비활성 workspace의 행을 누르면 기존 `/remote/v1/terminals/:id/focus` 경로가 host workspace와 exact pane을 함께 활성화하고, Remote 출력 표면은 그 terminal에 attach한다. workspace 상위 행을 누르는 일반 전환은 workspace별 마지막 선택 terminal 착지 규칙을 계속 사용한다.

### 레이아웃 저장(Export New)

- 현재 워크스페이스의 pane 배치를 새 레이아웃 템플릿으로 저장하는 액션(`exportAsNewLayout`)은 상단 바가 아니라 **selector 의 "New Workspace" 패널 안, 레이아웃 카드 목록 바로 아래**에 있다. 쓰는 곳과 읽는 곳이 같은 표면이라 저장 직후 새 카드가 그 자리에서 보인다. 기존 레이아웃 덮어쓰기(`exportToLayout`)는 각 카드의 ⋯ 메뉴가 계속 소유한다.
- `GridEditToolbar` 는 창/도크 제어와 위젯 슬롯만 담당하며 레이아웃 액션을 갖지 않는다.

### 숨김 상태 파생과 복원

- `uiStore.hiddenWorkspaceIds`와 `hiddenPaneIds`는 localStorage에 저장하는 독립 raw state다. UI는 이 set을 직접 세어 표시하지 않고 `lib/hidden-items.ts`의 `deriveHiddenItems`가 현재 workspace 구조와 함께 계산한 visible 목록, 유효 숨김 개수, stale ID, shelf grouping을 사용한다([ADR-0005](../adr/0005-display-state-raw-separation-compute.md), [ADR-0033](../adr/0033-hidden-items-shelf-set-contract.md)).
- **보관함(shelf)은 hidden workspace 전용이며, 그것을 여는 count chip 바로 아래(목록 위)에 인라인으로 열린다**([ADR-0035](../adr/0035-workspace-only-shelf-per-pane-hide-toggle.md)). chip 카운트도 유효 hidden workspace 수만 세고, hidden pane 은 chip·보관함 어디에도 나타나지 않는다.
- workspace 행의 quick-hide 버튼은 항상 DOM에 존재하고 hover 또는 `:focus-within`에서 시각화된다. Workspace selector의 quick-hide·workspace 터미널 지우기·layout 삭제·workspace 닫기는 pane 컨트롤 바의 Restart view·Clear view·Delete pane과 같은 파괴적 action 규칙을 따른다([ADR-0211](../adr/0211-workspace-selector-destructive-actions-require-two-activations.md), [ADR-0333](../adr/0333-destructive-confirmation-global-and-pane-control-bar.md)). root `confirmDestructiveActions`는 기본 `true`이며, 켜져 있으면 첫 활성화가 버튼 로컬 confirmation 상태와 danger 표시/“다시 클릭” 접근성 이름만 만들고 같은 버튼의 두 번째 활성화에서 기존 domain action을 실행한다. 포인터 이탈·blur·Escape·메뉴/컴포넌트 닫힘은 confirmation을 취소한다. 설정을 끄면 첫 활성화가 기존 action을 바로 실행한다. 숨김 실행 뒤에는 최근 action을 5초 Undo snackbar로 되돌릴 수 있다. Workspace 키바인딩과 Automation·MCP·Remote 호출은 클릭 컨트롤이 아니므로 이 UI gate를 거치지 않는다.
- active workspace를 숨길 때의 visible fallback은 일반 workspace 전환과 같은 `workspace-transition.ts`의 `switchActiveWorkspace` 착지 경로를 사용한다. 따라서 이전 dock focus를 지우고 전역 `focusedPaneIndex`를 fallback workspace의 유효 pane으로 다시 계산한 뒤 숨김 raw state를 적용한다(issue #578, [ADR-0081](../adr/0081-pane-focus-transition-single-owner.md)). Selector 클릭·생성·복제, 키보드, Automation/Remote, 외부 상태 주입을 수선하는 coordinator도 각자 store를 조립하지 않고 같은 전환 소유자를 사용한다.
- **Pane 숨김은 PC workspace grid 의 각 pane 컨트롤바 eye 토글로 제어한다**(숨김·복원 모두). PC selector 의 pane 요약 행에는 숨김 버튼이 없고, 숨겨진 pane 행은 목록에서 필터된다. Remote drawer의 workspace·pane 행은 `⋯` 관리 메뉴·스킵 두 버튼으로 통일하며 숨기기·복원·닫기는 대상별 관리 dialog에 둔다. hidden pane은 선택 불가·저강조 행으로 남고 자신의 메뉴에서 복원한다. 닫기는 두 번 활성화로 지목한 레이어 또는 workspace만 제거하고 마지막 대상을 보호한다. workspace 롱클릭은 전환 없이 이름 변경 입력에 바로 진입한다([ADR-0322](../adr/0322-remote-item-management-menus.md)). dock pane은 어느 표면에서도 workspace-list 숨김 대상이 아니다([ADR-0153](../adr/0153-remote-hidden-item-visibility-controls.md)).
- 보관함의 기본 복원(행 클릭)은 workspace 를 다시 표시하고 활성화한 뒤 보관함을 닫으며, eye 버튼은 표시만 하고 다른 hidden workspace가 남아 있으면 보관함을 유지한다. "모두 표시"는 hidden workspace set 만 비우고 개별 숨김 pane flag 는 유지한다.
- 보관함 행의 휴지통 버튼은 workspace를 표시하거나 열지 않고 `requestWorkspaceClose`로 닫기 유예를 시작한다. 활성 workspace와 hidden flag는 바꾸지 않으므로 닫기 토스트에서 복원하면 숨긴 상태로 보관함에 돌아오고, 만료되면 기존 제거와 stale ID 정리를 탄다([ADR-0392](../adr/0392-hidden-workspace-shelf-close-without-opening.md)).
- workspace 를 복원해도 그 아래 pane 의 raw hidden flag 는 유지된다(복원은 pane 토글 소관).
- active workspace를 숨길 때는 현재 정렬 순서에서 다음 visible workspace를 먼저 활성화한다. 마지막 visible workspace는 숨길 수 없다. `useHiddenItemsCoordinator`는 Automation·세션 교체·구조 삭제처럼 selector 밖에서 raw state가 바뀌는 경우에도 이 불변식과 stale ID 정리를 즉시 적용한다.
- 명시적 `setPaneHidden`/`setWorkspaceHidden` 복원은 같은 store 전환에서 관련 `evictedPaneIds`를 지운다. 유효 hidden workspace 가 0 이 되면(hidden pane 존재 여부와 무관하게) 보관함도 닫힌다.

### Pane 위치 미니맵

WorkspaceSelectorView에서 각 Pane(쉘) 요약 행의 왼쪽에 소형 레이아웃 미니맵을 표시한다.

Remote drawer도 선택된 workspace만 축약하지 않고 모든 visible workspace의 같은 pane 정보를 현재 `workspaceSelector.lastInputMode`에 맞춰 표시한다([ADR-0151](../adr/0151-remote-workspace-selector-information-parity.md), [ADR-0194](../adr/0194-workspace-pane-last-input-second-line.md)). 기본 `perPane`은 pane별 2줄, `workspaceLatest`는 pane별 메타데이터 한 줄과 workspace별 최신 제출 입력 한 줄이다. 환경·activity·경로·명령 상태와 마지막 제출 입력은 frontend bridge가 PC selector의 계산 함수와 현재 설정으로 만든 표시 모델이며 Remote JavaScript가 provider 상태를 다시 계산하지 않는다. 과거의 최신 명령/알림 통합 상태 행은 두지 않는다. 한 번도 mount되지 않은 inactive terminal pane도 양쪽이 같은 persisted profile/lastCwd placeholder projection을 사용한다. hidden workspace는 평상시 목록에서 빼고 상단 crossed-eye action으로 들어가는 `Hidden workspaces` 하위 화면의 workspace-only 목록에 둔다. action은 정확한 개수 badge 대신 Settings 업데이트와 같은 작은 상태 점을 사용하되 exact 개수는 접근성 이름과 title에 남긴다([ADR-0187](../adr/0187-remote-drawer-status-dots-and-hidden-subview.md)). Remote의 workspace/pane eye action은 toggle이 아니라 목표 `hidden` 값을 lease-gated API로 보내며 PC의 `setWorkspaceHiddenWithFallback`/`setPaneHidden` 소유자를 호출한다([ADR-0153](../adr/0153-remote-hidden-item-visibility-controls.md)). drawer가 열린 동안 2초마다 snapshot을 다시 읽어 activity·명령 결과·알림·표시 토글 변경을 따라가고, 닫힘·disconnect·document hidden에서는 폴을 멈춘다.

#### 목적

워크스페이스 내 해당 Pane의 물리적 위치를 시각적으로 즉시 파악할 수 있게 한다.

#### 렌더링 방식

- **Canvas 또는 SVG**로 렌더링 (문자 아트 X — 실제 비율 기반 그래픽)
- 크기: 고정 `18×12px` (종횡비 3:2, 텍스트 줄 높이에 맞춤)
- 테두리: 1px 보더 — 워크스페이스 전체 WorkspaceArea를 나타냄
- 모든 Pane의 위치(x, y)와 크기(w, h)를 **워크스페이스 전체 면적 대비 정확한 비율**로 렌더링
  - 예: Pane이 `{ x: 0.0, y: 0.0, w: 0.5, h: 0.6 }` → 미니맵의 왼쪽 상단 50%×60% 영역
- 해당 Pane 영역만 액센트 색상으로 채움 (나머지 Pane은 배경색)
- Pane 간 구획선: 0.5px, `border-color` 계열 반투명

#### 데이터 소스

- 같은 워크스페이스의 요약 행은 `panes` 슬롯 배열을 그대로 공유한다. `PaneMinimap`은 강조 인덱스와 SVG 크기가 같으면 배열 참조를 먼저 확인하고, 다른 배열도 순서대로 `{ x, y, w, h }`가 같으면 기존 SVG를 재사용한다. 좌표가 같다고 확인한 불변 배열 쌍은 약한 참조로 기록해 다른 행과 이후 갱신에서 재비교를 건너뛴다. 포커스에 따른 투명도는 바깥 요소에서 갱신한다.
- Layout 데이터와 1:1 대응 — Grid 편집 시 실시간 반영

#### 시각 예시

```
 ┌────────┐
 │████    │  feature/login · ~/dev/proj
 │████    │  ✓ npm test · 3분 전
 └────────┘
 ┌────────┐
 │    ████│  main · ~/dev/api
 │    ████│  ⏳ cargo build · 방금
 └────────┘
```

(실제로는 Canvas/SVG 그래픽으로 렌더링됨. ████ 영역이 해당 Pane의 위치)

#### 스케일링

- Pane 수에 관계없이 비율 기반 렌더링으로 정확한 위치 표현
- 극단적 분할(10+ Pane)에서도 하이라이트 영역 최소 2px 보장
- Pane이 1개뿐인 경우 전체가 채워진 미니맵 표시 (생략하지 않음)

#### 배치

- 각 Pane 요약 행의 **왼쪽**에 인라인 배치
- 미니맵과 텍스트 요약 사이 간격: `8px`

### 탭 표시 정보

| 항목                | 데이터 소스                          | 표시 조건                  |
| ------------------- | ------------------------------------ | -------------------------- |
| Workspace 이름      | 사용자 지정                          | 항상                       |
| git branch          | OSC 133E 감지 또는 `.git/HEAD` watch | 있을 때                    |
| working directory   | OSC 7 감지                           | 있을 때 (브랜치와 같은 줄) |
| 리스닝 포트         | 주기적 `ss -tlnp` / `netstat` 조회   | 활성 워크스페이스만        |
| pane 결과 아이콘    | 공통 task 상태 투영       | 결과 표시 설정이 켜질 때   |
| pane 마지막 입력    | 제출 입력 또는 OSC 133 명령          | terminal pane 둘째 줄      |
| 읽지 않은 알림 배지 | 알림 시스템                          | 카운트 > 0                 |
| 알림 링 (테두리)    | 알림 발생 시                         | 읽지 않은 알림 있을 때     |

### 작업 상태와 출력 활동 ([ADR-0250](../adr/0250-terminal-task-state-and-notification-transitions.md))

`terminal-store`는 앱 식별·출력 활동과 별도로 마지막 원시 `taskObservation`과 공통 계산 결과 `task`를 메모리에만 보관한다. `terminal-task.ts::observeTask`가 작업 없음(`idle`)·진행 중(`running`)·입력 대기(`waiting`)·종료(`ended`), 선택적 종료 결과(`success | failure | interrupted`), 관측 상태(`confirmed | unknown | stale`)를 계산한다. 미확인에는 작업 상태를 채우지 않고, 지연에는 마지막 작업과 알림 이력을 보존한다.

WSL Claude 복원은 live `✳ <대화 제목>`이 프로세스 식별보다 먼저 도착할 수 있다([ADR-0252](../adr/0252-claude-idle-before-app-identification.md)). `useSyncEvents`는 아직 이름이 확인되지 않은 pane의 유효한 live 유휴 타이틀 하나만 generation·appSession·lastUserInputAt과 함께 보류한다. 실제 수신 시 activity 순서를 검사하고 attach 대기 중에도 보존한다. 큐 재생은 관측을 다시 수집하거나 보류를 폐기하지 않는다. generation과 준비 상태가 확인되고 같은 범위의 Claude가 식별되었으며 다른 작업 관측이 없으면 `observeTaskTitle`로 한 번 반영한다. appSession 미확정 시에는 보류한 live 이벤트의 값을 먼저 바인딩한다. 그 사이 새 유효 live 타이틀·명령·사용자 타이틀 변경·제출 입력, generation/appSession 변경·준비된 세션의 준비 해제, 다른 앱 식별, pane 삭제·구독 해제가 있으면 폐기한다. 최초 attach 준비 대기와 시간 경과만으로는 유휴를 무효화하지 않는다. xterm의 캐시·표시 타이틀은 이 경로에 들어오지 않는다. 최초 유휴는 `idle/confirmed`가 되어 Alt+L을 허용하지만 성공이나 완료 알림을 합성하지 않으며, 아이콘은 기존 ADR-0251대로 `—`다.

| 의미 | Lucide 아이콘 | 색상·접근성 |
| --- | --- | --- |
| 작업 없음 | Minus | 보조 텍스트색, 대기 |
| 미확인(관측 없음, 출력 없음) | Dot | 보조 텍스트색, 작업 미확인 |
| 종료 · 결과 미관측 | Circle | 보조 텍스트색, 종료 · 결과 미관측 |
| 중단 | Ban | 노랑, 중단 |
| 진행 중 또는 작업 미확인에서 출력 활동 | Hourglass | 노랑, 활동 중 |
| 입력 대기 | CircleAlert | 노랑, 응답·승인 필요 |
| 성공 / 실패 | Check / X | 초록 / 빨강, 성공 / 실패 |

[ADR-0254](../adr/0254-confirmed-idle-before-output-activity.md)에 따라 확인된 작업 없음(`idle`)은 출력 활동이 있어도 대시로 표시한다. [ADR-0341](../adr/0341-task-result-glyphs-and-powershell-interrupt.md)에 따라 `taskStatusGlyph`는 종료 결과와 관측 상태를 서로 다른 glyph로 나눈다: 성공 `✓`(Check), 실패 `✗`(X), 중단 `⊘`(Ban, yellow), 결과 미관측 종료 `○`(Circle), 작업 없음 `—`(Minus), 미확인 `·`(Dot), 진행 중 `⏳`, 입력 대기 `!`. Desktop `CommandStatusIcon`과 Remote `commandStatusIconName`이 같은 함수를 쓴다. 빈 WSL Astra 입력창은 `idle/confirmed`와 `outputActive=true`가 동시에 가능하다. 작업 미확인에서의 출력 fallback은 유지한다.

[ADR-0251](../adr/0251-single-terminal-status-icon.md)에 따라 터미널당 상태 아이콘은 하나다. `task-status-glyph.ts`의 순수 표시 함수를 Desktop과 Remote가 공유한다. 입력 대기·진행·종료 결과는 출력 활동보다 우선한다. 관측 지연은 마지막 상태의 표시를 유지하고 별도 시계나 문구를 붙이지 않는다. 출력 파형·미확인 물음표·상태 툴팁은 없다. 접근성 이름은 여덟 표시의 의미만 전달하며([ADR-0341](../adr/0341-task-result-glyphs-and-powershell-interrupt.md)) ko/en 번역을 따른다. 미확인 알림의 기존 네모 테두리와 읽음 처리는 유지한다. 내부 `taskState/taskResult/observation/outputActive`는 그대로 보존하며 표시 모래시계로 작업 상태·알림·절전·clear를 재판정하지 않는다.

앱 어댑터는 기존 파서와 관측 경로를 재사용한다. 셸은 Rust OSC 133 C/D/A를 `command-status.phase`로 수신하고, D에 종료 코드가 없으면 결과 없는 종료로 남긴다. 명령 없는 A만 작업 없음을 복원한다. Claude는 새 working 타이틀을 진행으로, 작업 뒤 새 ✳를 결과 없는 종료로, 최초 ✳를 작업 없음으로 해석한다. Grok의 Braille 또는 `- Running:`은 진행만 증명하며 접두사 소멸로 종료를 만들지 않는다. 두 타이틀 어댑터는 새 수신부터 6초 후 지연이 되며 저장된 문자열 재읽기는 기한을 늘리지 않는다. Codex의 내부 작업 판정은 타이틀이나 출력으로 fallback하지 않는다.

PowerShell 통합([ADR-0262](../adr/0262-powershell-command-lifecycle.md), [#1058](https://github.com/kochul2000/laymux/issues/1058))은 `terminal/powershell-integration.ps1`을 Rust에서 내장한다. 로드된 PSReadLine의 `PSConsoleHostReadLine` 반환값에 실행문이 있을 때만 OSC 133 C를 보내고 원래 문자열을 호스트에 돌려준다. 최초 프롬프트는 A이며, C에 대응하는 다음 프롬프트만 D를 보낸다. 빈 Enter·주석·입력 취소·미완성 멀티라인은 새 작업·종료 알림을 만들지 않는다. 실행 성공/실패는 프롬프트 진입의 `$?`와 새 history 항목으로 D;0/D;1을 보낸다. history가 `Stopped`(Ctrl+C)로 기록한 명령은 종료 코드 칸을 비운 `D;;lx=interrupted`를 보내고, Rust가 lifecycle 이벤트에 `result: "interrupted"`를 실어 프론트가 중단으로 끝낸다([ADR-0341](../adr/0341-task-result-glyphs-and-powershell-interrupt.md)). history를 관측하지 못한 종료는 코드 없는 D로 보내 결과 미관측이다. `$LASTEXITCODE` 자체는 변경하지 않으며 과거 native 종료 코드를 다음 cmdlet의 결과로 사용하지 않는다. 기존 셸 프로세스는 재시작해야 새 통합을 받는다.

reader 래핑은 `LanguageMode=FullLanguage`에서만 설치한다. PSReadLine이 없거나 `ConstrainedLanguage`이면 원래 reader를 보존하고 PowerShell은 OSC 7만 보내며 lifecycle을 합성하지 않는다. 이 경우와 CMD는 작업 미확인 상태에서 출력 활동만 표시하며 무출력 작업의 진행·완료를 판정하지 않는다. 출력 중 자동 절전 fallback과 clear의 기존 미확인 셸 best-effort 예외를 사용하므로 조용한 실행의 clear 보호를 보장하지 않는다. 사용자에 의한 통합 reader/prompt 재정의·제거도 지원 범위 밖이다. [2026-09-18 실측](../codex-task-status-repro-2026-09-17.md)은 D만 보내던 수정 전 동작의 기록이다.

`TerminalView`의 기존 승인·응답 감지는 source·taskId·sequence·해소 정보를 가진 입력 관측을 전달한다. 표시 메시지에 내부 마커를 저장하지 않는다. 같은 작업의 대기는 진행 관측보다 우선하고, 해소는 다시 진행으로, 종료는 대기를 닫는다. 닫힌 작업이나 다른 작업·세션에 속한 늦은 입력 관측은 거부한다. PTY generation·앱 변경·앱 감지 epoch 변경은 이력을 초기화한다.

Codex 종료 상태에서 새 입력을 제출하면 기존 source·종료 taskId·제출 시점을 재관측 경계로 기록한다. 다음 poll보다 먼저 도착한 승인 프롬프트는 원시 관측으로 보류하며 표시 상태를 합성하지 않는다. 같은 source의 다른 running turnId를 확인할 때만 보류 관측을 새 턴에 재귀속한다. 동일 종료 턴의 재조회·일시 실패에는 보류를 유지하지만, 프롬프트 해소·다음 입력·PTY/앱/세션 교체·새 턴 종료에는 재사용하지 않는다. 입력 대기 표시는 여전히 공통 task에서만 읽는다.

자동 작업 알림은 `subscribeTerminalTasks` 한 곳에서 입력 대기 진입·종료 전이를 발행한다. 최초 종료·입력 대기는 알리지 않으며 반복 관측·결과 보강·출력 정지·조회 실패도 알림을 만들지 않는다. 같은 작업의 진행 → 지연 → 종료는 한 번 알린다. 대기 알림은 기존 `requiresAction` 도착 보호와 읽음 정책을 유지한다. Rust의 합성 Claude 성공 알림과 OSC 133 자동 Notify, 프론트의 무출력 성공 추정은 사용하지 않는다. 명시적 `lx notify`는 독립이다.

최초 output attach는 snapshot을 관측하기 전에 generation을 확정한다. 첫 Codex lifecycle 조회보다 먼저 복원한 입력 대기는 현재 PTY·앱의 로컬 source일 때만 첫 running 턴에 무알림으로 재귀속한다. 이미 확인한 다른 세션의 대기나 해소·종료된 관측은 이전하지 않는다.

Desktop·Remote의 작업 중 개수는 공통 task의 running 상태만 센다. 관측 지연의 60초 절전 만료나 작업 미확인 pane의 출력 활동은 작업 개수를 바꾸지 않는다.

절전과 실제 clear는 `terminalTaskPolicy`를 읽는다. 확인된 진행은 자동 억제하고 지연은 마지막 유효 진행 관측부터 60초까지만 유지한다. 실패 재시도·출력은 기한을 늘리지 않으며 1초 정책 타이머가 조용한 pane도 해제한다. tooltip은 60초 만료 사유를 표시하고 수동 keepAwake·다른 pane의 근거는 유지한다. lifecycle 없는 비통합 셸·미지원 TUI는 출력 활동 동안만 예외적으로 억제한다.

clear는 확인된 작업 없음·종료만 허용하고 나머지는 busyPolicy를 따른다. 미지원 TUI는 항상 skip한다. 미확인 셸의 예외는 PTY 준비·현재 generation에서 성공한 liveness 조회·shell 분류·작업/대기/출력 부재가 모두 필요하다. `clearPane`가 최대 3초(요청 deadline 이내)로 liveness를 새로 조회하며, 실패·교체는 보호한다. 이 예외는 작업 없음의 증명이 아니며 미검출 조용한 전경 작업에 입력이 섞일 위험은 남는다.

예외 조회는 이미 shell로 분류된 pane에만 적용한다. OSC 133 E만 받은 running이나 activity 미확정은 조회로 shell로 덮지 않는다. 조회 중 running/task 관측이 새로 생겼다면 그 증거도 보존하고 최신 상태로 busyPolicy를 적용한다.

결과 아이콘은 pane 첫째 줄에 Lucide SVG로 표시하고 상태 색상과 읽지 않은 알림 링은 기존 배지가 소유한다. 마지막 입력 표시는 `workspaceSelector.lastInputMode`가 소유한다([ADR-0194](../adr/0194-workspace-pane-last-input-second-line.md)). 기본 `perPane`은 각 terminal pane 둘째 줄에 그 pane의 입력을 표시한다. `workspaceLatest`는 terminal pane을 첫째 줄만 있는 높이로 줄이고, visible terminal pane 중 가장 최근 입력 하나를 pane 목록 아래 별도 한 줄에 표시한다. 두 모드 모두 `lastUserInput/lastUserInputAt`과 `lastCommand/lastCommandAt` 중 더 최신인 비어 있지 않은 제출 문자열을 선택하고 공백을 한 칸으로 접은 뒤 최대 50자로 truncate한다. Composer는 structured input 성공 뒤 snapshot을 기록하며 Direct는 human `onData`의 bounded line editor가 CR/LF 제출을 본 뒤 기록한다. Direct 조립기는 ECMA-48 7-bit CSI의 parameter/intermediate/final byte 범위를 chunk 경계에 걸쳐 bounded 상태로 소비하므로 SGR·SGR-pixels와 parameterized mouse report 좌표가 제출 문장에 섞이지 않는다. 이 필터는 최근 입력 모델에만 적용하며 PTY로 보내는 원본 입력 바이트는 변경하지 않는다. 제출 입력과 시각은 표시 이력으로 로컬 세션에 보존하며, workspace 진입 시에는 상태만 재확인한다([ADR-0371](../adr/0371-durable-workspace-display-history.md)). 과거처럼 workspace 전체의 마지막 명령·상대 시간·최신 알림 텍스트를 섞던 통합 상태 행은 어느 모드에서도 렌더하지 않는다.

[ADR-0373](../adr/0373-submitted-shell-input-and-clear-history.md)에 따라 PowerShell도 PSReadLine이 반환한 실제 제출 문자열을 C 다음의 OSC 133 E로 보내 Tab 자동완성·이력 탐색 결과를 반영한다. 표시 사본의 C0/C1 제어문자는 공백으로 바꾸고 최대 16,384 UTF-16 단위로 제한하며 실행 원문은 바꾸지 않는다. Rust가 기존 `command-status.command`로 전달한다. 본문 없는 시작/종료는 기존 입력 시각을 갱신하지 않고, 늦은 키 쓰기 완료는 그 사이 수신한 셸 본문을 덮지 않는다. PSReadLine 없는 셸·임의 TUI 자동완성은 키만으로 보장하지 않는다.

Claude 세션 기록의 슬래시 명령 envelope는 `command-name`과 선택적인 `command-args`에서 제출 문자열(`/명령 인자`)만 복원한다. `command-message`는 표시하지 않으며 태그 순서와 문자열/텍스트 블록 형식을 모두 처리한다. 같은 user role로 저장되는 `local-command-stdout/stderr`는 입력 후보에서 제외한다. 불완전하거나 중복된 envelope는 보정에 사용하지 않고 기존 키 조립 표시를 유지한다. 일반 사용자 본문의 태그는 제거하지 않는다.

[ADR-0376](../adr/0376-claude-slash-command-display-observation.md)에 따라 Claude 슬래시 명령 이름은 사람의 성공한 제출 경계에서 보이는 primary 입력창으로도 보정한다. `completeClaudeSlashInput`은 viewport의 단일 행 입력창에서 키 조립 명령 접두사와 일치하는 완성 이름만 선택하며, 인자·placeholder는 화면에서 가져오지 않는다. 빠른 Tab→Enter로 redraw가 늦으면 같은 제출의 `onWriteParsed`에서 알려진 `/model` 선택창의 제출 echo를 관측한다. 다음 사람 입력·15초 만료·PTY generation·입력/삭제 경계 변경은 대기를 폐기한다. `correctTerminalInputFromScreen`은 제출 시각을 보존하고 새로운 입력/명령을 덮지 않는다. alternate buffer·wrapped/미지원 화면은 기존 기록 보정으로 fallback한다. 화면 관측은 표시용이며 PTY 입력 바이트·작업·권한 정책은 바꾸지 않는다. 제출 전에 확인한 `/clear`는 기존 성공한 clear 입력의 표시 삭제 경로를 따른다.

명시적인 Ctrl+L·clear/cls/Clear-Host·/clear 제출과 기존 pane/workspace clear의 성공 경로는 활동 종류와 독립적으로 마지막 입력 표시를 지운다. 실패/skip은 유지한다. 작업 상태·결과는 유지하며 활동별 clear 권한 정책도 유지한다. `lastInputClearedAt` 삭제 경계를 데몬/로컬 표시 checkpoint에 보존하고 이전 입력·명령을 숨겨 복원 시 재등장을 막는다. 새 입력은 경계 이후 시각을 갖고, clear 이전/이전 generation의 늦은 입력 완료는 버린다. clear 도중 관측한 새 사용자 입력은 유지한다. PTY 출력의 ED/redraw는 삭제 신호로 쓰지 않는다.

[ADR-0387](../adr/0387-remote-direct-clear-display-history.md)에 따라 PTY 쓰기 워커는 PC와 Remote 입력을 실제 쓰기 순서로 조립하고, 프로토콜 응답은 건너뛴다. 붙여넣기의 시작·끝은 요청 경계를 넘어 추적하고 Ctrl+J는 작성기 개행으로 처리한다. Remote Direct에서 명시적인 clear를 제출하거나 Ctrl+L을 보내면 호스트는 성공한 해당 쓰기의 PTY 세대·시각과 초안 폐기 여부를 데스크톱에 전달한다. Remote 탐색도 같은 표시를 읽는다. 재연결 전에 작성 중이던 줄과 미확인 키 편집은 다음 입력 경계까지 제출 판정에서 제외한다.


#### 출력 기반 메시지 추출 (Codex 대화 · Claude recap)

`statusMessage`(=`activityMessage`)는 타이틀뿐 아니라 TerminalView 의 16KB rolling 출력 버퍼에서 직접 추출한 텍스트로도 채워진다. 추출기는 모두 `activity-detection.ts` 에 있으며 TerminalView 의 출력 콜백에서 현재 activity 분기에 따라 호출된다. Codex 분기는 `detectCodexConversationMessageFromOutput` 로 assistant bullet(`• …`) 라인을 골라 surfacing 하고, `nextCodexMessage && current.activityMessage !== nextCodexMessage` dedup 으로 같은 메시지 재기록을 막는다. 이 출력 기반 문자열은 activity 상태 계산과 알림 문맥에 남지만 마지막 입력 표시에는 사용하지 않는다. `perPane`의 둘째 줄과 `workspaceLatest`의 workspace 입력 줄은 입력 경로가 기록한 마지막 제출 입력만 사용하므로 assistant 스트리밍 토큰이 selector 문구를 갱신하지 않는다([ADR-0194](../adr/0194-workspace-pane-last-input-second-line.md)).

Claude 분기는 unfocused 세션 복귀 시(또는 `/recap`) 스크롤백에 출력되는 한 줄 요약을 `detectClaudeRecapFromOutput` 로 추출한다. 시그니처는 `※ recap: <요약> (disable recaps in /config)` — `※` 는 U+203B(REFERENCE MARK). 요약의 끝은 **명시적 종료자가 있어야만** 인정한다: 접미 힌트(`(disable recaps in /config)`) 또는 박스 드로잉 라인(`─` 3회+ 연속). EOF 폴백은 의도적으로 없다 — 스트리밍 중 잘린 미완성 recap 이 surfacing 되는 것을 막는 게이트다(#306 리뷰). recap 은 alt-screen 에서 CUP/CUF 커서 이스케이프로 여러 행에 wrap 되어 그려지므로, 단순 SGR 제거가 아니라 `stripAnsi`(CUP→`\n`, CUF(N)→N 칸 공백)로 정규화한 뒤 공백 런을 한 칸으로 접어 원래 한 줄로 복원한다. 버퍼에 여러 recap 이 누적되면 **마지막(최신)** 것을 취한다. surfacing 은 Codex 대화 메시지와 동일하게 `activityMessage` 경유이며(`ClaudeActivityHandler.computeStatusMessage` 의 `bullet` 경로), 공통 작업 상태가 입력 대기인 동안에는 recap 으로 덮어쓰지 않는다. 별도 notification 은 발생시키지 않는다.

#### 세션 리미트 자동 복귀 (Claude, issue #312)

Claude Code 가 세션 리미트에 걸리면 스크롤백에 `⎿  You've hit your session limit · resets 1:50pm (Asia/Seoul)` 배너를 출력한다. TerminalView 의 Claude 분기는 같은 16KB rolling 버퍼에서 `detectClaudeSessionLimitFromOutput`(`claude-session-limit.ts`, 순수 모듈)로 이 배너를 감지하고, `computeSessionLimitResumeAt` 으로 **다음 reset 시각 + 대기 시간**(UTC epoch)을 계산해 타이머를 예약한다. 시각 파싱은 12시간제 am/pm + 선택적 IANA 타임존(`(Asia/Seoul)`)을 지원하며, 타임존이 없거나 무효하면 로컬 타임존으로 해석한다. reset 시각이 이미 지난 경우 다음 날로 롤오버하되, **10분 grace** 이내로 막 지난 경우는 "오늘 이미 해제됨"으로 보고 즉시(또는 남은 delay 만큼만 기다려) 복귀한다.

타이머 발화 시 설정된 복귀 문구(기본 `"go on"`)를 PTY 에 쓰고, **150ms 후 단독 `\r`(CR)** 로 제출한다 — Claude Code TUI 에서 `\n` 은 줄바꿈만 발생하기 때문. 중복 발화 방지는 두 가지: 같은 reset 시각 키(`"13:50|Asia/Seoul"`)로 타이머가 이미 pending 이면 skip, 발화 직후 버퍼에 남은 배너 잔여물이 다음 날 타이머를 재예약하지 않도록 같은 키는 6시간 동안 재무장 금지. 예약/발화 시 각각 notification 을 발행한다. 설정은 `claude.sessionLimitAutoResume`/`sessionLimitResumeDelaySeconds`/`sessionLimitResumeMessage`([api-contracts.md](./api-contracts.md) Claude Code 설정).

### outputActive 감지 (워크스페이스 상태 관리 원칙)

`outputActive`는 PTY 바이트 볼륨과 DEC 2026 프레임 검출만 소비한다. OSC 133 명령 실행과 앱 작업 타이틀은 작업 관측에만 사용하며 출력 활동 타이머를 켜거나 끄지 않는다. 종료 뒤 잔여 출력 신호는 기존 2초 해제로 끝나며 종료 아이콘을 덮거나 별도 배지를 만들지 않는다.

#### 설계 원칙

- **프론트엔드가 단일 소스**: `outputActive`는 Zustand store(`terminal-store`)에서만 관리한다. 백엔드 `TerminalSummaryResponse`에 `outputActive`를 포함하지 않는다.
- **DEC 2026은 TUI 전용 신호**: 일반 셸 명령(`ls`, `pytest` 등)은 DEC 2026h를 사용하지 않으므로 이 경로로 감지되지 않는다. 셸 명령의 running 상태는 OSC 133 C/D가 담당한다.
- **출력의 "유무" 기반 판단 금지 — "양" 기반은 허용**([ADR-0147](../adr/0147-output-volume-activity-and-app-declared-idle.md) 로 경계 정정): `output_buffer.last_output_at` 같은 "PTY에 뭐라도 출력되면 active" 방식은 셸 프롬프트 리드로에 false positive 를 내므로 여전히 금지다. 배제해야 하는 대상(프롬프트 리드로·포커스 리드로·키 에코)은 이벤트당 상한이 있는 양이므로, **사람의 타이핑이 도달할 수 없는 높이의 누적 바이트 임계**는 셋 다 걸러내면서 빌드 로그·테스트 출력·스트리밍 응답을 잡는다. 임계 없는 유무 판정과 임계 있는 볼륨 판정을 같은 것으로 취급하지 않는다.
- **볼륨은 앱 협조 없이 출력 활동을 관측하는 신호**다. 작업 경계의 증거로 승격하지 않는다.
- **빈도 기반 감지 (Burst Detection)**: 단일 DEC 2026h 이벤트만으로는 활성으로 판정하지 않는다. 포커스 리드로(DEC 1004 → `\x1b[I]` → 앱이 1회 리드로)나 키 입력 에코(키스트로크 → 앱이 1회 리드로)는 모두 1회성이다. **`windowMs`(기본 2초) 내에 `threshold`(기본 6회) 이상의 DEC 2026h가 감지되어야** 이벤트를 발행한다. neovim 편집처럼 초당 수십 프레임을 그리는 작업은 임계값을 즉시 넘는다. 반대로 **프레임 주기가 느린 앱은 이 경로로 잡히지 않는다** — Claude Code 2.1.228 의 타이틀 스피너는 960ms 주기라 2초 창에 두 장뿐이다. 그 사각은 볼륨 경로가 덮는다.
- **볼륨 기반 감지**: `volumeWindowMs`(기본 2초) 내 누적 PTY 출력 바이트가 `volumeThresholdBytes`(기본 64KiB, 즉 지속 ~32KiB/s)를 넘으면 발행한다. 하한은 4KiB 로 clamp 되어 유무 판정으로 퇴화할 수 없다. 검출은 PTY 콜백의 뜨거운 경로에 있으므로 청크당 누적 덧셈 + `Instant` 비교뿐이고 바이트를 다시 훑지 않는다.
- **두 검출기는 독립적으로 평가한다**: 한 청크가 프레임 마커와 대량 출력을 함께 실을 수 있고, 볼륨 윈도 합은 모든 바이트를 봐야 의미가 있으므로 `else` 로 묶지 않는다. 둘 중 하나만 걸려도 같은 이벤트가 나가고, 프론트의 2초 타이머는 어느 쪽으로든 유지된다.
- **Throttle**: 임계값 충족 후에도 이벤트는 `throttleMs`(기본 1초)로 throttle하여 이벤트 폭주를 방지한다. 두 검출기는 이 **값**만 공유하고 throttle 카운터는 각자 가지므로, 터미널당 실제 상한은 `throttleMs` 당 2개(프레임 1 + 볼륨 1)다.
- 이 파라미터는 모두 `settings.json`의 `terminal.outputActivityBurst` 섹션에서 조정한다.
- **타이머 리셋**: 프론트엔드에서 이벤트 수신 시 `outputActive=true`로 설정하고, 2초간 새 이벤트가 없으면 `false`로 리셋한다.

#### Codex 턴 기록과 출력 활동의 분리

[ADR-0355](../adr/0355-agent-hook-results-and-clear-drafts.md)·[ADR-0356](../adr/0356-grok-hook-task-state-and-safe-clear.md): Claude·Codex·Grok의 작업 미확인은 출력 활동으로 모래시계가 되지 않는다. `CommandStatus.outputActivityFallback=false`를 Desktop·Remote가 함께 사용하고 원시 `outputActive`는 진단에 보존한다. 셸의 기존 출력 fallback은 유지한다. Codex 종료 훅의 결과가 없으면 같은 generation·sessionId·turnId의 현재 rollout 결과만 선택 함수에서 보완한다. `HookStateSnapshot.turnId`는 registry task 카운터가 아니라 CLI 이벤트의 턴 식별자다. 식별자가 없거나 다른 턴·대화·미확인 기록이면 결과를 합성하지 않는다.

Grok도 별도의 `grok` 훅 provider와 `grok.stateDetection`을 사용한다. helper는 camelCase 세션·턴 식별자를 공통 모델로 변환하고, Claude 호환 경로로 들어온 Grok payload는 전송하지 않는다. `Stop`은 blocking gate라 phase를 종료로 바꾸지 않는다. 훅 모드에서는 `subscribeAgentSessionStates`가 title의 확정 여부와 무관하게 1초마다 정확히 귀속된 Grok 기록을 읽어 `terminalStore.grokTurn`에 저장한다. `AgentSessionState.turnId`는 `turn_completed.prompt_id`이며 파일 내부 session ID도 귀속 ID와 일치해야 한다. `withGrokTurnResult`는 현재 generation·session ID·훅 `promptId`가 모두 같은 완료 기록만 표시의 ended·결과·완료 알림으로 결합한다. 원시 훅과 기록은 변경하지 않으며 명시적 실패·중단은 성공으로 덮지 않는다. 세대·앱·세션 교체는 기록을 폐기하고, 다른 턴·식별자 없는 기록은 현재 작업을 끝내지 않는다.

기록이 보완한 종료는 원시 훅보다 표시 알림 번호를 앞서게 할 수 있다. 공통 알림 발행자는 source·task ID·알림 번호로 중복을 판정하고 현재 state와 일치하는 waiting·ended 알림만 발행한다. 다음 턴을 처음 관측한 상태가 waiting·ended여도 이전 턴과 번호가 같다는 이유로 생략하지 않으며, idle·running에 상속된 과거 알림은 다시 발행하지 않는다.

Grok의 세션 범위 `PreCompact`·`PostCompact`에 `promptId`가 없으면 레지스트리의 이전 turn ID를 해제한다. 압축 중에 예전 턴의 완료 기록을 결합하지 않으며, 이후 식별자가 있는 턴 이벤트가 도착하면 다시 결합한다.

Grok 1.0.70의 `/clear`는 이전 대화를 같은 PID의 `active_sessions.json`에 남긴다. 이때는 현재 대화가 유일하지 않아 훅과 기록 조회가 보류되며 기존 감지를 사용한다. 모델 응답 시작 전 취소가 종료 훅·완료 기록을 남기지 않으면 중단을 확정할 근거가 없으므로 결과를 합성하지 않는다. 이 제한과 후속 foreground 귀속 설계는 [#1252](https://github.com/kochul2000/laymux/issues/1252)에서 추적한다.

[ADR-0248](../adr/0248-codex-turn-lifecycle-activity.md)에 따라 `get_codex_turn_states`는 기존 pane→프로세스→TUI 대화 식별 경로를 재사용한다. PTY generation을 조회 전후 검사하고, 해당 프로세스의 현재 대화 선택 로그 ID·session ID에 귀속된 rollout만 읽는다. 복원 전용 fallback과 중복 귀속은 작업 상태 근거로 사용하지 않는다. 새 빈 세션은 idle, 파일 경로·읽기·형식을 확인하지 못하면 unknown이다.

`commands/codex_session/turns`가 소유하는 reader는 최초 마지막 1 MiB와 이후 추가된 바이트를 회당 최대 1 MiB 읽는다. 마지막 64바이트 anchor로 축소·경계 내용 변경을 감지해 다시 시드하며, 불완전한 줄·미처리 backlog·잘못된 lifecycle은 이전 성공 상태를 유지하지 않는다. 현재 턴 ID에 맞는 `task_started`/`task_complete`/`turn_aborted`를 running/completed/failed/interrupted로 해석한다. 종료의 error가 있으면 failed이며 다른 턴의 종료는 무시한다. 같은 세션에서도 새로운 시작이 이후 상태를 결정한다. Windows native/Linux는 일반 파일 I/O, WSL은 기존 guest 경로 변환을 쓰며 SQLite는 bundled Linux probe가 계속 소유한다. reader 캐시의 leaf mutex는 AppState 락과 겹치지 않는다.

#### 진입과 긴 주기의 상태 복구

[ADR-0358](../adr/0358-agent-task-state-entry-and-periodic-recovery.md)에 따라 `task-state-recovery`가 workspace 전환·pane 포커스·PTY 준비·문서 foreground 복귀에서 `task-state-refresh`에 재조회 수요를 보낸다. workspace/pane 전환 소유자는 같은 대상 재선택도 요청하므로 Remote focus도 같은 경로를 쓴다. [ADR-0360](../adr/0360-unknown-activity-and-event-recovery.md)에 따라 60초 전체 sweep은 없으며 최초 복구·foreground 복귀는 현재 workspace만 조회한다. 기존 Codex 턴·Claude/Grok 기록·선택된 훅 구독자는 대기 타이머를 앞당기며, 이미 진행 중이면 완료 직후 한 번 더 조회한다. Claude/Grok은 요청된 대상의 title 확정 상태도 기록으로 다시 확인하되 모달 대기와 조회 중 새 title·입력·세대 전이는 보존한다. 상태나 근거를 영속하지 않고 입력·resize를 보내지 않는다.

Codex 턴 조회에 한해 프로세스 선택 키가 없으면 현재 세대의 관리된 live OSC 제목 식별자와 실제 프로세스의 Codex 홈 안의 유일한 최상위 rollout 헤더를 대조한다. 훅 메모리가 없는 GUI 재부착에서도 동일하게 적용하며 heuristic 모드도 포함한다. backend는 `title:<generation>:<revision>` 선택 키를 발급하고 session ID와 함께 source를 구성한다. 제목 revision·세대를 파일 I/O 전후 대조하며 중복 파일·축약 충돌·보조 스레드·손상·다른 대화는 거부한다. 제목의 Ready·출력 정지로 작업 상태를 만들지 않고 기존 reader로 실제 턴 기록만 읽는다. 이 경로는 앞 절의 프로세스 선택 전용 규칙을 보완하며, 일반/종료 checkpoint의 복원점 귀속에는 적용하지 않는다.

프로세스 선택 조회는 `SelectionProbe`로 증거 부재(`Missing`)와 명시적 차단(`Blocked`)을 구분한다. 미완료 전환·종료 loop·복수 최상위 후보·검증 거부는 이전 제목으로 복구하지 않는다. 진입 수요의 대상이 삭제되거나 Claude/Grok을 종료하거나 PTY 준비를 잃으면 보류 요청을 버려 나머지 pane의 정상 1초 폴링을 유지한다.

#### Claude·Grok 세션 기록의 작업 상태

[ADR-0321](../adr/0321-agent-session-record-fills-unconfirmed-task.md)에 따라 휴리스틱 작업이 확정되지 않은 Claude·Grok pane은 `get_agent_session_states`로 에이전트가 자기 세션 파일에 남긴 상태를 읽는다. 확정되지 않음은 관찰 없음, unknown, stale, 만료를 뜻하고, 세션 기록이 마지막으로 쓴 작업도 포함한다. 프론트 `agent-session-subscription`은 대상이 있을 때만 1초마다 한 요청을 보낸다. 응답은 요청 이후 generation·task epoch·입력·앱·작업 sequence가 그대로일 때만 반영한다. WSL 표시 조회는 대상 worker가 확보한 세대별 귀속을 메모리에서 읽으며 새 게스트 실행을 시작하지 않는다. Claude와 Grok은 같은 귀속 관측을 사용하고 실제 기록 파일은 조회마다 읽는다(§13.4 "WSL 게스트 관측 공유", [ADR-0335](../adr/0335-shared-wsl-guest-observations.md)).

[ADR-0340](../adr/0340-claude-transcript-turn-result.md)에 따라 Claude 작업의 종료 결과는 대화 기록(`<설정 루트>/projects/*/<sessionId>.jsonl`)에서 채운다. 프론트 `claude-turn-result-subscription`은 휴리스틱 작업과 훅 작업이 각각 새 키(`source`·`taskId`)로 진행 중이 되면 `begin_claude_turns`로 그 시점의 파일 길이를 기준점으로 잡는다. 그 작업이 결과 없이 끝나면 종료 후 10초 동안 1초마다 `get_claude_turn_results`를 묻는다. Rust는 기준점 이후의 완결된 줄만 이어 읽고, 판정 필드(`type`·`subtype`·`uuid`·`parentUuid`·`isSidechain`·`isApiErrorMessage`·`interruptedMessageId`) 외의 대화 내용은 보관하지 않는다. 경계(`turn_duration`, `interruptedMessageId`가 있는 중단 표지)가 하나이고 그 뒤에 assistant 기록이 없을 때만 `success`(parentUuid 사슬의 첫 assistant가 API 오류면 `failure`)·`interrupted`를 낸다. 경계가 없으면 `pending`, 그 밖은 `unknown`이다. 결과는 `TerminalInstance.claudeTurns`(출처별 원시값)에 두고 `selectDetectedTask`만 같은 키의 결과 없는 종료에 합친다. 응답은 generation·task epoch·마지막 입력 시각·해당 출처 작업의 `source`·`taskId`·sequence가 그대로일 때만 반영한다. 종료 알림은 결과를 읽는 중이면 결과 문구 없이 `Claude: 종료`로 한 번 내고, 늦은 결과로 다시 알리지 않는다.

- Claude: 기존 pid 귀속이 읽는 `~/.claude/sessions/<pid>.json`의 `status`(`busy`→running, `idle`, `waiting`). waiting은 프론트가 쓰지 않는다.
- Grok: 귀속된 세션 디렉터리의 `updates.jsonl` 끝 1 MiB에서 마지막 턴 경계. 사용자 메시지(`user_message_chunk`)는 running, `turn_completed`는 ended(`end_turn` success, `cancelled` interrupted)다. 경계가 없는 전체 파일은 idle, 잘린 끝·읽을 수 없는 줄은 결과에서 뺀다.

재부착 뒤 title을 받지 못한 대기 Claude, 턴 끝을 title로 알리지 않는 Grok, 훅이 만료된 pane이 이 경로로 확정된다. title이나 입력이 관찰하면 그 관찰이 상태를 넘겨받는다.

Codex `/review`는 하위 턴의 시작과 부모 턴의 완료를 같은 rollout에 기록할 수 있다([ADR-0249](../adr/0249-codex-review-parent-turn-boundaries.md)). Legacy의 `entered_review_mode`/`exited_review_mode`, Paginated의 `item_completed` 내 `EnteredReviewMode`/`ExitedReviewMode`는 부모 turn_id로 running을 복원한다. 리뷰 종료 경계만으로 성공을 만들지 않고 뒤따르는 부모 완료·오류·중단을 기다린다. 초기 읽기에서 진입 경계가 빠졌어도 종료 경계로 복원하며, 이후 일반 턴의 다른 ID 종료 방어는 유지한다.

`useSyncEvents`가 `subscribeCodexTurnStates`를 시작한다. 한 번에 한 요청을 보내고 응답 후 1초 뒤 다시 조회한다. [ADR-0406](../adr/0406-idle-codex-turn-poll.md)에 따라 모든 대상에서 확인된 유휴·종료 기록이 연속 네 번 유지되면 간격을 3초로 늘린다. 새 입력, 대상 변경, 출력 활성화, 표시 관측 만료, 실행·대기 훅과 명시적 확인은 느린 타이머를 앞당긴다. 같은 유휴 턴과 검증 시각까지 같은 훅의 중복 쓰기를 생략하고 변경된 입력, 지연 복구와 훅 우선순위는 계속 판정한다. 6초 지연·오류·불완전 기록은 마지막 유효 작업과 알림 이력을 보존한 지연 관측을 전달한다. pane generation·앱 epoch·제출 입력이 요청 시작 때와 다르면 늦은 응답을 버린다. 새 입력은 재조회를 유도하지만 /status 같은 로컬 명령을 새 턴으로 합성하지 않는다. source는 generation·selectionKey·sessionId, taskId는 turnId이며 새 source의 종료·입력 대기는 무알림 복원이다. /review 부모 턴 처리는 Rust reader의 ADR-0249 계약을 유지한다. 백엔드는 대상 worker의 귀속·진단을 메모리에서 읽고 rollout만 매번 읽는다([ADR-0362](../adr/0362-hook-driven-activity-fallback.md)). 새 실행·대화 변경은 대상 관측을 요청한다. 표시 조회의 캐시 부재·만료는 프로세스 스캔을 시작하지 않는다.

WSL Codex 턴 표시 조회는 요청 하나에서 같은 Codex 홈의 rollout 파일 목록을 최초 검색 때 한 번만 열거한다. 제목 접두어·세션 ID·턴 경로 검색은 같은 목록과 열거 오류를 공유한다. 중복 후보를 거부하고 파일 헤더와 턴 내용은 다시 읽는다. 요청이 끝나면 목록을 버리며 다음 조회, 세션 저장, 종료 확인에는 재사용하지 않는다.

[ADR-0255](../adr/0255-codex-delayed-observation-recovery.md)에 따라 6초는 지연 관측의 기준이며 정상 응답의 폐기 기한이 아니다. 응답이 늦어도 기존 실행 범위 검사를 통과하면 반영한다. 6초보다 느린 조회가 연속되어도 이전 완료에 고정되지 않으며, 요청을 겹치지 않고 응답 후 다음 조회를 예약한다.

#### 데이터 흐름 (PTY 콜백의 두 검출기)

```
[앱: Claude Code / neovim / 셸 명령]
  │  프레임: \x1b[?2026h → 콘텐츠 → \x1b[?2026l   (내는 앱만)
  │  그리고/또는 그냥 대량 바이트
  ▼
[Rust PTY 콜백 — 한 청크에 둘 다 평가]
  │  ① MarkerTailScanner 로 \x1b[?2026h 스캔 (경계 분할 대응)
  │     → burst_count++ (windowMs 윈도우) → count ≥ threshold(6)?
  │  ② volume_detector.record_bytes(data.len())
  │     → window_bytes += len (volumeWindowMs) → ≥ volumeThresholdBytes(64KiB)?
  │  ①∥② 참 + throttleMs 경과 → app.emit("terminal-output-activity")
  ▼
[Frontend: useSyncEvents]
  │  outputActive=true + 2초 타이머 리셋
  ▼
[computeCommandStatus]
  │  outputActive=true → 작업 미확인일 때 단일 모래시계 표시 (내부 작업 상태 불변)
```

#### False Positive 방지

| 상황                            | DEC 2026h 횟수     | 윈도 바이트     | 결과                              |
| ------------------------------- | ------------------ | --------------- | --------------------------------- |
| 포커스 전환 (DEC 1004 → 리드로) | 1회                | 프레임 1장      | 무시 (양쪽 임계 미달)             |
| 키 입력 에코 (타이핑)           | 키당 1회           | 키당 프레임 1장 | 무시 (2초 내 6회·64KiB 모두 미달) |
| 셸 프롬프트 리드로              | 0회                | 수백 B          | 무시 (볼륨 임계 미달)             |
| neovim 화면 갱신                | 수십 회/초         | —               | 출력 활동 (프레임 임계 즉시 충족) |
| Claude 응답 생성                | 프레임 주기에 따라 | 수십~수백 KiB   | 출력 활동 (볼륨 임계 충족)        |
| 빌드/테스트 로그 플러드         | 0회                | MiB 급          | 출력 활동 (볼륨 임계 충족)        |

> **볼륨 열은 미실측 추정이다.** 프레임 열은 기존 구현에서 확인된 값이지만, 볼륨 임계(2초/64KiB)와 "프레임 한 장·프롬프트 한 줄이 임계에 못 미친다"는 판단은 계산으로 정한 것이고 `scripts/bench/` 플러드 벤치로 재지 않았다([ADR-0147](../adr/0147-output-volume-activity-and-app-declared-idle.md) Consequences 의 재검토 조건). 특히 **최대화된 pane 에서 셀마다 SGR 를 다시 내는 alt-screen 전체 리페인트 한 장은 수십 KiB** 가 될 수 있어, `less`·`lazygit` 처럼 사용자 조작마다 뷰포트를 다시 그리는 앱은 2초에 두세 장으로 임계를 넘길 여지가 있다. 출력 활동 신호는 리페인트에도 켜질 수 있지만 내부 작업 상태와 알림을 바꾸지 않는다. 작업 미확인에서는 그 신호가 표시 모래시계가 될 수 있다. 비통합 셸·미지원 TUI의 출력 기반 절전 예외에는 이 비용이 남는다.

### 인터랙티브 앱 인식 — 프로세스 트리 liveness ([ADR-0009](../adr/0009-process-tree-interactive-app-liveness.md))

Claude Code·Codex 가 실행 중인지의 **권위는 PTY 자식 프로세스 트리**다. 타이틀(`Claude Code`/`OpenAI Codex` 배너·스피너)과 인메모리 캐시(`known_{claude,codex}_terminals`)는 앱 식별·작업/유휴·메시지 추출의 보조 신호일 뿐, "살아있는가/종료됐는가"의 최종 판정은 프로세스 트리가 한다.

`detect_terminal_state`는 프로세스의 `Running(app)`을 출력 스캔보다 먼저 적용한다. 출력 버퍼가 없거나 빈 재부착도 이 판정을 건너뛰지 않으며, ring에 남은 다른 앱의 제목보다 현재 프로세스가 우선한다([ADR-0359](../adr/0359-agent-reconcile-requires-exit-evidence.md)). control 경로는 기존처럼 이 판정 전후에 authoritative ring·registry 건강성을 검사한다.

[ADR-0360](../adr/0360-unknown-activity-and-event-recovery.md)에 따라 버퍼 누락·빈 출력·읽기 실패·OSC lifecycle 부재는 `Unknown`이다. OSC 133 A/B/D가 마지막 C보다 뒤일 때만 `Shell`, C가 마지막이면 `Running`이다. 신선한 `NoneAlive`는 과거 배너·grace를 우회하며 프로세스 부재 자체는 셸 판정 근거가 아니다. 현재 직접 앱 제목은 SSH·node shim처럼 로컬 이름으로 보이지 않는 앱의 기존 fallback으로 유지하되, 그 제목 뒤 OSC 133 A/B의 새 프롬프트나 바깥 명령의 D가 있으면 stale로 처리한다. 제목 뒤 시작된 자식 C와 대응 D는 상쇄해 직접 제목을 무효화하지 않는다. UI의 미설정도 `unknown`으로 표시하고 자동 CWD·MCP shell 실행·clear는 미확인 입력을 거절한다.

- **오라클(3-state `PtyAppLiveness`)**: `process_tree::interactive_app_in_pty(state, terminal_id)` 가 PTY `child_pid` 의 자손 트리를 BFS 로 훑어 `claude.exe`/`codex.exe`(Linux: `claude`/`codex`)를 찾는다. `Running(app)`(가장 얕은 매치 = 포그라운드 앱) / `NoneAlive`(PID·스냅샷 성공 + 앱 없음 = 권위 있는 부재) / `Unknown`(PID 없음·serial·스냅샷 실패 = 신호 없음). 전역 스냅샷은 1초 TTL 로 캐시해 스피너 틱마다의 재열거를 막는다(종료 판정만 fresh 우회).
- **양성 권위**: `is_{claude,codex}_terminal_from_buffer` 는 오라클이 `Running(해당 앱)` 이면 타이틀/버퍼와 무관하게 `true` + 캐시 갱신. 긴 세션에서 시작 배너가 16KB 창 밖으로 밀려나고 타이틀이 스피너뿐이어도 인식이 유지된다.
- **음성 권위**: `NoneAlive`(또는 다른 앱 `Running`)는 stale 휴리스틱을 이긴다 — 캐시를 비우고 즉시 `false`, 버퍼-스캔의 배너 재고정을 건너뛴다. 이게 없으면 OSC exit title 없이 죽은 경우(SIGKILL·콜백 드롭) 16KB 의 stale 배너가 스크롤아웃까지 앱을 재고정한다. `Unknown` 만 타이틀/버퍼 휴리스틱으로 폴백한다.
- **false-exit 억제**: PTY 콜백의 타이틀 상태머신이 "비-앱 타이틀 → 종료"로 판정해도, 오라클(fresh)이 같은 앱의 `Running`이거나 `Unknown`·`Ambiguous`이면 그 종료를 보류한다([ADR-0360](../adr/0360-unknown-activity-and-event-recovery.md)). `claude_detected`·캐시·grace window·`claude_was_working`을 보존하고 종료 정리에서 Codex live 제목을 지우지 않는다. 실제 OSC 식별자 변경은 기존 계약대로 반영하고 `interactiveAppExited`·허위 작업 완료를 발행하지 않는다. 확인된 프로세스 부재/다른 앱 handover만 제목 유래 종료 정리를 허용한다. frontend의 자식 명령 종료 코드도 에이전트를 shell로 강등하지 않는다.

인메모리 캐시는 영속화하지 않는다 — 앱 완전 재시작 시 PTY 가 죽어 감지 대상이 없고, webview 리로드 시 백엔드 `AppState`(캐시·버퍼·PTY)가 그대로 살아남기 때문.

#### WSL pane — 게스트 프로브가 권위 ([ADR-0134](../adr/0134-wsl-guest-interactive-app-liveness.md))

위 오라클은 호스트 프로세스 열거가 PTY 자손을 전부 본다는 전제 위에 선다. WSL pane 에서는 PTY 자식이 `wsl.exe` 이고 에이전트는 게스트 VM 안의 리눅스 프로세스라 Windows 스냅샷에 없다 — 호스트 트리는 이 pane 을 판정할 자격이 없다.

- **도메인 분기**: `PtyHandle.wsl_backed`(spawn 시점 `is_wsl_command` 결과)가 참이면 `app_in_pty` 는 호스트 스냅샷을 열지 않고 `wsl_liveness::liveness()` 의 판정을 그대로 반환한다.
- **게스트 프로브**: `wsl_liveness::refresh_selected()`는 선택된 대상의 distribution에서 `/proc`을 관측한다. 워커의 대상 검사 또는 명시적 제어 확인이 호출하며 PTY 콜백은 캐시만 읽는다. 같은 domain의 대상은 한 번에 읽고 그 대상만 갱신한다. `comm`·부모 PID는 shell builtin으로 읽어 PID마다 `cat`·`sed`를 실행하지 않는다.
- **freshness 비대칭**: 생존 positive는 20초, negative는 8초까지만 권위가 있다. 이후 둘 다 Unknown이다. 프로브 실패·distribution 미해결·동일 depth 경합·귀속 불가 에이전트(`U` 행)는 선택된 대상의 권위를 제거한다. 캐시 만료만으로 검사하거나 shell을 확정하지 않는다. 검증된 같은 root의 실제 훅은 별도 positive 증거다.
- **종료 판정도 같은 판정을 읽는다**: WSL pane 의 종료는 게스트 프로브가 소유하고, 억제가 틀렸으면 reconcile 워커가 정정한다([ADR-0135](../adr/0135-activity-reconcile-backend-diff-push.md) 4-2, ADR-0134 3-1 대체). 억제가 없으면 살아있는 에이전트에 대한 타이틀 유래 종료가 프론트를 `shell` 로 하드 오버라이드하고, 백엔드는 계속 `Claude` 여서 diff 가 침묵한다.
- **판정은 `(terminal_id, PTY generation)` 키**: Restart View 등으로 같은 id 에 새 PTY 가 붙으면 이전 세대 판정은 `Unknown`. 세션 종료 시 `wsl_liveness::forget()` 으로 항목을 지워 in-flight 패스가 되살리지 못하게 한다.
- **패스 전체 예산 + distribution 별 독립 타임아웃 + 시작 순서 회전**: 패스는 `WSL_LIVENESS_PASS_BUDGET`(4초) 안에 끝난다 — 기본 distro 해석과 모든 distribution 프로브가 이 예산을 나눠 쓰고, 개별 프로브는 자기 타임아웃과 남은 예산 중 작은 쪽을 받는다. 예산이 바닥나면 남은 distribution 은 판정 없이 건너뛰고 그 수를 로그로 남긴다(늦게 발행하면 모든 pane 의 판정이 함께 늙는다). 개별 타임아웃이 있어야 앞 distribution 하나의 장애가 뒤를 굶기지 않고, 회전이 있어야 밀리는 distribution 이 고정되지 않는다([ADR-0136](../adr/0136-activity-derivation-stamp-and-scoped-exit.md) 3).
- distribution 해석·검증(`is_safe_distro_name`)·실행 plumbing 은 `wsl_probe` 가 소유하고 세션 귀속 프로브(`commands/wsl_agent_session`)와 공유한다. 두 프로브는 `wsl_probe/agent-role.sh`의 역할 판정도 공유한다. Claude의 첫 실행 인자가 정확히 `--chrome-native-host`([ADR-0253](../adr/0253-wsl-claude-chrome-helper-role.md)) 또는 `daemon`([ADR-0287](../adr/0287-wsl-claude-daemon-process-role.md))이면 대화 후보에서 제외한다. Codex의 `app-server`도 같은 경로로 제외한다([ADR-0280](../adr/0280-codex-app-server-process-role.md)). argv를 읽지 못하거나 알려진 역할과 다르면 후보를 유지한다. helper의 PID·PPID와 실제 대화 자손은 보존하며 helper만 남으면 대화 실행 중 판정을 유지하지 않는다. 더 얕은 Claude daemon이 실제 Codex를 가려 훅 연결을 거부하게 해서는 안 된다.
- 세션 귀속 스캔과 Codex 진단은 `wsl_probe::snapshot`의 공유 run으로 실행한다. 대상 워커와 명시적 제어는 `StartedAfter`를 사용하고 표시 구독은 저장된 결과만 읽는다. liveness 스크립트는 조상 귀속·`U` 행의 의미가 달라 별도로 실행하며 전체 4초 예산을 유지한다. 워커는 한 번에 한 domain만 선택한다.

#### 대상별 재판정과 분산 fallback ([ADR-0362](../adr/0362-hook-driven-activity-fallback.md))
훅의 producer와 실제 TUI owner는 구분한다. 최초 귀속은 실제 PTY 아래의 TUI PID/생성 식별자로 검증하며, 공유 app-server가 보낸 이벤트에는 그 TUI가 조상으로 없을 수 있다. 이 경우 같은 producer의 새 이벤트로 작업 상태는 갱신하되 TUI 생존 확인 시각은 연장하지 않는다. 공유 서버의 독립 생존만으로 shell을 agent로 승격하거나 입력을 허가하지 않는다. private server처럼 같은 TUI owner가 실제 조상에 있으면 동일 owner의 새 관측으로 재사용한다. owner 조상이 없는 공유 서버 경로는 저빈도 대상 생존 확인과 명시적 입력 전 확인을 유지한다.

훅의 프로세스 fingerprint는 PID·부모 PID와 생성 식별자다. Linux/WSL helper는 선택적인 `ancestors[].startTicks`(커널 생성 tick)을 전송한다. WSL 절대 생성 시각은 시간 보정으로 변할 수 있어 tick이 있으면 tick으로 비교한다. 최초 연결에서 실제 대상 PID/tick을 검증하며, 같은 root의 새 관측은 UI 감지 모드와 독립적으로 캐시를 갱신한다. legacy helper의 절대 생성 시각은 호환 경로로 수용하되 WSL의 안정된 tick 식별에는 helper 갱신이 필요하다.

명시적 진입/복구 요청은 판정값이 같아도 해당 대상만 재발행한다. 단순 시간 경과 fallback은 값/관측 revision이 바뀐 경우에만 발행한다. native 대상 검사는 세션 귀속용 캐시와 OSC 오라클의 짧은 캐시를 새 관측에 맞춰 초기 실행 직전의 negative가 후속 판정을 덮지 않게 한다.

[ADR-0362](../adr/0362-hook-driven-activity-fallback.md)에 따라 1초 턴/기록 조회와 2초 훅 조회는 프로세스 스캔을 시작하지 않는다. 실제 기록 파일은 계속 읽되 프로세스 귀속·WSL 진단은 대상 worker가 확보한 결과를 사용한다. 일반 저장 캐시는 180초 동안 남으며, 검증된 같은 root가 새 훅을 보내는 동안에는 그 root의 귀속 metadata를 계속 사용할 수 있다. 저장 수명은 제어용 신선도와 무관하고 원래 관측 시각을 갱신하지 않는다. WSL은 terminal별 세대를 포함한 최신 관측(실패 포함)을 선택하며 일부 대상의 갱신은 다른 대상의 결과를 새 것으로 만들지 않는다. 저장·종료·입력 정리의 `StartedAfter`는 표시 캐시를 사용하지 않는다. 기본 WSL 배포판은 Windows Lxss registry에서 읽어 60초마다 `wsl.exe --list`를 실행하지 않는다.

이벤트 경로는 타이틀이 올 때만 말할 수 있고, 프롬프트에 멈춘 인터랙티브 앱은 타이틀을 내지 않는다. 그래서 놓친 분류를 되돌릴 주체가 필요하다 — 마운트 1회 동기화(위 ADR-0009 항목)는 `activity` 미설정 인스턴스만 채우므로 그 역할을 못 한다.

- **대상별 `activity_reconcile` 워커**([ADR-0362](../adr/0362-hook-driven-activity-fallback.md)): 250ms wakeup은 메모리의 세대·관측 revision·명령/앱 경계·요청 큐만 확인한다. 생성·새 앱/명령 경계·진입 요청을 같은 실행 호스트/배포판으로 합치고 한 번에 한 domain만 검사한다. domain 간 실제 검사 시작은 최소 2초 간격이며 따라잡기 루프는 없다. 새 실행·종료 의심·명시적 진입 요청이 저빈도 fallback보다 우선한다. 검증된 TUI owner PID/생성 식별자가 훅의 실제 조상 목록에도 있고 60초 안에 새 이벤트를 보냈으면 저빈도 fallback에서 제외한다. 나머지는 마지막 검사 뒤 120초 + domain의 결정적 0~30초 분산 시간에 검사한다. 선택된 대상만 `wsl_liveness::refresh_selected`와 새 귀속 관측을 수행하고 해당 activity를 계산한다. 제목 revision만 바뀐 경우에는 관측 보정만 수행하고 정상 훅 때문에 프로세스 스캔을 시작하지 않는다.
- **두 생산자의 판정은 파생 시점 stamp 로 순서화**한다([ADR-0136](../adr/0136-activity-derivation-stamp-and-scoped-exit.md)). PTY 콜백은 타이틀 판정 직전에, 워커는 스냅샷 직전에 `activity_order::next_activity_sequence()` 를 읽어 `activitySequence` 로 싣는다. 프론트는 pane 마다 적용한 stamp 를 기억하고 그보다 오래된 **activity** 만 무시한다 — 같은 이벤트의 title·메시지·출력 신호는 항상 적용된다. watermark 는 수락한 모든 판정에서 전진한다(값이 그대로여도).
- **PTY 세대가 교체된 pane 의 판정은 백엔드에서 폐기**: 워커가 스냅샷 전후로 세대를 읽어, 달라진 pane 은 diff 포함 여부와 무관하게 발행에서 빼고 발행 기록에서도 지운다(같은 앱으로 재시작하면 diff 가 침묵하므로 기록만 남으면 새 instance가 다른 activity 변경을 기다린다). 같은 pane 의 종료 전이도 건너뛴다 — teardown 이 이미 정리한다.
- **세대 확인 → 종료 정리 → 발행은 terminal catalog 락 아래 한 덩어리**: create(중복 검사·세대 예약)와 close(모든 id-keyed 정리)가 쓰는 그 락이 lifecycle 직렬화 지점이다. 확인 직후 시작된 close 와 교차하면 close 가 지운 exit marker 를 되살린다. 감지 sweep 은 이 구간 밖이다.
- **종료 전이 전체를 소유하되 `(terminal, app)` + 감지 epoch 단위**: `InteractiveApp{app}` → 그 앱 아님 으로 바뀐 pane 마다 exit marker 기록 + 그 앱을 가리키는 grace window 제거 + 그 앱의 known 캐시·PTY 콜백 감지 플래그 해제, Claude 가 종료했을 때만 `claude_was_working`/`claude_last_working_title`/`claude_message` 정리 + 메시지 소거 이벤트 발행. 앱 간 handover 도 첫 앱의 종료로 취급하지만 후임 세션의 상태는 건드리지 않는다. 같은 앱 재실행(Claude→Claude)은 이름으로 구분되지 않으므로 `PtyCallbackState.detection_epoch`(entry 마다 증가)를 판정과 함께 읽고, 정리 시점에 달라졌으면 정리 전체를 포기한다. 사라진 pane 은 제외(teardown 이 처리). 두 종료 경로(PTY 콜백 / 워커)는 `activity::apply_interactive_app_exit` 하나를 공유하며, 콜백은 epoch 가드 없이(`None`) 호출한다.
- **프론트(`useSyncEvents`)는 양방향으로 적용**한다. `interactiveApp → shell` 강등도 반영하고, 스토어에 없는 terminal_id 는 무시한다(제거된 pane 복원 금지).
- **60초 전량 재발행·3초 전체 생존 검사 없음**([ADR-0360](../adr/0360-unknown-activity-and-event-recovery.md), [ADR-0362](../adr/0362-hook-driven-activity-fallback.md)): 변경 또는 새 관측이 있는 대상만 발행한다. 부분 검사 뒤 미선택 pane의 발행 baseline·관측 revision을 유지하며 종료·교체된 세대만 버린다. 제목만으로 shell을 확정하지 않는다.
- **이벤트가 바뀐 pane만 보정**: OSC 0/2와 command/lifecycle 발행 뒤 `PtyCallbackState.activity_observation_sequence`를 `fetch_max`로 갱신한다. 워커는 관측 sequence를 읽은 뒤 자기 activity stamp를 받고, backend 값이 같아도 새 관측이 있으면 해당 pane만 한 번 발행한다. 따라서 backend가 shell/unknown을 이미 발행한 뒤 늦은 앱 제목이 UI를 바꿔도 다음 패스가 수렴한다. 관측 실패로 보류한 pane은 sequence를 소비하지 않아 정상 관측 뒤 보정하며, 세대 교체와 emit 실패는 기존 발행 기준과 함께 처리한다. command-status도 activitySequence로 순서화하되 metadata/task 경로는 별도로 처리한다. 기존 앱 내부의 다른 에이전트 명령은 앱 식별을 덮어쓰지 않는다.
- **관측 실패는 에이전트 종료가 아니다**([ADR-0359](../adr/0359-agent-reconcile-requires-exit-evidence.md)): 직전 Claude·Codex·Grok이 후보에서 사라졌어도 프로세스가 `Unknown`·`Ambiguous`이거나 같은 앱의 `Running`이면 해당 pane의 발행·종료 정리를 보류한다. 직전 diff 기준만 보존하고 이를 새 관측으로 보내지 않는다. Codex live 제목과 Claude 작업 문맥을 지우지 않으므로 다음 정상 조회가 기존 증거로 복구할 수 있다. 확인된 `NoneAlive`·다른 프로세스로의 handover는 기존 종료 정리를 수행한다. 삭제·PTY 세대 교체는 보존 대상이 아니며 작업 상태의 stale/unknown·훅 lease·clear 보호는 기존 관측 정책을 따른다. 장기 관측 실패 동안 마지막 앱 라벨이 남을 수 있다.
- 발행 기준에는 PTY generation을 함께 보관한다. 성공한 감지 뒤 보류·diff·종료 정리 전에 현재 generation과 다른 기준을 버리므로, 두 패스 사이의 Restart View도 이전 앱 기준을 새 pane에 넘기지 않는다. 한 패스 안의 교체는 기존 시작·끝 세대 대조로 차단한다.
- **실패한 패스는 발행하지 않는다**: 감지 에러는 "전부 shell" 이 아니라 패스 폐기. emit 실패는 발행 기록에서 되돌려 다음 패스가 재시도한다.

### 알림 레벨별 색상

| 레벨          | 색상   |
| ------------- | ------ |
| `error`       | 빨강   |
| `warning`     | 노랑   |
| `success`     | 초록   |
| `info` (기본) | 액센트 |

### 알림 시스템

```
발생 경로:
  OSC 9 / OSC 99 / OSC 777   ← 터미널 이스케이프 시퀀스
  lx notify "메시지"           ← CLI 호출

표시:
  - Workspace 탭 파란 링 강조
  - 사이드바 읽지 않은 배지 숫자
  - 알림 패널 (모아보기)
  - OS 네이티브 알림

해제:
  - 기준은 입력 종류(마우스/화살표/키)가 아니라 프로그램의 진입/포커스(및 그 자리 응답=타이핑) 동작 자체 (ADR 0010·0012)
  - focus 기반 자동 해제의 SoT = AppLayout 의 두 effect (activeWorkspaceId/focusedPaneIndex 감지).
    마우스·화살표 모두 이 경로를 거치므로 진입 해제는 입력 수단별로 흩뿌리지 않는다.
  - 터미널 입력(타이핑)도 같은 해제 트리거다: TerminalView 의 onData 가 같은 dismiss 단위로
    해당 알림을 해제한다 — 이미 활성/포커스된 곳에 도착한 requiresAction 알림(focus 가 재발화
    안 됨)의 잔류 빈틈을 메운다. unread 없으면 store 읽기만(write/리렌더 가드) (ADR 0012, #365).
  - 해제 단위는 notifications.dismiss 모드를 따른다:
      · workspace : 워크스페이스 진입/아무 pane 포커스 → 전체 (markWorkspaceAsRead)
      · paneFocus : pane 포커스 → 그 pane(terminalId)만 (markTerminalAsRead)
      · manual    : 알림 클릭/네비게이션 → 해당 알림만 (markNotificationsAsRead)
  - 워크스페이스 셀렉터 클릭(WorkspaceSelectorView)도 setActiveWorkspace 를 거쳐 같은
    effect 로 해제된다(핸들러-로컬 markWorkspaceAsRead 없음, #365). 알림 네비게이션
    (useKeyboardShortcuts)은 별도의 명시 해제 경로(markNotificationsAsRead)다.
  - requiresAction 알림(예: "Claude is waiting for your input")도 focus/진입 시 해제된다
    — 해제 조건은 입력 수단이 아니라 focus 이므로 ↑↓·마우스·←→ 가 일치한다 (ADR 0012, #365).
    requiresAction 예외는 addNotification 의 도착-시점 auto-dismiss 에만 남아, 활성
    워크스페이스에 갓 도착한 모달 알림이 사용자가 보기 전에 사라지지 않게 한다.
  - 예외: manual 모드는 명시 해제(클릭/네비게이션/타이핑 없음) 전까지 유지
  - 표현: 배지/dot/패널 항목은 읽음 시 즉시 사라지지 않고 ~200ms opacity 페이드로 빠진다
    (components/ui/ExitFade). readAt 갱신은 즉시이고 DOM 언마운트만 지연 — 정책엔 무관.
```

### 키보드 단축키

설계 원칙: 전역 IDE 단축키는 `Ctrl+Shift`·`Ctrl+Alt`·`Alt+Arrow` 조합을 우선해 셸(readline, vim 등)의 `Ctrl+단일키`와 충돌을 피한다. Windows Terminal 키바인딩과 최대한 일치시킨다. 일부(터미널 copy/paste·zoom)는 의도적으로 `Ctrl+단일키`를 쓰며 근거는 [api-contracts.md](./api-contracts.md) §15.5 참조.

> **정본은 `ui/src/lib/keybinding-registry.ts` 의 `DEFAULT_KEYBINDINGS`** 다. 모든 단축키는 사용자가 재바인딩할 수 있으며(SettingsView Keybindings UI), 아래는 기본값 요약이다.

document 레벨 단축키 실행은 `useKeyboardShortcuts` 의 **액션 ID → 핸들러 테이블**이 담당하며, 콤보 매칭은 전부 `matchesKeybinding()`(사용자 오버라이드 우선)을 거친다 — 하드코딩 콤보 검사는 없다 (#337). 터미널 pass-through(`lx-shortcuts.ts`, #332/#333)와 같은 레지스트리를 참조하므로, 재바인딩하면 새 콤보가 동작하고 옛 기본 콤보는 비활성화되는 대칭이 양쪽에서 유지된다. Terminal/Memo/Issue Reporter 액션은 포커스된 view 내부에서 처리된다.

| 액션 ID                                     | 기본 단축키                    | 동작                                                                                                                   |
| ------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `workspace.1`~`8`                           | `Ctrl+Alt+1`~`8`               | 워크스페이스 1~8 이동                                                                                                  |
| `workspace.last`                            | `Ctrl+Alt+9`                   | 마지막 워크스페이스                                                                                                    |
| `workspace.next` / `prev`                   | `Ctrl+Alt+↓` / `Ctrl+Alt+↑`    | 다음 / 이전 워크스페이스. 전환 후 Pane 포커스 자동 이동(기본) — `dock.arrowFocusPane=false` 면 Dock 포커스 유지 (#311) |
| `workspace.new`                             | `Ctrl+Alt+N`                   | 새 워크스페이스                                                                                                        |
| `workspace.duplicate`                       | `Ctrl+Alt+D`                   | 워크스페이스 복제                                                                                                      |
| `workspace.close`                           | `Ctrl+Alt+W`                   | 워크스페이스 닫기                                                                                                      |
| `workspace.rename`                          | `Ctrl+Alt+R`                   | 워크스페이스 이름 변경                                                                                                 |
| `workspace.clearTerminals`                  | `Ctrl+Alt+L`                   | 활성 워크스페이스 격자의 모든 터미널에 화면 클리어용 Ctrl+L 브로드캐스트                                               |
| `pane.focus`                                | `Alt+Arrow`                    | Pane 포커스 이동 (상하좌우). 그 방향에 Pane·보이는 Dock 이 모두 없으면 `paneStack.cycleOnBlockedArrow`(기본 켬)일 때 포커스 슬롯의 스택을 넘긴다 ([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)) |
| `pane.layer`                                | `Alt+Shift+Arrow`              | 포커스 슬롯의 스택 레이어 순환 — 오른쪽/아래 = 다음, 왼쪽/위 = 이전, 링. 스택이 아니면 no-op 이고 조합은 터미널 앱에 그대로 간다(스택일 때만 패스스루) ([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)) |
| `pane.stack`                                | `Ctrl+Alt+S`                   | 포커스 슬롯에 `EmptyView` 레이어를 쌓고 표시 — 컨트롤 바 Stack 버튼과 동일 ([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)) |
| `pane.clearTerminal`                        | `Alt+L`                        | 포커스된 terminal pane 하나에 activity별 실제 클리어(`/clear` 또는 설정된 shell 명령)                                  |
| `pane.delete`                               | `Delete`                       | 편집 모드에서 포커스된 Pane 제거. 스택 슬롯이면 활성 레이어 하나만 닫는다                                              |
| `pane.propagateCwdOnce`                     | `Ctrl+Alt+P`                   | 포커스된 Pane의 CWD를 sync group에 1회 전파 (#324) — 컨트롤 바 버튼과 동일 동작                                        |
| `pane.copyIdentifier`                       | `Ctrl+Alt+C`                   | 포커스된 Pane 식별자를 클립보드에 복사 — Pane 번호 배지 클릭과 동일 포맷                                               |
| `sidebar.toggle`                            | `Ctrl+Shift+B`                 | 사이드바 토글                                                                                                          |
| `notifications.toggle`                      | `Ctrl+Shift+I`                 | 알림 패널 토글                                                                                                         |
| `notifications.unread`                      | `Ctrl+Shift+U`                 | 가장 최근 읽지 않은 알림으로 이동                                                                                      |
| `notifications.recent`                      | `Ctrl+Alt+←`                   | 최근 알림 발생 Pane으로 이동 (알림 소비)                                                                               |
| `notifications.oldest`                      | `Ctrl+Alt+→`                   | 오래된 알림 발생 Pane으로 이동 (알림 소비)                                                                             |
| `settings.open`                             | `Ctrl+,`                       | 설정 모달 토글                                                                                                         |
| `fileViewer.open`                           | `Ctrl+Shift+O`                 | 통합 파일 뷰어 열기                                                                                                    |
| `issueReporter.submit`                      | `Ctrl+Enter`                   | 이슈 리포터 제출                                                                                                       |
| `terminal.copy` / `paste`                   | `Ctrl+C` / `Ctrl+V`            | 터미널 복사 / 붙여넣기 (터미널 한정 예외 — §15.5; `Ctrl+C` 는 선택 없을 때만 SIGINT 위임)                              |
| `terminal.zoomIn` / `zoomOut` / `zoomReset` | `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | 터미널 폰트 확대 / 축소 / 리셋                                                                                         |
| `memo.zoomIn` / `zoomOut` / `zoomReset`     | `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | 메모 폰트 확대 / 축소 / 리셋 (MemoView 포커스 시 — view 인스턴스 오버라이드)                                           |
| `composer.pc.send` / `newline`              | `Enter` / `Shift+Enter`        | PC Composer 전송 / 줄바꿈 (ADR-0269)                                                                                   |
| `composer.remote.send` / `newline`          | `Ctrl+Enter` / `Enter`         | Remote Composer 전송 / 줄바꿈 — layout 무관 (ADR-0269)                                                                 |

Remote 페이지도 같은 레지스트리(`ui/src/lib/keybinding-core.ts`)와 사용자 재정의를 쓴다. 단, 기본 활성 Remote Nav는 `remote-keyboard.js`의 기기 보조키 설정으로 방향키를 먼저 처리한다(↑/↓ spatial 이전·다음, ←/→ notification recent·oldest). 이를 끄면 PC 공유 방향키가 적용된다. Android native의 연결 snapshot·변경 통지는 플로팅 표시를 계산하며, 배치·활성·펼침 설정을 바꾸지 않는다([ADR-0273](../adr/0273-remote-physical-keyboard-and-navigation-keys.md)). Keys 행과 토글은 연결 여부와 무관하게 기존 배치·펼침 설정을 따른다([ADR-0276](../adr/0276-remote-keys-ignore-physical-keyboard.md)). 연결이 확인되면 사용자 pane 진입 attach와 일반 문자 입력에서 현재 입력 표면의 포커스도 복구하되 다른 편집기·오버레이·진행 중 조합을 보호한다([ADR-0275](../adr/0275-remote-physical-keyboard-focus-recovery.md)). Remote가 실행하는 액션과 동작은 [api-contracts.md §13.3](api-contracts.md#133-navigation-metadata)의 "물리 키보드 단축키"를 본다([ADR-0269](../adr/0269-remote-physical-keyboard-shortcuts.md)).

---

## 10.5 UsageView (Claude 사용량)

Claude Code 잔여 사용량의 유일한 정확한 원천은 `claude` 의 `/usage` TUI 화면이다. 수집은 Rust `usage_probe` 가 소유하고 표시만 프론트가 한다 ([ADR-0102](../adr/0102-claude-usage-probe-headless-pty.md)).

```
[UsageView 마운트]
    │  subscribe_usage_probe(subscriberId="usage-<paneId>", configDir)
    ▼
[usage_probe: config dir 당 워커 1개]
    │  구독자 0 → 1 이면 워커 spawn. 구독자 0 이 되면 워커 종료(claude 프로세스 종료)
    ▼
[worker 스레드]
    │  pty::spawn_pty(200x60)  — terminals 레지스트리에 등록하지 않는다
    │  PTY 출력 → vt100 화면 모델(usage_probe::screen)
    │  "claude\r" → trust 프롬프트("y\r") → welcome 감지 → 계정/플랜 파싱
    │  루프: ESC → "/usage" → ENTER → Right×3 → 화면 캡처 → parse_usage
    │        파싱 실패 시 같은 조회 안에서 Tab 재캡처(최대 3회, 추가 서버 조회 없음)
    ▼
[publish]
    │  UsageSnapshot(원시값: percent / reset 원문 / capturedAt / status) 캐시 갱신
    │  → Tauri 이벤트 `usage-snapshot-changed`
    ▼
[UsageView]
       configDir 일치하는 스냅샷만 채택
       pace = lib/usage-pace.ts 가 reset 원문 + 현재 시각에서 도출 (Rust 는 계산하지 않음)
       표시 행 = settings.usage.claude.visibleRows (하나 이상)
       배치·세로 밀도 = lib/usage-layout.ts 가 측정된 박스에서 도출 (stacked / columns / compact)
```

- **갱신 간격**: 정상 `settings.usage.claude.refreshSeconds`(하한 600s, 상한 3600s), 실패 시 60s 로 최대 3회 재조회 후 정상 간격 복귀.
- **로그인 후 복구**: 기동·조회 실패 시 워커는 유지하고 실패한 CLI·PTY는 종료한다. 다음 자동 재조회 또는 수동 refresh에서 같은 프로필·config dir로 새로 기동하므로 WSL pane 등에서 로그인한 정보를 다시 읽는다. 성공한 CLI는 유지하며, 재기동으로 연속 실패 횟수를 초기화하지 않는다. 위젯 재구독은 필요 없다([ADR-0247](../adr/0247-usage-profile-login-recovery.md)).
- **구독 id 는 이펙트 실행마다 고유하다** (`usage-<paneId>#<seq>`). pane 당 고정 id 를 쓰면 React 가 이펙트를 실행→정리→재실행할 때 **죽은 정리 콜백이 살아있는 구독을 취소**해 수요가 0 이 되고, 마운트된 view 앞에서 probe 가 은퇴한다(실기에서 `idle` 로 관측). 백엔드도 같은 id·같은 config dir 재구독을 no-op 으로 처리해 정상 `claude` 를 죽이고 다시 띄우지 않는다.
- **읽기 경로는 부작용이 없다**: `get_usage_snapshot` / `GET /api/v1/usage` / MCP `get_claude_usage` 는 워커를 기동시키지 않으며, 구독이 없으면 `status: idle` 또는 빈 목록을 반환한다. Grok 형제 계약도 같다: `get_grok_usage_snapshot` / `GET /api/v1/usage/grok` / MCP `get_grok_usage` ([ADR-0156](../adr/0156-grok-first-class-agent.md)).
- **실패는 표시된다**: `claudeMissing` / `startupTimeout` / `parseFailed` / `upstreamError` / `failed` 를 구분해 view 푸터에 그대로 노출하고, 마지막 캡처 화면을 `rawScreen` 으로 남긴다(부팅 실패도 포함 — 화면이 비었는지 프롬프트에 막혔는지가 진단의 핵심이다).
- **표시 행은 전역 설정이다**: `visibleRows`는 현재 세션·전체 주간·모델별 주간 중 하나 이상을 선택하며 모든 Claude UsageView에 적용된다. 좁은 행에서는 의미를 유지하는 짧은 제목과 리셋/경과 퍼센트 원문만 표시한다([ADR-0103](../adr/0103-usage-view-visible-rows.md)).
- **세로 밀도는 높이에서 도출한다**: 높이가 줄면 `Ready`/`Last capture` 푸터를 먼저 감추고, 사용량 막대와 제목을 시간선/elapsed 텍스트 크기까지 줄인 뒤 상세 텍스트를 감춘다. `compact` 높이에서는 라벨·퍼센트까지 감춰 각 한도의 사용량·시간선 두 막대만 남긴다.
- **모델명에 의존하지 않는다**: 준비 판정은 배너의 `Claude Code` 문자열, 세 번째 행은 `Current week (<라벨>)` 의 괄호 라벨을 그대로 읽는 모델 무관 행(`weekModel` + `weekModelLabel`)이다. 퍼센트는 `used` 가 있는 줄에서만 읽어 `+50% ... promo` 같은 무관한 숫자를 배제한다. 실제 관측된 라벨: `Sonnet only`, `Fable`.
- **행 제목·블록 안의 부가 문구에 의존하지 않는다**: 사용량 배수가 걸린 기간에는 제목이 `Current session · 2x` 처럼 끝나고 주간 블록 안에 `Up to 2x usage until …` 안내 줄이 들어온다. 행은 제목에 든 문구(`Current session`, `Current week (…)`)로, 리셋은 `Resets` 가 든 줄로만 찾으므로 이 문구들은 결과에 섞이지 않는다.
- **pace 는 reset 원문 맨 앞의 시각만 읽는다**: reset 원문은 `Resets` 뒤의 줄 전체라서 타임존과 `· 3h 11m of 5h`·`· day 2 of 7` 같은 진행 표기까지 담기고, 화면에도 그대로 보인다. `lib/usage-pace.ts` 는 그중 맨 앞의 시각(`3:30pm`, `Mar 6, 12pm`, 초기화가 다음 해로 넘어간 캡처에서 관측된 연도 포함 `Jan 1, 2027, 12pm`)까지만 읽는다. 연도가 적혀 있으면 그 해를 그대로 쓰고, 없을 때만 현재 연도에서 추정한다. 읽지 못한 원문은 pace 를 추정하지 않고 비운다(시간선 막대는 비거나 사라지고 elapsed 퍼센트는 표시되지 않는다) — 사용량 퍼센트는 나오는데 시간선만 비면 그 행에 `Resets` 줄이 없거나 문구 형식이 바뀐 것이다.
- **실기 확인**: `cargo test --test usage_probe_live -- --ignored --nocapture` 가 실제 `claude` 를 띄워 1회 조회한다. `LAYMUX_PROBE_SCREEN_OUT=<path>` 를 주면 캡처를 파일로 남겨 재조회 없이 분석할 수 있다.

### 10.5.1 CodexUsageView

`usage.codex.profile`은 글꼴뿐 아니라 실행 환경도 선택한다. Windows에서 WSL 프로필이면 배포판·사용자·작업 경로 옵션을 보존하고 WSL Bash 안에서 app-server를 실행한다. `CODEX_HOME`은 Bash 초기화 후 위치 인자로 받아 설정하며 셸 코드에 보간하지 않는다. 잘못된 프로필·지원하지 않는 WSL 실행/관리 옵션은 실패로 반환한다. 인증 실패 후에도 공유 폴러가 다음 조회를 수행하며 새 프로세스가 로그인 정보를 다시 읽는다([ADR-0247](../adr/0247-usage-profile-login-recovery.md)).

Codex는 `/status` TUI를 파싱하지 않는다. `CodexUsageView`가 마운트된 동안 Rust command가 짧게 실행한 로컬 `codex app-server --stdio`에 `initialize`/`initialized` 뒤 `account/rateLimits/read`를 요청한다. 응답의 `rateLimitsByLimitId` primary window를 원시 usage row로 만들고, 프론트가 reset 시각과 window duration에서 elapsed bar를 계산한다. 비-Spark 행은 `Weekly limit`(좁으면 `Weekly`), Spark 행은 `Spark Weekly limit`(좁으면 `Spark`)으로 표시한다. `settings.usage.codex`가 실행 환경·font profile·600~3600초 갱신 간격·두 행의 표시 선택(하나 이상)·추가 `CODEX_HOME` 계정을 소유한다. 추가 계정은 해당 경로에서 사용자가 `codex login`을 끝낸 뒤 pane control bar에서 선택하며, Rust는 그 경로를 app-server 자식의 `CODEX_HOME` 환경으로만 전달한다. app-server listener·Codex thread·사용자 terminal에는 접근하지 않는다([ADR-0104](../adr/0104-codex-usage-app-server-probe.md)).

### 10.5.2 GrokUsageView

기동·조회 실패 후 복구는 Claude와 같은 워커 재시도 정책을 쓴다. 실패한 CLI·PTY를 종료하고 다음 조회 때 같은 프로필·config dir로 재기동하며, 최초 3회 실패는 60초 간격, 이후는 정상 600~3600초 간격이다. 로그인 후 자동 복구에 refresh나 재구독은 필요 없다. 성공한 프로브는 정상 간격 사이에 유지한다([ADR-0247](../adr/0247-usage-profile-login-recovery.md)).

Grok은 Claude와 같이 레지스트리 밖 headless PTY probe가 `grok --trust`를 띄워 `/usage`를 읽는다. 폴더 trust 프롬프트(`Do you trust the contents of this directory?` / `Yes, proceed`)도 `Grok Build`를 포함하므로, 그 화면은 ready가 아니다 — 오인하면 이어지는 ESC가 `No, quit`로 grok를 종료하고 `/usage`가 셸에 들어가 `parseFailed`가 된다. 현재 세션 크롬은 `Grok Build`를 다시 그리지 않고 `Shift+Tab:mode` / `Ctrl+x:shortcuts` 푸터만 보여 준다. 이 화면을 셸로 보면 프로브가 살아 있는 TUI에 `grok --trust`를 다시 치고 startup timeout으로 죽는다. ready는 옛 배너와 이 푸터를 함께 인정한다. 드라이빙은 Claude와 같이 `/usage`와 ENTER를 분리하고, 첫 조회 앞 ESC는 쓰지 않으며, 모달을 닫을 때도 ESC는 한 번만 보낸다. 1.0.1+ `/usage`는 `Context usage` / `Usage limit` / `Session info` 탭 모달이다. 계정 한도는 `Usage limit`에 있으므로 그 탭에서 멈추고, 옛 스트립 UI만 Right/Tab으로 `weekly`/`credits`/`payg`를 합친다. 레거시 `Monthly limit` 블록은 섹션 경계로만 쓰고 스냅샷 행을 만들지 않는다([ADR-0167](../adr/0167-grok-usage-drops-legacy-monthly.md)). 상류 `allowance_lines`는 한도 헤더·퍼센트 막대·`Credits: $x.xx`·`Pay as you go: Enabled` + `Usage: $used / $cap`를 서로 다른 행에 그리므로, 파서는 라벨 행과 다음 비어 있지 않은 값 행을 결합한다. `Resets:` 줄의 박스 문자는 버린다. weekly 행의 elapsed 막대는 Claude 주간과 같이 `lib/usage-pace.ts`가 `Resets:` / `Next reset:` 원문(`August 20, 16:13`, `Mon 9am`)과 현재 시각에서 7일 창으로 도출한다. credits·payg는 창이 없어 elapsed를 두지 않는다. 값이 있는 행이 있어야 `ready`이며, 라벨만 있고 수치가 없으면 UI `--`로 남는 조용한 오답을 내지 않는다([ADR-0156](../adr/0156-grok-first-class-agent.md)). grok가 셸로 떨어지면 같은 조회 안에서 `--trust`로 다시 띄운다. leftover `Command 'usage' not found`는 grok 미설치가 아니다 — 같은 줄에 `grok`와 missing 마커가 있을 때만 `grokMissing`이다. 조회 중 재기동 실패는 워커를 죽이지 않고 다음 cadence에서 재시도한다. 첫 기동이 `grokMissing`/`startupTimeout`/PTY 오류로 끝나도 워커 스레드는 재시도를 예약한다. 비정상 종료로 handle이 끊긴 경우에는 구독이 남은 채 refresh하거나 같은 id로 재구독하면 워커를 다시 만든다. 구독이 없으면 refresh는 워커를 기동하지 않는다.

Claude와 Codex는 `UsagePresentation` 하나를 공유한다. 따라서 meter 색(`settings.usage.colors`)·terminal font·responsive density·compact row·footer·layout override는 provider별 코드가 아닌 공통 컴포넌트가 소유한다. Grok Usage도 같은 표시 컴포넌트를 쓴다.

## 10.6 PC 업데이트

Windows·Linux release의 업데이트 상태는 Rust `UpdateManager`가 단독 소유한다([ADR-0174](../adr/0174-github-signed-desktop-self-update.md)). debug build는 아래 흐름을 시작하지 않는다.

```text
[앱 시작 + 5초 / 이후 6시간 / desktop·Automation·Remote 수동 확인]
    → 선택 채널의 desktop-<channel>.json 조회(실패하면 1초 뒤 1회 재시도)
    → manifest x.y.z와 download URL의 GitHub tag v?x.y.z가 일치하는지 검증
    → UpdateManager snapshot 갱신
    → app-update-status-changed event
       ├─ GridEditToolbar: 새 버전이 있을 때만 action 표시
       └─ Remote Settings: 60초 poll + 새 버전 표시점

[desktop 확인 대화상자 / Automation 호출 / active Remote lease의 install]
    → operation=downloading으로 요청 수락·호출자에게 즉시 응답
    → 수락한 채널을 다시 확인(실패하면 1초 뒤 1회 재시도)
    → 같은 x.y.z 버전인지 재검증
    → artifact download + 고정 public key 서명 검증
    → operation=installing
    → installer 적용 + 프로세스 restart
```

확인·다운로드·설치는 동시에 하나만 수행한다. 확인 실패는 이미 발견한 `availableVersion`을 지우지 않고 `lastError`만 남긴다. 배포 workflow는 main 계보와 stable tag/app version을 먼저 검증하고 draft Release에 모든 artifact를 모은 뒤 성공한 경우에만 publish/latest로 승격한다. 앱도 updater manifest의 `x.y.z`와 download URL의 GitHub Release tag `v?x.y.z`가 일치하지 않으면 무시하며, 설치 직전 latest가 사용자가 승인한 버전과 달라져도 설치하지 않는다. Remote install은 active controller lease의 mutation permit을 요청 수락 시점에만 요구한다. 수락된 뒤의 서명 검증·설치는 lease 만료나 재시작에 따른 연결 종료와 독립적으로 완주한다. Android E2E wrapper가 이 API를 호출하더라도 업데이트되는 대상은 PC이고 APK 자체 업데이트 흐름은 없다.

매니페스트 조회는 자동·수동 확인과 설치 직전 재확인 모두 첫 실패 후 1초 뒤 한 번 더 시도한다. 재시도 중에는 기존 operation을 유지하고 첫 오류를 `lastError`나 상태 이벤트로 게시하지 않는다. 두 번째 조회도 실패한 경우에만 최종 오류를 기록한다. 정상 응답은 재조회하지 않으며, 채널 전환 시 오래된 응답 폐기·버전/URL 대조·서명 검증과 다운로드/설치 실패 처리는 기존 계약을 유지한다.

---

## 11. 전체 데이터 흐름 요약

```
[create_terminal_session]
    │  plan_start_dir() → PTY 에 적용된 시작 디렉터리
    │  session.cwd 시딩 (단일 진실 소스의 초기값, ADR-0130)
    │  create 응답 cwd 필드 → 프론트 스토어 (이벤트 없음)
    ▼
[Shell: cd /foo]
    │  chpwd hook → printf '\e]7;file://localhost/foo\a'
    ▼
[Rust PTY 콜백]
    │  iter_osc_events() → OSC 7 감지
    │  session.cwd 직접 갱신 (단일 진실 소스)
    │  match_hooks() → SyncCwd 액션 매칭
    │  dispatch_osc_action() → do_sync_cwd() 직접 호출
    │    → syncGroup 조회 → 대상 터미널 필터링
    │    → LX_PROPAGATED=1 플래그 설정 (루프 방지)
    │    → 대상 PTY에 " cd /foo\n" write
    │  app.emit("terminal-cwd-changed") + app.emit("sync-cwd")
    ▼
[Frontend: useSyncEvents]
    │  이벤트 리스너 → Zustand store 갱신
    ▼
[WorkspaceSelectorView]
    working directory 표시 갱신
```

**1회성 CWD 전파 (issue #293, #324, #375).** 위 흐름은 셸의 `cd`가 자동 전파되는 경로다. 이와 별개로, 컨트롤 패널(`PaneControlBar`)의 "Propagate CWD once" 버튼(좌측, pane 번호 배지 우측에 정렬 — #324)과 `pane.propagateCwdOnce` 키바인딩(기본 `Ctrl+Alt+P`, 포커스 pane 대상)은 현재 view의 CWD를 sync group에 한 번만 밀어넣는다. 두 진입점 모두 `ui/src/lib/propagate-cwd-once.ts`의 `propagateCwdOnceForPane()` 한 경로로 디스패치되며, 소스에 따라 경로가 갈린다:

- TerminalView 소스: `propagate_cwd_once`(`terminal-${paneId}`) → `do_sync_cwd(force=true)`.
- FileExplorerView 소스: PTY 세션이 없어 커맨드가 실패하므로, 버튼은 `cwd-propagate-store`로 요청만 보내고 `FileExplorerView`가 자신의 `currentCwd`로 `handleLxMessage({action:"sync-cwd", force:true})`를 직접 디스패치한다.

`force=true`는 **소스 측** 게이트(에코 루프·소스 activity·`cwd_send`)만 우회한다 — 소스가 "지금 전파한다"고 명시적으로 누른 행위이기 때문이다. **대상 측** 게이트는 force 여부와 무관하게 항상 유지된다: 명령 실행 중/TUI 앱이면 cd 주입을 막는 `filter_targets_not_busy`, 그리고 각 대상의 `cwd_receive` 의사를 존중하는 `filter_targets_cwd_receive`(issue #375 — 옛 동작은 force 시 이 필터를 우회해 dock 등 receive=off pane에도 강제 전파했다). strict activity 판정은 output ring뿐 아니라 known-app/grace/exit cache와 process-tree PTY registry의 건강성을 detection 전후에 확인하며, poison을 `Shell`로 축소해 source/target을 허용하지 않는다. `do_sync_cwd`의 session mutation permit은 PTY write에서 끝나지 않고 propagation marker·backend `session.cwd` 갱신·event 발행까지 유지된다. 대상이 file explorer일 때의 추종은 백엔드 cd 주입이 아니라, `do_sync_cwd`가 `sync-cwd` 이벤트에 실어 보내는 `force` 플래그를 `FileExplorerView`가 받아 처리하되, 자신의 `cwdReceive`가 off면 force라도 무시한다(백엔드 필터와 동일한 정책). 가드·이벤트 상세는 [api-contracts.md §10](api-contracts.md)의 "1회성 CWD 전파" 참조.

---

## 13. Session Persistence & Cache

### 13.1 개요

표시 이력 변경은 구조 변경과 별도의 revision으로 checkpoint 재사용만 무효화한다. 마지막 표시 수집 이후의 제목 애니메이션은 귀속 관측·DB 저장 전체 재시도를 만들지 않는다. 저장 명령 본문과 시각은 같은 이력에서 복원하므로, 새 명령 본문 없는 초기 prompt/종료 결과가 과거 명령을 마지막 사용자 입력보다 최신으로 만들지 않는다([ADR-0371](../adr/0371-durable-workspace-display-history.md)).

`useTerminalDisplayContext`는 workspace/dock의 구조 변경과 instance 제거 뒤 실제 content 목록·profile을 대조해 메모리 표시 이력도 정리한다. 숨김 회수만으로는 삭제하지 않으며, 구조 삭제 뒤 늦게 완료된 데몬 문맥 조회도 다시 걸러 영구 삭제한 입력 이력이 남지 않게 한다.

앱 재시작 시 SQLite의 workspace/dock/pane·CWD·대화 ID·활성 workspace·파일 뷰어·terminal 표시 이력(마지막 제출 입력 포함)을 복원하고 출력은 독립된 캐시에서 읽는다. 프로파일 단위 복원 옵션을 적용한다([ADR-0299](../adr/0299-portable-settings-and-local-sqlite-state.md)).

Rust `local_state`가 DB 연결과 짧은 트랜잭션을 소유한다. `settings/persistence`는 portable JSON과 DB 환경·세션을 유효 `Settings`로 합성한다. 생산 진입점은 OS 경로를 명시적으로 선택하고 내부 코어는 저장소를 주입받는다. 테스트는 settings 경로의 이웃 DB 또는 별도로 주입한 경로만 사용한다. read는 읽기 전용 연결이며, write는 WAL·synchronous=FULL·250ms busy timeout·IMMEDIATE transaction을 사용한다. 앱 상태 락과 프로세스/WSL 조회를 DB transaction 안에서 수행하지 않는다. schema 불일치·손상·잠금·디스크 부족은 오류로 전달하고 원본을 자동 삭제하거나 빈 상태로 재생성하지 않는다.

### 13.2 캐시 디렉터리

```
~/.config/laymux/          (Linux, release)
~/.config/laymux-dev/      (Linux, dev)
%APPDATA%/laymux/          (Windows, release)
%APPDATA%/laymux-dev/      (Windows, dev)
├── settings.json
├── automation.json
└── cache/
    ├── memo.json
    ├── window-geometry.json
    ├── mcp-images/              ← MCP show_image 임시 이미지 (#287)
    └── terminal-output/
        ├── pane-abc12345.dat    ← xterm.js SerializeAddon 출력
        └── pane-def67890.dat
```

로컬 DB는 `%LOCALAPPDATA%/laymux[-dev]/state.db`(Windows), `$XDG_STATE_HOME/laymux[-dev]/state.db` 또는 `~/.local/state/laymux[-dev]/state.db`(Linux)에 둔다. SQLite의 WAL/SHM은 DB 옆에 생긴다. settings import/export에는 DB를 포함하지 않는다. 세션이 아직 없으면 기본 workspace를 만들지만 기존 출력 캐시·localStorage 오버라이드 GC를 실행하지 않는다.

`cache/` 디렉터리는 향후 다른 캐시 데이터(메모 등)도 수용할 수 있도록 확장 가능한 구조.

메모의 영속 SoT는 `cache/memo.json`의 `memo-{paneId} → content`다. Desktop `MemoView`와 Remote Memo overlay는 `MemoDocument`의 원본·초안·저장 중 상태를 공유하는 구현을 사용한다([ADR-0260](../adr/0260-remote-shared-memo-and-panel-preferences.md)). PC는 300ms debounce로 자동 저장하고 깨끗한 메모만 2초마다 다시 읽는다. Remote는 목록 열기/Reload로 다시 읽고 Save로 명시적으로 저장한다. 저장은 `expectedContent`와 파일의 현재 내용을 같은 `MEMO_LOCK` 안에서 비교한 뒤 수행한다. 불일치나 읽기/파싱 오류는 기존 데이터와 초안을 유지하며, 오류 UI의 Copy draft와 명시적 Reload로 복구한다. Remote의 닫기·메모 선택·일시 연결 해제와 도구 스와이프 순환([ADR-0261](../adr/0261-remote-visible-tool-swipe-cycle.md))은 문서 수명 내 초안을 유지하고 저장하지 않는다.

### 13.3 프로파일 설정

```jsonc
{
  "profileDefaults": {
    "restoreCwd": true, // 기본값: 마지막 CWD 복원
    "restoreOutput": true, // 기본값: 이전 출력 복원
  },
  "profiles": [
    {
      "name": "PowerShell",
      "restoreOutput": false, // 프로파일별 오버라이드 (Option — 없으면 defaults 상속)
    },
  ],
}
```

### 13.4 종료 시퀀스

Claude에서 같은 `(config root, session ID)`를 여러 live pane이 공유하면 transcript root를 소비자에게 제공하지 않는다. 세션 저장과 PID별 busy/idle은 유지하지만 공유 파일의 마지막 user 본문이나 완료 경계를 특정 pane의 것으로 보정하지 않으며 새 transcript baseline도 등록하지 않는다. 서로 다른 root의 동일 ID에는 적용하지 않는다. 단독 baseline 등록 후 공유가 시작되는 기존 race는 이 제한의 보장 범위 밖이다.

**Claude 공유 대화 ([ADR-0383](../adr/0383-claude-shared-conversation-process-attribution.md)).** 서로 다른 live PID가 같은 대화를 `-c`/`--resume`으로 열면 각 PID 파일이 명시한 ID를 양쪽 pane에 저장한다. native PID 또는 WSL `(distribution, PID)`를 여러 pane이 주장할 때는 모두 미식별로 유지한다. 파일 이름 PID와 본문 PID 불일치는 해당 PID의 조회 실패이며 다른 pane에 전파하지 않는다. Claude의 상태·config root는 terminal ID별로 전달하여 공유 대화의 busy/idle과 저장소 경로가 서로 덮이지 않는다. workspace 방문 여부로 검증을 생략하지 않으며 generation·이중 관측·미소비 복원 요청 충돌·Codex/Grok 중복 정책은 유지한다.

```
[Window close-requested event]
    │  App.tsx onCloseRequested 핸들러
    ▼
[saveBeforeClose()]
    ├─ 0. 중앙 checkpoint coordinator를 drain해 interrupt 전 agent 귀속을 commit
    │     ├─ get_terminal_cwds / get_terminal_session_attributions
    │     ├─ Claude: PTY descendant PID → ~/.claude/sessions/<pid>.json
    │     ├─ Codex: PTY child → 가장 얕은 Codex PID → logs DB process_uuid/thread_id
    │     ├─ Grok: PTY descendant PID ↔ `$GROK_HOME/active_sessions.json`의 `pid` 직접 일치
    │     │    → 유효 UUID가 정확히 하나일 때만 `sessions/.../<id>/summary.json` mtime age 게이트
    │     │    → 같은 PID에 유효 session_id가 둘 이상이면 전부 `null` (첫 JSON 항목을 고르지 않음)
    │     ├─ Windows/WSL: distro 별 /proc probe에서 LX_TERMINAL_ID + PTY 토큰 지문 → Linux provider PID (ADR-0408)
    │     │    → 명령 시작 이후의 공유 run 1회를 세 provider가 함께 읽음 (ADR-0335)
    │     │    → Claude PID 세션 파일, Codex PID가 연 rollout FD, 또는 guest GROK_HOME의 active_sessions.json
    │     └─ state DB/rollout header로 top-level interactive thread 검증
    │        → PTY generation마다 Identified / NoAgent / ActiveButUnidentified / Unknown
    │        → Identified만 정확한 provider ID를 기록, NoAgent는 세 ID를 제거
    │        → ActiveButUnidentified는 단일 제공자가 같을 때만 직전 복원점을 유지하고 재시도
    │        → Unknown은 마지막 증명값을 보존하고 파괴 전 barrier를 통과하지 못함
    ├─ 1. exit.interruptTerminals이면 실행 중인 terminal에 Ctrl+C를 보내 agent 종료 출력을 기다림
    ├─ 2. 모든 TerminalView의 SerializeAddon.serialize({ excludeAltBuffer: true, excludeModes: true })
    │     → cache/terminal-output/{paneId}.dat 저장
    └─ 3. cleanTerminalOutputCache(activePaneIds)
          → 고아 캐시 파일 정리
    ▼
[appWindow.destroy()]
```

Windows host의 WSL terminal은 host process tree에 `wsl.exe`만 보이므로 native PID 귀속을 적용하지 않는다. provider 조회 시작부터 `PtyHandle.is_wsl_backed()`로 native root와 WSL terminal ID를 분리하며, host process snapshot 실패는 native ID에만, WSL target/probe 실패는 해당 WSL ID에만 결부한다. `TerminalSession`이 소유한 distro를 결정한 뒤 bounded `wsl.exe --exec sh` probe가 해당 distro의 `/proc` 환경을 읽고, rcfile에서 상속된 `LX_TERMINAL_ID`와 PTY 소유 정보를 함께 대조해 pane과 top-level Claude/Codex/Grok Linux PID를 직접 연결한다. provider가 중첩됐으면 전체 Claude/Codex/Grok 후보 중 유일한 최상위 agent만 활성 provider이며, provider별로 각각 최상위를 고르지 않는다. Claude는 현재 live descendant PID에 해당하는 `<HOME>/.claude/sessions/<pid>.json`만 읽어 무관한 과거 파일의 손상을 전역 조회 실패로 확대하지 않는다. Codex는 동봉한 Linux 도구로 해당 PID의 SQLite lifecycle 기록을 읽고 §13.5의 대화 선택·rollout 검증을 적용한다. live WAL SQLite를 Windows에서 열지 않으며, open rollout FD는 미소비 복원 요청을 판정하는 보조 증거로만 사용한다. Grok는 guest 프로세스의 `GROK_HOME`(없으면 guest `HOME/.grok`)에서 `active_sessions.json`의 PID 일치를 읽고, 그 PID의 유효 UUID가 정확히 하나이며 `summary.json`이 존재하고 mtime이 age 게이트를 통과할 때만 귀속한다. Grok에는 rollout 필터가 없다. 명시 distro 파싱 실패는 default distro로 fallback하지 않고, default 조회와 모든 distro probe 대기는 하나의 3초 deadline 안에서 끝난다(probe 실행은 아래 "WSL 게스트 관측 공유"를 따른다). 이 명시/default distro 결정 자체가 실패하면 probe 대상 없음이 아니라 attribution 조회 실패(`Unknown`)로 전파한다. native·WSL 결과 병합 뒤 session ID 충돌도 전부 `null` 처리한다. live candidate에 결부된 distro·probe·provider 저장소 중 하나라도 증명할 수 없으면 CWD나 최신 파일로 추정하지 않고 `null`로 fail-closed한다([ADR-0120](../adr/0120-wsl-agent-session-attribution.md), [ADR-0156](../adr/0156-grok-first-class-agent.md)).

[ADR-0408](../adr/0408-wsl-pty-ownership.md)에 따라 세션 프로브와 생존 프로브는 같은 환경에서 읽은 창 ID와 `LX_AGENT_HOOK_TOKEN`의 SHA-256 지문을 함께 사용한다. 호스트와 게스트는 소문자 UUID v4 형식을 검증한다. Rust는 `terminals` → `pty_handles` 순으로 잠가 토큰(재결합 시 데몬 원본)과 세대를 한 번에 읽는다. 지문을 대조해 다른 PTY의 후보를 순위 계산 전에 제외한다. 중간 프로세스는 깊이 계산에 남긴다. 토큰 원문은 프로브 출력·인자·로그에 넣지 않는다. 후보의 소유 정보를 확인할 수 없으면 그 창의 판정을 보류한다. 전체 저장의 셸 판정은 해당 호출의 생존 관측을 직접 사용하고 세대와 유효 시간을 재검사한다. 표시용 캐시를 다른 관측이 갱신해도 저장 결과는 바뀌지 않는다.

WSL의 Claude Chrome 호스트(`argv[1] == --chrome-native-host`)는 공통 게스트 역할 검사로 대화 후보에서 제외한다. 세션 probe V4의 P 행은 helper 여부와 소유 지문을 반환하며 argv 원문은 보내지 않는다. helper의 PID·PPID는 깊이 계산에 계속 포함하고, 실제 대화 두 개의 동률은 여전히 귀속 불가다. 명시적인 역할 증거를 못 읽으면 후보를 유지하며, 세션 파일이 있는 PID를 우선하는 우회는 하지 않는다([ADR-0253](../adr/0253-wsl-claude-chrome-helper-role.md)).

같은 역할 검사에서 WSL Codex의 `argv[1] == app-server`도 대화 후보에서 제외한다([ADR-0280](../adr/0280-codex-app-server-process-role.md)). TUI 종료 후 marker를 물려받은 서버만 남아도 셸을 Codex로 유지하지 않으며, 세션 귀속·liveness·종료 `/status` 대상 선정이 같은 결과를 사용한다. native snapshot도 Codex 후보 PID만 sysinfo로 command line을 조회하고 이름·부모 PID·정확한 첫 실행 인자가 일치하면 `is_helper`로 표시한다. 양쪽 모두 서버의 PID·PPID 연결을 남기며 helper root·중간 조상을 경유하는 실제 TUI는 계속 선택한다. WSL 귀속 probe는 서버의 FD 열거를 건너뛰고 실제 TUI의 rollout FD만 수집한다. cmdline 읽기 실패·알 수 없는 모드·옵션 값이나 개행이 섞인 유사 문자열은 제외 증거로 쓰지 않는다. native 표시는 기존 1초 snapshot 캐시를 사용하고 critical 귀속은 fresh snapshot을 사용한다. 다른 Codex 실행 모드는 변경하지 않는다.

WSL의 두 probe는 `/proc/<pid>/status`의 정확한 `State` 코드가 `Z`(zombie) 또는 `X`(dead)이면 해당 프로세스를 실행·세션 후보에서 제외한다. 이미 종료된 자식의 빈 cmdline을 알 수 없는 실행 역할로 해석하거나 부모의 pane marker로 되살리지 않는다. 종료가 아닌 상태(정지·추적 포함), 필드 부재·조회 실패는 제외 근거가 아니며 기존 보수적 판정을 유지한다. 서버나 프로세스를 종료해 관측 결과를 바꾸지 않는다.

Codex Status builtin 선택 검사는 현재 composer 앞의 선택 항목만 읽는다. 좁은 pane에서 설명이 여러 줄로 나뉘면 같은 설명 열에 정렬된 연속 줄만 합치며, 다음 명령·composer·선택되지 않은 항목을 선택 증거로 사용하지 않는다([ADR-0278](../adr/0278-codex-status-current-screen.md)).

native provider 조회는 표시용 `known_claude_terminals`·`known_codex_terminals`·`known_grok_terminals` 캐시를 대상 목록이나 부재 판정에 사용하지 않는다. live PTY 전체에서 native/WSL 도메인을 나누고, native process snapshot의 최상위 agent PID로 각 provider의 현재 대상을 선정한다. Claude도 이 PID 하나의 세션 파일만 읽으므로 다른 agent 아래 실행된 Claude나 Claude의 하위 agent를 현재 대화로 선택하지 않는다. 표시 캐시가 비거나 이전 provider를 가리켜도 실제 프로세스가 있는 pane을 누락하거나 종료된 provider의 `None` claim을 만들지 않는다. 이는 ADR-0222의 process·provider 저장소 귀속과 activity 힌트 분리를 적용한다.

native tree에서 가장 얕은 깊이에 agent가 둘 이상 있으면 같은 provider끼리도 모호하다. 정확한 PID 선택은 거절하되 liveness는 `Ambiguous`를 보존하고, 통합 판정은 provider 없는 `ActiveButUnidentified`가 된다. 이전 provider 조회에서 얻은 ID나 미소비 resume 요청으로 이 모호성을 덮지 않으므로 update·eviction barrier를 통과하지 않는다. 표시용 activity는 모호성을 확정 종료로 취급하지 않고 기존 title·buffer 보조 판정을 유지한다.

통합 attribution command는 세 provider lookup을 동시에 시작한다. 명령 시작을 관측 경계 하나로 잡아 세 provider에 넘기므로 distribution마다 게스트 스캔 1회를 함께 읽는다. 각 adapter가 독립 3초 deadline을 갖더라도 wall-clock에서 하나의 probe budget만 소비하므로 정상 close의 5초 저장 예산과 critical 이중 관측의 20초 ACK 예산을 넘기지 않는다.

**WSL 게스트 관측 공유**([ADR-0335](../adr/0335-shared-wsl-guest-observations.md)). 세션 귀속 스캔(`laymux-wsl-agent-probe`)과 Codex 진단(`laymux-wsl-codex-probe`)은 `AppState.wsl_guest_snapshots`(`wsl_probe::snapshot`)의 공유 run으로만 실행한다. run 키는 probe 이름·distribution·argv이고, run은 시작 때의 PTY catalog(모든 live PTY의 terminal id·generation)에만 유효하다. 생성·종료·재생성이 catalog를 바꾸면 이전 run을 쓰지 않는다. 같은 키·catalog의 동시 요청은 run 하나에 합류한다. run은 자기 스레드에서 `WSL_AGENT_PROBE_TIMEOUT`으로 돌고, 시작한 호출자를 포함한 모든 대기자는 자기 deadline까지만 기다린다. 대기자가 먼저 포기해도 run은 끝까지 가서 게시된다. 결과는 원시 stdout이고 해석은 probe 소유자가 한다. 호출자는 `GuestObservation`으로 신선도를 명시한다.

| 호출자 | 계약 |
|---|---|
| `get_terminal_session_attributions`(persist-session·종료·업데이트·eviction·watchdog checkpoint) | 명령 시작 이후 시작된 run만. 세 provider가 같은 경계를 공유. critical 두 번째 관측은 새 경계 |
| Codex 종료 `/status` 확인(`status_probe::targets`) | 대상 수집과 훅 선택은 한 경계를 공유. 끝의 재확인과 단계별 프로세스 확인은 매번 새 경계 |
| `get_{claude,codex,grok}_session_ids` | 호출 시각 이후 시작된 run만 |
| activity 대상 worker·명시적 훅 재확인 | 대상 요청 경계 이후 시작된 run만 |
| `get_codex_turn_states`·`get_agent_session_states`(표시 폴링) | 새 run 없이 완료된 최신 호환 관측만 읽음. 180초 보관하며 검증된 같은 owner의 새 훅은 귀속 metadata 보관만 연장 |
| `get_agent_hook_states`(일반 표시 폴링) | 검증된 훅 연결을 메모리에서 읽음. cache miss는 대상 worker에 요청하며 조회가 직접 OS/guest 실행을 시작하지 않음 |

일반 표시 조회는 [ADR-0362](../adr/0362-hook-driven-activity-fallback.md)의 read-only 경로를 사용한다. 최신 실패도 그대로 선택하며 이전 성공으로 돌아가지 않는다. 180초 보관은 마지막 실제 관측 시각을 기준으로 하고 별도의 owner pin LRU와 구분한다. 둘 다 관측 시작 시각이나 제어용 신선도를 바꾸지 않는다. `WSL_GUEST_SNAPSHOT_MAX_AGE`(3초)는 명시적으로 공유 run을 요청한 기존 `Reusable` 호출의 합류 창이며 250ms 메모리 wakeup이나 표시 보관 기한과 무관하다. 표시 조회는 receipt의 NoAgent·Codex proof·rollout stamp를 생성하거나 갱신하지 않는다. 대상별 훅 재검증은 제목·연결·generation과 실제 native/guest 프로세스·세션 파일을 다시 확인한다. liveness 프로브는 이 테이블을 쓰지 않는다.

background 저장 힌트가 critical checkpoint에 합류하면 같은 실패를 받을 수 있다. `persistSession`은 반환 promise에 오류 기록 handler를 즉시 연결하여 대기하지 않는 이벤트 호출의 unhandled rejection을 막고, 반환 promise 자체의 실패는 그대로 유지한다. 명시적으로 기다리는 설정 저장·update·eviction 호출자가 실패를 성공으로 오인하지 않는다.

WSL 세션 프로세스 probe는 환경과 PPID를 POSIX 셸 내장 `read`로 나누어 읽는다. 프로세스마다 환경 변수별 `sed`·`head` 파이프라인을 반복하지 않는다. pane marker를 상속한 중간 셸도 부모 관계 계산에 포함하고, rollout FD 열거는 이를 소비하는 Codex 프로세스에만 수행한다. 첫 번째 환경 변수 값, 공백·등호를 포함한 경로와 기존 3초 예산을 보존한다. 현재 Codex 대화 선택은 §13.5의 SQLite lifecycle 기록이 우선이며, FD 부재는 미소비 복원 요청 판정의 보조 증거다. Codex 진단 도구는 distribution마다 terminal id로 정렬한 pane을 `WSL_CODEX_PROBE_BATCH_PANES`(4)개씩 묶어, 묶음당 게스트 셸 하나(`sh -c … laymux-wsl-codex-probe <도구> <pid> <id> …`)에서 순서대로 실행한다. 셸은 pane마다 `C<TAB>순번<TAB>종료 상태<TAB>JSON` 한 줄을 header/end sentinel 사이에 내고, 값은 argv로만 받는다. 같은 distribution의 묶음들은 동시에 돈다. 모든 대기는 원래 조회의 공통 3초 deadline까지이며, pane별 종료 상태·프로세스 식별 실패는 해당 pane에, 묶음 실행 실패·형식 오류·run panic은 그 묶음의 pane에 귀속한다. lifecycle 선택과 중복 ID 검증은 결과를 모은 뒤 기존 경로에서 수행한다.

**agent를 종료한 pane은 shell로 복원한다**([ADR-0195](../adr/0195-agent-session-cleared-on-shell-return.md), [ADR-0222](../adr/0222-agent-session-checkpoint-coordinator.md)). 판정 SoT는 Rust `get_terminal_session_attributions`다. 이 command는 live PTY의 generation과 native/WSL process liveness, 세 provider의 정확 귀속 결과를 한 verdict로 묶는다. 프론트 activity는 체크포인트 요청 힌트일 뿐 세션 삭제·보존 판정에 쓰지 않는다.

- `Identified(provider, sessionId)`는 그 ID만 기록하고 다른 provider ID를 제거한다.
- `NoAgent`는 세 ID를 제거한다. `ActiveButUnidentified`는 제공자가 하나로 확정되고 직전 제공자와 같을 때만 DB가 그 제공자의 직전 복원 정보를 보존한다. 검증 대상이면 종료 승인은 실패한다([ADR-0396](../adr/0396-partial-session-checkpoints.md)). process enumeration, provider 파일·DB, WSL probe의 I/O·parse 실패는 provider lookup 건강 상태로 별도 전달되어 `Unknown`이 되며 기존 ID를 삭제하지 않는다.
- process enumeration·provider 조회·IPC 실패와 아직 시작되지 않은 pane은 `Unknown`이다. 기존 ID를 보존하지만 파괴 전 checkpoint에서는 실패한다.
- resume startup을 요청한 terminal은 startup override를 선택한 즉시(PTY 생성 응답의 `sessionReady`보다 먼저) 15초 grace를 시작하고 backend `NoAgent`와 `ActiveButUnidentified`를 `Unknown`으로 승격한다. provider process가 먼저 보였지만 session store 귀속이 아직 준비되지 않은 경우까지 포함해 workspace 진입 저장이 방금 사용한 ID를 지우지 않게 하는 bounded grace다.
- `includeRuntimeStructuralState: false`(설정 비교 경로)는 runtime command를 호출하지 않고 기존 view 필드를 그대로 보존한다.

### 13.5 체크포인트 조정과 파괴 전 barrier

**Codex 종료 확인 결과의 수명 ([ADR-0366](../adr/0366-codex-close-proof-lives-through-fenced-save.md)).** 대상 탐색·입력·현재 화면 판독은 기존 25초 수집 기한 안에 완료한다. 프론트는 모든 확인이 끝난 뒤 `seal_codex_status_checkpoint(token)`으로 같은 token과 입력 차단 아래 저장 단계로 전환한 다음 checkpoint·종료 정리·기록 저장을 수행한다. 정상 종료용 봉인에는 모든 대상의 proof와 입력 절차 완료가 필요하다. 부분 저장용 봉인은 완료 승인을 금지한다(ADR-0396). 두 경우 모두 수집 기한이 지나면 봉인을 거절한다. 봉인 뒤에는 수집 기한이 지나도 저장용 proof를 유지하지만 추가 입력·화면 판독은 거절한다. final attribution의 현재 프로세스·generation·대화·rollout 재검증과 critical 이중 관측, DB 오류 차단은 유지한다. 실패 정리는 차단을 해제하고 성공은 창 파괴까지 유지한다. 빈 공유 서버 대화도 `/status`로 검증한 Fresh를 저장하며 파일 부재만으로 Fresh를 추정하지 않는다.

**Restart View ([ADR-0348](../adr/0348-restart-view-reuses-agent-session-restore.md)).** grid·stack layer·dock의 버튼과 터미널 장애 화면의 Restart View는 `lib/pane-restart.ts`에서 같은 pane의 중복 요청을 합친다. 살아 있는 대상 PTY는 `checkpoint_and_close_terminal_for_restart(id,generation?)`가 hidden eviction과 공통인 Rust transaction(`session_checkpoint/close.rs`)에서 대상별 입력 차단·mutation drain → frontend critical checkpoint → close를 완료한다. frontend는 `restart` 이유에 숨김 만료 조건을 적용하지 않고 기존 `flushSessionCheckpoint({requireConclusive:true, terminalIds:[id]})`로 안정 귀속·DB commit·`last*Session` 메모리 게시와 대상 확정 완료를 확인한 뒤 ACK한다. Rust는 close까지 입력 차단을 유지하고 무관한 pane의 입력은 허용한다. 미확인·저장 실패는 PTY를 유지하고 알림으로 표시하며, 지정 generation 교체는 종료 전에 거절한다. 성공 응답 뒤 restart epoch를 올리되 대상 삭제·profile 교체는 늦은 요청을 폐기한다. 새 mount는 기존 `TerminalView` startup restore 분기(설정된 provider 명령·복원 스위치·ID 검증·Fresh 정책)를 그대로 사용한다. 기존 terminal ID별 lifecycle 큐가 이전 mount cleanup과 새 create도 직렬화한다. 현재 CWD 전달과 출력 캐시 생략은 기존 Restart View 정책이다. 요청 store의 `restoreSession`은 이 경로에서만 켜며, Clear의 restart와 분할 CWD 시드는 기존 새 세션 시작을 유지한다.

GUI 초기 세션 로드는 저장된 workspace/pane/layer ID와 활성 layer를 레이아웃 템플릿 목록의 유무와 무관하게 복원한다. 템플릿이 비어 있다는 이유로 초기 `EmptyView` 구조를 남기지 않는다. 초기화 effect가 폐기되면 해당 로드의 늦은 성공·실패 응답은 store, 구성 저장 기준, 캐시 정리와 저장 차단 상태에 반영하지 않는다. 새 GUI의 유효한 복원을 이전 로드가 덮어쓰지 않도록 한다.

Unknown과 ActiveButUnidentified pane은 위 조건에 맞는 DB의 이전 검증 복원점을 보존하고 `needsRetry`·`unresolvedTerminalIds`로 확인 미완료를 알린다. 정상 pane은 독립적으로 저장한다. frontend에는 입력 snapshot 대신 DB가 실제 commit한 snapshot을 게시한다. DB 오류는 checkpoint 실패이며 종료/업데이트의 기존 barrier를 통과하지 않는다. 별도 구성 저장 성공을 세션 확인 완료로 취급하지 않는다.

`save_session_checkpoint`의 성공한 부분 commit은 UI 직접 저장과 native 요청 모두에서 Rust 재시도 worker를 깨운다. 부분 저장 알림 revision은 대화 identity 변경 revision과 분리한다. worker는 1초부터 간격을 두 배씩 늘려 재시도하고 간격은 watchdog 주기(5분)에서 멈춘다([ADR-0411](../adr/0411-bounded-checkpoint-waits.md)). 간격이 수렴한 뒤에는 풀리지 않는 pane이 있어도 귀속 조회 빈도가 watchdog과 같다. 대화 identity 힌트가 오면 정착 시간 뒤 바로 확인하고 1초부터 다시 시작한다. 재시도가 낸 부분 저장 알림은 현재 대기 deadline이나 시도 횟수를 초기화하지 않는다. 확인 완료는 저장 시작 전에 관측한 알림만 소비하므로 확인 도중 발생한 새 부분 commit은 다음 재시도로 남는다. DB의 `needsRetry`가 확인 미완료의 정본이며 알림은 그 조회를 시작하는 힌트다.

**명시적 종료의 저장 완료 재사용 ([ADR-0296](../adr/0296-committed-checkpoint-reuse-on-finalization.md), 업데이트 제외는 [ADR-0323](../adr/0323-update-checkpoint-follows-pty-ownership.md)).** checkpoint 수집 전 Rust가 PTY catalog·generation·인간 입력 revision·live 제목 revision·원시 제목·명령 실행 상태·CWD·distro·훅 힌트 revision의 capture token을 발행한다. 귀속 조회는 해당 capture에 검증한 Codex rollout 경로·파일 fingerprint와 실제 NoAgent 결과를 기록한다. SQLite checkpoint 저장 성공 뒤 모든 live terminal의 유일한 Codex ID가 실제 저장된 workspace/dock ID와 일치하거나, 초기 제목을 벗어난 대기 셸에 실행 명령·대화 제목·저장된 agent 복원점이 없고 해당 capture의 backend 조회도 NoAgent인 경우에 상태·파일이 그대로일 때만 opaque receipt를 발행한다. 부분/미식별/Fresh/RestorePending catalog, 과거 capture의 증거, 실행 중인 셸 명령, 실패한 저장은 receipt를 발행하지 않는다.

프론트는 최종 single-flight commit의 receipt와 frontend revision을 보관한다. 종료·업데이트는 기존 fence와 drain 뒤 `begin_codex_status_checkpoint`에 receipt를 제시한다. Rust가 메모리 snapshot·SQLite session/machine revision·settings/rollout 파일 fingerprint를 다시 확인해 `reusedCheckpoint=true`를 반환하면 동일 commit을 재사용하고 provider 파일/DB 및 WSL 조회·status 입력·이중 관측·checkpoint 재쓰기를 생략한다. 로컬 state.db revision 읽기는 수행한다. 입력 차단·터미널 기록 저장·인터럽트·종료 완료/실패 시 fence 정책은 유지한다. frontend 변경이나 진행 중인 checkpoint가 있거나 backend 확인이 실패하면 기존 검증 경로로 돌아간다. receipt는 재기동 후 재사용하지 않는다. 인간 입력은 공통 PTY FIFO enqueue 전에 revision을 증가시키며 protocol reply와 resize는 대화 변경 revision을 증가시키지 않는다.

Codex 0.160.1 공유 서버는 앱 재시작의 resume 직후 새 훅과 TUI lifecycle 진단을 모두 생략할 수 있다. 이때 `PtyHandle.session_restore_request()`의 검증된 실행 요청 ID를 **현재** OSC 제목과 현재 프로세스 저장소의 최상위 rollout에 대조한다. 해당 generation에서 실제 실행한 요청만 후보이며 settings의 과거 ID를 직접 읽지 않는다. 일반 입력이 RestorePending 유예를 소비한 뒤에도 이 대조는 가능하다. 제목이 아직 없거나 파일 검증에 실패하면 Unknown으로 기존 복원점을 보존하고, 다른 대화 제목은 이전 요청 ID를 사용할 수 없다. 이 후보를 채택해도 최종 저장의 generation·충돌·이중 관측 검사는 유지한다.

[ADR-0295](../adr/0295-codex-continuous-conversation-checkpoint.md): 훅 우선 Codex의 대화 귀속은 일반 자동 저장과 종료 확인이 공유한다. `codex_session/conversation`은 provider 조회 전 PTY generation과 live 제목 revision을 캡처하고, 현재 프로세스가 선택한 대화 또는 같은 저장소·배포판의 유일한 제목/훅 대화를 검증한다. 파일 I/O 뒤 세대·제목·훅 연결을 다시 확인한다. 훅만 있는 ID는 정확한 최상위 rollout을 요구하며 파일 부재를 Fresh로 합성하지 않는다. 설치 helper의 현재 상태는 이 복원 증거의 조건이 아니다. 훅 수신과 제목 변경은 합쳐지는 저장 힌트이며 대화 복원 상태의 영속 SoT는 로컬 state.db이며 훅은 저장 힌트다. native 조회 뒤 프로세스 생존은 한 번의 fresh snapshot으로 모든 pane에 판정한다. WSL은 이 checkpoint의 관측 경계 이후 시작된 guest 스캔(세 provider가 공유, [ADR-0335](../adr/0335-shared-wsl-guest-observations.md))을 사용하고, 더 오래된 화면용 생존 캐시나 표시 폴링이 재사용하는 run으로 현재 ID를 지우지 않는다. guest 후보가 없을 때는 환경을 읽지 못한 프로세스가 있을 수 있으므로, 기존 WSL 생존 판정도 종료를 확인한 경우만 NoAgent이며 나머지는 Unknown이다. 조회 사이 provider 전환·종료·실패·generation 변경을 확인하면 이전 ID를 현재 대화로 확정하지 않는다. critical 저장은 기존 두 번의 안정 관측을 계속 요구한다.

Codex WSL 조회의 3초 deadline은 native 조회가 끝난 뒤 WSL process 탐색 직전에 시작한다. distro 탐색과 모든 WSL SQLite 조회 대기가 이 예산을 공유하고, SQLite 도우미는 distribution마다 pane 4개씩 묶어 게스트 셸 하나에서 실행하며 묶음끼리는 병렬이다([ADR-0335](../adr/0335-shared-wsl-guest-observations.md)). native DB의 잠금·읽기 지연이 정상 WSL pane의 조회 시간을 소진하지 않는다. 각 조회 실패는 해당 terminal의 `Unknown`으로 남긴다.

[ADR-0238](../adr/0238-codex-lifecycle-storage-checkpoint.md): Codex의 TUI thread/start·thread/resume 진단은 프로세스 incarnation에 결부된 현재 대화 선택 증거다. 새 대화 ID에 턴 입력·rollout이 없을 때만 `Fresh(provider, sessionId)`를 반환한다. 이중 관측에는 ID까지 포함하고 pane에는 `lastAgentFresh=codex`를 저장하여 다음 시작을 설정된 명령의 resume 없는 실행으로 만든다. WSL SQLite는 앱 옆에 동봉된 정적 Linux `laymux-wsl-codex-probe`가 해당 distro 안에서 읽기 전용 트랜잭션으로 조회한다. 도구는 PID·pane marker·프로세스 이름을 검증하고 기존 3초 예산 안에 JSON을 반환한다. Python·sqlite3 실행 파일·훅·사용자 패키지 설치는 필요 없다. 도구 누락·실행 실패·조회 오류는 Unknown이다. TUI 전환·loop 증거가 모두 없는 native 구버전은 아래 레거시 후보 검증을 유지하며 WSL은 미식별로 남는다.

[ADR-0405](../adr/0405-native-codex-log-floor.md)에 따라 네이티브 Codex 턴 표시에서만 자동 증가 로그의 첫 행 번호를 최대 64건, 처음 확인한 뒤 30초까지 보관한다. DB 경로·생성 시각·프로세스 UUID를 구분한다. 매 조회마다 최신 PID 귀속과 첫 행의 소유자를 같은 읽기 트랜잭션에서 확인하고 해당 범위의 lifecycle·보조 스레드·기록 파일을 다시 검증한다. 행 삭제, 만료, 메타데이터 부재, 미지원 스키마면 첫 행부터 다시 찾는다. 저장과 종료 확인은 항상 새로 찾는다.

[ADR-0258](../adr/0258-codex-retained-loop-session-attribution.md): 선택 이후의 정확한 최상위 `Shutdown` 또는 루트 `Agent loop exited`는 그 선택을 폐기한다. 시작 기록이 대화별 정리로 사라졌으면 같은 process UUID에서 종료되지 않은 유일한 최상위 `session_loop` 후보를 정확한 rollout과 대조하여 복구한다. 폐기된 선택 이후의 loop만 후보가 된다. 이전 대화의 종료는 지연될 수 있으므로 그 종료 이후의 활동을 요구하지 않는다. 미완료 전환·복수 후보·미확인 파일은 복구를 차단하며 fresh를 합성하지 않는다. 살아 있는 명시적 선택은 늦은 이전 대화 활동보다 우선한다. native도 읽기 트랜잭션을 사용하며 WSL 도우미는 동일 트랜잭션의 `{process_uuid, rows}` 객체를 반환한다. 복구 선택 키는 process UUID·대화 ID에 결부되어 정리로 첫 행이 바뀌어도 안정적이다. TUI 전환·loop 증거가 모두 없는 native 구버전만 레거시 후보 검증을 사용한다.

[ADR-0256](../adr/0256-codex-thread-settings-preserve-fresh.md): native·WSL 공통 lifecycle 판정은 `session_loop`의 정확한 대화 ID와 submission ID, 최상위 submission의 `op: ThreadSettings` 형식이 확인된 설정 변경을 턴 입력으로 세지 않는다. 모델만 바꾼 새 대화는 rollout이 없으면 fresh를 유지한다. 실제 입력·중단·종료·미확인 loop 기록은 기존처럼 fresh 자격을 취소하며, 이후 설정 변경으로 되살리지 않는다. resume와 rollout 손상·중복 판정도 유지한다. 파일 나이는 아래 ADR-0267에 따라 lifecycle 증거가 없는 구버전 후보에만 적용한다.

Windows 빌드 전에 Linux/WSL에서 `bash scripts/build-wsl-probe.sh`를 실행한다(Rust/C 컴파일러와 readelf는 개발·CI 의존성뿐이다). `tools/wsl-codex-probe`는 기존 bundled rusqlite를 사용하며 CRT도 정적 링크한다. 스크립트는 ELF의 interpreter/NEEDED 부재를 검사하고 `src-tauri/gen/wsl/`에 스테이징한다. Windows build.rs는 도구 부재를 실패시키고 실행 파일 옆에 복사하며 NSIS resources도 같은 파일을 동봉한다. release workflow는 같은 commit의 Linux 빌드 artifact를 Windows job에 전달한다. 사용자 WSL의 PATH에서 도구를 찾거나 실행 중 다운로드하지 않는다.

부모 `session_loop` 안의 subagent 초기화 행은 DB의 thread ID가 자식일 수 있다. 부모 span과 열이 다르면 자식의 정확한 rollout header로 보조 역할을 검증한 행만 제외한다. 이 역할 확인에는 복원 나이 제한을 적용하지 않고, 한 snapshot에서 같은 보조 ID는 한 번만 검증한다. 파일이 없거나 손상되었거나 다른 최상위 대화라면 불일치를 숨기지 않는다. ID가 일치하는 일반 loop 후보도 보조 역할을 나이 제한 없이 확인하여 제외한다.

[ADR-0267](../adr/0267-codex-live-session-age-policy.md): 현재 프로세스의 명시적 Codex 대화 선택과 유일한 미종료 최상위 loop 복구는 rollout mtime이 `codex.sessionMaxAgeHours`를 넘겨도 유효하다. native/WSL 공통 판정은 나이 인자를 받지 않으며 정확한 header ID·최상위 역할·파일 유일성 검증을 유지한다. 나이 제한은 lifecycle 증거가 없는 native 구버전 후보 조회에만 남고, 만료된 후보를 이전 대화로 대체하지 않는다. rollout·설정 파일을 수정하지 않으며 프로세스 귀속·generation·중복 소유권·이중 관측 barrier도 유지한다.

레거시 native Codex 후보는 정확한 rollout header 또는 같은 process UUID의 temporary-structured 진단으로 보조 스레드임이 증명된 경우만 건너뛴다. 새 후보의 rollout 누락·만료·손상·경로 중복은 이전 대화로 fallback하지 않는다. lifecycle 선택 경로에서는 늦게 도착한 이전 요청의 로그가 현재 선택을 되돌리지 않도록 요청별 첫 관측 순서를 사용한다. 일반 메시지에 인용된 span과 teardown 로그는 선택 완료 증거가 아니다.

native·WSL 모두 현재 PID의 최신 process UUID와 그 UUID의 첫 로그 ID를 `thread_id` 유무와 무관하게 남아 있는 전체 행에서 구한다. threadless 로그만의 부분 인덱스는 사용하지 않는다. 공용 로그가 먼저 정리되면 그 최소 ID가 보존된 thread/start·thread/resume보다 뒤로 이동하거나 현재 UUID 자체가 조회에서 빠지므로, 이를 시작 경계로 삼으면 정상 대화가 `ActiveButUnidentified`로 잘못 분류된다. 이후 lifecycle·레거시 후보 조회는 계속 선택된 정확한 process UUID로 제한한다.

실행 중 미식별 상태의 예외는 WSL Codex의 **정확한 process 선택 + rollout FD 부재**를 provider adapter가 관측 map으로 전달한 경우로 제한한다. map 값 `true`는 해당 증거, `false`는 관측됐지만 예외 대상이 아닌 후보(native·모호·FD 존재), key 부재는 아직 후보를 관측하지 못했음을 뜻한다. provider probe 뒤의 fresh liveness에서 처음 Codex가 보이면 `Unknown`으로 남기고 기존 복원점을 소비하지 않는다. 일반 session ID `None`(후보 검증 실패·중복·모호한 PID 포함) 자체는 예외의 증거가 아니며, native/다른 provider에는 FD 부재 증거를 합성하지 않는다. 최종 snapshot에서 pending provider/ID가 다른 pending 또는 정확한 귀속과 중복되면 pending만 거부하고 소비한다.

[ADR-0232](../adr/0232-unconsumed-resume-checkpoint.md)는 위 startup grace와 아래 critical 허용 판정을 확장한다. Rust가 검증한 명시적 resume 요청은 PTY handle에 generation-local로 보관한다. 첫 비프로토콜 입력 enqueue 또는 정확한 귀속/다른 provider/복수 provider 관측 전까지, 건강한 `NoAgent`나 동일 provider의 `ActiveButUnidentified`를 `RestorePending(provider, sessionId)`로 반환한다. 프론트는 이 요청 ID를 저장하고 이중 안정 관측에서도 허용한다. 방문 여부나 15초 경과로 소비하지 않으며, protocol reply와 resize도 소비하지 않는다. 일반 입력(Local·Remote·Automation·MCP·sync CWD)은 공통 PTY FIFO 진입 전에 소비한다. 조회 실패·generation 교체·신규 CLI·profile startup·viewer에는 예외를 적용하지 않는다. 따라서 저장된 ID만으로 실행 중인 임의 세션의 업데이트를 허용하지 않는다.

모든 일반 저장은 프론트 `flushSessionCheckpoint`의 단일 in-flight 경로를 지난다. 실행 중 요청은 버리지 않고 한 번의 trailing pass로 합치며, 수집 도중 `frontendMutationRevision`이 바뀌면 최신 store 상태로 다시 수집한다. 설정 변경이 있을 때만 구성 저장을 요청하고, 세션은 별도 `save_session_checkpoint`로 저장한다. 실제 DB commit revision을 `checkpointCommitId`로 사용한다. 관련 그룹·pane·귀속·UI 상태는 같은 transaction으로 commit하며 구성 저장은 세션 행을 교체하지 않는다. provider 조회 자체가 실패한 경우 빈 map으로 축약하지 않고 `Unknown` coverage로 남긴다.

정상 종료는 Ctrl+C를 보내기 전에 마지막 `close` checkpoint를 저장한다. 종료가 시작되면 공통 `flushSessionCheckpoint` 진입점에서 그 외 요청을 거부한다. 따라서 `persistSession`을 거치지 않는 native watchdog·update·eviction 요청도 Ctrl+C 뒤의 shell/미식별 상태를 재수집해 마지막 복원점을 지울 수 없다. native 요청에는 오류 ACK를 반환하며 기존 close 저장은 완료한다. `exit.interruptTerminals`는 이 일반 종료의 인터럽트만 제어하고, 업데이트의 critical checkpoint와 updater 자식 정리 경로에는 적용되지 않는다.

checkpoint 저장 성공 후에는 수집 시작 시점과 같은 view를 가진 workspace·dock pane의 `lastCwd`와 세 provider의 `last*Session` 필드를 메모리에도 반영한다(삭제 포함). 따라서 이후 `Unknown` 조회나 숨김 PTY 종료 뒤 저장·재마운트는 마지막 commit된 복원점을 사용하며, 앱 기동 때 읽은 과거 값으로 되돌아가지 않는다. 저장 실패 시에는 반영하지 않고, 저장 중 교체·삭제된 view와 현재 레이아웃·포커스는 보존한다. 값이 같은 pane·컨테이너 참조는 유지하고, 동기 metadata 게시에 따른 revision 증가분은 이미 저장한 commit에 포함해 자체 게시만으로 provider 조회를 반복하지 않는다. 수집·저장 중 발생한 실제 변경은 계속 trailing checkpoint를 요구한다. 이는 ADR-0222의 마지막 commit 보존 규칙을 적용하는 것이며, 아직 한 번도 시작하지 않은 pane의 기존 복원점도 그대로 보존한다.

Rust watchdog은 5분마다 프론트에 checkpoint를 요청한다. Codex의 유효한 훅 관찰과 live 제목 식별자 변경·소실은 `session_checkpoint/hints`의 revision을 올린다. 500ms 동안 합친 뒤 같은 frontend coordinator에 일반 저장을 요청하고, 저장 중 들어온 힌트는 다음 pass에 남긴다. ACK의 commit revision을 DB의 미확인 상태와 대조한다. 쓰기 성공이라도 Unknown이 남으면 힌트를 소비하지 않고 새 이벤트 없이 1초부터 최대 30초까지 지수 backoff로 재시도한다. 오류 ACK도 같은 재시도 경로를 사용하고, 종료 fence 중에는 1초 뒤 확인한다. 확인 완료 후에만 dirty revision을 소비하며 5분 watchdog으로 돌아간다. spinner만 바뀐 제목과 오래된 훅·subagent는 저장 힌트가 아니다. agent 완료 알림, backend 3초 activity reconcile에서 실제 판정이 바뀐 때, workspace 진입과 문서 foreground 복귀도 저장 힌트다. 앱 최초 진입·workspace 전환·foreground 복귀는 resume startup 유예가 끝나는 15초 뒤 catch-up을 한 번 예약한다. 시간 경과만으로 activity를 전체 재발행하지 않는다.

업데이트는 `download → 서명 검증 → finalization fence → 승인 mutation drain → PTY 소유권에 따른 인계 또는 checkpoint → updater on_before_exit 자식 정리/file-lock wait → install/restart` 순서다. mutation admission permit은 Local·Remote·Automation·MCP 입력, Automation frontend action과 terminal 생성/종료의 전체 수명을 덮으며 lx group command·sync-CWD 주입·xterm protocol reply도 같은 gate를 통과한다. sync-CWD permit은 PTY write 이후의 propagation marker·authoritative CWD·event까지 유지된다. Automation action은 backend HTTP waiter가 5초에 timeout되어도 frontend의 늦은 `automation_response`까지 detached permit을 유지한다. fence 이후 새 permit은 거부하고 기존 permit, controller operation, timeout/fault 뒤 아직 끝나지 않은 live PTY worker completion과 handle 제거 시 별도 격리한 retired completion을 최대 16초 기다린다. close mutation permit을 보유한 채 fault 여부와 무관한 worker completion을 live registry에서 격리 목록으로 옮기므로, 제거 뒤 fault가 발생해도 drain이 둘 사이의 공백을 관측할 수 없다. Windows process-tree helper도 1초 deadline으로 제한해 정지한 `taskkill`이 hidden eviction의 대상 fence를 무기한 붙잡지 못한다. 여러 hidden target의 유계 teardown은 병렬로 실행하고 scope guard가 모든 command 반환에서 fence를 해제하므로 fence-held 시간이 pane 수에 선형으로 늘어나지 않는다. fence 중 들어온 terminal create와 일반 TerminalView close는 admission 밖에서 취소를 기다린 뒤 normal permit으로 생성 또는 정리돼, 실패한 checkpoint 뒤 생성 요청이 유실되거나 pane 삭제와 겹친 backend PTY가 고아로 남지 않는다. critical checkpoint는 같은 terminal generation과 귀속 결과를 150ms 간격으로 두 번 관측하고 검증 대상 terminal이 `Identified`, `NoAgent` 또는 ADR-0232의 `RestorePending`이며 CWD 조회도 성공할 때만 ACK한다. StrictMode에서 정리된 listener가 이미 받은 request도 오류 ACK해 backend timeout까지 침묵하지 않는다. drain·checkpoint 실패 또는 timeout이면 fence를 풀고 installer를 시작하지 않는다. 숨김 terminal eviction은 ADR-0231에 따라 backend command가 대상 terminal별 입력 fence부터 대상 critical checkpoint와 PTY close까지 한 트랜잭션으로 소유하며, 프론트는 ACK 직전 숨김 eligibility를 다시 검사한다. backend가 실제로 닫았다고 반환한 pane만 unmount하고, 동시에 visibility·timeout이 바뀐 닫힌 pane은 eviction set 전이를 현재 hook이 즉시 재평가해 remount하며, 실패한 대상은 재시도한다.

숨김 자동 종료는 PTY 생성 완료(`sessionReady=true`)인 pane만 요청하며, backend도 live handle이 없는 요청은 fence 없이 반환한다. [ADR-0231](../adr/0231-hidden-eviction-target-scoped-input-admission.md)과 [ADR-0389](../adr/0389-scope-pane-creation-to-eviction-targets.md)에 따라 입력, 개별 PTY 생성, 자동화 분할·스택의 승인은 실제 터미널 ID에 결부된다. 분할·스택은 원본 슬롯의 모든 터미널 ID를 사용한다. 대상과 겹치는 승인 작업, 기존 generic mutation과 대상 worker completion을 drain한다. 다른 pane의 입력과 PTY 시작은 계속 진행한다. 범위를 특정하지 못하는 generic 변경과 일반 PTY 종료는 회수 중 기존 승인을 따른다. scope는 오류·취소에도 RAII로 해제된다. 업데이트의 전역 fence는 별도이며 신규 eviction을 막고 진행 중인 eviction과 모든 terminal 입력을 bounded drain한다. 미진입 pane의 저장된 resume ID는 보존하고 live coverage에 없는 pane을 critical 실패로 추가하지 않는다. 회수 저장 중 분할·스택이 레이아웃을 변경하면 기존 변경 번호 검사와 후속 체크포인트로 반영한다.

Desktop/Remote 입력과 protocol reply, Automation REST direct write, MCP write/execute 모두 실제 대상 PTY의 승인을 얻는다. REST 쓰기는 전역 레지스트리에서 핸들을 복제한 뒤 락 밖에서 완료를 기다리므로 다른 터미널의 시작과 입력을 지연시키지 않는다.

Windows child wait와 PID tree kill은 handshake로 상호 배제한다. kill claim 동안 wait thread는 종료된 child의 OS handle을 유지하므로 PID가 재사용된 무관한 process에 `taskkill`이 적용되지 않는다. 숨김 eviction의 ACK 전 eligibility는 timer hook이 계산한 최신 만료 집합이다. timeout이 늘거나 hidden→visible→hidden으로 연속 숨김 epoch가 초기화되면 대상은 그 집합에서 빠지고 backend close 전에 오류 ACK된다.

업데이트 검증 대상은 fence/drain 뒤 Rust의 실제 PTY handle 종료 책임으로 결정한다([ADR-0323](../adr/0323-update-checkpoint-follows-pty-ownership.md)). `is_backend_owned()`인 데몬 PTY는 재결합하므로 대화 ID 확정을 요구하지 않는다. GUI 소유 PTY ID만 내부 요청의 `terminalIds`에 싣고, 이 목록이 비면 `requireConclusive=false`, 하나라도 있으면 true다. GUI 소유 PTY가 하나라도 있으면 읽기 기반 귀속의 기존 critical 검증에 실패할 때 설치를 중단한다. 이 경우와 PTY가 하나도 없을 때는 전체 레이아웃·CWD·관측한 복원 정보와 출력 캐시를 저장한다. 업데이트는 Codex 상태 확인과 종료용 receipt 재사용을 호출하지 않는다.

**데몬 전용 인계([ADR-0403](../adr/0403-daemon-update-incremental-handoff.md)).** Rust가 실제 PTY가 하나 이상이고 모두 데몬 소유임을 확인하면 `daemonHandoff=true`를 보낸다. `persist-session`의 기존 저장 조정기는 프로세스·WSL 귀속 재탐색을 생략하고 Rust 메모리에서 CWD만 읽는다. 설정과 레이아웃·표시 변경 번호, CWD가 같으면 마지막 DB 커밋을 재사용한다. 저장 도중 인계 요청이 합류하면 직전 저장 결과를 후속 처리에 넘기며, 후속 처리가 실패해도 이미 교체한 과거 커밋을 반환하지 않는다. 최초이거나 바뀌면 최신 상태를 저장하고, 실행 중 터미널의 에이전트 ID는 미확인으로 두어 SQLite의 기존 복원 규칙을 적용한다. CWD 조회나 저장 실패는 오류 ACK로 설치를 멈춘다. 이 인계는 종료용 대화 확정 증거를 새로 만들지 않는다.

일반 다운로드 중 `daemon-update-outputs`는 실제 workspace 레이어·dock pane별로 출력을 나누어 저장한다. 같은 인스턴스의 중복 등록 키와 퀵 터미널은 제외한다. 인계할 때는 미리 저장한 작업을 멈추고 진행 중인 파일 쓰기를 기다린다. 같은 직렬화 함수·출력 변경 번호·저장 한도의 성공 기록은 건너뛰고 나머지를 저장한다. 실패한 쓰기는 성공으로 재사용하지 않는다. 일반 전체 저장과 직렬화해 오래된 쓰기가 나중에 덮지 못하게 한다. 고아 정리는 다음 기동 때 수행한다.

**훅 우선 종료 복원점 ([ADR-0295](../adr/0295-codex-continuous-conversation-checkpoint.md)).** 명시적 종료 fence와 drain 뒤 공통 귀속이 확인한 ID를 현재 Codex PID·시작 시각·저장소·PTY generation·live 제목과 연결한다. resume 직후 시작 훅이 없어도 정확한 프로세스 선택은 사용할 수 있다. 레지스트리의 대화 보존·phase·UI lease·진단 만료는 유지하며 SessionEnd·subagent·설정 루트 충돌은 제목 기반 증거가 아니다. 검증한 pane에는 초안 삭제·리사이즈·`/status` 입력을 하지 않는다. 토큰은 증거 종류와 제목 snapshot을 보존한다. 저장 시 공통 귀속 결과와 batch 프로세스 snapshot을 재검증하고 I/O 뒤 토큰·입력 fence를 다시 확인한다. 수집 기한은 ADR-0366의 봉인 전까지만 적용한다. 중복 ID와 critical 이중 관측도 유지한다. 설치 파일 제거 자체는 이미 증명한 현재 대화를 무효화하지 않으며, 현재 대화 증거가 없을 때만 아래 fallback을 적용한다.

**부분 저장과 종료 승인 ([ADR-0396](../adr/0396-partial-session-checkpoints.md)).** 명시적 종료에서 Rust는 프로세스·설정 탐색에 실패한 대상의 ID와 사유를 따로 반환한다. 확인 가능한 pane의 입력을 모두 기다린 뒤 실패가 있으면 부분 저장 전용으로 봉인한다. 기한·토큰·입력 차단을 지키며 정상 응답과 훅은 재검증하고, 실패한 pane의 증거는 사용하지 않는다. 공통 탐색 또는 봉인 자체가 실패하면 일반 귀속으로 저장을 시도한다. 종료·업데이트의 필수 대상은 두 관측의 세대·상태·제공자·ID를 각각 비교한다. 달라진 대상은 미확인으로 두고 안정된 다른 pane과 함께 저장한다. 직전 DB 복원 정보는 동일 콘텐츠·프로필·configDir에서만 보존한다. Codex로 확인된 대상의 조회 실패는 Unknown에도 provider를 실어 다른 제공자의 대화를 복원하지 않는다. 두 관측의 제공자가 다르거나 Codex 확인 실패와 다른 제공자의 현재 귀속·실행 증거가 겹치면 제공자 없는 ActiveButUnidentified로 처리한다. 또한 현재 확인된 다른 pane의 대화 ID를 복제하지 않는다. 실패 시 출력 캐시도 시도하고 기존 오류를 전달한다. 부분 저장은 종료 완료·재사용 receipt·업데이트 성공 ACK를 만들지 않으며 종료 정리용 Ctrl+C를 보내지 않는다.

**종료 단계와 화면 판독 ([ADR-0400](../adr/0400-codex-close-progress-and-status-dialog.md)).** 명시적 종료에서는 현재 동작과 경과 시간을 한 줄로 표시한다. 동시 확인 중에는 아직 끝나지 않은 pane을 표시한다. 종료 시도별로 단계 전환·대상 순번·입력창 판정·실패와 경과 시간을 로컬에 기록한다. 입력, 화면, 제목, 경로, 대화 ID, 토큰과 오류 원문은 제외한다. 프론트는 현재 화면의 마지막 `›` 또는 `»` 입력줄을 검사하며 내장 명령 선택 표시는 별도로 검사한다. Rust는 기존 카드 외에 Codex 0.179.0의 Session status 창도 지원한다. 제출 후 현재 화면의 헤더·탭 목록·Overview 필드·키 안내가 일치할 때만 왼쪽 방향키를 한 번 보내고, 그 이후 화면에서 Session 탭의 유일한 전체 UUID를 읽어 Esc로 닫는다. 이동 뒤에는 이전 카드를 사용하지 않는다. 기존 세대·제목·저장소 검증은 유지한다.

**Codex 종료 확인 옵션 ([ADR-0270](../adr/0270-codex-status-checkpoint-probe.md), [ADR-0278](../adr/0278-codex-status-current-screen.md)).** `codex.verifySessionOnExit`(기본 true)는 명시적 앱 종료의 마지막 checkpoint 직전에만 실행된다. 일반 종료는 backend 입력 fence와 drain을 획득한다. 업데이트는 이 입력 기반 확인을 호출하지 않는다([ADR-0323](../adr/0323-update-checkpoint-follows-pty-ownership.md)). frontend는 실제 xterm에서 대기 중인 텍스트 composer를 검사하고, backend의 고정 단계 IPC로 Backspace·Delete를 128쌍씩 보내고 빈 composer를 확인한다(최대 32회). 삭제를 마친 뒤 `/statu`를 넣는다. 지원하는 모델·권한 선택 메뉴는 확인 후 Esc로 닫는다. 사용자가 창 닫기를 확정하고 `exit.interruptTerminals`가 켜져 있으면, 입력창 바로 위의 Codex 작업 중단 표시를 확인해 Esc를 한 번 보내고 유휴 상태를 기다린다([ADR-0390](../adr/0390-cancel-codex-task-before-close-verification.md)). builtin Status가 선택된 화면을 확인한 경우에만 Enter를 보낸다. 기본 키맵 확인 실패, 중단을 허용하지 않았거나 중단 뒤에도 남은 진행 작업, 첨부·미지원 모달·Vim·재연결과 미지원 화면은 실패 처리한다. 일반 저장과 숨김 pane 정리는 입력을 주입하지 않는다.

조회는 generation·Codex 프로세스·기한에 결부된 토큰을 사용한다. 좁은 pane은 일시적으로 최소 96×40으로 확장한다. frontend의 geometry lease가 기존 parser drain·guarded fit 경로로 xterm을 먼저 고정하고, backend가 순서가 부여된 PTY geometry를 적용한다. Enter 직전 출력 sequence를 기준으로 기존 rendererless xterm checkpoint provider가 이후 출력을 반영한 현재 viewport를 직렬화한다. frontend가 출력 sequence와 독립적으로 화면 내용·generation·geometry의 안정화를 기다리고 최신 sequence를 전달한다. pane 확인은 최대 15초이며 backend의 25초 한도는 discovery부터 전체 확인을 봉인하기 전까지 적용한다(ADR-0366). backend가 generation·현재 출력 sequence·geometry를 확인한 뒤 마지막 완전한 status 카드(기존 테두리 카드 또는 Codex 0.160의 현재 응답 헤더와 유일한 전체 Session UUID가 확인된 테두리 없는 카드)의 전체 UUID를 읽어 정확한 rollout ID·최상위 역할 또는 Fresh를 확인한다. 결과는 해당 fence 수명에서만 통합 귀속에 합쳐지며 중복 ID와 critical 이중 관측은 그대로 적용한다. 유휴 상태의 대화를 저장한 뒤 전체 터미널의 기존 Ctrl+C 정리·캐시 순서를 적용하고, 원래 크기를 복구하며 실패 시 fence를 해제한다. 조회 중 창 크기가 바뀌었으면 lease 해제 후 기존 resize 경로로 다시 맞춘다. 성공한 일반 종료는 창 파괴까지 입력 fence를 유지하고, 저장 완료 표시가 있는 경우에만 기존 pane 종료 정리를 허용한다. 수집 토큰 만료는 입력 fence를 자동 해제하지 않는다. 봉인한 저장 결과는 수집 기한으로 만료하지 않으며 저장 완료 IPC는 같은 token·fence와 봉인 상태를 검사한다. 실패한 종료 준비에는 사용자가 종료를 취소하고 돌아갈 수 있는 선택을 제공한다. 진행 중인 준비가 실제로 끝나기 전에는 취소를 제공하지 않아 늦은 Enter가 돌아온 입력창에 도착하지 않게 한다.

native 대상의 `CODEX_HOME`·`CODEX_SQLITE_HOME`·실행 인자·CWD는 sysinfo의 OS 조회로 읽고 Laymux 환경으로 대체하지 않는다. 사용자·프로젝트·시스템 설정을 TOML로 검사하며 CLI config/profile/CWD override, 편집 키 변경, Vim, 별도 설정 include·sqlite_home 설정은 미지원으로 거부한다. 편집 키와 충돌하지 않는 chat 방향키 변경은 허용한다. WSL은 해당 배포판 안에서 `/proc/<pid>/cwd`의 실제 경로와 마지막 OSC 경로의 ancestor, Codex 홈과 `/etc/codex`를 검사한다. 정적 guest script에 값은 argv로만 전달하며, 읽기는 3초와 설정 크기 제한을 적용한다. 설정 파일·디렉터리 symlink는 guest에서 따라 읽고, 끊어진 링크·접근 실패·불완전 응답은 입력 전에 거절한다. 설정 검사로 이미 실행 중인 TUI의 메모리상 키맵까지 증명할 수는 없으므로 실행 중 키맵 변경이나 다른 설정의 대화로 전환한 상태는 지원 범위 밖이다.

테두리 없는 status 카드는 현재 builtin 응답 헤더와 유일한 `Session`/`Session ID` 전체 UUID를 읽는다. `Server`를 포함한 부가 필드의 추가·누락·순서 변경·반복과 메타데이터의 연속 행 들여쓰기는 허용한다. UUID 자체의 hard wrap만 값 열에 정렬되어야 한다. 중복/잘린 UUID와 응답 메시지·모달을 거부하며, 마지막 카드의 ID가 불완전하면 과거 카드로 대체하지 않는다. 화면에서 읽은 ID는 별도로 현재 프로세스·실행 환경·rollout에 대조한다. 실제 dev 실패 화면을 Rust parser와 xterm 셀 격자 테스트가 공유한다.

WSL 설정 경로의 부모가 일반 파일임을 guest에서 확인하면 그 아래 설정은 존재할 수 없으므로(`ENOTDIR`) 해당 경로만 부재로 처리한다. 프로젝트의 `.codex`가 빈 일반 파일이거나 정상 symlink가 일반 파일을 가리키는 경우도 포함한다. 사용자 홈·상위 프로젝트·시스템 설정 검사는 계속하며, 접근 불가·끊어진 링크처럼 부재를 확인할 수 없는 경우에는 입력을 차단한다. 기존 `.codex` 파일을 변경하거나 디렉터리로 교체하지 않는다.

WSL 설정 검사 오류는 배포판·Codex PID·실패 단계(`stage`)·대상 경로(`path`, guest 검사 실패 시)를 포함한다. 프로세스 디렉터리 부재/접근 실패, 실제 CWD 해석 실패, 끊어진 설정 symlink, 파일 종류·읽기 권한·크기 조회·개별/전체 크기 제한·인코딩·부모 디렉터리 접근 실패를 구분한다. WSL 실행/시간 초과/종료 실패와 응답 헤더·완료 마커·레코드 인코딩 오류도 각각 식별한다. guest 오류의 단계와 경로는 stderr의 NUL 구분 프레임으로 전달하며 종료 상태와 추가 stderr 진단을 함께 표시한다. 외부 문자열 필드는 제어 문자를 이스케이프하고 최대 512바이트 뒤 생략 표시를 붙인다. 설정 내용이 담기는 stdout은 오류에 포함하지 않으며, 오류는 기존 IPC 문자열로 전달한다.

WSL에서 UNC rollout 조회가 파일을 찾지 못했어도 곧바로 Fresh로 확정하지 않는다. 해당 배포판의 정적 script가 동일한 깊이 제한으로 symlink를 따라 실제 기록 부재를 확인해야 한다. 기록이 발견되거나 링크가 끊어졌거나 접근에 실패하면 조회를 실패시켜 기존 복원 ID를 보존한다. 이 추가 확인에도 3초 제한을 적용한다.

Codex 확인 실패 진단에는 대상 terminal ID를 보존한다. 프론트는 현재 workspace 또는 Dock 위치, 공간 순서 pane 번호, 터미널 제목(없으면 label/profile)으로 표시하고 해당 pane 작업을 수동으로 종료한 뒤 재시도하도록 안내한다. 다중 실패는 대상들을 함께 표시하며 레이아웃에서 사라진 대상은 원래 ID를 유지한다. 업데이트는 이 확인을 실행하지 않으며, 저장 자체의 오류만 update checkpoint ACK를 통해 Remote에도 전달한다. 초기 설정 등 미지원 메뉴는 composer로 취급하지 않는다. 현재 화면 판독은 마지막 `/status` 카드와 composer 복귀를 요구하며 불완전한 새 카드 대신 이전 카드의 ID를 채택하지 않는다.

[ADR-0278](../adr/0278-codex-status-current-screen.md)은 새 출력 바이트만 읽던 조건을 현재 화면 판독으로 대체한다. 제출 IPC가 반환한 generation·sequence·geometry를 기존 xterm checkpoint provider에 전달하고 scrollback budget 0으로 현재 viewport만 받는다. 바이트가 새로 출력되지 않은 셀도 이 화면에 포함된다. 동일 화면이 180ms 안정된 뒤 backend가 최신 sequence와 일치하는 화면의 활성 버퍼(일반/대체)에서 마지막 카드만 판독한다. 과거 카드가 남아 있어도 현재 builtin 선택에는 영향을 주지 않으며 Ctrl+L로 화면 기록을 지우지 않는다. token·fence·프로세스·rollout 검증은 유지한다.

### 13.6 시작 시퀀스

Automation/MCP 서버는 GUI와 독립적으로 시작한다. 실패 시 GUI는 계속 실행하고 네이티브 IPC로 서버 상태를 조회해 실패 원인과 재시도 버튼을 표시한다. 재시도는 공유 HTTP 서버만 다시 시작하며 PTY와 에이전트를 유지한다. 서버 상태·발견 파일·멱등 재시도 계약은 [api-contracts.md §12.2](api-contracts.md#122-포트-규칙), 결정은 [ADR-0374](../adr/0374-mcp-server-failure-recovery.md)을 따른다.

설치 훅 갱신 검사는 [ADR-0289](../adr/0289-agent-hook-update-notification.md)에 따라 세션 로딩 완료 뒤 시작한다. `agent-hook-updates.ts`가 하나의 진행 중 promise로 자동 검사와 알림·Settings의 설치·갱신·제거를 직렬화하고 60초 후속 검사 및 포커스 복귀 검사를 소유한다. Rust `agent_hooks/updates.rs`는 native와 실행 중인 사용자 WSL(Docker 내부 배포판 제외)의 기본 폴더 및 최근 관찰의 사용자 지정 폴더를 검사한다. 20초 검사 예산 뒤 남은 대상은 미확인 오류로 보고한다. store는 원시 대상·오류·이번 실행에서 닫은 안내 키·진행 중 대상만 저장하며 `AgentHookUpdateNotice`는 갱신 필요를 파생해 작업을 막지 않는 알림으로 표시한다. 갱신은 선택한 provider·배포판·실제 configDir로 기존 manage의 `update`를 호출한 뒤 재검사한다. Settings는 같은 상태 필드로 경고와 버튼을 표시하며 수동 변경 뒤 큐 안에서 새 전체 검사를 수행한다. 읽기 실패 시 알려진 갱신 대상을 최신 상태로 지우지 않는다. 설치되지 않았거나 이미 제거된 대상은 자동·갱신 동작으로 새로 설치하지 않는다.

선택 설치된 Claude·Codex·Grok 훅은 [ADR-0282](../adr/0282-optional-agent-hook-installation.md)의 별도 관찰 경로이며 상태 감지 선택은 [ADR-0283](../adr/0283-opt-in-hook-task-state.md)를 따른다. PTY 생성 시 `LX_AGENT_HOOK_TOKEN`을 새로 발급한다. helper는 stdin JSON에서 세션 식별자·이벤트·도구 이름 등 메타데이터만 추출해 상속한 Automation host/port로 전송하며 프롬프트·도구 인자·대화 내용은 버린다. Rust 유계 레지스트리는 실행 환경·provider·대화별 관찰을 보관한다. 수신 진단의 pane ID는 과거 서버가 상속한 값일 수 있으며 현재 활동의 증거가 아니다. 현재 PTY 세대·실제 프로세스·정확한 대화·배포판과 설치 상태를 재검증한 snapshot만 UI로 반환한다. UI는 provider별 `stateDetection=hooks`일 때 이 snapshot을 우선하고, 원시 `heuristicTask`를 별도로 유지하여 설정 해제·만료·조회 실패 시 복귀한다. 진행·입력 대기 이벤트는 60초, 검증 응답은 6초가 지나면 우선권을 잃는다. ADR-0355에 따라 유휴·종료 이벤트는 현재 귀속이 계속 검증되는 동안 나이만으로 폐기하지 않는다. 늦은 이전 turn·subagent·PTY 교체를 거부한다. Codex 공유 서버는 [ADR-0284](../adr/0284-codex-title-hook-binding.md)에 따라 현재 TUI의 관리된 OSC 제목 식별자를 훅 전체 ID와 유일하게 대조한다. `TerminalSession.codex_hook_title`은 live OSC 단일 패스만 갱신하는 세대·revision 결합 원시값이며 표시용 제목이나 복원 화면을 재사용하지 않는다. 다른 제목·빈 제목·셸 경계·앱 종료는 연결을 폐기한다. 프로세스 기반 조회가 Codex 실행만 확인하고 대화를 특정하지 못할 때만 이 대체 경로를 사용한다. 현재 TUI 생존·실행 환경·제목 설정·훅 설치를 검증하고 파일 I/O 후 제목과 대화 귀속을 다시 확인한다. 축약 ID 충돌이나 설정 루트 중복은 거부한다. 일반 저장과 종료에서 이 연결을 복원점 증거로 사용하는 조건은 ADR-0295를 따르며, 진행·입력 대기 phase의 기한을 늘리지 않는다.

```
[useSessionPersistence 로드]
    │  settings.json → stores 적용
    │  workspace pane ID 복원 (안정 ID)
    │  orphan 캐시 정리
    ▼
[useTerminalStartupCoordinator]
    │  active workspace + visible dock + terminal-backed FileViewer 후보 계산
    │  Automation 요청 → foreground FileViewer → focus → workspace → dock 우선순위
    │  앱 전체에서 시작 슬롯 1개 부여
    ▼
[선택된 TerminalView 마운트 / 나머지는 dark placeholder]
    │  Unicode provider + SerializeAddon + inspector/scroller 등록
    │  terminal-output-v3 listener 선등록 (DOM renderer 불필요)
    ├─ loadTerminalOutputCache(paneId)
    │     → legacy cache의 SerializeAddon alternate-buffer suffix 제거
    └─ createTerminalSession(cwd: lastCwd, startupCommandOverride)
          → PTY가 마지막 CWD에서 시작
          → 응답 cwd = 실제 적용된 시작 디렉터리 → session.cwd + 스토어 시딩
            (resume pane 은 accepted OSC 7 을 못 내므로 이 값이 유일한 CWD)
          → Claude restoreSession이면 `claude --resume <id>`, Codex restoreSession이면
            `codex resume <id>`만 허용해 실행
          → 두 provider ID가 동시에 있으면 어느 것도 실행하지 않고 새 shell로 시작
          → attach_terminal_output(state + sequenced snapshot + nextEnvelopeId)
          → xterm reset
          → normal-buffer cache
          → "--- session restored ---" 구분선 + viewport 높이만큼 개행
          → live snapshot
          → backend 최종 bracketed-paste mode 합성
          → snapshot 이후 sequenced delta 재생
          → host가 0축이어도 rendererless xterm buffer/checkpoint가 계속 파싱
    │
    ├─ createTerminalSession 성공 (host 크기와 무관)
    └─ ResizeObserver가 최초 양의 크기 관측
          → terminal.open() + fit + WebGL/focus
          → xterm 첫 onRender
          → 두 조건이 모두 충족되면 현재 슬롯 완료
          → 다음 대기 TerminalView 마운트
          → 생성 실패는 즉시 완료, 신호 누락은 10초 watchdog 후 진행
```

Pane control bar의 **Restart View**는 이 앱 시작 복원 흐름의 명시적 예외다. 현재 runtime terminal store의 CWD(아직 보고되지 않았으면 저장된 `lastCwd`)로 기존 PTY를 종료한 뒤 새 PTY를 생성한다. 이때만 `restoreCwd` 설정과 무관하게 그 CWD를 전달하며, 출력 캐시와 Claude/Codex resume 복원은 건너뛴다. 재시작 요청은 첫 새 세션 생성이 끝나면 소비되므로, 이후 프로필 변경 등 일반 재생성은 원래의 복원 정책을 다시 따른다.

재시작 요청 상태(`epoch`/`cwd`/`fresh`)의 SoT 는 `stores/terminal-restart-store.ts` 다([ADR-0113](../adr/0113-workspace-clear-activity-owned.md)). `PaneGrid` 와 single-pane `Dock` 이 각자 자기 pane 의 항목만 구독한다 — 로컬 state 가 아니라 store 를 SoT 로 둔 이유는 재시작 요청을 컴포넌트 밖에서도 넣을 수 있게 하려는 것이다(지금은 각 컴포넌트의 Restart View 버튼만 이 경로를 쓴다). pane 이 제거되면 `forgetRestart`, 세션 복원처럼 pane 배열이 통째로 갈리는 경로는 기동 시 `gcStale` 이 정리한다.

출력 캐시는 과거 로그와 scrollback을 복원하기 위한 데이터이므로 normal buffer만 저장한다. 종료 시점에 Claude Code·vim 같은 TUI가 alternate buffer를 사용 중이어도 그 일시적인 전체 화면과 mouse/bracketed-paste 같은 live terminal mode는 새 PTY 세션으로 넘기지 않는다. 이전 버전이 alternate buffer 활성 상태에서 저장한 캐시는 normal buffer 직렬화 뒤에 `DECSET 1049` suffix가 붙어 있으므로, 복원 시 `normalBufferOnly`가 해당 suffix를 제거한다. 이를 제거하지 않으면 새 xterm이 alternate buffer에 고정되어 `baseY=0`으로 남고 scrollback과 scrollbar가 사라진다.

퀵 터미널은 quick-terminal-store가 일회성 ID와 표시 상태를 소유한다. 숨길 때 TerminalView를 마운트한 채 유지한다. pane과 SyncGroup을 공유하지 않으며 출력 캐시와 레이아웃 복원에서 제외한다. [ADR-0409](../adr/0409-quick-terminal-daemon-handoff.md)에 따라 일반 셸과 같은 PTY 데몬을 사용한다. WebView의 localStorage에는 ID·프로필·표시 여부만 두고, 재기동 시 최소화된 경우에도 해당 데몬 셸을 다시 연결한다. 힌트만으로 새 셸을 시작하지 않는다. 셸의 실제 작업 폴더는 유지하며 새 GUI는 OSC 7을 받기 전까지 프로필의 기본 경로를 현재 CWD로 보고하지 않는다. 명시적으로 닫거나 프로필을 교체하거나 앱을 정상 종료하면 자식을 정리한다. 데몬 비활성·시작 실패로 로컬에서 생성한 경우 기존 전체 저장 보호를 유지한다.

퀵 터미널에서 방향 탐색은 기존 선택을 기준으로 하되 삭제·클리어 등 배경 pane을 조작하는 단축키는 동작하지 않는다. Remote를 위한 메모리 체크포인트는 유지하고 종료 시 디스크 출력 캐시 등록은 생략한다.

PC 제목 표시줄의 ID 배지는 UUID 앞 8자리를 표시한다. 배지 클릭, Remote의 기존 ID 복사 버튼, 두 화면의 `pane.copyIdentifier` 단축키는 전체 `quick-<UUID>`를 복사한다. MCP `open_quick_terminal`은 PC 표시와 PTY 준비를 요청한다. 반환 ID나 복사한 ID를 `focus_terminal`·`write_to_terminal`·`read_terminal_output`의 `terminal_id`에 사용한다. 최소화된 셸에 포커스를 요청하면 워크스페이스 이동 없이 표시한다. 종료된 ID는 다른 셸로 연결하지 않는다([ADR-0395](../adr/0395-quick-terminal-mcp-id.md)).

Remote 퀵 터미널은 ensureQuickTerminal 브리지로 기존 PC 셸을 재사용한다. 새로 생성하면 PC에서는 숨긴 상태로 시작한다. 셸 생성이 실패하면 다음 요청에서 다시 생성한다. 대기 시간 초과만으로는 생성 중인 셸을 폐기하지 않는다. Remote는 현재 연결에서만 복귀할 ID를 기억하고, 준비된 퀵 터미널을 기존 출력 소켓과 입력 표면에 연결한다. 최소화는 PC 창과 무관하다. 빈 워크스페이스에서도 가장자리로 열 수 있고 복귀할 터미널이 없으면 출력을 숨긴다.

시작 조정 상태의 SoT는 frontend `terminal-startup-store`다. 후보 수집과 슬롯 전이는 `lib/terminal-startup-coordinator.ts`의 순수 함수가 담당하고, `PaneGrid`·single-pane `Dock`·terminal-backed `FileViewer`는 같은 reveal 집합을 소비하며, `TerminalView`는 PTY 준비와 첫 render 신호를 결합해 완료를 보고한다. 이미 reveal된 terminal은 `known`인 동안 다시 숨기지 않는다. 아직 준비되지 않은 현재 slot owner가 workspace 전환 등으로 `eligible`에서 빠지면 즉시 slot을 반납하고 다음 eligible terminal을 reveal한다. 이전 owner의 늦은 settle은 현재 slot을 바꾸지 않는다([ADR-0127](../adr/0127-terminal-startup-slot-follows-eligibility.md)).

#### 설정 snapshot 단일 경로

Remote 기기 로컬 선호의 MCP 변경은 PC snapshot과 분리한다([ADR-0243](../adr/0243-settings-mcp-scoped-discovery-and-remote-device-bridge.md)). `remote-settings-schema.json`을 Rust 설명·검증과 Remote JS가 함께 사용하며, 현재 controller의 heartbeat로 snapshot → 변경 요청 → 기기 localStorage 저장·기존 UI 적용 → 확인 응답을 교환한다. `clientId`·revision·유효기간을 양쪽에서 확인하며 호스트에는 영속하지 않는다. 기기가 확인하지 않은 변경은 성공으로 응답하지 않는다.

`get_settings_context`는 현재 human-control owner로 기본 설정 범위를 도출한다. Local은 PC, 유효한 Remote lease는 기기 로컬, 전환·만료는 미확정이다. 요청 출처 증명이 아니므로 명시적인 사용자 대상이 우선한다. 연결 정책은 어느 표면에서도 PC `/remote`다. 플로팅 MCP 변경은 `keybar.floating`을 저장하고 기존 컨트롤을 다시 렌더한다. 전체 표시를 꺼도 개별 구성은 보존한다.

UI 종료 영속, 시작 hydration, Automation REST, MCP 설정 도구는 서로 다른 설정 조립 로직을 갖지 않는다.

```
조회/MCP validate
    → collectSettingsSnapshot()
    → settings/workspace/dock store + backend CWD/session id 합성

UI 시작 hydration
    → applySettingsSnapshot(settings, includeStructural=true)

MCP/REST 쓰기
    → Rust strict validate + revision 확인
    → settings.applySnapshot bridge
    → saveAndApplySettingsSnapshot(settings, includeStructural=false)
    → save_settings 성공 후 settings store 적용
      (Remote enabled 전이는 backend snapshot + owner gate + cloud tunnel에도 원자적으로 게시)
```

일반 설정 patch는 workspace/layout/dock 구조를 바꾸지 않으며, 구조 변경은 전용 Automation/MCP 흐름을 사용한다. 저장이 실패하면 런타임 store도 바꾸지 않아 디스크와 현재 UI가 갈라지지 않는다. 자세한 도구·검증·민감값 계약은 [api-contracts.md §12.7](./api-contracts.md)과 [ADR-0032](../adr/0032-llm-settings-introspection-and-safe-mutation.md)를 따른다.

**활동 상태 초기 동기화 (webview 리로드).** 백엔드 `AppState`는 webview 리로드에도 생존하므로 인터랙티브 앱 인식이 유지되지만, 프론트 활동 스토어는 리마운트로 비워진다. `useSyncEvents` 는 마운트 시 `get_terminal_states` 를 1회 호출해 살아있는 앱의 `interactiveApp` 활동을 재시드한다. 인스턴스가 늦게 등록되는 레이스는 스토어 구독으로 흡수하며, 모든 대상이 매칭되면 구독을 해제한다. 라이브 이벤트가 더 신선한 분류를 이미 적용했으면 덮어쓰지 않는다. ([ADR-0009](../adr/0009-process-tree-interactive-app-liveness.md))

라이브 제목으로 앱을 직접 특정하지 못하면 확인된 PTY 자식 프로세스를 본문 배너보다 우선한다. Grok 시작 화면의 `Coming from Claude Code?` 같은 다른 에이전트 안내 문구가 현재 Grok을 셸이나 Claude로 바꾸지 않는다. Grok의 새 세션 훅 `SessionStart.source=new`는 턴 실행 전 유휴 상태로 처리한다([ADR-0356](../adr/0356-grok-hook-task-state-and-safe-clear.md)).

### 13.7 Workspace Pane ID

- Pane ID는 `pane-{uuid8}` 형식으로 생성되며 로컬 state.db에 저장
- 세션 간 안정적 — 캐시 파일 키로 사용
- 기존 ID 없는 설정은 마이그레이션 시 자동 생성

### 13.8 Pane 식별자 3종 (issue #256)

Pane을 가리키는 식별자는 용도가 다른 3가지가 공존한다. 혼동하지 말 것.

| 식별자       | 형식                                  | 용도                                                                               | 안정성                    |
| ------------ | ------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------- |
| `terminalId` | `terminal-pane-{uuid8}`               | **안정 참조** — write/focus의 1차 식별자, `LX_TERMINAL_ID` env var                 | 세션 간 안정              |
| `paneIndex`  | `WorkspacePane[]` 0-based 배열 인덱스 | **레이아웃 조작** — `split_pane`/`remove_pane`/`resize_pane`/`swap_panes` 파라미터 | split 삽입 순서에 종속    |
| `paneNumber` | 화면 읽기 순서 1..N                   | **표시 + 사람/AI 지칭** — 컨트롤바 배지, "N번 pane으로 보내"                       | 레이아웃 따라 실시간 변동 |

- `paneNumber`는 `ui/src/lib/pane-numbers.ts`의 `computePaneNumbers()` **단일 함수**에서 (y 우선, 동일 y는 x 오름차순; eps 0.01) 도출하는 **파생값**이다. 어디에도 저장/캐시하지 않으며 panes가 바뀌면 재계산된다.
- `WorkspaceSelectorView`의 pane 요약 행과 Direct Remote `/remote/v1/navigation`의 active workspace pane 배열도 이 `paneNumber` 오름차순으로 렌더/응답한다. 단, 표시 순서만 정렬하며 포커스와 `PaneMinimap.highlightIndex`, 원격 응답의 `paneIndex`는 레이아웃 조작용 원본 배열 인덱스를 계속 사용한다.
- `paneIndex`(배열)와 `paneNumber`(공간)는 다를 수 있다. 예: 좌우 분할 후 왼쪽을 다시 가로 분할하면 배열은 `[좌상, 좌하, 우]`지만 읽기 순서는 `좌상=1, 우=2, 좌하=3`.
- **스택 슬롯**([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)): 번호는 레이어 단위다. 슬롯 읽기 순서 안에서 그 슬롯의 레이어를 스택 순서로 연번하므로, 레이어 셋을 가진 오른쪽 슬롯과 단일 왼쪽 슬롯은 `왼쪽=1, 오른쪽 레이어=2·3·4` 가 된다. 같은 슬롯의 레이어는 같은 `paneIndex` 를 공유하므로 터미널 하나를 가리킬 때는 terminal id 나 `paneNumber` 를 쓴다.
- 자동화 노출: `list_terminals`/`get_active_workspace`의 각 pane(번호↔terminalId 매핑), `get_active_workspace`의 `focusedPaneNumber`, `identify_caller`의 `pane.number`와 `neighbors.{dir}.paneNumber`에 포함된다.
- 번호 직접 주소 지정: `write_to_terminal`/`read_terminal_output`/`focus_terminal`는 `terminal_id` 대신 `pane_number`(+옵션 `workspace_id`)를 받을 수 있다. 브리지 `terminals.resolveByNumber`로 호출 시점에 terminalId로 해석하며, `terminal_id`가 주어지면 항상 우선한다. 번호는 휘발성이므로 지속 참조는 `terminal_id`를 쓴다.
- `paneNumber`는 spawn-time env var로 주입하지 않는다(레이아웃 변경 시 stale). 자기 번호가 필요하면 `identify_caller`의 `pane.number`를 라이브 조회한다.
- **workspace name invariant**: 신규 생성/rename 적용 시 `workspace.name`의 모든 공백류는 `-`로 치환하고 앞뒤 공백은 제거한다. 예: `"My Workspace"` → `"My-Workspace"`. 마이그레이션은 하지 않으며, 기존 데이터는 다음 rename 이후 이 규칙이 적용된다. 콜론(`:`)은 정규화하지 않으므로 이름에 남을 수 있다 — locator 파싱은 이를 고려해 마지막 `:` 기준으로 분리한다(아래).
- **식별자 복사 (issue #276)**: 컨트롤바 `PaneNumberBadge`를 클릭하거나 `pane.copyIdentifier` 키바인딩(기본 `Ctrl+Alt+C`)을 누르면 해당 pane의 식별자를 클립보드에 복사한다. 포맷은 `ui/src/lib/pane-numbers.ts`의 순수 함수 `formatPaneIdentifier()`가 생성하며, `lx:pane:<workspaceName>:<paneNumber>` 형태다. 예: `lx:pane:Default:1`. 이 문자열은 자동화/MCP `write_to_terminal`·`read_terminal_output`·`focus_terminal`에서 `terminal_id` 또는 `pane_ref`로 그대로 사용할 수 있다. MCP는 locator를 마지막 `:` 기준으로 분리해(`rsplit_once`) 마지막 세그먼트를 pane number, 그 앞 전체를 workspace name으로 본다(이름에 `:`가 있어도 안전). 그런 다음 workspace name을 현재 workspace 목록에서 id로 해석한 뒤 `terminals.resolveByNumber` 경로로 terminalId를 찾는다. `paneNumber`는 휘발성이므로 복사값도 시점 참조다. 배지는 `workspaceId`와 `workspaceName`이 주어진 컨트롤바 컨텍스트(PaneGrid)에서만 클릭-복사 가능하며, dock 등 번호 없는 위치에서는 비대화형 라벨로 렌더된다.

### 13.9 WebView2 프로세스 실패 복구 (Windows)

WebView가 UI 전체이므로, WebView2 browser나 main frame renderer가 죽으면 GUI는 살아 있어도 화면이 멈춘다. Windows GUI는 메인 WebView의 `ProcessFailed`를 구독하고, 업데이트와 같은 데몬 인계로 자신을 다음 GUI로 바꾼다([ADR-0336](../adr/0336-webview2-process-failure-gui-restart.md)). 코드는 `src-tauri/src/webview_recovery/`다. 정책(`policy.rs`)·재시작 기록(`history.rs`)·안내문(`notice.rs`)은 플랫폼 중립이고, 구독(`process_failed.rs`)과 재기동(`relaunch.rs`)은 Windows 전용이다. Linux에는 복구가 없다.

```
[setup 끝] with_webview → controller().CoreWebView2() → add_ProcessFailed (한 번)
    ▼
[ProcessFailed, UI 스레드] args(kind·Reason·ExitCode·ProcessDescription·FailureSourceModulePath) 읽기
    │  frontend 침묵 = now − 마지막 health report 도착(없으면 구독 시작) (ADR-0080 report 시각)
    │  assess(kind, 침묵) → Record | Wait | Recover | Ignore,  tracing 기록
    │  Ignore 이외의 사건은 §8.8 로컬 진단에 제출 (복구 결정과 독립)
    ▼ Recover (세션 로그오프·종료 중이면 중단)
[worker] claim_restart(cache/webview-recovery.json)
    ├─ Granted(기록 완료) → 인계(인계 표시 → title 선택 → terminate_child_processes → title 저장)
    │                     → CreateProcessW(상속 없음) "laymux.exe --relaunch-after <pid>" → exit(0)
    │                       (기동 실패면 MessageBoxW: 예 → 기록·다시 기동)
    └─ Exhausted | Unrecorded → MessageBoxW(예/아니요) → 인계
          ├─ 예   → 기록 → 다음 GUI 기동 → exit(0)
          └─ 아니요 → exit(0)   (유예 시간 안에 다시 연 GUI가 재결합)
[다음 GUI main()] --relaunch-after: 그 PID가 끝날 때까지 최대 10초 대기 → run() → 레이아웃 복원·재결합
```

| `ProcessFailedKind` | 판단 |
| --- | --- |
| `BROWSER_PROCESS_EXITED`, `RENDER_PROCESS_EXITED` | Recover |
| `RENDER_PROCESS_UNRESPONSIVE` | 프론트 침묵 ≥ 30초(`WEBVIEW_HANG_SILENCE_MS`)면 Recover, 아니면 Wait |
| 그 밖의 종류·모르는 값 | Record(WebView2가 스스로 복구하거나 main frame이 남는다) |

- 무응답 보고는 응답받지 못한 입력 약 15초 뒤에 오고, dev 실측에서는 새 입력 없이 반복되지 않았다. 그래서 정지 시간은 보고 횟수가 아니라 프론트의 1초 health report(api-contracts §12.1)가 끊긴 시간으로 잰다. 한 번 Recover로 판단하면 그 프로세스의 이후 보고는 Ignore다.
- 재시작 예산: `webview-recovery.json`(`{"restartsMs": [...]}`, 설정 cache 디렉터리)에 자동 재시작 시각을 둔다. 지금 앞뒤 10분 안의 기록이 2개 이상이면 소진이다. 허가된 재시작은 다음 GUI를 띄우기 전에 기록한다. 기록을 읽거나 쓰지 못하면 재시작하지 않고 묻는다. 파일이 없거나 파싱되지 않으면 기록 0이다. 사용자가 대화상자에서 고른 재시작도 기록한다.
- 다음 GUI는 이전 GUI가 끝난 뒤 시작한다. 그래서 고정 Automation 포트, lx endpoint, WebView2 프로필을 이전 GUI가 놓은 뒤에 잡는다. std `Command`(Tauri `restart`)로 띄우면 이전 GUI의 listen 소켓을 물려받아 포트를 잡지 못한다.
- 새 GUI는 마지막으로 commit된 복원점으로 시작한다. 죽은 프론트는 checkpoint·출력 캐시를 남기지 못한다. 데몬 터미널은 재결합해 화면을 다시 그린다(§8.23). GUI 소유 PTY는 새로 시작한다.
- 같은 프로세스에서 페이지를 reload하면 `TerminalView`가 같은 id로 `create_terminal_session`을 다시 불러 `Session '…' already exists`로 실패한다. 그래서 Reload는 복구 수단으로 쓰지 않는다.
- dev 검증은 [dev-repro-methodology.md §4.8](../dev-repro-methodology.md)을 따른다.

---

### 종료·업데이트 진행 UI (ADR-0264)

명시적 PC 창 닫기는 [ADR-0372](../adr/0372-desktop-exit-confirmation.md)에 따라 `close-confirmation-store`의 사용자 결정을 기다린다(`exit.confirmBeforeExit`, 기본 true). 앱 루트의 `CloseConfirmationModal`이 표시하며 취소하면 종료 handler를 해제한다. ‘다시 보지 않기’는 승인 시 구성 snapshot 저장에 성공한 뒤 false를 적용한다. 이 단계 이후에만 `begin_app_close(interruptTerminals)`와 종료 진행 UI가 시작된다. 닫기를 확정할 때의 종료 설정을 저장 전 Esc와 저장 후 Ctrl+C에 함께 적용한다.

준비 실패·지연의 손실 예외는 [ADR-0279](../adr/0279-lifecycle-explicit-loss-override.md)를 따른다. 일반 종료의 `손실 감수하고 종료`는 저장 완료를 기다리지 않고 창을 닫는다. 업데이트 준비가 실패하면 Rust snapshot의 `canForceInstall`이 켜지고 PC·Remote에 손실 경고와 `손실 감수하고 업데이트`가 표시된다. 이 버튼은 `force: true`로 같은 채널·후보 설치를 다시 수락하며, 권한은 새 확인 또는 설치 수락 때 소모된다. 새 다운로드·서명 검증 및 입력 fence/drain을 완료한 뒤 frontend checkpoint·Codex 확인·인터럽트·캐시를 생략하고 기존 설치기 정리 경로로 진입한다. 설치 모듈 `app_update_install.rs`가 이 분기를 소유한다. 일반 경로의 실패 중단은 유지한다. 강행처럼 checkpoint 요청이 없는 경우도 업데이트 preparing/installing 이벤트가 일반 frontend persistence를 차단한다. dev lifecycle preview의 `error`로 두 실패 화면의 버튼과 경고를 검증하며 강행 버튼은 비활성이다.

`LifecycleModal`은 App 루트에서 native dialog로 표시하여 Settings 패널의 unmount와 분리한다. Settings의 업데이트 진입점과 상단 UpdateButton은 `lifecycle-store.openUpdate`로 동일한 모달을 연다. 이 두 사용자 진입점은 `openUpdate({ check: true })`로 열어, 업데이터가 활성이고 `idle`이며 손실 감수 강제 설치 제안(`canForceInstall`)이 없을 때만 `check_app_update`를 즉시 1회 호출한다. 진행 중 작업·실패 상태를 보여 주려고 여는 경로(닫기 실패, dev preview)는 확인하지 않는다. 확인 실패는 모달 오류로 표시한다. 다운로드는 최소화할 수 있고 preparing/installing 진입 시 다시 표시한다. 창 종료는 `begin_app_close`로 업데이트 설치와 상호 배제한 뒤 `saveBeforeClose(report)` → PTY close → destroy 순서다. 창 종료 요청은 하나로 합치며 저장 실패나 지연은 자동 강제 종료 대신 사용자의 명시적 종료 선택을 기다린다. 지연됐던 저장이 완료되면 정상 종료할 수 있다.

업데이트 진행은 Rust UpdateManager의 `preparation {stage,completed,total,warning,activity?}`을 사용한다. `useSessionCheckpointLifecycle`은 업데이트 요청을 받으면 일반 checkpoint를 차단하고, 데몬 전용이면 `handoff`(터미널 인계 준비), 그 외에는 `checkpoint`와 `caching`으로 진행한다. 필요한 저장과 표시 문맥 전송을 완료한 뒤 ACK한다. 업데이트는 `exit.interruptTerminals`와 무관하게 Ctrl+C를 보내지 않는다. PTY 데몬이 세션을 업데이트 너머로 유지하므로(ADR-0308) 인터럽트는 보존할 작업만 끝내기 때문이다. Ctrl+C 정리(`prepareTerminalExit`)는 명시적 종료에만 쓴다([ADR-0314](../adr/0314-update-never-interrupts-terminals.md)). 업데이트 ACK 기한은 40초이며 진행 IPC는 유효한 native request ID와 preparing 상태를 검사한다. idle 복귀 시 일반 checkpoint 차단을 해제한다. Remote는 같은 snapshot과 공유 문구·CSS로 native dialog를 표시하며, 설치 상태 뒤 단절만 재연결 대기로 표시하고 목표 실행 버전 확인 후 완료한다.

**유한 대기([ADR-0411](../adr/0411-bounded-checkpoint-waits.md)).** 체크포인트와 업데이트 준비가 기다리는 응답은 모두 `checkpoint-deadline.ts`를 거친다. 백엔드 호출 한 건은 `callStage`, 여러 호출을 묶은 대기는 `withStageDeadline`이며 한도는 10초다. 응답 없는 CWD·귀속 조회와 영수증은 기존 실패 경로로 내려가 일반 저장이 이전 값을 보존한 채 끝난다. 뒤따를 저장이 데몬 인계면 조정기가 진행 중인 일반 저장의 귀속 조회를 끊는다(`collectSessionCheckpoint`의 `skipAttribution`). 아직 보내지 않은 조회는 보내지 않고, 그 저장은 조회 실패와 같은 경로로 커밋한 뒤 인계가 이어진다. 인계는 귀속 조회를 하지도 기다리지도 않는다. 확정이 필요한 저장의 조회는 끊지 않는다. CWD 조회 `get_terminal_cwds`는 터미널 카탈로그 락을 메인 스레드 밖에서 기다린다. 설정·세션 저장, 출력 쓰기, 진행 보고, 표시 문맥 전송은 단계 이름이 든 오류로 실패한다. 응답 없던 세션 저장 뒤에는 이전 커밋 번호를 재사용하지 않는다. 기한을 넘긴 호출이 응답하기 전에는 `callStage`가 같은 단계(출력·표시 문맥은 같은 pane·터미널)의 새 호출을 보내지 않고 바로 실패시킨다. 느린 백엔드에 조회가 쌓이지 않고 늦게 도착한 옛 쓰기가 새 쓰기를 덮지 못한다. 60초 넘게 응답이 없으면 잃어버린 호출로 보고 한 번 다시 보내며, 또 응답이 없으면 보류를 두 배씩(최대 30분) 늘린다. 포기한 설정·세션 쓰기가 끝내 도착하면 `persist-session.ts`는 그 대상을 다시 쓸 때까지 설정을 저장된 것으로 보지 않고 커밋을 재사용하지 않는다. 요청마다 `useSessionCheckpointLifecycle`이 Rust의 `timeoutMs`보다 5초 이르고 `requestedAtMs` 이후 흐른 시간만큼 짧은 기한을 둔다. 그때까지 끝나지 않으면 현재 단계와 미응답 호출을 밝혀 오류 ACK하고, 도착했을 때 이미 기한이 지난 요청은 처리하지 않는다. 응답했거나 만료된 요청의 남은 단계는 아무것도 바꾸지 않는다. 업데이트 준비 플래그는 요청 시작 때 켜고 실패·만료 때 내리며, 성공 뒤에는 네이티브 상태가 내린다. 코디네이터는 마지막 판정과 같은 동기 구간에서 진행 중 표시와 대기 옵션을 함께 비운다. 끝난 실행에 뒤늦게 합류하는 요청이 없고, 실패한 실행의 파괴적 범위가 다음 인계에 섞이지 않는다. Rust는 요청 결과와 늦은 ACK를, 프론트는 기한을 넘긴 단계와 늦은 응답을 `state.db` 옆 `checkpoint.jsonl`에 남긴다. 프론트가 끝까지 침묵하면 Rust는 메인 스레드가 응답하는지도 함께 기록한다. 업데이트가 아닌 요청의 같은 종류 실패는 5분에 한 줄로 묶는다.

**진단 기록([ADR-0412](../adr/0412-app-diagnostic-log-and-export.md)).** 릴리스 빌드는 콘솔이 없어 `tracing` 출력이 버려진다. `app_log::init`이 표준 출력 계층 옆에 파일 계층을 설치한다. 파일 계층은 수준과 대상으로 받을 사건을 고르고 그 상한(정보)을 구독자에 알려 전역 최대 수준을 이전과 같게 유지한다. 받은 사건은 호출 지점(대상과 `src`)마다 한도를 세고, 남길 것만 한 줄짜리 기록으로 만들어 256건 큐에 넣는다. `log` 크레이트를 거친 사건은 필드에 실린 원래 대상과 위치를 지점으로 쓴다. 프론트의 기록은 위치가 없어 콘솔 기록과 수명 주기 단계의 두 지점으로 센다. 한도를 넘긴 사건은 문구를 만들지 않고 수만 센다. 그 수는 구간이 끝난 뒤 그 지점이 다시 기록할 때나, 1분에 한 번 모든 지점의 끝난 구간을 거둘 때 `records skipped` 줄로 나간다. 로그를 남기는 스레드는 파일을 쓰지 않는다. 전용 `app-log` 스레드가 가림 처리를 하고 `state.db` 옆 `app.jsonl`에 쓰며, 수명 주기 단계는 `lifecycle.jsonl`에도 쓴다. 이 스레드만 두 파일을 쓰므로 다른 진단 파일의 쓰기 락을 기다리지 않는다.

업데이트와 종료는 `lifecycle` 대상으로 단계를 남긴다. 업데이트는 `update check finished` → `update install requested`(받지 않으면 `update install refused`) → `update download started` → `update downloaded; preparing terminals` → `terminal input drained` → `session checkpoint saved` → `update prepared; starting the installer` 순서다. Windows는 이어서 `installer teardown started` → `installer teardown finished; the installer starts next`를 남기고 프로세스가 끝난다. 정리 훅은 Windows의 updater만 부른다. 그 밖의 플랫폼은 `update installed; restarting`을 남기고 재시작한다. 새 프로세스의 `app started`는 `pid`가 다르다. 어느 단계에서 실패하든 `UpdateManager::fail_operation`이 `update failed`에 그때의 상태 단계와 사유를 남긴다. 상태 락을 잡지 못해 화면에 알리지 못한 실패도 사유는 남긴다. 상태 단계는 화면이 쓰는 값이라 다운로드 전의 재확인도 `Downloading`이다. 멈춘 자리는 그 앞의 마지막 `lifecycle` 줄로 읽는다. 종료는 `app close started`(또는 `app close refused`), 취소하면 `app close cancelled`(받지 않으면 `app close cancel refused`), 프로세스가 끝날 때 `app exit started`와 `app exit finished`를 남긴다. 프론트의 종료 저장이 끝나지 않은 사유, 실패의 원인과 스택, 사용자의 선택(`forced by the user`·`cancelled by the user`·`the save finished late`), 계속 기다리기와 다시 물은 일은 `lifecycle-store`가 `logLifecycle`로 보낸다. 이 기록은 `frontend` 대상이지만 수명 주기 파일에도 남는다. 종료 화면의 미리보기에서 누른 선택은 보내지 않는다.

큐가 비기를 기다리는 곳은 네 지점이고 최대 1초다. 프로세스가 곧 끝나는 세 지점은 설치 프로그램 실행 전 정리의 끝(`release_installer_file_locks`), 설치 뒤 재시작 직전, `RunEvent::Exit`의 끝이다. Windows의 updater는 정리 훅이 돌아오면 설치 프로그램을 시작하고 곧바로 프로세스를 끝내므로 그 뒤에는 기록할 기회가 없다. 나머지 하나는 내보내기 직전이다. 방금 일어난 일까지 묶음에 넣는다. 네 지점은 아직 알리지 않은 건너뛴 수도 함께 내보낸다.

WebView는 `main.tsx`의 첫 import인 `frontend-log-install.ts`에서 기록기를 설치한다. 다른 모듈이 평가되다 난 오류도 받는다. `window`의 `error`·`unhandledrejection`과 `console.error`·`console.warn`을 원래 동작을 유지한 채 `record_frontend_log`로 보낸다. 이 기록기는 콘솔 호출마다 WebView의 메인 스레드에서 돌기 때문에 호출이 읽는 양에 상한을 둔다. 한도는 `frontend-log.ts`가, 값을 문구로 바꾸는 일은 `frontend-log-text.ts`가 맡는다. 구간의 한도를 다 쓴 뒤의 호출은 값을 읽지 않는다. 그 전의 호출은 앞의 두 인자의 종류와 앞부분만 해시로 읽어 문구를 가르고, 보내는 호출만 값 하나에서 100개, 깊이 4까지 훑는다. 객체의 키 목록만은 엔진이 통째로 만든다. 바이트 묶음과, 앞부분이 바이트 값인 긴 숫자 배열은 종류와 크기만 남긴다. 기록 하나를 만드는 동안(값을 읽고 전송을 시작하기까지의 동기 구간)에 찍힌 콘솔 출력은 보내지 않고 수만 센다. `error`·`unhandledrejection`이 실어 온 값도 기록기 안에서만 읽는다. 개발 서버는 이 파일을 소스 맵의 무시 목록에 넣어 DevTools가 콘솔 호출의 출처로 호출자를 보여 주게 한다. 설정의 업데이트 화면에 있는 `DiagnosticsGroup`이 `export_diagnostics`를 요청하고, 만든 묶음의 경로와 `open_in_os(reveal)` 버튼을 보여 준다.

**입력 지연 기록([ADR-0413](../adr/0413-terminal-input-echo-latency-record.md)).** `terminal-input-echo.ts`가 사람 입력 뒤의 첫 출력이 그려지기까지를 표본으로 잰다. `TerminalView`의 `onData`가 사람 입력을 보내기 직전에 `begin`을 부른다. 표본으로 삼으면 번호를 받아 `write_to_terminal`에 싣는다. 터미널마다 한 번에 하나만 재므로 앞선 표본이 끝나지 않은 동안의 입력은 번호 없이 간다. 출력이 오지 않은 표본은 10초, 출력이 닿았지만 그려지지 않은 표본은 60초 뒤의 입력이 밀어낸다. 입력 이벤트가 생긴 때는 래퍼의 캡처 리스너가 잡아 둔 `keydown`·`keypress`·`input`·`paste` 이벤트가 아직 처리 중일 때만 쓴다. IME 확정은 이벤트가 끝난 뒤의 타이머에서 나오므로 처리기가 돈 때부터 잰다.

호스트의 `write_to_terminal`은 명령이 시작된 때를 잡고 `arm_terminal_input_echo`로 그 터미널의 전달 상태에 표시를 건다. 표시는 입력을 PTY에 넘기기 직전의 출력 순번을 기억한다. 출력 리더의 `record_desktop_output`은 바이트를 받아 든 때를 잡아 `enqueue_read_at`으로 넘기고, 그 순번 뒤의 첫 델타가 전달 큐에 들 때 표시가 그때를 남긴다. 읽은 출력이 크레딧과 큐의 자리를 기다린 시간이 프로그램의 몫으로 잡히지 않게 하려는 것이다. 전달 워커의 `build_next`는 봉투에 넣는 델타마다 표시에 알리고, 그 델타를 실은 봉투를 만들면서 시각을 확정한다. `desktop_notice_emitter`가 만든 emitter는 그 봉투의 알림에 `echo`를 붙인다. 쓰기가 실패하면 `ArmedTerminalInputEcho`가 버려지면서 표시를 거두고, 화면이 다시 부착하면 `install_lease`가 표시를 버린다.

WebView는 알림이 닿은 자리에서 `noticed`로 그 봉투의 순번 범위와 시각을 잡는다. 봉투를 읽어 온 뒤 `enqueueVisible`이 델타를 쓰기 큐에 넣을 때 `enqueued`가 넣은 때와 큐에 쌓인 바이트를 잡고, 봉투의 마지막 델타에 달린 완료 콜백을 감싼다. 물리 쓰기 하나가 파싱될 때마다 `wrote`가 그 쓰기가 xterm 안에 있던 시간을 더한다. 감싼 콜백이 불리면 다음 프레임을 기다려 표본을 끝낸다. 창이 가려져 있거나 기다리는 사이에 가려지면 파싱한 때를 끝으로 본다. 프로그램 몫(`pty_ms`)을 뺀 지연이 150 ms 이상이면 `record_terminal_input_echo`로 구간을 보내고, 구간의 분포는 10분마다 같은 IPC로 보낸다. `exportDiagnostics`는 묶음을 요청하기 전에 열려 있는 구간을 먼저 보낸다. 터미널이 닫히거나 뷰가 내려가면 그 터미널의 표본을 버린다.
**실행되지 못한 동작과 회수의 기록([ADR-0414](../adr/0414-unexecuted-pane-actions-and-eviction-record.md)).** Remote·Automation·MCP의 동작은 모두 `automation_server/helpers.rs`의 `bridge_request_with_cancel`을 지난다. REST 핸들러의 `bridge_request`, MCP의 `bridge_raw`, Remote의 `frontend_bridge_json`이 각자의 표면(`BridgeOrigin`)을 넘긴다. REST와 MCP가 함께 쓰는 설정 적용(`settings_bridge.rs`)은 호출한 쪽의 표면을 받아 넘긴다. 이 함수는 `action` 요청이면 매개변수가 프런트엔드로 넘어가기 전에 대상 ID를 읽어 두고, 결과가 정해진 뒤 `helpers/action_record.rs`의 `record`에 넘긴다. `record`는 실행된 동작을 지나치고, 409(승인의 거절과 발행 전의 취소), 그 밖의 오류, 프런트엔드의 `success:false`를 표면별 대상으로 남긴다. 오류일 때는 `SessionCheckpointRuntime::eviction_in_progress`로 그때 돌고 있는 회수를 읽어 함께 싣는다.

회수의 상태는 `session_checkpoint/eviction.rs`의 `EvictionAdmission`이 든다. `begin_eviction`이 대상과 함께 사유와 시작 시각을 적고, `EvictionGuard::enter`가 단계를 옮기며, 승인을 돌려보내는 두 지점(`check_mutation_admission`, `admit_terminal_mutations`)이 그 수를 센다. 통과할 때까지 되묻는 PTY 시작(`begin_terminal_creation`)과 터미널 닫기(`begin_mutation_after_finalization`)는 처음 거절될 때만 센다. guard가 사라지면 대상과 함께 지워진다. `session_checkpoint/close.rs`의 `checkpoint_and_close_terminals`는 `EvictionTimeline`에 지난 단계와 걸린 시간을 적고, guard를 놓은 뒤 `eviction_record::record`로 한 줄을 남긴다. 숨김 회수의 연속 실패는 런타임의 `eviction_log`가 세어 같은 단계의 되풀이를 5분에 한 줄로 줄인다. 마지막 실패 뒤 5분이 지나면 그 연속 실패는 끝난 것으로 본다. 프런트엔드의 `useHiddenTerminalAutoClose`는 회수 요청의 같은 실패를 5분에 한 번만 콘솔 경고로 남긴다.

클리어는 프런트엔드가 판정하므로 프런트엔드가 남긴다. `lib/pane-clear.ts`의 `clearPane`은 판정에 쓴 터미널 상태와 판정한 때를 잡아 두고, 결과가 건너뜀이나 실패면 `lib/pane-clear-record.ts`의 `recordPaneClearOutcome`으로 넘긴다. 이 함수는 `describeClearEvidence`로 판정이 읽는 값을 한 줄로 적어 `console.warn`에 싣는다. `lib/workspace-clear.ts`의 `clearWorkspace`도 결과를 스스로 남긴다. 단축키, 컨트롤 바, Remote, Automation이 모두 이 두 함수를 부르므로 어느 입구로 들어와도 남는다.

[ADR-0404](../adr/0404-update-progress-activity.md)에 따라 `createUpdateActivity`가 업데이트 요청마다 일괄 관찰·재확인과 실제 기록, 캐시 정리, 표시 문맥 전송의 시작을 알린다. 출력 저장은 기존 쓰기 Promise를 관찰해 아직 끝나지 않은 첫 항목의 공간 순서 pane 번호와 위치를 보여준다. 완료·실패 시 대상을 제거한다. 인계 또는 전체 저장이 다운로드 중 시작된 사전 쓰기를 기다리면 그 대상을 표시하고, 강행 업데이트도 입력 처리 중에는 설치 행에 대기 상태를 표시한다. 추가 알림은 응답을 기다리지 않으며 ACK와 무관하다. PC는 이벤트로, Remote는 작업 중 기존 1초 조회로 한 줄을 갱신한다.


**에이전트 제출 본문 보정(ADR-0373).** 기존 `get_agent_session_states`는 선택적 `inputTerminalIds`를 받아 해당 Claude/Grok 응답에 `submittedInput?: {text:string,timestamp:string}`을 포함한다. 사용자 제출 뒤 15초 동안만 요청하며 이미 귀속된 파일의 마지막 1 MiB를 읽고 텍스트 앞 2048 code point를 반환한다. Claude는 실제 user의 문자열/텍스트 블록을, Grok은 같은 promptIndex의 user_message_chunk를 사용한다. tool_result·메타·sidechain·요약·미완성/손상/불일치는 제외한다. `get_codex_turn_states`도 같은 선택적 본문을 기존 증분 reader의 user_message 또는 item_completed/UserMessage에서 얻는다. 새 OS/WSL probe는 없다. 프론트는 generation·task/input/clear 경계를 확인하고 제출 이전·clear 이전·미래 5초 초과 기록을 거절한다. 실제 제출 문자열만 보정하며 제출 시각·작업 권위·상태를 바꾸지 않는다. 입력 보정 때문에 추가된 조회에는 기존 상태 적용 권한을 부여하지 않아 확정된 제목 작업을 오래된 idle 기록으로 종료하지 않는다. 본문은 로그에 남기지 않는다. 기록을 읽을 수 없거나 지원하지 않는 TUI는 기존 입력 조립을 유지한다.


ADR-0373의 입력 보정은 런타임 `lastInputSubmissionAt`으로 성공한 Enter를 문자열 유무와 별개로 추적한다. 이력/Tab으로 채운 입력의 기록도 이 경계와 비교하며, 빈 Enter는 실제 본문이 확인되기 전에는 표시·작업을 만들지 않는다. 이 제출 경계와 실제 초안 폐기를 알리는 `inputDraftResetRevision`은 영속하지 않는다. Ctrl+L/workspace clear는 조립 초안을 보존하고 pane의 실제 clear만 초안을 폐기한다. 지연 clear 완료는 그사이 새 사용자 제출과 새 OSC 명령을 모두 보호하며 자신이 제출한 설정 clear 명령의 본문만 예외로 허용한다.
