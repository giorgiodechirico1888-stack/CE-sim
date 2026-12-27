import type { AlarmPolicy } from './alarm';
import type { PatientState } from './patient/types';
import type { PhysiologyInputs } from './patient/physiology';

/** 機器が発するイベント（アラームの発生・解除など）。Core が EventBus に載せる */
export interface DeviceEvent {
  type: 'device.alarm.raise' | 'device.alarm.clear' | 'device.mode.change';
  payload: Record<string, unknown>;
}

/**
 * 機器が患者へ与える作用（CLAUDE.md 不変条件 3: 機器は患者状態を直接書かない）。
 * physiology: 生理モデルへの入力（気道を担当する機器だけが返す）
 * patient: 測定値として PatientState に書く値（manifest の writes と一致させる）
 */
export interface DeviceEffects {
  physiology?: Partial<PhysiologyInputs>;
  patient?: {
    respiratory?: Partial<PatientState['respiratory']>;
    gasExchange?: Partial<PatientState['gasExchange']>;
  };
}

export interface DeviceModule<State, Settings> {
  id: string;
  /** 同時に 1 台しか使えないグループ（manifest の exclusiveGroup と一致させる。例: airway） */
  exclusiveGroup?: string;
  init(patient: PatientState, settings: Settings): State;
  /** 設定の検査（信頼境界）。エラー文字列の配列 */
  validate?(settings: Settings): string[];
  /** 設定が変わったときの内部状態の更新（例: モード変更でタイマをリセット） */
  onSettingsChange?(state: State, prev: Settings, next: Settings): State;
  /** 開始時の準備（prepare）で患者を定常化した後に、内部状態を患者へ揃える */
  settle?(patient: PatientState, state: State): State;
  /** dtMs だけ進めた新しい状態を返す。引数は変更しない */
  step(patient: PatientState, state: State, settings: Settings, dtMs: number): State;
  effects(patient: PatientState, state: State, settings: Settings): DeviceEffects;
  /** いまアラームの条件を満たしているか。時間の勘定（遅延・格上げ）は alarmPolicy と Core が受け持つ */
  alarms(patient: PatientState, state: State, settings: Settings): Alarm[];
  /** コードごとの発生遅延・優先度の格上げ（段階 6f）。書かないコードはそのまま出る */
  alarmPolicy?: Record<string, AlarmPolicy>;
  /**
   * 注入できるトラブル（名前 → 内部状態の切り替え）。画面のスイッチとシナリオの timeline が使う。
   * 名前は manifest の faults と一致させる（`setDeviceFault` が知らない名前を拒否する）
   */
  faults?: Record<string, { is(state: State): boolean; set(state: State, on: boolean): State }>;
}

export interface Alarm {
  code: string;
  priority: 'high' | 'medium' | 'low' | 'info';
  label: string;
}
