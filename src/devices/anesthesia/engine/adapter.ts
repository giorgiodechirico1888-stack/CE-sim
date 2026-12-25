import { DEFAULT_SETTINGS as VENT_DEFAULTS, type VentSettings } from '../../ventilator/engine';
import { VENT } from '../../ventilator/engine/params';
import { ANES, ANES_RANGES as R } from './params';
import type { Agent } from './vaporizer';

/**
 * 麻酔器の設定を人工呼吸器エンジンの設定へ写す（[設計案 04](../../../../docs/04-anesthesia-design.md) §3）。
 * エンジンは一切改造せず、ここで設定を写してから呼ぶ。人工呼吸器側の設定範囲・相互制約・アラームは
 * Evita V800 固有なので持ち込まない（麻酔器の範囲と検査はこのファイルと index.ts が持つ）。
 *
 * 麻酔器は I:E 比と吸気ポーズ % で設定し、人工呼吸器は吸気時間 Ti と EIP を秒で設定する。
 * 吸気相（I:E の I）を Ti とポーズに分ける: Ti = 吸気相 ×(1 − ポーズ%)、EIP = 吸気相 × ポーズ%。
 */
/**
 * MAN（用手換気）は、バッグを一定の間隔で押す操作として表す。押す強さは 弱/中/強 の 3 段階で、
 * APL 弁の設定を超える圧は逃がす（教員判断 2026-12-24 §6-10）。実機のように学生が自分の手で
 * 押すタイミングを決める操作は、この段階では扱わない（MR-025）。
 * SPON（自発呼吸）は機器が換気せず、患者の自発呼吸だけが回路を動かす。麻酔器にバックアップ換気は無い。
 */
export type AnesthesiaMode = 'VC_CMV' | 'PC_CMV' | 'MAN' | 'SPON';
export type BagStrength = 'weak' | 'mid' | 'strong';

/** 機器が換気するモードか（用手換気・自発呼吸では PEEP の設定も吸気ポーズも使わない） */
export const isMachineMode = (m: AnesthesiaMode) => m === 'VC_CMV' || m === 'PC_CMV';

/**
 * 人工呼吸器エンジンにバックアップ換気を始めさせないための無呼吸時間 s。
 * エンジンが apneaS を使うのは PSV のバックアップ移行（ventilator.ts の stepVentilator）と
 * ventAlarms だけで、麻酔器は ventAlarms を使わず自分の設定で無呼吸を判定する
 */
const NO_BACKUP_S = 1e9;

/** デスフルラン気化器の最小設定 Vol%（0 から 2 へ飛ぶ。『気化器(デスフルラン)取扱説明書』PDF p.16・p.100） */
export const DESFLURANE_MIN_PCT = 2;

/** バッグを押す強さ cmH2O（APL 弁で頭打ちになる前の圧） */
export const bagPressureCmH2O = (b: BagStrength) =>
  ({ weak: ANES.bagWeakCmH2O, mid: ANES.bagMidCmH2O, strong: ANES.bagStrongCmH2O })[b].value;
/** 用手換気で実際にかかる吸気圧（APL 弁が逃がすので、設定を超えない） */
export const manualPinspCmH2O = (set: AnesthesiaSettings) => Math.min(bagPressureCmH2O(set.bagStrength), set.aplCmH2O);
/**
 * APL 弁を閉め切っているか（段階 6d-2）。実機の目盛は上げるほど閉じ、上端（70 cmH2O）では
 * ふつうの気道内圧で何も逃げない（『Atlan A350 取扱説明書』PDF p.282 の設定範囲「開放、5〜70 hPa」）。
 * 教材ではこの上端を実質の全閉として扱い、回路の出口が塞がったものとする
 */
export const aplFullyClosed = (set: AnesthesiaSettings) => set.aplCmH2O >= R.aplCmH2O[1];

/** 設定から決まるこの呼吸の最高気道内圧 cmH2O（量規定換気は一回換気量しだいなので PEEP を返す） */
export const setPeakPressureCmH2O = (set: AnesthesiaSettings) =>
  set.mode === 'PC_CMV' ? Math.max(set.pinspCmH2O, set.peepCmH2O)
    : set.mode === 'MAN' ? manualPinspCmH2O(set) : set.mode === 'SPON' ? 0 : set.peepCmH2O;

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
  /** 用手換気でバッグを押す強さ */
  bagStrength: BagStrength;
  /** APL 弁（気道内圧の逃がし弁）の設定 cmH2O */
  aplCmH2O: number;
  /** 酸素フラッシュ（押している間だけ純酸素を高流量で流す） */
  o2Flush: boolean;
  /** 酸素ボンベのバルブを開けているか（段階 6e-2）。配管が途絶えたときの予備の供給源 */
  cylinderOpen: boolean;
  /**
   * O2 スイッチ（段階 6e-2）。aux = O2 吸入（鼻腔カニューレ用のアウトレット。呼吸回路には入らない）、
   * add = 緊急時 O2 供給（ガスミキサーを通さず呼吸回路に純酸素を入れる）。
   * 『Atlan A350 取扱説明書』PDF p.34
   */
  o2Switch: 'aux' | 'add';
  /** O2 流量計の流量 L/min（O2 吸入と緊急時 O2 供給で共通。同 PDF p.34） */
  o2FlowLpm: number;
  /** セボフルラン気化器の濃度調節ダイアル Vol%（0 で気化器オフ） */
  sevofluranePct: number;
  /** デスフルラン気化器の濃度調節ダイアル Vol%（0 で気化器オフ） */
  desfluranePct: number;
}

/** いま開いている気化器（2 連インターロックがあるので高々 1 つ）。どちらも閉じていれば undefined */
export function openVaporizer(set: AnesthesiaSettings): { agent: Agent; dialPct: number } | undefined {
  // インターロックは「検知して止める」機構。検査を通さずに step() を呼ぶ経路でも、黙ってどちらかを選ばない
  if (set.sevofluranePct > 0 && set.desfluranePct > 0) throw new Error('気化器が 2 つとも開いている（2 連インターロック）');
  if (set.sevofluranePct > 0) return { agent: 'sevoflurane', dialPct: set.sevofluranePct };
  if (set.desfluranePct > 0) return { agent: 'desflurane', dialPct: set.desfluranePct };
  return undefined;
}

/** 既定値。新鮮ガス 2 L/min・O2 50% は atlan-sim の既定（unverified_placeholder） */
export const DEFAULT_ANESTHESIA_SETTINGS: AnesthesiaSettings = {
  mode: 'VC_CMV', vtMl: 500, rrPerMin: 12, ieRatio: 0.5, inspPausePct: 10,
  pinspCmH2O: 20, peepCmH2O: 5, pmaxCmH2O: 40,
  freshGasFlowLpm: 2, freshGasO2Pct: 50,
  mvLoLpm: 3, apneaS: 20, fio2LoPct: 30,
  bagStrength: 'mid', aplCmH2O: 20, o2Flush: false,
  // 実機もボンベは閉じたまま予備として付けておく（『Atlan A350 取扱説明書』PDF p.62）
  cylinderOpen: false, o2Switch: 'aux', o2FlowLpm: 0,
  sevofluranePct: 0, desfluranePct: 0,
};

export const periodS = (set: AnesthesiaSettings) => 60 / set.rrPerMin;
/** 吸気相の長さ s（I:E 比から）。吸気ポーズを含む */
export const inspPhaseS = (set: AnesthesiaSettings) => (periodS(set) * set.ieRatio) / (1 + set.ieRatio);
export const pauseS = (set: AnesthesiaSettings) => inspPhaseS(set) * (set.inspPausePct / 100);

/**
 * 麻酔器の設定を人工呼吸器エンジンの設定へ写す。
 * `backPressureCmH2O` は回路に溜まった圧（段階 6d-2）。出口が塞がると呼気で圧が抜けきらないので、
 * PEEP と吸気圧の両方を同じだけ持ち上げて渡す（駆動圧は変えない）。
 */
export function toVentSettings(set: AnesthesiaSettings, backPressureCmH2O = 0): VentSettings {
  // 1 cmH2O 刻みに丸める。エンジンは設定値を測定値（プラトー圧・total PEEP）の有効性の鍵に使うので、
  // 毎ティック小数点以下が動くと測定値が消え続ける
  const back = Math.max(0, Math.round(backPressureCmH2O));
  // 吸気ポーズは器械換気の設定。用手換気・自発呼吸では使わない（エンジンも VC のときしか EIP を入れない）
  const pause = set.mode === 'VC_CMV' ? pauseS(set) : 0;
  const ti = inspPhaseS(set) - pause;
  return {
    // 麻酔器に無い設定は人工呼吸器の既定値を継ぐ（波形・呼気終了基準・立ち上がり時間）。
    // Atlan 側の仕様は未確認なので、麻酔器の設定としては出さない
    ...VENT_DEFAULTS,
    // MAN はバッグの圧を吸気圧とする圧規定換気、SPON は機器が押さない（自発呼吸だけ）
    mode: set.mode === 'VC_CMV' ? 'VCV' : set.mode === 'SPON' ? 'PSV' : 'PCV',
    vcBy: 'Ti',
    vtMl: set.vtMl,
    rrPerMin: set.rrPerMin,
    tiS: ti,
    eipS: pause,
    pinspCmH2O: (set.mode === 'MAN' ? manualPinspCmH2O(set) : set.pinspCmH2O) + back,
    psCmH2O: 0,
    // 用手換気と自発呼吸では、呼気の圧は APL 弁とバッグで決まる。PEEP の設定は器械換気のときだけ使う
    peepCmH2O: (isMachineMode(set.mode) ? set.peepCmH2O : 0) + back,
    // 器械換気（VC/PC-CMV）は時間トリガだけにする（Atlan のトリガ仕様は未確認）。最大値にして患者トリガを無効にする。
    // 自発呼吸モードでは患者の吸気を拾わないと換気を数えられないので、人工呼吸器と同じ感度に戻す
    // （弱い吸気努力・高い気道抵抗では 15 L/min に届かず、呼吸しているのに無呼吸と表示されてしまう）
    triggerLpm: set.mode === 'SPON' ? VENT_DEFAULTS.triggerLpm : 15,
    // 酸素濃度は回路が決めるので、エンジンには固定値を渡す。
    // エンジンはこの値を測定値の有効性の鍵（measKey）に使うため、新鮮ガスの設定で渡すと
    // 酸素濃度を変えるたびにプラトー圧の測定値が消えてしまう
    fio2Pct: 50,
    plimCmH2O: set.pmaxCmH2O,
    mvLoLpm: set.mvLoLpm,
    // 麻酔器にバックアップ換気は無い。人工呼吸器エンジンは無呼吸時間を過ぎるとバックアップ換気を始めるので、
    // 自発呼吸モードでは届かない値を渡して止める（無呼吸アラームは麻酔器が自分の設定で鳴らす）
    apneaS: set.mode === 'SPON' ? NO_BACKUP_S : set.apneaS,
  };
}

/** 設定の検査（信頼境界）。エラー文字列の配列（空なら合格） */
export function validateAnesthesiaSettings(set: AnesthesiaSettings): string[] {
  const e: string[] = [];
  const MODES: AnesthesiaMode[] = ['VC_CMV', 'PC_CMV', 'MAN', 'SPON'];
  if (!MODES.includes(set.mode)) e.push(`mode: ${String(set.mode)} は未対応`);
  if (!['weak', 'mid', 'strong'].includes(set.bagStrength)) e.push(`bagStrength: ${String(set.bagStrength)} は未対応`);
  if (!['aux', 'add'].includes(set.o2Switch)) e.push(`o2Switch: ${String(set.o2Switch)} は未対応`);
  if (set.aplCmH2O % ANES.aplStepCmH2O.value !== 0) e.push(`APL 弁 ${set.aplCmH2O} cmH2O は ${ANES.aplStepCmH2O.value} cmH2O 刻みで設定する`);
  for (const [k, [min, max]] of Object.entries(R)) {
    const v = set[k as keyof typeof R];
    if (!(Number.isFinite(v) && v >= min && v <= max)) e.push(`${k}: ${v} は ${min}〜${max} の範囲外`);
  }
  // 2 連インターロック: 気化器は同時に 1 つしか開けられない（『気化器取扱説明書』PDF p.66 Interlock 2。
  // 働かないと 2 剤投与・混合投与になる）
  if (set.sevofluranePct > 0 && set.desfluranePct > 0) {
    e.push('気化器は同時に 1 つしか開けられない（2 連インターロック）。どちらかを 0 にする');
  }
  // デスフルラン気化器は 0（オフ）と 2〜18 Vol% で、その間の設定は実機に無い
  // （『気化器(デスフルラン)取扱説明書』PDF p.16・p.100）
  if (set.desfluranePct > 0 && set.desfluranePct < DESFLURANE_MIN_PCT) {
    e.push(`デスフルラン気化器 ${set.desfluranePct} Vol% は設定できない（0 か ${DESFLURANE_MIN_PCT}〜18 Vol%）`);
  }
  if (e.length) return e;
  // 相互制約。黙って丸めず、入口で拒否する（人工呼吸器と同じ考え方。教員判断 2026-12-07）
  if (set.mode === 'PC_CMV' && set.pinspCmH2O <= set.peepCmH2O) {
    e.push(`吸気圧 Pinsp ${set.pinspCmH2O} cmH2O が PEEP ${set.peepCmH2O} 以下（Pinsp は絶対圧）`);
  }
  if (pauseS(set) > ANES.maxInspPauseS.value) {
    e.push(`吸気ポーズ ${pauseS(set).toFixed(2)} s が上限 ${ANES.maxInspPauseS.value} s を超える`);
  }
  // 押す圧が 0 以下になる組み合わせを入れたときの番人。いまの範囲（バッグ 8 以上）では起きない
  // （APL 0 は全閉で、逃がす先が無いぶん押した圧がそのままかかる）
  if (set.mode === 'MAN' && manualPinspCmH2O(set) <= 0) e.push('用手換気の吸気圧が 0 cmH2O 以下');
  const peak = setPeakPressureCmH2O(set);
  if (peak >= set.pmaxCmH2O) e.push(`吸気圧 ${peak} cmH2O が気道内圧上限 Pmax ${set.pmaxCmH2O} 以上`);
  // 人工呼吸器エンジンの最短吸気時間・最短呼気余裕（VENT.minTiS）に収まること
  // 人工呼吸器エンジンの最短吸気時間・最短呼気余裕。写した設定がこれを外れるとエンジンが黙って丸める
  const minS = VENT.minTiS.value;
  const ti = inspPhaseS(set) - pauseS(set), maxInsp = periodS(set) - minS;
  if (ti < minS) e.push(`I:E 比と呼吸回数から決まる吸気時間 ${ti.toFixed(2)} s が最短 ${minS} s 未満`);
  if (inspPhaseS(set) > maxInsp) e.push(`吸気相 ${inspPhaseS(set).toFixed(2)} s が呼吸周期から最短呼気時間を引いた ${maxInsp.toFixed(2)} s を超える`);
  return e;
}
