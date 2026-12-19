import threading
import unittest
from unittest.mock import patch

import terminal_output_661 as benchmark


class TerminalOutput661BenchmarkTests(unittest.TestCase):
    @patch.object(benchmark.time, "sleep")
    @patch.object(benchmark, "terminal_output")
    def test_no_screenshot_stops_control_probe_as_soon_as_last_final_arrives(
        self, output, sleep
    ):
        done = threading.Event()
        output.side_effect = ["FINAL-a", "still writing", "FINAL-b"]
        sleep.side_effect = lambda _: self.assertFalse(done.is_set())

        completed = benchmark.wait_for_finals(
            {"a": "FINAL-a", "b": "FINAL-b"}, benchmark.time.monotonic() + 5, done
        )

        self.assertEqual(set(completed), {"a", "b"})
        self.assertTrue(done.is_set())
        sleep.assert_called_once_with(0.1)

    @patch.object(benchmark.time, "sleep")
    @patch.object(benchmark, "terminal_output", return_value="FINAL-a")
    def test_standard_capture_keeps_the_finite_control_probe_schedule(self, output, sleep):
        completed = benchmark.wait_for_finals(
            {"a": "FINAL-a"}, benchmark.time.monotonic() + 5, None
        )
        self.assertIn("a", completed)
        sleep.assert_called_once_with(0.1)

    @patch.object(benchmark, "run", return_value={"acceptance": {"passed": True}})
    def test_screenshot_is_default_and_can_be_disabled_for_16_panes(self, run):
        argv = ["bench", "--expected-worktree", ".", "--output", "result", "--hot-panes", "16"]
        for flags in ([], ["--no-screenshot", "--renderer-memory"]):
            with patch.object(benchmark.sys, "argv", argv + flags), patch("builtins.print"):
                self.assertEqual(benchmark.main(), 0)
            args = run.call_args.args[0]
            self.assertEqual(args.hot_panes, 16)
            self.assertEqual(args.no_screenshot, bool(flags))
            self.assertEqual(args.renderer_memory, bool(flags))

    def test_missing_capture_is_never_reported_as_success(self):
        self.assertEqual(benchmark.screenshot_acceptance([], enabled=False), {})
        self.assertEqual(
            benchmark.screenshot_acceptance([], enabled=True), {"screenshotSucceeded": False}
        )

    def test_parser_timings_weight_by_calls_and_exclude_setup_and_control(self):
        def counters(calls, elapsed):
            return {
                lane + key: value
                for lane in ("visibleWait", "checkpointWait", "workerRoundTrip")
                for key, value in (("Count", calls), ("TotalMs", elapsed), ("MaxMs", 9))
            }

        before = {"a": counters(1, 5), "b": counters(1, 6)}
        after = {"a": counters(3, 12), "b": counters(2, 11), "control": counters(50, 999)}
        result = benchmark.parser_timings(before, after, ["a", "b"])
        self.assertEqual(
            result["visibleWait"],
            {"count": 3, "totalMs": 12, "meanMs": 4, "sessionMaxMs": 9},
        )
        self.assertEqual(result["checkpointWait"]["count"], 3)
        self.assertEqual(result["workerRoundTrip"]["meanMs"], 4)
        del before["a"]["workerRoundTripCount"]
        self.assertIsNone(benchmark.parser_timings(before, after, ["a", "b"])["workerRoundTrip"])
        self.assertIsNone(benchmark.parser_timings(after, before, ["a", "b"])["visibleWait"])

    def test_renderer_private_bytes_are_scoped_to_dev_webview_renderers(self):
        def child(name, kind, private):
            process = unittest.mock.Mock()
            process.name.return_value = name
            process.cmdline.return_value = [name, "--type=" + kind]
            process.memory_info.return_value.private = private
            return process

        root = unittest.mock.Mock()
        root.children.return_value = [
            child("msedgewebview2.exe", "renderer", 100),
            child("msedgewebview2.exe", "renderer", 20),
            child("msedgewebview2.exe", "gpu-process", 50),
            child("other.exe", "renderer", 300),
        ]
        self.assertEqual(benchmark.renderer_private_bytes(root), 120)
        root.children.assert_called_once_with(recursive=True)
        root.children.return_value = []
        with self.assertRaises(benchmark.BenchmarkError):
            benchmark.renderer_private_bytes(root)

    @patch.object(benchmark.subprocess, "check_output")
    def test_git_source_changes_ignores_only_known_dev_runtime_files(self, check_output):
        check_output.return_value = (
            "?? src-tauri/automation.json\n"
            "?? src-tauri/settings.json\n"
            " M ui/src/main.tsx\n"
            "?? unexpected.txt\n"
        )

        self.assertEqual(
            benchmark.git_source_changes(benchmark.Path("repo")),
            [" M ui/src/main.tsx", "?? unexpected.txt"],
        )

    def test_percentile_uses_nearest_rank(self):
        values = [5.0, 1.0, 4.0, 2.0, 3.0]
        self.assertEqual(benchmark.percentile(values, 0.50), 3.0)
        self.assertEqual(benchmark.percentile(values, 0.95), 5.0)

    def test_service_gap_counts_only_time_while_backend_is_ahead(self):
        samples = [
            {
                "ok": True,
                "atMs": 100.0,
                "result": {
                    "terminalOutput": [
                        {"terminalId": "t1", "parsedAck": 10, "writeSeq": 20}
                    ]
                },
            },
            {
                "ok": True,
                "atMs": 350.0,
                "result": {
                    "terminalOutput": [
                        {"terminalId": "t1", "parsedAck": 10, "writeSeq": 30}
                    ]
                },
            },
            {
                "ok": True,
                "atMs": 500.0,
                "result": {
                    "terminalOutput": [
                        {"terminalId": "t1", "parsedAck": 30, "writeSeq": 30}
                    ]
                },
            },
        ]
        self.assertEqual(benchmark.longest_backlog_service_gaps(samples, ["t1"]), {"t1": 250.0})

    def test_service_gap_does_not_include_time_between_separate_backlogs(self):
        samples = [
            {
                "ok": True,
                "atMs": 100.0,
                "result": {
                    "terminalOutput": [{"terminalId": "t1", "parsedAck": 10, "writeSeq": 20}]
                },
            },
            {
                "ok": True,
                "atMs": 200.0,
                "result": {
                    "terminalOutput": [{"terminalId": "t1", "parsedAck": 20, "writeSeq": 20}]
                },
            },
            {
                "ok": True,
                "atMs": 1_000.0,
                "result": {
                    "terminalOutput": [{"terminalId": "t1", "parsedAck": 20, "writeSeq": 30}]
                },
            },
            {
                "ok": True,
                "atMs": 1_150.0,
                "result": {
                    "terminalOutput": [{"terminalId": "t1", "parsedAck": 20, "writeSeq": 30}]
                },
            },
        ]

        self.assertEqual(benchmark.longest_backlog_service_gaps(samples, ["t1"]), {"t1": 150.0})

    def test_settled_frontiers_requires_backend_and_frontend_intersection(self):
        snapshot = {
            "terminalOutput": [
                {
                    "terminalId": "t1",
                    "desktopOutputState": "healthy",
                    "reason": None,
                    "parsedAck": 30,
                    "writeSeq": 30,
                    "ringEndSeq": 30,
                    "deliveryObservedSeq": 30,
                }
            ],
            "frontend": {
                "terminalOutputV3": {
                    "t1": {
                        "state": "active",
                        "reason": None,
                        "admittedSeq": 30,
                        "parsedSeq": 30,
                    }
                }
            },
        }

        self.assertIs(benchmark.settled_frontiers(snapshot, ["t1"]), snapshot)
        snapshot["frontend"]["terminalOutputV3"]["t1"]["parsedSeq"] = 29
        self.assertIsNone(benchmark.settled_frontiers(snapshot, ["t1"]))

    def test_minimum_parser_backlog_requires_every_hot_pane(self):
        snapshot = {
            "terminalOutput": [
                {"terminalId": "t1", "parsedAck": 10, "writeSeq": 10 + 65_536},
                {"terminalId": "t2", "parsedAck": 20, "writeSeq": 20 + 65_535},
            ]
        }

        self.assertFalse(benchmark.has_minimum_parser_backlog(snapshot, ["t1", "t2"]))
        snapshot["terminalOutput"][1]["writeSeq"] += 1
        self.assertTrue(benchmark.has_minimum_parser_backlog(snapshot, ["t1", "t2"]))

    def test_pipeline_counter_delta_rejects_attach_or_replay_during_run(self):
        initial = {"t1": {"attaches": 1, "attachReplayBytes": 512}}
        unchanged = {"t1": {"attaches": 1, "attachReplayBytes": 512}}
        replayed = {"t1": {"attaches": 2, "attachReplayBytes": 1_024}}

        self.assertTrue(
            benchmark.pipeline_counters_unchanged(
                initial, unchanged, ["t1"], ["attaches", "attachReplayBytes"]
            )
        )
        self.assertFalse(
            benchmark.pipeline_counters_unchanged(
                initial, replayed, ["t1"], ["attaches", "attachReplayBytes"]
            )
        )
        self.assertFalse(
            benchmark.pipeline_counters_unchanged(
                initial, {}, ["t1"], ["attaches", "attachReplayBytes"]
            )
        )

    def test_ready_terminal_ids_rejects_stale_profile_generation(self):
        instances = [
            {
                "id": "old",
                "workspaceId": "ws",
                "paneIndex": 0,
                "profile": "WSL",
                "sessionReady": True,
            }
        ]

        self.assertIsNone(benchmark.ready_terminal_ids(instances, "ws", 1))
        instances[0]["profile"] = "PowerShell"
        self.assertEqual(benchmark.ready_terminal_ids(instances, "ws", 1), ["old"])

    @patch.object(benchmark, "api")
    def test_buffer_logical_text_rejoins_wrapped_xterm_rows(self, mocked_api):
        mocked_api.return_value = {
            "lines": [
                {"text": "FINAL-run-terminal-", "isWrapped": False},
                {"text": "pane-0001-150000", "isWrapped": True},
                {"text": "next", "isWrapped": False},
            ]
        }

        text = benchmark.buffer_logical_text("terminal-pane-0001")

        self.assertEqual(text, "FINAL-run-terminal-pane-0001-150000\nnext")
        mocked_api.assert_called_once_with(
            "GET", "/terminals/terminal-pane-0001/buffer?limit=300"
        )

    def test_latency_summary_preserves_failures(self):
        summary = benchmark.latency_summary(
            [
                {"ok": True, "latencyMs": 2.0},
                {"ok": False, "latencyMs": 7_000.0},
                {"ok": True, "latencyMs": 4.0},
            ]
        )
        self.assertEqual(summary["successes"], 2)
        self.assertEqual(summary["timeoutsOrErrors"], 1)
        self.assertEqual(summary["maxMs"], 4.0)

    def test_control_acceptance_requires_the_write_request_to_succeed(self):
        self.assertTrue(
            benchmark.control_samples_succeeded(
                [
                    {
                        "write": {"ok": True, "latencyMs": 0.0},
                        "backendEchoMs": 1.0,
                        "xtermEchoMs": 2.0,
                    }
                ]
            )
        )
        self.assertFalse(
            benchmark.control_samples_succeeded(
                [{"write": {"ok": False}, "backendEchoMs": 1.0, "xtermEchoMs": 2.0}]
            )
        )

    def test_control_acceptance_rejects_a_five_second_echo(self):
        self.assertFalse(
            benchmark.control_samples_succeeded(
                [
                    {
                        "write": {"ok": True, "latencyMs": 1.0},
                        "backendEchoMs": 2.0,
                        "xtermEchoMs": benchmark.MAX_INTERACTIVE_LATENCY_MS,
                    }
                ]
            )
        )

    def test_request_acceptance_rejects_a_slow_success(self):
        self.assertFalse(
            benchmark.request_samples_succeeded(
                [
                    {
                        "ok": True,
                        "latencyMs": benchmark.MAX_INTERACTIVE_LATENCY_MS,
                    }
                ]
            )
        )
        self.assertTrue(
            benchmark.request_samples_succeeded([{"ok": True, "latencyMs": 0.0}])
        )

    def test_screenshot_acceptance_requires_a_real_image_payload(self):
        self.assertFalse(
            benchmark.screenshot_samples_succeeded(
                [
                    {
                        "ok": True,
                        "latencyMs": 1.0,
                        "duringFlood": True,
                        "finalBarrierHeldThroughoutCapture": True,
                        "requiredBacklogBytes": benchmark.CATCHUP_MIN_BACKLOG_BYTES,
                        "hotTerminalIds": ["t1"],
                        "backendBacklogBytesBeforeRequest": {
                            "t1": benchmark.CATCHUP_MIN_BACKLOG_BYTES
                        },
                        "captureParserBacklogBytes": {
                            "t1": benchmark.CATCHUP_MIN_BACKLOG_BYTES
                        },
                        "finalMarkersPresentBeforeRequest": {"t1": False},
                        "result": {
                            "success": True,
                            "captureStartedAtMs": 1,
                            "path": "shot.png",
                            "syntheticNoScreenshot": True,
                        },
                    }
                ]
            )
        )
        self.assertFalse(
            benchmark.screenshot_samples_succeeded(
                [
                    {
                        "ok": True,
                        "latencyMs": 1.0,
                        "duringFlood": True,
                        "finalBarrierHeldThroughoutCapture": True,
                        "requiredBacklogBytes": benchmark.CATCHUP_MIN_BACKLOG_BYTES,
                        "hotTerminalIds": ["t1"],
                        "backendBacklogBytesBeforeRequest": {
                            "t1": benchmark.CATCHUP_MIN_BACKLOG_BYTES
                        },
                        "captureParserBacklogBytes": {
                            "t1": benchmark.CATCHUP_MIN_BACKLOG_BYTES
                        },
                        "finalMarkersPresentBeforeRequest": {"t1": False},
                        "result": {
                            "success": True,
                            "captureStartedAtMs": 1,
                            "path": "shot.png",
                            "size": 0,
                        },
                        "dataUrlBytes": 32,
                    }
                ]
            )
        )
        self.assertTrue(
            benchmark.screenshot_samples_succeeded(
                [
                    {
                        "ok": True,
                        "latencyMs": 1.0,
                        "duringFlood": True,
                        "finalBarrierHeldThroughoutCapture": True,
                        "requiredBacklogBytes": benchmark.CATCHUP_MIN_BACKLOG_BYTES,
                        "hotTerminalIds": ["t1"],
                        "backendBacklogBytesBeforeRequest": {
                            "t1": benchmark.CATCHUP_MIN_BACKLOG_BYTES
                        },
                        "captureParserBacklogBytes": {
                            "t1": benchmark.CATCHUP_MIN_BACKLOG_BYTES
                        },
                        "finalMarkersPresentBeforeRequest": {"t1": False},
                        "result": {
                            "success": True,
                            "captureStartedAtMs": 1,
                            "path": "shot.png",
                            "size": 8,
                        },
                        "dataUrlBytes": 32,
                    }
                ]
            )
        )

    def test_screenshot_acceptance_recomputes_active_flood_from_recorded_facts(self):
        sample = {
            "ok": True,
            "latencyMs": 1.0,
            "duringFlood": True,
            "finalBarrierHeldThroughoutCapture": True,
            "requiredBacklogBytes": benchmark.CATCHUP_MIN_BACKLOG_BYTES,
            "hotTerminalIds": ["t1"],
            "backendBacklogBytesBeforeRequest": {
                "t1": benchmark.CATCHUP_MIN_BACKLOG_BYTES
            },
            "captureParserBacklogBytes": {"t1": benchmark.CATCHUP_MIN_BACKLOG_BYTES},
            "finalMarkersPresentBeforeRequest": {"t1": True},
            "result": {
                "success": True,
                "captureStartedAtMs": 1,
                "path": "shot.png",
                "size": 8,
            },
            "dataUrlBytes": 32,
        }
        self.assertFalse(benchmark.screenshot_samples_succeeded([sample]))

        sample["finalMarkersPresentBeforeRequest"] = {"t1": False}
        sample["captureParserBacklogBytes"] = {
            "t1": benchmark.CATCHUP_MIN_BACKLOG_BYTES - 1
        }
        self.assertFalse(benchmark.screenshot_samples_succeeded([sample]))

    def test_screenshot_acceptance_has_a_three_second_deadline(self):
        sample = {
            "ok": True,
            "latencyMs": benchmark.MAX_SCREENSHOT_LATENCY_MS,
            "duringFlood": True,
            "finalBarrierHeldThroughoutCapture": True,
            "requiredBacklogBytes": benchmark.CATCHUP_MIN_BACKLOG_BYTES,
            "hotTerminalIds": ["t1"],
            "backendBacklogBytesBeforeRequest": {
                "t1": benchmark.CATCHUP_MIN_BACKLOG_BYTES
            },
            "captureParserBacklogBytes": {"t1": benchmark.CATCHUP_MIN_BACKLOG_BYTES},
            "finalMarkersPresentBeforeRequest": {"t1": False},
            "result": {
                "success": True,
                "captureStartedAtMs": 1,
                "path": "shot.png",
                "size": 8,
            },
            "dataUrlBytes": 32,
        }
        self.assertFalse(benchmark.screenshot_samples_succeeded([sample]))

    def test_guarded_worker_records_unexpected_exception(self):
        failures = []

        def fail():
            raise ValueError("broken sample")

        benchmark.run_guarded_worker("diagnostics", fail, failures)

        self.assertEqual(
            failures,
            [{"worker": "diagnostics", "type": "ValueError", "error": "broken sample"}],
        )

    def test_wait_for_worker_completion_reports_only_workers_still_alive(self):
        released = threading.Event()
        completed = threading.Thread(name="completed", target=lambda: None)
        blocked = threading.Thread(name="blocked", target=released.wait, daemon=True)
        completed.start()
        blocked.start()
        try:
            self.assertEqual(
                benchmark.wait_for_worker_completion([completed, blocked], timeout=0.01),
                ["blocked"],
            )
        finally:
            released.set()
            blocked.join(timeout=1.0)

    def test_wait_for_preceding_probe_requires_completion_before_running(self):
        preceding = threading.Event()
        stop = threading.Event()
        started = threading.Event()
        result = []

        worker = threading.Thread(
            target=lambda: (
                result.append(benchmark.wait_for_preceding_probe(preceding, stop, 0.01)),
                started.set(),
            )
        )
        worker.start()
        self.assertFalse(started.wait(0.03))
        preceding.set()
        worker.join(timeout=1.0)

        self.assertEqual(result, [True])

    def test_wait_for_preceding_probe_stops_without_running(self):
        preceding = threading.Event()
        stop = threading.Event()
        stop.set()

        self.assertFalse(benchmark.wait_for_preceding_probe(preceding, stop, 0.01))

    @patch.object(benchmark, "api")
    def test_cleanup_restores_original_workspace_and_deletes_only_created_ids(self, mocked_api):
        mocked_api.side_effect = [
            {
                "activeWorkspaceId": "target-control",
                "workspaces": [
                    {"id": "original", "name": "normal"},
                    {"id": "target-hot", "name": "bench-661-run-hot"},
                    {"id": "target-control", "name": "bench-661-run-control"},
                    {"id": "same-name", "name": "bench-661-run-hot"},
                ],
            },
            {},
            {},
            {},
            {},
        ]

        benchmark.cleanup_created_workspaces(
            benchmark.BenchmarkResources(
                original_active_workspace_id="original",
                original_focused_terminal_id="original-terminal",
                created_workspace_ids=["target-hot", "target-control"],
            )
        )

        self.assertEqual(
            mocked_api.call_args_list,
            [
                unittest.mock.call("GET", "/workspaces"),
                unittest.mock.call("POST", "/workspaces/active", {"id": "original"}),
                unittest.mock.call("DELETE", "/workspaces/target-control"),
                unittest.mock.call("DELETE", "/workspaces/target-hot"),
                unittest.mock.call("POST", "/terminals/original-terminal/focus"),
            ],
        )


if __name__ == "__main__":
    unittest.main()
