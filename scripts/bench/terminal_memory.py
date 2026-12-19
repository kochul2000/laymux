"""Windows dev WebView2의 화면·Worker 스크롤백 메모리 비교 (#1361)."""
import argparse
import json
from pathlib import Path
from queue import Empty, Queue
import statistics
import subprocess
import threading
import time
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[2]
INTERVAL_MS = 50
# 각 단계의 동작이 끝난 뒤 기다릴 시간(ms).
STAGES = dict(baseline=2000, idle=2000, fill=0, settled=5000,
              hidden=30000, shown=2000, disposed=5000, collected=2000)


def dev_pid(health):
    instance = health.get("instance") or {}
    if (health.get("status") != "ok" or health.get("port") != 19281
            or instance.get("buildKind") != "dev"
            or Path(instance.get("worktreeRoot") or "/").resolve() != ROOT
            or not instance.get("pid")):
        raise ValueError("현재 워크트리의 dev 19281 인스턴스가 아닙니다")
    return instance["pid"]


def check_binary(host, instance, commit):
    if (instance.get("gitCommit") != commit or
            Path(instance.get("executablePath") or "/").resolve() != Path(host.exe()).resolve()):
        raise ValueError("실행 파일 또는 빌드 커밋 불일치")


def renderer_bytes(host):
    values = {
        p.pid: p.memory_info().private
        for p in host.children(recursive=True)
        if p.name().lower() == "msedgewebview2.exe" and "--type=renderer" in p.cmdline()
    }
    if not values:
        raise ValueError("dev WebView2 렌더러를 찾지 못했습니다")
    return values


def check_buffers(buffers, count, history):
    expected = dict(ui=history, worker=history, cols=120, rows=30, seq=(history + 30) * 98 - 2)
    if buffers != [expected] * count:
        raise ValueError(f"두 파서의 행 수, 크기 또는 처리 바이트 불일치 {buffers}")


def summarize(samples):
    result = {}
    for stage in STAGES:
        readings = samples[stage]
        if not readings:
            raise ValueError(f"표본 없음 {stage}")
        # 고정 시간 대기 마지막 1초의 중앙값. fill은 대기하지 않으므로 별도 최대값.
        result[stage] = statistics.median(
            sum(pids.values()) for ms, pids in readings if ms >= readings[-1][0] - 1000
        )
    result["peak"] = max(sum(pids.values()) for stage in ("fill", "settled")
                         for _, pids in samples[stage])
    result["residual"] = result["disposed"] - result["baseline"]
    result["afterGcResidual"] = result["collected"] - result["baseline"]
    return result


def messages(server, queue):
    for line in server.stdout:
        if line.startswith("BENCH "):
            queue.put(json.loads(line[6:]))
        else:
            print(line.rstrip())
    queue.put({"error": "Vite 종료"})


def expect(queue, stage, timeout):
    record = queue.get(timeout=timeout)
    if record.get("stage") != stage:
        raise ValueError(f"예상한 단계 {stage}, 응답 {record}")
    return record


def measure(server, queue, host, count, history):
    samples, checked = {}, {}
    for stage, delay in STAGES.items():
        print(f"{count}개 × {history}줄 {stage}", flush=True)
        command = dict(stage=stage, count=count, history=history, delay=delay)
        samples[stage] = []
        start = time.monotonic()
        print(json.dumps(command), file=server.stdin, flush=True)
        while True:
            values = renderer_bytes(host)
            elapsed = round((time.monotonic() - start) * 1000)
            samples[stage].append([elapsed, values])
            if elapsed > delay + 60000:
                raise TimeoutError(stage)
            try:
                until_next_ms = len(samples[stage]) * INTERVAL_MS - elapsed
                record = expect(queue, stage, max(0, until_next_ms / 1000))
                break
            except Empty:
                pass
        # 빠른 0줄 조건도 파싱 직후 표본을 남긴다.
        values = renderer_bytes(host)
        samples[stage].append([round((time.monotonic() - start) * 1000), values])
        if stage in ("fill", "hidden", "shown"):
            check_buffers(record["buffers"], count, history)
            checked[stage] = record["buffers"]
    return dict(count=count, history=history, buffers=checked,
                privateBytes=summarize(samples), samples=samples)


def run(server, output):
    import psutil
    queue = Queue()
    threading.Thread(target=messages, args=(server, queue), daemon=True).start()
    expect(queue, "listening", 30)
    print("격리한 dev 앱을 실행하세요 (localhost:1420, Automation 19281).", flush=True)
    browser = expect(queue, "ready", 180)
    if not browser["gc"]:
        raise ValueError("dev WebView2에 --js-flags=--expose-gc 옵션이 필요합니다")
    with urlopen("http://127.0.0.1:19281/api/v1/health", timeout=5) as response:
        health = json.load(response)
    host = psutil.Process(dev_pid(health))
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    check_binary(host, health["instance"], commit)
    results = dict(browser=browser, hostPid=host.pid, commit=commit,
                   delaysMs=STAGES, intervalMs=INTERVAL_MS, cases=[])
    for count in (1, 8, 16):
        for history in (0, 1000, 10000):
            case = measure(server, queue, host, count, history)
            print(case["privateBytes"], flush=True)
            results["cases"].append(case)
            output.write_text(json.dumps(results), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    with subprocess.Popen(
        ["node", str(Path(__file__).with_name("terminal-memory.mjs"))],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8",
    ) as vite:
        try:
            run(vite, args.output)
        finally:
            vite.stdin.close()
