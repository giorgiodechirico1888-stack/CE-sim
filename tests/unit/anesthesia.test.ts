import { describe, expect, it } from 'vitest';
import { createPatient } from '../../src/core/patient/presets';
import { PHYSIOLOGY } from '../../src/core/patient/params';
import { targets } from '../../src/core/patient/physiology';
import { attach, prepare, setDeviceFault, setDeviceSettings, setDeviceState, tick, type Simulation } from '../../src/core/simulation';
import anesthesia, {
  ANESTHESIA_FAULTS, ANES, ANES_RANGES, CHECKOUT_MANUAL, DEFAULT_ANESTHESIA_SETTINGS as DEF, NO_FAULTS, leakDropCmH2O, runCheckout, absorberRemaining, exhaustAbsorber, initCircuit, inspiredCo2MmHg, macAtAge, openVaporizer, inspPhaseS, pauseS, physiologyFio2, replaceAbsorber, stepCircuit, toVentSettings,
  validateAnesthesiaSettings, type AnesthesiaSettings, type AnesthesiaState,
} from '../../src/devices/anesthesia/engine';
import monitor, { DEFAULT_MONITOR_SETTINGS } from '../../src/devices/monitor/engine';
import ventilator, { minuteStats, SETTING_RANGES, type VentState } from '../../src/devices/ventilator/engine';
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
  const inp = { freshGasFlowLpm: 6, freshGasO2Fraction: 0.5, minuteVolumeLpm: 6, vo2MlPerMin: 250, vco2MlPerMin: 200, paco2MmHg: 40 };
  const settle = (i: typeof inp, seconds = 600) => {
    let c = { ...initCircuit(0.21), fo2: 0.21 };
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
        const c = settle({ ...inp, freshGasFlowLpm: f, freshGasO2Fraction: 1, minuteVolumeLpm: mv }, 60);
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
  });

  it('測定値は下限を割っても書かれ、生理モデルへ渡す値だけ頭打ちになる（例外にならない）', () => {
    const sim = run(start({ freshGasFlowLpm: 0.5, freshGasO2Pct: 21, fio2LoPct: 21 }), 300);
    const measured = anesState(sim).circuit.fo2Inspired;
    expect(measured).toBeLessThan(PHYSIOLOGY.minFio2.value);
    // 表示する測定値に生理の都合を持ち込まない（6d の O2 センサー異常が患者の酸素化を変えないため）
    expect(sim.patient.gasExchange.fio2).toBeCloseTo(measured, 6);
    expect(physiologyFio2(measured)).toBe(PHYSIOLOGY.minFio2.value);
  });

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
  });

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
  });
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

describe('用手換気・酸素フラッシュ・O2 センサー（段階 6b）', () => {
  const spont = (p = createPatient('adult-normal')) =>
    ({ ...p, respiratory: { ...p.respiratory, spontaneousEffortCmH2O: 6, spontaneousRrPerMin: 14 } });
  const startWith = (s: Partial<AnesthesiaSettings>, patient = createPatient('adult-normal')) =>
    prepare(patient, [attach(anesthesia, patient, { ...DEF, ...s })]);

  it('用手換気は、バッグを押す強さで一回換気量が変わる', () => {
    const vte = (bagStrength: 'weak' | 'mid' | 'strong') =>
      (anesState(run(startWith({ mode: 'MAN', bagStrength }), 60)).vent.last?.VTe ?? 0);
    expect(vte('weak')).toBeGreaterThan(0);
    expect(vte('weak')).toBeLessThan(vte('mid'));
    expect(vte('mid')).toBeLessThan(vte('strong'));
  });

  it('APL 弁を絞ると、押す強さを上げても気道内圧がそこで頭打ちになる', () => {
    const pip = (s: Partial<AnesthesiaSettings>) =>
      (anesState(run(startWith({ mode: 'MAN', ...s }), 60)).vent.last?.PIP ?? 0);
    expect(pip({ bagStrength: 'strong', aplCmH2O: 10 })).toBeLessThanOrEqual(10.5);
    expect(pip({ bagStrength: 'strong', aplCmH2O: 10 })).toBeCloseTo(pip({ bagStrength: 'mid', aplCmH2O: 10 }), 1);
  });

  it('APL 弁は 5 cmH2O 刻みでしか設定できない', () => {
    expect(validateAnesthesiaSettings({ ...DEF, aplCmH2O: 17 }).join()).toMatch(/APL/);
    expect(validateAnesthesiaSettings({ ...DEF, mode: 'MAN', aplCmH2O: 20 })).toEqual([]);
  });

  it('自発呼吸モードでは、機器は押さず患者の呼吸だけで換気される', () => {
    const sim = run(startWith({ mode: 'SPON' }, spont()), 120);
    const v = anesState(sim).vent;
    expect(v.last?.VTe ?? 0).toBeGreaterThan(100);
    expect(v.last?.btype).toBe('PS'); // 機械の送気（PC）ではない
    expect(v.last?.trig).toBe('患者');
  });

  it('自発呼吸モードで呼吸が止まっても、機器が代わりに換気しない（麻酔器にバックアップ換気は無い）', () => {
    const sim = run(startWith({ mode: 'SPON', apneaS: 20 }), 120);
    const v = anesState(sim).vent;
    expect(v.backup).toBe(false);
    expect(codes(sim)).toContain('APNEA');
    // 無呼吸のまま 2 分たっても、機械の送気は 1 回も入っていない
    expect(v.hist.filter((b) => b.btype === 'PC')).toEqual([]);
  });

  it('酸素フラッシュを押すと、低流量でも回路の酸素濃度が数十秒で上がる', () => {
    const low = { freshGasFlowLpm: 0.5, freshGasO2Pct: 30, fio2LoPct: 21 };
    const before = anesState(run(startWith(low), 300)).circuit.fo2Inspired;
    const after = anesState(run(startWith({ ...low, o2Flush: true }), 300)).circuit.fo2Inspired;
    expect(before).toBeLessThan(0.3);
    expect(after).toBeGreaterThan(0.9);
  });

  it('O2 センサーの表示は回路の濃度に遅れて追いつき、アラームはセンサーの値で判定する', () => {
    const s30 = anesState(run(startWith({ freshGasO2Pct: 100, freshGasFlowLpm: 8 }, createPatient('adult-normal')), 5));
    // 回路は開始時に新鮮ガスと同じ組成なので、どちらも高いままで差は出ない。
    // 差が出るのは濃度が動いたとき: 空気へ切り替えた直後はセンサーの方が高い
    const sim = run(startWith({ freshGasO2Pct: 21, freshGasFlowLpm: 8, fio2LoPct: 21 }), 5);
    const a = anesState(sim);
    expect(s30.sensorFo2).toBeGreaterThan(0.9);
    expect(a.sensorFo2).toBeGreaterThan(a.circuit.fo2Inspired - 1e-9);
    expect(a.sensorFo2).toBeLessThan(0.21 + 1e-9);
  });

  it('同じ設定・同じ操作なら、用手換気も酸素フラッシュも同じ結果になる（決定論）', () => {
    const one = () => anesState(run(startWith({ mode: 'MAN', bagStrength: 'strong', o2Flush: true }), 60));
    expect(one()).toEqual(one());
  });
});

describe('段階 6b のレビューで足した検査', () => {
  const startWith = (set: Partial<AnesthesiaSettings>, preset = 'adult-normal') => {
    const patient = createPatient(preset);
    const spont = { ...patient, respiratory: { ...patient.respiratory, spontaneousEffortCmH2O: 6, spontaneousRrPerMin: 14 } };
    return prepare(spont, [attach(anesthesia, spont, { ...DEF, ...set })]);
  };

  it('自発呼吸モードでは、気道抵抗の高い患者の弱い呼吸も数えられる（無呼吸と誤表示しない）', () => {
    for (const preset of ['adult-normal', 'adult-copd', 'adult-asthma']) {
      const sim = run(startWith({ mode: 'SPON' }, preset), 120);
      expect(anesState(sim).vent.last?.VTe ?? 0, preset).toBeGreaterThan(0);
      expect(codes(sim), preset).not.toContain('APNEA');
    }
  });

  it('用手換気では PEEP と吸気ポーズの設定を使わない', () => {
    const v = toVentSettings({ ...DEF, mode: 'MAN', peepCmH2O: 10, inspPausePct: 40 });
    expect(v.peepCmH2O).toBe(0);
    expect(v.eipS).toBe(0);
    expect(v.tiS).toBeCloseTo(inspPhaseS({ ...DEF, mode: 'MAN' }), 6);
  });

  it('自発呼吸モードでは APL 弁を変えても換気が変わらない（効果を表していない）', () => {
    // 閉め切り（上端 70）は段階 6d-2 で回路に圧が溜まるようになったので、その手前どうしで比べる
    const vte = (aplCmH2O: number) => anesState(run(startWith({ mode: 'SPON', aplCmH2O }), 60)).vent.last?.VTe;
    expect(vte(5)).toBe(vte(65));
  });

  it('APL 弁は範囲の端まで受け付け、外れた値と刻み違反は拒否する', () => {
    for (const aplCmH2O of [5, 70]) expect(validateAnesthesiaSettings({ ...DEF, mode: 'MAN', aplCmH2O }), String(aplCmH2O)).toEqual([]);
    for (const aplCmH2O of [0, 75, 17.5]) expect(validateAnesthesiaSettings({ ...DEF, mode: 'MAN', aplCmH2O }).length, String(aplCmH2O)).toBeGreaterThan(0);
  });

  it('O2 センサーは時定数のとおりに追いつく（10 秒で差の約 63%）', () => {
    // 新鮮ガス 50%・高流量で落ち着かせてから空気に替えると、吸うガスはすぐ 21% になる。表示は遅れて近づく
    let sim = run(start({ freshGasFlowLpm: 8, fio2LoPct: 21 }), 60);
    const from = anesState(sim).sensorFo2;
    sim = setDeviceSettings<AnesthesiaSettings>(sim, 'anesthesia', (x) => ({ ...x, freshGasO2Pct: 21 }));
    sim = run(sim, ANES.o2SensorTauS.value);
    const s = anesState(sim);
    const left = (s.sensorFo2 - s.circuit.fo2Inspired) / (from - s.circuit.fo2Inspired);
    expect(left).toBeCloseTo(Math.exp(-1), 2);
  });

  it('急速酸素供給をやめると、回路の酸素濃度はまた下がる', () => {
    const low = { freshGasFlowLpm: 0.5, freshGasO2Pct: 21, fio2LoPct: 21 };
    let sim = run(start({ ...low, o2Flush: true }), 60);
    const high = anesState(sim).circuit.fo2Inspired;
    sim = setDeviceSettings<AnesthesiaSettings>(sim, 'anesthesia', (x) => ({ ...x, o2Flush: false }));
    expect(anesState(run(sim, 300)).circuit.fo2Inspired).toBeLessThan(high - 0.3);
  });

  it('人工呼吸器エンジンへ渡す設定は、無呼吸時間（バックアップ換気を止めるための値）以外はエンジンの範囲に収まる', () => {
    for (const mode of ['VC_CMV', 'PC_CMV', 'MAN', 'SPON'] as const) {
      const v = toVentSettings({ ...DEF, mode });
      for (const [k, [min, max]] of Object.entries(SETTING_RANGES)) {
        if (k === 'apneaS') continue;
        const x = v[k as keyof typeof SETTING_RANGES];
        expect(x, `${mode} ${k}`).toBeGreaterThanOrEqual(min);
        expect(x, `${mode} ${k}`).toBeLessThanOrEqual(max);
      }
    }
  });
});

describe('気化器と麻酔薬（段階 6c）', () => {
  const macOfSim = (sim: Simulation) => {
    const s = anesState(sim);
    return s.agent.alveolarPct / macAtAge(s.agent.agent, sim.patient.demographics.ageY);
  };

  it('MAC は資料の値で、年齢が 10 歳上がると 7.2% 減る', () => {
    expect(macAtAge('sevoflurane', 40)).toBeCloseTo(1.71, 6);
    expect(macAtAge('desflurane', 40)).toBeCloseTo(6, 6);
    expect(macAtAge('sevoflurane', 50)).toBeCloseTo(1.71 * 0.928, 6);
    expect(macAtAge('sevoflurane', 30)).toBeGreaterThan(macAtAge('sevoflurane', 40));
  });

  it('2 連インターロック: 気化器を 2 つ同時には開けられない', () => {
    expect(validateAnesthesiaSettings({ ...DEF, sevofluranePct: 2 })).toEqual([]);
    expect(validateAnesthesiaSettings({ ...DEF, desfluranePct: 6 })).toEqual([]);
    const e = validateAnesthesiaSettings({ ...DEF, sevofluranePct: 2, desfluranePct: 6 });
    expect(e.length).toBe(1);
    expect(e[0]).toContain('インターロック');
  });

  it('気化器を開けると吸気濃度・呼気終末濃度・MAC が上がり、取り込みの間は呼気が吸気より低い', () => {
    const sim = run(start({ sevofluranePct: 2, freshGasFlowLpm: 6 }), 300);
    const s = anesState(sim);
    expect(s.agent.inspiredPct).toBeGreaterThan(1);
    expect(s.agent.alveolarPct).toBeGreaterThan(0.5);
    expect(s.agent.alveolarPct).toBeLessThan(s.agent.inspiredPct);
    expect(macOfSim(sim)).toBeGreaterThan(0.3);
    // 気化器が閉じたままなら麻酔薬は入らない
    expect(anesState(run(start({ freshGasFlowLpm: 6 }), 300)).agent.alveolarPct).toBe(0);
  });

  it('低流量では吸気濃度が気化器の設定よりはっきり低い（吸気・呼気の濃度測定が要る理由）', () => {
    const insp = (freshGasFlowLpm: number) => anesState(run(start({ sevofluranePct: 4, freshGasFlowLpm, fio2LoPct: 21 }), 120)).agent.inspiredPct;
    expect(insp(0.5)).toBeLessThan(insp(8) * 0.8);
    expect(insp(8)).toBeLessThanOrEqual(4);
  });

  it('血液／ガス分配係数が小さいデスフルランのほうが速く立ち上がる', () => {
    const rise = (set: Partial<AnesthesiaSettings>) => {
      const s = anesState(run(start({ ...set, freshGasFlowLpm: 6 }), 120)).agent;
      return s.alveolarPct / s.inspiredPct;
    };
    expect(rise({ desfluranePct: 6 })).toBeGreaterThan(rise({ sevofluranePct: 2 }));
  });

  it('気化器を別の薬に替えると前の薬の濃度は捨てる', () => {
    let sim = run(start({ sevofluranePct: 2, freshGasFlowLpm: 6 }), 120);
    expect(anesState(sim).agent.agent).toBe('sevoflurane');
    sim = setDeviceSettings<AnesthesiaSettings>(sim, 'anesthesia', (x) => ({ ...x, sevofluranePct: 0, desfluranePct: 6 }));
    sim = tick(sim).sim;
    const s = anesState(sim).agent;
    expect(s.agent).toBe('desflurane');
    expect(s.alveolarPct).toBeLessThan(0.1);
  });

  it('MAC は血圧を乗算で下げ、下限 40 mmHg の内側で効く', () => {
    const patient = createPatient('adult-normal');
    const base = { alveolarVentilationLpm: 5, fio2: 0.5, peepCmH2O: 5, meanAirwayPressureCmH2O: 8, autoPeepCmH2O: 0, apnea: false };
    const map0 = targets(patient, base).mapMmHg;
    const map1 = targets(patient, { ...base, anestheticMac: 1 }).mapMmHg;
    expect(map1).toBeCloseTo(map0 * (1 - PHYSIOLOGY.macMapFractionPerMac.value), 6);
    // 頭打ち: 2 MAC より濃くしても下がり続けない
    expect(targets(patient, { ...base, anestheticMac: 3 }).mapMmHg).toBeCloseTo(targets(patient, { ...base, anestheticMac: 2 }).mapMmHg, 6);
    // 下限の内側（極端な条件でも 40 mmHg を割らない）
    expect(targets(patient, { ...base, meanAirwayPressureCmH2O: 40, autoPeepCmH2O: 20, anestheticMac: 2 }).mapMmHg).toBeGreaterThanOrEqual(PHYSIOLOGY.mapFloorMmHg.value);
  });

  it('MAC は低血圧→頻脈の反射を鈍らせる（同じ血圧でも心拍数の上がり方が小さい）', () => {
    const patient = createPatient('adult-normal');
    // 平均気道内圧を上げて血圧を下げ、反射が働く状況をつくる
    const base = { alveolarVentilationLpm: 5, fio2: 0.5, peepCmH2O: 5, meanAirwayPressureCmH2O: 25, autoPeepCmH2O: 0, apnea: false };
    const t0 = targets(patient, base), t1 = targets(patient, { ...base, anestheticMac: 1 });
    expect(t1.mapMmHg).toBeLessThan(t0.mapMmHg);
    // 同じ血圧なら減弱しない場合より心拍数の上がり方が小さい（血圧自体は下がるので心拍数は上がる）
    const unattenuated = (t: { mapMmHg: number; hrBpm: number }) =>
      PHYSIOLOGY.baselineHrBpm.value
      + Math.max(0, PHYSIOLOGY.hrHypotensionThresholdMmHg.value - t.mapMmHg) * PHYSIOLOGY.hrPerHypotensionBpmPerMmHg.value;
    expect(t1.hrBpm).toBeLessThan(unattenuated(t1));
    expect(t0.hrBpm).toBeCloseTo(unattenuated(t0), 6);
    expect(t1.hrBpm).toBeGreaterThan(t0.hrBpm);
  });

  it('麻酔薬は自発呼吸を抑える（分時換気量が下がる）', () => {
    const patient = createPatient('adult-normal');
    const spont = { ...patient, respiratory: { ...patient.respiratory, spontaneousEffortCmH2O: 8, spontaneousRrPerMin: 14 } };
    const mv = (set: Partial<AnesthesiaSettings>) => {
      const sim = run(prepare(spont, [attach(anesthesia, spont, { ...DEF, mode: 'SPON', freshGasFlowLpm: 6, ...set })]), 300);
      return minuteStats(anesState(sim).vent).MV;
    };
    expect(mv({ sevofluranePct: 3 })).toBeLessThan(mv({}) * 0.9);
  });

  it('麻酔薬の値は患者状態と生理入力に出る（manifest の writes と一致）', () => {
    const sim = run(start({ sevofluranePct: 2, freshGasFlowLpm: 6 }), 120);
    const a = sim.patient.gasExchange.anesthetic;
    expect(a?.agent).toBe('sevoflurane');
    expect(a?.etPct).toBeGreaterThan(0);
    expect(a?.mac).toBeCloseTo(macOfSim(sim), 6);
    expect(anesManifest.writes).toContain('gasExchange.anesthetic');
  });

  it('同じ設定・同じ時間なら同じ結果（決定論）', () => {
    const one = () => JSON.stringify(anesState(run(start({ sevofluranePct: 2, freshGasFlowLpm: 6 }), 60)).agent);
    expect(one()).toBe(one());
  });

  it('急速酸素供給は気化器を通らないので、押している間は麻酔薬が薄まる', () => {
    let sim = run(start({ sevofluranePct: 4, freshGasFlowLpm: 2 }), 300);
    const before = anesState(sim).agent;
    expect(before.inspiredPct).toBeGreaterThan(1);
    sim = setDeviceSettings<AnesthesiaSettings>(sim, 'anesthesia', (x) => ({ ...x, o2Flush: true }));
    sim = run(sim, 30);
    const after = anesState(sim).agent;
    expect(after.inspiredPct).toBeLessThan(before.inspiredPct * 0.5);
    expect(after.alveolarPct).toBeLessThan(before.alveolarPct);
  });

  it('気化器を閉じると洗い出され、低流量ほど遅い', () => {
    const wash = (freshGasFlowLpm: number) => {
      let sim = run(start({ sevofluranePct: 2, freshGasFlowLpm, fio2LoPct: 21 }), 300);
      const peak = anesState(sim).agent.alveolarPct;
      sim = setDeviceSettings<AnesthesiaSettings>(sim, 'anesthesia', (x) => ({ ...x, sevofluranePct: 0 }));
      sim = run(sim, 300);
      return anesState(sim).agent.alveolarPct / peak;
    };
    const slow = wash(0.5), fast = wash(6);
    expect(fast).toBeLessThan(1);
    expect(slow).toBeGreaterThan(fast);
  }, 60_000);

  it('気化器のダイアルは境界まで受け付け、範囲外とデスフルランの 0〜2 Vol% は拒否する', () => {
    for (const s of [{ sevofluranePct: 0 }, { sevofluranePct: 8 }, { desfluranePct: 2 }, { desfluranePct: 18 }]) {
      expect(validateAnesthesiaSettings({ ...DEF, ...s }), JSON.stringify(s)).toEqual([]);
    }
    for (const s of [{ sevofluranePct: 8.1 }, { sevofluranePct: -1 }, { sevofluranePct: NaN }, { sevofluranePct: Infinity },
      { desfluranePct: 1 }, { desfluranePct: 18.1 }]) {
      expect(validateAnesthesiaSettings({ ...DEF, ...s }).length, JSON.stringify(s)).toBeGreaterThan(0);
    }
  });

  it('検査を通さずに両方開けたまま動かそうとしても、黙って片方を選ばない', () => {
    expect(() => openVaporizer({ ...DEF, sevofluranePct: 0.2, desfluranePct: 18 })).toThrow(/インターロック/);
  });

  it('MAC の範囲外は生理入力として拒否する（信頼境界）', () => {
    const patient = createPatient('adult-normal');
    const bad = { physiology: { alveolarVentilationLpm: 5, fio2: 0.5, peepCmH2O: 5, meanAirwayPressureCmH2O: 8, autoPeepCmH2O: 0, apnea: false, anestheticMac: 99 } };
    const fake = { ...anesthesia, id: 'anesthesia', effects: () => bad };
    expect(() => prepare(patient, [attach(fake, patient, { ...DEF })])).toThrow(/MAC/);
  });
});

/** 段階 6d: CO2 吸収剤の枯渇と機器のトラブル */
describe('吸収剤の枯渇と機器のトラブル（段階 6d）', () => {
  const inject = (sim: Simulation, change: (s: AnesthesiaState) => AnesthesiaState) =>
    setDeviceState<AnesthesiaState>(sim, 'anesthesia', change);
  const exhaust = (sim: Simulation) => inject(sim, (s) => ({ ...s, circuit: exhaustAbsorber(s.circuit) }));
  const fico2 = (sim: Simulation) => inspiredCo2MmHg(anesState(sim).circuit);

  it('吸収剤が効いている間は吸気 CO2 が 0 で、再呼吸のアラームも出ない', () => {
    const sim = run(start({ freshGasFlowLpm: 1 }), 600);
    expect(fico2(sim)).toBeLessThan(0.5);
    expect(codes(sim)).not.toContain('FICO2_HIGH');
    expect(absorberRemaining(anesState(sim).circuit)).toBeGreaterThan(0.9);
  });

  it('吸収剤を使い切ると吸気 CO2 が上がり、PaCO2 と EtCO2 が上がって再呼吸のアラームが出る', () => {
    const before = run(start({ freshGasFlowLpm: 1 }), 300);
    const after = run(exhaust(before), 600);
    expect(fico2(after)).toBeGreaterThan(ANES.fico2HighMmHg.value);
    expect(codes(after)).toContain('FICO2_HIGH');
    expect(after.patient.gasExchange.paco2MmHg).toBeGreaterThan(before.patient.gasExchange.paco2MmHg + 5);
    expect(after.patient.gasExchange.etco2MmHg).toBeGreaterThan(before.patient.gasExchange.etco2MmHg + 5);
  }, 60_000);

  it('吸収剤を新品に替えると吸気 CO2 が下がり、アラームが消える', () => {
    const bad = run(exhaust(run(start({ freshGasFlowLpm: 1 }), 120)), 600);
    const fixed = run(inject(bad, (s) => ({ ...s, circuit: replaceAbsorber(s.circuit) })), 300);
    expect(fico2(fixed)).toBeLessThan(fico2(bad) / 2);
    expect(codes(fixed)).not.toContain('FICO2_HIGH');
  }, 60_000);

  it('吸収剤が枯れていても、新鮮ガス流量を上げれば再呼吸が減って吸気 CO2 が下がる', () => {
    const low = run(exhaust(start({ freshGasFlowLpm: 1 })), 600);
    const high = run(exhaust(start({ freshGasFlowLpm: 10 })), 600);
    expect(fico2(high)).toBeLessThan(fico2(low));
  }, 60_000);

  it('吸気 CO2 も PaCO2 もクリップ上限を超えない（境界値）', () => {
    // 新鮮ガスを止めた閉鎖回路で吸収剤を使い切る、いちばん厳しい条件
    const sim = run(exhaust(start({ freshGasFlowLpm: 0, freshGasO2Pct: 100 })), 3600);
    expect(fico2(sim)).toBeLessThanOrEqual(PHYSIOLOGY.paco2MaxMmHg.value);
    expect(sim.patient.gasExchange.paco2MmHg).toBeLessThanOrEqual(PHYSIOLOGY.paco2MaxMmHg.value);
  }, 60_000);

  it('酸素の供給が途絶えると新鮮ガスが空気になり、急速酸素供給も効かない', () => {
    const base = run(start({ freshGasFlowLpm: 6, freshGasO2Pct: 100 }), 300);
    const failed = run(inject(base, (s) => ({ ...s, faults: { ...s.faults, o2SupplyFailed: true } })), 300);
    expect(anesState(failed).circuit.fo2Inspired).toBeLessThan(0.3);
    expect(codes(failed)).toContain('O2_SUPPLY_LOW');
    const flushed = run(setDeviceSettings<AnesthesiaSettings>(failed, 'anesthesia', (s) => ({ ...s, o2Flush: true })), 60);
    expect(anesState(flushed).circuit.fo2Inspired).toBeLessThan(0.3);
  }, 60_000);

  it('O2 センサーが故障すると表示は固まるが、患者が吸うガスは実際どおりに薄くなる（アラームは出ない）', () => {
    const base = run(start({ freshGasFlowLpm: 6, freshGasO2Pct: 100 }), 300);
    const broken = inject(base, (s) => ({ ...s, faults: { ...s.faults, o2SensorFailed: true } }));
    const shown = anesState(broken).sensorFo2;
    const after = run(setDeviceSettings<AnesthesiaSettings>(broken, 'anesthesia', (s) => ({ ...s, freshGasO2Pct: 21 })), 300);
    expect(anesState(after).sensorFo2).toBeCloseTo(shown, 6);
    expect(anesState(after).circuit.fo2Inspired).toBeLessThan(0.3);
    // 表示が高いままなので吸入酸素濃度下限のアラームも鳴らない。これが「最後の砦」が効かない状態
    expect(codes(after)).not.toContain('FIO2_LOW');
    expect(codes(after)).not.toContain('O2_SENSOR_FAULT');
  }, 60_000);

  it('回路が外れると気道内圧下限と無呼吸のアラームが出て、つなぎ直すと消える', () => {
    const base = run(start(), 60);
    expect(codes(base)).not.toContain('PEEP_LOW');
    const open = run(inject(base, (s) => ({ ...s, vent: { ...s.vent, circuitOpen: true } })), 30);
    expect(codes(open)).toContain('PEEP_LOW');
    expect(codes(open)).toContain('APNEA');
    // 外れている間は回路から吸わないので再呼吸も起きない
    const openExhausted = run(exhaust(open), 60);
    expect(codes(openExhausted)).not.toContain('FICO2_HIGH');
    const closed = run(inject(open, (s) => ({ ...s, vent: { ...s.vent, circuitOpen: false } })), 60);
    expect(codes(closed)).not.toContain('PEEP_LOW');
  });

  it('自発呼吸モードでは PEEP/CPAP 低下を出さない（機器が押していないので当たり前に低い）', () => {
    const sim = run(start({ mode: 'SPON' }), 60);
    expect(codes(sim)).not.toContain('PEEP_LOW');
  });

  // 絶対値で判定すると、押す圧の低い正規の設定で鳴り続ける（レビュー 2026-12-24）
  it('正規の設定では PEEP/CPAP 低下を出さない（APL を絞った用手換気、小さな一回換気量で PEEP 0）', () => {
    for (const s of [{ mode: 'MAN' as const, aplCmH2O: 5 }, { mode: 'VC_CMV' as const, vtMl: 100, peepCmH2O: 0 }]) {
      expect(codes(run(start(s), 60)), JSON.stringify(s)).not.toContain('PEEP_LOW');
    }
  });

  // 絶対値で判定すると PEEP より下に落ちないので見逃す
  it('PEEP を上げていても、回路が外れれば PEEP/CPAP 低下が出る', () => {
    const sim = run(inject(run(start({ peepCmH2O: 15, pinspCmH2O: 30, mode: 'PC_CMV' }), 60), (s) => ({ ...s, vent: { ...s.vent, circuitOpen: true } })), 30);
    expect(codes(sim)).toContain('PEEP_LOW');
  });

  it('同じトラブルを同じ時刻に起こせば同じ結果になる（決定論）', () => {
    const once = () => run(exhaust(run(start({ freshGasFlowLpm: 1 }), 60)), 120).patient.gasExchange;
    expect(once()).toEqual(once());
  });

  it('吸気 CO2 の範囲外は生理入力として拒否する（信頼境界）', () => {
    const patient = createPatient('adult-normal');
    const bad = { physiology: { alveolarVentilationLpm: 5, fio2: 0.5, peepCmH2O: 5, meanAirwayPressureCmH2O: 8, autoPeepCmH2O: 0, apnea: false, inspiredCo2MmHg: 999 } };
    const fake = { ...anesthesia, id: 'anesthesia', effects: () => bad };
    expect(() => prepare(patient, [attach(fake, patient, { ...DEF })])).toThrow(/吸気 CO2/);
  });

  it('吸収剤の残りは 0〜1 に収まる', () => {
    const sim = run(exhaust(start({ freshGasFlowLpm: 1 })), 600);
    const r = absorberRemaining(anesState(sim).circuit);
    expect(r).toBeGreaterThanOrEqual(0);
    expect(r).toBeLessThanOrEqual(1);
  });
});

/** 段階 6d-2: 圧のトラブル（リーク・余剰ガス排除の閉塞・APL 弁の全閉） */
describe('圧のトラブル（段階 6d-2）', () => {
  const inject = (sim: Simulation, change: (s: AnesthesiaState) => AnesthesiaState) =>
    setDeviceState<AnesthesiaState>(sim, 'anesthesia', change);
  const fault = (sim: Simulation, f: Partial<AnesthesiaState['faults']>) => inject(sim, (s) => ({ ...s, faults: { ...s.faults, ...f } }));
  const back = (sim: Simulation) => anesState(sim).backPressureCmH2O;
  const pip = (sim: Simulation) => anesState(sim).vent.last?.PIP ?? 0;

  it('余剰ガス排除が詰まると回路に圧が溜まり、気道内圧が上がって持続的上昇のアラームが出る', () => {
    const base = run(start(), 60);
    expect(back(base)).toBe(0);
    expect(codes(base)).not.toContain('PAW_SUSTAINED');
    const blocked = run(fault(base, { exhaustBlocked: true }), 60);
    expect(back(blocked)).toBeGreaterThan(ANES.sustainedPawMarginCmH2O.value);
    expect(pip(blocked)).toBeGreaterThan(pip(base) + 10);
    expect(codes(blocked)).toContain('PAW_SUSTAINED');
  });

  it('MR-037: 回路に溜まった圧はシャント率の計算に使わない（過圧ほど酸素化が良くはならない）', () => {
    const phys = (sim: Simulation) =>
      anesthesia.effects(sim.patient, anesState(sim), sim.devices[0]?.settings as AnesthesiaSettings).physiology ?? {};
    const base = run(start({}, 'adult-anesthesia'), 60);
    const blocked = run(fault(base, { exhaustBlocked: true }), 60);
    expect(back(blocked)).toBeGreaterThan(ANES.sustainedPawMarginCmH2O.value);
    // シャントの計算に渡る PEEP は設定のまま
    expect(phys(blocked).peepCmH2O).toBe(DEF.peepCmH2O);
    expect(blocked.patient.respiratory.shuntFraction ?? -1).toBeCloseTo(base.patient.respiratory.shuntFraction ?? -2, 6);
    // 平均気道内圧（血圧を下げる側）には溜まった圧を入れたまま
    expect(phys(blocked).meanAirwayPressureCmH2O ?? 0).toBeGreaterThan((phys(base).meanAirwayPressureCmH2O ?? 0) + 10);
  });

  it('詰まりを直すと溜まった圧が抜け、アラームも消える', () => {
    const blocked = run(fault(run(start(), 60), { exhaustBlocked: true }), 60);
    const fixed = run(fault(blocked, { exhaustBlocked: false }), 30);
    expect(back(fixed)).toBeLessThan(0.5);
    expect(codes(fixed)).not.toContain('PAW_SUSTAINED');
  });

  it('用手換気で APL 弁を閉め切ると回路に圧が溜まる（開けていれば溜まらない）', () => {
    const closed = run(start({ mode: 'MAN', aplCmH2O: 70 }), 60);
    const open = run(start({ mode: 'MAN', aplCmH2O: 5 }), 60);
    expect(back(closed)).toBeGreaterThan(ANES.sustainedPawMarginCmH2O.value);
    expect(codes(closed)).toContain('PAW_SUSTAINED');
    expect(back(open)).toBe(0);
    expect(codes(open)).not.toContain('PAW_SUSTAINED');
  });

  it('自発呼吸でも APL 弁を閉め切ると圧が溜まる（吐いたガスの逃げ場が無い）', () => {
    const sim = run(start({ mode: 'SPON', aplCmH2O: 70 }), 60);
    expect(back(sim)).toBeGreaterThan(ANES.sustainedPawMarginCmH2O.value);
  });

  it('圧は圧力リリーフバルブの開放圧で頭打ちになり、開いたことをアラームで知らせる', () => {
    // 新鮮ガスを最大で流したまま出口を塞ぐ、いちばん速く上がる条件
    const sim = run(fault(start({ freshGasFlowLpm: 15 }), { exhaustBlocked: true }), 120);
    // 頭打ちは機器がこの呼吸でかける圧を含めて効く（VC-CMV では設定 PEEP）
    expect(back(sim) + DEF.peepCmH2O).toBeCloseTo(ANES.reliefPressureCmH2O.value, 6);
    expect(codes(sim)).toContain('PRESSURE_RELIEF');
  }, 60_000);

  it('リークがあると一回換気量と分時換気量が落ちる', () => {
    const base = run(start(), 60);
    const leaky = run(fault(base, { circuitLeak: true }), 60);
    const vte = (sim: Simulation) => anesState(sim).vent.last?.VTe ?? 0;
    expect(vte(leaky)).toBeLessThan(vte(base) * 0.8);
    expect(minuteStats(anesState(leaky).vent).MV).toBeLessThan(minuteStats(anesState(base).vent).MV * 0.8);
    // 送ったぶんが戻ってこない（吸気より呼気が小さい）
    const last = anesState(leaky).vent.last;
    expect(last?.VTe ?? 0).toBeLessThan(last?.VTi ?? 0);
    // 実機と同じく、リークそのものではなく換気量の低下として気づく
    expect(codes(base)).not.toContain('MV_LOW');
    expect(codes(leaky)).toContain('MV_LOW');
  });

  it('リークを直すと一回換気量が戻る', () => {
    const leaky = run(fault(run(start(), 60), { circuitLeak: true }), 60);
    const fixed = run(fault(leaky, { circuitLeak: false }), 60);
    expect(anesState(fixed).vent.last?.VTe ?? 0).toBeGreaterThan((anesState(leaky).vent.last?.VTe ?? 0) * 1.2);
  });

  it('正規の設定では圧のアラームを出さない', () => {
    for (const s of [{}, { mode: 'MAN' as const, aplCmH2O: 5 }, { mode: 'SPON' as const }, { mode: 'PC_CMV' as const, peepCmH2O: 15, pinspCmH2O: 30 }]) {
      const c = codes(run(start(s), 60));
      expect(c, JSON.stringify(s)).not.toContain('PAW_SUSTAINED');
      expect(c, JSON.stringify(s)).not.toContain('PRESSURE_RELIEF');
    }
  });

  it('回路を外している間は患者が酸素を消費しないので、回路の酸素は新鮮ガスの設定に近づく', () => {
    const base = run(start({ freshGasFlowLpm: 1, freshGasO2Pct: 50 }), 600);
    expect(anesState(base).circuit.fo2).toBeLessThan(0.45);
    const open = run(inject(base, (s) => ({ ...s, vent: { ...s.vent, circuitOpen: true } })), 600);
    expect(anesState(open).circuit.fo2).toBeGreaterThan(anesState(base).circuit.fo2 + 0.05);
    expect(anesState(open).circuit.fo2).toBeLessThanOrEqual(0.5);
  }, 60_000);

  // 大気に開いている回路は圧を保持できない（工学・医学レビュー 2026-12-25）
  it('回路が外れている間は、出口が塞がっていても圧が溜まらない', () => {
    const open = inject(run(start(), 60), (s) => ({ ...s, vent: { ...s.vent, circuitOpen: true } }));
    const sim = run(fault(open, { exhaustBlocked: true }), 120);
    expect(back(sim)).toBe(0);
    expect(codes(sim)).not.toContain('PAW_SUSTAINED');
    expect(codes(sim)).toContain('PEEP_LOW');
  });

  // 漏れている回路は塞いでも圧が上がりきらない（釣り合ったところで止まる）
  it('リークがあると、出口が塞がってもリリーフ圧まで上がらずに釣り合う', () => {
    const both = run(fault(run(start(), 30), { exhaustBlocked: true, circuitLeak: true }), 300);
    expect(back(both)).toBeGreaterThan(0);
    expect(back(both)).toBeLessThan(ANES.reliefPressureCmH2O.value / 2);
    expect(codes(both)).not.toContain('PRESSURE_RELIEF');
  }, 60_000);

  // 気道内圧上限 Pmax は吸気を打ち切るだけで、溜まった圧そのものは止められない
  it('溜まった圧が気道内圧上限を超えると、上限のアラームも出て換気量が落ちる', () => {
    const sim = run(fault(start(), { exhaustBlocked: true }), 120);
    expect(back(sim)).toBeGreaterThan(DEF.pmaxCmH2O);
    expect(codes(sim)).toContain('PAW_HIGH');
    expect(minuteStats(anesState(sim).vent).MV).toBeLessThan(1);
  }, 60_000);

  it('新鮮ガスが酸素消費量に足りなければ、塞がっていても圧は上がらない', () => {
    const sim = run(fault(start({ freshGasFlowLpm: 0 }), { exhaustBlocked: true }), 120);
    expect(back(sim)).toBe(0);
  }, 60_000);

  it('新鮮ガスが酸素消費量に足りないと外気が入り、外気導入のアラームが出る', () => {
    const low = run(start({ freshGasFlowLpm: 0, freshGasO2Pct: 100 }), 120);
    expect(anesState(low).circuit.entrainedLpm).toBeGreaterThan(0);
    expect(codes(low)).toContain('ROOM_AIR_ENTRAINMENT');
    // 室内気に引かれて回路の酸素濃度が純酸素より下がる
    expect(anesState(low).circuit.fo2).toBeLessThan(0.95);
    expect(codes(run(start({ freshGasFlowLpm: 2 }), 120))).not.toContain('ROOM_AIR_ENTRAINMENT');
  }, 60_000);

  it('同じトラブルを同じ時刻に起こせば同じ結果になる（決定論）', () => {
    const once = () => {
      const sim = run(fault(run(start(), 30), { exhaustBlocked: true, circuitLeak: true }), 60);
      return { back: back(sim), pip: pip(sim), gas: sim.patient.gasExchange };
    };
    expect(once()).toEqual(once());
  });
});

describe('名前でのトラブル注入（段階 6d-3）', () => {
  it('manifest の faults とエンジンのトラブル名が一致する', () => {
    expect(Object.keys(ANESTHESIA_FAULTS).sort()).toEqual([...anesManifest.faults].sort());
  });

  it('どの名前でも起こして直せる。知らない名前とつながっていない機器は例外', () => {
    for (const name of Object.keys(ANESTHESIA_FAULTS)) {
      const sim = start();
      const f = ANESTHESIA_FAULTS[name];
      expect(f?.is(anesState(sim)), name).toBe(false);
      const on = setDeviceFault(sim, 'anesthesia', name, true);
      expect(f?.is(anesState(on)), name).toBe(true);
      expect(f?.is(anesState(setDeviceFault(on, 'anesthesia', name, false))), name).toBe(false);
    }
    expect(() => setDeviceFault(start(), 'anesthesia', 'noSuchFault', true)).toThrow('無いトラブル');
    expect(() => setDeviceFault(start(), 'ventilator', 'leak', true)).toThrow('接続されていない');
  });
});

describe('始業点検（段階 6e）', () => {
  const checkout = (sim: Simulation, set: Partial<AnesthesiaSettings> = {}) => runCheckout(anesState(sim), { ...DEF, ...set });
  const item = (sim: Simulation, id: string, set: Partial<AnesthesiaSettings> = {}) => checkout(sim, set).items.find((i) => i.id === id);

  it('正常な麻酔器は全項目に合格し、圧低下は 0 になる', () => {
    const r = checkout(start());
    expect(r.passed).toBe(true);
    expect(r.dropCmH2O).toBe(0);
    expect(r.leakLpm).toBe(0);
    expect(r.complianceMlPerCmH2O).toBe(ANES.circuitComplianceMlPerCmH2O.value);
  });

  it('リークがあると保持時間内の圧低下が許容値を超え、リーク量が出る', () => {
    const sim = setDeviceFault(start(), 'anesthesia', 'leak', true);
    const r = checkout(sim);
    expect(r.dropCmH2O).toBeGreaterThan(ANES.checkoutMaxDropCmH2O.value);
    // 導管 0.015 L/s/cmH2O × テスト圧 30 cmH2O × 60 s/min
    expect(r.leakLpm).toBeCloseTo(ANES.leakConductanceLpsPerCmH2O.value * ANES.checkoutPressureCmH2O.value * 60, 6);
    expect(item(sim, 'leak')?.ok).toBe(false);
    expect(r.passed).toBe(false);
  });

  it('圧低下は許容値の境界で分かれる（リークの導管を変えて見る）', () => {
    // 圧低下が許容値ちょうどになる導管を解析的に求め、その前後で判定が変わることを見る
    const { checkoutPressureCmH2O: P, checkoutMaxDropCmH2O: D, checkoutHoldS: T, circuitComplianceMlPerCmH2O: C } = ANES;
    const edge = (-Math.log(1 - D.value / P.value) * (C.value / 1000)) / T.value;
    expect(leakDropCmH2O(edge)).toBeCloseTo(D.value, 6);
    expect(leakDropCmH2O(edge * 0.9)).toBeLessThan(D.value);
    expect(leakDropCmH2O(edge * 1.1)).toBeGreaterThan(D.value);
    expect(leakDropCmH2O(0)).toBe(0);
  });

  it('回路が外れていれば圧をかけられず、リークも圧低下も測れない', () => {
    const sim = setDeviceFault(setDeviceFault(start(), 'anesthesia', 'disconnect', true), 'anesthesia', 'leak', true);
    const r = checkout(sim);
    expect(item(sim, 'assembly')?.ok).toBe(false);
    expect(item(sim, 'leak')?.ok).toBe(false);
    expect(r.leakLpm).toBeNull();
    expect(r.dropCmH2O).toBeNull();
  });

  it('用手換気で APL 弁を閉め切ったままだと、余剰ガス排除の項目で不合格になる', () => {
    const closed = { mode: 'MAN' as const, aplCmH2O: ANES_RANGES.aplCmH2O[1] };
    expect(item(start(), 'exhaust', closed)?.ok).toBe(false);
    expect(item(start(), 'exhaust', { ...closed, aplCmH2O: 30 })?.ok).toBe(true);
    // 器械換気では APL 弁を通らないので、上端のままでも塞がらない
    expect(item(start(), 'exhaust', { mode: 'VC_CMV', aplCmH2O: ANES_RANGES.aplCmH2O[1] })?.ok).toBe(true);
  });

  it('CO2 吸収剤は破過の割合を境に判定が変わる', () => {
    const atRemaining = (fraction: number) => runCheckout({
      vent: { circuitOpen: false }, faults: NO_FAULTS, cylinderPressureMPa: ANES.cylinderFullMPa.value,
      circuit: { ...initCircuit(0.5), absorberUsedL: ANES.absorberCapacityL.value * (1 - fraction) },
    }, DEF).items.find((i) => i.id === 'absorber');
    const edge = ANES.absorberBreakthroughFraction.value;
    expect(atRemaining(edge)?.ok).toBe(false);
    expect(atRemaining(edge + 0.01)?.ok).toBe(true);
  });

  it('注入できるトラブルはどれか 1 項目で不合格になる（アラームを出さない O2 センサーの故障も見つかる）', () => {
    const byFault: Record<string, string> = {
      disconnect: 'assembly', leak: 'leak', exhaust: 'exhaust', o2supply: 'o2supply', o2sensor: 'o2meter', absorber: 'absorber', cylinder: 'cylinder',
    };
    // トラブルが増えたら点検の対応も足す（増やしただけで気づかないことを防ぐ）
    expect(Object.keys(byFault).sort()).toEqual(Object.keys(ANESTHESIA_FAULTS).sort());
    for (const [name, id] of Object.entries(byFault)) {
      const sim = setDeviceFault(start(), 'anesthesia', name, true);
      expect(checkout(sim).passed, name).toBe(false);
      expect(item(sim, id)?.ok, name).toBe(false);
      // 1 つのトラブルで落ちるのはその項目だけ（回路外れはリークも測れなくなる）
      expect(checkout(sim).items.filter((i) => !i.ok).map((i) => i.id), name).toEqual(name === 'disconnect' ? ['assembly', 'leak'] : [id]);
    }
  });

  it('点検しても機器の状態は変わらない（較正も吸収剤の交換もしない）', () => {
    const sim = setDeviceFault(start(), 'anesthesia', 'o2sensor', true);
    const before = anesState(sim);
    runCheckout(before, DEF);
    expect(anesState(sim)).toEqual(before);
    expect(anesState(sim).faults.o2SensorFailed).toBe(true);
  });

  it('12 項目の番号は 1〜12 で重複が無く、自動判定の項目はそのどれかを指す', () => {
    expect(CHECKOUT_MANUAL.map((m) => m.no)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const auto = new Set(CHECKOUT_MANUAL.filter((m) => m.by === 'auto').map((m) => m.no));
    const items = runCheckout(anesState(start()), DEF).items;
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    for (const i of items) expect(auto.has(i.no), `${i.id} → 項目 ${i.no}`).toBe(true);
  });
});

describe('酸素ボンベと O2 流量計（段階 6e-2）', () => {
  const noPipeline = (sim: Simulation) => setDeviceFault(sim, 'anesthesia', 'o2supply', true);
  const pressure = (sim: Simulation) => anesState(sim).cylinderPressureMPa;

  it('配管が途絶えても、バルブを開けたボンベがあれば新鮮ガスの酸素濃度が保たれる', () => {
    const closed = run(noPipeline(start({ freshGasO2Pct: 100 })), 120);
    const open = run(noPipeline(start({ freshGasO2Pct: 100, cylinderOpen: true })), 120);
    expect(anesState(closed).circuit.fo2).toBeLessThan(0.5); // 空気に切り替わっている
    expect(anesState(open).circuit.fo2).toBeGreaterThan(0.9);
    // 配管が途絶えていること自体のアラームは、ボンベを開けても鳴り続ける（原因は直っていない）
    expect(codes(open)).toContain('O2_SUPPLY_LOW');
  }, 60_000);

  it('ボンベから引いた間だけ、酸素として出た量のぶん残圧が減る', () => {
    const full = ANES.cylinderFullMPa.value;
    const dropFor = (litres: number) => full - (litres / ANES.cylinderCapacityL.value) * full;
    expect(pressure(run(start({ cylinderOpen: true }), 60))).toBe(full); // 配管が生きていれば減らない
    expect(pressure(run(noPipeline(start()), 60))).toBe(full); // バルブが閉じていれば減らない
    // 新鮮ガス 10 L/min の 50% が酸素。1 分で 5 L
    const mixer = run(noPipeline(start({ cylinderOpen: true, freshGasFlowLpm: 10, freshGasO2Pct: 50 })), 60);
    expect(pressure(mixer)).toBeCloseTo(dropFor(5), 3);
    // O2 吸入（Aux. O2）は回路に入らないが、ボンベからは出ていく。新鮮ガス 2 L/min の 50% ＋ 流量計 4 L/min ＝ 5 L
    const aux = run(noPipeline(start({ cylinderOpen: true, o2Switch: 'aux', o2FlowLpm: 4 })), 60);
    expect(pressure(aux)).toBeCloseTo(dropFor(5), 3);
    // 緊急時 O2 供給（Add. O2）も同じ流量計から出る。二重に引かない
    const add = run(noPipeline(start({ cylinderOpen: true, o2Switch: 'add', o2FlowLpm: 4 })), 60);
    expect(pressure(add)).toBeCloseTo(dropFor(5), 3);
  }, 60_000);

  it('空のボンベは教員が交換でき、交換すると満充填に戻ってアラームが消える', () => {
    const emptied = run(setDeviceFault(start(), 'anesthesia', 'cylinder', true), 1);
    expect(codes(emptied)).toContain('O2_CYLINDER_EMPTY');
    const replaced = run(setDeviceFault(emptied, 'anesthesia', 'cylinder', false), 1);
    expect(pressure(replaced)).toBe(ANES.cylinderFullMPa.value);
    expect(codes(replaced)).not.toContain('O2_CYLINDER_EMPTY');
  }, 60_000);

  it('ボンベと Add. O2 で出るアラームも manifest に書いてある', () => {
    const sim = run(setDeviceFault(start({ o2Switch: 'add', o2FlowLpm: 2 }), 'anesthesia', 'cylinder', true), 1);
    const declared = anesManifest.alarms.map((a) => a.code);
    for (const c of codes(sim)) expect(declared, c).toContain(c);
    expect(codes(sim)).toEqual(expect.arrayContaining(['O2_CYLINDER_EMPTY', 'ADD_O2_ACTIVE']));
  }, 60_000);

  it('残圧が交換の目安を切ると「残量わずか」、空になると「残量なし」が出て空気に戻る', () => {
    const atMPa = (mpa: number) => setDeviceState<AnesthesiaState>(start({ cylinderOpen: true, freshGasO2Pct: 100 }), 'anesthesia', (s) => ({ ...s, cylinderPressureMPa: mpa }));
    expect(codes(run(atMPa(ANES.cylinderLowMPa.value - 1), 1))).toContain('O2_CYLINDER_LOW');
    expect(codes(run(atMPa(ANES.cylinderLowMPa.value + 1), 1))).not.toContain('O2_CYLINDER_LOW');
    const empty = run(noPipeline(atMPa(0)), 120);
    expect(codes(empty)).toContain('O2_CYLINDER_EMPTY');
    expect(anesState(empty).circuit.fo2).toBeLessThan(0.5);
  }, 60_000);

  it('緊急時 O2 供給は回路に純酸素を入れて麻酔薬を薄め、O2 吸入は回路に効かない', () => {
    const base = { freshGasFlowLpm: 1, freshGasO2Pct: 30, sevofluranePct: 2, o2FlowLpm: 6 };
    const aux = run(start({ ...base, o2Switch: 'aux' }), 180);
    const add = run(start({ ...base, o2Switch: 'add' }), 180);
    expect(anesState(add).circuit.fo2).toBeGreaterThan(anesState(aux).circuit.fo2 + 0.2);
    expect(anesState(add).agent.inspiredPct).toBeLessThan(anesState(aux).agent.inspiredPct);
    expect(codes(add)).toContain('ADD_O2_ACTIVE');
    expect(codes(aux)).not.toContain('ADD_O2_ACTIVE');
  }, 60_000);

  it('始業点検はボンベの残圧を見る', () => {
    const low = setDeviceState<AnesthesiaState>(start(), 'anesthesia', (s) => ({ ...s, cylinderPressureMPa: ANES.cylinderLowMPa.value - 0.1 }));
    const r = runCheckout(anesState(low), DEF);
    expect(r.items.find((i) => i.id === 'cylinder')?.ok).toBe(false);
    expect(r.passed).toBe(false);
    expect(runCheckout(anesState(start()), DEF).passed).toBe(true);
  });

  it('O2 スイッチの知らない位置と範囲外の流量は入口で拒否する', () => {
    expect(validateAnesthesiaSettings({ ...DEF, o2Switch: 'both' as unknown as 'aux' })).toContainEqual(expect.stringContaining('o2Switch'));
    expect(validateAnesthesiaSettings({ ...DEF, o2FlowLpm: 99 })).toContainEqual(expect.stringContaining('o2FlowLpm'));
  });
});

describe('アラームの発生遅延と格上げ（段階 6f）', () => {
  const priority = (sim: Simulation, code: string) => (sim.devices[0]?.alarms ?? []).find((a) => a.code === code)?.priority;

  it('無呼吸は高優先度のまま（実機の格上げ表はカプノメータの無呼吸の行で、これには当たらない）', () => {
    const apnea = (seconds: number) => run(start({ mode: 'SPON', apneaS: 5 }), seconds);
    expect(priority(apnea(30), 'APNEA')).toBe('high');
    expect(priority(apnea(70), 'APNEA')).toBe('high');
    expect(anesthesia.alarmPolicy?.APNEA).toBeUndefined();
  }, 60_000);

  it('吸気 CO2 上昇は条件が 15 秒続いてから出る', () => {
    // 吸収剤を枯らし、吸気 CO2 が閾値を超えた時刻とアラームが出た時刻の差を測る
    let sim = setDeviceState<AnesthesiaState>(start({ freshGasFlowLpm: 0.5 }), 'anesthesia', (st) => ({ ...st, circuit: exhaustAbsorber(st.circuit) }));
    let crossedMs: number | null = null, raisedMs: number | null = null;
    for (let i = 0; i < 120 * 200 && raisedMs === null; i++) {
      sim = tick(sim).sim;
      if (crossedMs === null && inspiredCo2MmHg(anesState(sim).circuit) > ANES.fico2HighMmHg.value) crossedMs = sim.tMs;
      if (codes(sim).includes('FICO2_HIGH')) raisedMs = sim.tMs;
    }
    expect(crossedMs).not.toBeNull();
    expect((raisedMs ?? 0) - (crossedMs ?? 0)).toBeCloseTo(ANES.gasAlarmDelayS.value * 1000, -2);
  }, 60_000);

  it('分時換気量下限はモード変更から 45 秒は出さない（実機の 45 秒抑止）', () => {
    const low = start({ vtMl: 200, rrPerMin: 6, mvLoLpm: 3 });
    // 数え始めは機器が動き出した時刻（準備の 12 秒を含む）で、実機の「患者の使用開始後」に当たる
    expect(ANES.mvLowWarmupS.value).toBe(45);
    expect(codes(run(low, 20))).not.toContain('MV_LOW');
    expect(codes(run(low, 45))).toContain('MV_LOW');
  }, 60_000);

  it('PEEP/CPAP 低下は 45 秒を待たずに出る（回路外れに気づくのが遅れないように）', () => {
    const open = run(setDeviceFault(start(), 'anesthesia', 'disconnect', true), 30);
    expect(codes(open)).toContain('PEEP_LOW');
  }, 60_000);


});
