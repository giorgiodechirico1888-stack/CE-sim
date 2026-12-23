import { usableQuestions, type FeedbackProvider } from './provider';

/** 同じパソコンで動く Ollama。送信先はここに固定し、設定でも転送（redirect）でも変えられないようにする */
const BASE = 'http://localhost:11434';
const LIST_TIMEOUT_MS = 5000;

interface Tag { name: string; remote_host?: string; remote_model?: string; capabilities?: string[] }

const json = async (r: Response): Promise<unknown> => {
  if (!r.ok) throw new Error(`Ollama の応答が異常です（${r.status}）`);
  return r.json();
};

export const ollama: FeedbackProvider = {
  id: 'ollama',
  async models() {
    const { models = [] } = (await json(await fetch(`${BASE}/api/tags`, { redirect: 'error', signal: AbortSignal.timeout(LIST_TIMEOUT_MS) }))) as { models?: Tag[] };
    // remote_* が付くモデルは Ollama がクラウドへ送るので、選べないようにする
    return models.filter((m) => !m.remote_host && !m.remote_model && (m.capabilities?.includes('completion') ?? true)).map((m) => m.name);
  },
  async ask(model, prompt, signal) {
    const body = {
      model, stream: false, think: false,
      options: { temperature: 0.3, num_predict: 400, num_ctx: 8192 },
      format: { type: 'object', properties: { questions: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 } }, required: ['questions'] },
      messages: [{ role: 'user', content: prompt }],
    };
    const r = (await json(await fetch(`${BASE}/api/chat`, { method: 'POST', redirect: 'error', body: JSON.stringify(body), signal }))) as { message?: { content?: string } };
    const questions = usableQuestions((JSON.parse(r.message?.content ?? '') as { questions?: unknown } | null)?.questions, prompt);
    if (!questions.length) throw new Error('AI の返事に、使える問いかけがありませんでした');
    return questions;
  },
};
