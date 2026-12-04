import { describe, expect, it } from 'vitest';
import { createPatient } from '../../src/core/patient/presets';
import { attach, prepare, setDeviceSettings, setDeviceState, tick, type Simulation } from '../../src/core/simulation';
import type { DeviceEvent } from '../../src/core/device';
import ventilator, { DEFAULT_SETTINGS, releaseBackup, type VentSettings, type VentState } from '../../src/devices/ventilator/engine';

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
    expect(sim.patient.gasExchange.paco2MmHg).toBeGreaterThan(paco2 + 4); // 0.1 mmHg/s × 60 s
    sim = setDeviceState<VentState>(sim, 'ventilator', (s) => ({ ...s, circuitOpen: false }));
    const closed = run(sim, 20);
    expect(closed.events.some((e) => e.type === 'device.alarm.clear' && e.payload.code === 'CIRCUIT_OPEN')).toBe(true);
    expect(closed.sim.patient.gasExchange.etco2MmHg).toBeGreaterThan(20);
  });

  // 既知問題 MR-012（vent-sim から継承）: 呼気の途中で回路が開くと co2max が残り、EtCO2 が直前の値のまま表示され続ける。
  // 無呼吸で EtCO2 が残る誤学習リスク。修正は移植元の挙動変更なので docs/pending-confirmations.md で判断待ち
  it.fails('MR-012: 回路開放 60 秒後に EtCO2 が 0 になる', () => {
    let sim = run(start('adult-normal'), 20).sim;
    sim = setDeviceState<VentState>(sim, 'ventilator', (s) => ({ ...s, circuitOpen: true }));
    expect(run(sim, 60).sim.patient.gasExchange.etco2MmHg).toBeLessThan(1);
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

  it('範囲外の設定は入口で拒否する（riseS 0 は NaN、rrPerMin 0 は送気停止を起こすため）', () => {
    const sim = start('adult-normal');
    for (const bad of [{ fio2Pct: 10 }, { riseS: 0 }, { rrPerMin: 0 }, { vtMl: NaN }, { peepCmH2O: 30 }]) {
      expect(() => setDeviceSettings<VentSettings>(sim, 'ventilator', (s) => ({ ...s, ...bad })), JSON.stringify(bad)).toThrow(/設定が不正/);
    }
    expect(() => attach(ventilator, createPatient('adult-normal'), { ...DEFAULT_SETTINGS, riseS: 0 })).toThrow(/riseS/);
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
