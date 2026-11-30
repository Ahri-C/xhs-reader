# Third-party notices

## Signing adapter

[src/vendor/sign.js](src/vendor/sign.js) is copied from the locally installed
`FelixMoon.xhs-fish` version 0.4.7. Local changes include attribution/comments
and optional OS metadata parameters for `signHeaders` and `signXsCommon`, so
requests can report the actual extension-host OS without modifying shared
templates. The signing primitives and original defaults are retained. Its
`package.json` declares `license: MIT`. The public Marketplace VSIX for 0.4.7
was checked and contains no standalone license or copyright notice file, and its
manifest lists no source repository. Publisher attribution: FelixMoon. The
MIT metadata is evidence of the declared license, but does not establish the
complete copyright notice for the JavaScript adapter. Confirm the notice with
the publisher before publicly redistributing the adapter.

Source package: https://marketplace.visualstudio.com/items?itemName=FelixMoon.xhs-fish

The adapter credits [Cloxl/xhshow](https://github.com/Cloxl/xhshow) as its algorithm
source. The following notice is from that repository's
[LICENSE](https://github.com/Cloxl/xhshow/blob/master/LICENSE).

## QR renderer

[media/vendor/qrcode.js](media/vendor/qrcode.js) is the QR Code Generator for
JavaScript by Kazuhiko Arase. It is byte-for-byte identical to `package/qrcode.js`
in the official `qrcode-generator` 1.4.4 npm tarball. Its original MIT header is
preserved.

Upstream: [qrcode-generator 1.4.4](https://www.npmjs.com/package/qrcode-generator/v/1.4.4)
([license](https://github.com/kazuhikoarase/qrcode-generator/blob/master/LICENSE)).
The vendored file's SHA-256 is
`18ae399f81182bc9de916e9c77b195df20cc58d6f2d55a62b085a299f1bf1780`.

## MIT notices

Copyright (c) 2024 Cloxl

Copyright (c) 2009 Kazuhiko Arase

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
