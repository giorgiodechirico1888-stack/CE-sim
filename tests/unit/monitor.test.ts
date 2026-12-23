import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { attach, prepare, setDeviceState, tick, type Simulation } from '../../src/core/simulation';
import type { DeviceEvent } from '../../src/core/device';
import { createPatient } from '../../src/core/patient/presets';
import type { PatientState } from '../../src/core/patient/types';
import monitor, {
  DEFAULT_MONITOR_SETTINGS as SET, initMonitorState, MON, monitorAlarms, monitorNumerics, stepMonitor, type MonitorNumerics, type MonitorState,
} from '../../src/devices/monitor/engine/index';
import { co2Shape } from '../../src/devices/monitor/engine/waveforms';
import ventilator, { DEFAULT_SETTINGS, type VentState } from '../../src/devices/ventilator/engine/index';
import manifest from '../../src/devices/monitor/manifest.json';

type Vit = { hr: number; sys: number; dia: number; spo2: number };
type Row = [ecg: number, abp: number, pleth: number, hr: number | null, spo2: number, sys: number, dia: number, mean: number, pause: number];
const golden = JSON.parse(readFileSync('tests/golden/patient-monitor-sim/sinus.json', 'utf8')) as {
  waves: { base: Vit; change: Vit; changeAt: number; every: number; dtMs: number; samples: Row[] }[];
  co2: { pattern: string; etco2: number; values: number[] }[];
  alarms: { n: { hr: number | null; pause: number; spo2: number | null; abp: number; rr: number; etco2: number; temp: number }; apneaSec: number; out: [string, string][] }[];
};

const withVitals = (v: Vit): PatientState => {
  const p = createPatient('adult-normal');
  return { ...p, circulation: { ...p.circulation, hrBpm: v.hr, sbpMmHg: v.sys, dbpMmHg: v.dia }, gasExchange: { ...p.gasExchange, spo2Pct: v.spo2 } };
};

describe('PatientMonitor-sim との一致（golden）', () => {
  for (const g of golden.waves) {
    it(`HR ${g.base.hr}: 心電図・動脈圧・脈波・数値が 15 秒間一致する`, () => {
      const a = withVitals(g.base), b = withVitals(g.change);
      let s = initMonitorState(a, SET);
      g.samples.forEach((row, j) => {
        for (let i = 1; i <= g.every; i++) s = stepMonitor(j * g.every + i >= g.changeAt ? b : a, s, g.dtMs / 1000);
        const n = monitorNumerics(s);
        expect(s.sample.ecgMv).toBeCloseTo(row[0], 7);
        expect(s.sample.abpMmHg).toBeCloseTo(row[1], 7);
        expect(s.sample.pleth).toBeCloseTo(row[2], 7);
        expect([n.hrBpm, n.spo2Pct, n.abpSys, n.abpDia, n.abpMean]).toEqual(row.slice(3, 8));
        expect(n.pauseS).toBeCloseTo(row[8], 7);
      });
    });
  }

  it('CO2 波形（正常・気道閉塞）が一致する', () => {
    for (const c of golden.co2) c.values.forEach((v, i) => expect(co2Shape(i / 100, c.etco2, c.pattern === 'bronchospasm')).toBeCloseTo(v, 7));
  });

  it('アラームの種類と優先度が、境界の両側で一致する', () => {
    const CODE: Record<string, string> = {
      asystole: 'ASYSTOLE', pause: 'PAUSE', 'hr-low': 'HR_LOW', 'hr-high': 'HR_HIGH', 'spo2-crit': 'SPO2_CRITICAL', 'spo2-low': 'SPO2_LOW',
      'abpSys-low': 'ABP_SYS_LOW', 'abpSys-high': 'ABP_SYS_HIGH', apnea: 'APNEA', 'rr-low': 'RR_LOW', 'rr-high': 'RR_HIGH',
      'co2-none': 'CO2_ABSENT', 'etco2-low': 'ETCO2_LOW', 'etco2-high': 'ETCO2_HIGH', 'temp-low': 'TEMP_LOW', 'temp-high': 'TEMP_HIGH',
    };
    for (const { n, apneaSec, out } of golden.alarms) {
      if (n.spo2 === null) continue; // 脈波検出不能は洞調律では起こらず未移植
      const mine: MonitorNumerics = {
        hrBpm: n.hr, pauseS: n.pause, spo2Pct: n.spo2, abpSys: n.abp, abpDia: 70, abpMean: 87,
        rrPerMin: n.rr, breathSeen: n.rr !== null && n.rr > 0, apneaS: apneaSec, etco2MmHg: n.etco2, tempC: n.temp,
      };
      expect(monitorAlarms(mine, SET).map((a) => [a.code, a.priority]).sort(), JSON.stringify({ n, apneaSec }))
        .toEqual(out.map(([id, level]) => [CODE[id], level]).sort());
    }
  });
});

const start = (preset: string, fio2Pct = 50): Simulation => {
  const p = createPatient(preset);
  return prepare(p, [attach(ventilator, p, { ...DEFAULT_SETTINGS, fio2Pct }), attach(monitor, p, SET)]);
};
const run = (sim: Simulation, s: number) => {
  const events: (DeviceEvent & { at: number })[] = [];
  let co2Max = 0, co2Min = Infinity;
  for (let i = 0; i < s * 200; i++) {
    const r = tick(sim);
    sim = r.sim;
    events.push(...r.events.filter((e) => e.payload.device === 'monitor').map((e) => ({ ...e, at: (i + 1) / 200 })));
    const c = mon(sim).sample.co2MmHg;
    co2Max = Math.max(co2Max, c); co2Min = Math.min(co2Min, c);
  }
  return { sim, events, co2Max, co2Min };
};
const mon = (sim: Simulation) => sim.devices[1]?.state as MonitorState;
const circuit = (sim: Simulation, circuitOpen: boolean) => setDeviceState<VentState>(sim, 'ventilator', (s) => ({ ...s, circuitOpen }));
const raised = (r: ReturnType<typeof run>, code: string) => r.events.find((e) => e.type === 'device.alarm.raise' && e.payload.code === code);

describe('モニタ × 人工呼吸器 × 共通患者モデル', () => {
  it('換気中: 呼吸数は換気回数、EtCO2 と SpO2 は患者の値に一致し、アラームは出ない', () => {
    const r = run(start('adult-normal'), 40), n = monitorNumerics(mon(r.sim)), g = r.sim.patient.gasExchange;
    expect(r.events).toEqual([]);
    expect(n.rrPerMin).toBe(DEFAULT_SETTINGS.rrPerMin);
    expect(n.hrBpm).toBe(Math.round(r.sim.patient.circulation.hrBpm));
    expect(Math.abs(n.etco2MmHg - g.etco2MmHg)).toBeLessThanOrEqual(1);
    expect(Math.abs(n.spo2Pct - g.spo2Pct)).toBeLessThanOrEqual(1);
    const last = run(r.sim, 8);
    expect(last.co2Min).toBeLessThan(1); // 吸気で 0 に戻る
    expect(last.co2Max).toBeGreaterThan(g.etco2MmHg - 2); // 呼気終末で EtCO2 に届く
  });

  it('回路開放: CO2 検出なし → 最後の呼吸から 20 秒で無呼吸。再接続で解除される', () => {
    const before = run(start('adult-normal'), 30).sim;
    const lastBreath = mon(before).t - mon(before).lastBreathAt;
    const opened = run(circuit(before, true), 40);
    const co2 = raised(opened, 'CO2_ABSENT'), apnea = raised(opened, 'APNEA');
    expect(apnea?.payload.priority).toBe('high');
    expect((apnea?.at ?? 0) + lastBreath).toBeCloseTo(MON.apneaAlarmS.value, 1);
    expect(co2?.at).toBeLessThan(apnea?.at ?? 0);
    expect(monitorNumerics(mon(opened.sim)).rrPerMin).toBe(0);
    // 無呼吸になっても、CO2 が戻るまでは「CO2 検出なし」を残す（教員判断 2026-12-23）。高・低の限界は無呼吸中は見ない
    expect(opened.events.filter((e) => e.type === 'device.alarm.clear' && e.payload.code === 'CO2_ABSENT')).toEqual([]);
    expect(monitorAlarms(monitorNumerics(mon(opened.sim)), SET).map((a) => a.code)).toEqual(expect.arrayContaining(['APNEA', 'CO2_ABSENT']));
    const co2At = (etco2MmHg: number) => monitorAlarms({ ...monitorNumerics(mon(opened.sim)), etco2MmHg }, SET).map((a) => a.code).filter((c) => c.includes('CO2'));
    expect([co2At(4), co2At(5), co2At(20)]).toEqual([['CO2_ABSENT'], [], []]);
    const closed = run(circuit(opened.sim, false), 60);
    expect(closed.events.some((e) => e.type === 'device.alarm.clear' && e.payload.code === 'APNEA')).toBe(true);
    expect(monitorAlarms(monitorNumerics(mon(closed.sim)), SET)).toEqual([]);
    // 再接続しても CO2 が戻るまで残し、消えた後に出直さない（教員判断 2026-12-23、26 番）
    const co2Events = closed.events.filter((e) => e.payload.code === 'CO2_ABSENT'), clearedAt = co2Events[0]?.at ?? 0;
    expect(co2Events.map((e) => e.type)).toEqual(['device.alarm.clear']);
    const justBefore = run(circuit(opened.sim, false), clearedAt - 0.005).sim;
    expect(monitorNumerics(mon(justBefore)).etco2MmHg).toBeLessThan(MON.etco2AbsentMmHg.value);
    expect(monitorNumerics(mon(tick(justBefore).sim)).etco2MmHg).toBeGreaterThanOrEqual(MON.etco2AbsentMmHg.value);
    expect(monitorNumerics(mon(closed.sim)).rrPerMin).toBe(DEFAULT_SETTINGS.rrPerMin);
  });

  for (const inspiring of [true, false]) {
    it(`無呼吸後の再接続（${inspiring ? '吸気' : '呼気'}中に開放）: 空白を呼吸数に含めず、CO2 波形は最初の呼気から出る`, () => {
      let sim = run(start('adult-normal'), 30).sim;
      for (let i = 0; i < 2000 && mon(sim).inspiring !== inspiring; i++) sim = tick(sim).sim;
      expect(mon(sim).inspiring).toBe(inspiring);
      const opened = run(circuit(sim, true), 40);
      expect(raised(opened, 'APNEA')).toBeDefined();
      expect(mon(opened.sim).sample.co2MmHg).toBe(0); // 移植元と同じく、無呼吸中は波形が 0
      const cycleS = 60 / DEFAULT_SETTINGS.rrPerMin;
      const first = run(circuit(opened.sim, false), 2 * cycleS);
      expect(first.events.some((e) => e.type === 'device.alarm.clear' && e.payload.code === 'APNEA')).toBe(true);
      expect(first.co2Max).toBeGreaterThan(5);
      const later = run(first.sim, 30);
      expect([...first.events, ...later.events].filter((e) => e.payload.code === 'RR_LOW')).toEqual([]);
      expect(monitorNumerics(mon(later.sim)).rrPerMin).toBe(DEFAULT_SETTINGS.rrPerMin);
    });
  }

  it('開始時点の表示が、定常化した患者の値と一致する', () => {
    const p = createPatient('adult-ards-moderate');
    const sim = prepare(p, [attach(ventilator, p, { ...DEFAULT_SETTINGS, fio2Pct: 40 }), attach(monitor, p, SET)]);
    const n = monitorNumerics(mon(sim)), { gasExchange: g, circulation: c } = sim.patient;
    expect([n.spo2Pct, n.etco2MmHg, n.abpSys]).toEqual([Math.round(g.spo2Pct), Math.round(g.etco2MmHg), Math.round(c.sbpMmHg)]);
  });

  it('ARDS: SpO2 下限アラームが出て、PEEP を上げると解除される', () => {
    const p = createPatient('adult-ards-moderate');
    let sim = prepare(p, [attach(ventilator, p, { ...DEFAULT_SETTINGS, fio2Pct: 40 }), attach(monitor, p, SET)]);
    const low = run(sim, 60);
    expect(raised(low, 'SPO2_LOW')).toBeDefined();
    sim = { ...low.sim, devices: low.sim.devices.map((d, i) => (i === 0 ? { ...d, settings: { ...(d.settings as object), peepCmH2O: 12 } } : d)) };
    expect(run(sim, 120).events.some((e) => e.type === 'device.alarm.clear' && e.payload.code === 'SPO2_LOW')).toBe(true);
  });

  it('決定論: 同じ操作なら同じ結果。モニタの有無で患者は変わらない', () => {
    const go = () => run(circuit(run(start('adult-copd'), 10).sim, true), 10);
    const a = go(), b = go();
    expect(a).toEqual(b);
    const p = createPatient('adult-copd');
    let alone = prepare(p, [attach(ventilator, p, { ...DEFAULT_SETTINGS, fio2Pct: 50 })]);
    for (let i = 0; i < 2000; i++) alone = tick(alone).sim;
    alone = circuit(alone, true);
    for (let i = 0; i < 2000; i++) alone = tick(alone).sim;
    expect(alone.patient).toEqual(a.sim.patient);
  });
});

describe('モニタの入口の検査と manifest', () => {
  it('上下限の逆転・数値でない値は拒否、未対応の調律は例外', () => {
    const p = createPatient('adult-normal');
    const bad = (hr: { low: number; high: number }) => () => attach(monitor, p, { limits: { ...SET.limits, hr } });
    expect(bad({ low: 120, high: 50 })).toThrow('hr');
    expect(bad({ low: NaN, high: 50 })).toThrow('hr');
    expect(bad({ low: -1, high: 120 })).toThrow('0 以上');
    expect(() => attach(monitor, p, { limits: { ...SET.limits, spo2: { low: 90, high: 101 } } })).toThrow('100 以下');
    expect(() => attach(monitor, p, { limits: { hr: SET.limits.hr } as typeof SET.limits })).toThrow('spo2: 上下限が無い');
    const vf = { ...p, cardiacElectrical: { ...p.cardiacElectrical, rhythm: 'vf' } };
    expect(() => stepMonitor(vf, initMonitorState(p, SET), 0.005)).toThrow('未対応の調律');
  });

  it('on: false にした上下限は鳴らないが、SpO2 85% 未満は鳴る', () => {
    const n = { ...monitorNumerics(initMonitorState(createPatient('adult-normal'), SET)), spo2Pct: 88 };
    const off = { limits: { ...SET.limits, spo2: { ...SET.limits.spo2, on: false } } };
    expect(monitorAlarms(n, SET).map((a) => a.code)).toContain('SPO2_LOW');
    expect(monitorAlarms(n, off)).toEqual([]);
    expect(monitorAlarms({ ...n, spo2Pct: 84 }, off).map((a) => a.code)).toEqual(['SPO2_CRITICAL']);
  });

  it('エンジンが出すアラームはすべて manifest にあり、優先度も一致する', () => {
    const listed = new Map(manifest.alarms.map((a) => [a.code, a.priority]));
    const base: MonitorNumerics = { hrBpm: 75, pauseS: 0, spo2Pct: 98, abpSys: 120, abpDia: 70, abpMean: 87, rrPerMin: 14, breathSeen: true, apneaS: 0, etco2MmHg: 38, tempC: 36.8 };
    const wide = { limits: { ...SET.limits, spo2: { low: 90, high: 97 } } };
    const cases: Partial<MonitorNumerics>[] = [
      { hrBpm: 0 }, { hrBpm: 20, pauseS: 3 }, { hrBpm: 200 }, { spo2Pct: 70 }, { spo2Pct: 88 }, {}, { abpSys: 50 }, { abpSys: 200 },
      { rrPerMin: 0, apneaS: 30 }, { rrPerMin: 4 }, { rrPerMin: 40 }, { etco2MmHg: 0 }, { etco2MmHg: 20 }, { etco2MmHg: 60 }, { tempC: 30 }, { tempC: 40 },
    ];
    const seen = new Set<string>();
    for (const c of cases) for (const a of monitorAlarms({ ...base, ...c }, wide)) { seen.add(a.code); expect(listed.get(a.code), a.code).toBe(a.priority); }
    expect([...seen].sort()).toEqual([...listed.keys()].sort());
  });
});
