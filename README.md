# CE-sim

臨床工学技士を目指す学生のための、統合型医療機器シミュレータ学習プラットフォーム。複数の医療機器シミュレータを共通の仮想患者モデルで結合し、操作ログからメタ認知支援・学習評価を行います。

> **教育用モデルです。** 実機の挙動・数値を再現するものではなく、臨床判断の根拠にはなりません。

## 使い方

Node.js 22 以上が必要です。

```
npm ci
npm run dev        # http://localhost:5173
```

## 開発

```
npm run lint && npm run typecheck && npm test   # 単体テスト（レジストリ検証を含む）
npm run test:e2e                                # Playwright（初回は npx playwright install chromium）
```

教員による試行: [手順書](docs/mvp-trial-guide.md) / [確認事項の一覧](docs/mvp-review-list.md)

設計: [docs/02-architecture.md](docs/02-architecture.md) / ロードマップ: [docs/03-roadmap.md](docs/03-roadmap.md) / 開発ルール: [CLAUDE.md](CLAUDE.md)

## ライセンス

- ソースコード: MIT（[LICENSE](LICENSE)）
- 教材（scenarios/、docs/、問題・症例データ）: CC BY-NC 4.0（[LICENSE-CONTENT](LICENSE-CONTENT)）
