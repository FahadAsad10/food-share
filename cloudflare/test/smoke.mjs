// End-to-end check in the real Workers runtime: starts `wrangler dev` with a local D1,
// then drives the API, the page and the cron handler over HTTP.
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const port = 8790 + Math.floor(Math.random() * 100);
const base = `http://127.0.0.1:${port}`;
const dev = spawn("npx", ["wrangler", "dev", "--port", String(port), "--ip", "127.0.0.1", "--test-scheduled", "--persist-to", mkdtempSync(join(tmpdir(), "smoke-"))], {
  env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});
const stop = () => {
  try {
    process.kill(-dev.pid, "SIGTERM");
  } catch {}
};
setTimeout(() => {
  console.error(`smoke test timed out\n${log}`);
  stop();
  process.exit(1);
}, 150_000).unref();
let log = "";
dev.stdout.on("data", (d) => (log += d));
dev.stderr.on("data", (d) => (log += d));

async function waitUp() {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${base}/api/tags`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`wrangler dev did not start:\n${log}`);
}

async function api(method, path, body, key) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

try {
  await waitUp();
  const page = await (await fetch(`${base}/`)).text();
  assert.match(page, /data-mode="live"/, "page should run in live mode");

  const until = new Date(Date.now() + 3 * 3600_000).toISOString();
  const post = await api("POST", "/api/posts", {
    title: "Half a tray of lasagne", area: "Piano San Lazzaro", pickup: "Ring Rossi", giver: "Marta",
    portions: 2, tags: ["vegetarian"], until, lat: 43.6158, lng: 13.5189, photo: true,
  });
  assert.equal(post.status, 201, JSON.stringify(post.body));
  const jpeg = new Uint8Array(4000);
  jpeg.set([0xff, 0xd8, 0xff, 0xe0]);
  const fd = new FormData();
  Object.entries(post.body.upload.fields).forEach(([k, v]) => fd.append(k, v));
  fd.append("file", new Blob([jpeg], { type: "image/jpeg" }), "photo.jpg");
  const up = await fetch(base + post.body.upload.url, { method: "POST", body: fd });
  assert.equal(up.status, 201, await up.clone().text());
  const near = await api("GET", "/api/posts?lat=43.62&lng=13.51");
  assert.equal(near.body.posts.length, 1);
  const photo = await fetch(base + near.body.posts[0].photo_url);
  assert.equal(photo.status, 200);
  assert.equal((await photo.arrayBuffer()).byteLength, 4000);
  const claim = await api("POST", `/api/posts/${post.body.id}/claim`, { name: "Omar" });
  assert.equal(claim.status, 201);
  assert.equal(claim.body.post.left, 1);
  assert.equal((await fetch(`${base}/__scheduled?cron=15+3+*+*+*&time=${Date.now()}`)).status, 200);
  await new Promise((r) => setTimeout(r, 1000));
  assert.match(log, /clean up/);
  console.log("smoke test passed");
} catch (err) {
  console.error(log.split("\n").filter((l) => !/^\s+at /.test(l)).slice(-40).join("\n"));
  throw err;
} finally {
  stop();
}
