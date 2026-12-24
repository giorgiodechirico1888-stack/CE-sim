import type { Alarm, DeviceModule } from '../../../core/device';
import { PHYSIOLOGY } from '../../../core/patient/params';
import ventilator, { minuteStats, type VentState } from '../../ventilator/engine';
import { initCircuit, physiologyFio2, stepCircuit, type CircuitState } from './circuit';
import { ANES as K } from './params';
import { openVaporizer, toVentSettings, validateAnesthesiaSettings, type AnesthesiaSettings } from './adapter';
import { initAgent, macOf, stepAgent, type AgentState } from './vaporizer';

export * from './adapter';
export * from './circuit';
export * from './vaporizer';
export { ANES, ANES_RANGES } from './params';

/**
 * 麻酔器（[設計案 04](../../../docs/04-anesthesia-design.md) 段階 6a）。移植元は atlan-sim（Dräger Atlan A350 が題材）。
 * 肺・ガス交換・循環は CE-sim の Core を使い（案 C、教員判断 2026-12-24）、この機器が持つのは
 * 回路のガス収支と換気の制御だけ。換気の力学は人工呼吸器エンジンに設定を写して任せる（Atlan はピストン式で
 * 新鮮ガスが一回換気量に乗らないので、この共有が実機側からも支持される）。
 *
 * 段階 6c まで: 画面・用手換気（MAN/SPON）・O2 フラッシュ・O2 センサーの表示・気化器と麻酔薬（MAC）。無いもの: 吸収剤の枯渇と
 * 機器トラブル（6d）、始業点検（6e）、アラームの発生遅延・格上げ・ラッチ（Phase 3c と共通の別 PR）。
 */
export interface AnesthesiaState {
  vent: VentState;
  circuit: CircuitState;
  /** O2 センサーの表示値 0〜1。回路の実濃度に遅れて追いつく。患者には影響させない（設計案 §3） */
  sensorFo2: number;
  /** 揮発性麻酔薬の濃度（回路・吸気・呼気終末） */
  agent: AgentState;
}

/** 新鮮ガスの流量と酸素濃度（酸素フラッシュを押している間は純酸素を高流量で流す） */
const freshGas = (set: AnesthesiaSettings) => set.o2Flush
  ? { flowLpm: K.o2FlushLpm.value, o2Fraction: 1 }
  : { flowLpm: set.freshGasFlowLpm, o2Fraction: set.freshGasO2Pct / 100 };

/** 回路のガス収支に使う分時換気量 L/min（直近の呼吸の実測。まだ無ければ設定から。PC-CMV は設定の VT が出る保証が無い） */
function minuteVolumeLpm(s: VentState, set: AnesthesiaSettings): number {
  const measured = minuteStats(s).MV;
  if (measured > 0) return measured;
  return set.mode === 'VC_CMV' ? (set.vtMl / 1000) * set.rrPerMin : K.minMinuteVolumeLpm.value;
}

/** いまの MAC（呼気終末濃度と患者の年齢から） */
const macNow = (s: AnesthesiaState, patient: { demographics: { ageY: number } }) => macOf(s.agent, patient.demographics.ageY);

/** 麻酔薬による自発呼吸の抑制（機器側の表現。Core の患者状態は書き換えず、人工呼吸器エンジンに渡す写しだけ変える） */
function depressSpontaneous<P extends { respiratory: { spontaneousEffortCmH2O?: number; spontaneousRrPerMin?: number } }>(patient: P, mac: number): P {
  const m = Math.min(Math.max(mac, 0), K.macEffectCapMac.value);
  if (m === 0) return patient;
  const r = patient.respiratory;
  return {
    ...patient,
    respiratory: {
      ...r,
      spontaneousEffortCmH2O: (r.spontaneousEffortCmH2O ?? 0) * Math.max(0, 1 - K.macEffortFractionPerMac.value * m),
      spontaneousRrPerMin: (r.spontaneousRrPerMin ?? 0) * (1 + K.macRrFractionPerMac.value * m),
    },
  };
}

const anesthesia: DeviceModule<AnesthesiaState, AnesthesiaSettings> = {
  id: 'anesthesia',
  // manifest.json の exclusiveGroup と一致させる（人工呼吸器と同時には使えない）
  exclusiveGroup: 'airway',

  init: (patient, set) => ({
    vent: ventilator.init(patient, toVentSettings(set)),
    circuit: initCircuit(set.freshGasO2Pct / 100),
    sensorFo2: set.freshGasO2Pct / 100,
    agent: initAgent(openVaporizer(set)?.agent ?? 'sevoflurane'),
  }),

  validate: validateAnesthesiaSettings,

  onSettingsChange: (s, prev, next) => ({
    ...s,
    vent: ventilator.onSettingsChange?.(s.vent, toVentSettings(prev), toVentSettings(next)) ?? s.vent,
  }),

  settle: (patient, s) => ({ ...s, vent: ventilator.settle?.(patient, s.vent) ?? s.vent }),

  step(patient, s, set, dtMs) {
    // 麻酔薬は自発呼吸を用量依存性に抑える（教員判断 2026-12-24 §6-5: Core の生理式は変えず機器側で表す）。
    // 吸気努力を下げ、回数をやや上げるので分時換気量は下がる
    const vent = ventilator.step(depressSpontaneous(patient, macNow(s, patient)), s.vent, toVentSettings(set), dtMs);
    const gas = freshGas(set);
    const mvLpm = minuteVolumeLpm(vent, set);
    const circuit = stepCircuit(s.circuit, {
      freshGasFlowLpm: gas.flowLpm,
      freshGasO2Fraction: gas.o2Fraction,
      minuteVolumeLpm: mvLpm,
      // 酸素消費量は患者の生理定数を使う（定数の二重定義を避ける）
      vo2MlPerMin: PHYSIOLOGY.apneaVo2MlPerMin.value,
    }, dtMs / 1000);
    // O2 センサーは一次遅れで回路の濃度に追いつく（表示とアラームだけに使う）
    const dtS = dtMs / 1000;
    const sensorFo2 = s.sensorFo2 + (circuit.fo2Inspired - s.sensorFo2) * (1 - Math.exp(-dtS / K.o2SensorTauS.value));
    // 気化器を別の薬に替えたら前の薬の濃度は捨てる
    // shortcut: 薬を替えた直後の前の薬の洗い出しを表さない。2 剤の同時追跡が要るので、学習目標に入ったら区画を薬ごとに持つ
    const vapor = openVaporizer(set);
    const prev = vapor && vapor.agent !== s.agent.agent ? initAgent(vapor.agent) : s.agent;
    const agent = stepAgent(prev, {
      // 急速酸素供給は気化器を通らない純酸素なので、押している間は回路の麻酔薬が薄まる
      // （押すと麻酔が深くなるのは実機と逆。術中覚醒につながる操作として教える）
      dialPct: set.o2Flush ? 0 : (vapor?.dialPct ?? 0),
      freshGasFlowLpm: gas.flowLpm,
      minuteVolumeLpm: mvLpm,
      vo2MlPerMin: PHYSIOLOGY.apneaVo2MlPerMin.value,
    }, dtS);
    return { vent, circuit, sensorFo2, agent };
  },

  effects(patient, s, set) {
    const base = ventilator.effects(patient, s.vent, toVentSettings(set));
    // 患者が吸うのは新鮮ガスの設定値ではなく回路のガス。
    // 生理モデルへ渡す値だけ下限（MR-024）で頭打ちにし、測定値はそのまま書く（表示に生理の都合を持ち込まない）
    const measured = s.circuit.fo2Inspired;
    const mac = macNow(s, patient);
    return {
      ...base,
      physiology: { ...base.physiology, fio2: physiologyFio2(measured), anestheticMac: mac },
      patient: {
        ...base.patient,
        gasExchange: {
          ...base.patient?.gasExchange,
          fio2: measured,
          anesthetic: { agent: s.agent.agent, etPct: s.agent.alveolarPct, mac },
        },
      },
    };
  },

  alarms(_patient, s, set) {
    const a: Alarm[] = [], v = s.vent;
    // 段階 6a は発生遅延なしで成立するものだけ（設計案 §3）。遅延・格上げ・ラッチは Phase 3c と共通の別 PR
    if (v.plimCount > 0) a.push({ code: 'PAW_HIGH', priority: 'high', label: '気道内圧上限' });
    // 人工呼吸器の条件式（ventAlarms）と同じ。向こうにある「バックアップ換気中は出さない」の分岐は、
    // 麻酔器にバックアップ換気が無いので要らない（SPON では step で解除している）
    if (v.t - v.lastStart - (v.phase === 'ehold' ? v.pt : 0) > set.apneaS) {
      a.push({ code: 'APNEA', priority: 'high', label: '無呼吸' });
    }
    if (v.t - v.modeT > K.mvLowWarmupS.value && minuteStats(v).MV < set.mvLoLpm) {
      a.push({ code: 'MV_LOW', priority: 'high', label: '分時換気量下限' });
    }
    // 実機と同じく、アラームは O2 センサーの表示値で判定する（回路の実濃度ではない）
    if (s.sensorFo2 * 100 < set.fio2LoPct) {
      a.push({ code: 'FIO2_LOW', priority: 'high', label: '吸入酸素濃度下限' });
    }
    return a;
  },
};

export default anesthesia;
