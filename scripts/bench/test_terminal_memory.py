import io
import json
from pathlib import Path
from queue import Queue
import unittest
from unittest.mock import Mock, patch

import terminal_memory as bench


class TerminalMemoryTests(unittest.TestCase):
    def test_only_dev_instance_in_this_worktree(self):
        instance = dict(buildKind="dev", worktreeRoot=str(bench.ROOT), pid=34)
        health = dict(status="ok", port=19281, instance=instance)
        self.assertEqual(bench.dev_pid(health), 34)
        for changed in (
            dict(port=1),
            dict(instance={**instance, "buildKind": "release"}),
            dict(instance={**instance, "worktreeRoot": str(Path("other"))}),
        ):
            with self.assertRaises(ValueError):
                bench.dev_pid({**health, **changed})

    def test_rejects_stale_binary_or_another_process(self):
        instance = dict(gitCommit="base", executablePath=str(bench.ROOT / "debug" / "laymux.exe"))
        host = Mock()
        host.exe.return_value = instance["executablePath"]
        bench.check_binary(host, instance, "base")
        with self.assertRaises(ValueError):
            bench.check_binary(host, instance, "next")
        host.exe.return_value = str(bench.ROOT / "other" / "laymux.exe")
        with self.assertRaises(ValueError):
            bench.check_binary(host, instance, "base")

    def test_counts_only_renderers_under_dev_owned_browser(self):
        def process(pid, name, kind):
            p = Mock(pid=pid)
            p.name.return_value = name
            p.cmdline.return_value = ["exe", "--type=" + kind]
            p.memory_info.return_value.private = pid * 100
            return p

        host = Mock()
        exe = "msedgewebview2.exe"
        host.children.return_value = [
            process(3, exe, "renderer"), process(7, exe, "renderer"),
            process(2, exe, "gpu-process"), process(6, "other", "renderer"),
        ]
        self.assertEqual(bench.renderer_bytes(host), {3: 300, 7: 700})
        host.children.assert_called_once_with(recursive=True)
        host.children.return_value = []
        with self.assertRaises(ValueError):
            bench.renderer_bytes(host)

    def test_peak_and_signed_residual_use_distinct_windows(self):
        def window(*samples):
            return [[i * 50, {46: value}] for i, value in enumerate(samples)]

        samples = {name: window(1, 100, 200) for name in bench.STAGES}
        samples["fill"] = window(350, 470, 400)
        samples["disposed"] = [[0, {46: 999}]] + [
            [ms + 1100, pids] for ms, pids in window(300, 75, 95)
        ]
        summary = bench.summarize(samples)
        self.assertEqual(summary["peak"], 470)
        self.assertEqual(summary["disposed"], 95)
        self.assertEqual(summary["residual"], -5)
        samples["hidden"] = []
        with self.assertRaises(ValueError):
            bench.summarize(samples)

    def test_rejects_wrong_rows_or_missing_worker_and_incomplete_output(self):
        result = dict(ui=1000, worker=1000, cols=120, rows=30, seq=1030 * 98 - 2)
        bench.check_buffers([result], 1, 1000)
        for change in (dict(ui=999), dict(worker=999), dict(rows=29), dict(cols=80), dict(seq=0)):
            with self.assertRaises(ValueError):
                bench.check_buffers([{**result, **change}], 1, 1000)
        with self.assertRaises(ValueError):
            bench.check_buffers([result], 8, 1000)

    @patch.object(bench, "renderer_bytes", return_value={46: 100})
    def test_capture_sequence_requires_both_parsers_after_show(self, _):
        server = Mock(stdin=io.StringIO())
        queue = Queue()
        result = dict(ui=0, worker=0, cols=120, rows=30, seq=30 * 98 - 2)
        for stage in bench.STAGES:
            queue.put(dict(stage=stage, buffers=[result]))
        with patch("sys.stdout", io.StringIO()):
            case = bench.measure(server, queue, None, 1, 0)
        commands = [json.loads(line) for line in server.stdin.getvalue().splitlines()]
        self.assertEqual([x["stage"] for x in commands], [
            "baseline", "idle", "fill", "settled", "hidden", "shown", "disposed", "collected"
        ])
        self.assertEqual(commands[4]["delay"], 30000)
        self.assertEqual(list(case["buffers"]), ["fill", "hidden", "shown"])
        self.assertTrue(all(len(data) >= 2 for data in case["samples"].values()))
        queue.put(dict(stage="ready"))
        with self.assertRaises(ValueError):
            bench.expect(queue, "shown", 0)


if __name__ == "__main__":
    unittest.main()
