'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
let count = 0;

function check(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) check(file);
    else if (entry.name.endsWith('.js')) {
      execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
      count++;
    }
  }
}
for (const name of ['src', 'media', 'test', 'scripts']) check(path.join(root, name));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (!fs.existsSync(path.join(root, manifest.main))) throw new Error('Missing extension entry point');
for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md']) {
  if (!fs.existsSync(path.join(root, name))) throw new Error(`Missing ${name}`);
}
console.log(`Syntax and entry-point checks passed (${count} JavaScript files).`);
