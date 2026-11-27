/* Dependency-free ZIP writer (stored, no compression — images are already compressed). */
(function () {
  'use strict';
  const enc = new TextEncoder();

  const CRC = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  // fields: [[byteLength (2 or 4), value]], little-endian
  function record(size, fields) {
    const view = new DataView(new ArrayBuffer(size));
    let o = 0;
    for (const [bytes, value] of fields) {
      if (bytes === 2) view.setUint16(o, value, true);
      else view.setUint32(o, value, true);
      o += bytes;
    }
    return new Uint8Array(view.buffer);
  }

  // files: [{ name, data: Uint8Array }]
  window.makeZip = function (files) {
    const now = new Date();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const body = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const crc = crc32(f.data);
      // flag 0x0800: file name is UTF-8
      const shared = [[2, 20], [2, 0x0800], [2, 0], [2, time], [2, date], [4, crc], [4, f.data.length], [4, f.data.length], [2, name.length], [2, 0]];
      body.push(record(30, [[4, 0x04034b50], ...shared]), name, f.data);
      central.push(record(46, [[4, 0x02014b50], [2, 20], ...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), name);
      offset += 30 + name.length + f.data.length;
    }
    const centralSize = central.reduce((n, p) => n + p.length, 0);
    const end = record(22, [[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, centralSize], [4, offset], [2, 0]]);
    return new Blob([...body, ...central, end], { type: 'application/zip' });
  };
})();
