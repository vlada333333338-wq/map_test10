// =====================================================================
// nn.js — маленька нейромережа (багатошаровий перцептрон), написана
// з нуля без бібліотек, щоб кожен крок можна було пояснити.
//
// Будова:  входи → прихований шар (tanh) → один вихід (сигмоїда, 0..1)
// Навчання: метод зворотного поширення помилки (backpropagation)
//           + оптимізатор Adam, функція втрат — середньоквадратична (MSE).
// =====================================================================

// Генератор псевдовипадкових чисел із зерном (seed), алгоритм mulberry32.
// Однаковий seed → однакова послідовність «випадкових» чисел → однакова мережа.
function makeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Нормально розподілене випадкове число (перетворення Бокса — Мюллера)
function randn(rng) {
  const u = 1 - rng(), v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const sigmoid = x => 1 / (1 + Math.exp(-x));

class NeuralNet {
  // nIn — кількість входів, nHidden — нейронів у прихованому шарі
  constructor(nIn, nHidden, seed) {
    this.nIn = nIn;
    this.nHidden = nHidden;
    const rng = makeRng(seed);
    // Початкові ваги — малі випадкові числа (ініціалізація Ксав'є).
    // Саме тут seed впливає на результат: різні seed → різний старт.
    const s1 = Math.sqrt(1 / nIn), s2 = Math.sqrt(1 / nHidden);
    this.W1 = Array.from({ length: nHidden }, () => Array.from({ length: nIn }, () => randn(rng) * s1));
    this.b1 = new Array(nHidden).fill(0);
    this.W2 = Array.from({ length: nHidden }, () => randn(rng) * s2);
    this.b2 = 0;
    this.rng = rng;
  }

  // Пряме проходження: рахуємо вихід мережі для одного прикладу x
  forward(x) {
    const h = new Array(this.nHidden);
    let z = this.b2;
    for (let j = 0; j < this.nHidden; j++) {
      let s = this.b1[j];
      for (let i = 0; i < this.nIn; i++) s += this.W1[j][i] * x[i];
      h[j] = Math.tanh(s);
      z += this.W2[j] * h[j];
    }
    return { h, y: sigmoid(z) };
  }

  predict(x) { return this.forward(x).y; }

  // Навчання на наборі прикладів X (входи) і Y (правильні відповіді)
  train(X, Y, { epochs = 150, lr = 0.01, batch = 32 } = {}) {
    const P = [this.W1.flat(), this.b1, this.W2, [this.b2]];
    // Стан оптимізатора Adam: «середній градієнт» m і «середній квадрат» v
    const m = P.map(p => new Array(p.length).fill(0));
    const v = P.map(p => new Array(p.length).fill(0));
    const b1 = 0.9, b2 = 0.999, eps = 1e-8;
    let step = 0;
    const idx = X.map((_, i) => i);
    const history = [];

    for (let ep = 0; ep < epochs; ep++) {
      // Перемішуємо приклади (теж через seed, щоб усе було відтворюваним)
      for (let i = idx.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        [idx[i], idx[j]] = [idx[j], idx[i]];
      }
      let lossSum = 0;
      for (let start = 0; start < idx.length; start += batch) {
        const part = idx.slice(start, start + batch);
        // Градієнти для кожної групи параметрів
        const g = P.map(p => new Array(p.length).fill(0));
        for (const k of part) {
          const x = X[k], { h, y } = this.forward(x);
          const err = y - Y[k];
          lossSum += err * err;
          // Зворотне поширення помилки:
          const dz = 2 * err * y * (1 - y) / part.length; // похідна MSE × похідна сигмоїди
          g[3][0] += dz;
          for (let j = 0; j < this.nHidden; j++) {
            g[2][j] += dz * h[j];
            const dh = dz * this.W2[j] * (1 - h[j] * h[j]); // похідна tanh
            g[1][j] += dh;
            for (let i = 0; i < this.nIn; i++) g[0][j * this.nIn + i] += dh * x[i];
          }
        }
        // Крок Adam: оновлюємо всі ваги
        step++;
        for (let p = 0; p < P.length; p++) {
          for (let i = 0; i < P[p].length; i++) {
            m[p][i] = b1 * m[p][i] + (1 - b1) * g[p][i];
            v[p][i] = b2 * v[p][i] + (1 - b2) * g[p][i] * g[p][i];
            const mh = m[p][i] / (1 - b1 ** step), vh = v[p][i] / (1 - b2 ** step);
            P[p][i] -= lr * mh / (Math.sqrt(vh) + eps);
          }
        }
        // Повертаємо оновлені значення у звичну форму
        for (let j = 0; j < this.nHidden; j++)
          for (let i = 0; i < this.nIn; i++) this.W1[j][i] = P[0][j * this.nIn + i];
        this.b2 = P[3][0];
      }
      history.push(lossSum / X.length);
    }
    return history; // помилка (MSE) після кожної епохи
  }

  // Середньоквадратична помилка на наборі, якого мережа не бачила
  mse(X, Y) {
    let s = 0;
    for (let k = 0; k < X.length; k++) { const e = this.predict(X[k]) - Y[k]; s += e * e; }
    return s / X.length;
  }
}

if (typeof module !== "undefined") module.exports = { NeuralNet, makeRng, randn };
else window.NN = { NeuralNet, makeRng, randn };
