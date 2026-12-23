import type { Param } from '../../../core/patient/params';

/**
 * 生体情報モニタの定数。値は PatientMonitor-sim（main 46fab0a、以下 PM）からの移植で、変更していない。
 * 波形の形は見た目の再現で、臨床的な妥当性は未確認（PM docs/dev/medical-review.md も REVIEW_REQUIRED）。
 */
const p = (value: number, unit: string, spec: Param['spec'], source: string): Param => ({ value, unit, spec, source });

export const MON = {
  smoothingTauS: p(3, 's', 'unverified_placeholder', '表示値の平滑化（PM Generator.step()）'),
  beatLookaheadS: p(0.45, 's', 'edu_model', 'P 波を R 波より前に描くための予約時間（PM LOOKAHEAD）。描画上の値'),
  hrAveragingBeats: p(5, '拍', 'unverified_placeholder', '心拍数の平均に使う拍数（PM measuredHR()）'),
  hrZeroAfterS: p(4, 's', 'unverified_placeholder', 'QRS がこの時間なければ心拍数 0（PM measuredHR()）'),
  pauseS: p(2.5, 's', 'unverified_placeholder', 'ポーズと判定する R-R（PM alarms.js PAUSE_SEC）'),
  arterialDelayS: p(0.16, 's', 'unverified_placeholder', 'R 波から橈骨動脈圧の立ち上がりまで（PM SITES.art.delay）'),
  plethDelayS: p(0.25, 's', 'unverified_placeholder', 'R 波から脈波の立ち上がりまで（PM Generator.step()）'),
  spo2CriticalPct: p(85, '%', 'unverified_placeholder', 'これ未満は上下限の設定に関係なく緊急（PM alarms.js）'),
  apneaAlarmS: p(20, 's', 'edu_model', 'PM alarms.js。人工呼吸器の無呼吸アラームの目安 15〜20 秒（『Dr.竜馬の病態で考える人工呼吸管理』PDF p.248、『人工呼吸管理実践ガイド』PDF p.141）の範囲内。モニタの値としての出典は未確認'),
  etco2AbsentMmHg: p(5, 'mmHg', 'unverified_placeholder', '呼吸があるのにこれ未満なら CO2 検出なし（PM alarms.js）'),
  // ---- CE-sim 追加: 呼吸の検出（PM は自前の呼吸を出していた） ----
  breathFlowLps: p(0.05, 'L/s', 'unverified_placeholder', 'CE-sim 追加: 気道流量がこれを超えたら吸気、−これを下回ったら呼気とみなす'),
  rrAveragingBreaths: p(5, '回', 'unverified_placeholder', 'CE-sim 追加: 呼吸数の平均に使う呼吸の数'),
} as const satisfies Record<string, Param>;

/** II 誘導の P・Q・R・S・T の振幅 mV（PM LEADS.II）。unverified_placeholder */
export const LEAD_II = { p: 0.15, q: -0.1, r: 1.2, s: -0.25, t: 0.3 };
/** 橈骨動脈圧の波形の形（PM SITES.art.shape）。unverified_placeholder */
export const ART_SHAPE = { peak: 0.1, sl: 0.03, sr: 0.09, notch: 0.18, notchT: 0.4, notchW: 0.06, runoff: 0.35 };

export interface Limit { low: number; high: number; on?: boolean }
export type LimitKey = 'hr' | 'spo2' | 'abpSys' | 'rr' | 'etco2' | 'temp';
export interface MonitorSettings { limits: Record<LimitKey, Limit> }

/** 成人の既定の上下限（PM DEFAULT_LIMITS）。すべて unverified_placeholder（MR-020） */
export const DEFAULT_MONITOR_SETTINGS: MonitorSettings = {
  limits: {
    hr: { low: 50, high: 120, on: true },
    spo2: { low: 90, high: 100, on: true },
    abpSys: { low: 90, high: 160, on: true },
    rr: { low: 8, high: 30, on: true },
    etco2: { low: 25, high: 50, on: true },
    temp: { low: 35.5, high: 38, on: true },
  },
};
