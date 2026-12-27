import { PHYSIOLOGY } from './params';
import type { PatientState } from './types';

/**
 * 患者プリセット。肺の値は vent-sim index.html の PT（L534–543）、初期ガス・循環は gas（L617）と PDEF（L592）から。
 * 仕様区分: edu_model（vent-sim docs/development/ventilator-model.md では「要専門家確認」）。
 * 抵抗は vent-sim の吸気側 Ri を代表値に採用（呼気側 Re は人工呼吸器移植時に extensions で扱う）。
 */
const adultBase = (): PatientState => ({
  schemaVersion: '0.3.0',
  tMs: 0,
  // vent-sim PDEF: sex M, height 163 cm。体重は vent-sim の前提 60 kg
  demographics: { patientType: 'adult', sex: 'M', ageY: 60, heightCm: 163, weightKg: 60 },
  respiratory: {
    airwaySource: 'ventilator',
    complianceMlPerCmH2O: 50,
    resistanceCmH2OPerLps: 8,
    resistanceExpCmH2OPerLps: 8,
    deadSpaceMl: 150,
    // vent-sim deadFrac() の患者タイプ別基礎値と endInsp() の cslope
    alveolarDeadSpaceFraction: 0.04,
    capnoPhase3Slope: 0.04,
    obstructiveAirway: false,
    // 正常肺のシャント率。0.05／0.04 では A-aDO2 が教科書の正常値を超えたので下げた（書籍検証 第1回・第13回）
    shuntBaseFraction: 0.025,
    shuntMinFraction: 0.02,
    shuntRecruitable: false,
  },
  gasExchange: {
    fio2: 0.5,
    paco2MmHg: 40,
    pao2MmHg: 95,
    spo2Pct: 97,
    etco2MmHg: 35,
    ph: 7.4,
    hco3MEqPerL: 24,
    vco2MlPerMin: 200,
  },
  // SBP/DBP は MAP 93 と脈圧 40 から（atlan-sim circulation.ts の 2/3・1/3 配分）
  circulation: { hrBpm: 78, mapMmHg: 93, sbpMmHg: 93 + (2 / 3) * 40, dbpMmHg: 93 - (1 / 3) * 40, tempC: 36.8 },
  cardiacElectrical: { rhythm: 'sinus', intrinsicRateBpm: 78 },
});

export const PATIENT_PRESETS: Record<string, () => PatientState> = {
  'adult-normal': adultBase,
  'adult-ards-moderate': () => {
    const p = adultBase();
    p.respiratory = {
      ...p.respiratory,
      complianceMlPerCmH2O: 25,
      resistanceCmH2OPerLps: 10,
      resistanceExpCmH2OPerLps: 10,
      shuntBaseFraction: 0.35,
      shuntMinFraction: 0.1,
      shuntRecruitable: true,
      alveolarDeadSpaceFraction: 0.08,
      capnoPhase3Slope: 0.08,
    };
    return p;
  },
  /**
   * 全身麻酔・仰臥位・筋弛緩の患者（段階 6g、MR-026）。
   * 横隔膜の動きが制限されて FRC が約 10〜20% 下がり（『臨床麻酔科学書』PDF p.448。ここは中ほどの 15%）、
   * 背側に無気肺ができて肺内シャントが増える（仰臥位で約 5%＝基準 PEEP 5 cmH2O での値。同 PDF p.450）。
   * PEEP を上げると下限 2.5% に向かって戻る（同 PDF p.446〜448。実機のリクルートメント手技は表していない）。
   * 代謝（VCO2 200 / VO2 250 mL/min）は教員判断 2026-12-24 のとおり固定のまま（MR-007）
   */
  'adult-anesthesia': () => {
    const p = adultBase();
    p.respiratory = {
      ...p.respiratory,
      frcMl: PHYSIOLOGY.apneaFrcMl.value * (1 - PHYSIOLOGY.anesthesiaFrcReductionFraction.value),
      shuntBaseFraction: PHYSIOLOGY.anesthesiaShuntFraction.value,
      shuntMinFraction: 0.025,
      // ARDS のような急に虚脱する肺としては扱わない（true にすると PEEP 0 でシャントが 20% になり、
      // 出典（仰臥位で約 5%）より強い主張になる。医学レビュー 2026-12-27、MR-026）
      shuntRecruitable: false,
    };
    return p;
  },
  'adult-copd': () => {
    const p = adultBase();
    p.respiratory = {
      ...p.respiratory,
      complianceMlPerCmH2O: 70,
      resistanceCmH2OPerLps: 15,
      resistanceExpCmH2OPerLps: 25,
      expFlowLimitVolumeL: 0.55,
      shuntBaseFraction: 0.1,
      shuntMinFraction: 0.08,
      alveolarDeadSpaceFraction: 0.14,
      capnoPhase3Slope: 0.28,
      obstructiveAirway: true,
    };
    return p;
  },
  'adult-asthma': () => {
    const p = adultBase();
    p.respiratory = {
      ...p.respiratory,
      complianceMlPerCmH2O: 50,
      resistanceCmH2OPerLps: 30,
      resistanceExpCmH2OPerLps: 35,
      shuntBaseFraction: 0.1,
      shuntMinFraction: 0.08,
      alveolarDeadSpaceFraction: 0.12,
      capnoPhase3Slope: 0.32,
      obstructiveAirway: true,
    };
    return p;
  },
};

export function createPatient(presetId: string): PatientState {
  const make = PATIENT_PRESETS[presetId];
  if (!make) throw new Error(`未知の患者プリセット: ${presetId}`);
  return make();
}
