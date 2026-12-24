import type { Param } from '../../../core/patient/params';

const p = (value: number, unit: string, spec: Param['spec'], source: string): Param => ({ value, unit, spec, source });

/**
 * 麻酔器エンジンの定数（[設計案 04](../../../../docs/04-anesthesia-design.md) 段階 6a）。
 * 回路の値は atlan-sim src/data/circuitModel.ts から引き継いだ（同リポジトリでも edu_model）。
 * Atlan の実機仕様は同リポジトリに蓄積された取扱説明書の引用で、頁だけを引き継ぐ（本文は転載しない）。
 */
export const ANES = {
  circuitVolumeL: p(4, 'L', 'unverified_placeholder', '回路の混合容積（吸収剤キャニスタ・ベローズを含む 1 つの混合槽とみなす）。atlan-sim CIRCUIT_MODEL.circuitVolumeL から引き継いだが、実機資料の裏づけは無い（MR-028、要専門家確認）'),
  roomAirO2Fraction: p(0.21, '-', 'spec_verified', '室内気の酸素濃度'),
  minMinuteVolumeLpm: p(0.25, 'L/min', 'unverified_placeholder', '回路のガス収支で 0 除算を避ける分時換気量の下限（人工呼吸器 VENT.minVentilationLpm と同じ値）'),
  // 用手換気（段階 6b。教員判断 2026-12-24 §6-10。値は MR-025 で要専門家確認）
  bagWeakCmH2O: p(8, 'cmH2O', 'edu_model', 'バッグを弱く押したときの吸気圧'),
  bagMidCmH2O: p(12, 'cmH2O', 'edu_model', 'バッグを中くらいに押したときの吸気圧'),
  bagStrongCmH2O: p(20, 'cmH2O', 'edu_model', 'バッグを強く押したときの吸気圧'),
  aplStepCmH2O: p(5, 'cmH2O', 'edu_model', 'APL 弁の刻み（教員判断 2026-12-24 §6-10）'),
  // O2 フラッシュと O2 センサー（段階 6b）
  o2FlushLpm: p(50, 'L/min', 'unverified_placeholder', '急速酸素供給（O2 フラッシュ）の流量。Atlan の値は未確認（MR-030、要専門家確認）'),
  o2SensorTauS: p(10, 's', 'unverified_placeholder', 'O2 センサーの応答の時定数（一次遅れ。T90 ≒ 23 s）。ガルバニ電池式を想定したが、方式も実機の応答時間も未確認（MR-030、要専門家確認）'),
  // 気化器と揮発性麻酔薬（段階 6c）
  macReferenceAgeY: p(40, '歳', 'edu_model', 'MAC の基準年齢。年齢補正は 40 歳を基準に表す慣行（Mapleson 型。教員判断 2026-12-24 §6-13、MR-031）'),
  macPerDecadeFraction: p(0.072, '-', 'spec_verified', '年齢が 10 歳上がると MAC が減る割合。『TEXT 麻酔・蘇生学 改訂4版』PDF p.200（セボフルランの値。デスフルランにも同じ割合を当てている。MR-031）'),
  agentTissueVolumeL: p(40, 'L', 'unverified_placeholder', '麻酔薬が溶け込む血液・組織の実効容積（血液量 約 5 L ではなく、取り込みの速さを合わせるための実効値）。これに血液／ガス分配係数を掛けた分と機能的残気量の和を患者側の 1 区画とする。出典は無く、立ち上がりの時定数を支配する値（MR-031、要専門家確認）'),
  macEffortFractionPerMac: p(0.4, '/MAC', 'unverified_placeholder', '1 MAC あたり自発吸気努力が下がる割合。揮発性麻酔薬は用量依存性に換気を抑制する（『TEXT 麻酔・蘇生学 改訂4版』PDF p.201）。係数は教育用の仮値（MR-031、要専門家確認）'),
  macRrFractionPerMac: p(0.15, '/MAC', 'unverified_placeholder', '1 MAC あたり自発呼吸回数が上がる割合（一回換気量の低下を一部だけ補い、分時換気量は下がる）。係数は教育用の仮値（MR-031、要専門家確認）'),
  macEffectCapMac: p(2, 'MAC', 'edu_model', '自発呼吸の抑制の頭打ち（循環への作用と同じ頭打ちに合わせる。教員判断 2026-12-24 §6-3）'),
  // CO2 吸収剤と機器のトラブル（段階 6d）
  absorberCapacityL: p(120, 'L', 'unverified_placeholder', 'CO2 吸収剤 1 缶が吸収できる CO2 の総量。実機の缶の量も吸収剤の銘柄も未確認で、出典は無い（MR-034、要専門家確認）。二酸化炭素産生量 200 mL/min なら、破過が始まる 96 L まで約 8 時間かかる。授業の時間内には枯れないので、枯渇の学習はトラブルの注入で行う'),
  absorberBreakthroughFraction: p(0.2, '-', 'unverified_placeholder', '残りがこの割合を切ると CO2 が通り抜け始める（それまでは全量を吸収する）。実機の破過は段階的で、変色（『Atlan A350 取扱説明書』PDF p.132）が先に出るが、変色も発熱（同 p.58・p.183）も表していない。進み方の出典は無い（MR-034、要専門家確認）'),
  // アラーム
  fico2HighMmHg: p(5, 'mmHg', 'unverified_placeholder', '吸気 CO2 の上限アラーム。実機にも「inCO2 上昇」（中優先度、原因にソーダライムの消耗・回路のリーク・新鮮ガス不足）がある（『Atlan A350 取扱説明書』PDF p.247）。循環式回路で吸気に CO2 が残るのは CO2 の再呼吸（『臨床麻酔科学書』PDF p.166）。何 mmHg で鳴らすかに出典は無い（MR-034、要専門家確認）'),
  peepLowMarginCmH2O: p(2, 'cmH2O', 'unverified_placeholder', '直近の呼吸の最高気道内圧が PEEP ＋ この値に届かなければ「PEEP/CPAP 低下」とする。実機にも同名のアラーム（中優先度、原因にリーク・回路外れ・新鮮ガス不足・バッグの閉塞）がある（『Atlan A350 取扱説明書』PDF p.252）。絶対値ではなく PEEP からの差で見ないと、PEEP を上げた状態のリークを見逃す。差の値に出典は無い（MR-034、要専門家確認）'),
  fio2LowPct: p(30, '%', 'unverified_placeholder', '吸入酸素濃度の下限アラーム。麻酔器は警報付き酸素濃度計を備え、吸入酸素濃度が低いと警報する（『TEXT 麻酔・蘇生学 改訂4版』PDF p.220）。30% という数値自体に出典は無く、Atlan の工場出荷時の値も未確認（MR-029、教員の事後確認待ち）。新鮮ガス O2 を 21〜29% にするときは、この下限も下げないと鳴り続ける'),
  maxInspPauseS: p(2, 's', 'unverified_placeholder', '吸気ポーズの上限。人工呼吸器エンジンの EIP の検証済み範囲（VS DEF.EIP 0〜2 s）に合わせる'),
  mvLowWarmupS: p(15, 's', 'edu_model', 'モード変更直後は分時換気量のアラームを出さない（人工呼吸器 VENT.alarmWarmupS と同じ）'),
} as const satisfies Record<string, Param>;

/**
 * 設定の範囲。Atlan A350 の換気設定の範囲は atlan-sim でも unverified_placeholder（実機資料で未確認）。
 * 新鮮ガスの範囲も同様。値を変えるときは MR-028 と合わせて確認する。
 */
export const ANES_RANGES = {
  // Atlan の実機範囲は VT 20–1600・Pmax 12–80 だが、肺モデルが成人固定で移植元の golden も無いので、
  // 人工呼吸器エンジンが検証済みの範囲（VT 100 以上、圧上限 70 以下）に合わせて狭めている（MR-028）。
  // 広げるのは小児の肺モデルを入れるときに合わせて判断する
  vtMl: [100, 1600, 'atlan-sim PARAMETER_RANGES（下限は人工呼吸器エンジンの検証済み範囲に合わせた）'],
  rrPerMin: [3, 80, 'atlan-sim PARAMETER_RANGES（unverified_placeholder）'],
  ieRatio: [0.25, 2, 'atlan-sim PARAMETER_RANGES の I:E（I/E、unverified_placeholder）'],
  inspPausePct: [0, 60, 'atlan-sim PARAMETER_RANGES の Tplat %（unverified_placeholder）'],
  pinspCmH2O: [5, 70, 'atlan-sim PARAMETER_RANGES（大気圧基準の絶対圧。unverified_placeholder）'],
  peepCmH2O: [0, 35, 'atlan-sim PARAMETER_RANGES（unverified_placeholder）'],
  pmaxCmH2O: [12, 70, 'atlan-sim PARAMETER_RANGES（上限は人工呼吸器エンジンの検証済み範囲に合わせた）'],
  freshGasFlowLpm: [0, 15, 'atlan-sim FRESH_GAS_SETTING_RANGES（unverified_placeholder）'],
  freshGasO2Pct: [21, 100, 'atlan-sim FRESH_GAS_SETTING_RANGES（unverified_placeholder）'],
  mvLoLpm: [1, 15, '人工呼吸器と同じ（VS DEF.MVlo）'],
  apneaS: [5, 60, '人工呼吸器と同じ（Evita V800 DMC-106111 p.10 Tapn）。Atlan の範囲は未確認'],
  // 下限を室内気より低くすると、最後の砦としての酸素濃度監視が実質無効になる。O2 センサーの較正は外気 21%（『TEXT 麻酔・蘇生学 改訂4版』PDF p.218）
  aplCmH2O: [5, 70, 'APL 弁の設定範囲（取扱説明書 p.282。atlan-sim の記録で、原本は未照合。MR-025）。刻み 5 cmH2O は教員判断 2026-12-24'],
  sevofluranePct: [0, 8, 'セボフルラン気化器の濃度調節ダイアル（『気化器取扱説明書』PDF p.151 の出力濃度図が 8 Vol% まで）'],
  desfluranePct: [0, 18, 'デスフルラン気化器の濃度調節ダイアル 2〜18 Vol%（『気化器(デスフルラン)取扱説明書』PDF p.16・p.100）。0 は気化器オフ'],
  fio2LoPct: [21, 100, '吸入酸素濃度の下限アラームの設定範囲（未確認の仮値。下限は室内気の 21%）'],
} as const satisfies Record<string, [min: number, max: number, source: string]>;
