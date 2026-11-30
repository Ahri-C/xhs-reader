'use strict';

// Intentionally explicit: newly added project files never enter a release by default.
const files = [
  'package.json', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md',
  'src/extension.js', 'src/provider.js', 'src/client.js', 'src/session.js',
  'src/qr-login.js', 'src/keychain-lock.js', 'src/network.js', 'src/cookies.js',
  'src/protocol.js', 'src/errors.js', 'src/vendor/sign.js',
  'media/index.html', 'media/app.js', 'media/app.css', 'media/icon.svg', 'media/vendor/qrcode.js',
];

function assertFileList(actual) {
  const expected = files.slice().sort();
  const sorted = actual.slice().sort();
  if (new Set(actual).size !== actual.length || JSON.stringify(sorted) !== JSON.stringify(expected)) {
    throw new Error('Package file list does not match the explicit release allowlist.');
  }
}

function assertPublicText(content, label) {
  const rules = [
    ['personal directory', /(?:\/Users\/[^/\s"'<>]+\/|\/home\/[^/\s"'<>]+\/|[A-Za-z]:\\Users\\[^\\\s]+\\)/],
    ['email address', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
    ['credential literal', /\b(?:web_session|a1)=[A-Za-z0-9._-]{8,}/],
    ['access token literal', /["'](?:xsec_token|xsecToken|access_token)["']\s*:\s*["'][^"']{8,}["']/],
    ['private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ];
  for (const [category, pattern] of rules) {
    // Report only the category and file, never the matched private value.
    if (pattern.test(content)) throw new Error(`Package privacy check: ${category} in ${label}.`);
  }
}

module.exports = { files, assertFileList, assertPublicText };
