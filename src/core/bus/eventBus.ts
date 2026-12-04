/**
 * 型付きイベントバス。発行されたイベントは schemas/learning-event.schema.json の形で記録・配信される。
 * 時刻はシミュレーション時刻（tsRelMs）を呼び出し側が渡す。壁時計・乱数は使わない（決定論）。
 * eventId は sessionId と seq から決まるので、同じ操作列なら同じログになる。
 */
export type EventType =
  | 'session.start' | 'session.end'
  | 'device.setting.change' | 'device.mode.change' | 'device.power'
  | 'device.alarm.raise' | 'device.alarm.ack' | 'device.alarm.silence' | 'device.alarm.clear'
  | 'patient.vital.sample'
  | 'scenario.trigger' | 'scenario.check.hit' | 'scenario.check.miss'
  | 'self_assessment.submit' | 'reflection.submit'
  | 'ai.feedback.request' | 'ai.feedback.shown'
  | 'replay.view' | 'debrief.view';

export interface BusContext {
  sessionId: string;
  actor: { anonId: string; role: string; consentResearch?: boolean };
  context: { scenarioId: string; scenarioVersion: string; appVersion: string; seed?: number };
}

export interface LearningEvent extends BusContext {
  eventId: string;
  seq: number;
  tsRelMs: number;
  eventType: EventType;
  payload: Record<string, unknown>;
}

export type Listener = (e: LearningEvent) => void;

export function createEventBus(ctx: BusContext) {
  const listeners = new Set<Listener>();
  let seq = 0;
  return {
    publish(eventType: EventType, tsRelMs: number, payload: Record<string, unknown> = {}): LearningEvent {
      const e: LearningEvent = {
        eventId: `${ctx.sessionId}-${seq}`,
        sessionId: ctx.sessionId,
        seq,
        tsRelMs,
        actor: ctx.actor,
        context: ctx.context,
        eventType,
        payload,
      };
      seq++;
      // 購読者の例外で他の購読者（ログ保存など）が止まらないよう個別に隔離する
      for (const l of listeners) {
        try {
          l(e);
        } catch (err) {
          console.error('event listener failed', err);
        }
      }
      return e;
    },
    subscribe(l: Listener): () => void {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

export type EventBus = ReturnType<typeof createEventBus>;
