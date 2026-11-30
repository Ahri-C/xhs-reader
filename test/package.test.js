'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { files, assertFileList, assertPublicText } = require('../scripts/package-policy');
const { readZip, audit } = require('../scripts/check-vsix');
const root = path.resolve(__dirname, '..');

// Minimal stored ZIP fixtures, in memory only; never execute or extract their contents.
function zip(entries) {
  const local = []; const central = []; let offset = 0;
  for (const [name, value] of entries) {
    const encoded = Buffer.from(name); const data = Buffer.from(value);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50);
    header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(encoded.length, 26);
    const directory = Buffer.alloc(46); directory.writeUInt32LE(0x02014b50);
    directory.writeUInt32LE(data.length, 20); directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(encoded.length, 28); directory.writeUInt32LE(offset, 42);
    local.push(header, encoded, data); central.push(directory, encoded);
    offset += header.length + encoded.length + data.length;
  }
  const directory = Buffer.concat(central); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

function releaseEntries() {
  return [
    ['extension.vsixmanifest', '<PackageManifest/>'], ['[Content_Types].xml', '<Types/>'],
    ...files.map(file => [
      `extension/${file === 'README.md' ? 'readme.md' : file === 'LICENSE' ? 'LICENSE.txt' : file}`,
      fs.readFileSync(path.join(root, file)),
    ]),
  ];
}

test('release policy matches exact ignore rules and includes only necessary runtime files', () => {
  const rules = fs.readFileSync(path.join(root, '.vscodeignore'), 'utf8').trim().split(/\r?\n/);
  assert.deepEqual(rules, ['**', ...files.map(file => `!${file}`)]);
  assertFileList(files);
  for (const file of files) {
    assert.ok(fs.lstatSync(path.join(root, file)).isFile());
    assertPublicText(fs.readFileSync(path.join(root, file), 'utf8'), file);
  }
  for (const extra of ['.env', '.DS_Store', 'test/app.test.js', 'docs/TESTING.md', 'media/private.js']) {
    assert.throws(() => assertFileList([...files, extra]), /allowlist/);
  }
  assert.throws(() => assertFileList(files.slice(1)), /allowlist/);
  const manifest = require('../package.json');
  assert.equal(manifest.scripts.package, 'npm run check && npm test && node scripts/package.js');
  assert.equal(manifest.scripts['package:files'], 'node scripts/package.js --list');
});

test('privacy checks reject personal paths, emails and credentials without echoing matched values', () => {
  const samples = [
    '/Users/private-person/code/file', '/home/private-person/file', 'C:\\Users\\private-person\\file',
    'private-person@example.test', 'web_session=syntheticSecret123', 'a1=syntheticDevice123',
    '"xsecToken": "syntheticToken123"', '-----BEGIN PRIVATE KEY-----',
  ];
  for (const sample of samples) {
    assert.throws(() => assertPublicText(sample, 'fixture.js'), error => {
      assert.match(error.message, /fixture\.js/); assert.equal(error.message.includes(sample), false); return true;
    });
  }
  assert.doesNotThrow(() => assertPublicText('Cookie fields: a1 and web_session; MIT Copyright (c) 2024 Cloxl', 'notice.md'));
});

test('final archive audit accepts the exact release and rejects extra or missing entries and leaked literals', () => {
  const entries = releaseEntries();
  assert.equal(audit(zip(entries)).files, files.length + 2);
  assert.throws(() => audit(zip([...entries, ['extension/logs/private.log', 'private data']])), /allowlist/);
  assert.throws(() => audit(zip(entries.slice(1))), /allowlist/);
  const leaking = entries.map(([name, data]) => [name, name === 'extension/media/app.js' ? 'web_session=syntheticSecret123' : data]);
  assert.throws(() => audit(zip(leaking)), /credential literal/);
});

test('archive reader rejects traversal, duplicates, malformed bounds and oversized entries without extraction', () => {
  assert.throws(() => readZip(zip([['../private', 'data']])), /Unsafe/);
  assert.throws(() => readZip(zip([['file', 'a'], ['file', 'b']])), /duplicate/);
  for (const buffer of [Buffer.alloc(0), Buffer.alloc(100), Buffer.alloc(70000)]) assert.throws(() => readZip(buffer), /footer/);
  const malformed = zip([['file', 'a']]); malformed.writeUInt32LE(0xfffffffe, malformed.length - 6);
  assert.throws(() => readZip(malformed), /bounds/);
  assert.throws(() => readZip(zip([['large', Buffer.alloc(1024 * 1024 + 1)]])), /size limit/);
});
