# Architecture Decision Records

laymux 의 아키텍처 결정 기록. **append-only, 불변.** "왜 그렇게 정했나" 의 SoT 다.
현재 구조(살아있는 설명)는 [../architecture/](../architecture/) 를 본다 — ADR 은 결정의 *근거*만 고정하고, 코드가 지금 어떻게 생겼는지는 living doc 이 SoT.

## 작성 기준

중요한 설계 결정은 git issue/PR 설명/채팅에만 남기지 않고 ADR 로 기록한다. 구현 전에 방향을 고정해야 하는 결정이면 먼저 ADR PR 을 열고, 구현 중 새 결정이 생기면 같은 PR 에 ADR 을 포함한다.

ADR 이 필요한 대표 기준:

- Automation/Remote/API/MCP/IPC 같은 외부 계약, 인증·권한·포트·CORS·네트워크 노출 정책을 바꾸는 경우
- PTY/OSC/터미널 렌더링, CWD 동기화, 세션 영속, 설정 스키마처럼 여러 모듈의 책임 경계를 바꾸는 경우
- 상태의 단일 진실원, 락 순서, 프로세스 실행, 크로스플랫폼 전략처럼 이후 구현 방향을 제한하는 경우
- 기존 ADR 과 충돌하거나 기존 ADR 을 확장·정정·폐기해야 하는 경우

단순 버그 수정, 지역적 리팩터, 테스트 보강, 문구 수정처럼 새 아키텍처 결정을 만들지 않는 변경은 ADR 없이 living doc/코드 주석/테스트로 충분하다. 판단이 애매하면 ADR 을 쓰는 쪽을 기본값으로 한다.

| ADR | 제목 | Status |
|---|---|---|
| [0001](0001-osc-rust-single-pass.md) | OSC 처리 — Rust 단일 패스, 프론트엔드는 이벤트만 | Accepted |
| [0002](0002-automation-api-fixed-port-ip-allowlist.md) | Automation API — 고정 포트 + IP allowlist 무인증 | Accepted |
| [0003](0003-cwd-single-source-syncgroup.md) | CWD 단일 소스 + SyncGroup 전파 (백그라운드 셸 금지) | Accepted |
| [0004](0004-settings-vs-ui-state-separation.md) | settings.json(구성) vs localStorage(UI 상태) 분리 + 오버라이드 레이어 | Accepted |
| [0005](0005-display-state-raw-separation-compute.md) | 표시 상태 — 원시 상태 분리 → 단일 계산 함수 | Accepted |
| [0006](0006-embedded-mcp-server.md) | 내장 MCP 서버 (rmcp HTTP `/mcp`, 별도 바이너리 폐기) | Accepted |
| [0007](0007-pane-identifier-trio.md) | Pane 식별자 3종 분리 (terminalId / paneIndex / paneNumber) | Accepted |
| [0008](0008-shell-cursor-shadow-cursor.md) | 터미널 셸 커서/플리커 — shadow cursor 4-layer | Accepted |
| [0009](0009-process-tree-interactive-app-liveness.md) | 인터랙티브 앱 인식 — 프로세스 트리 liveness + 마운트 동기화 | Accepted |
| [0010](0010-notification-dismiss-on-program-focus-entry.md) | 알림 해제 — 사용자 입력 종류가 아닌 프로그램의 진입/포커스 동작 기준 | Accepted |
| [0011](0011-dectcem-cursor-park-fifth-layer.md) | DECTCEM 커서 주차(park) — shadow cursor 5번째 레이어 | Accepted |
| [0012](0012-focus-entry-clears-requires-action.md) | focus/진입은 requiresAction 알림도 해제 (0010 예외 조항 정정) | Accepted |
| [0013](0013-direct-remote-mode.md) | 브라우저 원격 접속 — Direct Remote Mode 와 Focused UI | Accepted |
| [0014](0014-mcp-settings-configuration.md) | MCP 설정 구성 — 에이전트가 settings 를 읽고 쓰는 경로 | Accepted |
| [0015](0015-remote-terminal-state-ownership.md) | Remote 터미널 상태 소유권 — PTY 전역 상태와 surface 로컬 상태 분리 | Accepted |
| [0016](0016-remote-access-runtime-vs-startup-enable.md) | Remote Access 활성화 — 런타임 허용과 시작 시 허용 분리 | Accepted |
| [0017](0017-mcp-dev-only-tools.md) | MCP dev 전용 툴 노출 정책 | Accepted |
| [0018](0018-remote-navigation-ui-state.md) | Remote navigation reflects UI hidden and notification state | Accepted |
| [0019](0019-remote-notification-interactions.md) | Remote notification interactions use navigation targets and bridge dismissal | Accepted |
| [0020](0020-remote-dock-terminal-navigation.md) | Remote dock terminal navigation stays separate from workspace navigation | Accepted |
| [0021](0021-remote-host-candidate-discovery.md) | Remote Host Candidate Discovery | Accepted |
| [0022](0022-cloud-connection-foundation.md) | Cloud Connection Foundation | Accepted |
| [0023](0023-cloud-pairing-loopback-oauth.md) | Cloud Pairing Loopback OAuth | Accepted |
| [0024](0024-cloud-native-wss-tunnel.md) | Cloud Native WSS Tunnel | Accepted |
| [0025](0025-dev-terminal-viewport-automation.md) | Dev terminal viewport diagnostics | Accepted |
| [0026](0026-conpty-width-resize-repaint-filter.md) | ConPTY width resize repaint filter (필터 조항만 [0067](0067-bundled-conpty-output-and-staging-contract.md)이 대체) | Accepted |
| [0027](0027-remote-connection-graceful-recovery.md) | Remote 연결 유예와 무표시 자동 복구 | Accepted |
| [0028](0028-remote-soft-key-toolbar.md) | Remote 소프트 키 툴바 (클라이언트 전용, 커스터마이저블) | Accepted |
| [0029](0029-detached-terminal-input-composer.md) | Terminal 분리 입력 컴포저 — PC와 Remote 공통 surface 모델 | Superseded by [0034](0034-single-send-terminal-composer.md) |
| [0030](0030-cloud-tunnel-follows-remote-control-gate.md) | 클라우드 터널 연결은 원격 제어 게이트를 따른다 (0024 정정) | Accepted |
| [0031](0031-extension-viewer-profile-path-conversion.md) | Extension viewer 실행 프로필과 경로 변환 책임 | Accepted |
| [0032](0032-llm-settings-introspection-and-safe-mutation.md) | LLM 설정 계약 — 자기설명·엄격 검증·민감값 보호 | Accepted |
| [0033](0033-hidden-items-shelf-set-contract.md) | 숨긴 항목 보관함 — raw 숨김 상태와 결정론적 set 계약 | Accepted |
| [0034](0034-single-send-terminal-composer.md) | Terminal composer는 Send 단일 action을 제공한다 | Accepted (partially superseded by [0036](0036-remote-composer-layout-rule.md), [0269](0269-remote-physical-keyboard-shortcuts.md)) |
| [0035](0035-workspace-only-shelf-per-pane-hide-toggle.md) | 숨김 보관함은 workspace 전용 상단 배치, Pane 숨김은 pane 자체 토글 (0033 정정) | Accepted |
| [0036](0036-remote-composer-layout-rule.md) | Remote composer 전송 gesture는 pointer가 아니라 layout을 따른다 (0034 보완) | Accepted (partially superseded by [0269](0269-remote-physical-keyboard-shortcuts.md)) |
| [0037](0037-remote-lease-takeover-and-pagehide-release.md) | Remote lease는 이탈 시 beacon으로 반납하고, 재접속은 비밀 resume capability로 이어받는다 (0027 보완) | Accepted |
| [0038](0038-remote-height-shrink-surface-crop.md) | Remote 높이 축소는 surface-local crop — normal buffer rows 축소를 PTY에 전파하지 않음 (0015 확장) | Accepted |
| [0039](0039-remote-spatial-notification-step-navigation.md) | Remote 공간순서·알림순서 스텝 내비게이션은 데스크톱 프론트엔드가 계산 (0018/0019/0020/0028 확장) | Accepted |
| [0040](0040-remote-soft-key-user-order.md) | Remote 소프트 키는 사용자가 정한 순서를 유지한다 (0028 확장) | Accepted |
| [0041](0041-remote-served-file-viewer.md) | Remote FileViewer는 lease-gated API와 자격 증명 없는 새 탭으로 제공 | Superseded by [0044](0044-remote-file-viewer-explicit-host-path.md), [0184](0184-remote-file-viewer-in-page-overlay.md) |
| [0042](0042-remote-file-viewer-secret-capability.md) | Remote FileViewer는 lease-bound 비밀 capability로 호스트 파일을 읽음 (0041 권한·응답 정정) | Accepted |
| [0043](0043-global-terminal-ready-startup-slot.md) | 터미널 시작은 앱 전역 준비 완료 슬롯으로 직렬화한다 | Accepted |
| [0044](0044-remote-file-viewer-explicit-host-path.md) | Remote FileViewer의 호스트 경로 반영은 명시적 action으로만 수행 | `From host` 부분만 [0291](0291-remote-host-viewer-unread-signal.md)로 대체 |
| [0045](0045-remote-path-link-reuses-desktop-parser.md) | Remote 경로 링크는 데스크톱 파서와 CWD를 재사용해 검증한다 | Proposed |
| [0046](0046-remote-spatial-pane-exclusions.md) | Remote 공간순회 제외 상태는 Remote 클라이언트가 소유한다 | Accepted |
| [0047](0047-remote-spatial-workspace-exclusions.md) | Remote 공간순회 워크스페이스 제외와 pane↔workspace 승격/강등 | Accepted |
| [0048](0048-kill-terminals-on-exit.md) | 앱 종료 시 터미널 인터럽트(kill-on-exit)는 프론트엔드가 스크롤백 캐시 앞에서 조율 | Accepted |
| [0049](0049-git-drop-in-read-only-html-plugin-runtime.md) | Git drop-in 플러그인은 신뢰된 self-contained HTML에 read-only hook API를 제공 | Deferred |
| [0050](0050-remote-github-reference-links.md) | Remote GitHub 참조 링크는 서버 terminal CWD로 저장소를 해석 | Accepted |
| [0051](0051-terminal-capability-environment-contract.md) | PTY 자식은 laymux 터미널 정체성과 truecolor capability를 받는다 | Superseded by [0052](0052-truecolor-capability-advertising-setting.md) |
| [0052](0052-truecolor-capability-advertising-setting.md) | Truecolor capability 광고는 기본 활성화된 전역 터미널 설정으로 제어한다 | Accepted |
| [0053](0053-native-windows-synchronized-output-cursor-transaction.md) | 네이티브 Windows 동기화 출력은 xterm 쓰기 경계에서 커서 복원까지 원자화한다 | Superseded by [0076](0076-codex-in-frame-cursor-park.md) |
| [0054](0054-xterm-human-and-protocol-data-origin.md) | xterm 사용자 입력과 터미널 프로토콜 응답의 출처를 분리한다 | Accepted |
| [0055](0055-composer-history-scope-setting.md) | Composer 과거 입력 recall 범위는 전역·워크스페이스·페인 중 고르는 설정 (0029/0034 확장) | Accepted |
| [0056](0056-remote-crop-window-anchors-live-tail.md) | Remote crop 창은 화면 바닥이 아니라 live tail 에 정렬 (0038 정정) | Proposed |
| [0057](0057-terminal-helper-focus-ownership.md) | 터미널 helper textarea 의 DOM focus 소유권은 앱 blur 시점 기록으로 복원 | Proposed |
| [0058](0058-single-terminal-cell-width-provider.md) | 터미널 셀 폭은 단일 Unicode/grapheme provider 가 소유하고 xterm 에 주입한다 | Proposed |
| [0059](0059-os-input-source-chord-pty-exclusion.md) | OS 입력 소스 전환 chord 는 사용자 바인딩에서만 PTY 입력에서 제외 | Proposed |
| [0060](0060-linux-ime-candidate-key-suppression.md) | Linux IME 후보 선택 키는 IME 소비 표식 + orphan companion 으로만 억제 (0053 유보 확정) | Proposed |
| [0061](0061-native-ime-candidate-anchor.md) | native IME 후보창은 두 커서가 갈릴 때만 helper 위치를 shadow cursor 앵커로 옮김 (0053 정정) | Proposed |
| [0062](0062-composition-commit-keypress-race.md) | 조합 commit 중복은 pending commit 텍스트와의 포함 판정으로만 억제 | Superseded by [0093](0093-xterm-composition-keypress-reconciliation-owner.md) |
| [0063](0063-remote-foreground-auto-reclaim.md) | Remote 재접속은 문서가 보일 때만 자동 claim (ADR-0027 마지막 항목을 이 범위로 좁힘) | Proposed |
| [0064](0064-shared-webgl-atlas-clear-fanout.md) | 공유 WebGL atlas 를 지운 쪽이 모든 터미널의 렌더 모델을 무효화 | Proposed |
| [0065](0065-dev-input-helper-out-of-process.md) | dev 전용 OS 입력 헬퍼는 앱 밖 프로세스 + lease·타깃 락 | Proposed |
| [0066](0066-bundled-conpty-runtime.md) | Windows 는 in-box conhost 대신 번들 ConPTY 런타임으로 자식을 실행 | Superseded by [0067](0067-bundled-conpty-output-and-staging-contract.md) |
| [0067](0067-bundled-conpty-output-and-staging-contract.md) | 번들 ConPTY의 출력·배치 계약을 하나로 고정 (resize repaint filter 제거) | Proposed |
| [0068](0068-remote-terminal-query-single-responder.md) | Remote 터미널 query 응답자는 PC xterm 하나로 제한한다 | Accepted |
| [0069](0069-remote-render-checkpoint-attach.md) | Remote attach는 raw tail이 아니라 xterm 화면 체크포인트에서 시작 | Accepted |
| [0070](0070-unmatched-route-boundary-ownership.md) | 합성 라우터가 미등록 경로 fallback·최외곽 CORS·경계 적용 순서를 소유 | Accepted |
| [0071](0071-pane-resize-single-boundary-owner.md) | Pane 리사이즈 판정은 경계 이동 함수 한 곳이 소유한다 (드래그·Automation 공용) | Accepted |
| [0072](0072-terminal-output-gap-sequence-exact-repair.md) | output delta 유실은 재부착이 아니라 sequence-exact 복구로 갚는다 | Accepted |
| [0073](0073-native-cursor-renderer-level-suppression.md) | 네이티브 커서 숨김은 렌더러 게이트에서 한다 (배경색 위장·옵션 경합 폐기) | Accepted |
| [0074](0074-xterm-cell-grid-screen-test-tier.md) | 실제 xterm 화면 의미는 별도 `*.screen.test.ts` 스위트에서 검증한다 | Accepted |
| [0075](0075-session-restore-live-screen-origin.md) | 세션 복원 출력은 새 PTY 화면 원점 뒤의 scrollback으로 둔다 | Accepted |
| [0076](0076-codex-in-frame-cursor-park.md) | Codex 인프레임 커서 주차를 동기화 출력의 최종 상태로 인정 | Accepted |
| [0077](0077-remote-terminal-font-serving.md) | Remote 터미널 폰트는 데스크톱 시스템 폰트를 sfnt 그대로 서빙한다 (woff2 변환 없음, 기본 off) | Accepted |
| [0078](0078-wsl-in-frame-cursor-park-metadata.md) | WSL 인프레임 커서 주차는 바이트 보류 없이 reset 메타데이터로 전달 | Accepted |
| [0079](0079-dec2026-cursor-gate-lifecycle-bypass.md) | DEC 2026 커서는 renderer lifecycle 우회까지 raw gate로 막는다 | Accepted |
| [0080](0080-output-backlog-coalescing-and-out-of-band-frontend-vitals.md) | 스트림 의미는 원래 경계에서 처리하고 xterm 물리 쓰기만 제한적으로 묶는다 | Accepted (partially superseded by [0336](0336-webview2-process-failure-gui-restart.md)) |
| [0081](0081-pane-focus-transition-single-owner.md) | Pane 포커스 전환은 단일 도메인 액션이 소유한다 | Accepted |
| [0082](0082-terminal-helper-ime-focus-refresh.md) | 앱 복귀 시 DOM-active xterm helper 는 blur/focus 로 IME 문맥을 재활성화 (0057 확장) | Superseded by [0108](0108-windows-ime-editable-focus-relay.md) |
| [0083](0083-automation-health-instance-identity.md) | Automation health는 프로세스·빌드 신원을 함께 공개한다 | Accepted |
| [0084](0084-desktop-terminal-output-parsed-credit.md) | desktop output은 parsed ACK credit으로 PTY producer를 유한하게 제한한다 (0072 일부 대체·0080 확장) | Accepted |
| [0085](0085-provenance-barrier-three-phase-geometry-cutover.md) | PTY geometry cutover는 provenance barrier와 three-phase transaction이 소유 | Accepted |
| [0086](0086-terminal-output-control-epoch-watchdog.md) | terminal output attach·ACK IPC는 epoch watchdog으로 stale lease를 유한하게 교체한다 (0084 확장) | Accepted |
| [0087](0087-mutex-poison-fail-closed-discard-only.md) | Mutex poison은 기본 fail-closed이며 폐기 전용 close만 guard를 회수한다 (0084 확장) | Accepted |
| [0088](0088-pty-output-fatal-generation-teardown.md) | PTY output fatal은 reader를 멈추고 해당 generation을 비동기 teardown한다 (0084 확장) | Accepted |
| [0089](0089-interruptible-pty-reader-is-not-provenance.md) | Interruptible PTY reader는 liveness만 소유하고 exact provenance는 외부 primitive까지 fail-closed | Accepted |
| [0090](0090-linux-native-dialog-gtk3-backend.md) | Linux 네이티브 대화상자는 기존 Tauri GTK3 런타임을 재사용 | Accepted |
| [0091](0091-remote-client-standalone-web-app-manifest.md) | Remote 클라이언트는 gate 안쪽 web app manifest로 standalone 설치를 지원한다 | Accepted |
| [0092](0092-app-wide-terminal-write-round-robin.md) | 데스크톱 xterm physical write는 앱 전역 round-robin으로 진입 | Accepted |
| [0093](0093-xterm-composition-keypress-reconciliation-owner.md) | 조합 commit 관측은 xterm CompositionHelper의 세대별 큐가 소유 | Accepted |
| [0094](0094-terminal-output-control-capacity-admission.md) | 관측된 ACK 용량 경쟁은 화면을 폐기하지 않는 FIFO admission | Accepted |
| [0095](0095-terminal-output-bounded-envelope-and-frame-continuation.md) | desktop output은 bounded envelope와 frame continuation credit을 분리 | Accepted |
| [0096](0096-terminal-human-input-write-failure-observability.md) | 터미널 인간 입력 IPC 실패는 정확히 한 번 기록하고 재전송하지 않는다 | Proposed |
| [0097](0097-transport-lossless-presentation-lossy-ownership.md) | terminal output은 transport lossless·presentation lossy 계층 계약으로 분리한다 | Proposed |
| [0098](0098-terminal-parser-weighted-starvation-free-admission.md) | 데스크톱 terminal parser는 가시성 가중치로 starvation 없이 진입한다 (0092 확장) | Proposed |
| [0099](0099-remote-client-install-affordance-in-drawer.md) | Remote 클라이언트의 설치 권유는 내비게이션 드로어의 버튼 하나로만 한다 (0091 적용) | Accepted |
| [0100](0100-path-link-host-os-open-modifier-contract.md) | path-link 의 OS 열기는 호스트 맥락에서 Ctrl 계열 수정자와 확인 게이트로 수행한다 (#352 수정자 소유권 정정, 0045 경계 유지) | Accepted |
| [0101](0101-active-workspace-weighted-parser-admission.md) | parser admission 은 pane 가중치가 아니라 클래스 몫으로 나누고 그 몫은 설정값이다 (0098 가중치·aging·설정 노출 정정) | Accepted |
| [0102](0102-claude-usage-probe-headless-pty.md) | Claude 사용량은 레지스트리 밖 headless probe PTY 가 소유한다 | Proposed |
| [0103](0103-usage-view-visible-rows.md) | UsageView 표시 행은 전역 사용량 설정이 소유한다 | Accepted |
| [0104](0104-codex-usage-app-server-probe.md) | Codex 사용량은 app-server rate-limit API로 수집한다 | Accepted (WSL 실행 수단은 [0334](0334-console-less-wsl-runs.md)가 대체) |
| [0105](0105-widget-slots-and-status-line.md) | 위젯 배치는 설정의 슬롯 배열이 소유하고 status line 은 슬롯 영역 하나일 뿐이다 | Accepted |
| [0106](0106-github-list-view-repo-registry.md) | GitHub 이슈/PR 목록은 repo 단위 레지스트리가 소유한다 | Proposed |
| [0107](0107-widget-typography-and-usage-bar-width.md) | 위젯 글꼴은 전역 표시 설정이, 사용량 막대 너비는 인스턴스 옵션이 소유한다 | Accepted |
| [0108](0108-windows-ime-editable-focus-relay.md) | Windows IME 복구는 별도 editable focus relay 문맥을 경유한다 (0082 대체) | Proposed |
| [0109](0109-file-viewer-typed-preview-renderers.md) | 파일 뷰어 preview 는 타입별 렌더러로 갈라지고 신뢰 경계가 렌더 방식을 정한다 | Proposed |
| [0110](0110-github-snapshot-stale-while-revalidate.md) | GitHub 스냅샷은 만료돼도 마지막으로 알던 목록을 먼저 내려준다 (0106 확장) | Proposed |
| [0111](0111-github-view-display-settings.md) | GitHubView 행 표시는 전역 `settings.github` 이 소유하고, 색은 이름으로만 받는다 (0107 적용) | Proposed |
| [0112](0112-hex-color-code-authoring.md) | 손으로 적는 색상은 hex 색상 코드(`#rrggbb`/`#rrggbbaa`)로만 표기한다 | Accepted |
| [0113](0113-workspace-clear-activity-owned.md) | 워크스페이스 클리어는 activity handler 가 클리어 방법을 소유하고, 모르는 앱은 건드리지 않는다 | Superseded by 0137 |
| [0114](0114-sleep-prevention-mode.md) | 절전 방지는 설정이 모드를 소유하고 OS 억제는 Rust 단일 지점이 건다 (0116 이 모드 부분 정정) | Proposed |
| [0115](0115-github-view-tab-per-pane-state.md) | GitHubView 의 Issues/PRs 탭은 pane 인스턴스 UI 상태이고 `defaultTab` 은 씨앗일 뿐이다 (0111 후속) | Proposed |
| [0116](0116-sleep-prevention-two-axes.md) | 절전 방지는 수동 스위치와 자동 정책 두 축이고 상단 바 버튼은 수동 축만 표시한다 (0114 정정) | Proposed |
| [0117](0117-codex-session-restore.md) | Codex CLI 세션은 최상위 rollout과 terminal CWD를 연결해 안전한 resume 명령으로 복원 | Superseded by 0118 |
| [0118](0118-codex-session-pid-attribution.md) | Codex 세션은 PTY 자식 PID와 Codex 진단 DB가 함께 증명한 thread로만 복원 | Accepted |
| [0119](0119-settings-type-error-partial-recovery.md) | settings.json 타입 오류는 경로 단위로 드롭해 부분 복구하고, 확인 전까지 파일에 쓰지 않는다 | Proposed |
| [0120](0120-wsl-agent-session-attribution.md) | WSL agent 세션은 distro 내부 terminal 환경 marker와 Linux PID로만 정확히 귀속 | Accepted (probe 실행 수단은 [0334](0334-console-less-wsl-runs.md)가 대체) |
| [0121](0121-single-pane-clear-user-pointed-scope.md) | 단일 pane 클리어는 사용자가 가리킨 pane 하나를 범위로 삼고, dock 을 포함한다 | Superseded by 0137 |
| [0122](0122-terminal-output-server-delivery-expiry.md) | backend receipt·continuation grant expiry는 최장 직렬 복구 경로를 덮는 30초다 | Superseded by ADR-0126 |
| [0123](0123-top-bar-window-controls-outrank-everything.md) | 상단 바에서 창 버튼(최소화·최대화·닫기)은 다른 모든 점유자보다 우선한다 | Accepted |
| [0124](0124-remote-widget-strip-mirrors-desktop.md) | 원격 위젯은 데스크톱 배치의 미러이며 표면은 한 줄 스트립 하나다 (0105 확장) | Accepted |
| [0125](0125-configurable-agent-launch-command.md) | 에이전트 실행 명령은 설정이 소유하고, 복원 override 는 그 설정에서 재도출한다 (0117 확장) | Accepted |
| [0126](0126-terminal-output-repair-timeout-budget.md) | repair watchdog은 15초, backend delivery expiry는 40초로 독립시킨다 | Accepted |
| [0127](0127-terminal-startup-slot-follows-eligibility.md) | 준비 전 terminal startup slot은 현재 eligibility를 따라가며 숨은 owner를 고착하지 않는다 | Accepted |
| [0128](0128-app-global-remote-control-status-coordinator.md) | Remote control listener·snapshot·polling은 desktop window 전역 coordinator 하나가 소유한다 | Accepted |
| [0129](0129-remote-chrome-row-rebases-fit-baseline.md) | 원격 chrome 행의 등장·소멸은 crop 이 아니라 fit 기준선 재설정이다 (0038 정정) | Accepted |
| [0130](0130-spawn-time-cwd-seed.md) | 세션 CWD 는 스폰 시점 시작 디렉터리로 시딩한다 (0003 확장) | Accepted |
| [0131](0131-native-windows-codex-startup-color-reply-guard.md) | 네이티브 Windows Codex 복귀의 최초 색상 응답은 질의 관측에 결합해 차단한다 (0001·0054·0118·0125 확장) | Accepted |
| [0132](0132-remote-widget-strip-device-local-toggle.md) | 원격 위젯 스트립의 표시는 호스트 게이트와 기기-로컬 토글의 논리곱이다 (0124 확장) | Accepted |
| [0133](0133-remote-attach-publishes-one-pty-geometry.md) | Remote attach 는 PTY geometry 를 한 번만 게시한다 (0129 정정) | Accepted |
| [0134](0134-wsl-guest-interactive-app-liveness.md) | WSL pane 의 인터랙티브 앱 liveness 는 게스트 프로브가 권위 (0009 확장·정정) | Accepted |
| [0135](0135-activity-reconcile-backend-diff-push.md) | Activity 는 백엔드가 주기적으로 재판정해 변경분만 push (0009 확장, 0134 관측 게이팅 정정) | Accepted |
| [0136](0136-activity-derivation-stamp-and-scoped-exit.md) | Activity 는 파생 시점 stamp 로 순서화하고 종료 정리는 종료한 앱에만 적용 (0135 4·4-1·4-2 정정) | Accepted |
| [0137](0137-workspace-clear-ctrl-l-broadcast.md) | 워크스페이스 클리어는 activity 판정 없이 Ctrl+L 브로드캐스트로 단순화하고, 단일 pane 클리어는 폐지한다 (0113/0121 대체) | Accepted (partially superseded by 0158) |
| [0138](0138-remote-opens-queued-panes-on-entry.md) | Remote 진입은 아직 열리지 않은 pane 을 focus 로 직접 열고 세션이 생기면 attach 한다 (0039 원칙 확장) | Accepted |
| [0139](0139-cloud-tunnel-tailscale-route-advertisement-and-direct-gate.md) | 클라우드 터널은 Tailscale 직접 경로를 광고하고 Direct Remote는 Tailscale 전용 게이트를 제공한다 (0013·0021·0024 확장) | Accepted |
| [0140](0140-split-pane-inherits-source-cwd.md) | 분할로 생긴 pane 은 분할한 그 pane 의 CWD 에서 첫 세션을 시작한다 (0003·0130 확장) | Accepted |
| [0141](0141-conpty-bootstrap-da-reply.md) | ConPTY 초기 DA 응답은 질의가 증명된 replay 예외로 전달한다 (0054·0068 확장) | Accepted |
| [0142](0142-wheel-scroll-sensitivity-per-surface.md) | 휠 스크롤 민감도는 데스크톱·Remote 표면별로 따로 소유한다 | Accepted |
| [0143](0143-parsed-ack-timeout-in-place-retry.md) | v3 parsed ACK timeout 은 교체 없이 제자리 재시도한다 (0095 Amend) | Accepted |
| [0144](0144-android-signed-hybrid-client-e2e-foundation.md) | Android E2E 기반은 서명된 로컬 웹 클라이언트와 네이티브 키 경계를 사용한다 (Remote UI 소유 결정은 0149가 대체) | Accepted (partially superseded by 0149) |
| [0145](0145-android-pairing-authenticated-one-time-ack.md) | Android 페어링은 만료되는 QR v2와 상호 HMAC ACK로 확정한다 (0024·0030·0144 확장) | Accepted |
| [0146](0146-android-e2e-session-and-encrypted-remote-rpc.md) | Android 데이터 평면은 생체 승인 세션과 순차 AEAD RPC를 사용한다 (APK UI는 0149, output polling은 0159가 대체) | Accepted (partially superseded by 0149·0159) |
| [0147](0147-output-volume-activity-and-app-declared-idle.md) | 출력 볼륨을 앱 협조 없는 활성 신호로 인정하고, 앱이 선언한 유휴는 추론된 활성을 이긴다 (0005 §outputActive 규칙 정정) | Accepted |
| [0148](0148-bounded-multi-path-selection-links.md) | 선택 경로 링크는 bounded maximal-munch 복수 후보를 사용한다 (0045 확장) | Superseded by 0165 |
| [0149](0149-android-thin-wrapper-runs-desktop-owned-remote-ui.md) | Android는 Cloud 계정 표면과 PC 소유 Remote UI를 분리하는 얇은 E2E wrapper다 (0144·0146 일부 대체) | Accepted |
| [0150](0150-desktop-owned-cloud-remote-access-policy.md) | Cloud Remote 접속 정책은 PC Laymux가 소유하고 터널 입구에서 강제한다 (0024·0149 확장, E2E output WS는 0159가 확장) | Accepted (partially superseded by 0159) |
| [0151](0151-remote-workspace-selector-information-parity.md) | Remote 워크스페이스 목록은 PC selector의 표시 모델을 계속 미러한다 (0018·0020·0039·0047 일부 정정) | Accepted |
| [0152](0152-android-cross-store-signing-and-release.md) | Android 앱 서명 키는 GitHub와 Play 배포에서 공유하고 업로드 키만 분리한다 (0144·0149 확장) | Accepted |
| [0153](0153-remote-hidden-item-visibility-controls.md) | Remote 숨김 항목 편집은 PC 상태 소유자를 재사용한다 (0033·0035·0151 확장) | Accepted |
| [0154](0154-android-multi-instance-pairing-vault.md) | Android pairing vault는 instance별 레코드와 정책별 공유 wrapping key를 사용한다 (0149 정정, 0145·0146 확장) | Accepted |
| [0155](0155-android-background-remote-lease-grace.md) | Android E2E Remote의 설정 가능한 백그라운드 controller lease 유예 | Proposed |
| [0156](0156-grok-first-class-agent.md) | Grok Build는 Claude·Codex와 같은 1급 에이전트다 (0009·0102·0104·0118·0120·0125·0134·0147 확장) | Accepted (partially superseded by 0356) |
| [0157](0157-android-pairing-sheet-over-live-cloud-webview.md) | Android pairing sheet는 비활성 Cloud WebView 위의 secure overlay다 (0149 확장) | Superseded by 0178 |
| [0158](0158-activity-aware-single-pane-clear.md) | 단일 pane 실제 클리어는 activity handler가 소유하고 Alt+L로 실행한다 (0137 일부 대체, 0113·0121 재적용) | Accepted (partially superseded by 0355) |
| [0159](0159-android-e2e-websocket-output-transport.md) | Android E2E 터미널 출력은 스트림별 AEAD WebSocket으로 전송한다 (0146·0150 일부 대체, 0149 확장) | Accepted |
| [0160](0160-android-e2e-tailscale-direct-transport.md) | Android E2E는 Tailscale Direct를 우선 전송 경로로 사용한다 (0139·0146·0149·0159 확장) | Proposed |
| [0161](0161-rendererless-terminal-session-startup.md) | terminal host가 0폭이어도 PTY·rendererless output surface를 시작하고 DOM renderer만 양의 크기를 기다린다 (0043·0127·0138 확장) | Accepted |
| [0162](0162-android-remote-link-opens-os-browser.md) | Android Remote의 터미널 링크는 native bridge를 통해 OS 브라우저로 연다 (0149 확장) | Accepted |
| [0163](0163-android-foreground-preserves-remote-document.md) | Android foreground는 Remote 문서를 유지하고 native transport만 복원한다 (0155 확장) | Accepted |
| [0164](0164-ime-textarea-diff-skip-while-sending.md) | 조합 finalize 대기 중에는 229 textarea-diff를 보내지 않는다 (0093 확장) | Proposed |
| [0165](0165-desktop-path-link-validates-on-pointer-release.md) | 데스크톱 path-link는 pointer release의 최종 선택만 한 번 검증한다 (0148 대체) | Accepted |
| [0166](0166-remote-workspace-create-action.md) | Remote는 lease 보유자에게 선택한 레이아웃의 워크스페이스 생성 액션을 제공한다 | Accepted |
| [0167](0167-grok-usage-drops-legacy-monthly.md) | Grok 사용량 닫힌 집합에서 레거시 monthly 행을 뺀다 (0156 Amend) | Accepted |
| [0168](0168-android-remote-resource-memory-cache-and-transfer-overlay.md) | Android 원격 자원 — Cache-Control 존중 메모리 캐시 + 전송 진행 오버레이 | Accepted |
| [0169](0169-remote-client-hashed-immutable-assets-and-gzip.md) | Remote 클라이언트 — 셸 + 콘텐츠 해시 불변 자산 분리, minify·gzip 전송 | Accepted |
| [0170](0170-android-e2e-lease-dies-with-its-session.md) | Android E2E 세션으로 claim 한 lease 는 세션과 함께 죽는다 | Accepted |
| [0172](0172-android-e2e-compat-version-gate.md) | Android E2E — 비호환 시에만 올리는 호환 번호로 연결 게이트 | Accepted |
| [0171](0171-remote-preedit-laid-out-on-committed-cells.md) | Remote 조합 텍스트는 확정 후 셀 위에 배치한다 | Accepted |
| [0173](0173-remote-display-settings-pc-owned-and-lease-gated.md) | Remote 화면 설정은 PC가 소유하고 변경은 controller lease로 제한한다 | Superseded by [0209](0209-remote-display-preferences-are-device-local.md) |
| [0174](0174-github-signed-desktop-self-update.md) | PC 업데이트는 GitHub Releases와 고정 서명 키를 사용한다 | Accepted |
| [0175](0175-remote-oauth-loopback-relay.md) | 폰에서 연 설치형 OAuth 로그인의 loopback redirect를 1회용 세션으로 PC 리스너에 중계한다 | Proposed |
| [0176](0176-dev-android-pairing-payload-injection.md) | dev 빌드 한정으로 페어링 payload 를 MCP 로 노출하고 debug 앱 딥링크로 주입한다 | Proposed |
| [0177](0177-remote-two-finger-touch-scroll-sensitivity.md) | Remote 터치 스크롤 민감도를 한 손가락·두 손가락으로 분리한다(두 손가락 기본 5) | Proposed |
| [0178](0178-android-pairing-native-material-bottom-sheet.md) | Android pairing은 네이티브 Material bottom sheet가 소유한다 (0157 대체) | Accepted |
| [0179](0179-android-connection-settings-from-dashboard-menu.md) | Android 연결 설정은 Cloud 대시보드의 PC 메뉴에서 진입한다 (0178 정정) | Accepted |
| [0180](0180-remote-hidden-workspace-header-icon.md) | Remote 숨김 workspace 보관함은 상단 개수 아이콘으로 연다 (0153 정정) | Accepted |
| [0181](0181-remote-terminal-file-attachments.md) | Remote 터미널 첨부는 bounded 호스트 임시 파일과 기존 structured input을 사용한다 | Proposed |
| [0182](0182-remote-scroll-top-history-expansion.md) | Remote 스크롤 최상단은 더 깊은 screen checkpoint를 요청해 이전 출력을 받아온다 (0069 확장) | Accepted |
| [0183](0183-remote-page-content-security-policy.md) | Remote 셸 문서에도 CSP 를 적용하고 WebSocket source 는 검증된 Host 만 반영한다 | Proposed |
| [0184](0184-remote-file-viewer-in-page-overlay.md) | Remote FileViewer 는 새 탭이 아니라 Remote 문서 안 오버레이로 렌더한다 (0041 새 탭 결정 대체) | Proposed |
| [0185](0185-remote-file-viewer-download.md) | Remote FileViewer 다운로드는 전용 bytes 엔드포인트로 받고 안드로이드는 네이티브가 저장한다 | Proposed |
| [0186](0186-remote-input-action-three-zone-layout.md) | Remote 입력 action은 기기별 기본행·Keys 확장행·숨김 3-zone 배치를 사용한다 (0028·0040 확장, 0036 일부 정정) | Accepted |
| [0187](0187-remote-drawer-status-dots-and-hidden-subview.md) | Remote drawer 상태 표시는 작은 점으로 통일하고 숨김 workspace는 하위 화면에서 연다 (0180 대체, 0153 정정) | Accepted |
| [0188](0188-path-link-ambient-detection-triggers.md) | path-link 은 선택 외에도 포인터 지점(hover dwell·클릭·탭)과 Remote 유휴 화면에서 발견한다 (0165·0148·0045 확장) | Proposed |
| [0189](0189-ime-candidate-first-observation-fold.md) | IME 조합 관측은 candidate에 순서대로 병합하고 consumed keypress를 취소한다 (0093 정정) | Accepted |
| [0190](0190-update-release-channels.md) | 업데이트는 stable·beta 두 채널을 가지며 채널 매니페스트가 최신 릴리스의 단일 진실원이다 (0174 확장·정정) | Proposed |
| [0191](0191-path-link-space-extended-candidates.md) | path-link 후보는 절대경로 앵커에서 공백을 넘어 확장하고 존재하는 최장 후보가 이긴다 (0148·0188 확장) | Proposed |
| [0192](0192-standard-action-button-and-disabled-affordance.md) | 액션 버튼은 공용 컴포넌트로 그리고 비활성 컨트롤은 이유를 포인터 자리에서 말한다 | Proposed |
| [0193](0193-viewer-os-handoff-buttons.md) | FileViewer 는 OS 열기·위치 보기를 버튼으로 노출하고 확인 정책을 트리거와 분리한다 (0100 확장) | Proposed |
| [0194](0194-workspace-pane-last-input-second-line.md) | Workspace selector는 마지막 사용자 입력 표시 모드를 제공한다 (0151 정정) | Superseded by [0329](0329-daemon-retains-workspace-display-context.md) (메모리 보관 범위) |
| [0195](0195-agent-session-cleared-on-shell-return.md) | agent 를 종료한 pane 은 shell 로 복원한다 — live pane 에 주장자가 없으면 세션 id 삭제 (0120 확장) | Accepted |
| [0196](0196-remote-coarse-pointer-attach-defers-input-focus.md) | 터치 기기의 Remote attach 는 입력 surface focus 를 선점하지 않는다 (0036 축 구분) | Proposed |
| [0197](0197-android-update-channel-release-handoff.md) | Android 앱은 기기-로컬 채널 설정으로 릴리스 채널을 따라가고 업데이트는 GitHub 릴리스 페이지로 넘긴다 (0190 확장) | Superseded by [0223](0223-android-release-advances-only-with-apk.md) |
| [0198](0198-remote-file-explorer-overlay.md) | Remote FileViewer 오버레이는 인-오버레이 file explorer 로 디렉터리를 탐색한다 (0184/0044/0042 확장, 0188 디렉터리 비활성 개정) | Accepted (Decision 6·8 은 [0291](0291-remote-host-viewer-unread-signal.md)로 일부 개정) |
| [0199](0199-remote-menu-font-size-pc-owned.md) | Remote 메뉴(내비게이션 드로어) 글자 크기를 PC 소유 display-settings 계약에 추가한다 (0173 확장) | Superseded by [0209](0209-remote-display-preferences-are-device-local.md) |
| [0200](0200-remote-composer-opacity-state-settings.md) | Remote Composer 투명도는 PC 소유 Idle·Focused·Active 3단계 표시 설정이다 (0173 확장) | Superseded by [0209](0209-remote-display-preferences-are-device-local.md) |
| [0201](0201-update-install-releases-child-file-locks.md) | 업데이트 설치기를 부르기 전에 앱이 자기 자식 프로세스를 정리한다 (0174 확장) | Accepted |
| [0202](0202-io-commands-off-the-main-thread.md) | I/O(파일시스템·프로세스·시스템 열거)하는 Tauri 커맨드는 `#[tauri::command(async)]` 로 메인 스레드를 벗어난다 (0188 확장) | Proposed |
| [0203](0203-remote-composer-overlays-terminal-output.md) | Remote Composer는 터미널 출력 위에 겹친다 (0200 배치·geometry 정정) | Accepted |
| [0204](0204-remote-lease-recovery-on-control-failure.md) | 제어 근거로 거절된 Remote 요청은 lease 를 재검증하고, 돌아온 탭은 쥔 lease 를 즉시 프로브한다 (0042·0037 확장) | Proposed |
| [0205](0205-lucide-application-icon-source.md) | 범용 애플리케이션 아이콘은 Lucide를 단일 출처로 사용한다 (0192 부분 대체) | Accepted |
| [0206](0206-codex-normal-buffer-transcript-wheel-routing.md) | Codex normal-buffer transcript의 휠은 pager 입력으로 라우팅한다 (0142 확장) | Accepted |
| [0207](0207-remote-composer-recall-observes-soft-keyboard-geometry.md) | Remote Composer 탭 recall은 소프트 키보드 geometry를 관측한다 (0196 확장·정정) | Accepted |
| [0208](0208-android-e2e-file-viewer-typed-capability.md) | Android E2E FileViewer는 타입화 capability와 exact claim binding을 함께 검증 | Accepted |
| [0209](0209-remote-display-preferences-are-device-local.md) | Remote 표시·입력 감도·기본 checkpoint 예산은 기기 로컬로 소유한다 (0173·0199·0200 대체) | Accepted |
| [0210](0210-remote-lucide-icon-boundary.md) | Remote 범용 아이콘도 Lucide DOM 경계에서 렌더한다 (0205·0169 확장) | Accepted |
| [0211](0211-workspace-selector-destructive-actions-require-two-activations.md) | Workspace selector 파괴적 action은 같은 컨트롤의 연속 두 번 활성화를 요구한다 (0033·0035 정정) | Accepted (partially superseded by [0333](0333-destructive-confirmation-global-and-pane-control-bar.md)) |
| [0212](0212-android-pairing-invitation-copy-paste.md) | Android 페어링 초대는 QR과 명시적 복사·붙여넣기를 함께 제공한다 (0145·0178 확장, 0176 범위 정정) | Accepted |
| [0213](0213-remote-input-action-segment-placement-and-user-keys.md) | Remote 입력 action은 행 안의 정렬 구역에 배치하고, 조합키는 사용자가 등록한다 (0028 확장, 0186·0040 정정) | Proposed |
| [0214](0214-remote-settings-paginates-into-tabs.md) | Remote Settings는 탭으로 나누고 선택한 탭만 기기에 남긴다 (0187 확장) | Proposed |
| [0215](0215-remote-page-frames-only-the-desktop-app.md) | Remote 셸은 데스크톱 앱 origin 에만 프레임을 허용하고, 모바일 모드 탈출구는 호스트가 소유한다 (0183 정정) | Proposed |
| [0216](0216-xterm-legacy-mouse-binary-input-boundary.md) | xterm legacy mouse binary 입력은 플랫폼 PTY 경계에서 검증한다 (0054·0096·0202 확장) | Accepted |
| [0217](0217-fixed-terminal-scrollbar-layout.md) | 터미널 스크롤바는 현재의 고정 gutter·구분선 없는 단일 레이아웃만 사용한다 | Accepted |
| [0218](0218-codex-transcript-pointer-scroll-toggle.md) | Codex transcript 포인터 스크롤 활성 여부를 호스트 설정으로 데스크톱·Remote에 공유한다 (0206 확장) | Accepted |
| [0219](0219-android-back-defers-to-remote-ui-stack.md) | Android system back은 Remote UI stack을 순서대로 닫는다 (0149 확장) | FileViewer 정책만 [0259](0259-remote-file-viewer-system-back-to-explorer.md)로 대체 |
| [0220](0220-path-link-stable-frame-lifetime.md) | path-link 수명 판정은 synchronized-output 안정 프레임에서 수행한다 (0188 정정) | Accepted |
| [0221](0221-codex-position-first-in-frame-cursor-park.md) | Codex position-first 인프레임 커서 주차도 권위 tail로 인정한다 (0076·0078 확장) | Accepted |
| [0222](0222-agent-session-checkpoint-coordinator.md) | Agent 세션 복원점은 통합 귀속 스냅샷과 수명주기 체크포인트로 확정한다 (0118·0120·0195·0201 정정, 0174 확장) | Accepted (partially superseded by [0323](0323-update-checkpoint-follows-pty-ownership.md) and [0396](0396-partial-session-checkpoints.md)) |
| [0223](0223-android-release-advances-only-with-apk.md) | Android 릴리스 채널은 APK를 명시적으로 발행할 때만 전진한다 (0190 정정, 0197 대체) | APK 재첨부 금지만 [0367](0367-reuse-unchanged-android-apk-assets.md)로 대체 |
| [0224](0224-link-activation-chip-gate.md) | 링크 실행은 activation 설정으로 게이트하고, deliberate 모드는 액션 칩으로 명시 실행한다 (0188 확장) | Accepted |
| [0225](0225-android-oauth-loopback-address-family.md) | Android OAuth loopback listener는 redirect 주소 패밀리를 따른다 (0175 Android bind 정정) | Accepted |
| [0226](0226-composer-stars-are-host-global-persistent-state.md) | Composer 별표는 Desktop·Remote가 공유하는 호스트 전역 영구 상태다 (0029·0055 확장) | Accepted |
| [0227](0227-remote-document-attachments.md) | Remote 첨부는 signature 확인된 문서를 받고, 크기 상한과 추가 허용 종류는 host settings가 정한다 (0181 확장) | Accepted |
| [0228](0228-remote-cursor-key-hold-repeat.md) | Remote 커서 키는 누르는 동안 자동 반복하고, 나머지 소프트 키는 1회 입력을 유지한다 (0213 확장) | Accepted |
| [0229](0229-composer-starred-entries-have-label-and-send.md) | Composer 별표 항목은 라벨·전송 여부를 가진다 (0226의 원소 타입·exact-query·영속 진입점 정정, 0219 dismiss 순서 확장) | Accepted |
| [0230](0230-xterm-compositionend-data-recovers-replaced-textarea.md) | textarea가 통째로 교체된 조합 확정은 compositionend 데이터로 복구한다 (0093 확장) | Accepted |
| [0231](0231-hidden-eviction-target-scoped-input-admission.md) | 숨김 자동 종료의 입력 차단은 대상 terminal에 한정한다 (0222 정정) | Accepted |
| [0232](0232-unconsumed-resume-checkpoint.md) | 입력 전 복원 요청은 generation에 결부된 복원점으로 보존한다 | Accepted |
| [0233](0233-remote-workspace-menu-pinning.md) | Remote 워크스페이스 메뉴는 기기 로컬 너비를 공유하고 viewport 컷오프보다 넓을 때만 고정한다 (0015·0209 확장) | Accepted |
| [0234](0234-remote-user-key-explicit-submit.md) | Remote 사용자 키는 Enter 제출 의도를 별도로 저장한다 (0213 정정) | Accepted (partially superseded by [0338](0338-remote-text-keys-edit-composer-draft.md)) |
| [0235](0235-wrapped-path-link-logical-lines.md) | 줄바꿈 경로의 논리 줄 복원과 물리 셀 조각의 공동 수명 | Accepted |
| [0236](0236-remote-composer-inline-attachments.md) | Remote Composer 인라인 첨부 칩 | Proposed |
| [0237](0237-remote-floating-input-controls.md) | Remote 플로팅 입력은 기기 로컬 배치와 기존 액션을 공유한다 (0213·0228 확장) | Superseded by 0265 (패드 초기 기본값만) |
| [0238](0238-codex-lifecycle-storage-checkpoint.md) | Codex 복원점은 프로세스별 대화 전환 기록으로 선택한다 | Accepted |
| [0239](0239-remote-pad-hold-move-opacity.md) | Remote 방향 패드는 중앙 길게 누르기로 이동하고 불투명도를 기기에 저장한다 (0237 일부 대체) | Accepted |
| [0240](0240-windows-android-release-targets.md) | 릴리스는 당분간 Windows와 Android만 배포한다 | Accepted |
| [0241](0241-bundled-pretendard-default-ui-font.md) | 데스크톱 UI 기본 폰트로 Pretendard 가변 폰트를 내장한다 | Accepted |
| [0242](0242-readonly-spreadsheet-viewer.md) | 스프레드시트는 Rust에서 읽고 데스크톱에서 값으로 표시한다 | Accepted |
| [0243](0243-settings-mcp-scoped-discovery-and-remote-device-bridge.md) | 설정 MCP의 범위별 설명과 Remote 기기 적용 확인 | Accepted |
| [0244](0244-spreadsheet-selection-and-windowed-scroll.md) | 스프레드시트는 범위 선택과 스크롤 창으로 탐색한다 | Accepted |
| [0245](0245-empty-html-preview-os-handoff.md) | 빈 HTML 미리보기는 본문에서 PC 연결 프로그램 열기를 안내한다 | Accepted |
| [0246](0246-spreadsheet-demand-driven-reading.md) | 스프레드시트 셀 파싱은 스크롤 요청에 따라 진행한다 | Accepted |
| [0247](0247-usage-profile-login-recovery.md) | 사용량 조회는 선택한 실행 환경의 로그인 상태로 복구한다 | Accepted |
| [0248](0248-codex-turn-lifecycle-activity.md) | Codex 작업 상태는 현재 세션의 턴 기록으로 판정한다 | Accepted |
| [0249](0249-codex-review-parent-turn-boundaries.md) | Codex 리뷰 경계에서 부모 턴의 귀속을 복원한다 | Accepted |
| [0250](0250-terminal-task-state-and-notification-transitions.md) | 터미널 작업 상태와 확인 알림은 공통 전이로 판정한다 | Accepted |
| [0251](0251-single-terminal-status-icon.md) | 터미널 활동은 다섯 종류 중 아이콘 하나로 표시한다 | Accepted (partially superseded by [0254](0254-confirmed-idle-before-output-activity.md), [0341](0341-task-result-glyphs-and-powershell-interrupt.md)) |
| [0252](0252-claude-idle-before-app-identification.md) | 앱 식별 전 Claude 유휴를 실행 범위에 묶어 보류한다 | Accepted |
| [0253](0253-wsl-claude-chrome-helper-role.md) | WSL Claude의 Chrome 호스트는 대화 프로세스 후보에서 제외한다 | Accepted |
| [0254](0254-confirmed-idle-before-output-activity.md) | 확인된 작업 없음은 출력 활동보다 우선한다 | Accepted |
| [0255](0255-codex-delayed-observation-recovery.md) | 지연된 Codex 조회도 실행 범위가 유효하면 관측을 복구한다 | Accepted |
| [0256](0256-codex-thread-settings-preserve-fresh.md) | Codex의 설정 변경만으로 새 빈 대화의 복원 자격을 취소하지 않는다 | Accepted |
| [0257](0257-remote-github-view.md) | Remote GitHub View는 데스크톱 스냅샷을 재사용하고 우측 스와이프 대상을 기기별로 고른다 (0106·0149 확장) | Accepted |
| [0258](0258-codex-retained-loop-session-attribution.md) | Codex 로그 정리 뒤 종료된 선택을 폐기하고 유일한 대화 소유권을 검증한다 | Superseded by 0267 |
| [0259](0259-remote-file-viewer-system-back-to-explorer.md) | Remote 파일 열람 중 system back은 직전 Files 목록으로 돌아간다 (0219 부분 대체) | Accepted |
| [0260](0260-remote-shared-memo-and-panel-preferences.md) | Remote 메모는 PC 저장소를 공유하고 패널 진입점은 기기별로 선택한다 | Accepted |
| [0261](0261-remote-visible-tool-swipe-cycle.md) | Remote 도구 스와이프는 표시된 도구를 고정 순서로 순환한다 | Superseded by 0263 (안내 줄만), 0331 (메모 본문 제외 규칙만), 0332 (PRs close만) |
| [0262](0262-powershell-command-lifecycle.md) | PowerShell 작업 경계는 수락된 줄 입력과 프롬프트가 소유한다 | Accepted |
| [0263](0263-remote-tool-swipe-hint-removal.md) | Remote 도구의 상단 스와이프 안내 줄을 제거한다 | Accepted |
| [0264](0264-exit-update-progress-dialog.md) | 종료·업데이트 준비 단계와 전용 진행 모달 공유 | Accepted (partially superseded by [0314](0314-update-never-interrupts-terminals.md)) |
| [0265](0265-pc-remote-first-use-defaults.md) | PC·Remote의 첫 사용 기본 구성을 정한다 | Accepted (partially superseded by [0277](0277-remote-pane-clear-soft-key.md)) |
| [0266](0266-remote-file-open-on-device.md) | Remote 파일 열기는 원본 바이트를 기기 뷰어에 전달한다 | Accepted |
| [0267](0267-codex-live-session-age-policy.md) | 프로세스 기록으로 확인한 현재 Codex 대화는 파일 나이로 만료시키지 않는다 | Accepted |
| [0268](0268-remote-ime-shares-composition-reconciliation.md) | Remote Direct 입력도 공통 xterm 조합 확정 처리를 사용한다 | Accepted |
| [0269](0269-remote-physical-keyboard-shortcuts.md) | Remote 물리 키보드는 PC 키바인딩을 공유하고, Composer 키만 PC·Remote 로 나눈다 (0036 일부 대체) | Accepted (partially superseded by [0272](0272-physical-key-fallback-never-takes-typed-text.md), [0273](0273-remote-physical-keyboard-and-navigation-keys.md)) |
| [0270](0270-codex-status-checkpoint-probe.md) | Codex 종료 복원점은 선택적으로 `/status`로 확인한다 | Superseded by 0278 |
| [0271](0271-remote-requested-desktop-writes-carry-lease.md) | Remote 가 요청한 PC 실행 동작은 lease 로 쓴다 | Accepted |
| [0272](0272-physical-key-fallback-never-takes-typed-text.md) | 물리 키 폴백은 사용자가 치는 문자를 가로채지 않는다 (0269 일부 대체) | Accepted |
| [0273](0273-remote-physical-keyboard-and-navigation-keys.md) | Remote 물리 키보드 상태와 탐색 단축키는 기기 표면에서 처리한다 (0269 일부 대체) | Accepted (partially superseded by [0276](0276-remote-keys-ignore-physical-keyboard.md)) |
| [0274](0274-immediate-composition-delivery-ledger.md) | 즉시 확정한 조합의 송신 기록은 native 조합 종료까지 공유한다 (0093·0230·0268 확장) | Accepted |
| [0275](0275-remote-physical-keyboard-focus-recovery.md) | Remote 물리 키보드 입력은 안전한 입력 표면으로 포커스를 복구한다 | Accepted |
| [0276](0276-remote-keys-ignore-physical-keyboard.md) | Remote Keys 표시는 물리 키보드 연결과 독립으로 둔다 (0273 일부 대체) | Accepted |
| [0277](0277-remote-pane-clear-soft-key.md) | Remote 기본 클리어 키는 pane clear action을 실행한다 | Accepted (label superseded by [0327](0327-remote-pane-action-keys-mirror-pc-control-bar.md)) |
| [0278](0278-codex-status-current-screen.md) | Codex 종료 확인은 명령 실행 후 현재 화면을 읽는다 (0270 대체) | Superseded by [0416](0416-hook-session-rebinding.md) |
| [0279](0279-lifecycle-explicit-loss-override.md) | 종료·업데이트 준비 실패는 명시적 손실 동의로 건너뛸 수 있다 (0222·0264 확장) | Proposed |
| [0280](0280-codex-app-server-process-role.md) | Codex app-server는 native·WSL 대화 프로세스 후보에서 제외한다 | Accepted |
| [0281](0281-release-version-change-level.md) | 릴리스 버전은 변경의 호환성과 기능 추가 여부로 결정한다 | Proposed |
| [0282](0282-optional-agent-hook-installation.md) | 에이전트 훅은 실행 환경별 선택 설치로 관리한다 | Accepted |
| [0283](0283-opt-in-hook-task-state.md) | 훅 상태는 현재 대화 귀속을 검증한 뒤 선택적으로 사용한다 | Superseded by 0284 |
| [0284](0284-codex-title-hook-binding.md) | Codex 공유 서버의 훅은 현재 TUI 제목의 대화 식별자로 연결한다 | Accepted (partially superseded by 0355) |
| [0285](0285-readable-agent-hook-commands.md) | 훅 명령은 읽을 수 있는 형태로 설치하고 변경 개수를 먼저 안내한다 | Accepted |
| [0286](0286-clickable-agent-resume-hints.md) | 종료 안내의 복원 링크는 설정 명령으로 같은 셸에서 수동 실행한다 | Accepted (partially superseded by [0315](0315-remote-resume-shell-state-from-host.md)) |
| [0287](0287-wsl-claude-daemon-process-role.md) | WSL Claude daemon은 대화 프로세스 후보에서 제외한다 | Accepted |
| [0288](0288-path-link-home-and-hangul-tail.md) | path-link 는 `~` 를 pane 셸의 홈으로 풀고 경로에 붙은 한글 조사를 뗀 후보를 함께 낸다 (0148·0188·0191·0235 확장) | Accepted |
| [0289](0289-agent-hook-update-notification.md) | 설치된 에이전트 훅의 갱신 필요를 자동 검사하고 사용자 동작으로 갱신한다 | Accepted |
| [0290](0290-android-attachment-picker-and-share-inbox.md) | Android 첨부 결과를 복귀 후 전달하고 공유 파일을 기존 첨부 경로로 받는다 | 첨부 선택 메뉴 부분만 [0293](0293-android-attachment-direct-system-picker.md)로 대체 |
| [0291](0291-remote-host-viewer-unread-signal.md) | PC 뷰어 열림은 heartbeat 의 경로 없는 신호로 알리고 Files 버튼 한 번으로 진입한다 (0044 `From host` 대체, 0198 Decision 6·8 개정) | Accepted |
| [0292](0292-codex-hook-lifecycle-session-proof.md) | Codex 종료 복원점은 검증한 훅 대화 식별자를 우선한다 | Accepted |
| [0293](0293-android-attachment-direct-system-picker.md) | Android 첨부 버튼은 선택 메뉴 없이 시스템 파일 선택기를 바로 연다 (0290 첨부 메뉴 대체) | Accepted |
| [0294](0294-codex-process-bound-lifecycle-proof.md) | 훅 우선 종료 확인은 정확한 프로세스 대화 귀속도 증거로 사용한다 | Accepted |
| [0295](0295-codex-continuous-conversation-checkpoint.md) | Codex 대화 귀속을 평상시 저장과 종료 확인이 공유한다 | Accepted (partially superseded by [0416](0416-hook-session-rebinding.md)) |
| [0296](0296-committed-checkpoint-reuse-on-finalization.md) | 변경 없는 저장 완료 복원점을 종료·업데이트에서 재사용한다 | Accepted (partially superseded by [0323](0323-update-checkpoint-follows-pty-ownership.md)) |
| [0297](0297-pane-stack-slot-layer-model.md) | 워크스페이스 pane 은 기하를 소유하는 슬롯, 콘텐츠는 순서 있는 레이어 목록(스택)이 소유한다 | Superseded by [0328](0328-automation-stack-keeps-visible-layer.md) (Automation 생성 표시), [0342](0342-automation-layer-activation-explicit-focus.md) (Automation 기본 포커스) |
| [0298](0298-pane-rearrangement-automation-parity.md) | Pane 재배치(레이어 이동·꺼내기·스택 합치기·워크스페이스 간 이동)를 사용자 조작 수준까지 Automation/MCP 에 연다 | Superseded by [0350](0350-automation-targets-background-workspaces.md) (대상 범위) |
| [0299](0299-portable-settings-and-local-sqlite-state.md) | 이식 가능한 설정과 로컬 SQLite 복원 상태를 분리한다 | Accepted |
| [0300](0300-detached-pty-daemon-core.md) | 터미널 PTY와 자식 프로세스는 GUI와 분리된 PTY 데몬이 소유한다 (opt-in 코어) | Proposed |
| [0301](0301-pty-daemon-default-adoption.md) | PTY 데몬을 기본으로 켜고, 새 GUI는 살아 있는 세션을 재결합한다 (0300의 opt-in 대체) | Proposed |
| [0302](0302-tui-screen-width-wrap-join.md) | TUI 화면 폭 줄바꿈은 버퍼 셀 폭으로 판정해 복사·여러 줄 URL 링크가 공유한다 | Accepted |
| [0303](0303-pty-daemon-mode-tracking-and-adoption-preamble.md) | PTY 데몬이 출력에서 터미널 모드를 추적하고, replay 없는 재결합에서 preamble로 다시 단언한다 (0300 경계 정정) | Proposed |
| [0304](0304-lx-endpoint-file.md) | 터미널의 `lx`는 고정 경로 endpoint 파일(`LX_ENDPOINT_FILE`)로 현재 GUI를 찾는다 | Proposed |
| [0305](0305-user-only-local-socket-transport.md) | PTY 데몬과 `lx` IPC는 현재 사용자 전용 Unix domain socket(Windows AF_UNIX + DACL)을 쓴다 (0300의 Windows loopback TCP 정정) | Proposed |
| [0306](0306-pty-daemon-session-inventory.md) | 분리된 PTY 데몬 세션을 보고, pane이 잡지 않은 세션만 목록 epoch로 끝낸다 | Proposed |
| [0307](0307-pty-daemon-adoption-screen-redraw.md) | 데몬이 출력으로 화면 모델(vt100)을 유지하고, replay 없는 재결합에서 preamble 뒤에 현재 화면을 다시 그린다 (0303 범위 확장) | Proposed |
| [0308](0308-pty-daemon-generations-across-updates.md) | 업데이트 중에도 데몬 세션을 유지하고 데몬 세대를 공존시킨다 (0301·0201 일부 대체) | Proposed |
| [0309](0309-adopted-terminal-takes-missed-osc-facts.md) | 재결합한 GUI가 놓친 출력의 OSC 사실을 단일 패스로 처리한다 | Proposed |
| [0310](0310-remote-workspace-management-menu.md) | Remote 워크스페이스 관리는 명시적 메뉴와 호스트 이름 변경을 사용한다 | Accepted |
| [0311](0311-remote-save-workspace-template.md) | Remote는 지정한 워크스페이스를 전환 없이 새 템플릿으로 저장한다 | Accepted |
| [0312](0312-pty-daemon-grace-without-gui.md) | PTY 데몬은 업데이트 재시작을 넘길 만큼만 세션을 유지한다 (0301·0306 일부 대체) | Proposed |
| [0313](0313-remote-toolbar-shared-size-tokens.md) | Remote 툴바는 하나의 크기 토큰을 공유하고 드로어 헤더는 자기 폭으로 압축한다 (0180 일부 정정) | Accepted |
| [0314](0314-update-never-interrupts-terminals.md) | 업데이트는 터미널을 인터럽트하지 않고, Ctrl+C 정리는 명시적 종료에만 쓴다 (0264 일부 대체) | Accepted (partially superseded by [0403](0403-daemon-update-incremental-handoff.md)) |
| [0315](0315-remote-resume-shell-state-from-host.md) | Remote 복원 링크의 셸 판정은 탭 시점의 호스트 상태만 쓴다 (0286 일부 정정) | Accepted |
| [0316](0316-remote-resume-hint-persistent-underline.md) | Remote는 보이는 복원 안내에 밑줄을 상시 표시한다 (0286 보완) | Accepted |

| [0317](0317-remote-localhost-web-preview.md) | Remote localhost 웹 프리뷰는 고정 origin의 읽기 세션과 격리된 실행 표면을 사용한다 | Superseded by [0318](0318-revert-remote-localhost-preview.md) |
| [0318](0318-revert-remote-localhost-preview.md) | Remote localhost 프리뷰를 철회하고 기존 Remote 보안 경계를 복원한다 | Accepted |
| [0319](0319-update-handoff-carries-terminal-title.md) | 업데이트 인계는 터미널의 마지막 title을 새 GUI에 넘긴다 (0309 보완) | Accepted |
| [0320](0320-remote-drawer-skip-visibility-columns.md) | Remote 드로어는 페인과 워크스페이스의 스킵·숨김 열을 통일한다 | Superseded by 0322 |
| [0321](0321-agent-session-record-fills-unconfirmed-task.md) | title이 확정하지 않은 Claude·Grok 작업 상태는 에이전트의 세션 기록으로 채운다 (0319·0156 보완) | Accepted |
| [0322](0322-remote-item-management-menus.md) | Remote 워크스페이스와 페인은 관리 메뉴·스킵 두 버튼을 제공한다 | Accepted |

| [0323](0323-update-checkpoint-follows-pty-ownership.md) | 업데이트 복원점의 대화 확정은 종료되는 PTY에만 요구한다 (0222·0270 일부 대체, 0314 확장) | Accepted (partially superseded by [0403](0403-daemon-update-incremental-handoff.md)) |
| [0324](0324-automation-never-navigates-user.md) | Automation 은 사용자를 다른 워크스페이스·pane 으로 옮기지 않는다 (0298 확장) | Superseded by [0342](0342-automation-layer-activation-explicit-focus.md) (Automation 레이어 활성화의 기본 포커스 계약) |

| [0324](0324-agent-hook-inspection-on-discovery.md) | 훅 설치 검사는 대상 발견과 명시적 관리에만 수행한다 (0289 일부 대체, 0283 확장) | Accepted |

| [0325](0325-agent-mcp-registration.md) | 에이전트 MCP 등록은 Settings에서 실행 환경별로 확인·설치한다 (0006·0282 확장, 0324 수명 적용) | Accepted |
| [0326](0326-remote-return-through-dashboard.md) | 원격 연결 복귀는 대시보드의 기존 인스턴스 선택을 재사용한다 | Accepted |

| [0327](0327-remote-pane-action-keys-mirror-pc-control-bar.md) | Remote pane action 키는 PC 컨트롤 바 동작을 아이콘으로 실행한다 (0277 label 대체, 0237 PC 모드 제외) | Accepted (Stack superseded by [0339](0339-remote-stack-creates-enterable-terminal.md)) |
| [0328](0328-automation-stack-keeps-visible-layer.md) | Automation 스택 생성은 기존 표시 레이어를 유지한다 | Accepted |
| [0329](0329-daemon-retains-workspace-display-context.md) | 데몬 재결합은 워크스페이스 표시 문맥을 메모리로 인계한다 | Accepted |
| [0330](0330-agent-integration-missing-notice.md) | 실제 사용한 에이전트 환경의 훅·MCP 미설치를 앱 알림으로 안내한다 (0289·0324·0325 확장, 0282 준수) | Accepted |
| [0331](0331-remote-memo-body-tool-swipe.md) | Remote 메모 본문은 수평 도구 스와이프를 받는다 (0261 입력칸 제외 규칙 일부 대체) | Accepted |
| [0332](0332-remote-tool-bottom-controls-and-github-back.md) | Remote 우측 도구는 하단 컨트롤바를 기본으로 하고 PRs에서 Issues로 돌아간 뒤 닫는다 (0261 close 동작 일부 대체) | Accepted |
| [0333](0333-destructive-confirmation-global-and-pane-control-bar.md) | 파괴적 action 두 번 확인을 전역 설정으로 올리고 pane 컨트롤 바에도 적용한다 (0211 설정 키·적용 범위 대체) | Accepted |
| [0334](0334-console-less-wsl-runs.md) | laymux가 띄우는 파이프 기반 WSL 실행은 콘솔 없이 lifted `wsl.exe`를 직접 띄운다 (0120·0104 실행 수단 일부 대체) | Accepted |
| [0335](0335-shared-wsl-guest-observations.md) | WSL 게스트 관측은 distribution별 공유 run으로 합치고, 신선도는 호출자가 계약한다 (0120 probe 실행 단위·0238 진단 실행 방식 확장) | Accepted |
| [0336](0336-webview2-process-failure-gui-restart.md) | WebView2 프로세스가 실패하면 PTY 데몬 세션을 인계하고 GUI를 다시 시작하며, 재시작 예산으로 반복을 멈춘다 (0080 일부 대체) | Accepted |
| [0337](0337-legacy-wsl-client-warning.md) | inbox(구형) WSL 클라이언트로 WSL을 쓰면 경고만 띄운다 (0334 후속) | Accepted |
| [0338](0338-remote-text-keys-edit-composer-draft.md) | Remote 텍스트 사용자 키는 Composer 초안을 편집한다 (0234 일부 정정) | Accepted |
| [0339](0339-remote-stack-creates-enterable-terminal.md) | Remote Stack은 열린 터미널의 프로필·CWD를 이어받아 바로 진입 가능한 터미널을 만든다 (0327 일부 정정) | Accepted |
| [0340](0340-claude-transcript-turn-result.md) | Claude 턴의 종료 결과는 작업 시작 기준점 이후의 대화 기록으로 판정한다 (0250 보완, 0321 상태 판정 유지) | Accepted |
| [0341](0341-task-result-glyphs-and-powershell-interrupt.md) | 종료 결과와 관측 상태를 서로 다른 아이콘으로 표시하고, PowerShell 중단을 OSC 133 D로 전달한다 (0251 일부 정정, 0262 보완) | Accepted |
| [0342](0342-automation-layer-activation-explicit-focus.md) | Automation 레이어 표시와 포커스는 별도 도구로 요청한다 (0297·0324 표시·포커스 결합 계약 대체) | Accepted |
| [0343](0343-worktree-view-and-guarded-removal.md) | 워크트리 뷰는 Git 상태와 laymux 사용 정보를 함께 보여주고 재검증 후 개별 제거한다 | Accepted |
| [0344](0344-remote-worktrees-and-usage-mcp.md) | 워크트리 관리는 Remote 도구로 제공하고 MCP는 laymux 고유 사용 관측만 제공한다 | Accepted |
| [0345](0345-worktree-dock-review-context.md) | 워크트리 검토 맥락은 조회 대상에 귀속하고 화면 크기에 맞춰 목록과 상세를 배치한다 | Accepted |
| [0346](0346-preserve-daemon-session-on-output-reconnect.md) | 출력 장애 후 pane 복귀·수동 재연결은 데몬의 기존 작업을 보존한다 | Accepted |
| [0347](0347-terminal-output-binary-delivery-and-checkpoint-worker.md) | 보관된 출력 envelope를 바이너리로 읽고 checkpoint는 Worker에서 계산한다 | Accepted |
| [0348](0348-restart-view-reuses-agent-session-restore.md) | Restart View는 기존 checkpoint와 에이전트 세션 복원을 재사용한다 | Accepted |
| [0349](0349-v210-supplemental-ubuntu-deb.md) | v2.1.0에 Ubuntu deb 설치 패키지를 추가한다 | Accepted |
| [0350](0350-automation-targets-background-workspaces.md) | Automation은 화면 전환 없이 대상 workspace와 pane을 직접 조작한다 (0298 대상 범위 대체) | Accepted |
| [0351](0351-android-e2e-binary-rpc-streamed-through-relay.md) | Android E2E RPC 요청은 binary envelope로 보내고 Cloud relay는 body를 버퍼하지 않고 흘려보낸다 (0146·0227 확장) | Accepted (조기 거부 응답은 0352가 정정) |
| [0352](0352-android-e2e-early-rejection-drains-body.md) | Android E2E RPC 조기 거부는 남은 body를 버리며 다 읽은 뒤에 응답을 끝낸다 (0351 정정) | Accepted |
| [0353](0353-remote-attachment-16mib-default.md) | Remote 첨부 상한은 기본값과 최대값 모두 16 MiB이고, Cloud relay 요청 상한은 24 MiB다 (0227·0351 정정) | Accepted |
| [0354](0354-workspace-close-undo-grace-period.md) | PC·모바일 workspace 닫기는 호스트의 5초 복원 유예 뒤 확정한다 | Accepted |
| [0355](0355-agent-hook-results-and-clear-drafts.md) | 검증된 유휴·종료 훅과 동일 턴 결과를 사용하고 실제 clear 전에 초안을 삭제한다 | Accepted (partially superseded by 0356) |
| [0356](0356-grok-hook-task-state-and-safe-clear.md) | Grok을 독립 훅 provider로 검증하고 입력창·입력 revision을 확인한 뒤 clear한다 | Accepted |
| [0357](0357-hook-agent-installation-inspection.md) | 훅 설정에서 에이전트 설치 검사와 훅 설치 상태를 분리한다 | Accepted |
| [0358](0358-agent-task-state-entry-and-periodic-recovery.md) | 작업 상태를 진입·60초 재확인으로 복구하고 Codex live 제목과 유일한 기록을 대조한다 | Accepted |
| [0359](0359-agent-reconcile-requires-exit-evidence.md) | 에이전트 재판정은 관측 실패를 종료로 발행하지 않는다 | Accepted |
| [0360](0360-unknown-activity-and-event-recovery.md) | 미관측 activity는 셸이 아니며 전체 복구 sweep을 하지 않는다 | Accepted |
| [0361](0361-split-stack-inherit-terminal-profile.md) | 분할·스택은 기본적으로 원본 터미널 프로필을 선택한다 | Accepted |
| [0362](0362-hook-driven-activity-fallback.md) | 훅 기반 activity와 대상별 분산 fallback | Accepted |
| [0363](0363-split-stack-main-worktree-cwd.md) | 분할·스택의 워크트리 CWD는 기본적으로 원본의 같은 하위 경로를 선택한다 | Accepted |
| [0364](0364-graceful-terminal-close-before-pty-hangup.md) | 명시적 터미널 종료는 PTY 단절 전에 foreground 작업에 정상 종료를 요청한다 | Accepted |
| [0365](0365-navigation-admission-during-hidden-eviction.md) | 숨김 터미널 회수 중 명시적 탐색 허용 | Accepted |
| [0366](0366-codex-close-proof-lives-through-fenced-save.md) | Codex 종료 확인 결과는 입력 차단을 유지한 저장까지 유효하다 | Accepted (partially superseded by [0416](0416-hook-session-rebinding.md)) |
| [0367](0367-reuse-unchanged-android-apk-assets.md) | Android 미변경 릴리스에는 기존 APK를 같은 파일명으로 재첨부한다 | Accepted |
| [0368](0368-hook-helper-pe-build-metadata-comparison.md) | 훅 helper 비교에서 Windows PE의 빌드 식별 메타데이터를 제외한다 | Accepted |
| [0369](0369-remote-close-key-two-activations.md) | Remote Close pane 키는 같은 버튼을 두 번 활성화해야 실행한다 | Accepted |
| [0370](0370-pane-identifier-navigation-links.md) | Pane 식별자 링크는 PC와 Remote가 같은 규칙으로 해석한다 | Accepted |
| [0371](0371-durable-workspace-display-history.md) | 워크스페이스의 마지막 표시와 제출 입력을 로컬 세션에 보존한다 | Accepted |
| [0372](0372-desktop-exit-confirmation.md) | PC 앱 종료 전에 기본 활성 확인을 받는다 | Accepted |
| [0373](0373-submitted-shell-input-and-clear-history.md) | 완성된 셸 제출 명령과 명시적 clear 경계로 마지막 입력을 표시한다 | Accepted |
| [0374](0374-mcp-server-failure-recovery.md) | MCP 연결 서버 실패를 알리고 앱 종료 없이 서버만 재시도한다 | Accepted |
| [0375](0375-codex-startup-color-owner-reply.md) | Codex 복원 최초 색상 응답은 초기 테마 snapshot으로 PTY 소유자가 전달한다 | Accepted |
| [0376](0376-claude-slash-command-display-observation.md) | Claude 슬래시 명령의 완성된 이름을 제출 경계에서 관측한다 | Accepted |
| [0377](0377-stack-strip-plus-appends.md) | 스택 전환 줄의 +는 가장 오른쪽에 레이어를 추가한다 | Accepted |
| [0378](0378-settings-immediate-action-feedback.md) | 설정 즉시 적용 안내와 프로필 삭제 확인 | Accepted |
| [0379](0379-remote-settings-by-input-task.md) | Remote 설정을 입력 과업에 따라 묶는다 | Accepted |
| [0380](0380-remote-device-language-and-message-boundaries.md) | Remote 언어는 기기가 소유하고 제품 문구만 명시적으로 번역한다 | Accepted |
| [0381](0381-worktree-check-cache-and-observation-status.md) | 워크트리 검사는 대상별로 공유하고 관측 공백을 요약한다 | Accepted |
| [0382](0382-agent-clear-pty-grid-inspection.md) | 에이전트 지우기는 실제 PTY 격자의 미러 화면을 검사한다 | Accepted |
| [0383](0383-claude-shared-conversation-process-attribution.md) | Claude의 공유 대화는 서로 다른 live 프로세스에 귀속할 수 있다 | Accepted |
| [0384](0384-desktop-osc52-clipboard-write.md) | Windows 터미널의 OSC 52 클립보드 쓰기는 사용자가 허용한다 | Superseded by [0386](0386-osc52-clipboard-write-default-on.md) |
| [0385](0385-terminal-path-link-foreground-boundaries.md) | PC와 Remote의 터미널 경로 링크는 셀 전경색 경계를 후보 추출에 사용한다 | Accepted |
| [0386](0386-osc52-clipboard-write-default-on.md) | Windows 터미널의 OSC 52 클립보드 쓰기는 기본으로 허용한다 | Accepted |
| [0387](0387-remote-direct-clear-display-history.md) | Remote 직접 입력의 clear가 마지막 입력 표시를 초기화한다 | Accepted |
| [0388](0388-pane-creation-waits-for-hidden-eviction.md) | 자동화 pane 생성은 숨김 터미널 회수가 끝난 뒤 승인한다 | Superseded by [0389](0389-scope-pane-creation-to-eviction-targets.md) |
| [0389](0389-scope-pane-creation-to-eviction-targets.md) | 회수와 겹치는 터미널의 pane 생성만 기다린다 | Accepted |
| [0390](0390-cancel-codex-task-before-close-verification.md) | 명시적 종료의 Codex 작업 취소는 대화 확인보다 먼저 수행한다 | Superseded by [0416](0416-hook-session-rebinding.md) |
| [0391](0391-pane-workspace-drop-placement.md) | 워크스페이스 목록의 드롭 위치로 pane 이동 목적지를 정한다 | Accepted |
| [0392](0392-hidden-workspace-shelf-close-without-opening.md) | 숨긴 워크스페이스는 보관함과 MCP에서 열지 않고 닫는다 | Accepted |
| [0393](0393-stack-tab-and-slot-drag.md) | 스택의 탭과 컨트롤바는 탭 한 장, 탭 줄의 그립과 빈 곳은 스택 전체를 옮긴다 | Accepted |
| [0394](0394-quick-terminal.md) | 퀵 터미널은 앱 전역에서 하나의 플로팅 Dock으로 연다 | PTY 소유·인계는 [0409](0409-quick-terminal-daemon-handoff.md)로 대체 |
| [0395](0395-quick-terminal-mcp-id.md) | 퀵 터미널은 셸 수명에 묶인 ID로 복사하고 MCP에서 연다 | Accepted |
| [0396](0396-partial-session-checkpoints.md) | 종료 확인이 실패해도 pane별 복원점을 저장한다 | Accepted (partially superseded by [0416](0416-hook-session-rebinding.md)) |
| [0397](0397-render-incident-history.md) | 출력 중단과 WebView2 실패 시점의 진단 요약을 한정된 로컬 기록으로 남긴다 | Accepted |
| [0398](0398-terminal-webgl-pool.md) | 화면에 보이는 터미널에 WebGL을 우선 할당하고 부족할 때만 숨은 애드온을 회수한다 | Accepted |
| [0399](0399-batched-idle-output-probes.md) | 데스크톱 v3 출력의 유휴 확인을 묶고 복구는 터미널별로 처리한다 | Accepted |
| [0400](0400-codex-close-progress-and-status-dialog.md) | 종료 시 Codex 상태 탭을 확인하고 단계별 소요 시간을 남긴다 | Accepted (partially superseded by [0416](0416-hook-session-rebinding.md)) |
| [0401](0401-remote-ctrl-t-custom-key.md) | 모바일 Remote의 기본 사용자 키에 Ctrl+T를 제공한다 | Accepted |
| [0402](0402-foreground-webgl-priority.md) | WebGL이 부족하면 전경 레이어에 우선 배정하고 포커스를 보호한다 (0398 일부 대체) | Accepted |
| [0403](0403-daemon-update-incremental-handoff.md) | 데몬 전용 업데이트는 바뀐 레이아웃과 출력만 인계한다 (0314·0323 일부 대체) | Accepted |
| [0404](0404-update-progress-activity.md) | 업데이트 중 진행 화면은 실제 쓰기 대상과 현재 작업을 공유한다 | Accepted |
| [0405](0405-native-codex-log-floor.md) | 네이티브 Codex 턴 표시에서 검증한 첫 로그 행을 다시 사용한다 | Accepted |
| [0406](0406-idle-codex-turn-poll.md) | 안정된 유휴 Codex 턴의 재조회 간격을 늘린다 | Accepted |
| [0407](0407-hidden-webgl-timeout.md) | 오래 숨긴 터미널의 WebGL 애드온을 회수한다 | Accepted |
| [0408](0408-wsl-pty-ownership.md) | WSL 세션과 셸 상태를 현재 PTY에 귀속한다 | Accepted |
| [0409](0409-quick-terminal-daemon-handoff.md) | 퀵 터미널도 업데이트할 때 실행 중인 데몬 셸을 이어받는다 | Accepted |
| [0410](0410-sibling-repo-github-references.md) | `repo#123`은 같은 owner의 형제 리포로, `owner/repo#123`은 명시한 owner로 해석한다 | Accepted |
| [0411](0411-bounded-checkpoint-waits.md) | 세션 체크포인트와 업데이트 준비의 모든 대기는 유한하고, 멈춘 단계를 기록한다 (0222·0403 확장, 0329 일부 정정, 0202 예외) | Accepted |
| [0412](0412-app-diagnostic-log-and-export.md) | 앱은 경고·오류와 시작·업데이트·종료 단계를 로컬 파일에 남기고, 사용자가 요청할 때만 묶어 내보낸다 | Accepted |
| [0413](0413-terminal-input-echo-latency-record.md) | 사람 입력 뒤 첫 출력이 그려지기까지의 지연을 구간별로 재고, 앱의 몫이 기준을 넘으면 진단 기록에 남긴다 | Accepted |
| [0414](0414-unexecuted-pane-actions-and-eviction-record.md) | 실행되지 못한 pane 동작과 그 원인이 되는 터미널 회수를 진단 기록에 남긴다 | Accepted |
| [0415](0415-ipc-fallback-binary-output-and-failure-record.md) | 터미널 출력은 Tauri IPC의 폴백 표현(숫자 배열)도 받고, 폴백을 부른 실패를 명령 단위로 기록한다 (0347·0412 확장) | Accepted |
| [0416](0416-hook-session-rebinding.md) | 실행 중 대화 ID를 저장하고 종료 시 터미널 입력을 사용하지 않는다 | Accepted |
| [0417](0417-bounded-long-running-diagnostic-logs.md) | 오래 도는 프로세스와 오래 이어지는 경고에도 진단 로그의 크기와 기간을 지킨다 | Accepted |
| [0418](0418-refusing-daemon-keeps-its-sessions.md) | 연결을 거절하는 데몬의 세션은 살아 있는 작업으로 다룬다 (0308·0312 일부 정정) | Accepted |

> **번호 계보:** PR #668이 ADR-0093을 `main`의 `d8e43df`로 병합했으며, 이 브랜치는 그 최신 `main`에 rebase해 ADR-0093/0094/0095의 번호 연속성과 충돌 부재를 다시 확인했다. ADR-0094는 미게시 로컬 `fix/659` 브랜치의 Proposed ADR-0094가 기록한 관측된 ACK 결정을 흡수·대체하며, ADR-0095는 미게시 로컬 `fix/661-output-ingress-bound` HEAD `7c47ac4`의 Proposed ADR-0093이 기록한 bounded envelope 결정을 흡수·대체한다. 두 donor 문서는 게시·병합·cherry-pick하지 않고 이 브랜치의 0094/0095만 각 결정의 단일 정본으로 사용한다.

## 새 ADR 추가

1. `0000-template.md` 를 다음 번호로 복사 (`NNNN-kebab-case-제목.md`, 4자리 zero-pad).
2. Context / Decision / Alternatives Considered / Consequences 작성. 리뷰 중에는 Status=Proposed, 방향 승인 후 머지할 때는 Status=Accepted.
3. 이 표에 한 줄 추가.
4. PR 직전 최신 `main` 기준으로 번호 충돌 여부를 다시 확인.
5. 기존 결정을 번복하면 → 새 ADR 작성 + 옛 ADR 의 Status 만 `Superseded by [NNNN]` 로 변경 (본문은 고치지 않는다).

> 초기 ADR(0001–0008)은 구 `ARCHITECTURE.md` 와 `CLAUDE.md` 의 설계 규칙에 흩어져 있던 결정들을 이전한 것이다. 각 ADR 의 `Source` 가 원 출처를 가리킨다.
