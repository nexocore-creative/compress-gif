/* Still-image compression. JPG and WebP are re-encoded by the browser at a lower quality;
   PNG is written here, with a reduced palette for the stronger levels. */
(function (root) {
  'use strict';
  const MAX_PIXELS = 40e6;
  const QUALITY = { light: 0.9, recommended: 0.75, strong: 0.55 };
  const PNG = {
    light: { colors: 0, dither: 0 }, // no colour reduction
    recommended: { colors: 256, dither: 0.6 },
    strong: { colors: 96, dither: 0 },
  };

  // Identifies a file by its first bytes, whatever it is called.
  function detect(b) {
    const text = (from, to) => String.fromCharCode(...b.subarray(from, to));
    if (text(0, 4) === 'GIF8') return 'image/gif';
    if (b[0] === 0x89 && text(1, 4) === 'PNG') return 'image/png';
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
    return '';
  }

  function isAnimated(b, type) {
    const text = (at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
    if (type === 'image/webp') return text(12) === 'VP8X' && (b[20] & 2) !== 0;
    if (type !== 'image/png') return false;
    // An animated PNG announces itself with an acTL chunk before the image data.
    for (let at = 8; at + 8 <= b.length;) {
      const length = ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
      const name = text(at + 4);
      if (name === 'acTL') return true;
      if (name === 'IDAT') return false;
      at += length + 12;
    }
    return false;
  }

  /* ---------- PNG writing ---------- */

  const CRC = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });

  function chunk(name, data) {
    const out = new Uint8Array(data.length + 12);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = name.charCodeAt(i);
    out.set(data, 8);
    let c = 0xffffffff;
    for (let i = 4; i < data.length + 8; i++) c = CRC[(c ^ out[i]) & 255] ^ (c >>> 8);
    view.setUint32(data.length + 8, (c ^ 0xffffffff) >>> 0);
    return out;
  }

  async function deflate(data) {
    const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function writePng(width, height, colorType, raw, extra) {
    const header = new Uint8Array(13);
    const view = new DataView(header.buffer);
    view.setUint32(0, width);
    view.setUint32(4, height);
    header[8] = 8;
    header[9] = colorType;
    const parts = [
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', header), ...extra,
      chunk('IDAT', await deflate(raw)),
      chunk('IEND', new Uint8Array(0)),
    ];
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  }

  // Full colour, choosing for each row the filter that should compress best.
  async function trueColor(width, height, rgba, opaque, step) {
    const bpp = opaque ? 3 : 4, length = width * bpp;
    const raw = new Uint8Array((length + 1) * height);
    let above = new Uint8Array(length), row = new Uint8Array(length);
    const trial = Array.from({ length: 5 }, () => new Uint8Array(length));
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        for (let k = 0; k < bpp; k++) row[x * bpp + k] = rgba[(y * width + x) * 4 + k];
      }
      let best = 0, bestScore = Infinity;
      for (let f = 0; f < 5; f++) {
        const out = trial[f];
        let score = 0;
        for (let i = 0; i < length; i++) {
          const a = i >= bpp ? row[i - bpp] : 0, b = above[i], c = i >= bpp ? above[i - bpp] : 0;
          let guess = 0;
          if (f === 1) guess = a;
          else if (f === 2) guess = b;
          else if (f === 3) guess = (a + b) >> 1;
          else if (f === 4) {
            const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
            guess = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          }
          const v = (row[i] - guess) & 255;
          out[i] = v;
          score += v < 128 ? v : 256 - v;
        }
        if (score < bestScore) { bestScore = score; best = f; }
      }
      raw[y * (length + 1)] = best;
      raw.set(trial[best], y * (length + 1) + 1);
      [above, row] = [row, above];
      await step(y / height);
    }
    return writePng(width, height, opaque ? 2 : 6, raw, []);
  }

  // Median cut in red, green, blue and alpha over grouped colours.
  function medianCut(colors, max) {
    const measure = (list) => {
      let channel = 0, range = -1, n = 0;
      for (let k = 0; k < 4; k++) {
        let lo = 255, hi = 0;
        for (const c of list) { if (c.v[k] < lo) lo = c.v[k]; if (c.v[k] > hi) hi = c.v[k]; }
        if (hi - lo > range) { range = hi - lo; channel = k; }
      }
      for (const c of list) n += c.n;
      return { list, channel, n, score: list.length > 1 ? range * Math.sqrt(n) : -1 };
    };
    const boxes = [measure(colors)];
    while (boxes.length < max) {
      let best = 0;
      for (let i = 1; i < boxes.length; i++) if (boxes[i].score > boxes[best].score) best = i;
      const box = boxes[best];
      if (box.score <= 0) break;
      const k = box.channel;
      box.list.sort((a, b) => a.v[k] - b.v[k]);
      let sum = 0, cut = 1;
      for (let i = 0; i < box.list.length - 1; i++) {
        sum += box.list[i].n;
        cut = i + 1;
        if (sum >= box.n / 2) break;
      }
      boxes.splice(best, 1, measure(box.list.slice(0, cut)), measure(box.list.slice(cut)));
    }
    return boxes.map(({ list, n }) => [0, 1, 2, 3].map((k) => Math.round(list.reduce((s, c) => s + c.v[k] * c.n, 0) / n)));
  }

  async function indexed(width, height, rgba, settings, step) {
    // Use the exact colours when there are few enough; otherwise group similar ones.
    const exact = new Map();
    for (let i = 0; i < rgba.length && exact.size <= settings.colors; i += 4) {
      const key = rgba[i + 3] ? ((rgba[i] << 24) | (rgba[i + 1] << 16) | (rgba[i + 2] << 8) | rgba[i + 3]) >>> 0 : 0;
      if (!exact.has(key)) exact.set(key, [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]].map((v) => (key ? v : 0)));
    }
    let palette;
    if (exact.size <= settings.colors) {
      palette = [...exact.values()];
    } else {
      const groups = new Map();
      for (let i = 0; i < rgba.length; i += 4) {
        const a = rgba[i + 3];
        const key = a ? ((rgba[i] >> 3) << 15) | ((rgba[i + 1] >> 3) << 10) | ((rgba[i + 2] >> 3) << 5) | (a >> 3) : -1;
        let g = groups.get(key);
        if (!g) groups.set(key, g = [0, 0, 0, 0, 0]);
        if (a) { g[0] += rgba[i]; g[1] += rgba[i + 1]; g[2] += rgba[i + 2]; g[3] += a; }
        g[4]++;
      }
      const clear = groups.get(-1);
      groups.delete(-1);
      const colors = [...groups.values()].map((g) => ({ v: [0, 1, 2, 3].map((k) => g[k] / g[4]), n: g[4] }));
      palette = colors.length ? medianCut(colors, settings.colors - (clear ? 1 : 0)) : [];
      if (clear) palette.push([0, 0, 0, 0]); // keep fully see-through pixels exact
    }
    // See-through entries first, so the transparency table can be short.
    palette.sort((a, b) => a[3] - b[3]);

    // With the exact colours kept, look each one up precisely; otherwise group near neighbours.
    const lossless = exact.size <= settings.colors;
    const cache = new Map();
    const nearest = (r, g, b, a) => {
      const key = lossless
        ? ((r << 24) | (g << 16) | (b << 8) | a) >>> 0
        : ((r >> 2) << 18) | ((g >> 2) << 12) | ((b >> 2) << 6) | (a >> 2);
      let index = cache.get(key);
      if (index !== undefined) return index;
      let best = Infinity;
      for (let i = 0; i < palette.length; i++) {
        const p = palette[i];
        const d = (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2 + 2 * (p[3] - a) ** 2;
        if (d < best) { best = d; index = i; }
      }
      cache.set(key, index);
      return index;
    };

    const raw = new Uint8Array((width + 1) * height);
    const dither = lossless ? 0 : settings.dither;
    let current = new Float32Array((width + 2) * 3), next = new Float32Array((width + 2) * 3);
    const byte = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4, e = (x + 1) * 3;
        const a = rgba[i + 3];
        if (!a) { raw[y * (width + 1) + x + 1] = 0; continue; }
        const r = byte(rgba[i] + current[e]), g = byte(rgba[i + 1] + current[e + 1]), b = byte(rgba[i + 2] + current[e + 2]);
        const index = nearest(r, g, b, a);
        raw[y * (width + 1) + x + 1] = index;
        if (!dither) continue;
        // Floyd–Steinberg: pass the colour error on to neighbouring pixels.
        const p = palette[index];
        for (let k = 0; k < 3; k++) {
          const error = ([r, g, b][k] - p[k]) * dither;
          current[e + 3 + k] += (error * 7) / 16;
          next[e - 3 + k] += (error * 3) / 16;
          next[e + k] += (error * 5) / 16;
          next[e + 3 + k] += error / 16;
        }
      }
      [current, next] = [next, current];
      next.fill(0);
      await step(y / height);
    }

    const plte = new Uint8Array(palette.length * 3);
    palette.forEach((p, i) => plte.set(p.slice(0, 3), i * 3));
    const extra = [chunk('PLTE', plte)];
    const seeThrough = palette.filter((p) => p[3] < 255).length;
    if (seeThrough) extra.push(chunk('tRNS', new Uint8Array(palette.slice(0, seeThrough).map((p) => p[3]))));
    return writePng(width, height, 3, raw, extra);
  }

  /* ---------- entry point ---------- */

  // step(fraction) is awaited regularly; it may throw to cancel.
  async function compress(bytes, type, level, step) {
    if (isAnimated(bytes, type)) throw new Error('Animated PNG and WebP are not supported yet. Animated GIFs are.');
    let bitmap;
    try {
      bitmap = await createImageBitmap(new Blob([bytes], { type }), { imageOrientation: 'from-image' });
    } catch (e) {
      throw new Error('This image could not be opened. It may be damaged.');
    }
    const { width, height } = bitmap;
    try {
      if (width * height > MAX_PIXELS) throw new Error('This image is too large to compress in the browser (over 40 megapixels).');
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: type === 'image/png' });
      ctx.drawImage(bitmap, 0, 0);
      await step(0.1);
      if (type !== 'image/png') {
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, QUALITY[level]));
        if (!blob || blob.type !== type) throw new Error('This browser cannot save this image format.');
        return new Uint8Array(await blob.arrayBuffer());
      }
      if (typeof CompressionStream === 'undefined') throw new Error('Update your browser to compress PNG files.');
      const rgba = ctx.getImageData(0, 0, width, height).data;
      const settings = PNG[level];
      const progress = (f) => step(0.2 + 0.7 * f);
      if (settings.colors) return await indexed(width, height, rgba, settings, progress);
      // Light: an image with 256 colours or fewer can use a palette without losing anything.
      const seen = new Set();
      for (let i = 0; i < rgba.length && seen.size <= 256; i += 4) {
        seen.add(rgba[i + 3] ? ((rgba[i] << 24) | (rgba[i + 1] << 16) | (rgba[i + 2] << 8) | rgba[i + 3]) >>> 0 : 0);
      }
      if (seen.size <= 256) return await indexed(width, height, rgba, { colors: 256, dither: 0 }, progress);
      let opaque = true;
      for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { opaque = false; break; }
      return await trueColor(width, height, rgba, opaque, progress);
    } finally {
      bitmap.close();
    }
  }

  root.Still = { detect, compress };
})(this);
