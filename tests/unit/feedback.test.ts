import { afterEach, describe, expect, it, vi } from 'vitest';
import { ollama } from '../../src/ai/ollama';
import { usableQuestions } from '../../src/ai/provider';
import type { EventType, LearningEvent } from '../../src/core/bus/eventBus';
import type { Assessment } from '../../src/core/scenario/checklist';
import { feedbackPrompt, ruleQuestions } from '../../src/learning/feedback';

const ev = (eventType: EventType, tsRelMs: number, payload: Record<string, unknown>): LearningEvent => ({
  eventId: 'S-7F3K-Q2-001-ABCD-1', sessionId: 'S-7F3K-Q2-001-ABCD', seq: 1, tsRelMs, eventType, payload,
  actor: { anonId: 'S-7F3K-Q2', role: 'CE' }, context: { scenarioId: 's', scenarioVersion: '1', appVersion: '0' },
});
const a: Assessment = { score: 3, max: 6, results: [{ id: 'p', kind: 'do', status: 'miss', points: 3, why: 'PEEP で開存を維持する' }] };
const events = [
  ev('patient.vital.sample', 1000, { values: { 'gasExchange.spo2Pct': 87.654 } }),
  ev('device.alarm.raise', 157_000, { device: 'monitor', code: 'SPO2_LOW', label: 'SpO2 下限' }),
  ev('device.alarm.ack', 160_000, { device: 'monitor', code: 'SPO2_LOW' }),
  ev('device.setting.change', 170_000, { device: 'ventilator', key: 'fio2Pct', from: 41, to: 63 }),
  ev('self_assessment.submit', 180_000, { answers: [{ question: '自信は？', answer: 'あ'.repeat(501) }] }),
];
const prompt = (es: LearningEvent[]) => feedbackPrompt({ title: '題', objectives: ['目標'] }, a, ['未達成: PEEP で開存を維持する'], es);

describe('AI に渡す文', () => {
  it('承認された項目だけを含み、匿名 ID・実行番号・患者の値・設定の値は含まない', () => {
    const p = prompt(events);
    for (const s of ['シナリオ: 題', '採点: 3 / 6 点', '2:37 アラーム発生: SpO2 下限', '2:40 アラームを確認: SpO2 下限', '2:50 設定変更: ventilator の fio2Pct', '…（以下省略）']) expect(p).toContain(s);
    for (const s of ['S-7F3K', '001-ABCD', '87.6', 'spo2Pct', '41', '63']) expect(p).not.toContain(s);
  });

  it('操作が多いときは省略した件数を示す', () => {
    expect(prompt(Array.from({ length: 45 }, () => events[3] as LearningEvent))).toContain('ほか 5 件は省略');
  });
});

it('AI の文: 問いかけの形で、渡した文に無い数値を含まないものを 3 つまで残す', () => {
  const p = '採点: 3 / 6 点 SpO2 下限';
  expect(usableQuestions(['3 点の理由は？', 'PEEP を 12 にしては？', 'ＦｉＯ２を６０にする？', 'SpO2 と PaO2 の関係は？', 'PEEP を上げる。', 5, 'あ？', 'い？'], p)).toEqual(['3 点の理由は？', 'SpO2 と PaO2 の関係は？', 'あ？']);
  expect(usableQuestions(['PEEP12にする？', 'ＦｉＯ２６０にする？', '正解は PEEP です。分かりましたか？', '30 cmH2O は？'], p)).toEqual([]);
  expect(usableQuestions(['開始 5 秒で何を見た？'], '- 2:05 設定変更')).toHaveLength(1);
  expect(usableQuestions(['1 つ目は？', '3 点の理由は？'], prompt([]))).toEqual(['3 点の理由は？']); // 指示文の数は記録の数値として扱わない
  expect(usableQuestions('文字列？', p)).toEqual([]);
});

it('定型の問いかけは 3 つまでで、未達成の項目があればそれに触れる', () => {
  expect(ruleQuestions(a)).toHaveLength(3);
  expect(ruleQuestions(a)[0]).toContain('PEEP で開存を維持する');
  expect(ruleQuestions({ ...a, results: [] })).toHaveLength(2);
});

describe('Ollama', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const reply = (body: unknown, status = 200) => { vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify(body), { status }))); };

  it('クラウドで動くモデルと、文章を作れないモデルは選べない', async () => {
    reply({ models: [
      { name: 'a', capabilities: ['completion'] }, { name: 'b' }, { name: 'c', capabilities: ['embedding'] },
      { name: 'd:cloud', remote_host: 'https://ollama.com:443' }, { name: 'e', remote_model: 'x' },
    ] });
    expect(await ollama.models()).toEqual(['a', 'b']);
  });

  it('異常な応答、壊れた返事、使えない文だけの返事は例外になる', async () => {
    const ask = () => ollama.ask('a', '記録', new AbortController().signal);
    reply({}, 500);
    await expect(ask()).rejects.toThrow('500');
    for (const content of ['{"questions":[', 'null', '{"questions":["PEEP を 12 にする？"]}']) {
      reply({ message: { content } });
      await expect(ask(), content).rejects.toThrow();
    }
    reply({ message: { content: '{"questions":["なぜ？"]}' } });
    expect(await ask()).toEqual(['なぜ？']);
  });
});
