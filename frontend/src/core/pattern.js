import { detectGrid, sampleGrid, makeGrid } from './grid.js';
import { createMatcher, rgbToHex } from './colorMatch.js';
import { detectBackground } from './background.js';
import { mergeSimilarColors } from './quantize.js';
import { generateColorLabels } from '../utils/labelGenerator.js';

/**
 * Full image → bead pattern pipeline, no DOM required.
 * @param {{width, height, data}} image - RGBA pixels
 * @param {object} opts
 * @param {Array} opts.beads - bead colours to match against
 * @param {'lab'|'rgb'} [opts.colorMode]
 * @param {object} [opts.grid] - {cellWidth, cellHeight?, offsetX?, offsetY?} to skip detection
 * @param {boolean} [opts.removeBackground]
 * @param {number} [opts.mergeThreshold] - ΔE radius for merging noisy colours (0 = off)
 * @param {Array<{from, to}>} [opts.swaps] - manual overrides, see resolveSwaps
 */
export function buildPattern(image, { beads, colorMode = 'lab', grid = null, removeBackground = true, mergeThreshold = 5, swaps = [] }) {
  const g = grid
    ? makeGrid(image, grid.cellWidth, grid.cellHeight ?? grid.cellWidth, grid.offsetX ?? 0, grid.offsetY ?? 0)
    : detectGrid(image);
  const cells = sampleGrid(image, g);
  if (mergeThreshold > 0) mergeSimilarColors(cells, mergeThreshold);
  const { width, height, data } = cells;

  const match = createMatcher(beads, colorMode);
  const swap = resolveSwaps(swaps, beads);
  const beadGrid = [];
  const colorMapping = {};
  const alpha = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    const row = [];
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const hex = rgbToHex(data[i], data[i + 1], data[i + 2]);
      const beadId = swap.apply(hex, match(hex).bead.id);
      colorMapping[hex] = beadId;
      row.push(beadId);
      alpha[y * width + x] = data[i + 3];
    }
    beadGrid.push(row);
  }

  const backgroundMask = detectBackground(beadGrid, alpha, width, height);
  const legend = legendFor(beadGrid, beads, removeBackground ? backgroundMask : null);
  return { grid: g, cells, beadGrid, backgroundMask, colorMapping, legend, unusedSwaps: swap.unused() };
}

/** How far (RGB distance) a source colour may be from a `#hex` swap and still count. */
const SOURCE_SWAP_TOLERANCE = 16;

/**
 * Manual colour overrides, applied after automatic matching.
 * `from` is either a source-image colour ("#b83c00": only pixels of that colour change,
 * even if they share a bead with others) or a bead (id, name or code: every bead of
 * that colour changes). `to` is always a bead. Source swaps win over bead swaps.
 * @param {Array<{from: string, to: string}>} swaps
 * @param {Array<{id, name, code?}>} beads
 * @returns {{apply: (hex: string, beadId: string) => string, unused: () => string[]}}
 */
export function resolveSwaps(swaps, beads) {
  const norm = s => String(s).trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  const findBead = ref => {
    const key = norm(ref);
    const hit = beads.find(b => norm(b.id) === key || norm(b.name) === key || (b.code && norm(b.code) === key));
    if (!hit) throw new Error(`Unknown bead "${ref}" in swap`);
    return hit.id;
  };
  const bySource = [], byBead = new Map(), used = new Set();
  for (const { from, to } of swaps) {
    const toId = findBead(to);
    const hex = /^#?([0-9a-f]{6})$/i.exec(String(from).trim());
    if (hex) {
      const n = parseInt(hex[1], 16);
      bySource.push({ key: from, r: n >> 16, g: (n >> 8) & 255, b: n & 255, toId });
    } else {
      byBead.set(findBead(from), { key: from, toId });
    }
  }
  const cache = new Map();
  return {
    apply(hex, beadId) {
      let src = cache.get(hex);
      if (src === undefined) {
        const n = parseInt(hex.slice(1), 16);
        let bestD = SOURCE_SWAP_TOLERANCE;
        src = null;
        for (const s of bySource) {
          const d = Math.hypot(s.r - (n >> 16), s.g - ((n >> 8) & 255), s.b - (n & 255));
          if (d <= bestD) { bestD = d; src = s; }
        }
        cache.set(hex, src);
      }
      const hit = src ?? byBead.get(beadId);
      if (!hit) return beadId;
      used.add(hit.key);
      return hit.toId;
    },
    unused: () => swaps.map(s => s.from).filter(k => !used.has(k)),
  };
}

/**
 * Bead counts with display labels (A1, G3...), most-used first.
 * @returns {Array<{beadId, beadName, beadCode, hex, count, label}>}
 */
export function legendFor(beadGrid, beads, backgroundMask = null) {
  const counts = {};
  beadGrid.forEach((row, y) => row.forEach((id, x) => {
    if (id && !backgroundMask?.[y]?.[x]) counts[id] = (counts[id] || 0) + 1;
  }));
  const byId = Object.fromEntries(beads.map(b => [b.id, b]));
  const legend = Object.entries(counts)
    .map(([beadId, count]) => ({
      beadId,
      beadName: byId[beadId]?.name ?? beadId,
      beadCode: byId[beadId]?.code,
      hex: byId[beadId]?.hex ?? '#000000',
      count,
    }))
    .sort((a, b) => b.count - a.count);
  const labels = generateColorLabels(legend);
  return legend.map(item => ({ ...item, label: labels[item.beadId] ?? '??' }));
}

/** Bounding box of non-background cells, so exports skip empty margins. */
export function contentBounds(beadGrid, backgroundMask) {
  const h = beadGrid.length, w = beadGrid[0]?.length ?? 0;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (backgroundMask?.[y]?.[x]) continue;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  if (maxX < 0) return { x: 0, y: 0, width: w, height: h };
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}
