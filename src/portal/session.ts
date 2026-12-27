import type { EventBus } from '../core/bus/eventBus';
import { TICK_MS } from '../core/clock/clock';
import { createPatient } from '../core/patient/presets';
import type { PatientState } from '../core/patient/types';
import { startScenario, stepScenario, type ScenarioRun, type TimelineEvent } from '../core/scenario/runner';
import { attach, prepare, setDeviceFault, setDeviceSettings, tick, type DeviceSlot, type Simulation } from '../core/simulation';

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
  /** 患者を入れ替える直前 */
  beforeRestart?(): void;
}

const MAX_FRAME_MS = 250; // タブが裏に回った後の追いつき計算を抑える

const VITAL_EVERY_MS = 1000;
const MAX_NOTES = 5;

/** 変わった設定だけを [項目, 前, 後] で返す。入れ子は limits.hr.low の形 */
function changes(from: unknown, to: unknown, path = ''): [string, unknown, unknown][] {
  if (typeof to !== 'object' || to === null) return from === to ? [] : [[path, from, to]];
  return Object.entries(to).flatMap(([k, v]) => changes((from as Record<string, unknown> | undefined)?.[k], v, path ? `${path}.${k}` : k));
}

export class Session {
  readonly panels: Panel[] = [];
  sim: Simulation;
  /** シナリオの実行中だけ設定される。null の間は何も記録しない */
  bus: EventBus | null = null;
  /** 確認済みのアラーム（機器:コード）。解除されたら消える */
  readonly acked = new Set<string>();
  /** 直前の操作（新しい順）。画面に見せるだけで、学習ログには入らない */
  notes: { tMs: number; text: string }[] = [];
  /** 機器ごとに、アラームの原因になった値と限界を文で返す */
  readonly explain = new Map<string, (code: string) => string>();
  private scenario: ScenarioRun | null = null;

  constructor(public presetId: string, devices: (patient: PatientState) => DeviceSlot[], private vitals: (sim: Simulation) => Record<string, number | null>) {
    const patient = createPatient(presetId);
    this.sim = prepare(patient, devices(patient));
  }

  /** シナリオの病態変化を再生している間は true（患者は選んだプリセットのままではない） */
  get inScenario(): boolean { return this.scenario !== null; }

  slot(id: string): DeviceSlot {
    const d = this.sim.devices.find((x) => x.module.id === id);
    if (!d) throw new Error(`機器 ${id} が接続されていない`);
    return d;
  }

  /** 機器の設定を変え、変わった項目を記録する。範囲外なら例外で、設定も記録も変わらない */
  changeSettings<T>(id: string, change: (s: T) => T): void {
    const before = this.slot(id).settings;
    this.sim = setDeviceSettings<T>(this.sim, id, change);
    for (const [key, from, to] of changes(before, this.slot(id).settings)) this.bus?.publish('device.setting.change', this.sim.tMs, { device: id, key, from, to });
  }

  /**
   * 機器のトラブルを起こす・直す（画面のスイッチとシナリオの timeline の共通の入口）。
   * 注入は必ず学習ログに残す。残さないと、採点も振り返りも「ログに無い介入」の結果を見ることになる
   * （工学レビュー 2026-12-25）。知らないトラブル名はここで例外になる
   */
  injectFault(device: string, fault: string, on: boolean, source: 'manual' | 'timeline'): void {
    this.sim = setDeviceFault(this.sim, device, fault, on);
    this.bus?.publish('scenario.trigger', this.sim.tMs, { action: 'device.fault', device, fault, on, source });
    // シナリオが仕掛けたトラブルは画面に書かない。書くと「これまでの出来事」に答えが出て、
    // 原因を読む課題が成り立たない（医学レビュー 2026-12-25）。記録には残るので後から再現できる
  }

  note(text: string): void {
    this.notes = [{ tMs: this.sim.tMs, text }, ...this.notes].slice(0, MAX_NOTES);
  }

  /** 出ているアラームをまとめて確認済みにする */
  acknowledge(id: string): void {
    for (const { code } of this.slot(id).alarms) {
      if (this.acked.has(`${id}:${code}`)) continue;
      this.acked.add(`${id}:${code}`);
      this.bus?.publish('device.alarm.ack', this.sim.tMs, { device: id, code });
    }
  }

  /** 患者を入れ替えて最初から始める。settings に無い機器は今の設定のまま。実行中のシナリオは終わる */
  restart(presetId: string, opts: { change?: (p: PatientState) => PatientState; settings?: Record<string, unknown>; timeline?: TimelineEvent[] } = {}): void {
    const patient = (opts.change ?? ((p) => p))(createPatient(presetId));
    // 検査に通らなければここで例外になり、今の状態を変えない。
    // つながっている機器の注入できるトラブル名を渡して、知らない名前を開始前に拒否する
    const knownFaults = Object.fromEntries(this.sim.devices.map((d) => [d.module.id, Object.keys(d.module.faults ?? {})]));
    const scenario = opts.timeline ? startScenario(opts.timeline, knownFaults) : null;
    const next = prepare(patient, this.sim.devices.map((d) => attach(d.module, patient, opts.settings?.[d.module.id] ?? d.settings)));
    for (const p of this.panels) p.beforeRestart?.();
    this.sim = next;
    this.scenario = scenario;
    this.presetId = presetId;
    this.acked.clear();
    this.notes = [];
    for (const p of this.panels) p.onRestart();
  }

  /** 時間の進行を始める。返り値を呼ぶと止まる（気道の機器を入れ替えて Session を作り直すときに使う） */
  start(): () => void {
    let lastFrame: number | null = null, carryMs = 0, alive = true;
    const frame = (now: number) => {
      carryMs += lastFrame === null ? 0 : Math.min(MAX_FRAME_MS, now - lastFrame);
      lastFrame = now;
      for (; carryMs >= TICK_MS; carryMs -= TICK_MS) {
        if (this.scenario) {
          const r = stepScenario(this.scenario, this.sim.patient, this.sim.tMs);
          this.scenario = r.run;
          if (r.patient !== this.sim.patient) this.sim = { ...this.sim, patient: r.patient };
          for (const f of r.faults) this.injectFault(f.device, f.fault, f.on, 'timeline');
        }
        const { sim, events } = tick(this.sim);
        this.sim = sim;
        for (const e of events) {
          // 解除されたとき、優先度が上がって出し直されたとき（段階 6f）は、確認済みを外す
          if (e.type === 'device.alarm.clear' || e.type === 'device.alarm.raise') this.acked.delete(`${String(e.payload.device)}:${String(e.payload.code)}`);
          this.bus?.publish(e.type, sim.tMs, e.payload);
        }
        if (this.bus && sim.tMs % VITAL_EVERY_MS === 0) this.bus.publish('patient.vital.sample', sim.tMs, { values: this.vitals(sim) });
        for (const p of this.panels) p.onTick();
      }
      for (const p of this.panels) p.onFrame();
      if (alive) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    return () => { alive = false; };
  }
}
