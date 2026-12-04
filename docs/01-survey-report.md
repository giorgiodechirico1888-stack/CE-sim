# 01 既存リポジトリ調査レポート

調査日: 2026-12-04 / 対象: giorgiodechirico1888-stack 配下 18 リポジトリ（shallow clone、読み取りのみ、テスト未実行）

## 1. 結論（3 行）

- **基盤の骨格は atlan-sim**（TS strict / Vite / Vitest、`step(state, inputs)` 純関数、`SharedPatientState`、mulberry32 PRNG、DOM 非依存を lint とテストで強制）。
- **MVP の 2 機器は vent-sim（呼吸力学・7 モード・ガス交換）と PatientMonitor-sim（波形生成・アラーム）を TS 純関数へ移植**。両者は既に `BroadcastChannel("patient-monitor-sim")` で連携した前例があり、これを互換経路として残す。
- **学習ログは CathLab_sim の JSON Schema（匿名 research_id・同意フラグ・25 event_type）を土台**にし、Hosp-sim / IP-sim / blood_data_trainer のメタ認知・リプレイ・教員集計を移す。LLM 連携コードと IndexedDB 実装は既存資産に無く新規。

## 2. リポジトリ一覧と判定

| リポジトリ | 内容 / スタック | 判定 | 主な再利用資産 |
|---|---|---|---|
| **atlan-sim** | 麻酔器 / TS+Vite+Vitest, CI あり, ~134 テスト | **骨格** | `src/engine/{simulation,prng,types,schema,snapshot}.ts`、`circuit/circulation/anesthetic/oxygenation.ts`、`src/data/physiologyModel.ts`（SpecValue: 仕様区分付き係数）、免責表示 |
| **vent-sim** | 人工呼吸器 / 単一 HTML 2686 行, Playwright ~22 テスト, CI | **MVP 移植** | `step/lung/elastic/pmus/startBreath`（運動方程式, 1 ms Euler）、`capno`、`targets/shunt/relax`（ガス交換）、`computeAlarms`、`DEF`（設定定義: 範囲・単位・教科書頁）、`data/quiz.json`(76)・`cases.json`(10)、`docs/external-link.md`、`teacher.html`、`.claude/agents` 9 体 |
| **PatientMonitor-sim** | 生体情報モニタ / 素 JS ESM, node:test ~90 | **MVP 移植** | `js/waveforms.js`（ECG 14 調律・12 誘導・SpO2・IBP・CO2 をアルゴリズム生成、rand 注入可）、`alarms.js`（純関数）、`alarm-manager.js`、`transducer.js`、`defib.js`、`scenarios.js`、`docs/dev/medical-review.md` |
| **pacemaker-simulator** | ペースメーカ / 単一 HTML ~5000 行, Playwright 14 | Phase 2 | `PatientModel`・`PacemakerEngine`（9 モード、PVARP/AMS/PMT、Lapicque 閾値、トラブル 6 種）、演習 12 種、10 観点検証プロトコル |
| **ECG-sim** | 心電図問題 / FastAPI+pytest ~445 | Phase 2 | `docs/questions/questions_500.json`、`tools/ecg_synth/`（seed 固定・純関数, TS 移植 ~630 行）、合成 PNG、HMAC 匿名化・監査ハッシュチェーンの設計 |
| **rrt-sim** | 血液浄化 / 素 JS, node:test 15 + Playwright, CI | Phase 2 / **テスト手本** | `src/engine/*`（DOM 非依存）、Python 参照実装→fixture 再生成を CI で diff、`review.js`（confirmed/assumption 区別）、`playwright.config.js` |
| **IP-sim** | 輸液・シリンジポンプ / 素 JS 約 5000 行, テストなし | Phase 2 / **リプレイ手本** | `replay.js`（連続値サンプル＋操作マーク）、`analysis.js`（端末内 CSV 集計）、`teacher.js`（トラブル予約）、`editor.js`、`sw.js` |
| **Hosp-sim** | 病院経営×多職種 / TS+Vite+Phaser, LAN サーバ, CI | **シナリオ・振り返り手本** | 症例 JSON＋`validateCase`、`commands.ts/roles.ts/view.ts`、`reflection.ts`（結果開示前 3 問）、`ui/teacher.ts`、`server/room.ts`（将来の LAN 版）、CLAUDE.md の「止まって報告する 4 条件」 |
| **CathLab_sim** | 心カテ 5 職種 / 単一 HTML, Python 検証, CI | **ログ・多職種手本** | `docs/cathsim_log_schema.json`、シナリオ JSON（supervision 欄）、`instruments.json`、`scope_of_practice.json`、SBAR・自己評価・デブリーフ |
| **blood_data_trainer** | 検査値トレーナ / 単一 HTML | **メタ認知・データ検証手本** | 確信度記録と「高確信度誤答」集計、`scripts/build-data.mjs`（JSON 検証→バンドル）、ログ CSV 列定義、`review.status` 付き症例 |
| **MEMS-sim** | ME 機器管理 / Django | 参考 | `apps/audit/chain.py`（改ざん防止）、`ward.py` PRESETS（病棟依頼イベント） |
| **idea-arena** | Claude Code スキル | 参考 | `rubric.md`: メタ認知は「確信度の較正・行動変化」で測る、倫理審査・匿名化の記載義務 |
| ICU-sim / IABP-sim | README / .gitignore のみ | 将来枠 | レジストリに `planned` として登録 |
| InterviewCoach / remedial-education-lab / desktop-tutorial | 空 or 無関係 | 対象外 | — |

## 3. 共通層の採用元

| 共通層 | 採用元 | 理由 |
|---|---|---|
| 計算エンジン骨格・PRNG・状態型 | atlan-sim | 唯一 TS で純関数化済み・再現性テストあり |
| 呼吸・ガス交換 | vent-sim | モード網羅・根拠ドキュメントあり（多くは「要専門家確認」） |
| 波形・アラーム | PatientMonitor-sim | 乱数注入可能で決定論化が容易 |
| 学習ログスキーマ | CathLab_sim + Hosp-sim `AuditRecord`（caseDigest/Version） | 匿名 ID・同意・版管理が研究水準 |
| シナリオ実行・採点 | Hosp-sim（checklist/avoid/recoveredBy）+ CathLab（supervision）+ rrt-sim（confirmed/assumption） | イベント購読型採点にそのまま写像できる |
| 振り返り・メタ認知 | Hosp-sim `reflection.ts` + blood_data_trainer 確信度 + idea-arena rubric | 「結果開示前の自己評価」で一貫 |
| リプレイ・教員集計 | IP-sim `replay.js`/`analysis.js` + vent-sim `teacher.html` | 端末内完結 |
| テスト/CI | rrt-sim（参照実装 fixture）+ atlan-sim（lint→tsc→test→build） | 医学値の回帰を機械検出できる |
| ルール（CLAUDE.md） | vent-sim / atlan-sim / Hosp-sim / ECG-sim | 仕様区分・承認待ち・PASS/FAIL/BLOCKED/NOT RUN |

## 4. 移植時の要修正点

- vent-sim: グローバル `S/P/sim/hist/meas/gas` を 1 つの state へ、`step()`/`relax()` 内の DOM 呼び出し（`mark→syncDrawer`）をイベント返却へ、`P` の患者状態とイベント状態の分離。旧 `instrumentedCopy()` を移植時の回帰オラクルに使う。
- PatientMonitor-sim: `monitor.js` の `Math.random`、`alarms.js` の `performance.now()` を注入時計へ。患者生理状態とモニタ設定（limits）の分離。
- pacemaker: `Math.random` 多数・グローバル依存。

## 5. リスク・要判断事項

1. **全リポジトリに LICENSE が無い**（rrt-sim は UNLICENSED）。著作者はご本人なので取り込みは可能だが、**CE-sim は public**。ライセンス方針の決定が必要。
2. **public に載せてはいけないもの**: 教科書 PDF 名・頁の大量参照（引用の範囲か要確認）、問題 JSON の `reviewer` 欄等の実名、`docs/samples/` のダミー学生名、pacemaker 同梱の検証プロトコル PDF（帰属不明）、ECG-sim 500 問の出典 Excel 由来情報。
3. **実名・学籍番号の保存**: Hosp-sim / IP-sim / vent-sim / MEMS-sim。新基盤では匿名 ID（端末ローカルで生成）に統一し、実名は一切保存しない。
4. **教員パスコードを平文 localStorage**: IP-sim（初期 0000）/ blood_data_trainer。新基盤では採用しない。
5. **医学的妥当性**: vent-sim・PatientMonitor-sim・CathLab は「要専門家確認」項目が多数（例: vent-sim MAP 下限なし B-08、正常 R=8 vs 教科書 4.4、Monitor 無呼吸中 EtCO2 残存 B-05）。移植＝妥当性保証ではない。
6. **作業フォルダが OneDrive 配下**: Hosp-sim は同期フォルダでの起動を拒否する設計。`node_modules` の同期・ファイルロックも問題になるため、`C:\dev\CE-sim` 等への移動を推奨。

## 6. 未確認事項

各 UI 内部・vent-sim 描画部・cases/quiz 本文・pacemaker 全体・git 履歴上の秘密情報は未確認。テスト件数は grep 概数で、どのリポジトリのテストも実行していない。
