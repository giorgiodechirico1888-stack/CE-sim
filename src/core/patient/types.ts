/**
 * PatientState の TS 型。正本は schemas/patient-state.schema.json（変更時は両方を同じ変更で更新）。
 * shortcut: TrackedValue（値＋出所＋仕様区分）は使わず数値のみ。仕様区分は params.ts 側で管理。UI でバッジを値ごとに出す段階で導入する。
 */
export interface PatientState {
  schemaVersion: '0.3.0';
  tMs: number;
  demographics: {
    patientType: 'adult' | 'child' | 'neonate';
    sex: 'M' | 'F';
    ageY: number;
    heightCm: number;
    weightKg: number;
    pbwKg?: number;
  };
  respiratory: {
    airwaySource: 'spontaneous' | 'ventilator' | 'anesthesia' | 'manual';
    complianceMlPerCmH2O: number;
    resistanceCmH2OPerLps: number;
    spontaneousEffortCmH2O?: number;
    spontaneousRrPerMin?: number;
    pawCmH2O?: number;
    flowLps?: number;
    volumeAboveFrcMl?: number;
    /** 機能的残気量 mL（無呼吸中の酸素貯蔵。省略時は PHYSIOLOGY.apneaFrcMl） */
    frcMl?: number;
    autoPeepCmH2O?: number;
    leakLpsPerCmH2O?: number;
    deadSpaceMl?: number;
    shuntFraction?: number;
    shuntBaseFraction?: number;
    shuntMinFraction?: number;
    shuntRecruitable?: boolean;
    resistanceExpCmH2OPerLps?: number;
    expFlowLimitVolumeL?: number;
    obstructiveAirway?: boolean;
    alveolarDeadSpaceFraction?: number;
    capnoPhase3Slope?: number;
  };
  gasExchange: {
    fio2: number;
    paco2MmHg: number;
    pao2MmHg: number;
    spo2Pct: number;
    etco2MmHg: number;
    ph?: number;
    hco3MEqPerL?: number;
    vco2MlPerMin?: number;
    /** 揮発性麻酔薬（麻酔器が書く測定値）。agent は薬の id、etPct は呼気終末濃度 Vol%、mac は年齢を考えた MAC の倍数 */
    anesthetic?: { agent: string; etPct: number; mac: number };
  };
  circulation: {
    hrBpm: number;
    sbpMmHg: number;
    dbpMmHg: number;
    mapMmHg: number;
    cvpMmHg?: number;
    coLPerMin?: number;
    tempC?: number;
    perfusionIndex?: number;
  };
  cardiacElectrical: {
    rhythm: string;
    intrinsicRateBpm?: number;
    stMm?: number;
    pvcPerMin?: number;
  };
  extensions?: Record<string, Record<string, unknown>>;
}
