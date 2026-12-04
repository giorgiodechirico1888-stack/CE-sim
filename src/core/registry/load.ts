import devicesRegistry from '../../../registry/devices.json';
import scenariosRegistry from '../../../registry/scenarios.json';
import type { DeviceRegistryEntry, ScenarioRegistryEntry } from './validate';

// ビルド時に manifest / シナリオを同梱する（オフライン動作のため fetch しない）
const manifestModules = import.meta.glob('../../devices/*/manifest.json', { eager: true, import: 'default' });
const scenarioModules = import.meta.glob('../../../scenarios/*.json', { eager: true, import: 'default' });

const byRepoPath = (mods: Record<string, unknown>, prefix: string, repoPrefix: string) =>
  Object.fromEntries(Object.entries(mods).map(([k, v]) => [k.replace(prefix, repoPrefix), v]));

export function loadRegistries() {
  return {
    devices: devicesRegistry.devices as DeviceRegistryEntry[],
    manifests: byRepoPath(manifestModules, '../../devices/', 'src/devices/'),
    scenarios: scenariosRegistry.scenarios as ScenarioRegistryEntry[],
    scenarioFiles: byRepoPath(scenarioModules, '../../../scenarios/', 'scenarios/'),
  };
}
