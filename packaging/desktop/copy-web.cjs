// Copies the already built web app (apps/web/dist) into this wrapper. Build it first: pnpm --filter @b360/web build
const fs = require('fs');
const path = require('path');
const src = path.join(__dirname, '..', '..', 'apps', 'web', 'dist');
const dst = path.join(__dirname, 'web');
if (!fs.existsSync(path.join(src, 'index.html'))) { console.error('apps/web/dist is missing. Run: pnpm --filter @b360/web build'); process.exit(1); }
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true });
console.log('copied', src, '->', dst);
// Production wrapper: allow exactly one backend origin (the Supabase project). Unset for the demo wrapper.
if (process.env.B360_BACKEND_ORIGIN) {
  const u = new URL(process.env.B360_BACKEND_ORIGIN);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && /^(127\.0\.0\.1|localhost)$/.test(u.hostname))) { console.error('B360_BACKEND_ORIGIN must be https (or local http)'); process.exit(1); }
  fs.writeFileSync(path.join(dst, 'backend-origin.txt'), u.origin + '\n');
  console.log('backend origin:', u.origin);
}
