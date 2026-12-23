import type { Alarm } from '../../../core/device';
import { createRng, nextRandom, type RngState } from '../../../core/clock/prng';
import type { PatientState } from '../../../core/patient/types';
import { DEFAULT_MONITOR_SETTINGS, MON as K, type Limit, type LimitKey, type MonitorSettings } from './params';
import { arterialShape, co2Shape, normalBeat } from './waveforms';

/**
 * 生体情報モニタ。PatientMonitor-sim の Generator・numerics・evaluateAlarms を純関数へ移植。患者状態は読むだけ。
 * 今の患者モデルが出す洞調律だけを扱う。それ以外の調律は誤った波形を出さないよう例外にする。
 * 未移植: 他の調律・PVC・ST、アーチファクト、機器トラブル、NIBP・CVP・PAP、トランスデューサ、発生遅延とラッチ（画面側）。
 */
interface Beat { t0: number; rr: number }
interface Smooth { hr: number; spo2: number; sys: number; dia: number; etco2: number }

export interface MonitorState {
  t: number;
  rng: RngState;
  beats: Beat[];
  nextBeat: number;
  smooth: Smooth;
  tempC: number | null;
  // 呼吸（気道流量から検出）
  breaths: number[]; // 吸気開始の時刻
  inspiring: boolean;
  phaseSince: number; // 今の吸気または呼気が始まった時刻
  inspS: number; // 直前の吸気・呼気の長さ。波形の位相を決める
  expS: number;
  lastBreathAt: number;
  sample: { ecgMv: number; abpMmHg: number; pleth: number; co2MmHg: number };
}

const targets = (p: PatientState): Smooth => ({
  hr: p.circulation.hrBpm, spo2: p.gasExchange.spo2Pct,
  sys: p.circulation.sbpMmHg, dia: p.circulation.dbpMmHg, etco2: p.gasExchange.etco2MmHg,
});

export function initMonitorState(patient: PatientState, _settings: MonitorSettings, seed = 1): MonitorState {
  return {
    t: 0, rng: createRng(seed), beats: [], nextBeat: 0.5, smooth: targets(patient), tempC: patient.circulation.tempC ?? null,
    breaths: [], inspiring: false, phaseSince: 0, inspS: 1, expS: 1.5, lastBreathAt: 0,
    sample: { ecgMv: 0, abpMmHg: patient.circulation.dbpMmHg, pleth: 0, co2MmHg: 0 },
  };
}

/** 開始時の準備が終わったら、平滑化した表示値を定常化後の患者に揃える */
export function settleMonitor(patient: PatientState, s: MonitorState): MonitorState {
  return { ...s, smooth: targets(patient), tempC: patient.circulation.tempC ?? null };
}

export function validateMonitorSettings(s: MonitorSettings): string[] {
  const missing = Object.keys(DEFAULT_MONITOR_SETTINGS.limits).filter((k) => !(k in s.limits)).map((k) => `${k}: 上下限が無い`);
  return missing.concat(Object.entries(s.limits).flatMap(([k, l]) =>
    !Number.isFinite(l.low) || !Number.isFinite(l.high) ? [`${k}: 上下限が数値でない`]
      : l.low < 0 ? [`${k}: 下限 ${l.low} は 0 以上にする`]
      : k === 'spo2' && l.high > 100 ? [`${k}: 上限 ${l.high} は 100 以下にする`]
      : l.low >= l.high ? [`${k}: 下限 ${l.low} は上限 ${l.high} より小さくする`] : []));
}

/** 拍動成分の合計。速い心拍では形を時間方向に縮める。PM pulseAt() */
function pulseAt(beats: Beat[], t: number, delayS: number): number {
  let v = 0;
  for (const b of beats) {
    const tau = (t - b.t0 - delayS) / Math.min(1, b.rr / 0.8);
    if (tau >= 0 && tau <= 1.5) v += arterialShape(tau);
  }
  return v;
}

/** 気道流量から吸気の開始と呼気の開始を見つける。流量の測定値が無い間（開始準備中）は無呼吸の時間を数えない */
function trackBreath(s: MonitorState, t: number, flowLps: number | undefined): Partial<MonitorState> {
  if (flowLps === undefined) return { lastBreathAt: t, phaseSince: t };
  // 無呼吸と判定したら数え直す。空白の時間を、再開後の呼吸数や波形の周期に含めない（波形は移植元と同じく 0 になる）
  // shortcut: リークで流量が 0 をまたがないと呼気を検出できず、ここで吸気と数え直す。リークを注入する段階で基線補正を入れる（MR-020）
  if (s.breaths.length && t - s.lastBreathAt >= K.apneaAlarmS.value) return { breaths: [], inspiring: false };
  if (!s.inspiring && flowLps > K.breathFlowLps.value) {
    return {
      inspiring: true, phaseSince: t, lastBreathAt: t, breaths: [...s.breaths, t].slice(-(K.rrAveragingBreaths.value + 1)),
      ...(s.breaths.length ? { expS: t - s.phaseSince } : {}),
    };
  }
  if (s.inspiring && flowLps < -K.breathFlowLps.value) return { inspiring: false, phaseSince: t, inspS: t - s.phaseSince };
  return {};
}

export function stepMonitor(patient: PatientState, s: MonitorState, dtS: number): MonitorState {
  if (patient.cardiacElectrical.rhythm !== 'sinus') throw new Error(`モニタが未対応の調律: ${patient.cardiacElectrical.rhythm}`);
  const target = targets(patient), k = 1 - Math.exp(-dtS / K.smoothingTauS.value);
  const smooth = { ...s.smooth };
  for (const key of Object.keys(smooth) as (keyof Smooth)[]) smooth[key] += (target[key] - smooth[key]) * k;

  const t = s.t + dtS;
  let beats = s.beats, nextBeat = s.nextBeat;
  while (t + K.beatLookaheadS.value >= nextBeat) {
    const rr = 60 / Math.max(smooth.hr, 1);
    beats = [...beats, { t0: nextBeat, rr }].slice(-12);
    nextBeat += rr;
  }

  const breath = { ...s, ...trackBreath(s, t, patient.respiratory.flowLps) };
  const inPhase = Math.min(1, (t - breath.phaseSince) / Math.max(dtS, breath.inspiring ? breath.inspS : breath.expS));
  const phase = breath.inspiring ? 0.4 * inPhase : 0.4 + 0.6 * inPhase;

  const [r1, rng1] = nextRandom(s.rng);
  const [r2, rng] = nextRandom(rng1);
  let ecg = 0;
  for (const b of beats) {
    const tau = t - b.t0;
    if (tau >= -0.25 && tau <= 0.8) ecg += normalBeat(tau, b.rr);
  }
  return {
    ...breath, t, rng, beats, nextBeat, smooth, tempC: patient.circulation.tempC ?? null,
    sample: {
      ecgMv: ecg + 0.01 * (r1 - 0.5),
      abpMmHg: smooth.dia + (smooth.sys - smooth.dia) * pulseAt(beats, t, K.arterialDelayS.value) + 0.3 * (r2 - 0.5),
      pleth: pulseAt(beats, t, K.plethDelayS.value),
      co2MmHg: breath.breaths.length ? co2Shape(phase, smooth.etco2, patient.respiratory.obstructiveAirway ?? false) : 0,
    },
  };
}

export interface MonitorNumerics {
  hrBpm: number | null; pauseS: number; spo2Pct: number; abpSys: number; abpDia: number; abpMean: number;
  /** breathSeen: 呼吸を 1 回以上検出している（呼吸数が決まる前も含む） */
  rrPerMin: number | null; breathSeen: boolean; apneaS: number; etco2MmHg: number; tempC: number | null;
}

/** 表示する数値。PM numerics()・measuredHR() */
export function monitorNumerics(s: MonitorState): MonitorNumerics {
  const past = s.beats.filter((b) => b.t0 <= s.t).map((b) => b.t0);
  const last = past.at(-1), prev = past.at(-2);
  const recent = past.slice(-K.hrAveragingBeats.value), first = recent[0];
  let hr: number | null;
  if (last === undefined || s.t - last > K.hrZeroAfterS.value) hr = s.t < K.hrZeroAfterS.value ? null : 0;
  else if (first === undefined || recent.length < 2) hr = Math.round(s.smooth.hr);
  else hr = Math.round((60 * (recent.length - 1)) / (last - first));

  const apneaS = s.t - s.lastBreathAt;
  const b0 = s.breaths[0], bn = s.breaths.at(-1);
  const rr = apneaS >= K.apneaAlarmS.value ? 0
    : b0 === undefined || bn === undefined || bn === b0 ? null
      : Math.round((60 * (s.breaths.length - 1)) / (bn - b0));
  const { sys, dia } = s.smooth;
  return {
    hrBpm: hr, pauseS: last === undefined ? 0 : Math.max(s.t - last, prev === undefined ? 0 : last - prev),
    spo2Pct: Math.round(Math.min(100, s.smooth.spo2)),
    abpSys: Math.round(sys), abpDia: Math.round(dia), abpMean: Math.round(dia + (sys - dia) / 3),
    rrPerMin: rr, breathSeen: s.breaths.length > 0, apneaS, etco2MmHg: Math.round(s.smooth.etco2), tempC: s.tempC,
  };
}

const PRIORITY = { high: 0, medium: 1, low: 2, info: 3 } as const;

/** PM evaluateAlarms() のうち洞調律で起こるもの。優先度の高い順 */
export function monitorAlarms(n: MonitorNumerics, set: MonitorSettings): Alarm[] {
  const out: Alarm[] = [];
  const add = (code: string, priority: Alarm['priority'], label: string) => out.push({ code, priority, label });
  const check = (key: LimitKey, code: string, value: number | null, low: string, high: string) => {
    const l: Limit = set.limits[key];
    if (value === null || l.on === false) return;
    if (value < l.low) add(`${code}_LOW`, 'medium', low);
    else if (value > l.high) add(`${code}_HIGH`, 'medium', high);
  };
  if (n.hrBpm === 0) add('ASYSTOLE', 'high', '心静止');
  else {
    if (n.pauseS >= K.pauseS.value) add('PAUSE', 'medium', 'ポーズ');
    check('hr', 'HR', n.hrBpm, '徐脈', '頻脈');
  }
  if (n.spo2Pct < K.spo2CriticalPct.value) add('SPO2_CRITICAL', 'high', 'SpO2 低下');
  else check('spo2', 'SPO2', n.spo2Pct, 'SpO2 下限', 'SpO2 上限');
  check('abpSys', 'ABP_SYS', n.abpSys, '収縮期血圧 下限', '収縮期血圧 上限');
  const breathing = n.rrPerMin !== null && n.rrPerMin > 0;
  const apnea = n.apneaS >= K.apneaAlarmS.value;
  if (apnea) add('APNEA', 'high', '無呼吸');
  else if (breathing) check('rr', 'RR', n.rrPerMin, '呼吸数 下限', '呼吸数 上限');
  // 呼気 CO2 が出ない（回路外れ・食道挿管など）。無呼吸の間も、再接続の後も、CO2 が戻るまで残す（移植元は消える。教員判断 2026-12-23）
  if ((n.breathSeen || apnea) && n.etco2MmHg < K.etco2AbsentMmHg.value) add('CO2_ABSENT', 'high', 'CO2 検出なし');
  else if (breathing) check('etco2', 'ETCO2', n.etco2MmHg, 'EtCO2 下限', 'EtCO2 上限');
  check('temp', 'TEMP', n.tempC, '体温 下限', '体温 上限');
  return out.sort((a, b) => PRIORITY[a.priority] - PRIORITY[b.priority]);
}
