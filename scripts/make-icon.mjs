// Draws media/icon.png (128 x 128, the size the Marketplace asks for) from the platform's own mark: the "V" of two
// strokes on the dark tile of the app icon (cc app/icon.svg: tile #0e1015 with a 22% radius and a faint 1px line, ink
// #eceff4, accent #5b8bff, the mark scaled 0.64 and centred). No dependency: a small polygon rasteriser with 8 x 8
// samples a pixel for smooth edges, and a PNG writer on node:zlib. The output is the same every run.
//   node scripts/make-icon.mjs
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const SIZE = 128;
const SS = 8; // samples per pixel side
const U = SIZE / 64; // one unit of the 64 x 64 design, in pixels

const TILE = [14, 16, 21];
const INK = [236, 239, 244];
const ACCENT = [91, 139, 255];
const RADIUS = 14;
const LINE = 1;

// The mark's two strokes in the design's own units, with the transform of the app icon (translate 11.52, scale 0.64).
const place = (pts) => pts.map(([x, y]) => [11.52 + 0.64 * x, 11.52 + 0.64 * y]);
const inkStroke = place([[43, 5], [60, 5], [34, 55], [31, 55]]);
const accentStroke = place([[4, 5], [21, 5], [33, 55], [30, 55]]);

function inPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether a point is inside the rounded square inset by `inset` units (radius shrinks with it). */
function inTile(x, y, inset) {
  const lo = inset, hi = 64 - inset, r = Math.max(0, RADIUS - inset);
  if (x < lo || x > hi || y < lo || y > hi) return false;
  const cx = x < lo + r ? lo + r : x > hi - r ? hi - r : x;
  const cy = y < lo + r ? lo + r : y > hi - r ? hi - r : y;
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
for (let py = 0; py < SIZE; py++) {
  raw[py * (SIZE * 4 + 1)] = 0; // filter: none
  for (let px = 0; px < SIZE; px++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const x = (px + (sx + 0.5) / SS) / U;
        const y = (py + (sy + 0.5) / SS) / U;
        if (!inTile(x, y, 0)) continue;
        let c = TILE;
        if (!inTile(x, y, LINE)) c = c.map((v, i) => Math.round(v * 0.92 + 255 * 0.08));
        if (inPolygon(x, y, inkStroke)) c = INK;
        if (inPolygon(x, y, accentStroke)) c = ACCENT;
        r += c[0]; g += c[1]; b += c[2]; a += 1;
      }
    }
    const n = SS * SS;
    const o = py * (SIZE * 4 + 1) + 1 + px * 4;
    raw[o] = a ? Math.round(r / a) : 0;
    raw[o + 1] = a ? Math.round(g / a) : 0;
    raw[o + 2] = a ? Math.round(b / a) : 0;
    raw[o + 3] = Math.round((255 * a) / n);
  }
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(join(root, "media"), { recursive: true });
writeFileSync(join(root, "media", "icon.png"), png);
console.log(`media/icon.png ${SIZE}x${SIZE}, ${png.length} bytes`);
