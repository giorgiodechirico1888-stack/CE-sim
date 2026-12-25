---
name: add-device
description: CE-sim に新しい医療機器シミュレータを追加・移植するときの手順。「機器を追加」「○○シミュレータを統合」「レジストリに登録」で使う。
---

# 機器の追加手順

1. `registry/devices.json` に `enabled: false` で行を追加し、`src/devices/<id>/manifest.json` を `schemas/device-manifest.schema.json` に沿って作る（`specStatus` は最も弱い構成要素に合わせる）。
2. `reads/writes` を architecture §3 の書き込み権表と照合。新しい書き込み領域が要る場合は**止まって人間に確認**（スキーマ変更）。
3. 移植なら simulator-integrator エージェントの手順（golden 採取 → 純関数化 → params.ts → テスト）に従う。
4. `src/devices/<id>/engine/index.ts` で `DeviceModule` を default export。UI は `ui/panel.ts`。
5. 注入できるトラブルがあるなら、`DeviceModule.faults` と manifest の `faults` を同じ名前にし、一致を確かめるテストを書く（ずれると、レジストリ検証は通るのに実行時に落ちる）。
6. テスト: 決定論・境界値・golden・既存機器との結合（最低 1 シナリオ）。
7. `npm run validate:data && npm run typecheck && npm run lint && npm test && npm run test:e2e`。
8. medical-physiology-reviewer と device-engineering-reviewer にレビューを依頼し、所見の「要専門家確認」を `docs/medical-review.md` に転記。
9. 全部通ったら `enabled: true`。
