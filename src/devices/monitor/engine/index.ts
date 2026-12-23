import type { DeviceModule } from '../../../core/device';
import { initMonitorState, monitorAlarms, monitorNumerics, settleMonitor, stepMonitor, validateMonitorSettings, type MonitorState } from './monitor';
import type { MonitorSettings } from './params';

export * from './monitor';
export * from './params';

const monitor: DeviceModule<MonitorState, MonitorSettings> = {
  id: 'monitor',
  init: (patient, settings) => initMonitorState(patient, settings),
  validate: validateMonitorSettings,
  settle: settleMonitor,
  step: (patient, state, _settings, dtMs) => stepMonitor(patient, state, dtMs / 1000),
  effects: () => ({}), // 患者状態は読むだけ
  alarms: (_patient, state, settings) => monitorAlarms(monitorNumerics(state), settings),
};

export default monitor;
