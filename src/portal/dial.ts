import { el } from './widgets';

const DEG_PER_STEP = 15;
const PRESS_PX = 4; // これより動いたら「押した」とは扱わない
const DEAD_PX = 10; // 中心の近くは、わずかな動きで角度が大きく変わるので使わない

export interface DialTarget { label: string; unit: string; value: number; min: number; max: number; step: number }

/**
 * 回転ダイヤル。回す（ドラッグ・ホイール・矢印キー）と値が変わり、押す（クリック・Enter）と確定する。
 * 値の範囲の正しさは確定時にエンジンが検査する。ここでは上下限で止めるだけ。
 */
export function dial(o: { onTurn: (value: number) => void; onPress: () => void; onCancel: () => void }) {
  const mark = el('span', { className: 'dial-mark' });
  const knob = el('div', { className: 'dial', tabIndex: 0 }, mark);
  knob.setAttribute('role', 'slider');
  let target: DialTarget | null = null, angle = 0;

  const turn = (steps: number) => {
    if (!target || !steps) return;
    const { value, min, max, step } = target;
    const from = Number.isFinite(value) ? value : min;
    // 刻みの倍数に揃える（下限 0.5 から上げたときに 1.5、2.5… とならないように）。toFixed は小数の誤差を消すため
    const grid = steps > 0 ? Math.floor(from / step + 1e-6) : Math.ceil(from / step - 1e-6);
    const next = Number(Math.min(max, Math.max(min, (grid + steps) * step)).toFixed(4));
    if (next === value) return;
    angle += steps * DEG_PER_STEP;
    mark.style.transform = `rotate(${angle}deg)`;
    o.onTurn(next);
  };
  knob.addEventListener('wheel', (e) => { if (!target || !e.deltaY) return; e.preventDefault(); turn(e.deltaY < 0 ? 1 : -1); }, { passive: false });
  knob.addEventListener('keydown', (e) => {
    const steps = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key];
    if (steps) turn(steps);
    else if (e.key === 'Enter' || e.key === ' ') { if (!e.repeat) o.onPress(); } // 押し続けで確定しない
    else if (e.key === 'Escape') o.onCancel();
    else return;
    e.preventDefault();
  });
  // 中心から見た角度の変化を足し合わせ、15° ごとに 1 目盛り進める
  let last: number | null = null, rest = 0, down: { x: number; y: number } | null = null, moved = false;
  /** 中心から見た角度。中心に近すぎれば null */
  const at = (e: PointerEvent) => {
    const r = knob.getBoundingClientRect(), x = e.clientX - r.left - r.width / 2, y = e.clientY - r.top - r.height / 2;
    return Math.hypot(x, y) < DEAD_PX ? null : (Math.atan2(y, x) * 180) / Math.PI;
  };
  knob.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    knob.setPointerCapture(e.pointerId);
    down = { x: e.clientX, y: e.clientY }; last = at(e); rest = 0; moved = false;
  });
  knob.addEventListener('pointermove', (e) => {
    if (!down || !e.isPrimary) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > PRESS_PX) moved = true;
    const a = at(e);
    if (a === null || last === null) { last = a; return; }
    if (!moved) return; // 動き始めの分は last に残し、次で数える
    rest += ((a - last + 540) % 360) - 180;
    last = a;
    const steps = Math.trunc(rest / DEG_PER_STEP);
    if (steps) { rest -= steps * DEG_PER_STEP; turn(steps); }
  });
  knob.addEventListener('pointerup', (e) => { if (!e.isPrimary || !down) return; down = null; if (!moved) o.onPress(); });
  knob.addEventListener('pointercancel', () => { down = null; });

  return {
    knob, turn,
    show: (t: DialTarget | null) => {
      target = t;
      knob.setAttribute('aria-disabled', String(!t));
      knob.setAttribute('aria-label', t ? `ダイヤル ${t.label.replace(/ ?\[.*$/, '')}` : 'ダイヤル（設定が選ばれていません）');
      knob.setAttribute('aria-valuetext', t ? `${Number.isFinite(t.value) ? t.value : '未入力'} ${t.unit}` : '');
      for (const [k, v] of [['min', t?.min ?? 0], ['max', t?.max ?? 0], ['now', t && Number.isFinite(t.value) ? t.value : t?.min ?? 0]] as const) knob.setAttribute(`aria-value${k}`, String(v));
    },
  };
}
