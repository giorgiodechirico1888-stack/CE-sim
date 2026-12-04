import { describe, expect, it, vi } from 'vitest';
import { createEventBus, type LearningEvent } from '../../src/core/bus/eventBus';
import { checkLearningEvent } from '../../src/core/registry/validate';

const ctx = {
  sessionId: 'sess-1',
  actor: { anonId: 'S-7F3K-Q2', role: 'CE' },
  context: { scenarioId: 'ards-peep-titration', scenarioVersion: '0.1.0', appVersion: '0.0.1', seed: 1 },
};

describe('eventBus', () => {
  it('seq を振り、購読者に配信し、スキーマに適合する', () => {
    const bus = createEventBus(ctx);
    const got: LearningEvent[] = [];
    bus.subscribe((e) => got.push(e));
    bus.publish('session.start', 0);
    bus.publish('device.setting.change', 1500, { device: 'ventilator', key: 'peepCmH2O', from: 5, to: 8 });
    expect(got.map((e) => [e.seq, e.eventId])).toEqual([[0, 'sess-1-0'], [1, 'sess-1-1']]);
    for (const e of got) expect(checkLearningEvent(e), JSON.stringify(checkLearningEvent.errors)).toBe(true);
  });

  it('同じ操作列なら同じログ（決定論）', () => {
    const run = () => {
      const bus = createEventBus(ctx);
      const got: LearningEvent[] = [];
      bus.subscribe((e) => got.push(e));
      bus.publish('session.start', 0);
      bus.publish('device.alarm.raise', 30_000, { code: 'SPO2_LOW' });
      return got;
    };
    expect(run()).toEqual(run());
  });

  it('購読解除後は配信されない', () => {
    const bus = createEventBus(ctx);
    const l = vi.fn();
    const off = bus.subscribe(l);
    off();
    bus.publish('session.end', 1);
    expect(l).not.toHaveBeenCalled();
  });

  it('購読者が例外を投げても他の購読者に届く', () => {
    const bus = createEventBus(ctx);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const l = vi.fn();
    bus.subscribe(() => { throw new Error('boom'); });
    bus.subscribe(l);
    bus.publish('session.start', 0);
    expect(l).toHaveBeenCalledOnce();
    err.mockRestore();
  });

  it('匿名 ID の形式でない actor はスキーマで弾かれる', () => {
    const bus = createEventBus({ ...ctx, actor: { anonId: '山田花子', role: 'CE' } });
    expect(checkLearningEvent(bus.publish('session.start', 0))).toBe(false);
  });
});
