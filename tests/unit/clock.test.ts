import { describe, expect, it } from 'vitest';
import { createRng, nextRandom } from '../../src/core/clock/prng';
import { TICK_MS, ticksFor } from '../../src/core/clock/clock';

describe('prng', () => {
  const seq = (seed: number, n: number) => {
    let s = createRng(seed);
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const [v, next] = nextRandom(s);
      out.push(v);
      s = next;
    }
    return out;
  };

  it('同じシードは同じ系列', () => expect(seq(42, 100)).toEqual(seq(42, 100)));
  it('違うシードは違う系列', () => expect(seq(1, 10)).not.toEqual(seq(2, 10)));
  it('値は [0,1)', () => {
    for (const v of seq(7, 10_000)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
  it('atlan-sim と同じ系列（seed=1 の先頭値）', () => {
    // mulberry32 の既知値: seed=1 → 0.6270739405881613
    expect(seq(1, 1)[0]).toBeCloseTo(0.6270739405881613, 15);
  });
});

describe('ticksFor', () => {
  it('端数を持ち越し、刻み方によらず総ティック数が同じ', () => {
    let carry = 0;
    let total = 0;
    for (const e of [3, 3, 3, 3, 3, 3, 3, 3, 3, 3]) {
      const r = ticksFor(carry, e);
      carry = r.carryMs;
      total += r.ticks;
    }
    expect(total).toBe(Math.floor(30 / TICK_MS));
    expect(ticksFor(0, 30).ticks).toBe(total);
  });
  it('負の経過時間は 0 扱い', () => expect(ticksFor(2, -100)).toEqual({ ticks: 0, carryMs: 2 }));
  it('上限を超えたら打ち切る', () => expect(ticksFor(0, 60_000)).toEqual({ ticks: 200, carryMs: 0 }));
});
