import { DEFAULT_SETTINGS as VENT_DEFAULTS, type VentSettings } from '../../ventilator/engine';
import { VENT } from '../../ventilator/engine/params';
import { ANES, ANES_RANGES as R } from './params';

/**
 * 麻酔器の設定を人工呼吸器エンジンの設定へ写す（[設計案 04](../../../../docs/04-anesthesia-design.md) §3）。
 * エンジンは一切改造せず、ここで設定を写してから呼ぶ。人工呼吸器側の設定範囲・相互制約・アラームは
 * Evita V800 固有なので持ち込まない（麻酔器の範囲と検査はこのファイルと index.ts が持つ）。
 *
 * 麻酔器は I:E 比と吸気ポーズ % で設定し、人工呼吸器は吸気時間 Ti と EIP を秒で設定する。
 * 吸気相（I:E の I）を Ti とポーズに分ける: Ti = 吸気相 ×(1 − ポーズ%)、EIP = 吸気相 × ポーズ%。
 */
export type AnesthesiaMode = 'VC_CMV' | 'PC_CMV';

export interface AnesthesiaSettings {
  mode: AnesthesiaMode;
  vtMl: number;
  rrPerMin: number;
  /** I:E 比の I/E（0.5 なら 1:2） */
  ieRatio: number;
  /** 吸気相のうち吸気ポーズが占める割合 % */
  inspPausePct: number;
  /** 吸気圧（大気圧基準の絶対圧。人工呼吸器と同じ基準。MR-016） */
  pinspCmH2O: number;
  peepCmH2O: number;
  /** 気道内圧の上限（超えたら吸気を打ち切る） */
  pmaxCmH2O: number;
  freshGasFlowLpm: number;
  freshGasO2Pct: number;
  // アラーム設定
  mvLoLpm: number;
  apneaS: number;
  /** 吸入酸素濃度の下限アラーム % */
  fio2LoPct: number;
}

/** 既定値。新鮮ガス 2 L/min・O2 50% は atlan-sim の既定（unverified_placeholder） */
export const DEFAULT_ANESTHESIA_SETTINGS: AnesthesiaSettings = {
  mode: 'VC_CMV', vtMl: 500, rrPerMin: 12, ieRatio: 0.5, inspPausePct: 10,
  pinspCmH2O: 20, peepCmH2O: 5, pmaxCmH2O: 40,
  freshGasFlowLpm: 2, freshGasO2Pct: 50,
  mvLoLpm: 3, apneaS: 20, fio2LoPct: 30,
};

export const periodS = (set: AnesthesiaSettings) => 60 / set.rrPerMin;
/** 吸気相の長さ s（I:E 比から）。吸気ポーズを含む */
export const inspPhaseS = (set: AnesthesiaSettings) => (periodS(set) * set.ieRatio) / (1 + set.ieRatio);
export const pauseS = (set: AnesthesiaSettings) => inspPhaseS(set) * (set.inspPausePct / 100);

export function toVentSettings(set: AnesthesiaSettings): VentSettings {
  const ti = inspPhaseS(set) - pauseS(set);
  return {
    // 麻酔器に無い設定は人工呼吸器の既定値を継ぐ（波形・呼気終了基準・立ち上がり時間）。
    // Atlan 側の仕様は未確認なので、麻酔器の設定としては出さない
    ...VENT_DEFAULTS,
    mode: set.mode === 'VC_CMV' ? 'VCV' : 'PCV',
    vcBy: 'Ti',
    vtMl: set.vtMl,
    rrPerMin: set.rrPerMin,
    tiS: ti,
    eipS: pauseS(set),
    pinspCmH2O: set.pinspCmH2O,
    psCmH2O: 0,
    peepCmH2O: set.peepCmH2O,
    // 段階 6a は時間トリガだけにする（Atlan のトリガ仕様は未確認）。最大値にして患者トリガを事実上無効にする
    triggerLpm: 15,
    // 酸素濃度は回路が決めるので、エンジンには固定値を渡す。
    // エンジンはこの値を測定値の有効性の鍵（measKey）に使うため、新鮮ガスの設定で渡すと
    // 酸素濃度を変えるたびにプラトー圧の測定値が消えてしまう
    fio2Pct: 50,
    plimCmH2O: set.pmaxCmH2O,
    mvLoLpm: set.mvLoLpm,
    apneaS: set.apneaS,
  };
}

/** 設定の検査（信頼境界）。エラー文字列の配列（空なら合格） */
export function validateAnesthesiaSettings(set: AnesthesiaSettings): string[] {
  const e: string[] = [];
  if (set.mode !== 'VC_CMV' && set.mode !== 'PC_CMV') e.push(`mode: ${String(set.mode)} は未対応（段階 6a は VC-CMV と PC-CMV のみ）`);
  for (const [k, [min, max]] of Object.entries(R)) {
    const v = set[k as keyof typeof R];
    if (!(Number.isFinite(v) && v >= min && v <= max)) e.push(`${k}: ${v} は ${min}〜${max} の範囲外`);
  }
  if (e.length) return e;
  // 相互制約。黙って丸めず、入口で拒否する（人工呼吸器と同じ考え方。教員判断 2026-12-07）
  if (set.mode === 'PC_CMV' && set.pinspCmH2O <= set.peepCmH2O) {
    e.push(`吸気圧 Pinsp ${set.pinspCmH2O} cmH2O が PEEP ${set.peepCmH2O} 以下（Pinsp は絶対圧）`);
  }
  if (pauseS(set) > ANES.maxInspPauseS.value) {
    e.push(`吸気ポーズ ${pauseS(set).toFixed(2)} s が上限 ${ANES.maxInspPauseS.value} s を超える`);
  }
  const peak = set.mode === 'PC_CMV' ? Math.max(set.pinspCmH2O, set.peepCmH2O) : set.peepCmH2O;
  if (peak >= set.pmaxCmH2O) e.push(`吸気圧 ${peak} cmH2O が気道内圧上限 Pmax ${set.pmaxCmH2O} 以上`);
  // 人工呼吸器エンジンの最短吸気時間・最短呼気余裕（VENT.minTiS）に収まること
  // 人工呼吸器エンジンの最短吸気時間・最短呼気余裕。写した設定がこれを外れるとエンジンが黙って丸める
  const minS = VENT.minTiS.value;
  const ti = inspPhaseS(set) - pauseS(set), maxInsp = periodS(set) - minS;
  if (ti < minS) e.push(`I:E 比と呼吸回数から決まる吸気時間 ${ti.toFixed(2)} s が最短 ${minS} s 未満`);
  if (inspPhaseS(set) > maxInsp) e.push(`吸気相 ${inspPhaseS(set).toFixed(2)} s が呼吸周期から最短呼気時間を引いた ${maxInsp.toFixed(2)} s を超える`);
  return e;
}
