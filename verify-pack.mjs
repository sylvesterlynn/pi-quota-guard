// Run through npm run verify. This never publishes the package.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'));
assert.ok(manifest.keywords.includes('pi-package'));
assert.deepEqual(manifest.pi.extensions, ['./index.js']);
assert.equal(manifest.publishConfig.access, 'public');
assert.ok(!manifest.private);
const [pkg] = JSON.parse(
  execFileSync(
    process.execPath,
    [process.env.npm_execpath, 'pack', '--dry-run', '--json', '--ignore-scripts'],
    { encoding: 'utf8' },
  ),
);
const files = pkg.files.map((f) => f.path).sort();
assert.deepEqual(
  files,
  [
    'index.js',
    'i18n.js',
    'quota.js',
    'stats.js',
    'README.md',
    'README.zh-CN.md',
    'LICENSE',
    'CHANGELOG.md',
    'package.json',
  ].sort(),
);
console.log('Verified ' + pkg.name + '@' + pkg.version + ' · ' + files.length + ' files');
console.log(files.join('\n'));
