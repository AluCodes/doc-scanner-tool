/**
 * scanner-core.js: document scanning maths. No dependencies, no DOM.
 *
 * Images are plain { data, width, height } objects with RGBA bytes, so a canvas
 * ImageData works directly and the same code runs in a browser, Worker or Node.
 * Corners are always [topLeft, topRight, bottomRight, bottomLeft] as {x, y}.
 */

const DETECT_SIZE = 400; // long side used to find the page
const PAPER_RATIO = { a4: Math.SQRT2, letter: 11 / 8.5 };
const PAPER_POINTS = { a4: [595.28, 841.89], letter: [612, 792] };

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/* ------------------------------------------------------------------ */
/* Edge detection                                                      */
/* ------------------------------------------------------------------ */

/**
 * Find the page in a photo.
 * @returns {{ corners, found: boolean, score: number }}
 *   When found is false, corners is the whole photo (right for flat scans).
 */
export function detectDocument(img) {
  const scale = Math.min(1, DETECT_SIZE / Math.max(img.width, img.height));
  const w = Math.max(16, Math.round(img.width * scale));
  const h = Math.max(16, Math.round(img.height * scale));
  const planes = toPlanes(img, w, h);

  // Pass 1 keeps thin shadows (white page on a white desk).
  // Pass 2 wipes out text first (busy page on a plain desk).
  const raw = planes.map((p) => blur(blur(p, w, h), w, h));
  const radius = Math.round(Math.max(w, h) / 70);
  const closed = [blur(close(raw[0], w, h, radius), w, h), raw[1], raw[2]];

  let best = null;
  for (const variant of [raw, closed]) {
    const quad = findQuad(gradients(variant, w, h), w, h);
    if (quad && (!best || quad.score > best.score)) best = quad;
  }

  if (!best || best.score < 0.78) {
    return { corners: frameCorners(img.width, img.height), found: false, score: best ? best.score : 0 };
  }
  const sx = img.width / w;
  const sy = img.height / h;
  const rough = best.corners.map((p) => ({ x: (p.x + 0.5) * sx - 0.5, y: (p.y + 0.5) * sy - 0.5 }));
  const refined = refineCorners(img, rough, best.onBorder, Math.max(sx, sy));
  return {
    corners: orderCorners(refined).map((p) => ({
      x: clamp(p.x, 0, img.width - 1),
      y: clamp(p.y, 0, img.height - 1),
    })),
    found: true,
    score: best.score,
  };
}

export const frameCorners = (width, height) => [
  { x: 0, y: 0 }, { x: width - 1, y: 0 }, { x: width - 1, y: height - 1 }, { x: 0, y: height - 1 },
];

/** Area-averaged downscale into brightness + two colour-difference planes. */
function toPlanes(img, w, h) {
  const { data, width, height } = img;
  const n = w * h;
  const lum = new Float32Array(n);
  const c1 = new Float32Array(n);
  const c2 = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / w));
      let r = 0, g = 0, b = 0;
      for (let j = y0; j < y1; j++) {
        for (let i = x0, k = (j * width + x0) * 4; i < x1; i++, k += 4) {
          r += data[k]; g += data[k + 1]; b += data[k + 2];
        }
      }
      const area = (y1 - y0) * (x1 - x0);
      r /= area; g /= area; b /= area;
      const i = y * w + x;
      lum[i] = 0.3 * r + 0.59 * g + 0.11 * b;
      c1[i] = r - g;
      c2[i] = (r + g) / 2 - b;
    }
  }
  return [lum, c1, c2];
}

function blur(src, w, h) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      tmp[i] = (src[x ? i - 1 : i] + 2 * src[i] + src[x < w - 1 ? i + 1 : i]) / 4;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      out[i] = (tmp[y ? i - w : i] + 2 * tmp[i] + tmp[y < h - 1 ? i + w : i]) / 4;
    }
  }
  return out;
}

/** Sliding max (sign = 1) or min (sign = -1) over a square window. */
function slide(src, w, h, r, sign) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = -Infinity;
      for (let i = Math.max(0, x - r), e = Math.min(w - 1, x + r); i <= e; i++) m = Math.max(m, sign * src[y * w + i]);
      tmp[y * w + x] = m;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = -Infinity;
      for (let j = Math.max(0, y - r), e = Math.min(h - 1, y + r); j <= e; j++) m = Math.max(m, tmp[j * w + x]);
      out[y * w + x] = sign * m;
    }
  }
  return out;
}

/** Morphological closing: removes dark marks (text) smaller than the window. */
const close = (src, w, h, r) => slide(slide(src, w, h, r, 1), w, h, r, -1);

/** Per-pixel gradient, taken from whichever plane changes fastest there. */
function gradients(planes, w, h) {
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const mag = new Float32Array(w * h);
  for (const p of planes) {
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const dx = (p[i - w + 1] + 2 * p[i + 1] + p[i + w + 1] - p[i - w - 1] - 2 * p[i - 1] - p[i + w - 1]) / 8;
        const dy = (p[i + w - 1] + 2 * p[i + w] + p[i + w + 1] - p[i - w - 1] - 2 * p[i - w] - p[i - w + 1]) / 8;
        const m = Math.hypot(dx, dy);
        if (m > mag[i]) { mag[i] = m; gx[i] = dx; gy[i] = dy; }
      }
    }
  }
  return { gx, gy, mag };
}

function findQuad(grad, w, h) {
  const lines = houghLines(grad, w, h, 22);
  // The photo frame can stand in for a side when the page runs off the edge.
  const borders = [
    { a: 1, b: 0, c: 1 }, { a: 1, b: 0, c: w - 2 },
    { a: 0, b: 1, c: 1 }, { a: 0, b: 1, c: h - 2 },
  ].map((l) => ({ ...l, border: true }));
  const all = [...lines.map((l) => profileLine(l, grad, w, h)), ...borders];

  // Opposite sides: roughly parallel lines that are a useful distance apart.
  const pairs = [];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const dot = all[i].a * all[j].a + all[i].b * all[j].b;
      if (Math.abs(dot) > 0.8) pairs.push([all[i], all[j]]);
    }
  }

  const cx = w / 2, cy = h / 2;
  const mx = w * 0.06, my = h * 0.06;
  let best = null;
  for (let i = 0; i < pairs.length; i++) {
    const [p, q] = pairs[i];
    for (let j = i + 1; j < pairs.length; j++) {
      const [r, s] = pairs[j];
      if (Math.abs(p.a * r.a + p.b * r.b) > 0.65) continue;
      const borderCount = !!p.border + !!q.border + !!r.border + !!s.border;
      if (borderCount > 2) continue;
      const c = [cross(p, r), cross(p, s), cross(q, s), cross(q, r)];
      if (c.some((v) => !v || v.x < -mx || v.y < -my || v.x > w + mx || v.y > h + my)) continue;
      if (!isConvex(c)) continue;
      const area = Math.abs(polygonArea(c)) / (w * h);
      if (area < 0.08) continue;

      const mid = { x: (c[0].x + c[1].x + c[2].x + c[3].x) / 4, y: (c[0].y + c[1].y + c[2].y + c[3].y) / 4 };
      const sides = [[p, c[0], c[1]], [s, c[1], c[2]], [q, c[2], c[3]], [r, c[3], c[0]]];
      let sum = 0, min = 1, sign = 0, over = 0;
      for (const [line, a, b] of sides) {
        const m = measureSide(line, a, b, mid);
        sum += m.support; min = Math.min(min, m.support); sign += m.sign; over += m.overrun;
      }
      const off = Math.hypot(mid.x - cx, mid.y - cy) / Math.hypot(w, h);
      const score =
        0.5 * (sum / 4) + 0.25 * min + 0.12 * Math.abs(sign / 4) + 0.28 * Math.sqrt(area) -
        0.16 * (over / 4) - 0.1 * off;
      if (!best || score > best.score) {
        best = { score, corners: c, onBorder: [p, s, q, r].map((l) => !!l.border) };
      }
    }
  }
  return best;
}

/** Gradient-guided Hough transform. Lines are a*x + b*y = c with unit normal. */
function houghLines({ gx, gy, mag }, w, h, count) {
  const T = 180;
  const diag = Math.ceil(Math.hypot(w, h));
  const R = 2 * diag + 1;
  const acc = new Float32Array(T * R);
  const cos = new Float32Array(T), sin = new Float32Array(T);
  for (let t = 0; t < T; t++) { cos[t] = Math.cos((t * Math.PI) / T); sin[t] = Math.sin((t * Math.PI) / T); }

  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      const m = mag[i];
      if (m < 1.6) continue;
      // Keep only ridge pixels along the gradient direction.
      const step = Math.abs(gx[i]) > Math.abs(gy[i]) * 2.4 ? 1
        : Math.abs(gy[i]) > Math.abs(gx[i]) * 2.4 ? w
        : gx[i] * gy[i] > 0 ? w + 1 : w - 1;
      if (m < mag[i - step] || m < mag[i + step]) continue;
      const t0 = Math.round((Math.atan2(gy[i], gx[i]) * T) / Math.PI);
      const vote = Math.min(1, m / 8) + 0.15;
      for (let d = -4; d <= 4; d++) {
        const t = (((t0 + d) % T) + T) % T;
        acc[t * R + Math.round(x * cos[t] + y * sin[t]) + diag] += vote * (1 - Math.abs(d) / 8);
      }
    }
  }

  const lines = [];
  while (lines.length < count) {
    let top = 0, at = -1;
    for (let i = 1; i < acc.length - 1; i++) {
      const v = acc[i] + 0.5 * (acc[i - 1] + acc[i + 1]);
      if (v > top) { top = v; at = i; }
    }
    if (at < 0 || top < Math.min(w, h) * 0.1) break;
    const t = Math.floor(at / R);
    const rho = at % R - diag;
    lines.push({ a: cos[t], b: sin[t], c: rho });
    // Clear the neighbourhood, measured mid-frame so near-duplicates go too.
    const px = w / 2, py = h / 2;
    const along = -sin[t] * px + cos[t] * py;
    for (let d = -7; d <= 7; d++) {
      let tt = t + d, flip = 1;
      if (tt < 0) { tt += T; flip = -1; } else if (tt >= T) { tt -= T; flip = -1; }
      const centre = flip * (rho * Math.cos((d * Math.PI) / T) + along * Math.sin((d * Math.PI) / T));
      const reach = 5 + Math.abs(d);
      for (let r = Math.round(centre) - reach; r <= centre + reach; r++) {
        if (r >= -diag && r <= diag) acc[tt * R + r + diag] = 0;
      }
    }
  }
  return lines;
}

/** Running totals of edge strength along a line, so any segment is O(1). */
function profileLine(line, { gx, gy, mag }, w, h) {
  const { a, b, c } = line;
  const L = Math.ceil(Math.hypot(w, h)) + 2;
  const support = new Float32Array(2 * L + 2);
  const signed = new Float32Array(2 * L + 2);
  const inside = new Float32Array(2 * L + 2);
  for (let t = -L; t <= L; t++) {
    const bx = a * c - b * t, by = b * c + a * t;
    let bestS = 0, bestSigned = 0, valid = 0;
    if (bx >= 1 && by >= 1 && bx < w - 1 && by < h - 1) {
      valid = 1;
      for (let d = -2.5; d <= 2.5; d++) {
        const x = Math.round(bx + a * d), y = Math.round(by + b * d);
        if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
        const i = y * w + x;
        const along = gx[i] * a + gy[i] * b;
        if (Math.abs(along) < 0.88 * mag[i]) continue;
        const s = clamp((Math.abs(along) - 1.2) / 5, 0, 1);
        if (s > bestS) { bestS = s; bestSigned = Math.sign(along) * s; }
      }
    }
    const k = t + L;
    support[k + 1] = support[k] + bestS;
    signed[k + 1] = signed[k] + bestSigned;
    inside[k + 1] = inside[k] + valid;
  }
  return { ...line, L, support, signed, inside };
}

function measureSide(line, p, q, mid) {
  if (line.border) return { support: 0.5, sign: 0, overrun: 0.2 };
  const pos = (v) => clamp(Math.round(-line.b * v.x + line.a * v.y) + line.L, 0, 2 * line.L);
  let t0 = pos(p), t1 = pos(q);
  if (t0 > t1) [t0, t1] = [t1, t0];
  const len = Math.max(1, t1 - t0);
  const total = (arr, i, j) => arr[clamp(j, 0, arr.length - 1)] - arr[clamp(i, 0, arr.length - 1)];
  const support = total(line.support, t0, t1) / len;
  const outward = line.a * mid.x + line.b * mid.y > line.c ? -1 : 1;
  const sign = (outward * total(line.signed, t0, t1)) / len;
  // A real page side stops at its corners; a desk edge or table rule carries on.
  const reach = Math.round(len * 0.15) + 4, gap = 4;
  const beyond = total(line.inside, t0 - gap - reach, t0 - gap) + total(line.inside, t1 + gap, t1 + gap + reach);
  const overrun = beyond > 4
    ? (total(line.support, t0 - gap - reach, t0 - gap) + total(line.support, t1 + gap, t1 + gap + reach)) / beyond
    : 0;
  return { support, sign, overrun };
}

function cross(l, m) {
  const det = l.a * m.b - m.a * l.b;
  if (Math.abs(det) < 1e-6) return null;
  return { x: (l.c * m.b - m.c * l.b) / det, y: (l.a * m.c - m.a * l.c) / det };
}

function polygonArea(p) {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    s += p[i].x * q.y - q.x * p[i].y;
  }
  return s / 2;
}

/** True when the four corners make a usable page shape (no folds or slivers). */
export function isConvex(p) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = p[i], b = p[(i + 1) % 4], c = p[(i + 2) % 4];
    const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y;
    const sin = (ux * vy - uy * vx) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1);
    if (Math.abs(sin) < 0.17) return false;
    if (sign && Math.sign(sin) !== sign) return false;
    sign = Math.sign(sin);
  }
  return true;
}

/** Clockwise from the corner nearest the top left. */
export function orderCorners(points) {
  const cx = points.reduce((s, p) => s + p.x, 0) / 4;
  const cy = points.reduce((s, p) => s + p.y, 0) / 4;
  const p = [...points].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  let start = 0;
  for (let i = 1; i < 4; i++) if (p[i].x + p[i].y < p[start].x + p[start].y) start = i;
  return [0, 1, 2, 3].map((i) => p[(start + i) % 4]);
}

/** Re-fit each side against the larger image for sub-pixel corners. */
function refineCorners(img, corners, onBorder, reachPx) {
  const { data, width, height } = img;
  const reach = Math.max(3, reachPx * 3.5);
  const step = Math.max(1, reach / 14);
  const at = (x, y, out) => {
    const i = (clamp(Math.round(y), 0, height - 1) * width + clamp(Math.round(x), 0, width - 1)) * 4;
    out[0] = data[i]; out[1] = data[i + 1]; out[2] = data[i + 2];
  };
  const lines = corners.map((p, side) => {
    const q = corners[(side + 1) % 4];
    const len = dist(p, q);
    const a = -(q.y - p.y) / len, b = (q.x - p.x) / len;
    const original = { a, b, c: a * p.x + b * p.y };
    if (onBorder[side]) return original;
    const pts = [];
    const u = [0, 0, 0], v = [0, 0, 0];
    for (let k = 0; k < 60; k++) {
      const f = 0.06 + (0.88 * k) / 59;
      const mx = p.x + (q.x - p.x) * f, my = p.y + (q.y - p.y) * f;
      let top = 0, atD = 0;
      for (let d = -reach; d <= reach; d += step) {
        let diff = 0;
        // Average a few samples along the side to calm noise and grain.
        for (let e = -2; e <= 2; e++) {
          const ox = b * e * step, oy = -a * e * step;
          at(mx + a * (d - step) + ox, my + b * (d - step) + oy, u);
          at(mx + a * (d + step) + ox, my + b * (d + step) + oy, v);
          diff += v[0] + v[1] + v[2] - u[0] - u[1] - u[2];
        }
        const s = Math.abs(diff) * (1 - 0.4 * Math.abs(d) / reach);
        if (s > top) { top = s; atD = d; }
      }
      if (top > 60) pts.push({ t: f * len, d: atD });
    }
    if (pts.length < 20) return original;
    // d = m*t + k, dropping outliers each round.
    let m = 0, k = median(pts.map((o) => o.d)), keep = pts;
    for (const tol of [reach * 0.6, reach * 0.35, reach * 0.2]) {
      const near = pts.filter((o) => Math.abs(o.d - m * o.t - k) <= tol);
      if (near.length < 18) break;
      keep = near;
      const n = keep.length;
      const st = keep.reduce((s, o) => s + o.t, 0) / n, sd = keep.reduce((s, o) => s + o.d, 0) / n;
      let num = 0, den = 0;
      for (const o of keep) { num += (o.t - st) * (o.d - sd); den += (o.t - st) ** 2; }
      m = den ? num / den : 0;
      k = sd - m * st;
    }
    if (keep.length < 25) return original;
    const p2 = { x: p.x + a * k, y: p.y + b * k };
    const q2 = { x: q.x + a * (m * len + k), y: q.y + b * (m * len + k) };
    const l2 = dist(p2, q2);
    const a2 = -(q2.y - p2.y) / l2, b2 = (q2.x - p2.x) / l2;
    return { a: a2, b: b2, c: a2 * p2.x + b2 * p2.y };
  });
  const out = corners.map((p, i) => {
    const c = cross(lines[(i + 3) % 4], lines[i]);
    return c && dist(c, p) < reach * 2.5 ? c : p;
  });
  return isConvex(out) ? out : corners;
}

function median(v) {
  const s = [...v].sort((a, b) => a - b);
  return s[s.length >> 1];
}

/* ------------------------------------------------------------------ */
/* Flattening                                                          */
/* ------------------------------------------------------------------ */

/**
 * Height / width of the real page, corrected for camera angle
 * (Zhang & He, "Whiteboard scanning and image enhancement").
 */
export function estimateRatio(corners, imgW, imgH) {
  const [tl, tr, br, bl] = corners;
  const flat = (dist(tl, bl) + dist(tr, br)) / (dist(tl, tr) + dist(bl, br));
  const u0 = imgW / 2, v0 = imgH / 2;
  const P = (p) => [p.x - u0, p.y - v0, 1];
  const X = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const D = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const m1 = P(tl), m2 = P(tr), m3 = P(bl), m4 = P(br);
  const k2 = D(X(m1, m4), m3) / D(X(m2, m4), m3);
  const k3 = D(X(m1, m4), m2) / D(X(m3, m4), m2);
  const n2 = m2.map((v, i) => k2 * v - m1[i]);
  const n3 = m3.map((v, i) => k3 * v - m1[i]);
  const f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
  const size = Math.max(imgW, imgH);
  // Near head-on shots have no usable perspective, so side lengths are better.
  if (!Number.isFinite(f2) || f2 < (0.4 * size) ** 2 || f2 > (4 * size) ** 2) return flat;
  const len = (n) => Math.sqrt((n[0] ** 2 + n[1] ** 2) / f2 + n[2] ** 2);
  const ratio = len(n3) / len(n2);
  return ratio > flat * 0.6 && ratio < flat * 1.7 ? ratio : flat;
}

/**
 * Output shape for a page.
 * @param paper "auto" | "a4" | "letter"
 * @returns {{ ratio: number, points: [number, number] }} points = PDF page size
 */
export function pageShape(corners, imgW, imgH, paper = "auto") {
  const est = estimateRatio(corners, imgW, imgH);
  const tall = est >= 1;
  let kind = paper;
  if (paper === "auto") {
    const r = tall ? est : 1 / est;
    kind = Math.abs(r / PAPER_RATIO.a4 - 1) < 0.045 ? "a4" : null;
  }
  if (kind) {
    const ratio = tall ? PAPER_RATIO[kind] : 1 / PAPER_RATIO[kind];
    const [a, b] = PAPER_POINTS[kind];
    return { ratio, points: tall ? [a, b] : [b, a] };
  }
  return { ratio: est, points: tall ? [841.89 / est, 841.89] : [841.89, 841.89 * est] };
}

/** Cut the page out of the photo and flatten it. */
export function warpDocument(img, corners, { ratio, maxSide = 3508 } = {}) {
  const [tl, tr, br, bl] = corners;
  const r = ratio || estimateRatio(corners, img.width, img.height);
  let w = Math.max(dist(tl, tr), dist(bl, br), Math.max(dist(tl, bl), dist(tr, br)) / r);
  w = Math.min(w, maxSide, maxSide / r);
  const W = Math.max(1, Math.round(w)), H = Math.max(1, Math.round(w * r));
  const m = squareToQuad(corners);
  const { data: src, width: sw, height: sh } = img;
  const out = new Uint8ClampedArray(W * H * 4);
  const ex = sw - 1.001, ey = sh - 1.001;
  for (let y = 0, o = 0; y < H; y++) {
    const v = (y + 0.5) / H;
    for (let x = 0; x < W; x++, o += 4) {
      const u = (x + 0.5) / W;
      const z = m[6] * u + m[7] * v + 1;
      const sx = clamp((m[0] * u + m[1] * v + m[2]) / z, 0, ex);
      const sy = clamp((m[3] * u + m[4] * v + m[5]) / z, 0, ey);
      const x0 = sx | 0, y0 = sy | 0;
      const fx = sx - x0, fy = sy - y0;
      const i = (y0 * sw + x0) * 4, j = i + sw * 4;
      const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, d = fx * fy;
      out[o] = src[i] * a + src[i + 4] * b + src[j] * c + src[j + 4] * d;
      out[o + 1] = src[i + 1] * a + src[i + 5] * b + src[j + 1] * c + src[j + 5] * d;
      out[o + 2] = src[i + 2] * a + src[i + 6] * b + src[j + 2] * c + src[j + 6] * d;
      out[o + 3] = 255;
    }
  }
  return { data: out, width: W, height: H };
}

/** Projective map from the unit square to a quad (Heckbert). */
function squareToQuad([p0, p1, p2, p3]) {
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, sx = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, sy = p0.y - p1.y + p2.y - p3.y;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det;
  return [
    p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x,
    p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y, g, h,
  ];
}

/* ------------------------------------------------------------------ */
/* Looks                                                               */
/* ------------------------------------------------------------------ */

/**
 * Clean up a flattened page in place.
 * @param look "original" | "clean" | "grey" | "bw"
 */
export function applyLook(img, look = "clean") {
  if (look === "original") return img;
  const { data, width: w, height: h } = img;
  const light = paperLight(img);
  // Levels after the lighting is evened out, as fractions of paper white.
  const [lo, hi] = look === "bw" ? [0.56, 0.76] : [0.12, 0.93];
  const curve = new Uint8ClampedArray(1025);
  for (let i = 0; i <= 1024; i++) curve[i] = 255 * clamp((i / 1024 - lo) / (hi - lo), 0, 1);

  const { gw, gh, planes } = light;
  const row = [new Float32Array(gw), new Float32Array(gw), new Float32Array(gw)];
  for (let y = 0, o = 0; y < h; y++) {
    const gy = clamp(((y + 0.5) * gh) / h - 0.5, 0, gh - 1.001);
    const y0 = gy | 0, fy = gy - y0;
    for (let c = 0; c < 3; c++) {
      for (let x = 0; x < gw; x++) row[c][x] = planes[c][y0 * gw + x] * (1 - fy) + planes[c][(y0 + 1) * gw + x] * fy;
    }
    for (let x = 0; x < w; x++, o += 4) {
      const gx = clamp(((x + 0.5) * gw) / w - 0.5, 0, gw - 1.001);
      const x0 = gx | 0, fx = gx - x0;
      const r = data[o] / (row[0][x0] * (1 - fx) + row[0][x0 + 1] * fx);
      const g = data[o + 1] / (row[1][x0] * (1 - fx) + row[1][x0 + 1] * fx);
      const b = data[o + 2] / (row[2][x0] * (1 - fx) + row[2][x0 + 1] * fx);
      if (look === "clean") {
        data[o] = curve[Math.min(1024, (r * 1024) | 0)];
        data[o + 1] = curve[Math.min(1024, (g * 1024) | 0)];
        data[o + 2] = curve[Math.min(1024, (b * 1024) | 0)];
      } else {
        const l = curve[Math.min(1024, ((0.3 * r + 0.59 * g + 0.11 * b) * 1024) | 0)];
        data[o] = data[o + 1] = data[o + 2] = l;
      }
    }
  }
  return img;
}

/** Estimate how bright blank paper is across the page (shadows, lamp colour). */
function paperLight({ data, width: w, height: h }) {
  const cell = Math.max(2, Math.round(Math.max(w, h) / 90));
  const gw = Math.max(2, Math.ceil(w / cell)), gh = Math.max(2, Math.ceil(h / cell));
  const stride = Math.max(1, cell >> 3);
  const planes = [0, 1, 2].map((c) => {
    let p = new Float32Array(gw * gh);
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const hist = new Uint16Array(64);
        let n = 0;
        const yEnd = Math.min(h, Math.floor(((gy + 1) * h) / gh)), xEnd = Math.min(w, Math.floor(((gx + 1) * w) / gw));
        for (let y = Math.floor((gy * h) / gh); y < yEnd; y += stride) {
          for (let x = Math.floor((gx * w) / gw); x < xEnd; x += stride) { hist[data[(y * w + x) * 4 + c] >> 2]++; n++; }
        }
        let k = 63;
        for (let seen = 0; k > 0 && (seen += hist[k]) < n * 0.25; k--);
        p[gy * gw + gx] = k * 4 + 2;
      }
    }
    // Floor keeps photos and dark blocks from being bleached to white.
    const bright = Float32Array.from(p).sort()[Math.floor(p.length * 0.85)];
    p = close(p, gw, gh, 4);
    for (let i = 0; i < 4; i++) p = blur(p, gw, gh);
    return p.map((v) => Math.max(v, bright * 0.45, 24));
  });
  return { gw, gh, planes };
}

/* ------------------------------------------------------------------ */
/* Files                                                               */
/* ------------------------------------------------------------------ */

/** Build a PDF. pages: [{ jpeg: Uint8Array, width, height, points: [w, h] }] */
export function buildPdf(pages, title = "Scan") {
  const enc = new TextEncoder();
  const parts = [];
  const offsets = [];
  let size = 0;
  const push = (v) => { const b = typeof v === "string" ? enc.encode(v) : v; parts.push(b); size += b.length; };
  const obj = (id, body) => { offsets[id] = size; push(`${id} 0 obj\n${body}\nendobj\n`); };
  const stream = (id, dict, bytes) => {
    offsets[id] = size;
    push(`${id} 0 obj\n<< ${dict} /Length ${bytes.length} >>\nstream\n`); push(bytes); push("\nendstream\nendobj\n");
  };
  const hexTitle = "FEFF" + Array.from({ length: title.length }, (_, i) => title.charCodeAt(i).toString(16).padStart(4, "0")).join("");

  push("%PDF-1.4\n%âã\n");
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 3} 0 R`).join(" ")}] >>`);
  obj(3, `<< /Title <${hexTitle}> >>`);
  pages.forEach((p, i) => {
    const id = 4 + i * 3;
    const [w, h] = p.points.map((v) => v.toFixed(2));
    obj(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /I ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`);
    stream(id + 1, "", enc.encode(`q ${w} 0 0 ${h} 0 0 cm /I Do Q`));
    stream(id + 2, `/Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, p.jpeg);
  });
  const start = size;
  push(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let i = 1; i < offsets.length; i++) push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}

/** Build an uncompressed ZIP (images are already compressed). files: [{ name, bytes }] */
export function buildZip(files) {
  const enc = new TextEncoder();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const day = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const body = [], index = [];
  let offset = 0, indexSize = 0;
  for (const { name, bytes } of files) {
    const n = enc.encode(name);
    const common = [20, 0x0800, 0, time, day];
    const crc = crc32(bytes);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    common.forEach((v, i) => local.setUint16(4 + i * 2, v, true));
    local.setUint32(14, crc, true); local.setUint32(18, bytes.length, true); local.setUint32(22, bytes.length, true);
    local.setUint16(26, n.length, true);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true); entry.setUint16(4, 20, true);
    common.forEach((v, i) => entry.setUint16(6 + i * 2, v, true));
    entry.setUint32(16, crc, true); entry.setUint32(20, bytes.length, true); entry.setUint32(24, bytes.length, true);
    entry.setUint16(28, n.length, true); entry.setUint32(42, offset, true);
    body.push(local.buffer, n, bytes);
    index.push(entry.buffer, n);
    offset += 30 + n.length + bytes.length;
    indexSize += 46 + n.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, indexSize, true); end.setUint32(16, offset, true);
  return new Blob([...body, ...index, end.buffer], { type: "application/zip" });
}

let crcTable;
function crc32(bytes) {
  crcTable ||= Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n;
  });
  let c = ~0;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}
