import { describe, expect, it } from "vitest";
import { cleanUp } from "../src/index";
import { LIMITS } from "../src/store";
import { ANCONA, call, good, makeEnv, newPost } from "./helpers";

describe("api", () => {
  it("posts, browses, claims and keeps the address private", async () => {
    const env = makeEnv();
    const p = await newPost(env, { portions: 2 });
    const found = await call(env, "GET", "/api/posts?lat=43.62&lng=13.51");
    expect(found.body.posts.map((x: any) => x.id)).toEqual([p.id]);
    expect(found.body.posts[0].pickup).toBeUndefined();
    expect(found.body.posts[0].km).toBeLessThan(1);
    expect((await call(env, "GET", "/api/posts?lat=41.9&lng=12.5")).body.posts).toEqual([]);

    const c1 = await call(env, "POST", `/api/posts/${p.id}/claim`, { body: { name: "Omar" }, ip: "9.9.9.1" });
    expect(c1.status).toBe(201);
    expect(c1.body.post.pickup).toContain("Giordano Bruno");
    const c2 = await call(env, "POST", `/api/posts/${p.id}/claim`, { body: { name: "Giulia" }, ip: "9.9.9.2" });
    expect(c2.status).toBe(201);
    const late = await call(env, "POST", `/api/posts/${p.id}/claim`, { body: { name: "Late" }, ip: "9.9.9.3" });
    expect(late.status).toBe(400);
    expect(late.body.error).toMatch(/all gone/);

    const mine = (await call(env, "GET", `/api/posts/${p.id}`, { key: p.key })).body;
    expect(mine.role).toBe("giver");
    expect(mine.claims.map((c: any) => c.name).sort()).toEqual(["Giulia", "Omar"]);
    const theirs = (await call(env, "GET", `/api/posts/${p.id}`, { key: c1.body.key })).body;
    expect(theirs.role).toBe("taker");
    expect(theirs.pickup).toBeDefined();
    const stranger = (await call(env, "GET", `/api/posts/${p.id}`)).body;
    expect(stranger).toMatchObject({ role: "visitor", left: 0 });
    expect(stranger.pickup).toBeUndefined();

    expect((await call(env, "DELETE", `/api/posts/${p.id}/claim`, { key: c2.body.key })).status).toBe(200);
    expect((await call(env, "GET", `/api/posts/${p.id}`)).body.left).toBe(1);

    const omar = mine.claims.find((c: any) => c.name === "Omar").id;
    expect((await call(env, "DELETE", `/api/posts/${p.id}/claims/${omar}`, { key: c1.body.key })).status).toBe(403);
    expect((await call(env, "DELETE", `/api/posts/${p.id}/claims/${omar}`, { key: p.key })).status).toBe(200);
    expect((await call(env, "GET", `/api/posts/${p.id}`)).body.left).toBe(2);

    expect((await call(env, "DELETE", `/api/posts/${p.id}`, { key: "nope" })).status).toBe(403);
    expect((await call(env, "DELETE", `/api/posts/${p.id}`, { key: p.key })).status).toBe(200);
    expect((await call(env, "GET", `/api/posts/${p.id}`)).status).toBe(404);
  });

  it("limits posts per address per day", async () => {
    const env = makeEnv();
    for (let i = 0; i < LIMITS.post; i++) await newPost(env);
    const over = await call(env, "POST", "/api/posts", { body: { ...good(), lat: 43.6, lng: 13.5 } });
    expect(over.status).toBe(400);
    expect(over.body.error).toMatch(/tomorrow/);
    expect((await call(env, "POST", "/api/posts", { body: { ...good(), lat: 43.6, lng: 13.5 }, ip: "5.5.5.5" })).status).toBe(201);
  });

  it("takes a JPEG photo from the giver only and serves it", async () => {
    const env = makeEnv();
    const p = await newPost(env, { photo: true });
    expect(p.upload.url).toBe(`/api/posts/${p.id}/photo`);
    const jpeg = new Uint8Array(5000);
    jpeg.set([0xff, 0xd8, 0xff, 0xe0]);
    const form = (key: string, bytes: Uint8Array) => {
      const f = new FormData();
      f.append("key", key);
      f.append("file", new Blob([bytes], { type: "image/jpeg" }), "photo.jpg");
      return f;
    };
    expect((await call(env, "GET", `/api/posts/${p.id}`)).body.photo).toBe("uploading");
    expect((await call(env, "POST", p.upload.url, { form: form("wrong", jpeg) })).status).toBe(403);
    expect((await call(env, "POST", p.upload.url, { form: form(p.key, new Uint8Array(5000)) })).status).toBe(400);
    expect((await call(env, "POST", p.upload.url, { form: form(p.key, jpeg) })).status).toBe(201);
    const card = (await call(env, "GET", `/api/posts/${p.id}`)).body;
    expect(card.photo_url).toBe(`/api/photos/${p.id}`);
    expect(env.kv.data.get(p.id)!.expiration).toBeGreaterThan(Date.now() / 1000);
    const img = await call(env, "GET", card.photo_url);
    expect(img.status).toBe(200);
    expect(new Uint8Array(img.body).length).toBe(5000);
    await call(env, "DELETE", `/api/posts/${p.id}`, { key: p.key });
    expect(env.kv.data.has(p.id)).toBe(false);
  });

  it("answers bad requests", async () => {
    const env = makeEnv();
    expect((await call(env, "GET", "/api/posts?lat=x&lng=1")).status).toBe(400);
    expect((await call(env, "POST", "/api/posts", { body: { ...good({ title: "" }), lat: 1, lng: 1 } })).status).toBe(400);
    expect((await call(env, "GET", "/api/posts/doesnotexist")).status).toBe(404);
    expect((await call(env, "POST", "/api/posts/doesnotexist/claim", { body: { name: "A" } })).status).toBe(404);
  });

  it("hides posts after pickup time and cleans them up", async () => {
    const env = makeEnv();
    const p = await newPost(env);
    const later = new Date(Date.now() + 4 * 3600_000);
    expect((await call(env, "GET", `/api/posts/${p.id}`, { now: later })).status).toBe(404);
    expect((await call(env, "GET", `/api/posts?lat=${ANCONA[0]}&lng=${ANCONA[1]}`, { now: later })).body.posts).toEqual([]);
    expect(await cleanUp(env)).toEqual([]);
    await env.DB.prepare("UPDATE posts SET until = '2020-01-01T00:00Z'").run();
    expect(await cleanUp(env)).toEqual([p.id]);
  });
});
