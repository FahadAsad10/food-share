// Stand-in for the real API on the demo copy: made-up posts around Ancona, kept in localStorage.
(function () {
  const KEY = "food-demo-db";
  const TAGS = ["vegetarian", "vegan", "halal", "gluten free", "contains nuts", "contains dairy", "homemade"];
  const rid = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("");
  const hours = (h) => new Date(Date.now() + h * 3600e3).toISOString().slice(0, 16) + "+00:00";
  const km = (a, b, c, d) => {
    const r = Math.PI / 180, x = Math.sin(((c - a) * r) / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(((d - b) * r) / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(x));
  };
  function seed() {
    const P = (title, details, area, lat, lng, giver, portions, left, h, tags) => ({ id: rid(8), key: rid(20), title, details, area, lat, lng, giver,
      portions, left, until: hours(h), tags, photo: "none", pickup: "Ring the bell marked '" + giver + "'. Bring a container if you have one.", claims: [] });
    const posts = [
      P("Half a tray of vegetable lasagne", "Made yesterday, kept in the fridge. Too much for two of us.", "Piano San Lazzaro", 43.61, 13.52, "Marta", 3, 2, 3, ["vegetarian", "homemade", "contains dairy"]),
      P("Bread and focaccia from closing time", "What didn't sell today. Still soft.", "Corso Garibaldi", 43.62, 13.51, "Panificio staff", 8, 5, 2, ["vegan"]),
      P("Six yoghurts, best before Sunday", "Leaving for a trip tomorrow morning.", "Passetto", 43.62, 13.53, "Luca", 6, 6, 9, ["vegetarian", "contains dairy"]),
      P("Big pot of chicken biryani", "Cooked for a party that got cancelled.", "Archi", 43.62, 13.5, "Sana", 5, 1, 5, ["halal", "homemade"]),
      P("Bag of apples from my uncle's tree", "Some are small, all are fine.", "Torrette", 43.6, 13.45, "Giorgio", 4, 0, 20, ["vegan", "gluten free"]),
    ];
    const db = {}; posts.forEach((p) => (db[p.id] = p)); return db;
  }
  const load = () => { let db = JSON.parse(localStorage.getItem(KEY) || "null"); if (!db) { db = seed(); save(db); } return db; };
  const save = (db) => localStorage.setItem(KEY, JSON.stringify(db));
  const card = (p, full, dist) => {
    const o = { id: p.id, title: p.title, details: p.details, area: p.area, giver: p.giver, portions: p.portions, left: p.left, tags: p.tags,
      until: p.until, lat: p.lat, lng: p.lng, photo: p.photo, photo_url: p.photo_url || null };
    if (dist != null) o.km = Math.round(dist * 10) / 10;
    if (full) o.pickup = p.pickup;
    return o;
  };
  window.DemoApi = async function (method, path, body, key, query) {
    await new Promise((r) => setTimeout(r, 100));
    const db = load(), now = new Date().toISOString().slice(0, 16);
    const ok = (status, data) => ({ status, data }), fail = (status, error) => ({ status, data: { error } });
    let m;
    for (const [id, p] of Object.entries(db)) if (p.until.slice(0, 16) <= now) delete db[id];
    if (method === "GET" && path === "/api/tags") return ok(200, TAGS);
    if (method === "GET" && path === "/api/posts") {
      const lat = +query.lat, lng = +query.lng, r = +query.km || 3;
      const list = Object.values(db).map((p) => [p, km(lat, lng, p.lat, p.lng)]).filter(([, d]) => d <= r)
        .sort((a, b) => (a[0].left === 0) - (b[0].left === 0) || a[1] - b[1]).map(([p, d]) => card(p, false, d));
      return ok(200, { posts: list });
    }
    if (method === "POST" && path === "/api/posts") {
      for (const f of ["title", "area", "pickup", "giver"]) if (!String(body[f] || "").trim()) return fail(400, "Fill in " + f);
      const id = rid(8), k = rid(20);
      db[id] = { id, key: k, title: body.title.trim(), details: (body.details || "").trim(), area: body.area.trim(), pickup: body.pickup.trim(),
        giver: body.giver.trim(), portions: +body.portions, left: +body.portions, tags: body.tags || [], until: body.until.slice(0, 16) + "+00:00",
        lat: Math.round(body.lat * 100) / 100, lng: Math.round(body.lng * 100) / 100, photo: body.photoData ? "ok" : "none", photo_url: body.photoData || null, claims: [] };
      save(db); return ok(201, { id, key: k });
    }
    if (!(m = path.match(/^\/api\/posts\/([\w-]+)(.*)$/))) return fail(404, "Not found");
    const [, id, rest] = m, p = db[id];
    if (!p) return fail(404, "This post is gone. Someone may have taken the last of it.");
    const taker = p.claims.find((c) => c.key === key);
    if (method === "GET" && rest === "") {
      if (key === p.key) return ok(200, { ...card(p, true), role: "giver", claims: p.claims.map((c) => ({ id: c.id, name: c.name, at: c.at })) });
      if (taker) return ok(200, { ...card(p, true), role: "taker" });
      return ok(200, { ...card(p, false), role: "visitor" });
    }
    if (method === "POST" && rest === "/claim") {
      if (!String(body.name || "").trim()) return fail(400, "Fill in your first name");
      if (p.left <= 0) return fail(400, "Sorry, it's all gone (or the pickup time has passed)");
      const c = { id: rid(16), key: rid(16), name: body.name.trim(), at: Math.floor(Date.now() / 1000) };
      p.claims.push(c); p.left--; save(db);
      return ok(201, { key: c.key, post: card(p, true) });
    }
    if (method === "DELETE" && rest === "/claim") {
      if (!taker) return fail(403, "That link doesn't match this post");
      p.claims = p.claims.filter((c) => c !== taker); p.left++; save(db); return ok(200, { cancelled: true });
    }
    if (method === "DELETE" && (m = rest.match(/^\/claims\/(\w+)$/))) {
      if (key !== p.key) return fail(403, "That link doesn't match this post");
      const before = p.claims.length; p.claims = p.claims.filter((c) => c.id !== m[1]); p.left += before - p.claims.length; save(db);
      return ok(200, { released: true });
    }
    if (method === "DELETE" && rest === "") {
      if (key !== p.key) return fail(403, "That link doesn't match this post");
      delete db[id]; save(db); return ok(200, { deleted: true });
    }
    return fail(404, "Not found");
  };
})();
