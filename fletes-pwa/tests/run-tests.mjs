import { rolldown } from 'rolldown';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const tempDir = mkdtempSync(path.join(tmpdir(), 'fletes-pwa-tests-'));
const outFile = path.join(tempDir, 'domain.test.mjs');

try {
  const bundle = await rolldown({
    input: path.join(__dirname, 'domain.test.ts'),
    external: [/^node:/],
  });
  await bundle.write({
    file: outFile,
    format: 'esm',
  });
  await bundle.close();

  const res = spawnSync(process.execPath, ['--test', outFile], {
    stdio: 'inherit',
  });
  process.exitCode = res.status ?? 1;
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
