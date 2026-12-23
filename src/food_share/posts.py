"""What a post is allowed to contain. No AWS here."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from .http import Invalid

TAGS = [
    "vegetarian",
    "vegan",
    "halal",
    "gluten free",
    "contains nuts",
    "contains dairy",
    "homemade",
]
MAX_HOURS = 72


def text(value: object, field: str, *, limit: int, required: bool = True) -> str:
    s = " ".join(str(value or "").split()) if field != "details" else str(value or "").strip()
    if required and not s:
        raise Invalid(f"Fill in {field}")
    if len(s) > limit:
        raise Invalid(f"Keep {field} under {limit} characters")
    return s


def until(value: object, now: datetime) -> datetime:
    if not isinstance(value, str):
        raise Invalid("Say until when it can be picked up")
    try:
        t = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise Invalid("Pickup time isn't a valid date and time") from exc
    if t.tzinfo is None:
        raise Invalid("Pickup time needs a time zone")
    t = t.astimezone(UTC)
    if t <= now + timedelta(minutes=15):
        raise Invalid("Give people at least 15 minutes to come and get it")
    if t > now + timedelta(hours=MAX_HOURS):
        raise Invalid(f"Posts can last up to {MAX_HOURS} hours. Food doesn't keep much longer.")
    return t


def clean(body: dict, now: datetime) -> dict:
    tags = body.get("tags") or []
    if not isinstance(tags, list) or any(t not in TAGS for t in tags):
        raise Invalid("Unknown tag")
    portions = body.get("portions", 1)
    try:
        portions = int(portions)
    except (TypeError, ValueError) as exc:
        raise Invalid("Portions must be a number") from exc
    if not 1 <= portions <= 50:
        raise Invalid("Portions must be between 1 and 50")
    return {
        "title": text(body.get("title"), "what it is", limit=70),
        "details": text(body.get("details"), "details", limit=400, required=False),
        "area": text(body.get("area"), "the area", limit=60),
        "pickup": text(body.get("pickup"), "pickup instructions", limit=300),
        "giver": text(body.get("giver"), "your first name", limit=30),
        "portions": portions,
        "tags": sorted(set(tags)),
        "until": until(body.get("until"), now),
    }
