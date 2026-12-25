import type { Param } from '../../../core/patient/params';

const p = (value: number, unit: string, spec: Param['spec'], source: string): Param => ({ value, unit, spec, source });

/**
 * 人工呼吸器エンジンの定数。値はすべて vent-sim index.html（main #17）からの移植（挙動保存のため変更しない）。
 * 出典の「VS 名前」は vent-sim の定数・関数名。教科書頁は vent-sim のコメントに記載のもの。
 */
export const VENT = {
  dtS: p(0.001, 's', 'edu_model', '内部の積分刻み（VS DT）。前進オイラー'),
  servoGain: p(0.5, '-', 'unverified_placeholder', 'VS SERVO_K（グラフィックス 図3-4〜3-11 の再現用）'),
  servoTauS: p(0.1, 's', 'unverified_placeholder', 'VS SERVO_TAU'),
  expValveOutCmH2OPerLps: p(0.5, 'cmH2O/L/s', 'unverified_placeholder', 'VS RV_OUT（呼気弁の抵抗）'),
  expValveInCmH2OPerLps: p(6, 'cmH2O/L/s', 'unverified_placeholder', 'VS RV_IN（トリガ前に患者が回路から吸うときの抵抗）'),
  releaseTauS: p(0.03, 's', 'unverified_placeholder', 'VS T_REL（呼気弁の開放時定数）'),
  triggerDelayS: p(0.06, 's', 'unverified_placeholder', 'VS TRIG_DELAY（トリガから送気開始までの応答遅れ）'),
  minTiS: p(0.3, 's', 'unverified_placeholder', 'VS effTi() の最短吸気時間・最短呼気余裕'),
  riseFactor: p(3, '-', 'unverified_placeholder', 'VS 立ち上がり時間で 95% に達する指数（1−e^−3）'),
  psMinCycleS: p(0.1, 's', 'unverified_placeholder', 'VS PS の呼気移行判定を始める最短時間'),
  psMaxTiS: p(3, 's', 'unverified_placeholder', 'VS PS の最長吸気時間'),
  triggerBlankS: p(0.25, 's', 'unverified_placeholder', 'VS 呼気開始直後のトリガ不応時間'),
  holdS: p(1, 's', 'edu_model', 'VS 吸気・呼気ホールドの時間'),
  histWindowS: p(70, 's', 'edu_model', 'VS 呼吸記録の保持時間'),
  measExpiryS: p(60, 's', 'edu_model', 'VS プラトー圧・total PEEP の測定値の有効時間'),
  recentWindowS: p(30, 's', 'edu_model', 'VS recentBreaths() の窓'),
  efflMinFactor: p(0.25, '-', 'unverified_placeholder', 'VS COPD の呼気抵抗倍率の下限'),
  efflMaxFactor: p(3, '-', 'unverified_placeholder', 'VS COPD の呼気抵抗倍率の上限'),
  openCircuitPullCmH2O: p(3, 'cmH2O', 'unverified_placeholder', 'VS 回路開放時に肺が虚脱する駆動圧'),
  spontInspFraction: p(0.45, '-', 'unverified_placeholder', 'VS pmus() 吸気時間の周期比'),
  spontInspMaxS: p(1.0, 's', 'unverified_placeholder', 'VS pmus() 吸気時間の上限'),
  // カプノグラム（H PDF 316–318）
  capnoTauS: p(0.03, 's', 'unverified_placeholder', 'VS capno() のセンサ応答'),
  capnoObstructiveSpread: p(0.6, '-', 'unverified_placeholder', 'VS capno() 閉塞性の第 II 相の広がり'),
  deadFracPerMapMmHg: p(0.006, '/mmHg', 'unverified_placeholder', 'VS deadFrac() 低血圧（MAP<65）による肺胞死腔の増加'),
  deadFracMapThresholdMmHg: p(65, 'mmHg', 'unverified_placeholder', 'VS deadFrac()'),
  deadFracPerPplat: p(0.008, '/cmH2O', 'unverified_placeholder', 'VS deadFrac() 過膨張（Pplat>28）による増加'),
  deadFracPplatThresholdCmH2O: p(28, 'cmH2O', 'unverified_placeholder', 'VS deadFrac()'),
  deadFracMin: p(0.02, '-', 'unverified_placeholder', 'VS deadFrac() 下限'),
  deadFracMax: p(0.6, '-', 'unverified_placeholder', 'VS deadFrac() 上限'),
  minVentilationLpm: p(0.25, 'L/min', 'unverified_placeholder', 'VS minuteVA() の下限'),
  paco2HoldAfterApneaS: p(30, 's', 'edu_model', 'VS relax(): 換気再開後、直近呼吸の窓に空白が残る間は PaCO2 を上げない'),
  // アラーム（VS computeAlarms、根拠は vent-sim docs/development/alarm-validation.md）
  alarmWarmupS: p(15, 's', 'edu_model', 'モード変更直後は分時換気量・回数のアラームを出さない'),
  plimHoldBreaths: p(3, '呼吸', 'edu_model', '圧上限アラームを保持する呼吸数'),
  backupReleaseTriggers: p(2, '呼吸', 'edu_model', 'CE-sim 追加（MR-015, 教員判断 2026-12-07）: PSV バックアップから復帰するのに要る連続した患者トリガの回数。再膨張流 1 回での誤復帰を防ぐ。復帰方法は機種で異なる（『新 人工呼吸器ケアのすべてがわかる本』PDF p.41）'),
  peepLowMarginCmH2O: p(3, 'cmH2O', 'unverified_placeholder', 'PEEP 圧低下の判定幅'),
  leakMinVtiMl: p(300, 'mL', 'unverified_placeholder', 'リーク判定に使う直近 4 呼吸の VTi 合計の下限'),
  leakRatio: p(0.85, '-', 'unverified_placeholder', 'VTe/VTi がこれ未満でリーク'),
  pplatWarnCmH2O: p(30, 'cmH2O', 'spec_verified', '圧損傷注意（プラトー圧）。『ICU実践ハンドブック』印刷433 表3 6)「吸気プラトー圧 ≤30cmH2O」（書籍検証 第13回）'),
  drivingPressureWarnCmH2O: p(15, 'cmH2O', 'edu_model', '圧損傷注意（駆動圧）'),
  fio2WarnPct: p(60, '%', 'edu_model', '酸素中毒注意'),
  peepWarnCmH2O: p(20, 'cmH2O', 'edu_model', '高 PEEP 注意'),
} as const satisfies Record<string, Param>;

/** VC の流量波形ごとの平均流量 / 最大流量（VS FLOWMEAN） */
export const FLOW_MEAN = { square: 1, decel: 0.625, accel: 0.625, sine: 2 / Math.PI } as const;
