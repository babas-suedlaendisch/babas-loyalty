// Erzeugt PLATZHALTER-Bilder (rot/weiß). Ersetze sie später durch das echte BaBa's-Logo:
//   pass-model/babas.pass/icon.png (29x29), icon@2x.png (58), icon@3x.png (87)
//   pass-model/babas.pass/logo.png (160x50), logo@2x.png (320x100)
//   public/logo.png (quadratisch, mind. 660x660, für Google Wallet)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
function png(w, h, px) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = px(x / w, y / h, w, h);
      raw.set([r, g, b, a], y * (w * 4 + 1) + 1 + x * 4);
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const RED = [200, 16, 26, 255], WHITE = [255, 255, 255, 255], NONE = [0, 0, 0, 0];
// Roter Kreis mit weißem Ring und weißem Punkt
const badge = (u, v, w, h) => {
  const dx = (u - 0.5) * w, dy = (v - 0.5) * h, d = Math.hypot(dx, dy) / (Math.min(w, h) / 2);
  if (d > 1) return NONE;
  if (d > 0.78 && d < 0.88) return WHITE;
  if (d < 0.38) return WHITE;
  return RED;
};
const wide = (u, v, w, h) => { // Logo: Badge mittig auf transparentem Grund
  const s = h, x0 = (w - s) / 2;
  const x = u * w - x0;
  return x < 0 || x > s ? NONE : badge(x / s, v, s, s);
};

const out = (p, buf) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, buf); console.log('✓', path.relative(root, p)); };
const m = path.join(root, 'pass-model', 'babas.pass');
out(path.join(m, 'icon.png'), png(29, 29, badge));
out(path.join(m, 'icon@2x.png'), png(58, 58, badge));
out(path.join(m, 'icon@3x.png'), png(87, 87, badge));
out(path.join(m, 'logo.png'), png(160, 50, wide));
out(path.join(m, 'logo@2x.png'), png(320, 100, wide));
out(path.join(root, 'public', 'logo.png'), png(660, 660, badge));
// App-Icons (PWA): vollflächig rot, damit "maskable" funktioniert (Symbol bleibt in der sicheren Mitte)
const full = (u, v, w, h) => {
  const dx = (u - 0.5) * w, dy = (v - 0.5) * h, d = Math.hypot(dx, dy) / (Math.min(w, h) / 2);
  if (d > 0.52 && d < 0.6) return WHITE;
  if (d < 0.26) return WHITE;
  return RED;
};
out(path.join(root, 'public', 'icon-192.png'), png(192, 192, full));
out(path.join(root, 'public', 'icon-512.png'), png(512, 512, full));
