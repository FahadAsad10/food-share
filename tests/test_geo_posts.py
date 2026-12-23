from datetime import UTC, datetime, timedelta

import pytest

from food_share import geo, posts
from food_share.http import Invalid

ANCONA = (43.6158, 13.5189)


def test_geohash_matches_known_value():
    # reference value from the geohash spec's example point
    assert geo.encode(57.64911, 10.40744, 11) == "u4pruydqqvj"


def test_around_returns_nine_distinct_cells_with_the_center():
    cells = geo.around(*ANCONA)
    assert len(cells) == 9 and geo.encode(*ANCONA) in cells


def test_distance():
    # Ancona station to Piazza Cavour is roughly 2.3 km in a straight line
    assert 1.8 < geo.km_between(43.6073, 13.4978, 43.6170, 13.5230) < 2.6


def test_blur_hides_the_exact_door():
    assert geo.blur(43.615812) == 43.62


def test_valid_location():
    assert geo.valid("43.6", "13.5") == (43.6, 13.5)
    with pytest.raises(ValueError):
        geo.valid("north", 1)
    with pytest.raises(ValueError):
        geo.valid(91, 0)


def good(**over):
    now = datetime.now(UTC)
    body = {
        "title": "Half a tray of lasagne",
        "area": "Piano San Lazzaro",
        "pickup": "Via Giordano Bruno, ring 'Rossi', before 21:00",
        "giver": "Marta",
        "portions": 3,
        "tags": ["vegetarian"],
        "until": (now + timedelta(hours=3)).isoformat(),
    }
    body.update(over)
    return body


def test_clean_accepts_a_normal_post():
    p = posts.clean(good(), datetime.now(UTC))
    assert p["portions"] == 3 and p["tags"] == ["vegetarian"]


@pytest.mark.parametrize(
    "over",
    [
        {"title": ""},
        {"portions": 0},
        {"portions": 99},
        {"tags": ["poison"]},
        {"until": "tomorrow"},
        {"until": "2027-01-01T10:00"},  # no time zone
        {"until": (datetime.now(UTC) + timedelta(minutes=5)).isoformat()},
        {"until": (datetime.now(UTC) + timedelta(days=5)).isoformat()},
    ],
)
def test_clean_rejects(over):
    with pytest.raises(Invalid):
        posts.clean(good(**over), datetime.now(UTC))
