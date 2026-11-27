# compressgif

Reduce the file size of GIF, JPG, PNG and WebP images, up to 50 at once. Everything runs in the browser, so images are never uploaded.

Live: https://nexocore-creative.github.io/compress-gif/

## Run locally

Open `index.html` in a browser. There is no build step and there are no dependencies.

## Files

- `gif.js`: GIF decoder and compressor (smaller palette, changed-pixels-only frames, lossy LZW)
- `images.js`: JPG and WebP re-encoding, and a PNG compressor
- `app.js`: file list and downloads
- `zip.js`: ZIP writer
- `styles.css`: shared theme with the other tools
