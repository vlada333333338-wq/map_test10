// =====================================================================
// osm.js — отримання адрес і даних про будинки з OpenStreetMap
//
// До 2,5 км — основне API OSM (всі об'єкти в квадратах ~1 км),
// більше — Overpass API. На виході — список адрес, у кожної є
// теги будинку (building, building:levels, amenity), з яких
// потім визначаються тип будинку і поверховість.
// =====================================================================

const OVERPASS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://lz4.overpass-api.de/api/interpreter"
];

// Заклади, які важливі для вразливості
const AMENITY_RE = /^(kindergarten|childcare|school|college|university|hospital|clinic|nursing_home)$/;

function haversine(a, b) {
  const R = 6371008.8, r = Math.PI / 180;
  const dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Шлемо запит на всі сервери Overpass одночасно, беремо найшвидшу відповідь
function overpass(query, timeoutMs = 60000) {
  const ctrls = OVERPASS.map(() => new AbortController());
  const timer = setTimeout(() => ctrls.forEach(c => c.abort()), timeoutMs);
  const tries = OVERPASS.map((url, i) =>
    fetch(url, { method: "POST", body: "data=" + encodeURIComponent(query), signal: ctrls[i].signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded" } })
      .then(r => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(d => { ctrls.forEach((c, j) => j !== i && c.abort()); return d; }));
  return Promise.any(tries)
    .catch(() => { throw new Error("сервери не відповіли"); })
    .finally(() => clearTimeout(timer));
}

async function overpassRetry(query, totalMs, onTry) {
  const end = Date.now() + totalMs;
  let n = 0, lastErr;
  while (Date.now() < end) {
    n++; onTry && onTry(n);
    try { return await overpass(query, Math.min(60000, end - Date.now())); }
    catch (e) { lastErr = e; await new Promise(r => setTimeout(r, 4000)); }
  }
  throw lastErr || new Error("сервери не відповіли");
}

// ---------- Геометрія ----------
function centroid(poly) {
  return [poly.reduce((a, p) => a + p[0], 0) / poly.length, poly.reduce((a, p) => a + p[1], 0) / poly.length];
}
function bbox(poly) {
  let s = 90, w = 180, n = -90, e = -180;
  for (const [la, lo] of poly) { s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo); }
  return [s, w, n, e];
}
// Чи лежить точка всередині многокутника (метод променя)
function inPoly(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i], [yj, xj] = poly[j];
    if ((yi > p[0]) !== (yj > p[0]) && p[1] < (xj - xi) * (p[0] - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inArea(p, area) {
  const b = area.box;
  return p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3] && inPoly(p, area.poly);
}

// ---------- Основне API OSM ----------
async function osmApiBox(s, w, n, e, depth = 0) {
  const r = await fetch(`https://api.openstreetmap.org/api/0.6/map.json?bbox=${w},${s},${e},${n}`);
  if (r.ok) return (await r.json()).elements;
  if (r.status === 400 && depth < 4) {          // забагато даних — ділимо квадрат на 4
    const mLat = (s + n) / 2, mLon = (w + e) / 2;
    const parts = await Promise.all([
      osmApiBox(s, w, mLat, mLon, depth + 1), osmApiBox(s, mLon, mLat, e, depth + 1),
      osmApiBox(mLat, w, n, mLon, depth + 1), osmApiBox(mLat, mLon, n, e, depth + 1)]);
    return parts.flat();
  }
  throw new Error("OSM API: HTTP " + r.status);
}

async function osmApiElements(c, r, onProgress) {
  const dLat = r / 111320, dLon = r / (111320 * Math.cos(c[0] * Math.PI / 180));
  const s = c[0] - dLat, n = c[0] + dLat, w = c[1] - dLon, e = c[1] + dLon;
  const step = 0.009, ny = Math.ceil((n - s) / step), nx = Math.ceil((e - w) / (step * 1.5));
  const hy = (n - s) / ny, hx = (e - w) / nx;
  const boxes = [];
  for (let i = 0; i < ny; i++) for (let j = 0; j < nx; j++) {
    const bs = s + i * hy, bw = w + j * hx;
    const nearLat = Math.min(Math.max(c[0], bs), bs + hy), nearLon = Math.min(Math.max(c[1], bw), bw + hx);
    if (haversine(c, [nearLat, nearLon]) <= r) boxes.push([bs, bw, bs + hy, bw + hx]);
  }
  const all = new Map();
  let done = 0;
  const queue = boxes.slice();
  async function worker() {
    while (queue.length) {
      const b = queue.shift();
      for (const el of await osmApiBox(...b)) all.set(el.type + el.id, el);
      onProgress && onProgress(++done, boxes.length);
    }
  }
  await Promise.all([worker(), worker()]);

  // Перетворюємо в спільний формат: у ліній (way) — список координат
  const nodes = new Map();
  for (const el of all.values()) if (el.type === "node") nodes.set(el.id, el);
  const out = [];
  for (const el of all.values()) {
    if (el.type === "node") { if (el.tags) out.push({ type: "node", tags: el.tags, lat: el.lat, lon: el.lon }); continue; }
    if (el.type === "way" && el.tags) {
      const poly = el.nodes.map(id => nodes.get(id)).filter(Boolean).map(p => [p.lat, p.lon]);
      if (poly.length) out.push({ type: "way", tags: el.tags, poly });
    }
  }
  return out;
}

// ---------- Overpass (великий радіус) ----------
async function overpassElements(c, r, onTry) {
  const around = `(around:${Math.round(r)},${c[0]},${c[1]})`;
  const q = `[out:json][timeout:90];
    nwr["addr:housenumber"]${around};out geom qt;
    nwr["amenity"~"^(kindergarten|childcare|school|college|university|hospital|clinic|nursing_home)$"]${around};out geom qt;`;
  const d = await overpassRetry(q, 120000, onTry);
  const out = [];
  for (const el of d.elements) {
    if (!el.tags) continue;
    if (el.type === "node") out.push({ type: "node", tags: el.tags, lat: el.lat, lon: el.lon });
    else if (el.type === "way" && el.geometry) out.push({ type: "way", tags: el.tags, poly: el.geometry.map(p => [p.lat, p.lon]) });
    else if (el.type === "relation" && el.members) {
      // мультиполігон: беремо всі зовнішні лінії як одну множину точок
      const poly = el.members.filter(m => m.role !== "inner" && m.geometry).flatMap(m => m.geometry.map(p => [p.lat, p.lon]));
      if (poly.length) out.push({ type: "way", tags: el.tags, poly });
    }
  }
  return out;
}

// ---------- Збираємо адреси з даними будинку ----------
function buildAddresses(elements, c, r) {
  const buildings = [], amenityAreas = [], amenityNodes = [];
  for (const el of elements) {
    if (el.type === "way" && el.poly.length >= 3) {
      const area = { tags: el.tags, poly: el.poly, box: bbox(el.poly) };
      if (el.tags.building) buildings.push(area);
      if (AMENITY_RE.test(el.tags.amenity || "")) amenityAreas.push(area);
    }
    if (el.type === "node" && AMENITY_RE.test(el.tags.amenity || "")) amenityNodes.push(el);
  }

  const rows = [];
  for (const el of elements) {
    const t = el.tags;
    if (!t["addr:housenumber"]) continue;
    const p = el.type === "node" ? [el.lat, el.lon] : centroid(el.poly);
    const dist = haversine(c, p);
    if (dist > r) continue;

    // Теги будинку: власні теги адреси + теги будівлі, в якій стоїть точка адреси
    const tags = Object.assign({}, t);
    if (el.type === "node" && !t.building) {
      const b = buildings.find(a => inArea(p, a));
      if (b) for (const k of ["building", "building:levels", "amenity"]) if (b.tags[k] && !tags[k]) tags[k] = b.tags[k];
    }
    // Заклад (школа, садок, лікарня): адреса всередині його території,
    // або точка закладу всередині контуру цієї будівлі
    let amenity = AMENITY_RE.test(t.amenity || "") ? t.amenity : "";
    if (!amenity) { const a = amenityAreas.find(a => inArea(p, a)); if (a) amenity = a.tags.amenity; }
    if (!amenity && el.type === "way" && el.poly.length >= 3) {
      const area = { poly: el.poly, box: bbox(el.poly) };
      const n = amenityNodes.find(n => inArea([n.lat, n.lon], area));
      if (n) amenity = n.tags.amenity;
    }
    if (amenity) tags.amenity = amenity;

    const street = t["addr:street"] || t["addr:place"] || "";
    const city = t["addr:city"] || (t["addr:street"] ? t["addr:place"] : "") || t["addr:village"] || t["addr:town"] || "";
    const name = t.name || "";
    rows.push({ city, street, house: t["addr:housenumber"], name, tags, lat: p[0], lon: p[1], dist: Math.round(dist) });
  }

  // Злиття дублікатів (як у версії т9): та сама адреса ближче 50 м — один будинок.
  // Залишаємо запис, у якому більше даних про будинок.
  const info = x => (x.tags.building ? 2 : 0) + (x.tags["building:levels"] ? 2 : 0) + (x.tags.amenity ? 3 : 0);
  const kept = [];
  const byKey = new Map();
  for (const x of rows) {
    const key = (x.city + "|" + x.street + "|" + x.house).toLowerCase();
    const list = byKey.get(key) || [];
    const dup = list.find(y => haversine([y.lat, y.lon], [x.lat, x.lon]) < 50);
    if (!dup) { list.push(x); kept.push(x); byKey.set(key, list); continue; }
    if (info(x) > info(dup)) {
      // переносимо дані кращого запису, зберігаючи найменшу відстань
      Object.assign(dup, x, { dist: Math.min(dup.dist, x.dist) });
    }
  }
  return kept;
}

// Головна функція: знайти адреси в колі разом з даними будинків
async function fetchAddresses(c, r, onStatus) {
  let elements;
  if (r <= 2500) {
    elements = await osmApiElements(c, r, (k, total) => onStatus(`частина ${k} з ${total}`));
  } else {
    try {
      elements = await overpassElements(c, r, k => onStatus(k > 1 ? `сервер зайнятий, спроба ${k}` : ""));
    } catch (e) {
      if (r > 4000) throw e;
      elements = await osmApiElements(c, r, (k, total) => onStatus(`запасний спосіб, частина ${k} з ${total}`));
    }
  }
  return buildAddresses(elements, c, r);
}

window.OSM = { fetchAddresses, buildAddresses, overpass, haversine };
