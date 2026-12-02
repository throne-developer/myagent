// 生成 PWA 图标（纯 Node，无依赖）：暖橙底 + 白色爪印
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePNG(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter none
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- 几何辅助（超采样 4x 抗锯齿）----
const SS = 4;

function roundedRect(x, y, w, h, r) {
  return (px, py) => {
    if (px < x || py < y || px > x + w || py > y + h) return false;
    const cx = Math.min(Math.max(px, x + r), x + w - r);
    const cy = Math.min(Math.max(py, y + r), y + h - r);
    return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
  };
}

function circle(cx, cy, r) {
  return (px, py) => (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}

// 椭圆：掌心肉垫
function ellipse(cx, cy, rx, ry) {
  return (px, py) => ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 <= 1;
}

function mix(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function render(size, { padding = 0, bgRadius = 0.235, scale = 1 } = {}) {
  const W = size * SS;
  const buf = Buffer.alloc(W * W * 4);
  const top = [0xf0, 0x82, 0x43];   // 暖橙
  const bottom = [0xd9, 0x4f, 0x2b]; // 深橙

  // 背景（可选圆角，maskable 用满铺）
  const inset = padding * W;
  const bg = bgRadius > 0
    ? roundedRect(inset, inset, W - inset * 2, W - inset * 2, (W - inset * 2) * bgRadius)
    : () => true;

  // 爪印几何：以画布中心为基准
  const cx = W / 2;
  const cy = W / 2;
  const s = W * 0.30 * scale; // 爪印半径基准

  const pad = ellipse(cx, cy + s * 0.66, s * 0.62, s * 0.50);
  const toes = [
    circle(cx - s * 0.90, cy - s * 0.10, s * 0.26),
    circle(cx - s * 0.36, cy - s * 0.56, s * 0.27),
    circle(cx + s * 0.36, cy - s * 0.56, s * 0.27),
    circle(cx + s * 0.90, cy - s * 0.10, s * 0.26),
  ];

  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const i = (y * W + x) * 4;
      if (!bg(px, py)) { buf[i + 3] = 0; continue; }
      const t = (y / W);
      let [r, g, b] = mix(top, bottom, t * 0.9);
      // 左上柔光
      const glow = Math.max(0, 1 - Math.hypot(px - W * 0.22, py - W * 0.16) / (W * 0.75));
      const gl = glow * glow * 0.22;
      r = Math.round(r + (255 - r) * gl);
      g = Math.round(g + (250 - g) * gl);
      b = Math.round(b + (240 - b) * gl);

      const inPaw = pad(px, py) || toes.some((f) => f(px, py));
      if (inPaw) { r = 0xfd; g = 0xfa; b = 0xf4; }
      buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = 255;
    }
  }

  // 降采样
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = ((y * SS + dy) * W + (x * SS + dx)) * 4;
          const al = buf[i + 3] / 255;
          r += buf[i] * al; g += buf[i + 1] * al; b += buf[i + 2] * al; a += al;
        }
      }
      const n = SS * SS;
      const o = (y * size + x) * 4;
      if (a === 0) { out[o + 3] = 0; continue; }
      out[o] = Math.round(r / a);
      out[o + 1] = Math.round(g / a);
      out[o + 2] = Math.round(b / a);
      out[o + 3] = Math.round((a / n) * 255);
    }
  }
  return encodePNG(size, size, out);
}

mkdirSync(new URL('../icons/', import.meta.url), { recursive: true });
const base = new URL('../icons/', import.meta.url);

const jobs = [
  ['icon-180.png', 180, { bgRadius: 0.235 }],
  ['icon-192.png', 192, { bgRadius: 0.235 }],
  ['icon-512.png', 512, { bgRadius: 0.235 }],
  ['icon-maskable-512.png', 512, { bgRadius: 0, scale: 0.78 }],
];

for (const [name, size, opt] of jobs) {
  writeFileSync(new URL(name, base), render(size, opt));
  console.log('✓', name, size + 'px');
}
