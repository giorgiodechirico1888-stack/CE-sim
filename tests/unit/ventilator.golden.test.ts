import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPatient } from '../../src/core/patient/presets';
import type { PatientState } from '../../src/core/patient/types';
import {
  minuteStats, minuteVA, stepVentilatorN, ventAlarms,
  type BreathRecord, type VentSettings, type VentState,
} from '../../src/devices/ventilator/engine/ventilator';

/** tools/golden/capture-vent-sim.mjs で vent-sim から採取したトレース */
interface Fixture {
  case: string;
  everyMs: number;
  initial: {
    sim: Record<string, unknown> & { b: VentState['b'] };
    hist: BreathRecord[];
    measLast: BreathRecord | null;
    gas: { PaCO2: number; MAP: number };
    S: Record<string, number | string>;
    P: Record<string, unknown>;
  };
  samples: [number, number, number, number, number, string][];
  final: {
    hist: BreathRecord[]; measLast: BreathRecord | null; etco2: number | null; backup: boolean;
    alarms: [string, string][]; minuteStats: { MV: number; f: number }; minuteVA: number;
  };
}

const DIR = join(__dirname, '..', 'golden', 'vent-sim');
const PRESET: Record<string, string> = { normal: 'adult-normal', ards: 'adult-ards-moderate', copd: 'adult-copd', asthma: 'adult-asthma' };

function settingsOf(S: Fixture['initial']['S']): VentSettings {
  const n = (k: string) => S[k] as number;
  return {
    mode: S.mode as VentSettings['mode'], vcBy: S.vcBy as VentSettings['vcBy'], flowLpm: n('flow'), vtMl: n('VT'),
    // vent-sim の Pinsp は PEEP 上、CE-sim は絶対圧（MR-016）
    wave: S.wave as VentSettings['wave'], pinspCmH2O: n('Pinsp') + n('PEEP'), psCmH2O: n('PS'), rrPerMin: n('f'), tiS: n('Ti'),
    eipS: n('EIP'), peepCmH2O: n('PEEP'), fio2Pct: n('FiO2'), triggerLpm: n('trig'), riseS: n('rise'), esensPct: n('esens'),
    plimCmH2O: n('Plim'), ploCmH2O: n('Plo'), mvHiLpm: n('MVhi'), mvLoLpm: n('MVlo'), fHiPerMin: n('fhi'), apneaS: n('apnea'),
  };
}

function patientOf(f: Fixture): PatientState {
  const P = f.initial.P;
  const p = createPatient(PRESET[P.type as string] ?? 'missing');
  p.respiratory.spontaneousEffortCmH2O = P.eff as number;
  p.respiratory.spontaneousRrPerMin = P.rate as number;
  if (P.leak) p.respiratory.leakLpsPerCmH2O = 0.009; // vent-sim lung(): P.leak → G 0.009
  p.gasExchange.paco2MmHg = f.initial.gas.PaCO2;
  p.circulation.mapMmHg = f.initial.gas.MAP;
  return p;
}

function stateOf(f: Fixture): VentState {
  const sim = f.initial.sim;
  // vent-sim は圧上限アラームのカウンタをスナップショットに含めないので、呼吸記録から再構成する
  let plimCount = 0;
  for (const h of f.initial.hist) plimCount = h.plim ? 3 : Math.max(0, plimCount - 1);
  const pick = <K extends keyof VentState>(k: K) => sim[k] as VentState[K];
  return {
    t: pick('t'), mph: pick('mph'), V: pick('V'), phase: pick('phase'), pt: pick('pt'), lastStart: pick('lastStart'),
    lastMand: pick('lastMand'), prevInterval: pick('prevInterval'), started: pick('started'), backup: pick('backup'),
    holdI: pick('holdI'), holdE: pick('holdE'), Paw: pick('Paw'), Qm: pick('Qm'), Qp: 0, volTrace: pick('volTrace'),
    co2: pick('co2'), ve: pick('ve'), co2max: pick('co2max'), etco2: pick('etco2'), pet: pick('pet'), cslope: pick('cslope'),
    btype: pick('btype'), Prel: pick('Prel'), trigAt: pick('trigAt'), pmLP: pick('pmLP'), modeT: pick('modeT'), b: { ...sim.b },
    hist: structuredClone(f.initial.hist), last: structuredClone(f.initial.measLast), plimCount,
    pplat: null, peepTotal: null,
    circuitOpen: (f.initial.P.open as number) > 0 && f.initial.P.openKind === 'open', offEnd: null, offStart: null, backupTrig: 0,
  };
}

// 呼吸器の担当外（生体情報モニタが出す）
const MONITOR_ALARMS = /^(SpO2低下|血圧低下)/;
/** vent-sim との意図的な差（教員判断 2026-12-07）。ケース名 → 追加されるアラーム label */
const INTENDED_EXTRA_ALARMS: Record<string, string[]> = { 'vcv-disconnect': ['無呼吸'] };
/** 回路開放中に EtCO2 を消すケース（MR-012）。vent-sim は開放前の値を保持する */
const INTENDED_ETCO2_CLEARED = new Set(['vcv-disconnect']);

const fixtures = readdirSync(DIR).filter((n) => n.endsWith('.json'));

describe('人工呼吸器エンジン: vent-sim golden トレースとの一致', () => {
  it('fixture がある', () => expect(fixtures.length).toBeGreaterThanOrEqual(10));

  for (const name of fixtures) {
    it(name.replace('.json', ''), () => {
      const f = JSON.parse(readFileSync(join(DIR, name), 'utf8')) as Fixture;
      const patient = patientOf(f);
      const set = settingsOf(f.initial.S);
      let s = stateOf(f);
      for (const [t, paw, qm, v, co2, phase] of f.samples) {
        s = stepVentilatorN(patient, s, set, f.everyMs);
        const at = `t=${t.toFixed(3)}`;
        expect(s.t, at).toBeCloseTo(t, 9);
        expect(s.Paw, at).toBeCloseTo(paw, 9);
        expect(s.Qm, at).toBeCloseTo(qm, 9);
        expect(s.V, at).toBeCloseTo(v, 9);
        expect(s.co2, at).toBeCloseTo(co2, 9);
        expect(s.phase, at).toBe(phase);
      }
      expect(s.hist.length).toBe(f.final.hist.length);
      s.hist.forEach((h, i) => {
        const r = f.final.hist[i];
        if (!r) throw new Error('record missing');
        for (const k of ['t', 'end', 'VTi', 'VTe', 'VTp', 'PIP', 'Pmean', 'Ti', 'Te', 'PplatTrue', 'autoPEEP', 'EEP'] as const) {
          expect(h[k], `breath ${i} ${k}`).toBeCloseTo(r[k], 9);
        }
        expect([h.trig, h.plim, h.btype]).toEqual([r.trig, r.plim, r.btype]);
      });
      if (INTENDED_ETCO2_CLEARED.has(f.case)) expect(s.etco2).toBeNull();
      else expect(s.etco2 ?? NaN).toBeCloseTo(f.final.etco2 ?? NaN, 9);
      expect(s.backup).toBe(f.final.backup);
      const ms = minuteStats(s);
      expect(ms.MV).toBeCloseTo(f.final.minuteStats.MV, 9);
      expect(ms.f).toBeCloseTo(f.final.minuteStats.f, 9);
      expect(minuteVA(patient, s)).toBeCloseTo(f.final.minuteVA, 9);
      const expected = f.final.alarms.map(([, label]) => label).filter((l) => !MONITOR_ALARMS.test(l));
      // 教員判断で vent-sim から意図的に変えたアラーム（MR-014: VCV/PCV の無呼吸）は移植元トレースに無いので加える
      const added = INTENDED_EXTRA_ALARMS[f.case] ?? [];
      expect(ventAlarms(s, set).map((a) => a.label).sort()).toEqual([...expected, ...added].sort());
    });
  }
});
