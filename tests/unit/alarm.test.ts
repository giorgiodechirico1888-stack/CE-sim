import { describe, expect, it } from 'vitest';
import { stepAlarms, type AlarmPolicy, type AlarmTrack } from '../../src/core/alarm';
import type { Alarm, DeviceModule } from '../../src/core/device';
import { createPatient } from '../../src/core/patient/presets';
import { attach, prepare, tick } from '../../src/core/simulation';
import anesthesia from '../../src/devices/anesthesia/engine';
import anesManifest from '../../src/devices/anesthesia/manifest.json';
import monitor from '../../src/devices/monitor/engine';
import monManifest from '../../src/devices/monitor/manifest.json';
import ventilator, { DEFAULT_SETTINGS as DEFAULT_VENT_SETTINGS } from '../../src/devices/ventilator/engine';
import ventManifest from '../../src/devices/ventilator/manifest.json';

const A: Alarm = { code: 'A', priority: 'medium', label: 'ア' };
const B: Alarm = { code: 'B', priority: 'low', label: 'イ' };
const DT = 0.5;

/** raw を seconds 秒ぶん流し、各 tick の結果を返す */
function hold(policies: Record<string, AlarmPolicy>, raw: Alarm[], seconds: number, track: AlarmTrack = {}) {
  const out: Alarm[][] = [];
  for (let t = 0; t < seconds; t += DT) {
    const r = stepAlarms(track, raw, policies, DT);
    track = r.track;
    out.push(r.alarms);
  }
  return { out, track, last: out[out.length - 1] ?? [] };
}

describe('アラームの発生遅延と格上げ（段階 6f）', () => {
  it('方針の無いコードはそのまま通す', () => {
    expect(stepAlarms({}, [A, B], undefined, DT).alarms).toEqual([A, B]);
    expect(stepAlarms({}, [A, B], { C: { delayS: 10 } }, DT).alarms).toEqual([A, B]);
  });

  it('遅延のあいだは出さず、時間が来たら出す', () => {
    const { out } = hold({ A: { delayS: 10 } }, [A], 12);
    expect(out[0]).toEqual([]);
    expect(out[18]).toEqual([]); // 9.5 秒
    expect(out[19]).toEqual([A]); // 10.0 秒
  });

  it('条件が途切れたら時計が戻る（誤報を避けるための遅延なので、続いた時間だけを数える）', () => {
    const { track } = hold({ A: { delayS: 10 } }, [A], 9);
    expect(stepAlarms(track, [], { A: { delayS: 10 } }, DT).track).toEqual({});
    const after = hold({ A: { delayS: 10 } }, [A], 5, {});
    expect(after.last).toEqual([]);
  });

  it('続いた時間が閾値を超えると優先度が上がる', () => {
    const p = { A: { escalateAfterS: 60, escalateTo: 'high' as const } };
    expect(hold(p, [A], 59.5).last).toEqual([A]);
    expect(hold(p, [A], 60).last).toEqual([{ ...A, priority: 'high' }]); // 60.0 秒ちょうどで上がる
  });

  it('遅延と格上げは同じ「条件が続いた時間」で数える', () => {
    const p = { A: { delayS: 10, escalateAfterS: 20, escalateTo: 'high' as const } };
    const { out } = hold(p, [A], 22);
    expect(out[19]).toEqual([A]); // 10 秒で中として出る
    expect(out[38]).toEqual([A]); // 19.5 秒はまだ中
    expect(out[39]?.[0]?.priority).toBe('high'); // 20.0 秒で高に上がる
  });

  it('格上げ先を書かなければ高優先度になる', () => {
    expect(hold({ B: { escalateAfterS: 1 } }, [B], 2).last).toEqual([{ ...B, priority: 'high' }]);
  });

  it('刻みの大きさを変えても同じ時刻で出る', () => {
    const p = { A: { delayS: 10 } };
    const at = (dt: number, seconds: number) => {
      let track: AlarmTrack = {}, shownAt: number | null = null;
      for (let t = dt; t <= seconds && shownAt === null; t += dt) {
        const r = stepAlarms(track, [A], p, dt);
        track = r.track;
        if (r.alarms.length) shownAt = t;
      }
      return shownAt;
    };
    expect(at(0.005, 12)).toBeCloseTo(10, 1); // 実際の刻み（TICK_MS）
    expect(at(0.5, 12)).toBeCloseTo(10, 1);
  });

  it('同じ入力からは同じ出力（決定論）', () => {
    const p = { A: { delayS: 3 } };
    expect(hold(p, [A, B], 5)).toEqual(hold(p, [A, B], 5));
  });
});

describe('機器につないだときの遅延と格上げ（段階 6f）', () => {
  /** 条件をいつも満たす 1 アラームだけの機器（枠組みを機器から切り離して見る） */
  const probe = (policy: AlarmPolicy): DeviceModule<null, null> => ({
    id: 'probe',
    init: () => null,
    step: () => null,
    effects: () => ({}),
    alarms: () => [{ code: 'P', priority: 'medium', label: '試験用' }],
    alarmPolicy: { P: policy },
  });
  // 気道の機器が 1 台要るので、人工呼吸器を正常設定で並べて走らせ、試験用機器のイベントだけ見る
  const runProbe = (policy: AlarmPolicy, seconds: number) => {
    const patient = createPatient('adult-normal');
    let sim = prepare(patient, [attach(ventilator, patient, DEFAULT_VENT_SETTINGS), attach(probe(policy), patient, null)]);
    const events = [];
    for (let i = 0; i < seconds * 200; i++) {
      const r = tick(sim);
      sim = r.sim;
      events.push(...r.events.filter((e) => e.payload.device === 'probe').map((e) => ({ tMs: sim.tMs, type: e.type, priority: e.payload.priority })));
    }
    return events;
  };

  it('遅延のあいだは raise イベントも出ない', () => {
    const events = runProbe({ delayS: 10 }, 12);
    expect(events).toHaveLength(1);
    expect(events[0]?.tMs).toBeCloseTo(10_000, -2);
  }, 60_000);

  it('格上げすると raise をもう一度出す（確認済みのまま高優先度にならないように）', () => {
    const events = runProbe({ escalateAfterS: 5, escalateTo: 'high' }, 8);
    expect(events.map((e) => e.priority)).toEqual(['medium', 'high']);
    expect(events.every((e) => e.type === 'device.alarm.raise')).toBe(true);
    expect(events[1]?.tMs).toBeCloseTo(5000, -2);
  }, 60_000);
});

describe('機器の方針は manifest のアラームを指す（段階 6f）', () => {
  it.each([
    ['麻酔器', anesthesia, anesManifest],
    ['モニタ', monitor, monManifest],
    ['人工呼吸器', ventilator, ventManifest],
  ])('%s', (_name, module, manifest) => {
    const declared = manifest.alarms.map((a) => a.code);
    for (const code of Object.keys(module.alarmPolicy ?? {})) expect(declared, code).toContain(code);
  });
});
