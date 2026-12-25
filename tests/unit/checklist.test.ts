import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { EventType, LearningEvent } from '../../src/core/bus/eventBus';
import { assess, checkChecklist, parseCondition, type ChecklistItem } from '../../src/core/scenario/checklist';
import { toCsv } from '../../src/learning/logStore';

const items = (JSON.parse(readFileSync('scenarios/ards-peep-titration.json', 'utf-8')) as { checklist: ChecklistItem[] }).checklist;
const ev = (eventType: EventType, tsRelMs: number, payload: Record<string, unknown>): LearningEvent => ({
  eventId: `x-${tsRelMs}`, sessionId: 'x', seq: tsRelMs, tsRelMs, eventType, payload,
  actor: { anonId: 'S-7F3K-Q2', role: 'CE' }, context: { scenarioId: 's', scenarioVersion: '1', appVersion: '0' },
});
const raise = (t: number) => ev('device.alarm.raise', t, { device: 'monitor', code: 'SPO2_LOW' });
const ack = (t: number) => ev('device.alarm.ack', t, { device: 'monitor', code: 'SPO2_LOW' });
const peep = (to: number) => ev('device.setting.change', 5000, { device: 'ventilator', key: 'peepCmH2O', from: 5, to });
const pplat = (v: number | null) => ev('patient.vital.sample', 6000, { values: { 'ventilator.pplatCmH2O': v } });
const of = (events: LearningEvent[]) => {
  const a = assess(items, events);
  return [...a.results.map((r) => r.status), a.score, a.max];
};

describe('採点（ards-peep-titration）', () => {
  it('アラームの確認は、発生から 30 秒ちょうどまで。一度も出なければ対象外で、満点からも除く', () => {
    expect(of([raise(100_000), ack(130_000), peep(8)])).toEqual(['hit', 'hit', 'hit', 8, 8]);
    expect(of([raise(100_000), ack(130_001), peep(8)])).toEqual(['miss', 'hit', 'hit', 6, 8]);
    expect(of([peep(8)])).toEqual(['na', 'hit', 'hit', 6, 6]);
    // 2 回出ても期限は最初から数える。別の機器の同じコードは数えない
    expect(of([raise(10_000), raise(100_000), ack(110_000)])[0]).toBe('miss');
    expect(of([raise(10_000), ev('device.alarm.ack', 11_000, { device: 'ventilator', code: 'SPO2_LOW' })])[0]).toBe('miss');
  });

  it('避ける項目は、その機器の設定を一度も変えなければ対象外（教員判断 2026-12-23）', () => {
    expect(of([raise(100_000), pplat(20)])).toEqual(['miss', 'miss', 'na', 0, 5]);
    expect(of([])).toEqual(['na', 'miss', 'na', 0, 3]);
    expect(of([ev('device.setting.change', 1, { device: 'monitor', key: 'limits.hr.high', to: 100 })])).toEqual(['na', 'miss', 'na', 0, 3]);
  });

  it('PEEP は 8 以上、プラトー圧は 30 超が境界。測れない値（null）は数えない', () => {
    expect(of([peep(7), pplat(30), pplat(null)])).toEqual(['na', 'miss', 'hit', 3, 6]);
    expect(of([peep(12), pplat(30.1)])).toEqual(['na', 'hit', 'miss', 3, 6]);
    expect(of([ev('device.setting.change', 1, { device: 'ventilator', key: 'fio2Pct', to: 60 })])).toEqual(['na', 'miss', 'hit', 3, 6]);
  });

  it('バイタルの項目名の綴り違いは、満点に化ける前に止める（書籍検証 第13回）', () => {
    const base = { id: 'a', points: 3, why: '', kind: 'avoid' as const };
    expect(() => { checkChecklist([{ ...base, event: 'patient.vital.sample:ventilator.pplatCmH2O>30' }]); }).not.toThrow();
    // O を数字の 0 に。綴り違いは「一致しない」としか見えないので、avoid 項目では黙って満点になっていた
    expect(() => { checkChecklist([{ ...base, event: 'patient.vital.sample:ventilator.pplatCmH20>30' }]); }).toThrow('綴り違い');
    // 綴りが正しくても、その演習の記録に無い機器の項目なら実行時に止める（麻酔器の条件を人工呼吸器の演習で使った等）
    const other = [{ ...base, event: 'patient.vital.sample:anesthesia.pplatCmH2O>30' }];
    expect(() => assess(other, [peep(8), pplat(20)])).toThrow('学習ログ');
  });

  it('読めない条件と未対応の指定は拒否する', () => {
    for (const bad of ['device.alarm.ack', 'device.alarm.ack:SPO2_LOW',  'device.alarm.ack:monitor.SPO2_LOW>3', 'device.setting.change:ventilator.peepCmH2O', 'session.start:a.x>1', 'patient.vital.sample:a.x>b']) expect(() => parseCondition(bad), bad).toThrow('読めない');
    const base = { id: 'a', event: 'patient.vital.sample:a.x>1', points: 1, why: '' };
    expect(() => { checkChecklist([{ ...base, deadlineS: 3 }]); }).toThrow('deadlineS');
    expect(() => { checkChecklist([{ ...base, recoveredBy: 'x' }]); }).toThrow('recoveredBy');
  });

  it('つないでいない機器を指す採点項目は拒否する（段階 6d-3）', () => {
    const item = (event: string) => [{ id: 'a', event, points: 1, why: '' }];
    const devices = ['anesthesia', 'monitor'];
    expect(() => { checkChecklist(item('device.alarm.ack:ventilator.APNEA'), devices); }).toThrow('ventilator');
    expect(() => { checkChecklist(item('device.setting.change:ventilator.peepCmH2O>=8'), devices); }).toThrow('ventilator');
    expect(() => { checkChecklist(item('device.alarm.ack:anesthesia.FICO2_HIGH'), devices); }).not.toThrow();
    // 患者の値は機器以外の項目も指せる
    expect(() => { checkChecklist(item('patient.vital.sample:gasExchange.spo2Pct<90'), devices); }).not.toThrow();
    // 機器の一覧を渡さないときは今までどおり
    expect(() => { checkChecklist(item('device.alarm.ack:ventilator.APNEA')); }).not.toThrow();
  });
});

it('CSV: 引用符・改行・カンマを含む文でも列が崩れない', () => {
  const csv = toCsv([ev('reflection.submit', 1, { answers: 'a "b",\n=1+1' })]);
  const rows = csv.split('\r\n');
  expect(rows).toHaveLength(2);
  expect(rows[1]?.endsWith(',"reflection.submit","{""answers"":""a \\""b\\"",\\n=1+1""}"')).toBe(true);
});
