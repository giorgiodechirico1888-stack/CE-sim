import type { PatientState } from './types';

/**
 * 患者プリセット。肺の値は vent-sim index.html の PT（L534–543）、初期ガス・循環は gas（L617）と PDEF（L592）から。
 * 仕様区分: edu_model（vent-sim docs/development/ventilator-model.md では「要専門家確認」）。
 * 抵抗は vent-sim の吸気側 Ri を代表値に採用（呼気側 Re は人工呼吸器移植時に extensions で扱う）。
 */
const adultBase = (): PatientState => ({
  schemaVersion: '0.1.0',
  tMs: 0,
  // vent-sim PDEF: sex M, height 163 cm。体重は vent-sim の前提 60 kg
  demographics: { patientType: 'adult', sex: 'M', ageY: 60, heightCm: 163, weightKg: 60 },
  respiratory: {
    airwaySource: 'ventilator',
    complianceMlPerCmH2O: 50,
    resistanceCmH2OPerLps: 8,
    deadSpaceMl: 150,
    shuntBaseFraction: 0.05,
    shuntMinFraction: 0.04,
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
      shuntBaseFraction: 0.35,
      shuntMinFraction: 0.1,
      shuntRecruitable: true,
    };
    return p;
  },
};

export function createPatient(presetId: string): PatientState {
  const make = PATIENT_PRESETS[presetId];
  if (!make) throw new Error(`未知の患者プリセット: ${presetId}`);
  return make();
}
