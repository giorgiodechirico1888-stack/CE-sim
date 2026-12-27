import { PATIENT_PRESETS } from '../../../core/patient/presets';
import type { PatientState } from '../../../core/patient/types';
import { dial } from '../../../portal/dial';
import type { Session } from '../../../portal/session';
import { ackButton, alarmClass, alarmKey, alarmList as makeAlarmList, drawAlarms, el, fmt, fmtNear, update, waveCanvas } from '../../../portal/widgets';
import { minuteStats } from '../../ventilator/engine';
import {
  AGENTS, ANES, ANES_RANGES, ANESTHESIA_FAULTS, CHECKOUT_MANUAL, absorberRemaining, bagPressureCmH2O, inspiredCo2MmHg, isMachineMode, manualPinspCmH2O, addO2Lpm, onCylinder, runCheckout,
  type AnesthesiaMode, type AnesthesiaSettings, type AnesthesiaState, type BagStrength,
} from '../engine';

/**
 * 麻酔器の画面（[設計案 04](../../../../docs/04-anesthesia-design.md) 段階 6c）。
 * 人工呼吸器パネルと同じ作り（タイルを選ぶ → ダイヤルで変える → 確定）。計算はエンジンで、ここは操作と描画だけ（不変条件 5）。
 * 用語は『臨床工学講座』と『TEXT 麻酔・蘇生学』に合わせる。
 */
type NumKey = keyof typeof ANES_RANGES;
interface Field { key: NumKey; label: string; step: number; show?: (m: AnesthesiaMode) => boolean }

const FIELDS: Field[] = [
  { key: 'vtMl', label: '一回換気量 VT [mL]', step: 10, show: (m) => m === 'VC_CMV' },
  { key: 'pinspCmH2O', label: '吸気圧 Pinsp [cmH2O]（大気圧基準）', step: 1, show: (m) => m === 'PC_CMV' },
  { key: 'rrPerMin', label: '換気回数 f [/min]', step: 1, show: (m) => m !== 'SPON' },
  { key: 'ieRatio', label: 'I:E 比（I/E）', step: 0.05, show: (m) => m !== 'SPON' },
  { key: 'inspPausePct', label: '吸気ポーズ [%]', step: 5, show: isMachineMode },
  { key: 'peepCmH2O', label: 'PEEP [cmH2O]', step: 1, show: isMachineMode },
  { key: 'pmaxCmH2O', label: '気道内圧上限 Pmax [cmH2O]', step: 1 },
  // 自発呼吸でも APL 弁は効く（上端まで閉めると吐いたガスの逃げ場が無くなり、回路に圧が溜まる。段階 6d-2）
  { key: 'aplCmH2O', label: 'APL 弁 [cmH2O]（70 で閉め切り）', step: 5, show: (m) => !isMachineMode(m) },
  { key: 'freshGasFlowLpm', label: '新鮮ガス流量 [L/min]', step: 0.5 },
  // O2 吸入（Aux. O2）と緊急時 O2 供給（Add. O2）に共通の流量計（段階 6e-2）
  { key: 'o2FlowLpm', label: 'O2 流量計 [L/min]', step: 0.5 },
  { key: 'freshGasO2Pct', label: '新鮮ガス酸素濃度 [%]', step: 5 },
  // 気化器は 2 連インターロックで同時に 1 つしか開けられない（両方 0 より大きいとエラーになる）
  { key: 'sevofluranePct', label: 'セボフルラン気化器 [Vol%]', step: 0.2 },
  // 0 から 1 Vol% には入れない（実機は 0 の次が 2 Vol%）ので刻みを 2 にする
  { key: 'desfluranePct', label: 'デスフルラン気化器 [Vol%]', step: 2 },
];
const ALARM_FIELDS: Field[] = [
  { key: 'mvLoLpm', label: '分時換気量下限 [L/min]', step: 0.5 },
  { key: 'apneaS', label: '無呼吸時間 [s]', step: 1 },
  { key: 'fio2LoPct', label: '吸入酸素濃度下限 [%]', step: 1 },
];
const MODES: [AnesthesiaMode, string][] = [
  ['VC_CMV', 'VC-CMV'], ['PC_CMV', 'PC-CMV'], ['MAN', 'MAN（用手）'], ['SPON', 'SPON（自発）'],
];
const BAGS: [BagStrength, string][] = [['weak', '弱'], ['mid', '中'], ['strong', '強']];
const BAG_BADGE = `${BAGS.map(([k]) => bagPressureCmH2O(k)).join('/')} cmH2O 要確認`;
const PRESET_LABELS: Record<string, string> = {
  'adult-normal': '成人・正常肺', 'adult-anesthesia': '成人・全身麻酔中（仰臥位）', 'adult-ards-moderate': '成人・中等症 ARDS', 'adult-copd': '成人・COPD', 'adult-asthma': '成人・喘息',
};
const NUMERIC_CODES: Record<string, string[]> = {
  '最高気道内圧 PIP': ['PAW_HIGH', 'PEEP_LOW'], '回路に溜まった圧（教育用）': ['PAW_SUSTAINED', 'PRESSURE_RELIEF'], '分時換気量 MV': ['MV_LOW', 'APNEA'], '吸入酸素濃度 FiO2': ['FIO2_LOW', 'O2_SUPPLY_LOW', 'ROOM_AIR_ENTRAINMENT'],
  '吸気 CO2 FiCO2': ['FICO2_HIGH'],
  '酸素ボンベの残圧': ['O2_CYLINDER_EMPTY', 'O2_CYLINDER_LOW'],
};
/**
 * 注入できるトラブル（段階 6d）の表示名。切り替える中身はエンジンの ANESTHESIA_FAULTS が持ち、
 * シナリオの timeline からの注入（段階 6d-3）と同じ入口（setDeviceFault）を通る。
 * 教員が演示で起こすためのもので、実機の操作ではない。
 */
const TROUBLES: { id: string; on: string; off: string }[] = [
  { id: 'disconnect', on: '回路を外す', off: '回路をつなぐ' },
  { id: 'absorber', on: 'CO2 吸収剤を使い切らせる', off: 'CO2 吸収剤を新品に替える' },
  { id: 'o2supply', on: '酸素の供給を止める', off: '酸素の供給を戻す' },
  { id: 'o2sensor', on: 'O2 センサーを故障させる', off: 'O2 センサーを直す' },
  { id: 'leak', on: '回路にリークを作る', off: '回路のリークを直す' },
  { id: 'exhaust', on: '余剰ガス排除を詰まらせる', off: '余剰ガス排除の詰まりを直す' },
  { id: 'cylinder', on: '酸素ボンベを空にする', off: '酸素ボンベを交換する' },
];
const shortLabel = (label: string) => label.replace(/ ?\[.*$/, '').replace(/（.*$/, '');
const unitOf = (label: string) => /\[(.*?)\]/.exec(label)?.[1] ?? '';
// shortcut: 患者の条件の操作は人工呼吸器パネルと同じ作り。気道の機器は同時に 1 台なので、両方が出ることはない
interface Spont { spontaneousEffortCmH2O: number; spontaneousRrPerMin: number }
const SPONT_RANGE = { effort: { min: 0, max: 15 }, rate: { min: 0, max: 35 } };
const withSpont = (p: PatientState, s: Spont): PatientState => ({ ...p, respiratory: { ...p.respiratory, ...s } });

export function mountAnesthesiaPanel(root: HTMLElement, session: Session, patientRoot: HTMLElement): void {
  const st = () => session.slot('anesthesia').state as AnesthesiaState;
  const set = () => session.slot('anesthesia').settings as AnesthesiaSettings;
  let draft = { ...set() };
  let selected: NumKey | null = null;
  let spont: Spont = { spontaneousEffortCmH2O: 0, spontaneousRrPerMin: 0 };

  // ---- 設定（タイル・ダイヤル・確定）----
  const errorBox = el('ul', { className: 'error', id: 'anes-errors' });
  const tiles = new Map<NumKey, HTMLButtonElement>();
  for (const f of FIELDS) {
    const t = el('button', { type: 'button', className: 'vent-tile' }, el('span', { textContent: shortLabel(f.label) }), el('strong'), el('span', { textContent: unitOf(f.label) }));
    t.id = `anes-tile-${f.key}`;
    t.addEventListener('click', () => { selected = f.key; drawDraft(); knob.knob.focus({ preventScroll: true }); });
    tiles.set(f.key, t);
  }
  const shown = (f: Field) => !f.show || f.show(draft.mode);
  const apply = () => {
    const before = set();
    try {
      session.changeSettings<AnesthesiaSettings>('anesthesia', (s) => ({ ...s, ...draft, o2Flush: s.o2Flush }));
      if (before.mode !== draft.mode) session.note(`換気モード ${modeLabel(before.mode)} → ${modeLabel(draft.mode)}`);
      if (before.bagStrength !== draft.bagStrength) session.note(`バッグを押す強さ ${bagLabel(before.bagStrength)} → ${bagLabel(draft.bagStrength)}`);
      for (const f of [...FIELDS, ...ALARM_FIELDS]) if (draft[f.key] !== before[f.key]) session.note(`${shortLabel(f.label)} ${before[f.key]} → ${draft[f.key]} ${unitOf(f.label)}`);
      errorBox.replaceChildren();
      errorBox.removeAttribute('role');
      resetDraft();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      errorBox.setAttribute('role', 'alert');
      const labelOf = (m: string) => m.replace(/^(\w+):/, (all, k: string) => {
        const f = [...FIELDS, ...ALARM_FIELDS].find((x) => x.key === k);
        return f ? `${f.label}:` : all;
      });
      errorBox.replaceChildren(...msg.replace(/^[^:]*:\s*/, '').split(/;\s*/).map((m) => el('li', { textContent: labelOf(m) })));
    }
  };
  const resetDraft = () => { draft = { ...set() }; selected = null; drawDraft(); };
  const modeLabel = (m: AnesthesiaMode) => MODES.find(([k]) => k === m)?.[1] ?? m;
  const bagLabel = (b: BagStrength) => BAGS.find(([k]) => k === b)?.[1] ?? b;

  const knob = dial({
    onTurn: (v) => { if (selected) { draft = { ...draft, [selected]: v }; drawDraft(); } },
    onPress: () => { if (!confirmBtn.disabled) apply(); },
    onCancel: () => { resetDraft(); },
  });
  const turnBtn = (text: string, label: string, steps: number) => {
    const b = el('button', { type: 'button', textContent: text });
    b.setAttribute('aria-label', label);
    b.addEventListener('click', () => { knob.turn(steps); });
    return b;
  };
  const minus = turnBtn('−', '1 目盛り下げる', -1), plus = turnBtn('＋', '1 目盛り上げる', 1);
  const read = el('div', { className: 'dial-read' });
  const confirmBtn = el('button', { type: 'button', className: 'key-confirm', textContent: '確定' });
  const cancelBtn = el('button', { type: 'button', textContent: '取り消す' });
  confirmBtn.addEventListener('click', apply);
  cancelBtn.addEventListener('click', () => { errorBox.replaceChildren(); errorBox.removeAttribute('role'); resetDraft(); });

  const modeBtns = MODES.map(([m, text]) => {
    const b = el('button', { type: 'button', textContent: text, id: `anes-mode-${m}` });
    b.addEventListener('click', () => { draft = { ...draft, mode: m }; drawDraft(); });
    return [m, b, text] as const;
  });
  const bagBtns = BAGS.map(([k, text]) => {
    const b = el('button', { type: 'button', textContent: text, id: `anes-bag-${k}` });
    b.setAttribute('aria-label', `バッグを押す強さ ${text}`);
    b.addEventListener('click', () => { draft = { ...draft, bagStrength: k }; drawDraft(); });
    return [k, b] as const;
  });
  const spontNote = el('p', { className: 'note', id: 'anes-spon-note', textContent: '麻酔器にバックアップ換気はありません。自発呼吸が止まってもアラームが鳴るだけで、換気は術者が行います。' });
  const bagRow = el('div', { className: 'vent-modes', id: 'anes-bag' }, el('span', { textContent: '呼吸バッグを押す強さ' }), ...bagBtns.map(([, b]) => b), el('small', { className: 'spec-todo', textContent: BAG_BADGE }));

  // 酸素フラッシュは押している間だけ。確定の操作は要らない（実機の押しボタンと同じ）
  const flushBtn = el('button', { type: 'button', id: 'anes-flush', textContent: '急速酸素供給（押している間）' });
  flushBtn.setAttribute('aria-pressed', 'false');
  const setFlush = (on: boolean) => {
    if (set().o2Flush === on) return;
    // changeSettings を通すと学習ログに device.setting.change として残る（採点で参照できる）
    session.changeSettings<AnesthesiaSettings>('anesthesia', (s) => ({ ...s, o2Flush: on }));
    if (on) session.note('急速酸素供給（O2 フラッシュ）を押しました');
    flushBtn.setAttribute('aria-pressed', String(on));
  };
  for (const ev of ['pointerdown', 'keydown'] as const) flushBtn.addEventListener(ev, (e) => { if (e instanceof KeyboardEvent && e.key !== ' ' && e.key !== 'Enter') return; setFlush(true); });
  for (const ev of ['pointerup', 'pointerleave', 'keyup', 'blur'] as const) flushBtn.addEventListener(ev, () => { setFlush(false); });

  // ---- 酸素ボンベと O2 スイッチ（段階 6e-2）。実機と同じ押して切り替える操作なので、確定は要らない ----
  const cylinderBtn = el('button', { type: 'button', id: 'anes-cylinder' });
  cylinderBtn.addEventListener('click', () => {
    const open = !set().cylinderOpen;
    session.changeSettings<AnesthesiaSettings>('anesthesia', (s) => ({ ...s, cylinderOpen: open }));
    session.note(`酸素ボンベのバルブを${open ? '開けました' : '閉じました'}`);
    drawHardKeys();
  });
  const o2SwitchBtns = ([['aux', 'O2 吸入（Aux. O2）'], ['add', '緊急時 O2 供給（Add. O2）']] as const).map(([k, text]) => {
    const b = el('button', { type: 'button', textContent: text, id: `anes-o2switch-${k}` });
    b.addEventListener('click', () => {
      if (set().o2Switch === k) return;
      session.changeSettings<AnesthesiaSettings>('anesthesia', (s) => ({ ...s, o2Switch: k }));
      session.note(`O2 スイッチを ${text} にしました${k === 'aux' ? '（この教材では鼻腔カニューレ用で、患者にも回路にも届きません）' : ''}`);
      drawHardKeys();
    });
    return [k, b] as const;
  });
  const drawHardKeys = () => {
    const cur = set(), open = cur.cylinderOpen;
    cylinderBtn.textContent = open ? '酸素ボンベを閉じる' : '酸素ボンベを開ける';
    cylinderBtn.setAttribute('aria-pressed', String(open));
    cylinderBtn.classList.toggle('pending', open);
    for (const [k, b] of o2SwitchBtns) b.setAttribute('aria-pressed', String(cur.o2Switch === k));
  };

  // ---- トラブルの注入（段階 6d。教員の演示用で、実機の操作ではない）----
  const isOn = (id: string) => ANESTHESIA_FAULTS[id]?.is(st()) ?? false;
  const troubleBtns = TROUBLES.map((t) => {
    const b = el('button', { type: 'button', id: `anes-trouble-${t.id}` });
    b.addEventListener('click', () => {
      const on = !isOn(t.id);
      session.injectFault('anesthesia', t.id, on, 'manual');
      session.note(`トラブル: ${on ? t.on : t.off}`);
      drawTroubles();
    });
    return [t, b] as const;
  });
  const drawTroubles = () => {
    for (const [t, b] of troubleBtns) {
      const on = isOn(t.id);
      b.textContent = on ? t.off : t.on;
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('pending', on);
    }
  };
  // ---- 始業点検（段階 6e）----
  // 手順は『麻酔器の始業点検』（日本麻酔科学会）の 12 項目。判定できるものだけエンジンが計算し、
  // 残りは学生が目で確かめる項目として並べる（教員判断 2026-12-24 §6-15: 自動テストの手順は再現しない）
  const checkoutResult = el('div', { id: 'anes-checkout-result' });
  const BY_NOTE: Record<string, string> = { auto: '下の自動判定で確かめます', real: 'この教材には無い（実機で確認）' };
  const manualRows: [HTMLInputElement | null, HTMLElement][] = CHECKOUT_MANUAL.map((m) => {
    const text = `${m.no}. ${m.label}`;
    const note = BY_NOTE[m.by];
    const label = el('span', {}, text, ...(note ? [el('small', { className: 'spec-todo', textContent: note })] : []));
    // 自動判定する項目はチェックボックスにしない（機械が見る項目を学生が自己申告すると二重になる）
    if (m.by === 'auto') return [null, el('div', { className: 'vent-field' }, label)];
    const input = el('input', { type: 'checkbox', id: `anes-checkout-${m.no}` });
    input.setAttribute('aria-label', text);
    return [input, el('label', { className: 'vent-field' }, input, label)];
  });
  const manualBoxes = manualRows.map(([i]) => i).filter((i): i is HTMLInputElement => i !== null);
  const checkoutBtn = el('button', { type: 'button', id: 'anes-checkout-run', textContent: 'リークテストと自動判定を行う' });
  checkoutBtn.addEventListener('click', () => {
    const r = runCheckout(st(), set());
    const ng = r.items.filter((i) => !i.ok);
    const left = manualBoxes.filter((i) => !i.checked).length;
    session.note(`始業点検: ${r.passed ? '自動判定はすべて合格' : `不合格 ${ng.length} 件`}（自分で確かめる項目の残り ${left} 件）`);
    const head = r.passed ? '自動判定はすべて合格しました' : `不合格 ${ng.length} 件。原因を直してからもう一度行ってください`;
    checkoutResult.replaceChildren(
      el('p', { className: r.passed ? 'note' : 'error', textContent: `${head}（自分で確かめる項目の残り ${left} 件）` }),
      el('ul', { className: 'checkout-items' }, ...r.items.map((i) =>
        el('li', { className: i.ok ? '' : 'error' }, el('strong', { textContent: i.ok ? '合格 ' : '不合格 ' }), `${i.no}. ${i.label}: ${i.detail}`))),
    );
  });
  const checkoutBox = el('details', { id: 'anes-checkout' }, el('summary', { textContent: '始業点検' }),
    el('p', { className: 'note', textContent: '『麻酔器の始業点検』（日本麻酔科学会、2022 年 10 月改訂第 6 版）の項目です。自分で確かめる項目にチェックを入れ、リークテストと自動判定のボタンを押してください。実機のシステムテストは患者をつないだまま行いません（『Atlan A350 取扱説明書』PDF p.111）。この教材は患者がつながったままで、点検をしても機器の状態は変わりません（較正も吸収剤の交換もしません）。' }),
    el('div', { className: 'vent-form' }, el('fieldset', {}, el('legend', { textContent: '『麻酔器の始業点検』の 12 項目' }), ...manualRows.map(([, row]) => row))),
    checkoutBtn, checkoutResult);

  const troubleBox = el('details', { id: 'anes-troubles' }, el('summary', { textContent: 'トラブルを起こす（教員用）' }),
    el('p', { className: 'note', textContent: '演示のために機器の不具合を起こします。実機にこの操作はありません。O2 センサーの故障はアラームを出しません（表示が固まったまま嘘をつくのがこのトラブルです）。' }),
    el('div', { className: 'vent-modes' }, ...troubleBtns.map(([, b]) => b)));

  const drawDraft = () => {
    const now = set();
    const changed = [...FIELDS, ...ALARM_FIELDS].filter((f) => draft[f.key] !== now[f.key]).map((f) => f.key);
    if (selected && !FIELDS.some((f) => f.key === selected && shown(f))) selected = null;
    for (const f of FIELDS) {
      const t = tiles.get(f.key);
      if (!t) continue;
      t.hidden = !shown(f);
      const isDraft = changed.includes(f.key), v = String(draft[f.key]);
      const num = t.querySelector('strong');
      if (num) num.textContent = isDraft ? `${String(now[f.key])}→${v}` : v;
      const unit = t.querySelector('span:last-child');
      if (unit) unit.textContent = isDraft ? '未確定' : unitOf(f.label);
      t.classList.toggle('pending', isDraft);
      t.setAttribute('aria-pressed', String(selected === f.key));
      t.setAttribute('aria-label', `調整 ${shortLabel(f.label)} ${v} ${unitOf(f.label)}${isDraft ? '（未確定）' : ''}`);
    }
    const modeChanged = draft.mode !== now.mode;
    for (const [m, b, text] of modeBtns) {
      const isDraft = modeChanged && m === draft.mode;
      b.setAttribute('aria-pressed', String(m === now.mode));
      b.classList.toggle('pending', isDraft);
      b.textContent = isDraft ? `${text}（未確定）` : text;
    }
    const bagChanged = draft.bagStrength !== now.bagStrength;
    for (const [k, b] of bagBtns) {
      b.setAttribute('aria-pressed', String(k === now.bagStrength));
      b.classList.toggle('pending', bagChanged && k === draft.bagStrength);
    }
    bagRow.hidden = draft.mode !== 'MAN';
    spontNote.hidden = draft.mode !== 'SPON';
    const pending = modeChanged || bagChanged || changed.length > 0;
    confirmBtn.disabled = cancelBtn.disabled = !pending;
    const f = FIELDS.find((x) => x.key === selected);
    minus.disabled = plus.disabled = !f;
    if (!f) {
      knob.show(null);
      read.replaceChildren(el('span', { textContent: pending ? '未確定の変更があります。「確定」で反映します' : '変えたい設定を画面から選んでください' }));
      return;
    }
    const [min, max, source] = ANES_RANGES[f.key], value = draft[f.key] as number, was = now[f.key];
    knob.show({ label: f.label, unit: unitOf(f.label), value, min, max, step: f.step });
    read.replaceChildren(el('span', { textContent: shortLabel(f.label) }), el('strong', { textContent: value === was ? String(was) : `${String(was)} → ${value}` }),
      el('small', { textContent: `${unitOf(f.label)}（${min}〜${max} 要確認）`, title: source }),
      ...(value === was ? [] : [el('small', { textContent: '「確定」で反映します' })]));
  };

  // ---- 表示 ----
  const waves = waveCanvas('anes-waves', '気道内圧・流量・換気量の波形（直近 10 秒）', [
    { label: 'Paw [cmH2O]', min: -5, max: 50, color: '#fbbf24' },
    { label: 'Flow [L/min]', min: -90, max: 90, color: '#38bdf8' },
    { label: 'Volume [mL]', min: 0, max: 900, color: '#34d399' },
  ]);
  const numerics = el('dl', { className: 'vent-numerics', id: 'anes-numerics' });
  const alarmList = makeAlarmList('anes-alarms');

  const allFields = (fields: Field[]) => fields.map((f) => {
    const [min, max, source] = ANES_RANGES[f.key];
    const input = el('input', { type: 'number', id: `anes-${f.key}`, step: String(f.step), min: String(min), max: String(max), title: `範囲 ${min}〜${max}（${source}）`, value: String(draft[f.key]) });
    input.setAttribute('aria-label', f.label);
    input.addEventListener('change', () => { draft = { ...draft, [f.key]: input.valueAsNumber }; drawDraft(); });
    inputs.set(f.key, input);
    return el('label', { className: 'vent-field' }, el('span', {}, f.label, el('small', { className: 'spec-todo', textContent: `${min}–${max} 要確認` })), input);
  });
  const inputs = new Map<NumKey, HTMLInputElement>();
  const form = el('details', { id: 'anes-all' }, el('summary', { textContent: 'すべての設定とアラーム設定' }),
    el('div', { className: 'vent-form' },
      el('fieldset', {}, el('legend', { textContent: '換気・新鮮ガス' }), ...allFields(FIELDS)),
      el('fieldset', {}, el('legend', { textContent: 'アラーム設定' }), ...allFields(ALARM_FIELDS))),
    el('button', { type: 'button', textContent: '設定を適用' , onclick: apply }));

  root.append(
    el('div', { className: 'device-head' }, el('h2', { textContent: '麻酔器' }), ackButton(session, 'anesthesia', '麻酔器のアラームを確認')),
    el('div', { className: 'vent-body' },
      el('div', { className: 'screen vent-screen' },
        alarmList,
        el('div', { className: 'vent-modes' }, el('span', { textContent: 'モード' }), ...modeBtns.map(([, b]) => b)),
        bagRow, spontNote,
        el('div', { className: 'wave-box' }, waves.canvas), numerics,
        el('div', { className: 'vent-tiles' }, ...tiles.values())),
      el('div', { className: 'vent-keys dial-group' }, read, el('div', { className: 'dial-row' }, minus, knob.knob, plus), confirmBtn, cancelBtn),
      el('div', { className: 'vent-keys hard-keys' }, flushBtn, cylinderBtn, ...o2SwitchBtns.map(([, b]) => b))),
    errorBox, form, checkoutBox, troubleBox,
    el('details', {}, el('summary', { textContent: '麻酔器の表示についての注意' }),
      el('p', { className: 'note', textContent: '教育用モデルの計算値です。回路は 1 つの混合槽とみなした近似で、設定範囲・回路容積・バッグを押す強さ・酸素フラッシュの流量・O2 センサーの応答の速さは、いずれも専門家の確認待ちです（docs/medical-review.md MR-025・MR-028〜MR-030）。始業点検は、リークテストの圧低下をこの教材のリークの大きさから計算した結果です（実機のように実際に加圧して測るのではなく、リークは大きさが 1 種類なので、合格か不合格かのどちらかにしかなりません）。機器内部の公称リークを表していないので、正常なら圧低下は 0 cmH2O になります。実機では、大きなリークがあるとそもそもテスト圧まで上がらないので加圧の段階で気づきます。回路内圧を 40〜50 cmH2O まで上げて接合の緩みを探す段階も、急速酸素供給の流量が足りているかの確認も、この教材にはありません。麻酔器内の低圧回路系のリークテスト（逆流防止弁のある機種で必要な方法で、臨床工学技士の保守点検で行います）も表していません。酸素濃度計の点検は、実機では大気で 21% に較正したうえで酸素を流して 100% まで上がることまで見ます（21% 付近で固まったセンサーは較正だけでは見つかりません）。この教材はセンサーの故障の有無から直接判定していて、較正の操作を再現してはいません。システムコンプライアンスは定数で、吸収剤の缶や蛇管を替えても変わりません。亜酸化窒素の遮断・配管の供給圧・用手換気の一方向弁とテスト肺は、この教材に無いので学生が実機で確かめる項目として並べているだけです。補助ボンベは残圧だけを見ていて、「酸素が 5 L/分流れること」の確認はしていません。点検をしても機器の状態は変わりません（酸素濃度計の較正も吸収剤の交換もしません）。実機のシステムテストは患者をつないでいない状態で行いますが、この教材は患者がつながったまま行えます。「CO2 吸収剤の残り」は実機に無い教育用の表示です。実機では吸収剤の変色と缶の発熱で気づきますが、どちらも表していません。O2 センサーの故障は、この教材ではわざとアラームを出しません（実機は O2 測定の異常を技術アラームで知らせます）。酸素の配管が途絶えたときは、バルブを開けた酸素ボンベがあればそこから供給し、無ければ空気に切り替わります。ボンベは酸素だけで、亜酸化窒素・空気のボンベも、減圧器や圧ゲージの操作もありません。残圧は流した量ぶんだけ直線的に減る近似で、内容量 500 L は 3.4 L 容器を想定した概算です（実機の値は未確認）。実機はバルブの下流で圧を測るので閉じたボンベも「残量なし」になりますが、この教材はボンベそのものの残圧で判定します。酸素の供給の異常は「配管の圧が無くなる」1 通りだけで、配管に圧はあるのに酸素でない誤接続や汚染は表していません（実機ではボンベを開けても 1 次圧調整器のほうが圧が低いので流れず、配管のホースを外す必要があります）。復旧したあとにボンベのバルブを閉め忘れても、この教材では何も起きません（実機では配管圧が下がった隙にボンベが静かに消耗します）。酸素が途絶えたときに同時にすべきこと（自己膨張式バッグの用意、新鮮ガス流量を絞ってボンベを節約すること、応援を呼ぶこと）は、画面には出ません。アラームは実機と同じく、条件を満たしてすぐ出るものと、しばらく続いてから出るものがあります（吸気 CO2 上昇は条件が 15 秒続いてから、分時換気量下限は機器が動き出して 45 秒経ってから＝画面の時計では約 33 秒から）。遅れているあいだも患者の状態は進んでいます。アラームが出ていないことを根拠にせず、数値と波形を見てください。条件が一瞬でも途切れると、この待ち時間は 0 に戻ります。分時換気量下限の抑止は、実機では「より大きな呼吸サポートへの変更」の後だけですが、この教材はどの向きのモード変更でも抑止します。無呼吸アラームはこの教材では「呼吸が始まらないこと」で判定していて、実機のカプノメータによる無呼吸（CO2 が出てこないこと）とは別のものです。アラームはラッチしないので、原因が解消すると画面から消えます（見落とした一過性のアラームは「これまでの出来事」で辿ってください）。アラーム音と消音（実機は最大 2 分）、ALARM RESET による格下げ・抑制は、この教材にありません。O2 吸入（Aux. O2）は鼻腔カニューレ用のアウトレットへ出るだけで、呼吸回路にも患者にも効きません（この教材にマスクや鼻腔カニューレでの酸素投与はありません）。緊急時 O2 供給（Add. O2）は、ガスミキサーを通らない純酸素として呼吸回路に入り、麻酔薬を薄めます。どちらもボンベから引いているときは残圧を減らします。リークは大きさが 1 種類で、漏れる場所（回路・気管チューブのカフ・サンプリング系）を区別しません。リークから外気が混じって回路の酸素濃度や麻酔薬濃度が動くことも表さないので、リーク中の吸入濃度は実際より高めに出ます。余剰ガス排除の閉塞と APL 弁の全閉は、どちらも「回路の出口が塞がる」ことにまとめ、溜まった圧を PEEP と吸気圧に上乗せして表します。回路と肺の気量を厳密に分けていないので、圧の上がる速さは目安です。圧が上がっても、このモデルでは肺が過膨張して死腔が増える効果と静脈還流の低下は平均気道内圧ぶんしか表れず、シャントはむしろ改善する向きに計算されます（酸素化を良く見積もります）。圧力リリーフバルブの開く圧も、閉塞のアラームの閾値も、専門家の確認待ちです（MR-037）。APL 弁は実機と同じく上げるほど閉じ、上端の 70 cmH2O を閉め切りとして扱います（実機にある「開放」位置は表していません）。気道内圧上限 Pmax は吸気を打ち切るだけなので、溜まった圧そのものは止められません（圧が高いまま続くことがあります）。実機の余剰ガス排除には自前の陽圧開放があり、この教材はそれも塞がった想定です。リーク中でも圧規定換気では吸気圧も PEEP も保たれますが、実機はガスの供給量に限りがあるので「吸気圧未達」「一回換気量未達」も出ます。用手換気でバッグが潰れていく手応えも表していません。急速酸素供給を押しても、APL 弁を途中まで絞っただけでは気道内圧は上がりません（実機は加圧されます。MR-030）。回路の圧が動いている間は、プラトー圧などの測定値が繰り返し無効になって消えます。溜まった圧で気道内圧が上限 Pmax を超え続けると、すべての呼吸が打ち切られて換気されなくなりますが、回路はつながったままなので EtCO2 は直前の値で止まり、無呼吸のアラームも鳴りません。リークのときの EtCO2 は、この教材では PaCO2 と一緒に上がりますが、実際の患者では死腔のぶん薄まって下がることが多く、EtCO2 だけでリークの有無は判断できません（『臨床麻酔科学書』PDF p.294）。酸素を濃く流していればリークで換気量が 3 分の 1 になっても SpO2 は下がりません（これは実際どおりで、SpO2 が正常なことはリークを否定しません）。回路内圧が上がったときに表していない重大なこと: 静脈還流と心拍出量の低下（表示の血圧は下限 40 mmHg で止まります）、気胸・縦隔気腫・皮下気腫などの圧外傷、頭蓋内圧の上昇、過膨張によるコンプライアンスの低下。実際の患者では数十秒で循環が破綻し、肺が不可逆的に傷みます。CO2 吸収剤の容量・破過の進み方・吸気 CO2 と気道内圧下限のアラームの閾値は、いずれも出典が無く専門家の確認待ちです（MR-034）。トラブルの注入やシナリオで吸収剤を使い切らせると、残りが一瞬で 0 % に跳びます（実機は数時間かけて消耗し、破過も段階的です）。この教材が表すのは容量の使い切りだけで、乾燥したソーダライムが麻酔薬と反応して一酸化炭素や熱を出す危険は別のことで、表していません。吸気 CO2 が上がってもモニタのカプノグラムの基線は持ち上がりません（数値の EtCO2 と吸気 CO2 で見てください）。患者の体内の CO2 貯蔵を表していないので、吸収剤が枯れたときの吸気 CO2 と PaCO2 は、実際より速く上がって、実際より低いところで頭打ちになります。回路に CO2 が溜まっても表示の吸入酸素濃度はそのぶん薄まりません。MAC は年齢で補正した呼気終末濃度の倍数で、鎮静の深さを直接示す指標ではありません（麻酔深度モニタはありません）。麻酔薬が血圧を下げる大きさ・圧受容器反射の減弱・自発呼吸の抑制の係数も専門家の確認待ちです（MR-022・MR-023・MR-031）。麻酔薬の取り込みは 1 区画の近似なので、長時間の麻酔での深さの頭打ちと覚醒の遅れ（脂肪への蓄積）は表しません。濃く吸わせても自発呼吸は止まりません。気化器を別の薬に替えると前の薬は瞬時に消えます（実機は数分かけて洗い出します）。吸入麻酔薬濃度のアラームはまだありません。' })),
  );

  // ---- 患者の条件（気道の機器は同時に 1 台なので、人工呼吸器パネルとは同時に出ない）----
  const presetSel = el('select', { id: 'anes-preset' }, ...Object.keys(PATIENT_PRESETS).map((k) => el('option', { value: k, textContent: PRESET_LABELS[k] ?? k })));
  presetSel.addEventListener('change', () => { session.restart(presetSel.value, { change: (p) => withSpont(p, spont) }); });
  const spontRow = (id: string, label: string, r: { min: number; max: number }, key: keyof Spont) => {
    const input = el('input', { type: 'number', id, min: String(r.min), max: String(r.max), step: '1', value: '0' });
    input.setAttribute('aria-label', label);
    input.addEventListener('change', () => {
      const v = Number.isFinite(input.valueAsNumber) ? Math.min(r.max, Math.max(r.min, input.valueAsNumber)) : spont[key];
      input.value = String(v);
      spont = { ...spont, [key]: v };
      session.sim = { ...session.sim, patient: withSpont(session.sim.patient, spont) };
    });
    return { input, row: el('label', { className: 'vent-field' }, el('span', {}, label, el('small', { className: 'spec-todo', textContent: `${r.min}–${r.max} 要確認` })), input) };
  };
  const effort = spontRow('anes-effort', '自発呼吸の吸気努力 [cmH2O]（0 で自発なし）', SPONT_RANGE.effort, 'spontaneousEffortCmH2O');
  const rate = spontRow('anes-spontRate', '自発呼吸の回数 [/min]', SPONT_RANGE.rate, 'spontaneousRrPerMin');
  patientRoot.append(el('h3', { textContent: '患者の条件' }), el('label', { className: 'vent-field' }, el('span', { textContent: '患者' }), presetSel), effort.row, rate.row);

  session.explain.set('anesthesia', (code) => {
    const s = st(), cur = set(), ms = minuteStats(s.vent);
    switch (code) {
      case 'PAW_HIGH': return `直近の呼吸で気道内圧が上限 ${cur.pmaxCmH2O} cmH2O に達し、吸気を打ち切りました`;
      case 'APNEA': return `最後の呼吸から ${cur.apneaS} 秒以上たちました`;
      case 'MV_LOW': return `分時換気量 ${fmtNear(ms.MV, cur.mvLoLpm, 1)} L/min（下限 ${cur.mvLoLpm}）`;
      case 'FIO2_LOW': return `O2 センサーの表示 ${fmtNear(s.sensorFo2 * 100, cur.fio2LoPct)} %（下限 ${cur.fio2LoPct}）。新鮮ガスの流量と酸素濃度を確かめてください`;
      case 'PEEP_LOW': return `直近の呼吸の最高気道内圧 ${fmt(s.vent.circuitOpen ? 0 : s.vent.last?.PIP)} cmH2O が PEEP ＋ ${ANES.peepLowMarginCmH2O.value} cmH2O に届きません。回路の外れ・リーク・新鮮ガス不足を確かめてください`;
      case 'FICO2_HIGH': return `吸気 CO2 ${fmt(inspiredCo2MmHg(s.circuit), 1)} mmHg（上限 ${ANES.fico2HighMmHg.value}）。循環式回路で吸気に CO2 が残るのは CO2 の再呼吸です（低流量でガスを再呼吸すること自体は正常で、異常なのは CO2 が戻ること）。CO2 吸収剤の残りは ${fmt(absorberRemaining(s.circuit) * 100)} %。実機では一方向弁の不良・吸収剤の偏流・サンプリング系の不具合でも起こります（この教材は吸収剤の消耗だけを表します）`;
      case 'O2_SUPPLY_LOW': return onCylinder(s, cur)
        ? `酸素の配管が途絶えています。いまは酸素ボンベ（残圧 ${fmt(s.cylinderPressureMPa, 1)} MPa）から供給しています。配管を確かめ、ボンベを使い切る前に復旧してください`
        : `酸素の配管が途絶えています。新鮮ガスは空気になり、急速酸素供給も効きません。${cur.cylinderOpen ? '酸素ボンベも空です。交換してください' : '酸素ボンベのバルブを開けてください'}`;
      case 'O2_CYLINDER_EMPTY': return '酸素ボンベが空です。配管からの供給を確かめ、ボンベを交換してください';
      case 'O2_CYLINDER_LOW': return `酸素ボンベの残圧 ${fmt(s.cylinderPressureMPa, 1)} MPa（${ANES.cylinderLowMPa.value} MPa 未満は交換）`;
      case 'ADD_O2_ACTIVE': {
        const add = addO2Lpm(s, cur);
        return `${add > 0 ? `緊急時 O2 供給（Add. O2）で ${add} L/min の純酸素が呼吸回路に入っています。ガスミキサーを通らないので麻酔薬が薄まります` : 'O2 スイッチが緊急時 O2 供給（Add. O2）のままです'}。終わったら O2 流量計を閉じ、O2 吸入（Aux. O2）に戻してください`;
      }
      case 'PAW_SUSTAINED': return `回路に ${fmt(s.backPressureCmH2O, 1)} cmH2O の圧が溜まったまま抜けません。余剰ガス排除の閉塞、用手換気・自発呼吸での APL 弁の閉め過ぎ、新鮮ガスの流し過ぎを確かめてください。この教材は心拍出量の低下・心停止も、気胸などの圧外傷も表しません。表示が落ち着くのを待たずに原因を外してください`;
      case 'PRESSURE_RELIEF': return `回路の圧が ${ANES.reliefPressureCmH2O.value} cmH2O に達し、内部の圧力リリーフバルブが開きました。これ以上は上がりませんが、患者には過大な圧がかかっています`;
      case 'ROOM_AIR_ENTRAINMENT': return `新鮮ガス ${cur.freshGasFlowLpm} L/min では患者を換気するガスが足りず、${fmt(s.circuit.entrainedLpm * 1000)} mL/min の室内気が入っています。回路の酸素濃度が室内気に引かれて下がります`;
      default: return '';
    }
  });

  const drawNumbers = () => {
    const s = st(), cur = set(), ms = minuteStats(s.vent), g = session.sim.patient.gasExchange;
    const items: [string, string][] = [
      ['最高気道内圧 PIP', `${fmt(s.vent.last?.PIP)} cmH2O`],
      ['呼気一回換気量 VTe', `${fmt(s.vent.last?.VTe)} mL`],
      ['分時換気量 MV', `${fmt(ms.MV, 1)} L/min`],
      ['呼吸回数 f', `${fmt(ms.f)} /min`],
      ['吸入酸素濃度 FiO2', `${fmt(s.sensorFo2 * 100)} %`],
      ['EtCO2', `${fmt(g.etco2MmHg)} mmHg`],
      ['吸気 CO2 FiCO2', `${fmt(inspiredCo2MmHg(s.circuit), 1)} mmHg`],
      ['CO2 吸収剤の残り（教育用）', `${fmt(absorberRemaining(s.circuit) * 100)} %`],
      ['酸素ボンベの残圧', `${fmt(s.cylinderPressureMPa, 1)} MPa`],
      ['回路に溜まった圧（教育用）', `${fmt(s.backPressureCmH2O, 1)} cmH2O`],
      ['用手の吸気圧', cur.mode === 'MAN' ? `${manualPinspCmH2O(cur)} cmH2O` : '–'],
      [`吸気麻酔薬濃度 Fi(${AGENTS[s.agent.agent].label})`, `${fmt(s.agent.inspiredPct, 2)} Vol%`],
      [`呼気終末濃度 Et(${AGENTS[s.agent.agent].label})`, `${fmt(s.agent.alveolarPct, 2)} Vol%`],
      ['MAC', `${fmt(g.anesthetic?.mac, 2)}`],
    ];
    update(numerics, items.join() + alarmKey(session, 'anesthesia'), () => items.map(([k, v]) =>
      el('div', { className: alarmClass(session, 'anesthesia', NUMERIC_CODES[k] ?? []) }, el('dt', { textContent: k }), el('dd', { textContent: v }))));
    drawAlarms(alarmList, session, 'anesthesia');
  };

  session.panels.push({
    onRestart: () => {
      waves.clear();
      const r = session.sim.patient.respiratory;
      spont = { spontaneousEffortCmH2O: r.spontaneousEffortCmH2O ?? 0, spontaneousRrPerMin: r.spontaneousRrPerMin ?? 0 };
      effort.input.value = String(spont.spontaneousEffortCmH2O);
      rate.input.value = String(spont.spontaneousRrPerMin);
      presetSel.value = session.presetId;
      errorBox.replaceChildren();
      errorBox.removeAttribute('role');
      resetDraft();
      for (const [k, input] of inputs) input.value = String(draft[k]);
    },
    onTick: () => { const s = st().vent; waves.push(s.Paw, s.Qm * 60, s.volTrace); },
    onFrame: () => { waves.draw(); drawNumbers(); drawTroubles(); drawHardKeys(); },
  });
  resetDraft();
  drawTroubles();
  drawHardKeys();
  // 「すべての設定」の入力欄を下書きに合わせる
  for (const [k, input] of inputs) input.value = String(draft[k]);
  // O2 フラッシュは押している間だけなので、既定（押していない）に戻しておく
  setFlush(false);
}
