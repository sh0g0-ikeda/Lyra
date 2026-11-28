# Orihime フロントエンドの独立配備手順

対象ドメインは `orihime.lyra-editor.com` とする。この手順は、Orihime の静的フロントエンドだけを新しい S3 バケットと CloudFront に配備する。既存の `app.lyra-editor.com`、既存 CloudFront、ALB、ECS、RDS は変更しない。

`ops/orihime-frontend.yaml` は次のリソースを作成する。

- 非公開 S3 バケット。公開アクセスはすべて遮断し、CloudFront の OAC だけにオブジェクト読み取りを許可する。
- CloudFront ディストリビューション。HTTPS を強制し、SPA のルーティング用に S3 の 403 / 404 を `/index.html` に戻す。
- `orihime.lyra-editor.com` の Route 53 A / AAAA エイリアス。

CloudFront、S3、Route 53 の利用料金が発生する可能性がある。以下の「本番作成前の停止点」で明示的に承認されるまで、スタックを作成または更新してはならない。ドメインは購入しない。ACM 証明書の作成もこの手順の対象外であり、既存の `us-east-1` 証明書 ARN を渡す。

## 0. 必須の事前設定

この構成では、ブラウザが `https://app.lyra-editor.com` の API を直接呼び出す。新ホストからの API 呼び出しはクロスオリジンになるため、静的サイトだけを配備してもログイン後の操作は動作しない。次の二つを先に完了させる。

1. 既存 API の本番ランタイム設定 `CORS_ALLOWED_ORIGINS` に、既存の値を保持したまま `https://orihime.lyra-editor.com` を追加して再配備する。ワイルドカードは使用しない。
2. 既存 Cognito Web app client の許可リストに、次を追加する。
   - Callback URL: `https://orihime.lyra-editor.com/auth/callback`
   - Sign-out URL: `https://orihime.lyra-editor.com`

これらは既存の API / Cognito 設定を変更する作業であり、この CloudFormation テンプレートには含めない。完了が確認できない限り、公開配備を開始してはならない。アプリケーションのバックエンドコード変更は不要だが、上記の既存サービス設定変更は必要である。

## 1. 配備前の入力確認

AWS 認証後、次の値を確認する。証明書 ARN や AWS 認証情報、秘密値はリポジトリ・ビルド成果物・公開フロントエンドへ保存しない。

| 入力 | 要件 |
| --- | --- |
| `HostedZoneId` | `lyra-editor.com` を管理する Route 53 public hosted zone ID |
| `ViewerCertificateArn` | `us-east-1` にあり、発行済みで `orihime.lyra-editor.com` をカバーする ACM 証明書 ARN |
| `DomainName` | `orihime.lyra-editor.com` |
| `StackName` | 既存スタックと重複しない名前。例: `orihime-frontend-prod` |

テンプレートの構文だけを確認する。この操作はリソースを作成しない。

```powershell
aws cloudformation validate-template `
  --template-body file://ops/orihime-frontend.yaml `
  --region us-east-1
```

## 2. フロントエンドのビルド

別ホスト向けに、次の公開設定で `dist-orihime` を作成する。これらはブラウザに配布される値であり、シークレットを含めてはならない。

```powershell
npm --prefix apps/web ci
npm --prefix apps/web run build:orihime
```

成果物は `apps/web/dist-orihime` に作られる。`build:orihime` は展示用UIと本番の公開OAuth設定を有効にし、開発用の認証迂回を無効にする。通常の `build` は通常版Lyra向けのままである。

別のホスト名に変更するときは `ORIHIME_PUBLIC_ORIGIN`、API接続先を変更するときは `ORIHIME_API_BASE_URL` をビルド前に設定する。PDFの署名付きURLで使われるS3ホストが異なる場合は、確認済みの正確なホスト名をカンマ区切りで `ORIHIME_EXPORT_HOSTS` に指定する。ストアのリンクは既存モバイル版の公開URLを引き継ぐ。公開前に両ストアでアプリが利用可能なことを実機で確認する。

配備前に、`dist-orihime` に API キー、AWS 認証情報、CloudFront origin guard 値などの秘密が含まれないことを確認する。

## 3. 本番作成前の停止点

ここで停止する。以下は新しい S3、CloudFront、Route 53 レコードを作成し、費用が発生しうる操作である。実行前に、費用発生を伴う新規リソース作成を承認する。

実行する場合は、`<HOSTED_ZONE_ID>` と `<CERTIFICATE_ARN>` を確認済みの値で置き換える。

```powershell
$stack = 'orihime-frontend-prod'
aws cloudformation deploy `
  --stack-name $stack `
  --template-file ops/orihime-frontend.yaml `
  --parameter-overrides `
    DomainName=orihime.lyra-editor.com `
    HostedZoneId=<HOSTED_ZONE_ID> `
    ViewerCertificateArn=<CERTIFICATE_ARN> `
    PriceClass=PriceClass_100 `
  --region us-east-1
```

CloudFront の作成完了後に、出力値を取得する。

```powershell
$outputs = aws cloudformation describe-stacks --stack-name $stack --region us-east-1 --query 'Stacks[0].Outputs' --output json | ConvertFrom-Json
$bucket = ($outputs | Where-Object OutputKey -eq 'FrontendBucketName').OutputValue
$distributionId = ($outputs | Where-Object OutputKey -eq 'DistributionId').OutputValue
```

## 4. 静的成果物の配備とキャッシュ無効化

この `sync --delete` は、新しく作成した `$bucket` 内だけで、今回のビルドに存在しない古い静的ファイルを削除する。既存の本番バケットや `app.lyra-editor.com` の配備先には使用しない。

```powershell
aws s3 sync apps/web/dist-orihime "s3://$bucket/" --delete --only-show-errors
aws cloudfront create-invalidation --distribution-id $distributionId --paths '/*' --region us-east-1
```

確認項目は次のとおり。

- `https://orihime.lyra-editor.com/` が HTTPS で表示される。
- 未認証状態から Cognito ログインを開始し、`/auth/callback` に正常に戻る。
- ログイン後の API 呼び出しに CORS エラーがない。
- 直接 URL で SPA ルートを開いても画面が表示される。
- `https://app.lyra-editor.com/` のログイン、API、画面表示が従来どおりである。

会場PCでは展示用アカウントでログインし、ブラウザを全画面表示にする。印刷設定はA4・両面・長辺とじ・ヘッダー/フッターなし・倍率100%を選ぶ。物理プリンタによる余白と給紙方向の確認は会場の機器で行う。スマホのQR受取ではiOS SafariとAndroid Chromeの両方で、ストア表示とPDF保存を確認する。OSによってダウンロード確認が表示される場合がある。

`終了` は端末の制作情報と画面キャッシュを消す。話や画像の削除、展示アカウント内の権限分離は行わない。一般画面へのリンクは表示されないが、ブラウザの開発者ツールや通常版Lyraへのアクセスを制限する機能ではない。会場端末はOSのキオスク設定などで別サイトへの移動を制限する。

QRは既存APIが返す短命の署名付きPDF URLを使う。期限切れの場合は制作画面でQRを作り直す。展示端末で `終了` した後は作り直せないので、来場者の受取完了を確認してから終了する。

## ロールバック

障害時は、まず `orihime.lyra-editor.com` の利用を停止し、既存の `app.lyra-editor.com` へ誘導する。既存本番スタック、既存 CloudFront、ALB、ECS、RDS は変更しない。

新スタックだけを削除する場合、テンプレートは静的成果物の保全のため S3 バケットを `Retain` する。削除前に必要な監査・復旧用の成果物を退避する。バケットも廃止する決定があるときだけ、対象が `$bucket` であることを確認してから空にし、スタック削除後にバケットを削除する。

```powershell
aws cloudformation delete-stack --stack-name orihime-frontend-prod --region us-east-1
aws cloudformation wait stack-delete-complete --stack-name orihime-frontend-prod --region us-east-1
```

CloudFront の削除完了には時間がかかる。Route 53 の新規 A / AAAA エイリアスはこの新スタックとともに削除される。Cognito callback / sign-out URL と API CORS 許可 origin は、他の利用者がないことを確認してから別途削除する。これらを残しても、既存 `app.lyra-editor.com` の動作は変わらない。
