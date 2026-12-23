"""Serve the single-page app from the same Lambda, so the whole thing is one URL."""

from __future__ import annotations

import base64
from pathlib import Path

STATIC = Path(__file__).parent / "static"
TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
}


def serve(path: str) -> dict | None:
    name = "index.html" if path in ("", "/") else path.lstrip("/")
    target = (STATIC / name).resolve()
    if STATIC.resolve() not in target.parents or not target.is_file():
        return None
    data = target.read_bytes()
    if name == "index.html":
        # The copy on GitHub Pages runs in demo mode; served from AWS it talks to the API.
        data = data.replace(b'data-mode="demo"', b'data-mode="live"')
    binary = target.suffix in (".png", ".ico", ".jpg", ".webp")
    return {
        "statusCode": 200,
        "headers": {
            "content-type": TYPES.get(target.suffix, "application/octet-stream"),
            "cache-control": "no-cache" if name == "index.html" else "public, max-age=300",
            "x-content-type-options": "nosniff",
        },
        "isBase64Encoded": binary,
        "body": base64.b64encode(data).decode() if binary else data.decode(),
    }
