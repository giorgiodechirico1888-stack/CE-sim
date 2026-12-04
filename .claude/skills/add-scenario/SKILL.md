---
name: add-scenario
description: CE-sim に臨床シナリオ（単独演習・多職種連携）を追加するときの手順。「シナリオを作る」「症例を追加」「多職種シナリオ」で使う。
---

# シナリオの追加手順

1. `scenarios/<id>.json` を `schemas/scenario.schema.json` に沿って作る。`status: "draft"` 固定（`approved` にするのは人間のみ）。
2. `requires.devices` は `registry/devices.json` の有効な機器のみ。
3. 病態経過（timeline）と checklist の各主張を `review.items` に `confirmed`（出典つき）か `assumption` で記録。
4. checklist の各項目に学生へ返す `why` を書く。多職種なら `role` と `supervision`（業務範囲）を付ける。
5. `reflection.beforeResults` に結果開示前の問い（確信度を含む）を最低 2 つ。
6. `registry/scenarios.json` に登録し `npm run validate:data`。
7. 固定 seed で自動プレイする E2E（模範操作で全 do 項目 hit・avoid 項目 0）を追加。
8. medical-physiology-reviewer のレビュー → 教員の承認待ちとして `docs/pending-confirmations.md` に追記。
