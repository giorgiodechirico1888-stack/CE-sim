/**
 * 生理モデルの定数。値はすべて vent-sim index.html（main #17）からの移植で、挙動保存のため変更していない。
 * spec: spec_verified（出典で確認済み）/ edu_model（教育用近似、根拠あり）/ unverified_placeholder
 * 出典の「VS 関数名」は vent-sim index.html（main #17）の関数。式の評価は vent-sim docs/development/ventilator-model.md。
 */
export interface Param {
  value: number;
  unit: string;
  spec: 'spec_verified' | 'edu_model' | 'unverified_placeholder';
  source: string;
}

const p = (value: number, unit: string, spec: Param['spec'], source: string): Param => ({ value, unit, spec, source });

export const PHYSIOLOGY = {
  // ---- ガス交換 ----
  alveolarVentilationConst: p(0.863, 'mmHg·L/mL', 'spec_verified', '臨床工学講座『生体計測装置学』印刷163「PaCO2［mmHg］＝0.863×VCO2［mL/分］/VA［L/分］」（書籍検証 第13回）'),
  paco2MinMmHg: p(15, 'mmHg', 'unverified_placeholder', 'クリップ下限（VS targets()）'),
  paco2MaxMmHg: p(150, 'mmHg', 'unverified_placeholder', 'クリップ上限（VS targets()）'),
  alveolarGasConstMmHg: p(713, 'mmHg', 'spec_verified', '臨床工学講座 生体機能代行装置学『呼吸療法装置』印刷146 肺胞気式の Pb−PH2O（大気圧 760−飽和水蒸気圧 47）（書籍検証 第13回）'),
  defaultVco2MlPerMin: p(200, 'mL/min', 'unverified_placeholder', '患者に二酸化炭素産生量の指定が無いときの既定。vent-sim targets() が直に書いていた 200 を名前のある定数にしたもので、出典は確認していない（MR-007 の代謝固定と同じ扱い）'),
  respiratoryQuotient: p(0.8, '-', 'spec_verified', '臨床工学講座 生体機能代行装置学『呼吸療法装置』印刷146「R：呼吸商（0.8）」（書籍検証 第13回）'),
  pao2FloorMmHg: p(20, 'mmHg', 'unverified_placeholder', 'PAO2 の下限（VS targets()）'),
  hemoglobinGPerDl: p(14, 'g/dL', 'edu_model', 'HB（VS HB・sat()）'),
  o2BindingMlPerG: p(1.39, 'mL/g', 'spec_verified', '臨床工学講座 生体機能代行装置学『呼吸療法装置』印刷24「CaO2＝1.39×Hb×SaO2＋0.0031×PaO2」。22.4×4÷64,458＝1.39 mL/g（書籍検証 第13回）'),
  o2SolubilityMlPerDlMmHg: p(0.0031, 'mL/dL/mmHg', 'spec_verified', '臨床工学講座 生体機能代行装置学『呼吸療法装置』印刷24「37℃の血液に対する酸素溶解係数は 0.0031 である」（書籍検証 第13回）'),
  avO2DiffMlPerDl: p(5, 'mL/dL', 'unverified_placeholder', 'シャント式の a-v 酸素含量較差（VS targets()）'),
  minVentilationLpm: p(0.25, 'L/min', 'unverified_placeholder', 'minuteVA の下限（VS minuteVA()）'),
  // ---- シャント（PEEP 依存）。docs では "rough teaching approximation"・要専門家確認 ----
  shuntRefPeepCmH2O: p(5, 'cmH2O', 'unverified_placeholder', 'shunt() の基準 PEEP（VS shunt()）'),
  shuntPeepDecayCmH2O: p(5, 'cmH2O', 'unverified_placeholder', 'shunt() の指数減衰の尺度（VS shunt()）'),
  shuntSlopeRecruitablePerCmH2O: p(0.03, '/cmH2O', 'unverified_placeholder', 'PEEP<5 で虚脱しやすい肺の傾き（VS shunt()）'),
  shuntSlopeStablePerCmH2O: p(0.008, '/cmH2O', 'unverified_placeholder', 'PEEP<5 で虚脱しにくい肺の傾き（VS shunt()）'),
  shuntClipMinFraction: p(0.02, '-', 'unverified_placeholder', 'シャント率クリップ下限（VS shunt()）'),
  shuntClipMaxFraction: p(0.65, '-', 'unverified_placeholder', 'シャント率クリップ上限（VS shunt()）'),
  // ---- 酸塩基 ----
  pkaBicarbonate: p(6.1, '-', 'edu_model', 'Henderson–Hasselbalch（VS phOf()）。教科書の頁が付くまで edu_model'),
  co2SolubilityMMolPerMmHg: p(0.03, 'mmol/L/mmHg', 'edu_model', 'Henderson–Hasselbalch（VS phOf()）。教科書の頁が付くまで edu_model'),
  // ---- 循環（教育用の経験式。vent-sim B-08 の MAP 下限なしは MR-001 で下限を追加） ----
  mapFloorMmHg: p(40, 'mmHg', 'unverified_placeholder', 'CE-sim 追加（MR-001, 教員判断 2026-12-07）: MAP 目標値の下限。重度ショック相当で心停止は表さない。要専門家確認'),
  baselineMapMmHg: p(93, 'mmHg', 'unverified_placeholder', 'targets() の MAP 基準値（VS targets()）'),
  mapPmeanThresholdCmH2O: p(10, 'cmH2O', 'unverified_placeholder', 'VS targets()'),
  mapPerPmeanMmHgPerCmH2O: p(1.6, 'mmHg/cmH2O', 'unverified_placeholder', 'VS targets()'),
  mapPerAutoPeepMmHgPerCmH2O: p(3, 'mmHg/cmH2O', 'unverified_placeholder', 'VS targets()'),
  hypercapniaThresholdMmHg: p(45, 'mmHg', 'unverified_placeholder', 'VS targets()'),
  mapPerPaco2MmHgPerMmHg: p(0.25, '-', 'unverified_placeholder', 'VS targets()'),
  mapHypoxiaThresholdPct: p(85, '%', 'unverified_placeholder', 'VS targets()'),
  mapPerHypoxiaMmHgPerPct: p(0.8, 'mmHg/%', 'unverified_placeholder', 'VS targets()'),
  baselineHrBpm: p(78, '/min', 'unverified_placeholder', 'targets() の HR 基準値（VS targets()）'),
  hrHypoxiaThresholdPct: p(92, '%', 'unverified_placeholder', 'VS targets()'),
  hrPerHypoxiaBpmPerPct: p(1.6, '/min/%', 'unverified_placeholder', 'VS targets()'),
  hrPerPaco2BpmPerMmHg: p(0.5, '/min/mmHg', 'unverified_placeholder', 'VS targets()'),
  hrHypotensionThresholdMmHg: p(90, 'mmHg', 'unverified_placeholder', 'VS targets()'),
  // 揮発性麻酔薬（MAC）の循環への作用（教員判断 2026-12-24 §6-3・§6-4）
  macMapFractionPerMac: p(0.2, '/MAC', 'edu_model', '1 MAC あたり平均血圧が下がる割合（乗算。MAP 下限 40 の内側で掛ける）。atlan-sim circulation.ts の edu_model 値で文献値ではない。濃度依存性に血圧が下がる向きは『看護のための最新医学講座26 麻酔科学』PDF p.54（MR-022、要専門家確認）'),
  macMapCapMac: p(2, 'MAC', 'edu_model', 'MAP 低下の頭打ち（MR-022）'),
  macBaroFractionPerMac: p(0.3, '/MAC', 'unverified_placeholder', '1 MAC あたり低血圧→頻脈のゲインが減る割合。揮発性麻酔薬は交感神経活動の低下・圧受容器反射の減弱を伴う（『看護のための最新医学講座26 麻酔科学』PDF p.54）が、減弱の大きさに出典は無い（MR-023、要専門家確認）'),
  hrPerHypotensionBpmPerMmHg: p(0.7, '/min/mmHg', 'unverified_placeholder', 'VS targets()'),
  pulsePressureMmHg: p(40, 'mmHg', 'unverified_placeholder', 'SBP/DBP 分配用（CE-sim 追加。vent-sim は MAP のみ）'),
  // ---- 応答の時定数・無呼吸 ----
  tauPaco2S: p(60, 's', 'unverified_placeholder', 'relax() k(60)（VS relax()）'),
  tauPao2S: p(25, 's', 'unverified_placeholder', 'relax() k(25)（VS relax()）'),
  tauCirculationS: p(10, 's', 'unverified_placeholder', 'relax() k(10)（VS relax()）'),
  settleIterations: p(60, '回', 'edu_model', '開始時の定常化の反復回数（VS settleGas()）'),
  // 無呼吸の脱飽和（MR-009）と麻酔器の回路のガス収支（MR-028）で使う。覚醒安静時の値で、麻酔中は下がる（MR-007 の延長）
  apneaVo2MlPerMin: p(250, 'mL/min', 'spec_verified', 'CE-sim 追加（MR-009）: 成人の安静時酸素消費量。『呼吸・循環ダイナミズム』PDF p.35、『TEXT 麻酔・蘇生学 改訂4版』PDF p.224'),
  apneaFrcMl: p(2400, 'mL', 'unverified_placeholder', 'CE-sim 追加（MR-009）: 無呼吸中の O2 貯蔵とする FRC。資料の代表値は 2000〜2500 mL（『新 人工呼吸器ケアのすべてがわかる本』PDF p.382、『臨床工学 集中治療学』PDF p.111）、仰臥位で 0.7〜0.8 L 減り ARDS では著減（『呼吸・循環ダイナミズム』PDF p.26）。要専門家確認'),
  // 麻酔患者プリセット（段階 6g、MR-026）
  anesthesiaFrcReductionFraction: p(0.15, '-', 'edu_model', '麻酔状態では横隔膜の動きが制限されて FRC が約 10〜20% 低下する（『臨床麻酔科学書』PDF p.448）。その中ほどを採った。基準の FRC 2400 mL 自体が未確認（MR-009）で、どの体位に対する低下かも未確認'),
  anesthesiaShuntFraction: p(0.05, '-', 'edu_model', '全身麻酔・仰臥位の肺内シャント率は約 5%（『臨床麻酔科学書』PDF p.450）。この教材は基準 PEEP 5 cmH2O での値として置く（MR-026）'),
  // MR-024（教員判断 2026-12-24）: 低流量麻酔で回路の酸素が薄まる状況を見せるため、0.21 から広げた
  minFio2: p(0.1, '-', 'unverified_placeholder', 'CE-sim 追加（MR-024）: 生理モデルへ渡せる FiO2 の下限。PAO2 の床 20 mmHg のため、これ未満はどれも同じ絵になる。要専門家確認'),
  apneaPaco2RiseMmHgPerS: p(0.05, 'mmHg/s', 'spec_verified', '無呼吸時 約 3 mmHg/min（正常体温、『The ICU Book』PDF p.676）。教員判断 2026-12-23 で VS relax() の 0.1 から変更（MR-004）'),
} as const satisfies Record<string, Param>;
