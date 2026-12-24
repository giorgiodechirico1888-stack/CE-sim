# 02 アーキテクチャ案（ドラフト・要承認）

## 1. 全体像

```
┌──────────────── Portal (Vite SPA, オフライン PWA) ────────────────┐
│  機器パネル UI（Canvas 描画）   シナリオ実行   振り返り   教員ビュー │
│        ▲ subscribe(state, events)          │ commands              │
│        │                                   ▼                       │
│  ┌──────────── Event Bus（同期・型付き・記録可能）──────────────┐  │
│  └──────▲──────────────▲──────────────────▲────────────────────┘  │
│         │              │                  │                       │
│  Simulation Core（決定論的・DOM 非依存・純 TS）                    │
│   clock(固定 dt=5 ms) → devices[i].step() → patient.step() → alarms│
│   PRNG(mulberry32, seed) / PatientState / Registry loader         │
│                                                                    │
│  Learning Layer: LogStore(IndexedDB) → Assessment(ルール) → AI 層  │
│                                          (Ollama / Null / 将来 API)│
└────────────────────────────────────────────────────────────────────┘
  外部互換: BroadcastChannel ブリッジ（旧 vent-sim / PatientMonitor-sim 窓）
```

**鉄則**: 数値は Core だけが作る。AI 層は Core の出力（ログ）を読むだけで、Core へ書き込む経路を持たない（型レベルで import 禁止、lint で強制）。

## 2. ディレクトリ構成

単一 npm パッケージ（ワークスペース分割は機器数が増えてから）。

```
CE-sim/
├── CLAUDE.md
├── .claude/
│   ├── agents/   medical-physiology-reviewer.md / device-engineering-reviewer.md
│   │             simulator-integrator.md / qa-test-engineer.md
│   └── skills/   add-device/ add-scenario/ medical-spec-check/
├── docs/         01-survey / 02-architecture / 03-roadmap / medical-review.md / adr/
├── schemas/      *.schema.json（正本。TS 型と ajv 検証の元）
├── registry/     devices.json / scenarios.json
├── scenarios/    <scenario-id>.json
├── src/
│   ├── core/
│   │   ├── patient/      PatientState 型・初期化・physiology step（atlan engine 由来）
│   │   ├── bus/          EventBus（型付き publish/subscribe、全イベントを LogStore へ）
│   │   ├── clock/        固定ステップスケジューラ、prng.ts
│   │   ├── registry/     devices/scenarios の読込・スキーマ検証
│   │   └── scenario/     ScenarioRunner（トリガ・チェックリスト採点）
│   ├── devices/
│   │   ├── ventilator/   engine/（vent-sim 移植・純関数） ui/ manifest.json
│   │   └── monitor/      engine/（waveforms/alarms 移植） ui/ manifest.json
│   ├── learning/         logStore.ts(IndexedDB) reflection/ assessment/ replay/ teacher/
│   ├── ai/               provider.ts（interface） ollama.ts null.ts prompts/
│   ├── bridge/           broadcastChannel.ts（旧アプリ互換 v1）
│   └── portal/           シェル UI・機器ランチャ
├── tests/
│   ├── unit/  golden/（移植元から採取した期待値トレース）  e2e/（Playwright）
└── .github/workflows/ci.yml
```

## 3. 共通患者モデル

- 正本: [`schemas/patient-state.schema.json`](../schemas/patient-state.schema.json)。atlan-sim の `SharedPatientState`（semver・`TrackedValue`）に vent-sim / PatientMonitor-sim の変数を合流。
- **数値は SI 慣用単位を固定し、単位はフィールド名に含める**（`hrBpm`, `paco2MmHg`, `complianceMlPerCmH2O`）。
- **患者の生理状態とモニタ設定（アラーム閾値）や機器設定を分離**（既存実装の混在を解消）。
- 各値は `origin`（どのモジュールが書いたか）と `spec`（`spec_verified` / `edu_model` / `unverified_placeholder`）を持てる（atlan-sim の仕様区分を継承）。UI はバッジ表示。

### 書き込み権（衝突回避）

| 領域 | 書き手 | 読み手 |
|---|---|---|
| `respiratory.*`（Paw, V, flow） | ventilator / anesthesia（**同時に 1 台のみ**: manifest の `exclusiveGroup: airway`。`prepare` とレジストリ検証が拒否する） | monitor, physiology |
| `gasExchange.*`, `circulation.*` | `core/patient` physiology のみ | 全員 |
| `gasExchange.anesthetic`（薬剤名・呼気終末濃度・MAC、表示用の測定値） | anesthesia（気道を担当しているときのみ） | monitor, 画面 |
| `cardiacElectrical.*`（調律・ペーシング） | physiology、pacemaker（ペーシング時） | monitor, ecg |
| `interventions.*`（薬剤・輸液） | infusion pump 等 | physiology |

機器は**患者状態を直接書かず**、`step()` が返す `effects`（例: 送気流量・FiO2・PEEP）を Core が合成して physiology に渡す。

### 1 ティックの順序（決定論）

```
for each tick (dt = 5 ms 固定, 機器内部はサブステップ可: vent 1 ms × 5):
  1. scenario.apply(tick)          // 予約イベント（病態変化）
  2. for d in registry 順: d.step(patient, d.state, d.settings, dt) → {state, effects, events}
  3. patient = physiology.step(patient, mergedEffects, dt)
  4. for d: d.observe(patient) → alarms/events   // モニタは読むだけ
  5. bus.publish(events)  → LogStore
```

描画は rAF で最新スナップショットを読むだけ（計算と描画を分離）。同一 seed・同一操作列 → 同一出力を CI で検証。

## 4. イベントバス

- 型: [`schemas/learning-event.schema.json`](../schemas/learning-event.schema.json)（CathLab の外枠: `event_id, session_id, seq, ts_rel_ms, actor.anon_id, context.scenario_version, event_type, payload`）。
- event_type 例: `device.setting.change` / `device.alarm.raise|ack|silence` / `patient.vital.sample`（1 Hz 間引き）/ `scenario.trigger` / `scenario.check.hit|miss` / `reflection.submit` / `self_assessment.submit`（結果開示前フラグ）/ `ai.feedback.shown`。
- バス上の全イベントが学習ログになる（ログ＝リプレイ素材）。

## 5. レジストリ

- [`schemas/device-manifest.schema.json`](../schemas/device-manifest.schema.json) / [`registry/devices.json`](../registry/devices.json)
- [`schemas/scenario.schema.json`](../schemas/scenario.schema.json) / [`registry/scenarios.json`](../registry/scenarios.json)
- 機器追加 = `src/devices/<id>/` に `manifest.json` + `engine/index.ts`（`DeviceModule` 実装）を置き、`registry/devices.json` に 1 行追加。読込時に ajv で検証、`reads/writes` が書き込み権表と矛盾すれば起動拒否。
- シナリオは `requires.devices` を宣言し、未登録機器があれば選択不可。`status` は `draft | under_review | approved`、`approved` 以外は教員モードでのみ実行可。

## 6. 学習層と AI 層

- **LogStore**: IndexedDB（素の API）。ストアは `events` 1 つで、実行の一覧と振り返りもイベントから組み立てる。エクスポートは JSON/CSV（端末内のみ）。日付と時刻は記録しない（`wallClock` は使わない。教員判断 2026-12-23）。
- **匿名 ID**: 初回起動時に端末内でランダム生成（例 `S-7F3K-Q2`）。氏名・学籍番号フィールドは**存在させない**。対応表が必要な教員は紙/学内システムで管理。
- **Assessment（決定論）**: シナリオ checklist の hit/miss/対象外をルールで算出（`core/scenario/checklist.ts`）。アラーム対応時間、確信度と正誤の較正は未実装。
- **AI 層**（`ai/provider.ts`）:
  ```ts
  interface FeedbackProvider { id: string; models(): Promise<string[]>;
    ask(model: string, prompt: string, signal: AbortSignal): Promise<string[]> }   // prompt は画面で見せた全文と同じ文字列
  ```
  - 実装: 既定は AI を使わない定型文（`learning/feedback.ts` の `ruleQuestions`）。学生が選んだときだけ `ai/ollama.ts`（`http://localhost:11434` へ fetch、SDK 不要。クラウドで動くモデルは選べない）。渡す文は `feedbackPrompt` が作る。返事は、問いかけの形で、渡した文に無い数値を含まないものだけを表示する。外部 API 用は将来アダプタ追加（キーはユーザが UI で入力し sessionStorage のみ、リポジトリ・設定ファイルに保存しない）。
  - AI の役割: 操作ログの解釈、問いかけ型メタ認知フィードバック、次課題提案、多職種対話のロールプレイ相手。**数値計算・採点の確定・医学的正誤判定はしない**。出力は常に「AI 生成」ラベル付きで保存。

## 7. 導入候補ツール（安全性確認後に導入）

| 種別 | 候補 | 用途 / 備考 |
|---|---|---|
| npm | vite, typescript, vitest, @playwright/test, eslint, prettier | atlan-sim / rrt-sim と同構成。版は導入時に確定 |
| npm | ajv | スキーマ検証（レジストリ・シナリオ・ログ） |
| npm | idb | IndexedDB の薄いラッパ（約 1 KB）。不要なら素の API |
| npm | vite-plugin-pwa（任意） | オフライン化。IP-sim の `sw.js` 手書きでも可 |
| ランタイム | Ollama（ローカル） | 学生 PC で任意。無くても動く（NullProvider） |
| MCP | Playwright MCP（Microsoft 公式） | 開発中のブラウザ確認。既存のブラウザツールで足りれば不要 |
| MCP | context7（導入済み） | ライブラリ文書参照 |
| スキル | 既存リポジトリの `.claude/agents` を統合 | コミュニティスキルの追加は現時点で不要 |

依存を足す基準: 「数行で書けるものは足さない」「メンテされ、ライセンスが MIT/Apache 等」「npm audit クリーン」。
