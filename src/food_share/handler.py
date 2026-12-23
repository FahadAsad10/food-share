"""HTTP API for Food Share, plus the web page."""

from __future__ import annotations

import logging
import os
from datetime import UTC, datetime

from . import geo, posts, store, web
from .http import Forbidden, Invalid, NotFound, Request, Router, reply

log = logging.getLogger()
log.setLevel(logging.INFO)
route = Router()
PID = r"([\w-]{6,16})"


def lambda_handler(event, _context):
    req = Request(event)
    req.ip = event.get("requestContext", {}).get("http", {}).get("sourceIp", "")
    fn, args = route.find(req)
    if fn:
        try:
            return fn(req, *args)
        except (Invalid, ValueError) as exc:
            return reply(400, {"error": str(exc)})
        except Forbidden:
            return reply(403, {"error": "That link doesn't match this post"})
        except (NotFound, LookupError):
            return reply(
                404, {"error": "This post is gone. Someone may have taken the last of it."}
            )
        except Exception:
            log.exception("unhandled error on %s %s", req.method, req.path)
            return reply(500, {"error": "Something broke on our side. Try again in a minute."})
    if req.method == "GET" and not req.path.startswith("/api/"):
        page = web.serve(req.path)
        if page:
            return page
    return reply(404, {"error": "Not found"})


def card(row: dict, *, km: float | None = None, full: bool = False) -> dict:
    """What anyone can see. The exact pickup instructions are only for people who claimed."""
    post_id = row["PK"].removeprefix("POST#")
    out = {
        "id": post_id,
        "title": row["title"],
        "details": row.get("details", ""),
        "area": row["area"],
        "giver": row["giver"],
        "portions": int(row["portions"]),
        "left": int(row["left"]),
        "tags": row.get("tags", []),
        "until": row["until"],
        "lat": float(row["lat"]),
        "lng": float(row["lng"]),
        "photo_url": store.photo_url(post_id) if row.get("photo") == "ok" else None,
        "photo": row.get("photo", "none"),
    }
    if km is not None:
        out["km"] = round(km, 1)
    if full:
        out["pickup"] = row["pickup"]
    return out


def _post(post_id: str) -> dict:
    row = store.get_post(post_id)
    if not row or row["until"] <= datetime.now(UTC).isoformat(timespec="minutes"):
        raise NotFound
    return row


@route("GET", r"/api/tags")
def tags(_req):
    return reply(200, posts.TAGS, cache="public, max-age=3600")


@route("GET", r"/api/posts")
def browse(req):
    lat, lng = geo.valid(req.query.get("lat"), req.query.get("lng"))
    radius = min(max(float(req.query.get("km", 3)), 0.5), 5)
    rows = store.nearby(lat, lng, radius)
    return reply(200, {"posts": [card(r, km=r["km"]) for r in rows]})


@route("POST", r"/api/posts")
def create(req):
    body = req.json()
    post = posts.clean(body, datetime.now(UTC))
    lat, lng = geo.valid(body.get("lat"), body.get("lng"))
    with_photo = bool(body.get("photo")) and bool(os.environ.get("PHOTO_BUCKET"))
    store.rate_limit(req.ip, "post")
    post_id, key = store.create_post(post, lat, lng, with_photo)
    out = {"id": post_id, "key": key}
    if with_photo:
        out["upload"] = store.photo_upload(post_id)
    return reply(201, out)


@route("GET", rf"/api/posts/{PID}")
def show(req, post_id):
    row = _post(post_id)
    key = req.key()
    if key and store.key_ok(row["giver_hash"], key):
        out = card(row, full=True)
        out["role"] = "giver"
        out["claims"] = [
            {"name": c["name"], "at": int(c["at"]), "id": c["SK"].removeprefix("CLAIM#")}
            for c in sorted(store.claims(post_id), key=lambda c: int(c["at"]))
        ]
        return reply(200, out)
    if store.find_claim(post_id, key):
        out = card(row, full=True)
        out["role"] = "taker"
        return reply(200, out)
    out = card(row)
    out["role"] = "visitor"
    return reply(200, out)


@route("POST", rf"/api/posts/{PID}/claim")
def take(req, post_id):
    name = posts.text(req.json().get("name"), "your first name", limit=30)
    store.rate_limit(req.ip, "claim")
    key = store.claim(post_id, name)
    row = store.get_post(post_id)
    return reply(201, {"key": key, "post": card(row, full=True)})


@route("DELETE", rf"/api/posts/{PID}/claim")
def cancel(req, post_id):
    found = store.find_claim(post_id, req.key())
    if not found:
        raise Forbidden
    store.release(post_id, found["SK"])
    return reply(200, {"cancelled": True})


@route("DELETE", rf"/api/posts/{PID}/claims/([0-9a-f]{{16}})")
def no_show(req, post_id, claim_id):
    row = _post(post_id)
    if not store.key_ok(row["giver_hash"], req.key()):
        raise Forbidden
    store.release(post_id, f"CLAIM#{claim_id}")
    return reply(200, {"released": True})


@route("DELETE", rf"/api/posts/{PID}")
def remove(req, post_id):
    row = store.get_post(post_id)
    if not row:
        raise NotFound
    if not store.key_ok(row["giver_hash"], req.key()):
        raise Forbidden
    store.delete_post(post_id)
    return reply(200, {"deleted": True})
