import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOTS = ['src', 'electron', 'shared'];
const MAX_LINES = 600;
const REGION_PRELOAD = 'electron/region/preload.ts';

function sourceFiles(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const oversized = ROOTS.flatMap(sourceFiles)
  .map((path) => ({ path: relative(process.cwd(), path), lines: readFileSync(path, 'utf8').split(/\r?\n/).length }))
  .filter((file) => file.lines > MAX_LINES)
  .sort((a, b) => b.lines - a.lines);

if (oversized.length) {
  for (const file of oversized) console.error(`${file.path}: ${file.lines} lines (max ${MAX_LINES})`);
  process.exitCode = 1;
} else {
  console.log(`ARCHITECTURE_SIZE_OK max=${MAX_LINES}`);
}

const regionPreload = readFileSync(REGION_PRELOAD, 'utf8');
if (/from\s+['"][^'"]*shared\//.test(regionPreload)) {
  console.error(`${REGION_PRELOAD}: must remain self-contained so the sandbox preload emits no shared chunk`);
  process.exitCode = 1;
} else {
  console.log('REGION_PRELOAD_ISOLATION_OK');
}
