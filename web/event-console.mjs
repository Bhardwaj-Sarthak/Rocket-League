import { MatchEventStore, clusterTimeline, playbackWindow } from './match-events.mjs';

const CATEGORIES = {
  scoring: ['Scoring', '◆'], contact: ['Car contact', '✦'], ball: ['Ball play', '●'],
  tactics: ['Tactics', '↗'], boost: ['Boost', '▰'], mechanics: ['Mechanics', '↻'],
  camera: ['Camera', '◉'],
};
const SEVERITIES = ['major', 'minor', 'telemetry'];
const TEAMS = ['Blue', 'Orange'];
const $ = (id) => document.getElementById(id);

function clock(seconds) {
  const whole = Math.floor(Math.abs(seconds));
  return (seconds < 0 ? '+' : '') + Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
}

function human(value) {
  return typeof value === 'string' ? value.replaceAll('_', ' ') : '';
}

function tags(event) {
  return [...new Set((event.metadata.tags || []).map((tag) =>
    tag.label || human(tag.kind || tag.value)
  ).filter(Boolean))];
}

function description(event) {
  const data = event.metadata;
  switch (event.type) {
    case 'goal':
      return data.score ? 'Score ' + data.score.join('–') : 'Scoring event';
    case 'shot':
      return Number.isFinite(data.shotFeatures?.ball_speed)
        ? 'Ball speed ' + Math.round(data.shotFeatures.ball_speed).toLocaleString() + ' UU/s' : '';
    case 'save': return 'Recorded save';
    case 'assist': return 'Recorded goal assist';
    case 'demolition': return 'Demolished ' + (event.relatedPlayers[0]?.name || 'an opponent');
    case 'bump': return 'Contact with ' + (event.relatedPlayers[0]?.name || 'another car');
    case 'kickoff': return data.kickoff_type ? human(data.kickoff_type) + ' kickoff' : 'Kickoff play';
    case 'pass': return 'To ' + (event.relatedPlayers[0]?.name || 'a teammate');
    case 'touch': return tags(event).slice(0, 2).join(' · ') || 'Ball contact';
    case 'first_man_change': return event.primaryPlayer ? 'Takes first-player role' : 'First-player role cleared';
    case 'camera':
      return [
        ['ball_cam_active', 'Ball cam'], ['behind_view_active', 'Rear view'], ['driving', 'Driving'],
      ].filter(([key]) => key in data).map(([key, name]) => name + (data[key] ? ' on' : ' off')).join(' · ');
    case 'big_boost':
    case 'boost_steal':
    case 'boost_pickup':
      return Number.isFinite(data.collected_amount)
        ? '+' + (data.collected_amount * 100 / 255).toFixed(1) + ' boost'
        : 'Pad collected';
    default:
      return data.duration > 0 ? data.duration.toFixed(1) + 's sequence' : human(data.kind);
  }
}

const textNode = (tag, content, className) => {
  const element = document.createElement(tag);
  element.textContent = content;
  if (className) element.className = className;
  return element;
};

export class EventConsole {
  constructor({ inspect, replayWindow, clearHighlight, playerColor }) {
    this.inspect = inspect;
    this.replayWindow = replayWindow;
    this.clearHighlight = clearHighlight;
    this.playerColor = playerColor;
    this.feed = $('eventRows').parentElement;
    this.rows = $('eventRows');
    this.reset();

    for (const id of ['eventMajor', 'eventMinor', 'eventTelemetry', 'eventCategory', 'eventTeam', 'eventPlayer']) {
      $(id).onchange = () => this.refilter();
    }
    $('eventAutoScroll').onchange = () => this.scrollToLatest();
    $('eventConsole').ontoggle = () => this.scrollToLatest();
    $('eventPrevious').onclick = () => this.move(-1);
    $('eventNext').onclick = () => this.move(1);
    $('eventReplay').onclick = () => {
      if (!this.selected) return;
      const seconds = (id) => Math.max(0, Math.min(30, $(id).valueAsNumber || 0));
      const [start, end] = playbackWindow(this.selected.timestamp, this.duration, seconds('eventBefore'), seconds('eventAfter'));
      this.replayWindow(this.selected, start, end);
    };
  }

  reset() {
    this.data = null;
    this.store = this.filtered = new MatchEventStore();
    this.duration = this.time = this.count = 0;
    this.selected = null;
    this.rowButtons = new Map();
    this.rows.replaceChildren();
    for (const id of ['goalMarkers', 'eventMarkers', 'eventContext']) $(id).replaceChildren();
    $('eventContext').hidden = true;
    $('eventCount').textContent = '';
    $('eventConsole').open = true;
  }

  load(replay) {
    this.data = replay;
    const coverage = replay.matchEvents;
    this.duration = replay.times.at(-1);
    this.store = new MatchEventStore(coverage.events);
    const categories = [...new Set(coverage.events.map((event) => event.category))].sort();
    $('eventCategory').replaceChildren(new Option('All categories', ''), ...categories.map(
      (category) => new Option(CATEGORIES[category]?.[0] || human(category), category)
    ));
    $('eventPlayer').replaceChildren(new Option('All players', ''), ...replay.players.map(
      (player, index) => new Option(player.name, index)
    ));
    $('eventCoverage').textContent = [
      coverage.unobserved.length ? 'Unobserved in this replay · ' + coverage.unobserved.join(', ') + '.' : '',
      'Unavailable from these sources · ' + coverage.unavailable.join(', ') + '.',
    ].filter(Boolean).join(' ');
    this.refilter();
  }

  refilter() {
    if (!this.data) return;
    const severities = new Set(SEVERITIES.filter((severity) => {
      const id = 'event' + severity[0].toUpperCase() + severity.slice(1);
      return $(id).checked;
    }));
    const selection = (id) => $(id).value === '' ? null : Number($(id).value);
    this.filtered = this.store.filter({
      severities, category: $('eventCategory').value, team: selection('eventTeam'), player: selection('eventPlayer'),
    });
    if (this.selected && !this.filtered.indices.has(this.selected.id)) {
      this.clearSelection();
      this.clearHighlight();
    }
    this.rows.replaceChildren();
    this.rowButtons.clear();
    this.count = 0;
    this.drawMarkers();
    this.sync(this.time, true);
  }

  color(event) {
    return this.playerColor(event.primaryPlayer?.index) ||
      (event.team != null ? 'var(--' + TEAMS[event.team].toLowerCase() + ')' : '');
  }

  addRow(event) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'event-row ' + event.severity;
    button.dataset.eventId = event.id;
    button.dataset.eventType = event.type;
    button.dataset.timestamp = event.timestamp;
    button.dataset.team = event.team ?? '';
    button.setAttribute('aria-pressed', event.id === this.selected?.id);
    button.style.setProperty('--event-color', this.color(event));
    const time = textNode('span', clock(event.matchClock), 'event-clock');
    time.title = 'Match clock · replay ' + clock(event.timestamp);
    const icon = textNode('span', CATEGORIES[event.category]?.[1] || '•', 'event-icon');
    icon.setAttribute('aria-hidden', 'true');
    const action = textNode('strong', event.name);
    const who = event.primaryPlayer?.name || TEAMS[event.team];
    const identity = who ? textNode('span', who, 'event-identity') : null;
    const body = document.createElement('span');
    body.className = 'event-row-body';
    body.append(action);
    if (identity) body.append(identity);
    const detail = description(event);
    if (detail) body.append(textNode('small', detail));
    button.append(time, icon, body);
    if (event.zone) {
      const zone = textNode('span', event.zone, 'event-zone');
      zone.title = event.team != null ? TEAMS[event.team] + ' perspective' : '';
      button.append(zone);
    }
    button.onclick = () => this.select(event);
    row.append(button);
    this.rowButtons.set(event.id, button);
    return row;
  }

  sync(time, force = false) {
    if (!this.data) return;
    this.time = time;
    const visible = this.filtered.bound(time);
    if (visible !== this.count || force) {
      const autoScroll = $('eventAutoScroll').checked;
      const scrollTop = autoScroll ? 0 : this.feed.scrollTop;
      if (visible < this.count) {
        for (let i = this.count - 1; i >= visible; i--) {
          const id = this.filtered.events[i].id;
          this.rowButtons.get(id)?.parentElement.remove();
          this.rowButtons.delete(id);
        }
      } else {
        const rows = document.createDocumentFragment();
        for (let i = this.count; i < visible; i++) rows.append(this.addRow(this.filtered.events[i]));
        this.rows.append(rows);
      }
      this.count = visible;
      $('eventCount').textContent = visible.toLocaleString() + ' / ' + this.filtered.events.length.toLocaleString();
      $('eventCount').title = 'Events reached / events matching filters';
      $('eventEmpty').hidden = visible > 0;
      $('eventEmpty').textContent = this.filtered.events.length
        ? 'Events appear as the replay plays.'
        : 'No events match these filters.';
      if (autoScroll) this.scrollToLatest();
      else this.feed.scrollTop = scrollTop;
    }
    this.setNavigation();
  }

  drawMarkers() {
    const goals = [];
    const other = [];
    for (const event of this.filtered.events) (event.type === 'goal' ? goals : other).push(event);
    const marker = ({ event, count }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'event-marker ' + event.severity;
      button.dataset.eventType = event.type;
      button.style.left = (100 * event.timestamp / this.duration) + '%';
      button.style.setProperty('--event-color', this.color(event));
      const label = event.name + ' at ' + clock(event.timestamp) + (count > 1 ? ' · ' + count + ' events' : '');
      button.title = label;
      button.setAttribute('aria-label', label);
      button.onclick = () => this.select(event);
      return button;
    };
    $('goalMarkers').replaceChildren(...goals.map((event) => marker({ event, count: 1 })));
    $('eventMarkers').replaceChildren(...clusterTimeline(other, this.duration).map(marker));
  }

  scrollToLatest() {
    if ($('eventAutoScroll').checked) this.feed.scrollTop = this.feed.scrollHeight;
  }

  setNavigation() {
    $('eventPrevious').disabled = !this.filtered.adjacent(this.time, this.selected, -1);
    $('eventNext').disabled = !this.filtered.adjacent(this.time, this.selected, 1);
    $('eventReplay').disabled = !this.selected;
  }

  clearSelection() {
    if (!this.selected) return;
    this.rowButtons.get(this.selected.id)?.setAttribute('aria-pressed', false);
    this.selected = null;
    $('eventContext').hidden = true;
    this.setNavigation();
  }

  move(direction) {
    const event = this.filtered.adjacent(this.time, this.selected, direction);
    if (event) this.select(event);
  }

  select(event) {
    this.clearSelection();
    this.selected = event;
    this.inspect(event);
    this.rowButtons.get(event.id)?.setAttribute('aria-pressed', true);
    this.showContext(event);
    this.setNavigation();
  }

  showContext(event) {
    const player = event.primaryPlayer;
    const sample = this.data.players[player?.index]?.frames[event.frame];
    const ball = event.metadata.ballPosition || this.data.ball[event.frame];
    const heading = textNode('h3', event.name + ' · ' + clock(event.timestamp) + ' replay');
    const number = (value) => Number.isFinite(value) ? Math.round(value).toLocaleString() : '—';
    const provenance = [
      event.classification, event.source,
      event.confidence != null ? Math.round(event.confidence * 100) + '% confidence' : '',
    ].filter(Boolean).join(' · ');
    const related = event.relatedPlayers.map((ref) => ref.name).filter(Boolean);
    const context = $('eventContext');
    context.replaceChildren(heading, textNode('p', provenance, 'note'));
    if (related.length) context.append(textNode('p', 'Also involved · ' + related.join(', '), 'note'));
    if (tags(event).length) context.append(textNode('p', tags(event).join(' · '), 'note'));
    if (sample) context.append(textNode('p', [
      player.name, number(sample[4]) + ' UU/s', number(sample[2]) + ' UU high', number(sample[5]) + '% boost',
    ].join(' · '), 'note'));
    if (ball) context.append(textNode('p', 'Ball XYZ ' + ball.map(number).join(' / ') + ' UU', 'note'));
    if (event.position) context.append(textNode('p', 'Event XYZ ' + event.position.map(number).join(' / ') + ' UU', 'note'));
    context.hidden = false;
  }
}
