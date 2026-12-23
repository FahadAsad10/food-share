import { type Env, router } from "../src/index";
import { FakeD1, asD1 } from "./d1";

export class FakeKV {
  data = new Map<string, { value: Uint8Array; expiration?: number }>();
  async put(key: string, value: Uint8Array, opts: { expiration?: number } = {}) {
    this.data.set(key, { value, expiration: opts.expiration });
  }
  async get(key: string) {
    const v = this.data.get(key);
    return v ? v.value.buffer : null;
  }
  async delete(key: string) {
    this.data.delete(key);
  }
}

export function makeEnv(): Env & { kv: FakeKV } {
  const kv = new FakeKV();
  return { DB: asD1(new FakeD1()), PHOTOS: kv as unknown as KVNamespace, ASSETS: {} as Fetcher, kv };
}

export const ANCONA = [43.6158, 13.5189];

export function good(over: Record<string, unknown> = {}, now = new Date()) {
  return {
    title: "Half a tray of lasagne",
    area: "Piano San Lazzaro",
    pickup: "Via Giordano Bruno, ring 'Rossi', before 21:00",
    giver: "Marta",
    portions: 3,
    tags: ["vegetarian"],
    until: new Date(now.getTime() + 3 * 3600_000).toISOString(),
    ...over,
  };
}

export async function call(
  env: Env,
  method: string,
  path: string,
  opts: { body?: unknown; key?: string; ip?: string; form?: FormData; now?: Date } = {},
) {
  const headers: Record<string, string> = { "cf-connecting-ip": opts.ip ?? "1.2.3.4" };
  if (opts.key) headers.authorization = `Bearer ${opts.key}`;
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers["content-type"] = "application/json";
  }
  const res = await router.handle(new Request(`https://food.test${path}`, { method, headers, body }), env, opts.now ?? new Date());
  if (!res) throw new Error(`no route for ${method} ${path}`);
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, body: (type.includes("json") ? await res.json() : await res.arrayBuffer()) as any };
}

export async function newPost(env: Env, over: Record<string, unknown> = {}, ip?: string) {
  const r = await call(env, "POST", "/api/posts", { body: { ...good(over), lat: ANCONA[0], lng: ANCONA[1] }, ip });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return r.body;
}
