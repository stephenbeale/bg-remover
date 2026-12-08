// Colour-key background removal for logos, text and flat graphics.
// Pixels close to the key colour become transparent; pixels in the soft band between
// `tolerance` and `tolerance + softness` get partial alpha, and their colour is
// "un-mixed" from the key so anti-aliased edges don't keep a halo of the old background.

// sRGB 0-255 -> CIE Lab, via a lookup table for the gamma step.
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
function lab(r, g, b) {
  const R = LIN[r], G = LIN[g], B = LIN[b];
  const x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const fy = f(y);
  return [116 * fy - 16, 500 * (f(x) - fy), 200 * (fy - f(z))];
}

/** Decode an image blob/file into ImageData at full resolution. */
export async function loadPixels(blob) {
  const bmp = await createImageBitmap(blob);
  const c = document.createElement("canvas");
  c.width = bmp.width; c.height = bmp.height;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(bmp, 0, 0);
  return x.getImageData(0, 0, c.width, c.height);
}

/** Most common colour around the border (quantised), as [r,g,b]. Also reports how uniform the border is. */
export function borderColour(img) {
  const { width: w, height: h, data } = img;
  const counts = new Map();
  let total = 0;
  const step = Math.max(1, Math.floor((w + h) / 800));
  const add = (x, y) => {
    const i = (y * w + x) * 4;
    if (data[i + 3] < 128) return; // already transparent
    const k = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    const e = counts.get(k) || [0, 0, 0, 0];
    e[0]++; e[1] += data[i]; e[2] += data[i + 1]; e[3] += data[i + 2];
    counts.set(k, e);
    total++;
  };
  for (let x = 0; x < w; x += step) { add(x, 0); add(x, h - 1); }
  for (let y = 0; y < h; y += step) { add(0, y); add(w - 1, y); }
  if (!total) return { rgb: [255, 255, 255], uniformity: 0, alreadyTransparent: true };
  let best = null;
  for (const e of counts.values()) if (!best || e[0] > best[0]) best = e;
  const rgb = [best[1], best[2], best[3]].map((v) => Math.round(v / best[0]));
  // How much of the border is within a small distance of that colour.
  const [L0, a0, b0] = lab(...rgb);
  let near = 0;
  for (const e of counts.values()) {
    const [L, a, b] = lab(Math.round(e[1] / e[0]), Math.round(e[2] / e[0]), Math.round(e[3] / e[0]));
    if (Math.hypot(L - L0, a - a0, b - b0) < 8) near += e[0];
  }
  return { rgb, uniformity: near / total, alreadyTransparent: false };
}

/** Per-pixel Lab distance from the key colour (computed once per key, reused while sliders move). */
export function distanceMap(img, key) {
  const { data } = img;
  const n = data.length / 4;
  const out = new Float32Array(n);
  const [L0, a0, b0] = lab(...key);
  const memo = new Map();
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const k = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    let d = memo.get(k);
    if (d === undefined) {
      const [L, a, b] = lab(data[i], data[i + 1], data[i + 2]);
      d = Math.hypot(L - L0, a - a0, b - b0);
      if (memo.size < 200000) memo.set(k, d);
    }
    out[p] = d;
  }
  return out;
}

/**
 * Build the cut-out.
 * tolerance, softness: in Lab ΔE units (roughly 0-100).
 * edgesOnly: only remove background connected to the image border (keeps enclosed areas,
 * e.g. white inside a letter "o" or a mascot's eyes).
 */
export function keyOut(img, dist, key, { tolerance, softness, edgesOnly }) {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const t0 = tolerance, t1 = tolerance + Math.max(0.5, softness);

  let reach = null;
  if (edgesOnly) {
    // Flood fill from the border through pixels inside the soft band.
    reach = new Uint8Array(n);
    const stack = new Int32Array(n);
    let sp = 0;
    const seed = (p) => { if (!reach[p] && dist[p] < t1) { reach[p] = 1; stack[sp++] = p; } };
    for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    while (sp) {
      const p = stack[--sp], x = p % w;
      // Only keep spreading through pixels that are mostly background, so soft edges stop the fill.
      if (dist[p] >= t0 + (t1 - t0) * 0.5) continue;
      if (x > 0) seed(p - 1);
      if (x < w - 1) seed(p + 1);
      if (p >= w) seed(p - w);
      if (p < n - w) seed(p + w);
    }
  }

  const out = new ImageData(w, h);
  const o = out.data;
  const [kr, kg, kb] = key;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const srcA = data[i + 3];
    const d = dist[p];
    let a = 1;
    if ((!reach || reach[p]) && d < t1) a = d <= t0 ? 0 : (d - t0) / (t1 - t0);
    if (a >= 1) {
      o[i] = data[i]; o[i + 1] = data[i + 1]; o[i + 2] = data[i + 2]; o[i + 3] = srcA;
    } else if (a <= 0) {
      o[i + 3] = 0;
    } else {
      // Un-mix the key colour: observed = a*fg + (1-a)*key  =>  fg = (observed - (1-a)*key) / a
      const inv = 1 - a;
      o[i] = Math.max(0, Math.min(255, (data[i] - inv * kr) / a));
      o[i + 1] = Math.max(0, Math.min(255, (data[i + 1] - inv * kg) / a));
      o[i + 2] = Math.max(0, Math.min(255, (data[i + 2] - inv * kb) / a));
      o[i + 3] = Math.round(a * srcA);
    }
  }
  return out;
}

export function toBlob(imgData) {
  const c = document.createElement("canvas");
  c.width = imgData.width; c.height = imgData.height;
  c.getContext("2d").putImageData(imgData, 0, 0);
  return new Promise((r) => c.toBlob(r, "image/png"));
}

export const hex = (rgb) => "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
export const fromHex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
