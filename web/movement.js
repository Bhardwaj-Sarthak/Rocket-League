import { GRID_WIDTH, GRID_HEIGHT, PlayerHeatCache, collectPlayerHeat, colorizeHeat } from './heatmap.mjs';
import { EventConsole } from './event-console.mjs';

(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const C = $('pitch'),
    ctx = C.getContext('2d');
  const W = 600,
    H = 722,
    left = 52,
    right = 548,
    top = 51,
    bottom = 671;
  const sx = (right - left) / 8192,
    sy = (bottom - top) / 10240;
  const colors = ['#69b5ff', '#ffad62'];
  const palettes = [
    [[105, 181, 255], [66, 221, 196], [189, 153, 255]],
    [[255, 161, 83], [255, 127, 138], [249, 211, 89]],
  ];
  const trailStyles = [[], [7, 4], [1, 5]];
  const trailLineStyles = ['solid', 'dashed', 'dotted'];
  const heatCache = new PlayerHeatCache();
  const comparisonPanels = new Map();
  const profiles = [];
  let heatViews = [];
  let expandedView = null;
  let D, N, end, selected, focus, t, frame, last, heatDirty, lastHeat;
  let animation = null;
  let inspectedEvent = null;
  let eventStop = null;
  let zoneBadges = [];
  const heatZones = new Set();
  const zoneFilter = $('zoneFilter');
  const eventConsole = new EventConsole({
    inspect(event) {
      pause();
      inspectedEvent = event;
      eventStop = null;
      seek(event.timestamp, true);
    },
    replayWindow(event, start, stop) {
      pause();
      inspectedEvent = event;
      eventStop = stop > start ? stop : null;
      seek(start, true);
      if (eventStop !== null) togglePlayback();
    },
    clearHighlight() {
      inspectedEvent = null;
      draw();
    },
    playerColor: (index) => profiles[index]?.css,
  });
  const fmt = (s) =>
      `${Math.floor(Math.max(0, s) / 60)}:${String(
        Math.floor(Math.max(0, s) % 60)
      ).padStart(2, '0')}`,
    num = (x) => (Number.isFinite(x) ? Math.round(x).toLocaleString() : '—'),
    coord = (x, y) => [300 + x * sx, 361 - y * sy],
    xy = (x, y) =>
      coord($('flip').checked ? -x : x, $('flip').checked ? -y : y),
    fAt = (x) => {
      let lo = 0,
        hi = N - 1;
      while (lo < hi) {
        let mid = Math.ceil((lo + hi) / 2);
        if (D.times[mid] <= x) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };
  function fieldPath(g) {
    g.beginPath();
    g.moveTo(left + 70, top);
    g.lineTo(right - 70, top);
    g.lineTo(right, top + 70);
    g.lineTo(right, bottom - 70);
    g.lineTo(right - 70, bottom);
    g.lineTo(left + 70, bottom);
    g.lineTo(left, bottom - 70);
    g.lineTo(left, top + 70);
    g.closePath();
  }
  function line(g, x1, y1, x2, y2) {
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.stroke();
  }
  function circle(g, x, y, r, fill, stroke) {
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    if (fill) {
      g.fillStyle = fill;
      g.fill();
    }
    if (stroke) {
      g.strokeStyle = stroke;
      g.stroke();
    }
  }
  function bounds() {
    let a = 0,
      b = end;
    switch ($('scope').value) {
      case 'elapsed':
        b = t;
        break;
      case 'recent':
        a = Math.max(0, t - 30);
        b = t;
        break;
      case 'custom':
        a = +$('start').value;
        b = +$('end').value;
    }
    return [a, b];
  }
  function selectedZones() {
    return D.zoneAnalysis.zones.filter(({ id }) => heatZones.has(id));
  }

  function zoneRect(zone) {
    const sign = D.players[focus].team === 0 ? 1 : -1;
    const [x0, y0, x1, y1] = zone.bounds;
    const [a, b] = xy(sign * x0, sign * y0);
    const [c, d] = xy(sign * x1, sign * y1);
    return [Math.min(a, c), Math.min(b, d), Math.abs(c - a), Math.abs(d - b)];
  }

  function drawZones(g, players) {
    if (!D.zoneAnalysis.available) return;
    const showGrid = $('zoneGrid').checked;
    if (!showGrid && !heatZones.size) return;
    g.save();
    fieldPath(g);
    g.clip();
    if (showGrid) {
      g.strokeStyle = '#e1ede273';
      g.lineWidth = 1;
      g.setLineDash([4, 5]);
      g.beginPath();
      for (const zone of D.zoneAnalysis.zones) g.rect(...zoneRect(zone));
      g.stroke();
      g.setLineDash([]);
      const markers = players.map((i) => D.players[i].frames[frame]);
      markers.push(D.ball[frame]);
      const markerPositions = markers.filter(Boolean).map(([x, y]) => xy(x, y));
      g.font = '11px system-ui';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = '#f2fbf0bb';
      for (const zone of D.zoneAnalysis.zones) {
        const [x, y, width] = zoneRect(zone);
        const labelX = x + width / 2;
        const labelY = y + 12;
        const overlapsMarker = markerPositions.some(
          ([px, py]) => Math.abs(px - labelX) < 40 && Math.abs(py - labelY) < 28
        );
        if (!overlapsMarker) {
          g.fillText(zone.id, labelX, labelY);
        }
      }
    }
    if (heatZones.size) {
      g.strokeStyle = '#f8ec9c';
      g.lineWidth = 2;
      for (const zone of selectedZones()) {
        const [x, y, width, height] = zoneRect(zone);
        g.strokeRect(x + 1, y + 1, width - 2, height - 2);
      }
    }
    g.restore();
  }

  function loadPlayerProfiles() {
    const teamCounts = [0, 0];
    for (const player of D.players) {
      const ordinal = teamCounts[player.team]++;
      const slot = ordinal % trailStyles.length;
      const variant = 1 - 1 / (1 + Math.floor(ordinal / trailStyles.length) * 0.35);
      const color = palettes[player.team][slot].map((value) =>
        Math.round(value + (255 - value) * variant)
      );
      profiles.push({
        color,
        css: 'rgb(' + color.join(', ') + ')',
        dash: trailStyles[slot],
        lineStyle: trailLineStyles[slot],
        visible: true,
        opacity: 1,
      });
    }
  }

  function playerOpacity(i) {
    return profiles[i].opacity * ($('playerFocus').checked && focus !== i ? 0.25 : 1);
  }

  function makeHeatViews(players, mode) {
    if (mode === 'individual') {
      return players.map((i) => ({
        key: 'player-' + i,
        title: D.players[i].name,
        color: profiles[i].css,
        players: [i],
      }));
    }
    if (mode === 'team') {
      return ['Blue team', 'Orange team'].map((title, team) => ({
        key: 'team-' + team,
        title,
        color: colors[team],
        players: players.filter((i) => D.players[i].team === team),
      })).filter((view) => view.players.length);
    }
    return [{ key: 'combined', title: 'Combined Density', players }];
  }

  function setArenaView(key) {
    const view = heatViews.find((item) => item.key === key);
    expandedView = view?.key ?? null;
    const showComparison = $('heatMode').value !== 'combined' && !view;
    $('singleArena').hidden = showComparison;
    $('heatComparison').hidden = !showComparison;
    $('arenaHeading').textContent = view?.title ?? 'Arena explorer';
    $('arenaHeading').style.color = view?.color ?? '';
    $('resetArena').hidden = !view;
    for (const [id, panel] of comparisonPanels) {
      panel.expand.setAttribute('aria-pressed', id === expandedView);
    }
  }

  function syncComparisonPanels(views) {
    const keys = new Set(views.map((view) => view.key));
    for (const [key, panel] of comparisonPanels) {
      if (keys.has(key)) continue;
      panel.card.remove();
      comparisonPanels.delete(key);
    }
    for (const { key, title, color } of views) {
      if (comparisonPanels.has(key)) continue;
      const card = document.createElement('article');
      card.className = 'heat-panel';
      card.dataset.view = key;
      const heading = document.createElement('h3');
      heading.textContent = title;
      heading.style.color = color;
      const expand = document.createElement('button');
      expand.type = 'button';
      expand.textContent = 'Expand';
      expand.setAttribute('aria-label', 'Expand ' + title + ' in the main arena');
      expand.onclick = () => {
        setArenaView(key);
        draw();
        $('resetArena').focus();
      };
      const arena = document.createElement('canvas');
      arena.width = W / 2;
      arena.height = H / 2;
      arena.setAttribute('aria-label', title + ' synchronized heatmap');
      const context = arena.getContext('2d');
      context.scale(0.5, 0.5);
      card.append(heading, arena, expand);
      comparisonPanels.set(key, { card, context, expand });
    }
    const container = $('heatPanels');
    views.forEach(({ key }, index) => {
      const { card } = comparisonPanels.get(key);
      const current = container.children[index];
      if (current !== card) container.insertBefore(card, current || null);
    });
    $('heatComparisonEmpty').hidden = views.length > 0;
    setArenaView(expandedView);
  }

  function makeHeatImage(fields, layer, normalization) {
    const canvas = document.createElement('canvas');
    canvas.width = GRID_WIDTH;
    canvas.height = GRID_HEIGHT;
    const pixels = colorizeHeat(fields, { layer, normalization });
    canvas.getContext('2d').putImageData(new ImageData(pixels, GRID_WIDTH, GRID_HEIGHT), 0, 0);
    return canvas;
  }

  function buildHeat() {
    const layer = $('layer').value;
    const mode = $('heatMode').value;
    const normalization = $('heatScale').value;
    const activeOnly = $('active').checked;
    const players = D.players.map((_, i) => i).filter((i) => selected.has(i) && profiles[i].visible);
    const [start, end] = bounds();
    const team = D.players[focus].team;
    const flip = $('flip').checked;
    const smoothing = +$('heatSmoothing').value;
    const key = JSON.stringify([
      start, end, layer, activeOnly, flip, heatZones.size ? team : null, [...heatZones].sort(),
    ]);
    const fields = new Map();
    let count = 0;
    let seconds = 0;
    if (layer !== 'none') {
      const first = fAt(start);
      const last = fAt(end);
      for (const i of players) {
        const player = D.players[i];
        const matrix = heatCache.get(i, key, () => collectPlayerHeat({
          samples: player.frames,
          times: D.times,
          phases: D.state,
          zoneIds: player.zoneIdsByTeam?.[team],
          zones: heatZones,
          layer, activeOnly, start, end, first, last,
          maxSeconds: D.zoneAnalysis.maxSampleSeconds,
          project(x, y) {
            const [px, py] = xy(x, y);
            return [Math.round(px / W * (GRID_WIDTH - 1)), Math.round(py / H * (GRID_HEIGHT - 1))];
          },
        }));
        count += matrix.count;
        seconds += matrix.seconds;
        fields.set(i, {
          matrix: heatCache.smooth(matrix, smoothing),
          color: profiles[i].color,
          opacity: playerOpacity(i),
        });
      }
    }
    heatViews = makeHeatViews(players, mode);
    for (const view of heatViews) {
      view.image = layer !== 'none' && view.players.length
        ? makeHeatImage(view.players.map((i) => fields.get(i)), layer, normalization)
        : null;
    }
    syncComparisonPanels(mode === 'combined' ? [] : heatViews);
    $('low').textContent = layer === 'speed' ? '0 UU/s' : 'Low occupancy';
    $('high').textContent = layer === 'speed' ? '2,300 UU/s'
      : normalization === 'absolute' ? '1 player-s / cell' : 'View peak';
    if (layer === 'none' || !players.length) {
      $('heatInfo').textContent = 'Choose a heatmap layer and visible players to show occupancy.';
    } else {
      $('heatInfo').textContent = `${fmt(start)}–${fmt(end)} replay time · ${count.toLocaleString()} samples · ${
        seconds.toFixed(1)
      } player-seconds${activeOnly ? ' · active only' : ''}.`;
    }
  }

  function drawTrail(g, i, duration) {
    const player = D.players[i];
    const profile = profiles[i];
    const oldest = Math.max(0, t - duration);
    let previous = null;
    let band = -1;
    let open = false;
    let dashOffset = 0;
    g.save();
    g.lineWidth = 2;
    g.lineCap = 'round';
    g.strokeStyle = profile.css;
    g.setLineDash(profile.dash);
    for (let j = fAt(oldest); j <= frame; j++) {
      const sample = player.frames[j];
      const time = D.times[j];
      if (!sample || D.state[j] !== 'active' || (j > 0 && time - D.times[j - 1] > 0.25)) {
        if (open) g.stroke();
        open = false;
        previous = null;
        dashOffset = 0;
        continue;
      }
      if (previous && j < frame && time - previous.time < duration / 120) continue;
      const [x, y] = xy(sample[0], sample[1]);
      if (previous) {
        const nextBand = Math.min(11, Math.max(0, Math.floor(12 * (1 - (t - time) / duration))));
        if (!open || band !== nextBand) {
          if (open) g.stroke();
          band = nextBand;
          g.globalAlpha = playerOpacity(i) * (0.09 + 0.91 * (band / 11) ** 1.4);
          g.lineDashOffset = -dashOffset;
          g.beginPath();
          g.moveTo(previous.x, previous.y);
          open = true;
        }
        g.lineTo(x, y);
        dashOffset += Math.hypot(x - previous.x, y - previous.y);
      }
      previous = { x, y, time };
    }
    if (open) g.stroke();
    g.restore();
  }

  function drawPlayer(g, i) {
    const player = D.players[i];
    const sample = player.frames[frame];
    if (!sample) return;
    const [x, y] = xy(sample[0], sample[1]);
    const { css } = profiles[i];
    g.save();
    g.globalAlpha = playerOpacity(i);
    if (selected.has(i)) {
      g.lineWidth = 1.4;
      circle(g, x, y, 15, null, css);
    }
    g.save();
    g.translate(x, y);
    g.rotate(-sample[3] + ($('flip').checked ? Math.PI : 0));
    g.fillStyle = css;
    g.strokeStyle = '#10202b';
    g.lineWidth = 1.3;
    g.beginPath();
    g.moveTo(12, 0);
    g.lineTo(-7, -7);
    g.lineTo(-4, 0);
    g.lineTo(-7, 7);
    g.closePath();
    g.fill();
    g.stroke();
    g.restore();
    if ($('labels').checked) {
      g.font = '11px system-ui';
      g.textAlign = 'center';
      g.lineWidth = 3;
      g.strokeStyle = '#10202b';
      g.strokeText(player.name, x, y + 24);
      g.fillStyle = css;
      g.fillText(player.name, x, y + 24);
    }
    g.restore();
  }

  function drawMatchEvent(g) {
    if (!inspectedEvent) return;
    const { position, primaryPlayer, relatedPlayers, zonesByTeam } = inspectedEvent;
    const zoneId = zonesByTeam[D.players[focus].team];
    const zone = zoneId && D.zoneAnalysis.zones.find(({ id }) => id === zoneId);
    g.save();
    if (zone) {
      const [x, y, width, height] = zoneRect(zone);
      g.save();
      fieldPath(g);
      g.clip();
      g.strokeStyle = '#ffe694';
      g.setLineDash([6, 4]);
      g.lineWidth = 2;
      g.strokeRect(x + 3, y + 3, width - 6, height - 6);
      g.restore();
    }
    for (const player of [primaryPlayer, ...relatedPlayers]) {
      const i = player?.index;
      if (!profiles[i]?.visible || profiles[i].opacity === 0) continue;
      const sample = D.players[i].frames[frame] || D.players[i].frames[inspectedEvent.frame];
      if (!sample) continue;
      const [x, y] = xy(sample[0], sample[1]);
      g.lineWidth = 3;
      circle(g, x, y, 20, null, '#101b24');
      g.lineWidth = 1.6;
      circle(g, x, y, 20, null, profiles[i].css);
    }
    if (position) {
      const [px, py] = xy(position[0], position[1]);
      const x = Math.min(right, Math.max(left, px));
      const y = Math.min(bottom + 16, Math.max(top - 16, py));
      g.lineWidth = 3.5;
      circle(g, x, y, 10, null, '#101b24');
      g.lineWidth = 2;
      circle(g, x, y, 10, null, '#ffe694');
      g.strokeStyle = '#ffe694';
      line(g, x - 15, y, x - 7, y);
      line(g, x + 7, y, x + 15, y);
      line(g, x, y - 15, x, y - 7);
      line(g, x, y + 7, x, y + 15);
    }
    g.restore();
  }

  function drawArena(g, views, players) {
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#101b24';
    g.fillRect(0, 0, W, H);
    const flip = $('flip').checked;
    for (const side of [0, 1]) {
      const y = side === 0 ? bottom : top - 24;
      g.fillStyle = (side === 0) !== flip ? '#234c75' : '#754725';
      g.fillRect(300 - 892.755 * sx, y, 1785.51 * sx, 24);
    }
    fieldPath(g);
    g.fillStyle = '#183b38';
    g.fill();
    g.save();
    g.clip();
    for (let i = 0; i < 10; i++) {
      g.fillStyle = i % 2 ? '#ffffff06' : '#00000008';
      g.fillRect(left, top + i * 62, right - left, 62);
    }
    if (heatZones.size) {
      g.beginPath();
      for (const zone of selectedZones()) g.rect(...zoneRect(zone));
      g.clip();
    }
    g.globalAlpha = +$('heatOpacity').value / 100;
    for (const view of views) {
      if (view.image) g.drawImage(view.image, 0, 0, W, H);
    }
    g.restore();
    fieldPath(g);
    g.strokeStyle = '#8ba6a9';
    g.lineWidth = 1.5;
    g.stroke();
    g.strokeStyle = '#9eb6b388';
    line(g, left, 361, right, 361);
    circle(g, 300, 361, 62, null, '#9eb6b388');
    for (const y of [top, bottom - 77]) g.strokeRect(190, y, 220, 77);
    drawZones(g, players);
    if ($('pads').checked) {
      for (const pad of D.pads) {
        const [x, y] = xy(pad.position.x, pad.position.y);
        const small = pad.size === 'Small';
        circle(g, x, y, small ? 2.4 : 5, '#d6ab51aa', small ? null : '#f3d18d');
      }
    }
    if ($('trail').checked) {
      const duration = +$('trailDuration').value;
      for (const i of players) if (selected.has(i)) drawTrail(g, i, duration);
    }
    for (const i of players) drawPlayer(g, i);
    const ball = D.ball[frame];
    if (ball) {
      const [x, y] = xy(ball[0], ball[1]);
      circle(g, x, y, 6, '#f7f8f9', '#263642');
      if (ball[2] > 150) circle(g, x, y, 10, null, '#ffffff55');
    }
    drawMatchEvent(g);
    g.font = '12px system-ui';
    g.textAlign = 'center';
    g.fillStyle = flip ? colors[0] : colors[1];
    g.fillText(flip ? 'BLUE GOAL' : 'ORANGE GOAL', 300, 17);
    g.fillStyle = flip ? colors[1] : colors[0];
    g.fillText(flip ? 'ORANGE GOAL' : 'BLUE GOAL', 300, 711);
  }

  function draw() {
    const visible = D.players.map((_, i) => i).filter((i) => profiles[i].visible && profiles[i].opacity > 0);
    if (!$('singleArena').hidden) {
      const expanded = heatViews.find((view) => view.key === expandedView);
      drawArena(ctx, expanded ? [expanded] : heatViews, visible);
      return;
    }
    for (const view of heatViews) {
      const panel = comparisonPanels.get(view.key);
      if (panel) drawArena(panel.context, [view], view.players.filter((i) => visible.includes(i)));
    }
  }

  function metric(label, value) {
    return `<div class="metric"><small>${label}</small><div class="value">${value}</div></div>`;
  }
  function bars(title, items, den) {
    return `<div class="section"><h2>${title}</h2>${items
      .map(([n, v]) => {
        let pc = den && Number.isFinite(v) ? (100 * v) / den : null;
        return `<div class="row between" style="margin-top:9px"><small>${n}</small><small>${
          pc === null ? '—' : pc.toFixed(1) + '%'
        }</small></div><div class="bar"><i style="width:${Math.min(
          100,
          pc
        )}%"></i></div>`;
      })
      .join('')}</div>`;
  }
  function stats() {
    $('playerProfile').style.setProperty('--player-color', profiles[focus].css);
    $('live').style.setProperty('--player-color', profiles[focus].css);
    $('focus').style.color = profiles[focus].css;
    let { movement: m, positioning: p, rotation: r } = D.players[focus].stats;
    $('metrics').innerHTML =
      metric(
        'Average speed',
        num(m.speed_integral / m.tracked_time) + ' UU/s'
      ) +
      metric('Distance travelled', num(m.total_distance) + ' UU') +
      metric(
        'Avg. ball distance',
        num(p.sum_distance_to_ball / p.tracked_time) + ' UU'
      ) +
      metric(
        'Avg. teammate distance',
        num(
          p.time_no_teammates >= p.tracked_time - 0.001
            ? NaN
            : p.sum_distance_to_teammates / p.tracked_time
        ) + ' UU'
      );
    $('bands').innerHTML =
      bars(
        'Height bands',
        [
          ['Ground', m.time_on_ground],
          ['Low air', m.time_low_air],
          ['High air', m.time_high_air],
        ],
        m.tracked_time
      ) +
      bars(
        'Speed bands',
        [
          ['Slow', m.time_slow_speed],
          ['Boost speed', m.time_boost_speed],
          ['Supersonic', m.time_supersonic_speed],
        ],
        m.tracked_time
      ) +
      bars(
        'Field thirds',
        [
          ['Defensive', p.time_defensive_third],
          ['Neutral', p.time_neutral_third],
          ['Offensive', p.time_offensive_third],
        ],
        p.tracked_time
      ) +
      bars(
        'Rotation roles',
        [
          ['First man', r.time_first_man],
          ['Second man', r.time_second_man],
          ['Third man', r.time_third_man],
          ['Ambiguous', r.time_ambiguous_role],
        ],
        r.active_game_time
      );
  }
  function update() {
    frame = fAt(t);
    $('seek').value = t;
    $('elapsed').textContent = `${fmt(t)} / ${fmt(end)}`;
    $('clock').textContent =
      D.clock[frame] < 0 ? '+' + fmt(-D.clock[frame]) : fmt(D.clock[frame]);
    $('frameNo').textContent = `Frame ${frame + 1} / ${N}`;
    $('phase').textContent =
      {
        active: 'Active play',
        kickoff: 'Kickoff / setup',
        goal: 'Goal sequence',
      }[D.state[frame]] || 'Other phase';
    updatePlayerZones();
    let g = D.goals.filter((g) => g.frame <= frame).at(-1);
    $('blueScore').textContent = g?.blue ?? 0;
    $('orangeScore').textContent = g?.orange ?? 0;
    let q = D.players[focus].frames[frame];
    $('live').innerHTML = q
      ? metric('Speed', num(q[4]) + ' UU/s') +
        metric('Height Z', num(q[2]) + ' UU') +
        metric('Boost', q[5] === null ? '—' : q[5].toFixed(0) + '%') +
        metric('Position X / Y', `${num(q[0])} / ${num(q[1])}`)
      : '<small>No player state in this frame.</small>';
    if (
      heatDirty ||
      (($('scope').value === 'elapsed' || $('scope').value === 'recent') &&
        performance.now() - lastHeat > 400)
    ) {
      buildHeat();
      heatDirty = false;
      lastHeat = performance.now();
    }
    eventConsole.sync(t);
    draw();
  }

  function seek(value, keepEvent = false) {
    if (!keepEvent) {
      inspectedEvent = eventStop = null;
      eventConsole.clearSelection();
    }
    t = Math.max(0, Math.min(end, value));
    heatDirty = true;
    update();
  }

  function pause() {
    if (animation !== null) cancelAnimationFrame(animation);
    animation = null;
    $('play').textContent = '▶ Play';
  }

  function tick(now) {
    const stop = eventStop ?? end;
    t = Math.min(stop, t + ((now - last) / 1000) * parseFloat($('rate').value));
    last = now;
    if (eventStop === null && $('skip').checked) {
      let i = fAt(t);
      if (D.state[i] !== 'active') {
        while (i < N - 1 && D.state[i] !== 'active') i++;
        t = D.times[i];
      }
    }
    update();
    if (t >= stop) {
      eventStop = null;
      pause();
    }
    else animation = requestAnimationFrame(tick);
  }

  function togglePlayback() {
    if (animation !== null) {
      pause();
      return;
    }
    if (t >= end) seek(0);
    last = performance.now();
    $('play').textContent = 'Ⅱ Pause';
    animation = requestAnimationFrame(tick);
  }

  function refreshHeat() {
    heatDirty = true;
    update();
  }

  function setSelected(indices) {
    selected = new Set(indices);
    D.players.forEach((_, i) => {
      $('p' + i).checked = selected.has(i);
    });
    updateZoneTable();
    refreshHeat();
  }

  function updatePlayerZones() {
    if (!D.zoneAnalysis.available) return;
    D.players.forEach((player, i) => {
      const badge = zoneBadges[i];
      badge.hidden = !selected.has(i);
      const zone = player.zoneIdsByTeam[player.team][frame] || '—';
      if (badge.textContent !== zone) badge.textContent = zone;
    });
  }

  function updateZoneTable() {
    if (!D.zoneAnalysis.available) return;
    const team = D.players[focus].team;
    const indices = D.players.map((_, i) => i).filter((i) => selected.has(i));
    const players = indices.map((i) => D.players[i]);
    const summaries = players.map((player) => player.zoneStatsByTeam[team]);
    const zones = D.zoneAnalysis.zones;
    const sum = (id, key) => summaries.reduce((total, stats) => total + stats[id][key], 0);
    const tracked = zones.reduce((total, zone) => total + sum(zone.id, 'seconds'), 0);
    const boostAvailable = players.length && players.every((player) => player.zoneBoostAvailable);
    $('zonePerspective').textContent = team === 0 ? 'Blue perspective' : 'Orange perspective';
    const rows = zones.map(({ id, name }) => {
      const row = document.createElement('tr');
      const active = heatZones.has(id);
      row.classList.toggle('zone-selected', active);
      const heading = document.createElement('th');
      heading.scope = 'row';
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = id;
      button.setAttribute('aria-label', name + ' (' + id + ')');
      button.setAttribute('aria-pressed', active);
      button.title = name;
      button.onclick = () => setHeatZone(id, !heatZones.has(id));
      heading.append(button);
      row.append(heading);
      const seconds = sum(id, 'seconds');
      const speedSeconds = sum(id, 'speedSeconds');
      const values = [
        seconds.toFixed(1),
        tracked ? (100 * seconds / tracked).toFixed(1) + '%' : '—',
        speedSeconds ? num(sum(id, 'speedIntegral') / speedSeconds) : '—',
        num(sum(id, 'touches')),
        boostAvailable ? sum(id, 'boostUsed').toFixed(1) : '—',
      ];
      for (const value of values) {
        const cell = document.createElement('td');
        cell.textContent = value;
        row.append(cell);
      }
      return row;
    });
    $('zoneRows').replaceChildren(...rows);
    updateZoneComparison(indices, summaries, zones);
  }

  function updateZoneComparison(indices, summaries, zones) {
    $('zoneComparison').hidden = indices.length === 0;
    const headings = ['Zone', ...indices.map((i) => D.players[i].name)].map((label, i) => {
      const heading = document.createElement('th');
      heading.scope = 'col';
      heading.textContent = label;
      if (i) heading.style.color = profiles[indices[i - 1]].css;
      return heading;
    });
    $('zonePlayerHeaders').replaceChildren(...headings);
    const totals = summaries.map((stats) => zones.reduce((total, { id }) => total + stats[id].seconds, 0));
    const rows = zones.map(({ id, name }) => {
      const row = document.createElement('tr');
      const heading = document.createElement('th');
      heading.scope = 'row';
      heading.textContent = id;
      heading.title = name;
      row.append(heading);
      summaries.forEach((stats, i) => {
        const seconds = stats[id].seconds;
        const cell = document.createElement('td');
        cell.textContent = totals[i] ? (100 * seconds / totals[i]).toFixed(1) + '%' : '—';
        cell.title = seconds.toFixed(1) + ' seconds';
        row.append(cell);
      });
      return row;
    });
    $('zonePlayerRows').replaceChildren(...rows);
  }

  function setHeatZone(id, checked) {
    if (checked) heatZones.add(id);
    else heatZones.delete(id);
    syncZoneFilter();
    refreshHeat();
  }

  function syncZoneFilter() {
    const count = heatZones.size;
    $('zoneFilterSummary').textContent =
      count === 0 ? 'All zones' :
      count === 1 ? heatZones.values().next().value :
      count + ' zones selected';
    for (const checkbox of $('zoneChoices').querySelectorAll('input')) {
      checkbox.checked = heatZones.has(checkbox.value);
    }
    for (const button of $('zoneRows').querySelectorAll('button')) {
      const active = heatZones.has(button.textContent);
      button.setAttribute('aria-pressed', active);
      button.closest('tr').classList.toggle('zone-selected', active);
    }
  }

  function setRangeLabels() {
    $('custom').hidden = $('scope').value !== 'custom';
    $('startLabel').textContent = fmt(+$('start').value);
    $('endLabel').textContent = fmt(+$('end').value);
  }

  function clearReplay() {
    pause();
    D = null;
    inspectedEvent = eventStop = null;
    eventConsole.reset();
    zoneBadges = [];
    profiles.length = 0;
    heatCache.clear();
    heatViews = [];
    syncComparisonPanels([]);
    heatZones.clear();
    zoneFilter.open = false;
    $('replayView').hidden = true;
    for (const id of [
      'players',
      'focus',
      'goalMarkers',
      'goalList',
      'metrics',
      'bands',
      'live',
      'zoneRows',
      'zoneChoices',
      'zonePlayerHeaders',
      'zonePlayerRows',
    ]) {
      $(id).replaceChildren();
    }
    ctx.clearRect(0, 0, W, H);
  }

  function showReplay(replay, file) {
    D = replay;
    N = D.times.length;
    end = D.times[N - 1];
    focus = D.meta.defaultPlayer;
    const opponent = D.players.findIndex(
      (player) => player.team !== D.players[focus].team,
    );
  const second = opponent >= 0
      ? opponent
      : D.players.findIndex((_, index) => index !== focus);
    
    selected = new Set(second >= 0 ? [focus, second] : [focus]);
    t = frame = lastHeat = 0;
    heatDirty = true;

    const view = $('replayView');
    view.reset();
    loadPlayerProfiles();
    eventConsole.load(D);
    const { available, zones } = D.zoneAnalysis;
    for (const id of ['zoneTable', 'zoneGridControl', 'zoneFilterControl', 'zoneBadgeNote']) {
      $(id).hidden = !available;
    }
    $('zoneComparison').hidden = !available;
    if (available) {
      for (const zone of zones) {
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.value = zone.id;
        check.onchange = () => setHeatZone(zone.id, check.checked);
        const label = document.createElement('label');
        label.append(check, zone.id + ' · ' + zone.name);
        $('zoneChoices').append(label);
      }
    }
    $('zonePerspective').textContent = '';
    $('zoneNote').textContent = available
      ? 'Full-match active play for the selected players. Touches use player position. A full boost tank is 100 units.'
      : 'Tactical zones require replay metadata that confirms standard Soccar geometry.';
    $('matchTitle').textContent = D.meta.title || file;
    $('matchMeta').textContent = [
      displayDate(D.meta.date),
      D.meta.match,
      N.toLocaleString() + ' frames',
      D.replaySource === 'sample' ? 'Sample replay' : null,
    ]
      .filter(Boolean)
      .join(' · ');
    $('finalBlue').textContent = 'BLUE ' + D.meta.blue;
    $('finalOrange').textContent = D.meta.orange + ' ORANGE';
    $('seek').max = end;
    $('start').max = $('end').max = end;
    $('end').value = end;
    const hasActive = D.state.includes('active');
    $('active').checked = $('skip').checked = hasActive;
    $('active').disabled = $('skip').disabled = !hasActive;
    setRangeLabels();

    D.players.forEach((player, i) => {
      const label = document.createElement('label');
      label.className = 'player';
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.id = 'p' + i;
      check.checked = selected.has(i);
      check.onchange = () => {
        if (check.checked) selected.add(i);
        else selected.delete(i);
        updateZoneTable();
        refreshHeat();
      };
      const name = document.createElement('span');
      name.textContent = player.name;
      name.className = 'player-name';
      name.style.color = profiles[i].css;
      const trailKey = document.createElement('span');
      trailKey.className = 'player-trail-key';
      trailKey.style.borderTopStyle = profiles[i].lineStyle;
      trailKey.setAttribute('aria-hidden', 'true');
      const badge = document.createElement('span');
      badge.className = 'player-zone';
      badge.hidden = true;
      zoneBadges.push(badge);
      label.append(check, trailKey, name, badge);
      const card = document.createElement('div');
      card.className = 'player-card';
      card.style.setProperty('--player-color', profiles[i].css);
      const appearance = document.createElement('div');
      appearance.className = 'player-appearance';
      const visible = document.createElement('input');
      visible.type = 'checkbox';
      visible.checked = true;
      visible.setAttribute('aria-label', 'Show ' + player.name);
      visible.oninput = () => {
        profiles[i].visible = visible.checked;
        refreshHeat();
      };
      const visibilityLabel = document.createElement('label');
      visibilityLabel.append(visible, ' Visible');
      const opacity = document.createElement('input');
      opacity.type = 'range';
      opacity.min = 0;
      opacity.max = 100;
      opacity.value = 100;
      opacity.setAttribute('aria-label', player.name + ' opacity');
      opacity.oninput = () => {
        profiles[i].opacity = +opacity.value / 100;
        refreshHeat();
      };
      const opacityLabel = document.createElement('label');
      opacityLabel.append('Opacity', opacity);
      appearance.append(visibilityLabel, opacityLabel);
      card.append(label, appearance);
      $('players').append(card);

      const option = new Option(player.name, i);
      option.style.color = profiles[i].css;
      $('focus').append(option);
    });
    $('focus').value = focus;
    $('focusedOnly').textContent = D.players[focus].name + ' only';

    for (const goal of D.goals) {
      const time = D.times[goal.frame];
      const summary = `${fmt(time)} · ${goal.blue}:${goal.orange}`;
      const jump = document.createElement('button');
      jump.type = 'button';
      jump.textContent = summary;
      jump.style.color = colors[goal.team];
      jump.onclick = () => seek(time);
      $('goalList').append(jump);
    }
    if (!D.goals.length) $('goalList').textContent = 'No goals recorded.';
    stats();
    updateZoneTable();
    syncZoneFilter();
    update();
    view.hidden = false;
  }

  $('focus').onchange = () => {
    focus = +$('focus').value;
    stats();
    updateZoneTable();
    refreshHeat();
  };
  $('zoneGrid').onchange = draw;
  $('heatMode').oninput = () => {
    expandedView = null;
    refreshHeat();
  };
  $('resetArena').onclick = () => {
    const previous = comparisonPanels.get(expandedView);
    setArenaView(null);
    draw();
    previous?.expand.focus();
  };
  for (const id of ['heatOpacity', 'trailDuration', 'trail', 'pads', 'labels']) {
    $(id).oninput = draw;
  }
  $('allHeatZones').onclick = () => {
    heatZones.clear();
    syncZoneFilter();
    refreshHeat();
  };
  document.addEventListener('pointerdown', (event) => {
    if (zoneFilter.open && !zoneFilter.contains(event.target)) zoneFilter.open = false;
  });
  $('all').onclick = () => setSelected(D.players.map((_, i) => i));
  $('clear').onclick = () => setSelected([]);
  $('focusedOnly').onclick = () => setSelected([D.meta.defaultPlayer]);
  $('seek').oninput = () => seek(+$('seek').value);
  $('play').onclick = togglePlayback;
  $('back').onclick = () => seek(t - 5);
  $('forward').onclick = () => seek(t + 5);
  for (const id of [
    'layer',
    'scope',
    'active',
    'flip',
    'heatScale',
    'heatSmoothing',
    'playerFocus',
    'start',
    'end',
  ]) {
    $(id).oninput = () => {
      if (id === 'start' && +$('start').value > +$('end').value)
        $('end').value = $('start').value;
      if (id === 'end' && +$('end').value < +$('start').value)
        $('start').value = $('end').value;
      setRangeLabels();
      refreshHeat();
    };
  }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && zoneFilter.open) {
      zoneFilter.open = false;
      $('zoneFilterToggle').focus();
      return;
    }
    if (
      !D ||
      event.target.closest?.(
        'input, select, button, summary, textarea, .event-console, [contenteditable]'
      )
    )
      return;
    if (event.code === 'Space') {
      event.preventDefault();
      togglePlayback();
    }
    if (event.key === 'ArrowLeft') seek(t - 5);
    if (event.key === 'ArrowRight') seek(t + 5);
  });

  const replayFile = $('replayFile');
  const replayLibrary = $('replayLibrary');
  let listing = null;
  let analysisRequest = null;

  function setStatus(message, error = false) {
    const status = $('libraryStatus');
    status.textContent = message;
    status.toggleAttribute('data-error', error);
  }

  async function request(url, options) {
    const response = await fetch(url, options);
    const payload = await response.json();
    if (!response.ok)
      throw new Error(
        payload.error || 'The replay service could not complete the request.'
      );
    return payload;
  }

  function displayDate(date) {
    return typeof date === 'string'
      ? /^\d{4}-\d{2}-\d{2}/.exec(date)?.[0]
      : undefined;
  }

  async function openReplay(file, url, { sample = false, ...options } = {}) {
    analysisRequest?.abort();
    clearReplay();
    const controller = new AbortController();
    analysisRequest = controller;
    setStatus(sample ? `Analyzing sample replay ${file}…` : `Analyzing ${file}…`);
    try {
      const replay = await request(url, {
        ...options,
        signal: controller.signal,
      });
      if (analysisRequest !== controller) return;
      showReplay(replay, file);
      setStatus(sample ? 'Sample replay loaded.' : 'Replay loaded.');
    } catch (error) {
      if (analysisRequest !== controller) return;
      clearReplay();
      replayFile.value = '';
      setStatus(error.message, true);
    } finally {
      if (analysisRequest === controller) analysisRequest = null;
    }
  }

  function loadReplay() {
    const file = replayFile.value;
    const library = replayLibrary.value;
    const sample = library === 'sample';
    if (file) {
      const query = new URLSearchParams({ file, library, revision: listing.revision });
      return openReplay(file, '/api/analyze?' + query, { sample });
    }
    analysisRequest?.abort();
    analysisRequest = null;
    clearReplay();
    setStatus(sample ? 'Select a sample replay to load its analysis.' : 'Select a replay to load its analysis.');
  }

  async function scanFolder({ choose = false, refresh = false } = {}) {
    const chooseButton = $('chooseFolder');
    const refreshButton = $('refreshFolder');
    const uploadButton = $('uploadReplay');
    const library = replayLibrary.value;
    const sample = library === 'sample';
    chooseButton.hidden = uploadButton.hidden = sample;
    replayLibrary.disabled = chooseButton.disabled = refreshButton.disabled = uploadButton.disabled = replayFile.disabled = true;
    try {
      if (choose) {
        setStatus('Choose a folder in the Windows dialog.');
        const { changed } = await request('/api/folder', { method: 'POST' });
        if (!changed) {
          setStatus(D ? 'Replay loaded.' : 'Folder selection canceled.');
          return;
        }
      }
      const previous = refresh ? replayFile.value : '';
      const keepUpload = refresh && !previous && D?.replaySource === 'upload';
      if (!keepUpload) {
        analysisRequest?.abort();
        analysisRequest = null;
        clearReplay();
      }
      listing = null;
      replayFile.replaceChildren(new Option('Scanning…', ''));
      setStatus(sample ? 'Scanning sample replays…' : 'Scanning for replay files…');

      listing = await request('/api/list?' + new URLSearchParams({ library }));
      const hosted = listing.personalAvailable === false;
      replayLibrary.closest('label').hidden = hosted;
      $('hostedReplayNote').hidden = !hosted;
      $('folderPath').textContent = sample ? '' : listing.folder || '';
      $('folderPath').hidden = sample || !listing.folder;
      replayFile.replaceChildren(
        new Option(
          listing.files.length ? 'Select a replay' : sample ? 'No sample replays available' : 'No replays available',
          ''
        )
      );
      for (const file of listing.files) {
        const date =
          displayDate(file.date) ||
          new Date(file.modified * 1000).toLocaleDateString();
        const label = file.title
          ? `${file.title} · ${date} · ${file.name}`
          : `${file.name} · ${date}`;
        replayFile.append(new Option(label, file.name));
      }
      if (keepUpload)
        setStatus('Replay loaded.');
      else if (sample && !listing.files.length)
        setStatus('No sample replays yet. Copy .replay files into data/samples/ and click Refresh.');
      else if (!sample && !listing.folder)
        setStatus('Choose a local folder or upload a Rocket League replay.');
      else if (!listing.files.length)
        setStatus('No .replay files found in this folder.');
      else if (
        previous &&
        listing.files.some((file) => file.name === previous)
      ) {
        replayFile.value = previous;
        void loadReplay();
      } else {
        setStatus(sample ? 'Select a sample replay to load its analysis.' : 'Select a replay to load its analysis.');
      }
    } catch (error) {
      if (!listing) {
        replayFile.replaceChildren(new Option('Replay list unavailable', ''));
        $('folderPath').hidden = true;
      }
      setStatus(error.message, true);
    } finally {
      replayLibrary.disabled = false;
      chooseButton.disabled = false;
      uploadButton.disabled = false;
      refreshButton.disabled = !sample && !listing?.folder && !$('folderPath').textContent;
      replayFile.disabled = !listing?.files.length;
    }
  }

  $('chooseFolder').onclick = () => scanFolder({ choose: true });
  $('refreshFolder').onclick = () => scanFolder({ refresh: true });
  replayLibrary.onchange = () => scanFolder();
  const replayUpload = $('replayUpload');
  $('uploadReplay').onclick = () => replayUpload.click();
  replayUpload.onchange = () => {
    const file = replayUpload.files[0];
    replayUpload.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.replay')) {
      setStatus('Choose a Rocket League .replay file.', true);
      return;
    }
    replayFile.value = '';
    void openReplay(file.name, '/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
  };
  replayFile.onchange = loadReplay;
  void scanFolder();
})();
