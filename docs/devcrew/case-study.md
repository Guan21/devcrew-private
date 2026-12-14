# Case study — Evidence-driven development of DevCrew itself

[English](#english) | [日本語](#日本語) | [Back to README](../../README.md)

## English

### Challenge

Can a desktop engineering system associate an actual agent attempt with the right project, run and task, persist the result, and retrieve the same evidence after restart — without borrowing another session's result? Can a revoked or canceled attempt avoid corrupting previously recorded outcomes?

### Approach

The recorded experiments used a source-built Electron development runtime and a bounded personal/local offline setup. A local model provider supplied actual runtime events. The implementation bound the project/run/task/agent attempt to its owned provider thread and turn, persisted terminal results in SQLite, and compared UI/preload observations with read-only database evidence. Independent attempts exercised revocation, cancellation, provider failure, reopening and cleanup.

### Observed results (not a release claim)

| Evidence | Observation |
|---|---|
| [92141935 prior candidate](https://github.com/Guan21/devcrew-private/issues/25#issuecomment-7467107847) | Real successful result and exact reopen recorded; cleanup finding retained. |
| [f0baca correction](https://github.com/Guan21/devcrew-private/issues/25#issuecomment-7473972382) | Real ordinary model result and exact reopen; a matching text was not proof of an actual tool call. Tool-call failure retained. |
| [e3c34 final candidate](https://github.com/Guan21/devcrew-private/issues/25#issuecomment-7481566425) | Real failure/reopen, revocation, cancellation, attempt isolation and cleanup observed; 320 relevant regression tests passed. Full success failed and success reopen / real late completion were not run on this revision. |
| [Owner decision, Dec 7](https://github.com/Guan21/devcrew-private/issues/12#issuecomment-7482476114) | Item 3 accepted in a bounded personal local offline scope using prior-revision success evidence, with the remaining scenarios explicitly deferred. |

### What this teaches

1. **Identity before evidence.** A result must be attributable to the correct attempt, not just a plausible output.
2. **Verification before acceptance.** Unit/regression success cannot substitute for a real product scenario on the required revision.
3. **Preserve negative evidence.** Distinguish failed, not run, accepted-by-scope and passed results.
4. **Govern the loop.** Authorization boundaries must survive failed or canceled runs. An acceptance decision is an explicit scope decision, not a new test result.

These observations explain why DevCrew emphasizes engineering control and evidence alongside agent orchestration. No production deployment, installed-app acceptance for item 3, cross-provider continuation, or full Phase 2 completion is claimed. The original evidence is linked above; this article does not independently rerun those experiments.

## 日本語

### 課題と検証方法

実際のエージェント実行を正しいProject、Run、Task、Agentの実行試行に関連付け、結果を保存し、再起動後に同一の証拠を読み戻せるか。また、権限取消やキャンセルによって過去の成果が破損しないかを検証しました。

ソースからビルドしたElectron開発ランタイムと個人ローカル・オフライン環境で、実際のプロバイダーの終端イベントをSQLiteに保存し、UI・preload・読み取り専用DBの結果を照合しました。取消、キャンセル、失敗、再読込、後処理も個別に検証しました。

### 結果と制約

過去候補では実際の成功結果と再読込を確認しました。一方、最終候補e3c34では実際の失敗と再読込、権限取消、キャンセル、試行間の隔離、後処理を確認し、関連回帰テスト320件が成功しました。ただし、最終候補の完全な成功シナリオは失敗し、成功再読込および実際の遅延終端イベントは未検証です。上の表に各証拠へのリンクを記載しています。

2026年12月7日、Ownerは以前のリビジョンの成功証拠を認め、残存シナリオを延期する形で第3項目を個人ローカル・オフライン限定で受入済みとしました。この判断は新たなテスト成功を意味しません。

### 学び

- 実行結果を正しい試行の識別子に紐付ける。
- 回帰テストの成功と実際の製品シナリオの成功を区別する。
- 失敗、未実施、限定的な受入、成功を別々に記録する。
- 権限や中止の境界を実行ループの一部として設計する。

本記事は既存の検証記録を整理したものであり、実験の再実施、製品リリース、全機能の受入を主張するものではありません。
