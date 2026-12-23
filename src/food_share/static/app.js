(function () {
  const LIVE = document.documentElement.dataset.mode === "live";
  const $ = (id) => document.getElementById(id);
  const GIVING = "food-giving", TAKING = "food-taking", WHERE = "food-where";
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
  const write = (k, v) => localStorage.setItem(k, JSON.stringify(v));
  let here = JSON.parse(localStorage.getItem(WHERE) || "null");
  let tags = [];

  async function api(method, path, body, key, query) {
    if (!LIVE) {
      const r = await window.DemoApi(method, path, body || {}, key, query || {});
      if (r.status >= 400) { const e = new Error(r.data.error); e.status = r.status; throw e; }
      return r.data;
    }
    const url = path + (query ? "?" + new URLSearchParams(query) : "");
    const res = await fetch(url, { method, headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || "Request failed (" + res.status + ")"); e.status = res.status; throw e; }
    return data;
  }

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  function untilText(iso) {
    const t = new Date(iso.replace(/(\+00:00)?$/, "").slice(0, 16) + "Z"), mins = Math.round((t - Date.now()) / 60000);
    const clock = t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    if (mins < 60) return "pick up in the next " + Math.max(mins, 1) + " min";
    if (t.toDateString() === new Date().toDateString()) return "until " + clock + " today";
    return "until " + t.toLocaleDateString([], { weekday: "short" }) + " " + clock;
  }
  const leftText = (p) => (p.left === 0 ? "all taken" : p.left + " of " + p.portions + " left");
  function tagRow(list) { const r = el("div", "tagrow"); list.forEach((t) => r.append(el("span", "tag", t))); return r; }

  function show(view) {
    document.querySelectorAll("[data-view]").forEach((s) => (s.hidden = s.dataset.view !== view));
    document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === view));
    window.scrollTo(0, 0);
  }

  function setHere(lat, lng, label) {
    here = { lat, lng, label }; localStorage.setItem(WHERE, JSON.stringify(here));
  }
  function locate(msgEl, done) {
    if (!navigator.geolocation) { msgEl.textContent = "This browser can't share a location. Pick a city instead."; return; }
    msgEl.textContent = "Asking your browser...";
    navigator.geolocation.getCurrentPosition(
      (pos) => { setHere(pos.coords.latitude, pos.coords.longitude, "your location"); msgEl.textContent = "Using your location (rounded to about 1 km when you post)."; done(); },
      () => { msgEl.textContent = "No location allowed. Pick a city instead."; },
      { timeout: 10000, maximumAge: 600000 });
  }

  // ---------- browse ----------
  async function browse() {
    show("browse");
    if (!here && !LIVE) setHere(43.6158, 13.5189, "Ancona");
    if (!here) { $("locMsg").textContent = "Share your location or pick a city to see what's near."; $("cards").replaceChildren(); $("noPosts").hidden = true; return; }
    $("locMsg").textContent = "Showing " + here.label + ".";
    const r = await api("GET", "/api/posts", null, null, { lat: here.lat, lng: here.lng, km: $("radius").value });
    const box = $("cards"); box.replaceChildren();
    for (const p of r.posts) {
      const c = el("article", "card" + (p.left === 0 ? " gone" : ""));
      const body = el("div"), h = el("h3"), a = el("a", null, p.title);
      a.href = "#post/" + p.id; h.append(a);
      body.append(h, el("div", "meta", p.area + " · " + p.km + " km · from " + p.giver));
      const lt = el("div", "left"); lt.append(el("b", null, leftText(p))); body.append(lt);
      body.append(el("div", "when", untilText(p.until)), tagRow(p.tags));
      let ph;
      if (p.photo_url) { ph = el("img", "ph"); ph.src = p.photo_url; ph.alt = ""; ph.loading = "lazy"; }
      else ph = el("div", "ph none", p.photo === "uploading" ? "photo on its way" : "no photo");
      c.append(body, ph); box.append(c);
    }
    $("noPosts").hidden = r.posts.length > 0;
  }

  // ---------- one post ----------
  async function detail(id) {
    show("post");
    const box = $("detail"); box.replaceChildren(el("p", "small", "Loading..."));
    const key = (read(GIVING)[id] || read(TAKING)[id] || {}).key;
    let p;
    try { p = await api("GET", "/api/posts/" + id, null, key); }
    catch (e) { box.replaceChildren(el("p", "lede", e.message), backLink()); return; }
    box.replaceChildren(backLink());
    box.append(el("h1", null, p.title), el("div", "meta", p.area + " · from " + p.giver + " · " + untilText(p.until)));
    const lt = el("div", "left"); lt.append(el("b", null, leftText(p))); box.append(lt, tagRow(p.tags));
    if (p.photo_url) { const img = el("img", "big-ph"); img.src = p.photo_url; img.alt = p.title; box.append(img); }
    if (p.details) box.append(el("p", "desc", p.details));

    if (p.role === "giver") {
      box.append(pickupBox("Your pickup details", p.pickup), el("h2", "sub", p.claims.length ? "Who's coming" : "Nobody has taken any yet"));
      const ul = el("ul", "claims");
      for (const c of p.claims) {
        const li = el("li"); li.append(el("span", null, c.name));
        const b = el("button", "ghost small-btn", "Didn't come, give it back");
        b.addEventListener("click", async () => { await api("DELETE", "/api/posts/" + id + "/claims/" + c.id, null, key); detail(id); });
        li.append(b); ul.append(li);
      }
      const del = el("button", "danger", "It's all gone, take the post down");
      del.addEventListener("click", async () => {
        if (!window.confirm("Take the post down?")) return;
        await api("DELETE", "/api/posts/" + id, null, key); const g = read(GIVING); delete g[id]; write(GIVING, g); location.hash = "mine";
      });
      box.append(ul, del);
    } else if (p.role === "taker") {
      box.append(pickupBox("Pickup details", p.pickup));
      const cancel = el("button", "ghost", "I can't make it, give my portion back");
      cancel.addEventListener("click", async () => {
        await api("DELETE", "/api/posts/" + id + "/claim", null, key); const t = read(TAKING); delete t[id]; write(TAKING, t); detail(id);
      });
      box.append(cancel);
    } else if (p.left > 0) {
      const f = el("form", "take"), lab = el("label", null, "Your first name"), inp = el("input");
      inp.maxLength = 30; inp.required = true; inp.autocomplete = "given-name"; lab.append(inp);
      const btn = el("button", "primary", "I'll take a portion"); btn.type = "submit";
      const msg = el("p", "msg");
      f.append(lab, btn);
      f.addEventListener("submit", async (e) => {
        e.preventDefault(); btn.disabled = true;
        try {
          const r = await api("POST", "/api/posts/" + id + "/claim", { name: inp.value });
          const t = read(TAKING); t[id] = { key: r.key, title: p.title }; write(TAKING, t); detail(id);
        } catch (err) { msg.textContent = err.message; msg.classList.add("bad"); btn.disabled = false; }
      });
      box.append(f, msg, el("p", "small", "You'll see the address and pickup details straight away. If you can't go, give it back so someone else can."));
    }
  }
  function backLink() { const a = el("a", "back", "Back to what's nearby"); a.href = "#"; return a; }
  function pickupBox(title, text) { const d = el("div", "pickup"); d.append(el("div", "label", title), el("p", null, text)); return d; }

  // ---------- give ----------
  function give() {
    show("give");
    $("gLocMsg").textContent = here ? "Using " + here.label + ", rounded to about 1 km." : "Share your location, or pick a city on the first page.";
  }
  async function shrink(file) {
    const img = await createImageBitmap(file);
    const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
    const c = document.createElement("canvas"); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return new Promise((res) => c.toBlob(res, "image/jpeg", 0.82));
  }

  // ---------- mine ----------
  function mine() {
    show("mine");
    for (const [store, boxId, empty] of [[GIVING, "myGiving", "Nothing posted from this device."], [TAKING, "myTaking", "Nothing to pick up."]]) {
      const box = $(boxId); box.replaceChildren();
      const all = read(store);
      if (!Object.keys(all).length) box.append(el("p", "empty", empty));
      for (const [id, v] of Object.entries(all)) {
        const row = el("div", "mine-row"), a = el("a", null, v.title); a.href = "#post/" + id; row.append(a); box.append(row);
      }
    }
  }

  function route() {
    const [view, id] = location.hash.slice(1).split("/");
    if (view === "post" && id) return detail(id);
    if (view === "give") return give();
    if (view === "mine") return mine();
    return browse().catch((e) => ($("locMsg").textContent = e.message));
  }

  async function init() {
    $("where").textContent = LIVE ? "running on aws" : "demo, saved in this browser";
    $("demoNote").hidden = LIVE;
    tags = await api("GET", "/api/tags");
    const fs = $("gTags");
    for (const t of tags) { const l = el("label"), c = el("input"); c.type = "checkbox"; c.value = t; l.append(c, document.createTextNode(t)); fs.append(l); }
    $("useLoc").addEventListener("click", () => locate($("locMsg"), browse));
    $("gLoc").addEventListener("click", () => locate($("gLocMsg"), () => {}));
    $("place").addEventListener("change", (e) => {
      if (!e.target.value) return;
      const [lat, lng] = e.target.value.split(",").map(Number); setHere(lat, lng, e.target.selectedOptions[0].textContent); browse();
    });
    $("radius").addEventListener("change", browse);
    $("giveForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!here) { $("giveMsg").textContent = "Share your location or pick a city first."; return; }
      const btn = $("giveBtn"); btn.disabled = true; $("giveMsg").textContent = "Posting...";
      const file = $("gPhoto").files[0];
      const body = {
        title: $("gTitle").value, details: $("gDetails").value, portions: +$("gPortions").value, area: $("gArea").value,
        pickup: $("gPickup").value, giver: $("gGiver").value, lat: here.lat, lng: here.lng,
        tags: [...document.querySelectorAll("#gTags input:checked")].map((c) => c.value),
        until: new Date(Date.now() + +$("gUntil").value * 3600e3).toISOString(), photo: !!file,
      };
      try {
        const blob = file ? await shrink(file) : null;
        if (blob && !LIVE) body.photoData = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
        const r = await api("POST", "/api/posts", body);
        const g = read(GIVING); g[r.id] = { key: r.key, title: body.title }; write(GIVING, g);
        if (blob && r.upload) {
          $("giveMsg").textContent = "Uploading the photo...";
          const fd = new FormData();
          Object.entries(r.upload.fields).forEach(([k, v]) => fd.append(k, v));
          fd.append("file", blob, "photo.jpg");
          const up = await fetch(r.upload.url, { method: "POST", body: fd });
          if (!up.ok) $("giveMsg").textContent = "Posted, but the photo didn't upload.";
        }
        $("giveForm").reset(); location.hash = "post/" + r.id;
      } catch (err) { $("giveMsg").textContent = err.message; $("giveMsg").classList.add("bad"); }
      btn.disabled = false;
    });
    window.addEventListener("hashchange", route);
    route();
  }
  init();
})();
