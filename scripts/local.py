"""Run the whole app on your laptop with a fake AWS (moto). No account needed.

pip install -r requirements-dev.txt
python scripts/local.py          # then open http://localhost:8000
"""

from __future__ import annotations

import base64
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "tests"))
os.environ.update(
    AWS_DEFAULT_REGION="eu-south-1",
    AWS_ACCESS_KEY_ID="local",
    AWS_SECRET_ACCESS_KEY="local",
    TABLE_NAME="food-test",
    PHOTO_BUCKET="food-photos",
)

from moto import mock_aws  # noqa: E402


class Handler(BaseHTTPRequestHandler):
    def _go(self):
        from food_share import handler

        url = urlsplit(self.path)
        length = int(self.headers.get("content-length") or 0)
        event = {
            "requestContext": {
                "http": {"method": self.command, "sourceIp": self.client_address[0]}
            },
            "rawPath": url.path,
            "headers": dict(self.headers),
            "queryStringParameters": dict(parse_qsl(url.query)) or None,
            "body": self.rfile.read(length).decode() if length else None,
        }
        res = handler.lambda_handler(event, None)
        body = res["body"]
        data = base64.b64decode(body) if res.get("isBase64Encoded") else body.encode()
        self.send_response(res["statusCode"])
        for k, v in res["headers"].items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_POST = do_PUT = do_DELETE = _go

    def log_message(self, fmt, *args):
        sys.stderr.write(f"{self.command} {self.path.split('?')[0]}\n")


def main(port: int = 8000):
    with mock_aws():
        from conftest import make_table

        make_table()
        import boto3

        boto3.client("s3").create_bucket(
            Bucket="food-photos",
            CreateBucketConfiguration={"LocationConstraint": "eu-south-1"},
        )

        print(json.dumps({"url": f"http://localhost:{port}"}))
        ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 8000)
