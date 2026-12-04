/**
 * シード付き擬似乱数生成器（mulberry32）。atlan-sim src/engine/prng.ts から移植。
 * 状態は 32 bit 整数 1 つで、純関数として「次の値と新しい状態」を返す。
 */
export type RngState = number;

export function createRng(seed: number): RngState {
  return seed >>> 0;
}

/** [0, 1) の一様乱数と次の状態を返す */
export function nextRandom(state: RngState): [value: number, next: RngState] {
  const next = (state + 0x6d2b79f5) >>> 0;
  let t = next;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return [value, next];
}
