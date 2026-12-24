import { describe, expect, it } from 'vitest';
import { loadRegistries } from '../../src/core/registry/load';
import { validateRegistries } from '../../src/core/registry/validate';
import ventManifest from '../../src/devices/ventilator/manifest.json';

describe('リポジトリ内のレジストリ・manifest・シナリオ', () => {
  it('すべてスキーマと整合する', () => {
    expect(validateRegistries(loadRegistries())).toEqual([]);
  });
});

describe('validateRegistries の検出力', () => {
  const base = () => {
    const r = loadRegistries();
    return { ...r, manifests: { ...r.manifests }, devices: r.devices.map((d) => ({ ...d })) };
  };

  it('有効な機器の manifest 欠落を検出する', () => {
    const r = base();
    delete r.manifests['src/devices/monitor/manifest.json'];
    expect(validateRegistries(r).join()).toMatch(/monitor.*manifest/);
  });

  it('manifest の patientStateRange がスキーマの版に合わないと検出する', () => {
    const r = base();
    r.manifests['src/devices/ventilator/manifest.json'] = {
      ...(r.manifests['src/devices/ventilator/manifest.json'] as object),
      patientStateRange: '^0.1.0',
    };
    expect(validateRegistries(r).join()).toMatch(/patientStateRange/);
  });

  it('シナリオが同じ排他グループの機器を 2 台要求したら検出する', () => {
    const r = base();
    r.manifests['src/devices/monitor/manifest.json'] = {
      ...(r.manifests['src/devices/monitor/manifest.json'] as object),
      exclusiveGroup: 'airway',
    };
    expect(validateRegistries(r).join()).toMatch(/airway の機器は同時に 1 台だけ/);
  });

  it('排他グループ外の書き込み衝突を検出する', () => {
    const r = base();
    r.manifests['src/devices/monitor/manifest.json'] = {
      ...(r.manifests['src/devices/monitor/manifest.json'] as object),
      writes: ['gasExchange.fio2'],
    };
    expect(validateRegistries(r).join()).toMatch(/write conflict: gasExchange\.fio2/);
  });

  it('同じ exclusiveGroup なら同じパスを書いても衝突としない', () => {
    const r = base();
    r.devices.push({ id: 'anesthesia2', manifest: 'x/anesthesia2.json', enabled: true, order: 11 });
    r.manifests['x/anesthesia2.json'] = { ...ventManifest, id: 'anesthesia2' };
    expect(validateRegistries(r)).toEqual([]);
  });

  it('シナリオが無効な機器を要求したら検出する', () => {
    const r = base();
    r.devices = r.devices.map((d) => (d.id === 'monitor' ? { ...d, enabled: false } : d));
    expect(validateRegistries(r).join()).toMatch(/機器 monitor が未登録または無効/);
  });

  it('スキーマ違反（status の不正値）を検出する', () => {
    const r = base();
    const key = 'scenarios/ards-peep-titration.json';
    r.scenarioFiles = { ...r.scenarioFiles, [key]: { ...(r.scenarioFiles[key] as object), status: 'published' } };
    expect(validateRegistries(r).join()).toMatch(/scenario ards-peep-titration: \/status/);
  });

  it('checklist の設定キーの綴り違いを検出する（書籍検証 第13回）', () => {
    const r = base();
    const key = 'scenarios/ards-peep-titration.json';
    const f = r.scenarioFiles[key] as { checklist: { event: string }[] };
    // peepCmH2O の O を数字の 0 に。以前は実行時にも気づけず、avoid 項目なら黙って満点になった
    const checklist = f.checklist.map((c) => ({ ...c, event: c.event.replace('ventilator.peepCmH2O', 'ventilator.peepCmH20') }));
    r.scenarioFiles = { ...r.scenarioFiles, [key]: { ...f, checklist } };
    expect(validateRegistries(r).join()).toMatch(/settings に無い/);
  });

  it('存在しない患者プリセットを検出する', () => {
    const r = base();
    const key = 'scenarios/ards-peep-titration.json';
    r.scenarioFiles = { ...r.scenarioFiles, [key]: { ...(r.scenarioFiles[key] as object), initialPatient: 'nope' } };
    expect(validateRegistries(r).join()).toMatch(/患者プリセット nope が無い/);
  });
});
