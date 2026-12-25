# Food Share

Give away food you won't get through, to people who live nearby.

Half a lasagne, a bag of bread from the bakery at closing time, the yoghurts you bought before a trip.
Italian households still throw away about 554 grams of food per person every week
([Waste Watcher, "Il caso Italia 2026"](https://tg24.sky.it/economia/2026/02/03/spreco-alimentare-italia-dati)).
A lot of that is perfectly good on the day it's thrown out. Food Share is a small, local board for that day:
post what you have, neighbours say they'll take a portion, and they get the pickup details.
Posts disappear when the food would.

**Live:** https://food-share.m-fahadasadshaikh.workers.dev (runs on Cloudflare Workers' free plan)

**Try the demo:** https://fahadasad10.github.io/food-share/ (made-up posts around Ancona, kept in your browser)

![What's near me](docs/near-me.png)

## What it does

- **See what's near you.** Share your location or pick a city, then choose 1, 3 or 5 km.
  Closest first; posts that are all taken drop to the bottom.
- **Portions, not whole posts.** "6 yoghurts" can go to six different people. The count goes down as people
  take one and back up if they cancel, or if the giver marks them as a no-show.
- **Your address stays private.** Everyone sees the area name and a distance. The pickup details (street,
  bell, times) are shown only to people who took a portion. Locations are rounded to about 1 km.
- **Photos are checked before anyone sees them.** Amazon Rekognition looks at each upload and deletes
  anything explicit or violent. Until it says yes, the post shows "checking".
- **Nothing lingers.** A post can last at most 72 hours. It disappears an hour after its pickup deadline,
  and its photo is deleted a few days later by an S3 lifecycle rule.
- No accounts. The person posting and each person taking food get a private key, kept on their phone.

| Taking a portion | Posting food |
|---|---|
| ![](docs/taken.png) | ![](docs/give.png) |

## Run it for free on Cloudflare

There are two versions in this repository: the original for AWS (Python, `src/`, `template.yaml`) and a port for [Cloudflare Workers](https://developers.cloudflare.com/workers/) (TypeScript, `cloudflare/`), whose free plan needs no card. Both serve the same page from `src/*/static/`.

Everything is one Worker:

```
browser ──> Worker: page (static files) + JSON API ──> D1 (SQLite): posts, claims, daily limits
                         └─> Workers KV: photos, each set to expire an hour after its pickup time
Cron Trigger, daily ──> same Worker: removes posts whose pickup time has passed
```

- Posts are stored with their geohash cell; "near me" reads the nine cells around you and sorts by distance,
  as in the AWS version.
- A claim is one `UPDATE ... WHERE left_n > 0 AND until > now RETURNING`, so the last portion can't go twice.
- The difference from AWS: there is no automatic photo check. Amazon Rekognition only exists on AWS and
  Cloudflare's file storage needs a card, so on Cloudflare photos are shown as uploaded (JPEG only, up to 2 MB).

### Deploy it on Cloudflare

1. Make a free Cloudflare account at [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up) and open
   **Workers & Pages** once, so it gives you a `workers.dev` address.
2. Create an API token: **My Profile > API Tokens > Create Token**, template **Edit Cloudflare Workers**,
   and add the permission **Account > D1 > Edit**.
3. In this repository on GitHub: **Settings > Secrets and variables > Actions > New repository secret**,
   name `CLOUDFLARE_API_TOKEN`, paste the token.
4. Run **Actions > Deploy to Cloudflare > Run workflow**. The first run creates the database and the photo store.
   The run's summary shows the app's address.

Or from your own machine: `cd cloudflare && npm ci && npx wrangler login && npx wrangler deploy`.

### Test it

```bash
cd cloudflare && npm ci
npx vitest run        # 19 tests against a SQLite stand-in for D1
node test/smoke.mjs   # starts wrangler dev (the real Workers runtime) and drives it over HTTP
```

## The AWS version

```
browser ──> API Gateway (HTTP API) ──> Lambda (page + JSON API) ──> DynamoDB
   │                                          │                     geohash index, TTL
   │   presigned POST, max 2 MB               └─> presigned upload URL
   └──────────────────────────────────> S3 (private, encrypted, 4-day lifecycle)
                                              │ ObjectCreated
                                              v
                                      Lambda ──> Rekognition DetectModerationLabels
                                              └─> photo ok, or deleted
```

Things I had to get right:

- **"Near me" without a geo database.** Each post stores the
  [geohash](https://en.wikipedia.org/wiki/Geohash) of its (rounded) location, 5 characters, about 5 km
  across. A DynamoDB index on that cell plus the pickup deadline answers "posts near me that haven't
  expired" with nine small queries (my cell and the eight around it), then exact distances in Lambda.
  The geohash code is about 60 lines in `geo.py`, tested against the reference value.
- **Two people can't take the last portion.** Taking a portion is one DynamoDB transaction: decrement the
  count only if it's above zero and the deadline hasn't passed, and write the claim row. Either both happen
  or neither does.
- **Uploads skip the server.** The browser shrinks the photo to 1280 px and posts it straight to S3 with a
  presigned POST whose policy caps the size at 2 MB and the type at JPEG.
- **Spam guard.** At most 6 posts and 12 claims per IP address per day. The IP is stored only as a salted
  hash, in a row that deletes itself after two days.

## Deploy it on AWS

Open **CloudShell** in the AWS console and run:

```bash
git clone https://github.com/FahadAsad10/food-share && cd food-share
bash scripts/deploy.sh you@example.com   # the email is optional, for error alarms
```

To skip photo checks (Rekognition) pass `--parameter-overrides Moderation=off` to `sam deploy`.
To remove everything: `sam delete --stack-name food-share` (empty the photo bucket first).

## Run the AWS version locally

```bash
pip install -r requirements-dev.txt
python scripts/local.py     # http://localhost:8000, DynamoDB and S3 faked with moto
pytest -q                   # 20 tests: geohash, validation, claims, privacy, moderation
```

## Files

```
src/food_share/geo.py        geohash, neighbours, distance (no AWS)
src/food_share/posts.py      what a post may contain
src/food_share/store.py      DynamoDB transactions, S3 presigned URLs, spam guard
src/food_share/handler.py    HTTP routes
src/food_share/moderate.py   S3 upload -> Rekognition
src/food_share/static/       the page
template.yaml                everything on AWS, one SAM template
cloudflare/                  the same app as one Cloudflare Worker (TypeScript, D1, Cron Triggers)
```

## License

MIT
