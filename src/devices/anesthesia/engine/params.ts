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
  // 圧のトラブル（段階 6d-2）
  circuitComplianceMlPerCmH2O: p(9, 'mL/cmH2O', 'edu_model', '呼吸回路のコンプライアンス。出口が塞がったときの回路内圧の上がり方を、これと患者の肺のコンプライアンスの和で決める。実機の呼吸システム（蛇管なし）用手換気・自発呼吸 3.0 mL/hPa（『Atlan A350 取扱説明書』PDF p.281）と成人用蛇管の最大 6.0 mL/hPa（同 p.282）の和。実機は器械換気だと 1.3 mL/hPa と小さいが、モードで変えていない。たるんだ換気バッグ（容量 0.5〜5.0 L、同 p.282）が先に膨らむぶんの遅れも表していない（MR-037、要専門家確認）'),
  reliefPressureCmH2O: p(80, 'cmH2O', 'unverified_placeholder', '内部の圧力リリーフバルブが開く圧。回路内圧はこれ以上は上がらない。排出ホースが詰まると呼吸回路と患者の肺に過圧が生じうることは実機の警告にある（同 PDF p.80・p.132）。実機にも「圧力リリーフバルブ開放」（中優先度、原因は過圧。対処は APL 弁とフレッシュガスの設定の確認）がある（『Atlan A350 取扱説明書』PDF p.252）が、開く圧は未確認（MR-037、要専門家確認）'),
  circuitReleaseTauS: p(1, 's', 'unverified_placeholder', '閉塞が解けたあと回路に溜まった圧が抜ける時定数。出典は無い（MR-037）'),
  sustainedPawMarginCmH2O: p(5, 'cmH2O', 'unverified_placeholder', '回路に溜まった圧がこの値を超えたら「気道内圧持続的上昇」とする。実機にも同名のアラーム（高優先度、原因に余剰ガス排出システムの不良）がある（『Atlan A350 取扱説明書』PDF p.256）。閾値に出典は無い（MR-037、要専門家確認）'),
  leakConductanceLpsPerCmH2O: p(0.015, 'L/s/cmH2O', 'unverified_placeholder', '注入するリークの大きさ（気道内圧 1 cmH2O あたり漏れる流量）。人工呼吸器エンジンが患者側のリークに使う導管と同じ扱いで、回路のどこで漏れるかは区別しない。vent-sim のリーク患者の値（0.009）を参考にした教育用の仮値で、出典は無い（MR-037、要専門家確認）。既定の設定（VT 500 mL）では呼気一回換気量が 3 分の 1 ほどに落ち、分時換気量が既定の下限 3 L/min を割る「大きなリーク」の大きさにしてある'),
  // 酸素ボンベと O2 流量計（段階 6e-2）
  cylinderFullMPa: p(14.7, 'MPa', 'spec_verified', '酸素ボンベの充填圧。『麻酔器の始業点検』（日本麻酔科学会、2022 年 10 月改訂第 6 版）PDF p.6（14710 kPa）。使用とともに直線的に下がる'),
  cylinderLowMPa: p(5, 'MPa', 'spec_verified', 'これを下回る酸素ボンベは交換する（同 PDF p.2・p.6。5000 kPa 未満）。始業点検の合否と「O2 ボンベ残量わずか」のアラームに使う'),
  cylinderCapacityL: p(500, 'L', 'unverified_placeholder', '充填圧での酸素ボンベの内容量（大気圧に直した体積）。3.4 L 容器を想定した概算で、出典は無い（MR-040、要専門家確認）。新鮮ガス 2 L/min なら 250 分もつ'),
  // 始業点検（段階 6e）。手順と値は『麻酔器の始業点検』（日本麻酔科学会、2022 年 10 月改訂第 6 版）PDF p.4 の
  // 「患者呼吸回路、麻酔器内配管のリークテスト」A 一般的方法から。Atlan の自動リークテストは
  // リーク・システムコンプライアンス・システム抵抗を測るが（『Atlan A350 取扱説明書』PDF p.110）、合否の値は未確認
  checkoutPressureCmH2O: p(30, 'cmH2O', 'spec_verified', 'リークテストの保持圧。『麻酔器の始業点検』（日本麻酔科学会、2022 年 10 月改訂第 6 版）PDF p.4。Atlan の気化器のクイックリーク点検も 15〜30 hPa で安定させる（『Atlan A350 取扱説明書』PDF p.117。こちらは回路の一般のリークテストではない）'),
  checkoutHoldS: p(30, 's', 'spec_verified', 'リークテストでガス供給を止めて圧を保持する時間（『麻酔器の始業点検』PDF p.4）'),
  checkoutMaxDropCmH2O: p(5, 'cmH2O', 'spec_verified', '保持時間の間に許される圧低下（『麻酔器の始業点検』PDF p.4）。これを超えたらリークあり'),
  // 次の 2 つは判定には使わず、リーク量の桁の目安として画面に出すだけ
  leakNormalMlPerMin: p(150, 'mL/min', 'spec_verified', '呼吸回路のリークがこれ以下なら正常（『Atlan A350 取扱説明書』PDF p.116。同軸呼吸回路のホースごとの評価表）'),
  leakRejectMlPerMin: p(500, 'mL/min', 'spec_verified', 'リークがこれを超える呼吸回路は使わない（再呼吸の危険。同 PDF p.116）。この教材が注入するリークはテスト圧で 27 L/min になり、この基準の約 54 倍'),
  // アラーム
  fico2HighMmHg: p(5, 'mmHg', 'unverified_placeholder', '吸気 CO2 の上限アラーム。実機にも「inCO2 上昇」（中優先度、原因にソーダライムの消耗・回路のリーク・新鮮ガス不足）がある（『Atlan A350 取扱説明書』PDF p.247）。循環式回路で吸気に CO2 が残るのは CO2 の再呼吸（『臨床麻酔科学書』PDF p.166）。何 mmHg で鳴らすかに出典は無い（MR-034、要専門家確認）'),
  peepLowMarginCmH2O: p(2, 'cmH2O', 'unverified_placeholder', '直近の呼吸の最高気道内圧が PEEP ＋ この値に届かなければ「PEEP/CPAP 低下」とする。実機にも同名のアラーム（中優先度、原因にリーク・回路外れ・新鮮ガス不足・バッグの閉塞）がある（『Atlan A350 取扱説明書』PDF p.252）。絶対値ではなく PEEP からの差で見ないと、PEEP を上げた状態のリークを見逃す。差の値に出典は無い（MR-034、要専門家確認）'),
  fio2LowPct: p(30, '%', 'unverified_placeholder', '吸入酸素濃度の下限アラーム。麻酔器は警報付き酸素濃度計を備え、吸入酸素濃度が低いと警報する（『TEXT 麻酔・蘇生学 改訂4版』PDF p.220）。30% という数値自体に出典は無く、Atlan の工場出荷時の値も未確認（MR-029、教員の事後確認待ち）。新鮮ガス O2 を 21〜29% にするときは、この下限も下げないと鳴り続ける'),
  maxInspPauseS: p(2, 's', 'unverified_placeholder', '吸気ポーズの上限。人工呼吸器エンジンの EIP の検証済み範囲（VS DEF.EIP 0〜2 s）に合わせる'),
  mvLowWarmupS: p(45, 's', 'edu_model', '分時換気量低下アラームは患者の使用開始後・より大きな呼吸サポートへのモード変更後 45 秒経ってから出す（『Atlan A350 取扱説明書』PDF p.195）。この教材はモード変更の向きを区別せず、無呼吸アラームの後・吸気呼気ホールドの後の抑止も持たない（MR-027）'),
  peepLowWarmupS: p(15, 's', 'edu_model', 'モード変更直後は PEEP/CPAP 低下を出さない（人工呼吸器 VENT.alarmWarmupS と同じ。実機の抑止時間は未確認、MR-027）'),
  // 段階 6f。実機の遅延・格上げの表（『Atlan A350 取扱説明書』PDF p.196）
  gasAlarmDelayS: p(15, 's', 'edu_model', 'ガス測定のアラームは「2 回の連続する呼吸相および 15 秒後」に出す（同 PDF p.196）。この教材は呼吸相を数えず 15 秒だけで判定する'),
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
  // 実機の APL 弁の目盛は「開放、5〜70 hPa」（『Atlan A350 取扱説明書』PDF p.282）。上げるほど閉じ、上端の 70 では
  // ふつうの気道内圧では何も逃げない（段階 6d-2 では上端を実質の全閉として扱う）。「開放」位置は表していない
  aplCmH2O: [5, 70, 'APL 弁の設定範囲 開放・5〜70 hPa（『Atlan A350 取扱説明書』PDF p.282）。刻み 5 cmH2O は教員判断 2026-12-24。上端 70 を実質の全閉として扱う（MR-037）'],
  sevofluranePct: [0, 8, 'セボフルラン気化器の濃度調節ダイアル（『気化器取扱説明書』PDF p.151 の出力濃度図が 8 Vol% まで）'],
  desfluranePct: [0, 18, 'デスフルラン気化器の濃度調節ダイアル 2〜18 Vol%（『気化器(デスフルラン)取扱説明書』PDF p.16・p.100）。0 は気化器オフ'],
  fio2LoPct: [21, 100, '吸入酸素濃度の下限アラームの設定範囲（未確認の仮値。下限は室内気の 21%）'],
  o2FlowLpm: [0, 10, 'O2 流量計（O2 吸入 Aux. O2 と緊急時 O2 供給 Add. O2 に共通。『Atlan A350 取扱説明書』PDF p.34）の範囲。実機の目盛は未確認の仮値（MR-040）'],
} as const satisfies Record<string, [min: number, max: number, source: string]>;
