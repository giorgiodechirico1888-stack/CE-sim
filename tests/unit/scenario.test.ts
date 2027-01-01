import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { selectable } from '../../src/portal/scenarioPanel';
import { createPatient } from '../../src/core/patient/presets';
import type { PatientState } from '../../src/core/patient/types';
import { startScenario, stepScenario, type ScenarioRun, type TimelineEvent } from '../../src/core/scenario/runner';
import { attach, prepare, setDeviceFault, setDeviceSettings, tick, type Simulation } from '../../src/core/simulation';
import anesthesia, { ANESTHESIA_FAULTS, DEFAULT_ANESTHESIA_SETTINGS, absorberRemaining, inspiredCo2MmHg, type AnesthesiaSettings, type AnesthesiaState } from '../../src/devices/anesthesia/engine';
import monitor, { DEFAULT_MONITOR_SETTINGS } from '../../src/devices/monitor/engine';
import ventilator, { DEFAULT_SETTINGS, type VentSettings } from '../../src/devices/ventilator/engine';

const COMPLIANCE = 'respiratory.complianceMlPerCmH2O';
const at = (p: PatientState) => p.respiratory.complianceMlPerCmH2O;

describe('stepScenario', () => {
  it('ramp は開始時点の値から直線で変わり、終値で止まる。set は指定時刻に一度だけ', () => {
    let run = startScenario([
      { atS: 10, action: 'patient.ramp', target: COMPLIANCE, value: 20, durationS: 10 },
      { atS: 12, action: 'patient.set', target: 'respiratory.shuntRecruitable', value: true },
    ]);
    const p0 = createPatient('adult-normal'), c0 = at(p0);
    let p = p0;
    const go = (tMs: number) => { ({ run, patient: p } = stepScenario(run, p, tMs)); };
    go(9_995);
    expect(p).toBe(p0);
    go(10_000);
    expect(at(p)).toBe(c0);
    go(15_000);
    expect(at(p)).toBeCloseTo((c0 + 20) / 2, 9);
    expect(p.respiratory.shuntRecruitable).toBe(true);
    go(25_000); // 終点を飛び越えても終値になる
    expect(at(p)).toBe(20);
    expect(run.pending).toEqual([]);
    // 終わった後の変更（治療など）は上書きしない
    p = { ...p, respiratory: { ...p.respiratory, complianceMlPerCmH2O: 33 } };
    go(30_000);
    expect(at(p)).toBe(33);
    expect(at(p0)).toBe(c0); // 入力は変更しない
  });

  it('対応していない指定は、開始時に拒否する', () => {
    const bad = (ev: Partial<TimelineEvent>) => () => startScenario([{ atS: 0, action: 'patient.ramp', target: COMPLIANCE, value: 20, durationS: 10, ...ev }]);
    expect(bad({})).not.toThrow();
    expect(bad({ action: 'device.message' })).toThrow('未対応');
    expect(bad({ when: 'x' })).toThrow('未対応');
    expect(bad({ durationS: 0 })).toThrow('durationS');
    expect(bad({ value: true })).toThrow('数値');
    expect(bad({ target: 'gasExchange.spo2Pct' })).toThrow('入力項目でない'); // 計算値は書いても上書きされる
    const ev = (atS: number, target = COMPLIANCE) => ({ atS, action: 'patient.set', target, value: 20 });
    const ramp = { atS: 10, action: 'patient.ramp', target: COMPLIANCE, value: 20, durationS: 10 };
    expect(() => startScenario([ev(15), ramp])).toThrow('重なっている');
    expect(() => startScenario([ramp, ev(21), ev(15, 'respiratory.resistanceCmH2OPerLps')])).not.toThrow();
  });
});

describe('timeline の device.fault（段階 6d-3）', () => {
  const known = { anesthesia: ['leak', 'absorber'] };
  const fault = (ev: Partial<TimelineEvent> = {}) => [{ atS: 10, action: 'device.fault', target: 'anesthesia.leak', value: true, ...ev }];

  it('機器にあるトラブルだけを受け付け、知らない名前は開始時に拒否する', () => {
    expect(() => startScenario(fault(), known)).not.toThrow();
    expect(() => startScenario(fault({ target: 'anesthesia.unknownFault' }), known)).toThrow('無いトラブル');
    expect(() => startScenario(fault({ target: 'ventilator.leak' }), known)).toThrow('つながっていない');
    expect(() => startScenario(fault({ target: 'leak' }), known)).toThrow('機器.トラブル名');
    expect(() => startScenario(fault({ value: 'on' }), known)).toThrow('true');
    // 機器の一覧を渡さないとき（検証前の読み込みなど）は形だけ見る
    expect(() => startScenario(fault({ target: 'anesthesia.unknownFault' }))).not.toThrow();
  });

  it('指定の時刻に一度だけ注入され、患者の状態は変えない', () => {
    let run = startScenario([...fault(), ...fault({ atS: 30, value: false })], known);
    const p = createPatient('adult-normal');
    const go = (tMs: number) => { const r = stepScenario(run, p, tMs); run = r.run; expect(r.patient).toBe(p); return r.faults; };
    expect(go(9_995)).toEqual([]);
    expect(go(10_000)).toEqual([{ device: 'anesthesia', fault: 'leak', on: true }]);
    expect(go(10_005)).toEqual([]);
    expect(go(30_000)).toEqual([{ device: 'anesthesia', fault: 'leak', on: false }]);
    expect(run.pending).toEqual([]);
  });
});

describe('シナリオ ards-peep-titration', () => {
  const sc = JSON.parse(readFileSync('scenarios/ards-peep-titration.json', 'utf-8')) as {
    initialPatient: string; initialDeviceSettings: { ventilator: Partial<VentSettings> }; timeline: TimelineEvent[];
  };
  type Played = { sim: Simulation; run: ScenarioRun };
  const start = (): Played => {
    const p = createPatient(sc.initialPatient);
    return {
      sim: prepare(p, [attach(ventilator, p, { ...DEFAULT_SETTINGS, ...sc.initialDeviceSettings.ventilator }), attach(monitor, p, DEFAULT_MONITOR_SETTINGS)]),
      run: startScenario(sc.timeline),
    };
  };
  const play = ({ sim, run }: Played, seconds: number): Played => {
    for (let i = 0; i < seconds * 200; i++) {
      const s = stepScenario(run, sim.patient, sim.tMs);
      run = s.run;
      sim = tick({ ...sim, patient: s.patient }).sim;
    }
    return { sim, run };
  };
  const spo2 = (x: Played) => x.sim.patient.gasExchange.spo2Pct;

  it('正常で始まり、増悪後は中等症 ARDS のプリセットと同じ病態になって低酸素になる。PEEP を上げると改善する', () => {
    const before = play(start(), 30), worse = play(before, 120);
    const ards = createPatient('adult-ards-moderate').respiratory;
    for (const ev of sc.timeline) {
      const k = (ev.target ?? '').replace('respiratory.', '') as keyof typeof ards;
      expect(worse.sim.patient.respiratory[k], k).toBe(ards[k]);
    }
    expect(worse.run.pending).toEqual([]);
    expect(spo2(before)).toBeGreaterThan(95);
    expect(spo2(worse)).toBeLessThan(92);
    // 課題「SpO2 低下アラームを認知する」が成り立つ: 何もしなければモニタの SpO2 下限アラームが出る。
    // 2026-12-24 の書籍照合で O2 含量の係数を 1.39／0.0031 にしたため、SpO2 が約 0.5 高くなり、
    // 下限 90% を割るのが約 157 秒から約 177 秒に遅れた（SpO2 は最終的に約 88.9% で落ち着く）
    expect(worse.sim.devices[1]?.alarms.map((a) => a.code)).toEqual([]);
    expect(play(worse, 30).sim.devices[1]?.alarms.map((a) => a.code)).toEqual(['SPO2_LOW']);
    const treated = play({ ...worse, sim: setDeviceSettings<VentSettings>(worse.sim, 'ventilator', (v) => ({ ...v, peepCmH2O: 12 })) }, 60);
    expect(spo2(treated)).toBeGreaterThan(spo2(worse) + 5);
  });
});

describe('シナリオ anesthesia-absorber-exhausted（段階 6d-3）', () => {
  const sc = JSON.parse(readFileSync('scenarios/anesthesia-absorber-exhausted.json', 'utf-8')) as {
    initialPatient: string; initialDeviceSettings: { anesthesia: Partial<AnesthesiaSettings> }; timeline: TimelineEvent[];
  };
  type Played = { sim: Simulation; run: ScenarioRun };
  const start = (): Played => {
    const p = createPatient(sc.initialPatient);
    return {
      sim: prepare(p, [attach(anesthesia, p, { ...DEFAULT_ANESTHESIA_SETTINGS, ...sc.initialDeviceSettings.anesthesia }), attach(monitor, p, DEFAULT_MONITOR_SETTINGS)]),
      run: startScenario(sc.timeline, { anesthesia: Object.keys(ANESTHESIA_FAULTS), monitor: [] }),
    };
  };
  const play = ({ sim, run }: Played, seconds: number): Played => {
    for (let i = 0; i < seconds * 200; i++) {
      const s = stepScenario(run, sim.patient, sim.tMs);
      run = s.run;
      for (const f of s.faults) sim = setDeviceFault(sim, f.device, f.fault, f.on);
      sim = tick({ ...sim, patient: s.patient }).sim;
    }
    return { sim, run };
  };
  const codes = (x: Played, i: number) => (x.sim.devices[i]?.alarms ?? []).map((a) => a.code);
  const paco2 = (x: Played) => x.sim.patient.gasExchange.paco2MmHg;

  it('MR-038: 新鮮ガス流量の正答は 12 L/min 以上（分時換気量 6 L/min の 2 倍。教員判断 2027-01-01）', () => {
    const raw = JSON.parse(readFileSync('scenarios/anesthesia-absorber-exhausted.json', 'utf-8')) as { checklist: { id: string; event: string }[]; status: string };
    expect(raw.checklist.find((c) => c.id === 'raise-flow')?.event).toBe('device.setting.change:anesthesia.freshGasFlowLpm>=12');
    expect(raw.status).toBe('draft');
  });

  it('60 秒で吸収剤が枯れ、吸気 CO2 と PaCO2 が上がる。新鮮ガス流量を上げると戻る', () => {
    const before = play(start(), 60);
    expect(absorberRemaining((before.sim.devices[0]?.state as AnesthesiaState).circuit)).toBeGreaterThan(0.9);
    expect(codes(before, 0)).toEqual([]);
    expect(before.run.pending).toHaveLength(1); // 注入はこの次のティック（時刻 60 秒）で起きる

    // 採点項目 ack-fico2・ack-etco2 が成り立つ: 何もしなければ麻酔器とモニタのアラームが出る
    const worse = play(before, 120);
    expect(absorberRemaining((worse.sim.devices[0]?.state as AnesthesiaState).circuit)).toBe(0);
    expect(codes(worse, 0)).toContain('FICO2_HIGH');
    expect(paco2(worse)).toBeGreaterThan(45);
    const later = play(worse, 120);
    expect(codes(later, 1)).toContain('ETCO2_HIGH');

    // 採点項目 raise-flow が成り立つ: 正答の閾値 12 L/min（分時換気量の 2 倍、MR-038）に上げると再呼吸が止まり PaCO2 が下がる
    const fixed = play({ ...later, sim: setDeviceSettings<AnesthesiaSettings>(later.sim, 'anesthesia', (s) => ({ ...s, freshGasFlowLpm: 12 })) }, 240);
    expect(inspiredCo2MmHg((fixed.sim.devices[0]?.state as AnesthesiaState).circuit)).toBeLessThan(1);
    expect(paco2(fixed)).toBeLessThan(paco2(later) - 20);
    expect(codes(fixed, 0)).toEqual([]);
  });
});

it('学生に出すのは承認済みのシナリオだけ。教員モードではすべて出す', () => {
  const all = [{ status: 'draft' }, { status: 'under_review' }, { status: 'approved' }];
  expect(selectable(all, false)).toEqual([{ status: 'approved' }]);
  expect(selectable(all, true)).toEqual(all);
});
