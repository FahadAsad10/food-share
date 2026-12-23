// D1 for posts, claims and the per-address daily limit. Photos live in Workers KV.
// A daily cron removes posts an hour after their pickup deadline, like DynamoDB's TTL did.
import * as geo from "./geo";
import { invalid } from "./http";
import { type Post, minute } from "./posts";
import { ensureSchema } from "./schema";
import { sameDigest, sha256, token } from "./secret";

export const LIMITS = { post: 6, claim: 12 } as const;
export const PHOTO_MIN = 1000;
export const PHOTO_MAX = 2_000_000;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS posts (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, details TEXT NOT NULL, area TEXT NOT NULL,
     pickup TEXT NOT NULL, giver TEXT NOT NULL, portions INTEGER NOT NULL, left_n INTEGER NOT NULL,
     tags TEXT NOT NULL, until TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, cell TEXT NOT NULL,
     photo TEXT NOT NULL, giver_hash TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS posts_cell ON posts (cell, until)`,
  `CREATE TABLE IF NOT EXISTS claims (
     post_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, key_hash TEXT NOT NULL,
     at INTEGER NOT NULL, PRIMARY KEY (post_id, id))`,
  `CREATE TABLE IF NOT EXISTS rates (
     who TEXT NOT NULL, day TEXT NOT NULL, action TEXT NOT NULL, n INTEGER NOT NULL,
     PRIMARY KEY (who, day, action))`,
];

export interface PostRow {
  id: string;
  title: string;
  details: string;
  area: string;
  pickup: string;
  giver: string;
  portions: number;
  left_n: number;
  tags: string;
  until: string;
  lat: number;
  lng: number;
  photo: "none" | "uploading" | "ok";
  giver_hash: string;
  km?: number;
}

export interface ClaimRow {
  post_id: string;
  id: string;
  name: string;
  key_hash: string;
  at: number;
}

export class Store {
  constructor(
    private db: D1Database,
    private now: () => Date = () => new Date(),
    private salt = "food-share",
  ) {}

  ready() {
    return ensureSchema(this.db, SCHEMA);
  }

  /** At most LIMITS[action] per address per day. The address is stored only as a salted hash. */
  async rateLimit(ip: string | null, action: keyof typeof LIMITS) {
    if (!ip) return;
    const day = this.now().toISOString().slice(0, 10);
    const who = (await sha256(`${this.salt}:${ip}`)).slice(0, 20);
    const row = await this.db
      .prepare(
        `INSERT INTO rates (who, day, action, n) VALUES (?, ?, ?, 1)
         ON CONFLICT (who, day, action) DO UPDATE SET n = n + 1 WHERE n < ?
         RETURNING n`,
      )
      .bind(who, day, action, LIMITS[action])
      .first();
    if (!row) throw invalid("That's a lot for one day. Try again tomorrow.");
  }

  async createPost(post: Post, lat: number, lng: number, withPhoto: boolean): Promise<{ id: string; key: string }> {
    const id = token(11);
    const key = token(27);
    const [la, ln] = [geo.blur(lat), geo.blur(lng)];
    await this.db
      .prepare(
        `INSERT INTO posts (id, title, details, area, pickup, giver, portions, left_n, tags, until,
           lat, lng, cell, photo, giver_hash, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id, post.title, post.details, post.area, post.pickup, post.giver, post.portions, post.portions,
        JSON.stringify(post.tags), post.until, la, ln, geo.encode(la, ln), withPhoto ? "uploading" : "none",
        await sha256(key), Math.floor(this.now().getTime() / 1000),
      )
      .run();
    return { id, key };
  }

  getPost(id: string) {
    return this.db.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first<PostRow>();
  }

  /** A post that still exists and whose pickup time hasn't passed. */
  async livePost(id: string) {
    const row = await this.getPost(id);
    return row && row.until > minute(this.now()) ? row : null;
  }

  async keyOk(stored: string | null | undefined, key: string | null) {
    return Boolean(stored && key) && sameDigest(stored!, await sha256(key!));
  }

  async setPhoto(id: string, state: PostRow["photo"]) {
    await this.db.prepare("UPDATE posts SET photo = ? WHERE id = ?").bind(state, id).run();
  }

  async nearby(lat: number, lng: number, radiusKm: number): Promise<PostRow[]> {
    const cells = geo.around(lat, lng);
    const { results } = await this.db
      .prepare(`SELECT * FROM posts WHERE cell IN (${cells.map(() => "?").join(",")}) AND until > ?`)
      .bind(...cells, minute(this.now()))
      .all<PostRow>();
    return results
      .map((r) => ({ ...r, km: geo.kmBetween(lat, lng, r.lat, r.lng) }))
      .filter((r) => r.km <= radiusKm)
      .sort((a, b) => Number(a.left_n === 0) - Number(b.left_n === 0) || a.km - b.km);
  }

  async claims(postId: string): Promise<ClaimRow[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM claims WHERE post_id = ? ORDER BY at, id")
      .bind(postId)
      .all<ClaimRow>();
    return results;
  }

  /**
   * Take one portion. The count only goes down if there is one left and the deadline
   * hasn't passed; that check and the decrement are one UPDATE.
   */
  async claim(postId: string, name: string): Promise<string> {
    const taken = await this.db
      .prepare("UPDATE posts SET left_n = left_n - 1 WHERE id = ? AND left_n > 0 AND until > ? RETURNING id")
      .bind(postId, minute(this.now()))
      .first();
    if (!taken) {
      if (!(await this.getPost(postId))) throw Object.assign(new Error("gone"), { gone: true });
      throw invalid("Sorry, it's all gone (or the pickup time has passed)");
    }
    const key = token(22);
    const hash = await sha256(key);
    await this.db
      .prepare("INSERT INTO claims (post_id, id, name, key_hash, at) VALUES (?, ?, ?, ?, ?)")
      .bind(postId, hash.slice(0, 16), name, hash, this.now().getTime())
      .run();
    return key;
  }

  async findClaim(postId: string, key: string | null): Promise<ClaimRow | null> {
    if (!key) return null;
    const hash = await sha256(key);
    const row = await this.db
      .prepare("SELECT * FROM claims WHERE post_id = ? AND id = ?")
      .bind(postId, hash.slice(0, 16))
      .first<ClaimRow>();
    return row && sameDigest(row.key_hash, hash) ? row : null;
  }

  /** Give a portion back (the person cancelled, or didn't turn up). */
  async release(postId: string, claimId: string) {
    const gone = await this.db.prepare("DELETE FROM claims WHERE post_id = ? AND id = ?").bind(postId, claimId).run();
    if (gone.meta.changes) {
      await this.db.prepare("UPDATE posts SET left_n = MIN(left_n + 1, portions) WHERE id = ?").bind(postId).run();
    }
  }

  async deletePost(id: string) {
    await this.db.batch([
      this.db.prepare("DELETE FROM claims WHERE post_id = ?").bind(id),
      this.db.prepare("DELETE FROM posts WHERE id = ?").bind(id),
    ]);
  }

  /** Posts go an hour after their pickup deadline; limits after two days. */
  async cleanUp(): Promise<string[]> {
    const cutoff = minute(new Date(this.now().getTime() - 3_600_000));
    const { results } = await this.db.prepare("SELECT id FROM posts WHERE until < ?").bind(cutoff).all<{ id: string }>();
    const ids = results.map((r) => r.id);
    const twoDaysAgo = new Date(this.now().getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
    await this.db.batch([
      this.db.prepare("DELETE FROM claims WHERE post_id IN (SELECT id FROM posts WHERE until < ?)").bind(cutoff),
      this.db.prepare("DELETE FROM posts WHERE until < ?").bind(cutoff),
      this.db.prepare("DELETE FROM rates WHERE day < ?").bind(twoDaysAgo),
    ]);
    return ids;
  }
}
