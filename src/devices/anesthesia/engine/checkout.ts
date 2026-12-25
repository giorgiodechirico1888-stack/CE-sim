import { ANES as K } from './params';
import { aplFullyClosed, isMachineMode, type AnesthesiaSettings } from './adapter';
import { absorberRemaining, type CircuitState } from './circuit';

/**
 * 始業点検（[設計案 04](../../../../docs/04-anesthesia-design.md) 段階 6e。教員判断 2026-12-24 §6-15）。
 * 手順は『麻酔器の始業点検』（日本麻酔科学会、2022 年 10 月改訂第 6 版）の 12 項目に合わせ、
 * このシミュレータで判定できるものだけを計算する。残りは学生が目で確かめる項目として並べるだけ。
 * 純関数で、機器の状態は変えない（較正や吸収剤の交換は行わない）。
 */

/** 判定に使う機器の状態。AnesthesiaState がそのまま渡せる形にして、index.ts との循環 import を避ける */
export interface CheckoutTarget {
  vent: { circuitOpen: boolean };
  circuit: CircuitState;
  /** 酸素ボンベの残圧 MPa（段階 6e-2） */
  cylinderPressureMPa: number;
  faults: { circuitLeak: boolean; exhaustBlocked: boolean; o2SupplyFailed: boolean; o2SensorFailed: boolean };
}

export interface CheckoutItem {
  id: string;
  /** 『麻酔器の始業点検』の何番の項目に当たるか */
  no: number;
  label: string;
  ok: boolean;
  /** 不合格のときに何を確かめるか（合格のときは測定値） */
  detail: string;
}

export interface CheckoutResult {
  items: CheckoutItem[];
  /** 自動で判定できる項目がすべて合格したか */
  passed: boolean;
  /** 保持時間のあいだの圧低下 cmH2O。回路が外れていて圧をかけられないときは null */
  dropCmH2O: number | null;
  /** テスト圧でのリーク量 L/min。圧をかけられないときは null */
  leakLpm: number | null;
  /** システムコンプライアンス mL/cmH2O（実機のリークテストも測る値。判定基準は持たない） */
  complianceMlPerCmH2O: number;
}

/** 点検のしかた。auto はこの教材が判定し、self は学生が画面で、real は実習室の実機で確かめる */
export type CheckoutBy = 'auto' | 'self' | 'real';

/**
 * 『麻酔器の始業点検』の 12 項目を、この教材の範囲に合わせて言い換えたもの。
 * 自動判定（auto）の項目は CheckoutItem の no と対応する
 */
export const CHECKOUT_MANUAL: { no: number; label: string; by: CheckoutBy }[] = [
  { no: 1, label: '補助ボンベの圧と流量計（画面では酸素ボンベの残圧だけ。亜酸化窒素は実機で）', by: 'auto' },
  { no: 2, label: '酸素供給圧低下時の亜酸化窒素の遮断とアラーム', by: 'real' },
  { no: 3, label: '医療ガス配管設備からのガス供給圧と余剰ガス排除装置の吸引', by: 'auto' },
  { no: 4, label: '気化器（画面では 2 連インターロック。内容量・注入栓・においは実機で）', by: 'self' },
  { no: 5, label: '酸素濃度計を大気で 21% に較正し、酸素を流して 100% まで上がること', by: 'auto' },
  { no: 6, label: '二酸化炭素吸収装置（画面では残量だけ。色・詰まり・水抜きは実機で）', by: 'auto' },
  { no: 7, label: '患者呼吸回路の組み立て（画面では患者接続口だけ。蛇管の接続は実機で）', by: 'auto' },
  { no: 8, label: '呼吸回路のリークテスト（麻酔器内配管のリークと急速酸素供給の流量は実機で）', by: 'auto' },
  { no: 9, label: '用手換気（画面ではバッグで換気できること。一方向弁とテスト肺は実機で）', by: 'self' },
  { no: 10, label: '人工呼吸器と高圧・低圧・分時換気量のアラーム', by: 'self' },
  { no: 11, label: '導入直前の回路とモニタの動作確認', by: 'self' },
  { no: 12, label: '各項目の点検完了をチェックする', by: 'self' },
];

/**
 * 加圧して保つリークテストの圧低下 cmH2O（『麻酔器の始業点検』の一般的方法）。
 * 回路のコンプライアンスに溜めた圧が、リークの導管を通って抜けていく一次遅れとして計算する。
 * リークが無ければ時定数が無限大になり、圧は下がらない（この教材は機器内部の公称リークを表さない）
 */
export function leakDropCmH2O(conductanceLpsPerCmH2O: number): number {
  const tauS = K.circuitComplianceMlPerCmH2O.value / 1000 / conductanceLpsPerCmH2O;
  return K.checkoutPressureCmH2O.value * (1 - Math.exp(-K.checkoutHoldS.value / tauS));
}

export function runCheckout(t: CheckoutTarget, set: AnesthesiaSettings): CheckoutResult {
  const testP = K.checkoutPressureCmH2O.value, maxDrop = K.checkoutMaxDropCmH2O.value;
  const complianceMlPerCmH2O = K.circuitComplianceMlPerCmH2O.value;
  const conductanceLpsPerCmH2O = t.faults.circuitLeak ? K.leakConductanceLpsPerCmH2O.value : 0;
  // 回路が外れていれば患者接続口を塞げないので、そもそもテスト圧をかけられない
  const open = t.vent.circuitOpen;
  const dropCmH2O = open ? null : leakDropCmH2O(conductanceLpsPerCmH2O);
  const leakLpm = open ? null : conductanceLpsPerCmH2O * testP * 60;
  // 回路の出口は、余剰ガス排除が詰まっても、用手換気・自発呼吸で APL 弁を閉め切っても塞がる（index.ts の outletBlocked と同じ条件）
  const blocked = t.faults.exhaustBlocked || (!isMachineMode(set.mode) && aplFullyClosed(set));
  const remaining = absorberRemaining(t.circuit);
  const fmt1 = (v: number) => v.toFixed(1);
  const items: CheckoutItem[] = [
    {
      id: 'cylinder', no: 1, label: `酸素ボンベの残圧（${K.cylinderLowMPa.value} MPa 以上）`,
      ok: t.cylinderPressureMPa >= K.cylinderLowMPa.value,
      detail: `残圧 ${fmt1(t.cylinderPressureMPa)} MPa（${K.cylinderLowMPa.value} MPa 未満は交換）`,
    },
    {
      id: 'assembly', no: 7, label: '患者接続口を塞いでテスト圧をかけられる', ok: !open,
      detail: open ? '回路が外れていて患者接続口を塞げません。接続を確かめてください'
        : `テスト圧 ${testP} cmH2O をかけたものとして計算しました`,
    },
    {
      id: 'leak', no: 8, label: `リークテスト（${testP} cmH2O から ${K.checkoutHoldS.value} 秒、圧低下 ${maxDrop} cmH2O 以内）`,
      ok: dropCmH2O !== null && dropCmH2O <= maxDrop,
      detail: dropCmH2O === null || leakLpm === null ? '圧をかけられないので判定できません'
        : `圧低下 ${fmt1(dropCmH2O)} cmH2O、テスト圧での漏れ ${fmt1(leakLpm)} L/min（実機の呼吸回路の目安は ${K.leakNormalMlPerMin.value} mL/min 以下が正常、${K.leakRejectMlPerMin.value} mL/min 超は使わない）、システムコンプライアンス ${complianceMlPerCmH2O} mL/cmH2O`,
    },
    {
      id: 'exhaust', no: 3, label: 'APL 弁を開くと回路内圧が下がる（余剰ガス排除に閉塞がない）', ok: !blocked,
      detail: blocked ? '圧が抜けません。余剰ガス排除の配管と APL 弁の設定を確かめてください' : '圧が抜けました',
    },
    {
      id: 'o2supply', no: 3, label: '酸素の供給（配管）', ok: !t.faults.o2SupplyFailed,
      detail: t.faults.o2SupplyFailed ? '酸素が供給されていません。配管の接続か補助ボンベを確かめてください' : '酸素が供給されています',
    },
    {
      id: 'o2meter', no: 5, label: '酸素濃度計の較正（大気で 21%、酸素を流して 100% まで上がる）', ok: !t.faults.o2SensorFailed,
      detail: t.faults.o2SensorFailed ? '表示が固まっていて、酸素を流しても上がりません。センサーを交換してください' : '大気で 21% に較正でき、酸素で 100% まで上がりました',
    },
    {
      id: 'absorber', no: 6, label: '二酸化炭素吸収装置の残量', ok: remaining > K.absorberBreakthroughFraction.value,
      detail: `残り ${Math.round(remaining * 100)} %（${Math.round(K.absorberBreakthroughFraction.value * 100)} % 以下は交換）`,
    },
  ];
  return { items, passed: items.every((i) => i.ok), dropCmH2O, leakLpm, complianceMlPerCmH2O };
}
