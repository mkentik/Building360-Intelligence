// Copies the already built web app (apps/web/dist) into this wrapper. Build it first: pnpm --filter @b360/web build
const fs = require('fs');
const path = require('path');
const src = path.join(__dirname, '..', '..', 'apps', 'web', 'dist');
const dst = path.join(__dirname, 'web');
if (!fs.existsSync(path.join(src, 'index.html'))) { console.error('apps/web/dist is missing. Run: pnpm --filter @b360/web build'); process.exit(1); }
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true });
console.log('copied', src, '->', dst);
