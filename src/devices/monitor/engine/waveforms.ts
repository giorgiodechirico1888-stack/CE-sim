import { ART_SHAPE, LEAD_II as L } from './params';

/** 波形の形。PatientMonitor-sim js/waveforms.js の移植（洞調律・II 誘導・橈骨動脈・CO2 のみ）。τ は秒 */
const gauss = (x: number, s: number) => Math.exp(-(x * x) / (2 * s * s));

/** 正常 QRS（R 頂点が τ=0）。PM normalBeat() */
export function normalBeat(tau: number, rrS: number): number {
  const tPeak = 0.27 * Math.sqrt(Math.min(rrS, 1.5)); // QT は心拍数で短縮
  return L.p * gauss(tau + 0.16, 0.025) + L.q * gauss(tau + 0.03, 0.01) + L.r * gauss(tau, 0.012) +
    L.s * gauss(tau - 0.03, 0.014) + L.t * gauss(tau - tPeak, 0.055);
}

/** 動脈圧の形（正規化前）。PM arterialShape() */
function arterialRaw(tau: number): number {
  if (tau < 0) return 0;
  const a = ART_SHAPE, x = tau - a.peak;
  return gauss(x, x < 0 ? a.sl : a.sr) + a.notch * gauss(tau - a.notchT, a.notchW) +
    a.runoff * Math.exp(-tau / 0.3) * Math.min(1, tau / 0.1);
}
const PEAK = Math.max(...Array.from({ length: 1000 }, (_, i) => arterialRaw(i * 0.001)));
export const arterialShape = (tau: number) => arterialRaw(tau) / PEAK;

/** 1 呼吸分のカプノグラム。phase: 0〜0.4 吸気、0.4〜1 呼気。PM co2Shape() の normal と bronchospasm */
export function co2Shape(phase: number, etco2MmHg: number, obstructive: boolean): number {
  if (phase >= 0.45) {
    const x = phase - 0.45;
    return etco2MmHg * (obstructive
      ? (1 - Math.exp(-x / 0.2)) / (1 - Math.exp(-0.55 / 0.2)) // シャークフィン
      : (1 - Math.exp(-x / 0.04)) * (0.92 + (0.08 * x) / 0.55));
  }
  return phase < 0.05 ? etco2MmHg * Math.exp(-phase / 0.012) : 0;
}
