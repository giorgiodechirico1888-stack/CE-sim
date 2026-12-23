# 03 MVP までのロードマップ（ドラフト・要承認）

**MVP の定義**: ブラウザ 1 タブのポータルで、人工呼吸器と生体情報モニタが共通 PatientState で結合し、サンプルシナリオ（ARDS・PEEP 調整）を最後まで実行でき、操作・アラーム対応・振り返りが IndexedDB に匿名で保存され、ルールベース＋Ollama（任意）のフィードバックが表示される。決定論・結合・E2E テストが GitHub Actions で自動実行される。

| Phase | 内容 | 完了条件 | 主担当エージェント |
|---|---|---|---|
| **0 環境** | 開発フォルダを同期外へ移動、ライセンス決定、Vite+TS+Vitest+ESLint+Playwright 雛形（atlan-sim の設定を流用）、`validate:data`（ajv）、CI（lint→typecheck→test→build→e2e、skip=失敗） | 空のポータルが起動し CI が緑 | integrator / qa |
| **1 Core** | `PatientState` 型（スキーマから）、患者プリセット、PRNG・固定ステップ clock、EventBus、レジストリ読込＋書き込み権検証、physiology step（atlan-sim の gas exchange/circulation を基に vent-sim の `targets/shunt/relax` を統合） | 決定論テスト・境界値テスト・レジストリ検証テストが PASS | integrator / medical / qa |
| **2 人工呼吸器**（2a エンジン・結合は main にマージ済み、2b UI も main にマージ済み。E2E あり） | vent-sim から golden トレース採取（`instrumentedCopy` 利用）→ `step/lung/pmus/startBreath/capno/computeAlarms` を純関数へ移植（まず VCV/PCV/PSV、残り 4 モードは後続）、`DEF` から設定 UI、Canvas 波形 | golden 一致・アラーム/インターロックテスト PASS、工学レビュー所見を記録 | integrator / device / qa |
| **3 モニタ**（3a 洞調律のエンジン・アラーム・結合はマージ済み。3b 画面もマージ済み。3c 他の調律・アラームの発生遅延とラッチ・ブリッジは未着手） | PatientMonitor-sim の `Generator`（ECG・SpO2・CO2・ABP）と `evaluateAlarms`/`alarm-manager` を移植、`Math.random`/`performance.now` を注入化、生理状態と閾値設定を分離、BroadcastChannel ブリッジ v1（旧 vent-sim/monitor 窓と互換） | 結合テスト: 換気停止→APNEA・EtCO2 低下、PEEP↑→SpO2 改善がモニタに反映 | integrator / medical / device / qa |
| **4 学習層**（4a timeline の再生はマージ済み。4b 採点・学習ログ・匿名 ID・振り返りはマージ済み。リプレイは未着手） | ScenarioRunner（timeline・checklist 採点）、LogStore（IndexedDB）、匿名 ID、結果開示前の自己評価・振り返り、リプレイ（IP-sim 方式）、JSON/CSV エクスポート | E2E: シナリオ完走→ログ保存→再読込で復元、ログに個人情報なし | integrator / qa |
| **5 AI 層**（振り返りの問いかけはマージ済み。次課題の提案と多職種対話は未着手） | `FeedbackProvider` interface、NullProvider（ルール文）、OllamaProvider（未起動時は自動で Null に退避）、プロンプトテンプレート（問いかけ型・数値を断定しない） | Ollama 無しでも全機能動作、AI 出力に「AI 生成」ラベル、AI→core import が lint で禁止 | integrator / qa |
| **MVP 判定**（[手順書](mvp-trial-guide.md)と[確認事項](mvp-review-list.md)。2026-12-23 に教員が承認。専門家の確認は継続） | 医学・工学レビュー所見の整理、`docs/medical-review.md` 更新、教員によるシナリオ試行 | 教員の承認 | 人間 |

## MVP 後（優先順の案）

1. 麻酔器（[設計案 04](04-anesthesia-design.md)。機器層だけを移植し、生理は Core を使う。`exclusiveGroup: airway` の 2 台目）
2. ペースメーカ＋心電図（pacemaker `PacemakerEngine` を移植、`cardiacElectrical.paced` に書く。ECG-sim の 500 問は静的クイズとして流用、`ecg_synth` は必要時に TS 移植）
3. 輸液ポンプ（`interventions` 領域を新設：薬剤→循環への影響モデルは医学レビュー必須）
4. 血液浄化（rrt-sim。Python 参照実装→fixture の CI 方式ごと移す）
5. 教員ビュー（Hosp-sim teacher/dashboard + IP-sim analysis）、多職種シナリオ（CathLab のログ・SBAR、Hosp-sim の役割別ビュー）、AI 対話相手（他職種ロール）
6. LAN 教室版（Hosp-sim `server/room.ts` 方式）— 1 台 PC 版が安定してから

## 進め方の前提

- 各 Phase は小 PR の積み重ね（1 PR = 1 小課題）。Phase 境界で報告・承認。
- 医学値の改良は移植と別 PR、人間の承認後。
