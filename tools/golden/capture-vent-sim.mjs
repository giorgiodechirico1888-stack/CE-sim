// vent-sim（移植元）を headless Chromium で動かし、人工呼吸器エンジンの golden トレースを採取する。
// 使い方: node tools/golden/capture-vent-sim.mjs <vent-sim の index.html のパス>
// 出力: tests/golden/vent-sim/<case>.json（コミットする。vent-sim 側の挙動が変わったら再採取して差分を確認）
// rAF ループは起動させず、applyCase → step() を直接呼ぶので壁時計に依存しない。
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const src = process.argv[2];
if (!src) throw new Error('vent-sim の index.html のパスを指定してください');

// vent-sim tests/helpers.mjs と同じアンカー。rAF の起動を内部公開フックに置き換える
const ANCHOR = 'requestAnimationFrame(t=>{lastFrame=t;frame(t);});';
const HOOK = 'window.__vs={sim,hist,meas,gas,S,P,applyCase,step,computeAlarms,minuteStats,minuteVA};';
const html = readFileSync(src, 'utf8');
if (html.split(ANCHOR).length !== 2) throw new Error('アンカーが見つからない（vent-sim の版が変わった）');
const dir = mkdtempSync(join(tmpdir(), 'ce-sim-golden-'));
const file = join(dir, 'index.html');
writeFileSync(file, html.replace(ANCHOR, HOOK));

export const CASES = {
  'vcv-normal': [{ mode: 'VCV' }, { type: 'normal' }],
  'vcv-decel': [{ mode: 'VCV', wave: 'decel' }, { type: 'normal' }],
  'vcv-flowset-sine': [{ mode: 'VCV', vcBy: 'flow', flow: 30, wave: 'sine' }, { type: 'normal' }],
  'vcv-ards-peep10-eip': [{ mode: 'VCV', VT: 400, PEEP: 10, EIP: 0.5 }, { type: 'ards' }],
  'vcv-copd-f25': [{ mode: 'VCV', f: 25 }, { type: 'copd' }],
  'vcv-plim': [{ mode: 'VCV', VT: 900, Plim: 25 }, { type: 'ards' }],
  'vcv-assist': [{ mode: 'VCV', f: 10 }, { type: 'normal', eff: 5, rate: 20 }],
  'vcv-disconnect': [{ mode: 'VCV' }, { type: 'normal', open: 30, openKind: 'open' }],
  'pcv-ards': [{ mode: 'PCV', Pinsp: 20, PEEP: 8 }, { type: 'ards' }],
  'psv-spont': [{ mode: 'PSV', PS: 10 }, { type: 'normal', eff: 6, rate: 18 }],
  'psv-apnea-backup': [{ mode: 'PSV', PS: 8, apnea: 10 }, { type: 'normal', eff: 0, rate: 0 }],
  'vcv-asthma-leak': [{ mode: 'VCV' }, { type: 'asthma', leak: true }],
};

const SECONDS = 15;
const EVERY = 20; // 20 ms ごとに記録

const browser = await chromium.launch();
const outDir = join(process.cwd(), 'tests', 'golden', 'vent-sim');
mkdirSync(outDir, { recursive: true });
try {
  for (const [name, [s, p]] of Object.entries(CASES)) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('ventsim.guide.v1', 'done'));
    await page.goto(pathToFileURL(file).href);
    const out = await page.evaluate(([s, p, seconds, every]) => {
      const v = window.__vs;
      v.applyCase(s, p);
      const clone = (o) => JSON.parse(JSON.stringify(o));
      const initial = { sim: clone(v.sim), hist: clone(v.hist), measLast: clone(v.meas.last), gas: clone(v.gas), S: clone(v.S), P: clone(v.P) };
      const samples = [];
      const n = seconds * 1000;
      for (let i = 1; i <= n; i++) {
        v.step();
        if (i % every === 0) {
          const x = v.sim;
          samples.push([x.t, x.Paw, x.Qm, x.V, x.co2, x.phase]);
        }
      }
      return {
        initial, samples,
        final: {
          hist: clone(v.hist), measLast: clone(v.meas.last), etco2: v.sim.etco2, backup: v.sim.backup,
          alarms: v.computeAlarms(), minuteStats: v.minuteStats(), minuteVA: v.minuteVA(),
        },
      };
    }, [s, p, SECONDS, EVERY]);
    if (errors.length) throw new Error(`${name}: ${errors.join('; ')}`);
    writeFileSync(join(outDir, `${name}.json`), JSON.stringify({ case: name, settings: s, patient: p, everyMs: EVERY, ...out }));
    console.log(`${name}: ${out.samples.length} samples, ${out.final.hist.length} breaths, alarms=${out.final.alarms.map((a) => a[1]).join('/')}`);
    await page.close();
  }
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
