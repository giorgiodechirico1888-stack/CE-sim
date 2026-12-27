import type { Alarm } from './device';

/**
 * アラームの発生遅延と優先度の格上げ（段階 6f）。機器に共通の枠組みで、Core の tick が通す。
 *
 * 実機も「不必要なアラームを避けるため」条件を満たしてすぐには出さず、状況によって優先度を変える
 * （『Atlan A350 取扱説明書』PDF p.196 の「アラームの遅延、アラーム優先度の格上げ、およびアラーム優先度の格下げ」）。
 * 機器のエンジンは「いま条件を満たしているか」だけを返し、時間の勘定はここでする。
 *
 * いまのところ格上げを使う機器は無い（実機の表のどの行がどの優先度かを資料から確定できないため。MR-027）。
 *
 * 入れていないもの: アラーム音と消音（この教材に音が無い。実機は最大 2 分の消音、同 p.191）、
 * ALARM RESET による格下げ・抑制（同 p.191）、ラッチ（実機の Atlan は原因が解消すればアラームも消える。同 p.189）。
 */
export interface AlarmPolicy {
  /** 条件が続いてからアラームを出すまでの秒数 */
  delayS?: number;
  /** 条件が続いた秒数がこれを超えたら優先度を上げる */
  escalateAfterS?: number;
  /** 上げた後の優先度（既定は high） */
  escalateTo?: Alarm['priority'];
}

/** コードごとの「条件が続いている秒数」。条件が消えた tick で忘れる */
export type AlarmTrack = Record<string, number>;

/**
 * 機器が返した「いまの条件」に遅延と格上げを適用する。
 * 方針の無いコードはそのまま通すので、方針を持たない機器の挙動は変わらない。
 */
export function stepAlarms(
  track: AlarmTrack,
  raw: Alarm[],
  policies: Record<string, AlarmPolicy> | undefined,
  dtS: number,
): { alarms: Alarm[]; track: AlarmTrack } {
  const next: AlarmTrack = {};
  const alarms: Alarm[] = [];
  for (const a of raw) {
    const heldS = (track[a.code] ?? 0) + dtS;
    next[a.code] = heldS;
    const p = policies?.[a.code];
    if (!p) { alarms.push(a); continue; }
    if (heldS < (p.delayS ?? 0)) continue;
    const escalated = p.escalateAfterS !== undefined && heldS >= p.escalateAfterS;
    alarms.push(escalated ? { ...a, priority: p.escalateTo ?? 'high' } : a);
  }
  return { alarms, track: next };
}
