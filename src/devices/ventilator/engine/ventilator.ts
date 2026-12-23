import type { PatientState } from '../../../core/patient/types';
import type { Alarm } from '../../../core/device';
import { FLOW_MEAN, VENT as K } from './params';

/**
 * 人工呼吸器エンジン。vent-sim index.html（main #17）の lung / pmus / startBreath / endInsp / step / capno /
 * minuteVA / minuteStats / computeAlarms を移植。式と演算順は golden 一致のため原文どおりに保つ。
 * 状態のフィールド名は追跡しやすいよう vent-sim の sim と同じにしている。
 *
 * 移植したモード: VCV / PCV / PSV（バックアップ換気つき）。吸気・呼気ホールド、EIP、圧上限、回路開放を含む。
 * 未移植: SIMV / PRVC / APRV / NPPV、リクルートメント手技、重症 ARDS の変曲点、加湿・人工鼻・チューブ径、
 * 結露・痰による流量の揺れ、ドリルの故障（片肺挿管・気胸・痰栓・計画外抜管）、停電・酸素供給低下、長い吸気の自発呼吸。
 * 未移植のアラーム: 酸素供給圧低下、停電／電源喪失、閉鎖式吸引中、用手換気中、リクルートメント手技中（対応する機能が無いため）。
 * setMode() の「PSV に切り替えて自発呼吸が無ければ患者に努力を与える」UI 上の便宜は、患者状態を書き換えるので移植しない。
 */

export type Mode = 'VCV' | 'PCV' | 'PSV';
export type Wave = keyof typeof FLOW_MEAN;

export interface VentSettings {
  mode: Mode;
  vcBy: 'Ti' | 'flow';
  flowLpm: number;
  vtMl: number;
  wave: Wave;
  pinspCmH2O: number;
  psCmH2O: number;
  rrPerMin: number;
  tiS: number;
  eipS: number;
  peepCmH2O: number;
  fio2Pct: number;
  triggerLpm: number;
  riseS: number;
  esensPct: number;
  // アラーム設定
  plimCmH2O: number;
  ploCmH2O: number;
  mvHiLpm: number;
  mvLoLpm: number;
  fHiPerMin: number;
  apneaS: number;
}

/** 既定値は vent-sim DEFAULTS（教科書 表6-5、成人 60 kg）。pinspCmH2O は絶対圧なので vent-sim の 15（PEEP 上）＋PEEP 5 */
export const DEFAULT_SETTINGS: VentSettings = {
  mode: 'VCV', vcBy: 'Ti', flowLpm: 40, vtMl: 500, wave: 'square', pinspCmH2O: 20, psCmH2O: 5,
  rrPerMin: 15, tiS: 1.0, eipS: 0, peepCmH2O: 5, fio2Pct: 50, triggerLpm: 3, riseS: 0.2, esensPct: 25,
  plimCmH2O: 40, ploCmH2O: 8, mvHiLpm: 12, mvLoLpm: 4, fHiPerMin: 40, apneaS: 10,
};

/**
 * 設定の範囲。換気設定は Dräger Evita V800 製品情報（DMC-106111、技術仕様 p.8–10）の成人の設定範囲に合わせた（MR-013）。
 * 同資料に設定範囲の記載が無い項目（EIP・アラーム上下限）は vent-sim DEF 表のまま（頁は『臨床工学講座 呼吸療法装置』）。
 * 注: pinspCmH2O は大気圧基準の絶対圧（Evita と同じ。MR-016、教員判断 2026-12-07）。psCmH2O は PEEP からの上乗せ圧。
 * 信頼境界（設定変更の入口）で検査する。
 */
export const SETTING_RANGES: Record<Exclude<keyof VentSettings, 'mode' | 'vcBy' | 'wave'>, [min: number, max: number, source: string]> = {
  flowLpm: [2, 120, 'Evita V800 DMC-106111 p.8 吸気フロー（成人）'],
  vtMl: [100, 3000, 'Evita V800 DMC-106111 p.8 一回換気量（成人）'],
  pinspCmH2O: [1, 95, 'Evita V800 DMC-106111 p.8 吸気圧'],
  psCmH2O: [0, 95, 'Evita V800 DMC-106111 p.8 プレッシャーサポート'],
  rrPerMin: [0.5, 98, 'Evita V800 DMC-106111 p.8 呼吸回数（成人）'],
  // Evita は 0.11 s からだが、エンジンの最短吸気時間（VENT.minTiS）未満は効かないので下限を上げた（教員判断 2026-12-07）
  tiS: [K.minTiS.value, 10, 'Evita V800 DMC-106111 p.8 吸気時間（成人 0.11–10 s）。下限は VENT.minTiS'],
  eipS: [0, 2, 'VS DEF.EIP（p.148）'],
  peepCmH2O: [0, 50, 'Evita V800 DMC-106111 p.8 PEEP'],
  fio2Pct: [21, 100, 'Evita V800 DMC-106111 p.9 酸素濃度'],
  triggerLpm: [0.2, 15, 'Evita V800 DMC-106111 p.9 フロートリガー'],
  riseS: [0, 2, 'Evita V800 DMC-106111 p.8 圧立ち上がり時間 Slope（成人/小児）'],
  esensPct: [1, 80, 'Evita V800 DMC-106111 p.9 呼気終了基準 Exp. term.（%PEF）'],
  plimCmH2O: [15, 70, 'VS DEF.Plim（p.158）'],
  ploCmH2O: [3, 40, 'VS DEF.Plo（p.158）'],
  mvHiLpm: [4, 30, 'VS DEF.MVhi（p.159）'],
  mvLoLpm: [1, 15, 'VS DEF.MVlo（p.159）'],
  fHiPerMin: [15, 60, 'VS DEF.fhi（p.159）'],
  apneaS: [5, 60, 'Evita V800 DMC-106111 p.10 アプニアアラーム時間 Tapn'],
};

/** 設定の検査。エラー文字列の配列（空なら合格） */
export function validateVentSettings(set: VentSettings): string[] {
  const e: string[] = [];
  if (!['VCV', 'PCV', 'PSV'].includes(set.mode)) e.push(`mode: ${set.mode} は未対応`);
  if (!['Ti', 'flow'].includes(set.vcBy)) e.push(`vcBy: ${set.vcBy}`);
  if (!(set.wave in FLOW_MEAN)) e.push(`wave: ${set.wave}`);
  for (const [k, [min, max]] of Object.entries(SETTING_RANGES)) {
    const v = set[k as keyof typeof SETTING_RANGES];
    if (!(Number.isFinite(v) && v >= min && v <= max)) e.push(`${k}: ${v} は ${min}〜${max} の範囲外`);
  }
  if (e.length) return e;
  // 相互制約（教員判断 2026-12-07）。黙って丸めたり毎呼吸打ち切ったりせず、入口で拒否する
  const peaks = [set.peepCmH2O];
  if (set.mode !== 'VCV') {
    peaks.push(set.pinspCmH2O); // PCV と PSV のバックアップ（絶対圧）
    if (set.pinspCmH2O <= set.peepCmH2O) e.push(`吸気圧 Pinsp ${set.pinspCmH2O} cmH2O が PEEP ${set.peepCmH2O} 以下（Pinsp は絶対圧）`);
  }
  if (set.mode === 'PSV') peaks.push(set.peepCmH2O + set.psCmH2O);
  if (Math.max(...peaks) >= set.plimCmH2O) e.push(`PEEP＋吸気圧 ${Math.max(...peaks)} cmH2O が気道内圧上限 ${set.plimCmH2O} 以上`);
  const ti = set.mode === 'VCV' ? vcTi(set) + set.eipS : set.tiS, maxTi = period(set) - K.minTiS.value;
  if (ti > maxTi) e.push(`吸気時間${set.mode === 'VCV' ? '（＋EIP）' : ''} ${ti.toFixed(2)} s が呼吸周期から最短呼気時間を引いた ${maxTi.toFixed(2)} s を超える`);
  if (set.mode === 'VCV' && vcTi(set) < K.minTiS.value) e.push(`一回換気量と流量から決まる吸気時間 ${vcTi(set).toFixed(2)} s が最短 ${K.minTiS.value} s 未満`);
  return e;
}

/** 設定変更に伴う状態の更新（VS setMode(): モードが変わったら呼吸の時刻とアラーム抑止をリセットし、バックアップを解除） */
export function onVentSettingsChange(s: VentState, prev: VentSettings, next: VentSettings): VentState {
  if (prev.mode === next.mode) return s;
  return { ...s, backup: false, lastStart: s.t, lastMand: s.t, modeT: s.t };
}

/** バックアップ換気の解除（VS アラーム欄の「バックアップ解除」ボタン） */
export function releaseBackup(s: VentState): VentState {
  return { ...s, backup: false, lastStart: s.t };
}

export type Phase = 'insp' | 'exp' | 'eip' | 'ihold' | 'ehold';
export type BreathType = 'VC' | 'PC' | 'PS';
export type Trigger = '時間' | '患者';

/** 1 呼吸の記録（VS hist の要素）。VTi/VTe は mL、VTp は L */
export interface BreathRecord {
  t: number; end: number; interval: number; VTi: number; VTe: number; VTp: number; PIP: number; Pmean: number;
  Ti: number; Te: number; trig: Trigger; plim: boolean; btype: BreathType; PplatTrue: number; autoPEEP: number; EEP: number;
  /** この呼吸の間の設定 PEEP。途中で変わった呼吸は null */
  peepCmH2O: number | null;
}

interface CurrentBreath {
  t0: number; PIP: number; VTi: number; VTe: number; PawInt: number; Ti: number; Vstart: number; Vend: number;
  qpk: number; plim: boolean; trig: Trigger; btype: BreathType; peepCmH2O: number | null;
}

interface Measurement { value: number; at: number; key: string }

export interface VentState {
  t: number; mph: number; V: number; phase: Phase; pt: number; lastStart: number; lastMand: number; prevInterval: number;
  started: boolean; backup: boolean; holdI: boolean; holdE: boolean; Paw: number; Qm: number; Qp: number; volTrace: number;
  co2: number; ve: number; co2max: number; etco2: number | null; pet: number; cslope: number; btype: BreathType; Prel: number;
  trigAt: number | null; pmLP: number; modeT: number; b: CurrentBreath;
  hist: BreathRecord[]; last: BreathRecord | null; plimCount: number;
  pplat: Measurement | null; peepTotal: Measurement | null;
  /** 回路開放（開放式吸引など）。換気が止まる */
  circuitOpen: boolean;
  /** 回路開放（換気停止）が始まった時刻 s。開放中でなければ null（MR-009） */
  offStart: number | null;
  /** バックアップ中に連続した患者トリガの回数（MR-015） */
  backupTrig: number;
  /** 最後に換気が止まっていた時刻（VS sim.offEnd） */
  offEnd: number | null;
}

interface Lung { Ri: number; Re: number; C: number; G: number; efl: number | undefined }

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

/** VS lung()。肺の値は PatientState から（患者タイプ表は presets.ts に移した） */
export function lungOf(patient: PatientState): Lung {
  const r = patient.respiratory;
  return {
    Ri: r.resistanceCmH2OPerLps,
    Re: r.resistanceExpCmH2OPerLps ?? r.resistanceCmH2OPerLps,
    C: r.complianceMlPerCmH2O / 1000,
    G: r.leakLpsPerCmH2O ?? 0,
    efl: r.expFlowLimitVolumeL,
  };
}
const pel = (L: Lung, V: number) => V / L.C;

const ventOff = (s: VentState) => s.circuitOpen;
const period = (set: VentSettings) => 60 / set.rrPerMin;
const pe = (set: VentSettings) => set.peepCmH2O;
const vcTi = (set: VentSettings) =>
  set.vcBy === 'flow' ? set.vtMl / 1000 / ((set.flowLpm / 60) * FLOW_MEAN[set.wave]) : set.tiS;
function effTi(set: VentSettings, vc = false) {
  return Math.max(K.minTiS.value, Math.min(vc ? vcTi(set) : set.tiS, period(set) - (vc ? set.eipS : 0) - K.minTiS.value));
}
/** PEEP からの上乗せ圧。Pinsp は絶対圧（MR-016）、Psupp は PEEP 上 */
const inspP = (set: VentSettings, type: BreathType) => (type === 'PS' ? set.psCmH2O : set.pinspCmH2O - set.peepCmH2O);
function newType(set: VentSettings, s: VentState): BreathType {
  if (set.mode === 'VCV') return 'VC';
  if (set.mode === 'PCV') return 'PC';
  return s.backup ? 'PC' : 'PS';
}

/** VS pmus(): 自発呼吸の吸気筋圧 */
function pmus(patient: PatientState, s: VentState) {
  const eff = patient.respiratory.spontaneousEffortCmH2O ?? 0;
  const rate = patient.respiratory.spontaneousRrPerMin ?? 0;
  if (eff <= 0 || rate <= 0) return 0;
  const per = 60 / rate, tt = (s.mph % 1) * per, Tm = Math.min(K.spontInspMaxS.value, K.spontInspFraction.value * per);
  return tt < Tm ? eff * Math.sin((Math.PI * tt) / Tm) : 0;
}

/** VS deadFrac() と petCO2()（患者タイプ別の基礎値は PatientState に移した） */
function deadFrac(patient: PatientState, s: VentState) {
  let d = patient.respiratory.alveolarDeadSpaceFraction ?? 0.04;
  d += Math.max(0, K.deadFracMapThresholdMmHg.value - patient.circulation.mapMmHg) * K.deadFracPerMapMmHg.value;
  const pp = s.last && s.last.PplatTrue;
  if (pp && pp > K.deadFracPplatThresholdCmH2O.value) d += (pp - K.deadFracPplatThresholdCmH2O.value) * K.deadFracPerPplat.value;
  return clamp(d, K.deadFracMin.value, K.deadFracMax.value);
}
/** 過膨張（Pplat 高値）による肺胞死腔の増加分（deadFrac の Pplat 項。MR-010 で肺胞換気量にも効かせる） */
function overdistDeadFrac(s: VentState) {
  const pp = s.last && s.last.PplatTrue;
  return pp && pp > K.deadFracPplatThresholdCmH2O.value ? (pp - K.deadFracPplatThresholdCmH2O.value) * K.deadFracPerPplat.value : 0;
}
const petCO2 = (patient: PatientState, s: VentState) => patient.gasExchange.paco2MmHg * (1 - deadFrac(patient, s));

/** 測定値（プラトー圧など）は換気設定と肺が同じ間だけ有効（VS measKey: アラーム設定は含めない） */
const measKey = (set: VentSettings, patient: PatientState) => {
  const vent = (['mode', 'vcBy', 'flowLpm', 'vtMl', 'wave', 'pinspCmH2O', 'psCmH2O', 'rrPerMin', 'tiS', 'eipS', 'peepCmH2O',
    'fio2Pct', 'triggerLpm', 'riseS', 'esensPct'] as const).map((k) => set[k]);
  return JSON.stringify([vent, lungOf(patient)]);
};

function newBreath(t: number, V: number, trig: Trigger, btype: BreathType, peepCmH2O: number): CurrentBreath {
  return { t0: t, PIP: -99, VTi: 0, VTe: 0, PawInt: 0, Ti: 0, Vstart: V, Vend: V, qpk: 0, plim: false, trig, btype, peepCmH2O };
}

/** VS 初期化: PEEP で釣り合う肺気量から呼気相で始める */
export function initVentState(patient: PatientState, set: VentSettings): VentState {
  const L = lungOf(patient);
  let lo = 0, hi = 5;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (pel(L, m) < pe(set)) lo = m; else hi = m; }
  const V = (lo + hi) / 2;
  return {
    t: 0, mph: 0, V, phase: 'exp', pt: 0, lastStart: -4, lastMand: -4, prevInterval: 4, started: false, backup: false,
    holdI: false, holdE: false, Paw: 5, Qm: 0, Qp: 0, volTrace: 0, co2: 0, ve: 0, co2max: 0, etco2: null, pet: 38,
    cslope: 0.04, btype: 'VC', Prel: 0, trigAt: null, pmLP: 0, modeT: 0, b: newBreath(0, V, '時間', 'VC', pe(set)),
    hist: [], last: null, plimCount: 0, pplat: null, peepTotal: null, circuitOpen: false, offEnd: null, offStart: null, backupTrig: 0,
  };
}

function expireMeas(s: VentState, key: string) {
  for (const k of ['pplat', 'peepTotal'] as const) {
    const m = s[k];
    if (m && (s.t - m.at > K.measExpiryS.value || m.key !== key)) s[k] = null;
  }
}

function startBreath(patient: PatientState, s: VentState, set: VentSettings, trig: Trigger, type: BreathType) {
  // 記録には終わる呼吸の開始トリガ（b.trig）を残し、引数 trig は次の呼吸に使う
  const t = s.t, b = s.b, L = lungOf(patient);
  if (s.started) {
    const t0 = b.t0, interval = t - t0;
    const rec: BreathRecord = {
      t: t0, end: t, interval, VTi: b.VTi * 1000, VTe: b.VTe * 1000, VTp: b.Vend - b.Vstart,
      PIP: b.PIP, Pmean: b.PawInt / interval, Ti: b.Ti, Te: interval - b.Ti, trig: b.trig, plim: b.plim, btype: b.btype,
      PplatTrue: pel(L, b.Vend), autoPEEP: Math.max(0, pel(L, s.V) - pe(set)), EEP: s.Paw, peepCmH2O: b.peepCmH2O,
    };
    s.last = rec;
    s.hist.push(rec);
    while (s.hist.length && (s.hist[0]?.end ?? Infinity) < t - K.histWindowS.value) s.hist.shift();
    s.prevInterval = interval;
    s.plimCount = rec.plim ? K.plimHoldBreaths.value : Math.max(0, s.plimCount - 1);
    expireMeas(s, measKey(set, patient));
  }
  if (s.started) s.etco2 = s.co2max;
  s.co2max = 0;
  s.started = true; s.lastStart = t; s.phase = 'insp'; s.pt = 0; s.volTrace = 0; s.btype = type;
  s.trigAt = null;
  if (trig === '時間' || !s.backup) s.backupTrig = 0; // 時間トリガが挟まれば「連続」は途切れる
  if (type !== 'PS') s.lastMand = t;
  s.b = newBreath(t, s.V, trig, type, pe(set));
}

function toExp(s: VentState, set: VentSettings) {
  s.phase = 'exp'; s.pt = 0; s.ve = 0; s.Prel = Math.max(0, s.Paw - pe(set));
}

function endInsp(patient: PatientState, s: VentState, set: VentSettings, allowHold: boolean) {
  s.b.Ti = s.pt; s.b.Vend = s.V; s.pt = 0; s.ve = 0; s.Prel = Math.max(0, s.Paw - pe(set));
  s.pet = petCO2(patient, s);
  s.cslope = patient.respiratory.capnoPhase3Slope ?? 0.04;
  if (!allowHold) { s.phase = 'exp'; return; }
  if (s.btype === 'VC' && set.eipS > 0) s.phase = 'eip';
  else if (s.holdI) { s.holdI = false; s.phase = 'ihold'; }
  else s.phase = 'exp';
}

/** VS flowVC(): 量規定換気の流量波形（係数 0.75・0.25 は波形の定義） */
function flowVC(set: VentSettings, pt: number, Ti: number) {
  const vt = set.vtMl / 1000, m = vt / Ti;
  switch (set.wave) {
    case 'decel': return (m / FLOW_MEAN.decel) * (1 - (0.75 * pt) / Ti);
    case 'accel': return (m / FLOW_MEAN.accel) * (0.25 + (0.75 * pt) / Ti);
    case 'sine': return ((m * Math.PI) / 2) * Math.sin((Math.PI * pt) / Ti);
    default: return m;
  }
}

/** VS capno(): 呼気中のメインストリーム CO2 */
function capno(patient: PatientState, s: VentState, Qp: number) {
  const DT = K.dtS.value;
  let tgt = 0;
  if (s.phase === 'exp' && !ventOff(s)) {
    if (Qp < 0) s.ve -= Qp * DT;
    const vd = (patient.respiratory.deadSpaceMl ?? 150) / 1000, ob = patient.respiratory.obstructiveAirway ? 1 : 0;
    const pet = s.pet, p3 = pet * (1 - s.cslope), a = 0.5 * vd, b = vd * (1.1 + K.capnoObstructiveSpread.value * ob), x = s.ve;
    if (x > b) tgt = p3 + (pet - p3) * Math.min(1, s.pt / clamp(s.last ? s.last.Te : 2, 0.5, 6));
    else if (x > a) { const u = (x - a) / (b - a); tgt = p3 * u * u * (3 - 2 * u); }
  } else if (s.phase === 'ehold') tgt = s.co2; // 流れが無いのでセンサは最後の値を保つ
  s.co2 += (tgt - s.co2) * (1 - Math.exp(-DT / K.capnoTauS.value));
  if (s.co2 > s.co2max) s.co2max = s.co2;
}

/** 1 ms 進める（s を書き換える。外部 API は stepVentilator を使う） */
function step1(patient: PatientState, s: VentState, set: VentSettings) {
  const DT = K.dtS.value;
  const L = lungOf(patient), V = s.V, Pel = pel(L, V), pm = pmus(patient, s), b = s.b;
  if (b.peepCmH2O !== pe(set)) b.peepCmH2O = null;
  s.pmLP += ((pm - s.pmLP) * DT) / K.servoTauS.value;
  let Paw: number, Qp: number, Qm: number;
  if (ventOff(s)) {
    if (s.phase !== 'exp') { s.phase = 'exp'; s.pt = 0; s.Prel = 0; }
    // MR-012（教員判断）: 開放前の EtCO2 を再接続後に持ち越さない。再接続後は最初の呼気が測れるまで 0
    s.etco2 = null; s.co2max = 0;
    Paw = 0; Qp = (pm - Pel - K.openCircuitPullCmH2O.value) / L.Re; Qm = 0;
  } else if (s.phase === 'insp') {
    if (s.btype === 'VC') {
      const Ti = effTi(set, true), q = flowVC(set, Math.min(s.pt, Ti), Ti);
      const leak = L.G * Math.max(0, s.Paw);
      Qm = q; Qp = q - leak; Paw = L.Ri * Qp + Pel - pm;
      if (s.pt >= Ti) endInsp(patient, s, set, true);
    } else {
      // Slope 0 は即時に設定圧（0/0 の NaN を避ける）
      const rise = set.riseS > 0 ? 1 - Math.exp((-K.riseFactor.value * s.pt) / set.riseS) : 1;
      const Pc = pe(set) + inspP(set, s.btype) * rise;
      Paw = Pc - K.servoGain.value * (pm - s.pmLP);
      Qp = (Paw + pm - Pel) / L.Ri; Qm = Qp + L.G * Math.max(0, Paw);
      if (s.btype === 'PS') {
        b.qpk = Math.max(b.qpk, Qm);
        if ((s.pt > K.psMinCycleS.value && Qm < (set.esensPct / 100) * b.qpk) || s.pt > K.psMaxTiS.value) endInsp(patient, s, set, true);
      } else if (s.pt >= effTi(set)) endInsp(patient, s, set, true);
    }
    if (Paw > set.plimCmH2O && s.phase === 'insp') { b.plim = true; endInsp(patient, s, set, false); }
    if (Qm > 0) b.VTi += Qm * DT;
  } else if (s.phase === 'eip' || s.phase === 'ihold') {
    Qp = 0; Qm = 0; Paw = Pel - pm;
    const dur = s.phase === 'eip' ? set.eipS : K.holdS.value;
    if (s.pt >= dur) {
      s.pplat = { value: Paw, at: s.t, key: measKey(set, patient) };
      if (s.phase === 'eip') b.Ti += s.pt; // EIP は I:E では吸気に含める
      if (s.phase === 'eip' && s.holdI) s.holdI = false;
      s.Paw = Paw; toExp(s, set);
    }
  } else if (s.phase === 'ehold') {
    Qp = 0; Qm = 0; Paw = Pel - pm;
    if (s.pt >= K.holdS.value) {
      s.peepTotal = { value: Paw, at: s.t, key: measKey(set, patient) };
      startBreath(patient, s, set, '時間', newType(set, s));
    }
  } else {
    const Re = L.efl ? L.Re * clamp((L.efl / Math.max(V, 0.01)) ** 3, K.efflMinFactor.value, K.efflMaxFactor.value) : L.Re;
    const Pv = pe(set) + s.Prel * Math.exp(-s.pt / K.releaseTauS.value);
    let Rv = K.expValveOutCmH2OPerLps.value;
    Qp = (Pv + pm - Pel) / (Re + Rv);
    if (Qp > 0) { Rv = K.expValveInCmH2OPerLps.value; Qp = (Pv + pm - Pel) / (Re + Rv); }
    Paw = Pv - Rv * Qp; Qm = Qp + L.G * Math.max(0, Paw);
    if (Qm < 0) b.VTe += -Qm * DT;
    const since = s.t - s.lastStart;
    const timed = (set.mode !== 'PSV' || s.backup) && since >= period(set);
    if (s.pt > K.triggerBlankS.value && Qp * 60 > set.triggerLpm && !s.holdE && s.trigAt === null) s.trigAt = s.t;
    if (s.trigAt !== null && s.t - s.trigAt >= K.triggerDelayS.value) {
      // MR-015: バックアップ中に患者トリガが連続 backupReleaseTriggers 回続いたら PSV に自動復帰
      if (set.mode === 'PSV' && s.backup && ++s.backupTrig >= K.backupReleaseTriggers.value) s.backup = false;
      startBreath(patient, s, set, '患者', newType(set, s));
    }
    else if (timed) {
      if (s.holdE) { s.holdE = false; s.phase = 'ehold'; s.pt = 0; } else startBreath(patient, s, set, '時間', newType(set, s));
    } else if (set.mode === 'PSV' && !s.backup) {
      if (s.holdE && s.pt > 0.6) { s.holdE = false; s.phase = 'ehold'; s.pt = 0; }
      else if (since > set.apneaS) s.backup = true;
    }
  }
  capno(patient, s, Qp);
  s.V = Math.max(0, V + Qp * DT);
  s.Paw = Paw; s.Qm = Qm; s.Qp = Qp;
  s.b.PIP = Math.max(s.b.PIP, Paw); s.b.PawInt += Paw * DT;
  s.volTrace += Qm * DT * 1000;
  if (ventOff(s)) { s.offEnd = s.t; s.offStart ??= s.t; } else s.offStart = null; // offEnd は VS relax() の sim.offEnd
  s.t += DT; s.pt += DT;
  const rate = patient.respiratory.spontaneousRrPerMin ?? 0;
  if (rate > 0) s.mph += (DT * rate) / 60;
}

/** 内部刻み 1 ms で n ステップ進めた新しい状態を返す（引数は変更しない） */
export function stepVentilatorN(patient: PatientState, state: VentState, set: VentSettings, n: number): VentState {
  const s = structuredClone(state);
  for (let i = 0; i < n; i++) step1(patient, s, set);
  return s;
}

/** リークの判定に使う呼吸の数（画面の説明も同じ数で計算する） */
export const LEAK_BREATHS = 4;

/** 呼吸記録のうち直近 30 秒（最大 n 件）。VS recentBreaths() */
export function recentBreaths(s: VentState, n: number) {
  return s.hist.filter((h) => h.end > s.t - K.recentWindowS.value).slice(-n);
}
function breathSpan(s: VentState, recent: BreathRecord[]) {
  const first = recent[0], lastRec = recent[recent.length - 1];
  if (!first || !lastRec) return 0;
  const covered = lastRec.end - first.t, avg = covered / recent.length;
  return covered + Math.max(0, s.t - s.lastStart - avg);
}

/** 肺胞換気量 L/min（VS minuteVA()）。解剖学的死腔は PatientState.deadSpaceMl */
export function minuteVA(patient: PatientState, s: VentState) {
  const recent = recentBreaths(s, 3);
  if (!recent.length) return K.minVentilationLpm.value;
  const span = breathSpan(s, recent);
  const vd = (patient.respiratory.deadSpaceMl ?? 150) / 1000;
  const va = (recent.reduce((a, h) => a + Math.max(0, h.VTp - vd), 0) * 60) / span;
  // MR-010（教員判断 2026-12-07）: 過膨張の死腔は換気に寄与しない → PaCO2 が上がる（vent-sim はカプノのみ）
  const overdist = Math.min(K.deadFracMax.value, overdistDeadFrac(s));
  return Math.max(K.minVentilationLpm.value, va * (1 - overdist));
}

/** 分時換気量 L/min と呼吸回数 /min（VS minuteStats()） */
export function minuteStats(s: VentState) {
  const recent = recentBreaths(s, 8);
  if (!recent.length) return { MV: 0, f: 0 };
  const span = breathSpan(s, recent);
  const vte = recent.reduce((a, h) => a + h.VTe, 0);
  return { MV: ((vte / 1000) * 60) / span, f: (recent.length * 60) / span };
}

/**
 * 人工呼吸器のアラーム（VS computeAlarms() のうち機器側の項目）。
 * SpO2 低下・血圧低下は vent-sim では呼吸器画面に出していたが、CE-sim では生体情報モニタが担当するので含めない。
 */
export function ventAlarms(s: VentState, set: VentSettings): Alarm[] {
  const a: Alarm[] = [], last = s.last, ms = minuteStats(s), warm = s.t - s.modeT > K.alarmWarmupS.value;
  if (s.circuitOpen) a.push({ code: 'CIRCUIT_OPEN', priority: 'high', label: '回路開放（開放式吸引中）' });
  if (s.plimCount > 0) a.push({ code: 'PAW_HIGH', priority: 'high', label: '気道内圧上限' });
  if (s.backup) a.push({ code: 'APNEA_BACKUP', priority: 'high', label: '無呼吸・バックアップ換気中' });
  // MR-014: apneaS を超えて呼吸が始まらない（回路開放など送気停止）。PSV は通常バックアップへ移るので、
  // ここに来るのは回路開放中でバックアップ判定が止まっているとき（教員判断 2026-12-07）。
  // 周期 60/RR > apneaS の設定でも鳴らす（Tapn の定義どおり、教員判断）。操作者の呼気ホールド中の時間は数えない（ホールド後は必ず次の呼吸が始まる）
  else if (s.t - s.lastStart - (s.phase === 'ehold' ? s.pt : 0) > set.apneaS) a.push({ code: 'APNEA', priority: 'high', label: '無呼吸' });
  // PS 0（CPAP）の呼吸は最高圧が PEEP なので対象外
  if (last && last.PIP < set.ploCmH2O && !(last.btype === 'PS' && set.psCmH2O === 0)) a.push({ code: 'PAW_LOW', priority: 'high', label: '気道内圧下限' });
  if (warm) {
    if (ms.MV < set.mvLoLpm) a.push({ code: 'MV_LOW', priority: 'high', label: '分時換気量下限' });
    else if (ms.MV > set.mvHiLpm) a.push({ code: 'MV_HIGH', priority: 'medium', label: '分時換気量上限' });
    if (ms.f > set.fHiPerMin) a.push({ code: 'RR_HIGH', priority: 'medium', label: '呼吸回数上限' });
  }
  if (last && last.Ti > last.Te) a.push({ code: 'IE_INVERSE', priority: 'medium', label: 'I:E比 逆転' });
  // PEEP を変えた後に始まった呼吸が終わるまでは判定しない。前の呼吸の圧を新しい設定と比べないため（教員判断 2026-12-23）
  if (last && last.peepCmH2O === pe(set) && last.EEP < pe(set) - K.peepLowMarginCmH2O.value) a.push({ code: 'PEEP_LOW', priority: 'medium', label: 'PEEP圧低下' });
  const rb = recentBreaths(s, LEAK_BREATHS), sVi = rb.reduce((x, h) => x + h.VTi, 0), sVe = rb.reduce((x, h) => x + h.VTe, 0);
  if (sVi > K.leakMinVtiMl.value && sVe < sVi * K.leakRatio.value) a.push({ code: 'LEAK', priority: 'medium', label: 'リーク（VTe低下）' });
  const DP = s.pplat ? s.pplat.value - pe(set) : null;
  if (s.pplat && s.pplat.value > K.pplatWarnCmH2O.value) a.push({ code: 'PPLAT_HIGH', priority: 'info', label: '圧損傷注意：プラトー圧 30超' });
  else if (DP !== null && DP > K.drivingPressureWarnCmH2O.value) a.push({ code: 'DP_HIGH', priority: 'info', label: '圧損傷注意：駆動圧 15超' });
  if (set.fio2Pct >= K.fio2WarnPct.value) a.push({ code: 'FIO2_HIGH', priority: 'info', label: '酸素中毒注意：FiO2 60%以上' });
  if (set.peepCmH2O >= K.peepWarnCmH2O.value) a.push({ code: 'PEEP_HIGH', priority: 'info', label: 'PEEP 20以上：圧損傷・循環抑制に注意' });
  return a;
}
