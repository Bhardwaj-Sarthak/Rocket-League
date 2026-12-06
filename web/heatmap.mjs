export const GRID_WIDTH = 100;
export const GRID_HEIGHT = 125;
export const ABSOLUTE_SECONDS = 1;

const CELLS = GRID_WIDTH * GRID_HEIGHT;

export function collectPlayerHeat({
  samples, times, phases, zoneIds, zones, layer, activeOnly, maxSeconds,
  start, end, first, last, project,
}) {
  const occupancy = new Float64Array(CELLS);
  const speedIntegral = new Float64Array(CELLS);
  let seconds = 0;
  let count = 0;
  for (let i = first; i <= last; i++) {
    const sample = samples[i];
    if (!sample || (activeOnly && phases[i] !== 'active')) continue;
    if (zones.size && !zones.has(zoneIds?.[i])) continue;
    const [x, y, height, , speed, , boosting] = sample;
    if ((layer === 'aerial' && height < 100) ||
        (layer === 'boost' && !boosting) ||
        (layer === 'speed' && !Number.isFinite(speed))) continue;

    const duration = Math.min(
      maxSeconds, Math.min(end, times[i + 1] ?? end) - Math.max(start, times[i])
    );
    if (duration <= 0) continue;
    const [col, row] = project(x, y);
    if (col < 0 || col >= GRID_WIDTH || row < 0 || row >= GRID_HEIGHT) continue;
    const index = row * GRID_WIDTH + col;
    occupancy[index] += duration;
    speedIntegral[index] += duration * (speed ?? 0);
    seconds += duration;
    count++;
  }
  return { occupancy, speedIntegral, seconds, count };
}

function gaussianKernel(radius) {
  const sigma = Math.max(0.5, radius / 2);
  const weights = Array.from({ length: 2 * radius + 1 }, (_, i) =>
    Math.exp(-((i - radius) ** 2) / (2 * sigma ** 2))
  );
  const sum = weights.reduce((total, weight) => total + weight, 0);
  return weights.map((weight) => weight / sum);
}

function blur(values, kernel) {
  const horizontal = new Float64Array(CELLS);
  const result = new Float64Array(CELLS);
  const radius = (kernel.length - 1) / 2;
  for (let y = 0; y < GRID_HEIGHT; y++) {
    for (let x = 0; x < GRID_WIDTH; x++) {
      const index = y * GRID_WIDTH + x;
      for (let dx = Math.max(-radius, -x); dx <= Math.min(radius, GRID_WIDTH - 1 - x); dx++) {
        horizontal[index] += kernel[dx + radius] * values[index + dx];
      }
    }
  }
  for (let y = 0; y < GRID_HEIGHT; y++) {
    for (let x = 0; x < GRID_WIDTH; x++) {
      const index = y * GRID_WIDTH + x;
      for (let dy = Math.max(-radius, -y); dy <= Math.min(radius, GRID_HEIGHT - 1 - y); dy++) {
        result[index] += kernel[dy + radius] * horizontal[index + dy * GRID_WIDTH];
      }
    }
  }
  return result;
}

// Raw matrices are kept by replay player and filter. Smoothing never changes
// the cached samples, and colour, layer composition and opacity are later steps.
export class PlayerHeatCache {
  #players = new Map();
  #smoothed = new WeakMap();

  clear() {
    this.#players.clear();
    this.#smoothed = new WeakMap();
  }

  get(player, key, collect) {
    if (!this.#players.has(player)) this.#players.set(player, new Map());
    const entries = this.#players.get(player);
    const matrix = entries.get(key) ?? collect();
    entries.delete(key);
    entries.set(key, matrix);
    if (entries.size > 4) entries.delete(entries.keys().next().value);
    return matrix;
  }

  smooth(matrix, radius) {
    if (!radius) return matrix;
    const cached = this.#smoothed.get(matrix);
    if (cached?.radius === radius) return cached.matrix;
    const kernel = gaussianKernel(radius);
    const filtered = {
      ...matrix,
      occupancy: blur(matrix.occupancy, kernel),
      speedIntegral: blur(matrix.speedIntegral, kernel),
    };
    this.#smoothed.set(matrix, { radius, matrix: filtered });
    return filtered;
  }
}

// Individual views supply exactly one field. Combined and team views can
// deliberately compose several fields without rewriting any player matrix.
export function colorizeHeat(fields, { layer, normalization }) {
  const pixels = new Uint8ClampedArray(CELLS * 4);
  let peak = ABSOLUTE_SECONDS;
  if (normalization === 'relative') {
    peak = 0;
    for (let i = 0; i < CELLS; i++) {
      let total = 0;
      for (const field of fields) total += field.matrix.occupancy[i];
      peak = Math.max(peak, total);
    }
  }
  if (!peak) return pixels;

  for (let i = 0; i < CELLS; i++) {
    let occupancy = 0;
    let visible = 0;
    let speedIntegral = 0;
    let r = 0, g = 0, b = 0;
    for (const { matrix, color, opacity } of fields) {
      const weight = matrix.occupancy[i] * opacity;
      occupancy += matrix.occupancy[i];
      visible += weight;
      speedIntegral += matrix.speedIntegral[i] * opacity;
      r += color[0] * weight;
      g += color[1] * weight;
      b += color[2] * weight;
    }
    if (!visible || occupancy / peak < 0.004) continue;
    const intensity = Math.min(1, Math.sqrt(occupancy / peak));
    const speed = layer === 'speed' ? Math.min(1, speedIntegral / visible / 2300) : null;
    const brightness = speed === null ? 0.32 * intensity : 0.68 * speed;
    const from = speed === null ? 0.83 : 0.32;
    const offset = i * 4;
    const tint = from * (1 - brightness) / visible;
    pixels[offset] = r * tint + 255 * brightness;
    pixels[offset + 1] = g * tint + 255 * brightness;
    pixels[offset + 2] = b * tint + 255 * brightness;
    pixels[offset + 3] = Math.round(255 * intensity * visible / occupancy);
  }
  return pixels;
}
