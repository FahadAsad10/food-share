// Small helpers shared by the routes: JSON replies, errors the user may see, a router.

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const invalid = (message: string) => new HttpError(400, message);
export const forbidden = (message = "This link is wrong or was deleted") => new HttpError(403, message);
export const notFound = (message = "Not found") => new HttpError(404, message);

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

export type Body = Record<string, unknown>;

const MAX_BODY = 32_000;

export async function readJson(req: Request): Promise<Body> {
  const text = await req.text();
  if (!text) return {};
  if (text.length > MAX_BODY) throw invalid("That request is too big");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw invalid("Body must be JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw invalid("Body must be a JSON object");
  return data as Body;
}

export function bearer(req: Request, url: URL): string | null {
  const auth = req.headers.get("authorization") ?? "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return url.searchParams.get("key");
}

export interface Ctx<E> {
  req: Request;
  env: E;
  url: URL;
  params: string[];
  now: Date;
}

type Handler<E> = (ctx: Ctx<E>) => Promise<Response> | Response;

export class Router<E> {
  private routes: { method: string; pattern: RegExp; fn: Handler<E> }[] = [];

  on(method: string, pattern: string, fn: Handler<E>): this {
    this.routes.push({ method, pattern: new RegExp(`^${pattern}$`), fn });
    return this;
  }

  /** Returns null when no route matches the path, so the caller can serve the page instead. */
  async handle(req: Request, env: E, now = new Date()): Promise<Response | null> {
    const url = new URL(req.url);
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.pattern.exec(url.pathname);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== req.method) continue;
      try {
        return await r.fn({ req, env, url, params: m.slice(1), now });
      } catch (err) {
        if (err instanceof HttpError) return json(err.status, { error: err.message });
        console.error(`unhandled error on ${req.method} ${url.pathname}`, err);
        return json(500, { error: "Something broke on our side. Try again in a minute." });
      }
    }
    if (pathMatched) return json(405, { error: "Method not allowed" });
    if (url.pathname.startsWith("/api/")) return json(404, { error: "Not found" });
    return null;
  }
}
