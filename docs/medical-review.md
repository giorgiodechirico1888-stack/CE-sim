# 医学・工学レビュー台帳

「要専門家確認」の項目を積む表。値の変更は人間の確認後に別 PR で行う（CLAUDE.md）。
状態: `open`（未確認）/ `confirmed`（出典で確認）/ `changed`（承認のうえ変更済み）

| ID | ファイル | 内容 | 現状の根拠 | 確認すべきこと | 状態 |
|---|---|---|---|---|---|
| MR-001 | src/core/patient/physiology.ts | MAP に下限がなく、極端な平均気道内圧・auto-PEEP で MAP/DBP が負になった（vent-sim B-08） | 教員判断 2026-12-07 | MAP 目標値を下限 40 mmHg でクリップ（PHYSIOLOGY.mapFloorMmHg, unverified_placeholder。重度ショック相当、心停止は表さない）。下限値そのものは要専門家確認 | changed |
| MR-002 | src/core/patient/params.ts | シャント率の PEEP 依存式（s0・smin・指数尺度 5 cmH2O・PEEP<5 の傾き 0.03/0.008） | vent-sim コメント "rough teaching approximation" | 教科書・文献との整合 | open |
| MR-003 | src/core/patient/presets.ts | 正常肺の気道抵抗 8 cmH2O/L/s（教科書 図7-26 は 4.4） | vent-sim PT | どちらを採るか | open |
| MR-004 | src/core/patient/params.ts | 応答時定数 PaCO2 60 s・PaO2 25 s・循環 10 s、無呼吸時 PaCO2 上昇 0.1 mmHg/s | vent-sim relax() | 生理学的な妥当性 | open |
| MR-005 | src/core/patient/params.ts | MAP・HR の経験式（基準 93/78、各係数） | vent-sim targets() | 教育用近似として許容か | open |
| MR-006 | src/core/patient/params.ts | 脈圧 40 mmHg 固定で SBP/DBP を MAP から配分（CE-sim 追加） | atlan-sim circulation.ts の配分比 | 固定脈圧でよいか | open |
| MR-007 | src/core/patient/presets.ts | 体重 60 kg 固定、腎性代償なし（HCO3 24 固定） | vent-sim の前提 | MVP のシナリオ範囲で問題ないか | open |
| MR-008 | src/devices/ventilator/engine | EtCO2 を書くモジュールが無かった | — | Phase 2 で人工呼吸器が vent-sim のカプノグラムから書くようにした（換気停止中の残存は MR-012） | changed |
| MR-009 | src/core/patient/physiology.ts | 無呼吸中も PAO2 = FiO2·713 − PaCO2/0.8 のままで、肺胞 O2 の消費・FRC による脱飽和を表さない。回路外れでも SpO2 がほとんど下がらない（参照実装も同じ） | vent-sim targets() | MVP で脱飽和を表現するか、どの式で | open |
| MR-010 | src/core/patient/physiology.ts | PEEP の害が Pmean 経由の MAP 低下と Pplat のみ。過膨張による死腔増加・静脈還流低下によるシャント／CO 変化なし。「PEEP は高いほど良い」と学ぶおそれ | vent-sim の範囲 | 教育目的上どこまで表現するか | open |
| MR-011 | src/core/patient/physiology.ts | stepPhysiology は fio2 の範囲（0.21–1.0）を検査しない | — | 入力側（機器 effects の合成）で検査するか | open |
| MR-012 | src/devices/ventilator/engine/index.ts | 呼気の途中で回路が開くと co2max が残り、EtCO2 が直前の値のまま出続けた（vent-sim 継承） | 教員判断 2026-12-07 | 回路開放中は EtCO2 を消し（0）、再接続後も最初の呼気が測れるまで 0（開放前の値を持ち越さない）。`vcv-disconnect` golden との差は意図的として明示。`tests/unit/simulation.test.ts` MR-012 | changed |
| MR-013 | src/devices/ventilator/engine/ventilator.ts | 設定の上下限（SETTING_RANGES） | 教員判断 2026-12-07: Dräger Evita V800 製品情報 DMC-106111 技術仕様 p.8–10（成人）に合わせた。Slope 0 は即時立ち上がりとして扱う | EIP・アラーム上下限（Plim/Plo/MV/f）は同資料に設定範囲の記載が無く vent-sim DEF のまま。相互制約（教員判断 2026-12-07）: Pinsp（絶対圧）または PEEP＋Psupp ≥ Plim、Pinsp ≤ PEEP、Ti（VCV は＋EIP）> 周期−最短呼気、VCV の VT/流量から決まる Ti < 最短を入口で拒否。Ti 下限は Evita の 0.11 s ではなくエンジンの最短 0.3 s（VENT.minTiS, unverified_placeholder）。MR-016 も参照 | changed |
| MR-014 | src/devices/ventilator/engine/ventilator.ts | VCV/PCV で送気が止まったときの無呼吸アラームが無かった | 教員判断 2026-12-07 | 最後の呼吸開始から apneaS（Evita Tapn 5–60 s）を超えたら `APNEA`（high）。周期 60/RR > apneaS の設定でも鳴らす（Tapn の定義どおり。RR と Tapn を合わせて設定することを学ぶ）。呼気ホールド中の時間は数えない。PSV の回路開放中（バックアップ判定が止まる）も APNEA を出す（教員判断 2026-12-07）。`vcv-disconnect` golden との差は意図的として明示 | changed |
| MR-015 | src/devices/ventilator/engine/ventilator.ts | PSV のバックアップが自発呼吸で自動復帰しなかった | 教員判断 2026-12-07 | 患者トリガが連続 2 回（間に時間トリガを挟まない）で PSV に戻す（VENT.backupReleaseTriggers, edu_model。教員判断 2026-12-07 で 1 回→2 回: 呼気中の PEEP 上げによる再膨張流 1 回で誤復帰したため）。実機の復帰条件は資料で未確認 | changed |
| MR-016 | src/devices/ventilator/engine/ventilator.ts | Pinsp の基準。vent-sim は PEEP 上だった | 『呼吸管理Q&A 研修医からの質問301』BIPAP の項（PDF p.216）: Phigh＝Pinsp・Plow＝PEEP、Phigh(Pinsp) を PEEP まで下げるウィーニング。Evita V800 DMC-106111 p.8–9: Pinsp に Δ が無く APRV の Phigh と同じ範囲。いずれも絶対圧を示唆（明記ではない） | 教員判断 2026-12-07 で Pinsp を絶対圧に変更（Pinsp ≤ PEEP は拒否、既定 20）。Psupp は PEEP 上のまま（Dräger の Psupp が PEEP 基準であることは資料で未確認）。golden は Pinsp＋PEEP に換算して一致を維持 | changed |
