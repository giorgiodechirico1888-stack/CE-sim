import type { LearningEvent } from '../core/bus/eventBus';

/**
 * 学習ログの保存先（端末のブラウザ内の IndexedDB だけ。外部へは送らない）。
 * shortcut: ストアは events 1 つ。実行の一覧はイベントから組み立てる。件数が増えて遅くなったら sessions ストアを足す
 */
const STORE = 'events';
/** 書き込みの確定（容量不足などは確定の時点で失敗する）まで待つ */
const done = <T>(r: IDBRequest<T>) => new Promise<T>((ok, ng) => {
  const tx = r.transaction, fail = () => { ng(tx?.error ?? r.error ?? new Error('IndexedDB エラー')); };
  if (!tx) { fail(); return; }
  tx.oncomplete = () => { ok(r.result); };
  tx.onabort = fail;
  tx.onerror = fail;
});

export class LogStore {
  private db: Promise<IDBDatabase> | null = null;
  private pending: Promise<unknown> = Promise.resolve();
  constructor(private onError: (e: unknown) => void) {}

  private async store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    this.db ??= new Promise((ok, ng) => {
      const r = indexedDB.open('ce-sim', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore(STORE, { keyPath: ['sessionId', 'seq'] }).createIndex('anonId', 'actor.anonId'); };
      r.onsuccess = () => { ok(r.result); };
      r.onerror = () => { ng(r.error ?? new Error('IndexedDB を開けない')); };
    });
    const db = await this.db.catch((e: unknown) => { this.db = null; throw e; }); // 次の操作で開き直せるようにする
    return db.transaction(STORE, mode).objectStore(STORE);
  }

  /** 発行順に 1 件ずつ書く。失敗しても演習は止めず、onError で知らせる */
  add(e: LearningEvent): void {
    this.pending = this.pending.then(async () => done((await this.store('readwrite')).add(e))).catch(this.onError);
  }

  /** 書き込み待ちが終わってから、その ID のイベントを実行・発行順に返す */
  async events(anonId: string): Promise<LearningEvent[]> {
    await this.pending;
    return done((await this.store('readonly')).index('anonId').getAll(anonId) as IDBRequest<LearningEvent[]>);
  }

  async clear(): Promise<void> {
    await this.pending;
    await done((await this.store('readwrite')).clear());
  }
}

/** 表計算ソフトで開くための CSV。payload は JSON のまま 1 列に入れる */
export function toCsv(events: LearningEvent[]): string {
  const cell = (v: unknown) => `"${String(v).replace(/"/g, '""')}"`;
  const head = ['anonId', 'sessionId', 'seq', 'tsRelMs', 'scenarioId', 'scenarioVersion', 'eventType', 'payload'];
  const rows = events.map((e) => [e.actor.anonId, e.sessionId, e.seq, e.tsRelMs, e.context.scenarioId, e.context.scenarioVersion, e.eventType, JSON.stringify(e.payload)]);
  return '\uFEFF' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n'); // BOM は Excel の文字化け対策
}
