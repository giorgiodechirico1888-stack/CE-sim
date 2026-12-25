import { PHYSIOLOGY } from '../../../core/patient/params';
import { ANES as K } from './params';

/**
 * 循環式（circle）回路のガス収支（新鮮ガス流量により半閉鎖式〜閉鎖式。『臨床麻酔科学書』PDF p.439）（教育用モデル、edu_model。[設計案 04](../../../../docs/04-anesthesia-design.md) §3、MR-028）。
 *
 *   新鮮ガス ─┬─► 患者（吸気）        患者（呼気）─► CO2 吸収剤 ─┬─► 混合槽（回路）
 *             └─► 混合槽                                          └─► 余剰ガス排出
 *                   ▲ 室内気（リザーバが空のとき）
 *
 * 患者が吸うガスは、新鮮ガスと回路の戻りガスの混合とする。混ざる比は新鮮ガス流量と分時換気量の比
 * （新鮮ガス流量 ≥ 分時換気量なら再呼吸なし、新鮮ガス流量が小さいほど戻りガスの割合が増える）。
 * 容積は保存する: 患者は酸素を消費し二酸化炭素を出すが、吸収剤が CO2 を全部とるので、
 * 回路へ戻る呼気は 分時換気量 − 酸素消費量、余剰ガス排出は 新鮮ガス流量 − 酸素消費量。
 *
 * この式の定常状態は、循環式回路の収支そのものになる:
 *   回路の酸素濃度 =（新鮮ガス流量 × 新鮮ガス O2 − 酸素消費量）/（新鮮ガス流量 − 酸素消費量）
 * 例: 新鮮ガス 1 L/min・50% O2・酸素消費 250 mL/min → 回路は 33%（設定より 17 ポイント低い）。
 * 新鮮ガス流量が分時換気量以上なら、患者が吸うのは新鮮ガスそのもの（回路は上の式のまま薄い）。
 *
 * 開始時の回路は新鮮ガスと同じ組成に置く。導入直後の窒素の洗い出し（回路と機能的残気量の窒素が抜けるまで
 * 設定濃度に追いつかないこと）は表さず、設定を変えた後の時定数だけが見える（MR-028）。
 *
 * CO2 も同じ収支で追う（段階 6d）。新鮮ガスに CO2 は無いので、吸気 CO2 は回路の戻りガスぶんだけになる。
 * 吸収剤が効いている間は患者が出した CO2 を全量とるので回路の CO2 は 0 に落ち着き、吸気 CO2 も 0 になる。
 * 吸収剤が枯れると回路に CO2 が溜まり、吸気 CO2 が上がって（カプノグラムの基線の持ち上がり）PaCO2 が上がる。
 * 患者が回路へ出す CO2 は、吸気 CO2 が動脈血の CO2 に近づくほど減らす（分圧差が無ければ CO2 は出ていけない）。
 * これを入れないと、二酸化炭素産生量を固定している（教員判断 2026-12-24 §6-14）ぶん、閉鎖回路で CO2 が
 * 際限なく溜まる絵になる（MR-034）。
 *
 * 扱わないもの（後続の段階）: 揮発性麻酔薬の個別追跡は vaporizer.ts、窒素の個別追跡。
 * 回路のリークと余剰ガス排除の閉塞（段階 6d-2）は圧と換気量にだけ効かせ、このガス収支には入れていない
 * （リークから外気が混じって回路の酸素濃度が動くことは表さない）。
 */
export interface CircuitState {
  /** 回路（混合槽）の酸素濃度 0〜1 */
  fo2: number;
  /** 患者が吸うガスの酸素濃度 0〜1（新鮮ガスと回路の戻りガスの混合） */
  fo2Inspired: number;
  /** 回路（混合槽）の二酸化炭素濃度 0〜1 */
  fco2: number;
  /** 患者が吸うガスの二酸化炭素濃度 0〜1（新鮮ガスに CO2 は無いので、回路の戻りガスぶんだけ） */
  fco2Inspired: number;
  /** CO2 吸収剤がこれまでに吸収した CO2 の量 L（容量を超えると通り抜け始める） */
  absorberUsedL: number;
  /** リザーバが空で回路に入ってきている室内気 L/min（新鮮ガスが酸素消費量に足りないとき 0 より大きくなる） */
  entrainedLpm: number;
}

export interface CircuitInputs {
  freshGasFlowLpm: number;
  freshGasO2Fraction: number;
  /** 分時換気量 L/min（人工呼吸器エンジンの測定値） */
  minuteVolumeLpm: number;
  /** 酸素消費量 mL/min（患者の生理定数） */
  vo2MlPerMin: number;
  /** 二酸化炭素産生量 mL/min（患者の生理定数） */
  vco2MlPerMin: number;
  /** いまの動脈血二酸化炭素分圧 mmHg（吸気 CO2 との分圧差で、患者から出る CO2 が決まる） */
  paco2MmHg: number;
  /** 患者が回路から外れている（外れている間は回路と患者の間でガスが行き来しない） */
  disconnected?: boolean;
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/** CO2 吸収剤の残り 0〜1（1 が新品）。0 で使い切り */
export const absorberRemaining = (s: CircuitState) =>
  clamp(1 - s.absorberUsedL / K.absorberCapacityL.value, 0, 1);

/** CO2 吸収剤が CO2 を取り除く割合 0〜1。残りが破過の割合を切ってから落ち始める */
const absorberEfficiency = (s: CircuitState) =>
  // 破過の割合を 0 にしても 0 除算で NaN にならないようにする（NaN は clamp を素通りする）
  clamp(absorberRemaining(s) / Math.max(1e-9, K.absorberBreakthroughFraction.value), 0, 1);

/**
 * 吸気 CO2 の分圧 mmHg（生理モデルへ渡す値。肺胞気式と同じ乾燥気圧で換算する）。
 * 生理モデルの PaCO2 のクリップ上限で頭打ちにする。これ以上は式として意味を持たず、
 * 機器が信頼境界（simulation.ts）の範囲外の値を出さないための頭打ちでもある
 */
export const inspiredCo2MmHg = (s: CircuitState) =>
  Math.min(s.fco2Inspired * PHYSIOLOGY.alveolarGasConstMmHg.value, PHYSIOLOGY.paco2MaxMmHg.value);

/** 吸収剤を新品に替える（使った量を 0 に戻す） */
export const replaceAbsorber = (s: CircuitState): CircuitState => ({ ...s, absorberUsedL: 0 });

/** 吸収剤を使い切った状態にする（トラブルの注入用） */
export const exhaustAbsorber = (s: CircuitState): CircuitState => ({ ...s, absorberUsedL: K.absorberCapacityL.value });

export const initCircuit = (freshGasO2Fraction: number): CircuitState => ({
  fo2: freshGasO2Fraction,
  fo2Inspired: freshGasO2Fraction,
  fco2: 0,
  fco2Inspired: 0,
  absorberUsedL: 0,
  entrainedLpm: 0,
});

/** dtS 秒だけ進めた新しい回路の状態を返す（入力は変更しない） */
export function stepCircuit(s: CircuitState, inp: CircuitInputs, dtS: number): CircuitState {
  const fresh = clamp(inp.freshGasO2Fraction, 0, 1);
  const fgfLps = Math.max(0, inp.freshGasFlowLpm) / 60;
  // 換気が止まっているときに 0 除算しないための下限
  const mvLps = Math.max(K.minMinuteVolumeLpm.value, inp.minuteVolumeLpm) / 60;
  // 回路が外れている間は患者と回路の間でガスが行き来しないので、酸素の消費も回路へ戻る呼気も止まる
  // （回路は新鮮ガスの組成に近づいていく）
  const vo2Lps = inp.disconnected ? 0 : Math.max(0, inp.vo2MlPerMin) / 1000 / 60;

  // 新鮮ガスが分時換気量を満たすぶんだけ再呼吸が減る（満たせば再呼吸なし）
  const freshShare = clamp(fgfLps / mvLps, 0, 1);
  const fo2Inspired = clamp(freshShare * fresh + (1 - freshShare) * s.fo2, 0, 1);

  // 容積の収支（L/s）。吸収剤が CO2 をとるので、患者は正味で酸素消費のぶんだけガスを減らす
  const drawnLps = mvLps - Math.min(fgfLps, mvLps);          // 患者が回路から吸う
  const spareFreshLps = Math.max(0, fgfLps - mvLps);         // 患者が吸わずに回路へ入る新鮮ガス
  const spillLps = Math.max(0, fgfLps - vo2Lps);             // 余剰ガス排出
  const entrainedLps = Math.max(0, vo2Lps - fgfLps);         // リザーバが空のとき入る室内気
  // 回路へ戻る酸素（吸った酸素から消費を引いたもの）
  const returnedO2Lps = Math.max(0, fo2Inspired * mvLps - vo2Lps);

  const dO2 =
    returnedO2Lps +
    spareFreshLps * fresh +
    entrainedLps * K.roomAirO2Fraction.value -
    (drawnLps + spillLps) * s.fo2;

  // CO2 の収支（L/s）。新鮮ガスにも室内気にも CO2 は無いので、入ってくるのは患者からの戻りだけ
  const fco2Inspired = clamp((1 - freshShare) * s.fco2, 0, 1);
  // 回路が外れている間は患者が回路から吸わず回路へも吐かないので、CO2 の出入りも吸収剤の消費も止まる
  const vco2Lps = inp.disconnected ? 0 : Math.max(0, inp.vco2MlPerMin) / 1000 / 60;
  // 吸気 CO2 が動脈血の CO2 に近づくほど、分圧差が無くなって患者から CO2 が出ていかなくなる
  const gradient = clamp(1 - inspiredCo2MmHg({ ...s, fco2Inspired }) / Math.max(1, inp.paco2MmHg), 0, 1);
  // 患者が吐く CO2 ＝ 吸った CO2 ＋ 正味の産生。その一部を吸収剤がとる
  const exhaledCo2Lps = inp.disconnected ? 0 : fco2Inspired * mvLps + vco2Lps * gradient;
  const absorbedLps = exhaledCo2Lps * absorberEfficiency(s);
  const dCo2 = exhaledCo2Lps - absorbedLps - (drawnLps + spillLps) * s.fco2;

  return {
    fo2: clamp(s.fo2 + (dO2 / K.circuitVolumeL.value) * dtS, 0, 1),
    fo2Inspired,
    fco2: clamp(s.fco2 + (dCo2 / K.circuitVolumeL.value) * dtS, 0, 1),
    fco2Inspired,
    absorberUsedL: s.absorberUsedL + absorbedLps * dtS,
    entrainedLpm: entrainedLps * 60,
  };
}

/** 生理モデルへ渡す FiO2（下限で頭打ち。MR-024）。患者状態に書く測定値には掛けない */
export const physiologyFio2 = (fo2Inspired: number) => Math.max(PHYSIOLOGY.minFio2.value, fo2Inspired);
