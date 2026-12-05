// Перевірка без браузера:  node tests/check.js
// Навчає мережі з 5 різними seed і друкує точність та відтворюваність.
const M = require("../js/models.js");
const R = require("../js/reproducibility.js");

(async () => {
  const radius = 500, hazard = process.argv[2] || "fire";
  const buildings = R.demoBuildings(radius);
  const t0 = Date.now();
  const res = await R.checkReproducibility(buildings, hazard, radius, [1, 2, 3, 4, 5]);
  console.log(`Ситуація: ${hazard}, радіус ${radius} м, ${buildings.length} тестових будинків, ${((Date.now() - t0) / 1000).toFixed(1)} с`);
  for (const r of res.runs)
    console.log(`seed ${r.seed}: помилка на нових прикладах (MSE) — небезпека ${r.report.danger.testMSE.toFixed(5)}, ` +
      `вразливість ${r.report.vuln.testMSE.toFixed(5)}, пріоритет ${r.report.priority.testMSE.toFixed(5)}`);
  console.log(`Середнє станд. відхилення пріоритету: ${res.meanSD.toFixed(4)}`);
  console.log(`Найбільша різниця для однієї адреси: ${res.maxRange.toFixed(4)}`);
  console.log(`Спірмен між запусками: мін ${res.rhoMin.toFixed(4)}, середнє ${res.rhoMean.toFixed(4)}`);
  console.log(`Спільних у першій десятці: ${res.commonTop} з ${res.k}`);

  // Перевірка сценарію з завдання: дитсадок за 100 м вище за багатоповерхівки,
  // приватні будинки на краю — у кінці
  const model = M.trainAll(1);
  const s = (type, levels, dist) => M.scoreBuilding(model, hazard, { type, levels, dist }, radius).priority.toFixed(3);
  console.log(`Дитсадок 100 м: ${s("kindergarten", 2, 100)}, 9-поверхівка 50 м: ${s("apartments", 9, 50)}, ` +
    `9-поверхівка 250 м: ${s("apartments", 9, 250)}, приватний 480 м: ${s("house", 1, 480)}`);
})();
