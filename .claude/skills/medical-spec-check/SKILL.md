---
name: medical-spec-check
description: 生理式・係数・アラーム閾値の出典と仕様区分を点検し、要専門家確認リストを更新する。「医学値を点検」「仕様区分を確認」「medical review」で使う。
---

# 医学値の点検手順

1. `src/**/params.ts` を走査し、各定数に 名前・単位・仕様区分・出典 があるか一覧化。欠落は列挙。
2. `unverified_placeholder` と出典なしの値を `docs/medical-review.md` の表（ID / ファイル:行 / 値 / 現状の根拠 / 確認すべき資料 / 状態）に反映。既存 ID は維持。
3. 値を変更しない。変更提案は表の「提案」列に書き、人間の確認待ちにする。
4. medical-physiology-reviewer（生理）と device-engineering-reviewer（アラーム・インターロック）に該当分のレビューを並行依頼し、所見を表に統合。
5. 点検結果を PASS（全項目に区分と出典）/ FAIL（欠落あり）で報告。
