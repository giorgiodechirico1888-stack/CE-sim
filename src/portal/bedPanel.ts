import type { Alarm } from '../core/device';
import type { MonitorSettings } from '../devices/monitor/engine';
import type { VentState } from '../devices/ventilator/engine';
import type { Session } from './session';
import { el, fmt, update } from './widgets';

/** ベッドサイドの絵。どの機器が患者のどこにつながり、どちらでアラームが出ているかを示す（固定の図で、外からの文字は入れない） */
const SCENE = `<svg viewBox="0 0 320 250" role="img" aria-label="患者と機器のつながり">
  <rect x="0" y="0" width="320" height="250" rx="10" fill="#e6eef4"/><rect x="0" y="205" width="320" height="45" fill="#cfd9e1"/>
  <g id="scene-monitor"><rect x="176" y="14" width="104" height="58" rx="6" fill="#334155"/><rect x="183" y="21" width="90" height="38" rx="2" fill="#0b1220"/>
    <polyline points="187,42 200,42 204,30 208,50 212,42 232,42 236,30 240,50 244,42 268,42" fill="none" stroke="#4ade80" stroke-width="2"/>
    <rect x="224" y="72" width="8" height="26" fill="#94a3b8"/><circle class="lamp" cx="266" cy="65" r="4"/></g>
  <text x="228" y="11" text-anchor="middle" class="scene-label">モニタ</text>
  <g id="scene-airway"><rect x="14" y="62" width="66" height="106" rx="6" fill="#64748b"/><rect x="21" y="69" width="52" height="40" rx="2" fill="#0b1220"/>
    <polyline points="24,102 32,102 40,80 44,102 54,102 62,80 66,102 70,102" fill="none" stroke="#fbbf24" stroke-width="2"/>
    <circle cx="47" cy="126" r="9" fill="#cbd5e1"/><circle class="lamp" cx="67" cy="118" r="4"/><rect x="22" y="168" width="50" height="34" fill="#475569"/><circle cx="28" cy="205" r="5" fill="#1e293b"/><circle cx="66" cy="205" r="5" fill="#1e293b"/></g>
  <text id="scene-airway-label" x="47" y="56" text-anchor="middle" class="scene-label">人工呼吸器</text>
  <rect x="96" y="172" width="214" height="16" rx="4" fill="#94a3b8"/><rect x="96" y="158" width="214" height="16" rx="6" fill="#fff"/><rect x="112" y="188" width="8" height="26" fill="#64748b"/><rect x="288" y="188" width="8" height="26" fill="#64748b"/>
  <rect x="100" y="146" width="48" height="16" rx="7" fill="#dbeafe"/><circle cx="130" cy="134" r="17" fill="#f2c9a5"/><path d="M113 131a17 17 0 0 1 30-9q-14-2-30 9z" fill="#374151"/>
  <g id="scene-chest"><path d="M146 160q2-28 34-29h56q58 2 66 29z" fill="#93c5fd"/></g>
  <path d="M190 134q8-34 20-38 14-4 18 2" fill="none" stroke="#334155" stroke-width="2"/>
  <g id="scene-tube-on" fill="none" stroke-width="5" stroke-linecap="round"><path d="M80 134q24-34 46-9" stroke="#38bdf8"/><path d="M80 146q22-28 46-15" stroke="#a5b4fc"/></g>
  <g id="scene-tube-off" fill="none" stroke-width="5" stroke-linecap="round"><path d="M80 134q16 6 12 44" stroke="#38bdf8"/><path d="M80 146q8 6 6 40" stroke="#a5b4fc"/></g>
</svg>`;
/** 気道を担当する機器（同時に 1 台。人工呼吸器か麻酔器） */
export interface Airway { id: string; name: string; vent: (state: unknown) => VentState }
const RANK = { high: 0, medium: 1, low: 2, info: 3 } as const;
const CHEST_ML_FOR_DOUBLE = 2500; // 絵の胸の動きの大きさ（見た目だけの値）
const time = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** 患者の様子、いま起きていること、直前の操作。計算はせず、スナップショットを読むだけ */
export function mountBedPanel(root: HTMLElement, session: Session, airway: Airway): void {
  const DEVICES = [['monitor', 'モニタ'], [airway.id, airway.name]] as const;
  const scene = el('div', { className: 'scene', innerHTML: SCENE });
  const part = (id: string) => scene.querySelector<SVGElement>(`#${id}`);
  const chest = part('scene-chest'), on = part('scene-tube-on'), off = part('scene-tube-off');
  const lamps = [['monitor', part('scene-monitor')], [airway.id, part('scene-airway')]] as const;
  const label = scene.querySelector('#scene-airway-label');
  if (label) label.textContent = airway.name;
  const state = el('p', { className: 'scene-state' }), now = el('ul', { id: 'now-list' }), done = el('ol', { id: 'action-list' });
  const values = el('dl', { id: 'patient-values' });
  root.append(
    el('h2', { textContent: '患者' }), scene, state,
    el('h3', { textContent: 'いま起きていること' }), now,
    el('h3', { textContent: '行った操作' }), done,
    el('h3', { textContent: '患者の値（モデルの計算値）' }), values,
  );

  session.panels.push({
    onTick: () => undefined,
    onRestart: () => undefined,
    onFrame: () => {
      const v = airway.vent(session.slot(airway.id).state), { gasExchange: g, circulation: c } = session.sim.patient;
      chest?.setAttribute('transform', `translate(0 160) scale(1 ${(1 + Math.max(0, v.circuitOpen ? 0 : v.volTrace) / CHEST_ML_FOR_DOUBLE).toFixed(3)}) translate(0 -160)`);
      if (on && off) { on.style.display = v.circuitOpen ? 'none' : ''; off.style.display = v.circuitOpen ? '' : 'none'; }
      const alarms = DEVICES.flatMap(([id, name]) => session.slot(id).alarms.map((a: Alarm) => ({ ...a, name, acked: session.acked.has(`${id}:${a.code}`), detail: session.explain.get(id)?.(a.code) ?? '' })))
        .sort((a, b) => RANK[a.priority] - RANK[b.priority]);
      for (const [id, lamp] of lamps) lamp?.setAttribute('data-alarm', session.slot(id).alarms.reduce<Alarm['priority'] | ''>((m, a) => (m === '' || RANK[a.priority] < RANK[m] ? a.priority : m), ''));
      state.textContent = v.circuitOpen ? '回路が外れています。換気されていません。' : `${airway.name}につながっています。`;
      const stopped = Object.values((session.slot('monitor').settings as MonitorSettings).limits).some((l) => l.on === false);
      update(now, JSON.stringify([alarms, stopped]), () => (alarms.length
        ? alarms.map((a) => el('li', { className: `now-${a.priority}` }, el('strong', { textContent: `${a.label}${a.acked ? '（確認済み）' : ''}` }), el('span', { textContent: `${a.name}${a.detail ? `: ${a.detail}` : ''}` })))
        : [el('li', { className: 'now-none', textContent: `アラームは出ていません。${stopped ? '（モニタの上下限アラームを止めている項目があります）' : ''}` })]));
      update(done, JSON.stringify(session.notes), () => (session.notes.length
        ? session.notes.map((n) => el('li', {}, el('time', { textContent: time(n.tMs) }), ` ${n.text}`))
        : [el('li', { className: 'now-none', textContent: 'まだありません。' })]));
      const items: [string, string][] = [['SpO2（患者）', `${fmt(g.spo2Pct)} %`], ['PaCO2（患者）', `${fmt(g.paco2MmHg)} mmHg`], ['血圧（患者）', `${fmt(c.sbpMmHg)}/${fmt(c.dbpMmHg)} mmHg`]];
      update(values, items.join(), () => items.map(([k, x]) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: x }))));
    },
  });
}
