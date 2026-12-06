"""Translate Subtr-actor exports into the Movement renderer's replay data."""

from hashlib import sha256
import math

import subtr_actor

from match_events import normalize_match_events, player_key
from tactical_zones import (
    MAX_SAMPLE_SECONDS,
    ZONE_LAYOUT,
    active_sample_seconds,
    boost_used_by_frame,
    identify_zone,
    summarize_zones,
    validate_arena,
    zones_by_team,
)

STAT_MODULES = ("movement", "positioning", "rotation")
ANALYSIS_MODULES = (*STAT_MODULES, "touch", "boost")
PHASES = {"Active": "active", "Countdown": "kickoff", "PostGoalScored": "goal"}


def data(frame):
    return frame.get("Data", {}) if isinstance(frame, dict) else {}


def vector(value):
    return tuple(value[axis] for axis in ("x", "y", "z"))


def position(body):
    location = body.get("location")
    return [round(x, 2) for x in vector(location)] if location else None


def player_sample(frame):
    body = frame.get("rigid_body") or {}
    location = position(body)
    if location is None:
        return None
    rotation = body.get("rotation")
    yaw = 0
    if rotation:
        x, y, z = vector(rotation)
        w = rotation["w"]
        yaw = math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
    velocity = body.get("linear_velocity")
    speed = round(math.hypot(*vector(velocity)), 1) if velocity is not None else None
    raw_boost = frame.get("boost_amount")
    boost = round(min(255, max(0, raw_boost)) / 255 * 100, 1) if raw_boost is not None else None
    return [*location, round(yaw, 4), speed, boost, bool(frame.get("boost_active"))]


def replay_details(meta):
    headers = dict(meta.get("all_headers", []))
    game = meta.get("game_type") or {}
    return {
        "title": str(headers.get("ReplayName") or "").strip(),
        "date": headers.get("Date"),
        "match": game.get("game_type") or headers.get("MatchType"),
        "recorder": headers.get("PlayerName"),
        "recorderTeam": headers.get("PrimaryPlayerTeam"),
        "blue": headers.get("Team0Score"),
        "orange": headers.get("Team1Score"),
    }


def event_position(value):
    return list(vector(value)) if isinstance(value, dict) else value


def zone_observation(event, sample_frame, players, ball, times, phases, arena, player_pos, ball_pos):
    frame = event["frame"]
    player_id = event.get("player")
    player = players.get(player_key(player_id))
    is_team_0 = event.get("is_team_0", event.get("team_is_team_0"))
    team = int(not is_team_0) if isinstance(is_team_0, bool) else player["team"] if player else None
    player_pos = event_position(player_pos)
    ball_pos = event_position(ball_pos)
    if player_pos is not None:
        player_zones = zones_by_team(player_pos, arena)
    elif player and arena and sample_frame < len(player["frames"]):
        player_zones = [zones[sample_frame] for zones in player["zoneIdsByTeam"]]
        sample = player["frames"][sample_frame]
        player_pos = sample[:3] if sample else None
    else:
        player_zones = [None, None]
    if ball_pos is None and sample_frame < len(ball):
        ball_pos = ball[sample_frame]
    ball_zones = zones_by_team(ball_pos, arena)
    return {
        "frame": frame,
        "seconds": times[frame],
        "sampleFrame": sample_frame,
        "phase": phases[frame],
        "playerId": player_id,
        "team": team,
        "playerPosition": player_pos,
        "ballPosition": ball_pos,
        "playerZonesByTeam": player_zones,
        "ballZonesByTeam": ball_zones,
    }


def build_zone_analysis(raw, modules, players, ball, times, phases, arena):
    player_by_id = {player_key(player["id"]): player for player in players}
    touch_module = modules.get("touch", {})
    touches = []
    touches_by_player = {}
    for event in touch_module.get("events") or raw.get("touch_events", []):
        frame = event["frame"]
        if not 0 <= frame < len(times):
            continue
        sample = event.get("sample_frame", frame)
        if not isinstance(sample, int) or not 0 <= sample < len(times):
            sample = frame
        touch = zone_observation(
            event, sample, player_by_id, ball, times, phases, arena,
            event.get("player_position"), event.get("ball_position"),
        )
        touches.append(touch)
        touches_by_player.setdefault(player_key(touch["playerId"]), []).append(touch)

    goals = {
        (goal["frame"], player_key(goal["player"]))
        for goal in raw.get("goal_events", [])
        if goal.get("player") is not None
    }
    shots = []
    for event in raw.get("player_stat_events", []):
        frame = event["frame"]
        if event["kind"] != "Shot" or not 0 <= frame < len(times):
            continue
        features = event.get("shot") or {}
        shot = zone_observation(
            event, frame, player_by_id, ball, times, phases, arena,
            features.get("player_position") or event.get("player_position"),
            features.get("ball_position"),
        )
        # Keep uncertain shot outcomes unlabeled. A save link or an exact scorer
        # and frame match is evidence; an absent link is not a missed shot.
        shot["outcome"] = None
        shot["outcomeFrame"] = None
        if (frame, player_key(shot["playerId"])) in goals:
            shot["outcome"] = "goal"
            shot["outcomeFrame"] = frame
        elif features.get("resulting_save"):
            shot["outcome"] = "saved"
            shot["outcomeFrame"] = features["resulting_save"]["frame"]
        shot["features"] = {
            field: features[field]
            for field in (
                "ball_velocity", "ball_speed", "ball_speed_toward_goal", "ball_goal_alignment",
                "player_velocity", "player_speed", "player_distance_to_ball", "distance_to_goal_center",
                "distance_to_goal_line", "shot_touch_position", "target_goal_position",
            )
            if field in features
        }
        shots.append(shot)

    if arena:
        tracks = {
            player_key(track["player_id"]): boost_used_by_frame(track["points"])
            for track in modules.get("boost", {}).get("accumulation_tracks", [])
            if track["quantity"] == "boost_used"
        }
        durations = active_sample_seconds(times, phases)
        for key, player in player_by_id.items():
            player["zoneBoostAvailable"] = key in tracks
            player["zoneStatsByTeam"] = [
                summarize_zones(
                    ids, player["frames"], durations, phases, touches_by_player.get(key, ()),
                    tracks.get(key, {}), team,
                )
                for team, ids in enumerate(player["zoneIdsByTeam"])
            ]
    return {
        "available": arena is not None,
        "zones": ZONE_LAYOUT,
        "maxSampleSeconds": MAX_SAMPLE_SECONDS,
        "touches": touches,
        "shots": shots,
    }


def normalize_replay(raw, summed, names):
    frames = raw["frame_data"]
    metadata = frames["metadata_frames"]
    if len(metadata) < 2 or not frames["players"]:
        raise ValueError("This replay has no playable match frames or tracked players.")

    times = []
    start = metadata[0]["time"]
    for frame in metadata:
        times.append(max(times[-1] if times else 0, frame["time"] - start))
    if times[-1] <= 0:
        raise ValueError("This replay has no playable timeline.")

    meta = raw["meta"]
    details = replay_details(meta)
    arena = validate_arena(raw.get("arena"))
    roster = {
        player_key(player["remote_id"]): (player["name"], team)
        for team, field in enumerate(("team_zero", "team_one"))
        for player in meta.get(field, [])
    }
    player_stats = {
        module: {
            player_key(entry["player_id"]): {
                key: value
                for key, value in entry["stats"].items()
                if isinstance(value, (int, float)) and math.isfinite(value)
            }
            for entry in summed["modules"].get(module, {}).get("player_stats", [])
        }
        for module in STAT_MODULES
    }
    players = []
    for identity, track in frames["players"]:
        key = player_key(identity)
        samples = [data(frame) for frame in track["frames"]]
        first = next((sample for sample in samples if sample), {})
        frame_team = first.get("team")
        if frame_team not in (0, 1):
            frame_team = int(not first.get("is_team_0", True))
        name, team = roster.get(key, (None, frame_team))
        players.append({
            "id": identity,
            "name": name or first.get("player_name") or f"Player {len(players) + 1}",
            "team": team,
            "frames": [player_sample(frame) for frame in samples],
            "zoneIdsByTeam": [
                [identify_zone((frame.get("rigid_body") or {}).get("location"), side, arena) for frame in samples]
                for side in (0, 1)
            ] if arena else None,
            "stats": {module: entries.get(key, {}) for module, entries in player_stats.items()},
        })

    recorder = [
        i for i, player in enumerate(players)
        if player["name"] == details["recorder"]
        and details["recorderTeam"] in (None, player["team"])
    ]
    details["defaultPlayer"] = recorder[0] if len(recorder) == 1 else 0
    goals = []
    blue = orange = 0
    for event in sorted(raw.get("goal_events", []), key=lambda item: item["frame"]):
        frame = event["frame"]
        if not 0 <= frame < len(times):
            continue
        team = event["scoring_team_is_team_0"]
        blue = event["team_zero_score"] if event["team_zero_score"] is not None else blue + int(team)
        orange = event["team_one_score"] if event["team_one_score"] is not None else orange + int(not team)
        goals.append({"frame": frame, "team": int(not team), "blue": blue, "orange": orange})
    for key, score in (("blue", blue), ("orange", orange)):
        if details[key] is None:
            details[key] = score

    # These numeric state IDs index this replay's own name table.
    phases = {
        i: PHASES.get(name, "other")
        for i, name in enumerate(names)
    }
    state = [phases.get(frame["replicated_game_state_name"], "other") for frame in metadata]
    ball_bodies = [data(frame).get("rigid_body") or {} for frame in frames["ball_data"]["frames"]]
    ball = [position(body) for body in ball_bodies]
    analysis = build_zone_analysis(raw, summed["modules"], players, ball, times, state, arena)
    analysis["ballZoneIdsByTeam"] = [
        [identify_zone(body.get("location"), side, arena) for body in ball_bodies]
        for side in (0, 1)
    ] if arena else None
    return {
        "times": times,
        "clock": [frame["seconds_remaining"] for frame in metadata],
        "state": state,
        "players": players,
        "ball": ball,
        "pads": raw.get("boost_pads") or [],
        "goals": goals,
        "arena": raw.get("arena"),
        "meta": details,
        "zoneAnalysis": analysis,
    }


def decode_replay(path):
    filename = str(path)
    contents = path.read_bytes()
    names = subtr_actor.parse_replay(contents)["names"]
    raw = subtr_actor.get_replay_frames_data(filename)
    goal_tags = [name for name in subtr_actor.get_stats_module_names() if name.endswith("_goal")]
    unavailable = []
    try:
        stats = subtr_actor.get_summed_stats(filename, [*ANALYSIS_MODULES, *goal_tags])
    except Exception:
        stats = subtr_actor.get_summed_stats(filename, list(ANALYSIS_MODULES))
        unavailable.append("Specialized goal tags for this replay")
    replay = normalize_replay(raw, stats, names)
    try:
        timeline = subtr_actor.get_stats_events(filename, include_expected_goals=False)
    except Exception:
        timeline = {"events": []}
        unavailable.append("Detailed tactical and mechanical timeline for this replay")
    replay["matchEvents"] = normalize_match_events(
        raw, stats["modules"], timeline, replay, validate_arena(raw.get("arena")), sha256(contents).hexdigest()
    )
    replay["matchEvents"]["unavailable"].extend(unavailable)
    return replay
