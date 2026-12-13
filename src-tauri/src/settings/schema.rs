use serde::Serialize;

use super::contract::ApplyMode;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldMetadata {
    pub description: &'static str,
    pub writable: bool,
    pub sensitive: bool,
    pub apply_mode: ApplyMode,
}

struct MetadataEntry {
    path: &'static str,
    description: &'static str,
    sensitive: bool,
    apply_mode: ApplyMode,
}

/// Settings fields owned by dedicated lifecycle APIs rather than generic patches.
///
/// This is also the revision-ignore contract passed to the frontend concurrency guard.
pub const READ_ONLY_SETTINGS_PATHS: &[&str] = &[
    "/localUiState",
    "/workspaces",
    "/layouts",
    "/docks",
    "/workspaceDisplayOrder",
    "/remote/cloudInstanceId",
    "/remote/cloudTunnelUrl",
    "/remote/cloudServerBaseUrl",
    "/terminal/composerStarredEntries",
];

const ENTRIES: &[MetadataEntry] = &[
    MetadataEntry {
        path: "/terminal/useMainWorktreeCwdOnSplit",
        description: "분할·stack의 CWD가 linked worktree이면 원본 저장소의 같은 하위 폴더(없으면 원본 루트)에서 시작합니다. 기본 true이며 false는 현재 워크트리 CWD를 유지합니다. 명시 CWD·일반 재시작·복원에는 적용하지 않습니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/terminal/quickTerminalProfile",
        description: "퀵 터미널 고정 프로필. 비우면 현재 터미널 또는 기본 프로필을 사용합니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/terminal/quickTerminalInheritCwd",
        description: "퀵 터미널에서 호환되는 현재 작업 폴더를 사용합니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/terminal/inheritProfileOnSplit",
        description: "가로·세로 분할과 stack에서 원본 터미널의 프로필로 진입합니다(기본 true). 다음 생성부터 적용하며 CWD 상속과 독립입니다. Remote는 끄더라도 선택 가능한 터미널을 생성합니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/terminal/checkpointWorker",
        description: "터미널 복원 상태를 별도 Worker에서 처리합니다(기본 true). 끄면 메인 스레드에서 처리해 Worker 메모리를 절약합니다. 새 터미널 또는 앱 재실행부터 적용하며, 출력 재연결은 기존 모드를 유지합니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {path:"/localUiState",description:"현재 PC의 SQLite 복원 상태. 일반 설정 patch와 portable export의 대상이 아닙니다.",sensitive:true,apply_mode:ApplyMode::Restart},
    MetadataEntry {
        path: "/claude/stateDetection",
        description: "Claude 작업 상태 감지: heuristic은 기존 감지, hooks는 현재 대화로 검증된 훅을 우선 사용하고 미수신·만료 시 기존 감지로 돌아갑니다. 훅 설치는 별도입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/codex/stateDetection",
        description: "Codex 작업 상태 감지: heuristic 또는 hooks. 훅은 실제 프로세스와 대화 귀속이 일치할 때만 사용하며 종료 체크포인트 설정과 독립입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/grok/stateDetection",
        description: "Grok 작업 상태 감지: heuristic 또는 hooks. 실제 프로세스·현재 대화와 턴을 검증한 훅을 사용하며 성공은 같은 턴의 완료 기록으로 확인합니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/language",
        description: "앱 UI 언어. system은 OS 언어를 따르며 ko/en을 직접 선택할 수 있습니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/confirmDestructiveActions",
        description: "파괴적 버튼을 같은 컨트롤 두 번 클릭으로만 실행합니다(기본 true, ADR-0333). workspace selector의 숨기기·터미널 지우기·layout 삭제·workspace 닫기와 pane 컨트롤 바의 Restart view·Clear view·Delete pane에 적용되며, 키바인딩·Automation·MCP·Remote 요청은 우회합니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/appearance",
        description: "앱 테마와 터미널 외 UI의 기본 폰트 설정입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/appearance/themeId",
        description: "앱 UI 테마 ID입니다. 터미널 colorScheme과는 별개입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/profiles",
        description: "터미널 프로필 목록입니다. 배열 patch는 목록 전체를 교체합니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/profileDefaults",
        description: "개별 프로필이 덮어쓰지 않은 터미널 기본값입니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/profileDefaults/font",
        description: "PC 터미널 공통 글꼴입니다. face는 글꼴 이름, size는 6~72px, weight는 normal/bold 또는 100~900입니다. profiles의 font와 pane별 임시 글자 크기가 우선합니다. 현재 터미널에도 즉시 적용됩니다. Remote 글자 크기는 기기 설정을 사용합니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/appearance/font",
        description: "Memo 등 비터미널 본문의 기본 글꼴입니다. 터미널 글자 크기나 메뉴·버튼 크기는 바꾸지 않습니다. 뷰별 fontSize/fontFamily가 있으면 그것이 우선합니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/appearance/uiFontFamily",
        description: "PC 메뉴·버튼·탭·목록의 글꼴 family입니다. 빈 값은 내장 기본 글꼴입니다. PC 메뉴 글자 크기 설정은 현재 제공하지 않습니다. appearance.font.size를 메뉴 크기 대신 변경하지 마세요.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/defaultProfile",
        description: "새 터미널에 사용할 기본 프로필 이름입니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/colorSchemes",
        description: "Windows Terminal 호환 터미널 색상 스킴 목록입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/keybindings",
        description: "재바인딩 가능한 키 조합과 command 목록입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/terminal",
        description: "터미널 렌더링·선택·스크롤 동작 설정입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/terminal/composerStarredEntries",
        description: "사용자가 명시적으로 저장한 Composer 별표 목록입니다. 각 항목은 {value,label,send}이며 레거시 문자열은 빈 라벨·send=false로 읽습니다.",
        sensitive: true,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/terminal/outputActivityBurst",
        description: "출력 활동(⏳) 감지 임계입니다. 두 검출기는 PTY 생성 시점에 터미널당 하나씩 만들어지므로, 저장 후 새로 생성한 터미널부터 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/terminal/ptyDaemonGraceMinutes",
        description: "GUI가 없을 때 PTY 데몬이 터미널을 유지하는 시간(분, 1~1440, 기본 10)입니다. 업데이트 뒤 새 GUI가 세션을 이어받을 시간이며, 이 시간이 지나도록 GUI가 없으면 데몬이 터미널을 모두 끝냅니다. 설정 UI는 없습니다. 저장 뒤 새 터미널을 만들 때 실행 중인 데몬에 알립니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/terminal/advertiseTrueColor",
        description: "새 PTY 자식에 truecolor 지원을 광고합니다. 저장 후 새로 생성하거나 재시작한 터미널부터 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/terminal/scrollSensitivity",
        description: "데스크톱 터미널 마우스 휠 스크롤 배율(0.1~20, 기본 1)입니다. 값이 클수록 한 번 굴릴 때 더 많이 스크롤합니다. 리모트 화면은 각 기기의 로컬 표시 설정이 따로 정합니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/terminal/fastScrollSensitivity",
        description: "데스크톱 터미널에서 Alt를 누른 채 휠을 굴릴 때의 스크롤 배율(0.1~20, 기본 5)입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/terminal/pathLinkOsOpenEnabled",
        description: "밑줄 친 경로를 Ctrl+클릭하면 이 PC의 연결 프로그램으로, Ctrl+Shift+클릭하면 파일 관리자에서 열도록 허용합니다. 실행에는 항상 사용자의 로컬 클릭이 필요합니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/terminal/pathLinkOsOpenConfirm",
        description: "파일을 연결 프로그램으로 열 때마다 확인합니다. 끄면 확인 범위가 줄어드니 사용자가 직접 요청할 때만 끄십시오. 꺼도 실행 파일·스크립트 등 위험한 확장자는 계속 확인합니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/terminal/urlLinkActivation",
        description: "URL 링크를 클릭·탭했을 때의 실행 방식입니다. \"immediate\"(기본)는 즉시 브라우저를 열고, \"chip\"은 링크 옆에 액션 칩을 띄워 사용자가 고른 뒤에만 실행합니다. 즉시 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/terminal/paneLinkEnabled",
        description: "터미널 출력의 lx:pane:<workspaceName>:<paneNumber>, terminal-pane-<ID>, pane-<ID>를 밑줄 링크로 인식합니다. 클릭·탭하면 해당 터미널로 이동하고 포커스합니다. 기본 켬이며 PC와 Remote에 즉시 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/terminal/pathLinkActivation",
        description: "검증된 파일·디렉터리 경로 밑줄을 클릭·탭했을 때의 실행 방식입니다. \"immediate\"(기본)는 즉시 뷰어/CWD 이동을 수행하고, \"chip\"은 액션 칩을 띄웁니다. Ctrl / Ctrl+Shift 클릭은 두 모드 모두 칩 없이 호스트 OS 로 직행합니다. 즉시 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/paste",
        description: "클립보드와 smart paste 동작 설정입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/controlBar",
        description: "pane control bar의 기본 표시 방식과 idle 동작입니다. 새 pane의 기본 모드는 pinned이며, 저장된 hover/minimized 선택과 pane별 override가 우선합니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/usage",
        description: "사용량 모니터(UsageView) 설정입니다. 모니터 대상 에이전트별로 키가 나뉩니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/usage/claude",
        description: "Claude Code 사용량 probe 및 UsageView 표시 설정입니다. profile 은 claude 를 실행할 터미널 프로필(빈 값이면 defaultProfile), refreshSeconds 는 rate limit 때문에 600초 미만으로는 적용되지 않습니다, configDirs 는 추가로 모니터링할 CLAUDE_CONFIG_DIR 목록이며 visibleRows 는 표시할 한도 행입니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/usage/grok",
        description: "Grok Build 사용량 probe 및 GrokUsageView 표시 설정입니다. profile 은 grok 를 실행할 터미널 프로필(빈 값이면 defaultProfile), refreshSeconds 는 프로세스 비용 때문에 600초 미만으로는 적용되지 않습니다, configDirs 는 추가로 모니터링할 GROK_HOME 목록이며 visibleRows 는 weekly/credits/payg 입니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/widgets",
        description: "상단 바와 status line 의 위젯 배치·공용 표시 설정입니다. fontFamily(빈 값은 인터페이스 글꼴 상속)와 fontSize(6~20px)는 모든 위젯이 공유합니다. topBar/statusLine 각각 left·right 슬롯의 배열 순서가 화면 순서이며, statusLine.enabled 는 하단 영역 표시만 결정합니다(끄더라도 배치는 보존). 각 항목은 { id, type, options } 이고 type 은 등록된 위젯 이름이어야 하며, 사용량 위젯의 barWidth는 8~200px입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/dock",
        description: "구조적 docks 배열과 별개인 dock 동작 기본값입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/notifications",
        description: "알림을 읽음 처리하는 시점 등 알림 동작 설정입니다. agentIntegrationMissing(기본 true)은 Claude·Codex를 실행한 환경에 훅·MCP가 미설치일 때 앱 안내를 표시할지 정합니다(ADR-0330).",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/power",
        description: "OS 절전 방지 설정입니다. 서로 독립인 두 축이며 둘 다 기본값 false 입니다. keepAwake 는 상단 바 버튼이 소유하는 수동 스위치로 터미널 상태와 무관하게 재우지 않습니다. keepAwakeWhenBusy 는 실행 중인 터미널이 있을 때만 재우지 않는 정책입니다. 시스템 절전만 막고 화면 절전은 막지 않습니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/update",
        description: "따라갈 릴리스 채널 설정입니다(ADR-0190).",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/update/channel",
        description: "업데이트를 받아올 채널입니다. stable 은 정식 릴리스만, beta 는 정식보다 먼저 나오는 테스트 릴리스까지 받습니다(기본 \"stable\"). beta 는 안정성이 보장되지 않으며, 한번 올라간 뒤 stable 로 되돌려도 정식이 그 버전을 넘어설 때까지는 업데이트가 없습니다. 채널을 바꾸면 즉시 한 번 확인합니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/workspaceSelector",
        description: "workspace selector 표시·마지막 입력 배치·정렬·숨김 터미널 정리 설정입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/paneStack",
        description: "pane 스택(ADR-0297) 동작입니다. cycleOnBlockedArrow 가 켜져 있으면(기본 true) Alt+Arrow 방향에 pane 도 dock 도 없을 때 포커스된 슬롯의 스택을 순환합니다(오른쪽/아래 = 다음 레이어, 왼쪽/위 = 이전).",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/paneClear",
        description: "포커스된 terminal pane 하나의 activity별 실제 클리어와 busy 처리 정책입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/claude",
        description: "Claude Code CWD·세션 복원·상태 메시지·자동 resume 설정입니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/claude/command",
        description: "Claude Code 를 실행할 명령입니다(기본 \"claude\"). 플래그를 함께 적을 수 있고(예: \"claude --dangerously-skip-permissions\") 세션 복원은 여기에 `--resume <id>` 를 덧붙입니다. 실행 파일 이름/경로와 플래그만 허용하며 셸 메타문자가 있으면 무시되고 기본 명령이 쓰입니다. 다음 터미널 생성부터 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/codex",
        description: "Codex 세션 복원, 트랜스크립트 포인터 스크롤, 상태 메시지 표시 설정입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/codex/command",
        description: "Codex CLI 를 실행할 명령입니다(기본 \"codex\"). 플래그를 함께 적을 수 있고(예: \"codex --yolo\") 세션 복원은 여기에 `resume <id>` 를 덧붙입니다. 실행 파일 이름/경로와 플래그만 허용하며 셸 메타문자가 있으면 무시되고 기본 명령이 쓰입니다. 다음 터미널 생성부터 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/codex/restoreSession",
        description: "앱 시작 시 저장된 Codex 세션 ID를 codex resume로 복원할지 정합니다. 다음 터미널 생성부터 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/codex/verifySessionOnExit",
        description: "종료·업데이트 전에 기본 키맵의 대기 중인 Codex 입력을 지우고 /status로 복원 세션을 확인합니다. 미전송 초안이 삭제되고 터미널 크기가 잠시 바뀝니다. 기본값은 켜짐입니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/codex/sessionMaxAgeHours",
        description: "Codex 세션 복원 후보 rollout의 최대 수정 경과 시간입니다. 0은 나이 필터를 끕니다. 다음 세션 수집부터 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/codex/transcriptScrollEnabled",
        description: "normal buffer Codex 트랜스크립트에서 데스크톱 마우스 휠과 Remote 터치/휠 스크롤을 방향키 입력으로 변환할지 정합니다. 즉시 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/grok",
        description: "Grok Build 세션 복원과 상태 메시지 표시 설정입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/grok/command",
        description: "Grok Build 를 실행할 명령입니다(기본 \"grok\"). 플래그를 함께 적을 수 있고 세션 복원은 여기에 `--resume <id>` 를 덧붙입니다. 실행 파일 이름/경로와 플래그만 허용하며 셸 메타문자가 있으면 무시되고 기본 명령이 쓰입니다. 다음 터미널 생성부터 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/grok/restoreSession",
        description: "앱 시작 시 저장된 Grok 세션 ID를 grok --resume 로 복원할지 정합니다. 다음 터미널 생성부터 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/grok/sessionMaxAgeHours",
        description: "Grok 세션 복원 후보 summary.json 의 최대 수정 경과 시간입니다. 0은 나이 필터를 끕니다. 다음 세션 수집부터 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/exit",
        description: "앱 종료 시 터미널에 Ctrl+C를 보내 실행 중인 작업을 정리하고 Claude/Codex가 재개 세션 ID를 출력하도록 유도하는 설정입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/memo",
        description: "MemoView 폰트·여백·문단 복사 동작 설정입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/issueReporter",
        description: "Issue Reporter의 저장소·shell·표시 설정입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/fileExplorer",
        description: "File Explorer 표시와 확장자별 외부 viewer 설정입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/viewer",
        description: "File Viewer(열린 파일 내용) 폰트와 여백 기본값입니다. File Explorer 목록 폰트와는 별개입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/github",
        description: "GitHub 뷰의 기본 탭·폴링 간격·draft PR 표시 설정입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/remote",
        description: "Direct Remote와 cloud 연결의 영속 설정입니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/remote/bindAddress",
        description: "원격 listener bind 주소입니다. 현재 프로세스에서는 재시작 후 반영됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::Restart,
    },
    MetadataEntry {
        path: "/remote/tailscaleOnly",
        description: "Direct Remote 요청의 관측 source IP가 Tailscale IPv4(100.64.0.0/10) 또는 IPv6(fd7a:115c:a1e0::/48) 대역이 아니면 거절합니다. 기존 allowedIps 및 bearer token 검사는 함께 유지되고 cloud tunnel 요청에는 적용하지 않습니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/remote/serveTerminalFont",
        description: "데스크톱 터미널 폰트 파일을 원격 브라우저로 전송할지 여부입니다. 폰트 바이너리를 네트워크로 내보내는 것은 재배포이므로 재배포가 허용된 폰트에만 켜세요(Consolas 등 OS 번들 독점 폰트는 허용되지 않습니다). 다음 attach부터 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/remote/widgets",
        description: "데스크톱에 배치한 위젯을 원격 클라이언트 상단 스트립에도 보여줄지 여부입니다. 배치·옵션은 settings.widgets 하나가 소유하며 이 값은 원격 표면의 표시 여부만 정합니다. 끄더라도 배치는 보존됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/remote/attachmentMaxMib",
        description: "Remote 클라이언트가 첨부할 수 있는 최대 파일 크기(MiB, 1~16, 기본 16)입니다. 첨부 요청 body 상한, Android E2E RPC envelope 상한, 첨부 캐시 quota(최대 크기의 16배)가 이 값에서 유도됩니다. Cloud relay를 거치는 요청은 relay payload 상한이 더 작으면 그 값으로 제한되고 Tailscale 직결을 안내합니다(실효 상한은 연결 시 page에 전달됩니다). 다음 첨부부터 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/remote/attachmentAllowAllExtensions",
        description: "모든 파일 형식을 내용 검사 없이 Remote 첨부로 받을지 여부입니다. 끄면 signature가 확인되는 이미지·PDF·DOCX·PPTX, UTF-8 텍스트, attachmentExtraExtensions만 허용합니다. 다음 첨부부터 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/remote/attachmentExtraExtensions",
        description: "기본 종류 외에 그대로 저장할 확장자 목록입니다(소문자, 점 없이, 영문·숫자 1~16자). 내용 검사 없이 해당 확장자로 저장합니다. 다음 첨부부터 적용됩니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/remote/authToken",
        description: "Direct Remote browser가 사용하는 bearer token입니다. 응답에는 원문을 노출하지 않으며 ***REDACTED***를 다시 보내면 기존 값을 유지합니다.",
        sensitive: true,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/remote/cloudInstanceId",
        description: "cloud pairing이 발급한 instance ID입니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/remote/cloudTunnelUrl",
        description: "cloud pairing이 발급한 WSS tunnel URL입니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/remote/cloudServerBaseUrl",
        description: "cloud pairing 응답의 canonical server base URL입니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/syncCwdDefaults",
        description: "터미널 위치별 CWD 송수신 기본 정책입니다.",
        sensitive: false,
        apply_mode: ApplyMode::NextUse,
    },
    MetadataEntry {
        path: "/viewOrder",
        description: "View 선택 UI의 사용자 정의 표시 순서입니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/workspaces",
        description: "workspace 구조 상태입니다. 일반 patch 대신 workspace/grid MCP를 사용합니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/layouts",
        description: "저장된 layout 구조입니다. 일반 patch 대신 workspace/grid MCP를 사용합니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/docks",
        description: "dock pane 구조 상태입니다. 새 설치의 오른쪽 dock은 Memo, File Explorer, GitHub 세 pane이지만 저장된 dock 구조가 우선합니다. 일반 patch 대신 dock MCP를 사용합니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
    MetadataEntry {
        path: "/workspaceDisplayOrder",
        description: "workspace 구조의 표시 순서입니다. workspace reorder MCP를 사용합니다.",
        sensitive: false,
        apply_mode: ApplyMode::Live,
    },
];

pub fn metadata_for_path(path: &str) -> FieldMetadata {
    let segments: Vec<_> = path.split('/').collect();
    if segments.get(1) == Some(&"profiles")
        && segments
            .get(2)
            .is_some_and(|index| index.parse::<usize>().is_ok())
        && segments.get(3) == Some(&"font")
    {
        return metadata_for_path("/profileDefaults/font");
    }
    let entry = ENTRIES
        .iter()
        .filter(|entry| path == entry.path || path.starts_with(&format!("{}/", entry.path)))
        .max_by_key(|entry| entry.path.len());

    match entry {
        Some(entry) => FieldMetadata {
            description: entry.description,
            writable: !is_read_only_path(path),
            sensitive: entry.sensitive,
            apply_mode: entry.apply_mode,
        },
        None => FieldMetadata {
            description: "settings.json의 타입화된 설정 필드입니다.",
            writable: !is_read_only_path(path),
            sensitive: false,
            apply_mode: ApplyMode::NextUse,
        },
    }
}

pub fn is_sensitive_path(path: &str) -> bool {
    metadata_for_path(path).sensitive
}

pub fn sensitive_settings_paths() -> impl Iterator<Item = &'static str> {
    ENTRIES
        .iter()
        .filter(|entry| entry.sensitive)
        .map(|entry| entry.path)
}

pub fn is_read_only_path(path: &str) -> bool {
    READ_ONLY_SETTINGS_PATHS
        .iter()
        .any(|read_only| path == *read_only || path.starts_with(&format!("{read_only}/")))
}
