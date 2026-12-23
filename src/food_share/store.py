"""DynamoDB and S3.

PK              SK          what
POST#<id>       META        the post; GSI1PK = CELL#<geohash5>, GSI1SK = pickup deadline
POST#<id>       CLAIM#<k>   one person who said "I'll take one"
RATE#<ip>#<day> COUNT       how many posts/claims an address made today (spam guard)
Every row carries expires_at (DynamoDB TTL). Posts vanish an hour after their pickup deadline.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import time
from datetime import UTC, datetime

import boto3
from boto3.dynamodb.conditions import Key
from botocore.config import Config
from botocore.exceptions import ClientError

from . import geo
from .http import Invalid

PHOTO_MAX_BYTES = 2_000_000
LIMITS = {"post": 6, "claim": 12}


def table():
    return boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])


def s3():
    # Regional endpoint: a brand-new bucket can answer the global one with a redirect,
    # which a browser upload can't follow.
    region = boto3.session.Session().region_name
    return boto3.client(
        "s3",
        endpoint_url=f"https://s3.{region}.amazonaws.com",
        config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}),
    )


def _hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def key_ok(stored: str | None, key: str | None) -> bool:
    return bool(stored and key) and hmac.compare_digest(stored, _hash(key))


def _cond_failed(err: ClientError) -> bool:
    return err.response["Error"]["Code"] in (
        "ConditionalCheckFailedException",
        "TransactionCanceledException",
    )


def rate_limit(ip: str, action: str) -> None:
    """At most LIMITS[action] per IP per day. The IP is stored only as a salted hash."""
    if not ip:
        return
    day = datetime.now(UTC).strftime("%Y-%m-%d")
    salt = os.environ.get("TABLE_NAME", "")
    who = hashlib.sha256(f"{salt}:{ip}".encode()).hexdigest()[:20]
    try:
        table().update_item(
            Key={"PK": f"RATE#{who}#{day}", "SK": action},
            UpdateExpression="ADD n :one SET expires_at = :x",
            ConditionExpression="attribute_not_exists(n) OR n < :max",
            ExpressionAttributeValues={
                ":one": 1,
                ":max": LIMITS[action],
                ":x": int(time.time()) + 2 * 86400,
            },
        )
    except ClientError as err:
        if _cond_failed(err):
            raise Invalid("That's a lot for one day. Try again tomorrow.") from err
        raise


def create_post(post: dict, lat: float, lng: float, with_photo: bool) -> tuple[str, str]:
    post_id = secrets.token_urlsafe(8)
    key = secrets.token_urlsafe(20)
    lat, lng = geo.blur(lat), geo.blur(lng)
    until = post["until"]
    item = {
        "PK": f"POST#{post_id}",
        "SK": "META",
        **{k: v for k, v in post.items() if k != "until"},
        "until": until.isoformat(timespec="minutes"),
        "left": post["portions"],
        "lat": str(lat),
        "lng": str(lng),
        "cell": geo.encode(lat, lng),
        "GSI1PK": f"CELL#{geo.encode(lat, lng)}",
        "GSI1SK": until.isoformat(timespec="minutes"),
        "photo": "uploading" if with_photo else "none",
        "giver_hash": _hash(key),
        "created": int(time.time()),
        "expires_at": int(until.timestamp()) + 3600,
    }
    table().put_item(Item=item, ConditionExpression="attribute_not_exists(PK)")
    return post_id, key


def photo_upload(post_id: str) -> dict:
    """A presigned POST: the browser sends the photo straight to S3, size-capped by S3 itself."""
    return s3().generate_presigned_post(
        Bucket=os.environ["PHOTO_BUCKET"],
        Key=f"photos/{post_id}.jpg",
        Fields={"Content-Type": "image/jpeg"},
        Conditions=[
            {"Content-Type": "image/jpeg"},
            ["content-length-range", 1000, PHOTO_MAX_BYTES],
        ],
        ExpiresIn=600,
    )


def photo_url(post_id: str) -> str:
    return s3().generate_presigned_url(
        "get_object",
        Params={"Bucket": os.environ["PHOTO_BUCKET"], "Key": f"photos/{post_id}.jpg"},
        ExpiresIn=3600,
    )


def set_photo(post_id: str, state: str) -> None:
    try:
        table().update_item(
            Key={"PK": f"POST#{post_id}", "SK": "META"},
            UpdateExpression="SET photo = :s",
            ConditionExpression="attribute_exists(PK)",
            ExpressionAttributeValues={":s": state},
        )
    except ClientError as err:
        if not _cond_failed(err):
            raise


def get_post(post_id: str) -> dict | None:
    return table().get_item(Key={"PK": f"POST#{post_id}", "SK": "META"}).get("Item")


def nearby(lat: float, lng: float, radius_km: float) -> list[dict]:
    now = datetime.now(UTC).isoformat(timespec="minutes")
    rows = []
    for cell in geo.around(lat, lng):
        res = table().query(
            IndexName="GSI1",
            KeyConditionExpression=Key("GSI1PK").eq(f"CELL#{cell}") & Key("GSI1SK").gt(now),
        )
        rows += res["Items"]
    out = []
    for r in rows:
        km = geo.km_between(lat, lng, float(r["lat"]), float(r["lng"]))
        if km <= radius_km:
            r["km"] = km
            out.append(r)
    out.sort(key=lambda r: (int(r["left"]) == 0, r["km"]))
    return out


def claims(post_id: str) -> list[dict]:
    res = table().query(
        KeyConditionExpression=Key("PK").eq(f"POST#{post_id}") & Key("SK").begins_with("CLAIM#")
    )
    return res["Items"]


def claim(post_id: str, name: str) -> str:
    """Take one portion. One transaction: the portion count only goes down if there is
    one left and the deadline hasn't passed, and the claim row is written with it."""
    key = secrets.token_urlsafe(16)
    now = datetime.now(UTC).isoformat(timespec="minutes")
    post = get_post(post_id)
    if not post:
        raise LookupError
    try:
        boto3.client("dynamodb").transact_write_items(
            TransactItems=[
                {
                    "Update": {
                        "TableName": os.environ["TABLE_NAME"],
                        "Key": {"PK": {"S": f"POST#{post_id}"}, "SK": {"S": "META"}},
                        "UpdateExpression": "SET #l = #l - :one",
                        "ConditionExpression": "#l > :zero AND #u > :now",
                        "ExpressionAttributeNames": {"#l": "left", "#u": "until"},
                        "ExpressionAttributeValues": {
                            ":one": {"N": "1"},
                            ":zero": {"N": "0"},
                            ":now": {"S": now},
                        },
                    }
                },
                {
                    "Put": {
                        "TableName": os.environ["TABLE_NAME"],
                        "Item": {
                            "PK": {"S": f"POST#{post_id}"},
                            "SK": {"S": f"CLAIM#{_hash(key)[:16]}"},
                            "name": {"S": name},
                            "key_hash": {"S": _hash(key)},
                            "at": {
                                "N": str(time.time_ns() // 1_000_000)
                            },  # ms, keeps order within a second
                            "expires_at": {"N": str(int(post["expires_at"]))},
                        },
                    }
                },
            ]
        )
    except ClientError as err:
        if _cond_failed(err):
            raise Invalid("Sorry, it's all gone (or the pickup time has passed)") from err
        raise
    return key


def find_claim(post_id: str, key: str | None) -> dict | None:
    if not key:
        return None
    row = (
        table()
        .get_item(Key={"PK": f"POST#{post_id}", "SK": f"CLAIM#{_hash(key)[:16]}"})
        .get("Item")
    )
    return row if row and key_ok(row["key_hash"], key) else None


def release(post_id: str, claim_sk: str) -> None:
    """Give a portion back (the person cancelled, or didn't turn up)."""
    try:
        boto3.client("dynamodb").transact_write_items(
            TransactItems=[
                {
                    "Delete": {
                        "TableName": os.environ["TABLE_NAME"],
                        "Key": {"PK": {"S": f"POST#{post_id}"}, "SK": {"S": claim_sk}},
                        "ConditionExpression": "attribute_exists(SK)",
                    }
                },
                {
                    "Update": {
                        "TableName": os.environ["TABLE_NAME"],
                        "Key": {"PK": {"S": f"POST#{post_id}"}, "SK": {"S": "META"}},
                        "UpdateExpression": "SET #l = #l + :one",
                        "ExpressionAttributeNames": {"#l": "left"},
                        "ExpressionAttributeValues": {":one": {"N": "1"}},
                    }
                },
            ]
        )
    except ClientError as err:
        if not _cond_failed(err):
            raise


def delete_post(post_id: str) -> None:
    t = table()
    rows = t.query(KeyConditionExpression=Key("PK").eq(f"POST#{post_id}"))["Items"]
    with t.batch_writer() as batch:
        for r in rows:
            batch.delete_item(Key={"PK": r["PK"], "SK": r["SK"]})
    if os.environ.get("PHOTO_BUCKET"):
        s3().delete_object(Bucket=os.environ["PHOTO_BUCKET"], Key=f"photos/{post_id}.jpg")
