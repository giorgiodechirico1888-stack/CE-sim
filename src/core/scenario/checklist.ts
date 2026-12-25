import type { EventType, LearningEvent } from '../bus/eventBus';

/**
 * チェックリストの採点。学習ログのイベント列だけから決まる純関数（同じログなら同じ結果）。
 * 規則（教員判断 2026-12-23）: 確認（ack）の期限は、そのアラームが最初に出た時刻から数える。一度も出なければ対象外とし、満点からも除く。
 * 避ける項目（avoid）は、その機器の設定を一度も変えていなければ対象外とする（何もしないことに点を与えない）。
 */
export interface ChecklistItem { id: string; event: string; kind?: 'do' | 'avoid'; deadlineS?: number; recoveredBy?: string; points: number; why: string }
export interface CheckResult { id: string; kind: 'do' | 'avoid'; status: 'hit' | 'miss' | 'na'; points: number; why: string }
export interface Assessment { results: CheckResult[]; score: number; max: number }

interface Condition { type: EventType; subject: string; op?: string; value: number }

/**
 * patient.vital.sample の values に入るキーの一覧。正本は src/portal/main.ts の vitals()。
 * subject を綴り間違えると、どのイベントにも一致せず avoid 項目が黙って満点になるので、実行前にここで照合する。
 */
export const VITAL_SUBJECTS = [
  'circulation.hrBpm', 'circulation.sbpMmHg', 'circulation.dbpMmHg',
  'gasExchange.spo2Pct', 'gasExchange.etco2MmHg', 'gasExchange.paco2MmHg',
  'ventilator.pplatCmH2O', 'anesthesia.pplatCmH2O',
] as const;
export type VitalSubject = (typeof VITAL_SUBJECTS)[number];

/** 例: device.alarm.ack:monitor.SPO2_LOW / device.setting.change:ventilator.peepCmH2O>=8 / patient.vital.sample:ventilator.pplatCmH2O>30 */
export function parseCondition(text: string): Condition {
  const m = /^(device\.alarm\.ack|device\.setting\.change|patient\.vital\.sample):([\w.]+)(?:(>=|<=|>|<)(-?\d+(?:\.\d+)?))?$/.exec(text);
  const [, type, subject, op, value] = m ?? [];
  // 同じコードのアラームを複数の機器が出すので（APNEA など）、必ず機器.項目の形で書く
  if (!type || !subject?.includes('.') || (type === 'device.alarm.ack') === (op !== undefined)) throw new Error(`採点の条件を読めない: ${text}`);
  return { type: type as EventType, subject, value: Number(value), ...(op ? { op } : {}) };
}

/**
 * 対応していない指定は実行前に拒否する。
 * devices を渡すと、つながっていない機器を指す式（アラームの確認・設定の変更）も拒否する。
 * 患者の値（patient.vital.sample）は gasExchange.spo2Pct のような機器以外の項目も指せるので対象にしない
 */
export function checkChecklist(items: ChecklistItem[], devices?: string[]): void {
  for (const i of items) {
    const c = parseCondition(i.event);
    if (i.recoveredBy !== undefined) throw new Error(`checklist ${i.id}: recoveredBy は未対応`);
    if (i.deadlineS !== undefined && c.type !== 'device.alarm.ack') throw new Error(`checklist ${i.id}: deadlineS はアラームの確認だけに使える`);
    // 綴り違いは「一致しない」としか見えず、avoid 項目では満点に化ける。先に止める
    if (c.type === 'patient.vital.sample' && !(VITAL_SUBJECTS as readonly string[]).includes(c.subject)) {
      throw new Error(`checklist ${i.id}: patient.vital.sample の ${c.subject} は記録される項目に無い（綴り違い？ 使えるのは ${VITAL_SUBJECTS.join(' / ')}）`);
    }
    const dev = c.subject.split('.')[0] ?? '';
    if (devices && c.type !== 'patient.vital.sample' && !devices.includes(dev)) throw new Error(`checklist ${i.id}: 機器 ${dev} がつながっていない`);
  }
}

function matches(c: Condition, e: LearningEvent): boolean {
  if (e.eventType !== c.type) return false;
  const p = e.payload;
  if (c.type === 'device.alarm.ack') return `${String(p.device)}.${String(p.code)}` === c.subject;
  const v = c.type === 'device.setting.change'
    ? (`${String(p.device)}.${String(p.key)}` === c.subject ? p.to : undefined)
    : (p.values as Record<string, unknown> | undefined)?.[c.subject];
  if (typeof v !== 'number') return false;
  return c.op === '>=' ? v >= c.value : c.op === '<=' ? v <= c.value : c.op === '>' ? v > c.value : v < c.value;
}

export function assess(items: ChecklistItem[], events: LearningEvent[]): Assessment {
  checkChecklist(items);
  const sampled = events.filter((e) => e.eventType === 'patient.vital.sample');
  const results = items.map((i): CheckResult => {
    const c = parseCondition(i.event), kind = i.kind ?? 'do', found = events.filter((e) => matches(c, e));
    // 記録に一度も現れないキーは、採点の条件の綴り違い。黙って hit にせず止める
    if (c.type === 'patient.vital.sample' && sampled.length > 0
      && !sampled.some((e) => Object.prototype.hasOwnProperty.call((e.payload.values ?? {}) as object, c.subject))) {
      throw new Error(`採点の条件 ${i.event}: ${c.subject} が学習ログのどのサンプルにも無い（綴り違い？）`);
    }
    let status: CheckResult['status'];
    if (c.type === 'device.alarm.ack') {
      const raised = events.find((e) => e.eventType === 'device.alarm.raise' && `${String(e.payload.device)}.${String(e.payload.code)}` === c.subject);
      const inTime = found.some((e) => raised && e.tsRelMs - raised.tsRelMs <= (i.deadlineS ?? Infinity) * 1000);
      status = !raised ? 'na' : inTime ? 'hit' : 'miss';
    } else if (kind === 'avoid' && !events.some((e) => e.eventType === 'device.setting.change' && e.payload.device === c.subject.split('.')[0])) status = 'na';
    else status = (found.length > 0) === (kind === 'do') ? 'hit' : 'miss';
    return { id: i.id, kind, status, points: i.points, why: i.why };
  });
  const sum = (s: CheckResult['status'][]) => results.filter((r) => s.includes(r.status)).reduce((n, r) => n + r.points, 0);
  return { results, score: sum(['hit']), max: sum(['hit', 'miss']) };
}
