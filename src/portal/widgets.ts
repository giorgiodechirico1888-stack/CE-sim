import { TICK_MS } from '../core/clock/clock';
import type { Session } from './session';

/** 機器パネルで共通の表示部品 */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

export const fmt = (v: number | null | undefined, d = 0) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : v.toFixed(d));

/** 毎フレーム作り直すと読み上げが鳴り続けるので、内容が変わったときだけ差し替える */
const shown = new WeakMap<HTMLElement, string>();
export function update(box: HTMLElement, key: string, build: () => Node[]): void {
  if (shown.get(box) === key) return;
  shown.set(box, key);
  box.replaceChildren(...build());
}

const PRIORITY_ORDER = { high: 0, medium: 1, low: 2, info: 3 } as const;
export function drawAlarms(list: HTMLElement, session: Session, id: string): void {
  const acked = (code: string) => session.acked.has(`${id}:${code}`);
  const alarms = [...session.slot(id).alarms].sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]);
  update(list, alarms.map((a) => a.code + String(acked(a.code))).join(), () => (alarms.length
    ? alarms.map((a) => el('li', { className: `alarm-${a.priority}${acked(a.code) ? ' acked' : ''}`, textContent: a.label }))
    : [el('li', { textContent: 'アラームなし' })]));
}

/** アラームの確認（認知したことを示す）。表示と記録だけで、アラームは止めない */
export const ackButton = (session: Session, id: string, label: string) => {
  const b = el('button', { type: 'button', textContent: label });
  b.className = 'key-ack';
  b.addEventListener('click', () => {
    if (session.slot(id).alarms.some((a) => !session.acked.has(`${id}:${a.code}`))) session.note(`${label.replace('を確認', '')}を確認しました`);
    session.acknowledge(id);
  });
  return b;
};

/** 数値の枠に付ける印。その値が原因のアラームのうち、いちばん優先度の高いもの */
export function alarmClass(session: Session, id: string, codes: string[]): string {
  const hit = session.slot(id).alarms.filter((a) => codes.includes(a.code)).sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority])[0];
  // 確認したら点滅を止め、枠と色は残す
  return hit ? `in-alarm-${hit.priority}${session.acked.has(`${id}:${hit.code}`) ? ' acked' : ''}` : '';
}
/** 枠の印が変わったかを見分けるための文字列 */
export const alarmKey = (session: Session, id: string) => session.slot(id).alarms.map((a) => a.code + String(session.acked.has(`${id}:${a.code}`))).join();

/** 限界と比べる値の表示。四捨五入で限界と同じに見えるときは桁を増やす（3.96 を「4.0（下限 4）」としない） */
export function fmtNear(v: number | null | undefined, limit: number, d = 0): string {
  let n = d;
  while (typeof v === 'number' && v !== limit && n < 3 && Number(v.toFixed(n)) === limit) n++;
  return fmt(v, n);
}

export const alarmList = (id: string) => {
  const list = el('ul', { className: 'vent-alarms', id });
  list.setAttribute('role', 'status');
  list.setAttribute('aria-live', 'polite');
  return list;
};

const WINDOW_S = 10;
const SAMPLES = (WINDOW_S * 1000) / TICK_MS;
const SWEEP_GAP = 60; // 書き込み位置の先に空ける幅（0.3 秒分）
export interface Trace { label: string; min: number; max: number; color: string }

/** 直近 10 秒の波形。実機と同じく、左から右へ上書きしていく。段ごとに 1 本ずつ描く */
export function waveCanvas(id: string, ariaLabel: string, traces: Trace[], ink = { text: '#dbe4f0', zero: '#33415a' }) {
  const canvas = el('canvas', { width: 720, height: 120 * traces.length, id, className: 'waves' });
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', ariaLabel);
  const ctx = canvas.getContext('2d');
  const data = traces.map(() => new Float32Array(SAMPLES).fill(NaN)); // NaN = 未記録（0 で描くと平坦な波形に見える）
  let i = 0;
  return {
    canvas,
    clear: () => { for (const d of data) d.fill(NaN); i = 0; },
    push: (...values: number[]) => {
      data.forEach((d, row) => { d[i] = values[row] ?? 0; });
      i = (i + 1) % SAMPLES;
    },
    draw: () => {
      if (!ctx) return;
      const w = canvas.clientWidth, full = canvas.clientHeight, dpr = devicePixelRatio || 1;
      if (!w || !full) return;
      // 表示の大きさに合わせて描き、文字や線が伸びないようにする
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(full * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(full * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const h = full / traces.length;
      ctx.clearRect(0, 0, w, full);
      ctx.font = '11px system-ui, sans-serif';
      traces.forEach((t, row) => {
        const d = data[row] ?? new Float32Array(SAMPLES);
        // 既定の目盛を超えたら整数倍に広げる（頭が切れるとプラトーに見えるため）
        let peak = 0;
        for (const v of d) if (Math.abs(v) > peak) peak = Math.abs(v);
        const k = Math.max(1, Math.ceil(peak / t.max)), min = t.min * k, max = t.max * k;
        const y0 = row * h, y = (v: number) => y0 + h - ((Math.max(min, v) - min) / (max - min)) * h;
        ctx.lineWidth = 1; ctx.strokeStyle = ink.zero; ctx.beginPath(); ctx.moveTo(0, y(0)); ctx.lineTo(w, y(0)); ctx.stroke();
        ctx.fillStyle = ink.text; ctx.fillText(`${t.label}（${min}〜${max}）`, 4, y0 + 12);
        ctx.lineWidth = 1.6; ctx.strokeStyle = t.color; ctx.beginPath();
        let pen = false;
        for (let j = 0; j < SAMPLES; j++) {
          const v = d[j] ?? NaN, x = (j / SAMPLES) * w;
          if (Number.isNaN(v) || (j - i + SAMPLES) % SAMPLES < SWEEP_GAP) { pen = false; continue; }
          if (pen) ctx.lineTo(x, y(v)); else ctx.moveTo(x, y(v));
          pen = true;
        }
        ctx.stroke();
      });
    },
  };
}
