(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const MAX_FILES = 50;
  const TYPES = /\.(gif|jpe?g|png|webp)$/i;
  let items = []; // { file, url, result, error, progress, level, els }
  let working = false;

  const level = () => document.querySelector('input[name=level]:checked').value;
  const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);
  const isDone = (item) => item.level === level() && (item.result || item.error);

  // Lets the page repaint and respond without background-tab timer delays.
  const pause = () => new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
    channel.port2.postMessage(0);
  });

  /* ---------- list ---------- */

  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  function add(files) {
    const images = [], rejected = [];
    for (const file of files) (/^image\/(gif|jpeg|png|webp)$/.test(file.type) || TYPES.test(file.name) ? images : rejected).push(file);
    const room = Math.max(0, MAX_FILES - items.length);
    const extra = images.splice(room);
    const notes = [];
    if (rejected.length) notes.push(`Skipped ${rejected.map((f) => f.name).join(', ')}: only GIF, JPG, PNG and WebP files can be compressed.`);
    if (extra.length) notes.push(`The limit is ${MAX_FILES} files, so ${extra.length} ${extra.length === 1 ? 'file was' : 'files were'} not added.`);
    $('notice').textContent = notes.join(' ');
    for (const file of images) {
      const item = { file, url: URL.createObjectURL(file) };
      const row = make('li');
      const img = make('img');
      img.src = item.url;
      img.alt = '';
      const info = make('div');
      const name = make('span', 'name', file.name);
      name.title = file.name;
      const detail = make('span', 'detail');
      info.append(name, detail);
      const saved = make('span', 'saved');
      const actions = make('div', 'item-actions');
      const get = make('button', 'primary', 'Download');
      get.type = 'button';
      get.onclick = () => save(new Blob([item.result], { type: item.type }), outputName(item));
      const remove = make('button', 'ghost', 'Remove');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Remove ${file.name}`);
      remove.onclick = () => {
        items = items.filter((i) => i !== item);
        URL.revokeObjectURL(item.url);
        row.remove();
        $('notice').textContent = '';
        refresh();
      };
      actions.append(get, remove);
      row.append(img, info, saved, actions);
      $('list').append(row);
      item.els = { detail, saved, get };
      items.push(item);
    }
    refresh();
    work();
  }

  function refresh() {
    let before = 0, after = 0, ready = 0, failed = 0;
    for (const item of items) {
      const { detail, saved, get } = item.els;
      const done = isDone(item);
      get.disabled = !(done && item.result);
      saved.textContent = '';
      if (done && item.error) {
        detail.textContent = item.error;
        failed++;
      } else if (done) {
        const unchanged = item.result.length >= item.file.size;
        detail.textContent = unchanged
          ? `${size(item.file.size)} · already as small as this level can make it`
          : `${size(item.file.size)} → ${size(item.result.length)}`;
        saved.textContent = unchanged ? '0%' : `−${Math.max(1, Math.round((1 - item.result.length / item.file.size) * 100))}%`;
        before += item.file.size;
        after += item.result.length;
        ready++;
      } else {
        detail.textContent = item.progress ? `${size(item.file.size)} · compressing ${Math.round(item.progress * 100)}%` : `${size(item.file.size)} · waiting`;
      }
    }
    $('bar').hidden = !items.length;
    const pending = items.length - ready - failed;
    $('summary').textContent = pending
      ? `Compressing ${ready + failed + 1} of ${items.length}…`
      : ready ? `${ready} of ${MAX_FILES} ${ready === 1 ? 'file' : 'files'}: ${size(before)} → ${size(after)} (${Math.round((1 - after / before) * 100)}% smaller)` : '';
    $('all').disabled = pending > 0 || !ready;
    $('all').textContent = ready > 1 ? 'Download all (ZIP)' : 'Download all';
  }

  /* ---------- compression queue ---------- */

  const cancelled = Symbol('cancelled');

  async function work() {
    if (working) return;
    working = true;
    for (let item; (item = items.find((i) => !isDone(i)));) {
      const chosen = level();
      item.level = null;
      item.result = item.error = undefined;
      item.progress = 0.001;
      refresh();
      try {
        const bytes = new Uint8Array(await item.file.arrayBuffer());
        item.type = window.Still.detect(bytes);
        if (!item.type) throw new Error('Not a GIF, JPG, PNG or WebP image.');
        let painted = performance.now();
        // Repaints now and then, and stops if the file was removed or the level changed.
        const step = async (progress) => {
          if (performance.now() - painted < 60) return;
          item.progress = progress;
          refresh();
          await pause();
          painted = performance.now();
          if (!items.includes(item) || level() !== chosen) throw cancelled;
        };
        let output;
        if (item.type === 'image/gif') {
          const job = window.Gif.compress(bytes, chosen);
          let next;
          while (!(next = job.next()).done) await step(next.value);
          output = next.value;
        } else {
          output = await window.Still.compress(bytes, item.type, chosen, step);
        }
        item.result = output.length < bytes.length ? output : bytes;
        item.level = chosen;
      } catch (err) {
        if (err !== cancelled) {
          item.error = err instanceof RangeError ? 'This image is too large to compress in the browser.' : err.message || 'Could not compress this file.';
          item.level = chosen;
        }
      }
      item.progress = 0;
      refresh();
      await pause();
    }
    working = false;
    refresh();
  }

  /* ---------- downloads ---------- */

  function outputName(item) {
    const kind = item.type.split('/')[1].replace('jpeg', 'jpg');
    return `${item.file.name.replace(TYPES, '') || 'image'}-compressed.${kind}`;
  }

  function save(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  $('all').onclick = () => {
    const ready = items.filter((i) => isDone(i) && i.result);
    if (ready.length === 1) { save(new Blob([ready[0].result], { type: ready[0].type }), outputName(ready[0])); return; }
    const used = new Set();
    const files = ready.map((item) => {
      const wanted = outputName(item);
      let name = wanted;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = wanted.replace(/(\.[a-z]+)$/, `-${n}$1`);
      used.add(name.toLowerCase());
      return { name, data: item.result };
    });
    save(window.makeZip(files), 'compressed-images.zip');
  };

  $('clear').onclick = () => {
    items.forEach((i) => URL.revokeObjectURL(i.url));
    items = [];
    $('list').textContent = '';
    $('notice').textContent = '';
    refresh();
  };

  /* ---------- input ---------- */

  document.querySelectorAll('input[name=level]').forEach((el) => el.addEventListener('change', () => { refresh(); work(); }));
  $('file').addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; add(files); });
  addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); add(files); }
  });
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    document.body.classList.add('dragging');
  });
  addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
  addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    document.body.classList.remove('dragging');
    add([...e.dataTransfer.files]);
  });
})();
