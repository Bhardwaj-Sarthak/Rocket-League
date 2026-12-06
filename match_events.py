"""Normalize timestamped Subtr-actor records into reusable match events."""

from collections import defaultdict
from dataclasses import asdict, dataclass
from hashlib import sha256
import json

from tactical_zones import finite, zones_by_team


EVENT_TYPES = {
    "goal": ("Goal", "scoring", "major"),
    "shot": ("Shot on goal", "scoring", "major"),
    "save": ("Save", "scoring", "major"),
    "assist": ("Assist", "scoring", "minor"),
    "demolition": ("Demolition", "contact", "major"),
    "bump": ("Bump", "contact", "minor"),
    "touch": ("Ball touch", "ball", "minor"),
    "pass": ("Pass", "ball", "minor"),
    "center": ("Center", "ball", "minor"),
    "backboard": ("Backboard rebound", "ball", "minor"),
    "kickoff": ("Kickoff", "tactics", "minor"),
    "fifty_fifty": ("50/50 challenge", "tactics", "minor"),
    "rush": ("Rush", "tactics", "minor"),
    "territorial_pressure": ("Territorial pressure", "tactics", "minor"),
    "controlled_play": ("Controlled play", "tactics", "minor"),
    "first_man_change": ("First-player change", "tactics", "telemetry"),
    "boost_pickup": ("Boost pickup", "boost", "telemetry"),
    "big_boost": ("Large boost pickup", "boost", "minor"),
    "boost_steal": ("Boost steal", "boost", "minor"),
    "boost_respawn": ("Boost reset", "boost", "telemetry"),
    "dodge_reset": ("Dodge refreshed", "mechanics", "minor"),
    "speed_flip": ("Speed flip", "mechanics", "minor"),
    "dodge": ("Dodge", "mechanics", "telemetry"),
    "powerslide": ("Powerslide started", "mechanics", "telemetry"),
    "wavedash": ("Wavedash", "mechanics", "minor"),
    "half_flip": ("Half-flip", "mechanics", "minor"),
    "air_dribble": ("Air dribble", "mechanics", "minor"),
    "ball_carry": ("Ball carry", "mechanics", "minor"),
    "whiff": ("Missed ball contact", "mechanics", "minor"),
    "beaten_to_ball": ("Beaten to ball", "tactics", "minor"),
    "camera": ("Camera change", "camera", "telemetry"),
}

# These annotate a matching shot or touch. Unlinked detections have their own
# mechanic type, so they cannot inflate recorded shot or touch counts.
CONTACT_TAGS = {
    "half_volley": ("Half-volley", True),
    "one_timer": ("One-timer", True),
    "wall_aerial_shot": ("Wall shot", True),
    "ceiling_shot": ("Ceiling shot", True),
    "wall_aerial": ("Wall aerial", False),
    "double_tap": ("Double tap", False),
    "flick": ("Flick", False),
    "flip_reset": ("Flip reset", False),
}
EVENT_TYPES.update({key: (name, "mechanics", "minor") for key, (name, _) in CONTACT_TAGS.items()})

DETAIL_FIELDS = (
    "end_frame", "resolved_frame", "resolve_frame", "start_frame", "sample_frame",
    "duration", "confidence", "ball_speed", "ball_speed_change", "collected_amount",
    "boost_granted", "overfill_amount", "detection", "pad_type", "is_steal", "pad_zone",
    "pass_kind", "kickoff_type", "is_kickoff", "winning_team_is_team_0", "kind",
    "closing_speed", "strength", "is_team_bump", "wall", "goal_alignment", "counter_value",
    "attackers", "defenders", "touch_count", "exit_speed", "sustained_control",
)


def player_key(identity):
    return json.dumps(identity, sort_keys=True)


def team_number(is_team_0):
    return int(not is_team_0) if isinstance(is_team_0, bool) else None


def point(value):
    if isinstance(value, dict):
        value = [value.get(axis) for axis in "xyz"]
    return list(value[:3]) if isinstance(value, (list, tuple)) and len(value) >= 3 and all(
        finite(coordinate) for coordinate in value[:3]
    ) else None


@dataclass(frozen=True)
class MatchEvent:
    id: str
    matchId: str
    timestamp: float
    frame: int
    matchClock: int
    type: str
    name: str
    category: str
    severity: str
    primaryPlayer: dict | None
    relatedPlayers: list
    team: int | None
    position: list | None
    zone: str | None
    zonesByTeam: list
    source: str
    classification: str
    confidence: float | None
    metadata: dict


class EventBuilder:
    """Registration surface for additional extractors or custom detectors."""

    def __init__(self, replay, arena, match_id, replay_id, event_types=None):
        self.replay = replay
        self.arena = arena
        self.match_id = match_id
        self.replay_id = replay_id
        self.event_types = {**EVENT_TYPES, **(event_types or {})}
        self.events = {}
        self.by_player = defaultdict(list)
        self.roster = {
            player_key(player["id"]): {"id": player["id"], "index": index, "name": player["name"], "team": player["team"]}
            for index, player in enumerate(replay["players"])
        }

    def player(self, identity):
        if identity is None:
            return None
        return self.roster.get(player_key(identity), {"id": identity, "index": None, "name": None, "team": None})

    def valid_frame(self, frame):
        return isinstance(frame, int) and 0 <= frame < len(self.replay["times"])

    def ball(self, frame):
        samples = self.replay["ball"]
        return point(samples[frame]) if 0 <= frame < len(samples) else None

    def add(self, kind, frame, source, *, primary=None, related=(), team=None, position=None,
            classification="detected", confidence=None, metadata=None, discriminator=None):
        if not self.valid_frame(frame):
            return None
        player = self.player(primary)
        if team is None and player:
            team = player["team"]
        references = {
            player_key(identity): self.player(identity)
            for identity in related if identity is not None and identity != primary
        }
        collision = tuple(references) if kind in ("bump", "demolition") else ()
        key = (kind, frame, player_key(primary), team if primary is None else None, collision, discriminator)
        if key in self.events:
            return self.events[key]
        if position is None and player and player["index"] is not None:
            samples = self.replay["players"][player["index"]]["frames"]
            position = point(samples[frame]) if frame < len(samples) else None
        zones = zones_by_team(position, self.arena)
        label, category, severity = self.event_types[kind]
        identifier = sha256(player_key([self.replay_id, key]).encode()).hexdigest()[:24]
        event = MatchEvent(
            identifier, self.match_id, self.replay["times"][frame], frame, self.replay["clock"][frame],
            kind, label, category, severity, player, list(references.values()), team, position,
            zones[team] if team is not None else None, zones, source, classification,
            confidence if finite(confidence) else None,
            {"phase": self.replay["state"][frame], **(metadata or {})},
        )
        self.events[key] = event
        self.by_player[kind, player_key(primary)].append(event)
        return event

    def nearby(self, kinds, primary, frame, seconds, related=None):
        if primary is None or not self.valid_frame(frame):
            return None
        timestamp = self.replay["times"][frame]
        for kind in kinds:
            candidates = [
                event for event in self.by_player[kind, player_key(primary)]
                if abs(event.timestamp - timestamp) <= seconds
                and (related is None or any(player["id"] == related for player in event.relatedPlayers))
            ]
            if candidates:
                candidates.sort(key=lambda event: abs(event.timestamp - timestamp))
                # Ambiguous links stay separate.
                if len(candidates) == 1 or abs(candidates[0].timestamp - timestamp) < abs(candidates[1].timestamp - timestamp):
                    return candidates[0]
        return None


def timeline_sources(timeline):
    streams = defaultdict(list)
    for item in timeline.get("events", []):
        meta = item["meta"]
        payload = item["payload"]["payload"]
        streams[meta["stream"]].append((meta, payload))
    return streams


def record_goals(builder, raw, modules, streams):
    contexts = {payload["frame"]: payload for _, payload in streams["goal_context"]}
    tags = defaultdict(list)
    for name, module in modules.items():
        if not name.endswith("_goal"):
            continue
        for entry in module.get("events", []):
            if "goal_index" in entry and "tag" in entry:
                tags[entry["goal_index"]].append(entry["tag"])
    for index, entry in enumerate(raw.get("goal_events", [])):
        frame = entry["frame"]
        if not builder.valid_frame(frame):
            continue
        context = contexts.get(frame, {})
        score = next((goal for goal in builder.replay["goals"] if goal["frame"] == frame), {})
        builder.add(
            "goal", frame, "frames.goal_events", primary=entry.get("player"),
            team=team_number(entry.get("scoring_team_is_team_0")), classification="recorded",
            position=point(context.get("ball_position")) or builder.ball(frame),
            metadata={
                "score": [score["blue"], score["orange"]] if score else None,
                "ball_speed": context.get("ball_speed_at_goal"), "buildup": context.get("goal_buildup"),
                "tags": tags.get(index, []), "playerPosition": point(entry.get("player_position")),
            },
        )


def record_match_stats(builder, raw, streams):
    # The frame export has richer shot context. The core timeline is a fallback
    # for entries absent from that export and uses the same deduplication key.
    shots = {(shot["frame"], player_key(shot["playerId"])): shot for shot in builder.replay["zoneAnalysis"]["shots"]}
    sources = [
        ("frames.player_stat_events", raw.get("player_stat_events", [])),
        ("core.timeline", [payload for _, payload in streams["timeline"]]),
    ]
    goal_frames = {event.frame for event in builder.events.values() if event.type == "goal"}
    for source, entries in sources:
        for entry in entries:
            kind = entry["kind"].lower()
            frame = entry["frame"]
            primary = entry.get("player", entry.get("player_id"))
            if kind not in ("shot", "save", "assist", "goal") or (kind == "goal" and frame in goal_frames):
                continue
            shot = shots.get((frame, player_key(primary)), {})
            ball = point(shot.get("ballPosition"))
            if ball is None and kind in ("goal", "save") and builder.valid_frame(frame):
                ball = builder.ball(frame)
            builder.add(
                kind, frame, source, primary=primary, team=team_number(entry.get("is_team_0")),
                classification="recorded", position=ball or point(entry.get("player_position")),
                metadata={
                    "outcome": shot.get("outcome"), "outcomeFrame": shot.get("outcomeFrame"),
                    "shotFeatures": shot.get("features"), "ballPosition": ball,
                } if kind == "shot" else {"ballPosition": ball},
            )


def record_frame_events(builder, raw, streams):
    for event in raw.get("demolish_infos", []):
        builder.add(
            "demolition", event["frame"], "frames.demolish_infos", primary=event.get("attacker"),
            related=[event.get("victim")], position=point(event.get("attacker_location")),
            classification="recorded", metadata={"victimPosition": point(event.get("victim_location"))},
        )
    for identity, changes in raw.get("player_camera_events", []):
        previous = {}
        for sample in changes:
            updates = {
                key: sample[key] for key in ("ball_cam_active", "behind_view_active", "driving")
                if sample.get(key) is not None
            }
            changed = {key: value for key, value in updates.items() if key in previous and previous[key] != value}
            previous.update(updates)
            if changed:
                builder.add(
                    "camera", sample["frame"], "frames.player_camera_events", primary=identity,
                    classification="recorded", metadata=changed,
                )
    if not streams["touch"]:
        for event in raw.get("touch_events", []):
            frame = event["frame"]
            if not builder.valid_frame(frame):
                continue
            builder.add(
                "touch", frame, "frames.touch_events", primary=event.get("player"),
                team=team_number(event.get("team_is_team_0")), classification="recorded",
                position=builder.ball(frame), metadata={"dodge_contact": event.get("dodge_contact")},
            )
    if not streams["boost_pickups"]:
        pads = {pad["pad_id"]: pad for pad in raw.get("boost_pads", [])}
        for event in raw.get("boost_pad_events", []):
            if not isinstance(event["kind"], dict) or "PickedUp" not in event["kind"]:
                continue
            pad = pads.get(event["pad_id"], {})
            builder.add(
                "big_boost" if pad.get("size") == "Big" else "boost_pickup", event["frame"],
                "frames.boost_pad_events", primary=event.get("player"), classification="recorded",
                position=point(event.get("player_position")) or point(pad.get("position")),
                metadata={"padId": event["pad_id"], "pad_type": pad.get("size")},
                discriminator=event["pad_id"],
            )
    if not streams["dodge_reset"]:
        for event in raw.get("dodge_refreshed_events", []):
            builder.add(
                "dodge_reset", event["frame"], "frames.dodge_refreshed_events", primary=event.get("player"),
                team=team_number(event.get("is_team_0")), classification="recorded",
                position=point(event.get("player_position")), metadata={"counter_value": event.get("counter_value")},
            )


def compact_event(builder, stream, meta, payload):
    """Map a compact timeline item to an action time instead of a generic span start."""
    kind = stream
    timing = meta["timing"]
    frame = payload.get("frame", timing.get("end_frame", timing.get("frame")))
    team = team_number(meta.get("team_is_team_0"))
    primary = meta.get("primary_player")
    secondary = [meta.get("secondary_player")]
    location = point(meta.get("ball_position")) or point(meta.get("player_position"))
    classification = "detected"
    fields = {name: payload[name] for name in DETAIL_FIELDS if name in payload}
    fields["sourceId"] = meta.get("id")
    if stream == "kickoff":
        frame = payload.get("first_touch_frame")
        if frame is None:
            frame = payload.get("live_action_start_frame") or timing.get("start_frame")
        primary = payload.get("first_touch_player")
        team = team_number(payload.get("first_touch_team_is_team_0"))
        secondary = [payload.get("team_zero_taker"), payload.get("team_one_taker")]
        location = point(payload.get("first_touch_ball_position"))
        # Outcome and exit speed may be measured after first contact.
        fields.pop("exit_speed", None)
    elif stream == "fifty_fifty":
        frame = payload.get("resolve_frame")
        # The winning team can differ from the primary participant's team.
        players = [payload.get("team_zero_player"), payload.get("team_one_player")]
        related = [player for player in players if player != primary]
        secondary.extend(related)
        team = None
    elif stream == "boost_pickups":
        kind = "boost_steal" if payload.get("is_steal") else "big_boost" if payload.get("pad_type") == "big" else "boost_pickup"
        classification = "inferred" if payload.get("detection") == "inferred_only" else "recorded"
    elif stream == "powerslide" and not payload.get("active"):
        return
    elif stream in ("rush", "territorial_pressure", "controlled_play", "first_man_change", "boost_respawn"):
        classification = "inferred"
    elif stream == "demolition":
        classification = "recorded"
    elif stream == "touch":
        fields["tags"] = payload.get("tags", [])
        fields["touchId"] = payload.get("touch_id")
    elif stream == "bump" and builder.nearby(("demolition",), primary, frame, 0.18, payload.get("victim")):
        return
    elif stream == "whiff":
        secondary.append(payload.get("disrupted_by"))

    if stream in CONTACT_TAGS:
        label, may_be_shot = CONTACT_TAGS[stream]
        candidates = ("shot", "touch") if may_be_shot else ("touch",)
        event = builder.nearby(candidates, primary, frame, 0.16)
        if event:
            event.metadata.setdefault("tags", []).append({
                "kind": stream, "label": label, "source": stream, "frame": frame,
                "confidence": meta.get("confidence", payload.get("confidence")),
            })
            return
    if stream == "dodge" and builder.nearby(("speed_flip", "half_flip", "wavedash"), primary, frame, 0.13):
        return
    discriminator = payload.get("touch_id") if stream == "touch" else None
    builder.add(
        kind, frame, stream, primary=primary, related=secondary, team=team,
        position=location, classification=classification,
        confidence=meta.get("confidence", payload.get("confidence")), metadata=fields,
        discriminator=discriminator,
    )


def normalize_match_events(raw, modules, timeline, replay, arena, replay_id, detectors=(), event_types=None):
    """Run source adapters and optional registered detectors against one decoded match."""
    headers = dict(raw["meta"].get("all_headers", []))
    match_id = str(headers.get("MatchGUID") or headers.get("Id") or replay_id)
    builder = EventBuilder(replay, arena, match_id, replay_id, event_types)
    streams = timeline_sources(timeline)
    record_goals(builder, raw, modules, streams)
    record_match_stats(builder, raw, streams)
    record_frame_events(builder, raw, streams)
    # Canonical contacts and collisions precede any specialized observations.
    first = ("touch", "demolition", "speed_flip", "half_flip", "wavedash")
    supported = (*first, "boost_pickups", *(kind for kind in EVENT_TYPES if kind not in first))
    for stream in supported:
        for meta, payload in streams.get(stream, ()):
            compact_event(builder, stream, meta, payload)
    for detector in detectors:
        detector(builder, raw, streams)
    events = sorted(builder.events.values(), key=lambda event: (event.timestamp, event.id))
    found = {event.type for event in events}
    for event in events:
        found.update(tag.get("kind") for tag in event.metadata.get("tags", []) if isinstance(tag, dict))
    return {
        "matchId": match_id,
        "events": [asdict(event) for event in events],
        "unobserved": [name for kind, (name, _, _) in builder.event_types.items() if kind not in found],
        "unavailable": ["Complete off-target shot attempts", "Quick chat and voice chat", "Complete controller input history"],
    }
