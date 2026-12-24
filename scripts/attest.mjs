import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

function walk(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of readdirSync(current)) {
      const absolute = join(current, entry);
      if (statSync(absolute).isDirectory()) stack.push(absolute);
      else out.push(absolute);
    }
  }
  return out.sort();
}

function hashTree(dir) {
  const hash = createHash('sha256');
  for (const file of walk(dir)) {
    hash.update(relative(dir, file));
    hash.update('\0');
    hash.update(readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

const root = process.cwd();
const assetsDir = join(root, '.cloudflare', 'output', 'v1', 'workers', 'default', 'assets');
console.log(
  JSON.stringify({
    source_sha256: hashTree(join(root, 'src')),
    assets_sha256: hashTree(assetsDir),
  }),
);
