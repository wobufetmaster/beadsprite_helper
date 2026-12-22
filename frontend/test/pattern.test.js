import { describe, it, expect } from 'vitest';
import { buildPattern } from '../src/core/pattern.js';
import { colorsForPalettes } from '../src/core/palettes.js';
import { makeSprite, renderSprite, jpegRoundTrip } from './helpers.js';

const beads = colorsForPalettes(['perler']);

describe('buildPattern', () => {
  it('maps each sprite colour to one bead despite JPEG noise', async () => {
    const art = renderSprite(makeSprite(32, 32, 42), 9.5, 3, 3);
    const counts = p => Object.fromEntries(p.legend.map(l => [l.beadId, l.count]));
    const clean = buildPattern(art, { beads });

    // Typical web JPEG: identical bead counts to the clean source
    const q70 = buildPattern(await jpegRoundTrip(art, 70), { beads });
    expect(counts(q70)).toEqual(counts(clean));

    // Heavy compression: merging still removes most of the stray beads
    const q50 = await jpegRoundTrip(art, 50);
    const merged = buildPattern(q50, { beads });
    const unmerged = buildPattern(q50, { beads, mergeThreshold: 0 });
    expect(merged.legend.length).toBeLessThan(unmerged.legend.length);
    expect(merged.legend.length).toBeLessThanOrEqual(clean.legend.length + 3);
  });

  it('strips a white background and labels every colour', () => {
    const p = buildPattern(renderSprite(makeSprite(20, 20, 3), 6), { beads });
    expect(p.legend.find(l => l.beadId === 'white')).toBeUndefined();
    for (const item of p.legend) expect(item.label).toMatch(/^[A-L]\d+$/);
  });

  it('swaps a whole bead colour, or just one source colour', () => {
    const art = renderSprite(makeSprite(20, 20, 3), 6);
    const base = buildPattern(art, { beads });
    const [first, second] = base.legend;
    const target = beads.find(b => !base.legend.some(l => l.beadId === b.id));

    // By bead name: every bead of that colour moves, the total stays put
    const byBead = buildPattern(art, { beads, swaps: [{ from: first.beadName, to: target.name }] });
    expect(byBead.legend.find(l => l.beadId === first.beadId)).toBeUndefined();
    expect(byBead.legend.find(l => l.beadId === target.id).count).toBe(first.count);
    expect(byBead.unusedSwaps).toEqual([]);

    // By source hex: only that image colour moves
    const [srcHex] = Object.entries(base.colorMapping).find(([, id]) => id === second.beadId);
    const bySource = buildPattern(art, { beads, swaps: [{ from: srcHex, to: target.id }] });
    expect(bySource.colorMapping[srcHex]).toBe(target.id);
    expect(bySource.legend.find(l => l.beadId === first.beadId).count).toBe(first.count);

    // Misses are reported, typos are errors
    expect(buildPattern(art, { beads, swaps: [{ from: '#123456', to: target.id }] }).unusedSwaps).toEqual(['#123456']);
    expect(() => buildPattern(art, { beads, swaps: [{ from: first.beadId, to: 'not a bead' }] })).toThrow(/Unknown bead/);
  });

  it('honours a manual grid', () => {
    const p = buildPattern(renderSprite(makeSprite(20, 10, 3), 4), { beads, grid: { cellWidth: 4 } });
    expect(p.cells.width).toBe(20);
    expect(p.cells.height).toBe(10);
  });
});
