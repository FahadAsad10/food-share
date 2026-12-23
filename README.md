# Food Share

Give away food you won't get through, to people who live nearby.

Half a lasagne, a bag of bread from the bakery at closing time, the yoghurts you bought before a trip.
Italian households still throw away about 554 grams of food per person every week
([Waste Watcher, "Il caso Italia 2026"](https://tg24.sky.it/economia/2026/02/03/spreco-alimentare-italia-dati)).
A lot of that is perfectly good on the day it's thrown out. Food Share is a small, local board for that day:
post what you have, neighbours say they'll take a portion, and they get the pickup details.
Posts disappear when the food would.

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

## How it runs on AWS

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

## Deploy it

Open **CloudShell** in the AWS console and run:

```bash
git clone https://github.com/FahadAsad10/food-share && cd food-share
bash scripts/deploy.sh you@example.com   # the email is optional, for error alarms
```

To skip photo checks (Rekognition) pass `--parameter-overrides Moderation=off` to `sam deploy`.
To remove everything: `sam delete --stack-name food-share` (empty the photo bucket first).

## Run it locally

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
```

## License

MIT
