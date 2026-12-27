# 아키텍처 — 개요 (구조 · 모델)

> **이 문서는 living doc 이다.** HEAD 의 현재 구조를 반영하며, 코드 변경이 서술과 어긋나면 **같은 PR 에서** 갱신한다.
> "왜 그렇게 정했나" 의 불변 기록은 [ADR](../adr/), 런타임 흐름은 [data-flow.md](./data-flow.md), 설정·REST·MCP 계약과 코드 설계 원칙은 [api-contracts.md](./api-contracts.md) 를 본다.
>
> **이 문서가 담는 범위** — laymux 의 구조와 정적 모델: 개요 · 기술 스택 · 레이아웃 · Workspace/Layout 모델 · View 시스템 · SyncGroup.
> 섹션 번호(§1·§2·§3·§4·§6·§7)는 구 `ARCHITECTURE.md` 기준을 보존한다. 빠진 번호(§5·§8 등)는 다른 living doc 으로 이동한 섹션이다.

---
## 1. 개요

Tauri(Rust + WebView) 기반의 자유 레이아웃 IDE.
Windows 및 Linux 데스크톱을 지원하며, 터미널 중심의 작업 환경을 제공한다. Android는
데스크톱 backend를 이식하지 않고 원격 E2E 연결을 위한 독립 하이브리드 클라이언트를
같은 리포의 `apps/android`에서 개발한다([ADR-0144](../adr/0144-android-signed-hybrid-client-e2e-foundation.md)).

---

## 2. 플랫폼 및 기술 스택

| 영역 | 기술 |
|---|---|
| 프레임워크 | Tauri v2 (최소 2.13, Rust + WebView2 / WebKitGTK) |
| 데스크톱 플랫폼 | Windows, Linux |
| Android 원격 클라이언트 | Kotlin 네이티브 셸 + 분리된 Cloud/secure WebView (`apps/android`) |
| 네이티브 대화상자 | `rfd 0.18` (Windows 네이티브, Linux GTK3) |
| UI | React + TypeScript |
| 스타일 | Tailwind CSS |
| 상태 관리 | Zustand |
| 터미널 | xterm.js + Rust `portable-pty` (PTY 데몬이 소유, [ADR-0300](../adr/0300-detached-pty-daemon-core.md)·[ADR-0301](../adr/0301-pty-daemon-default-adoption.md)) |
| 설정 | settings.json (Windows Terminal 교집합 호환) |
| IDE CLI | `lx` 바이너리 (Rust, Tauri 동봉) |
| 선택형 에이전트 훅 | `tools/agent-hook` 공용 Rust 라이브러리·전용 바이너리. native와 WSL 정적 Linux helper를 배포하고 환경별로 설치. 설치 검사는 앱 시작·새 대상 발견·명시적 관리에만 수행하고 AppState 캐시를 작업 poll에서 재사용한다. 갱신은 사용자 동작으로 수행 ([ADR-0282](../adr/0282-optional-agent-hook-installation.md), [ADR-0289](../adr/0289-agent-hook-update-notification.md), [ADR-0324](../adr/0324-agent-hook-inspection-on-discovery.md)) |

Windows에서 비동기 IPC를 처리하는 스레드는 `AppHandle`과 `Webview`를 복제하고 해제한다.
Tauri 2.13부터 런타임이 Tao 이벤트 루프 대상을 소유하고 핸들은 약한 참조만 보관하므로
작업 스레드에서 Windows 이벤트 루프의 비원자 참조 횟수를 변경하지 않는다
([#1372](https://github.com/kochul2000/laymux/issues/1372),
[Tauri #15411](https://github.com/tauri-apps/tauri/pull/15411)).

메인 창은 Tauri 2.12에서 허용하던 명령 범위를 유지한다. `src-tauri/capabilities/default.json`은
`core:default`를 사용하되 2.13에서 기본 권한에 추가된 외부 실행 파일 경로 조회와
트레이 아이콘·메뉴 명령 4개를 명시적으로 거부한다.

Linux의 `rfd`는 Tauri와 같은 `gtk-sys 0.19`를 쓴다. 기본 기능을 끄고 Linux에서만
`gtk3`를 활성화한다([ADR-0090](../adr/0090-linux-native-dialog-gtk3-backend.md)). 현재 사용처는
crash reporter의 `MessageDialog`이며, headless test에서는 대화상자를 열지 않는다.
GTK3 개발·런타임 라이브러리는 Tauri/WebKitGTK의 기존 Linux prerequisite를 그대로
재사용한다. Windows dependency에는 Linux backend feature를 전달하지 않는다.

Windows에서는 WebView2 프로세스가 GUI와 따로 죽을 수 있다. GUI는 메인 WebView의
`ProcessFailed`를 구독한다. browser나 main frame renderer가 죽거나, 프론트가 30초 넘게 멈춘
창에 입력이 들어오면, PTY 데몬 세션을 업데이트처럼 인계하고 다음 GUI 프로세스로 바뀐다.
최근 10분 안에 자동 재시작이 2번 있었으면 `rfd` 대화상자로 다시 시작할지 묻는다
([ADR-0336](../adr/0336-webview2-process-failure-gui-restart.md),
[data-flow.md §13.9](data-flow.md#139-webview2-프로세스-실패-복구-windows)). Windows의 `rfd`
사용처는 crash reporter와 이 복구 안내다. 이를 위해 `webview2-com`·`windows-core`를 wry와 같은
버전으로 Windows 전용 직접 의존에 둔다.

Android 앱은 Cargo/Tauri workspace 구성원이 아니다. Cloud WebView는 기존 Laymux Cloud의
landing/dashboard와 HttpOnly account session을 표시하고 Google login·PC 선택·연결 설정 진입만 좁은 native bridge에
위임한다. Google OAuth page를 embedded WebView에서 열지 않고 Credential Manager가 받은 ID token을
Cloud가 session-bound single-use nonce와 함께 검증한다. 이 WebView에는 E2E bridge를 설치하지 않는다.
Cloud main document를 적재하는 동안에는 네이티브 진행 표면이 WebView를 덮고, DNS·TLS·HTTP 같은
main-frame 실패가 나면 Chromium 기본 오류 문서 대신 네이티브 복구 표면과 `다시 시도` action을 유지한다.
하위 자원 실패는 이 표면을 열지 않으며, 현재 main document가 성공적으로 끝난 뒤에만 Cloud bridge와
WebView 입력을 사용할 수 있다.
연결 실행용 네이티브 Material bottom sheet와 dashboard `…`에서 여는 별도 설정 dialog가
QR/명시적 clipboard 붙여넣기·Keystore·pairing 상태를 소유하고, 별도 secure
WebView는 암호화 transport로 검증한 PC Remote 문서만 표시한다. APK에는 terminal·workspace·입출력
표면을 포함하지 않으며, 이 기능은 사용자 PC에 설치된 Laymux의 `/remote/` 문서와 자산이 소유한다.
Kotlin은 이 자산을 E2E RPC로 받아 검증한 뒤 app 전용 synthetic HTTPS origin에 제공한다.
WebView의 API 요청은 native HTTP bridge가 기존 AEAD RPC로 암호화하고, terminal output은 native가
소유한 stream별 AEAD WebSocket과 origin 제한 binary WebMessage bridge로 browser와 같은 Remote v1
text-header/binary-body 계약을 전달한다. key와 ciphertext는 JavaScript에 노출하지 않는다.
PC 소유 Remote main document가 4xx/5xx로 응답하거나 E2E session이 없어 문서를 제공할 수 없으면
Android native가 실패 문서를 렌더링하지 않고 session을 닫은 뒤 Cloud dashboard로 복귀한다. 하위
자원 실패는 main document 실패와 구분해 Remote 표면을 자동 종료하지 않는다. background 전환이나
stale document로 취소된 fetch도 unavailable 응답과 구분해 session·document를 보존한다.
pairing seed wrapping key는 기본적으로 강한 생체 인증을 암호 연산마다 요구하며, 명시적으로
끄는 경우에만 별도 Keystore-only key를 사용한다. 상태 UI는 비밀이 아닌 pairing metadata만
읽으므로 앱을 열거나 상태를 표시할 때는 생체 인증을 띄우지 않는다. 지문 등 등록 생체가
바뀌어 Android가 공유 biometric wrapping key를 영구 무효화하면 다음 암호 연산에서 이를
감지해 그 키로 감싼 모든 PC pairing과 무효 alias를 함께 폐기한다. 새 QR/붙여넣기 저장 중
감지한 경우에는 같은 입력에서 새 biometric key를 생성해 재pairing을 계속한다.
데스크톱 Remote Access 모달은 cloud identity에 결합된 seed를 Rust에서 만들고 OS keyring에
보관한 뒤 같은 5분짜리 초대를 QR SVG와 명시적 clipboard 복사 action으로 제공한다. Android는 QR을
스캔하거나 사용자가 붙여넣은 동일 초대를 검증한 뒤 seed로 서명한 ACK를 cloud public origin의
고정 relay route로 보내고, relay는 이를 해당 instance의 기존 WSS tunnel과 고정 desktop route로만
전달한다. desktop은 첫 client nonce 하나를 확정하고 상호 HMAC proof를 반환한다
([ADR-0145](../adr/0145-android-pairing-authenticated-one-time-ack.md), [ADR-0212](../adr/0212-android-pairing-invitation-copy-paste.md)). 새 발급은 기존 seed를
회전하고 명시적 폐기와 cloud disconnect는 record를 삭제한다. 확인된 seed는 사용자가 생체 인증으로
승인할 때만 메모리 전용 방향별 key로 파생된다. foreground의 성공한 암호화 RPC마다 15분 비활성
timeout이 갱신된다. background에서는 통신을 중지하고 현재 deadline까지 최대 15분간 key를 보존해
복귀 시 같은 session을 재개한다. 만료 뒤에는 key를 폐기하되 선택한 PC와 Remote surface를 유지한 채
보호 정책에 따라 다시 인증해 새 session을 열고, 재인증이 불가능하거나 취소·실패한 때만 Cloud dashboard로 돌아간다. Android native transport가 고정 relay route에
AES-256-GCM ciphertext envelope만 보내고, PC 소유 Remote UI는 Android wrapper mode에서 같은 기능 코드를
native HTTP bridge와 binary output adapter에 연결한다([ADR-0149](../adr/0149-android-thin-wrapper-runs-desktop-owned-remote-ui.md),
[ADR-0159](../adr/0159-android-e2e-websocket-output-transport.md)). Cloud dashboard가
선택한 instance와 저장/스캔/붙여넣은 초대의 instance가 일치해야 이 흐름에 진입한다. PC별
`settings.remote.cloudAccessMode`는 기존 평문 Cloud browser Remote와 Android E2E를 함께 허용하거나
Android E2E 고정 route만 허용한다. 후자는 Cloud tunnel 입구의 exact allowlist로 PC가 직접 강제하며
Local/Tailscale Direct Remote에는 적용하지 않는다([ADR-0150](../adr/0150-desktop-owned-cloud-remote-access-policy.md)).

같은 Tailnet에서는 Android native가 Cloud presence의 `tailscaleUrl`을 비신뢰 routing hint로 검증한 뒤
PC의 고정 `/remote/v1/e2e/*` route로 동일한 pairing/session/AEAD protocol을 직접 운반한다. 일반
browser Direct의 bearer token과 plaintext Remote API를 재사용하지 않는다. Direct socket이 도달하지
않거나 열린 Direct session의 RPC/output network가 끊길 때만 기존 session을 폐기하고 새 nonce로 Cloud E2E session을 열며, HTTP policy·pairing proof·AEAD 실패는 fallback하지 않는다. runtime fallback은 보호 정책에 따라 생체 인증을 다시 요구할 수 있고 PC 문서·output snapshot을 새로 적재한다. 따라서 UI가 표시하는 보안 속성은 두 transport 모두 E2E이며, 경로를 사용자의 보안 수준
선택으로 노출하지 않는다. native `RemoteSession`은 실제 Tailscale 직접/Cloud 경유 transport를 내부 상태로
유지한다([ADR-0160](../adr/0160-android-e2e-tailscale-direct-transport.md)).

Android 배포 신원은 `com.laymux.android`의 장기 앱 서명 키 하나다. GitHub Releases의 universal APK와
Google Play가 사용자에게 전달하는 최종 APK는 같은 인증서를 사용하고, Play 제출용 AAB만 별도 업로드
키로 서명한다. release workflow는 tag 기반 version, production Cloud/Google client 설정과 서명 secret을
주입하고 APK signer certificate를 고정 SHA-256 fingerprint와 대조한 뒤 APK와 checksum을 첨부한다
([ADR-0152](../adr/0152-android-cross-store-signing-and-release.md)).

Windows·Linux 데스크톱 release는 `stable`·`beta` 두 채널을 가지며, 각 채널의 최신 릴리스는
`release-channels` 브랜치에 커밋된 `desktop-<channel>.json` 매니페스트가 SoT다 — GitHub에는 최신
prerelease를 가리키는 고정 alias가 없다. 정기 release workflow의 desktop 배포는 Windows x86_64이며
Linux 배포는 중단 상태다([ADR-0240](../adr/0240-windows-android-release-targets.md)). v2.1.0은 공개 태그에
Linux 타입 명시 패치를 적용해 빌드한 Ubuntu deb와 checksum·패치·출처 파일을 직접 설치용으로 추가한다
([ADR-0349](../adr/0349-v210-supplemental-ubuntu-deb.md)). 이 추가는 기존 updater 메타데이터와 채널 파일을
바꾸지 않는다. release workflow는 main 계보와 tag/app version(`tauri.conf.json`
+ `Cargo.toml`)을 검증한 뒤 draft Release에 Windows bundle과 updater artifact를 만들고 GitHub Actions
secret의 private key로 서명한다. prerelease는 tag가 `v?x.y.z-beta.N`이어야 하고 데스크톱 번들을
NSIS·AppImage로 제한한다(RPM `Version`은 `-`를 담을 수 없다). 필요한 artifact job이 모두 성공한
뒤에만 publish로 승격하고, 그 뒤 `channels` job이 발행된 릴리스의 `latest.json`을 검증해 채널 파일을
갱신한다(stable 발행은 beta 파일을 더 높은 버전으로만 전진시킨다). 앱은 대응 public key를 고정해 검증된
artifact만 설치한다. `releases/latest/download/latest.json`은 채널을 모르는 구버전 앱 경로로 유지한다.
프로세스 전역 `UpdateManager`가 채널·시작 후/6시간 주기 확인과 수동 확인·설치 상태를 소유하고 desktop WebView, Automation API, Remote UI가
같은 snapshot을 읽는다
([ADR-0174](../adr/0174-github-signed-desktop-self-update.md), [ADR-0190](../adr/0190-update-release-channels.md)).

Android 앱도 같은 브랜치의 `android-<channel>.json`으로 자기 채널을 따라간다. 이 매니페스트는 Tauri updater
manifest가 아니라 `version`·`versionCode`·`releaseUrl`·`apkUrl`·`apkSha256Url`·`pubDate`를 담는 별도 스키마이며,
내용 전부를 **실제로 APK를 발행한 tag**에서 파생한다(`scripts/release/android-channel-manifest.mjs`). release dispatch의
`publish_android` 기본값은 false이고, false이면 Android job과 매니페스트 전진을 함께 생략한다. 다만 마지막 Android
채널 tag 이후 release APK 입력이 바뀌었으면 prepare가 누락을 거절한다. 채널 브랜치의 네 파일은 계속 한 트리 커밋에
있지만 Android 미발행 릴리스에서는 두 Android 파일을 그대로 보존한다. 부트스트랩은 최신 desktop stable과 실제 APK가
있는 최신 Android stable을 독립적으로 찾아 시딩한다([ADR-0223](../adr/0223-android-release-advances-only-with-apk.md)).
폰이 따라갈 채널은 데스크톱 설정을 상속하지 않는 기기-로컬 값(`SharedPreferencesUpdateStore`)이고, 앱은 후보를
찾으면 배너와 연결 설정의 업데이트 섹션으로 알린 뒤 GitHub 릴리스 페이지로 넘긴다 — APK 다운로드·설치는 하지 않는다
(`apps/android/.../update/`, [ADR-0223](../adr/0223-android-release-advances-only-with-apk.md)).

---

## 3. 레이아웃 구조

```
┌─────────────────────────────────────────┐
│  GridEditToolbar (위젯 슬롯 좌/우 포함)  │
├─────────────────────────────────────────┤
│               TopDock                   │
├────────┬────────────────────┬───────────┤
│        │                    │           │
│  Left  │   WorkspaceArea    │  Right    │
│  Dock  │   (Grid Layout)    │  Dock     │
│        │                    │           │
├────────┴────────────────────┴───────────┤
│              BottomDock                 │
├─────────────────────────────────────────┤
│  StatusLine (선택, dock 격자 바깥 최하단) │
└─────────────────────────────────────────┘
```

`GridEditToolbar` 와 `StatusLine` 은 dock 격자 바깥에 있는 **위젯 슬롯 영역**이다([ADR-0105](../adr/0105-widget-slots-and-status-line.md)). StatusLine 은 격자 다음 형제로 렌더되므로 BottomDock 보다 아래에 창 전체 폭으로 놓이며, dock 의 분할·포커스·리사이즈 계약을 상속하지 않는다. 표시 여부는 `widgets.statusLine.enabled` 가 정한다.

`GridEditToolbar` 우측 클러스터에는 위젯이 아닌 액션 버튼도 놓인다 — 파일 뷰어, 절전 방지 토글([ADR-0114](../adr/0114-sleep-prevention-mode.md)), 새 release가 있을 때만 나타나는 업데이트 action([ADR-0174](../adr/0174-github-signed-desktop-self-update.md)), Remote Access, 설정. 위젯은 알리고 이 버튼들은 동작시킨다. 그 오른쪽 끝의 창 버튼(최소화·최대화·닫기)은 상단 바의 다른 모든 점유자보다 우선하며 어떤 창 폭에서도 온전히 남는다 — 좌·우 크롬 클러스터가 화면 가장자리에서 먼 쪽부터 잘려 자리를 내준다([ADR-0123](../adr/0123-top-bar-window-controls-outrank-everything.md)).

원격 클라이언트는 이 두 표면을 header 아래 한 줄 스트립으로 접어 미러한다([ADR-0124](../adr/0124-remote-widget-strip-mirrors-desktop.md)). 데스크톱이 그리고 있는 위젯만 나타나고 배치·값은 모두 데스크톱이 소유하며, 원격은 `/remote/v1/widgets` 가 준 표시 모델을 그리기만 한다.

두 표면의 위젯은 `widgets.fontFamily`·`fontSize`를 공용으로 적용한다. 사용량 위젯의 막대 너비는 배치 인스턴스의 `options.barWidth`가 소유하며, 실제 track과 슬롯 접힘용 요구 폭이 같은 값에서 계산된다([ADR-0107](../adr/0107-widget-typography-and-usage-bar-width.md)).

### 3.1 Dock

- TopDock / BottomDock / LeftDock / RightDock 4개 고정 영역
- Dock은 여러 pane으로 분할할 수 있고, 각 View가 자기 pane을 채움
- Workspace 전환에 영향받지 않음 (항상 고정)
- View 전환 UI: 아이콘 사이드바 스타일
- 새 설정의 PC 기본 배치는 왼쪽 WorkspaceSelectorView와 오른쪽 MemoView / FileExplorerView / GitHubView(위부터 각각 높이 1/3)이다. 위·아래 Dock은 숨겨진다. 저장된 Dock 배치는 그대로 사용한다.

### 3.2 WorkspaceArea

사용자 workspace 닫기는 `workspace-close.ts`가 5초 동안 유예한다. `workspace-store.pendingWorkspaceCloses`가 정본이며 대기 workspace는 selector·이동 후보에서 제외하되 `WorkspaceArea`는 기존 pane을 마운트한 채 보존한다. PC 닫기 토스트는 selector 하단의 숨김 복원 토스트와 같은 위치·모양으로 표시한다. 토스트의 복원은 취소만 하며 포커스를 빼앗지 않는다. 만료 시 기존 `removeWorkspace`와 unmount 정리 경로로 확정한다. 모바일 Remote도 같은 호스트 대기 목록과 만료 시각을 사용한다. 대기 상태 자체는 영속하지 않으므로 유예 중 재시작하면 아직 제거하지 않은 workspace가 남는다([ADR-0354](../adr/0354-workspace-close-undo-grace-period.md)).

- 자유 비율 그리드로 Pane 배치
- 각 Pane은 하나의 View가 전체 영역을 채움
- 선택된 Workspace에 따라 레이아웃 + View 구성 전체가 전환됨
- **지연 마운트**. 방문한 워크스페이스와 Automation이 터미널 시작을 요청한 워크스페이스의 레이어를 공통 PaneGrid에 마운트한다. 비활성 레이어 박스는 `display: none`으로 숨긴다. 이미 마운트된 레이어를 미방문 워크스페이스로 옮겨도 컴포넌트와 PTY를 유지하고 도착지의 다른 pane은 지연 마운트한다. [ADR-0324](../adr/0324-automation-never-navigates-user.md), [ADR-0391](../adr/0391-pane-workspace-drop-placement.md)

#### Terminal startup coordinator (흰 화면 방지)

여러 `TerminalView`가 한꺼번에 마운트되면 `terminal.open()`·PTY 생성·canvas 초기화가 겹쳐 메인 스레드와 GPU에 순간 부하를 만들고, pane 콘텐츠가 자기 배경을 칠하기 전에 빈 영역이 노출될 수 있다. `AppLayout`에서 한 번 구동하는 전역 시작 조정기가 활성 워크스페이스, 보이는 dock, terminal-backed FileViewer overlay를 함께 직렬화한다([ADR-0043](../adr/0043-global-terminal-ready-startup-slot.md)). 다만 시작 슬롯을 받은 view의 PTY·output attach·rendererless xterm buffer/checkpoint는 host 크기와 무관하게 즉시 시작하고, DOM renderer만 양의 폭과 높이를 기다린다([ADR-0161](../adr/0161-rendererless-terminal-session-startup.md)).

- **흰색 backstop**: `PaneGrid` 의 위치 지정 pane `<div>` 는 항상 `background: var(--bg-base)` 를 가진다. 콘텐츠 마운트 전에도 어두운 배경 → 흰 번쩍임 없음.
- **퀵 터미널**([ADR-0394](../adr/0394-quick-terminal.md))은 AppLayout의 전역 플로팅 Dock이다. 상단 Dock 버튼군과 quickTerminal.toggle로 호출하며 새 셸은 현재 터미널의 프로필과 호환 CWD를 한 번만 사용한다. 사용자 호출 시 바로 생성해 레이아웃 복원 대기열에 넣지 않는다. 배경은 항상 그대로 보인다. 기본은 바깥 클릭·포커스 이탈·방향키 내비게이션 시도에 자동 최소화다. 최소화 왼쪽의 핀으로 고정하면 자동 최소화만 멈추고 핀 상태는 PC 로컬에 저장한다. × 버튼은 셸을 종료한다. 데몬에 연결된 셸은 업데이트 후 같은 ID로 다시 붙으며 최소화 상태를 유지한다([ADR-0409](../adr/0409-quick-terminal-daemon-handoff.md)).
- **전역 단일 슬롯**: `useTerminalStartupCoordinator`가 workspace·dock의 terminal pane과 terminal-backed FileViewer를 `terminal-startup-store` 한 곳에서 조정한다. 시작 슬롯을 받은 terminal 하나만 `ViewRenderer`/`TerminalView`를 마운트하고 나머지는 `PaneLoadingPlaceholder`를 렌더한다. non-terminal view는 즉시 마운트한다.
- **준비 완료 경계**: 슬롯은 backend `createTerminalSession` 성공과 xterm 첫 `onRender`가 모두 관측된 뒤 다음 terminal로 넘어간다. 생성 실패는 즉시 다음 슬롯을 열고, 어느 한 신호가 오지 않는 결함에는 10초 watchdog이 liveness를 보장한다. 준비 전 slot owner가 workspace 전환·dock 숨김 등으로 현재 후보 eligibility를 잃으면 같은 상태 전이에서 즉시 다음 eligible terminal로 slot을 넘긴다. 이전 terminal은 reveal 집합에 남고 늦은 settle은 현재 slot을 바꾸지 않는다([ADR-0127](../adr/0127-terminal-startup-slot-follows-eligibility.md)).
- **0축 시작**: RDP 최소 폭이나 초기 flex 계산으로 host가 `0×N`/`N×0`이어도 PTY는 기본 `80×24` grid로 생성되고 output attach·cache replay·serializer/inspector가 rendererless xterm에 연결된다. `terminal.open()`·fit·WebGL·focus만 최초 양의 크기까지 보류한다. 크기가 계속 0이면 첫 `onRender`가 없으므로 기존 10초 watchdog이 다음 슬롯을 연다.
- **대상과 우선순위**: 활성 workspace, visible dock, 현재 열린 terminal-backed FileViewer가 새 시작 후보가 된다. Automation 요청 → 전경 FileViewer terminal → 현재 focused pane terminal → 활성 workspace 배열 순서 → visible dock 순서로 대기열을 계산한다. 비활성 workspace(Automation 요청 대상 제외)와 숨은 dock은 보류하지만 이미 시작한 PTY는 기존 lazy-mount/persist 정책에 따라 유지한다. `prefers-reduced-motion`은 spinner 애니메이션만 멈추며 리소스 안전 경계인 직렬화는 우회하지 않는다.
- **Automation 대기**: 아직 마운트되지 않은 deterministic terminal id도 layout에서 찾아 요청 우선순위를 올린다. 비활성 workspace 대상이어도 활성 workspace를 바꾸지 않는다. 요청된 workspace 터미널은 비활성 workspace에 있어도 시작 후보가 되고 `WorkspaceArea`가 그 workspace를 숨긴 채 마운트해 rendererless로 시작하며, 숨김 자동 종료도 요청 동안 그 pane을 사용 중으로 본다([ADR-0324](../adr/0324-automation-never-navigates-user.md)). focus/write 응답은 PTY 등록을 최대 20초 기다린다. 요청은 진행 중 슬롯을 선점하거나 동시 시작시키지 않는다.
- **WebGL 할당**. 시작 슬롯은 PTY와 xterm 준비를 담당한다. 별도 [WebGL 할당기](../adr/0398-terminal-webgl-pool.md)는 WebView당 터미널 애드온 12개와 생성 간격 150ms를 관리하며 포화 시 [포커스된 전경 → 나머지 전경 → 숨은 터미널](../adr/0402-foreground-webgl-priority.md) 순으로 배정한다. 스택에서는 화면에 표시 중인 레이어만 전경이다.

#### 숨김 터미널 자동 종료 (issue #269)

WorkspaceSelectorView의 평상시 목록에서 quick-hide한 워크스페이스, 또는 pane 컨트롤바 토글로 숨긴 Pane이 일정 시간 이상 계속 숨겨져 있으면 해당 터미널(PTY)을 자동 종료하여 메모리/CPU를 절약한다. 숨긴 workspace는 목록 헤더의 유효 개수 chip 아래 보관함에서 복원하거나 열지 않고 닫으며(닫기는 복원 유예를 거친다, [ADR-0392](../adr/0392-hidden-workspace-shelf-close-without-opening.md)), 숨긴 Pane은 해당 pane 컨트롤바 토글로 복원한다([ADR-0033](../adr/0033-hidden-items-shelf-set-contract.md), [ADR-0035](../adr/0035-workspace-only-shelf-per-pane-hide-toggle.md)). Remote drawer도 같은 raw state를 편집한다. workspace는 드로어 최상단의 crossed-eye 아이콘과 작은 상태 점으로 hidden 존재를 알리고 독립된 `Hidden workspaces` 하위 화면에서 복원하며, exact 개수는 접근성 이름과 title에 유지한다. visible 행의 eye action은 숨김을 담당한다. pane은 Remote가 여러 grid를 동시에 그리지 않는 대신 각 pane 행의 eye action과 선택 불가 저강조 hidden 행으로 상태 확인·복원을 제공한다([ADR-0153](../adr/0153-remote-hidden-item-visibility-controls.md), [ADR-0187](../adr/0187-remote-drawer-status-dots-and-hidden-subview.md)).

Remote drawer의 workspace·pane 행은 오른쪽 고정 열에 `[건너뛰기] [숨김]`을 같은 순서로 배치한다. 버튼은 20×18px·간격 2px로 묶으며, 한 줄 pane 행의 기존 18px 높이를 유지한다. 제외·숨김 상태는 아이콘 색상과 접근성 이름으로 표시하고 상시 테두리·배경 박스를 추가하지 않는다. 비터미널 pane과 terminal pane이 없는 workspace는 건너뛰기 칸을 비워 숨김 열을 유지한다. pane 건너뛰기는 메인 헤더에서 drawer로 옮기며, 숨김과 독립된 기기 로컬 순회 제외 상태를 기존 규칙으로 편집한다. 기존 선택형 key-bar·floating 건너뛰기 단축 액션은 유지한다.

워크스페이스 관리 버튼은 스킵·숨김 열 앞에 두고 이름 변경·템플릿 저장·숨김 메뉴를 유지한다([ADR-0320](../adr/0320-remote-drawer-skip-visibility-columns.md)).

Remote workspace 항목의 하단 패딩은 3px이며, 두 줄 pane 행은 최소 32px에서 내용 높이에 맞춰 늘어난다. 페인이 없고 branch·cwd 요약도 비어 있으면 빈 요약 줄을 표시하지 않는다.

- **설정**: `workspaceSelector.hiddenAutoCloseSeconds`(초, `0` = 비활성화). Rust `WorkspaceSelectorSettings`와 프론트 settings-store 양쪽에 존재하며 `settings.json`에 영구 저장된다.
- **파괴적 action 확인 설정**: root `confirmDestructiveActions`(기본 `true`)가 켜져 있으면 desktop Workspace selector의 숨기기·터미널 지우기·layout 삭제 버튼과 pane 컨트롤 바의 Restart view·Clear view·Delete pane(stack이면 Close layer) 버튼은 같은 컨트롤을 두 번 활성화해야 실행된다. Settings → Interface → Confirmation에서 끌 수 있다([ADR-0211](../adr/0211-workspace-selector-destructive-actions-require-two-activations.md), [ADR-0333](../adr/0333-destructive-confirmation-global-and-pane-control-bar.md)). Workspace 닫기는 한 번 누르면 즉시 복원 토스트를 표시하고 5초 뒤 확정한다([ADR-0354](../adr/0354-workspace-close-undo-grace-period.md)).
- **판정/타이머**: `lib/hidden-auto-close.ts`의 순수 함수(`computeHiddenPaneIds`, `advanceHiddenTimers`)가 "현재 숨김인 Pane"과 "타임아웃 경과 여부"를 계산한다. **활성 워크스페이스의 Pane은 절대 종료 대상이 아니다.**
- **오케스트레이션**: `useHiddenTerminalAutoClose` 훅(AppLayout에서 1회 구동)이 hidden/active/settings raw state 변경을 즉시 평가하고, 5초 interval은 타임아웃 만료 판정에만 사용한다. 타임아웃이 지난 Pane id는 `uiStore.evictedPaneIds`에 기록하며 비활성화(`0`) 시 타이머와 기존 eviction을 즉시 클리어한다.
- **정밀도**: 숨김 시작·해제 stamp는 raw state 전환을 구독해 즉시 기록·초기화한다. 만료 판정만 5초(`TICK_INTERVAL_MS`) tick 경계에서 수행하므로 실제 종료 시점은 설정한 타임아웃보다 최대 ~1틱(약 5초) 늦을 수 있다(리소스 절약이 목적이라 지연 자체는 무해). 또한 `Date.now()` 벽시계 기준이므로 시스템 절전→복귀 시 숨김 경과 시간을 한꺼번에 인식해 복귀 직후 evict될 수 있다(역시 의도된 동작).
- **실제 종료 경로**: backend `checkpoint_and_close_hidden_terminals`가 대상 입력 차단·drain·critical checkpoint·PTY close를 소유한다. 실제 닫힌 ID만 `evictedPaneIds`에 반영하여 WorkspaceArea가 해당 TerminalView를 unmount한다. ACK 직전 적격성을 재검사하며 close 도중 표시 상태가 바뀐 pane도 closed-ID 반영 후 즉시 remount한다. 명시적 Remote/Automation 탐색은 회수 중에도 승인한다. 탐색 요청은 업데이트 drain에는 포함하되 회수 drain에는 포함하지 않는다([ADR-0365](../adr/0365-navigation-admission-during-hidden-eviction.md)). 승인을 닫은 시도마다 지난 단계, 걸린 시간, 그동안 거절한 승인의 수를 진단 기록에 남기고, 되풀이되는 실패는 한 줄로 줄인다([ADR-0414](../adr/0414-unexecuted-pane-actions-and-eviction-record.md)).

---

## 4. Workspace & Layout 모델

Layout은 Workspace 생성 시점에만 사용된다. 생성 후 Workspace는 독립적으로 존재하며, Layout과의 영구 참조를 유지하지 않는다.

레이아웃 내보내기·복제, 레이아웃으로 workspace 생성, workspace 복제는 view 설정과 `lastCwd`를 보존하지만 `lastClaudeSession`·`lastCodexSession`·`lastGrokSession`·`lastAgentFresh`는 복사하지 않는다. 대화 복원점은 원래 pane의 소유이며 새 pane에서 같은 대화를 동시에 열지 않는다. 이미 저장된 레이아웃에 이 필드가 있어도 workspace 생성 경계에서 제거한다. 기존 pane을 이동하는 작업은 ID와 복원점을 함께 유지한다.

```
Layout (생성 시점에만 사용)
├── id
├── name
└── panes: [ { x, y, w, h (비율 0.0~1.0), viewType, viewConfig?, layers?, activeLayerIndex? } ]

Workspace (Independent)
├── id
├── name
└── panes: [ 슬롯 { id, x, y, w, h, layers: [ { id, view } ], activeLayerId } ]
```

**Pane 은 슬롯이고 콘텐츠는 레이어다**([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)). 슬롯이 기하를, 순서 있는 `layers` 가 콘텐츠를 소유하고 `activeLayerId` 하나만 보인다. 레이어가 둘 이상이면 그 슬롯은 스택이다.

- **헬퍼 단일 소유**: 활성 레이어 조회, 평탄화(`layerEntries`), 레이어 삽입·제거·활성화·순서 변경, 영속 형태 변환은 `ui/src/lib/pane-layers.ts` 순수 함수가 소유한다. 컴포넌트는 `layers`/`activeLayerId` 를 직접 쓰지 않고 `workspace-store` 액션(`stackPane`·`setActiveLayer`·`removePane(index, layerId?)`·`removeSlot`·`setPaneView(index, view, layerId?)`)을 부른다.
- **id 역할**: 슬롯 id 는 swap·워크스페이스 간 이동·pane 오버라이드(`controlBarMode`) 키다. 레이어 id 는 콘텐츠 키다 — `terminal-<layerId>`, view 오버라이드, 메모, 재시작/CWD 시드 버스, 알림, hidden flag, 시작 코디네이터, 출력 캐시. 새 슬롯은 첫 레이어 id 를 슬롯 id 와 같게 만들지만 이는 생성 규칙이지 불변식이 아니다.
- **Automation 대상 지정**([ADR-0350](../adr/0350-automation-targets-background-workspaces.md)): `lib/automation-pane-target.ts`가 명시한 workspace·안정적인 pane ID·인덱스의 일치를 검증한다. 대상 선택은 화면 탐색과 독립적이다. `workspace-store`의 split·stack·remove·resize·swap·setPaneView는 workspace를 직접 받을 수 있고, 레이어 재배치는 ID의 소유 workspace 안에서 동작한다. UI는 기존 활성 workspace 기본값과 명시적 포커스 액션을 유지한다.
- **번호**: `paneNumber` 는 레이어 단위다. 슬롯 읽기 순서 안에서 레이어 순서로 연번을 매기므로 `computePaneNumbers()` 결과는 레이어 id 로 조회한다. 슬롯의 보이는 번호는 활성 레이어 id 로 찾는다.
- **영속**: 메모리는 항상 `layers` 형태다. `settings.json` 은 레이어 하나이고 그 id 가 슬롯 id 와 같으면 기존 축약형 `{ id, x, y, w, h, view }` 로, 그 밖에는 `{ id, x, y, w, h, layers, activeLayerId }` 로 쓴다(`toPersistedPane`). 읽기는 두 형태 모두 받는다(`normalizeWorkspacePane`, Rust `WorkspacePane::content_views`). 레이아웃 템플릿도 레이어가 둘 이상일 때만 `layers`·`activeLayerIndex` 를 쓰고, `viewType` 은 활성 레이어 값으로 남긴다.
- **dock 은 대상이 아니다**: dock pane 은 `{ id, view }` 그대로이며 `PaneGrid` 에는 단일 레이어 슬롯으로 어댑트(`toGridSlot`)되어 들어간다.

### 4.1 Layout 액션

Remote 템플릿 저장은 내보내기 함수에 source workspace id를 명시해 활성 전환 없이 저장한다. source id 없는 desktop 내보내기는 기존처럼 활성 workspace를 사용한다. 슬롯·레이어·view 설정 복사와 대화 복원점 제외, 기존 템플릿 영속 경로는 공통 함수를 그대로 따른다([ADR-0311](../adr/0311-remote-save-workspace-template.md)).

| 액션 | 동작 |
|---|---|
| Create from layout | Layout으로 새 Workspace 생성. 이후 연결 끊김 |
| Export as new layout | 현재 Workspace의 pane 구조를 새 Layout으로 저장 |
| Export to existing layout | 현재 Workspace의 pane 구조로 기존 Layout을 덮어쓰기 |

### 4.1.1 터미널 클리어

| 동작 | 진입점 | 범위 |
| --- | --- | --- |
| 워크스페이스 화면 클리어 | `Ctrl+Alt+L`(`workspace.clearTerminals`), WorkspaceSelectorView 행의 빗자루 버튼, `POST /api/v1/workspaces/{id}/clear` | 그 워크스페이스 **격자**의 `TerminalView` pane 전부. Dock 은 제외 ([ADR-0137](../adr/0137-workspace-clear-ctrl-l-broadcast.md)) |
| 단일 pane 실제 클리어 | `Alt+L`(`pane.clearTerminal`), pane 컨트롤 바의 빗자루 버튼, `POST /api/v1/panes/{paneId}/clear` | 사용자가 가리킨 `TerminalView` pane 하나. 격자와 Dock 모두 포함 ([ADR-0158](../adr/0158-activity-aware-single-pane-clear.md)) |

워크스페이스 화면 클리어는 pane마다 `Ctrl+L`(`\x0c`) 하나를 그대로 브로드캐스트한다 — activity 판정도, 설정도 없다. 세션이 아직 없는 pane(`notReady`)만 건너뛰고, 작업 중인 pane에도 그대로 보낸다. 실행은 `ui/src/lib/workspace-clear.ts`의 `clearWorkspace()` 한 함수다.

단일 pane 실제 클리어는 activity handler가 shell의 설정된 `clear`/`cls` 또는 Claude·Codex·Grok의 `/clear`를 고르고, `settings.paneClear.busyPolicy`에 따라 busy pane을 skip/interrupt/restart한다. `Ctrl+L`이 화면만 지우고 agent 대화 context를 유지한다는 차이가 확인되어 ADR-0137의 단일-pane 폐지 부분을 [ADR-0158](../adr/0158-activity-aware-single-pane-clear.md)이 대체했다. 계획과 실행, 격자·dock pane 조회는 `ui/src/lib/pane-clear.ts` 한 곳이 소유한다.

Claude·Codex·Grok은 [ADR-0355](../adr/0355-agent-hook-results-and-clear-drafts.md)·[ADR-0356](../adr/0356-grok-hook-task-state-and-safe-clear.md)에 따라 interrupt 후 남은 기한 안에서 idle 관찰을 기다리고 현재 xterm viewport에서 지원하는 입력창을 확인한다. 과거 응답·초안과 footer를 구분하고 모든 연속 행을 판독한다. Grok은 둥근 테두리 안의 입력 행과 아래 footer를 검사한다. Backspace/Delete 배치로 초안을 삭제한 뒤 빈 입력창이 안정된 경우에만 `/clear`를 제출한다. 각 삭제·제출은 기존 human-control 소유권과 공통 PTY enqueue 게이트에서 generation·입력 revision을 검사하므로 Local·Remote·Automation·MCP 입력이 끼어들면 화면 갱신 전이라도 실패한다. 미확인 작업, 모달, 미지원 편집 모드, 40열 미만 화면, 삭제 한도·deadline·세대 교체도 실패로 반환한다. 숨김 pane에서 화면 inspector를 사용할 수 없으면 입력하지 않는다.

Codex의 첫 세션은 context 사용량이 아직 없어 사용자 지정 footer에 모델·effort만 표시되거나 모델 앞에 브랜치명이 올 수 있다. 이때도 상태줄의 첫 필드 또는 ` · ` 구분자 뒤에 있는 `GPT-<숫자>…` 모델 필드을 footer로 인식하며, 폭 때문에 잘린 경로·경고 문구는 필수로 요구하지 않는다. 입력창과 빈 줄로 구분된 모델·잔여 context 상태줄 바로 아래에 `? for shortcuts` 또는 `← for agents · ? for shortcuts`가 화면의 마지막 표시 행으로 나타나면 두 줄을 한 footer로 읽는다. 단축키 안내 오른쪽에는 `⚠` 경고가 함께 표시될 수 있다. 상태줄 앞의 모든 초안 행을 확인하고, 상태줄부터 화면 아래까지 중단·모달·편집 모드 안내를 검사한다.

입력창 판독의 화면은 실제 PTY 격자를 따르는 기존 rendererless checkpoint 미러의 현재 viewport다([ADR-0382](../adr/0382-agent-clear-pty-grid-inspection.md)). Remote 제어 중 PC visible xterm의 열·행은 PTY와 다를 수 있으므로 PC 화면 inspector를 지우기 근거로 사용하지 않는다. inline·Worker 미러의 비동기 판독은 수락한 출력 FIFO를 기다리고 generation을 반환한다. 판독 전후 대상·작업 상태·기한과 화면 세대를 재검증하며, 미러 부재·실패·재구성 불가에는 입력하지 않는다.

### 4.2 인스턴스 오버라이드 레이어 (Pane / View)

사용자 구성(`settings.json`), PC 환경·복원 상태(`state.db`), UI 오버라이드(localStorage)를 분리한다([ADR-0299](../adr/0299-portable-settings-and-local-sqlite-state.md)).

- **이식 가능한 구성 (settings.json)**: 테마·글꼴·키바인딩·일반 동작 옵션, 논리 프로필, 복원 필드와 로컬 경로를 제외한 레이아웃 템플릿.
- **PC 환경·복원 상태 (SQLite state.db)**: 실제 프로필 실행 명령·시작 디렉터리·WSL 연결, Remote 호스트 설정, 실제 workspace/dock/pane 배치, 마지막 CWD·대화 ID, 활성 workspace·열린 파일 뷰어, checkpoint revision·미확인 상태. 출력·메모는 기존 캐시 파일에 둔다.
- **UI 상태 (localStorage)**: 재시작 간 보존되지만 "구성"은 아닌 값. 휠 줌, 컨트롤 바 모드 등. 사용자가 설정 UI를 거치지 않고 즉흥적으로 바꾸는 값은 대부분 여기에 속한다.

이 구분 아래 두 개의 일급 오버라이드 공간을 둔다. 둘 다 `useOverridesStore`(`ui/src/stores/overrides-store.ts`)에서 관리.

#### 해석 계층 (낮음 → 높음 우선)

```
글로벌:    profileDefaults              (settings.json)
프로파일:  profile.<field>              (settings.json, INHERITABLE_KEYS만 오버라이드 가능)
Pane:     paneOverrides[paneId]        (localStorage: "laymux-pane-overrides")
View:     viewOverrides[paneId]        (localStorage: "laymux-view-overrides")
```

#### Pane 인스턴스 오버라이드 (`paneOverrides`)

**의미론**: 레이아웃 슬롯 자체에 귀속. 슬롯 안에 어떤 view가 들어있든 무관하게 유지.

| 필드 | 타입 | 설명 |
|---|---|---|
| `controlBarMode` | `"hover" \| "pinned" \| "minimized"` | 해당 pane의 컨트롤 바 표시 모드. `settings.controlBar.defaultMode`를 개별 덮어쓰기. |

> 새 설정의 `controlBar.defaultMode`는 `pinned`다. 이 기본값은 Rust `ControlBarSettings`(`settings/models.rs`) + 프론트 settings-store 양쪽에 존재하며 `settings.json`에 영속된다. 저장된 `hover`·`minimized` 기본 모드는 유지하고, pane 단위 `paneOverrides`는 localStorage에서 이를 개별 덮어쓴다.

#### View 인스턴스 오버라이드 (`viewOverrides`)

**의미론**: 슬롯 내 콘텐츠(view)에 귀속. view 타입이 바뀌면 의미가 사라지므로 자동 리셋.

| 필드 | 타입 | 적용 view | 설명 |
|---|---|---|---|
| `githubTab` | `"issues" \| "pulls"` | `GitHubView` | 헤더에서 마지막으로 고른 목록 탭. 없을 때만 `settings.github.defaultTab` 이 씨앗값으로 읽히며, 한 번 고른 pane 은 이후 `defaultTab` 변경에 따라 움직이지 않는다. `paneId` 없이 렌더된 인스턴스는 보존하지 않는다 ([ADR-0115](../adr/0115-github-view-tab-per-pane-state.md)). |
| `fontSize` | `number` | `TerminalView` · `MemoView` · `FileViewer` | TerminalView·MemoView는 줌 키바인딩(`terminal.zoomIn/zoomOut/zoomReset`, `memo.zoomIn/zoomOut/zoomReset`, 둘 다 기본 `Ctrl+=` / `Ctrl+-` / `Ctrl+0`)으로 조정하고, FileViewer는 뷰어 안 Ctrl+Wheel 또는 툴바 A−/A+ 버튼으로 조정한다(리셋 바인딩 없음 — 재조정으로 되돌린다). 기본값 체인: TerminalView 는 `profile → profileDefaults` 폰트의 `size` 만 덮어쓰고(face/weight 유지), MemoView 는 `settings.memo.fontSize → appearance.font.size`, FileViewer 는 `settings.viewer.fontSize → appearance.font.size` 위에 덮어쓴다. 범위 6–72 (FileViewer 는 `FONT_ZOOM_MIN/MAX` 공유). |
| `imageZoom` | `number` (%) | `FileViewer` | 이미지(SVG preview 모드 포함)를 뷰어 안 Ctrl+Wheel 또는 툴바 −/+ 버튼으로 확대·축소한 값. 대응하는 설정 기본값은 없다 — 사진마다 "기본 줌" 개념이 없어 항상 100 이 시작값이다. 범위 25–400, 스텝 25(`IMAGE_ZOOM_MIN/MAX/STEP`). |

#### 생명주기

- **Pane 삭제 시** (`workspace-store.removePane`·`removeSlot`, `dock-store.removeDockPane`, `workspace-store.removeWorkspace`):
  `overridesStore.clearAll(paneId)` — pane/view 오버라이드 동시 제거. 워크스페이스 슬롯이 사라지면 슬롯 id 와 모든 레이어 id 를 지운다. 스택에서 레이어 하나만 닫히면 그 레이어의 view 오버라이드만 지우고, 그 레이어 id 가 살아 있는 슬롯 id 와 같아도 슬롯의 pane 오버라이드는 유지한다([ADR-0297](../adr/0297-pane-stack-slot-layer-model.md)).
- **View 타입 전환 시** (`workspace-store.setPaneView`, `dock-store.setDockPaneView`):
  새 view.type ≠ 이전 view.type이면 `overridesStore.clearViewOverride(paneId)`. pane 오버라이드는 유지.
- **앱 기동 시** (`useSessionPersistence`):
  SQLite에 실제 저장된 세션의 워크스페이스/독 복원 완료 후 살아있는 id 집합(워크스페이스 슬롯 id·레이어 id, dock pane id)을 만들어 `overridesStore.gcStale(aliveSet)` — 과거 세션의 stale 엔트리 제거.
  - **예외 — FileViewer**: `viewOverrides`의 키가 워크스페이스/dock pane id 가 아니라 파일 경로에서 파생된 `viewerInstanceId`(`global-file-viewer:` 접두사, `lib/file-viewer.ts`)인 항목은 이 GC에서 제외한다. 파일 뷰어는 열려 있을 때만 존재해 애초에 `aliveSet`에 나타날 수 없으므로, 예외가 없으면 재시작마다 사용자가 조정한 폰트/이미지 줌이 전부 삭제된다.

#### 새 필드 추가 가이드

"사용자가 설정 UI 없이 직접 조작해 즉흥적으로 바꾸는 값"이면 오버라이드 레이어 후보다. 다음 질문 순서로 결정:

1. 슬롯 속성인가, 콘텐츠 속성인가? → `PaneOverrides` vs `ViewOverrides`
2. 설정 UI에도 기본값이 있는가? → 있으면 해석 체인에 기본값 경로를 둔다 (`settings → override`).
3. View 타입 전환 시 초기화돼야 하는가? → 그렇다면 `ViewOverrides` 쪽.

`ViewOverrides`에 추가하는 필드는 특정 view 타입에만 의미 있을 수 있다. `fontSize` 는 TerminalView·MemoView 가 각자의 기본값 체인 위에서 공유하고, `usageLayout` 은 UsageView 전용이다. 서로 다른 view 전용 필드가 동일 슬롯에 공존해도 무해하다 — view 타입이 바뀌면 전부 리셋되므로 충돌 없음.

### 4.3 settings.json 예시

실행 중 workspace 인스턴스는 아래 문서에 포함하지 않는다. API의 `Settings`는 JSON 구성과 SQLite 환경·복원 상태를 합성한 유효 모델이다.

```jsonc
{
  "layouts": [
    {
      "id": "dev-split",
      "name": "Dev Split",
      "panes": [
        { "x": 0.0, "y": 0.0, "w": 1.0, "h": 0.6, "viewType": "TerminalView" },
        { "x": 0.0, "y": 0.6, "w": 0.5, "h": 0.4, "viewType": "TerminalView" },
        { "x": 0.5, "y": 0.6, "w": 0.5, "h": 0.4, "viewType": "TerminalView" }
      ]
    }
  ]

}
```

---

## 6. View 시스템

### 6.1 View 목록

| View | 위치 제약 | 설명 |
|---|---|---|
| `WorkspaceSelectorView` | Dock only | Workspace 목록 및 전환. cmux UI 클론 |
| `SettingsView` | Dock only (또는 모달) | 설정 화면 |
| `TerminalView` | 자유 | WSL / PowerShell 실행. xterm 직접 입력과 분리된 native textarea composer를 terminal별로 토글 |
| `MemoView` | 자유 | 간단한 텍스트 메모장. 내용은 `cache/memo.json`에 pane별로 저장. `memo.copyOnSelect` 는 **lazy** 다 — 선택은 pending 으로만 잡아두고, **선택이 사라질 때만** 클립보드로 flush 한다: pane 안에서 선택이 붕괴하거나(타이핑·화살표·클릭), 메모가 포커스를 잃거나(textarea blur·다른 pane mousedown·window blur). 마우스 릴리즈는 트리거가 아니다 — 드래그가 pane 밖에서 끝나는 건 흔한 일이고, 선택이 살아 있는 동안은 사용자가 아직 그 영역을 Ctrl+V 로 치환할 수 있어야 하기 때문. paste 이벤트는 pending 을 폐기한다 (#307, #710) |
| `UsageView` | 자유 | Claude Code 사용량 모니터. Rust `usage_probe` 가 숨은 PTY 로 `claude` 를 띄워 `/usage` 화면을 파싱한 스냅샷(세션 · 주간 all models · 주간 모델별)을 표시하고, pane 종횡비에 따라 stacked / columns / compact 배치를 자동 선택한다(`viewOverrides.usageLayout` 으로 고정 가능). 모니터링 대상 `CLAUDE_CONFIG_DIR` 은 pane view config 의 `configDir` 이며 컨트롤 바의 view 선택에서 `settings.usage.claude.configDirs` 항목으로 전환한다. 전역 설정은 Settings → Views → 사용량. pace(창 경과율)는 프론트 `lib/usage-pace.ts` 단일 구현 ([ADR-0102](../adr/0102-claude-usage-probe-headless-pty.md)) |
| `CodexUsageView` | 자유 | Codex 사용량 모니터. 로컬 `codex app-server` rate-limit 스냅샷을 표시한다([ADR-0104](../adr/0104-codex-usage-app-server-probe.md)). |
| `GrokUsageView` | 자유 | Grok Build 사용량 모니터. `/usage` 화면의 닫힌 행 키 `weekly` · `credits` · `payg` 를 `usage.grok.visibleRows` 로 고른다([ADR-0156](../adr/0156-grok-first-class-agent.md), [ADR-0167](../adr/0167-grok-usage-drops-legacy-monthly.md)). |
| `FileExplorerView` | 자유 | CWD 동기화 기반 파일 탐색기. Rust `list_directory`로 디렉터리 나열, 편집 가능한 주소창(경로 직접 입력/붙여넣기 → `stat_path`로 검증 후 디렉터리 이동 또는 파일이면 부모 이동+통합 뷰어 open, #278), 파일 뷰어(텍스트/이미지/HTML·Markdown preview/source/터미널) 지원. 폴더·파일·심볼릭 링크 행 아이콘은 Lucide 공용 이름(`FolderUp`/`Folder`/`Link`/`File`)이며 FileExplorer, FileViewer(오버레이 탐색기·아카이브 목록), Remote 디렉터리 목록이 같은 매핑을 쓴다([ADR-0205](../adr/0205-lucide-application-icon-source.md), [ADR-0210](../adr/0210-remote-lucide-icon-boundary.md)). 통합 FileViewer 오버레이도 같은 컴포넌트를 현재 파일의 부모 디렉터리에 맞춘 접이식 왼쪽 탐색기로 재사용하며, 탐색기에서 파일을 열 때 오버레이의 최대화 상태를 유지한다. `.html`·`.md`는 기본 preview와 source 토글을 제공하되, `extensionViewers`에 해당 확장자·command·profile 매핑이 있으면 그 명시적 터미널 프로필의 외부 뷰어를 우선한다(#404/#446, [ADR-0031](../adr/0031-extension-viewer-profile-path-conversion.md)). Remote Explorer 오버레이는 디렉터리 목록 위에 host path 입력을 제공하고(데스크톱 viewer가 연 미확인 파일은 헤더 폴더 버튼의 unread dot과 그 버튼 한 번으로 연다, [ADR-0291](../adr/0291-remote-host-viewer-unread-signal.md)), `Open` 클릭 시점의 exact path를 active lease와 claim 전용 FileViewer capability로 읽어 같은 오버레이의 sandboxed 웹 renderer에 표시한다. browser는 전용 capability 헤더를, Android E2E는 exact session/claim에 결합된 타입화 body proof를 사용한다([ADR-0041](../adr/0041-remote-served-file-viewer.md), [ADR-0042](../adr/0042-remote-file-viewer-secret-capability.md), [ADR-0184](../adr/0184-remote-file-viewer-in-page-overlay.md), [ADR-0198](../adr/0198-remote-file-explorer-overlay.md), [ADR-0208](../adr/0208-android-e2e-file-viewer-typed-capability.md)). |
| `IssueReporterView` | 자유 | GitHub 이슈 리포터. 제출은 `issueReporter.submit` 키바인딩(기본 `Ctrl+Enter`) |
| `GitHubView` | 자유 | 현재 CWD 리포의 열린 이슈/PR 목록. sync group CWD 를 **수신만** 하며(컨트롤 바에 receive 토글만 노출), 백엔드의 `owner/repo` 레지스트리가 10초 주기로 `gh issue/pr list` 결과를 공유하고, 주기가 지난 요청에는 기억된 목록을 먼저 내려준 뒤 뒤에서 갱신한다([ADR-0110](../adr/0110-github-snapshot-stale-while-revalidate.md)). 행 클릭은 브라우저 열기, 링크 복사 버튼은 상시 노출(PR 행은 그 옆에 브랜치 복사 버튼 추가), `⋯` 메뉴는 이슈 close(completed/not planned)·PR merge/squash/rebase/close 를 2단계 확인으로 실행한다. `#숫자` 는 title 과 같은 크기·강조 색으로 그리며, 글꼴·크기·번호 색·표시 열·라벨 개수/폭은 전역 `settings.github` 이 소유한다([ADR-0111](../adr/0111-github-view-display-settings.md)). Issues/PRs 탭 선택은 반대로 pane 인스턴스 UI 상태(`viewOverrides.githubTab`)이고 `settings.github.defaultTab` 은 아직 고르지 않은 pane 의 씨앗값이다([ADR-0115](../adr/0115-github-view-tab-per-pane-state.md)). Remote는 active terminal CWD로 같은 registry와 action allowlist를 소비하는 독립 overlay를 제공하고, header의 File Explorer 옆 버튼 또는 기기별 우측 가장자리 스와이프 대상으로 연다([ADR-0257](../adr/0257-remote-github-view.md)) (#708, [ADR-0106](../adr/0106-github-list-view-repo-registry.md)) |
| `EmptyView` | 자유 | View 미지정 상태. 실행할 View 선택 UI |
| `WorktreeView` | 자유 | 기존 pane CWD 수신 설정으로 SyncGroup CWD를 따르는 Git 워크트리 목록. 수동 새로고침, 전체/정리 후보 필터, 변경·미추적·ignored 파일 목록과 기존 파일 뷰어 열기, live/저장된 pane/daemon 사용 정보, 터미널 이동·열기·경로 복사와 2단계 확인·재검증을 거치는 개별 제거를 제공한다. 브랜치는 보존하고 강제 제거는 지원하지 않는다([ADR-0343](../adr/0343-worktree-view-and-guarded-removal.md)). Remote도 현재 terminal CWD로 같은 서비스를 사용하며, `get_worktree_usage` MCP는 laymux 고유 사용 관측만 읽는다([ADR-0344](../adr/0344-remote-worktrees-and-usage-mcp.md)). |

워크트리 검토 상태는 같은 조회 대상에서 유지한다. 좁은 PC dock과 모바일은 목록/상세를 전환하고 넓은 PC 영역은 나란히 배치한다. 리모트에서 연 파일 뷰어는 같은 연결·대상일 때 검토 상세로 복귀한다([ADR-0345](../adr/0345-worktree-dock-review-context.md)).

Remote는 PC 메모와 같은 키를 사용하는 Memo overlay를 제공한다. 저장된 메모와 navigation의 비어 있는 MemoView pane을 선택할 수 있다. Settings의 `Panels` 탭에서 Files/GitHub/Worktrees/Memo/탐색 제외/PC 모드 헤더 버튼을 각각 표시하거나 숨기고 우측 가장자리 스와이프 대상을 선택한다. 설정은 기기 로컬이며 숨김은 가용성·권한·기존 가장자리 열기를 바꾸지 않는다([ADR-0260](../adr/0260-remote-shared-memo-and-panel-preferences.md), [ADR-0344](../adr/0344-remote-worktrees-and-usage-mcp.md)). 열린 도구는 왼쪽 스와이프로 표시·사용 가능한 Issues → PRs → Files → Worktrees → Memo를 순환하며, 오른쪽은 기본 닫기 또는 설정한 역순 순환이다. 헤더와 GitHub/Files/Worktrees 목록, 메모 본문에서 동작하며 메모의 세로 스크롤·텍스트 선택·초안을 보존한다([ADR-0261](../adr/0261-remote-visible-tool-swipe-cycle.md), [ADR-0331](../adr/0331-remote-memo-body-tool-swipe.md)).

Remote 우측 도구(메모·GitHub·Worktrees·파일 뷰어/탐색기)는 기기 로컬 `toolControlsBottom`(기본 true)으로 컨트롤바를 하단에 놓고, Panels에서 끄면 상단으로 돌린다. Remote settings MCP에서도 즉시 편집할 수 있다. 기본 닫기 모드에서 PRs의 오른쪽 플링은 Issues로 먼저 돌아가고, Issues에서 다시 오른쪽 플링하면 닫는다([ADR-0332](../adr/0332-remote-tool-bottom-controls-and-github-back.md)).

FileExplorerView 주소창 오른쪽의 폴더 열기 버튼은 파일 선택과 무관하게 현재 `currentCwd`를 호스트 파일 관리자(Windows에서는 Windows 탐색기)에서 연다. 빈 폴더에서도 사용할 수 있고, 경로가 준비되지 않으면 이유를 tooltip으로 보여 주며 비활성화한다. `useOsHandoff.request(path, "open", { isDirectory: true })`와 기존 Rust 경로 해석을 그대로 사용하므로 부모에서 위치를 선택하는 `reveal`과 다르며, 디렉터리 열기에는 파일 실행 확인을 띄우지 않는다. 실행 실패는 탐색기 안에 현재 경로에 한정한 오류로 표시한다([ADR-0193](../adr/0193-viewer-os-handoff-buttons.md)의 공통 위임 정책 직접 적용). 데스크톱 버튼만 추가하며 Automation·MCP·Remote에 OS 실행 계약을 노출하지 않는다.

### 6.2 EmptyView

Pane 또는 Dock에 View가 지정되지 않은 경우 표시된다.
사용 가능한 View 목록을 보여주고, 클릭하면 해당 View로 전환된다.

### 6.3 View 확장성

v1은 Built-in only. 플러그인 시스템은 추후 고려.

---

## 7. SyncGroup

터미널 간 상태(CWD, Branch 등)를 동기화하는 그룹 단위.

### 규칙

- SyncGroup은 **문자열** 하나로 식별
- 기본값: 소속 Workspace의 **ID** (자동 설정, rename에 안정적)
- 초기 기본 workspace의 터미널도 `syncGroup`을 생략해 이 기본값을 사용한다. workspace 복제 시 생략된 그룹은 복제본의 ID로 계산되고, 명시적인 커스텀 그룹은 그대로 보존된다.
- 워크스페이스 간 pane 이동은 모든 레이어의 ID와 설정을 유지한다. 그룹이 생략되거나 빈 레이어는 도착한 workspace의 ID를 사용하며, 명시적인 그룹(`none` 포함)은 이동·스택 병합·레이어 추출에도 유지된다. 새 분할 pane·새 스택 레이어는 별도 그룹을 지정하지 않으면 소속 workspace의 기본 그룹을 사용한다.
- 같은 syncGroup 값을 가진 모든 TerminalView가 동기화 대상
- 크로스 워크스페이스 동기화: 명시적 커스텀 syncGroup 문자열을 지정하면 Workspace를 넘나드는 동기화 가능
- 독립 터미널: `"none"` 으로 설정

```jsonc
{ "syncGroup": ""            }  // 기본값 = Workspace ID (자동)
{ "syncGroup": "shared-dev"  }  // 커스텀 그룹 (크로스 Workspace 동기화)
{ "syncGroup": "none"        }  // 독립 — 동기화 받지 않음
```

### 무한루프 방지

hook에 의해 전파된 명령은 `LX_PROPAGATED=1` 환경변수가 설정된 상태로 실행되며,
해당 플래그가 있는 경우 hook이 재발동되지 않는다.

---
