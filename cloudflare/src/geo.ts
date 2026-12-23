// Geohash cells and distances, written out so there is no dependency. A port of geo.py.
import { invalid } from "./http";

const BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz";
export const PRECISION = 5; // cells of roughly 4.9 x 4.9 km: a neighbourhood plus a bit

export function encode(lat: number, lng: number, precision = PRECISION): string {
  let [latLo, latHi, lngLo, lngHi] = [-90, 90, -180, 180];
  let out = "";
  let bits = 0;
  let ch = 0;
  let even = true;
  while (out.length < precision) {
    if (even) {
      const mid = (lngLo + lngHi) / 2;
      if (lng >= mid) [ch, lngLo] = [ch * 2 + 1, mid];
      else [ch, lngHi] = [ch * 2, mid];
    } else {
      const mid = (latLo + latHi) / 2;
      if (lat >= mid) [ch, latLo] = [ch * 2 + 1, mid];
      else [ch, latHi] = [ch * 2, mid];
    }
    even = !even;
    if (++bits === 5) {
      out += BASE32[ch];
      bits = 0;
      ch = 0;
    }
  }
  return out;
}

/** [lat degrees, lng degrees] of one cell. */
export function cellSize(precision = PRECISION): [number, number] {
  const lngBits = Math.ceil((precision * 5) / 2);
  const latBits = Math.floor((precision * 5) / 2);
  return [180 / 2 ** latBits, 360 / 2 ** lngBits];
}

/** The cell this point is in and the eight around it, so a post just over a border still shows up. */
export function around(lat: number, lng: number, precision = PRECISION): string[] {
  const [dlat, dlng] = cellSize(precision);
  const cells: string[] = [];
  for (const i of [-1, 0, 1]) {
    for (const j of [-1, 0, 1]) {
      const la = Math.max(Math.min(lat + i * dlat, 89.999), -89.999);
      const ln = ((((lng + j * dlng + 180) % 360) + 360) % 360) - 180;
      const c = encode(la, ln, precision);
      if (!cells.includes(c)) cells.push(c);
    }
  }
  return cells;
}

export function kmBetween(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = Math.PI / 180;
  const p1 = lat1 * rad;
  const p2 = lat2 * rad;
  const dp = p2 - p1;
  const dl = (lng2 - lng1) * rad;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
}

/** Round to about 1 km so a post never gives away someone's exact door. */
export const blur = (v: number) => Math.round(v * 100) / 100;

export function valid(lat: unknown, lng: unknown): [number, number] {
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? Number.NaN : Number(v));
  const la = num(lat);
  const ln = num(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) throw invalid("Location must be two numbers");
  if (la < -90 || la > 90 || ln < -180 || ln > 180) throw invalid("Location is out of range");
  return [la, ln];
}
