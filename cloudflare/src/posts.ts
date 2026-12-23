// What a post is allowed to contain. A port of posts.py.
import { type Body, invalid } from "./http";

export const TAGS = ["vegetarian", "vegan", "halal", "gluten free", "contains nuts", "contains dairy", "homemade"];
export const MAX_HOURS = 72;

export function text(value: unknown, field: string, limit: number, required = true): string {
  const raw = String(value ?? "");
  const s = field === "details" ? raw.trim() : raw.split(/\s+/).filter(Boolean).join(" ");
  if (required && !s) throw invalid(`Fill in ${field}`);
  if (s.length > limit) throw invalid(`Keep ${field} under ${limit} characters`);
  return s;
}

const HAS_ZONE = /(Z|[+-]\d{2}:?\d{2})$/i;

/** Minutes precision, UTC, e.g. 2027-01-10T19:30Z. Sorts and compares as text. */
export const minute = (d: Date) => `${d.toISOString().slice(0, 16)}Z`;

export function until(value: unknown, now: Date): string {
  if (typeof value !== "string") throw invalid("Say until when it can be picked up");
  const t = Date.parse(value);
  if (Number.isNaN(t)) throw invalid("Pickup time isn't a valid date and time");
  if (!HAS_ZONE.test(value.trim())) throw invalid("Pickup time needs a time zone");
  if (t <= now.getTime() + 15 * 60_000) throw invalid("Give people at least 15 minutes to come and get it");
  if (t > now.getTime() + MAX_HOURS * 3_600_000) {
    throw invalid(`Posts can last up to ${MAX_HOURS} hours. Food doesn't keep much longer.`);
  }
  return minute(new Date(t));
}

export interface Post {
  title: string;
  details: string;
  area: string;
  pickup: string;
  giver: string;
  portions: number;
  tags: string[];
  until: string;
}

export function clean(body: Body, now: Date): Post {
  const tags = body.tags ?? [];
  if (!Array.isArray(tags) || tags.some((t) => !TAGS.includes(t))) throw invalid("Unknown tag");
  const portions = Number(body.portions ?? 1);
  if (!Number.isInteger(portions)) throw invalid("Portions must be a number");
  if (portions < 1 || portions > 50) throw invalid("Portions must be between 1 and 50");
  return {
    title: text(body.title, "what it is", 70),
    details: text(body.details, "details", 400, false),
    area: text(body.area, "the area", 60),
    pickup: text(body.pickup, "pickup instructions", 300),
    giver: text(body.giver, "your first name", 30),
    portions,
    tags: [...new Set(tags as string[])].sort(),
    until: until(body.until, now),
  };
}
