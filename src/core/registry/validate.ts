import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import deviceManifestSchema from '../../../schemas/device-manifest.schema.json';
import scenarioSchema from '../../../schemas/scenario.schema.json';
import patientStateSchema from '../../../schemas/patient-state.schema.json';
import learningEventSchema from '../../../schemas/learning-event.schema.json';
import { PATIENT_PRESETS } from '../patient/presets';
import { checkChecklist, parseCondition, type ChecklistItem } from '../scenario/checklist';
import { startScenario, type TimelineEvent } from '../scenario/runner';

// format（date 等）は値の妥当性ではなく注釈として扱う。ajv-formats を足さないための判断
const ajv = new Ajv2020({ allErrors: true, validateFormats: false });
const checkManifest = ajv.compile<DeviceManifest>(deviceManifestSchema);
const checkScenario = ajv.compile<Scenario>(scenarioSchema);
export const checkPatientState = ajv.compile(patientStateSchema);
export const checkLearningEvent = ajv.compile(learningEventSchema);

export interface DeviceManifest {
  id: string;
  status: string;
  patientStateRange?: string;
  reads: string[];
  writes: string[];
  exclusiveGroup?: string;
  alarms?: { code: string }[];
  settings?: string[];
  faults?: string[];
}
export interface DeviceRegistryEntry { id: string; manifest: string; enabled: boolean; order: number }
export interface ScenarioRegistryEntry { id: string; file: string; requires: string[]; status: string }
export interface Scenario {
  id: string; status: string; initialPatient: string; requires: { devices: string[] };
  initialDeviceSettings?: Record<string, unknown>;
  timeline: TimelineEvent[];
  checklist: ChecklistItem[];
}

/** スキーマが正本とする PatientState の版 */
const PATIENT_STATE_VERSION = String(patientStateSchema.properties.schemaVersion.const);

/** manifest の patientStateRange（^x.y.z のみ）が PatientState の版を満たすか。semver を足さないための最小実装 */
function satisfiesPatientState(range: string): boolean {
  const m = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
  if (!m) return false;
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const [vMajor = 0, vMinor = 0, vPatch = 0] = PATIENT_STATE_VERSION.split('.').map(Number);
  if (vMajor !== major) return false;
  // 0.x は ^ がマイナーまで固定する（^0.1.0 は 0.2.0 を含まない）
  if (major === 0) return vMinor === minor && vPatch >= patch;
  return vMinor > minor || (vMinor === minor && vPatch >= patch);
}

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
    const range = manifest.patientStateRange;
    if (range && !satisfiesPatientState(range)) {
      errors.push(`device ${d.id}: patientStateRange ${range} が PatientState ${PATIENT_STATE_VERSION} に合わない`);
    }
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
    const preset = PATIENT_PRESETS[sc.initialPatient];
    if (!preset) errors.push(`scenario ${s.id}: 患者プリセット ${sc.initialPatient} が無い`);
    else {
      // patient.set/ramp はプリセットにある入力項目だけを対象にできる（生理モデルが毎ステップ計算する値は上書きしても効かない）
      const p: unknown = preset();
      for (const ev of sc.timeline) {
        if ((ev.action !== 'patient.set' && ev.action !== 'patient.ramp') || !ev.target) continue;
        const cur = ev.target.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), p);
        if (cur === undefined) errors.push(`scenario ${s.id}: timeline の ${ev.target} は患者プリセットの入力項目に無い`);
        else if (typeof cur !== typeof ev.value) errors.push(`scenario ${s.id}: timeline の ${ev.target} の値の型が ${typeof cur} でない`);
        else if (ev.action === 'patient.ramp' && typeof cur !== 'number') errors.push(`scenario ${s.id}: ${ev.target} は数値でないので ramp できない`);
      }
    }
    try {
      // 実行時と同じ検査。timeline のトラブル名とチェックリストの機器は、このシナリオが要求する機器のものに限る
      const faults = Object.fromEntries(sc.requires.devices.filter((d) => enabled.has(d)).map((d) => [d, enabled.get(d)?.faults ?? []]));
      startScenario(sc.timeline, faults);
      checkChecklist(sc.checklist, sc.requires.devices);
      for (const { type, subject } of sc.checklist.map((c) => parseCondition(c.event))) {
        const [dev = '', code] = subject.split('.');
        if (type === 'device.alarm.ack' && !enabled.get(dev)?.alarms?.some((a) => a.code === code)) errors.push(`scenario ${s.id}: checklist のアラーム ${subject} が機器の manifest に無い`);
        // 設定キーの綴り違いは「一致しない」としか見えず、avoid 項目では黙って満点になる
        const settings = enabled.get(dev)?.settings;
        const key = subject.slice(dev.length + 1);
        if (type === 'device.setting.change' && settings && !settings.some((k) => key === k || key.startsWith(`${k}.`))) {
          errors.push(`scenario ${s.id}: checklist の設定 ${subject} が機器 ${dev} の settings に無い（綴り違い？）`);
        }
        // 患者の値にも ventilator.pplatCmH2O のような機器名つきの項目がある。
        // その機器を使わないシナリオで書くと、イベントが来ないので黙って未達成になる（工学レビュー 2026-12-25）
        if (type === 'patient.vital.sample' && enabled.has(dev) && !sc.requires.devices.includes(dev)) errors.push(`scenario ${s.id}: checklist の ${subject} は requires.devices に無い機器の値`);
      }
    } catch (e) {
      errors.push(`scenario ${s.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
    for (const dev of Object.keys(sc.initialDeviceSettings ?? {})) {
      if (!sc.requires.devices.includes(dev)) errors.push(`scenario ${s.id}: initialDeviceSettings の ${dev} が requires.devices に無い`);
    }
    // 同じ排他グループの機器は同時に使えない（実行時に prepare が拒否するので、教材の投入前にここで止める）
    const groups = new Map<string, string[]>();
    for (const dev of sc.requires.devices) {
      const m = enabled.get(dev);
      if (!m) {
        errors.push(`scenario ${s.id}: 機器 ${dev} が未登録または無効`);
        continue;
      }
      if (m.exclusiveGroup) groups.set(m.exclusiveGroup, [...(groups.get(m.exclusiveGroup) ?? []), dev]);
    }
    for (const [group, ids] of groups) {
      if (ids.length > 1) errors.push(`scenario ${s.id}: ${group} の機器は同時に 1 台だけ（${ids.join('・')}）`);
    }
  }
  return errors;
}
