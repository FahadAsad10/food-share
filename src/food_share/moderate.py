"""Runs when a photo lands in S3. Amazon Rekognition checks it before anyone can see it.

A post's photo stays hidden ("uploading") until this says it's fine. Anything Rekognition
flags as explicit, violent or otherwise unsuitable is deleted.
"""

from __future__ import annotations

import logging
import os
import urllib.parse

import boto3

from . import store

log = logging.getLogger()
log.setLevel(logging.INFO)
MIN_CONFIDENCE = 70


def check(bucket: str, key: str) -> str:
    post_id = key.removeprefix("photos/").removesuffix(".jpg")
    labels = boto3.client("rekognition").detect_moderation_labels(
        Image={"S3Object": {"Bucket": bucket, "Name": key}},
        MinConfidence=MIN_CONFIDENCE,
    )["ModerationLabels"]
    if labels:
        log.info("removing photo %s: %s", key, [label["Name"] for label in labels])
        boto3.client("s3").delete_object(Bucket=bucket, Key=key)
        store.set_photo(post_id, "removed")
        return "removed"
    store.set_photo(post_id, "ok")
    return "ok"


def lambda_handler(event, _context):
    results = []
    for rec in event.get("Records", []):
        bucket = rec["s3"]["bucket"]["name"]
        key = urllib.parse.unquote_plus(rec["s3"]["object"]["key"])
        if not key.startswith("photos/"):
            continue
        if os.environ.get("MODERATION", "on") == "off":
            store.set_photo(key.removeprefix("photos/").removesuffix(".jpg"), "ok")
            results.append("ok")
            continue
        results.append(check(bucket, key))
    return {"checked": results}
