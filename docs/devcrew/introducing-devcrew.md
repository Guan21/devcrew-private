# Introducing DevCrew — Engineering beyond the coding agent

[English](#english) | [日本語](#日本語) | [Back to README](../../README.md)

> Architecture and engineering direction, not a production release announcement.

## English

### From faster coding to reliable engineering

A coding agent can write code, run commands and inspect results. Several agents can work concurrently. The harder problem begins when their work must remain consistent across tasks, repositories and sessions. Who owns a task? Which revision was tested? What is authorized? What happens when a result arrives after permission has been revoked?

DevCrew starts from this engineering problem. It builds on the MIT-licensed Orca desktop workspace and investigates an AI-native engineering control plane. The aim is not to replace Claude Code, Codex or other agents, but to make their contributions accountable to a common project objective.

### Architecture: separate decisions from execution

The desktop workspace is the human interaction surface. The control plane coordinates goals, tasks, dependencies and acceptance decisions. A shared project state represents project/task/run/agent identities and their relationships. An execution harness defines context contracts, authorization, isolation and verification. Agent runtimes perform the work, and integrations provide access to engineering tools and observable results.

See the [interactive architecture](architecture.html) (download and open locally) and the [Mermaid overview](../../README.md#target-architecture).

The separation matters: changing a model should not require discarding project history, review decisions or safety policies. A worktree can isolate files, but does not by itself establish who is authorized to act or whether the task meets its acceptance criteria.

### Three engineering disciplines

**Harness Engineering** constrains execution: provide relevant context, bind the task to the right project and attempt, define the permissions and collect observations.

**Loop Engineering** makes progress a feedback process: plan, execute, verify, repair or replan, and accept. A failed test is a signal, not a reason to rewrite the acceptance criteria. Repeated failure or exhausted authorization should stop the loop.

**AI Governance** makes the autonomy boundary explicit: who can authorize an action, which tools are allowed, which evidence is retained, and when a human must decide. The agent must not treat its own assertion as authorization.

### Why evidence is a first-class concept

A completion claim, a provider terminal event, a persisted result, a test result and an owner acceptance decision are different facts. Conflating them makes recovery and auditing unreliable. DevCrew's local offline experiments include associating real runtime results with exact attempt identities and reading those results back after restarting the desktop process. They also revealed the importance of retaining failures and distinguishing a final-revision failure from a success observed on a different revision.

Read the [case study](case-study.md) for specific evidence and limitations.

### The road ahead

The next architecture challenges involve shared team persistence, server-side membership and roles, ordered and replayable events, reconnection and cross-project impact. These are not presented as released functionality. The [roadmap](roadmap.md) tracks the original Phase 2 acceptance scope.

Longer-term research asks how engineering knowledge and decision history can survive a change of model, and whether specialized small models can make use of that knowledge. There is no claimed model-distillation result yet.

DevCrew is an experiment in making AI-assisted development a governed engineering system, not simply a faster way to generate code.

## 日本語

### コーディングの高速化から、信頼できる開発へ

AIコーディングエージェントはコード生成、コマンド実行、結果確認を担うことができます。複数エージェントの並列実行も可能です。しかし、複数のタスクやリポジトリ、セッションをまたいで整合性を保つことは別の問題です。タスクの責任者は誰か。どのリビジョンを検証したか。権限が失効した後に結果が届いた場合、どう扱うべきか。

DevCrewは、この課題を出発点としています。MITライセンスのOrcaをデスクトップ基盤とし、AIネイティブなエンジニアリング・コントロールプレーンを探求する開発中のプロジェクトです。Claude CodeやCodexなどを置き換えるのではなく、共通のプロジェクト目標の下で各エージェントの成果を管理することを目指します。

### アーキテクチャ：判断と実行を分離する

デスクトップは人間との協働窓口、コントロールプレーンは目標・タスク・依存関係・受入判断を管理する層です。共有状態はProject、Task、Run、Agentの識別子と関連を表現します。実行ハーネスはコンテキスト契約、権限、隔離、検証を扱い、ランタイムが実作業を行います。外部連携層は開発ツールへのアクセスと観測可能な実行結果を提供します。

[対話型アーキテクチャ図](architecture.html)（ダウンロードしてローカルで開く）も参照してください。

モデルを切り替えても、プロジェクト履歴やレビュー判断、安全ルールを失わない設計が重要です。Worktreeによるファイルの分離だけでは、実行権限や受入基準の充足を保証できません。

### 3つの技術領域

**Harness Engineering**：適切なコンテキストを供給し、タスクと実行試行を関連付け、権限を明確にして観測可能な結果を残す実行基盤を設計します。

**Loop Engineering**：計画、実行、検証、修正・再計画、受入をフィードバックループとして構成します。検証失敗は判断材料であり、受入条件を都合よく変更する理由ではありません。繰り返し失敗や権限失効時にはループを停止します。

**AI Governance**：誰が操作を許可できるか、利用可能なツール、保存すべき証拠、人間の判断が必要な境界を明確にします。

### 証拠を第一級の概念として扱う

エージェントの完了報告、プロバイダーの終端イベント、永続化された結果、テスト結果、Ownerによる受入判断はそれぞれ異なる事実です。これらを混同すると復旧や監査の信頼性が損なわれます。

DevCrewのローカル・オフライン実験では、実際のランタイム結果を実行試行の識別子と関連付け、デスクトップ再起動後に同一結果を読み戻す検証を行いました。同時に、異なるリビジョンの成功結果を最終候補の成功として扱わず、失敗も残す重要性が明確になりました。[ケーススタディ](case-study.md)に証拠と制約を記載しています。

### 今後の方向性

チーム共有基盤、サーバー側のメンバーシップと権限管理、イベント再生、再接続、プロジェクト横断の影響分析が今後の課題です。これらはリリース済み機能ではありません。[ロードマップ](roadmap.md)に当初のPhase 2の受入範囲を整理しています。

長期的には、モデルを変更しても工程知識や判断履歴を保持し、その知識を専門的な小規模モデルに活用できるかを探求します。蒸留の成果を実証したという主張ではありません。

DevCrewは、AIによるコーディングを超え、統制されたエンジニアリングシステムを構築するための実験です。
