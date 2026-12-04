import { loadRegistries } from '../core/registry/load';
import { validateRegistries } from '../core/registry/validate';

// Phase 0: レジストリの内容と検証結果を表示するだけのシェル
const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('#app が見つからない');
const reg = loadRegistries();
const errors = validateRegistries(reg);

const row = (cells: string[]) => {
  const tr = document.createElement('tr');
  for (const c of cells) tr.append(Object.assign(document.createElement('td'), { textContent: c }));
  return tr;
};

const section = (title: string, head: string[], rows: string[][]) => {
  const h = Object.assign(document.createElement('h2'), { textContent: title });
  const table = document.createElement('table');
  const thead = document.createElement('tr');
  for (const c of head) thead.append(Object.assign(document.createElement('th'), { textContent: c }));
  table.append(thead, ...rows.map(row));
  app.append(h, table);
};

section('機器', ['ID', '状態', '移植元'], reg.devices.map((d) => [
  d.id,
  d.enabled ? '有効' : '準備中',
  (reg.manifests[d.manifest] as { origin?: string } | undefined)?.origin ?? '—',
]));

section('シナリオ', ['ID', '必要な機器', '承認状態'], reg.scenarios.map((s) => [s.id, s.requires.join(', '), s.status]));

if (errors.length) {
  const ul = Object.assign(document.createElement('ul'), { className: 'error', role: 'alert' });
  for (const e of errors) ul.append(Object.assign(document.createElement('li'), { textContent: e }));
  app.prepend(ul);
}
