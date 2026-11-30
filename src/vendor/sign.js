"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildSignedBody = exports.md5hex = exports.SIGN_CONFIG = void 0;
exports.pythonQuote = pythonQuote;
exports.generateA1 = generateA1;
exports.buildContentString = buildContentString;
exports.buildSignedUrl = buildSignedUrl;
exports.signXsCommon = signXsCommon;
exports.signHeaders = signHeaders;
exports.extractA1 = extractA1;
/**
 * 小红书 x-s / x-s-common 纯算法签名 (零依赖, 只用 node:crypto)。
 *
 * Copied from FelixMoon.xhs-fish 0.4.7 (package metadata declares MIT).
 * Original algorithm: https://github.com/Cloxl/xhshow
 * Copyright (c) 2024 Cloxl; see ../../THIRD_PARTY_NOTICES.md.
 *
 * 非公开接口及签名算法可能变化。
 * 算法失效时停止请求，使用官方网页；使用说明见 ../../README.md。
 */
const crypto = __importStar(require("crypto"));
/* ================= 配置常量 (xhshow config/config.py) ================= */
exports.SIGN_CONFIG = {
    CUSTOM_BASE64_ALPHABET: 'ZmserbBoHQtNP+wOcza/LpngG8yJq42KWYj0DSfdikx3VT16IlUAFM97hECvuRX5',
    X3_BASE64_ALPHABET: 'MfgqrsbcyzPQRStuvC7mn501HIJBo2DEFTKdeNOwxWXYZap89+/A4UVLhijkl63G',
    STD_BASE64_ALPHABET: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
    HEX_KEY: '71a302257793271ddd273bcee3e4b98d9d7935e1da33f5765e2ea8afb6dc77a51a499d23b67c20660025860cbf13d4540d92497f58686c574e508f46e1956344f39139bf4faf22a3eef120b79258145b2feb5193b6478669961298e79bedca646e1a693a926154a5a7a1bd1cf0dedb742f917a747a1e388b234f2277516db7116035439730fa61e9822a0eca7bff72d8',
    VERSION_BYTES: [121, 104, 96, 41],
    PAYLOAD_LENGTH: 144,
    A1_LENGTH: 52,
    APP_ID_LENGTH: 10,
    MD5_XOR_LENGTH: 8,
    A3_PREFIX: [2, 97, 51, 16],
    ENV_TABLE: [115, 248, 83, 102, 103, 201, 181, 131, 99, 94, 4, 68, 250, 132, 21],
    ENV_CHECKS_DEFAULT: [0, 1, 18, 1, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0],
    HASH_IV: [1831565813, 461845907, 2246822507, 3266489909],
    X3_PREFIX: 'mns0301_',
    XYS_PREFIX: 'XYS_',
    XYW_PREFIX: 'XYW_',
    XYW_SIGN_SVN: '56',
    XYW_SIGN_TYPE: 'x2',
    XYW_SIGN_VERSION: '1',
    XYW_AES_KEY: '7cc4adla5ay0701v',
    XYW_AES_IV: '4uzjr7mbsibcaldp',
    XYW_ENV_FLAGS_DEFAULT: '0|0|0|1|0|0|1|0|0|0|1|0|0|0|0|1|0|0|1',
    B1_SECRET_KEY: 'xhswebmplfbt',
    PUBLIC_USERAGENT: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0',
    SIGNATURE_DATA_TEMPLATE: { x0: '4.3.5', x1: 'xhs-pc-web', x2: 'Windows', x3: '', x4: 'object' },
    XSCOMMON_TEMPLATE: {
        s0: 5, s1: '', x0: '1', x1: '4.3.5', x2: 'Windows', x3: 'xhs-pc-web',
        x4: '4.86.0', x5: '', x6: '', x7: '', x8: '', x9: -596800761, x10: 0, x11: 'normal',
    },
};
/* ================= 基础工具 ================= */
const md5hex = (s) => crypto.createHash('md5').update(typeof s === 'string' ? Buffer.from(s, 'utf8') : s).digest('hex');
exports.md5hex = md5hex;
const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
function translateAlphabet(b64, from, to) {
    let out = '';
    for (const ch of b64) {
        const i = from.indexOf(ch);
        out += i === -1 ? ch : to[i];
    }
    return out;
}
const encodeCustom = (bytes) => translateAlphabet(Buffer.from(bytes).toString('base64'), exports.SIGN_CONFIG.STD_BASE64_ALPHABET, exports.SIGN_CONFIG.CUSTOM_BASE64_ALPHABET);
const encodeX3 = (bytes) => translateAlphabet(Buffer.from(bytes).toString('base64'), exports.SIGN_CONFIG.STD_BASE64_ALPHABET, exports.SIGN_CONFIG.X3_BASE64_ALPHABET);
/** Python urllib.parse.quote 等价: safe 之外的字符一律 %XX (UTF-8, 大写 hex) */
function pythonQuote(str, safe) {
    const alwaysSafe = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-~';
    const ok = new Set([...alwaysSafe, ...safe]);
    const bytes = Buffer.from(str, 'utf8');
    let out = '';
    for (const b of bytes) {
        const ch = String.fromCharCode(b);
        out += ok.has(ch) ? ch : '%' + b.toString(16).toUpperCase().padStart(2, '0');
    }
    return out;
}
/** 标准 CRC32 (binascii.crc32 等价), 生成 a1 用 */
function crc32std(bytes) {
    let c = 0xffffffff;
    for (const b of bytes) {
        c ^= b;
        for (let i = 0; i < 8; i++) {
            c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
        }
    }
    return (c ^ 0xffffffff) >>> 0;
}
/** JS 风格 CRC32 (xhshow crc32_encrypt.py 等价, 返回有符号 int32), x-s-common 的 x9 用 */
function crc32JsInt(str) {
    const tbl = [];
    for (let d = 0; d < 256; d++) {
        let r = d;
        for (let i = 0; i < 8; i++) {
            r = r & 1 ? (r >>> 1) ^ 0xedb88320 : r >>> 1;
        }
        tbl[d] = r >>> 0;
    }
    let c = 0xffffffff;
    for (let i = 0; i < str.length; i++) {
        c = (tbl[((c & 0xff) ^ (str.charCodeAt(i) & 0xff)) & 0xff] ^ (c >>> 8)) >>> 0;
    }
    const u = ((0xffffffff ^ c) ^ 0xedb88320) >>> 0;
    return u & 0x80000000 ? u - 0x100000000 : u;
}
/** RC4 (pycryptodome ARC4 等价), b1 加密用 */
function rc4(keyBytes, dataBytes) {
    const S = Array.from({ length: 256 }, (_, i) => i);
    let j = 0;
    for (let i = 0; i < 256; i++) {
        j = (j + S[i] + keyBytes[i % keyBytes.length]) & 0xff;
        [S[i], S[j]] = [S[j], S[i]];
    }
    const out = new Uint8Array(dataBytes.length);
    let x = 0;
    let y = 0;
    for (let k = 0; k < dataBytes.length; k++) {
        x = (x + 1) & 0xff;
        y = (y + S[x]) & 0xff;
        [S[x], S[y]] = [S[y], S[x]];
        out[k] = dataBytes[k] ^ S[(S[x] + S[y]) & 0xff];
    }
    return out;
}
/* ================= 随机生成 (random_gen.py) ================= */
const HEX_CHARS = 'abcdef0123456789';
const randHex = (n) => Array.from({ length: n }, () => HEX_CHARS[randInt(0, 15)]).join('');
/** 生成 52 位 a1 cookie (扫码登录会话的 cookie 罐起点) */
function generateA1() {
    const tsHex = Date.now().toString(16);
    const charset = 'abcdefghijklmnopqrstuvwxyz1234567890';
    const rand30 = Array.from({ length: 30 }, () => charset[randInt(0, charset.length - 1)]).join('');
    const aPart = tsHex + rand30 + '5' + '0' + '000';
    const crc = crc32std(Buffer.from(aPart, 'utf8'));
    return (aPart + String(crc)).slice(0, 52);
}
function generateXrayTraceId(tsMs, seq) {
    const s = seq ?? randInt(0, 8388607);
    // ts << 23 会超过 2^53, 必须用 BigInt
    const part1 = ((BigInt(tsMs) << 23n) | BigInt(s)).toString(16).padStart(16, '0');
    return part1 + randHex(16);
}
/* ================= XYS_ 签名 (crypto.py) ================= */
const rotl32 = (v, n) => ((v << n) | (v >>> (32 - n))) >>> 0;
function intToLeBytes(val, length) {
    const arr = [];
    let v = BigInt(val);
    for (let i = 0; i < length; i++) {
        arr.push(Number(v & 0xffn));
        v >>= 8n;
    }
    return arr;
}
function customHashV2(inputBytes) {
    let [s0, s1, s2, s3] = exports.SIGN_CONFIG.HASH_IV;
    const length = inputBytes.length;
    s0 = (s0 ^ length) >>> 0;
    s1 = (s1 ^ (length << 8)) >>> 0;
    s2 = (s2 ^ (length << 16)) >>> 0;
    s3 = (s3 ^ (length << 24)) >>> 0;
    for (let i = 0; i < length / 8; i++) {
        const o = i * 8;
        const v0 = (inputBytes[o] | (inputBytes[o + 1] << 8) | (inputBytes[o + 2] << 16) | (inputBytes[o + 3] << 24)) >>> 0;
        const v1 = (inputBytes[o + 4] | (inputBytes[o + 5] << 8) | (inputBytes[o + 6] << 16) | (inputBytes[o + 7] << 24)) >>> 0;
        s0 = rotl32((((s0 + v0) >>> 0) ^ s2) >>> 0, 7);
        s1 = rotl32((((v0 ^ s1) + s3) >>> 0) >>> 0, 11);
        s2 = rotl32((((s2 + v1) >>> 0) ^ s0) >>> 0, 13);
        s3 = rotl32((((s3 ^ v1) + s1) >>> 0) >>> 0, 17);
    }
    const t0 = (s0 ^ length) >>> 0;
    const t1 = (s1 ^ t0) >>> 0;
    const t2 = (s2 + t1) >>> 0;
    const t3 = (s3 ^ t2) >>> 0;
    const r0 = rotl32(t0, 9);
    const r1 = rotl32(t1, 13);
    const r2 = rotl32(t2, 17);
    const r3 = rotl32(t3, 19);
    const f0 = (r0 + r2) >>> 0;
    const f1 = (r1 ^ r3) >>> 0;
    const f2 = (r2 + f0) >>> 0;
    const f3 = (r3 ^ f1) >>> 0;
    return [f0, f1, f2, f3].flatMap((s) => intToLeBytes(s, 4));
}
function buildPayloadArray(hexParameter, hexMd5Path, a1Value, appId, stringParam, timestampMs) {
    const seed = randInt(0, 0xffffffff);
    const seedByte = seed & 0xff;
    const payload = [...exports.SIGN_CONFIG.VERSION_BYTES];
    payload.push(...intToLeBytes(seed, 4));
    const tsBytes = intToLeBytes(timestampMs, 8);
    payload.push(...tsBytes);
    payload.push(...intToLeBytes(timestampMs - randInt(10, 50) * 1000, 8));
    payload.push(...intToLeBytes(randInt(15, 50), 4));
    payload.push(...intToLeBytes(randInt(1000, 1200), 4));
    payload.push(...intToLeBytes(Buffer.byteLength(stringParam, 'utf8'), 4));
    const md5Bytes = Buffer.from(hexParameter, 'hex');
    for (let i = 0; i < exports.SIGN_CONFIG.MD5_XOR_LENGTH; i++) {
        payload.push(md5Bytes[i] ^ seedByte);
    }
    const a1Bytes = Buffer.alloc(exports.SIGN_CONFIG.A1_LENGTH);
    Buffer.from(a1Value, 'utf8').copy(a1Bytes, 0, 0, exports.SIGN_CONFIG.A1_LENGTH);
    payload.push(a1Bytes.length, ...a1Bytes);
    const appBytes = Buffer.alloc(exports.SIGN_CONFIG.APP_ID_LENGTH);
    Buffer.from(appId, 'utf8').copy(appBytes, 0, 0, exports.SIGN_CONFIG.APP_ID_LENGTH);
    payload.push(appBytes.length, ...appBytes);
    payload.push(1, seedByte ^ exports.SIGN_CONFIG.ENV_TABLE[0]);
    for (let i = 1; i < 15; i++) {
        payload.push(exports.SIGN_CONFIG.ENV_TABLE[i] ^ exports.SIGN_CONFIG.ENV_CHECKS_DEFAULT[i]);
    }
    const md5PathBytes = [];
    for (let i = 0; i < 32; i += 2) {
        md5PathBytes.push(parseInt(hexMd5Path.slice(i, i + 2), 16));
    }
    const a3 = customHashV2([...tsBytes, ...md5PathBytes]);
    payload.push(...exports.SIGN_CONFIG.A3_PREFIX, ...a3.map((b) => b ^ seedByte));
    return payload;
}
function xorTransformArray(source) {
    const key = Buffer.from(exports.SIGN_CONFIG.HEX_KEY, 'hex');
    const out = new Uint8Array(source.length);
    for (let i = 0; i < source.length; i++) {
        out[i] = i < key.length ? (source[i] ^ key[i]) & 0xff : source[i] & 0xff;
    }
    return out;
}
/**
 * content string (MD5 输入):
 *   GET  → uri?k=v&k2=v2  (value 用 Python quote, safe=',')
 *   POST → uri + 紧凑 JSON
 * ⚠️ 编码规则和 URL 构造必须完全一致, 否则服务端验签失败 (406)
 */
function buildContentString(method, uri, payload) {
    if (method === 'POST') {
        return uri + JSON.stringify(payload ?? {});
    }
    const keys = Object.keys(payload ?? {});
    if (!keys.length) {
        return uri;
    }
    const parts = keys.map((k) => {
        const v = payload[k];
        const vs = Array.isArray(v) ? v.join(',') : v == null ? '' : String(v);
        return `${k}=${pythonQuote(vs, ',')}`;
    });
    return `${uri}?${parts.join('&')}`;
}
/** POST 请求体: 必须和 buildContentString 里的序列化逐字节一致 (紧凑 JSON, key 序=插入序) */
const buildSignedBody = (payload) => JSON.stringify(payload ?? {});
exports.buildSignedBody = buildSignedBody;
/** 用签名同款编码拼请求 URL (GET) —— 必须和 content string 一致 */
function buildSignedUrl(host, uri, payload) {
    const keys = Object.keys(payload ?? {});
    if (!keys.length) {
        return host + uri;
    }
    const parts = keys.map((k) => {
        const v = payload[k];
        const vs = Array.isArray(v) ? v.join(',') : v == null ? '' : String(v);
        return `${k}=${pythonQuote(vs, ',')}`;
    });
    return `${host}${uri}?${parts.join('&')}`;
}
function signXs(method, uri, a1Value, payload, timestampMs, platform) {
    const contentString = buildContentString(method, uri, payload);
    const dValue = (0, exports.md5hex)(contentString);
    const mValue = method === 'GET' ? dValue : (0, exports.md5hex)(uri);
    const payloadArray = buildPayloadArray(dValue, mValue, a1Value, 'xhs-pc-web', contentString, timestampMs);
    const xorResult = xorTransformArray(payloadArray);
    const x3Signature = encodeX3(xorResult.slice(0, exports.SIGN_CONFIG.PAYLOAD_LENGTH));
    const signatureData = { ...exports.SIGN_CONFIG.SIGNATURE_DATA_TEMPLATE, x2: platform, x3: exports.SIGN_CONFIG.X3_PREFIX + x3Signature };
    return exports.SIGN_CONFIG.XYS_PREFIX + encodeCustom(Buffer.from(JSON.stringify(signatureData), 'utf8'));
}
/* ================= XYW_ 签名 (xyw_crypto.py) ================= */
function signXyw(method, uri, a1Value, payload, timestampMs) {
    const contentString = buildContentString(method, uri, payload);
    const x1 = (0, exports.md5hex)(`url=${contentString}`);
    const message = `x1=${x1};x2=${exports.SIGN_CONFIG.XYW_ENV_FLAGS_DEFAULT};x3=${a1Value};x4=${timestampMs};`;
    const b64 = Buffer.from(message, 'utf8').toString('base64');
    // AES-128-CBC + PKCS7 (node 自动补 padding, 与 Python _pkcs7_pad 等价)
    const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.from(exports.SIGN_CONFIG.XYW_AES_KEY), Buffer.from(exports.SIGN_CONFIG.XYW_AES_IV));
    const encrypted = Buffer.concat([cipher.update(b64, 'utf8'), cipher.final()]);
    const xywData = {
        signSvn: exports.SIGN_CONFIG.XYW_SIGN_SVN,
        signType: exports.SIGN_CONFIG.XYW_SIGN_TYPE,
        appId: 'xhs-pc-web',
        signVersion: exports.SIGN_CONFIG.XYW_SIGN_VERSION,
        payload: encrypted.toString('hex'),
    };
    return exports.SIGN_CONFIG.XYW_PREFIX + Buffer.from(JSON.stringify(xywData), 'utf8').toString('base64');
}
/* ================= x-s-common (common_sign.py + fingerprint.py) ================= */
function generateB1() {
    // b1 只用这 18 个指纹字段, 除 x36/x44 外都是常量
    // key 顺序必须和 fingerprint.py 的 b1_fp 一致 (无 x40/x41)
    const ordered = {
        x33: '0', x34: '0', x35: '0', x36: String(randInt(1, 20)),
        x37: '0|0|0|0|0|0|0|0|0|1|0|0|0|0|0|0|0|0|1|0|0|0|0|0',
        x38: '0|0|1|0|1|0|0|0|0|0|1|0|1|0|1|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0',
        x39: 0, x42: '3.4.4', x43: '742cc32c', x44: String(Date.now()),
        x45: '__SEC_CAV__1-1-1-1-1|__SEC_WSA__|', x46: 'false', x48: '', x49: '{list:[],type:}',
        x50: '', x51: '', x52: '', x82: '_0x17a2|_0x1954',
    };
    const json = JSON.stringify(ordered);
    const rc4Out = rc4(Buffer.from(exports.SIGN_CONFIG.B1_SECRET_KEY, 'utf8'), Buffer.from(json, 'utf8'));
    // fingerprint.py: latin1 decode → python quote → %-parse 还原 ≡ UTF-8 编码后的字节序列
    const latin1 = Buffer.from(rc4Out).toString('latin1');
    return encodeCustom(Buffer.from(latin1, 'utf8'));
}
function signXsCommon(a1Value, platform = exports.SIGN_CONFIG.XSCOMMON_TEMPLATE.x2) {
    const b1 = generateB1();
    const x9 = crc32JsInt(b1);
    const signStruct = { ...exports.SIGN_CONFIG.XSCOMMON_TEMPLATE, x2: platform, x5: a1Value, x8: b1, x9 };
    return encodeCustom(Buffer.from(JSON.stringify(signStruct), 'utf8'));
}
/**
 * 生成一次请求的全部签名头。
 * @param signFormat 数据类接口 (评论等) 2026-03 起要求 'xyw'; 登录类接口 'xys' 即可
 * @param platform 调用方传入的实际宿主系统类型；省略时保留原适配器默认值。
 */
function signHeaders(method, uri, a1Value, payload, signFormat = 'xys', platform = exports.SIGN_CONFIG.SIGNATURE_DATA_TEMPLATE.x2) {
    const timestampMs = Date.now();
    const x_s = signFormat === 'xyw'
        ? signXyw(method, uri, a1Value, payload, timestampMs)
        : signXs(method, uri, a1Value, payload, timestampMs, platform);
    return {
        'x-s': x_s,
        'x-s-common': signXsCommon(a1Value, platform),
        'x-t': String(timestampMs),
        'x-b3-traceid': randHex(16),
        'x-xray-traceid': generateXrayTraceId(timestampMs),
        'x-mns': 'unload',
        'xy-direction': String(randInt(10, 100)),
    };
}
/** 从 cookie header 字符串里取 a1 (签名必需) */
function extractA1(cookieHeader) {
    const m = /(?:^|;\s*)a1=([^;]+)/.exec(cookieHeader);
    return m ? m[1] : '';
}
// Vendored JavaScript; no source map is shipped.