/* ==========================================================================
 * iOSPatch — Mach-O In-Place Server URL Patcher
 * Quét endpoint http/https trong __cstring, __const, __ustring (UTF-16LE)
 * và ghi đè domain mới tại chỗ (đệm 0x00 giữ nguyên kích thước binary).
 * ========================================================================== */
(function (global) {
  'use strict';

  const TD_UTF8 = new TextDecoder('utf-8', { fatal: false });
  const TD_UTF16 = new TextDecoder('utf-16le', { fatal: false });
  const TE_UTF8 = new TextEncoder();

  const URL_RE = /^https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=\%]{4,240}$/;
  const SYSTEM_HOST_RE = /^https?:\/\/([a-z0-9-]+\.)*(apple\.com|icloud\.com|mzstatic\.com|w3\.org|schemas\.microsoft\.com|xmlpull\.org|apache\.org|github\.com|googleapis\.com|gstatic\.com|google\.com|firebaseio\.com|crashlytics\.com|appsflyer\.com|facebook\.com|fbcdn\.net|doubleclick\.net|googlesyndication\.com|unity3d\.com|unity\.com)(\/|:|$)/i;

  function u16le(b, o) {
    return b[o] | (b[o + 1] << 8);
  }

  function encodeUtf16Le(str) {
    const out = new Uint8Array(str.length * 2);
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      out[i * 2] = code & 0xff;
      out[i * 2 + 1] = (code >>> 8) & 0xff;
    }
    return out;
  }

  function normalizeBaseUrl(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    return s.replace(/\/+$/, '');
  }

  function rewriteEndpoint(origUrl, newBase) {
    const m = origUrl.match(/^(https?:\/\/[^/?#]+)([\s\S]*)$/i);
    if (!m) return newBase;
    const suffix = m[2] || '';
    return newBase + suffix;
  }

  /* Quét toàn bộ chuỗi URL custom trong 1 slice Mach-O */
  function collectSliceUrls(sl) {
    const items = [];

    for (const sec of sl.sections) {
      if (sec.name === '__cstring' || sec.name === '__const') {
        if (!sec.size || sec.size > 32 * 1048576) continue;
        const startOff = sl.va2off(sec.addr);
        if (startOff < 0 || startOff + sec.size > sl.b.length) continue;

        const buf = sl.b.subarray(startOff, startOff + sec.size);
        let s = 0;
        for (let i = 0; i <= buf.length; i++) {
          if (i < buf.length && buf[i] !== 0) continue;
          const byteLen = i - s;
          if (byteLen >= 11 && byteLen <= 240) {
            const text = TD_UTF8.decode(buf.subarray(s, i)).trim();
            if (URL_RE.test(text) && !SYSTEM_HOST_RE.test(text)) {
              items.push({
                url: text,
                off: startOff + s,
                va: sec.addr + s,
                maxLen: byteLen,
                encoding: 'utf8',
                secName: sec.name
              });
            }
          }
          s = i + 1;
        }
      } else if (sec.name === '__ustring') {
        if (!sec.size || sec.size > 16 * 1048576) continue;
        const startOff = sl.va2off(sec.addr);
        if (startOff < 0 || startOff + sec.size > sl.b.length) continue;

        const buf = sl.b.subarray(startOff, startOff + sec.size);
        let s = 0;
        for (let i = 0; i + 1 < buf.length; i += 2) {
          if (u16le(buf, i) !== 0) continue;
          const byteLen = i - s;
          if (byteLen >= 22 && byteLen <= 480) {
            const text = TD_UTF16.decode(buf.subarray(s, i)).trim();
            if (URL_RE.test(text) && !SYSTEM_HOST_RE.test(text)) {
              items.push({
                url: text,
                off: startOff + s,
                va: sec.addr + s,
                maxLen: byteLen,
                encoding: 'utf16le',
                secName: sec.name
              });
            }
          }
          s = i + 2;
        }
      }
    }

    return items;
  }

  function scanUrls(bytes) {
    if (!global.ZP || typeof global.ZP.loadSlices !== 'function') {
      throw new Error('Cần nạp zcore.js trước url_patcher.js');
    }
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const slices = global.ZP.loadSlices(b);
    const all = [];
    for (const sl of slices) {
      if (sl.hasCryptInfo && sl.cryptid !== 0) continue;
      all.push.apply(all, collectSliceUrls(sl));
    }
    return all;
  }

  function planBinary(bytes, opts) {
    opts = opts || {};
    const discovered = scanUrls(bytes);
    const newBase = normalizeBaseUrl(opts.targetUrl);
    const patches = [];
    const skipped = [];

    if (!newBase) return { urls: discovered, patches: patches, skipped: skipped };

    for (const it of discovered) {
      let candidate = rewriteEndpoint(it.url, newBase);
      let encoded = it.encoding === 'utf16le' ? encodeUtf16Le(candidate) : TE_UTF8.encode(candidate);

      // Nếu giữ nguyên path làm chuỗi dài hơn ô gốc -> thử ghi đè bằng base URL thuần
      if (encoded.length > it.maxLen) {
        candidate = newBase;
        encoded = it.encoding === 'utf16le' ? encodeUtf16Le(candidate) : TE_UTF8.encode(candidate);
      }

      if (encoded.length > it.maxLen) {
        skipped.push({ url: it.url, reason: 'URL mới dài hơn ô gốc (' + encoded.length + '/' + it.maxLen + ' byte)' });
        continue;
      }

      if (candidate === it.url) continue;

      const want = new Uint8Array(it.maxLen);
      want.set(encoded, 0);

      patches.push({
        off: it.off,
        va: it.va,
        len: it.maxLen,
        want: want,
        layer: 'url',
        cat: 'license',
        name: it.url + ' -> ' + candidate,
        why: 'thay endpoint server (' + it.secName + ', ' + encoded.length + '/' + it.maxLen + 'B)'
      });
    }

    return { urls: discovered, patches: patches, skipped: skipped };
  }

  const API = {
    scanUrls: scanUrls,
    planBinary: planBinary,
    normalizeBaseUrl: normalizeBaseUrl
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.URL_PATCHER = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
