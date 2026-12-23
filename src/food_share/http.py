"""Tiny router for API Gateway HTTP API events (payload 2.0)."""

from __future__ import annotations

import base64
import json
import re


class Invalid(ValueError):
    """Bad input. The message is shown to the user."""


class Forbidden(Exception):
    pass


class NotFound(Exception):
    pass


class Request:
    def __init__(self, event: dict):
        self.method = event["requestContext"]["http"]["method"]
        self.path = event.get("rawPath", "/")
        self.headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
        self.query = event.get("queryStringParameters") or {}
        raw = event.get("body") or ""
        if event.get("isBase64Encoded"):
            raw = base64.b64decode(raw).decode()
        self.raw = raw

    def json(self) -> dict:
        if not self.raw:
            return {}
        try:
            data = json.loads(self.raw)
        except json.JSONDecodeError as exc:
            raise Invalid("Body must be JSON") from exc
        if not isinstance(data, dict):
            raise Invalid("Body must be a JSON object")
        return data

    def key(self) -> str | None:
        auth = self.headers.get("authorization", "")
        if auth.lower().startswith("bearer "):
            return auth[7:].strip()
        return self.query.get("key")


def reply(status: int, body, cache: str = "no-store") -> dict:
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json", "cache-control": cache},
        "body": json.dumps(body),
    }


class Router:
    def __init__(self):
        self.routes: list[tuple[str, re.Pattern, object]] = []

    def __call__(self, method: str, pattern: str):
        def wrap(fn):
            self.routes.append((method, re.compile(f"^{pattern}$"), fn))
            return fn

        return wrap

    def find(self, req: Request):
        for method, pattern, fn in self.routes:
            m = pattern.match(req.path)
            if m and method == req.method:
                return fn, m.groups()
        return None, ()
