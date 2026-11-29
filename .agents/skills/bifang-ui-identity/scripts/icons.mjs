import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeMaster, encodePng, resizeRgba } from './png.mjs';

const defaults = fileURLToPath(new URL('../assets/defaults', import.meta.url));

function icns(png) {
  const header = Buffer.alloc(16);
  header.write('icns');
  header.writeUInt32BE(header.length + png.length, 4);
  header.write('ic08', 8);
  header.writeUInt32BE(8 + png.length, 12);
  return Buffer.concat([header, png]);
}

function ico(png) {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(header.length, 18);
  return Buffer.concat([header, png]);
}

function scaffoldRing(size) {
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const distance = Math.hypot((x + 0.5) / size - 0.5, (y + 0.5) / size - 0.5);
      if (distance > 0.46) continue;
      const offset = (y * size + x) * 4;
      pixels.set(distance > 0.16 && distance < 0.28 ? [244, 249, 252, 255] : [28, 78, 111, 255], offset);
    }
  }
  return encodePng(size, pixels);
}

/** 兼容既有中性脚手架的默认资源，按适配器请求返回字节。 */
export function scaffoldIcon(name) {
  switch (name) {
    case 'logo.png':
    case 'favicon.png':
    case 'icon.png':
      return readFileSync(path.join(defaults, name));
    case '32x32.png':
      return scaffoldRing(32);
    case 'icon.icns':
      return icns(scaffoldRing(256));
    case 'icon.ico':
      return ico(scaffoldRing(256));
    default:
      throw new Error('未知的中性图标资源：' + name);
  }
}

export function generateIconSet(source) {
  const image = decodeMaster(source);
  const smallest = resizeRgba(image, 32);
  if (!smallest.some((value, index) => index % 4 === 3 && value !== 0)) {
    throw new Error('母版缩小到 32 像素后没有可见像素');
  }
  const png = size => encodePng(size, resizeRgba(image, size), image.color);
  const native = png(256);
  return new Map([
    ['logo-master.png', source],
    ['logo.png', png(512)],
    ['favicon.png', png(64)],
    ['icon.png', png(1024)],
    ['32x32.png', encodePng(32, smallest, image.color)],
    ['icon.icns', icns(native)],
    ['icon.ico', ico(native)],
  ]);
}
