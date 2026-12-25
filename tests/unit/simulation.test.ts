import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createPatient } from '../../src/core/patient/presets';
import { attach, prepare, setDeviceSettings, setDeviceState, tick, type Simulation } from '../../src/core/simulation';
import type { DeviceEvent, DeviceModule } from '../../src/core/device';
import { loadRegistries } from '../../src/core/registry/load';
import ventManifest from '../../src/devices/ventilator/manifest.json';
import monitorManifest from '../../src/devices/monitor/manifest.json';
import anesthesia, { DEFAULT_ANESTHESIA_SETTINGS } from '../../src/devices/anesthesia/engine';
import anesManifest from '../../src/devices/anesthesia/manifest.json';
import monitor, { DEFAULT_MONITOR_SETTINGS } from '../../src/devices/monitor/engine';
import ventilator, { ventAlarms, DEFAULT_SETTINGS, initVentState, minuteVA, releaseBackup, validateVentSettings, type BreathRecord, type VentSettings, type VentState } from '../../src/devices/ventilator/engine';

const start = (preset: string, s: Partial<VentSettings> = {}) => {
  const patient = createPatient(preset);
  return prepare(patient, [attach(ventilator, patient, { ...DEFAULT_SETTINGS, ...s })]);
};

function run(sim: Simulation, seconds: number) {
  const events: DeviceEvent[] = [];
  for (let i = 0; i < seconds * 200; i++) {
    const r = tick(sim);
    sim = r.sim;
    events.push(...r.events);
  }
  return { sim, events };
}

describe('人工呼吸器 × 共通患者モデルの結合', () => {
  it('ARDS: 開始時点で低酸素、PEEP 5→12 で数分後に SpO2 が改善し、MAP は Pmean 上昇で下がる', () => {
    let sim = start('adult-ards-moderate', { vtMl: 450, rrPerMin: 16 });
    const spo2Start = sim.patient.gasExchange.spo2Pct;
    expect(spo2Start).toBeLessThan(92);
    sim = run(sim, 60).sim;
    const before = sim.patient;
    sim = setDeviceSettings<VentSettings>(sim, 'ventilator', (s) => ({ ...s, peepCmH2O: 12 }));
    sim = run(sim, 180).sim;
    expect(sim.patient.gasExchange.spo2Pct).toBeGreaterThan(before.gasExchange.spo2Pct + 2);
    expect(sim.patient.circulation.mapMmHg).toBeLessThan(before.circulation.mapMmHg);
  });

  it('EtCO2 が人工呼吸器から書かれ、PaCO2 より低い', () => {
    const sim = run(start('adult-normal'), 30).sim;
    const g = sim.patient.gasExchange;
    expect(g.etco2MmHg).toBeGreaterThan(20);
    expect(g.etco2MmHg).toBeLessThan(g.paco2MmHg);
  });

  it('回路開放: アラームが出て PaCO2 が上がる。再接続でアラームが解除され EtCO2 が戻る', () => {
    let sim = run(start('adult-normal'), 20).sim;
    const paco2 = sim.patient.gasExchange.paco2MmHg;
    sim = setDeviceState<VentState>(sim, 'ventilator', (s) => ({ ...s, circuitOpen: true }));
    const opened = run(sim, 60);
    sim = opened.sim;
    expect(opened.events.some((e) => e.type === 'device.alarm.raise' && e.payload.code === 'CIRCUIT_OPEN')).toBe(true);
    expect(sim.patient.gasExchange.paco2MmHg - paco2).toBeCloseTo(3, 1); // 0.05 mmHg/s × 60 s（MR-004）
    sim = setDeviceState<VentState>(sim, 'ventilator', (s) => ({ ...s, circuitOpen: false }));
    const closed = run(sim, 20);
    expect(closed.events.some((e) => e.type === 'device.alarm.clear' && e.payload.code === 'CIRCUIT_OPEN')).toBe(true);
    expect(closed.sim.patient.gasExchange.etco2MmHg).toBeGreaterThan(20);
  });

  // MR-012（vent-sim から継承した問題を修正）: 呼気の途中で回路が開いても EtCO2 を残さない
  it('MR-012: 再接続後は開放前の EtCO2 を出さず、最初の呼気の後に新しい値を出す', () => {
    let sim = run(start('adult-normal', { rrPerMin: 6, apneaS: 30 }), 30).sim; // 周期 10 s で持ち越しを見やすく
    sim = run(setDeviceState<VentState>(sim, 'ventilator', (s) => ({ ...s, circuitOpen: true })), 15).sim;
    sim = setDeviceState<VentState>(sim, 'ventilator', (s) => ({ ...s, circuitOpen: false }));
    const r1 = run(sim, 5); // 再接続直後の 1 呼吸目（呼気途中）
    expect(r1.sim.patient.gasExchange.etco2MmHg).toBeLessThan(1);
    const r2 = run(r1.sim, 10); // 2 呼吸目の開始で 1 呼吸目の呼気 CO2 が確定
    expect(r2.sim.patient.gasExchange.etco2MmHg).toBeGreaterThan(20);
  });

  it('MR-012: 回路開放 60 秒後に EtCO2 が 0 になる', () => {
    let sim = run(start('adult-normal'), 20).sim;
    sim = setDeviceState<VentState>(sim, 'ventilator', (s) => ({ ...s, circuitOpen: true }));
    expect(run(sim, 60).sim.patient.gasExchange.etco2MmHg).toBeLessThan(1);
  });

  it('シナリオ ards-peep-titration: 正常で始まり、timeline の増悪後に低酸素になる', () => {
    const sc = JSON.parse(readFileSync('scenarios/ards-peep-titration.json', 'utf-8')) as {
      initialPatient: string; initialDeviceSettings: { ventilator: Partial<VentSettings> };
      timeline: { action: string; target: string; value: number | boolean }[];
    };
    let sim = run(start(sc.initialPatient, sc.initialDeviceSettings.ventilator), 30).sim;
    const spo2Before = sim.patient.gasExchange.spo2Pct;
    // shortcut: ScenarioRunner（Phase 4）が無いので ramp の終値を一度に適用する。Runner ができたら置き換える
    const resp: Record<string, unknown> = { ...sim.patient.respiratory };
    for (const ev of sc.timeline) if (ev.action.startsWith('patient.')) resp[ev.target.replace('respiratory.', '')] = ev.value;
    sim = run({ ...sim, patient: { ...sim.patient, respiratory: resp as typeof sim.patient.respiratory } }, 120).sim;
    expect(spo2Before).toBeGreaterThan(95);
    expect(sim.patient.gasExchange.spo2Pct).toBeLessThan(92); // PEEP での改善は上の ARDS テストで確認
  });

  it('MR-009: 回路開放で FRC の酸素が減り脱飽和する。室内気は 1 分で SpO2 90 未満、FiO2 100% なら 2 分でも保たれ、再接続で回復', () => {
    const openFor = (fio2Pct: number, seconds: number) => {
      const sim = run(start('adult-normal', { fio2Pct }), 20).sim;
      return run(setDeviceState<VentState>(sim, 'ventilator', (s) => ({ ...s, circuitOpen: true })), seconds).sim;
    };
    const air = openFor(21, 60);
    expect(air.patient.gasExchange.spo2Pct).toBeLessThan(90);
    expect(openFor(100, 120).patient.gasExchange.spo2Pct).toBeGreaterThan(98);
    const back = run(setDeviceState<VentState>(air, 'ventilator', (s) => ({ ...s, circuitOpen: false })), 60).sim;
    expect(back.patient.gasExchange.spo2Pct).toBeGreaterThan(90);
  });

  it('MR-018: 回路開放中は PEEP 0 としてシャントを計算し、ARDS は 30 秒で脱飽和する。正常肺はほとんど変わらず、再接続で戻る', () => {
    const open = (preset: string, peepCmH2O = 5) => {
      const before = run(start(preset, { peepCmH2O }), 30).sim;
      const opened = run(setDeviceState<VentState>(before, 'ventilator', (s) => ({ ...s, circuitOpen: true })), 30).sim;
      const back = run(setDeviceState<VentState>(opened, 'ventilator', (s) => ({ ...s, circuitOpen: false })), 60).sim;
      return [before, opened, back].map((x) => ({ spo2: x.patient.gasExchange.spo2Pct, shunt: x.patient.respiratory.shuntFraction }));
    };
    const [a0, a30, aBack] = open('adult-ards-moderate'), [n0, n30] = open('adult-normal');
    // 値は docs/mr-018-proposal.md の試算（PEEP 5・FiO2 50%）。
    // 2026-12-24 の書籍照合で O2 含量の係数を 1.39／0.0031 にしたため、89.7→90.2・82.3→83.1 に上がった
    expect(a0?.spo2).toBeCloseTo(90.2, 1);
    expect(a30?.spo2).toBeCloseTo(83.1, 1);
    expect(a30?.shunt).toBeCloseTo(0.5, 6); // 0.35 + 5 × 0.03
    expect(aBack?.shunt).toBeCloseTo(0.35, 6);
    expect(open('adult-ards-moderate', 12)[1]?.shunt).toBeCloseTo(0.5, 6); // 設定 PEEP によらず 0 として扱う
    expect(aBack?.spo2).toBeGreaterThan(88);
    expect((n0?.spo2 ?? 0) - (n30?.spo2 ?? 0)).toBeLessThan(0.5);
  });

  it('MR-018: 回路開放中は平均気道内圧と auto-PEEP も 0 とし、陽圧で下がっていた血圧が戻る。再接続で再び下がる', () => {
    // 値は docs/mr-018-proposal.md の項目 3 の試算（FiO2 50%、開放 30 秒）
    for (const [preset, peepCmH2O, closedMap, openMap] of [['adult-ards-moderate', 12, 83.4, 92.5], ['adult-copd', 5, 88.9, 92.8]] as const) {
      const before = run(start(preset, { peepCmH2O }), 30).sim;
      const opened = run(setDeviceState<VentState>(before, 'ventilator', (s) => ({ ...s, circuitOpen: true })), 30).sim;
      const back = run(setDeviceState<VentState>(opened, 'ventilator', (s) => ({ ...s, circuitOpen: false })), 60).sim;
      expect(before.patient.circulation.mapMmHg, preset).toBeCloseTo(closedMap, 1);
      expect(opened.patient.circulation.mapMmHg, preset).toBeCloseTo(openMap, 1);
      expect(opened.patient.respiratory.autoPeepCmH2O, preset).toBe(0);
      expect(Math.abs(back.patient.circulation.mapMmHg - closedMap), preset).toBeLessThan(1);
    }
  });

  it('MR-010: 過膨張（Pplat 28 超）の死腔ぶん肺胞換気量が減る', () => {
    const { sim } = run(start('adult-ards-moderate'), 30);
    const s = sim.devices[0]?.state as VentState;
    const withPplat = (PplatTrue: number): VentState => ({ ...s, last: s.last && { ...s.last, PplatTrue } });
    const normal = minuteVA(sim.patient, withPplat(25)), over = minuteVA(sim.patient, withPplat(38));
    expect(over / normal).toBeCloseTo(1 - (38 - 28) * 0.008, 6);
  });

  it('決定論: 同じ操作列なら同じ患者状態とイベント', () => {
    const once = () => {
      let sim = start('adult-ards-moderate');
      const a = run(sim, 10);
      sim = setDeviceSettings<VentSettings>(a.sim, 'ventilator', (s) => ({ ...s, fio2Pct: 80 }));
      const b = run(sim, 10);
      return { patient: b.sim.patient, events: [...a.events, ...b.events] };
    };
    expect(once()).toEqual(once());
  });

  it('入力の Simulation を変更しない', () => {
    const sim = start('adult-normal');
    const snap = structuredClone(sim.patient);
    tick(sim);
    expect(sim.patient).toEqual(snap);
  });

  it('気道担当の機器が無いとエラー', () => {
    expect(() => prepare(createPatient('adult-normal'), [])).toThrow(/ちょうど 1 台/);
  });

  it('範囲外の設定は入口で拒否する（範囲は Evita V800 成人。rrPerMin 0 は送気停止を起こす）', () => {
    const sim = start('adult-normal');
    for (const bad of [{ fio2Pct: 10 }, { riseS: 2.5 }, { rrPerMin: 0 }, { vtMl: NaN }, { peepCmH2O: 51 }, { triggerLpm: 0.1 }]) {
      expect(() => setDeviceSettings<VentSettings>(sim, 'ventilator', (s) => ({ ...s, ...bad })), JSON.stringify(bad)).toThrow(/設定が不正/);
    }
    expect(() => attach(ventilator, createPatient('adult-normal'), { ...DEFAULT_SETTINGS, riseS: -0.1 })).toThrow(/riseS/);
  });

  it('相互制約: PEEP＋吸気圧が気道内圧上限以上・吸気時間が周期に収まらない・Ti が最短未満の設定は拒否する', () => {
    const bad: Partial<VentSettings>[] = [
      { mode: 'PCV', peepCmH2O: 10, pinspCmH2O: 40, plimCmH2O: 40 },
      { mode: 'PCV', peepCmH2O: 10, pinspCmH2O: 10 }, // Pinsp（絶対圧）が PEEP 以下
      { mode: 'PSV', peepCmH2O: 12, pinspCmH2O: 12 }, // バックアップの Pinsp も
      { mode: 'PSV', peepCmH2O: 50, psCmH2O: 0, plimCmH2O: 45 },
      { mode: 'PSV', peepCmH2O: 5, psCmH2O: 40, plimCmH2O: 40 },
      { mode: 'PCV', rrPerMin: 30, tiS: 1.8 },
      { mode: 'VCV', rrPerMin: 20, tiS: 2, eipS: 1 },
      { mode: 'VCV', vcBy: 'flow', vtMl: 100, flowLpm: 120 },
      { tiS: 0.2 },
    ];
    for (const b of bad) expect(validateVentSettings({ ...DEFAULT_SETTINGS, ...b }), JSON.stringify(b)).not.toEqual([]);
    const ok: Partial<VentSettings>[] = [
      DEFAULT_SETTINGS, { mode: 'PCV', peepCmH2O: 10, pinspCmH2O: 39, plimCmH2O: 40 }, { mode: 'PCV', rrPerMin: 30, tiS: 1.6 },
      { mode: 'VCV', peepCmH2O: 5, pinspCmH2O: 95, plimCmH2O: 40 }, // VCV では Pinsp を使わない
    ];
    for (const o of ok) expect(validateVentSettings({ ...DEFAULT_SETTINGS, ...o }), JSON.stringify(o)).toEqual([]);
  });

  it('MR-016: Pinsp は絶対圧。PCV の最高気道内圧は PEEP によらず Pinsp 付近', () => {
    for (const peepCmH2O of [5, 10]) {
      const s = run(start('adult-normal', { mode: 'PCV', pinspCmH2O: 25, peepCmH2O }), 20).sim.devices[0]?.state as VentState;
      expect(s.last?.PIP, `PEEP ${peepCmH2O}`).toBeGreaterThan(23);
      expect(s.last?.PIP, `PEEP ${peepCmH2O}`).toBeLessThan(26);
    }
  });

  it('Slope 0（riseS 0）でも圧規定換気が NaN にならない', () => {
    const { sim } = run(start('adult-normal', { mode: 'PCV', riseS: 0 }), 10);
    const s = sim.devices[0]?.state as VentState;
    expect(Number.isFinite(s.Paw) && Number.isFinite(sim.patient.gasExchange.paco2MmHg)).toBe(true);
    expect(s.hist.length).toBeGreaterThan(0);
  });

  it('MR-014: VCV・PCV・PSV で回路開放が apneaS を超えると無呼吸アラーム、再接続で解除', () => {
    for (const mode of ['VCV', 'PCV', 'PSV'] as const) {
      // PSV は自発呼吸を出してバックアップから PSV に戻してから開放する
      let sim = run(start('adult-normal', { mode, apneaS: 10 }), 20).sim;
      if (mode === 'PSV') sim = run({ ...sim, patient: { ...sim.patient, respiratory: { ...sim.patient.respiratory, spontaneousEffortCmH2O: 6, spontaneousRrPerMin: 18 } } }, 10).sim;
      expect((sim.devices[0]?.state as VentState).backup, mode).toBe(false);
      sim = setDeviceState<VentState>(sim, 'ventilator', (s) => ({ ...s, circuitOpen: true }));
      // 最後の呼吸開始から数えるので、開放から apneaS − 周期（4 s）以降に出る
      const before = run(sim, 5);
      expect(before.events.some((e) => e.payload.code === 'APNEA'), `${mode} 5 s`).toBe(false);
      const after = run(before.sim, 6);
      expect(after.events.some((e) => e.type === 'device.alarm.raise' && e.payload.code === 'APNEA'), mode).toBe(true);
      sim = setDeviceState<VentState>(after.sim, 'ventilator', (s) => ({ ...s, circuitOpen: false }));
      expect(run(sim, 10).events.some((e) => e.type === 'device.alarm.clear' && e.payload.code === 'APNEA'), mode).toBe(true);
    }
  });

  it('MR-014: 周期 60/RR が apneaS より長い設定では無呼吸アラームが出る（Tapn の定義どおり、教員判断）', () => {
    const r = run(start('adult-normal', { rrPerMin: 5, apneaS: 10 }), 30);
    expect(r.events.some((e) => e.type === 'device.alarm.raise' && e.payload.code === 'APNEA')).toBe(true);
  });

  it('MR-014: 呼気ホールドの時間は無呼吸時間に数えない', () => {
    let sim = run(start('adult-normal', { rrPerMin: 12, apneaS: 5.5 }), 20).sim; // 周期 5 s、ホールド 1 s を数えると 6 s > apneaS
    sim = setDeviceState<VentState>(sim, 'ventilator', (s) => ({ ...s, holdE: true }));
    const r = run(sim, 10);
    expect(r.sim.devices[0]?.state as VentState).toSatisfy((s: VentState) => s.peepTotal !== null); // ホールドが実際に行われた
    expect(r.events.some((e) => e.payload.code === 'APNEA')).toBe(false);
  });

  it('MR-014: 通常の VCV では無呼吸アラームが出ない', () => {
    expect(run(start('adult-normal'), 60).events.some((e) => e.payload.code === 'APNEA')).toBe(false);
  });

  it('MR-015: 患者トリガ 1 回（呼気中の PEEP 上げによる再膨張流）ではバックアップを解除しない', () => {
    let sim = run(start('adult-normal', { mode: 'PSV', psCmH2O: 8, triggerLpm: 0.2 }), 15).sim;
    const st = () => sim.devices[0]?.state as VentState;
    expect(st().backup).toBe(true);
    while (!(st().phase === 'exp' && st().pt > 1.5)) sim = tick(sim).sim; // 呼気の後半で PEEP を上げる
    sim = setDeviceSettings<VentSettings>(sim, 'ventilator', (s) => ({ ...s, peepCmH2O: 15 }));
    const r = run(sim, 30);
    expect(r.sim.devices[0]?.state as VentState, '再膨張流で患者トリガが起きる前提').toSatisfy((s: VentState) => s.hist.some((h) => h.trig === '患者'));
    sim = r.sim;
    expect(st().backup).toBe(true);
    expect(st().hist.filter((h) => h.end > st().t - 30).every((h) => h.btype === 'PC')).toBe(true);
  });

  it('MR-015: PSV バックアップ中に自発呼吸（患者トリガが連続 2 回）が出ると自動で PSV に戻る', () => {
    let sim = run(start('adult-normal', { mode: 'PSV', psCmH2O: 8 }), 15).sim;
    expect((sim.devices[0]?.state as VentState).backup).toBe(true);
    sim = { ...sim, patient: { ...sim.patient, respiratory: { ...sim.patient.respiratory, spontaneousEffortCmH2O: 6, spontaneousRrPerMin: 18 } } };
    const r = run(sim, 20);
    const s = r.sim.devices[0]?.state as VentState;
    expect(s.backup).toBe(false);
    expect(s.last?.btype).toBe('PS');
    expect(r.events.some((e) => e.type === 'device.alarm.clear' && e.payload.code === 'APNEA_BACKUP')).toBe(true);
  });

  it('開始時点で出ているアラームも最初の tick で raise イベントになる', () => {
    const { events } = run(start('adult-ards-moderate', { fio2Pct: 60 }), 0.005);
    expect(events.filter((e) => e.type === 'device.alarm.raise').map((e) => e.payload.code)).toContain('FIO2_HIGH');
  });

  it('PSV で無呼吸バックアップに入った後、VCV へ切り替えるとバックアップとアラームが解除される（VS setMode）', () => {
    let sim = start('adult-normal', { mode: 'PSV', psCmH2O: 8 });
    sim = run(sim, 15).sim; // 自発呼吸なし → 10 秒でバックアップ
    const backup = () => (sim.devices[0]?.state as VentState).backup;
    expect(backup()).toBe(true);
    sim = setDeviceSettings<VentSettings>(sim, 'ventilator', (s) => ({ ...s, mode: 'VCV' }));
    expect(backup()).toBe(false);
    const r = run(sim, 1);
    expect(r.events.some((e) => e.type === 'device.alarm.clear' && e.payload.code === 'APNEA_BACKUP')).toBe(true);
  });

  it('バックアップ解除（VS ボタン）で PSV に戻る', () => {
    let sim = run(start('adult-normal', { mode: 'PSV', psCmH2O: 8 }), 15).sim;
    sim = setDeviceState<VentState>(sim, 'ventilator', releaseBackup);
    expect((sim.devices[0]?.state as VentState).backup).toBe(false);
  });
});

describe('PEEP圧低下（教員判断 2026-12-23: PEEP を変えた後の最初の呼吸が終わるまで判定しない）', () => {
  // 換気周期のどこで変えても同じになるよう、時刻をずらして確かめる
  it.each([10_000, 10_500, 11_500, 12_500, 13_500])('PEEP 5 → 12 に上げても出ない（%i ms）', (at) => {
    const p = createPatient('adult-ards-moderate');
    let sim = prepare(p, [attach(ventilator, p, DEFAULT_SETTINGS)]);
    const codes: unknown[] = [];
    while (sim.tMs < at + 15_000) {
      if (sim.tMs === at) sim = setDeviceSettings<VentSettings>(sim, 'ventilator', (s) => ({ ...s, peepCmH2O: 12 }));
      const r = tick(sim);
      sim = r.sim;
      codes.push(...r.events.filter((e) => e.type === 'device.alarm.raise').map((e) => e.payload.code));
    }
    expect(codes).not.toContain('PEEP_LOW');
  });

  it.each([[11_000, 13_000], [11_000, 11_500], [9_000, 13_000]])('PEEP 12 → 5 → 12 と戻しても出ない（%i・%i ms）', (down, up) => {
    const p = createPatient('adult-ards-moderate');
    let sim = prepare(p, [attach(ventilator, p, { ...DEFAULT_SETTINGS, peepCmH2O: 12 })]);
    const raised: unknown[] = [];
    while (sim.tMs < 25_000) {
      if (sim.tMs === down || sim.tMs === up) { const peepCmH2O = sim.tMs === up ? 12 : 5; sim = setDeviceSettings<VentSettings>(sim, 'ventilator', (s) => ({ ...s, peepCmH2O })); }
      const r = tick(sim);
      sim = r.sim;
      raised.push(...r.events.filter((e) => e.type === 'device.alarm.raise').map((e) => e.payload.code));
    }
    expect(raised).not.toContain('PEEP_LOW');
  });

  it('PEEP を変えていないのに呼気終末の圧が低ければ出る', () => {
    const p = createPatient('adult-normal'), s = initVentState(p, DEFAULT_SETTINGS);
    const last = (peepCmH2O: number) => ({ PIP: 20, Ti: 1, Te: 3, EEP: 1, peepCmH2O }) as BreathRecord;
    const has = (x: BreathRecord) => ventAlarms({ ...s, last: x }, DEFAULT_SETTINGS).some((a) => a.code === 'PEEP_LOW');
    expect(has(last(DEFAULT_SETTINGS.peepCmH2O))).toBe(true);
    expect(has(last(DEFAULT_SETTINGS.peepCmH2O - 3))).toBe(false);
  });
});

describe('気道の機器の排他（exclusiveGroup）', () => {
  const p = createPatient('adult-normal');
  it('人工呼吸器と麻酔器を同時につなぐと、グループ名と機器名を挙げて拒否する', () => {
    expect(() => prepare(p, [attach(ventilator, p, DEFAULT_SETTINGS), attach(anesthesia, p, DEFAULT_ANESTHESIA_SETTINGS)]))
      .toThrow(/airway.*ventilator.*anesthesia/);
  });

  it('3 台のときは 3 台とも文言に出る', () => {
    const third = attach({ ...ventilator, id: 'ventilator2' }, p, DEFAULT_SETTINGS);
    expect(() => prepare(p, [attach(ventilator, p, DEFAULT_SETTINGS), attach(anesthesia, p, DEFAULT_ANESTHESIA_SETTINGS), third]))
      .toThrow(/ventilator・anesthesia・ventilator2/);
  });

  it('排他グループが違う機器は同時につなげる', () => {
    expect(() => prepare(p, [attach(ventilator, p, DEFAULT_SETTINGS), attach(monitor, p, DEFAULT_MONITOR_SETTINGS)])).not.toThrow();
  });

  // 機器を足したらこの表にも 1 行足す。足し忘れると、モジュール側の書き忘れを誰も検出できない
  const modules: [DeviceModule<never, never>, { exclusiveGroup?: string }][] = [
    [ventilator as unknown as DeviceModule<never, never>, ventManifest as { exclusiveGroup?: string }],
    [monitor as unknown as DeviceModule<never, never>, monitorManifest as { exclusiveGroup?: string }],
    [anesthesia as unknown as DeviceModule<never, never>, anesManifest as { exclusiveGroup?: string }],
  ];

  it.each(modules)('$id のモジュールと manifest で排他グループが一致する', (module, manifest) => {
    expect(module.exclusiveGroup).toBe(manifest.exclusiveGroup);
  });

  it('有効な機器がすべて上の表にある', () => {
    const enabled = loadRegistries().devices.filter((d) => d.enabled).map((d) => d.id);
    expect(modules.map(([m]) => m.id).sort()).toEqual(enabled.sort());
  });
});
