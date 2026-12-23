import { TICK_MS } from '../core/clock/clock';
import { createPatient } from '../core/patient/presets';
import type { PatientState } from '../core/patient/types';
import { startScenario, stepScenario, type ScenarioRun, type TimelineEvent } from '../core/scenario/runner';
import { attach, prepare, tick, type DeviceSlot, type Simulation } from '../core/simulation';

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
  sim: Simulation;
  private scenario: ScenarioRun | null = null;

  constructor(public presetId: string, devices: (patient: PatientState) => DeviceSlot[]) {
    const patient = createPatient(presetId);
    this.sim = prepare(patient, devices(patient));
  }

  slot(id: string): DeviceSlot {
    const d = this.sim.devices.find((x) => x.module.id === id);
    if (!d) throw new Error(`機器 ${id} が接続されていない`);
    return d;
  }

  /** 患者を入れ替えて最初から始める。settings に無い機器は今の設定のまま。実行中のシナリオは終わる */
  restart(presetId: string, opts: { change?: (p: PatientState) => PatientState; settings?: Record<string, unknown>; timeline?: TimelineEvent[] } = {}): void {
    const patient = (opts.change ?? ((p) => p))(createPatient(presetId));
    // 検査に通らなければここで例外になり、今の状態を変えない
    const scenario = opts.timeline ? startScenario(opts.timeline) : null;
    this.sim = prepare(patient, this.sim.devices.map((d) => attach(d.module, patient, opts.settings?.[d.module.id] ?? d.settings)));
    this.scenario = scenario;
    this.presetId = presetId;
    for (const p of this.panels) p.onRestart();
  }

  start(): void {
    let lastFrame: number | null = null, carryMs = 0;
    const frame = (now: number) => {
      carryMs += lastFrame === null ? 0 : Math.min(MAX_FRAME_MS, now - lastFrame);
      lastFrame = now;
      for (; carryMs >= TICK_MS; carryMs -= TICK_MS) {
        if (this.scenario) {
          const r = stepScenario(this.scenario, this.sim.patient, this.sim.tMs);
          this.scenario = r.run;
          if (r.patient !== this.sim.patient) this.sim = { ...this.sim, patient: r.patient };
        }
        this.sim = tick(this.sim).sim;
        for (const p of this.panels) p.onTick();
      }
      for (const p of this.panels) p.onFrame();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
}
