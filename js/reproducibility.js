// =====================================================================
// reproducibility.js — перевірка відтворюваності
//
// Навчаємо всі три мережі кілька разів з різними seed (різні навчальні
// приклади, різні початкові ваги, різний порядок навчання) і дивимось,
// наскільки збігаються пріоритети для тих самих адрес.
//
// Показники:
//  • середнє стандартне відхилення пріоритету адреси між запусками;
//  • найбільша різниця пріоритету однієї адреси між запусками;
//  • коефіцієнт рангової кореляції Спірмена між кожною парою запусків
//    (1 — порядок адрес у списку повністю однаковий);
//  • скільки адрес з першої десятки збігаються в усіх запусках.
// =====================================================================

const M = typeof module !== "undefined" ? require("./models.js") : window.Models;

// Ранги значень (1 = найбільше), однакові значення отримують середній ранг
function ranks(values) {
  const order = values.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]);
  const r = new Array(values.length);
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    for (let k = i; k <= j; k++) r[order[k][1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return r;
}

// Кореляція Спірмена = кореляція Пірсона між рангами
function spearman(a, b) {
  const ra = ranks(a), rb = ranks(b), n = a.length;
  const ma = ra.reduce((s, x) => s + x, 0) / n, mb = rb.reduce((s, x) => s + x, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (ra[i] - ma) * (rb[i] - mb);
    da += (ra[i] - ma) ** 2;
    db += (rb[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 1;
}

function topK(values, k) {
  return new Set(values.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]).slice(0, k).map(x => x[1]));
}

// buildings — масив { type, levels, dist }; seeds — масив чисел
// onProgress(i, total) — щоб показувати хід навчання на сторінці
async function checkReproducibility(buildings, hazardId, radius, seeds, onProgress) {
  const runs = [];
  for (let i = 0; i < seeds.length; i++) {
    onProgress && onProgress(i, seeds.length);
    await new Promise(r => setTimeout(r, 0)); // даємо сторінці перемалюватися
    const model = M.trainAll(seeds[i]);
    runs.push({
      seed: seeds[i],
      report: model.report,
      priorities: buildings.map(b => M.scoreBuilding(model, hazardId, b, radius).priority)
    });
  }
  onProgress && onProgress(seeds.length, seeds.length);

  const n = buildings.length;
  // Розкид для кожної адреси
  const perBuilding = [];
  for (let j = 0; j < n; j++) {
    const vals = runs.map(r => r.priorities[j]);
    const mean = vals.reduce((s, x) => s + x, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((s, x) => s + (x - mean) ** 2, 0) / vals.length);
    perBuilding.push({ mean, sd, range: Math.max(...vals) - Math.min(...vals) });
  }
  // Попарні кореляції Спірмена
  const rho = [];
  for (let a = 0; a < runs.length; a++)
    for (let b = a + 1; b < runs.length; b++)
      rho.push(spearman(runs[a].priorities, runs[b].priorities));
  // Перша десятка
  const k = Math.min(10, n);
  const tops = runs.map(r => topK(r.priorities, k));
  const commonTop = [...tops[0]].filter(i => tops.every(t => t.has(i))).length;

  return {
    runs, perBuilding, k, commonTop,
    meanSD: perBuilding.reduce((s, x) => s + x.sd, 0) / Math.max(n, 1),
    maxRange: Math.max(0, ...perBuilding.map(x => x.range)),
    rhoMin: rho.length ? Math.min(...rho) : 1,
    rhoMean: rho.length ? rho.reduce((s, x) => s + x, 0) / rho.length : 1
  };
}

// Невеликий набір «тестових будинків» — щоб перевірку можна було
// запустити навіть без пошуку адрес на карті
function demoBuildings(radius) {
  const list = [];
  const types = [["kindergarten", 2], ["school", 3], ["hospital", 5], ["apartments", 9],
                 ["apartments", 5], ["house", 1], ["house", 2], ["other", 1]];
  for (const [type, levels] of types)
    for (const f of [0.05, 0.2, 0.4, 0.6, 0.8, 0.95])
      list.push({ type, levels, dist: Math.round(f * radius) });
  return list;
}

const R = { checkReproducibility, spearman, demoBuildings };
if (typeof module !== "undefined") module.exports = R;
else window.Repro = R;
