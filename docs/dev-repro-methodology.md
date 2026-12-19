# dev 재현 방법론 — 화면으로 보이는 결함을 고치는 절차

키보드·IME·커서·렌더링처럼 **눈으로는 보이는데 코드로는 안 보이는** 결함을 다룰 때의 절차다. issue #527·#529·#532·#533·#534·#543·#551·#553·#554·#555·#558·#560 을 이 방식으로 처리했고, 그 과정에서 확인된 것만 적는다.

진입점 한 줄은 [`AGENTS.md`](../AGENTS.md) 의 "자율 검증 루프" 에 있다.

## 왜 이 절차인가 — 코드 독해는 이 계층에서 잘 틀린다

#551/#552 에서 확인된 결함 6개의 출처:

| 출처                            | 개수 |
| ------------------------------- | ---- |
| `cursor-trace` 계측 로그        | 2    |
| 사용자가 실기에서 타이핑        | 2    |
| 리뷰어가 실제 xterm 번들을 실행 | 1    |
| 코드 독해                       | 1    |

같은 기간 **코드만 읽고 내린 진단 3개가 틀렸다.** 전부 "화면에 커서가 보이니 X 일 것" 류의 추론이었다. 스크린샷은 결과만 보여주고 원인 계층의 상태(어느 커서가 권위인지, 어느 프레임에서 앵커를 잡았는지)는 보여주지 않는다.

**규칙: 결함이 사는 계층에서 측정한다.** 추론으로 진단을 확정하지 말고, 그 계층의 값을 찍어서 확인한다.

## 1. dev 인스턴스에 재현 환경을 만든다

- **포트로 구분한다.** release=19280(사용자 소유, 건드리지 않음), dev=19281. 창 제목은 둘 다 `Laymux` 라 제목으로 고르면 **release 에 입력이 들어간다** — 실제로 한 번 그랬다. 프로세스는 포트로 찾는다:
  ```powershell
  Get-NetTCPConnection -LocalPort 19281 -State Listen | Select-Object -Expand OwningProcess
  ```
  포그라운드 확인도 프로세스 **이름이 아니라 pid** 로 한다. 다만 19281도 다른 워크트리 dev가 이어서 소유할 수 있으므로 포트만으로 대상 확인을 끝내지 않는다.
- **health에서 워크트리 신원을 확인한다.** 측정 전에 `GET http://127.0.0.1:19281/api/v1/health`의 `instance.pid`·`executablePath`·`worktreeRoot`·`gitCommit`을 지금 띄운 워크트리의 기대값과 대조한다. `status: ok`와 `port: 19281`만 맞는 것은 충분하지 않다([ADR-0083](adr/0083-automation-health-instance-identity.md)).
- **dev 기동은 워크트리에서 `cargo tauri dev`, 종료는 `bash scripts/kill-dev.sh`.** 브랜치 코드를 실기에서 보려면 그 워크트리에서 띄운다. 종료 출력의 PID와 실행 경로가 health에서 확인한 대상과 같은지 본다. 새 워크트리는 `ui/` 에서 `npm ci` 가 필요하다(xterm 패치가 postinstall 로 붙는다).
- Windows 강제 종료는 검증된 GUI PID 하나에만 적용하고 `taskkill /T`를 쓰지 않는다. 데몬 없이 새로 시작해야 하는 검증(디스크 복원, resume)은 `kill-dev.sh --with-daemon`으로 dev 데몬까지 끝낸다. 분리된 PTY 데몬도 생성 당시 GUI를 부모 PID로 기록하므로 트리 종료는 데몬과 셸까지 끝내 재결합 검증을 무효화한다. 생존은 종료 전 출력·캐시가 아니라 종료 완료 뒤에도 증가하는 fixture tick과 실제 child PID·daemon session id로 확인한다.
- **재현 환경은 끝까지 세팅해 놓는다.** "vim 을 띄우고 insert 모드까지 들어간 pane" 처럼, 사용자가 할 일이 **키 몇 번**만 남도록 만든다. MCP `write_to_terminal` 로 앱 실행·모드 진입까지 미리 해둘 수 있다.

## 2. 사람이 해야만 하는 입력을 구분한다

자동화로 만들 수 **없는** 입력이 있다. IME 조합(`compositionstart`/`update`/`end`)은 OS IME 가 만드는 것이라 PTY 쓰기로 재현되지 않는다. 포커스 아웃, 실제 클립보드, 물리 키의 modifier 조합도 마찬가지다.

이 중 일부는 **Windows 에서 도달 가능하다.** `scripts/devinput/` 이 SendInput 으로 OS 입력 큐에 진짜 키를
넣는다(합성 DOM 이벤트가 아니다). 현재 1단계 — 물리 키·modifier 조합까지. 클립보드·포커스 아웃·IME 는
아직 사람 몫이다. 쓰려면 사용자가 PC 를 명시적으로 넘겨야 한다(lease):
`uv run scripts/devinput/cli.py lease 15m --focus-dev` → `doctor` → 시나리오. 사람이 키를 누르거나 마우스를
움직이면 즉시 중단된다. 절차·안전 장치는 [`scripts/devinput/README.md`](../scripts/devinput/README.md).

**하드웨어 조건**(저사양 GPU·소프트 렌더링), **시각 판단**("겹친 거냐 치환된 거냐"), **macOS/Linux IME** 는
자동화 밖이다. 그리고 lease 가 없을 때는 아래 경로가 정본이다.

사용자에게는 **정확한 시퀀스**를 준다 — 몇 번째 키에서 무엇을 봐야 하는지까지. 좋은 요청의 형태:

> pane 3 (`lx:pane:Default:3`) 포커스 → Ctrl+Alt+M → `ㄱ` 을 세 번 → 세 번째에서 `ㄱㄱㄱ` 인지 `ㄱㄱ` 인지

관찰 결과는 그대로 받아 적고 해석을 덧붙이지 않는다. "ㄱㄱ 에서 멈춘다", "커서가 줄커서로 보인다" 같은 진술이 진단을 여러 번 뒤집었다.

## 3. 모호하면 계측을 켠다

```
VITE_LAYMUX_CURSOR_TRACE=1   # UI 이벤트를 rAF 단위로 묶어 Rust tracing 으로 전달
LAYMUX_PTY_TRACE=1           # PTY 측 기록
```

- 로그 파일은 **UTF-16LE** 다. 그냥 읽으면 깨진다 — 디코드해서 읽어라.
- 애매했던 케이스는 **전부** 이 트레이스로 종결됐다(`shadow-sync-skip {reason:"inactive", bufferAbsY:257, shadowAbsY:256}` 한 줄이 앵커 권위 문제를 확정한 식).
- 가설이 둘 이상이면 토론하지 말고 켜라. 켜는 비용이 틀린 진단 하나보다 싸다.

## 4. 순수 함수로 판정을 뽑는다

판정(어느 커서가 권위인가, 이 키는 누구 것인가)을 컴포넌트 밖 순수 함수로 꺼내면 실기 없이 표로 고정할 수 있다. `advanceCells`, `resolveVisualCaretOwner`, `isComposerKeyProxyActive` 가 그렇게 나왔다.

**판정 소유자는 하나여야 한다.** 같은 질문에 두 곳이 답하면 반드시 갈라진다 — #552 의 앵커(shadow vs 버퍼), #560 의 "초안이 비었나"(prop vs ref)가 각각 그 실패였다.

## 4.5. 셀 격자로 판정한다 — 화면 주장은 실제 xterm 에 흘려서 본다

순수 함수로 못 빼는 판정이 있다. **"이 바이트를 흘리면 화면이 이렇게 된다"** 는 파서와 버퍼가 있어야 답이 나온다. `TerminalView.test.tsx` 는 xterm 을 mock 하므로 여기서는 아무것도 단정할 수 없다 — mock 의 `write` 는 문자열을 기록할 뿐 파서에 닿지 않고, `reset` 은 버퍼를 비우지도 `onScroll` 을 쏘지도 않는다.

그래서 `open()` 하지 않은 **실제 `@xterm/xterm`** 에 바이트를 흘려 `buffer.active` 를 읽는 계층을 따로 둔다([ADR-0074](adr/0074-xterm-cell-grid-screen-test-tier.md)).

```bash
cd ui && npm run test:screen     # *.screen.test.ts 만 — 기본 vitest run 에서는 제외된다
```

- 하니스: `ui/src/test/screen/` — 표면(`xterm-screen.ts`), 백엔드 ring 대역(`output-ring.ts`), 차분 프레임 스크립트(`differential-frames.ts`), output 경로 드라이버(`output-surface-driver.ts`).
- 셀 단위로 비교한다(문자·폭·색·속성·커서). 행 문자열만 보면 SGR 손실과 전각 continuation 붕괴를 놓친다.
- 폭은 프로덕션과 같은 provider 를 쓴다(`activateTerminalUnicodeProvider`, ADR-0058). 첫 write 앞에서 등록하지 않으면 출하되는 것과 다른 격자를 재게 된다.
- **결함의 존재 증명이 1급 시민이다.** 비교 함수는 던지지 않고 차이를 돌려주므로 "이 경로로는 복원되지 않는다" 를 그대로 단정할 수 있고, 그러려면 **폐기한 경로를 실행 가능한 상태로 유지**해야 한다(대조군).
- 컴포넌트를 렌더하지 않는다. `TerminalView` 가 그 순서로 배선했는지는 계속 `TerminalView.test.tsx` 가 소유한다. 어느 쪽에 쓸지는 "xterm 실동작이 주장의 일부인가" 로 가른다.

실기(§1–§3)를 대체하지 않는다. 이 계층은 **반복 가능한 회귀**를 담당하고, 폰트·렌더러·OS IME 는 여전히 dev 실기의 몫이다.

## 4.6. 부하는 결정적 플러드 벤치로 잰다

출력 폭주·공정성·catch-up 지연처럼 **여러 pane 이 동시에 쏟아질 때만 보이는** 결함은 손으로 `yes` 를 돌려서는 재현이 흔들린다. dev 인스턴스(19281)에 결정적 다중 pane 플러드를 걸고 지표를 뽑는 하네스가 `scripts/bench/` 에 있다.

```bash
python scripts/bench/terminal_output_661.py \
  --expected-worktree <repo-path> --output bench-result.json \
  --hot-panes 4 --scenario background --lines 150000 --flush-every 256 --cleanup
```

- `terminal_output_661.py` — Automation API 로 workspace/pane 을 세우고 플러드를 구동한 뒤 catch-up·인터랙티브 입력 지연·스크린샷 지연을 JSON 으로 뽑는다. `--hot-panes` 는 2/4/7/8/16, `--scenario` 는 `active|background`.
- `terminal-output-flood.ps1` — 실제 부하 생성기. `ARMED-` 를 찍고 barrier 파일을 기다렸다가 결정적 라인(`L%06d-runId-termId-…`)을 쏟는다. **barrier 로 pane 시작을 정렬**하기 때문에 동시성이 재현된다.
- `test_terminal_output_661.py` — 하네스 자체의 유닛 테스트. 하네스를 고치면 여기부터 돌린다.
- 포트는 dev(19281) 고정이며 discovery 파일의 실사용 경로를 건드리지 않는다(§1 · [`AGENTS.md`](../AGENTS.md) 포트 규칙). 계약은 [ADR-0097](adr/0097-transport-lossless-presentation-lossy-ownership.md).

### 파서 대기 비교 (#1359)

Windows dev에서 §4.7처럼 StrictMode를 끄고 실행한다. 앱과 하네스 모두 소스 변경이 없는 커밋을 사용한다. 결과는 작업 트리 밖이나 무시된 경로에 쓴다.

```bash
python scripts/bench/terminal_output_661.py \
  --expected-worktree . --output .tmp/active16.json --run-id a00000001 \
  --hot-panes 16 --scenario active --lines 60000 --flush-every 256 \
  --no-screenshot --renderer-memory --cleanup
```

- 같은 길이의 고유한 `--run-id`로 8칸과 16칸, 전경과 배경을 비교한다. 실행 ID는 출력 바이트 수에 영향을 준다. `--no-screenshot`은 캡처와 그 종료 대기를 생략한다. 첫 제어 입력은 시작 250ms 뒤에 보내고 이후에는 각 입력의 반영 확인이 끝나고 250ms 뒤에 다음 입력을 보낸다. 마지막 FINAL을 관측하면 새 입력을 보내지 않는다. 이 경우 `acceptance`에 캡처 판정이 없다. 기본 캡처 포함 벤치도 별도로 돌린다.
- 캡처 포함 2칸 배경 벤치는 출력이 빨리 처리되어 캡처 시작 시 칸별 적체량이 64 KiB에 못 미칠 수 있다. 기본 실행의 실패 기록을 유지하고, 같은 15만 줄과 같은 길이의 실행 ID로 `--flush-every 4096`만 바꿔 별도 측정한다. 두 조건 모두 캡처 직전 백엔드와 캡처 시작 시 화면 파서의 칸별 적체량이 각각 64 KiB 이상이어야 한다.
- JSON `summary`의 `longestBacklogServiceGapMs`는 약 100ms 간격으로 관측한 칸별 적체 중 ACK 정체 시간이다. `controlXtermEcho`의 p50·p95와 `aggregateLinesPerSecond`도 함께 비교한다. `--renderer-memory`는 Python `psutil`이 필요하며 `rendererPrivateBytes`에 해당 dev 앱의 WebView2 렌더러 전용 메모리 합계를 시작 직전과 파싱 완료 후에 기록한다.
- `parserTimings`는 출력 칸의 화면·체크포인트 파싱 차례 대기와 Worker 왕복을 구분한다. 횟수와 누적 시간은 시작 전 값을 뺀 뒤 합산하고 평균은 호출 횟수로 가중한다. `sessionMaxMs`는 준비 단계도 포함한다. 계측값이 없는 항목은 `null`이다.

### 4.6.1. 화면과 Worker의 스크롤백 메모리

[#1361](https://github.com/kochul2000/laymux/issues/1361)은 **격리한 두 렌더러의 비용**과 **실제 TerminalView의 초기 출력 사본 수명**을 따로 잰다. 전자는 이력의 크기를 고정하기 위해 셸·PTY·React·앱의 전역 파싱 스케줄러를 거치지 않는다. 후자는 최초 attach 이후에도 살아 있는 ACK 콜백이 파싱을 마친 바이트를 계속 붙잡는지 검사한다.

#### 격리 벤치 실행

Windows에서 UI 의존성(`ui`에서 `npm ci`)과 Python의 `psutil`을 준비한다. 새 워크트리에 번들 WSL 바이너리가 없다면 WSL에서 `bash scripts/build-wsl-probe.sh`를 실행한다. 1420·19281이 비어 있는지 확인하고 저장소 루트의 PowerShell 두 개를 쓴다. 첫 번째에서 다음을 실행하면 측정용 Vite가 1420을 열고 3분 동안 dev 앱을 기다린다. 이 서버에서만 UI 진입점을 `terminal-memory-browser.js`로 바꾼다.

```powershell
node scripts/build-agent-hook.mjs
cargo build --locked -p laymux --no-default-features
python -m unittest discover -s scripts/bench
python scripts/bench/terminal_memory.py --output memory.json
```

두 번째 PowerShell에서 별도 프로필로 실행한다. `CARGO_TARGET_DIR`를 따로 지정했다면 실행 경로도 맞춘다. 프로필과 GC 옵션은 이 창에만 적용하고, 벤치 실행 중에는 페이지를 새로고침하지 않는다.

```powershell
$profileDir = Join-Path (Get-Location) ".tmp/mem-$PID"
$env:APPDATA = "$profileDir/r"
$env:LOCALAPPDATA = "$profileDir/l"
$env:WEBVIEW2_USER_DATA_FOLDER = "$profileDir/w"
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--js-flags=--expose-gc"
New-Item -ItemType Directory -Force -Path $env:APPDATA,$env:LOCALAPPDATA,$env:WEBVIEW2_USER_DATA_FOLDER | Out-Null
Start-Process -FilePath (Resolve-Path ./target/debug/laymux.exe) -WorkingDirectory ./src-tauri -WindowStyle Hidden -PassThru
```

완료 후 두 번째 창에서 Git Bash의 `bash scripts/kill-dev.sh`로 dev를 종료한다. 이 벤치는 PTY를 만들지 않는다. 결과 JSON의 `cases`가 9개인지 확인한다. 워크트리·dev 빌드·커밋·PID의 실행 파일이 일치해야 한다.

- 동일 WebView2에서 터미널 수 1 → 8 → 16개, 각 수마다 0 → 1천 → 1만 줄 순서다. 매번 빈 상태의 기준선을 새로 잰다. 화면용 xterm과 실제 `TerminalRenderCheckpointWorker`를 120열 × 30행으로 붙이고 첫 화면만 표시한다. 화면은 제품 Unicode provider와 DOM 렌더러를 쓰며 Worker는 제품 headless xterm을 쓴다.
- 5자리 행 번호를 포함한 96자 ASCII를 `이력 + 30`행 쓴다. 행 사이만 CRLF로 잇고 512행씩 화면 write 콜백과 Worker 응답을 모두 기다린다. 채움·숨김·재표시마다 양쪽의 실제 `baseY`·행 수·격자·마지막 행과 화면 첫 행, Worker 누적 바이트를 검사한다. 한 칸이라도 어긋나면 중단한다.
- `samples`는 dev PID 자손인 WebView2 렌더러들의 PID별 전용 메모리 바이트와 단계 시작 후 경과 ms다. 50ms 간격을 목표로 하며 각 단계 끝에도 한 번 읽는다. `privateBytes`의 최대는 채우기 시작부터 5초 안정화까지의 합계 최댓값이다. 짧은 순간 피크는 놓칠 수 있다. 나머지 대표값은 각 단계 마지막 1초의 합계 중앙값이다.
- 기준선은 화면 스레드 강제 GC 후 2초, 유휴는 생성 후 2초, 안정은 채운 뒤 5초, 숨김은 모두 숨기고 30초, 재표시는 첫 화면을 다시 보이고 2초 뒤다. 양쪽을 dispose하고 DOM을 제거한 뒤 5초, 다시 강제 GC 후 2초를 잰다. 잔류량 두 값은 각각 같은 조건의 기준선을 뺀다. 엔진·할당자·캐시의 재사용, 자동 GC, 이전 조건의 영향이 남으므로 잔류량만으로 누수를 판정할 수 없다.

#### #1361 측정 결과

Windows 11 Pro 10.0.26300, Ryzen 9 9950X3D, RAM 64GB, WebView2 159, dev `fdc5f2a3`에서 조건별 1회 측정한 MiB다. 초기 attach를 비운 실험이므로 아래 표는 스크롤백 부하를 나타낸다. ACK 수정 효과는 아래의 별도 실험에서 확인한다.

| 터미널 | 이력 | 기준 | 유휴 | 최대 | 안정 | 숨김 | 재표시 | 폐기 | 잔류 | GC 후 잔류 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 0 | 30.0 | 43.9 | 48.2 | 48.2 | 47.1 | 47.4 | 40.6 | 10.6 | 8.8 |
| 1 | 1,000 | 38.8 | 46.7 | 60.8 | 59.7 | 58.2 | 58.4 | 50.5 | 11.7 | 4.5 |
| 1 | 10,000 | 41.7 | 47.9 | 113.4 | 113.4 | 85.9 | 84.0 | 78.4 | 36.7 | 5.7 |
| 8 | 0 | 47.4 | 115.6 | 130.2 | 129.2 | 123.5 | 120.5 | 71.3 | 23.9 | 21.5 |
| 8 | 1,000 | 65.1 | 121.5 | 204.9 | 197.4 | 193.2 | 187.8 | 131.3 | 66.3 | 23.8 |
| 8 | 10,000 | 85.3 | 139.4 | 613.3 | 604.3 | 430.0 | 429.0 | 257.2 | 171.9 | 19.5 |
| 16 | 0 | 75.9 | 202.3 | 224.0 | 219.3 | 211.7 | 211.9 | 109.7 | 33.8 | 27.4 |
| 16 | 1,000 | 100.8 | 209.2 | 353.1 | 347.0 | 342.1 | 332.5 | 216.3 | 115.5 | 36.4 |
| 16 | 10,000 | 131.1 | 240.5 | 1117.8 | 1101.8 | 819.7 | 812.5 | 477.6 | 346.5 | -17.3 |

16개 × 1만 줄은 채운 뒤 5초에 1,101.8MiB, 숨긴 뒤 30초에 819.7MiB였고 양쪽 모두 1만 줄을 유지했다. 폐기 후 잔류량은 346.5MiB였지만 강제 GC까지 기다리면 생성 전보다 17.3MiB 낮았다. 해당 조건의 할당 외에도 앞선 조건에서 남은 메모리가 회수될 수 있다.

프로세스 합계에는 화면과 Worker의 힙, DOM, V8 및 임시 할당이 함께 잡힌다. 브라우저·GPU·Rust 프로세스는 제외한다. xterm 6.0.0의 `BufferLine.ts`는 일반 셀당 `Uint32` 3개를 할당하므로 **120열 한 행의 셀 배열은 1,440B**다. 이력만 1천/1만 행이면 화면과 Worker 각각 1.37/13.73MiB, 16개 × 1만 행에서 두 버퍼 합계 439.45MiB로 추정한다. 30행 뷰포트·행 객체·문자열은 별도다. 두 파서의 격자가 달라질 수 있어 이 버퍼들은 그대로 유지한다([ADR-0069](adr/0069-remote-render-checkpoint-attach.md)).

Worker는 화면과 공유하는 입력에서 승인된 조각만 복사해 transfer한다([ADR-0347](adr/0347-terminal-output-binary-delivery-and-checkpoint-worker.md)). 이 벤치에서 한 번에 보내는 조각은 최대 512 × 98 = 50,176B다. 16칸이 동시에 처리 중이라면 원본과 전송 사본은 각각 최대 0.77MiB다. 소비를 끝냈으나 GC가 회수하지 않은 사본이나 문자열, xterm 내부 할당 비용은 이 계산에 포함하지 않는다.

#### 최초 attach 사본 수명

`ui`에서 `npm test -- TerminalView.test.tsx -t "후속 ACK" --execArgv=--expose-gc`를 실행한다. 실제 `TerminalView`를 마운트하고 IPC와 xterm을 대역으로 교체한다. v3와 호환용 v2 각각에서 262,113B snapshot을 재생해 첫 ACK를 확인한 뒤 대역의 호출 이력을 비우고 GC한다. 수정 전에는 ACK 송신자와 재생 콜백이 공유하는 스코프가 `attachment.snapshot`을 계속 참조했다. v2에서는 폴링 타이머 취소 콜백도 같은 스코프를 참조했다. 수정 후에는 두 콜백을 재생 함수 밖에서 만들어 같은 버퍼의 `WeakRef`가 비고, 4B 추가 출력에도 같은 generation·token으로 순번 262,117까지 ACK한다. 실제 절감 대상은 처음 받은 snapshot의 크기다. 빈 snapshot에서는 절감량이 0이다. 현재 데스크톱 snapshot 상한은 `TERMINAL_ATTACH_SNAPSHOT_MAX_BYTES`(512 + 1,024 + 2 × 4 = 1,544KiB)다.

Node 24.14.0의 별도 V8 힙 진단에서도 숫자 배열 262,113개를 정규화한 뒤 v3 활성화와 ACK를 확인하고 대역 이력을 지운 다음 80ms 후 덤프를 수집했다. 동일한 입력으로 3회씩 비교했다. 수정 전에는 3회 모두 `TerminalOutputFlowAcknowledger.send → Context → attachment.snapshot` 경로로 262,113B의 ArrayBuffer가 남았고, 수정 후에는 3회 모두 이 버퍼가 회수됐다. 이 수치는 해당 사본의 크기다. 로컬 세션 복원 문자열은 별도 경로인 `cacheRestorePromise`에도 남아 있어 이번 변경에서 제외했다.

## 4.7. PTY 수명은 StrictMode 없이 잰다

dev 빌드는 React StrictMode로 mount한다. 그래서 모든 TerminalView가 처음에 PTY를 한 번 닫았다 다시 연다(generation 1→2). release에는 이 동작이 없다. PTY 수명을 확인하는 검증은 이 차이 때문에 dev에서 거짓 결과를 낸다. 예를 들면 PTY 데몬 세션 재결합(ADR-0301), pane 이동 뒤 셸 유지가 있다. 이런 검증은 release와 같은 mount로 띄워서 한다.

```bash
VITE_LAYMUX_STRICT_MODE=0 cargo tauri dev
```

데몬 재결합은 다음 순서로 확인한다.

1. 터미널에서 `$PID`를 기록하고 긴 명령을 시작한다.
2. `bash scripts/kill-dev.sh`로 검증된 dev GUI PID만 강제 종료한다. Windows에서도 `/T`를 사용하지 않아 데몬과 셸을 유지한다.
3. 위 명령으로 다시 띄운다. 데몬은 GUI가 없으면 유예 시간(`terminal.ptyDaemonGraceMinutes`, 기본 10분, ADR-0312) 뒤 세션을 모두 끝내므로 그 안에 띄운다.
4. 같은 `$PID`가 응답하는지, dev 로그에 `adopted a running PTY daemon session`이 찍혔는지, 데몬 로그(`%LOCALAPPDATA%\laymux-dev\pty-daemon\g<protocol>-<build>\daemon.log`, ADR-0308)에 새 spawn이 없는지 확인한다.

업데이트 인계(ADR-0308)는 설치기 없이 dev 전용 `POST /api/v1/dev/update-handoff`로 확인한다.

- `{"mode":"installer"}`는 Windows 경로다. updater의 `on_before_exit`가 부르는 `release_installer_file_locks`를 실행한 뒤 `process::exit(0)`으로 끝난다.
- `{"mode":"restart"}`는 Linux 경로다. 인계를 표시하고 `app.restart()`를 부른다. dev에서는 재시작한 프로세스가 `cargo tauri dev`의 vite를 잃으므로, 그 GUI만 끝내고 위 명령으로 다시 띄운다.
- 그다음 위 4번처럼 같은 `$PID`로 재결합되는지 확인한다.
- `{"mode":"prepare"}`는 실제 업데이트 준비 함수의 fence/drain·native 요청·frontend 저장/출력 캐시·ACK를 실행한다(ADR-0323). 200 응답은 commit revision과 마지막 캐시 진행을 포함한다. 성공·실패 뒤 fence와 이전 업데이트 상태를 복구하고 앱은 계속 실행된다.
- `installer`·`restart`는 설치 뒤의 경로만 실행한다. 저장 단계 검증은 `prepare`로 먼저 수행하고, 이어서 `installer` 인계와 새 GUI 재결합을 확인한다. 다운로드·서명 검증·실제 설치기 실행은 이 조합으로 검증되지 않는다.

## 4.8. WebView2 실패 복구는 dev의 WebView2 자식만 죽여 잰다

WebView2 실패 복구([ADR-0336](adr/0336-webview2-process-failure-gui-restart.md), [data-flow.md §13.9](architecture/data-flow.md#139-webview2-프로세스-실패-복구-windows))는 GUI를 다음 프로세스로 바꾼다. `cargo tauri dev`로 띄우면 이전 GUI가 끝날 때 CLI가 vite를 함께 끝내서, 다음 GUI가 화면을 불러오지 못한다. 그래서 vite와 GUI를 따로 띄운다.

1. `cd ui && VITE_LAYMUX_STRICT_MODE=0 npx vite --port 1420 --strictPort`를 백그라운드로 띄운다. 1420이 차 있으면 빈 포트로 띄우고, `src-tauri`에서 `TAURI_CONFIG='{"build":{"devUrl":"http://localhost:<포트>"}}' cargo build`로 빌드한다. StrictMode를 끄는 이유는 §4.7과 같다.
2. `src-tauri`에서 `cargo build`한 `target\debug\laymux.exe`를 `WEBVIEW2_USER_DATA_FOLDER=<임시 폴더>`로 띄운다. 데이터 폴더를 나누지 않으면 release와 WebView2 browser를 공유하려다 실패한다(`0x8007139F`). stdout을 파일로 돌리면 다음 GUI들도 같은 파일에 로그를 남긴다.
3. 대상은 포트 19281을 LISTEN하고 `ExecutablePath`가 이 워크트리 빌드인 PID다. WebView2 browser는 그 PID의 직계 자식인 `msedgewebview2.exe`(명령줄에 `--type=` 없음)이고, renderer는 browser의 자식 중 `--type=renderer`다. **release와 이미지 이름이 같으므로 반드시 이 부모 관계로만 고른다.**
4. renderer를 죽이면 `RenderProcessExited`, browser를 죽이면 `BrowserProcessExited`가 기록되고, 1초 남짓 뒤 19281에 새 PID(`--relaunch-after <이전 PID>`)가 뜬다. `GET /api/v1/pty-sessions`의 `attachEpoch`가 오르고 `childPid`가 그대로인지, 터미널에 미리 export한 변수와 `$$`가 그대로인지로 재결합을 확인한다.
5. 10분 안에 세 번째로 실패시키면 MessageBoxW가 뜬다. 창 제목이 아니라 GUI PID 소유의 `#32770` 창을 찾아 읽고, `WM_COMMAND`(`IDYES`=6, `IDNO`=7)로 답한다.
6. 무응답은 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333`으로 띄운 뒤 CDP로 만든다. `Runtime.evaluate`로 bounded busy loop를 걸고, 원하는 시점에 `Input.dispatchMouseEvent` 하나를 보낸 뒤 CDP 연결을 끊는다. DevTools가 붙어 있는 동안에는 무응답 보고가 늦거나 오지 않았다. 보고는 입력 약 15초 뒤에 한 번 오고, `frontend_silent_ms`가 30초 이상이면 복구한다.
7. 기록 파일 `%APPDATA%\laymux-dev\cache\webview-recovery.json`이 예산을 막으므로 시나리오 사이에 지우고, 끝나면 지운다. 종료는 `bash scripts/kill-dev.sh`(필요하면 `--with-daemon`)로 한다.

#### 복구 전 진단 확인 ([ADR-0397](adr/0397-render-incident-history.md))

검증용 GUI에만 임시 `APPDATA`, `LOCALAPPDATA`, `WEBVIEW2_USER_DATA_FOLDER`를 설정한다. Windows에서는 `LOCALAPPDATA`가 길면 데몬 소켓이 `SUN_LEN`을 넘어 로컬 PTY로 대체될 수 있다. 짧은 디렉터리를 사용하고 `GET /api/v1/pty-sessions`에서 테스트할 pane의 `childPid`와 `attachEpoch`를 먼저 확인한다.

1. dev(19281)의 `GET /api/v1/diagnostics/frontend`에서 활성 터미널의 `terminalId`, `generation`, `parsedAck`를 확인한다. 정상 유휴 중에는 `%APPDATA%\laymux-dev\cache\render-incidents.json`에 사건이 추가되지 않는다. 테스트용 pane을 하나 더 만들고 건강한 상태에서 `DELETE /api/v1/panes/{index}`로 닫아도 파일이 바뀌지 않아야 한다.
2. `POST /api/v1/dev/terminal-output/{id}/fail-stop` 후 자동 재연결을 확인한다. 이미 자동 시도를 소진한 경우 같은 경로 끝을 `/reconnect`로 바꿔 수동 재연결한다. 새 세대가 healthy가 되고 동일한 `childPid`의 `attachEpoch`가 증가해도 파일의 `event.type=output` 행에는 **이전** `generation`, `reason=surface_unavailable`, `unparsedBytes`, `lastParsedAtMs`가 남는다.
3. §4.8의 무응답 또는 종료를 재현하면 `event.type=webView2` 행의 `kind`가 각각 `RenderProcessUnresponsive`, `RenderProcessExited` 또는 `BrowserProcessExited`다. 공통 `atMs`와 `ui.lastReportAgeMs`를 함께 읽는다. `ui` 수치는 마지막 보고 시점 기준이며 미관측은 `null`이다. 이 파일은 재시작 예산에 영향을 주지 않는다.

## 5. 사보타주 검증 — 테스트가 결함을 못박고 있지 않은지

수정을 되돌려 **의도한 테스트가 실제로 실패하는지** 확인한다. 통과하면 그 테스트는 아무것도 지키지 않는다.

이번 기간에 **기존 테스트 5개가 결함을 "정상" 으로 못박고 있었다** — `"prioritizes alt buffer before all other visual owners"` 처럼, 고쳐야 할 동작이 단정문으로 적혀 있었다. 그러니 실패하는 테스트를 먼저 만들고, 기존 테스트가 반대를 주장하면 **그 테스트가 틀렸는지부터** 따진다.

## 6. 실기 확인 없이는 닫지 않는다

단위 테스트 통과는 재현 종료가 아니다. #555 의 첫 구현은 스위트를 전부 통과하고 실기에서 실패했다 — 내가 측정한 이벤트 순서(`end → flush → blur`)와 실제 순서(`end → blur → flush`)가 달랐기 때문이다. 브랜치 코드를 dev 에 띄우고, 처음 재현했던 그 시퀀스를 다시 시킨다.

## 7. 남기는 것

- **리빙독**(`docs/architecture/*.md`)에 판정·근거·**비목표**·미검증을 적는다. "고쳤다" 보다 "왜 이 분기는 안 고쳤나" 가 다음 사람에게 비싸다.
- **미검증은 미검증이라고 쓴다.** 실기로 본 조합(예: vim + Windows IME)만 검증됐다고 적고, 나머지는 추론이라고 밝힌다.
- PR → 리뷰 → 반영 → 머지 게이트. 리뷰는 우선순위를 매겨 요청한다(무엇을 의심해 달라, 무엇은 범위 밖이다).

## 반복해서 밟은 함정

- **로컬 main 이 stale.** 머지를 GitHub 에서 하면 로컬은 그대로다. 소스를 근거로 인용하기 전에 `git merge-base --is-ancestor` 로 확인하거나 `git pull --ff-only`.
- **`vitest` 를 리포 루트에서 실행** → 루트(node 환경) 설정이 잡힌다. `cd ui` 후 실행한다.
- **재사용한 워크트리의 `node_modules`** 에 xterm 패치가 없을 수 있다 → `node scripts/patch-xterm-reflow.mjs`.
- **bash `node -e "..."` 안의 백틱**은 명령 치환이 된다. 스크립트 파일로 쓰거나 작은따옴표를 쓴다.
- **테스트 목의 `viewportY` 와 `baseY` 불일치** → `isTerminalScrolledUp` 이 켜져 엉뚱한 분기를 탄다.
- **MCP `escape` 의 제어문자 처리**가 일관되지 않다. 제출은 `\r`.
- **`automation.json` 은 dev 인스턴스만 쓴다(#574 이후).** 예전에는 `cargo test` 의
  `write_and_remove_discovery_file` 이 실제 설정 경로에 port=19280 을 쓰고 지워서, 살아 있는 dev 인스턴스에서도
  파일이 사라졌다. 지금은 테스트가 `tempfile` 디렉터리를 쓰고, `kill-dev.sh` 1순위는 파일의 `port` 가 19281 일 때만
  그 pid 를 신뢰한다. dev pid 는 포트 19281 LISTENING 소유자에서 찾되, 측정 대상 워크트리는 health `instance`로
  별도 확인한다(`kill-dev.sh` 2순위 경로, [ADR-0083](adr/0083-automation-health-instance-identity.md)).

## 관련

- 자율 검증 루프·포트 규칙: [`AGENTS.md`](../AGENTS.md)
- Claude Code 자동 구동 절차: [`claude-code-automation.md`](./claude-code-automation.md)
- 커서/IME 정본: [`terminal/`](./terminal/), 판정 기록: [`architecture/data-flow.md`](./architecture/data-flow.md) §8.15–§8.19
