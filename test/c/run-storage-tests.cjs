'use strict';

/* Builds the host storage and health harnesses four times (plain and Aplite defines) and runs them all. */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const src = path.join(__dirname, 'storage-harness.c');
const healthSrc = path.join(__dirname, 'health-harness.c');
const stub = path.join(__dirname, 'stub');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pebble-storage-test-'));

function buildAndRun(name, extra, srcFile) {
  const bin = path.join(tmp, name);
  const args = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-I', stub].concat(extra, [srcFile || src, '-o', bin]);
  process.stdout.write(name + ': cc ' + extra.join(' ') + '\n');
  execFileSync('cc', args, { stdio: 'inherit' });
  execFileSync(bin, { stdio: 'inherit' });
}

try {
  buildAndRun('storage-normal', []);
  buildAndRun('storage-aplite', ['-DPBL_PLATFORM_APLITE']);
  buildAndRun('health-normal', [], healthSrc);
  buildAndRun('health-aplite', ['-DPBL_PLATFORM_APLITE'], healthSrc);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
