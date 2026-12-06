"""Team-relative tactical zones and active-play occupancy for Soccar."""

from bisect import bisect_right
from dataclasses import dataclass
import math


HALF_WIDTH = 4096
HALF_LENGTH = 5120
GOAL_BACK_Y = 6000
SIDE_CUTS = (-HALF_WIDTH / 3, HALF_WIDTH / 3)
LENGTH_CUTS = (-HALF_LENGTH / 2, 0, HALF_LENGTH / 2)
MAX_SAMPLE_SECONDS = 0.25
ROWS = (("D", "Defence"), ("HM", "Home Mid"), ("EM", "Enemy Mid"), ("A", "Attack"))
LANES = (("L", "Left"), ("M", "Mid"), ("R", "Right"))
ZONE_LAYOUT = [
    {
        "id": f"{row}-{lane}",
        "name": f"{row_name} {lane_name}",
        "bounds": [x_min, y_min, x_max, y_max],
    }
    for (row, row_name), y_min, y_max in zip(
        ROWS, (-HALF_LENGTH, *LENGTH_CUTS), (*LENGTH_CUTS, HALF_LENGTH)
    )
    for (lane, lane_name), x_min, x_max in zip(
        LANES, (-HALF_WIDTH, *SIDE_CUTS), (*SIDE_CUTS, HALF_WIDTH)
    )
]
ZONE_IDS = tuple(zone["id"] for zone in ZONE_LAYOUT)


def finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def normalize_coordinates(x, y, team):
    """Rotate Orange by 180 degrees so either team attacks positive Y."""
    if team == 0:
        return x, y
    if team == 1:
        return -x, -y
    raise ValueError("Team must be 0 (Blue) or 1 (Orange).")


@dataclass(frozen=True)
class ZoneArena:
    goal_half_width: float
    goal_height: float
    floor: float


def validate_arena(metadata):
    """Use standard cuts only when replay metadata describes the standard pitch."""
    if not isinstance(metadata, dict):
        return None
    goal_shape = metadata.get("goal")
    if not isinstance(goal_shape, dict) or not isinstance(goal_shape.get("Mouth"), dict):
        return None
    goal = goal_shape["Mouth"]
    dimensions = (
        (metadata.get("side_wall_x"), HALF_WIDTH),
        (metadata.get("back_wall_y"), HALF_LENGTH),
        (goal.get("line_y"), HALF_LENGTH),
    )
    if not all(
        finite(value) and math.isclose(value, expected, rel_tol=0, abs_tol=1)
        for value, expected in dimensions
    ):
        return None
    width = goal.get("half_width_x")
    height = goal.get("height_z")
    floor = metadata.get("floor_z", 0)
    if not (
        finite(width) and 0 < width <= SIDE_CUTS[1]
        and finite(height) and height > 0 and finite(floor)
    ):
        return None
    return ZoneArena(width, height, floor)


def identify_zone(position, team, arena):
    """Classify world coordinates. Internal boundaries belong to the positive-side cell."""
    if arena is None or position is None:
        return None
    if isinstance(position, dict):
        x, y, z = (position.get(axis) for axis in ("x", "y", "z"))
    else:
        if len(position) < 2:
            return None
        x, y = position[:2]
        z = position[2] if len(position) > 2 else None
    if not finite(x) or not finite(y) or abs(x) > HALF_WIDTH:
        return None
    x, y = normalize_coordinates(x, y, team)
    if abs(y) > HALF_LENGTH:
        # Project goal interiors onto the end line through the goal mouth.
        inside_height = z is None or (finite(z) and arena.floor <= z <= arena.floor + arena.goal_height)
        if abs(y) > GOAL_BACK_Y or abs(x) > arena.goal_half_width or not inside_height:
            return None
        y = math.copysign(HALF_LENGTH, y)
    row = bisect_right(LENGTH_CUTS, y)
    lane = bisect_right(SIDE_CUTS, x)
    return ZONE_IDS[row * len(LANES) + lane]


def zones_by_team(position, arena):
    return [identify_zone(position, team, arena) for team in (0, 1)]


def active_sample_seconds(times, phases):
    return [
        min(MAX_SAMPLE_SECONDS, max(0, end - start)) if phase == "active" else 0
        for start, end, phase in zip(times, times[1:], phases)
    ]


def boost_used_by_frame(points):
    """Convert the cumulative replay track to boost units on the 0–100 scale."""
    result = {}
    previous = 0
    for point in points:
        amount = point["value"]
        used = max(0, amount - previous)
        if used:
            frame = point["frame"]
            result[frame] = result.get(frame, 0) + used / 255 * 100
        previous = amount
    return result


def summarize_zones(zone_ids, samples, durations, phases, touches, boost_used, team):
    """Return additive statistics so selections can combine any number of players."""
    summary = {
        zone: {"seconds": 0, "speedSeconds": 0, "speedIntegral": 0, "touches": 0, "boostUsed": 0}
        for zone in ZONE_IDS
    }
    for zone, sample, duration in zip(zone_ids, samples, durations):
        if zone is None or sample is None or not duration:
            continue
        row = summary[zone]
        row["seconds"] += duration
        speed = sample[4]
        if finite(speed):
            row["speedSeconds"] += duration
            row["speedIntegral"] += speed * duration
    for touch in touches:
        zone = touch["playerZonesByTeam"][team]
        if zone is not None and phases[touch["frame"]] == "active":
            summary[zone]["touches"] += 1
    for frame, used in boost_used.items():
        if 0 <= frame < len(zone_ids) and zone_ids[frame] is not None and phases[frame] == "active":
            summary[zone_ids[frame]]["boostUsed"] += used
    return summary
