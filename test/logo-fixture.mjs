import fs from 'node:fs';
import path from 'node:path';
import { encodePng } from '../.agents/skills/bifang-ui-identity/scripts/png.mjs';

export function createLogoFixture(directory) {
  const folder = path.resolve(directory, 'logo-fixture');
  fs.mkdirSync(folder, { recursive: true });
  const size = 8;
  const candidates = [
    ['candidate-1', [25, 112, 86, 255]],
    ['candidate-2', [144, 72, 187, 255]],
    ['candidate-3', [215, 108, 40, 255]],
  ];
  const logoCandidates = Object.fromEntries(candidates.map(([id, color]) => {
    const file = path.join(folder, id + '.png');
    const pixels = Buffer.alloc(size * size * 4, Buffer.from(color));
    fs.writeFileSync(file, encodePng(size, pixels));
    return [id, file];
  }));
  return { logoCandidates, logoMaster: logoCandidates['candidate-2'] };
}
