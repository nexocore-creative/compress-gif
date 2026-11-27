(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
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
    const gifs = [], rejected = [];
    for (const file of files) (file.type === 'image/gif' || /\.gif$/i.test(file.name) ? gifs : rejected).push(file);
    $('notice').textContent = rejected.length ? `Skipped ${rejected.map((f) => f.name).join(', ')}: only GIF files can be compressed here.` : '';
    for (const file of gifs) {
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
      get.onclick = () => save(new Blob([item.result], { type: 'image/gif' }), outputName(item));
      const remove = make('button', 'ghost', 'Remove');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Remove ${file.name}`);
      remove.onclick = () => {
        items = items.filter((i) => i !== item);
        URL.revokeObjectURL(item.url);
        row.remove();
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
      : ready ? `${ready} ${ready === 1 ? 'file' : 'files'}: ${size(before)} → ${size(after)} (${Math.round((1 - after / before) * 100)}% smaller)` : '';
    $('all').disabled = pending > 0 || !ready;
    $('all').textContent = ready > 1 ? 'Download all (ZIP)' : 'Download all';
  }

  /* ---------- compression queue ---------- */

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
        const job = window.Gif.compress(bytes, chosen);
        let step, painted = performance.now();
        while (!(step = job.next()).done) {
          if (performance.now() - painted > 60) {
            item.progress = step.value;
            refresh();
            await pause();
            painted = performance.now();
            // Stop early if the file was removed or the level changed.
            if (!items.includes(item) || level() !== chosen) break;
          }
        }
        if (step.done) {
          item.result = step.value.length < bytes.length ? step.value : bytes;
          item.level = chosen;
        }
      } catch (err) {
        item.error = err instanceof RangeError ? 'This GIF is too large to compress in the browser.' : err.message || 'Could not compress this file.';
        item.level = chosen;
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
    return `${item.file.name.replace(/\.gif$/i, '') || 'image'}-compressed.gif`;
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
    if (ready.length === 1) { save(new Blob([ready[0].result], { type: 'image/gif' }), outputName(ready[0])); return; }
    const used = new Set();
    const files = ready.map((item) => {
      const wanted = outputName(item);
      let name = wanted;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = wanted.replace(/\.gif$/, `-${n}.gif`);
      used.add(name.toLowerCase());
      return { name, data: item.result };
    });
    save(window.makeZip(files), 'compressed-gifs.zip');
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
