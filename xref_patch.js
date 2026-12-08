/* ==========================================================================
 * iOSPatch — ARM64 String Xref, Epilogue Fallback & Integrity Checksum Patcher
 * ========================================================================== */
(function (global) {
  'use strict';

  const TD_UTF8 = new TextDecoder('utf-8', { fatal: false });
  const TD_UTF16 = new TextDecoder('utf-16le', { fatal: false });

  const NOP = 0xD503201F;
  const MOV_W0_0 = 0x52800000;
  const MOV_X0_0 = 0xD2800000;
  const MOV_W0_1 = 0x52800020;

  const ERR_STR_RE = /(invalid\s*(license|serial|activation)?\s*key|wrong\s*key|key\s*(is\s*)?(invalid|expired|incorrect|not\s*found|banned|blocked|used|mismatch)|license\s*(is\s*)?(invalid|expired|not\s*found|revoked)|activation\s*failed|unregistered\s*device|udid\s*(not\s*registered|mismatch|invalid)|hwid\s*mismatch|device\s*limit|please\s*enter\s*(a\s*)?(valid\s*)?key|sai\s*key|key\s*(kh[oô]ng\s*h[oợ]p\s*l[eệ]|h[eế]t\s*h[aạ]n|b[iị]\s*kh[oó]a|sai|ch[uư]a\s*k[ií]ch\s*ho[aạ]t)|nh[aậ]p\s*key)/i;
  const NOISE_STR_RE = /(nslocalized|cfnetwork|nsurl|http\/1\.|sec-websocket|firebase|crashlytics|appsflyer|facebook|google|apple\.com|openssl|boringssl|sqlite|json\s*parse)/i;

  function w32(b, o, v) {
    b[o] = v & 255;
    b[o + 1] = (v >>> 8) & 255;
    b[o + 2] = (v >>> 16) & 255;
    b[o + 3] = (v >>> 24) & 255;
  }

  function u32le(b, o) {
    return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  }

  function u64le(b, o) {
    return u32le(b, o) + u32le(b, o + 4) * 4294967296;
  }

  function u16le(b, o) {
    return b[o] | (b[o + 1] << 8);
  }

  function signExtend(val, bits) {
    const shift = 32 - bits;
    return (val << shift) >> shift;
  }

  function maskPtr(sl, raw) {
    if (!raw) return 0;
    const masks = [0xFFFFFFFFF, 0x7FFFFFFFFFFF, 0xFFFFFFFFFFFF, 0xFFFFFFFFFFFFFF];
    for (let i = 0; i < masks.length; i++) {
      const c = raw & masks[i];
      if (c && sl.va2off(c) >= 0) return c;
    }
    return 0;
  }

  function buildCustomRegex(raw) {
    const str = String(raw || '').trim();
    if (!str) return ERR_STR_RE;
    const parts = str
      .split(/[,|\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2)
      .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!parts.length) return ERR_STR_RE;
    return new RegExp('(?:' + ERR_STR_RE.source + ')|(?:' + parts.join('|') + ')', 'i');
  }

  function collectErrorTargets(sl, customRegex) {
    const re = customRegex || ERR_STR_RE;
    const strByVa = new Map();
    const targetMap = new Map();

    for (const sec of sl.sections) {
      if (sec.name === '__cstring' || sec.name === '__const') {
        if (!sec.size || sec.size > 32 * 1048576) continue;
        const startOff = sl.va2off(sec.addr);
        if (startOff < 0 || startOff + sec.size > sl.b.length) continue;

        const buf = sl.b.subarray(startOff, startOff + sec.size);
        let s = 0;
        for (let i = 0; i <= buf.length; i++) {
          if (i < buf.length && buf[i] !== 0) continue;
          const len = i - s;
          if (len >= 5 && len <= 220) {
            let printable = true;
            for (let k = s; k < i; k++) {
              const ch = buf[k];
              if (ch < 0x20 && ch !== 0x0a && ch !== 0x0d && ch !== 0x09) {
                printable = false;
                break;
              }
            }
            if (printable) {
              const text = TD_UTF8.decode(buf.subarray(s, i)).trim();
              if (text.length >= 5 && !NOISE_STR_RE.test(text) && re.test(text)) {
                const va = sec.addr + s;
                strByVa.set(va, text);
                targetMap.set(va, { text: text, via: 'cstring' });
              }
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
          const code = u16le(buf, i);
          if (code !== 0) continue;
          const byteLen = i - s;
          if (byteLen >= 10 && byteLen <= 440) {
            const text = TD_UTF16.decode(buf.subarray(s, i)).trim();
            if (text.length >= 5 && !NOISE_STR_RE.test(text) && re.test(text)) {
              const va = sec.addr + s;
              strByVa.set(va, text);
              targetMap.set(va, { text: text, via: 'ustring' });
            }
          }
          s = i + 2;
        }
      }
    }

    if (!strByVa.size) return targetMap;

    const cfSec = sl.section('__cfstring');
    if (cfSec && cfSec.size >= 32) {
      const cfOff = sl.va2off(cfSec.addr);
      if (cfOff >= 0 && cfOff + cfSec.size <= sl.b.length) {
        const count = Math.floor(cfSec.size / 32);
        for (let i = 0; i < count; i++) {
          const entryOff = cfOff + i * 32;
          const rawPtr = u64le(sl.b, entryOff + 16);
          const cstrVa = maskPtr(sl, rawPtr);
          if (cstrVa && strByVa.has(cstrVa)) {
            const cfVa = cfSec.addr + i * 32;
            targetMap.set(cfVa, { text: strByVa.get(cstrVa), via: 'cfstring' });
          }
        }
      }
    }

    return targetMap;
  }

  function isFunctionBoundary(insn) {
    if (insn === 0xD65F03C0 || insn === 0xD65F0FFF) return true;
    if (insn === 0xD503237F || insn === 0xD503233F) return true;
    if ((insn & 0xFFC07FFF) === 0xA9807BFD) return true;
    if ((insn & 0xFF8003FF) === 0xD10003FF) return true;
    return false;
  }

  function decodeCondBranch(insn, pc) {
    if ((insn & 0x7E000000) === 0x34000000) {
      const isCbnz = ((insn >>> 24) & 1) === 1;
      const rt = insn & 0x1F;
      const sf = (insn >>> 31) & 1;
      const imm19 = signExtend((insn >>> 5) & 0x7FFFF, 19);
      const reg = (sf ? 'x' : 'w') + rt;
      return {
        target: pc + imm19 * 4,
        flipped: (insn ^ 0x01000000) >>> 0,
        flipName: (isCbnz ? 'CBZ ' : 'CBNZ ') + reg,
        origName: (isCbnz ? 'CBNZ ' : 'CBZ ') + reg
      };
    }

    if ((insn & 0xFF000010) === 0x54000000) {
      const cond = insn & 0xF;
      if ((cond & 0xE) === 0xE) return null;
      const COND_NAMES = ['EQ', 'NE', 'CS', 'CC', 'MI', 'PL', 'VS', 'VC', 'HI', 'LS', 'GE', 'LT', 'GT', 'LE'];
      const imm19 = signExtend((insn >>> 5) & 0x7FFFF, 19);
      return {
        target: pc + imm19 * 4,
        flipped: (insn ^ 0x1) >>> 0,
        flipName: 'B.' + COND_NAMES[cond ^ 1],
        origName: 'B.' + COND_NAMES[cond]
      };
    }

    if ((insn & 0x7E000000) === 0x36000000) {
      const isTbnz = ((insn >>> 24) & 1) === 1;
      const rt = insn & 0x1F;
      const bit = (((insn >>> 31) & 1) << 5) | ((insn >>> 19) & 0x1F);
      const imm14 = signExtend((insn >>> 5) & 0x3FFF, 14);
      return {
        target: pc + imm14 * 4,
        flipped: (insn ^ 0x01000000) >>> 0,
        flipName: (isTbnz ? 'TBZ' : 'TBNZ') + ' x' + rt + ', #' + bit,
        origName: (isTbnz ? 'TBNZ' : 'TBZ') + ' x' + rt + ', #' + bit
      };
    }

    return null;
  }

  function scanXrefPatches(sl, opts) {
    opts = opts || {};
    const maxPatches = opts.maxXref || 28;
    const lookbackInsns = opts.lookback || 16;
    const rx = opts.customRegex || buildCustomRegex(opts.customXref);
    const targetMap = collectErrorTargets(sl, rx);
    const results = [];
    if (!targetMap.size) return results;

    const patchedOffs = new Set();

    for (const sec of sl.sections) {
      if (sec.name !== '__text') continue;
      const textOff = sl.va2off(sec.addr);
      if (textOff < 0 || textOff + sec.size > sl.b.length) continue;

      const insnCount = Math.floor(sec.size / 4);
      for (let i = 0; i < insnCount; i++) {
        if (results.length >= maxPatches) return results;

        const insn = u32le(sl.b, textOff + i * 4);
        if ((insn & 0x9F000000) !== 0x90000000) continue;

        const adrpRd = insn & 0x1F;
        if (adrpRd === 31) continue;

        const immlo = (insn >>> 29) & 0x3;
        const immhi = (insn >>> 5) & 0x7FFFF;
        const imm21 = signExtend((immhi << 2) | immlo, 21);
        const adrpVa = sec.addr + i * 4;
        const pageVa = Math.floor(adrpVa / 4096) * 4096 + imm21 * 4096;

        let matchedHit = null;
        for (let k = 1; k <= 4 && i + k < insnCount; k++) {
          const nextInsn = u32le(sl.b, textOff + (i + k) * 4);

          if ((nextInsn & 0xFF800000) === 0x91000000) {
            const rn = (nextInsn >>> 5) & 0x1F;
            const rd = nextInsn & 0x1F;
            if (rn === adrpRd) {
              const sh = (nextInsn >>> 22) & 1;
              const imm12 = (nextInsn >>> 10) & 0xFFF;
              const va = pageVa + (sh ? (imm12 << 12) : imm12);
              if (targetMap.has(va)) {
                matchedHit = targetMap.get(va);
                break;
              }
            }
            if (rd === adrpRd) break;
          }

          if ((nextInsn & 0xFFC00000) === 0xF9400000) {
            const rn = (nextInsn >>> 5) & 0x1F;
            const rt = nextInsn & 0x1F;
            if (rn === adrpRd) {
              const imm12 = (nextInsn >>> 10) & 0xFFF;
              const va = pageVa + imm12 * 8;
              if (targetMap.has(va)) {
                matchedHit = targetMap.get(va);
                break;
              }
            }
            if (rt === adrpRd) break;
          }
        }

        if (!matchedHit) continue;

        let patchedBranch = false;
        for (let back = 1; back <= lookbackInsns && i - back >= 0; back++) {
          const brIdx = i - back;
          const brVa = sec.addr + brIdx * 4;
          const brOff = textOff + brIdx * 4;
          const brInsn = u32le(sl.b, brOff);

          if (isFunctionBoundary(brInsn)) break;

          const br = decodeCondBranch(brInsn, brVa);
          if (!br || br.target <= brVa) continue;
          if (patchedOffs.has(brOff)) {
            patchedBranch = true;
            break;
          }

          let newWord = 0;
          let actionDesc = '';

          if (br.target > adrpVa) {
            newWord = br.flipped;
            actionDesc = br.origName + ' -> ' + br.flipName + ' (nhảy qua lỗi)';
          } else if (br.target <= adrpVa && br.target >= adrpVa - 32) {
            newWord = NOP;
            actionDesc = br.origName + ' -> NOP (chặn nhảy vào lỗi)';
          } else {
            continue;
          }

          const want = new Uint8Array(4);
          w32(want, 0, newWord);
          patchedOffs.add(brOff);
          patchedBranch = true;

          results.push({
            off: brOff,
            va: brVa,
            len: 4,
            want: want,
            layer: 'xref',
            cat: 'license',
            name: 'Xref "' + matchedHit.text.slice(0, 36) + '"',
            why: actionDesc + ' [' + matchedHit.via + ']'
          });
          break;
        }

        if (!patchedBranch) {
          for (let fwd = 2; fwd <= 24 && i + fwd < insnCount; fwd++) {
            const fIdx = i + fwd;
            const fOff = textOff + fIdx * 4;
            const fInsn = u32le(sl.b, fOff);
            if (isFunctionBoundary(fInsn)) break;
            if ((fInsn === MOV_W0_0 || fInsn === MOV_X0_0) && !patchedOffs.has(fOff)) {
              const want = new Uint8Array(4);
              w32(want, 0, MOV_W0_1);
              patchedOffs.add(fOff);
              results.push({
                off: fOff,
                va: sec.addr + fIdx * 4,
                len: 4,
                want: want,
                layer: 'xref',
                cat: 'license',
                name: 'Xref-Ret "' + matchedHit.text.slice(0, 32) + '"',
                why: 'mov w0,#0 -> mov w0,#1 ở cuối block lỗi [' + matchedHit.via + ']'
              });
              break;
            }
          }
        }
      }
    }

    return results;
  }

  function scanIntegrityBypass(sl) {
    const out = [];
    const b = sl.b;
    if (u32le(b, sl.off) !== 0xFEEDFACF) return out;
    const ncmds = u32le(b, sl.off + 16);
    let p = sl.off + 32;
    let symtab = null, dysym = null;
    const secMeta = [];

    for (let i = 0; i < ncmds; i++) {
      if (p + 8 > b.length) break;
      const cmd = u32le(b, p), sz = u32le(b, p + 4);
      if (sz < 8 || p + sz > b.length) break;
      if (cmd === 0x2) {
        symtab = { symoff: u32le(b, p + 8), nsyms: u32le(b, p + 12), stroff: u32le(b, p + 16), strsize: u32le(b, p + 20) };
      } else if (cmd === 0xB) {
        dysym = { indirectsymoff: u32le(b, p + 56), nindirectsyms: u32le(b, p + 60) };
      } else if (cmd === 0x19) {
        const nsects = u32le(b, p + 64);
        let q = p + 72;
        for (let s = 0; s < nsects && q + 80 <= p + sz; s++, q += 80) {
          let sname = '';
          for (let k = 0; k < 16 && b[q + k] !== 0; k++) sname += String.fromCharCode(b[q + k]);
          secMeta.push({
            name: sname,
            addr: u64le(b, q + 32),
            size: u64le(b, q + 40),
            r1: u32le(b, q + 68),
            r2: u32le(b, q + 72)
          });
        }
      }
      p += sz;
    }
    if (!symtab || !dysym || !dysym.nindirectsyms) return out;

    const HASH_SYMS = new Set(['_CC_MD5', '_CC_SHA1', '_CC_SHA256', '_crc32']);
    const stubVas = new Map();
    const indBase = sl.off + dysym.indirectsymoff;
    const strBase = sl.off + symtab.stroff;
    const strEnd = Math.min(strBase + symtab.strsize, b.length);

    for (const sm of secMeta) {
      if (sm.name !== '__stubs' && sm.name !== '__auth_stubs') continue;
      const stride = sm.r2 || (sm.name === '__auth_stubs' ? 16 : 12);
      if (stride < 4) continue;
      const cnt = Math.min(Math.floor(sm.size / stride), 6000);
      for (let i = 0; i < cnt; i++) {
        const idxPos = indBase + (sm.r1 + i) * 4;
        if (idxPos + 4 > b.length) break;
        const sidx = u32le(b, idxPos);
        if ((sidx & 0x80000000) || sidx >= symtab.nsyms) continue;
        const np = sl.off + symtab.symoff + sidx * 16;
        if (np + 16 > b.length) continue;
        const so = strBase + u32le(b, np);
        if (so < strBase || so >= strEnd) continue;
        let nm = '';
        for (let e = so; e < strEnd && e < so + 80 && b[e] !== 0; e++) nm += String.fromCharCode(b[e]);
        if (HASH_SYMS.has(nm)) stubVas.set(sm.addr + i * stride, nm);
      }
    }

    if (!stubVas.size) return out;

    const patched = new Set();
    for (const sec of sl.sections) {
      if (sec.name !== '__text') continue;
      const textOff = sl.va2off(sec.addr);
      if (textOff < 0 || textOff + sec.size > b.length) continue;
      const insnCount = Math.floor(sec.size / 4);

      for (let i = 0; i < insnCount; i++) {
        const insn = u32le(b, textOff + i * 4);
        if ((insn >>> 26) !== 0x25) continue;
        const imm26 = signExtend(insn & 0x3FFFFFF, 26);
        const targetVa = (sec.addr + i * 4) + imm26 * 4;
        const symName = stubVas.get(targetVa);
        if (!symName) continue;

        for (let fwd = 1; fwd <= 8 && i + fwd < insnCount; fwd++) {
          const fIdx = i + fwd;
          const fOff = textOff + fIdx * 4;
          if (patched.has(fOff)) break;
          const fInsn = u32le(b, fOff);
          if (isFunctionBoundary(fInsn)) break;
          const br = decodeCondBranch(fInsn, sec.addr + fIdx * 4);
          if (br) {
            const want = new Uint8Array(4);
            w32(want, 0, br.flipped);
            patched.add(fOff);
            out.push({
              off: fOff,
              va: sec.addr + fIdx * 4,
              len: 4,
              want: want,
              layer: 'xref',
              cat: 'detect',
              name: symName,
              why: br.origName + ' -> ' + br.flipName + ' (bỏ qua kiểm tra hash)'
            });
            break;
          }
        }
      }
    }

    return out;
  }

  const API = {
    scanXrefPatches: scanXrefPatches,
    scanIntegrityBypass: scanIntegrityBypass,
    collectErrorTargets: collectErrorTargets,
    buildCustomRegex: buildCustomRegex
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.XREF_PATCH = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
