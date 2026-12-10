<h1 align="center">Awesome Runtime</h1>

<p align="center">
  <a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a> | <strong>日本語</strong> | <a href="README.de.md">Deutsch</a> | <a href="README.fr.md">Français</a> | <a href="README.es.md">Español</a> | <a href="README.ko.md">한국어</a>
</p>

Lexmount Runtime で作られたデモプロジェクト、自動化ワークフロー、実行可能なサンプルを集めたリポジトリです。

Lexmount Runtime はクラウド上で JavaScript を実行します。1 つのスクリプトでクラウドブラウザーの操作、API の呼び出し、データの永続化ができます。接続済みのクライアントを経由して、PC やサーバー上のファイルやツールも利用できます。 [Runtime の概要](https://browser.lexmount.com/docs/runtime)

## プロジェクト一覧

- [Dots Computer Use](projects/dots-computer-use/) — Runtime のクラウドブラウザー、ストレージ、リモートクライアントを利用する OAuth 対応の MCP サーバー。

## プロジェクトを紹介する

以下のようなプロジェクトを募集しています。

- **ブラウザー自動化** — Web ページの操作、データの抽出、スクリーンショットの撮影、PDF の生成。
- **データ処理と保存** — Web ページや API のデータを集約し、結果をデータベース、オブジェクトストレージ、KV ストレージに保存。
- **HTTP サービス** — Webhook、HTTP API、軽量な Web アプリのデプロイ。
- **リモートクライアント** — 接続したクライアント上のファイルの読み込み、既存プログラムの実行、クライアントから到達できるサービスへのアクセス。

リポジトリのトップページにあるプロジェクト一覧に項目を追加するプルリクエストを送ってください。このリポジトリで公開するコードは `projects/<project-name>/` に配置できます。別のリポジトリにある場合は、ソースコードに直接リンクできます。

プロジェクトの用途と、利用している Runtime の機能を 1 文で説明してください。プロジェクトのドキュメントには、実行手順、設定例、想定される出力、オンラインデモへのリンクを記載できます。

```markdown
- [プロジェクト名](projects/project-name/) — プロジェクトの用途と利用している Runtime の機能。
```

## 公式リソース

- [クイックスタート](https://browser.lexmount.com/docs/runtime/quickstart)
- [Runtime CLI のデプロイガイド](https://browser.lexmount.com/docs/runtime/cli)
- [Runtime の公式サンプル](https://browser.lexmount.com/docs/runtime/examples)
