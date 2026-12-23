import { TICK_MS } from '../core/clock/clock';
import { attach, prepare, tick, type DeviceSlot, type Simulation } from '../core/simulation';
import type { PatientState } from '../core/patient/types';

/**
 * 1 つの共通患者を複数の機器パネルで共有する。実時間との同期はここだけで行う（エンジンには時刻を渡さない）。
 * パネルは sim を読んで描画し、操作のときだけ sim を差し替える。
 */
export interface Panel {
  /** 1 ティック進むたび（波形の記録） */
  onTick(): void;
  /** 1 フレームごと（描画） */
  onFrame(): void;
  /** 患者を入れ替えたとき */
  onRestart(): void;
}

const MAX_FRAME_MS = 250; // タブが裏に回った後の追いつき計算を抑える

export class Session {
  readonly panels: Panel[] = [];
  constructor(public sim: Simulation) {}

  slot(id: string): DeviceSlot {
    const d = this.sim.devices.find((x) => x.module.id === id);
    if (!d) throw new Error(`機器 ${id} が接続されていない`);
    return d;
  }

  /** 機器の設定は保ったまま、患者を入れ替えて最初から始める */
  restart(patient: PatientState): void {
    this.sim = prepare(patient, this.sim.devices.map((d) => attach(d.module, patient, d.settings)));
    for (const p of this.panels) p.onRestart();
  }

  start(): void {
    let lastFrame: number | null = null, carryMs = 0;
    const frame = (now: number) => {
      carryMs += lastFrame === null ? 0 : Math.min(MAX_FRAME_MS, now - lastFrame);
      lastFrame = now;
      for (; carryMs >= TICK_MS; carryMs -= TICK_MS) {
        this.sim = tick(this.sim).sim;
        for (const p of this.panels) p.onTick();
      }
      for (const p of this.panels) p.onFrame();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
}
