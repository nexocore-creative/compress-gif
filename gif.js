/* Dependency-free GIF compressor: decodes, then re-encodes with a smaller palette,
   changed-pixels-only frames and optional lossy LZW. Works in the browser and in Node. */
(function (root) {
  'use strict';
  const CLEAR_PIXEL = -1; // a see-through pixel in a decoded frame

  const LEVELS = {
    light: { colors: 255, keep: 0, lossy: 0 },
    recommended: { colors: 200, keep: 100, lossy: 300 },
    strong: { colors: 64, keep: 400, lossy: 1200 },
  };

  /* ---------- decoding ---------- */

  function parse(bytes) {
    const signature = String.fromCharCode(...bytes.subarray(0, 6));
    if (signature !== 'GIF87a' && signature !== 'GIF89a') throw new Error('Not a GIF file.');
    let pos = 13;
    const word = (at) => bytes[at] | (bytes[at + 1] << 8);
    const width = word(6), height = word(8);
    if (!width || !height) throw new Error('This GIF has no size.');
    const table = (flags) => {
      if (!(flags & 0x80)) return null;
      const colors = new Int32Array(256);
      const count = 2 << (flags & 7);
      for (let i = 0; i < count; i++, pos += 3) colors[i] = (bytes[pos] << 16) | (bytes[pos + 1] << 8) | bytes[pos + 2];
      return colors;
    };
    const global = table(bytes[10]);
    // Collects a chain of data sub-blocks.
    const blocks = () => {
      const list = [];
      while (pos < bytes.length && bytes[pos] !== 0) {
        list.push(bytes.subarray(pos + 1, pos + 1 + bytes[pos]));
        pos += bytes[pos] + 1;
      }
      pos++;
      return list;
    };
    const frames = [];
    let loops = null, control = {};
    while (pos < bytes.length) {
      const type = bytes[pos++];
      if (type === 0x3b) break;
      if (type === 0x21) {
        const label = bytes[pos++];
        const data = blocks();
        if (label === 0xf9 && data[0]) {
          const d = data[0];
          control = { disposal: (d[0] >> 2) & 7, delay: d[1] | (d[2] << 8), transparent: d[0] & 1 ? d[3] : -1 };
        } else if (label === 0xff && data[0] && /^(NETSCAPE2\.0|ANIMEXTS1\.0)/.test(String.fromCharCode(...data[0])) && data[1]) {
          loops = data[1][1] | (data[1][2] << 8);
        }
      } else if (type === 0x2c) {
        if (pos + 9 > bytes.length) break;
        const x = word(pos), y = word(pos + 2), w = word(pos + 4), h = word(pos + 6), flags = bytes[pos + 8];
        pos += 9;
        const colors = table(flags) || global;
        const minSize = bytes[pos++];
        const data = blocks();
        if (!colors || minSize < 1 || minSize > 11) throw new Error('This GIF is damaged.');
        frames.push({ x, y, w, h, colors, minSize, data, interlaced: !!(flags & 0x40), disposal: 0, delay: 0, transparent: -1, ...control });
        control = {};
      } else if (type !== 0) {
        break; // trailing junk
      }
    }
    if (!frames.length) throw new Error('This GIF has no pictures in it.');
    return { width, height, loops, frames };
  }

  function unlzw(blocks, minSize, count) {
    const out = new Uint8Array(count);
    const prefix = new Int32Array(4096), suffix = new Uint8Array(4096), stack = new Uint8Array(4097);
    const clear = 1 << minSize, end = clear + 1;
    let size = minSize + 1, next = end + 1, previous = -1, first = 0;
    let buffer = 0, bits = 0, o = 0;
    for (let i = 0; i < clear; i++) suffix[i] = i;
    for (const block of blocks) {
      for (let b = 0; b < block.length; b++) {
        buffer |= block[b] << bits;
        bits += 8;
        while (bits >= size) {
          let code = buffer & ((1 << size) - 1);
          buffer >>>= size;
          bits -= size;
          if (code === clear) { size = minSize + 1; next = end + 1; previous = -1; continue; }
          if (code === end || o >= count) return out;
          if (previous === -1) {
            if (code >= clear) return out;
            out[o++] = first = code;
            previous = code;
            continue;
          }
          if (code > next) return out; // damaged data: keep what we have
          const incoming = code;
          let top = 0;
          if (code === next) { stack[top++] = first; code = previous; }
          while (code > end) { stack[top++] = suffix[code]; code = prefix[code]; }
          first = suffix[code];
          stack[top++] = first;
          while (top && o < count) out[o++] = stack[--top];
          if (next < 4096) {
            prefix[next] = previous;
            suffix[next] = first;
            next++;
            if (next === (1 << size) && size < 12) size++;
          }
          previous = incoming;
        }
      }
    }
    return out;
  }

  // Yields each picture exactly as a viewer would show it, merging identical neighbours.
  function* render(gif) {
    const { width, height } = gif;
    const canvas = new Int32Array(width * height).fill(CLEAR_PIXEL);
    let held = null;
    for (const f of gif.frames) {
      const before = f.disposal === 3 ? canvas.slice() : null;
      const pixels = unlzw(f.data, f.minSize, f.w * f.h);
      const rows = [];
      if (f.interlaced) {
        for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) for (let y = start; y < f.h; y += step) rows.push(y);
      }
      for (let r = 0; r < f.h; r++) {
        const y = f.y + (f.interlaced ? rows[r] : r);
        if (y >= height) continue;
        for (let c = 0; c < f.w && f.x + c < width; c++) {
          const index = pixels[r * f.w + c];
          if (index !== f.transparent) canvas[y * width + f.x + c] = f.colors[index];
        }
      }
      if (held && held.delay + f.delay <= 65535 && held.pixels.every((v, i) => v === canvas[i])) {
        held.delay += f.delay;
      } else {
        if (held) yield held;
        held = { pixels: canvas.slice(), delay: f.delay };
      }
      if (f.disposal === 2) {
        for (let y = f.y; y < Math.min(height, f.y + f.h); y++) {
          canvas.fill(CLEAR_PIXEL, y * width + f.x, y * width + Math.min(width, f.x + f.w));
        }
      } else if (before) {
        canvas.set(before);
      }
    }
    if (held) yield held;
  }

  /* ---------- encoding ---------- */

  const distance = (a, b) => {
    const r = (a >> 16) - (b >> 16), g = ((a >> 8) & 255) - ((b >> 8) & 255), bl = (a & 255) - (b & 255);
    return r * r + g * g + bl * bl;
  };

  // Median cut over a Map of 0xRRGGBB -> pixel count.
  function buildPalette(histogram, max) {
    const colors = [...histogram].map(([c, n]) => ({ c, r: c >> 16, g: (c >> 8) & 255, b: c & 255, n }));
    if (colors.length <= max) return colors.map((x) => x.c);
    const measure = (list) => {
      let channel = 'r', range = -1, n = 0;
      for (const k of ['r', 'g', 'b']) {
        let lo = 255, hi = 0;
        for (const c of list) { if (c[k] < lo) lo = c[k]; if (c[k] > hi) hi = c[k]; }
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
      box.list.sort((a, b) => a[box.channel] - b[box.channel]);
      let sum = 0, cut = 1;
      for (let i = 0; i < box.list.length - 1; i++) {
        sum += box.list[i].n;
        cut = i + 1;
        if (sum >= box.n / 2) break;
      }
      boxes.splice(best, 1, measure(box.list.slice(0, cut)), measure(box.list.slice(cut)));
    }
    return boxes.map(({ list, n }) => {
      const mean = (k) => Math.round(list.reduce((s, c) => s + c[k] * c.n, 0) / n);
      return (mean('r') << 16) | (mean('g') << 8) | mean('b');
    });
  }

  // LZW. With lossy > 0 a pixel may be swapped for a close colour that lengthens a match;
  // the swap is written back into `pixels` so later frames compare against what is shown.
  function lzw(pixels, minSize, palette, transparent, lossy, out) {
    const clear = 1 << minSize, end = clear + 1;
    let size = minSize + 1, next = end + 1, buffer = 0, bits = 0;
    const table = new Map(), children = new Map(), block = [];
    const flush = () => { out.push(block.length, ...block); block.length = 0; };
    const emit = (code) => {
      buffer |= code << bits;
      bits += size;
      while (bits >= 8) {
        block.push(buffer & 255);
        buffer >>>= 8;
        bits -= 8;
        if (block.length === 255) flush();
      }
    };
    out.push(minSize);
    emit(clear);
    let prefix = pixels[0];
    for (let i = 1; i < pixels.length; i++) {
      const k = pixels[i];
      let found = table.get((prefix << 8) | k);
      if (found === undefined && lossy && k !== transparent) {
        let best = lossy + 1, swap = -1;
        for (const other of children.get(prefix) || []) {
          if (other === transparent) continue;
          const d = distance(palette[k], palette[other]);
          if (d < best) { best = d; swap = other; }
        }
        if (swap >= 0) { found = table.get((prefix << 8) | swap); pixels[i] = swap; }
      }
      if (found !== undefined) { prefix = found; continue; }
      emit(prefix);
      if (next < 4096) {
        table.set((prefix << 8) | k, next++);
        if (lossy) {
          const list = children.get(prefix);
          if (list) list.push(k); else children.set(prefix, [k]);
        }
        if (next > (1 << size) && size < 12) size++;
      } else {
        emit(clear);
        table.clear();
        children.clear();
        size = minSize + 1;
        next = end + 1;
      }
      prefix = k;
    }
    emit(prefix);
    if (next === (1 << size) && size < 12) size++;
    emit(end);
    if (bits > 0) block.push(buffer & 255);
    if (block.length) flush();
    out.push(0);
  }

  // Runs as a generator so a page can stay responsive: it yields progress (0..1)
  // and returns the compressed file as a Uint8Array.
  function* compress(bytes, level) {
    const settings = LEVELS[level] || LEVELS.recommended;
    const gif = parse(bytes);
    const { width, height } = gif;
    const area = width * height;
    if (area > 16e6 || area * gif.frames.length > 1.5e9) throw new Error('This GIF is too large to compress in the browser.');

    // Pass 1: gather colours.
    const histogram = new Map();
    const stride = Math.max(1, Math.floor((area * gif.frames.length) / 6e6)) | 1;
    let total = 0;
    for (const frame of render(gif)) {
      for (let i = total % stride; i < area; i += stride) {
        const c = frame.pixels[i];
        if (c !== CLEAR_PIXEL) histogram.set(c, (histogram.get(c) || 0) + 1);
      }
      total++;
      yield (0.3 * total) / gif.frames.length;
    }
    // Light keeps colours faithful: GIFs with many colours get a palette per frame.
    const perFrame = settings === LEVELS.light && histogram.size > settings.colors;

    // Turns a list of colours into a palette, its table bytes and a lookup.
    const makePalette = (colorCounts) => {
      const palette = buildPalette(colorCounts, settings.colors);
      if (!palette.length) palette.push(0);
      let tableBits = 1;
      while (1 << tableBits < palette.length + 1) tableBits++;
      const table = [];
      for (let i = 0; i < 1 << tableBits; i++) {
        const c = palette[i] || 0;
        table.push(c >> 16, (c >> 8) & 255, c & 255);
      }
      const cache = new Map();
      const nearest = (c) => {
        let index = cache.get(c);
        if (index !== undefined) return index;
        let best = Infinity;
        for (let i = 0; i < palette.length; i++) {
          const d = distance(c, palette[i]);
          if (d < best) { best = d; index = i; }
        }
        cache.set(c, index);
        return index;
      };
      return { palette, table, tableBits, nearest, transparent: palette.length, minSize: Math.max(2, tableBits) };
    };
    const shared = perFrame ? null : makePalette(histogram);

    const parts = [];
    const word = (v) => [v & 255, v >> 8];
    const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
    const head = [...ascii('GIF89a'), ...word(width), ...word(height), shared ? 0xf0 | (shared.tableBits - 1) : 0x70, 0, 0];
    if (shared) head.push(...shared.table);
    if (gif.loops !== null) head.push(0x21, 0xff, 11, ...ascii('NETSCAPE2.0'), 3, 1, ...word(gif.loops), 0);
    parts.push(new Uint8Array(head));

    // Pass 2: write only what changes. `shown` mirrors the colours a viewer has on screen.
    const shown = new Int32Array(area).fill(CLEAR_PIXEL);
    const frames = render(gif);
    let current = frames.next().value;
    let previous = null;
    let done = 0;
    while (current) {
      const upcoming = frames.next().value;
      const changed = new Uint8Array(area);
      let x0 = width, y0 = height, x1 = -1, y1 = -1, clears = false;
      const include = (x, y) => {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      };
      const local = perFrame ? new Map() : null;
      for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
          const c = current.pixels[i];
          if (c === CLEAR_PIXEL) continue;
          // A pixel that must be see-through next can only be cleared by this frame.
          if (upcoming && upcoming.pixels[i] === CLEAR_PIXEL) { clears = true; include(x, y); }
          const old = shown[i];
          // Leave the pixel alone if it did not change, or the screen is close enough.
          if (old !== CLEAR_PIXEL && ((previous && previous.pixels[i] === c) || distance(c, old) <= settings.keep)) continue;
          changed[i] = 1;
          include(x, y);
          if (local) local.set(c, (local.get(c) || 0) + 1);
        }
      }
      if (x1 < 0) { x0 = y0 = x1 = y1 = 0; }
      const colors = shared || makePalette(local);
      const { palette, transparent, nearest } = colors;
      const w = x1 - x0 + 1, h = y1 - y0 + 1;
      const pixels = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const at = (y0 + y) * width + x0 + x;
          let index = transparent;
          if (changed[at]) {
            index = nearest(current.pixels[at]);
            if (shown[at] === palette[index]) index = transparent;
          }
          pixels[y * w + x] = index;
        }
      }
      const disposal = clears ? 2 : 1;
      const out = [
        0x21, 0xf9, 4, (disposal << 2) | 1, ...word(current.delay), transparent, 0,
        0x2c, ...word(x0), ...word(y0), ...word(w), ...word(h), perFrame ? 0x80 | (colors.tableBits - 1) : 0,
      ];
      if (perFrame) out.push(...colors.table);
      lzw(pixels, colors.minSize, palette, transparent, settings.lossy, out);
      parts.push(new Uint8Array(out));
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const at = (y0 + y) * width + x0 + x, index = pixels[y * w + x];
          if (disposal === 2) shown[at] = CLEAR_PIXEL;
          else if (index !== transparent) shown[at] = palette[index];
        }
      }
      previous = current;
      current = upcoming;
      done++;
      yield 0.3 + (0.7 * done) / total;
    }
    parts.push(new Uint8Array([0x3b]));

    const result = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const p of parts) { result.set(p, offset); offset += p.length; }
    return result;
  }

  const api = { parse, render, compress };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Gif = api;
})(this);
