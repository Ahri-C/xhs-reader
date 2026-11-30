'use strict';

const fs = require('node:fs');
const zlib = require('node:zlib');
const { files, assertPublicText } = require('./package-policy');

// Read ZIP entries in memory, never extract an archive into the workspace.
function readZip(buffer) {
  if (buffer.length > 8 * 1024 * 1024) throw new Error('VSIX exceeds the audit size limit.');
  const minimumEnd = Math.max(0, buffer.length - 65557);
  let end = buffer.length - 22;
  for (; end >= minimumEnd; end--) {
    if (buffer.readUInt32LE(end) === 0x06054b50 && end + 22 + buffer.readUInt16LE(end + 20) === buffer.length) break;
  }
  if (end < minimumEnd || buffer.length < 22) throw new Error('Invalid ZIP footer.');
  const count = buffer.readUInt16LE(end + 10);
  if (buffer.readUInt16LE(end + 4) || buffer.readUInt16LE(end + 6) ||
      buffer.readUInt16LE(end + 8) !== count || count > 100 || buffer.readUInt16LE(end + 20)) {
    throw new Error('Unsupported ZIP archive layout.');
  }
  let offset = buffer.readUInt32LE(end + 16);
  const directoryEnd = offset + buffer.readUInt32LE(end + 12);
  if (directoryEnd !== end) throw new Error('Invalid ZIP directory bounds.');
  const entries = new Map();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > directoryEnd || buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('Invalid ZIP directory entry.');
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const next = offset + 46 + nameLength + extraLength + commentLength;
    if (next > directoryEnd || flags & 1 || commentLength || buffer.readUInt16LE(offset + 34)) throw new Error('Unsupported ZIP entry.');
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    if (!name || entries.has(name) || name.includes('\\') || name.startsWith('/') || name.split('/').includes('..')) throw new Error('Unsafe or duplicate archive path.');
    if (size > 1024 * 1024 || (total += size) > 5 * 1024 * 1024) throw new Error('ZIP entries exceed the audit size limit.');
    if (local + 30 > directoryEnd || buffer.readUInt32LE(local) !== 0x04034b50) throw new Error('Invalid ZIP local header.');
    const localNameLength = buffer.readUInt16LE(local + 26);
    const start = local + 30 + localNameLength + buffer.readUInt16LE(local + 28);
    if (start + compressed > buffer.readUInt32LE(end + 16) ||
        buffer.subarray(local + 30, local + 30 + localNameLength).toString('utf8') !== name ||
        buffer.readUInt16LE(local + 8) !== method || buffer.readUInt16LE(local + 6) !== flags) {
      throw new Error('Mismatched ZIP local entry.');
    }
    const raw = buffer.subarray(start, start + compressed);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw, {maxOutputLength: 1024 * 1024}) : null;
    if (!data || data.length !== size) throw new Error('Invalid ZIP entry data.');
    entries.set(name, data);
    offset = next;
  }
  if (offset !== directoryEnd) throw new Error('Invalid ZIP directory length.');
  return entries;
}

function audit(buffer) {
  const entries = readZip(buffer);
  const packagedName = file => file === 'README.md' ? 'readme.md' : file === 'LICENSE' ? 'LICENSE.txt' : file;
  const expected = ['extension.vsixmanifest', '[Content_Types].xml', ...files.map(file => `extension/${packagedName(file)}`)].sort();
  if (JSON.stringify([...entries.keys()].sort()) !== JSON.stringify(expected)) throw new Error('VSIX contents differ from the release allowlist.');
  for (const [name, data] of entries) assertPublicText(data.toString('utf8'), name);
  const manifest = JSON.parse(entries.get('extension/package.json').toString('utf8'));
  if (manifest.name !== 'xhs-reader' || manifest.publisher !== 'local-tools' || manifest.displayName !== 'xhs reader') {
    throw new Error('Unexpected extension identity in VSIX.');
  }
  return {files: entries.size, version: manifest.version};
}

if (require.main === module) {
  try {
    if (!process.argv[2]) throw new Error('Usage: node scripts/check-vsix.js <file.vsix>');
    const result = audit(fs.readFileSync(process.argv[2]));
    console.log(`VSIX audit passed (${result.files} files, version ${result.version}); no personal-path or credential-literal matches.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { readZip, audit };
