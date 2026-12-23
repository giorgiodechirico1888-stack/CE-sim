import { TICK_MS } from '../../../core/clock/clock';
import { createPatient, PATIENT_PRESETS } from '../../../core/patient/presets';
import type { PatientState } from '../../../core/patient/types';
import { attach, prepare, setDeviceSettings, setDeviceState, tick, type Simulation } from '../../../core/simulation';
import ventilator, {
  DEFAULT_SETTINGS, minuteStats, releaseBackup, SETTING_RANGES,
  type Mode, type VentSettings, type VentState, type Wave,
} from '../engine';

/**
 * 人工呼吸器パネル（Phase 2b）。計算は Core/エンジン、ここは操作の受付と rAF での描画だけ（不変条件 5）。
 * 実時間との同期はこの UI 層で行う（エンジンには時刻を渡さない）。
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
  'adult-normal': '成人・正常肺', 'adult-ards-moderate': '成人・中等症 ARDS', 'adult-copd': '成人・COPD', 'adult-asthma': '成人・喘息',
};
const WAVE_LABELS: Record<Wave, string> = { square: '矩形波', decel: '漸減波', accel: '漸増波', sine: '正弦波' };
// 自発呼吸（患者側の条件）。vent-sim のスライダー sEff・sRate と、PSV 選択時の自動設定に合わせる
const EFFORT = { min: 0, max: 15, psv: 6 };
const SPONT_RATE = { min: 0, max: 35, psv: 18 };
const PRIORITY_ORDER = { high: 0, medium: 1, low: 2, info: 3 } as const;
const WINDOW_S = 10;
const SAMPLES = (WINDOW_S * 1000) / TICK_MS;
const MAX_FRAME_MS = 250; // タブが裏に回った後の追いつき計算を抑える

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

interface Spont { spontaneousEffortCmH2O: number; spontaneousRrPerMin: number }
const withSpont = (p: PatientState, spont: Spont): PatientState => ({ ...p, respiratory: { ...p.respiratory, ...spont } });

function newSim(preset: string, settings: VentSettings, spont: Spont): Simulation {
  const patient = withSpont(createPatient(preset), spont);
  return prepare(patient, [attach(ventilator, patient, settings)]);
}

export function mountVentilatorPanel(root: HTMLElement): void {
  let preset = 'adult-normal';
  let spont: Spont = { spontaneousEffortCmH2O: 0, spontaneousRrPerMin: 0 };
  let sim = newSim(preset, DEFAULT_SETTINGS, spont);
  const vs = () => sim.devices[0]?.state as VentState;
  const vset = () => sim.devices[0]?.settings as VentSettings;
  // 波形のリングバッファ（Paw, 流量 L/min, 肺気量 mL）
  const buf = { paw: new Float32Array(SAMPLES), flow: new Float32Array(SAMPLES), vol: new Float32Array(SAMPLES), i: 0 };

  // ---- 患者と操作 ----
  const presetSel = el('select', { id: 'vent-preset' }, ...Object.keys(PATIENT_PRESETS).map((k) => el('option', { value: k, textContent: PRESET_LABELS[k] ?? k })));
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
    sim = { ...sim, patient: withSpont(sim.patient, spont) };
  };
  const effort = spontRow('vent-effort', '自発呼吸の吸気努力 [cmH2O]（0 で自発なし）', EFFORT, 'spontaneousEffortCmH2O');
  const spontRate = spontRow('vent-spontRate', '自発呼吸の回数 [/min]', SPONT_RATE, 'spontaneousRrPerMin');
  const inputs = new Map<NumKey, HTMLInputElement>();
  const fieldRows = new Map<NumKey, HTMLElement>();
  const backupTags: HTMLElement[] = [];
  const makeFields = (fields: Field[]) => fields.map((f) => {
    const [min, max, source] = SETTING_RANGES[f.key];
    const input = el('input', { type: 'number', id: `vent-${f.key}`, step: String(f.step), min: String(min), max: String(max), title: `範囲 ${min}〜${max}（${source}）` });
    input.setAttribute('aria-label', f.label); // title（範囲と出典）は補足の説明として残す
    inputs.set(f.key, input);
    // 仕様区分のバッジ（CLAUDE.md）: 範囲を製品資料で確認できたものだけ「出典確認」
    const ok = source.startsWith('Evita') && !source.includes('VENT.'); // 下限がエンジンの未検証定数のもの（Ti）は除く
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
  };
  modeSel.addEventListener('change', showModeFields);
  vcBySel.addEventListener('change', showModeFields);

  applyBtn.addEventListener('click', () => {
    const next: Partial<VentSettings> = { mode: modeSel.value as Mode, vcBy: vcBySel.value as VcBy, wave: waveSel.value as Wave };
    // 今のモードで使わず表示もしていない項目は、現在の設定のまま
    for (const [k, input] of inputs) if (!fieldRows.get(k)?.hidden) next[k] = input.valueAsNumber;
    try {
      const toPsv = next.mode === 'PSV' && vset().mode !== 'PSV';
      sim = setDeviceSettings<VentSettings>(sim, 'ventilator', (s) => ({ ...s, ...next }));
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
  });

  presetSel.addEventListener('change', () => {
    preset = presetSel.value;
    sim = newSim(preset, vset(), spont);
    buf.paw.fill(0); buf.flow.fill(0); buf.vol.fill(0); buf.i = 0;
  });

  const circuitBtn = el('button', { type: 'button', id: 'vent-circuit' });
  circuitBtn.addEventListener('click', () => { sim = setDeviceState<VentState>(sim, 'ventilator', (s) => ({ ...s, circuitOpen: !s.circuitOpen })); });
  const holdBtn = (label: string, key: 'holdI' | 'holdE') => {
    const b = el('button', { type: 'button', textContent: label });
    b.addEventListener('click', () => { sim = setDeviceState<VentState>(sim, 'ventilator', (s) => ({ ...s, [key]: true })); });
    return b;
  };
  const backupBtn = el('button', { type: 'button', textContent: 'バックアップ解除' });
  backupBtn.addEventListener('click', () => { sim = setDeviceState<VentState>(sim, 'ventilator', releaseBackup); });

  // ---- 表示 ----
  const canvas = el('canvas', { width: 720, height: 360, id: 'vent-waves' });
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '気道内圧・流量・換気量の波形（直近 10 秒）');
  const numerics = el('dl', { className: 'vent-numerics', id: 'vent-numerics' });
  const alarmList = el('ul', { className: 'vent-alarms', id: 'vent-alarms' });
  alarmList.setAttribute('role', 'status');
  alarmList.setAttribute('aria-live', 'polite');

  root.append(
    el('h2', { textContent: '人工呼吸器' }),
    el('div', { className: 'vent-layout' },
      el('section', { className: 'vent-controls' },
        el('label', { className: 'vent-field' }, el('span', { textContent: '患者' }), presetSel),
        effort.row, spontRate.row,
        el('label', { className: 'vent-field' }, el('span', { textContent: '換気モード' }), modeSel),
        el('fieldset', {}, el('legend', { textContent: '換気設定' }), ...vcRows, ...makeFields(VENT_FIELDS)),
        el('fieldset', {}, el('legend', { textContent: 'アラーム設定' }), ...makeFields(ALARM_FIELDS)),
        applyBtn, errorBox,
        el('div', { className: 'vent-actions' }, circuitBtn, holdBtn('吸気ホールド', 'holdI'), holdBtn('呼気ホールド', 'holdE'), backupBtn),
      ),
      el('section', { className: 'vent-display' }, canvas, el('h3', { textContent: 'アラーム' }), alarmList, el('h3', { textContent: '測定値' }), numerics),
    ),
    el('p', { className: 'note', textContent: '「出典確認」は設定範囲を製品資料で確認した項目、「要確認」は専門家の確認待ちです（詳しい出典は入力欄にカーソルを合わせると表示）。波形・測定値は教育用モデルの計算値で、未検証の係数を含みます。回路開放時の SpO2 の下がり方は、30 秒程度までの短い開放でも目安です。長い開放では低下を小さく見積もる可能性があり、再接続後の回復は実際より速く表示されることがあります。吸引の陰圧と、開放で胸腔内圧が下がることによる血圧の変化は表していません。' }),
  );
  fillForm();

  // ---- 描画 ----
  const ctx = canvas.getContext('2d');
  const traces = [
    { data: buf.paw, label: 'Paw [cmH2O]', min: -5, max: 50, color: '#d97706' },
    { data: buf.flow, label: 'Flow [L/min]', min: -90, max: 90, color: '#2563eb' },
    { data: buf.vol, label: 'Volume [mL]', min: 0, max: 900, color: '#059669' },
  ];
  const drawWaves = () => {
    if (!ctx) return;
    const w = canvas.width, h = canvas.height / traces.length;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    traces.forEach((t, row) => {
      // 既定の目盛を超えたら整数倍に広げる（頭が切れるとプラトーに見えるため）
      const k = Math.max(1, Math.ceil(Math.max(...t.data.map(Math.abs)) / t.max)), min = t.min * k, max = t.max * k;
      const y0 = row * h, y = (v: number) => y0 + h - ((Math.max(min, v) - min) / (max - min)) * h;
      ctx.strokeStyle = '#ccc'; ctx.beginPath(); ctx.moveTo(0, y(0)); ctx.lineTo(w, y(0)); ctx.stroke();
      ctx.fillStyle = '#333'; ctx.fillText(`${t.label}（${min}〜${max}）`, 4, y0 + 12);
      ctx.strokeStyle = t.color; ctx.beginPath();
      for (let j = 0; j < SAMPLES; j++) {
        const v = t.data[(buf.i + j) % SAMPLES] ?? 0, x = (j / SAMPLES) * w;
        if (j === 0) ctx.moveTo(x, y(v)); else ctx.lineTo(x, y(v));
      }
      ctx.stroke();
    });
  };
  const fmt = (v: number | null | undefined, d = 0) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : v.toFixed(d));
  // 毎フレーム作り直すと読み上げが鳴り続けるので、内容が変わったときだけ差し替える
  const shown = new Map<HTMLElement, string>();
  const update = (box: HTMLElement, key: string, build: () => Node[]) => {
    if (shown.get(box) === key) return;
    shown.set(box, key);
    box.replaceChildren(...build());
  };
  const drawNumbers = () => {
    const s = vs();
    // 回路開放中と再接続後の 1 呼吸目が終わるまでは、開放前の測定値を出さない（EtCO2 の MR-012 と同じ考え方）
    const fresh = (atS: number) => s.offEnd === null || atS > s.offEnd;
    const last = s.last && fresh(s.last.t) ? s.last : null;
    const pplat = s.pplat && fresh(s.pplat.at) ? s.pplat.value : null, peepTotal = s.peepTotal && fresh(s.peepTotal.at) ? s.peepTotal.value : null;
    const ms = minuteStats(s), g = sim.patient.gasExchange, c = sim.patient.circulation;
    const items: [string, string][] = [
      ['最高気道内圧 PIP', `${fmt(last?.PIP)} cmH2O`], ['プラトー圧', `${fmt(pplat)} cmH2O`],
      ['総 PEEP', `${fmt(peepTotal)} cmH2O`], ['呼気一回換気量 VTe', `${fmt(last?.VTe)} mL`],
      ['分時換気量 MV', `${fmt(ms.MV, 1)} L/min`], ['呼吸回数 f', `${fmt(ms.f)} /min`],
      ['EtCO2', `${fmt(g.etco2MmHg)} mmHg`], ['SpO2（患者）', `${fmt(g.spo2Pct)} %`],
      ['PaCO2（患者）', `${fmt(g.paco2MmHg)} mmHg`], ['血圧（患者）', `${fmt(c.sbpMmHg)}/${fmt(c.dbpMmHg)} mmHg`],
    ];
    update(numerics, items.join(), () => items.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
    const alarms = [...(sim.devices[0]?.alarms ?? [])].sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]);
    update(alarmList, alarms.map((a) => a.code).join(), () => (alarms.length
      ? alarms.map((a) => el('li', { className: `alarm-${a.priority}`, textContent: a.label }))
      : [el('li', { textContent: 'アラームなし' })]));
    circuitBtn.textContent = s.circuitOpen ? '回路を接続' : '回路を開放（開放式吸引）';
    backupBtn.disabled = !s.backup;
  };

  let lastFrame: number | null = null, carryMs = 0;
  const frame = (now: number) => {
    carryMs += lastFrame === null ? 0 : Math.min(MAX_FRAME_MS, now - lastFrame);
    lastFrame = now;
    for (; carryMs >= TICK_MS; carryMs -= TICK_MS) {
      sim = tick(sim).sim;
      const s = vs();
      buf.paw[buf.i] = s.Paw; buf.flow[buf.i] = s.Qm * 60; buf.vol[buf.i] = s.volTrace;
      buf.i = (buf.i + 1) % SAMPLES;
    }
    drawWaves();
    drawNumbers();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
