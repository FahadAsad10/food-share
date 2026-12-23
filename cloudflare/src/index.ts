// Food Share on Cloudflare Workers: the board, claims, photos and the page.
import * as geo from "./geo";
import { type Ctx, HttpError, Router, bearer, invalid, json, readJson } from "./http";
import { servePage } from "./page";
import * as posts from "./posts";
import { PHOTO_MAX, PHOTO_MIN, type PostRow, Store } from "./store";

export interface Env {
  DB: D1Database;
  PHOTOS: KVNamespace;
  ASSETS: Fetcher;
  RATE_SALT?: string;
}

type C = Ctx<Env>;
const PID = "([\\w-]{6,16})";

const gone = () => new HttpError(404, "This post is gone. Someone may have taken the last of it.");
const wrongLink = () => new HttpError(403, "That link doesn't match this post");

async function storeFor(c: C) {
  const store = new Store(c.env.DB, () => c.now, c.env.RATE_SALT || "food-share");
  await store.ready();
  return store;
}

const clientIp = (req: Request) => req.headers.get("cf-connecting-ip");

/** What anyone can see. The exact pickup instructions are only for people who claimed. */
function card(r: PostRow, full = false) {
  return {
    id: r.id,
    title: r.title,
    details: r.details,
    area: r.area,
    giver: r.giver,
    portions: r.portions,
    left: r.left_n,
    tags: JSON.parse(r.tags),
    until: r.until,
    lat: r.lat,
    lng: r.lng,
    photo_url: r.photo === "ok" ? `/api/photos/${r.id}` : null,
    photo: r.photo,
    ...(r.km !== undefined ? { km: Math.round(r.km * 10) / 10 } : {}),
    ...(full ? { pickup: r.pickup } : {}),
  };
}

async function live(store: Store, id: string) {
  const row = await store.livePost(id);
  if (!row) throw gone();
  return row;
}

function isJpeg(bytes: Uint8Array) {
  return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

export const router = new Router<Env>()
  .on("GET", "/api/tags", () => json(200, posts.TAGS, { "cache-control": "public, max-age=3600" }))
  .on("GET", "/api/posts", async (c) => {
    const [lat, lng] = geo.valid(c.url.searchParams.get("lat"), c.url.searchParams.get("lng"));
    const km = Number(c.url.searchParams.get("km") ?? 3);
    const radius = Math.min(Math.max(Number.isFinite(km) ? km : 3, 0.5), 5);
    const rows = await (await storeFor(c)).nearby(lat, lng, radius);
    return json(200, { posts: rows.map((r) => card(r)) });
  })
  .on("POST", "/api/posts", async (c) => {
    const body = await readJson(c.req);
    const post = posts.clean(body, c.now);
    const [lat, lng] = geo.valid(body.lat, body.lng);
    const store = await storeFor(c);
    await store.rateLimit(clientIp(c.req), "post");
    const withPhoto = Boolean(body.photo);
    const { id, key } = await store.createPost(post, lat, lng, withPhoto);
    return json(201, {
      id,
      key,
      ...(withPhoto ? { upload: { url: `/api/posts/${id}/photo`, fields: { key } } } : {}),
    });
  })
  .on("POST", `/api/posts/${PID}/photo`, async (c) => {
    const store = await storeFor(c);
    const row = await live(store, c.params[0]);
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      throw invalid("Send the photo as a form upload");
    }
    if (!(await store.keyOk(row.giver_hash, String(form.get("key") ?? "")))) throw wrongLink();
    const file = form.get("file");
    if (!file || typeof file === "string") throw invalid("No photo in the upload");
    const bytes = new Uint8Array(await (file as File).arrayBuffer());
    if (bytes.length < PHOTO_MIN || bytes.length > PHOTO_MAX) throw invalid("The photo must be under 2 MB");
    if (!isJpeg(bytes)) throw invalid("The photo must be a JPEG");
    // Kept until an hour after pickup ends, then KV drops it by itself.
    const expiration = Math.floor(Date.parse(row.until) / 1000) + 3600;
    await c.env.PHOTOS.put(row.id, bytes, { expiration });
    await store.setPhoto(row.id, "ok");
    return json(201, { photo: "ok" });
  })
  .on("GET", `/api/photos/${PID}`, async (c) => {
    const data = await c.env.PHOTOS.get(c.params[0], "arrayBuffer");
    if (!data) return json(404, { error: "No photo" });
    return new Response(data, {
      headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=3600", "x-content-type-options": "nosniff" },
    });
  })
  .on("GET", `/api/posts/${PID}`, async (c) => {
    const store = await storeFor(c);
    const row = await live(store, c.params[0]);
    const key = bearer(c.req, c.url);
    if (await store.keyOk(row.giver_hash, key)) {
      const claims = (await store.claims(row.id)).map((x) => ({ name: x.name, at: x.at, id: x.id }));
      return json(200, { ...card(row, true), role: "giver", claims });
    }
    if (await store.findClaim(row.id, key)) return json(200, { ...card(row, true), role: "taker" });
    return json(200, { ...card(row), role: "visitor" });
  })
  .on("POST", `/api/posts/${PID}/claim`, async (c) => {
    const name = posts.text((await readJson(c.req)).name, "your first name", 30);
    const store = await storeFor(c);
    await store.rateLimit(clientIp(c.req), "claim");
    let key: string;
    try {
      key = await store.claim(c.params[0], name);
    } catch (err) {
      if ((err as { gone?: boolean }).gone) throw gone();
      throw err;
    }
    return json(201, { key, post: card((await store.getPost(c.params[0]))!, true) });
  })
  .on("DELETE", `/api/posts/${PID}/claim`, async (c) => {
    const store = await storeFor(c);
    const found = await store.findClaim(c.params[0], bearer(c.req, c.url));
    if (!found) throw wrongLink();
    await store.release(c.params[0], found.id);
    return json(200, { cancelled: true });
  })
  .on("DELETE", `/api/posts/${PID}/claims/([0-9a-f]{16})`, async (c) => {
    const store = await storeFor(c);
    const row = await live(store, c.params[0]);
    if (!(await store.keyOk(row.giver_hash, bearer(c.req, c.url)))) throw wrongLink();
    await store.release(row.id, c.params[1]);
    return json(200, { released: true });
  })
  .on("DELETE", `/api/posts/${PID}`, async (c) => {
    const store = await storeFor(c);
    const row = await store.getPost(c.params[0]);
    if (!row) throw gone();
    if (!(await store.keyOk(row.giver_hash, bearer(c.req, c.url)))) throw wrongLink();
    await store.deletePost(row.id);
    await c.env.PHOTOS.delete(row.id);
    return json(200, { deleted: true });
  });

export async function cleanUp(env: Env) {
  const store = new Store(env.DB);
  await store.ready();
  const ids = await store.cleanUp();
  console.log("clean up", JSON.stringify({ posts: ids.length }));
  return ids;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    return (await router.handle(req, env)) ?? servePage(req, env.ASSETS);
  },
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(cleanUp(env));
  },
} satisfies ExportedHandler<Env>;
