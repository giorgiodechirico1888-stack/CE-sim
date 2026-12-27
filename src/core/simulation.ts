import { stepAlarms, type AlarmTrack } from './alarm';
import type { Alarm, DeviceEffects, DeviceEvent, DeviceModule } from './device';
import { TICK_MS } from './clock/clock';
import { PHYSIOLOGY } from './patient/params';
import { settlePhysiology, stepPhysiology, type PhysiologyInputs } from './patient/physiology';
import type { PatientState } from './patient/types';

/**
 * 複数機器と共通患者モデルを 1 ティックずつ進めるオーケストレータ（architecture §3 の順序）。
 *   1. 各機器 step（registry の order 順） 2. effects を合成 3. 生理モデル step 4. 測定値の書き込み 5. アラーム差分をイベント化
 * 状態は不変として扱い、tick は新しい Simulation を返す。
 */
export interface DeviceSlot {
  // 機器ごとに State/Settings の型が違うので、スロットでは型を消して持つ
  // shortcut: unknown で保持。機器が増えて型安全が要るようになったら判別共用体にする
  module: DeviceModule<unknown, unknown>;
  state: unknown;
  settings: unknown;
  alarms: Alarm[];
  /** 発生遅延・格上げのための経過時間（段階 6f） */
  alarmTrack: AlarmTrack;
}

export interface Simulation {
  tMs: number;
  patient: PatientState;
  devices: DeviceSlot[];
}

function checkSettings<T>(module: DeviceModule<unknown, T>, settings: T) {
  const errors = module.validate?.(settings) ?? [];
  if (errors.length) throw new Error(`${module.id} の設定が不正: ${errors.join('; ')}`);
}

export function attach<S, T>(module: DeviceModule<S, T>, patient: PatientState, settings: T): DeviceSlot {
  checkSettings(module as DeviceModule<unknown, T>, settings);
  return { module: module as DeviceModule<unknown, unknown>, state: module.init(patient, settings), settings, alarms: [], alarmTrack: {} };
}

/**
 * 同じ排他グループの機器を 2 台以上つながせない（manifest の exclusiveGroup。例: airway は人工呼吸器か麻酔器のどちらか 1 台）。
 * 準備を始める前に、グループ名と機器名を挙げて拒否する。
 */
function checkExclusive(devices: DeviceSlot[]) {
  const byGroup = new Map<string, string[]>();
  for (const d of devices) {
    const g = d.module.exclusiveGroup;
    if (g) byGroup.set(g, [...(byGroup.get(g) ?? []), d.module.id]);
  }
  for (const [group, ids] of byGroup) {
    if (ids.length > 1) throw new Error(`${group} の機器は同時に 1 台だけ使えます（${ids.join('・')} がつながっています）`);
  }
}

/** 気道を担当する機器の生理入力（1 台のみ: exclusiveGroup airway） */
/** 生理入力として受け付ける MAC の上限（気化器を全開にしても届かない値。信頼境界の番人） */
const MAX_ANESTHETIC_MAC = 10;
/** 生理入力として受け付ける吸気 CO2 の上限 mmHg（PaCO2 のクリップ上限と同じ。これ以上は式として意味を持たない） */
const MAX_INSPIRED_CO2_MMHG = PHYSIOLOGY.paco2MaxMmHg.value;

function physiologyInputs(effects: DeviceEffects[]): PhysiologyInputs {
  const p = effects.map((e) => e.physiology).filter((x) => x !== undefined);
  if (p.length !== 1) throw new Error(`気道を担当する機器はちょうど 1 台必要（現在 ${p.length} 台）`);
  const i = p[0] as Partial<PhysiologyInputs>;
  const need = ['alveolarVentilationLpm', 'fio2', 'peepCmH2O', 'meanAirwayPressureCmH2O', 'autoPeepCmH2O', 'apnea'] as const;
  for (const k of need) if (i[k] === undefined) throw new Error(`生理入力 ${k} が無い`);
  for (const [k, v] of Object.entries(i)) if (typeof v === 'number' && !Number.isFinite(v)) throw new Error(`生理入力 ${k} が有限でない: ${v}`);
  const fio2 = i.fio2 ?? NaN;
  // 下限は室内気の 0.21 ではなく PHYSIOLOGY.minFio2（MR-024）。麻酔器の低流量では回路の酸素が室内気より薄くなる
  const minFio2 = PHYSIOLOGY.minFio2.value;
  if (!(fio2 >= minFio2 && fio2 <= 1)) throw new Error(`FiO2 が範囲外: ${fio2}（${minFio2}〜1）`);
  const mac = i.anestheticMac ?? 0;
  if (!(mac >= 0 && mac <= MAX_ANESTHETIC_MAC)) throw new Error(`麻酔薬の MAC が範囲外: ${mac}（0〜${MAX_ANESTHETIC_MAC}）`);
  const fico2 = i.inspiredCo2MmHg ?? 0;
  if (!(fico2 >= 0 && fico2 <= MAX_INSPIRED_CO2_MMHG)) throw new Error(`吸気 CO2 が範囲外: ${fico2}（0〜${MAX_INSPIRED_CO2_MMHG}）`);
  return i as PhysiologyInputs;
}

function writeMeasurements(patient: PatientState, effects: DeviceEffects[]): PatientState {
  let p = patient;
  for (const e of effects) {
    if (!e.patient) continue;
    p = {
      ...p,
      respiratory: { ...p.respiratory, ...e.patient.respiratory },
      gasExchange: { ...p.gasExchange, ...e.patient.gasExchange },
    };
  }
  return p;
}

function diffAlarms(id: string, before: Alarm[], after: Alarm[]): DeviceEvent[] {
  const had = new Map(before.map((a) => [a.code, a.priority])), has = new Set(after.map((a) => a.code));
  // 優先度が上がったら（段階 6f の格上げ）もう一度 raise にする。出し直さないと、確認済みのまま
  // 高優先度に変わったことが画面にもログにも残らない
  return [
    ...after.filter((a) => had.get(a.code) !== a.priority).map((a) => ({ type: 'device.alarm.raise' as const, payload: { device: id, ...a } })),
    ...before.filter((a) => !has.has(a.code)).map((a) => ({ type: 'device.alarm.clear' as const, payload: { device: id, code: a.code } })),
  ];
}

export function tick(sim: Simulation, dtMs = TICK_MS): { sim: Simulation; events: DeviceEvent[] } {
  const devices = sim.devices.map((d) => ({ ...d, state: d.module.step(sim.patient, d.state, d.settings, dtMs) }));
  const effects = devices.map((d) => d.module.effects(sim.patient, d.state, d.settings));
  let patient = stepPhysiology(sim.patient, physiologyInputs(effects), dtMs / 1000);
  patient = writeMeasurements(patient, effects);
  const events: DeviceEvent[] = [];
  const withAlarms = devices.map((d) => {
    const raw = d.module.alarms(patient, d.state, d.settings);
    const { alarms, track } = stepAlarms(d.alarmTrack, raw, d.module.alarmPolicy, dtMs / 1000);
    events.push(...diffAlarms(d.module.id, d.alarms, alarms));
    return { ...d, alarms, alarmTrack: track };
  });
  return { sim: { tMs: sim.tMs + dtMs, patient, devices: withAlarms }, events };
}

/**
 * シナリオ開始の準備（vent-sim applyCase(): 機器だけ 12 秒走らせて波形を満たし、生理を定常化）。
 * 準備中は時刻を進めない（tMs=0 から始まる）。
 */
export function prepare(patient: PatientState, devices: DeviceSlot[], warmupMs = 12_000): Simulation {
  checkExclusive(devices);
  let ds = devices;
  for (let t = 0; t < warmupMs; t += TICK_MS) ds = ds.map((d) => ({ ...d, state: d.module.step(patient, d.state, d.settings, TICK_MS) }));
  const effects = ds.map((d) => d.module.effects(patient, d.state, d.settings));
  const settled = writeMeasurements(settlePhysiology(patient, physiologyInputs(effects)), effects);
  // alarms は空のまま返し、開始時点で出ているアラームも最初の tick で raise イベントにする。
  // 発生遅延の時計も 0 から始める（実機も「患者の使用開始後」から数える。『Atlan A350 取扱説明書』PDF p.195）
  return { tMs: 0, patient: settled, devices: ds.map((d) => ({ ...d, state: d.module.settle?.(settled, d.state) ?? d.state, alarms: [], alarmTrack: {} })) };
}

/** 機器の設定を変える（新しい Simulation を返す）。範囲外の設定は例外（信頼境界） */
export function setDeviceSettings<T>(sim: Simulation, id: string, change: (s: T) => T): Simulation {
  return {
    ...sim,
    devices: sim.devices.map((d) => {
      if (d.module.id !== id) return d;
      const next = change(d.settings as T);
      checkSettings(d.module as DeviceModule<unknown, T>, next);
      const state = d.module.onSettingsChange ? d.module.onSettingsChange(d.state, d.settings, next) : d.state;
      return { ...d, settings: next, state };
    }),
  };
}

/** 機器の内部状態を変える（回路開放などのトラブル注入用） */
export function setDeviceState<S>(sim: Simulation, id: string, change: (s: S) => S): Simulation {
  return { ...sim, devices: sim.devices.map((d) => (d.module.id === id ? { ...d, state: change(d.state as S) } : d)) };
}

/**
 * 名前でトラブルを注入する（信頼境界）。つながっていない機器や、その機器に無いトラブル名は
 * 黙って無視せず例外にする。画面のスイッチとシナリオの timeline の両方がここを通る
 */
export function setDeviceFault(sim: Simulation, id: string, fault: string, on: boolean): Simulation {
  const d = sim.devices.find((x) => x.module.id === id);
  if (!d) throw new Error(`機器 ${id} が接続されていない`);
  const f = d.module.faults?.[fault];
  if (!f) throw new Error(`${id} に無いトラブル: ${fault}（使えるのは ${Object.keys(d.module.faults ?? {}).join('・') || 'なし'}）`);
  return setDeviceState(sim, id, (s) => f.set(s, on));
}
