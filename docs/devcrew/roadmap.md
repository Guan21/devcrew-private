# DevCrew Roadmap / 開発ロードマップ

[Back to README](../../README.md)

**Status baseline / 状態の基準日: 2026-12-07 — 4/12 accepted.**

This is a documentation view of the original frozen Phase 2 scope, not a new acceptance decision or delivery schedule. Acceptance is scoped; it does not imply production readiness. / 当初の固定スコープに基づく文書です。新たな受入判断や納期の確約ではありません。

| # | Original scope / 当初のスコープ | Status / 状態 |
|---|---|---|
| 1 | Native schema, graph and impact patch / ネイティブスキーマ・グラフ・影響情報 | Accepted / 受入済 |
| 2 | Unified reproducible candidate and combined validation / 統合候補と検証 | Accepted / 受入済 |
| 3 | Trusted native Run/Task/Agent binding / 実行・タスク・エージェントの紐付け | Accepted: bounded Personal local offline scope / 個人ローカル・オフライン限定 |
| 4 | Authorized source identity, read and revocation / ソース認可・読み取り・取消 | Open / 未完 |
| 5 | Real-data cross-project Project Map E2E / 実データによる横断E2E | Open / 未完 |
| 6 | Shared team backend and persistence / チーム共有バックエンド・永続化 | Open / 未完 |
| 7 | Membership and server-side RBAC / メンバー管理・サーバー側権限 | Open / 未完 |
| 8 | Structured event ingest, deduplication, replay, recovery / イベント取込・重複排除・再生・復旧 | Open / 未完 |
| 9 | Multi-client realtime and reconnect / リアルタイム同期・再接続 | Open / 未完 |
| 10 | Dependencies, module/API impact, warning acknowledgement and audit / 依存関係・影響・警告確認・監査 | Open / 未完 |
| 11 | Context contract and safe export bridge / コンテキスト契約と安全なエクスポート | Accepted: bounded offline scope / オフライン限定 |
| 12 | Final-SHA type/native/security/E2E release acceptance / 最終SHAの型・実機・セキュリティ・E2E受入 | Open / 未完 |

## Remaining acceptance boundaries / 残存する受入境界

- Item 3: exact final candidate success/reopen and real late-completed isolation remain unverified. Owner removed offline echo tool-call success from the bounded item scope; the original failed/not-run outcomes remain recorded.
- Item 11: bounded offline acceptance does not establish live Source or cross-provider continuation, independent security review or full release readiness.
- Item 12: final integration, security and release checks remain open.

第3項目は最終候補の成功・再読込および実際の遅延終端イベントの隔離検証が残っています。第11項目はライブソース連携やプロバイダー間の実継続を保証しません。第12項目の最終統合・セキュリティ・リリース受入も未完了です。

## Future research / 将来の研究

- Team-scale state, governance and recovery.
- Evidence-based verification and bounded repair loops.
- Reusable engineering knowledge across model changes; exploration of specialized smaller models.

These are directions, not committed Phase 2 scope additions. / 上記は研究方向であり、Phase 2への追加要件ではありません。

## Sources / 根拠

- [Original frozen list](https://github.com/Guan21/devcrew-private/issues/12#issuecomment-6981151638)
- [Item 11 acceptance](https://github.com/Guan21/devcrew-private/issues/12#issuecomment-7165394524)
- [Latest recorded owner acceptance](https://github.com/Guan21/devcrew-private/issues/12#issuecomment-7482476114)
