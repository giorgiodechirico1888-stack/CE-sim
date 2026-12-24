import { attach } from '../core/simulation';
import { loadRegistries } from '../core/registry/load';
import { validateRegistries } from '../core/registry/validate';
import anesthesia, { DEFAULT_ANESTHESIA_SETTINGS, type AnesthesiaState } from '../devices/anesthesia/engine';
import { mountAnesthesiaPanel } from '../devices/anesthesia/ui/panel';
import monitor, { DEFAULT_MONITOR_SETTINGS } from '../devices/monitor/engine';
import { mountMonitorPanel } from '../devices/monitor/ui/panel';
import type { PatientState } from '../core/patient/types';
import ventilator, { DEFAULT_SETTINGS, type VentState } from '../devices/ventilator/engine';
import { mountVentilatorPanel } from '../devices/ventilator/ui/panel';
import { mountBedPanel, type Airway } from './bedPanel';
import { mountScenarioPanel, type RunnableScenario } from './scenarioPanel';
import { Session } from './session';
import { el } from './widgets';

// レジストリの内容と検証結果、同じ患者につないだ人工呼吸器とモニタのパネルを表示するシェル
const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('#app が見つからない');
const reg = loadRegistries();
const errors = validateRegistries(reg);

const row = (cells: string[]) => {
  const tr = document.createElement('tr');
  for (const c of cells) tr.append(Object.assign(document.createElement('td'), { textContent: c }));
  return tr;
};

const table = (title: string, head: string[], rows: string[][]) => {
  const thead = el('tr', {}, ...head.map((c) => el('th', { textContent: c })));
  return el('div', {}, el('h3', { textContent: title }), el('table', {}, thead, ...rows.map(row)));
};

if (errors.length) {
  const ul = Object.assign(document.createElement('ul'), { className: 'error', role: 'alert' });
  for (const e of errors) ul.append(Object.assign(document.createElement('li'), { textContent: e }));
  app.prepend(ul);
}

// 気道を担当する機器は同時に 1 台（manifest の exclusiveGroup: airway）。学生がどちらかを選ぶ
const AIRWAYS = {
  ventilator: {
    airway: { id: 'ventilator', name: '人工呼吸器', vent: (s: unknown) => s as VentState } satisfies Airway,
    attach: (patient: PatientState) => attach(ventilator, patient, DEFAULT_SETTINGS),
    settings: DEFAULT_SETTINGS as object,
    mount: mountVentilatorPanel,
  },
  anesthesia: {
    airway: { id: 'anesthesia', name: '麻酔器', vent: (s: unknown) => (s as AnesthesiaState).vent } satisfies Airway,
    attach: (patient: PatientState) => attach(anesthesia, patient, DEFAULT_ANESTHESIA_SETTINGS),
    settings: DEFAULT_ANESTHESIA_SETTINGS as object,
    mount: mountAnesthesiaPanel,
  },
} as const;
type AirwayId = keyof typeof AIRWAYS;

const box = (id: string, className: string) => el('section', { id, className });
// レジストリの検証に通らないシナリオは実行させない
const allScenarios = errors.length ? [] : reg.scenarios.map((s) => reg.scenarioFiles[s.file] as RunnableScenario);

const airwaySel = el('select', { id: 'airway-select' },
  el('option', { value: 'ventilator', textContent: '人工呼吸器' }), el('option', { value: 'anesthesia', textContent: '麻酔器' }));
const airwayRow = el('section', { id: 'airway', className: 'card' },
  el('label', { className: 'vent-field' }, el('span', { textContent: '気道の機器（同時に 1 台）' }), airwaySel));
const view = el('div', { id: 'view' });
const airwayNote = el('p', { className: 'note', id: 'airway-note' });
airwayNote.setAttribute('role', 'status');
airwayRow.append(airwayNote);
app.append(airwayRow, view);
let stopCurrent: (() => void) | null = null;

/** 選んだ気道の機器で画面を組み立て直す。Session ごと作り直すので、前の演習は終わる */
function mountApp(id: AirwayId) {
  const kind = AIRWAYS[id];
  const session = new Session('adult-normal', (patient) => [
    kind.attach(patient),
    attach(monitor, patient, DEFAULT_MONITOR_SETTINGS),
  ], ({ patient: { circulation: c, gasExchange: g }, devices }) => {
    const v = kind.airway.vent(devices.find((d) => d.module.id === id)?.state);
    return {
      'circulation.hrBpm': c.hrBpm, 'circulation.sbpMmHg': c.sbpMmHg, 'circulation.dbpMmHg': c.dbpMmHg,
      'gasExchange.spo2Pct': g.spo2Pct, 'gasExchange.etco2MmHg': g.etco2MmHg, 'gasExchange.paco2MmHg': g.paco2MmHg,
      // 吸気ホールドで測ったかどうかによらず、直前の呼吸の計算上のプラトー圧を使う
      [`${id}.pplatCmH2O`]: v.circuitOpen ? null : v.last?.PplatTrue ?? null,
    };
  });
  const scenarioRoot = box('scenario', 'card'), bed = box('bed', 'card'), monitorRoot = box('monitor', 'device'), deviceRoot = box(id, 'device');
  view.replaceChildren(scenarioRoot, bed, el('div', { className: 'devices' }, monitorRoot, deviceRoot));
  // つないでいない機器を要求するシナリオは選ばせない（気道の機器は同時に 1 台しか使えない）
  const needs = new Map(reg.scenarios.map((x) => [x.id, x.requires]));
  const scenarios = allScenarios.filter((s) => (needs.get(s.id) ?? ['（レジストリに無い）']).every((d) => d === id || d === 'monitor'));
  mountScenarioPanel(scenarioRoot, session, scenarios, { [id]: kind.settings, monitor: DEFAULT_MONITOR_SETTINGS });
  mountBedPanel(bed, session, kind.airway);
  mountMonitorPanel(monitorRoot, session);
  kind.mount(deviceRoot, session, bed);
  // 前の Session を止めてから始める（止めないと計算も記録も二重に走り続ける）
  stopCurrent?.();
  stopCurrent = session.start();
  // シナリオの実行中に切り替えると、採点も記録も途中で消える
  const watch = () => {
    airwaySel.disabled = session.inScenario;
    airwayNote.textContent = session.inScenario ? 'シナリオの実行中は気道の機器を変えられません。' : '';
  };
  session.panels.push({ onTick: () => undefined, onRestart: watch, onFrame: watch });
}
airwaySel.addEventListener('change', () => {
  mountApp(airwaySel.value as AirwayId);
  airwayNote.textContent = `${AIRWAYS[airwaySel.value as AirwayId].airway.name}の画面に切り替えました。演習は最初から始まります。`;
});
mountApp('ventilator');
app.append(el('details', { id: 'about', className: 'card' }, el('summary', { textContent: 'このシステムの機器とシナリオの一覧' }),
  table('機器', ['ID', '状態', '移植元'], reg.devices.map((d) => [d.id, d.enabled ? '有効' : '準備中', (reg.manifests[d.manifest] as { origin?: string } | undefined)?.origin ?? '—'])),
  table('シナリオ', ['ID', '必要な機器', '承認状態'], reg.scenarios.map((x) => [x.id, x.requires.join(', '), x.status]))));
