// =====================================================================
// models.js — три нейромережі оцінки кризової ситуації
//
//   ШАР 1  ┌ Мережа «Небезпека»:   тип ситуації + відстань  → небезпека 0..1
//          └ Мережа «Вразливість»: дані будинку з OSM        → вразливість 0..1
//   ШАР 2    Мережа «Пріоритет»:   (небезпека, вразливість)  → пріоритет 0..1
//
// Звідки навчальні приклади. Реальної бази «будинок → наскільки терміново
// попереджати» немає, тому приклади генеруються з експертних правил
// (функції teacher… нижче) з додаванням шуму — так імітуються розбіжності
// в оцінках різних експертів. Мережа не знає цих формул: вона бачить лише
// пари «вхід → відповідь» і сама підбирає ваги. Якщо згодом з'являться
// справжні оцінки (наприклад, таблиця від рятувальників), їх достатньо
// підставити замість згенерованих прикладів.
// =====================================================================

const NN = typeof module !== "undefined" ? require("./nn.js") : window.NN;

// ---------- Типи ситуацій ----------
const HAZARDS = [
  { id: "fire",      name: "Пожежа" },
  { id: "gas",       name: "Витік газу" },
  { id: "explosion", name: "Вибух" }
];

// ---------- Типи будинків ----------
// defLevels — скільки поверхів припускаємо, якщо в OSM їх не вказано
const BUILDING_TYPES = [
  { id: "kindergarten", name: "Дитсадок",               defLevels: 2 },
  { id: "school",       name: "Школа / заклад освіти",  defLevels: 3 },
  { id: "hospital",     name: "Лікарня / медзаклад",    defLevels: 4 },
  { id: "apartments",   name: "Багатоквартирний",       defLevels: 5 },
  { id: "house",        name: "Приватний будинок",      defLevels: 1 },
  { id: "other",        name: "Інше / невідомо",        defLevels: 1 }
];
const MAX_LEVELS = 16; // поверховість ділимо на 16, щоб вхід був у межах 0..1

const clamp01 = x => Math.max(0, Math.min(1, x));

// ---------- Перетворення даних у входи мереж ----------
// Входи мережі «Небезпека»: 3 числа «який тип ситуації» (one-hot) + відстань/радіус
function dangerInput(hazardId, distRatio) {
  return HAZARDS.map(h => (h.id === hazardId ? 1 : 0)).concat([clamp01(distRatio)]);
}

// Входи мережі «Вразливість»: 6 чисел «який тип будинку» + поверховість/16
function vulnInput(typeId, levels) {
  return BUILDING_TYPES.map(t => (t.id === typeId ? 1 : 0))
    .concat([Math.min(levels, MAX_LEVELS) / MAX_LEVELS]);
}

// ---------- Експертні правила, з яких генеруються приклади ----------
// Небезпека спадає з відстанню, але по-різному:
//  вибух — дуже різко (ударна хвиля слабшає швидко);
//  пожежа — помірно (вогонь і дим);
//  витік газу — повільно (хмара газу розходиться по всьому колу).
function teacherDanger(hazardId, d) {
  if (hazardId === "explosion") return 1 / (1 + (d / 0.25) ** 2);
  if (hazardId === "fire") return Math.exp(-2.2 * d);
  return 1 - 0.6 * d ** 1.5; // gas
}

// Вразливість = половина «скільки людей» + половина «наскільки важко евакуюватися»
function teacherVuln(typeId, levels) {
  const people = {
    kindergarten: 120, school: 300, hospital: 200,
    apartments: 12 * levels,   // ~12 мешканців на поверх
    house: 4, other: 10 * levels
  }[typeId];
  const difficulty = {
    kindergarten: 1.0,         // діти не евакуюються самі
    hospital: 1.0,             // лежачі хворі
    school: 0.6,
    apartments: Math.min(0.3 + 0.04 * levels, 0.9), // вище поверх — довше сходами
    house: 0.1, other: 0.3
  }[typeId];
  const peopleScore = Math.min(1, Math.log(1 + people) / Math.log(1001));
  return clamp01(0.5 * peopleScore + 0.5 * difficulty);
}

// Пріоритет: головне — щоб було І небезпечно, І вразливо (середнє геометричне),
// плюс невеликий внесок самої небезпеки: біля епіцентру попереджати треба всіх.
function teacherPriority(danger, vuln) {
  return clamp01(0.8 * Math.sqrt(danger * vuln) + 0.2 * danger);
}

// ---------- Генерація навчальних прикладів ----------
const NOISE = 0.02; // розкид «оцінок експертів»

function makeDangerData(n, rng) {
  const X = [], Y = [];
  for (let k = 0; k < n; k++) {
    const h = HAZARDS[Math.floor(rng() * HAZARDS.length)].id;
    const d = rng();
    X.push(dangerInput(h, d));
    Y.push(clamp01(teacherDanger(h, d) + NN.randn(rng) * NOISE));
  }
  return { X, Y };
}

function makeVulnData(n, rng) {
  const X = [], Y = [];
  for (let k = 0; k < n; k++) {
    const t = BUILDING_TYPES[Math.floor(rng() * BUILDING_TYPES.length)];
    // приватні будинки 1–3 поверхи, решта 1–16
    const maxL = t.id === "house" ? 3 : MAX_LEVELS;
    const levels = 1 + Math.floor(rng() * maxL);
    X.push(vulnInput(t.id, levels));
    Y.push(clamp01(teacherVuln(t.id, levels) + NN.randn(rng) * NOISE));
  }
  return { X, Y };
}

function makePriorityData(n, rng) {
  const X = [], Y = [];
  for (let k = 0; k < n; k++) {
    const dg = rng(), vu = rng();
    X.push([dg, vu]);
    Y.push(clamp01(teacherPriority(dg, vu) + NN.randn(rng) * NOISE));
  }
  return { X, Y };
}

// ---------- Навчання всіх трьох мереж з одним seed ----------
const TRAIN_N = 1500, TEST_N = 300;
const SETTINGS = { epochs: 120, lr: 0.01, batch: 32 };

function trainAll(seed) {
  // Від seed залежить усе: навчальні приклади, початкові ваги, порядок прикладів
  const rng = NN.makeRng(seed * 7919 + 13);
  const specs = [
    { key: "danger",   make: makeDangerData,   nIn: 4, nHidden: 8 },
    { key: "vuln",     make: makeVulnData,     nIn: 7, nHidden: 8 },
    { key: "priority", make: makePriorityData, nIn: 2, nHidden: 6 }
  ];
  const result = { seed, nets: {}, report: {} };
  specs.forEach((s, i) => {
    const train = s.make(TRAIN_N, rng), test = s.make(TEST_N, rng);
    const net = new NN.NeuralNet(s.nIn, s.nHidden, seed * 1000 + i);
    const history = net.train(train.X, train.Y, SETTINGS);
    result.nets[s.key] = net;
    result.report[s.key] = {
      trainMSE: history[history.length - 1],
      testMSE: net.mse(test.X, test.Y),
      history
    };
  });
  return result;
}

// ---------- Оцінка однієї адреси ----------
// b = { type, levels, dist },  radius — радіус кола в метрах
function scoreBuilding(model, hazardId, b, radius) {
  const danger = model.nets.danger.predict(dangerInput(hazardId, b.dist / radius));  // шар 1
  const vuln = model.nets.vuln.predict(vulnInput(b.type, b.levels));                // шар 1
  const priority = model.nets.priority.predict([danger, vuln]);                    // шар 2
  return { danger, vuln, priority };
}

// ---------- Тип і поверховість будинку з тегів OpenStreetMap ----------
function classifyOSM(tags, extraAmenity) {
  const b = tags.building || "", a = tags.amenity || extraAmenity || "";
  let levels = parseFloat(String(tags["building:levels"] || "").replace(",", "."));
  const levelsKnown = levels > 0;
  let type;
  if (a === "kindergarten" || a === "childcare" || b === "kindergarten") type = "kindergarten";
  else if (["school", "college", "university"].includes(a) || ["school", "college", "university"].includes(b)) type = "school";
  else if (["hospital", "clinic", "nursing_home"].includes(a) || ["hospital", "clinic"].includes(b) ||
           tags["social_facility"] === "nursing_home") type = "hospital";
  else if (["apartments", "dormitory"].includes(b)) type = "apartments";
  else if (["house", "detached", "semidetached_house", "terrace", "bungalow", "farm"].includes(b)) type = "house";
  else if (["residential", "yes"].includes(b) && levelsKnown) type = levels >= 3 ? "apartments" : "house";
  else type = "other";
  if (!levelsKnown) levels = BUILDING_TYPES.find(t => t.id === type).defLevels;
  return { type, levels: Math.round(levels), levelsKnown };
}

const API = { HAZARDS, BUILDING_TYPES, trainAll, scoreBuilding, classifyOSM,
  teacherDanger, teacherVuln, teacherPriority, dangerInput, vulnInput };
if (typeof module !== "undefined") module.exports = API;
else window.Models = API;
