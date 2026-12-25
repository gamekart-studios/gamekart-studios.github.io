/* Builds the 3D shapes for the website: the studio controller, the direction pad, the large shapes behind the games
   and the small game pieces.
   Runs in a background worker so the page stays smooth. Units are those of img/controller.svg,
   with the middle of the controller at 0,0, y pointing up and z pointing at the viewer. */
"use strict";

/* Left half of the controller, copied from the picture */
const OUTLINE = "M450 128 L322 128 C304 128 295 121 283 113 C262 100 232 97 204 101 C158 108 127 137 111 183 C83 263 43 372 39 462 " +
  "C36 534 71 584 122 584 C165 584 191 554 216 513 C239 475 259 449 303 446 L450 446";

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/* ---------- Outlines: lists of [x, y] ---------- */

function fromSvg(d, steps) {
  const t = d.match(/[MLC]|-?\d+(?:\.\d+)?/g), out = [];
  let i = 0, x = 0, y = 0, op;
  const num = () => +t[i++];
  while (i < t.length) {
    if (/[MLC]/.test(t[i])) op = t[i++];
    if (op === "C") {
      const p = [x, y, num(), num(), num(), num(), num(), num()];
      for (let s = 1; s <= steps; s++) {
        const u = s / steps, v = 1 - u, a = v * v * v, b = 3 * v * v * u, c = 3 * v * u * u, e = u * u * u;
        out.push([a * p[0] + b * p[2] + c * p[4] + e * p[6], a * p[1] + b * p[3] + c * p[5] + e * p[7]]);
      }
      x = p[6]; y = p[7];
    } else {
      x = num(); y = num(); out.push([x, y]);
    }
  }
  return out.map(([px, py]) => [px - 450, 330 - py]);
}

/* Rounds every corner */
function rounded(points, cut, steps) {
  const out = [], n = points.length;
  points.forEach((p, i) => {
    const toward = q => { const l = Math.hypot(q[0] - p[0], q[1] - p[1]), k = Math.min(cut / l, .5); return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k]; };
    const s = toward(points[(i + n - 1) % n]), e = toward(points[(i + 1) % n]);
    for (let j = 0; j <= steps; j++) {
      const u = j / steps, v = 1 - u;
      out.push([v * v * s[0] + 2 * v * u * p[0] + u * u * e[0], v * v * s[1] + 2 * v * u * p[1] + u * u * e[1]]);
    }
  });
  return out;
}

/* Spaces an outline evenly */
function evenly(points, count) {
  const len = [0];
  points.forEach((p, i) => { const q = points[(i + 1) % points.length]; len.push(len[i] + Math.hypot(q[0] - p[0], q[1] - p[1])); });
  const total = len[points.length], even = [];
  for (let i = 0, s = 0; i < count; i++) {
    const at = i / count * total;
    while (len[s + 1] < at) s++;
    const k = (at - len[s]) / (len[s + 1] - len[s] || 1), p = points[s], q = points[(s + 1) % points.length];
    even.push([p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k]);
  }
  return even;
}

/* Makes sharp tips round: every pass moves each point a little towards its neighbours */
function softened(points, count, passes) {
  let p = evenly(points, count);
  while (passes--) p = p.map(([x, y], i) => { const a = p[(i + count - 1) % count], b = p[(i + 1) % count]; return [(a[0] + 2 * x + b[0]) / 4, (a[1] + 2 * y + b[1]) / 4]; });
  return p;
}

/* Spaces an anticlockwise outline evenly and adds the outward direction at every point */
function edge(points, count) {
  const even = evenly(points, count);
  return even.map((p, i) => {
    const a = even[(i + count - 1) % count], b = even[(i + 1) % count], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return { x: p[0], y: p[1], nx: (b[1] - a[1]) / l, ny: (a[0] - b[0]) / l };
  });
}
const circle = count => Array.from({ length: count }, (_, i) => { const a = i / count * Math.PI * 2; return { x: 0, y: 0, nx: Math.cos(a), ny: Math.sin(a) }; });

/* ---------- Shapes: points (p), the way each point faces (n) and triangles (i) ---------- */

/* Stacks an outline along a profile of [outwards, z] steps, from the back to the front, then closes the front.
   With circle() as the outline this turns a profile like a lathe. */
function loft(line, profile, front = []) {
  const p = [], n = [], idx = [], m = line.length;
  const ring = (point, normal) => line.forEach(l => { p.push(...point(l)); n.push(...normal(l)); });
  profile.forEach(([o, z], k) => {
    const a = profile[Math.max(k - 1, 0)], b = profile[Math.min(k + 1, profile.length - 1)];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, side = (b[1] - a[1]) / l, up = (a[0] - b[0]) / l;
    ring(q => [q.x + q.nx * o, q.y + q.ny * o, z], q => [q.nx * side, q.ny * side, up]);
  });
  const [lastOut, lastZ] = profile[profile.length - 1];
  front.forEach(([scale, dz, slope = 0]) => ring(
    q => [(q.x + q.nx * lastOut) * scale, (q.y + q.ny * lastOut) * scale, lastZ + dz],
    q => { const x = q.x + q.nx * lastOut, y = q.y + q.ny * lastOut, l = Math.hypot(x, y) || 1, s = Math.hypot(slope, 1); return [-x / l * slope / s, -y / l * slope / s, 1 / s]; }));
  for (let k = 0; k < profile.length + front.length - 1; k++) for (let i = 0; i < m; i++) {
    const a = k * m + i, b = k * m + (i + 1) % m;
    idx.push(a, b, b + m, a, b + m, a + m);
  }
  return { p, n, i: idx };
}

function torus(R, r, a, b) {
  const p = [], n = [], idx = [];
  for (let i = 0; i < a; i++) for (let j = 0; j < b; j++) {
    const u = i / a * Math.PI * 2, v = j / b * Math.PI * 2, cu = Math.cos(u), su = Math.sin(u), cv = Math.cos(v), sv = Math.sin(v);
    p.push((R + r * cv) * cu, (R + r * cv) * su, r * sv); n.push(cv * cu, cv * su, sv);
    const c = i * b + j, d = ((i + 1) % a) * b + j, e = ((i + 1) % a) * b + (j + 1) % b, f = i * b + (j + 1) % b;
    idx.push(c, d, e, c, e, f);
  }
  return { p, n, i: idx };
}

/* Skin around every place where f is below zero ("surface nets") */
function skin(min, max, h, f) {
  const [nx, ny, nz] = min.map((v, a) => Math.ceil((max[a] - v) / h) + 1);
  const val = new Float32Array(nx * ny * nz), cell = new Int32Array(nx * ny * nz).fill(-1), at = (i, j, k) => i + nx * (j + ny * k);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) val[at(i, j, k)] = f(min[0] + i * h, min[1] + j * h, min[2] + k * h);
  const p = [], n = [], idx = [];
  const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]], c = new Array(8);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let inside = 0;
    for (let q = 0; q < 8; q++) { c[q] = val[at(i + (q & 1), j + (q >> 1 & 1), k + (q >> 2))]; if (c[q] < 0) inside++; }
    if (inside === 0 || inside === 8) continue;
    let x = 0, y = 0, z = 0, hits = 0;
    for (const [a, b] of EDGES) if (c[a] < 0 !== c[b] < 0) {
      const t = c[a] / (c[a] - c[b]);
      x += (a & 1) + ((b & 1) - (a & 1)) * t; y += (a >> 1 & 1) + ((b >> 1 & 1) - (a >> 1 & 1)) * t; z += (a >> 2) + ((b >> 2) - (a >> 2)) * t; hits++;
    }
    cell[at(i, j, k)] = p.length / 3;
    p.push(min[0] + (i + x / hits) * h, min[1] + (j + y / hits) * h, min[2] + (k + z / hits) * h);
  }
  const quad = (a, b, d, e, keep) => keep ? idx.push(a, b, d, a, d, e) : idx.push(a, d, b, a, e, d);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const s = val[at(i, j, k)] < 0;
    if (i < nx - 1 && j && k && s !== val[at(i + 1, j, k)] < 0) quad(cell[at(i, j - 1, k - 1)], cell[at(i, j, k - 1)], cell[at(i, j, k)], cell[at(i, j - 1, k)], s);
    if (j < ny - 1 && i && k && s !== val[at(i, j + 1, k)] < 0) quad(cell[at(i - 1, j, k - 1)], cell[at(i - 1, j, k)], cell[at(i, j, k)], cell[at(i, j, k - 1)], s);
    if (k < nz - 1 && i && j && s !== val[at(i, j, k + 1)] < 0) quad(cell[at(i - 1, j - 1, k)], cell[at(i, j - 1, k)], cell[at(i, j, k)], cell[at(i - 1, j, k)], s);
  }
  // Move every point exactly onto the surface and read the way it faces
  const e = h * .28;
  for (let q = 0; q < p.length; q += 3) {
    let gx, gy, gz;
    for (let pass = 0; pass < 3; pass++) {
      const x = p[q], y = p[q + 1], z = p[q + 2];
      gx = (f(x + e, y, z) - f(x - e, y, z)) / (2 * e); gy = (f(x, y + e, z) - f(x, y - e, z)) / (2 * e); gz = (f(x, y, z + e) - f(x, y, z - e)) / (2 * e);
      const g = gx * gx + gy * gy + gz * gz || 1;
      if (pass < 2) { const v = clamp(f(x, y, z) / g, -h * .6, h * .6); p[q] -= v * gx; p[q + 1] -= v * gy; p[q + 2] -= v * gz; }
    }
    const l = Math.hypot(gx, gy, gz) || 1; n.push(gx / l, gy / l, gz / l);
  }
  return { p, n, i: idx };
}

/* Distance to the edge of a shape whose two sides mirror each other (positive inside). Takes one half of its outline. */
function edgeField(half, step, x1, y0, y1) {
  const w = Math.ceil(x1 / step) + 2, h = Math.ceil((y1 - y0) / step) + 1, grid = new Float32Array(w * h);
  const all = [...half, ...half.map(([x, y]) => [-x, y]).reverse()];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = i * step, y = y0 + j * step;
    let best = 1e9, inside = false;
    for (let a = 0, b = all.length - 1; a < all.length; b = a++) {
      const p = all[a], q = all[b], ex = q[0] - p[0], ey = q[1] - p[1], fx = x - p[0], fy = y - p[1];
      const t = clamp((fx * ex + fy * ey) / (ex * ex + ey * ey || 1), 0, 1), dx = fx - ex * t, dy = fy - ey * t, d = dx * dx + dy * dy;
      if (d < best) best = d;
      if (p[1] > y !== q[1] > y && x < ex * (y - p[1]) / ey + p[0]) inside = !inside;
    }
    grid[j * w + i] = Math.sqrt(best) * (inside ? 1 : -1);
  }
  /* Reads the distance anywhere, softened a number of times */
  const soft = times => {
    let g = grid;
    for (let r = 0; r < times; r++) {
      const o = g; g = new Float32Array(w * h);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const L = i ? i - 1 : 1, R = Math.min(i + 1, w - 1), U = Math.max(j - 1, 0), D = Math.min(j + 1, h - 1);
        g[j * w + i] = o[j * w + i] * .5 + (o[j * w + L] + o[j * w + R] + o[U * w + i] + o[D * w + i]) * .125;
      }
    }
    return (x, y) => {
      const u = clamp(Math.abs(x) / step, 0, w - 1.001), v = clamp((y - y0) / step, 0, h - 1.001), i = u | 0, j = v | 0, a = u - i, b = v - j, q = j * w + i;
      return (g[q] * (1 - a) + g[q + 1] * a) * (1 - b) + (g[q + w] * (1 - a) + g[q + w + 1] * a) * b;
    };
  };
  return { grid, w, h, soft };
}

/* The same distances as a small picture, for a soft shadow. Mid grey is the edge; "reach" is how far the shadow can fade. */
function shadow(half, step, x1, y1, reach) {
  const { grid, w, h } = edgeField(half, step, x1, -y1, y1);
  return { w, h, step, y1, data: Uint8Array.from(grid, d => clamp(.5 + d / reach / 2, 0, 1) * 255) };
}
function ringShadow(R, r, step, y1, reach) {
  const w = Math.ceil(y1 / step) + 2, h = Math.ceil(2 * y1 / step) + 1;
  return { w, h, step, y1, data: Uint8Array.from({ length: w * h }, (_, i) => clamp(.5 + (r - Math.abs(Math.hypot(i % w * step, (i / w | 0) * step - y1) - R)) / reach / 2, 0, 1) * 255) };
}

/* An inflated shape: "thick" to each side, and flat only further than "round" from its edge */
function balloon(half, thick, round, soften) {
  const far = 74, edgeAt = edgeField(half, 2, far, -far, far).soft(soften);
  return skin([-far, -far, -thick - 8], [far, far, thick + 8], 5, (x, y, z) => (Math.hypot(Math.max(round - edgeAt(x, y), 0) / round, z / thick) - 1) * Math.min(round, thick));
}

/* ---------- Everything the page needs ---------- */

/* Packs shapes so they can be handed over without copying */
function pack(shapes, rest) {
  const models = { shapes: {}, ...rest }, move = [];
  for (const [name, m] of Object.entries(shapes)) {
    const data = new Float32Array(m.p.length * 2);
    for (let v = 0; v < m.p.length; v += 3) data.set([m.p[v], m.p[v + 1], m.p[v + 2], m.n[v], m.n[v + 1], m.n[v + 2]], v * 2);
    const index = new Uint16Array(m.i);
    models.shapes[name] = { data, index };
    move.push(data.buffer, index.buffer);
  }
  return [models, move];
}

/* Comes in two parts, so the controller at the top of the page never waits for the large shapes further down */
function* build() {
  // The controller body: thicker in the middle, rounded at the edge, with hand grips that lean back
  const half = fromSvg(OUTLINE, 14), field = edgeField(half, 4, 440, -280, 260), edgeAt = field.soft(2), softEdgeAt = field.soft(26), ROUND = 52;
  const lean = y => -62 * Math.pow(smooth(285, 590, 330 - y), 1.6);
  const depth = (x, y) => 40 + 12 * (1 - Math.exp(-Math.max(softEdgeAt(x, y), 0) / 50));
  const body = (x, y, z) => (Math.hypot(Math.max(ROUND - edgeAt(x, y), 0) / ROUND, (z - lean(y)) / depth(x, y)) - 1) * 42;
  const front = (x, y) => lean(y) + depth(x, y) * Math.sqrt(1 - Math.min(Math.max(ROUND - edgeAt(x, y), 0) / ROUND, 1) ** 2);

  const plus = cut => rounded([[22, 22], [22, 64], [-22, 64], [-22, 22], [-64, 22], [-64, -22], [-22, -22], [-22, -64], [22, -64], [22, -22], [64, -22], [64, 22]], cut, 10);
  const star = rounded(Array.from({ length: 10 }, (_, i) => { const a = Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 33 : 62; return [Math.cos(a) * r, Math.sin(a) * r]; }), 13, 6);
  const heart = Array.from({ length: 61 }, (_, i) => { const t = i / 60 * Math.PI; return [49.6 * Math.sin(t) ** 3, 3.1 * (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t) + 2.5)]; });
  const left = points => points.filter(([x]) => x <= .01);

  const plusFace = [[.8, 0], [.6, -.1, .02], [.42, -.6, .12], [.28, -1.8, .22], [.14, -3, .12], [0, -3.4]];
  const key = [[0, -4], [0, 1.8], [-.6, 3.4], [-1.6, 4.5], [-3, 5]], keyFace = [[.6, 0], [.3, 0], [0, 0]];

  yield pack({
    body: skin([-430, -272, -112], [430, 246, 66], 9, body),
    trigger: skin([-90, -78, -46], [90, 78, 46], 9, (x, y, z) => (Math.pow(Math.pow(Math.abs(x) / 80, 2.6) + Math.pow(Math.abs(y) / 68, 2.6) + Math.pow(Math.abs(z) / 36, 2.6), 1 / 2.6) - 1) * 50),
    well: loft(circle(72), [[91, -16], [91, -2], [89.5, 1], [86.5, 2.2], [83.5, 1], [81.5, -2], [80, -8], [77, -10.8], [70, -11.5], [40, -12], [0, -12]]),
    plus: loft(edge(plus(9), 160), [[0, -13], [0, 5], [-1, 8.5], [-3.5, 11.3], [-7, 12.5]], plusFace),
    button: loft(circle(48), [[27, -13], [27, 2], [26.6, 7], [25, 11.5], [21.5, 15], [16, 17.4], [8, 18.7], [0, 19]]),
    base: loft(circle(64), [[67, -12], [67, 0], [65, 3.5], [61, 5], [57.5, 3.5], [55.5, -1], [54, -12], [49, -24], [40, -29], [28, -31], [14, -31.5], [0, -31.5]]),
    stick: loft(circle(64), [[15, -4], [14, 30], [18, 34], [36, 36], [44, 38.5], [47.5, 42], [48.3, 46], [47, 50], [43.5, 52.6], [39.5, 53.2], [36, 51.6], [32, 48.4], [22, 46], [11, 45], [0, 44.7]]),
    homeRing: loft(circle(48), [[28, -5], [28, 1], [26.2, 3], [23.5, 3.6], [21, 2.2], [19.5, -1], [18.5, -4], [9, -4.4], [0, -4.4]]),
    homeLight: loft(circle(40), [[17, -5], [17, 1.2], [15.5, 3], [10, 3.9], [5, 4.2], [0, 4.3]]),
    dot: loft(circle(28), [[8, 2], [8, 4.8], [6.8, 6], [4, 6.6], [0, 6.8]]),
    pill: loft(edge(rounded([[22, 9], [-22, 9], [-22, -9], [22, -9]], 8.9, 6), 40), key, keyFace),
    play: loft(edge(rounded([[21, 0], [-15, 16], [-15, -16]], 12, 8), 48), key, keyFace),
    star: balloon(left(star), 21, 21, 10),
    heart: balloon(heart, 25, 27, 12),
    cross: balloon(left(plus(20)), 22, 20, 14),
    ring: torus(38, 13, 48, 20),
    ball: loft(circle(40), Array.from({ length: 21 }, (_, i) => { const a = Math.PI * (i / 20 - .5); return [Math.cos(a) * 40, Math.sin(a) * 40]; })),
  }, {
    shadows: { controller: shadow(half, 14, 560, 420, 80) },
    // Where the controls sit, with the height of the body under them
    at: { wells: [[-226, 94], [226, 94]], sticks: [[-104, -34], [104, -34]], home: [0, 52], wellZ: front(226, 94), stickZ: front(104, -34), homeZ: front(0, 52), keyZ: front(44, 131) },
  });

  // The large shapes behind the games and the contact details. The triangle points up here and is turned on the page.
  const bigPlay = rounded([[0, 60], [-56, -36], [56, -36]], 36, 16);
  const bigStar = rounded(Array.from({ length: 10 }, (_, i) => { const a = Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 40 : 66; return [Math.cos(a) * r, Math.sin(a) * r]; }), 22, 10);
  const bigHeart = softened([...heart.map(([x, y]) => [-x * 1.08, y * 1.12]), ...heart.slice(1, -1).reverse().map(([x, y]) => [x * 1.08, y * 1.12])], 300, 230);

  const puck = [[-9, -22], [-4, -20.5], [-1, -17.5], [0, -13], [0, 4], [-.5, 6.6], [-1.6, 8.9], [-3.2, 10.7], [-5.2, 11.9], [-7.6, 12.5]], flat = [[.75, 0], [.5, 0], [.25, 0], [0, 0]];
  const soft = points => shadow(left(points), 2.5, 105, 105, 16);
  yield pack({
    bigPlus: loft(edge(plus(11), 420), puck, plusFace),
    bigRing: torus(48, 14, 112, 36),
    bigPlay: loft(edge(bigPlay, 300), puck, flat),
    bigStar: loft(edge(bigStar, 400), puck, flat),
    bigHeart: loft(edge(bigHeart, 360), puck, flat),
  }, {
    shadows: { bigPlus: soft(plus(11)), bigRing: ringShadow(48, 14, 2.5, 105, 16), bigPlay: soft(bigPlay), bigStar: soft(bigStar), bigHeart: soft(bigHeart.filter((_, i) => i % 6 === 0)) },
  });
}

if (typeof window === "undefined") self.onmessage = () => { for (const part of build()) self.postMessage(...part); };
