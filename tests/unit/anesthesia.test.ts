import { describe, expect, it } from 'vitest';
import { createPatient } from '../../src/core/patient/presets';
import { PHYSIOLOGY } from '../../src/core/patient/params';
import { attach, prepare, tick, type Simulation } from '../../src/core/simulation';
import anesthesia, {
  DEFAULT_ANESTHESIA_SETTINGS as DEF, initCircuit, inspPhaseS, pauseS, physiologyFio2, stepCircuit, toVentSettings,
  validateAnesthesiaSettings, type AnesthesiaSettings, type AnesthesiaState,
} from '../../src/devices/anesthesia/engine';
import monitor, { DEFAULT_MONITOR_SETTINGS } from '../../src/devices/monitor/engine';
import ventilator, { type VentState } from '../../src/devices/ventilator/engine';
import anesManifest from '../../src/devices/anesthesia/manifest.json';

const start = (s: Partial<AnesthesiaSettings> = {}, preset = 'adult-normal') => {
  const patient = createPatient(preset);
  return prepare(patient, [attach(anesthesia, patient, { ...DEF, ...s })]);
};

function run(sim: Simulation, seconds: number) {
  for (let i = 0; i < seconds * 200; i++) sim = tick(sim).sim;
  return sim;
}
const anesState = (sim: Simulation) => sim.devices[0]?.state as AnesthesiaState;
const codes = (sim: Simulation) => (sim.devices[0]?.alarms ?? []).map((a) => a.code);

describe('回路のガス収支', () => {
  const inp = { freshGasFlowLpm: 6, freshGasO2Fraction: 0.5, minuteVolumeLpm: 6, vo2MlPerMin: 250 };
  const settle = (i: typeof inp, seconds = 600) => {
    let c = { fo2: 0.21, fo2Inspired: 0.21 };
    for (let t = 0; t < seconds * 200; t++) c = stepCircuit(c, i, 0.005);
    return c;
  };

  it('新鮮ガス流量が分時換気量以上なら、吸うガスは新鮮ガスそのもの（再呼吸なし）', () => {
    const c = settle({ ...inp, freshGasFlowLpm: 8, minuteVolumeLpm: 6 });
    expect(c.fo2Inspired).toBeCloseTo(0.5, 6);
  });

  // 定常値 =（新鮮ガス流量 × 新鮮ガス O2 − 酸素消費量）/（新鮮ガス流量 − 酸素消費量）
  const steady = (fgf: number, fresh: number, vo2 = 0.25) => (fgf * fresh - vo2) / (fgf - vo2);

  it('回路の濃度が閉鎖式回路の収支（質量保存）の定常値になる', () => {
    for (const [fgf, fresh] of [[1, 0.5], [2, 0.5], [3, 0.8], [6, 0.4]] as const) {
      expect(settle({ ...inp, freshGasFlowLpm: fgf, freshGasO2Fraction: fresh }, 3600).fo2)
        .toBeCloseTo(steady(fgf, fresh), 2);
    }
  });

  it('新鮮ガスが純酸素なら、どれだけ流量を下げても薄くならない', () => {
    // 回路は開始時に新鮮ガスと同じ組成。純酸素では酸素消費と排出が釣り合い、低流量でも 100% のまま
    for (const fgf of [0.3, 0.5, 1, 6]) {
      let c = initCircuit(1);
      for (let t = 0; t < 3600 * 200; t++) c = stepCircuit(c, { ...inp, freshGasFlowLpm: fgf, freshGasO2Fraction: 1 }, 0.005);
      expect(c.fo2Inspired).toBeGreaterThan(0.99);
      expect(c.fo2).toBeGreaterThan(0.99);
    }
  });

  it('低流量では設定を変えてからの入れ替わりが遅い（回路の時定数）', () => {
    // 新鮮ガス 1 L/min で 50% から 100% へ上げても、1 分では設定に追いつかない
    let c = initCircuit(0.5);
    const toPure = { ...inp, freshGasFlowLpm: 1, freshGasO2Fraction: 1 };
    for (let t = 0; t < 60 * 200; t++) c = stepCircuit(c, toPure, 0.005);
    expect(c.fo2Inspired).toBeLessThan(0.9);
    for (let t = 0; t < 1800 * 200; t++) c = stepCircuit(c, toPure, 0.005);
    expect(c.fo2Inspired).toBeGreaterThan(0.9);
  });

  it('低流量では酸素消費のぶん薄まり、設定より低い濃度を吸う', () => {
    const c = settle({ ...inp, freshGasFlowLpm: 1, freshGasO2Fraction: 0.5, minuteVolumeLpm: 6 });
    expect(c.fo2Inspired).toBeLessThan(0.5);
    expect(c.fo2Inspired).toBeGreaterThan(0.1);
  });

  it('低流量で新鮮ガスが空気だと、吸うガスが室内気より薄くなる（低酸素性混合ガス）', () => {
    const c = settle({ ...inp, freshGasFlowLpm: 1, freshGasO2Fraction: 0.21, minuteVolumeLpm: 6 });
    expect(c.fo2Inspired).toBeLessThan(0.21);
  });

  it('新鮮ガス流量を上げるほど、吸うガスは設定値に近づく', () => {
    const low = settle({ ...inp, freshGasFlowLpm: 1 }).fo2Inspired;
    const mid = settle({ ...inp, freshGasFlowLpm: 3 }).fo2Inspired;
    const high = settle({ ...inp, freshGasFlowLpm: 6 }).fo2Inspired;
    expect(low).toBeLessThan(mid);
    expect(mid).toBeLessThan(high);
    expect(high).toBeLessThanOrEqual(0.5);
  });

  it('新鮮ガスを止めると、室内気が入っても低下は止まらず数分で危険域に落ちる', () => {
    // 入る室内気の酸素は 0.21 × 酸素消費量にすぎず、消費を賄えない（『臨床麻酔科学書』PDF p.442）
    const c = settle({ ...inp, freshGasFlowLpm: 0, freshGasO2Fraction: 1, minuteVolumeLpm: 6 }, 300);
    expect(c.fo2).toBeLessThan(0.1);
  });

  it('同じ入力なら同じ出力（決定論）', () => {
    expect(settle(inp, 60)).toEqual(settle(inp, 60));
  });

  it('濃度は 0〜1 に収まる', () => {
    for (const f of [0, 0.05, 0.3, 1]) {
      for (const mv of [0, 0.5, 30]) {
        const c = settle({ freshGasFlowLpm: f, freshGasO2Fraction: 1, minuteVolumeLpm: mv, vo2MlPerMin: 250 }, 60);
        expect(c.fo2).toBeGreaterThanOrEqual(0);
        expect(c.fo2).toBeLessThanOrEqual(1);
        expect(c.fo2Inspired).toBeGreaterThanOrEqual(0);
        expect(c.fo2Inspired).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('設定の写しと検査', () => {
  it('I:E 比と吸気ポーズが吸気時間と EIP になる', () => {
    const set = { ...DEF, rrPerMin: 12, ieRatio: 0.5, inspPausePct: 10 };
    const v = toVentSettings(set);
    expect(inspPhaseS(set)).toBeCloseTo(5 / 3, 6); // 周期 5 s の 1:2
    expect(v.eipS).toBeCloseTo(pauseS(set), 6);
    expect(v.tiS + v.eipS).toBeCloseTo(inspPhaseS(set), 6);
    expect(v.vcBy).toBe('Ti');
  });

  it('モードが人工呼吸器のモードに写る', () => {
    expect(toVentSettings({ ...DEF, mode: 'VC_CMV' }).mode).toBe('VCV');
    expect(toVentSettings({ ...DEF, mode: 'PC_CMV' }).mode).toBe('PCV');
  });

  it('気道内圧上限 Pmax が人工呼吸器の圧上限に写る', () => {
    expect(toVentSettings({ ...DEF, pmaxCmH2O: 35 }).plimCmH2O).toBe(35);
  });

  it('範囲外の設定を拒否する', () => {
    expect(validateAnesthesiaSettings({ ...DEF, vtMl: 10 }).join()).toMatch(/vtMl/);
    expect(validateAnesthesiaSettings({ ...DEF, freshGasO2Pct: 20 }).join()).toMatch(/freshGasO2Pct/);
    expect(validateAnesthesiaSettings({ ...DEF, freshGasFlowLpm: 16 }).join()).toMatch(/freshGasFlowLpm/);
    expect(() => attach(anesthesia, createPatient('adult-normal'), { ...DEF, rrPerMin: 1 })).toThrow(/rrPerMin/);
  });

  it('圧の相互制約を入口で拒否する', () => {
    expect(validateAnesthesiaSettings({ ...DEF, mode: 'PC_CMV', pinspCmH2O: 5, peepCmH2O: 5 }).join()).toMatch(/PEEP/);
    expect(validateAnesthesiaSettings({ ...DEF, mode: 'PC_CMV', pinspCmH2O: 45, pmaxCmH2O: 40 }).join()).toMatch(/Pmax/);
  });

  it('呼吸周期に収まらない吸気相を拒否する', () => {
    expect(validateAnesthesiaSettings({ ...DEF, rrPerMin: 80, ieRatio: 2 }).join()).toMatch(/吸気相|吸気時間/);
  });

  it('既定の設定は合格する', () => {
    expect(validateAnesthesiaSettings(DEF)).toEqual([]);
    expect(validateAnesthesiaSettings({ ...DEF, mode: 'PC_CMV' })).toEqual([]);
  });
});

describe('機器として患者につないだとき', () => {
  it('VC-CMV で換気でき、設定どおりの呼吸が記録される', () => {
    const sim = run(start(), 60);
    const v = anesState(sim).vent;
    expect(v.last).not.toBeNull();
    expect(v.last?.VTe).toBeGreaterThan(400);
    expect(sim.patient.gasExchange.paco2MmHg).toBeGreaterThan(20);
    expect(sim.patient.gasExchange.paco2MmHg).toBeLessThan(60);
  });

  it('PC-CMV でも換気できる', () => {
    const sim = run(start({ mode: 'PC_CMV' }), 60);
    expect(anesState(sim).vent.last?.VTe).toBeGreaterThan(100);
  });

  it('同じ設定なら同じ結果（決定論）', () => {
    const a = run(start(), 30), b = run(start(), 30);
    expect(a.patient).toEqual(b.patient);
    expect(anesState(a).circuit).toEqual(anesState(b).circuit);
  });

  it('患者が吸う酸素濃度が患者状態に書かれ、新鮮ガスの設定値とは別', () => {
    const sim = run(start({ freshGasFlowLpm: 1, freshGasO2Pct: 50 }), 300);
    const fio2 = sim.patient.gasExchange.fio2;
    expect(fio2).toBeCloseTo(anesState(sim).circuit.fo2Inspired, 6);
    expect(fio2).toBeLessThan(0.5);
  });

  it('低流量＋空気で SpO2 が下がる（高流量では下がらない）', () => {
    const low = run(start({ freshGasFlowLpm: 1, freshGasO2Pct: 21, fio2LoPct: 21 }), 240);
    const high = run(start({ freshGasFlowLpm: 8, freshGasO2Pct: 21, fio2LoPct: 21 }), 240);
    expect(low.patient.gasExchange.spo2Pct).toBeLessThan(high.patient.gasExchange.spo2Pct - 3);
    expect(high.patient.gasExchange.spo2Pct).toBeGreaterThan(90);
  }, 30_000);

  it('測定値は下限を割っても書かれ、生理モデルへ渡す値だけ頭打ちになる（例外にならない）', () => {
    const sim = run(start({ freshGasFlowLpm: 0.5, freshGasO2Pct: 21, fio2LoPct: 21 }), 300);
    const measured = anesState(sim).circuit.fo2Inspired;
    expect(measured).toBeLessThan(PHYSIOLOGY.minFio2.value);
    // 表示する測定値に生理の都合を持ち込まない（6d の O2 センサー異常が患者の酸素化を変えないため）
    expect(sim.patient.gasExchange.fio2).toBeCloseTo(measured, 6);
    expect(physiologyFio2(measured)).toBe(PHYSIOLOGY.minFio2.value);
  }, 30_000);

  it('生体情報モニタと同時につなげる（気道の排他に触れない）', () => {
    const patient = createPatient('adult-normal');
    const sim = prepare(patient, [attach(anesthesia, patient, DEF), attach(monitor, patient, DEFAULT_MONITOR_SETTINGS)]);
    expect(() => run(sim, 30)).not.toThrow();
  });
});

describe('アラーム', () => {
  it('吸入酸素濃度が下限を割ると鳴り、高流量では鳴らない', () => {
    // 新鮮ガスが空気のときは下限も 21% にしておく（30% のままだと最初から鳴り続ける）
    expect(codes(run(start({ freshGasFlowLpm: 1, freshGasO2Pct: 21, fio2LoPct: 21 }), 180))).toContain('FIO2_LOW');
    expect(codes(run(start({ freshGasFlowLpm: 8, freshGasO2Pct: 21, fio2LoPct: 21 }), 180))).not.toContain('FIO2_LOW');
    expect(codes(run(start({ freshGasFlowLpm: 8, freshGasO2Pct: 50 }), 180))).not.toContain('FIO2_LOW');
  }, 30_000);

  it('気道内圧が上限に当たると鳴る', () => {
    expect(codes(run(start({ vtMl: 800, pmaxCmH2O: 30 }, 'adult-asthma'), 60))).toContain('PAW_HIGH');
  });

  it('分時換気量が下限を割ると鳴る', () => {
    expect(codes(run(start({ vtMl: 200, rrPerMin: 6, mvLoLpm: 3 }), 120))).toContain('MV_LOW');
  });

  it('人工呼吸器だけのアラームは持ち込まない（Evita 固有のものを出さない）', () => {
    const all = new Set(codes(run(start(), 120)));
    for (const c of ['IE_INVERSE', 'DP_HIGH', 'FIO2_HIGH', 'PEEP_HIGH', 'LEAK', 'APNEA_BACKUP']) {
      expect(all.has(c)).toBe(false);
    }
  });

  it('manifest に書いたアラームだけを出す', () => {
    const declared = new Set(anesManifest.alarms.map((a) => a.code));
    for (const c of codes(run(start({ freshGasFlowLpm: 1, freshGasO2Pct: 21, fio2LoPct: 21 }), 180))) {
      expect(declared.has(c)).toBe(true);
    }
  }, 30_000);
});

describe('設計案 §5 の残りの検査', () => {
  it('呼吸が始まらない設定では無呼吸アラームが鳴る', () => {
    // 周期 20 s（RR 3）に対して無呼吸時間 5 s。実機と同じく Tapn の定義どおり鳴る（人工呼吸器 MR-014 と同じ考え方）
    expect(codes(run(start({ rrPerMin: 3, apneaS: 5, ieRatio: 0.25, mvLoLpm: 1 }), 60))).toContain('APNEA');
  });

  it('同じ換気になる設定なら、人工呼吸器と麻酔器で同じ呼吸になる（写し間違いの検出）', () => {
    const set = { ...DEF, mode: 'VC_CMV' as const, vtMl: 500, rrPerMin: 12, ieRatio: 0.5, inspPausePct: 10, peepCmH2O: 5 };
    const v = toVentSettings(set);
    const p1 = createPatient('adult-normal'), p2 = createPatient('adult-normal');
    const a = run(prepare(p1, [attach(anesthesia, p1, set)]), 60);
    const b = run(prepare(p2, [attach(ventilator, p2, v)]), 60);
    const lastA = (a.devices[0]?.state as AnesthesiaState).vent.last;
    const lastB = (b.devices[0]?.state as VentState).last;
    expect(lastA?.VTe).toBeCloseTo(lastB?.VTe ?? NaN, 6);
    expect(lastA?.PIP).toBeCloseTo(lastB?.PIP ?? NaN, 6);
    expect(lastA?.Ti).toBeCloseTo(lastB?.Ti ?? NaN, 6);
  });

  it('設定範囲の端でも、エンジンが吸気時間を黙って丸めない', () => {
    const ends: Partial<AnesthesiaSettings>[] = [
      { ieRatio: 0.25 }, { ieRatio: 2, rrPerMin: 6 }, { inspPausePct: 0 }, { inspPausePct: 60, rrPerMin: 6 },
      { rrPerMin: 3 }, { rrPerMin: 80, ieRatio: 0.25 }, { vtMl: 100 }, { vtMl: 1600, rrPerMin: 6 },
    ];
    for (const e of ends) {
      const set = { ...DEF, ...e };
      if (validateAnesthesiaSettings(set).length) continue; // 入口で拒否される組み合わせは対象外
      const v = toVentSettings(set);
      expect(v.tiS).toBeGreaterThanOrEqual(0.3);
      expect(v.tiS + v.eipS).toBeLessThanOrEqual(60 / set.rrPerMin - 0.3 + 1e-9);
      expect(v.eipS).toBeLessThanOrEqual(2 + 1e-9);
    }
  });

  it('effects が書くパスが manifest の writes と一致する', () => {
    const patient = createPatient('adult-normal');
    const slot = attach(anesthesia, patient, DEF);
    const eff = anesthesia.effects(patient, slot.state as AnesthesiaState, DEF);
    const written = Object.entries(eff.patient ?? {}).flatMap(([area, vals]) =>
      Object.keys(vals ?? {}).map((k) => `${area}.${k}`));
    expect(written.sort()).toEqual([...anesManifest.writes].sort());
  });

  it('EtCO2 も麻酔器が書く', () => {
    const sim = run(start(), 60);
    expect(sim.patient.gasExchange.etco2MmHg).toBeGreaterThan(20);
    expect(sim.patient.gasExchange.etco2MmHg).toBeLessThanOrEqual(sim.patient.gasExchange.paco2MmHg);
  });
});
