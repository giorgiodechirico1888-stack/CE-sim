import type { DeviceModule } from '../../../core/device';
import { VENT as K } from './params';
import {
  initVentState, minuteVA, onVentSettingsChange, stepVentilatorN, validateVentSettings, ventAlarms,
  type VentSettings, type VentState,
} from './ventilator';

export * from './ventilator';

const ventilator: DeviceModule<VentState, VentSettings> = {
  id: 'ventilator',
  // manifest.json の exclusiveGroup と一致させる（麻酔器と同時には使えない）
  exclusiveGroup: 'airway',
  init: initVentState,
  validate: validateVentSettings,
  onSettingsChange: onVentSettingsChange,
  step(patient, state, settings, dtMs) {
    return stepVentilatorN(patient, state, settings, Math.round(dtMs / (K.dtS.value * 1000)));
  },
  effects(patient, s, set) {
    const last = s.last;
    // MR-018（教員判断 2026-12-23）: 回路開放中は陽圧がかからないので、PEEP・平均気道内圧・auto-PEEP を 0 とする
    const autoPeepCmH2O = s.circuitOpen || !last ? 0 : last.autoPEEP;
    // MR-012: 回路開放中は呼気 CO2 が測れないので EtCO2 を出さない（0）。エンジンが開放中に etco2 を消すので、
    // 再接続後も最初の呼気が測れるまで 0（vent-sim は直前の値を出し続けたが、教員判断で修正）
    const etco2 = s.etco2 ?? 0;
    return {
      physiology: {
        alveolarVentilationLpm: minuteVA(patient, s),
        fio2: set.fio2Pct / 100,
        // 生理モデルは PEEP をシャントの計算だけに使う
        // shortcut: FRC 2400 mL 固定のままなので、長い開放では低下を過小評価する。長い開放を扱うときに MR-009 の式と一緒に見直す
        peepCmH2O: s.circuitOpen ? 0 : set.peepCmH2O,
        // vent-sim targets(): 呼吸記録が無いときは 8 cmH2O
        meanAirwayPressureCmH2O: s.circuitOpen ? 0 : last ? last.Pmean : 8,
        autoPeepCmH2O,
        apnea: s.circuitOpen,
        apneaDurationS: s.offStart === null ? 0 : s.t - s.offStart,
        holdPaco2Rise: s.offEnd !== null && s.t - s.offEnd < K.paco2HoldAfterApneaS.value,
      },
      patient: {
        respiratory: {
          pawCmH2O: s.Paw,
          flowLps: s.Qm,
          volumeAboveFrcMl: s.V * 1000,
          autoPeepCmH2O,
        },
        gasExchange: { fio2: set.fio2Pct / 100, etco2MmHg: etco2 },
      },
    };
  },
  alarms: (_patient, s, set) => ventAlarms(s, set),
};

export default ventilator;
