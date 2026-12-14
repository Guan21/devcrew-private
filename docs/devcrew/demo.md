# Demo capture guide / デモ収録ガイド

[Back to README](../../README.md)

**Real product demo: not yet published / 実製品デモ：未公開**

The [interactive architecture](architecture.html) is an explicitly simulated diagram, not application footage. A real DevCrew recording must be taken from a verified local build. No Orca upstream screenshot or generated mock UI should be presented as DevCrew implementation evidence.

対話型アーキテクチャ図は概念図であり、実製品の録画ではありません。実デモは確認済みのローカルビルドから収録し、Orcaの既存画像や生成されたUIをDevCrewの実装証拠として使用しません。

## Suggested recording / 推奨収録（45–60 seconds）

| Time | Scene / シーン | Evidence boundary / 証拠 |
|---|---|---|
| 0–8s | Show DevCrew build identity and a non-sensitive local project / ビルド情報とサンプルプロジェクト | Record exact revision and source-built vs installed |
| 8–18s | Show available project/workspace/session UI / プロジェクト・ワークスペース・セッション | Only record controls present in that build |
| 18–35s | Start an authorized local task and observe its actual result / 許可されたローカルタスクと実結果 | If it fails, show the failure; do not substitute another attempt |
| 35–48s | Reopen and inspect the same stored result if supported / 同じ保存結果を再読込 | Same attempt and revision |
| 48–60s | Show acceptance boundary and limitations / 受入範囲・制約 | Label partial or unverified functions |

Capture a real screen recording at 1280×720 or higher, redact credentials, paths and private repository contents, and export an optimized GIF plus an optional MP4. Include revision, environment, date and result in the caption. Publish only after reviewing the footage. Do not trigger Actions or enable a new production feature to make the demo.

実際の画面を録画し、認証情報・パス・非公開データを除去してください。リビジョン、環境、日付、結果を明記し、レビュー後に公開します。デモのためにActionsを起動したり本番機能を有効化したりしないでください。
