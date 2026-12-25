import { version as appVersion } from '../../package.json';
import { ollama } from '../ai/ollama';
import { createEventBus, type EventBus, type LearningEvent } from '../core/bus/eventBus';
import { assess, checkChecklist, type ChecklistItem } from '../core/scenario/checklist';
import type { TimelineEvent } from '../core/scenario/runner';
import { ANON_ID_KEY, currentAnonId, newAnonId, randomChars } from '../learning/anonId';
import { feedbackPrompt, ruleQuestions } from '../learning/feedback';
import { LogStore, toCsv } from '../learning/logStore';
import { feedbackPanel } from './feedbackPanel';
import type { Session } from './session';
import { el, update } from './widgets';

export interface RunnableScenario {
  id: string; version: string; title: string; status: string; objectives: string[]; roles?: string[]; seed: number;
  initialPatient: string; initialDeviceSettings?: Record<string, Record<string, unknown>>; timeline: TimelineEvent[];
  checklist: ChecklistItem[]; reflection: { beforeResults: string[]; afterResults?: string[] };
}

const STATUS = { do: { hit: '達成', miss: '未達成', na: '対象外' }, avoid: { hit: '避けられた', miss: '避けられなかった', na: '対象外' } } as const;
const CLEARED_KEY = 'ce-sim.cleared'; // 別のタブに「記録をすべて消した」ことを伝える
const PRIVACY = '氏名、学籍番号、患者さんの情報など、個人がわかることは書かないでください。';

/** シナリオの開始・終了、振り返り、記録の管理（Phase 4） */
/** 学生が選べるのは、人が承認したシナリオだけ */
export const selectable = <T extends { status: string }>(scenarios: T[], teacher: boolean) => scenarios.filter((s) => teacher || s.status === 'approved');

export function mountScenarioPanel(root: HTMLElement, session: Session, scenarios: RunnableScenario[], defaults: Record<string, object>): void {
  let running: RunnableScenario | null = null, bus: EventBus | null = null, events: LearningEvent[] = [];
  let starting = false;
  let anonId = currentAnonId();
  // approved 以外は教員モードのみ（schemas/scenario.schema.json）。
  // shortcut: 認証の無い切り替え。学生に配布する段階で、未承認のシナリオを配布物から外す
  const teacher = el('input', { type: 'checkbox', id: 'teacher-mode' });
  const sel = el('select', { id: 'scenario-select' }), start = el('button', { type: 'button', textContent: 'シナリオを開始' });
  const stop = el('button', { type: 'button', textContent: 'シナリオを終了' });
  const status = el('p', { id: 'scenario-status' }), elapsed = el('p', { id: 'scenario-elapsed' }), goals = el('ul', { className: 'goals' });
  status.setAttribute('role', 'status');
  const error = el('p', { className: 'error' }), logError = el('p', { className: 'error', id: 'log-error' }), debrief = el('section', { id: 'debrief' });
  let view = new AbortController();
  const closeDebrief = () => { view.abort(); view = new AbortController(); debrief.replaceChildren(); };
  const clearError = () => { error.textContent = ''; error.removeAttribute('role'); };
  const showError = (box: HTMLElement, text: string) => { box.setAttribute('role', 'alert'); box.textContent = text; };
  const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const store = new LogStore((e) => { showError(logError, `記録を保存できませんでした（演習は続けられます）: ${message(e)}`); });

  const refresh = () => {
    const usable = selectable(scenarios, teacher.checked), keep = sel.value;
    sel.replaceChildren(...usable.map((s) => el('option', { value: s.id, textContent: `${s.title}${s.status === 'approved' ? '' : '（未承認）'}` })));
    if (usable.some((s) => s.id === keep)) sel.value = keep;
    sel.disabled = start.disabled = usable.length === 0;
    stop.disabled = !running;
    renewBtn.disabled = clearBtn.disabled = !!running; // 実行中に ID や記録が変わると、1 回の記録が分かれてしまう
    status.textContent = running ? `実行中: ${running.title}` : usable.length ? 'シナリオは実行していません。' : '承認済みのシナリオはまだありません。';
    goals.replaceChildren(...(running?.objectives ?? []).map((o) => el('li', { textContent: o })));
  };

  /** 実行を終える。completed = false は、患者の変更や別のシナリオの開始による中断 */
  const finish = (completed: boolean) => {
    bus?.publish('session.end', session.sim.tMs, { completed });
    session.bus = null;
    const sc = running;
    running = null;
    if (completed && sc && bus) askBefore(sc, bus, events, session.sim.tMs);
    void showRecords();
  };

  teacher.addEventListener('change', refresh);
  start.addEventListener('click', () => {
    const sc = scenarios.find((s) => s.id === sel.value);
    if (!sc || starting) return;
    starting = true;
    start.disabled = stop.disabled = true;
    void (async () => {
      const runs = await store.events(anonId).then((es) => new Set(es.map((e) => e.sessionId)).size, () => 0);
      try {
        checkChecklist(sc.checklist, session.sim.devices.map((d) => d.module.id));
        // 前の操作が残らないよう、全機器を既定の設定にシナリオの指定を重ねて始める
        const settings = Object.fromEntries(Object.entries(defaults).map(([id, d]) => {
          const own = sc.initialDeviceSettings?.[id] ?? {}, unknown = Object.keys(own).filter((k) => !(k in d));
          if (unknown.length) throw new Error(`${id} に無い設定: ${unknown.join(', ')}`);
          return [id, { ...d, ...own }];
        }));
        session.restart(sc.initialPatient, { settings, timeline: sc.timeline });
        // 日付や時刻は記録しないので、順番は番号で表す。末尾の乱数は、複数のタブで同じ番号になったときの重複を防ぐ
        const log: LearningEvent[] = [];
        const next = createEventBus({
          sessionId: `${anonId}-${String(runs + 1).padStart(3, '0')}-${randomChars(4)}`,
          actor: { anonId, role: sc.roles?.[0] ?? 'CE' },
          context: { scenarioId: sc.id, scenarioVersion: sc.version, appVersion, seed: sc.seed },
        });
        next.subscribe((e) => { log.push(e); store.add(e); });
        next.publish('session.start', 0);
        running = sc; bus = next; events = log; session.bus = next;
        closeDebrief();
        clearError();
      } catch (e) {
        showError(error, `シナリオを開始できません: ${message(e)}`);
      } finally {
        starting = false;
      }
      refresh();
      void showRecords();
    })();
  });
  stop.addEventListener('click', () => {
    finish(true);
    session.restart(session.presetId, { settings: defaults });
  });

  // ---- 振り返り ----
  const questions = (list: string[], button: string, submit: (answers: { question: string; answer: string }[]) => void) => {
    const fields = list.map((q) => ({ q, input: el('textarea', { rows: 2 }) }));
    const warn = el('p', { className: 'error' }), send = el('button', { type: 'button', textContent: button });
    send.addEventListener('click', () => {
      if (fields.some((f) => !f.input.value.trim())) { showError(warn, '未入力の項目があります。'); return; }
      submit(fields.map((f) => ({ question: f.q, answer: f.input.value.trim() })));
    });
    return el('div', {}, el('p', { className: 'note', textContent: PRIVACY }), ...fields.map((f) => el('label', { className: 'question' }, f.q, f.input)), send, warn);
  };
  // 結果は、自己評価と振り返りを出した後にだけ見せる（教員判断 2026-12-23）
  const askBefore = (sc: RunnableScenario, log: EventBus, all: LearningEvent[], endMs: number) => {
    const played = [...all];
    debrief.replaceChildren(el('h3', { textContent: '結果を見る前の振り返り' }), questions(sc.reflection.beforeResults, '提出して結果を見る', (answers) => {
      log.publish('self_assessment.submit', endMs, { answers });
      const a = assess(sc.checklist, played);
      for (const r of a.results) if (r.status !== 'na') log.publish(r.status === 'hit' ? 'scenario.check.hit' : 'scenario.check.miss', endMs, { id: r.id, points: r.points });
      log.publish('debrief.view', endMs, { score: a.score, max: a.max, excluded: a.results.filter((r) => r.status === 'na').map((r) => r.id) });
      const after = sc.reflection.afterResults ?? [], next = el('div');
      if (after.length) next.append(el('h3', { textContent: '次に向けて' }), questions(after, '提出する', (more) => {
        log.publish('reflection.submit', endMs, { answers: more });
        next.replaceChildren(el('p', { textContent: '振り返りを記録しました。' }));
        void showRecords();
      }));
      debrief.replaceChildren(
        el('h3', { textContent: `結果: ${a.score} / ${a.max} 点` }),
        el('ul', { id: 'results' }, ...a.results.map((r) => el('li', {}, el('strong', { textContent: `${STATUS[r.kind][r.status]}（${r.status === 'na' ? '採点なし' : `${r.status === 'hit' ? r.points : 0}/${r.points} 点`}）` }), ` ${r.why}`))),
        el('p', { className: 'note', textContent: '「対象外」は、アラームが一度も出なかった確認の項目と、人工呼吸器の設定を一度も変えなかったときの避ける項目で、満点からも除いています。採点は決めた規則による自動判定で、臨床能力の評価ではありません。' }),
        feedbackPanel({
          // 学生に使わせるかは教員が試してから決める（教員判断 2026-12-23）
          provider: teacher.checked ? ollama : null, rules: ruleQuestions(a), closed: view.signal,
          prompt: () => feedbackPrompt(sc, a, a.results.map((r) => `${STATUS[r.kind][r.status]}: ${r.why}`), all),
          onRequest: (p) => { log.publish('ai.feedback.request', endMs, p); },
          onShown: (p) => { log.publish('ai.feedback.shown', endMs, p); },
        }),
        next,
      );
      void showRecords();
    }));
  };

  // 別のタブで ID が替わったら、前の人の記録と振り返りを残さない。実行中の記録は 1 つの ID のまま終わらせる
  const followId = () => {
    const id = currentAnonId();
    if (running || id === anonId) return;
    anonId = id;
    closeDebrief();
    void showRecords();
  };
  addEventListener('storage', (e) => {
    if (e.key === ANON_ID_KEY) followId();
    if (e.key === CLEARED_KEY) { closeDebrief(); void showRecords(); }
  });

  // ---- 記録 ----
  const idText = el('strong', { id: 'anon-id' }), records = el('ul', { id: 'records' });
  const showRecords = async () => {
    idText.textContent = anonId;
    try {
      const all = await store.events(anonId);
      const items = [...new Set(all.map((e) => e.sessionId))].map((id) => {
        const es = all.filter((e) => e.sessionId === id), view = es.find((e) => e.eventType === 'debrief.view'), end = es.find((e) => e.eventType === 'session.end');
        const state = view ? `${String(view.payload.score)} / ${String(view.payload.max)} 点` : end?.payload.completed ? '振り返り未提出' : end ? '中断' : '実行中、または途中で閉じた';
        return el('li', { textContent: `${Number(id.split('-')[3])} 回目: ${es[0]?.context.scenarioId ?? ''}（${state}）` });
      });
      records.replaceChildren(...(items.length ? items : [el('li', { textContent: '記録はありません' })]));
    } catch (e) {
      showError(logError, `記録を読み出せませんでした: ${message(e)}`);
    }
  };
  const download = (name: string, type: string, make: (es: LearningEvent[]) => string) => {
    const b = el('button', { type: 'button', textContent: `${name} で書き出す` });
    b.addEventListener('click', () => {
      void store.events(anonId).then((es) => {
        const url = URL.createObjectURL(new Blob([make(es)], { type }));
        el('a', { href: url, download: `ce-sim-${anonId}.${name.toLowerCase()}` }).click();
        URL.revokeObjectURL(url);
      }, (e: unknown) => { showError(logError, `記録を書き出せませんでした: ${message(e)}`); });
    });
    return b;
  };
  const renewBtn = el('button', { type: 'button', textContent: '新しい ID で始める' }), clearBtn = el('button', { type: 'button', textContent: '記録をすべて消す' });
  renewBtn.addEventListener('click', () => {
    if (!confirm(`ID ${anonId} の記録は端末に残りますが、この画面からは見られなくなります。必要なら先に書き出してください。新しい ID で始めますか？`)) return;
    anonId = newAnonId();
    closeDebrief();
    void showRecords();
  });
  clearBtn.addEventListener('click', () => {
    if (!confirm('この端末のブラウザにある、すべての ID の記録を消します。元に戻せません。消しますか？')) return;
    closeDebrief(); // 消した後に振り返りや AI の文だけが記録されるのを防ぐ
    try { localStorage.setItem(CLEARED_KEY, randomChars(8)); } catch { /* 保存できない設定のブラウザでは、別のタブに伝わらない */ }
    void store.clear().catch((e: unknown) => { showError(logError, `記録を消せませんでした: ${message(e)}`); }).then(showRecords);
  });

  root.append(
    el('h2', { textContent: 'シナリオの実行' }),
    el('div', { className: 'scenario-bar' }, sel, start, stop, status, elapsed, el('label', {}, teacher, ' 教員モード（未承認のシナリオも選べる）')),
    goals, error,
    el('p', { className: 'note', textContent: '「未承認」の付かないシナリオは、教員が授業での使用を承認したものです。どのシナリオも、係数や数値には専門家の確認が済んでいないものがあります。患者を変更すると中断になります。「シナリオを終了」では、患者も機器も既定の状態に戻ります。病態の悪化は約 1 分に縮めています。設定を変えた後の SpO2 の回復も、実際より速い場合があります。' }),
    debrief, logError,
    el('details', {}, el('summary', { textContent: '学習の記録' }),
      el('p', {}, '匿名 ID: ', idText), records,
      el('div', { className: 'vent-actions' }, download('JSON', 'application/json', (es) => JSON.stringify(es, null, 2)), download('CSV', 'text/csv', toCsv), renewBtn, clearBtn),
      el('p', { className: 'note', textContent: 'シナリオの実行中に、設定の変更、アラームの発生・確認・解除、患者の値（1 秒ごと）、採点、振り返りの文、AI を使ったときに渡した内容と AI の文を、このブラウザの中だけに保存します。外部には送りません。AI は、選んだときだけ、このパソコンの Ollama を使います。氏名、学籍番号、日付、時刻は記録しません。共用のパソコンでは、始める前に「新しい ID で始める」を押してください。' }),
    ),
  );
  refresh();
  void showRecords();
  session.panels.push({
    onTick: () => undefined,
    beforeRestart: () => { if (running) finish(false); },
    onRestart: () => { clearError(); refresh(); },
    onFrame: () => {
      const t = Math.floor(session.sim.tMs / 1000);
      const text = running ? `経過 ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}` : '';
      update(elapsed, text, () => [document.createTextNode(text)]);
    },
  });
}
