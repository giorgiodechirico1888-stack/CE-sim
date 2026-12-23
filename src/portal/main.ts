import { attach } from '../core/simulation';
import { loadRegistries } from '../core/registry/load';
import { validateRegistries } from '../core/registry/validate';
import monitor, { DEFAULT_MONITOR_SETTINGS } from '../devices/monitor/engine';
import { mountMonitorPanel } from '../devices/monitor/ui/panel';
import ventilator, { DEFAULT_SETTINGS, type VentState } from '../devices/ventilator/engine';
import { mountVentilatorPanel } from '../devices/ventilator/ui/panel';
import { mountBedPanel } from './bedPanel';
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

// shortcut: 接続する機器は固定。シナリオが機器を選ぶ段階（Phase 4）でレジストリから組み立てる
const session = new Session('adult-normal', (patient) => [
  attach(ventilator, patient, DEFAULT_SETTINGS),
  attach(monitor, patient, DEFAULT_MONITOR_SETTINGS),
], ({ patient: { circulation: c, gasExchange: g }, devices }) => {
  const v = devices.find((d) => d.module.id === 'ventilator')?.state as VentState;
  return {
    'circulation.hrBpm': c.hrBpm, 'circulation.sbpMmHg': c.sbpMmHg, 'circulation.dbpMmHg': c.dbpMmHg,
    'gasExchange.spo2Pct': g.spo2Pct, 'gasExchange.etco2MmHg': g.etco2MmHg, 'gasExchange.paco2MmHg': g.paco2MmHg,
    // 吸気ホールドで測ったかどうかによらず、直前の呼吸の計算上のプラトー圧を使う
    'ventilator.pplatCmH2O': v.circuitOpen ? null : v.last?.PplatTrue ?? null,
  };
});
const box = (id: string, className: string) => el('section', { id, className });
const scenarioRoot = box('scenario', 'card'), bed = box('bed', 'card'), monitorRoot = box('monitor', 'device'), ventRoot = box('ventilator', 'device');
app.append(scenarioRoot, bed, el('div', { className: 'devices' }, monitorRoot, ventRoot));
// レジストリの検証に通らないシナリオは実行させない
const scenarios = errors.length ? [] : reg.scenarios.map((s) => reg.scenarioFiles[s.file] as RunnableScenario);
mountScenarioPanel(scenarioRoot, session, scenarios, { ventilator: DEFAULT_SETTINGS, monitor: DEFAULT_MONITOR_SETTINGS });
mountBedPanel(bed, session);
mountMonitorPanel(monitorRoot, session);
mountVentilatorPanel(ventRoot, session, bed);
app.append(el('details', { id: 'about', className: 'card' }, el('summary', { textContent: 'このシステムの機器とシナリオの一覧' }),
  table('機器', ['ID', '状態', '移植元'], reg.devices.map((d) => [d.id, d.enabled ? '有効' : '準備中', (reg.manifests[d.manifest] as { origin?: string } | undefined)?.origin ?? '—'])),
  table('シナリオ', ['ID', '必要な機器', '承認状態'], reg.scenarios.map((x) => [x.id, x.requires.join(', '), x.status]))));
session.start();
