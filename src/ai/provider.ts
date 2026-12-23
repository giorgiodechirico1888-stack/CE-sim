/**
 * AI 層（Phase 5）。渡された文を読んで問いかけを返すだけで、患者・機器・採点には触れない。
 * 別の AI を足すときは、この形に合わせる。
 */
export interface FeedbackProvider {
  id: string;
  /** 使えるモデルの名前。つながらなければ例外 */
  models(): Promise<string[]>;
  /** 問いかけを返す。使える文が 1 つも無ければ例外 */
  ask(model: string, prompt: string, signal: AbortSignal): Promise<string[]>;
}

const MAX_QUESTIONS = 3;

/** 文に出てくる数値（SpO2 や cmH2O の 2 は用語の一部なので除く） */
const numbers = (s: string) => (s.normalize('NFKC').replace(/(?:Sp|Pa|Fi|Et)?C?O2|H2O/gi, ' ').match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

/** AI の文のうち、1 文の問いかけで、渡した文に無い数値を含まないものだけを残す（AI に数値を作らせない） */
export function usableQuestions(raw: unknown, prompt: string): string[] {
  const known = new Set(numbers(prompt));
  return (Array.isArray(raw) ? raw : [])
    .filter((q): q is string => typeof q === 'string')
    .map((q) => q.trim())
    .filter((q) => /^[^。]*[?？]$/.test(q) && numbers(q).every((n) => known.has(n)))
    .slice(0, MAX_QUESTIONS);
}
