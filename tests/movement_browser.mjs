import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const tempParent = await realpath(tmpdir());
const temp = await mkdtemp(join(tempParent, 'movement-browser-'));
const directory = join(temp, 'demos');
const samples = join(temp, 'samples');
const profile = join(temp, 'chrome');
const secondReplay = process.env.MOVEMENT_SECOND_REPLAY;
const thirdReplay = process.env.MOVEMENT_THIRD_REPLAY;
let server;
let browser;
let socket;
let nextId = 0;
const pending = new Map();
const browserErrors = [];

async function waitFor(check, label) {
  const deadline = Date.now() + 25_000;
  do {
    const value = await check();
    if (value) return value;
    await delay(80);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + label);
}

function command(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const { result, exceptionDetails } = await command('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true,
  });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
  return result.value;
}

const lookup = (id) => `document.getElementById(${JSON.stringify(id)})`;
const read = (id) => evaluate(lookup(id) + '.textContent');
const click = (id) => evaluate(lookup(id) + '.click()');
const set = (id, value, event = 'change') => evaluate(`
  ${lookup(id)}.value = ${JSON.stringify(value)};
  ${lookup(id)}.dispatchEvent(new Event(${JSON.stringify(event)}));
`);
const load = async (name) => {
  const sample = await evaluate(lookup('replayLibrary') + '.value') === 'sample';
  await set('replayFile', name);
  await waitFor(async () => (await read('libraryStatus')) === (sample ? 'Sample replay loaded.' : 'Replay loaded.'), 'replay load');
};
const picture = () => evaluate(lookup('pitch') + '.toDataURL()');
const zoneRows = () => evaluate("document.querySelectorAll('#zoneRows tr').length");
const currentZones = () => evaluate("Array.from(document.querySelectorAll('.player-zone:not([hidden])'), node => node.textContent)");
const filteredZones = () => evaluate("Array.from(document.querySelectorAll('#zoneChoices input:checked'), input => input.value)");
const highlightedZones = () => evaluate("Array.from(document.querySelectorAll('.zone-selected button'), button => button.textContent)");
const panelImages = () => evaluate("Array.from(document.querySelectorAll('#heatPanels canvas'), canvas => canvas.toDataURL())");
const panelKeys = () => evaluate("Array.from(document.querySelectorAll('#heatPanels article'), panel => panel.dataset.view)");
const arenaPlots = () => evaluate(
  "Array.from(document.querySelectorAll('#arenaExplorer canvas')).filter(canvas => canvas.getClientRects().length).map(canvas => canvas.id || canvas.closest('[data-view]').dataset.view)"
);
const toggleZoneRow = (zone) => evaluate(
  `Array.from(document.querySelectorAll('#zoneRows button')).find(button => button.textContent === ${JSON.stringify(zone)}).click()`
);
const toggleZoneCheckbox = (zone) => evaluate(
  `Array.from(document.querySelectorAll('#zoneChoices input')).find(input => input.value === ${JSON.stringify(zone)}).click()`
);
const heatSamples = async () => Number(/([\d,]+) samples/.exec(await read('heatInfo'))[1].replaceAll(',', ''));
const feedIds = () => evaluate("Array.from(document.querySelectorAll('#eventRows button'), row => row.dataset.eventId)");
const markers = (id) => evaluate(lookup(id) + ".querySelectorAll('button').length");
const replayNames = () => evaluate("Array.from(document.querySelectorAll('#replayFile option'), option => option.value).filter(Boolean)");

async function scanLibrary(mode) {
  if (mode) await set('replayLibrary', mode);
  else await click('refreshFolder');
  await waitFor(() => evaluate("!document.getElementById('replayLibrary').disabled"), 'library scan');
}

async function assertReplayReset(playerCount) {
  assert.equal(await evaluate(lookup('seek') + '.value'), '0');
  assert.equal(await read('blueScore'), '0');
  assert.equal(await read('orangeScore'), '0');
  assert.match(await read('play'), /Play/);
  assert.equal(await evaluate(lookup('heatMode') + '.value'), 'combined');
  assert.equal(await evaluate(lookup('layer') + '.value'), 'density');
  assert.deepEqual(await filteredZones(), []);
  assert.equal(await evaluate("document.querySelectorAll('.player-card').length"), playerCount);
  assert.equal(await evaluate("document.querySelectorAll('.player-zone:not([hidden])').length"), Math.min(2, playerCount));
  assert.equal(await evaluate(lookup('eventContext') + '.hidden'), true);
  assert.ok(await evaluate("Array.from(document.querySelectorAll('#eventRows button')).every(row => Number(row.dataset.timestamp) === 0)"));
  assert.match(await read('metrics'), /Average speed/);
}

async function testEventConsole() {
  const seekTo = (time) => set('seek', String(time), 'input');
  const stop = await evaluate('Number(' + lookup('seek') + '.max)');
  assert.equal(await evaluate(lookup('eventTelemetry') + '.checked'), false);
  assert.ok(await markers('eventMarkers') <= 36);
  assert.match(await read('eventCoverage'), /off-target shot attempts/);
  await seekTo(Math.floor(stop * 100) / 100);
  const all = await feedIds();
  assert.ok(all.length > 400);
  assert.equal(new Set(all).size, all.length);
  assert.equal(await evaluate("document.querySelectorAll('#eventRows .telemetry').length"), 0);
  await seekTo(25);
  const early = await feedIds();
  assert.ok(early.length < all.length);
  assert.deepEqual(early, all.slice(0, early.length));
  await seekTo(Math.floor(stop * 100) / 100);
  assert.deepEqual(await feedIds(), all);

  await click('eventTelemetry');
  assert.ok(await evaluate("document.querySelectorAll('#eventRows .telemetry').length") > 1000);
  assert.ok(await markers('eventMarkers') <= 36);
  await click('eventTelemetry');
  await click('eventMinor');
  assert.equal((await feedIds()).length, 30);
  await click('eventMajor');
  assert.deepEqual(await feedIds(), []);
  assert.equal(await markers('goalMarkers'), 0);
  assert.equal(await markers('eventMarkers'), 0);
  await click('eventMajor');
  await set('eventCategory', 'scoring');
  await set('eventTeam', '1');
  assert.equal(await markers('goalMarkers'), 6);
  assert.deepEqual(await evaluate("Array.from(new Set(Array.from(document.querySelectorAll('#eventRows button'), row => row.dataset.team)))"), ['1']);
  await set('eventTeam', '');
  const scoringCount = (await feedIds()).length;
  await set('eventPlayer', '0');
  const filtered = await feedIds();
  assert.ok(filtered.length > 0 && filtered.length < scoringCount);
  assert.equal(await evaluate("new Set(Array.from(document.querySelectorAll('#eventRows .event-identity'), name => name.textContent)).size"), 1);
  await set('eventPlayer', '');

  const goalTime = await evaluate("Number(document.querySelector('#eventRows [data-event-type=goal]').dataset.timestamp)");
  await seekTo(goalTime - 0.18);
  await set('rate', '4×');
  await click('play');
  await waitFor(() => evaluate("document.querySelector('#eventRows [data-event-type=goal]') !== null"), 'goal revealed during playback');
  await evaluate("document.querySelector('#eventRows [data-event-type=goal]').click()");
  assert.match(await read('play'), /Play/);
  assert.ok(Math.abs(await evaluate('Number(' + lookup('seek') + '.value)') - goalTime) < 0.011);
  assert.match(await read('eventContext'), /Goal.*Ball XYZ.*Event XYZ/);
  assert.equal(await evaluate("document.querySelector('#eventRows [aria-pressed=true]').dataset.eventType"), 'goal');
  const highlighted = await picture();
  await seekTo(goalTime);
  assert.equal(await evaluate(lookup('eventContext') + '.hidden'), true);
  await evaluate("document.querySelector('#goalMarkers button').click()");
  assert.equal(await picture(), highlighted);
  await click('eventNext');
  assert.notEqual(await evaluate("document.querySelector('#eventRows [aria-pressed=true]').dataset.eventType"), 'goal');
  await click('eventPrevious');
  assert.equal(await evaluate("document.querySelector('#eventRows [aria-pressed=true]').dataset.eventType"), 'goal');

  await set('eventBefore', '1');
  await set('eventAfter', '1');
  await click('eventReplay');
  await waitFor(async () => /Play/.test(await read('play')), 'event window stops');
  assert.ok(Math.abs(await evaluate('Number(' + lookup('seek') + '.value)') - goalTime - 1) < 0.011);
  assert.match(await read('eventContext'), /Goal/);

  await set('eventCategory', '');
  await click('eventMinor');
  await click('eventAutoScroll');
  assert.equal(await evaluate(lookup('eventAutoScroll') + '.checked'), false);
  await seekTo(0);
  await seekTo(Math.floor(stop * 100) / 100);
  assert.equal(await evaluate("document.querySelector('.event-feed').scrollTop"), 0);
  await click('eventAutoScroll');
  assert.ok(await evaluate("document.querySelector('.event-feed').scrollTop") > 0);
  await evaluate("document.querySelector('#eventConsole > summary').click()");
  assert.equal(await evaluate("document.querySelector('.event-feed').getClientRects().length"), 0);
  await evaluate("document.querySelector('#eventConsole > summary').click()");
  await set('rate', '1×');
  await seekTo(0);
}

async function testBundledReplay(personalName, personalSource, samplePlayers) {
  await load(personalName);
  const players = await evaluate("document.querySelectorAll('.player-card').length");
  assert.ok(players >= 2);
  await assertReplayReset(players);
  assert.doesNotMatch(await read('matchMeta'), /Sample replay/);
  await set('scope', 'full', 'input');
  assert.ok(await heatSamples() > 0);
  await click('all');
  await set('heatMode', 'individual', 'input');
  assert.equal((await arenaPlots()).length, players);
  await set('heatMode', 'team', 'input');
  assert.deepEqual(await arenaPlots(), ['team-0', 'team-1']);
  await evaluate("document.querySelector('#goalMarkers button').click()");
  assert.match(await read('eventContext'), /Goal/);
  assert.ok((await feedIds()).length > 0);

  await command('DOM.enable');
  const { root } = await command('DOM.getDocument');
  const { nodeId } = await command('DOM.querySelector', { nodeId: root.nodeId, selector: '#replayUpload' });
  await command('DOM.setFileInputFiles', { nodeId, files: [personalSource] });
  await waitFor(async () => (await read('libraryStatus')) === 'Replay loaded.' &&
    await evaluate(lookup('replayFile') + '.value') === '', 'bundled replay upload');
  await assertReplayReset(players);

  await scanLibrary('sample');
  assert.deepEqual(await replayNames(), ['renamed-sample.replay']);
  await load('renamed-sample.replay');
  await assertReplayReset(samplePlayers);
  assert.match(await read('matchMeta'), /Sample replay/);
}

async function testPrivateReplay(personalSource) {
  await load('private.replay');
  await assertReplayReset(6);
  assert.doesNotMatch(await read('matchMeta'), /Sample replay/);
  const defaultScope = await evaluate(lookup('scope') + '.value');
  await testEventConsole();
  assert.equal(await evaluate(lookup('scope') + '.value'), defaultScope);
  await set('scope', 'full', 'input');
  assert.equal(await zoneRows(), 12);
  assert.equal(await read('zonePerspective'), 'Orange perspective');
  assert.equal((await currentZones()).length, 1);
  const originalZone = (await currentZones())[0];
  assert.match(originalZone, /^(D|HM|EM|A)-[LMR]$/);
  assert.equal(await evaluate("document.querySelectorAll('#goalMarkers button').length"), 7);
  const totalPercent = await evaluate(
    "Array.from(document.querySelectorAll('#zoneRows td:nth-child(3)'), cell => parseFloat(cell.textContent)).reduce((a, b) => a + b)"
  );
  assert.ok(Math.abs(totalPercent - 100) <= 0.6);

  const original = await picture();
  await click('zoneGrid');
  assert.notEqual(await picture(), original);
  await click('zoneGrid');
  assert.equal(await picture(), original);

  const unfiltered = await read('heatInfo');
  assert.match(unfiltered, /[1-9][\d,]* samples/);
  await toggleZoneRow('EM-M');
  assert.deepEqual(await filteredZones(), ['EM-M']);
  assert.deepEqual(await highlightedZones(), ['EM-M']);
  const middleSamples = await heatSamples();
  await click('zoneFilterToggle');
  await toggleZoneCheckbox('D-L');
  assert.equal(await evaluate(lookup('zoneFilter') + '.open'), true);
  assert.equal(await read('zoneFilterSummary'), '2 zones selected');
  assert.deepEqual(await filteredZones(), ['D-L', 'EM-M']);
  assert.deepEqual(await highlightedZones(), ['D-L', 'EM-M']);
  const combinedSamples = await heatSamples();
  const filtered = await picture();
  assert.notEqual(filtered, original);
  assert.notEqual(await read('heatInfo'), unfiltered);
  await toggleZoneRow('EM-M');
  const defenceSamples = await heatSamples();
  assert.ok(middleSamples > 0 && defenceSamples > 0);
  assert.equal(combinedSamples, middleSamples + defenceSamples);
  assert.deepEqual(await filteredZones(), ['D-L']);
  await click('allHeatZones');
  assert.deepEqual(await highlightedZones(), []);
  assert.equal(await read('zoneFilterSummary'), 'All zones');
  assert.equal(await picture(), original);
  await toggleZoneCheckbox('EM-M');
  await toggleZoneCheckbox('D-L');
  await click('zoneFilterToggle');
  await click('flip');
  assert.notEqual(await picture(), filtered);
  await click('flip');
  assert.equal(await picture(), filtered);

  const layers = new Set();
  for (const layer of ['density', 'speed', 'aerial', 'boost', 'none']) {
    await set('layer', layer, 'input');
    layers.add(await picture());
  }
  assert.ok(layers.size >= 4);
  await set('layer', 'density', 'input');

  await set('focus', '0');
  assert.equal(await read('zonePerspective'), 'Blue perspective');
  assert.deepEqual(await currentZones(), [originalZone]);
  await click('all');
  assert.equal((await currentZones()).length, 6);
  await evaluate("document.querySelector('#goalList button:last-child').click()");
  assert.equal(await read('orangeScore'), '6');
  assert.notDeepEqual(await currentZones(), Array(6).fill(originalZone));
  await click('play');
  await waitFor(async () => (await read('phase')) === 'Active play', 'playback skip to active');
  await click('play');
  await set('scope', 'custom', 'input');
  await set('start', '9', 'input');
  await set('end', '22', 'input');
  assert.match(await read('heatInfo'), /^0:09.*0:22/);

  await click('allHeatZones');
  await set('scope', 'full', 'input');
  await set('seek', '80', 'input');
  const identity = () => evaluate("Array.from(document.querySelectorAll('.player-name'), name => getComputedStyle(name).color)");
  const originalColors = await identity();
  assert.equal(new Set(originalColors).size, 6);
  await set('heatMode', 'individual', 'input');
  await set('heatScale', 'absolute', 'input');
  assert.equal(await read('high'), '1 player-s / cell');
  await click('clear');
  assert.deepEqual(await arenaPlots(), []);
  assert.equal(await evaluate(lookup('heatComparisonEmpty') + '.getClientRects().length'), 1);
  let firstPanel;
  for (let i = 0; i < 6; i++) {
    await click('p' + i);
    const count = i + 1;
    if (![1, 2, 3, 6].includes(count)) continue;
    const images = await panelImages();
    assert.equal(images.length, count);
    assert.deepEqual(await arenaPlots(), await panelKeys());
    assert.equal(new Set(images).size, count);
    firstPanel ??= images[0];
    assert.equal(images[0], firstPanel);
    assert.equal(await evaluate("document.querySelectorAll('#zonePlayerHeaders th').length"), count + 1);
    assert.equal(await evaluate("document.querySelectorAll('#zonePlayerRows tr').length"), 12);
    await set('heatOpacity', '0', 'input');
    const withoutHeat = await panelImages();
    images.forEach((image, panel) => assert.notEqual(image, withoutHeat[panel]));
    await set('heatOpacity', '78', 'input');
    await set('heatMode', 'combined', 'input');
    assert.deepEqual(await arenaPlots(), ['pitch']);
    const combined = await picture();
    await set('heatOpacity', '0', 'input');
    assert.notEqual(await picture(), combined);
    await set('heatOpacity', '78', 'input');
    await set('heatMode', 'team', 'input');
    assert.equal((await panelKeys()).length, count > 3 ? 2 : 1);
    assert.deepEqual(await arenaPlots(), await panelKeys());
    await set('heatMode', 'individual', 'input');
  }
  assert.deepEqual(await identity(), originalColors);
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.player-trail-key'), key => getComputedStyle(key).borderTopStyle)"), ['solid', 'dashed', 'dotted', 'solid', 'dashed', 'dotted']);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#playerProfile .value')).color"), originalColors[0]);

  const absolute = await panelImages();
  await set('heatScale', 'relative', 'input');
  const relative = await panelImages();
  assert.notDeepEqual(relative, absolute);
  await set('heatSmoothing', '0', 'input');
  assert.notDeepEqual(await panelImages(), relative);
  await set('heatSmoothing', '4', 'input');
  await evaluate("document.querySelector('#players .player-appearance input[type=range]').value = 10; document.querySelector('#players .player-appearance input[type=range]').dispatchEvent(new Event('input'))");
  const dimmed = await panelImages();
  assert.notEqual(dimmed[0], relative[0]);
  assert.deepEqual(dimmed.slice(1), relative.slice(1));
  await evaluate("document.querySelector('#players .player-appearance input[type=checkbox]').click()");
  assert.deepEqual(await panelKeys(), ['player-1', 'player-2', 'player-3', 'player-4', 'player-5']);
  await evaluate("document.querySelector('#players .player-appearance input[type=checkbox]').click()");

  await evaluate("document.querySelector('[data-view=player-1] button').click()");
  assert.deepEqual(await arenaPlots(), ['pitch']);
  assert.equal(await read('arenaHeading'), await evaluate("document.querySelector('[data-view=player-1] h3').textContent"));
  assert.equal(await evaluate("document.querySelector('[data-view=player-1] button').getAttribute('aria-pressed')"), 'true');
  const expandedImage = await picture();
  const comparisonBeforeSeek = await panelImages();
  await set('seek', '90', 'input');
  assert.notEqual(await picture(), expandedImage);
  await click('resetArena');
  assert.equal(await read('arenaHeading'), 'Arena explorer');
  assert.deepEqual(await arenaPlots(), await panelKeys());
  assert.notDeepEqual(await panelImages(), comparisonBeforeSeek);

  await set('heatMode', 'team', 'input');
  assert.deepEqual(await panelKeys(), ['team-0', 'team-1']);
  assert.deepEqual(await arenaPlots(), ['team-0', 'team-1']);
  assert.equal(new Set(await panelImages()).size, 2);
  await set('layer', 'none', 'input');
  const shortTrails = await panelImages();
  await set('trailDuration', '20', 'input');
  assert.notDeepEqual(await panelImages(), shortTrails);
  const longTrails = await panelImages();
  await click('playerFocus');
  assert.notDeepEqual(await panelImages(), longTrails);
  await set('layer', 'density', 'input');
  await set('heatMode', 'individual', 'input');

  if (secondReplay) {
    await load('duel.replay');
    assert.equal(await zoneRows(), 12);
    assert.deepEqual(await filteredZones(), []);
    assert.equal(await evaluate(lookup('scope') + '.value'), defaultScope);
    assert.equal(await evaluate(lookup('seek') + '.value'), '0');
    assert.equal(await read('orangeScore'), '0');
    assert.equal(await evaluate("document.querySelectorAll('.player-card').length"), 2);
    assert.equal((await currentZones()).length, 1);
    await set('scope', 'full', 'input');
    assert.match(await read('heatInfo'), /[1-9][\d,]* samples.*active only/);
    assert.deepEqual(await feedIds(), []);
    assert.equal(await markers('goalMarkers'), 4);
    assert.equal(await evaluate(lookup('eventPlayer') + '.options.length'), 3);
  }

  if (thirdReplay) {
    await load('doubles.replay');
    assert.equal(await evaluate(lookup('eventPlayer') + '.options.length'), 5);
    assert.equal(await markers('goalMarkers'), 5);
    await set('seek', '90', 'input');
    assert.ok((await feedIds()).length > 0);
    await set('heatMode', 'team', 'input');
    await click('all');
    assert.deepEqual(await arenaPlots(), ['team-0', 'team-1']);
  }

  await writeFile(join(directory, 'broken.replay'), 'invalid replay');
  await click('refreshFolder');
  await waitFor(() => evaluate("document.querySelector('#replayFile option[value=\"broken.replay\"]') !== null"), 'rescan');
  await set('replayFile', 'broken.replay');
  await waitFor(async () => (await read('libraryStatus')).includes('Could not analyze'), 'corrupt replay error');
  assert.equal(await evaluate(lookup('replayView') + '.hidden'), true);
  assert.equal(await read('uploadReplay'), 'Upload replay');
  await command('DOM.enable');
  const { root } = await command('DOM.getDocument');
  const { nodeId } = await command('DOM.querySelector', { nodeId: root.nodeId, selector: '#replayUpload' });
  await command('DOM.setFileInputFiles', { nodeId, files: [personalSource] });
  await waitFor(async () => (await read('libraryStatus')) === 'Replay loaded.', 'single-file upload');
  assert.equal(await evaluate(lookup('replayFile') + '.value'), '');
  assert.equal(await evaluate(lookup('scope') + '.value'), defaultScope);
  assert.equal(await zoneRows(), 12);
  assert.equal(await markers('goalMarkers'), 7);
  await set('seek', '90', 'input');
  assert.ok((await feedIds()).length > 0);
  assert.match(await read('heatInfo'), /[1-9][\d,]* samples/);
  await click('refreshFolder');
  await waitFor(() => evaluate("!document.getElementById('refreshFolder').disabled"), 'folder refresh after upload');
  assert.equal(await evaluate(lookup('replayView') + '.hidden'), false);
  assert.equal(await evaluate(lookup('seek') + '.value'), '90');
  await load('private.replay');
  assert.equal(await zoneRows(), 12);
  assert.deepEqual(await filteredZones(), []);
  assert.equal(await evaluate(lookup('heatMode') + '.value'), 'combined');
  assert.deepEqual(await panelKeys(), []);
  await set('seek', '90', 'input');
  await set('heatMode', 'team', 'input');
  await scanLibrary('sample');
  assert.equal(await evaluate(lookup('replayView') + '.hidden'), true);
  assert.deepEqual(await replayNames(), ['renamed-sample.replay']);
  await load('renamed-sample.replay');
  await assertReplayReset(secondReplay ? 2 : 6);
  assert.match(await read('matchMeta'), /Sample replay/);
}

try {
  await mkdir(directory);
  await mkdir(samples);
  const privateSource = join(project, 'fixtures', '77AAB18A4F05A3499133B4933AE5D8CA.replay');
  const hasPrivateReplay = (await stat(privateSource).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }))?.isFile();
  const bundledFolder = join(project, 'data', 'samples');
  const bundled = (await readdir(bundledFolder, { withFileTypes: true }))
    .filter((file) => file.isFile() && file.name.toLowerCase().endsWith('.replay'))
    .map((file) => join(bundledFolder, file.name)).sort();
  const personalSource = hasPrivateReplay ? privateSource : bundled[0];
  assert.ok(personalSource, 'A bundled or local replay is required.');
  const personalName = hasPrivateReplay ? 'private.replay' : 'personal.replay';
  await copyFile(personalSource, join(directory, personalName));
  if (secondReplay) await copyFile(secondReplay, join(directory, 'duel.replay'));
  if (thirdReplay) await copyFile(thirdReplay, join(directory, 'doubles.replay'));

  const launchServer = 'import sys; from pathlib import Path; import server; server.SAMPLE_DIRECTORY = Path(sys.argv.pop(1)); server.main()';
  const python = process.env.MOVEMENT_PYTHON || join(project, '.venv', 'Scripts', 'python.exe');
  server = spawn(python, [
    '-B', '-c', launchServer, samples, '--port', '0', '--directory', directory,
  ], { cwd: project, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  let url;
  server.stdout.on('data', (chunk) => { url ||= /http:\/\/127\.0\.0\.1:\d+\//.exec(chunk)?.[0]; });
  await waitFor(() => url || (server.exitCode !== null && assert.fail('The replay server exited.')), 'server startup');

  const chrome = process.env.MOVEMENT_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  browser = spawn(chrome, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  let startupError;
  browser.on('error', (error) => { startupError = error; });
  const port = await waitFor(async () => {
    if (startupError) throw startupError;
    try { return (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; }
    catch { return null; }
  }, 'Chrome startup');
  const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(tabs.find((tab) => tab.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') browserErrors.push(message.params);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const request of pending.values()) request.reject(new Error('Browser connection closed.'));
    pending.clear();
  });
  await command('Runtime.enable');
  await command('Page.navigate', { url });
  await waitFor(async () => (await read('libraryStatus')).includes('No sample replays yet'), 'empty sample library');
  assert.equal(await evaluate(lookup('chooseFolder') + '.hidden'), true);
  assert.deepEqual(await replayNames(), []);
  const sampleSource = secondReplay || (hasPrivateReplay ? privateSource : bundled[1] || bundled[0]);
  await copyFile(sampleSource, join(samples, 'test-sample.replay'));
  await copyFile(sampleSource, join(samples, 'remove-me.replay'));
  await scanLibrary();
  assert.deepEqual((await replayNames()).sort(), ['remove-me.replay', 'test-sample.replay']);
  await rename(join(samples, 'test-sample.replay'), join(samples, 'renamed-sample.replay'));
  await unlink(join(samples, 'remove-me.replay'));
  await scanLibrary();
  assert.deepEqual(await replayNames(), ['renamed-sample.replay']);
  await load('renamed-sample.replay');
  assert.match(await read('matchMeta'), /Sample replay/);
  const samplePlayers = await evaluate("document.querySelectorAll('.player-card').length");
  assert.ok(samplePlayers >= 2);
  await assertReplayReset(samplePlayers);
  await click('all');
  await set('heatMode', 'individual', 'input');
  await set('layer', 'speed', 'input');
  await evaluate("document.querySelector('#goalList button:last-child').click()");
  assert.ok((await feedIds()).length > 0);
  await scanLibrary('personal');
  assert.equal(await evaluate(lookup('replayView') + '.hidden'), true);
  assert.ok((await replayNames()).includes(personalName));

  if (hasPrivateReplay) {
    await testPrivateReplay(personalSource);
  } else {
    await testBundledReplay(personalName, personalSource, samplePlayers);
  }
  assert.equal(browserErrors.length, 0, JSON.stringify(browserErrors));
  console.log(hasPrivateReplay ? 'Movement browser regression passed with the private fixture.' : 'Movement browser smoke test passed with bundled samples.');
} finally {
  socket?.close();
  for (const child of [server, browser]) {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
  if (dirname(await realpath(temp)) === tempParent) {
    await rm(temp, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
  }
}
