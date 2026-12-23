import type { Session } from '../../../portal/session';
import { ackButton, alarmClass, alarmKey, alarmList, drawAlarms, el, fmt, fmtNear, update, waveCanvas } from '../../../portal/widgets';
import { monitorNumerics, type LimitKey, type MonitorSettings, type MonitorState } from '../engine';

/** 生体情報モニタの画面（Phase 3b）。共通患者の表示とアラーム上下限の設定だけを行う（計算はエンジン） */
const LIMITS: [LimitKey, string, number][] = [
  ['hr', '心拍数 [/min]', 1], ['spo2', 'SpO2 [%]', 1], ['abpSys', '収縮期血圧 [mmHg]', 1],
  ['rr', '呼吸数 [/min]', 1], ['etco2', 'EtCO2 [mmHg]', 1], ['temp', '体温 [℃]', 0.1],
];
const CODES: Record<LimitKey, string[]> = {
  hr: ['HR_LOW', 'HR_HIGH', 'ASYSTOLE', 'PAUSE'], spo2: ['SPO2_LOW', 'SPO2_HIGH', 'SPO2_CRITICAL'], abpSys: ['ABP_SYS_LOW', 'ABP_SYS_HIGH'],
  rr: ['RR_LOW', 'RR_HIGH', 'APNEA'], etco2: ['ETCO2_LOW', 'ETCO2_HIGH', 'CO2_ABSENT'], temp: ['TEMP_LOW', 'TEMP_HIGH'],
};
const COLOR = { ecg: '#4ade80', abp: '#f87171', pleth: '#22d3ee', co2: '#fde047', plain: '#e5e7eb' };

export function mountMonitorPanel(root: HTMLElement, session: Session): void {
  const settings = () => session.slot('monitor').settings as MonitorSettings;
  const waves = waveCanvas('mon-waves', '心電図・動脈圧・脈波・CO2 の波形（直近 10 秒）', [
    { label: 'ECG II [mV]', min: -0.5, max: 1.5, color: COLOR.ecg },
    { label: 'ART [mmHg]', min: 0, max: 200, color: COLOR.abp },
    { label: 'Pleth', min: -0.2, max: 1.5, color: COLOR.pleth },
    { label: 'CO2 [mmHg]', min: 0, max: 60, color: COLOR.co2 },
  ]);
  const tiles = el('dl', { className: 'mon-tiles', id: 'mon-numerics' });
  const alarms = alarmList('mon-alarms');

  const inputs = LIMITS.map(([key, label, step]) => {
    const l = settings().limits[key];
    const num = (which: 'low' | 'high', name: string) => {
      const input = el('input', { type: 'number', step: String(step), value: String(l[which]) });
      input.setAttribute('aria-label', `${label} ${name}`);
      return input;
    };
    const on = el('input', { type: 'checkbox', checked: l.on !== false });
    on.setAttribute('aria-label', `${label} アラームを使う`);
    return { key, label, low: num('low', '下限'), high: num('high', '上限'), on };
  });
  const errors = el('ul', { className: 'error', id: 'mon-errors' });
  const apply = el('button', { type: 'button', textContent: 'アラーム設定を適用' });
  apply.addEventListener('click', () => {
    const limits = Object.fromEntries(inputs.map((i) => [i.key, { low: i.low.valueAsNumber, high: i.high.valueAsNumber, on: i.on.checked }])) as MonitorSettings['limits'];
    try {
      session.changeSettings<MonitorSettings>('monitor', (s) => ({ ...s, limits }));
      session.note('モニタのアラーム設定を適用しました');
      errors.replaceChildren();
      errors.removeAttribute('role');
    } catch (e) {
      // 検証エラーは「設定が不正: a; b」の形（Core の setDeviceSettings）
      const msg = e instanceof Error ? e.message : String(e);
      errors.setAttribute('role', 'alert');
      errors.replaceChildren(...msg.replace(/^[^:]*:\s*/, '').split(/;\s*/).map((m) => el('li', {
        textContent: m.replace(/^(\w+):/, (all, k: string) => { const i = inputs.find((x) => x.key === k); return i ? `${i.label}:` : all; }),
      })));
    }
  });
  const head = el('tr', {}, ...['項目', '下限', '上限', '使う'].map((t) => el('th', { textContent: t, scope: 'col' })));
  const rows = inputs.map((i) => el('tr', {}, el('th', { textContent: i.label, scope: 'row' }), ...[i.low, i.high, i.on].map((x) => el('td', {}, x))));

  root.append(
    el('div', { className: 'device-head' }, el('h2', { textContent: '生体情報モニタ' }), ackButton(session, 'monitor', 'モニタのアラームを確認')),
    el('div', { className: 'screen mon-screen' }, alarms, el('div', { className: 'wave-box' }, waves.canvas), tiles),
    el('details', { className: 'mon-limits' },
      el('summary', { textContent: 'アラームの上下限' }),
      el('table', {}, head, ...rows), apply, errors,
      el('p', { className: 'note' }, el('small', { className: 'spec-todo', textContent: '要確認' }),
        ' 既定の上下限と、下の固定の条件・優先度は、専門家の確認待ちです。動脈圧は収縮期で判定します。心静止、SpO2 85% 未満、無呼吸 20 秒、CO2 検出なし、ポーズは、「使う」を外しても鳴ります。'),
    ),
    el('details', {}, el('summary', { textContent: 'モニタの表示についての注意' }),
      el('p', { className: 'note', textContent: '洞調律だけを表示します。波形の形は教育用で、専門家の確認待ちです。呼吸数は気道の流量から数えるため、人工呼吸器の回路を外すと、自発呼吸があっても、最後の吸気から 20 秒で無呼吸になります。それまでは外す前の呼吸数が残ります。無呼吸が出ると「CO2 検出なし」の表示は消えますが、CO2 が戻ったという意味ではありません。モニタの値は数秒遅れて変わるため、人工呼吸器の表示と一時的に食い違い、再接続の直後は CO2 のアラームが短く出ることがあります。' })),
  );

  const tile = (key: LimitKey, label: string, value: string, unit: string, color: string) => {
    const dd = el('dd', {}, el('span', { className: 'mon-value', textContent: value }), ` ${unit}`);
    // 適用済みの上下限を数値の横に出す。止めているのに「アラームなし」とだけ見えるのを防ぐ
    const l = settings().limits[key];
    const limit = el('dd', { className: 'mon-limit', textContent: l.on === false ? '上下限アラーム停止中' : `${l.low}–${l.high}` });
    const box = el('div', { className: `${key === 'abpSys' ? 'wide ' : ''}${alarmClass(session, 'monitor', CODES[key])}` }, el('dt', { textContent: label }), dd, limit);
    box.style.color = color;
    return box;
  };

  // どの値が、どの限界を超えたのかを文で示す
  session.explain.set('monitor', (code) => {
    const key = LIMITS.find(([k]) => CODES[k].includes(code))?.[0];
    if (!key) return '';
    const n = monitorNumerics(session.slot('monitor').state as MonitorState), l = settings().limits[key];
    if (code === 'APNEA') return '呼吸が検出されません';
    if (code === 'CO2_ABSENT') return '呼気の CO2 が検出されません';
    if (code === 'ASYSTOLE' || code === 'PAUSE') return '心拍が検出されません';
    const lim = code === 'SPO2_CRITICAL' ? NaN : code.endsWith('_LOW') ? l.low : l.high;
    const now = { hr: `心拍数 ${fmtNear(n.hrBpm, lim)} /min`, spo2: `SpO2 ${fmtNear(n.spo2Pct, lim)} %`, abpSys: `収縮期血圧 ${fmtNear(n.abpSys, lim)} mmHg`, rr: `呼吸数 ${fmtNear(n.rrPerMin, lim)} /min`, etco2: `EtCO2 ${fmtNear(n.etco2MmHg, lim)} mmHg`, temp: `体温 ${fmtNear(n.tempC, lim, 1)} ℃` }[key];
    return code === 'SPO2_CRITICAL' ? `いま ${now}（緊急の限界を下回っています）` : `いま ${now}（${code.endsWith('_LOW') ? `下限 ${l.low}` : `上限 ${l.high}`}）`;
  });

  session.panels.push({
    onRestart: () => {
      waves.clear();
      for (const i of inputs) {
        const l = settings().limits[i.key];
        i.low.value = String(l.low); i.high.value = String(l.high); i.on.checked = l.on !== false;
      }
      errors.replaceChildren();
      errors.removeAttribute('role');
    },
    onTick: () => {
      const { ecgMv, abpMmHg, pleth, co2MmHg } = (session.slot('monitor').state as MonitorState).sample;
      waves.push(ecgMv, abpMmHg, pleth, co2MmHg);
    },
    onFrame: () => {
      waves.draw();
      const slot = session.slot('monitor'), n = monitorNumerics(slot.state as MonitorState);
      const items: [LimitKey, string, string, string, string][] = [
        ['hr', '心拍数', fmt(n.hrBpm), '/min', COLOR.ecg], ['spo2', 'SpO2', fmt(n.spo2Pct), '%', COLOR.pleth],
        ['abpSys', '動脈圧', `${fmt(n.abpSys)}/${fmt(n.abpDia)} (${fmt(n.abpMean)})`, 'mmHg', COLOR.abp],
        ['rr', '呼吸数', fmt(n.rrPerMin), '/min', COLOR.plain], ['etco2', 'EtCO2', fmt(n.etco2MmHg), 'mmHg', COLOR.co2], ['temp', '体温', fmt(n.tempC, 1), '℃', COLOR.plain],
      ];
      update(tiles, items.join() + JSON.stringify(settings().limits) + alarmKey(session, 'monitor'), () => items.map((i) => tile(...i)));
      drawAlarms(alarms, session, 'monitor');
    },
  });
}
