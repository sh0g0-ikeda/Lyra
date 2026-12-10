# Orihime フロントエンドの公開手順

## 構成

既存LyraのAPIと認証を使い、Orihimeの静的ファイルを非公開S3と独立したCloudFrontから配信する。通常版のフロントエンド、ECS、DB、ワーカー、秘密情報は変更しない。

- 静的画面の拡張子なしURLだけをCloudFront Functionで index.html に振り分ける。
- /api と /api/* は既存の app.lyra-editor.com へHTTPSで転送する。Managed-CachingDisabled（全TTL=0）とManaged-AllViewerExceptHostHeaderで、認証ヘッダー・本文・クエリを引き継ぐ。APIの403/404をHTMLへ置き換えない。
- ブラウザは同一ホストのAPIを使う。バックエンドのCORS設定を変更しない。
- 現在の app.lyra-editor.com はCloudflareへ接続される。CloudFrontを別のCloudFrontの前へ重ねる構成にはしない。

公開は2026-11-29にユーザーが承認した。S3・CloudFrontの利用料金は発生し得る。独自ドメインの購入はしない。

## DNSの現状と公開順序

lyra-editor.com の権威DNSはCloudflare。AWS内のRoute 53ゾーンは公開DNSに使われていないため、そこへレコードを追加しても公開されない。テンプレートの CreateRoute53Records は標準で false にする。

まずCloudFrontが提供するHTTPSホストで公開する。独自ドメイン orihime.lyra-editor.com は、Cloudflareへ必要なレコードを追加できる段階で接続する。UseCustomDomain=false ではCloudFrontの標準証明書を使い、独自ドメイン用の証明書を待たない。

## 1. 新規配信環境

対象は ops/orihime-frontend.yaml、スタック名は orihime-frontend-prod、リージョンは us-east-1。AWSプロファイルは明示して実行する。

最初に cloudformation validate-template で検証し、cloudformation deploy で UseCustomDomain=false、CreateRoute53Records=false を指定する。新しいスタックだけを操作し、既存の配信環境は更新しない。

スタックのOutputsから FrontendUrl、FrontendBucketName、DistributionId を取得する。S3は公開アクセスを遮断し、対象CloudFrontのOACだけに読み取りを許可する。

## 2. Cognitoの戻り先

Orihime専用の公開Web Cognito client（`3m70i21ohh9nfg00oo36g2albl`）を使う。公開URLの /auth/callback をCallbackURLs、公開URL自体をLogoutURLsとして登録する。既存のURLを削除しない。describe-user-pool-clientの現在値から、update-user-pool-clientが受け付ける全設定を保持して更新する。認証方式・有効期限・Google設定を初期化しない。ClientSecretは設定・公開しない。既存Mobile clientは変更しない。

## 3. ビルドとアップロード

apps/web で ORIHIME_PUBLIC_ORIGIN を実際の公開URLに設定し、npm run build:orihime を実行する。成果物は apps/web/dist-orihime。専用client IDはbuild scriptに固定し、任意の環境変数で差し替えない。

API接続先は標準で空文字。別の接続先を ORIHIME_API_BASE_URL に指定する場合だけ、そのAPIでのCORS許可が必要になる。開発用の認証迂回は本番ビルドで無効にする。

画像・PDFの署名付きURLが別のS3ホストを使う場合は、確認済みの正確なホスト名を ORIHIME_EXPORT_HOSTS に指定する。許可対象にワイルドカードを使わない。

本番APIの EPISODE_EXPORT_ENABLED が無効な間は、スマホ受取QRを表示しない。ORIHIME_QR_ENABLED の標準値は false。既存APIのPDF出力、キュー、保存先、ワーカー、スキーマの準備を確認し、実機で受取を検証してから true で再ビルドする。端末内で作るPDFの保存・印刷は、このバックエンドの出力機能に依存しない。

生成されたファイルを今回のスタックのS3バケットだけへアップロードする。assets以下には長期キャッシュ、index.htmlにはno-cacheを設定する。アップロード後に対象DistributionIdのキャッシュを無効化する。過去のファイルを一括削除する操作は不要。

## 4. 公開確認

- HTTPSの / が200でOrihimeのHTMLを返す。
- /auth/callback が同じSPAのHTMLを返す。
- ビルドで参照するJS/CSSが200で取得できる。
- /api/work-bootstraps などの未認証要求がJSONの401を返す。HTMLに置き換わらず、API応答がキャッシュされない。
- Cognitoが公開URLへの戻り先を受け付ける。
- 既存 app.lyra-editor.com の /healthz が引き続き正常である。
- 展示用アカウントでログインし、生成と修正を確認する。認証情報のない環境では、この確認を実施済みとしない。

## 5. 独自ドメインの接続

us-east-1で orihime.lyra-editor.com 用ACM証明書を発行する。返されたDNS検証用CNAMEを、権威DNSであるCloudflareにDNS-onlyで追加する。証明書がISSUEDになったら、同じスタックを UseCustomDomain=true、ViewerCertificateArn=発行したARN、CreateRoute53Records=false で更新する。

Cloudflareに orihime → CloudFrontのDistributionDomainName のCNAMEをDNS-onlyで追加する。Cognitoのcallback/sign-outに独自ドメインのURLを追加し、ORIHIME_PUBLIC_ORIGINを独自ドメインへ変更して再ビルド・アップロードする。公開確認後に古い仮URLのcallbackを削除するか判断する。

## 会場での確認

会場PCでは展示用アカウントでログインし、全画面表示にする。印刷はA4・両面・長辺とじ・ヘッダー/フッターなし・倍率100%。用紙の向きと余白は使用するプリンタで確認する。

終了すると端末の制作情報と画面キャッシュが消える。サーバー上の話・画像の削除やアカウント内の権限分離はしない。ブラウザの開発者ツールや他サイトへの移動を制限する場合はOSのキオスク設定を使う。

QRを有効にした後はiOS SafariとAndroid Chromeでストア表示とPDF保存を確認する。OSによってダウンロード確認が表示される場合がある。リンクが短時間で失効するため、来場者の受取を確認してから終了する。

## 復旧

障害時はOrihimeの利用を止め、対象CloudFrontに前のビルドを戻す。既存の通常版の配信環境やECSは更新しない。新スタックを廃止する場合は、S3がRetainされることを確認し、必要な成果物を保全する。Cognitoへ追加したURLとCloudflareへ追加したDNSレコードは、利用終了を確認してから削除する。
