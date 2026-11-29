# Orihime 公開記録（2026-11-29）

公開URL: https://df7vyg7vsoo4d.cloudfront.net/

## 反映内容

- 独立したCloudFrontと非公開S3からOrihimeフロントエンドを配信。
- /api と /api/* は既存の app.lyra-editor.com へHTTPSで転送。APIの全キャッシュTTLは0。
- Cognitoの既存clientに、仮URLと独自ドメイン用のcallback/sign-out URLを追加。既存URLと他の設定を維持。
- 通常版の配信先、ECS、DB、ワーカー、バックエンドのコードと秘密情報は変更していない。

## 確認結果

- CloudFormation: CREATE_COMPLETE、CloudFront: Deployed。
- 公開URLのHTML、認証callback用のSPA、JS/CSS: HTTP 200。
- Cognito authorize: ログイン画面へのHTTP 302。認証完了と実生成は、利用者のログイン情報がないため未検証。
- 未認証の制作APIとcapabilities: JSONのHTTP 401。SPAのHTMLへ置き換わらず、Ageヘッダーも付かない。
- 対象単体テスト11件、Web lint、TypeScript検査、本番用ビルド、模擬APIのブラウザテスト3件: 成功。
- 物理プリンタとスマホ実機は未検証。10分以内の生成は未計測。

## 公開時の制約

既存APIの EPISODE_EXPORT_ENABLED=false のため、スマホ受取QRは公開ビルドで準備中とした。端末内の漫画PDF保存・A4両面印刷は維持する。既存APIのPDF出力・キュー・保存先・ワーカー・スキーマの検証を終えてからQRを有効にする。

独自ドメイン orihime.lyra-editor.com はCloudflare DNSの操作待ち。Route 53のゾーンは権威DNSではない。仮URLは独自ドメイン用の証明書を待たずに利用できる。ACMのDNS検証とCloudflareのCNAME追加後に同じスタックへ独自ドメインを接続する。

## 公開ビルド設定

ORIHIME_PUBLIC_ORIGIN=https://df7vyg7vsoo4d.cloudfront.net
ORIHIME_API_BASE_URL=（空文字、同一ホスト）
ORIHIME_QR_ENABLED=false

配備手順: docs/orihime-deployment.md

## 既存生成サービスの起動障害

公開確認時に、既存の生成workerが稼働0台で、ECRに存在しないイメージを参照して起動できないことを確認した。これは今回のフロント配備で変更した設定ではない。現状は漫画生成が進まないため、既存本番workerの復旧が必要。稼働中APIと同じ有効なイメージへ参照先だけを更新する復旧案を準備した。既存本番設定の変更を伴うため、ユーザーの判断待ち。QR用exportの有効化やDB migrationはこの復旧案に含めない。
