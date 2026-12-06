import unittest

from tactical_zones import (
    ZONE_IDS,
    active_sample_seconds,
    boost_used_by_frame,
    identify_zone,
    normalize_coordinates,
    summarize_zones,
    validate_arena,
)


STANDARD_METADATA = {
    "side_wall_x": 4096,
    "back_wall_y": 5120,
    "floor_z": 0,
    "goal": {"Mouth": {"line_y": 5120, "half_width_x": 892.755, "height_z": 642.775}},
}


class TacticalZonesTest(unittest.TestCase):
    def setUp(self):
        self.arena = validate_arena(STANDARD_METADATA)
        self.assertIsNotNone(self.arena)

    def test_team_normalization_rotates_both_axes(self):
        self.assertEqual(normalize_coordinates(-2500, -4500, 0), (-2500, -4500))
        self.assertEqual(normalize_coordinates(-2500, -4500, 1), (2500, 4500))
        for row, y in zip(("D", "HM", "EM", "A"), (-4000, -1000, 1000, 4000)):
            for lane, x in zip(("L", "M", "R"), (-3000, 0, 3000)):
                self.assertEqual(identify_zone((x, y), 0, self.arena), f"{row}-{lane}")
                self.assertEqual(identify_zone((-x, -y), 1, self.arena), f"{row}-{lane}")

    def test_exact_boundaries_and_goal_interiors(self):
        side = 4096 / 3
        for position, expected in (
            ((-4096, -5120), "D-L"),
            ((4096, 5120), "A-R"),
            ((-side - 0.01, -2560.01), "D-L"),
            ((-side, -2560), "HM-M"),
            ((side, 0), "EM-R"),
            ((side - 0.01, 2560), "A-M"),
            ((800, 5300, 250), "A-M"),
            ((-800, -5300, 250), "D-M"),
            ((0, 6000, 250), "A-M"),
            ((0, 6000.01, 250), None),
            ((900, 5300, 250), None),
            ((0, 5300, 650), None),
            ((4096.01, 0), None),
            ((float("nan"), 0), None),
        ):
            with self.subTest(position=position):
                self.assertEqual(identify_zone(position, 0, self.arena), expected)
        self.assertEqual(identify_zone((-800, -5300, 250), 1, self.arena), "A-M")

    def test_metadata_validation(self):
        self.assertIsNone(validate_arena(None))
        self.assertIsNone(validate_arena({**STANDARD_METADATA, "side_wall_x": 3000}))
        self.assertIsNone(validate_arena({**STANDARD_METADATA, "goal": "None"}))
        self.assertIsNone(validate_arena({**STANDARD_METADATA, "goal": {"Ring": {}}}))

    def test_timestamp_weighted_occupancy_speed_touches_and_boost(self):
        times = [0, 0.05, 0.20, 0.45, 0.85, 0.95, 1.05, 1.10]
        phases = ["active", "active", "kickoff", "active", "active", "active", "goal", "active"]
        durations = active_sample_seconds(times, phases)
        zones = ["HM-M", "HM-M", "D-M", "EM-R", None, "HM-M", "A-M", "A-M"]
        samples = [[0, 0, 0, 0, speed] for speed in (100, 300, 900, 600, 999, None, 999, 999)]
        samples[4] = None
        touches = [
            {"frame": 1, "playerZonesByTeam": ["HM-M", "EM-M"], "ballZonesByTeam": ["EM-R", "HM-L"]},
            {"frame": 2, "playerZonesByTeam": ["D-M", "A-M"], "ballZonesByTeam": ["D-M", "A-M"]},
        ]
        boost = boost_used_by_frame([
            {"frame": 0, "value": 0},
            {"frame": 1, "value": 25.5},
            {"frame": 2, "value": 51},
            {"frame": 3, "value": 76.5},
        ])
        stats = summarize_zones(zones, samples, durations, phases, touches, boost, 0)
        self.assertEqual(tuple(stats), ZONE_IDS)
        self.assertEqual(stats["HM-M"]["touches"], 1)
        self.assertEqual(stats["EM-R"]["touches"], 0)
        self.assertEqual(stats["D-M"]["touches"], 0)
        self.assertEqual(stats["D-M"]["boostUsed"], 0)
        self.assertAlmostEqual(stats["EM-R"]["boostUsed"], 10)
        self.assertAlmostEqual(stats["HM-M"]["boostUsed"], 10)
        self.assertAlmostEqual(stats["HM-M"]["seconds"], 0.30)
        self.assertAlmostEqual(stats["EM-R"]["seconds"], 0.25)
        self.assertEqual(stats["D-M"]["seconds"], 0)
        self.assertEqual(stats["A-M"]["seconds"], 0)
        self.assertAlmostEqual(stats["HM-M"]["speedIntegral"] / stats["HM-M"]["speedSeconds"], 250)
        self.assertAlmostEqual(sum(row["seconds"] for row in stats.values()), 0.55)
