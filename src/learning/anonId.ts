/** 端末内で乱数から作る匿名 ID（例 S-7F3K-Q2）。氏名や学籍番号とは結びつけない */
export const ANON_ID_KEY = 'ce-sim.anonId';
const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 読み違えやすい I・O・0・1 を除いた 32 文字

export const randomChars = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => CHARS[b % CHARS.length]).join('');

export function newAnonId(): string {
  const id = `S-${randomChars(4)}-${randomChars(2)}`;
  try { localStorage.setItem(ANON_ID_KEY, id); } catch { /* 保存できない設定のブラウザでは、開いている間だけの ID になる */ }
  return id;
}

export function currentAnonId(): string {
  let id: string | null = null;
  try { id = localStorage.getItem(ANON_ID_KEY); } catch { /* 同上 */ }
  return id && /^S-[A-Z0-9]{4}-[A-Z0-9]{2}$/.test(id) ? id : newAnonId();
}
