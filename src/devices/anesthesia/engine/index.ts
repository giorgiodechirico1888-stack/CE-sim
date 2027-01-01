import type { Alarm, DeviceModule } from '../../../core/device';
import { PHYSIOLOGY } from '../../../core/patient/params';
import ventilator, { minuteStats, type VentState } from '../../ventilator/engine';
import { absorberRemaining, exhaustAbsorber, initCircuit, inspiredCo2MmHg, physiologyFio2, replaceAbsorber, stepCircuit, type CircuitState } from './circuit';
import { ANES as K } from './params';
import { aplFullyClosed, isMachineMode, setPeakPressureCmH2O, openVaporizer, toVentSettings, validateAnesthesiaSettings, type AnesthesiaSettings } from './adapter';
import { initAgent, macOf, stepAgent, type AgentState } from './vaporizer';

export * from './adapter';
export * from './checkout';
export * from './circuit';
export * from './vaporizer';
export { ANES, ANES_RANGES } from './params';

/**
 * 麻酔器（[設計案 04](../../../docs/04-anesthesia-design.md) 段階 6a）。移植元は atlan-sim（Dräger Atlan A350 が題材）。
 * 肺・ガス交換・循環は CE-sim の Core を使い（案 C、教員判断 2026-12-24）、この機器が持つのは
 * 回路のガス収支と換気の制御だけ。換気の力学は人工呼吸器エンジンに設定を写して任せる（Atlan はピストン式で
 * 新鮮ガスが一回換気量に乗らないので、この共有が実機側からも支持される）。
 *
 * 段階 6e-2 まで: 画面・用手換気（MAN/SPON）・O2 フラッシュ・O2 センサーの表示・気化器と麻酔薬（MAC）・
 * CO2 吸収剤の枯渇・回路外れ・酸素供給の途絶・O2 センサーの故障・回路のリーク・余剰ガス排除の閉塞・APL 弁の全閉・
 * シナリオからのトラブル注入（6d-3）・始業点検（6e）・酸素ボンベと O2 流量計（6e-2）。
 * 無いもの: アラームの発生遅延・格上げ・ラッチ（Phase 3c と共通の別 PR）。
 */
export interface AnesthesiaState {
  vent: VentState;
  circuit: CircuitState;
  /** O2 センサーの表示値 0〜1。回路の実濃度に遅れて追いつく。患者には影響させない（設計案 §3） */
  sensorFo2: number;
  /** 揮発性麻酔薬の濃度（回路・吸気・呼気終末） */
  agent: AgentState;
  /** 回路に溜まった圧 cmH2O（段階 6d-2）。出口が塞がると上がり、解けると抜ける。PEEP と吸気圧に上乗せして効く */
  backPressureCmH2O: number;
  /** 酸素ボンベの残圧 MPa（段階 6e-2）。バルブを開けて配管の代わりに使うと減る */
  cylinderPressureMPa: number;
  /** 機器のトラブル（段階 6d）。画面やシナリオから注入する */
  faults: AnesthesiaFaults;
}

/**
 * 酸素を供給できるか（段階 6e-2）。配管が生きていればそちら、途絶えていればバルブを開けた
 * ボンベから供給する（実機もボンベの 1 次圧調整器を中央配管圧より少し低く設定し、配管を優先させる。
 * 『TEXT 麻酔・蘇生学 改訂4版』PDF p.214）。どちらも無ければガスミキサーは空気に切り替わる
 * （『Atlan A350 取扱説明書』PDF p.251）
 */
export const o2Available = (s: AnesthesiaState, set: AnesthesiaSettings) =>
  !s.faults.o2SupplyFailed || (set.cylinderOpen && s.cylinderPressureMPa > 0);

/** いまボンベから引いているか（配管が途絶えていて、バルブが開いていて、残圧があるとき） */
export const onCylinder = (s: AnesthesiaState, set: AnesthesiaSettings) =>
  s.faults.o2SupplyFailed && set.cylinderOpen && s.cylinderPressureMPa > 0;

/** 緊急時 O2 供給（Add. O2）が呼吸回路に入れている純酸素 L/min。O2 吸入（Aux. O2）は鼻腔カニューレへ出るので 0 */
export const addO2Lpm = (s: AnesthesiaState, set: AnesthesiaSettings) =>
  set.o2Switch === 'add' && o2Available(s, set) ? set.o2FlowLpm : 0;

/**
 * 注入できる機器のトラブル（段階 6d）。回路外れは人工呼吸器エンジンが持つ `vent.circuitOpen` を使う。
 * いずれも設定ではなく内部状態なので、`setDeviceState` で切り替える（人工呼吸器の回路開放と同じ作り）。
 */
export interface AnesthesiaFaults {
  /** 酸素の供給が途絶えた。新鮮ガスは空気になり、急速酸素供給も効かない（教員判断 2026-12-24 §6-8） */
  o2SupplyFailed: boolean;
  /** O2 センサーの故障。表示が固まるだけで、患者が吸うガスは変わらない（設計案 §3） */
  o2SensorFailed: boolean;
  /** 回路のリーク（段階 6d-2）。送ったガスの一部が患者に届かず、気道内圧も一回換気量も落ちる */
  circuitLeak: boolean;
  /** 余剰ガス排除（AGSS）の閉塞（段階 6d-2）。回路の出口が塞がり、新鮮ガスのぶん回路内圧が上がっていく */
  exhaustBlocked: boolean;
}

export const NO_FAULTS: AnesthesiaFaults = { o2SupplyFailed: false, o2SensorFailed: false, circuitLeak: false, exhaustBlocked: false };

/**
 * 名前で注入できるトラブル（段階 6d-3）。manifest.json の faults と同じ名前にする。
 * 回路外れは人工呼吸器エンジンの状態、CO2 吸収剤は回路の状態なので、`faults` だけでは足りずここでまとめる
 */
// shortcut: absorber は「使い切った状態／新品」の 2 値で、途中まで使った缶に戻せない。
// 自然に枯れた場合も is が true になり、直すと新品交換になる。吸収剤の交換を学生の操作として扱う 6e で分ける
export const ANESTHESIA_FAULTS: NonNullable<DeviceModule<AnesthesiaState, AnesthesiaSettings>['faults']> = {
  disconnect: { is: (s) => s.vent.circuitOpen, set: (s, on) => ({ ...s, vent: { ...s.vent, circuitOpen: on } }) },
  absorber: { is: (s) => absorberRemaining(s.circuit) <= 0, set: (s, on) => ({ ...s, circuit: on ? exhaustAbsorber(s.circuit) : replaceAbsorber(s.circuit) }) },
  o2supply: { is: (s) => s.faults.o2SupplyFailed, set: (s, on) => ({ ...s, faults: { ...s.faults, o2SupplyFailed: on } }) },
  // 空のボンベ（段階 6e-2）。直すのは交換に当たる。吸収剤と同じく「空か満タン」の 2 値で、途中まで使った缶に戻せない
  cylinder: { is: (s) => s.cylinderPressureMPa <= 0, set: (s, on) => ({ ...s, cylinderPressureMPa: on ? 0 : K.cylinderFullMPa.value }) },
  o2sensor: { is: (s) => s.faults.o2SensorFailed, set: (s, on) => ({ ...s, faults: { ...s.faults, o2SensorFailed: on } }) },
  leak: { is: (s) => s.faults.circuitLeak, set: (s, on) => ({ ...s, faults: { ...s.faults, circuitLeak: on } }) },
  exhaust: { is: (s) => s.faults.exhaustBlocked, set: (s, on) => ({ ...s, faults: { ...s.faults, exhaustBlocked: on } }) },
};

/**
 * 回路の出口が塞がっているか。余剰ガス排除の閉塞と、用手換気・自発呼吸で APL 弁を閉め切ることは同じこと
 * （用手換気では APL 弁から余剰ガス排除へ抜けるので、どちらが塞がっても同じ）。
 * 患者から回路が外れていれば、どちらにせよ大気に開いているので溜まらない
 */
export const outletBlocked = (s: AnesthesiaState, set: AnesthesiaSettings) =>
  !s.vent.circuitOpen && (s.faults.exhaustBlocked || (!isMachineMode(set.mode) && aplFullyClosed(set)));

/**
 * 回路に溜められる圧の上限 cmH2O。内部の圧力リリーフバルブは回路内圧そのものに効くので、
 * 機器がこの呼吸でかける圧（PEEP や吸気圧）を差し引いた残りまでしか溜められない
 */
export const maxBackPressureCmH2O = (set: AnesthesiaSettings) =>
  Math.max(0, K.reliefPressureCmH2O.value - Math.max(setPeakPressureCmH2O(set), isMachineMode(set.mode) ? set.peepCmH2O : 0));

/**
 * 回路に溜まった圧 cmH2O を 1 ティック進める（段階 6d-2）。
 * 出口が塞がっている間は、入ってくる新鮮ガスから患者が消費する酸素を引いたぶんが、
 * 回路と肺のコンプライアンスを押し広げて圧になる（教育用の近似で、回路と肺の気量は厳密には分けていない）。
 * 塞がりが解ければ圧は抜ける。
 */
function stepBackPressure(patient: { respiratory: { complianceMlPerCmH2O: number } }, s: AnesthesiaState, set: AnesthesiaSettings, freshGasLpm: number, dtS: number): number {
  if (!outletBlocked(s, set)) return s.backPressureCmH2O * Math.exp(-dtS / K.circuitReleaseTauS.value);
  const complianceLPerCmH2O = (K.circuitComplianceMlPerCmH2O.value + patient.respiratory.complianceMlPerCmH2O) / 1000;
  // 漏れている回路は塞いでも圧が上がりきらない（漏れる流量と釣り合ったところで止まる）
  const leakLps = s.faults.circuitLeak ? K.leakConductanceLpsPerCmH2O.value * s.backPressureCmH2O : 0;
  const netLps = (freshGasLpm - PHYSIOLOGY.apneaVo2MlPerMin.value / 1000) / 60 - leakLps;
  const next = s.backPressureCmH2O + (netLps / complianceLPerCmH2O) * dtS;
  return Math.max(0, Math.min(maxBackPressureCmH2O(set), next));
}

/** 回路のリークを人工呼吸器エンジンに渡す患者の写しへ足す（Core の患者状態は書き換えない。MAN/SPON も含め全モードで効く） */
function withLeak<P extends { respiratory: { leakLpsPerCmH2O?: number } }>(patient: P, faults: AnesthesiaFaults): P {
  if (!faults.circuitLeak) return patient;
  const r = patient.respiratory;
  return { ...patient, respiratory: { ...r, leakLpsPerCmH2O: (r.leakLpsPerCmH2O ?? 0) + K.leakConductanceLpsPerCmH2O.value } };
}

/**
 * 回路に入る新鮮ガスの流量と酸素濃度（酸素フラッシュを押している間は純酸素を高流量で流す）。
 * 緊急時 O2 供給（Add. O2）はガスミキサーを通らない純酸素なので、ここで混ぜる。
 * mixerLpm は気化器を通る流量で、麻酔薬が薄まる割合の計算に使う
 */
function freshGas(s: AnesthesiaState, set: AnesthesiaSettings) {
  // 酸素が無ければ、酸素の配管からもボンベからも来るガスが無くなる。
  // 低酸素防止装置は扱わない（N2O 非対応。教員判断 2026-12-24 §6-8）ので、空気に切り替わるだけとする
  const mixer = !o2Available(s, set) ? { flowLpm: set.freshGasFlowLpm, o2Fraction: K.roomAirO2Fraction.value }
    : set.o2Flush ? { flowLpm: K.o2FlushLpm.value, o2Fraction: 1 }
      : { flowLpm: set.freshGasFlowLpm, o2Fraction: set.freshGasO2Pct / 100 };
  const add = addO2Lpm(s, set);
  const mixerLpm = mixer.flowLpm, mixerO2Fraction = mixer.o2Fraction;
  if (add <= 0) return { ...mixer, mixerLpm, mixerO2Fraction };
  const flowLpm = mixerLpm + add;
  return { flowLpm, o2Fraction: (mixerLpm * mixerO2Fraction + add) / flowLpm, mixerLpm, mixerO2Fraction };
}

/**
 * ボンベから引いた酸素のぶんだけ残圧を下げる（段階 6e-2）。
 * ボンベから出るのは酸素だけで、新鮮ガスの残り（空気のぶん）は空気の配管から来る。
 * 流量計（O2 吸入・緊急時 O2 供給）に流したガスは純酸素なので全量がボンベから出ていく
 */
function stepCylinder(s: AnesthesiaState, set: AnesthesiaSettings, gas: { mixerLpm: number; mixerO2Fraction: number }, dtS: number): number {
  if (!onCylinder(s, set)) return s.cylinderPressureMPa;
  const drawnL = ((gas.mixerLpm * gas.mixerO2Fraction + set.o2FlowLpm) / 60) * dtS;
  const dropMPa = (drawnL / K.cylinderCapacityL.value) * K.cylinderFullMPa.value;
  return Math.max(0, s.cylinderPressureMPa - dropMPa);
}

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
    faults: NO_FAULTS,
    backPressureCmH2O: 0,
    cylinderPressureMPa: K.cylinderFullMPa.value,
  }),

  validate: validateAnesthesiaSettings,

  faults: ANESTHESIA_FAULTS,

  onSettingsChange: (s, prev, next) => ({
    ...s,
    vent: ventilator.onSettingsChange?.(s.vent, toVentSettings(prev), toVentSettings(next)) ?? s.vent,
  }),

  settle: (patient, s) => ({ ...s, vent: ventilator.settle?.(patient, s.vent) ?? s.vent }),

  step(patient, s, set, dtMs) {
    // 麻酔薬は自発呼吸を用量依存性に抑える（教員判断 2026-12-24 §6-5: Core の生理式は変えず機器側で表す）。
    // 吸気努力を下げ、回数をやや上げるので分時換気量は下がる
    const gas = freshGas(s, set);
    const cylinderPressureMPa = stepCylinder(s, set, gas, dtMs / 1000);
    // 回路に溜まった圧は前のティックの値を使う（刻みは 5 ms なので遅れは見えない）
    const backPressureCmH2O = stepBackPressure(patient, s, set, gas.flowLpm, dtMs / 1000);
    const forEngine = withLeak(depressSpontaneous(patient, macNow(s, patient)), s.faults);
    const vent = ventilator.step(forEngine, s.vent, toVentSettings(set, backPressureCmH2O), dtMs);
    const mvLpm = minuteVolumeLpm(vent, set);
    const circuit = stepCircuit(s.circuit, {
      freshGasFlowLpm: gas.flowLpm,
      freshGasO2Fraction: gas.o2Fraction,
      minuteVolumeLpm: mvLpm,
      // 酸素消費量・二酸化炭素産生量は患者の生理定数を使う（定数の二重定義を避ける）
      vo2MlPerMin: PHYSIOLOGY.apneaVo2MlPerMin.value,
      vco2MlPerMin: patient.gasExchange.vco2MlPerMin ?? PHYSIOLOGY.defaultVco2MlPerMin.value,
      paco2MmHg: patient.gasExchange.paco2MmHg,
      disconnected: vent.circuitOpen,
    }, dtMs / 1000);
    // O2 センサーは一次遅れで回路の濃度に追いつく（表示とアラームだけに使う）。
    // 故障すると表示が固まる。患者が吸うガスは変わらないので、薄いガスに気づけなくなるのがトラブルの本体
    const dtS = dtMs / 1000;
    const sensorFo2 = s.faults.o2SensorFailed
      ? s.sensorFo2
      : s.sensorFo2 + (circuit.fo2Inspired - s.sensorFo2) * (1 - Math.exp(-dtS / K.o2SensorTauS.value));
    // 気化器を別の薬に替えたら前の薬の濃度は捨てる
    // shortcut: 薬を替えた直後の前の薬の洗い出しを表さない。2 剤の同時追跡が要るので、学習目標に入ったら区画を薬ごとに持つ
    const vapor = openVaporizer(set);
    const prev = vapor && vapor.agent !== s.agent.agent ? initAgent(vapor.agent) : s.agent;
    const agent = stepAgent(prev, {
      // 急速酸素供給は気化器を通らない純酸素なので、押している間は回路の麻酔薬が薄まる
      // （押すと麻酔が深くなるのは実機と逆。術中覚醒につながる操作として教える）
      // 緊急時 O2 供給も気化器を通らないので、入れたぶんだけ回路の麻酔薬が薄まる
      dialPct: set.o2Flush ? 0 : (vapor?.dialPct ?? 0) * (gas.flowLpm > 0 ? gas.mixerLpm / gas.flowLpm : 1),
      freshGasFlowLpm: gas.flowLpm,
      minuteVolumeLpm: mvLpm,
      vo2MlPerMin: PHYSIOLOGY.apneaVo2MlPerMin.value,
    }, dtS);
    return { vent, circuit, sensorFo2, agent, faults: s.faults, backPressureCmH2O, cylinderPressureMPa };
  },

  effects(patient, s, set) {
    const base = ventilator.effects(patient, s.vent, toVentSettings(set, s.backPressureCmH2O));
    // 患者が吸うのは新鮮ガスの設定値ではなく回路のガス。
    // 生理モデルへ渡す値だけ下限（MR-024）で頭打ちにし、測定値はそのまま書く（表示に生理の都合を持ち込まない）
    const measured = s.circuit.fo2Inspired;
    const mac = macNow(s, patient);
    return {
      ...base,
      physiology: {
        ...base.physiology,
        fio2: physiologyFio2(measured),
        // MR-037（教員判断 2027-01-01）: 回路に溜まった圧（余剰ガス排除の閉塞・APL 弁の閉め切り）は、
        // シャント率の計算に渡す PEEP に入れない。入れると過圧ほど酸素化が良く計算され、向きが逆になる。
        // 平均気道内圧と auto-PEEP（血圧を下げる側）には溜まった圧を入れたまま
        peepCmH2O: s.vent.circuitOpen ? 0 : toVentSettings(set).peepCmH2O,
        anestheticMac: mac,
        // 回路外れの間は吸気も回路から来ないので、再呼吸は起きない
        inspiredCo2MmHg: s.vent.circuitOpen ? 0 : inspiredCo2MmHg(s.circuit),
      },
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
    // 段階 6f: 高優先度のまま。実機の格上げ表（『Atlan A350 取扱説明書』PDF p.196）に載る無呼吸は
    // カプノメータの「アプニア(CO2 なし)」で、この教材のように呼吸が始まらないことで判定する
    // 「アプニア(フローなし/圧力なし)」には格上げの行が無い。下げる根拠が無いので下げない（MR-027）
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
    // 段階 6d のトラブル
    // 回路外れ・リークの検知（『Atlan A350 取扱説明書』PDF p.252「PEEP/CPAP 低下」、中優先度）。
    // 絶対値ではなく PEEP からの差で見る。絶対値にすると、PEEP を上げた状態のリークを見逃し、
    // 逆に小さな一回換気量や APL を絞った用手換気（押す圧が APL の下限 5 cmH2O まで落ちる）で誤報する。
    // 自発呼吸では機器が押さないので出さない。回路が外れていれば圧はかからない
    const pip = v.circuitOpen ? 0 : v.last?.PIP;
    const peepBase = isMachineMode(set.mode) ? set.peepCmH2O : 0;
    if (set.mode !== 'SPON' && v.t - v.modeT > K.peepLowWarmupS.value && pip !== undefined && pip < peepBase + K.peepLowMarginCmH2O.value) {
      a.push({ code: 'PEEP_LOW', priority: 'medium', label: 'PEEP/CPAP 低下' });
    }
    // 『Atlan A350 取扱説明書』PDF p.247「inCO2 上昇」（中優先度）
    if (inspiredCo2MmHg(s.circuit) > K.fico2HighMmHg.value && !v.circuitOpen) {
      a.push({ code: 'FICO2_HIGH', priority: 'medium', label: '吸気 CO2 上昇（CO2 の再呼吸）' });
    }
    // 回路に圧が溜まったまま抜けない（『Atlan A350 取扱説明書』PDF p.256「気道内圧持続的上昇」、高優先度、
    // 原因に余剰ガス排出システムの不良）。溜まるのに時間がかかるので、実機の「持続的」の判定時間は置いていない。
    // 圧が上限を超えて吸気を打ち切るほうは PAW_HIGH が出す
    if (s.backPressureCmH2O > K.sustainedPawMarginCmH2O.value) {
      a.push({ code: 'PAW_SUSTAINED', priority: 'high', label: '気道内圧持続的上昇' });
    }
    // 内部の圧力リリーフバルブが開いた（同 p.252「圧力リリーフバルブ開放」、中優先度）
    const maxBack = maxBackPressureCmH2O(set);
    if (maxBack > 0 && s.backPressureCmH2O >= maxBack) {
      a.push({ code: 'PRESSURE_RELIEF', priority: 'medium', label: '圧力リリーフバルブ開放' });
    }
    // 新鮮ガスが足りずリザーバが空になり、室内気が入ってきている
    // （『Atlan A350 取扱説明書』PDF p.255「外気導入有効」、中優先度。実機の原因は換気バッグの残量不足・リーク）
    if (s.circuit.entrainedLpm > 0 && !v.circuitOpen) {
      a.push({ code: 'ROOM_AIR_ENTRAINMENT', priority: 'medium', label: '外気導入有効' });
    }
    // 『Atlan A350 取扱説明書』PDF p.251「O2 配管供給低下」（高優先度）
    if (s.faults.o2SupplyFailed) a.push({ code: 'O2_SUPPLY_LOW', priority: 'high', label: 'O2 配管供給低下' });
    // 酸素ボンベ（段階 6e-2）。『Atlan A350 取扱説明書』PDF p.251「O2 ボンベ残量なし」（高優先度）・
    // 「O2 ボンベ残量わずか」（優先度は抽出では読めず未確認）。実機はバルブの下流で測るので、
    // 閉じたボンベも「残量なし」になるが、この教材はボンベそのものの残圧で判定する
    if (s.cylinderPressureMPa <= 0) a.push({ code: 'O2_CYLINDER_EMPTY', priority: 'high', label: 'O2 ボンベ残量なし' });
    else if (s.cylinderPressureMPa < K.cylinderLowMPa.value) a.push({ code: 'O2_CYLINDER_LOW', priority: 'medium', label: 'O2 ボンベ残量わずか' });
    // 緊急時 O2 供給を出したままにしない（同 p.245「"Add. O2" 有効」、中優先度）
    if (set.o2Switch === 'add') a.push({ code: 'ADD_O2_ACTIVE', priority: 'medium', label: '「Add. O2」有効' });
    // O2 センサーの故障にアラームは出さない。表示が固まったまま黙って嘘をつくのがこのトラブルで、
    // 機器が教えてくれるなら学ぶことが無くなる。気づく手立ては始業点検の 21% 較正（6e）と、
    // 新鮮ガスを変えても表示が動かないことに気づくこと（『TEXT 麻酔・蘇生学 改訂4版』PDF p.218）
    return a;
  },

  /**
   * 発生遅延（段階 6f、『Atlan A350 取扱説明書』PDF p.196 のガス測定アラームの遅延）。
   * 分時換気量下限の 45 秒抑止はモード変更からの時間で数えるので、alarms の中で見ている（同 p.195）。
   * 中→高の格上げは、どのアラームに当たるか資料から確定できないので、どの機器にも付けていない（MR-027）
   */
  alarmPolicy: {
    FICO2_HIGH: { delayS: K.gasAlarmDelayS.value },
  },
};

export default anesthesia;
