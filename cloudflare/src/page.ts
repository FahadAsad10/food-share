// The page and its scripts come from the static folder the AWS version also uses.
// The same files run in demo mode on GitHub Pages; served from here they talk to the API.

export async function servePage(req: Request, assets: Fetcher): Promise<Response> {
  const res = await assets.fetch(req);
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok || !type.startsWith("text/html")) return res;
  const html = (await res.text()).replace('data-mode="demo"', 'data-mode="live"');
  const headers = new Headers(res.headers);
  headers.set("cache-control", "no-cache");
  headers.set("x-content-type-options", "nosniff");
  headers.delete("content-length");
  headers.delete("etag");
  return new Response(html, { status: res.status, headers });
}
