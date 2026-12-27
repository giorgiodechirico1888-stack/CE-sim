import { afterEach, describe, expect, it } from 'vitest';
import { createPatient, PATIENT_PRESETS } from '../../src/core/patient/presets';
import { apneaPao2FallMmHgPerS, saturation, settlePhysiology, shuntFraction, stepPhysiology, type PhysiologyInputs } from '../../src/core/patient/physiology';
import { PHYSIOLOGY } from '../../src/core/patient/params';
import { checkPatientState } from '../../src/core/registry/validate';
import type { PatientState } from '../../src/core/patient/types';
// @ts-expect-error 参照実装は型なしの JS（原文保存のため）
import { makeVentSimGas } from '../golden/ventSimGasReference.js';

const TYPE_TO_PRESET = { normal: 'adult-normal', ards: 'adult-ards-moderate' } as const;

interface Case { type: keyof typeof TYPE_TO_PRESET; PEEP: number; FiO2: number; VA: number; Pmean: number; autoPEEP: number }

/** 参照実装と CE-sim を同じ入力で dtS 刻みに n 回進め、各時点の値を比較する */
function compare(c: Case, segments: { n: number; dtS: number; apnea?: boolean; PEEP?: number }[]) {
  const ref = makeVentSimGas(c);
  let p = createPatient(TYPE_TO_PRESET[c.type]);
  // 初期値を vent-sim の gas に揃える（プリセットと同じはずだが、念のため明示）
  expect([p.gasExchange.paco2MmHg, p.gasExchange.pao2MmHg, p.circulation.hrBpm, p.circulation.mapMmHg]).toEqual([40, 95, 78, 93]);
  let peep = c.PEEP;
  for (const seg of segments) {
    if (seg.PEEP !== undefined) { peep = seg.PEEP; ref.S.PEEP = seg.PEEP; }
    ref.io.apnea = !!seg.apnea;
    const inp: PhysiologyInputs = {
      alveolarVentilationLpm: c.VA, fio2: c.FiO2 / 100, peepCmH2O: peep,
      meanAirwayPressureCmH2O: c.Pmean, autoPeepCmH2O: c.autoPEEP, apnea: !!seg.apnea,
    };
    for (let i = 0; i < seg.n; i++) {
      ref.step(seg.dtS);
      p = stepPhysiology(p, inp, seg.dtS);
      const g = ref.gas;
      expect(p.gasExchange.paco2MmHg).toBeCloseTo(g.PaCO2, 9);
      expect(p.gasExchange.pao2MmHg).toBeCloseTo(g.PaO2, 9);
      expect(p.gasExchange.spo2Pct).toBeCloseTo(g.SpO2, 9);
      expect(p.gasExchange.ph).toBeCloseTo(g.pH, 9);
      expect(p.circulation.mapMmHg).toBeCloseTo(g.MAP, 9);
      expect(p.circulation.hrBpm).toBeCloseTo(g.HR, 9);
    }
  }
  return p;
}

describe('vent-sim 参照実装との一致（golden）', () => {
  // 無呼吸時の PaCO2 上昇速度は教員判断で vent-sim の 0.1 から変えた（MR-004）。
  // 無呼吸を含むケースは係数を移植元の値に戻し、式が今も参照と一致することを確認する
  const rise = PHYSIOLOGY.apneaPaco2RiseMmHgPerS, adopted = rise.value;
  const useVentSimRise = () => { rise.value = 0.1; };
  afterEach(() => { rise.value = adopted; });

  const cases: Case[] = [
    { type: 'normal', PEEP: 5, FiO2: 50, VA: 5, Pmean: 8, autoPEEP: 0 },
    { type: 'normal', PEEP: 0, FiO2: 21, VA: 2, Pmean: 4, autoPEEP: 0 },
    { type: 'ards', PEEP: 5, FiO2: 50, VA: 4.5, Pmean: 14, autoPEEP: 2 },
    { type: 'ards', PEEP: 3, FiO2: 100, VA: 0.1, Pmean: 25, autoPEEP: 8 },
  ];
  for (const c of cases) {
    it(`${c.type} PEEP${c.PEEP} FiO2 ${c.FiO2} VA${c.VA}: 10 分間 0.1 秒刻み`, () => {
      compare(c, [{ n: 6000, dtS: 0.1 }]);
    });
  }

  it('ARDS: PEEP 5→12 に上げると SpO2 が上がり、参照と一致する', () => {
    const c: Case = { type: 'ards', PEEP: 5, FiO2: 50, VA: 4.5, Pmean: 14, autoPEEP: 0 };
    const before = compare(c, [{ n: 1800, dtS: 0.1 }]);
    const after = compare(c, [{ n: 1800, dtS: 0.1 }, { n: 1800, dtS: 0.1, PEEP: 12 }]);
    expect(after.gasExchange.spo2Pct).toBeGreaterThan(before.gasExchange.spo2Pct);
  });

  it('MR-004: 無呼吸 6 分で PaCO2 が 18 mmHg（3 mmHg/min）上がる', () => {
    let p = createPatient('adult-normal');
    const before = p.gasExchange.paco2MmHg;
    for (let i = 0; i < 360; i++) {
      p = stepPhysiology(p, { alveolarVentilationLpm: 5, fio2: 1, peepCmH2O: 5, meanAirwayPressureCmH2O: 8, autoPeepCmH2O: 0, apnea: true }, 1);
    }
    expect(p.gasExchange.paco2MmHg - before).toBeCloseTo(18, 6);
  });

  it('無呼吸の開始: 移植元の係数（0.1 mmHg/s）なら参照と一致する', () => {
    useVentSimRise();
    const c: Case = { type: 'normal', PEEP: 5, FiO2: 50, VA: 5, Pmean: 8, autoPEEP: 0 };
    compare(c, [{ n: 600, dtS: 0.1 }, { n: 600, dtS: 0.1, apnea: true }]);
  });
  it('開始時の定常化（settleGas）が参照と一致し、ARDS は開始時点で低酸素', () => {
    for (const c of [
      { type: 'normal', PEEP: 5, FiO2: 50, VA: 5, Pmean: 8, autoPEEP: 0 },
      { type: 'ards', PEEP: 5, FiO2: 50, VA: 4.5, Pmean: 14, autoPEEP: 0 },
    ] as Case[]) {
      const ref = makeVentSimGas(c);
      ref.settleGas();
      const p = settlePhysiology(createPatient(TYPE_TO_PRESET[c.type]), {
        alveolarVentilationLpm: c.VA, fio2: c.FiO2 / 100, peepCmH2O: c.PEEP,
        meanAirwayPressureCmH2O: c.Pmean, autoPeepCmH2O: c.autoPEEP, apnea: false,
      });
      expect(p.gasExchange.paco2MmHg).toBeCloseTo(ref.gas.PaCO2, 9);
      expect(p.gasExchange.pao2MmHg).toBeCloseTo(ref.gas.PaO2, 9);
      expect(p.gasExchange.spo2Pct).toBeCloseTo(ref.gas.SpO2, 9);
      expect(p.gasExchange.ph).toBeCloseTo(ref.gas.pH, 9);
      expect(p.circulation.mapMmHg).toBeCloseTo(ref.gas.MAP, 9);
      expect(p.circulation.hrBpm).toBeCloseTo(ref.gas.HR, 9);
      if (c.type === 'ards') expect(p.gasExchange.spo2Pct).toBeLessThan(92);
    }
  });

  it('換気再開後の PaCO2 上昇抑制（holdPaco2Rise）は参照の offEnd 判定と一致', () => {
    useVentSimRise();
    const c: Case = { type: 'normal', PEEP: 5, FiO2: 50, VA: 1, Pmean: 8, autoPEEP: 0 };
    const ref = makeVentSimGas(c);
    let p = createPatient('adult-normal');
    const inp = (apnea: boolean, hold: boolean): PhysiologyInputs => ({
      alveolarVentilationLpm: c.VA, fio2: 0.5, peepCmH2O: 5, meanAirwayPressureCmH2O: 8, autoPeepCmH2O: 0, apnea, holdPaco2Rise: hold,
    });
    let offEnd = -1e9;
    for (let i = 0; i < 1200; i++) {
      const apnea = i < 300;
      ref.io.apnea = apnea;
      const t = i * 0.1;
      if (apnea) offEnd = t;
      p = stepPhysiology(p, inp(apnea, !apnea && t - offEnd < 30), 0.1);
      ref.step(0.1);
      expect(p.gasExchange.paco2MmHg).toBeCloseTo(ref.gas.PaCO2, 9);
    }
  });
});

describe('境界値・決定論', () => {
  const base: PhysiologyInputs = { alveolarVentilationLpm: 5, fio2: 0.5, peepCmH2O: 5, meanAirwayPressureCmH2O: 8, autoPeepCmH2O: 0, apnea: false };
  const extremes: Partial<PhysiologyInputs>[] = [
    { alveolarVentilationLpm: 0 }, { alveolarVentilationLpm: 1e6 }, { fio2: 0.21 }, { fio2: 1 },
    { peepCmH2O: 0 }, { peepCmH2O: 40 }, { meanAirwayPressureCmH2O: 60 }, { autoPeepCmH2O: 30 }, { apnea: true },
  ];
  const finiteDeep = (p: PatientState) =>
    [p.gasExchange.paco2MmHg, p.gasExchange.pao2MmHg, p.gasExchange.spo2Pct, p.gasExchange.ph ?? NaN, p.circulation.mapMmHg, p.circulation.hrBpm]
      .every(Number.isFinite);

  for (const preset of Object.keys(PATIENT_PRESETS)) {
    it(`${preset}: プリセットがスキーマに適合する`, () => {
      expect(checkPatientState(createPatient(preset)), JSON.stringify(checkPatientState.errors)).toBe(true);
    });
    for (const x of extremes) {
      it(`${preset} ${JSON.stringify(x)}: 30 分進めても有限・範囲内・スキーマ適合`, () => {
        let p = createPatient(preset);
        for (let i = 0; i < 1800; i++) p = stepPhysiology(p, { ...base, ...x }, 1);
        expect(finiteDeep(p)).toBe(true);
        expect(p.gasExchange.paco2MmHg).toBeGreaterThanOrEqual(PHYSIOLOGY.paco2MinMmHg.value - 1e-9);
        expect(p.gasExchange.paco2MmHg).toBeLessThanOrEqual(PHYSIOLOGY.paco2MaxMmHg.value);
        expect(p.gasExchange.spo2Pct).toBeGreaterThanOrEqual(0);
        expect(p.gasExchange.spo2Pct).toBeLessThanOrEqual(100);
        expect(p.respiratory.shuntFraction).toBeGreaterThanOrEqual(PHYSIOLOGY.shuntClipMinFraction.value);
        expect(p.respiratory.shuntFraction).toBeLessThanOrEqual(PHYSIOLOGY.shuntClipMaxFraction.value);
        expect(checkPatientState(p), JSON.stringify(checkPatientState.errors)).toBe(true);
      });
    }
  }

  // B-08（vent-sim から継承）: MAP に下限がなく MAP/DBP が負になった → MR-001 で下限 40 mmHg を追加（教員判断）
  it('MR-001: 平均気道内圧 60 cmH2O・auto-PEEP 30 cmH2O で 30 分後も MAP は下限 40 mmHg、DBP は正', () => {
    let p = createPatient('adult-normal');
    for (let i = 0; i < 1800; i++) p = stepPhysiology(p, { ...base, meanAirwayPressureCmH2O: 60, autoPeepCmH2O: 30 }, 1);
    expect(p.circulation.mapMmHg).toBeCloseTo(PHYSIOLOGY.mapFloorMmHg.value, 6);
    expect(p.circulation.dbpMmHg).toBeGreaterThan(0);
  });

  it('同じ入力列なら同じ状態（決定論）', () => {
    const run = () => {
      let p = createPatient('adult-ards-moderate');
      for (let i = 0; i < 2000; i++) p = stepPhysiology(p, { ...base, peepCmH2O: i < 1000 ? 5 : 10 }, 0.005);
      return p;
    };
    expect(run()).toEqual(run());
  });

  it('入力の患者状態を変更しない', () => {
    const p = createPatient('adult-normal');
    const snapshot = structuredClone(p);
    stepPhysiology(p, base, 1);
    expect(p).toEqual(snapshot);
  });

  it('飽和度: PO2 0 以下でも有限、100 mmHg で約 97.5%', () => {
    expect(saturation(-5)).toBeGreaterThanOrEqual(0);
    expect(saturation(100) * 100).toBeCloseTo(97.7, 0);
  });

  it('シャント: PEEP を上げるほど単調に減少', () => {
    const r = createPatient('adult-ards-moderate').respiratory;
    const s = [0, 3, 5, 8, 12, 20].map((peep) => shuntFraction(r, peep));
    for (const [i, v] of s.entries()) if (i > 0) expect(v).toBeLessThan(s[i - 1] ?? -Infinity);
  });
});

describe('麻酔患者プリセット（段階 6g、MR-026）', () => {
  const anes = () => createPatient('adult-anesthesia');
  /** 無呼吸の前に FiO2 で定常化してから、無呼吸を seconds 秒続ける */
  const apneaFrom = (p: PatientState, fio2: number, seconds: number) => {
    const inp: PhysiologyInputs = { alveolarVentilationLpm: 5, fio2, peepCmH2O: 5, meanAirwayPressureCmH2O: 8, autoPeepCmH2O: 0, apnea: false };
    let s = settlePhysiology(p, inp);
    for (let i = 0; i < seconds; i++) s = stepPhysiology(s, { ...inp, apnea: true, apneaDurationS: i + 1 }, 1);
    return s;
  };

  it('FRC が 15% 下がり、肺内シャントが増えている', () => {
    const p = anes();
    expect(p.respiratory.frcMl).toBeCloseTo(PHYSIOLOGY.apneaFrcMl.value * 0.85, 6);
    expect(p.respiratory.shuntBaseFraction).toBe(0.05);
    expect(p.respiratory.shuntRecruitable).toBe(false); // ARDS のような急な虚脱としては扱わない
    expect(createPatient('adult-normal').respiratory.frcMl).toBeUndefined(); // ほかのプリセットは既定値のまま
    expect(checkPatientState(p)).toBe(true); // 版を上げたスキーマ（0.3.0）に通る
  });

  it('FRC が小さいぶん、無呼吸で酸素が早く下がる', () => {
    expect(apneaPao2FallMmHgPerS(anes().respiratory.frcMl)).toBeCloseTo(apneaPao2FallMmHgPerS() / 0.85, 6);
    const seconds = 120;
    const normal = createPatient('adult-normal');
    // FRC だけを下げた患者（シャントの差を混ぜずに、FRC の配線が効いていることを見る）
    const frcOnly = createPatient('adult-normal');
    frcOnly.respiratory = { ...frcOnly.respiratory, frcMl: PHYSIOLOGY.apneaFrcMl.value * (1 - PHYSIOLOGY.anesthesiaFrcReductionFraction.value) };
    expect(apneaFrom(frcOnly, 0.21, seconds).gasExchange.spo2Pct)
      .toBeLessThan(apneaFrom(normal, 0.21, seconds).gasExchange.spo2Pct);
    expect(apneaFrom(anes(), 0.21, seconds).gasExchange.spo2Pct)
      .toBeLessThan(apneaFrom(normal, 0.21, seconds).gasExchange.spo2Pct);
  });

  it('前酸素化すると、同じ無呼吸でも酸素飽和度が保たれる', () => {
    const air = apneaFrom(anes(), 0.21, 120), preOxygenated = apneaFrom(anes(), 1, 120);
    expect(air.gasExchange.spo2Pct).toBeLessThan(90);
    expect(preOxygenated.gasExchange.spo2Pct).toBeGreaterThan(95);
  });

  it('PEEP を上げると無気肺が戻ってシャントが下がる', () => {
    const r = anes().respiratory;
    expect(shuntFraction(r, 10)).toBeLessThan(shuntFraction(r, 5));
    expect(shuntFraction(r, 20)).toBeLessThan(0.03); // 下限 2.5% に近づく
    // PEEP 0 でも ARDS のようには跳ね上がらない（出典は仰臥位で約 5%）
    expect(shuntFraction(r, 0)).toBeLessThan(0.1);
    expect(shuntFraction(r, 0)).toBeGreaterThan(shuntFraction(createPatient('adult-normal').respiratory, 0));
  });

  it('同じ換気条件では、正常肺より酸素化が悪い', () => {
    const inp: PhysiologyInputs = { alveolarVentilationLpm: 5, fio2: 0.5, peepCmH2O: 5, meanAirwayPressureCmH2O: 8, autoPeepCmH2O: 0, apnea: false };
    expect(settlePhysiology(anes(), inp).gasExchange.pao2MmHg)
      .toBeLessThan(settlePhysiology(createPatient('adult-normal'), inp).gasExchange.pao2MmHg);
  });
});
