import { PATIENT_PRESETS } from '../../../core/patient/presets';
import type { PatientState } from '../../../core/patient/types';
import { setDeviceState } from '../../../core/simulation';
import type { Session } from '../../../portal/session';
import { ackButton, alarmClass, alarmKey, alarmList as makeAlarmList, drawAlarms, el, fmt, fmtNear, update, waveCanvas } from '../../../portal/widgets';
import { dial } from '../../../portal/dial';
import {
  LEAK_BREATHS, minuteStats, recentBreaths, releaseBackup, SETTING_RANGES,
  type Mode, type VentSettings, type VentState, type Wave,
} from '../engine';

/**
 * 人工呼吸器パネル（Phase 2b）。計算は Core/エンジン、ここは操作の受付と rAF での描画だけ（不変条件 5）。
 * 患者と時間の進行は Session（portal）が持ち、他の機器パネルと共有する。
 */

type NumKey = keyof typeof SETTING_RANGES;
type VcBy = VentSettings['vcBy'];
interface Field { key: NumKey; label: string; step: number; show?: (mode: Mode, vcBy: VcBy) => boolean }

// 用語は『臨床工学講座 呼吸療法装置』に合わせる
const VENT_FIELDS: Field[] = [
  { key: 'vtMl', label: '一回換気量 VT [mL]', step: 10, show: (m) => m === 'VCV' },
  { key: 'flowLpm', label: '吸気流量 [L/min]', step: 1, show: (m, by) => m === 'VCV' && by === 'flow' },
  { key: 'pinspCmH2O', label: '吸気圧 Pinsp [cmH2O]（大気圧基準）', step: 1, show: (m) => m !== 'VCV' },
  { key: 'psCmH2O', label: 'プレッシャーサポート PS [cmH2O]（PEEP 上）', step: 1, show: (m) => m === 'PSV' },
  { key: 'tiS', label: '吸気時間 Ti [s]', step: 0.05, show: (m, by) => m !== 'VCV' || by === 'Ti' },
  { key: 'eipS', label: '吸気終末休止 EIP [s]', step: 0.1, show: (m) => m === 'VCV' },
  { key: 'rrPerMin', label: '換気回数 f [/min]', step: 1 },
  { key: 'peepCmH2O', label: 'PEEP [cmH2O]', step: 1 },
  { key: 'fio2Pct', label: 'FiO2 [%]', step: 1 },
  { key: 'triggerLpm', label: 'トリガ感度（フロー）[L/min]', step: 0.1 },
  { key: 'riseS', label: '立ち上がり時間 [s]', step: 0.05, show: (m) => m !== 'VCV' },
  { key: 'esensPct', label: '呼気感度 [%PEF]', step: 1, show: (m) => m === 'PSV' },
];
const ALARM_FIELDS: Field[] = [
  { key: 'plimCmH2O', label: '気道内圧上限 [cmH2O]', step: 1 },
  { key: 'ploCmH2O', label: '気道内圧下限 [cmH2O]', step: 1 },
  { key: 'mvHiLpm', label: '分時換気量上限 [L/min]', step: 0.5 },
  { key: 'mvLoLpm', label: '分時換気量下限 [L/min]', step: 0.5 },
  { key: 'fHiPerMin', label: '呼吸回数上限 [/min]', step: 1 },
  { key: 'apneaS', label: '無呼吸時間 [s]', step: 1 },
];
// PSV ではバックアップ換気（PC）だけが使う設定
const BACKUP_KEYS: NumKey[] = ['pinspCmH2O', 'tiS', 'rrPerMin'];
const PRESET_LABELS: Record<string, string> = {
  'adult-normal': '成人・正常肺', 'adult-anesthesia': '成人・全身麻酔中（仰臥位）', 'adult-ards-moderate': '成人・中等症 ARDS', 'adult-copd': '成人・COPD', 'adult-asthma': '成人・喘息',
};
const WAVE_LABELS: Record<Wave, string> = { square: '矩形波', decel: '漸減波', accel: '漸増波', sine: '正弦波' };
// 自発呼吸（患者側の条件）。vent-sim のスライダー sEff・sRate と、PSV 選択時の自動設定に合わせる
const EFFORT = { min: 0, max: 15, psv: 6 };
const SPONT_RATE = { min: 0, max: 35, psv: 18 };
interface Spont { spontaneousEffortCmH2O: number; spontaneousRrPerMin: number }
const withSpont = (p: PatientState, spont: Spont): PatientState => ({ ...p, respiratory: { ...p.respiratory, ...spont } });

/** 画面のタイルに出す短い名前 */
const shortLabel = (label: string) => label.replace(/ ?\[.*$/, '').replace(/（.*$/, '');
const unitOf = (label: string) => /\[(.*?)\]/.exec(label)?.[1] ?? '';
/** 測定値と、それが原因になるアラーム */
const NUMERIC_CODES: Record<string, string[]> = {
  '最高気道内圧 PIP': ['PAW_HIGH', 'PAW_LOW'], 'プラトー圧': ['PPLAT_HIGH', 'DP_HIGH'], '呼気一回換気量 VTe': ['LEAK'],
  '分時換気量 MV': ['MV_LOW', 'MV_HIGH', 'APNEA', 'APNEA_BACKUP'], '呼吸回数 f': ['RR_HIGH'], '呼気終末圧': ['PEEP_LOW'], 'I:E 比': ['IE_INVERSE'],
};
const SETTING_CODES: Partial<Record<NumKey, string[]>> = { peepCmH2O: ['PEEP_HIGH'], fio2Pct: ['FIO2_HIGH'] };
/** 範囲を製品資料で確認できたものだけ「出典確認」。下限がエンジンの未検証定数のもの（Ti）は除く */
const specOk = (source: string) => source.startsWith('Evita') && !source.includes('VENT.');

export function mountVentilatorPanel(root: HTMLElement, session: Session, patientRoot: HTMLElement): void {
  let spont: Spont = { spontaneousEffortCmH2O: 0, spontaneousRrPerMin: 0 };
  const vs = () => session.slot('ventilator').state as VentState;
  const vset = () => session.slot('ventilator').settings as VentSettings;

  // ---- 患者と操作 ----
  const presetSel = el('select', { id: 'vent-preset' }, ...Object.keys(PATIENT_PRESETS).map((k) => el('option', { value: k, textContent: PRESET_LABELS[k] ?? k })));
  // シナリオは患者を途中で変えるので、始めの患者の名前（正常肺など）を出し続けない（教員判断 2026-12-23）
  const scenarioOption = el('option', { value: '', textContent: 'シナリオの患者', disabled: true });
  const modeSel = el('select', { id: 'vent-mode' }, ...(['VCV', 'PCV', 'PSV'] as const).map((m) => el('option', { value: m, textContent: m })));
  const vcBySel = el('select', { id: 'vent-vcBy' }, el('option', { value: 'Ti', textContent: '吸気時間' }), el('option', { value: 'flow', textContent: '吸気流量' }));
  const waveSel = el('select', { id: 'vent-wave' }, ...Object.entries(WAVE_LABELS).map(([k, t]) => el('option', { value: k, textContent: t })));
  const vcRows = [
    el('label', { className: 'vent-field' }, el('span', { textContent: '送気の決め方' }), vcBySel),
    el('label', { className: 'vent-field' }, el('span', { textContent: '吸気流量波形' }), waveSel),
  ];
  // 患者側の条件なので「設定を適用」を待たずに反映する
  const spontRow = (id: string, label: string, r: { min: number; max: number }, key: keyof Spont) => {
    const input = el('input', { type: 'number', id, min: String(r.min), max: String(r.max), step: '1', value: '0' });
    input.setAttribute('aria-label', label);
    input.addEventListener('change', () => {
      const v = Number.isFinite(input.valueAsNumber) ? Math.min(r.max, Math.max(r.min, input.valueAsNumber)) : spont[key];
      input.value = String(v);
      setSpont({ ...spont, [key]: v });
    });
    const badge = el('small', { className: 'spec-todo', textContent: `${r.min}–${r.max} 要確認` });
    return { input, row: el('label', { className: 'vent-field' }, el('span', {}, label, badge), input) };
  };
  const setSpont = (next: Spont) => {
    spont = next;
    session.sim = { ...session.sim, patient: withSpont(session.sim.patient, spont) };
  };
  const effort = spontRow('vent-effort', '自発呼吸の吸気努力 [cmH2O]（0 で自発なし）', EFFORT, 'spontaneousEffortCmH2O');
  const spontRate = spontRow('vent-spontRate', '自発呼吸の回数 [/min]', SPONT_RATE, 'spontaneousRrPerMin');
  const inputs = new Map<NumKey, HTMLInputElement>();
  const tiles = new Map<NumKey, HTMLButtonElement>();
  let selected: NumKey | null = null;
  const fieldRows = new Map<NumKey, HTMLElement>();
  const backupTags: HTMLElement[] = [];
  const makeFields = (fields: Field[]) => fields.map((f) => {
    const [min, max, source] = SETTING_RANGES[f.key];
    const input = el('input', { type: 'number', id: `vent-${f.key}`, step: String(f.step), min: String(min), max: String(max), title: `範囲 ${min}〜${max}（${source}）` });
    input.setAttribute('aria-label', f.label); // title（範囲と出典）は補足の説明として残す
    inputs.set(f.key, input);
    // 仕様区分のバッジ（CLAUDE.md）: 範囲を製品資料で確認できたものだけ「出典確認」
    const ok = specOk(source);
    const badge = el('small', { className: ok ? 'spec-ok' : 'spec-todo', textContent: `${min}–${max} ${ok ? '出典確認' : '要確認'}` });
    const row = el('label', { className: 'vent-field' }, el('span', {}, f.label, badge), input);
    if (BACKUP_KEYS.includes(f.key)) {
      const tag = el('small', { className: 'vent-backup', textContent: 'バックアップ換気用' });
      backupTags.push(tag);
      badge.before(tag);
    }
    fieldRows.set(f.key, row);
    return row;
  });
  const errorBox = el('ul', { className: 'error', id: 'vent-errors' });
  const applyBtn = el('button', { type: 'button', textContent: '設定を適用' });

  const fillForm = () => {
    const s = vset();
    modeSel.value = s.mode; vcBySel.value = s.vcBy; waveSel.value = s.wave;
    for (const [k, input] of inputs) input.value = String(s[k]);
    selected = null;
    showModeFields();
  };
  const showModeFields = () => {
    const mode = modeSel.value as Mode;
    for (const f of VENT_FIELDS) {
      const row = fieldRows.get(f.key);
      if (row) row.hidden = !!f.show && !f.show(mode, vcBySel.value as VcBy);
    }
    for (const row of vcRows) row.hidden = mode !== 'VCV';
    for (const tag of backupTags) tag.hidden = mode !== 'PSV';
    drawDraft();
  };
  modeSel.addEventListener('change', showModeFields);
  vcBySel.addEventListener('change', showModeFields);

  const apply = () => {
    const before = vset();
    const next: Partial<VentSettings> = { mode: modeSel.value as Mode, vcBy: vcBySel.value as VcBy, wave: waveSel.value as Wave };
    // 今のモードで使わず表示もしていない項目は、現在の設定のまま
    for (const [k, input] of inputs) if (!fieldRows.get(k)?.hidden) next[k] = input.valueAsNumber;
    try {
      const toPsv = next.mode === 'PSV' && vset().mode !== 'PSV';
      session.changeSettings<VentSettings>('ventilator', (s) => ({ ...s, ...next }));
      if (before.mode !== next.mode) session.note(`換気モード ${before.mode} → ${String(next.mode)}`);
      if (before.vcBy !== next.vcBy || before.wave !== next.wave) session.note('送気の決め方・吸気流量波形を変えました');
      for (const f of [...VENT_FIELDS, ...ALARM_FIELDS]) if (f.key in next && next[f.key] !== before[f.key]) session.note(`${shortLabel(f.label)} ${before[f.key]} → ${String(next[f.key])} ${unitOf(f.label)}`);
      // vent-sim setMode(): 自発呼吸が無いまま PSV にすると支える呼吸が無いので、自発呼吸を入れる
      if (toPsv && spont.spontaneousEffortCmH2O === 0) {
        setSpont({ spontaneousEffortCmH2O: EFFORT.psv, spontaneousRrPerMin: SPONT_RATE.psv });
        effort.input.value = String(EFFORT.psv); spontRate.input.value = String(SPONT_RATE.psv);
      }
      errorBox.replaceChildren();
      errorBox.removeAttribute('role');
      fillForm();
    } catch (e) {
      // 検証エラーは「設定が不正: a; b」の形（Core の setDeviceSettings）
      const msg = e instanceof Error ? e.message : String(e);
      errorBox.setAttribute('role', 'alert');
      const labelOf = (m: string) => m.replace(/^(\w+):/, (all, k: string) => {
        const f = [...VENT_FIELDS, ...ALARM_FIELDS].find((x) => x.key === k);
        return f ? `${f.label}:` : all;
      }).replace(/NaN は (.+) の範囲外$/, '未入力（$1 で入力）'); // 空欄は valueAsNumber が NaN
      errorBox.replaceChildren(...msg.replace(/^[^:]*:\s*/, '').split(/;\s*/).map((m) => el('li', { textContent: labelOf(m) })));
    }
  };
  applyBtn.addEventListener('click', apply);

  presetSel.addEventListener('change', () => {
    session.restart(presetSel.value, { change: (p) => withSpont(p, spont) });
  });

  const circuitBtn = el('button', { type: 'button', id: 'vent-circuit' });
  circuitBtn.addEventListener('click', () => { session.sim = setDeviceState<VentState>(session.sim, 'ventilator', (s) => ({ ...s, circuitOpen: !s.circuitOpen })); session.note(vs().circuitOpen ? '回路を開放しました' : '回路を接続しました'); });
  const holdBtn = (label: string, key: 'holdI' | 'holdE') => {
    const b = el('button', { type: 'button', textContent: label });
    b.addEventListener('click', () => { session.sim = setDeviceState<VentState>(session.sim, 'ventilator', (s) => ({ ...s, [key]: true })); session.note(`${label}を指示しました`); });
    return b;
  };
  const backupBtn = el('button', { type: 'button', textContent: 'バックアップ解除' });
  backupBtn.addEventListener('click', () => { session.sim = setDeviceState<VentState>(session.sim, 'ventilator', releaseBackup); session.note('バックアップ換気を解除しました'); });

  // ---- 表示 ----
  const waves = waveCanvas('vent-waves', '気道内圧・流量・換気量の波形（直近 10 秒）', [
    { label: 'Paw [cmH2O]', min: -5, max: 50, color: '#fbbf24' },
    { label: 'Flow [L/min]', min: -90, max: 90, color: '#38bdf8' },
    { label: 'Volume [mL]', min: 0, max: 900, color: '#34d399' },
  ]);
  const numerics = el('dl', { className: 'vent-numerics', id: 'vent-numerics' });
  const alarmList = makeAlarmList('vent-alarms');

  // ---- 本体の操作: 設定をタッチ → ダイヤルで変える → 確定。下書きは「すべての設定」の入力欄と共通 ----
  const mode = () => modeSel.value as Mode;
  const isShown = (k: NumKey) => !fieldRows.get(k)?.hidden;
  const changed = () => [...inputs].filter(([k, input]) => isShown(k) && input.valueAsNumber !== vset()[k]).map(([k]) => k);
  const knob = dial({
    onTurn: (v) => { const input = selected && inputs.get(selected); if (input) { input.value = String(v); drawDraft(); } },
    onPress: () => { if (!confirmBtn.disabled) apply(); },
    onCancel: () => { cancel(); },
  });
  const turnBtn = (text: string, label: string, steps: number) => {
    const b = el('button', { type: 'button', textContent: text });
    b.setAttribute('aria-label', label);
    b.addEventListener('click', () => { knob.turn(steps); });
    return b;
  };
  const minus = turnBtn('−', '1 目盛り下げる', -1), plus = turnBtn('＋', '1 目盛り上げる', 1);
  const read = el('div', { className: 'dial-read' });
  const confirmBtn = el('button', { type: 'button', className: 'key-confirm', textContent: '確定' }), cancelBtn = el('button', { type: 'button', textContent: '取り消す' });
  const cancel = () => { errorBox.replaceChildren(); errorBox.removeAttribute('role'); fillForm(); };
  confirmBtn.addEventListener('click', apply);
  cancelBtn.addEventListener('click', cancel);
  const modeBtns = (['VCV', 'PCV', 'PSV'] as const).map((m) => {
    const b = el('button', { type: 'button', textContent: m });
    b.addEventListener('click', () => { modeSel.value = m; showModeFields(); });
    return [m, b] as const;
  });
  for (const f of VENT_FIELDS) {
    const t = el('button', { type: 'button', className: 'vent-tile' }, el('span', { textContent: shortLabel(f.label) }), el('strong'), el('span', { textContent: unitOf(f.label) }));
    t.addEventListener('click', () => { selected = f.key; drawDraft(); knob.knob.focus({ preventScroll: true }); });
    tiles.set(f.key, t);
  }
  const drawDraft = () => {
    const diff = changed(), modeChanged = mode() !== vset().mode;
    if (selected && !isShown(selected)) selected = null;
    for (const f of VENT_FIELDS) {
      const t = tiles.get(f.key), v = inputs.get(f.key)?.value ?? '';
      if (!t) continue;
      t.hidden = !isShown(f.key);
      const num = t.querySelector('strong');
      const was = vset()[f.key], isDraft = diff.includes(f.key);
      if (num) num.textContent = isDraft ? `${was}→${v || '–'}` : v;
      const unit = t.querySelector('span:last-child');
      if (unit) unit.textContent = isDraft ? '未確定' : unitOf(f.label);
      t.classList.toggle('pending', isDraft);
      t.setAttribute('aria-pressed', String(selected === f.key));
      t.setAttribute('aria-label', `調整 ${shortLabel(f.label)} ${v} ${unitOf(f.label)}${isDraft ? '（未確定）' : ''}`);
    }
    for (const [m, b] of modeBtns) {
      // 使用中のモードの強調は、確定するまで動かさない
      const isDraft = modeChanged && m === mode();
      b.setAttribute('aria-pressed', String(m === vset().mode));
      b.classList.toggle('pending', isDraft);
      b.textContent = isDraft ? `${m}（未確定）` : m;
    }
    const pending = modeChanged || diff.length > 0 || vcBySel.value !== vset().vcBy || waveSel.value !== vset().wave;
    confirmBtn.disabled = cancelBtn.disabled = !pending;
    const f = [...VENT_FIELDS].find((x) => x.key === selected);
    minus.disabled = plus.disabled = !f;
    if (!f) {
      knob.show(null);
      read.replaceChildren(el('span', { textContent: pending ? (modeChanged ? `モード ${vset().mode} → ${mode()}` : `未確定の変更が ${diff.length || 1} 件あります`) : '変えたい設定を画面から選んでください' }));
      return;
    }
    const [min, max, source] = SETTING_RANGES[f.key], value = inputs.get(f.key)?.valueAsNumber ?? NaN, was = vset()[f.key];
    knob.show({ label: f.label, unit: unitOf(f.label), value, min, max, step: f.step });
    read.replaceChildren(el('span', { textContent: shortLabel(f.label) }), el('strong', { textContent: value === was ? String(was) : `${was} → ${Number.isFinite(value) ? value : '–'}` }),
      el('small', { textContent: `${unitOf(f.label)}（${min}〜${max} ${specOk(source) ? '出典確認' : '要確認'}）` }), ...(value === was ? [] : [el('small', { textContent: '「確定」で反映します' })]));
  };

  const form = el('details', { id: 'vent-all' }, el('summary', { textContent: 'すべての設定とアラーム設定' }),
    el('div', { className: 'vent-form' },
      el('fieldset', {}, el('legend', { textContent: '換気設定' }), el('label', { className: 'vent-field' }, el('span', { textContent: '換気モード' }), modeSel), ...vcRows, ...makeFields(VENT_FIELDS)),
      el('fieldset', {}, el('legend', { textContent: 'アラーム設定' }), ...makeFields(ALARM_FIELDS))),
    applyBtn);
  for (const x of [...inputs.values(), waveSel]) x.addEventListener('input', () => { drawDraft(); });

  root.append(
    el('div', { className: 'device-head' }, el('h2', { textContent: '人工呼吸器' }), ackButton(session, 'ventilator', '人工呼吸器のアラームを確認')),
    el('div', { className: 'vent-body' },
      el('div', { className: 'screen vent-screen' },
        alarmList,
        el('div', { className: 'vent-modes' }, el('span', { textContent: 'モード' }), ...modeBtns.map(([, b]) => b)),
        el('div', { className: 'wave-box' }, waves.canvas), numerics,
        el('div', { className: 'vent-tiles' }, ...tiles.values())),
      el('div', { className: 'vent-keys dial-group' }, read, el('div', { className: 'dial-row' }, minus, knob.knob, plus), confirmBtn, cancelBtn),
      el('div', { className: 'vent-keys hard-keys' },
        circuitBtn, holdBtn('吸気ホールド', 'holdI'), holdBtn('呼気ホールド', 'holdE'), backupBtn)),
    errorBox, form,
    el('details', {}, el('summary', { textContent: '人工呼吸器の表示についての注意' }),
      el('p', { className: 'note', textContent: '「出典確認」は設定範囲を製品資料で確認した項目、「要確認」は専門家の確認待ちです（詳しい出典は入力欄にカーソルを合わせると表示）。波形・測定値は教育用モデルの計算値で、未検証の係数を含みます。回路開放時の SpO2 と血圧の変化は、30 秒程度までの短い開放でも目安です。長い開放では SpO2 の低下を小さく見積もる可能性があり、再接続後の回復は実際より速く表示されることがあります。吸引の陰圧の影響は含みません。' })),
  );
  patientRoot.append(
    el('h3', { textContent: '患者の条件' }),
    el('label', { className: 'vent-field' }, el('span', { textContent: '患者' }), presetSel),
    effort.row, spontRate.row,
  );
  // どの値が、どの限界を超えたのかを文で示す
  session.explain.set('ventilator', (code) => {
    const s = vs(), set = vset(), ms = minuteStats(s), last = s.last;
    switch (code) {
      case 'PAW_HIGH': return '直近の呼吸で気道内圧が上限に達し、吸気を打ち切りました';
      case 'PAW_LOW': return `最高気道内圧 ${fmtNear(last?.PIP, set.ploCmH2O)} cmH2O（下限 ${set.ploCmH2O}）`;
      case 'MV_LOW': return `分時換気量 ${fmtNear(ms.MV, set.mvLoLpm, 1)} L/min（下限 ${set.mvLoLpm}）`;
      case 'MV_HIGH': return `分時換気量 ${fmtNear(ms.MV, set.mvHiLpm, 1)} L/min（上限 ${set.mvHiLpm}）`;
      case 'RR_HIGH': return `呼吸回数 ${fmtNear(ms.f, set.fHiPerMin)} /min（上限 ${set.fHiPerMin}）`;
      case 'PEEP_LOW': return `呼気終末の圧 ${fmt(last?.EEP)} cmH2O（設定 ${set.peepCmH2O}）`;
      case 'IE_INVERSE': return `吸気 ${fmt(last?.Ti, 2)} 秒、呼気 ${fmt(last?.Te, 2)} 秒`;
      case 'LEAK': {
        const rb = recentBreaths(s, LEAK_BREATHS), sum = (k: 'VTi' | 'VTe') => fmt(rb.reduce((x, h) => x + h[k], 0));
        return `直近 ${rb.length} 呼吸の合計で、吸気 ${sum('VTi')} mL に対し、呼気 ${sum('VTe')} mL`;
      }
      case 'APNEA': return `最後の呼吸から ${set.apneaS} 秒以上たちました`;
      case 'APNEA_BACKUP': return `自発呼吸が ${set.apneaS} 秒以上なかったため、機械が換気しています`;
      case 'PPLAT_HIGH': return `プラトー圧 ${fmt(s.pplat?.value)} cmH2O`;
      case 'DP_HIGH': return `プラトー圧 ${fmt(s.pplat?.value)} − PEEP ${set.peepCmH2O} cmH2O`;
      case 'FIO2_HIGH': return `設定 ${set.fio2Pct} %`;
      case 'PEEP_HIGH': return `設定 ${set.peepCmH2O} cmH2O`;
      case 'CIRCUIT_OPEN': return '換気が止まっています';
      default: return '';
    }
  });
  fillForm();

  // ---- 描画 ----
  const drawNumbers = () => {
    const s = vs();
    // 回路開放中と再接続後の 1 呼吸目が終わるまでは、開放前の測定値を出さない（EtCO2 の MR-012 と同じ考え方）
    const fresh = (atS: number) => s.offEnd === null || atS > s.offEnd;
    const last = s.last && fresh(s.last.t) ? s.last : null;
    const pplat = s.pplat && fresh(s.pplat.at) ? s.pplat.value : null, peepTotal = s.peepTotal && fresh(s.peepTotal.at) ? s.peepTotal.value : null;
    const ms = minuteStats(s), g = session.sim.patient.gasExchange;
    const items: [string, string][] = [
      ['最高気道内圧 PIP', `${fmt(last?.PIP)} cmH2O`], ['プラトー圧', `${fmt(pplat)} cmH2O`],
      ['総 PEEP', `${fmt(peepTotal)} cmH2O`], ['呼気一回換気量 VTe', `${fmt(last?.VTe)} mL`],
      ['呼気終末圧', `${fmt(last?.EEP)} cmH2O`], ['I:E 比', last ? `1:${fmt(last.Te / last.Ti, 1)}` : '–'],
      ['分時換気量 MV', `${fmt(ms.MV, 1)} L/min`], ['呼吸回数 f', `${fmt(ms.f)} /min`],
      ['EtCO2', `${fmt(g.etco2MmHg)} mmHg`],
    ];
    update(numerics, items.join() + alarmKey(session, 'ventilator'), () => items.map(([k, v]) => el('div', { className: alarmClass(session, 'ventilator', NUMERIC_CODES[k] ?? []) }, el('dt', { textContent: k }), el('dd', { textContent: v }))));
    for (const [k, t] of tiles) t.classList.toggle('in-alarm-info', alarmClass(session, 'ventilator', SETTING_CODES[k] ?? []) !== '');
    drawAlarms(alarmList, session, 'ventilator');
    circuitBtn.textContent = s.circuitOpen ? '回路を接続' : '回路を開放（開放式吸引）';
    backupBtn.disabled = !s.backup;
  };

  session.panels.push({
    onRestart: () => {
      waves.clear();
      // 患者や設定が外から替わることがある（シナリオの開始）ので、入力欄を今の状態に合わせる
      const r = session.sim.patient.respiratory;
      spont = { spontaneousEffortCmH2O: r.spontaneousEffortCmH2O ?? 0, spontaneousRrPerMin: r.spontaneousRrPerMin ?? 0 };
      effort.input.value = String(spont.spontaneousEffortCmH2O); spontRate.input.value = String(spont.spontaneousRrPerMin);
      if (session.inScenario) presetSel.prepend(scenarioOption); else scenarioOption.remove();
      presetSel.value = session.inScenario ? '' : session.presetId;
      errorBox.replaceChildren();
      errorBox.removeAttribute('role');
      fillForm();
    },
    onTick: () => { const s = vs(); waves.push(s.Paw, s.Qm * 60, s.volTrace); },
    onFrame: () => { waves.draw(); drawNumbers(); },
  });
}
