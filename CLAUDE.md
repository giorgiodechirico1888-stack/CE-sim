# CE-sim — 統合型医療機器シミュレータ学習プラットフォーム

臨床工学技士を目指す学生が、1 台の PC のブラウザで複数の医療機器シミュレータを共通の仮想患者に結合して学び、操作ログからメタ認知支援・学習評価・次課題提案を受ける教材。**教育用モデルであり、実機・臨床判断の根拠にしない。**

設計の詳細: `docs/02-architecture.md` / ロードマップ: `docs/03-roadmap.md` / 既存資産: `docs/01-survey-report.md`

## コマンド

```
npm ci                 # 依存導入
npm run dev            # 開発サーバ
npm run typecheck      # tsc --noEmit
npm run lint           # eslint（core の DOM 禁止・ai→core 書込禁止を含む）
npm test               # vitest（unit + golden + 境界値）
npm run test:e2e       # playwright
npm run validate:data  # schemas/ に対し registry・scenarios・manifest を検証（npm test にも含まれる）
npm run build
```

変更後は最低 `typecheck → lint → test` を実行。UI・結合に触れたら `test:e2e` も。

## アーキテクチャの不変条件（破ったら差し戻し）

1. **計算は決定論的コードのみ**。生理モデル・波形・機器挙動は `src/core/` と `src/devices/*/engine/` の純 TS。`Math.random` / `Date.now` / `performance.now` / DOM をエンジンで使わない（PRNG と時刻は注入）。同一 seed＋同一操作列 → 同一出力。
2. **AI は計算しない**。`src/ai/` は学習ログ（匿名化済み要約）を読むだけ。`src/core`・`src/devices` への import 禁止。AI 出力は数値の確定・採点の確定・医学的正誤判定に使わず、常に「AI 生成」ラベル付きで保存。
3. **機器は患者状態を直接書かない**。`step()` が `effects` を返し、Core が合成する。`writes` は manifest と書き込み権表（architecture §3）に一致させる。気道は `exclusiveGroup: airway` で 1 台のみ。
4. **スキーマが正本**。`schemas/*.schema.json` を変えたら semver を上げ、型・検証・移行を同じ変更で更新。
5. **計算と描画の分離**。描画は rAF でスナップショットを読むだけ。

## 医学的・工学的正確性のルール

- 係数・閾値・式には必ず**仕様区分**を付ける: `spec_verified`（出典で確認済み）/ `edu_model`（教育用近似、根拠あり）/ `unverified_placeholder`。UI にバッジ表示。
- 出典は「資料名・版・頁」または規格条項で記録。**根拠がない値は `unverified_placeholder` とし、`docs/medical-review.md` に「要専門家確認」として積む**。推測で埋めない。
- マジックナンバー禁止。定数は `src/**/params.ts` に名前・単位・区分・出典つきで置く。単位は変数名に含める（`peepCmH2O`）。
- 移植は「挙動の保存」が先。移植元の golden トレースと一致させてから改良する。移植は妥当性の保証ではない。
- 用語は『臨床工学講座』シリーズ（呼吸療法装置 等）に合わせる。

## 必ず止まって人間に確認する場合

次は**実装せず報告**し、`docs/pending-confirmations.md` に追記して他の作業へ進む:
1. 生理式・係数・アラーム閾値・モード挙動・インターロックの変更
2. シナリオの正答・採点・`status: approved` への変更（承認は人間のみ。AI は教材を承認しない）
3. 個人情報・ログ項目・同意・匿名化方式の変更
4. テストを弱める・skip する・期待値を書き換える変更
5. 依存パッケージ・MCP サーバの追加

## セキュリティ・プライバシー

- このリポジトリは **public**。学生データ・実名（学生・教員・監修者）・教科書 PDF・API キーを絶対にコミットしない。監修者は役割名で記録。
- 学生は端末内生成の匿名 ID（`S-XXXX-XX`）のみ。氏名・学籍番号フィールドを作らない。
- API キーは UI 入力 → sessionStorage のみ。`.env*` はコミットしない（`.env.example` は空値のみ可）。
- 外部送信は既定で無し（Ollama は localhost）。外部 API を使う機能は明示的オプトインと送信内容のプレビューを必須とする。

## 作業の進め方

- 1 作業 = 1 小課題 = 1 PR。不具合は失敗するテストを先に書く。修正→再検証は 3 回まで、解決しなければ BLOCKED として報告。
- 検証結果は PASS / FAIL / BLOCKED / NOT RUN を区別して報告。「テストが通った」と「臨床モデルが妥当」を混同しない。
- 本番コードにテスト専用分岐を入れない。テストの無効化で CI を通さない（skip は CI で失敗扱い）。
- 役割分担: `.claude/agents/` の 4 エージェント（医学・生理 / 工学・機器 / 実装・結合 / QA）。医学値・機器安全に触れる変更は該当レビュアの確認を経る。
- 機器追加は `/add-device`、シナリオ追加は `/add-scenario`、医学値の点検は `/medical-spec-check` スキルに従う。
- 作業フォルダが OneDrive 等の同期フォルダの場合、`node_modules` を置かない（同期外パスで開発する）。
