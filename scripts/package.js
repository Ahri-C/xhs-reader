'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { files, assertFileList, assertPublicText } = require('./package-policy');
const { audit } = require('./check-vsix');
const root = path.resolve(__dirname, '..');
const manifest = require('../package.json');
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const env = { ...process.env, NO_COLOR: '1' };
const tool = ['@vscode/vsce@4.1.0'];

function preflight() {
  const rules = fs.readFileSync(path.join(root, '.vscodeignore'), 'utf8').trim().split(/\r?\n/);
  if (JSON.stringify(rules) !== JSON.stringify(['**', ...files.map(file => `!${file}`)])) {
    throw new Error('Release allowlist and .vscodeignore are inconsistent.');
  }
  for (const file of files) {
    const target = path.join(root, file);
    if (!fs.lstatSync(target).isFile() || fs.realpathSync(target) !== path.join(fs.realpathSync(root), file)) {
      throw new Error(`Release entry must be a regular file without symlinked parents: ${file}`);
    }
    assertPublicText(fs.readFileSync(target, 'utf8'), file);
  }
  const listing = execFileSync(npx, [...tool, 'ls', '--no-dependencies'], {cwd: root, env, encoding: 'utf8'});
  const actual = listing.trim().split(/\r?\n/).filter(Boolean);
  assertFileList(actual);
  return actual;
}

try {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Packaging requires Node.js 22+.');
  if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== '--list')) throw new Error('Usage: node scripts/package.js [--list]');
  const actual = preflight();
  if (process.argv[2] === '--list') {
    console.log(actual.join('\n'));
    console.log(`Release preflight passed (${actual.length} files).`);
  } else {
    const output = path.join(root, 'dist', `${manifest.name}-${manifest.version}.vsix`);
    if (fs.existsSync(output)) throw new Error('VSIX already exists. Change the version or inspect and remove the previous artifact before rebuilding.');
    fs.mkdirSync(path.dirname(output), {recursive: true});
    try {
      execFileSync(npx, [...tool, 'package', '--no-dependencies', '--allow-missing-repository', '--no-rewrite-relative-links', '--out', output], {cwd: root, env, stdio: 'inherit'});
      const result = audit(fs.readFileSync(output));
      if (result.version !== manifest.version) throw new Error('VSIX version does not match the project.');
      console.log(`Release audit passed (${result.files} archive entries). Output: dist/${path.basename(output)}`);
    } catch (error) {
      // Only remove the new artifact created by this invocation, never an existing package.
      if (fs.existsSync(output)) fs.unlinkSync(output);
      throw error;
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
