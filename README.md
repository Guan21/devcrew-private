# DevCrew

**Beyond AI Coding. Toward Governed Autonomous Engineering.**

AI-native engineering control plane for human and AI agent teams.

[English](#english) | [日本語](#日本語) | [Development status](#development-status) | [Upstream / License](#upstream-and-license)

> **Development preview:** DevCrew is an experimental project under active development, built on the open-source Orca desktop workspace. The architecture below describes the intended system, not a claim of production readiness.

## Explore DevCrew / DevCrewを詳しく知る

| Resource / 資料 | What it covers / 内容 |
| --- | --- |
| [Technical article / 技術紹介](docs/devcrew/introducing-devcrew.md) | Why DevCrew exists, architecture decisions, harness, loops and governance |
| [Interactive architecture / 対話型アーキテクチャ](docs/devcrew/architecture.html) | Download the HTML and open it in a browser; bilingual animated concept simulation, not live product footage |
| [Roadmap / ロードマップ](docs/devcrew/roadmap.md) | Original 12-item scope, evidence boundaries and future direction |
| [Case study / ケーススタディ](docs/devcrew/case-study.md) | Recorded local experiments, failures and scoped acceptance |
| [Demo capture guide / デモ収録ガイド](docs/devcrew/demo.md) | Real recording plan; actual DevCrew GIF not yet published |

## English

### Why DevCrew?

AI coding agents such as Claude Code and Codex can perform increasingly complex engineering tasks. But running multiple agents does not automatically create an effective engineering team. Agents may lose context between sessions, duplicate work, introduce conflicting changes, or report completion without sufficient verification.

DevCrew explores a different question: **how can humans and AI agents work together as a reliable, continuously evolving engineering system?**

Rather than replacing coding agents, DevCrew aims to coordinate their work around project goals, structured state, explicit execution boundaries, and verifiable outcomes.

### Design principles

- **Project-aware:** organize work around projects, tasks, dependencies and impact, not just individual conversations.
- **Agent-agnostic:** separate engineering decisions and execution controls from individual agent providers.
- **Evidence-driven:** distinguish agent-reported completion from verified results and explicit acceptance.
- **Governed autonomy:** establish authorization, isolation, auditability and human approval boundaries.
- **Continuous learning:** retain engineering context, decisions, successful approaches and failure evidence across sessions.

### Target architecture

```mermaid
flowchart TD
    Human["Human / Engineering Team"] --> Desktop["Desktop Workspace"]
    Desktop --> Control["Engineering Control Plane"]
    Control <--> State["Shared Project State"]
    Control --> Harness["Agent Execution Harness"]
    State <--> Harness
    Harness <--> Runtime["Agent Runtime: Claude Code / Codex / other agents"]
    Runtime <--> Tools["Git / Worktree / Terminal / CI/CD / External Tools"]
    Tools -->|Execution results and evidence| Harness
    Harness -->|Verification and feedback| Control
```

| Layer | Responsibility |
| --- | --- |
| Desktop Workspace | Project views, agent workspaces and human review |
| Engineering Control Plane | Goals, task coordination, dependency management, policy and acceptance decisions |
| Shared Project State | Project, Task, Run, Agent, Evidence, Context and relationship data |
| Agent Execution Harness | Context contracts, execution isolation, permissions, verification and recovery |
| Agent Runtime | Provider-independent integration of coding agents |
| Integration Layer | Access to engineering tools and collection of real execution evidence |

### From orchestration to engineering loops

DevCrew is designed around three complementary engineering disciplines.

- **Harness Engineering:** define how agents receive context, execute within authorized boundaries and produce observable results.
- **Loop Engineering:** use execution evidence to verify, repair, replan or accept work.
- **AI Governance:** determine what can be automated, what must be audited and when a human decision is required.

```mermaid
flowchart LR
    Goal["Goal"] --> Plan["Plan"]
    Plan --> Execute["Execute"]
    Execute --> Verify["Verify"]
    Verify --> Gate{"Acceptance gate"}
    Gate -->|Failed| Repair["Repair / Replan"]
    Repair --> Execute
    Gate -->|Approval required| Human["Human decision"]
    Human -->|Rework| Repair
    Human -->|Approved| Accept["Accept"]
    Gate -->|Policy allows| Accept
    Accept --> Learn["Evidence / Learning"]
    Learn -.-> Plan
```

An agent's completion statement is not sufficient evidence of completion. Acceptance should be tied to explicit criteria, observed changes, test results, the relevant source revision and independent or human review when required.

DevCrew's own development is also an experiment in applying these principles to a real software project. Its longer-term research direction includes preserving engineering knowledge across model changes and exploring whether specialized, smaller models can benefit from accumulated knowledge and decisions.

## 日本語

### DevCrewとは

DevCrewは、人間と複数のAIエージェントが協働するソフトウェア開発のための、AIネイティブなエンジニアリング・コントロールプレーンを目指す開発中のプロジェクトです。オープンソースのOrcaをデスクトップ作業環境の基盤としています。

Claude CodeやCodexなどのAIコーディングエージェントは、複雑な開発タスクを実行できるようになっています。しかし、複数のエージェントを並列実行するだけでは、信頼できる開発チームになるとは限りません。セッション間のコンテキストの断絶、作業の重複、変更の競合、検証を伴わない完了報告といった課題が残ります。

DevCrewが取り組むのは、**個々のAIエージェントを、共通の目標・状態・ルール・検証基準を持つ一つのエンジニアリングシステムとして機能させること**です。

### 設計思想

- **プロジェクト中心（Project-aware）：** 会話単位ではなく、プロジェクト、タスク、依存関係、変更影響を中心に開発を管理する。
- **エージェント非依存（Agent-agnostic）：** 工程管理・実行制御を個別のモデルやエージェントから分離する。
- **証拠に基づく開発（Evidence-driven）：** エージェントの完了報告と、検証済みの成果・受入判断を区別する。
- **統制された自律性（Governed autonomy）：** 権限、実行環境の分離、監査、人間による承認の境界を明確にする。
- **継続的な学習（Continuous learning）：** コンテキスト、設計判断、成功事例、失敗の証拠をセッションを越えて蓄積する。

### 目標アーキテクチャ

上記のアーキテクチャ図は、以下の6つのレイヤーで構成されます。

| レイヤー | 主な役割 |
| --- | --- |
| Desktop Workspace | プロジェクトの可視化、エージェントの作業環境、人間によるレビュー |
| Engineering Control Plane | 目標管理、タスク調整、依存関係、ガバナンス、受入判断 |
| Shared Project State | Project・Task・Run・Agent・Evidence・Contextと関連情報の管理 |
| Agent Execution Harness | コンテキスト契約、実行環境の分離、権限制御、検証、復旧 |
| Agent Runtime | Claude Code、Codexなどのエージェントとの接続 |
| Integration Layer | Git、Worktree、Terminal、CI/CDなどとの連携および実行証拠の収集 |

### 3つのエンジニアリング領域

**Harness Engineering** は、エージェントが適切なコンテキストを受け取り、許可された範囲内で実行し、検証可能な結果を残すための実行基盤を設計します。

**Loop Engineering** は、目標設定、計画、実行、検証、修正、受入、学習を継続的なフィードバックループとして構成します。

**AI Governance** は、自動実行を許可する範囲、監査が必要な操作、人間の承認が必要な判断を明確にします。

エージェントが「完了した」と報告するだけでは、タスクの受入条件を満たしたことにはなりません。実際の変更、テスト結果、対象のソースリビジョン、受入基準との整合性、必要に応じた独立レビューを確認することが重要です。

DevCrew自身の開発も、こうした考え方を実際のソフトウェア開発に適用する実験の一つです。将来的には、モデルが変わっても工程の知識や判断履歴を保持し、蓄積された知識をより小規模で専門的なモデルに活用する方法も探求します。

## Development status

**Phase 2 — 4 of 12 original items accepted as of December 7, 2026**, within explicitly defined acceptance scopes.

| Area | Status |
| --- | --- |
| Native schema, graph and impact patch | Accepted within defined scope |
| Unified candidate and combined validation | Accepted within defined scope |
| Native Run / Task / Agent linkage | Accepted for bounded personal, local offline scope; some final-revision scenarios remain unverified |
| Context contract and safe export bridge | Accepted within defined offline scope |
| Authorized source access, real cross-project data, shared backend, membership/RBAC, structured events, realtime synchronization and dependency warnings | Not yet accepted as complete |
| Final integration, security, end-to-end and release acceptance | Open |

Phase acceptance is not equivalent to installed-app or production release acceptance. The target architecture includes capabilities that are still under development. No production readiness, current installer availability or fully autonomous execution is claimed.

**開発状況：** 2026年12月7日時点でPhase 2の全12項目中4項目が、明示された範囲で受入済みです。一部は個人利用・ローカル・オフラインに限定されており、チーム向け共有基盤、権限管理、リアルタイム同期、最終的な統合・セキュリティ・リリース検証などは未完了です。製品版としての受入完了を意味するものではありません。

- [Phase 2 tracking and original acceptance scope](https://github.com/Guan21/devcrew-private/issues/12)
- [Recorded Phase 2 acceptance decision](https://github.com/Guan21/devcrew-private/issues/12#issuecomment-7482476114)

## Upstream and license

DevCrew builds on [Orca by stablyai](https://github.com/stablyai/orca), an open-source multi-agent desktop workspace. Orca's existing features, documentation and releases belong to the upstream project and should not be interpreted as DevCrew-specific implementation or release evidence.

- [Upstream Orca documentation](https://www.onorca.dev/docs)
- [License](LICENSE) — MIT

Orcaを開発・公開しているstablyaiおよびコントリビューターの皆様に感謝します。
