import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();

function copyFile(relSrc, relDst) {
  const src = path.join(root, relSrc);
  const dst = path.join(root, relDst);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

// Copy native input worker CJS script alongside compiled desktop client
copyFile('src/desktop/nut-worker.cjs', 'dist/desktop/nut-worker.cjs');

// Copy static HTML/CSS renderer assets
const rendererSrcDir = path.join(root, 'src', 'electron', 'renderer');
const rendererDstDir = path.join(root, 'dist', 'electron', 'renderer');
if (fs.existsSync(rendererSrcDir)) {
  fs.mkdirSync(rendererDstDir, { recursive: true });
  for (const entry of fs.readdirSync(rendererSrcDir)) {
    if (entry.endsWith('.html') || entry.endsWith('.css')) {
      fs.copyFileSync(path.join(rendererSrcDir, entry), path.join(rendererDstDir, entry));
    }
  }
}
