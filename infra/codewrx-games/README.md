# codewrx.games — the hosting service for shared games

codewrx.games is a hosting service of its own, the way Netlify and Vercel are: it lives in **its own AWS
account** with its own bill. When someone shares a game, the App Builder sends the finished build here once.
After that, players load the game straight from CloudFront; no player ever reaches the App Builder.

`template.yaml` describes the whole service. Creating it makes, in `us-east-1`:

| What | Why |
|---|---|
| A private S3 bucket | Holds every game under `builds/<shareId>/` and the not-found page under `errors/`. Nobody can read it directly. It is **kept** if the service is deleted, so games are never lost by accident. |
| A certificate for `*.codewrx.games` | HTTPS for every game's address. Free. |
| A CloudFront distribution for `*.codewrx.games` | Serves the games worldwide. Only the wildcard: the bare domain and `www` stay with the marketing site at Vercel. |
| A small CloudFront Function | Turns `arcade-racer-k7m2p9qx4nrt.codewrx.games/…` into that game's files in the bucket. |
| The user `codewrx-games-publisher` | The App Builder's only way in: it may read, write and delete under `builds/`, and clear this distribution's cache. Nothing else. |
| A monthly budget | Emails you at 50%, 80% and 100% of the amount you choose (default $50). |

Follow the steps in order, from this folder's parent (`AgentWorkspace/`). Each step is one command or one
screen. You need the [AWS CLI v2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html)
installed.

---

## 1. Make the AWS account and protect it

**Costs nothing.**

1. Sign up at <https://portal.aws.amazon.com/billing/signup> with an email used for nothing else (for example
   `aws-games@…`). This is the **root user**: it can do anything, including close the account.
2. Sign in as root, open **Security credentials** (top-right menu), and **assign an MFA device**. Never create
   access keys for root.
3. Still as root, open **IAM → Users → Create user**, name it `codewrx-admin`, choose **Attach policies
   directly → AdministratorAccess**. Then open the user → **Security credentials → Create access key → Command
   Line Interface**. Keep the two values for the next command.
4. Give your computer that key, under its own profile so it never mixes with the App Builder's account:

```bash
aws configure --profile codewrx-games
```

Answer with the key id, the secret, `us-east-1`, and `json`. Every command below that acts on this account
says `--profile codewrx-games`. From now on use `codewrx-admin`, never root.

## 2. Create the service

**Costs nothing until games are shared** (see *What it costs* below). Put your email address in place of
`you@example.com`:

```bash
aws cloudformation create-stack --profile codewrx-games --region us-east-1 \
  --stack-name codewrx-games \
  --template-body file://infra/codewrx-games/template.yaml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameters ParameterKey=AlertEmail,ParameterValue=you@example.com
```

Optional: add `ParameterKey=MonthlyBudgetDollars,ParameterValue=100` to change the alert amount. The stack name
`codewrx-games` also names the publisher user (`codewrx-games-publisher`).

The stack now **waits for you**: the certificate is only issued once its DNS record exists (step 3).

## 3. Prove you own the domain (certificate record)

**Costs nothing.** About a minute after step 2, this prints the record the certificate needs:

```bash
aws cloudformation describe-stack-events --profile codewrx-games --region us-east-1 \
  --stack-name codewrx-games \
  --query "StackEvents[?LogicalResourceId=='GamesCertificate' && contains(ResourceStatusReason || '', 'DNS')].ResourceStatusReason" \
  --output text
```

It reads like `Content of DNS Record is: {Name: _3f1a….codewrx.games.,Type: CNAME,Value: _9c2b….acm-validations.aws.}`.
At **Porkbun → codewrx.games → DNS**, add:

| Type | Host | Answer |
|---|---|---|
| CNAME | the Name **without** `.codewrx.games.` (e.g. `_3f1a…`) | the Value **without** the last dot |

Leave this record in place forever: AWS uses it to renew the certificate every year.

Then wait for the stack to finish. The certificate usually takes 5–30 minutes, CloudFront another 5–15:

```bash
aws cloudformation wait stack-create-complete --profile codewrx-games --region us-east-1 --stack-name codewrx-games
```

If it times out, run it again. Then read the four outputs you need below:

```bash
aws cloudformation describe-stacks --profile codewrx-games --region us-east-1 --stack-name codewrx-games \
  --query "Stacks[0].Outputs" --output table
```

`BucketName`, `DistributionId`, `DnsTarget` (something like `d1abcd2efgh3ij.cloudfront.net`) and
`PublisherUserName`.

## 4. Point every game's address at CloudFront

**Costs nothing.** At **Porkbun → codewrx.games → DNS**, add one record:

| Type | Host | Answer |
|---|---|---|
| CNAME | `*` | the `DnsTarget` output |

Do **not** touch the bare domain (`codewrx.games`) or `www`: they are the marketing site at Vercel, and a more
specific record always wins over `*`. If Porkbun already has a `*` record (its parking page), edit that one
instead of adding a second.

## 5. Upload the not-found page

**Costs nothing.** Players see this page for a game that was taken offline or a mistyped address. Put the
`BucketName` output in place of `<BucketName>`:

```bash
aws s3 cp infra/codewrx-games/not-found.html s3://<BucketName>/errors/not-found.html --profile codewrx-games \
  --content-type 'text/html; charset=utf-8' --cache-control 'public, max-age=300'
```

## 6. Make the publisher's key

**Costs nothing.** The key is shown **once**; keep both values for step 7:

```bash
aws iam create-access-key --profile codewrx-games --user-name codewrx-games-publisher \
  --query "AccessKey.[AccessKeyId,SecretAccessKey]" --output text
```

The template deliberately never makes this key, so it never appears in CloudFormation's records.

## 7. Give the App Builder its settings

**Costs nothing** (SSM standard parameters are free). These run against the **App Builder's** AWS account, with
the profile you use for `DEPLOY.md`, so leave out `--profile codewrx-games`. Production is `/btk/prod/`; staging
uses `/btk/staging/`. The six settings:

| Setting | Value |
|---|---|
| `GAMES_S3_BUCKET` | the `BucketName` output |
| `GAMES_S3_REGION` | `us-east-1` |
| `GAMES_S3_ACCESS_KEY_ID` | the first value of step 6 |
| `GAMES_S3_SECRET_ACCESS_KEY` | the second value of step 6 |
| `GAMES_CLOUDFRONT_DISTRIBUTION_ID` | the `DistributionId` output |
| `SHARE_DOMAIN` | `codewrx.games` |

```bash
aws ssm put-parameter --name /btk/prod/GAMES_S3_BUCKET --type String --value '<BucketName>' --overwrite
aws ssm put-parameter --name /btk/prod/GAMES_S3_REGION --type String --value 'us-east-1' --overwrite
aws ssm put-parameter --name /btk/prod/GAMES_S3_ACCESS_KEY_ID --type SecureString --value '<key id>' --overwrite
aws ssm put-parameter --name /btk/prod/GAMES_S3_SECRET_ACCESS_KEY --type SecureString --value '<secret>' --overwrite
aws ssm put-parameter --name /btk/prod/GAMES_CLOUDFRONT_DISTRIBUTION_ID --type String --value '<DistributionId>' --overwrite
aws ssm put-parameter --name /btk/prod/SHARE_DOMAIN --type String --value 'codewrx.games' --overwrite
```

Add the six names to the container's `environment` in `DEPLOY.md` §2.3 and deploy the App Builder again; it
reads settings when it starts. **All five `GAMES_*` settings or none:** with some but not all of them the App
Builder refuses to start and its log names what is missing. These settings never fall back to the App Builder's
own `S3_BUCKET`; games and the App Builder's files stay in separate accounts.

To try the service from a development App Builder instead, put the same six lines in `AgentWorkspace/.env.local`
(`GAMES_S3_BUCKET=…` and so on) and restart `pnpm dev`.

## 8. Choose the CloudFront price plan

**Pay as you go** (the default, nothing to do): the first 1 TB of traffic and 10 million requests each month are
free, then about $0.085 per GB in the US (more in some other regions). S3 → CloudFront traffic is free.

**Flat-rate Pro**: $15 a month for 50 TB and 10 million requests, with no overage charge. Choose it in the console
under **CloudFront → your distribution → Pricing plan**. The service uses only AWS's ready-made cache and header
policies, which Pro allows. **Ask AWS Support first whether Pro accepts a wildcard address (`*.codewrx.games`)**;
the pricing pages do not say. If it does not, stay on pay as you go: the budget from step 2 emails you before the
bill surprises you.

## 9. Turn sharing on

**Costs nothing by itself.** Sharing is on by default, and **Share appears by itself once the five `GAMES_*`
settings are there.** If you turned it off earlier, turn it back on and deploy the App Builder again:

```bash
aws ssm put-parameter --name /btk/prod/ENABLE_PROJECT_SHARING --type String --value 'true' --overwrite
```

`GET /api/health` no longer says `codewrx.games is not set up`.

## 10. Check one game

**Costs a fraction of a cent.** Share a game from the App Builder and copy its link, then (with your link):

```bash
curl -sI https://arcade-racer-k7m2p9qx4nrt.codewrx.games/ | grep -iE '^(HTTP|x-cache|content-type)'
```

- `HTTP/2 200` and `content-type: text/html`: the game's page.
- Run it again: `x-cache: Hit from cloudfront` means the second visit came from CloudFront's copy.
- Open the link in a browser and play. Its large script should arrive with `content-encoding: gzip`
  (browser DevTools → Network).
- Take the game offline in the App Builder, wait a minute, and open the link again: *This game is no longer
  available.*

## 11. Turn sharing off again (when you need to)

**Costs nothing.** This hides Share in the App Builder; games already shared stay online:

```bash
aws ssm put-parameter --name /btk/prod/ENABLE_PROJECT_SHARING --type String --value 'false' --overwrite
```

Deploy the App Builder again for it to take effect.

---

## What it costs

| Item | Cost |
|---|---|
| Account, IAM user, certificate, DNS records | Free |
| Storage (S3) | About $0.023 per GB a month. 1,000 games of 20 MB is 20 GB: about $0.50 a month. |
| Traffic (CloudFront) | Pay as you go: 1 TB and 10 million requests free each month, then about $0.085 per GB in the US. Or flat-rate Pro: $15 a month (step 8). Games are stored gzip-compressed, which makes this much smaller. |
| The address function | 2 million runs a month free, then $0.10 per million. Every file a player loads is one run. |
| Clearing the cache after a takedown | 1,000 a month free, then $0.005 each. Updates clear nothing. |
| The budget alert | Free (the first two budgets of an account are free). |

## A second copy for staging

Run the same file again with another domain and another stack name. Give staging a domain of its own (never a
codewrx.ai subdomain), and use `/btk/staging/` in step 7:

```bash
aws cloudformation create-stack --profile codewrx-games --region us-east-1 \
  --stack-name codewrx-games-staging \
  --template-body file://infra/codewrx-games/template.yaml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameters ParameterKey=GamesDomain,ParameterValue=<staging-domain> ParameterKey=AlertEmail,ParameterValue=you@example.com
```

Then repeat steps 3–7 with `codewrx-games-staging`, its outputs, and the user `codewrx-games-staging-publisher`.
Its budget watches the whole account, like the first one: with both in one account, each alert counts both.

## Updating the service

After a change to `template.yaml`, update the stack in place (games are unaffected):

```bash
aws cloudformation deploy --profile codewrx-games --region us-east-1 --stack-name codewrx-games \
  --template-file infra/codewrx-games/template.yaml --capabilities CAPABILITY_NAMED_IAM
```

## If the service is deleted

```bash
aws cloudformation delete-stack --profile codewrx-games --region us-east-1 --stack-name codewrx-games
```

- **Every shared game's address stops working** at once: the `*` record points at a distribution that is gone.
  Remove the two Porkbun records.
- **Sharing fails in the App Builder**: the publisher user and its key are deleted. Remove the five `GAMES_*`
  settings and deploy again; the App Builder then starts with Deploy only and Share is not shown.
- **Taking a game offline no longer clears anything**, and Deploy to the user's own hosting keeps working.
- **The bucket and every game in it are kept** (and still cost storage). Creating the service again makes a
  *new*, empty bucket. To delete the old one for good:
  `aws s3 rb s3://<BucketName> --force --profile codewrx-games`.
