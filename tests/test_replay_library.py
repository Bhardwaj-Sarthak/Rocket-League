from collections import Counter
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from replay_adapter import decode_replay
from server import MAX_UPLOAD_BYTES, ReplayServer, analyze


ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "fixtures" / "77AAB18A4F05A3499133B4933AE5D8CA.replay"
BASELINE = ROOT / "baseline" / "Movement_v1_1.html"
BUNDLED = sorted(path for path in (ROOT / "data" / "samples").iterdir()
                 if path.is_file() and path.suffix.lower() == ".replay")
TEST_REPLAY = FIXTURE if FIXTURE.is_file() else next(iter(BUNDLED), None)
SECOND_REPLAY = os.environ.get("MOVEMENT_SECOND_REPLAY")
THIRD_REPLAY = os.environ.get("MOVEMENT_THIRD_REPLAY")


class ReplayLibraryTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name).resolve()
        self.folder = root / "personal"
        self.samples = root / "samples"
        self.folder.mkdir()
        self.samples.mkdir()
        self.server = ReplayServer(0, self.folder, sample_folder=self.samples)
        self.addCleanup(self.server.server_close)
        worker = threading.Thread(target=self.server.serve_forever, daemon=True)
        worker.start()
        self.addCleanup(worker.join)
        self.addCleanup(self.server.shutdown)
        self.origin = f"http://{self.server.authority}"

    def get(self, path, query=None):
        if query:
            path += "?" + urlencode(query)
        with urlopen(self.origin + path, timeout=30) as response:
            return json.load(response)

    @unittest.skipUnless(FIXTURE.is_file() and BASELINE.is_file(), "Private baseline and fixture are local only.")
    def test_folder_scan_and_real_replay_against_baseline(self):
        self.assertEqual(self.get("/api/list")["files"], [])
        local = self.folder / "Private 3v3 %26.replay"
        shutil.copyfile(FIXTURE, local)
        (self.folder / "bad.REPLAY").write_bytes(b"invalid replay")
        (self.folder / "notes.txt").write_bytes(b"ignored")
        (self.folder / "subfolder.replay").mkdir()

        before = analyze.cache_info()
        listing = self.get("/api/list")
        self.assertEqual(analyze.cache_info(), before)
        files = {file["name"]: file for file in listing["files"]}
        self.assertEqual(set(files), {local.name, "bad.REPLAY"})
        self.assertEqual(files[local.name]["title"], "PRIME ARSENAL")
        self.assertIsNone(files["bad.REPLAY"]["title"])
        self.assertGreater(files["bad.REPLAY"]["modified"], 0)

        query = {"file": local.name, "revision": listing["revision"]}
        replay = self.get("/api/analyze", query)
        self.assertEqual(analyze.cache_info().misses, before.misses + 1)
        self.assertEqual(self.get("/api/analyze", query), replay)
        self.assertEqual(analyze.cache_info().hits, before.hits + 1)

        html = BASELINE.read_text(encoding="utf-8")
        baseline = json.loads(re.search(r'<script id="data"[^>]*>(.*?)</script>', html, re.S)[1])
        self.assertEqual(len(replay["times"]), 9293)
        self.assertAlmostEqual(replay["times"][-1], baseline["times"][-1], places=3)
        self.assertEqual(replay["state"].count("active"), baseline["state"].count(73))
        self.assertEqual(replay["clock"], baseline["clock"])
        self.assertEqual(replay["goals"], baseline["goals"])
        self.assertEqual(replay["pads"], baseline["pads"])
        self.assertEqual((replay["meta"]["blue"], replay["meta"]["orange"]), (1, 6))
        self.assertEqual(replay["meta"]["defaultPlayer"], 4)
        self.assertEqual(len(replay["players"]), 6)
        match = replay["matchEvents"]
        events = match["events"]
        counts = Counter(event["type"] for event in events)
        self.assertEqual([counts[kind] for kind in ("goal", "shot", "save", "assist", "demolition", "touch")],
                         [7, 14, 5, 5, 4, 136])
        self.assertEqual(len({event["id"] for event in events}), len(events))
        self.assertEqual(sorted(event["timestamp"] for event in events), [event["timestamp"] for event in events])
        self.assertTrue(all(event["matchId"] == match["matchId"] for event in events))
        self.assertTrue(all(event["timestamp"] == replay["times"][event["frame"]] and
                            event["matchClock"] == replay["clock"][event["frame"]] for event in events))
        self.assertEqual([event["frame"] for event in events if event["type"] == "goal"],
                         [goal["frame"] for goal in replay["goals"]])
        self.assertTrue(any(event["metadata"]["tags"] for event in events if event["type"] == "goal"))
        self.assertTrue(any(tag.get("kind") == "one_timer" for event in events
                            for tag in event["metadata"].get("tags", [])))
        self.assertTrue(any(event["confidence"] is not None for event in events))
        self.assertTrue(any(event["severity"] == "telemetry" and event["type"] == "camera" for event in events))
        self.assertTrue(any(event["relatedPlayers"] and event["zone"] for event in events if event["type"] == "demolition"))
        analysis = replay["zoneAnalysis"]
        self.assertTrue(analysis["available"])
        self.assertEqual(len(analysis["zones"]), 12)
        self.assertEqual(len(analysis["ballZoneIdsByTeam"][0]), len(replay["times"]))
        self.assertEqual(len(analysis["touches"]), 136)
        self.assertEqual(len(analysis["shots"]), 14)
        self.assertTrue(any(shot["outcome"] is None for shot in analysis["shots"]))
        self.assertTrue(any(shot["outcome"] == "goal" for shot in analysis["shots"]))
        self.assertTrue(any(shot["outcome"] == "saved" for shot in analysis["shots"]))
        self.assertTrue(any(shot["playerZonesByTeam"] != shot["ballZonesByTeam"] for shot in analysis["shots"]))
        self.assertTrue(all("probability" not in shot and "expectedGoals" not in shot for shot in analysis["shots"]))
        for actual, expected in zip(replay["players"], baseline["players"]):
            self.assertEqual((actual["name"], actual["team"]), (expected["name"], expected["team"]))
            self.assertEqual(len(actual["frames"]), len(replay["times"]))
            self.assertEqual(actual["frames"][0][:3], expected["frames"][0][:3])
            self.assertEqual(actual["frames"][0][5], expected["frames"][0][5])
            self.assertEqual(len(actual["zoneIdsByTeam"][0]), len(replay["times"]))
            self.assertTrue(actual["zoneBoostAvailable"])
            summaries = actual["zoneStatsByTeam"]
            totals = [sum(row["seconds"] for row in perspective.values()) for perspective in summaries]
            self.assertAlmostEqual(*totals)
            self.assertGreater(totals[0], 300)
            self.assertGreater(sum(row["boostUsed"] for row in summaries[0].values()), 0)
            for module in expected["stats"]:
                for metric, value in actual["stats"][module].items():
                    if metric in expected["stats"][module]:
                        self.assertAlmostEqual(value, expected["stats"][module][metric], places=2)

        same_size = local.stat()
        with local.open("r+b") as file:
            file.write(b"invalid replay")
        os.utime(local, ns=(same_size.st_atime_ns, same_size.st_mtime_ns + 5_000_000_000))
        with self.assertRaises(HTTPError) as error:
            self.get("/api/analyze", query)
        self.assertEqual(error.exception.code, 400)
        self.assertIn("Could not analyze", json.load(error.exception)["error"])

    @unittest.skipUnless(TEST_REPLAY, "A bundled or local replay is required.")
    def test_folder_selection_and_request_boundaries(self):
        outside = self.folder.parent / "outside.replay"
        shutil.copyfile(TEST_REPLAY, outside)
        listing = self.get("/api/list", {"dir": str(outside.parent)})
        self.assertEqual(listing["files"], [])
        for name in ("../" + outside.name, str(outside)):
            with self.assertRaises(HTTPError) as error:
                self.get("/api/analyze", {"file": name, "revision": listing["revision"]})
            self.assertEqual(error.exception.code, 400)

        with self.assertRaises(HTTPError) as error:
            urlopen(self.origin + "/" + TEST_REPLAY.relative_to(ROOT).as_posix())
        self.assertEqual(error.exception.code, 404)

        with self.assertRaises(HTTPError) as error:
            request = Request(self.origin + "/api/folder", method="POST",
                              headers={"Origin": "http://example.com"})
            urlopen(request)
        self.assertEqual(error.exception.code, 403)

        with patch("server.pick_folder", return_value=str(outside.parent)):
            request = Request(self.origin + "/api/folder", method="POST", headers={"Origin": self.origin})
            with urlopen(request) as response:
                self.assertTrue(json.load(response)["changed"])
        updated = self.get("/api/list")
        self.assertNotEqual(updated["revision"], listing["revision"])
        self.assertIn(outside.name, {file["name"] for file in updated["files"]})
        with self.assertRaises(HTTPError) as error:
            self.get("/api/analyze", {"file": outside.name, "revision": listing["revision"]})
        self.assertEqual(error.exception.code, 400)

    @unittest.skipUnless(FIXTURE.is_file(), "Exact event counts require the local private replay.")
    def test_optional_timeline_failure_preserves_replay_and_recorded_events(self):
        source = self.folder / "fallback.replay"
        shutil.copyfile(FIXTURE, source)
        listing = self.get("/api/list")
        with patch("replay_adapter.subtr_actor.get_stats_events", side_effect=RuntimeError("timeline unavailable")):
            replay = self.get("/api/analyze", {"file": source.name, "revision": listing["revision"]})
        self.assertEqual(len(replay["times"]), 9293)
        self.assertEqual(len(replay["players"]), 6)
        self.assertTrue(replay["zoneAnalysis"]["available"])
        counts = Counter(event["type"] for event in replay["matchEvents"]["events"])
        self.assertEqual((counts["goal"], counts["shot"], counts["save"], counts["demolition"]), (7, 14, 5, 4))
        self.assertIn("Detailed tactical and mechanical timeline for this replay", replay["matchEvents"]["unavailable"])

    @unittest.skipUnless(TEST_REPLAY, "A bundled or local replay is required.")
    def test_single_replay_upload_without_a_folder(self):
        self.server.folder = None

        def upload(data, headers=None):
            request = Request(
                self.origin + "/api/upload", data=data, method="POST",
                headers={"Origin": self.origin, "Content-Type": "application/octet-stream", **(headers or {})},
            )
            with urlopen(request, timeout=45) as response:
                return json.load(response)

        data = TEST_REPLAY.read_bytes()
        with patch("server.decode_replay", wraps=decode_replay) as decode:
            replay = upload(data)
            repeated = upload(data)
            decode.assert_called_once()
            self.assertFalse(decode.call_args.args[0].exists())
        self.assertGreaterEqual(len(replay["players"]), 2)
        self.assertGreater(len(replay["times"]), 1)
        self.assertEqual(len(replay["zoneAnalysis"]["zones"]), 12)
        self.assertEqual(replay["matchEvents"]["matchId"], repeated["matchEvents"]["matchId"])
        self.assertIsNone(self.get("/api/list")["folder"])

        cases = [
            (b"", {}, 400),
            (b"invalid replay", {}, 400),
            (b"x", {"Content-Length": str(MAX_UPLOAD_BYTES + 1)}, 413),
            (b"x", {"Origin": "http://example.com"}, 403),
        ]
        for contents, headers, expected in cases:
            with self.subTest(expected=expected, headers=headers), self.assertRaises(HTTPError) as error:
                upload(contents, headers)
            self.assertEqual(error.exception.code, expected)
            self.assertTrue(json.load(error.exception)["error"])

    @unittest.skipUnless(TEST_REPLAY, "A bundled or local replay is required.")
    def test_sample_discovery_on_demand_and_library_isolation(self):
        sample_query = {"library": "sample"}
        self.server.folder = None
        self.assertEqual(self.get("/api/list", sample_query)["files"], [])
        sample = self.samples / "example.REPLAY"
        shutil.copyfile(TEST_REPLAY, sample)
        (self.samples / "corrupt.replay").write_bytes(b"invalid replay")
        (self.samples / "notes.txt").write_text("ignored")
        original = sample.read_bytes()
        cache = analyze.cache_info()
        listing = self.get("/api/list", sample_query)
        self.assertEqual(analyze.cache_info(), cache)
        self.assertEqual([entry["name"] for entry in listing["files"]], [sample.name])
        self.assertIn("title", listing["files"][0])
        self.assertEqual(self.get("/api/list")["files"], [])

        query = {**sample_query, "revision": listing["revision"], "file": sample.name}
        replay = self.get("/api/analyze", query)
        self.assertEqual(replay["replaySource"], "sample")
        self.assertFalse(replay["includeInPersonalHistory"])
        self.assertGreaterEqual(len(replay["players"]), 2)
        self.assertEqual(len(replay["zoneAnalysis"]["zones"]), 12)
        self.assertTrue(replay["matchEvents"]["events"])
        self.assertEqual(self.get("/api/analyze", query)["matchEvents"]["matchId"], replay["matchEvents"]["matchId"])
        self.assertEqual(analyze.cache_info().hits, cache.hits + 1)
        self.assertEqual(sample.read_bytes(), original)

        renamed = sample.rename(self.samples / "renamed.replay")
        self.assertEqual([entry["name"] for entry in self.get("/api/list", sample_query)["files"]], [renamed.name])
        with self.assertRaises(HTTPError) as gone:
            self.get("/api/analyze", query)
        self.assertEqual(gone.exception.code, 404)
        renamed.unlink()
        self.assertEqual(self.get("/api/list", sample_query)["files"], [])

    @unittest.skipUnless(TEST_REPLAY, "A bundled or local replay is required.")
    def test_sample_folder_cannot_be_imported_through_the_personal_library(self):
        sample = self.samples / "example.replay"
        shutil.copyfile(TEST_REPLAY, sample)
        self.server.folder = self.samples
        personal = self.get("/api/list")
        self.assertEqual(personal["files"], [])
        with self.assertRaises(HTTPError) as error:
            self.get("/api/analyze", {"file": sample.name, "revision": personal["revision"]})
        self.assertEqual(error.exception.code, 400)

    @unittest.skipUnless(SECOND_REPLAY, "Set MOVEMENT_SECOND_REPLAY to test the public 1v1 fixture.")
    def test_public_duel_with_different_game_state_ids(self):
        source = self.folder / "duel.replay"
        shutil.copyfile(SECOND_REPLAY, source)
        listing = self.get("/api/list")
        replay = self.get("/api/analyze", {"file": source.name, "revision": listing["revision"]})
        self.assertEqual(len(replay["players"]), 2)
        self.assertEqual(len(replay["times"]), 2523)
        self.assertEqual(replay["state"].count("active"), 1867)
        self.assertEqual(replay["state"].count("kickoff"), 374)
        self.assertEqual(replay["state"].count("goal"), 282)
        self.assertEqual(len(replay["goals"]), 4)
        self.assertEqual((replay["meta"]["blue"], replay["meta"]["orange"]), (0, 4))
        self.assertTrue(replay["zoneAnalysis"]["available"])
        self.assertGreater(sum(row["seconds"] for row in replay["players"][0]["zoneStatsByTeam"][0].values()), 70)
        self.assertEqual(Counter(event["type"] for event in replay["matchEvents"]["events"])["goal"], 4)

    @unittest.skipUnless(THIRD_REPLAY, "Set MOVEMENT_THIRD_REPLAY to test the public ranked 2v2 fixture.")
    def test_public_doubles_match_events(self):
        source = self.folder / "doubles.replay"
        shutil.copyfile(THIRD_REPLAY, source)
        listing = self.get("/api/list")
        replay = self.get("/api/analyze", {"file": source.name, "revision": listing["revision"]})
        self.assertEqual(len(replay["players"]), 4)
        self.assertEqual(replay["meta"]["match"], "Ranked")
        events = replay["matchEvents"]["events"]
        self.assertEqual(len({event["id"] for event in events}), len(events))
        self.assertEqual(Counter(event["type"] for event in events)["goal"], 5)
        self.assertTrue(any(event["type"] == "wavedash" for event in events))


if __name__ == "__main__":
    unittest.main()
