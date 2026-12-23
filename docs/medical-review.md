# 医学・工学レビュー台帳

「要専門家確認」の項目を積む表。値の変更は人間の確認後に別 PR で行う（CLAUDE.md）。
状態: `open`（未確認）/ `confirmed`（出典で確認）/ `changed`（承認のうえ変更済み）

| ID | ファイル | 内容 | 現状の根拠 | 確認すべきこと | 状態 |
|---|---|---|---|---|---|
| MR-001 | src/core/patient/physiology.ts | MAP に下限がなく、極端な平均気道内圧・auto-PEEP で MAP/DBP が負になった（vent-sim B-08） | 教員判断 2026-12-07 | MAP 目標値を下限 40 mmHg でクリップ（PHYSIOLOGY.mapFloorMmHg, unverified_placeholder。重度ショック相当、心停止は表さない）。下限値そのものは要専門家確認 | changed |
| MR-002 | src/core/patient/params.ts | シャント率の PEEP 依存式（s0・smin・指数尺度 5 cmH2O・PEEP<5 の傾き 0.03/0.008） | vent-sim コメント "rough teaching approximation" | 教科書・文献との整合 | open |
| MR-003 | src/core/patient/presets.ts | 正常肺の気道抵抗 8 cmH2O/L/s（教科書 図7-26 は 4.4） | 気管挿管下の正常値の記載: 6〜12（『人工呼吸に活かす呼吸生理がわかる好きになる』PDF p.187）、10 未満（『ヘスとカクマレックの THE 人工呼吸ブック 第2版』PDF p.337）、約 5（『人工呼吸器グラフィックス』PDF p.44）。非挿管では 1〜2 | 挿管患者の値として 8 は資料の範囲内。値は変更なし | confirmed |
| MR-004 | src/core/patient/params.ts | 応答時定数 PaCO2 60 s・PaO2 25 s・循環 10 s（無呼吸時 PaCO2 上昇は解決済み） | 時定数は vent-sim relax()。無呼吸時の上昇は約 3 mmHg/min（『The ICU Book』PDF p.676）、20〜30 分で 100 Torr 超（『呼吸管理に活かす呼吸生理 改訂版』PDF p.43） | 上昇速度は教員判断 2026-12-23 で 6→3 mmHg/min に変更済み。時定数の生理学的な妥当性は資料未確認 | open |
| MR-005 | src/core/patient/params.ts | MAP・HR の経験式（基準 93/78、各係数） | vent-sim targets() | 教育用近似として許容か | open |
| MR-006 | src/core/patient/params.ts | 脈圧 40 mmHg 固定で SBP/DBP を MAP から配分（CE-sim 追加） | atlan-sim circulation.ts の配分比 | 固定脈圧でよいか | open |
| MR-007 | src/core/patient/presets.ts | 体重 60 kg 固定、腎性代償なし（HCO3 24 固定） | vent-sim の前提 | MVP のシナリオ範囲で問題ないか | open |
| MR-008 | src/devices/ventilator/engine | EtCO2 を書くモジュールが無かった | 教員判断 2026-12-07 | 人工呼吸器がメインストリームのカプノグラムから書く設計で確定（モニタは表示。サイドストリームは将来別の書き手として追加） | changed |
| MR-009 | src/core/patient/physiology.ts | 無呼吸中も PAO2 が FiO2 から計算され、回路外れで SpO2 がほとんど下がらなかった | 教員判断 2026-12-07 | 無呼吸中は PAO2 を VO2·713/FRC [mmHg/s] ずつ下げる（FRC の O2 貯蔵モデル。VO2 250 mL/min は資料で確認、FRC 2400 mL は unverified_placeholder）。室内気で約 1 分で SpO2 90 未満、FiO2 100% では 4 分でも保たれる。病態別 FRC・開放式吸引時の室内気流入は未表現 | changed |
| MR-010 | src/devices/ventilator/engine/ventilator.ts | PEEP の害が Pmean 経由の MAP 低下だけで「PEEP は高いほど良い」と学ぶおそれ | 教員判断 2026-12-07 | 過膨張（Pplat 28 超）の肺胞死腔（vent-sim deadFrac の Pplat 項）を肺胞換気量にも効かせ、PaCO2 が上がるようにした。心拍出量低下による酸素運搬の低下は未表現 | changed |
| MR-011 | src/core/patient/physiology.ts | stepPhysiology は fio2 の範囲（0.21–1.0）を検査しない | — | 入力側（機器 effects の合成）で検査するか | open |
| MR-012 | src/devices/ventilator/engine/index.ts | 呼気の途中で回路が開くと co2max が残り、EtCO2 が直前の値のまま出続けた（vent-sim 継承） | 教員判断 2026-12-07 | 回路開放中は EtCO2 を消し（0）、再接続後も最初の呼気が測れるまで 0（開放前の値を持ち越さない）。`vcv-disconnect` golden との差は意図的として明示。`tests/unit/simulation.test.ts` MR-012 | changed |
| MR-013 | src/devices/ventilator/engine/ventilator.ts | 設定の上下限（SETTING_RANGES） | 教員判断 2026-12-07: Dräger Evita V800 製品情報 DMC-106111 技術仕様 p.8–10（成人）に合わせた。Slope 0 は即時立ち上がりとして扱う | EIP・アラーム上下限（Plim/Plo/MV/f）は同資料に設定範囲の記載が無く vent-sim DEF のまま。相互制約（教員判断 2026-12-07）: Pinsp（絶対圧）または PEEP＋Psupp ≥ Plim、Pinsp ≤ PEEP、Ti（VCV は＋EIP）> 周期−最短呼気、VCV の VT/流量から決まる Ti < 最短を入口で拒否。Ti 下限は Evita の 0.11 s ではなくエンジンの最短 0.3 s（VENT.minTiS, unverified_placeholder）。MR-016 も参照 | changed |
| MR-014 | src/devices/ventilator/engine/ventilator.ts | VCV/PCV で送気が止まったときの無呼吸アラームが無かった | 教員判断 2026-12-07 | 最後の呼吸開始から apneaS（Evita Tapn 5–60 s）を超えたら `APNEA`（high）。周期 60/RR > apneaS の設定でも鳴らす（Tapn の定義どおり。RR と Tapn を合わせて設定することを学ぶ）。呼気ホールド中の時間は数えない。PSV の回路開放中（バックアップ判定が止まる）も APNEA を出す（教員判断 2026-12-07）。`vcv-disconnect` golden との差は意図的として明示 | changed |
| MR-015 | src/devices/ventilator/engine/ventilator.ts | PSV のバックアップが自発呼吸で自動復帰しなかった | 教員判断 2026-12-07 | 患者トリガが連続 2 回（間に時間トリガを挟まない）で PSV に戻す（VENT.backupReleaseTriggers, edu_model。教員判断 2026-12-07 で 1 回→2 回: 呼気中の PEEP 上げによる再膨張流 1 回で誤復帰したため）。実機の復帰方法は機種で異なり、リセット操作が要る機種もある（『新 人工呼吸器ケアのすべてがわかる本』PDF p.41） | changed |
| MR-016 | src/devices/ventilator/engine/ventilator.ts | Pinsp の基準。vent-sim は PEEP 上だった | 『呼吸管理Q&A 研修医からの質問301』BIPAP の項（PDF p.216）: Phigh＝Pinsp・Plow＝PEEP、Phigh(Pinsp) を PEEP まで下げるウィーニング。Evita V800 DMC-106111 p.8–9: Pinsp に Δ が無く APRV の Phigh と同じ範囲。同じ Dräger の麻酔器 Atlan A300 製品情報 100176 p.12: Pinsp の範囲は「PEEP+5〜80」（＝絶対圧）、ΔPsupp は PEEP に上乗せと明記。Evita 自体の明記は未確認。PEEP 上で設定する機種もある（『臨床工学技士のための人工呼吸療法』PDF p.275） | 教員判断 2026-12-07 で Pinsp を絶対圧に変更（Pinsp ≤ PEEP は拒否、既定 20）。Psupp は PEEP 上のまま。golden は Pinsp＋PEEP に換算して一致を維持 | changed |
| MR-017 | src/devices/ventilator/ui/panel.ts | 自発呼吸の操作範囲（吸気努力 0〜15 cmH2O、0〜35 /min）と PSV 選択時の自動設定（6 cmH2O・18 /min） | vent-sim のスライダー sEff・sRate と setMode()。資料に対応する範囲の記載は未確認 | 学習用の範囲・初期値として妥当か | open |
| MR-018 | src/core/patient/physiology.ts、src/devices/ventilator/engine/index.ts | 中等症 ARDS で回路を開放しても脱飽和が小さい（FiO2 50%・PEEP 5、90 秒で SpO2 89.7 → 88.3%。計算値）。無呼吸の FRC が全患者で 2400 mL 固定で、開放中もシャント率を設定 PEEP で計算している | FRC は ARDS で著減（『呼吸・循環ダイナミズム』PDF p.26、MR-009 で照合済み）。開放による肺容量の減少と SpO2 低下は PubMed の要旨で確認（[提案](mr-018-proposal.md)） | 推奨は案 A（開放中は PEEP 0 としてシャントを計算）。教員の判断待ち、未実装 | open |
