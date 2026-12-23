// PatientMonitor-sim（移植元）の Generator と evaluateAlarms を Node で直接動かし、golden を採取する。
// 使い方: node tools/golden/capture-patient-monitor-sim.mjs <PatientMonitor-sim のフォルダ>
// 出力: tests/golden/patient-monitor-sim/sinus.json。乱数は CE-sim と同じ mulberry32（seed 1）を渡す。
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.argv[2];
if (!root) throw new Error('PatientMonitor-sim のフォルダを指定してください');
const load = (f) => import(pathToFileURL(resolve(root, 'js', f)).href);
const { Generator } = await load('waveforms.js');
const { DEFAULT_STATE } = await load('state.js');
const { evaluateAlarms } = await load('alarms.js');

const mulberry32 = (a) => () => {
  a = (a + 0x6d2b79f5) >>> 0;
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const r6 = (x) => (x == null ? null : Math.round(x * 1e9) / 1e9);
const DT = 0.004, N = 15 / DT;

// 15 秒。5 秒で値を変え、平滑化（3 秒）と心拍の予約も比較する
const waves = [[75, 120, 70, 98], [40, 90, 50, 92], [150, 160, 95, 84]].map(([hr, abpSys, abpDia, spo2]) => {
  const base = { ...DEFAULT_STATE, ibp2On: false, hr, abpSys, abpDia, spo2 };
  const change = { ...base, hr: hr + 20, abpSys: abpSys - 15, spo2: spo2 - 4 };
  const g = new Generator(base, mulberry32(1));
  const samples = [];
  for (let i = 1; i <= N; i++) {
    if (i === 1250) g.setState(change);
    const s = g.step(DT);
    if (i % 10 === 0) {
      const n = g.numerics();
      samples.push([r6(s.ecg), r6(s.ibp1), r6(s.pleth), n.hr, n.spo2, n.ibp1.sys, n.ibp1.dia, n.ibp1.mean, r6(n.pause)]);
    }
  }
  const pick = (s) => ({ hr: s.hr, sys: s.abpSys, dia: s.abpDia, spo2: s.spo2 });
  return { base: pick(base), change: pick(change), changeAt: 1250, every: 10, dtMs: 4, samples };
});

// 呼吸位相ごとの CO2 波形
const co2 = ['normal', 'bronchospasm'].map((co2Pattern) => {
  const g = new Generator({ ...DEFAULT_STATE, co2Pattern }, mulberry32(1));
  return { pattern: co2Pattern, etco2: 38, values: Array.from({ length: 101 }, (_, i) => r6(g.co2Shape(i / 100, 38, 0))) };
});

// アラーム: 1 項目ずつ境界の両側を振る
const normal = { hr: 75, pause: 0.8, spo2: 98, abp: { sys: 120 }, rr: 14, apnea: false, etco2: 38, temp: 36.8 };
const vary = [
  {}, ...[0, 49, 50, 120, 121, null].map((hr) => ({ hr })), ...[2.49, 2.5].map((pause) => ({ pause })),
  ...[84, 85, 89, 90, null].map((spo2) => ({ spo2 })), ...[89, 90, 160, 161].map((sys) => ({ abp: { sys } })),
  ...[7, 8, 30, 31].map((rr) => ({ rr })), { rr: 0, apnea: true }, ...[0, 4, 5, 24, 25, 50, 51].map((etco2) => ({ etco2 })),
  { rr: 0, apnea: true, etco2: 0 }, ...[35.4, 35.5, 38, 38.1].map((temp) => ({ temp })),
];
const alarms = [
  ...vary.map((v) => [v, 0]), ...[19.9, 20].map((a) => [{ rr: 0, apnea: true }, a]),
].map(([v, apneaSec]) => {
  const n = { ...normal, ...v };
  return { n: { ...n, abp: n.abp.sys }, apneaSec, out: evaluateAlarms(DEFAULT_STATE, n, { apneaSec }).map((a) => [a.id, a.level]).sort() };
});

const dir = join(process.cwd(), 'tests', 'golden', 'patient-monitor-sim');
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'sinus.json'), JSON.stringify({ origin: 'PatientMonitor-sim main 46fab0a', waves, co2, alarms }));
console.log(waves[0].samples.length, 'samples ×', waves.length, '/', alarms.length, 'alarm cases');
