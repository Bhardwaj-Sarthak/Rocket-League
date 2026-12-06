import unittest

from match_events import normalize_match_events


class MatchEventTest(unittest.TestCase):
    def test_custom_detectors_are_deduplicated_and_score_headers_create_no_actions(self):
        raw = {"meta": {"all_headers": [["MatchGUID", "match"], ["Team0Score", 8]]}}
        replay = {
            "players": [], "ball": [None, None], "goals": [], "times": [0, 1.25],
            "clock": [300, 299], "state": ["kickoff", "active"], "zoneAnalysis": {"shots": []},
        }

        def detector(builder, frames, streams):
            builder.add("custom", 1, "test-detector", team=0, classification="inferred", confidence=0.8)
            builder.add("custom", 1, "test-detector", team=0)
            builder.add("custom", 3, "test-detector", team=0)

        result = normalize_match_events(
            raw, {}, {}, replay, None, "replay-hash", detectors=[detector],
            event_types={"custom": ("Custom action", "tactics", "minor")},
        )
        self.assertEqual(result["matchId"], "match")
        self.assertEqual(len(result["events"]), 1)
        event = result["events"][0]
        self.assertEqual((event["type"], event["timestamp"], event["matchClock"]), ("custom", 1.25, 299))
        self.assertEqual((event["classification"], event["confidence"]), ("inferred", 0.8))
        self.assertIsNone(event["zone"])
