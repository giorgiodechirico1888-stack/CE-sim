# 医学・工学レビュー台帳

「要専門家確認」の項目を積む表。値の変更は人間の確認後に別 PR で行う（CLAUDE.md）。
状態: `open`（未確認）/ `confirmed`（出典で確認）/ `changed`（承認のうえ変更済み）

| ID | ファイル | 内容 | 現状の根拠 | 確認すべきこと | 状態 |
|---|---|---|---|---|---|
| MR-001 | src/core/patient/params.ts | MAP に下限がない。平均気道内圧 60 cmH2O・auto-PEEP 30 cmH2O で MAP/DBP が負になる（vent-sim B-08 を継承）。`tests/unit/physiology.test.ts` の `it.fails` で固定 | vent-sim targets() の経験式 | 下限値（または非線形化）の要否と値 | open |
| MR-002 | src/core/patient/params.ts | シャント率の PEEP 依存式（s0・smin・指数尺度 5 cmH2O・PEEP<5 の傾き 0.03/0.008） | vent-sim コメント "rough teaching approximation" | 教科書・文献との整合 | open |
| MR-003 | src/core/patient/presets.ts | 正常肺の気道抵抗 8 cmH2O/L/s（教科書 図7-26 は 4.4） | vent-sim PT | どちらを採るか | open |
| MR-004 | src/core/patient/params.ts | 応答時定数 PaCO2 60 s・PaO2 25 s・循環 10 s、無呼吸時 PaCO2 上昇 0.1 mmHg/s | vent-sim relax() | 生理学的な妥当性 | open |
| MR-005 | src/core/patient/params.ts | MAP・HR の経験式（基準 93/78、各係数） | vent-sim targets() | 教育用近似として許容か | open |
| MR-006 | src/core/patient/params.ts | 脈圧 40 mmHg 固定で SBP/DBP を MAP から配分（CE-sim 追加） | atlan-sim circulation.ts の配分比 | 固定脈圧でよいか | open |
| MR-007 | src/core/patient/presets.ts | 体重 60 kg 固定、腎性代償なし（HCO3 24 固定） | vent-sim の前提 | MVP のシナリオ範囲で問題ないか | open |
| MR-008 | （未実装） | EtCO2 を書くモジュールが無く 35 mmHg 固定。無呼吸でも EtCO2 が残る（PatientMonitor-sim B-05 と同種の誤学習リスク） | — | vent-sim の petCO2 = PaCO2·(1−死腔率) を人工呼吸器側（Phase 2）で移植し、manifest の writes に追加する | open |
| MR-009 | src/core/patient/physiology.ts | 無呼吸中も PAO2 = FiO2·713 − PaCO2/0.8 のままで、肺胞 O2 の消費・FRC による脱飽和を表さない。回路外れでも SpO2 がほとんど下がらない（参照実装も同じ） | vent-sim targets() | MVP で脱飽和を表現するか、どの式で | open |
| MR-010 | src/core/patient/physiology.ts | PEEP の害が Pmean 経由の MAP 低下と Pplat のみ。過膨張による死腔増加・静脈還流低下によるシャント／CO 変化なし。「PEEP は高いほど良い」と学ぶおそれ | vent-sim の範囲 | 教育目的上どこまで表現するか | open |
| MR-011 | src/core/patient/physiology.ts | stepPhysiology は fio2 の範囲（0.21–1.0）を検査しない | — | 入力側（機器 effects の合成）で検査するか | open |
