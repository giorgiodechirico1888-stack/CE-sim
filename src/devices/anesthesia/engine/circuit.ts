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
 * 扱わないもの（後続の段階）: 吸収剤の枯渇と吸気 CO2（6d・MR-021 の式が要る）、揮発性麻酔薬（6c）、
 * 窒素の個別追跡、気化器・酸素フラッシュ（6b 以降）、O2 センサーの応答遅れと故障（6b）。
 */
export interface CircuitState {
  /** 回路（混合槽）の酸素濃度 0〜1 */
  fo2: number;
  /** 患者が吸うガスの酸素濃度 0〜1（新鮮ガスと回路の戻りガスの混合） */
  fo2Inspired: number;
}

export interface CircuitInputs {
  freshGasFlowLpm: number;
  freshGasO2Fraction: number;
  /** 分時換気量 L/min（人工呼吸器エンジンの測定値） */
  minuteVolumeLpm: number;
  /** 酸素消費量 mL/min（患者の生理定数） */
  vo2MlPerMin: number;
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

export const initCircuit = (freshGasO2Fraction: number): CircuitState => ({
  fo2: freshGasO2Fraction,
  fo2Inspired: freshGasO2Fraction,
});

/** dtS 秒だけ進めた新しい回路の状態を返す（入力は変更しない） */
export function stepCircuit(s: CircuitState, inp: CircuitInputs, dtS: number): CircuitState {
  const fresh = clamp(inp.freshGasO2Fraction, 0, 1);
  const fgfLps = Math.max(0, inp.freshGasFlowLpm) / 60;
  // 換気が止まっているときに 0 除算しないための下限
  const mvLps = Math.max(K.minMinuteVolumeLpm.value, inp.minuteVolumeLpm) / 60;
  const vo2Lps = Math.max(0, inp.vo2MlPerMin) / 1000 / 60;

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

  return { fo2: clamp(s.fo2 + (dO2 / K.circuitVolumeL.value) * dtS, 0, 1), fo2Inspired };
}

/** 生理モデルへ渡す FiO2（下限で頭打ち。MR-024）。患者状態に書く測定値には掛けない */
export const physiologyFio2 = (fo2Inspired: number) => Math.max(PHYSIOLOGY.minFio2.value, fo2Inspired);
