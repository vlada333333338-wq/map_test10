// =====================================================================
// app.js — сторінка: карта, пошук, таблиця пріоритетів, графіки,
// перевірка відтворюваності
// =====================================================================

const $ = id => document.getElementById(id);
const statusEl = $("status");
function setStatus(msg, err) { statusEl.textContent = msg; statusEl.className = err ? "err" : ""; }
function esc(s) { return String(s).replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch])); }
const typeName = id => Models.BUILDING_TYPES.find(t => t.id === id).name;
const pct = x => Math.round(x * 100);

// ---------- Карта ----------
const map = L.map("map").setView([49.25, 31.6], 8);
const baseMap = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", {
  maxZoom: 19,
  attribution: 'Карта &copy; Esri · Адреси &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
}).addTo(map);
const satellite = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
  maxZoom: 19, attribution: "Tiles &copy; Esri"
});
L.control.layers({ "Карта": baseMap, "Супутник": satellite }).addTo(map);

let circle = null, centerMarker = null;
const pointsLayer = L.layerGroup().addTo(map);

// Стан програми
let model = null;          // навчені мережі
let rows = [];             // знайдені адреси
let lastSearch = null;     // { c, r } останнього пошуку
let sortKey = "priority", sortDir = -1;

Models.HAZARDS.forEach(h => $("hazard").insertAdjacentHTML("beforeend", `<option value="${h.id}">${h.name}</option>`));

// Колір за пріоритетом
function colorFor(p) {
  if (p >= 0.7) return "#c92a2a";
  if (p >= 0.5) return "#f08c00";
  if (p >= 0.3) return "#fab005";
  return "#69b34c";
}

function parseCoords(s) {
  const n = (s.replace(/,(?=\d)/g, ".").match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
  if (n.length < 2) return null;
  let [lat, lon] = n;
  if (Math.abs(lat) > 90 && Math.abs(lon) <= 90) [lat, lon] = [lon, lat];
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return [lat, lon];
}

function drawCircle(c, r) {
  if (circle) map.removeLayer(circle);
  if (centerMarker) map.removeLayer(centerMarker);
  circle = L.circle(c, { radius: r, color: "#d9480f", weight: 2, fillOpacity: .06 }).addTo(map);
  centerMarker = L.circleMarker(c, { radius: 6, color: "#d9480f", fillColor: "#d9480f", fillOpacity: 1 }).addTo(map);
  map.fitBounds(circle.getBounds(), { padding: [20, 20] });
}

// ---------- Навчання мереж ----------
async function train() {
  const seed = parseInt($("seed").value, 10) || 1;
  $("modelState").textContent = "навчаються…";
  $("modelState").className = "";
  $("retrain").disabled = true;
  await new Promise(r => setTimeout(r, 20));
  const t0 = performance.now();
  model = Models.trainAll(seed);
  const rep = model.report;
  $("modelState").textContent = `готові (seed ${seed}, ${((performance.now() - t0) / 1000).toFixed(1)} с)`;
  $("modelState").className = "ok";
  $("modelReport").innerHTML =
    `Помилка на нових прикладах (MSE, менше — краще):<br>` +
    `небезпека ${rep.danger.testMSE.toFixed(4)} · вразливість ${rep.vuln.testMSE.toFixed(4)} · пріоритет ${rep.priority.testMSE.toFixed(4)}`;
  $("retrain").disabled = false;
  drawCharts();
  if (rows.length) { score(); render(); }
}

// ---------- Оцінка всіх адрес ----------
function score() {
  if (!model) return;
  const hazard = $("hazard").value;
  for (const x of rows) {
    const s = Models.scoreBuilding(model, hazard, x, lastSearch.r);
    Object.assign(x, s);
  }
  // Ранг — місце в черзі оповіщення
  rows.slice().sort((a, b) => b.priority - a.priority).forEach((x, i) => (x.rank = i + 1));
  pointsLayer.clearLayers();
  // Спершу малюємо низький пріоритет, щоб важливі точки були зверху
  rows.slice().sort((a, b) => a.priority - b.priority).forEach(x =>
    L.circleMarker([x.lat, x.lon], { radius: 3 + 5 * x.priority, color: "#333", weight: .5,
      fillColor: colorFor(x.priority), fillOpacity: .9 })
      .bindTooltip(`#${x.rank} · ${esc([x.street, x.house].filter(Boolean).join(", "))}<br>` +
        `${esc(typeName(x.type))}, ${x.levels} пов. · пріоритет ${pct(x.priority)}`)
      .addTo(pointsLayer));
}

async function search() {
  const c = parseCoords($("coords").value);
  const r = parseFloat($("radius").value) * parseFloat($("unit").value);
  if (!c) return setStatus("Не розумію координати. Приклад: 49.4444, 32.0598", true);
  if (!(r > 0)) return setStatus("Радіус має бути більшим за нуль.", true);
  if (r > 50000) return setStatus("Максимум 50 км — інакше сервер не впорається.", true);

  drawCircle(c, r);
  pointsLayer.clearLayers();
  $("go").disabled = true;
  const t0 = Date.now();
  let extra = "";
  const show = () => setStatus(`Шукаю адреси… ${Math.round((Date.now() - t0) / 1000)} с ${extra}`);
  show();
  const tick = setInterval(show, 1000);
  try {
    const found = await OSM.fetchAddresses(c, r, s => { extra = s ? `(${s})` : ""; show(); });
    clearInterval(tick);
    rows = found.map(x => Object.assign(x, Models.classifyOSM(x.tags)));
    lastSearch = { c, r };
    score();
    sortKey = "priority"; sortDir = -1;
    render();
    const sec = ((Date.now() - t0) / 1000).toFixed(1);
    setStatus(rows.length ? `Готово: ${rows.length} адрес за ${sec} с, відсортовано за пріоритетом.` : "У цьому колі адрес в OpenStreetMap немає.");
  } catch (e) {
    clearInterval(tick);
    setStatus("Не вдалося отримати дані (" + e.message + "). Спробуй ще раз, вимкни VPN або зменш радіус.", true);
  } finally {
    $("go").disabled = false;
  }
}

// ---------- Таблиця ----------
function collator(a, b) {
  if (typeof a === "number") return a - b;
  return String(a).localeCompare(String(b), "uk", { numeric: true });
}

function visibleRows() {
  const f = $("filter").value.trim().toLowerCase();
  rows.forEach(x => (x.typeName = typeName(x.type)));
  let list = rows.slice().sort((a, b) => sortDir * collator(a[sortKey], b[sortKey]) || a.rank - b.rank);
  if (f) list = list.filter(x => [x.city, x.street, x.house, x.typeName, x.name].join(" ").toLowerCase().includes(f));
  return list;
}

function bar(v) {
  return `<div class="bar"><i style="width:${Math.max(2, pct(v) * 0.6)}px;background:${colorFor(v)}"></i>${pct(v)}</div>`;
}

function render() {
  const list = visibleRows();
  $("count").textContent = `Адреси за пріоритетом оповіщення (${list.length}${list.length !== rows.length ? " з " + rows.length : ""})`;
  $("tbody").innerHTML = list.length ? list.map(x => `<tr data-lat="${x.lat}" data-lon="${x.lon}">
      <td class="num">${x.rank}</td><td>${bar(x.priority)}</td>
      <td class="num">${pct(x.danger)}</td><td class="num">${pct(x.vuln)}</td>
      <td>${esc(x.typeName)}${x.name ? `<div class="hint">${esc(x.name)}</div>` : ""}</td>
      <td class="num">${x.levelsKnown ? "" : "≈"}${x.levels}</td>
      <td>${esc(x.city || "—")}</td><td>${esc(x.street || "—")}</td><td>${esc(x.house)}</td>
      <td class="num">${x.dist}</td></tr>`).join("")
    : `<tr><td colspan="10" class="empty">${rows.length ? "Нічого не знайдено." : "Ще нічого не шукали."}</td></tr>`;
}

document.querySelectorAll("th[data-k]").forEach(th => th.addEventListener("click", () => {
  const k = th.dataset.k === "rank" ? "priority" : th.dataset.k;
  const firstDir = ["priority", "danger", "vuln", "levels"].includes(k) ? -1 : 1;
  sortDir = sortKey === k ? -sortDir : firstDir; sortKey = k; render();
}));

$("tbody").addEventListener("click", e => {
  const tr = e.target.closest("tr[data-lat]");
  if (!tr) return;
  const p = [+tr.dataset.lat, +tr.dataset.lon];
  map.setView(p, 18);
  L.popup().setLatLng(p).setContent(esc(tr.children[7].textContent + ", " + tr.children[8].textContent)).openOn(map);
  window.scrollTo({ top: 0, behavior: "smooth" });
});

function toTable(sep) {
  const head = ["Черга", "Пріоритет", "Небезпека", "Вразливість", "Тип будинку", "Поверхів", "Населений пункт",
                "Вулиця", "Будинок", "Відстань, м", "Широта", "Довгота"];
  const q = v => sep === "," ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
  return [head.map(q).join(sep)].concat(visibleRows().map(x =>
    [x.rank, x.priority.toFixed(3), x.danger.toFixed(3), x.vuln.toFixed(3), x.typeName, (x.levelsKnown ? "" : "≈") + x.levels,
     x.city, x.street, x.house, x.dist, x.lat.toFixed(6), x.lon.toFixed(6)].map(q).join(sep))).join("\n");
}

$("copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(toTable("\t")); setStatus("Таблицю скопійовано — встав у Excel чи Google Таблиці."); }
  catch { setStatus("Не вийшло скопіювати.", true); }
});

$("csv").addEventListener("click", () => {
  const blob = new Blob(["﻿" + toTable(",")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "priorytet-opovishchennia.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// ---------- Графіки: що вивчили мережі ----------
function chartFrame(ctx, W, H, xLabel, xMax) {
  const P = { l: 38, r: 10, t: 12, b: 32 };
  ctx.clearRect(0, 0, W, H);
  ctx.font = "11px system-ui"; ctx.fillStyle = "#667085"; ctx.strokeStyle = "#eceef2";
  for (let i = 0; i <= 4; i++) {
    const y = P.t + (H - P.t - P.b) * (1 - i / 4);
    ctx.beginPath(); ctx.moveTo(P.l, y); ctx.lineTo(W - P.r, y); ctx.stroke();
    ctx.fillText(String(i * 25), 8, y + 4);
  }
  for (let i = 0; i <= 4; i++) {
    const x = P.l + (W - P.l - P.r) * i / 4;
    ctx.fillText(String(Math.round(xMax * i / 4 * 100) / 100), x - 6, H - P.b + 14);
  }
  ctx.fillText(xLabel, W / 2 - 40, H - 4);
  return { X: v => P.l + (W - P.l - P.r) * v / xMax, Y: v => P.t + (H - P.t - P.b) * (1 - v) };
}

function legend(ctx, items, x0, y0 = 16) {
  items.forEach(([name, col], i) => {
    ctx.fillStyle = col; ctx.fillRect(x0, y0 + i * 15, 10, 3);
    ctx.fillStyle = "#1d2433"; ctx.fillText(name, x0 + 14, y0 + 4 + i * 15);
  });
}

const HAZ_COL = { fire: "#d9480f", gas: "#7048e8", explosion: "#1c7ed6" };
function drawCharts() {
  // Небезпека: відповідь мережі (суцільна) і експертне правило (пунктир)
  let cv = $("dangerChart"), ctx = cv.getContext("2d");
  let f = chartFrame(ctx, cv.width, cv.height, "відстань / радіус", 1);
  for (const h of Models.HAZARDS) {
    ctx.strokeStyle = HAZ_COL[h.id];
    for (const dashed of [true, false]) {
      ctx.setLineDash(dashed ? [4, 4] : []); ctx.lineWidth = dashed ? 1 : 2.2; ctx.beginPath();
      for (let i = 0; i <= 50; i++) {
        const d = i / 50;
        const v = dashed ? Models.teacherDanger(h.id, d) : model.nets.danger.predict(Models.dangerInput(h.id, d));
        i ? ctx.lineTo(f.X(d), f.Y(v)) : ctx.moveTo(f.X(d), f.Y(v));
      }
      ctx.stroke();
    }
  }
  ctx.setLineDash([]); ctx.lineWidth = 1;
  legend(ctx, Models.HAZARDS.map(h => [h.name, HAZ_COL[h.id]]), cv.width - 110);

  // Вразливість: для кожного типу будинку залежно від поверховості
  cv = $("vulnChart"); ctx = cv.getContext("2d");
  f = chartFrame(ctx, cv.width, cv.height, "поверхів", 16);
  const cols = ["#e64980", "#1c7ed6", "#2b8a3e", "#f08c00", "#868e96", "#adb5bd"];
  Models.BUILDING_TYPES.forEach((t, k) => {
    ctx.strokeStyle = cols[k]; ctx.lineWidth = 2; ctx.beginPath();
    const maxL = t.id === "house" ? 3 : 16;
    for (let l = 1; l <= maxL; l++) {
      const v = model.nets.vuln.predict(Models.vulnInput(t.id, l));
      l > 1 ? ctx.lineTo(f.X(l), f.Y(v)) : ctx.moveTo(f.X(l), f.Y(v));
    }
    ctx.stroke();
  });
  ctx.lineWidth = 1;
  legend(ctx, Models.BUILDING_TYPES.map((t, k) => [t.name, cols[k]]), cv.width - 150, cv.height - 108);
}

// ---------- Відтворюваність ----------
async function runRepro() {
  const n = Math.max(2, Math.min(20, parseInt($("runs").value, 10) || 5));
  const seeds = Array.from({ length: n }, (_, i) => i + 1);
  const useReal = rows.length > 0;
  const radius = useReal ? lastSearch.r : 500;
  const list = useReal ? rows : Repro.demoBuildings(radius).map(b => Object.assign(b, {
    street: "тестовий", house: typeName(b.type) + ", " + b.levels + " пов.", levelsKnown: true }));
  const hazard = $("hazard").value;
  $("repro").disabled = true;
  const res = await Repro.checkReproducibility(list, hazard, radius, seeds,
    (i, total) => ($("reproOut").innerHTML = `<div class="hint">Навчання ${Math.min(i + 1, total)} з ${total}…</div>`));
  $("repro").disabled = false;

  const good = res.rhoMin > 0.95 && res.maxRange < 0.1;
  const order = res.perBuilding.map((p, i) => [p.mean, i]).sort((a, b) => b[0] - a[0]).slice(0, 15).map(x => x[1]);
  $("reproOut").innerHTML = `
    <div class="verdict ${good ? "good" : "bad"}">${good
      ? `Результат відтворюваний: за ${n} навчань порядок адрес майже не змінюється.`
      : `Помітні розбіжності між навчаннями — варто збільшити кількість епох або прикладів.`}
      (${useReal ? `${list.length} адрес з пошуку` : `${list.length} тестових будинків`}, ситуація «${esc($("hazard").selectedOptions[0].text)}»)</div>
    <div class="metrics">
      <div class="metric"><b>${res.rhoMin.toFixed(3)}</b><span>найменша кореляція Спірмена між двома навчаннями (1 = однаковий порядок)</span></div>
      <div class="metric"><b>${res.rhoMean.toFixed(3)}</b><span>середня кореляція Спірмена</span></div>
      <div class="metric"><b>${(res.meanSD * 100).toFixed(2)}</b><span>середнє стандартне відхилення пріоритету адреси (шкала 0–100)</span></div>
      <div class="metric"><b>${(res.maxRange * 100).toFixed(1)}</b><span>найбільша різниця пріоритету однієї адреси між навчаннями</span></div>
      <div class="metric"><b>${res.commonTop} з ${res.k}</b><span>адрес першої десятки збігаються в усіх навчаннях</span></div>
    </div>
    <div class="tablebox"><table>
      <thead><tr><th>Адреса</th><th>Тип</th><th>Відстань, м</th>${res.runs.map(r => `<th>seed ${r.seed}</th>`).join("")}<th>Розкид</th></tr></thead>
      <tbody>${order.map(i => `<tr><td>${esc([list[i].street, list[i].house].filter(Boolean).join(", "))}</td>
        <td>${esc(typeName(list[i].type))}</td><td class="num">${list[i].dist}</td>
        ${res.runs.map(r => `<td class="num">${(r.priorities[i] * 100).toFixed(1)}</td>`).join("")}
        <td class="num">±${(res.perBuilding[i].sd * 100).toFixed(2)}</td></tr>`).join("")}</tbody>
    </table></div>
    <div class="hint">Показано 15 адрес з найвищим середнім пріоритетом. Помилка мереж на нових прикладах (MSE): ${res.runs.map(r =>
      `seed ${r.seed} — ${r.report.danger.testMSE.toFixed(4)} / ${r.report.vuln.testMSE.toFixed(4)} / ${r.report.priority.testMSE.toFixed(4)}`).join("; ")}.</div>`;
}

// ---------- Події ----------
map.on("click", e => {
  $("coords").value = e.latlng.lat.toFixed(6) + ", " + e.latlng.lng.toFixed(6);
  search();
});
$("hazard").addEventListener("change", () => { if (rows.length) { score(); render(); } });
$("retrain").addEventListener("click", train);
$("repro").addEventListener("click", runRepro);
$("filter").addEventListener("input", render);
$("go").addEventListener("click", search);
["coords", "radius"].forEach(id => $(id).addEventListener("keydown", e => { if (e.key === "Enter") search(); }));
$("locate").addEventListener("click", () => {
  if (!navigator.geolocation) return setStatus("Браузер не дає доступу до геолокації.", true);
  setStatus("Визначаю, де ти…");
  navigator.geolocation.getCurrentPosition(
    p => { $("coords").value = p.coords.latitude.toFixed(6) + ", " + p.coords.longitude.toFixed(6); search(); },
    () => setStatus("Не вдалося визначити місце. Дозволь доступ до геолокації (працює лише на сайті з https).", true),
    { enableHighAccuracy: true, timeout: 15000 });
});

train();
