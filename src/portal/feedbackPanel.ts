import type { FeedbackProvider } from '../ai/provider';
import { el } from './widgets';

const TIMEOUT_MS = 180_000; // 初回はモデルの読み込みに時間がかかる

export interface FeedbackPanelOptions {
  /** null なら定型文だけにし、AI の選択肢を出さない */
  provider: FeedbackProvider | null;
  rules: string[];
  /** 画面を閉じる合図。待っている返事を捨てる */
  closed: AbortSignal;
  /** 送る全文。AI を選んだ時点の記録から作る */
  prompt: () => string;
  onRequest: (p: { provider: string; model: string; prompt: string }) => void;
  onShown: (p: { provider: string; model: string; label: string; questions: string[] }) => void;
}

/** 振り返りの問いかけ。既定は定型文で、学生が選び、送る内容を見てから押したときだけ AI に渡す */
export function feedbackPanel(o: FeedbackPanelOptions): HTMLElement {
  const { provider } = o;
  const list = (qs: string[]) => qs.map((q) => el('li', { textContent: q }));
  const use = el('input', { type: 'checkbox', id: 'use-ai' });
  const setup = el('div'), status = el('p', { id: 'ai-status' }), answer = el('div', { id: 'ai-answer' });
  status.setAttribute('role', 'status');
  const root = el('section', { id: 'feedback' },
    el('h3', { textContent: '振り返りの問いかけ' }),
    el('ul', { id: 'rule-questions' }, ...list(o.rules)),
    ...(provider ? [el('label', {}, use, ' AI にも問いかけを作ってもらう（このパソコンの Ollama を使います）'), setup, status, answer] : []));
  if (!provider) return root;
  let running: AbortController | null = null;
  o.closed.addEventListener('abort', () => { running?.abort(); });

  use.addEventListener('change', () => {
    running?.abort();
    setup.replaceChildren();
    answer.replaceChildren();
    status.textContent = '';
    if (!use.checked) return;
    status.textContent = 'Ollama を確認しています…';
    void provider.models().then((models) => {
      if (!use.checked || setup.childElementCount) return;
      if (!models.length) throw new Error('使えるモデルがありません');
      status.textContent = '';
      showSetup(models);
    }).catch((e: unknown) => {
      if (use.checked) status.textContent = `AI を使えません（${message(e)}）。上の問いかけで振り返りを続けてください。`;
    });
  });

  const showSetup = (models: string[]) => {
    const prompt = o.prompt();
    const model = el('select', {}, ...models.map((m) => el('option', { value: m, textContent: m })));
    const send = el('button', { type: 'button', textContent: 'この内容を AI に渡す' }), stop = el('button', { type: 'button', textContent: 'やめる', disabled: true });
    const preview = el('pre', { id: 'ai-preview', textContent: prompt, tabIndex: 0 });
    preview.setAttribute('role', 'region');
    preview.setAttribute('aria-label', 'AI に渡す全文');
    stop.addEventListener('click', () => { running?.abort(); });
    send.addEventListener('click', () => {
      const ctl = running = new AbortController(), chosen = model.value;
      const timer = setTimeout(() => { ctl.abort(new Error('時間がかかりすぎたため、やめました')); }, TIMEOUT_MS);
      send.disabled = model.disabled = true;
      stop.disabled = false;
      stop.focus();
      answer.replaceChildren();
      status.textContent = 'AI が考えています。初回は数分かかることがあります…';
      o.onRequest({ provider: provider.id, model: chosen, prompt });
      void provider.ask(chosen, prompt, ctl.signal).then((questions) => {
        // 記録の削除や別のシナリオの開始で画面から外れた後は、表示も記録もしない
        if (ctl.signal.aborted) return;
        status.textContent = 'AI の問いかけを表示しました。';
        answer.replaceChildren(
          el('p', {}, el('strong', { textContent: 'AI 生成' }), `（${chosen}）`), el('ul', {}, ...list(questions)),
          el('p', { className: 'note', textContent: 'AI の文には誤りがあり得ます。考えるきっかけとして使い、医学的な内容は教科書や教員に確認してください。採点には使いません。' }));
        o.onShown({ provider: provider.id, model: chosen, label: 'AI 生成', questions });
      }).catch((e: unknown) => {
        if (use.checked && running === ctl) status.textContent = `AI の問いかけは表示できません（${ctl.signal.aborted ? message(ctl.signal.reason) : message(e)}）。上の問いかけで振り返りを続けてください。`;
      }).finally(() => {
        clearTimeout(timer);
        send.disabled = model.disabled = false;
        // 押したボタンが無効になるとフォーカスが失われるので戻す
        if (document.activeElement === stop || document.activeElement === document.body) send.focus();
        stop.disabled = true;
      });
    });
    setup.replaceChildren(
      el('p', { className: 'note', textContent: '下の全文を、このパソコンの中で動く Ollama に渡します。外部には送りません。個人がわかることが書かれていないか確かめてから押してください。渡した内容、モデル名、AI の文は、学習の記録に残ります。' }),
      preview, el('label', {}, 'モデル ', model), el('div', { className: 'vent-actions' }, send, stop));
  };
  return root;
}

function message(e: unknown): string {
  if (e instanceof DOMException && e.name === 'AbortError') return '中止しました';
  if (e instanceof TypeError || (e instanceof DOMException && e.name === 'TimeoutError')) return 'Ollama につながりません';
  if (e instanceof SyntaxError) return 'AI の返事を読み取れませんでした';
  return e instanceof Error ? e.message : String(e);
}
