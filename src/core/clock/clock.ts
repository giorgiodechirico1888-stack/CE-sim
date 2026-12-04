/** シミュレーションの固定ステップ（architecture §3）。機器は内部でさらに細かく刻んでよい */
export const TICK_MS = 5;

/**
 * 壁時計の経過時間を固定ティック数に変換する。端数は次回へ持ち越す。
 * 計算結果は経過時間の刻み方に依存しない（同じ総時間なら同じティック数）。
 * maxTicks はタブ復帰時などの大きな経過で描画が止まらないための上限（超過分は捨てる）。
 */
export function ticksFor(
  carryMs: number,
  elapsedMs: number,
  maxTicks = 200,
): { ticks: number; carryMs: number } {
  const total = carryMs + Math.max(0, elapsedMs);
  const ticks = Math.floor(total / TICK_MS);
  if (ticks > maxTicks) return { ticks: maxTicks, carryMs: 0 };
  return { ticks, carryMs: total - ticks * TICK_MS };
}
