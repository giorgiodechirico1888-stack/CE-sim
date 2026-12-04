import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import deviceManifestSchema from '../../../schemas/device-manifest.schema.json';
import scenarioSchema from '../../../schemas/scenario.schema.json';
import patientStateSchema from '../../../schemas/patient-state.schema.json';
import learningEventSchema from '../../../schemas/learning-event.schema.json';
import { PATIENT_PRESETS } from '../patient/presets';

// format（date 等）は値の妥当性ではなく注釈として扱う。ajv-formats を足さないための判断
const ajv = new Ajv2020({ allErrors: true, validateFormats: false });
const checkManifest = ajv.compile<DeviceManifest>(deviceManifestSchema);
const checkScenario = ajv.compile<Scenario>(scenarioSchema);
export const checkPatientState = ajv.compile(patientStateSchema);
export const checkLearningEvent = ajv.compile(learningEventSchema);

export interface DeviceManifest {
  id: string;
  status: string;
  reads: string[];
  writes: string[];
  exclusiveGroup?: string;
}
export interface DeviceRegistryEntry { id: string; manifest: string; enabled: boolean; order: number }
export interface ScenarioRegistryEntry { id: string; file: string; requires: string[]; status: string }
export interface Scenario { id: string; status: string; initialPatient: string; requires: { devices: string[] } }

const fmt = (errs: ErrorObject[] | null | undefined) =>
  (errs ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? ''}`);

/**
 * 機器・シナリオのレジストリを検証し、エラー文字列の配列を返す（空なら合格）。
 * manifests / scenarios は registry の manifest / file パスをキーにした読み込み済み JSON。
 */
export function validateRegistries(input: {
  devices: DeviceRegistryEntry[];
  manifests: Record<string, unknown>;
  scenarios: ScenarioRegistryEntry[];
  scenarioFiles: Record<string, unknown>;
}): string[] {
  const errors: string[] = [];
  const enabled = new Map<string, DeviceManifest>();

  for (const d of input.devices) {
    const m = input.manifests[d.manifest];
    if (m === undefined) {
      if (d.enabled) errors.push(`device ${d.id}: 有効だが manifest ${d.manifest} が無い`);
      continue;
    }
    if (!checkManifest(m)) {
      errors.push(...fmt(checkManifest.errors).map((e) => `device ${d.id}: ${e}`));
      continue;
    }
    const manifest = m;
    if (manifest.id !== d.id) errors.push(`device ${d.id}: manifest の id が ${manifest.id}`);
    if (d.enabled) enabled.set(d.id, manifest);
  }

  // 書き込み権: 同じパスを 2 台が書けるのは同じ exclusiveGroup（同時に 1 台）の場合だけ
  const writers = new Map<string, DeviceManifest>();
  for (const m of enabled.values()) {
    for (const path of m.writes) {
      const other = writers.get(path);
      if (other && !(other.exclusiveGroup && other.exclusiveGroup === m.exclusiveGroup)) {
        errors.push(`write conflict: ${path} を ${other.id} と ${m.id} が書く`);
      }
      writers.set(path, m);
    }
  }

  for (const s of input.scenarios) {
    const f = input.scenarioFiles[s.file];
    if (f === undefined) {
      errors.push(`scenario ${s.id}: ${s.file} が無い`);
      continue;
    }
    if (!checkScenario(f)) {
      errors.push(...fmt(checkScenario.errors).map((e) => `scenario ${s.id}: ${e}`));
      continue;
    }
    const sc = f;
    if (sc.id !== s.id) errors.push(`scenario ${s.id}: ファイルの id が ${sc.id}`);
    if (sc.status !== s.status) errors.push(`scenario ${s.id}: status が registry と不一致`);
    if (!(sc.initialPatient in PATIENT_PRESETS)) errors.push(`scenario ${s.id}: 患者プリセット ${sc.initialPatient} が無い`);
    for (const dev of sc.requires.devices) {
      if (!enabled.has(dev)) errors.push(`scenario ${s.id}: 機器 ${dev} が未登録または無効`);
    }
  }
  return errors;
}
