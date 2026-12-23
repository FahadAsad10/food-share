"""Geohash cells and distances, written out so there is no dependency to install."""

from __future__ import annotations

import math

BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz"
PRECISION = 5  # cells of roughly 4.9 x 4.9 km: a neighbourhood plus a bit


def encode(lat: float, lng: float, precision: int = PRECISION) -> str:
    lat_lo, lat_hi, lng_lo, lng_hi = -90.0, 90.0, -180.0, 180.0
    out, bits, ch, even = [], 0, 0, True
    while len(out) < precision:
        if even:
            mid = (lng_lo + lng_hi) / 2
            if lng >= mid:
                ch, lng_lo = ch * 2 + 1, mid
            else:
                ch, lng_hi = ch * 2, mid
        else:
            mid = (lat_lo + lat_hi) / 2
            if lat >= mid:
                ch, lat_lo = ch * 2 + 1, mid
            else:
                ch, lat_hi = ch * 2, mid
        even = not even
        bits += 1
        if bits == 5:
            out.append(BASE32[ch])
            bits, ch = 0, 0
    return "".join(out)


def cell_size(precision: int = PRECISION) -> tuple[float, float]:
    """(lat degrees, lng degrees) of one cell."""
    lng_bits = math.ceil(precision * 5 / 2)
    lat_bits = math.floor(precision * 5 / 2)
    return 180 / 2**lat_bits, 360 / 2**lng_bits


def around(lat: float, lng: float, precision: int = PRECISION) -> list[str]:
    """The cell this point is in and the eight around it, so a post just over a
    cell border still shows up."""
    dlat, dlng = cell_size(precision)
    cells = []
    for i in (-1, 0, 1):
        for j in (-1, 0, 1):
            la = max(min(lat + i * dlat, 89.999), -89.999)
            ln = ((lng + j * dlng + 180) % 360) - 180
            c = encode(la, ln, precision)
            if c not in cells:
                cells.append(c)
    return cells


def km_between(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def blur(value: float) -> float:
    """Round to about 1 km so a post never gives away someone's exact door."""
    return round(value, 2)


def valid(lat: object, lng: object) -> tuple[float, float]:
    try:
        la, ln = float(lat), float(lng)
    except (TypeError, ValueError) as exc:
        raise ValueError("Location must be two numbers") from exc
    if not (-90 <= la <= 90 and -180 <= ln <= 180):
        raise ValueError("Location is out of range")
    return la, ln
