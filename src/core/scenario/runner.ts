import type { PatientState } from '../patient/types';

/**
 * シナリオの timeline（予約された病態変化）を、シミュレーション時刻どおりに患者へ反映する純関数。
 * 毎ティック、機器の step より前に呼ぶ（architecture §3 の順序 1）。
 * shortcut: patient.set・patient.ramp・device.fault だけに対応。message・when を使うシナリオを作るときに足す。採点は含まない
 */
export interface TimelineEvent { atS: number; when?: string; action: string; target?: string; value?: unknown; durationS?: number }

interface Active { target: string; atMs: number; durationMs: number; value: unknown; from?: number; fault?: boolean }
export interface ScenarioRun { pending: Active[] }
/** timeline が起こす機器のトラブル。Session が setDeviceFault に渡し、学習ログにも残す */
export interface FaultInjection { device: string; fault: string; on: boolean }

/** 生理モデルや機器が毎ティック計算する値（SpO2・血圧など）は、書いてもすぐ上書きされるので対象にしない */
const INPUT_TARGET = /^(respiratory\.\w+|gasExchange\.(vco2MlPerMin|hco3MEqPerL)|circulation\.tempC)$/;

/**
 * timeline を実行できる形に直す。開始前にすべて検査し、1 つでも読めなければ例外にする。
 * knownFaults は機器 ID → その機器に注入できるトラブル名（manifest の faults）。
 * 渡すと、つながっていない機器や知らないトラブル名を開始前に拒否する
 */
export function startScenario(timeline: TimelineEvent[], knownFaults?: Record<string, string[]>): ScenarioRun {
  const pending = timeline.map((ev, i) => {
    const at = `timeline[${i}]`;
    if (ev.when !== undefined) throw new Error(`${at}: 条件トリガ when は未対応`);
    if (ev.action !== 'patient.set' && ev.action !== 'patient.ramp' && ev.action !== 'device.fault') throw new Error(`${at}: ${ev.action} は未対応`);
    if (!ev.target) throw new Error(`${at}: target が無い`);
    if (ev.action === 'device.fault') {
      const [device = '', fault = '', ...rest] = ev.target.split('.');
      if (!device || !fault || rest.length) throw new Error(`${at}: device.fault の target は 機器.トラブル名 の形で書く（${ev.target}）`);
      if (typeof ev.value !== 'boolean') throw new Error(`${at}: device.fault の value は true（起こす）か false（直す）`);
      if (knownFaults && !knownFaults[device]) throw new Error(`${at}: 機器 ${device} がつながっていない`);
      if (knownFaults && !knownFaults[device]?.includes(fault)) throw new Error(`${at}: ${device} に無いトラブル: ${fault}`);
      return { target: ev.target, atMs: ev.atS * 1000, durationMs: 0, value: ev.value, fault: true };
    }
    if (!INPUT_TARGET.test(ev.target)) throw new Error(`${at}: ${ev.target} は患者の入力項目でない`);
    const ramp = ev.action === 'patient.ramp';
    if (ramp && (typeof ev.value !== 'number' || !(ev.durationS && ev.durationS > 0))) throw new Error(`${at}: ramp には数値の value と正の durationS が必要`);
    return { target: ev.target, atMs: ev.atS * 1000, durationMs: ramp ? (ev.durationS ?? 0) * 1000 : 0, value: ev.value };
  });
  // 同じ項目の変化が重なると、どちらの値になるか決まらない
  const sorted = [...pending].sort((a, b) => a.atMs - b.atMs);
  sorted.forEach((a, i) => {
    if (sorted.slice(i + 1).some((b) => b.target === a.target && b.atMs <= a.atMs + a.durationMs)) throw new Error(`timeline の ${a.target} の変化が重なっている`);
  });
  return { pending };
}

type Tree = Record<string, unknown>;
const get = (o: unknown, path: string[]): unknown => path.reduce<unknown>((x, k) => (x as Tree | undefined)?.[k], o);
const set = (o: Tree, [k = '', ...rest]: string[], v: unknown): Tree => ({ ...o, [k]: rest.length ? set(o[k] as Tree, rest, v) : v });

/** 時刻 tMs までに起こるはずの変化を反映する。ramp は開始時点の患者の値から直線で変える */
export function stepScenario(run: ScenarioRun, patient: PatientState, tMs: number): { run: ScenarioRun; patient: PatientState; faults: FaultInjection[] } {
  if (!run.pending.some((e) => tMs >= e.atMs)) return { run, patient, faults: [] };
  let p = patient;
  const pending: Active[] = [];
  const faults: FaultInjection[] = [];
  for (const e of run.pending) {
    if (tMs < e.atMs) { pending.push(e); continue; }
    if (e.fault) {
      const [device = '', fault = ''] = e.target.split('.');
      faults.push({ device, fault, on: e.value === true });
      continue;
    }
    const path = e.target.split('.'), frac = e.durationMs ? Math.min(1, (tMs - e.atMs) / e.durationMs) : 1;
    const from = e.from ?? get(p, path);
    if (from === undefined) throw new Error(`${e.target} が患者の状態に無い`);
    p = set(p as unknown as Tree, path, frac >= 1 ? e.value : Number(from) + (Number(e.value) - Number(from)) * frac) as unknown as PatientState;
    if (frac < 1) pending.push({ ...e, from: Number(from) });
  }
  return { run: { pending }, patient: p, faults };
}
