import { PHYSIOLOGY as M } from './params';
import type { PatientState } from './types';

/**
 * 共通生理モデル（ガス交換・循環）。vent-sim index.html の sat / shunt / targets / relax（sat・shunt・targets・relax）を純関数へ移植。
 * 換気の入力（肺胞換気量・平均気道内圧など）は気道を担当する機器が effects として渡す。
 * 未移植（後続 Phase）: 疾患・ケアによるシャント加算（硬化・痰・吸引・気胸等）、リクルートメント、APRV の時間平均圧、
 * ウィーニング疲労、緊張性気胸・RM 中の循環変化。
 */
export interface PhysiologyInputs {
  alveolarVentilationLpm: number;
  fio2: number; // PHYSIOLOGY.minFio2（0.10）〜1.0。麻酔器の低流量では室内気より薄くなる（MR-024）
  peepCmH2O: number;
  meanAirwayPressureCmH2O: number;
  autoPeepCmH2O: number;
  apnea: boolean;
  /** 換気再開直後、肺胞換気量の窓に無呼吸の空白が残る間は PaCO2 を上げない（VS relax()） */
  holdPaco2Rise?: boolean;
  /** 無呼吸の継続時間 s（MR-009: FRC の酸素貯蔵が減って PAO2 が下がる）。無いときは 0 */
  apneaDurationS?: number;
  /** 揮発性麻酔薬の MAC（呼気終末濃度 ÷ 年齢を考えた MAC）。血圧を下げ、低血圧→頻脈の反射を鈍らせる。無いときは 0 */
  anestheticMac?: number;
  /** 吸気に残る CO2 の分圧 mmHg（再呼吸。麻酔器の CO2 吸収剤が枯れると 0 より大きくなる）。無いときは 0 */
  inspiredCo2MmHg?: number;
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/** Severinghaus の酸素解離曲線近似（0–1）。VS HB・sat() */
export function saturation(po2MmHg: number): number {
  const p = Math.max(po2MmHg, 0.1);
  return 1 / (23400 / (p * p * p + 150 * p) + 1);
}

const o2Content = (po2MmHg: number) =>
  M.o2BindingMlPerG.value * M.hemoglobinGPerDl.value * saturation(po2MmHg) + M.o2SolubilityMlPerDlMmHg.value * po2MmHg;

/**
 * 無呼吸中の PAO2 低下速度 mmHg/s（MR-009）。
 * FRC は患者ごとに持てる（麻酔患者は下がる。段階 6g）。省略時は生理モデルの既定値
 */
export const apneaPao2FallMmHgPerS = (frcMl: number = M.apneaFrcMl.value) =>
  (M.apneaVo2MlPerMin.value / 60) * M.alveolarGasConstMmHg.value / frcMl;

/** PEEP 依存のシャント率。VS shunt() のうち患者タイプ分のみ */
export function shuntFraction(r: PatientState['respiratory'], peepCmH2O: number): number {
  const s0 = r.shuntBaseFraction ?? 0.05;
  const smin = r.shuntMinFraction ?? 0.04;
  const ref = M.shuntRefPeepCmH2O.value;
  let s: number;
  if (peepCmH2O >= ref) s = smin + (s0 - smin) * Math.exp(-(peepCmH2O - ref) / M.shuntPeepDecayCmH2O.value);
  else {
    // vent-sim: knee・ARDS・(s0−smin)>0.1 の肺は虚脱しやすい → shuntRecruitable に集約
    const slope = r.shuntRecruitable || s0 - smin > 0.1
      ? M.shuntSlopeRecruitablePerCmH2O.value
      : M.shuntSlopeStablePerCmH2O.value;
    s = s0 + (ref - peepCmH2O) * slope;
  }
  return clamp(s, M.shuntClipMinFraction.value, M.shuntClipMaxFraction.value);
}

/** 定常状態の目標値。VS targets()（L898–） */
export function targets(patient: PatientState, inp: PhysiologyInputs) {
  const g = patient.gasExchange;
  const va = Math.max(M.minVentilationLpm.value, inp.alveolarVentilationLpm);
  const vco2 = g.vco2MlPerMin ?? M.defaultVco2MlPerMin.value;
  // 教員判断 2026-12-24 §6-2: 再呼吸は加算形。吸い込んだ CO2 のぶんだけ肺胞気の CO2 が底上げされる
  // （向きの根拠は『臨床麻酔科学書』PDF p.166。上限クリップの内側に置くので、PaCO2 は 150 mmHg を超えない）
  const paco2 = clamp(
    Math.max(0, inp.inspiredCo2MmHg ?? 0) + (M.alveolarVentilationConst.value * vco2) / va,
    M.paco2MinMmHg.value, M.paco2MaxMmHg.value);
  // 肺胞気式は現在の PaCO2 を使う（vent-sim と同じ）
  // MR-009（教員判断 2026-12-07）: 無呼吸中は FRC の O2 が VO2 で消費され、PAO2 が VO2·713/FRC [mmHg/s] で下がる
  const apneaDropMmHg = inp.apnea ? (inp.apneaDurationS ?? 0) * apneaPao2FallMmHgPerS(patient.respiratory.frcMl) : 0;
  const pAo2 = Math.max(M.pao2FloorMmHg.value,
    inp.fio2 * M.alveolarGasConstMmHg.value - g.paco2MmHg / M.respiratoryQuotient.value - apneaDropMmHg);
  const s = shuntFraction(patient.respiratory, inp.peepCmH2O);
  const ca = o2Content(pAo2) - (M.avO2DiffMlPerDl.value * s) / (1 - s);
  // 動脈血酸素含量から PaO2 を二分法で逆算（VS targets()）
  let lo = 5;
  let hi = Math.max(pAo2, 30);
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (o2Content(mid) < ca) lo = mid;
    else hi = mid;
  }
  const pao2 = (lo + hi) / 2;

  const spo2Now = saturation(g.pao2MmHg) * 100;
  const hyperCo2 = Math.max(0, g.paco2MmHg - M.hypercapniaThresholdMmHg.value);
  // 教員判断 2026-12-24 §6-3: MAC → 血圧は乗算で、MR-001 の下限クリップの内側に置く
  const mac = Math.max(0, inp.anestheticMac ?? 0);
  const macMapFactor = 1 - M.macMapFractionPerMac.value * Math.min(mac, M.macMapCapMac.value);
  const map = Math.max(
    M.mapFloorMmHg.value, // MR-001: 線形式のままだと極端な Pmean・auto-PEEP で負になる
    macMapFactor * (
    M.baselineMapMmHg.value -
    Math.max(0, inp.meanAirwayPressureCmH2O - M.mapPmeanThresholdCmH2O.value) * M.mapPerPmeanMmHgPerCmH2O.value -
    inp.autoPeepCmH2O * M.mapPerAutoPeepMmHgPerCmH2O.value +
    hyperCo2 * M.mapPerPaco2MmHgPerMmHg.value -
    Math.max(0, M.mapHypoxiaThresholdPct.value - spo2Now) * M.mapPerHypoxiaMmHgPerPct.value),
  );
  // 教員判断 2026-12-24 §6-4: 低血圧→頻脈のゲインを MAC で減弱させる（薬剤別の心拍数作用は入れない）
  // 頭打ちは MAP・自発呼吸の抑制と同じ 2 MAC にそろえる（反射が完全に消える濃度は決めない）
  const baroGain = Math.max(0, 1 - M.macBaroFractionPerMac.value * Math.min(mac, M.macMapCapMac.value));
  const hr =
    M.baselineHrBpm.value +
    Math.max(0, M.hrHypoxiaThresholdPct.value - spo2Now) * M.hrPerHypoxiaBpmPerPct.value +
    hyperCo2 * M.hrPerPaco2BpmPerMmHg.value +
    Math.max(0, M.hrHypotensionThresholdMmHg.value - map) * M.hrPerHypotensionBpmPerMmHg.value * baroGain;
  return { paco2MmHg: paco2, pao2MmHg: pao2, mapMmHg: map, hrBpm: hr, shuntFraction: s };
}

/**
 * シナリオ開始時に、与えた換気条件の定常状態へ一気に揃える（VS settleGas()）。
 * これが無いと ARDS 患者でも正常値から時定数で下がり始め、アラームの時刻がずれる。
 */
export function settlePhysiology(patient: PatientState, inp: PhysiologyInputs): PatientState {
  let g = { ...patient.gasExchange, fio2: inp.fio2 };
  let c = { ...patient.circulation };
  let s = patient.respiratory.shuntFraction;
  for (let i = 0; i < M.settleIterations.value; i++) {
    const t = targets({ ...patient, gasExchange: g, circulation: c }, inp);
    g = { ...g, paco2MmHg: t.paco2MmHg, pao2MmHg: t.pao2MmHg };
    c = { ...c, mapMmHg: t.mapMmHg, hrBpm: t.hrBpm };
    s = t.shuntFraction;
  }
  const hco3 = g.hco3MEqPerL ?? 24;
  const pp = M.pulsePressureMmHg.value;
  return {
    ...patient,
    respiratory: { ...patient.respiratory, ...(s === undefined ? {} : { shuntFraction: s }) },
    gasExchange: {
      ...g,
      spo2Pct: saturation(g.pao2MmHg) * 100,
      ph: M.pkaBicarbonate.value + Math.log10(hco3 / (M.co2SolubilityMMolPerMmHg.value * g.paco2MmHg)),
    },
    circulation: { ...c, sbpMmHg: c.mapMmHg + (2 / 3) * pp, dbpMmHg: c.mapMmHg - (1 / 3) * pp },
  };
}

/** dtS 秒だけ進めた新しい患者状態を返す（入力は変更しない）。VS relax()（L919–） のガス・循環部分 */
export function stepPhysiology(patient: PatientState, inp: PhysiologyInputs, dtS: number): PatientState {
  const g = patient.gasExchange;
  const c = patient.circulation;
  const t = targets(patient, inp);
  const k = (tauS: number) => 1 - Math.exp(-dtS / tauS);

  const paco2 = inp.apnea
    ? Math.min(M.paco2MaxMmHg.value, g.paco2MmHg + M.apneaPaco2RiseMmHgPerS.value * dtS)
    : inp.holdPaco2Rise && t.paco2MmHg > g.paco2MmHg
      ? g.paco2MmHg
      : g.paco2MmHg + (t.paco2MmHg - g.paco2MmHg) * k(M.tauPaco2S.value);
  const pao2 = g.pao2MmHg + (t.pao2MmHg - g.pao2MmHg) * k(M.tauPao2S.value);
  const map = c.mapMmHg + (t.mapMmHg - c.mapMmHg) * k(M.tauCirculationS.value);
  const hr = c.hrBpm + (t.hrBpm - c.hrBpm) * k(M.tauCirculationS.value);
  const hco3 = g.hco3MEqPerL ?? 24;
  const pp = M.pulsePressureMmHg.value;

  return {
    ...patient,
    tMs: patient.tMs + Math.round(dtS * 1000),
    respiratory: { ...patient.respiratory, shuntFraction: t.shuntFraction },
    gasExchange: {
      ...g,
      fio2: inp.fio2,
      paco2MmHg: paco2,
      pao2MmHg: pao2,
      spo2Pct: saturation(pao2) * 100,
      ph: M.pkaBicarbonate.value + Math.log10(hco3 / (M.co2SolubilityMMolPerMmHg.value * paco2)),
    },
    circulation: { ...c, mapMmHg: map, hrBpm: hr, sbpMmHg: map + (2 / 3) * pp, dbpMmHg: map - (1 / 3) * pp },
  };
}
