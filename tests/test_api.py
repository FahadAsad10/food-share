import json
from unittest import mock

from test_geo_posts import ANCONA, good

from food_share import handler, moderate, store


def call(method, path, body=None, key=None, query=None, ip="1.2.3.4"):
    headers = {"authorization": f"Bearer {key}"} if key else {}
    event = {
        "requestContext": {"http": {"method": method, "sourceIp": ip}},
        "rawPath": path,
        "headers": headers,
        "queryStringParameters": query,
        "body": json.dumps(body) if body is not None else None,
    }
    res = handler.lambda_handler(event, None)
    return res["statusCode"], json.loads(res["body"])


def post(**over):
    body = good(**over)
    body.setdefault("lat", ANCONA[0])
    body.setdefault("lng", ANCONA[1])
    status, out = call("POST", "/api/posts", body)
    assert status == 201, out
    return out


def test_post_browse_claim_and_privacy(aws):
    p = post(portions=2)
    status, found = call("GET", "/api/posts", query={"lat": "43.62", "lng": "13.51"})
    assert status == 200 and [x["id"] for x in found["posts"]] == [p["id"]]
    card = found["posts"][0]
    assert "pickup" not in card  # address only for people who claimed
    assert card["km"] < 1

    # far away: Rome
    assert call("GET", "/api/posts", query={"lat": "41.9", "lng": "12.5"})[1]["posts"] == []

    status, c1 = call("POST", f"/api/posts/{p['id']}/claim", {"name": "Omar"}, ip="9.9.9.1")
    assert status == 201 and "Giordano Bruno" in c1["post"]["pickup"]
    status, c2 = call("POST", f"/api/posts/{p['id']}/claim", {"name": "Giulia"}, ip="9.9.9.2")
    assert status == 201
    status, err = call("POST", f"/api/posts/{p['id']}/claim", {"name": "Late"}, ip="9.9.9.3")
    assert status == 400 and "all gone" in err["error"]

    _, mine = call("GET", f"/api/posts/{p['id']}", key=p["key"])
    assert mine["role"] == "giver"
    assert sorted(c["name"] for c in mine["claims"]) == ["Giulia", "Omar"]
    _, theirs = call("GET", f"/api/posts/{p['id']}", key=c1["key"])
    assert theirs["role"] == "taker" and "pickup" in theirs
    _, stranger = call("GET", f"/api/posts/{p['id']}")
    assert stranger["role"] == "visitor" and "pickup" not in stranger and stranger["left"] == 0

    # Giulia cancels: a portion comes back
    assert call("DELETE", f"/api/posts/{p['id']}/claim", key=c2["key"])[0] == 200
    assert call("GET", f"/api/posts/{p['id']}")[1]["left"] == 1

    # Omar didn't turn up: the giver releases his portion
    omar = next(c["id"] for c in mine["claims"] if c["name"] == "Omar")
    assert call("DELETE", f"/api/posts/{p['id']}/claims/{omar}", key=c1["key"])[0] == 403
    assert call("DELETE", f"/api/posts/{p['id']}/claims/{omar}", key=p["key"])[0] == 200
    assert call("GET", f"/api/posts/{p['id']}")[1]["left"] == 2

    assert call("DELETE", f"/api/posts/{p['id']}", key="nope")[0] == 403
    assert call("DELETE", f"/api/posts/{p['id']}", key=p["key"])[0] == 200
    assert call("GET", f"/api/posts/{p['id']}")[0] == 404


def test_spam_guard_per_ip(aws):
    for _ in range(store.LIMITS["post"]):
        post()
    status, err = call("POST", "/api/posts", {**good(), "lat": 43.6, "lng": 13.5})
    assert status == 400 and "tomorrow" in err["error"]
    # someone else is fine
    status, _ = call("POST", "/api/posts", {**good(), "lat": 43.6, "lng": 13.5}, ip="5.5.5.5")
    assert status == 201


def test_photo_upload_is_presigned_and_hidden_until_checked(aws):
    p = post(photo=True)
    up = p["upload"]
    assert up["fields"]["key"] == f"photos/{p['id']}.jpg"
    assert "food-photos" in up["url"]
    _, view = call("GET", f"/api/posts/{p['id']}")
    assert view["photo"] == "uploading" and view["photo_url"] is None


def _s3_event(post_id):
    return {
        "Records": [
            {"s3": {"bucket": {"name": "food-photos"}, "object": {"key": f"photos/{post_id}.jpg"}}}
        ]
    }


def test_moderation_approves_a_normal_photo(aws):
    p = post(photo=True)
    fake = mock.Mock()
    fake.detect_moderation_labels.return_value = {"ModerationLabels": []}
    real = moderate.boto3.client
    with mock.patch.object(
        moderate.boto3, "client", side_effect=lambda n, **k: fake if n == "rekognition" else real(n)
    ):
        assert moderate.lambda_handler(_s3_event(p["id"]), None) == {"checked": ["ok"]}
    _, view = call("GET", f"/api/posts/{p['id']}")
    assert view["photo"] == "ok" and view["photo_url"].startswith("https://")


def test_moderation_removes_a_flagged_photo(aws):
    import boto3

    p = post(photo=True)
    boto3.client("s3").put_object(Bucket="food-photos", Key=f"photos/{p['id']}.jpg", Body=b"x")
    fake = mock.Mock()
    fake.detect_moderation_labels.return_value = {"ModerationLabels": [{"Name": "Violence"}]}
    real = moderate.boto3.client
    with mock.patch.object(
        moderate.boto3, "client", side_effect=lambda n, **k: fake if n == "rekognition" else real(n)
    ):
        assert moderate.lambda_handler(_s3_event(p["id"]), None) == {"checked": ["removed"]}
    assert call("GET", f"/api/posts/{p['id']}")[1]["photo"] == "removed"
    listed = boto3.client("s3").list_objects_v2(Bucket="food-photos").get("Contents", [])
    assert listed == []


def test_bad_requests(aws):
    assert call("GET", "/api/posts", query={"lat": "x", "lng": "1"})[0] == 400
    assert call("POST", "/api/posts", {**good(title=""), "lat": 1, "lng": 1})[0] == 400
    assert call("GET", "/api/posts/doesnotexist")[0] == 404
