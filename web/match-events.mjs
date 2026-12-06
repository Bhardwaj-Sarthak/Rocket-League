const PRIORITY = { major: 0, minor: 1, telemetry: 2 };

export function matchesEvent(event, { severities, category, team, player } = {}) {
  return (!severities || severities.has(event.severity)) &&
    (!category || event.category === category) &&
    (team == null || event.team === team) &&
    (player == null || event.primaryPlayer?.index === player ||
      event.relatedPlayers.some((related) => related.index === player));
}

export class MatchEventStore {
  constructor(events = []) {
    this.events = [...events].sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
    this.indices = new Map(this.events.map((event, i) => [event.id, i]));
  }

  filter(filters) {
    return new MatchEventStore(this.events.filter((event) => matchesEvent(event, filters)));
  }

  bound(time, includeEqual = true) {
    let lo = 0;
    let hi = this.events.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const timestamp = this.events[mid].timestamp;
      if (timestamp < time || (includeEqual && timestamp === time)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  adjacent(time, current, direction) {
    const index = this.indices.get(current?.id);
    if (index !== undefined) return this.events[index + direction];
    return this.events[direction > 0 ? this.bound(time) : this.bound(time, false) - 1];
  }
}

export function clusterTimeline(events, duration, markerLimit = 36) {
  if (!duration) return [];
  const clusters = [];
  const spacing = duration / markerLimit;
  for (const event of events) {
    const cluster = clusters.at(-1);
    if (!cluster || event.timestamp - cluster.event.timestamp > spacing) {
      clusters.push({ event, count: 1 });
      continue;
    }
    cluster.count++;
    if (PRIORITY[event.severity] < PRIORITY[cluster.event.severity]) cluster.event = event;
  }
  return clusters;
}

export function playbackWindow(timestamp, duration, before, after) {
  return [Math.max(0, timestamp - before), Math.min(duration, timestamp + after)];
}
