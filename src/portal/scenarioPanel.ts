import type { TimelineEvent } from '../core/scenario/runner';
import type { Session } from './session';
import { el, update } from './widgets';

export interface RunnableScenario {
  id: string; title: string; status: string; objectives: string[];
  initialPatient: string; initialDeviceSettings?: Record<string, Record<string, unknown>>; timeline: TimelineEvent[];
}

/** シナリオの開始と終了（Phase 4a）。採点と記録はしない */
export function mountScenarioPanel(root: HTMLElement, session: Session, scenarios: RunnableScenario[], defaults: Record<string, object>): void {
  let running: RunnableScenario | null = null;
  let starting = false;
  // approved 以外は教員モードのみ（schemas/scenario.schema.json）。
  // shortcut: 認証の無い切り替え。学生に配布する段階で、未承認のシナリオを配布物から外す
  const teacher = el('input', { type: 'checkbox', id: 'teacher-mode' });
  const sel = el('select', { id: 'scenario-select' }), start = el('button', { type: 'button', textContent: 'シナリオを開始' });
  const stop = el('button', { type: 'button', textContent: 'シナリオを終了' });
  const status = el('p', { id: 'scenario-status' }), elapsed = el('p', { id: 'scenario-elapsed' }), goals = el('ul');
  status.setAttribute('role', 'status');
  const error = el('p', { className: 'error' });

  const clearError = () => { error.textContent = ''; error.removeAttribute('role'); };

  const refresh = () => {
    const usable = scenarios.filter((s) => teacher.checked || s.status === 'approved'), keep = sel.value;
    sel.replaceChildren(...usable.map((s) => el('option', { value: s.id, textContent: `${s.title}${s.status === 'approved' ? '' : '（未承認）'}` })));
    if (usable.some((s) => s.id === keep)) sel.value = keep;
    sel.disabled = start.disabled = usable.length === 0;
    stop.disabled = !running;
    status.textContent = running ? `実行中: ${running.title}` : usable.length ? 'シナリオは実行していません。' : '承認済みのシナリオはまだありません。';
    goals.replaceChildren(...(running?.objectives ?? []).map((o) => el('li', { textContent: o })));
  };
  teacher.addEventListener('change', refresh);
  start.addEventListener('click', () => {
    const sc = scenarios.find((s) => s.id === sel.value);
    if (!sc) return;
    starting = true;
    try {
      // 前の操作が残らないよう、全機器を既定の設定にシナリオの指定を重ねて始める
      const settings = Object.fromEntries(Object.entries(defaults).map(([id, d]) => {
        const own = sc.initialDeviceSettings?.[id] ?? {}, unknown = Object.keys(own).filter((k) => !(k in d));
        if (unknown.length) throw new Error(`${id} に無い設定: ${unknown.join(', ')}`);
        return [id, { ...d, ...own }];
      }));
      session.restart(sc.initialPatient, { settings, timeline: sc.timeline });
      running = sc;
      clearError();
    } catch (e) {
      error.setAttribute('role', 'alert');
      error.textContent = `シナリオを開始できません: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      starting = false;
    }
    refresh();
  });
  stop.addEventListener('click', () => { session.restart(session.presetId, { settings: defaults }); });

  root.append(
    el('h2', { textContent: 'シナリオの実行' }),
    el('label', {}, teacher, ' 教員モード（未承認のシナリオも選べる）'),
    el('div', { className: 'vent-actions' }, sel, start, stop),
    status, elapsed, goals, error,
    el('p', { className: 'note', textContent: '未承認のシナリオは、医学的な内容の確認が済んでいません。採点と操作の記録はまだ行いません。「シナリオを終了」や患者の変更で、患者は最初の状態に戻ります。「シナリオを終了」では、機器も既定の設定に戻ります。' }),
  );
  refresh();
  session.panels.push({
    onTick: () => undefined,
    onRestart: () => { if (!starting) { running = null; clearError(); refresh(); } },
    onFrame: () => {
      const t = Math.floor(session.sim.tMs / 1000);
      const text = running ? `経過 ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}` : '';
      update(elapsed, text, () => [document.createTextNode(text)]);
    },
  });
}
