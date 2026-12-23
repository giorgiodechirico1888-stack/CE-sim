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
  b.addEventListener('click', () => { session.acknowledge(id); });
  return b;
};

export const alarmList = (id: string) => {
  const list = el('ul', { className: 'vent-alarms', id });
  list.setAttribute('role', 'status');
  list.setAttribute('aria-live', 'polite');
  return list;
};

const WINDOW_S = 10;
const SAMPLES = (WINDOW_S * 1000) / TICK_MS;
export interface Trace { label: string; min: number; max: number; color: string }

/** 直近 10 秒の波形。段ごとに 1 本ずつ描く */
export function waveCanvas(id: string, ariaLabel: string, traces: Trace[], ink = { text: '#333', zero: '#ccc' }) {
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
      const w = canvas.width, h = canvas.height / traces.length;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      traces.forEach((t, row) => {
        const d = data[row] ?? new Float32Array(SAMPLES);
        // 既定の目盛を超えたら整数倍に広げる（頭が切れるとプラトーに見えるため）
        let peak = 0;
        for (const v of d) if (Math.abs(v) > peak) peak = Math.abs(v);
        const k = Math.max(1, Math.ceil(peak / t.max)), min = t.min * k, max = t.max * k;
        const y0 = row * h, y = (v: number) => y0 + h - ((Math.max(min, v) - min) / (max - min)) * h;
        ctx.strokeStyle = ink.zero; ctx.beginPath(); ctx.moveTo(0, y(0)); ctx.lineTo(w, y(0)); ctx.stroke();
        ctx.fillStyle = ink.text; ctx.fillText(`${t.label}（${min}〜${max}）`, 4, y0 + 12);
        ctx.strokeStyle = t.color; ctx.beginPath();
        for (let j = 0; j < SAMPLES; j++) {
          const v = d[(i + j) % SAMPLES] ?? NaN;
          if (!Number.isNaN(v)) ctx.lineTo((j / SAMPLES) * w, y(v)); // 最初の lineTo は始点になる
        }
        ctx.stroke();
      });
    },
  };
}
