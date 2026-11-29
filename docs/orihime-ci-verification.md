# Orihime の検証設定

バックエンドの NodeNext 型検査に追加した Orihime のブラウザ用テストが入り、Web のモジュール解決と衝突して CI が失敗した。対象の3テストはバックエンドから除外し、代わりに Web ビルドが参照する専用 TypeScript project で厳密に検査する。既存の他のテストの検査範囲は変更しない。

Storage の型はワークフローが使う getItem / setItem / removeItem に限定する。実際の sessionStorage を使用する動作は変えない。SSR helper の相対 import には .js を付ける。

通常の Lyra と Orihime は起動時の設定が異なるため、ブラウザテストをそれぞれの Playwright 設定で実行する。CI には Orihime 用の5ケースを実行するステップを追加し、通常の設定からは同じ spec を除外する。検証を省略するための除外ではない。

ローカル検査は実行環境に起因する外部テレメトリ送信の自動承認拒否があるため、再試行せず GitHub CI で確認する。本変更は認証・認可、API、DB、クレジット、生成や確定の処理を変更しない。

