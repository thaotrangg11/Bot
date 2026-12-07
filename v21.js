/* ==========================================================================
 * iOSPatch v21 — DEEP LAYERS  (chạy 100% trong trình duyệt)
 *
 * v20 chỉ biết một lớp: bảng hàm ObjC. Gặp game Unity, app Swift, app C++,
 * app Flutter là hết đường → in ra "không có license để bẻ".
 *
 * v21 thêm 3 lớp nữa, vá được cả binary KHÔNG có ObjC:
 *   L2 SYMBOLS  — bảng ký hiệu (LC_SYMTAB): hàm C, C++ (mangled), Swift (mangled)
 *                 tên kiểu isPremium / hasPurchased / isJailbroken / checkSign…
 *   L3 STRINGS  — đổi tại chỗ (cùng độ dài) các chuỗi dùng để phát hiện máy
 *                 jailbreak / frida / substrate / DYLD_INSERT_LIBRARIES…
 *   L4 STUBS    — vá stub của ptrace() → chặn PT_DENY_ATTACH (anti-debug).
 *
 * Nguyên tắc: chỉ ghi byte vào __TEXT (mã) hoặc section chuỗi, KHÔNG đổi độ dài
 * file, không thêm byte ⇒ mọi thứ còn lại giữ nguyên, ký lại vẫn chạy.
 * ========================================================================== */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------ bytes */
  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
  function u64(b, o) { return u32(b, o) + u32(b, o + 4) * 4294967296; }
  function rd32be(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function cstr(b, o, n) {
    let e = o; const end = Math.min(o + n, b.length);
    while (e < end && b[e] !== 0) e++;
    let s = '';
    for (let i = o; i < end && i < e; i++) s += String.fromCharCode(b[i]);
    return s;
  }

  /* lệnh ARM64 dùng để ép giá trị trả về */
  const RET = 0xD65F03C0, NOP = 0xD503201F;
  const MOV_W0_1 = 0x52800020, MOV_W0_0 = 0x52800000;
  const MOV_X0_0 = 0xD2800000;

  function w32(b, o, v) { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; b[o + 2] = (v >>> 16) & 255; b[o + 3] = (v >>> 24) & 255; }
  function retTrue() { const a = new Uint8Array(8); w32(a, 0, MOV_W0_1); w32(a, 4, RET); return a; }
  function retFalse() { const a = new Uint8Array(8); w32(a, 0, MOV_W0_0); w32(a, 4, RET); return a; }

  /* ------------------------------------------------------- Mach-O parse */
  const LC_SEGMENT_64 = 0x19, LC_SYMTAB = 0x2, LC_DYSYMTAB = 0xB, LC_SEGMENT = 0x1;

  function parseThin(b, off, size) {
    if (u32(b, off) !== 0xFEEDFACF) return null;          /* chỉ arm64 / x86_64 64-bit */
    const ncmds = u32(b, off + 16);
    let p = off + 32;
    const sl = { off: off, size: size, segs: [], secs: [], syms: null, dysym: null };
    for (let i = 0; i < ncmds; i++) {
      if (p + 8 > b.length) break;
      const cmd = u32(b, p), cmdsize = u32(b, p + 4);
      if (cmdsize < 8 || p + cmdsize > b.length) break;
      if (cmd === LC_SEGMENT_64) {
        const seg = {
          name: cstr(b, p + 8, 16), vmaddr: u64(b, p + 24), vmsize: u64(b, p + 32),
          fileoff: u64(b, p + 40), filesize: u64(b, p + 48)
        };
        sl.segs.push(seg);
        const nsects = u32(b, p + 64);
        let q = p + 72;
        for (let s = 0; s < nsects; s++, q += 80) {
          if (q + 80 > b.length) break;
          sl.secs.push({
            name: cstr(b, q, 16), segname: cstr(b, q + 16, 16),
            addr: u64(b, q + 32), size: u64(b, q + 40), offset: u32(b, q + 48),
            flags: u32(b, q + 64), r1: u32(b, q + 68), r2: u32(b, q + 72)
          });
        }
      } else if (cmd === LC_SYMTAB) {
        sl.syms = { symoff: u32(b, p + 8), nsyms: u32(b, p + 12), stroff: u32(b, p + 16), strsize: u32(b, p + 20) };
      } else if (cmd === LC_DYSYMTAB) {
        sl.dysym = { indirectsymoff: u32(b, p + 56), nindirectsyms: u32(b, p + 60) };
      }
      p += cmdsize;
    }
    return sl;
  }

  function slices(b) {
    const out = [];
    const be = rd32be(b, 0);
    if (be === 0xCAFEBABE || be === 0xCAFEBABF) {
      const n = rd32be(b, 4), is64 = be === 0xCAFEBABF;
      for (let i = 0; i < n; i++) {
        const base = 8 + i * (is64 ? 32 : 20);
        if (base + 20 > b.length) break;
        const off = is64 ? u64(b, base + 8) : rd32be(b, base + 8);
        const size = is64 ? u64(b, base + 12) : rd32be(b, base + 12);
        if (off + size > b.length) continue;
        const t = parseThin(b, off, size);
        if (t) out.push(t);
      }
      return out;
    }
    const t = parseThin(b, 0, b.length);
    return t ? [t] : [];
  }

  function va2off(sl, va) {
    for (const s of sl.segs) {
      if (va >= s.vmaddr && va < s.vmaddr + s.vmsize) {
        const d = va - s.vmaddr;
        if (d < s.filesize) return sl.off + s.fileoff + d;
      }
    }
    return -1;
  }

  /* --------------------------------------------------------- phân loại tên
     Tách tên thành TOKEN (camelCase / snake / mangled) rồi mới xét.
     Regex thô trên cả chuỗi từng khớp sai kiểu "QueueIsFull", "tfunlock".
     Trả về: +1 = ép trả TRUE, -1 = ép trả FALSE, 0 = không đụng. */
  function tokensOf(name) {
    let s = String(name || '');
    if (/^-\[/.test(s)) s = s.replace(/^\[|\[|\]|-/g, ' ');          /* -[Cls sel] */
    s = s.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
         .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
         .replace(/[^A-Za-z0-9]+/g, ' ')
         .trim();
    return s ? s.split(/\s+/).map((x) => x.toLowerCase()) : [];
  }

  /* token = hành động / khởi tạo / UI → không bao giờ vá */
  const T_SKIP = new Set(['init', 'initialize', 'initialized', 'initializing', 'deinit', 'dealloc',
    'alloc', 'new', 'copy', 'mutablecopy', 'free', 'destroy', 'release', 'retain', 'set', 'setter',
    'get', 'log', 'print', 'nslog', 'assert', 'encode', 'decode', 'serialize', 'deserialize', 'parse',
    'parser', 'handler', 'callback', 'observer', 'notification', 'notify', 'layout', 'draw', 'render',
    'animate', 'animation', 'present', 'dismiss', 'error', 'err', 'fail', 'failed', 'throw', 'hash',
    'md5', 'sha', 'sha256', 'encrypt', 'decrypt', 'compress', 'decompress', 'upload', 'download',
    'request', 'response', 'cache', 'queue', 'timer', 'thread', 'lock', 'unlock', 'mutex', 'signal',
    'wait', 'sleep', 'resume', 'suspend', 'schedule', 'enable', 'disable', 'start', 'stop', 'open',
    'close', 'read', 'write', 'load', 'save', 'reset', 'subscribe', 'unsubscribe', 'register',
    'unregister', 'add', 'remove', 'insert', 'delete', 'update',
    /* UI / engine: "IsItemActivated" của ImGui từng bị vá nhầm */
    'item', 'items', 'imgui', 'editor', 'tab', 'cell', 'node', 'scene', 'window', 'button',
    'panel', 'view', 'label', 'text', 'field', 'block', 'invoke', 'event', 'util', 'queue']);

  /* dấu hiệu phát hiện môi trường — mạnh: một mình là đủ */
  const T_DETECT = new Set(['jailbreak', 'jailbroken', 'cydia', 'sileo', 'zebra', 'libhooker',
    'frida', 'cycript', 'cynject', 'tamper', 'tampered', 'cracked', 'pirated', 'piracy',
    'gameguardian', 'speedhack', 'timecheat', 'debugger', 'debugging', 'debugattached',
    'ptraced', 'injected', 'injection']);
  /* yếu: phải đi kèm hook/dylib/loader/detect (protobuf cũng có hàm "Substitute"!) */
  const T_DETECT_WEAK = new Set(['substrate', 'substitute', 'hook', 'hooks', 'hooked']);
  const T_DETECT_HINT = new Set(['detect', 'detection', 'check', 'checked', 'find', 'found',
    'loader', 'dylib', 'inject', 'injected', 'tweak', 'jail', 'jailbreak']);

  /* dấu hiệu bản quyền — mạnh/yếu */
  const T_LIC = new Set(['premium', 'vip', 'licensed', 'licenced', 'license', 'licence',
    'subscribed', 'subscription', 'entitlement', 'entitled', 'paywall', 'receipt', 'unlocked',
    'fullversion', 'nonconsumable', 'purchased']);
  const T_LIC_WEAK = new Set(['activated', 'activation', 'pro', 'paid', 'purchase']);
  const T_GET = new Set(['is', 'has', 'did', 'was', 'can', 'should', 'will', 'check', 'checked',
    'verify', 'verified', 'validate', 'validated', 'state', 'status', 'flag']);

  function classify(name) {
    const raw = String(name || '').replace(/^_+/, '');
    if (!raw || raw.length < 5 || raw.length > 260) return 0;
    const t = tokensOf(raw);
    if (!t.length) return 0;
    const has = (set) => t.some((x) => set.has(x));
    const getter = has(T_GET);

    /* 1) hành động / UI / engine → bỏ */
    if (t.some((x) => T_SKIP.has(x))) return 0;

    /* 2) phát hiện môi trường → FALSE */
    if (has(T_DETECT)) return -1;
    if (has(T_DETECT_WEAK) && has(T_DETECT_HINT)) return -1;
    if (t.some((x) => /^(patched|modified|replaced|tampered|integrity)$/.test(x)) && getter) return -1;
    if ((t.includes('expired') || t.includes('revoked')) &&
        t.some((x) => /^(license|licence|trial|receipt|subscription|premium)$/.test(x))) return -1;

    /* 3) bản quyền → TRUE (chỉ hàm dạng getter / kiểm tra) */
    if (getter && has(T_LIC)) return 1;
    if (getter && has(T_LIC_WEAK) && t.some((x) => /^(store|app|account|product|user|license|licence|iap|inapp)$/.test(x))) return 1;
    return 0;
  }

  /* ---------------------------------------------------- L2: SYMBOL LAYER */
  function symbolCandidates(sl, b) {
    const st = sl.syms;
    if (!st || !st.nsyms || !st.stroff) return [];
    const base = sl.off;
    const symOff = base + st.symoff, strOff = base + st.stroff;
    const strEnd = Math.min(strOff + st.strsize, b.length);
    if (symOff + st.nsyms * 16 > b.length) return [];
    const out = [];
    for (let i = 0; i < st.nsyms; i++) {
      const p = symOff + i * 16;
      const n_strx = u32(b, p), n_type = b[p + 4], n_sect = b[p + 5];
      if ((n_type & 0xe0) !== 0) continue;             /* N_STAB: debug */
      if ((n_type & 0x0e) !== 0x0e) continue;          /* chỉ lấy N_SECT */
      if (!n_sect) continue;
      const value = u64(b, p + 8);
      if (!value) continue;
      const so = strOff + n_strx;
      if (so <= 0 || so >= strEnd) continue;
      const nm = cstr(b, so, Math.min(240, strEnd - so));
      if (!nm) continue;
      const sec = sl.secs[n_sect - 1];
      if (!sec || !/^(__text|__TEXT)$/.test(sec.name) && sec.name !== '__text') continue;
      out.push({ name: nm, addr: value, sect: sec.name });
    }
    return out;
  }

  /* ---------------------------------------------------- L3: STRING LAYER
     Mỗi cặp PHẢI cùng độ dài byte — không đổi kích thước file. */
  const STR_KILL = [
    ['/Applications/Cydia.app', '/Applications/Cyd1a.app'],
    ['/Library/MobileSubstrate/MobileSubstrate.dylib', '/Library/MobileSubstrate/MobileSubstrat3.dylib'],
    ['/Library/MobileSubstrate/DynamicLibraries', '/Library/MobileSubstrate/DynamicLibrariez'],
    ['/var/containers/Bundle/tweaksupport', '/var/containers/Bundle/tweakzupport'],
    ['/var/lib/cydia', '/var/lib/cyd1a'],
    ['/var/cache/apt', '/var/cache/ap7'],
    ['/private/var/lib/apt', '/private/var/lib/ap7'],
    ['/private/jailbreak.txt', '/private/jailbreak.tx7'],
    ['/Applications/Sileo.app', '/Applications/Sil3o.app'],
    ['/Applications/Zebra.app', '/Applications/Zebr4.app'],
    ['/Applications/Saily.app', '/Applications/Sail7.app'],
    ['/usr/lib/libsubstrate.dylib', '/usr/lib/libsubstrat3.dylib'],
    ['/usr/lib/libhooker.dylib', '/usr/lib/libhook3r.dylib'],
    ['/usr/sbin/sshd', '/usr/sbin/sshe'],
    ['/usr/bin/ssh', '/usr/bin/ssj'],
    ['/etc/apt', '/etc/ap7'],
    ['/bin/bash', '/bin/basj'],
    ['/bin/sh', '/bin/sj'],
    ['/var/jb', '/var/jc'],
    ['/.bootstrapped', '/.bootstr4pped'],
    ['/private/preboot', '/private/preboo7'],
    ['DYLD_INSERT_LIBRARIES', 'DYLD_INSERT_LIBRARIEZ'],
    ['DYLD_FRAMEWORK_PATH', 'DYLD_FRAMEWORK_PATI'],
    ['FridaGadget', 'Frid4Gadget'],
    ['frida:rpc', 'frid4:rpc'],
    ['frida-server', 'frida-serv3r'],
    ['libhooker', 'libhook3r'],
    ['substitute', 'substitut3'],
    ['Substrate', 'Substrat3'],
    ['TrollStore', 'TrollStor3'],
    ['cycript', 'cy8cript'],
    ['cynject', 'cynjec7'],
    ['unc0ver', 'unc0ve2'],
    ['checkra1n', 'checkra2n'],
    ['palera1n', 'palera2n'],
    ['dopamine', 'dopamin3'],
    ['Cydia', 'Cyd1a'],
    ['Sileo', 'Sil3o']
  ];

  /* Quét cả section dữ liệu (__DATA_DIRTY/__aovdata, __const, __cstring…),
     vì packer hay chép bảng chuỗi sang vùng dữ liệu riêng. Bỏ qua section mã
     (__text) và bảng nhảy (__stubs) để không đụng code.
     Dùng indexOf của TypedArray (native) nên 135MB vẫn nhanh. */
  function strKills(sl, b, cap) {
    const out = [];
    const seen = new Set();
    const fileStart = sl.off;
    const fileEnd = Math.min(sl.off + sl.size, b.length);
    const skipSec = (off) => {
      const s = sl.secs.find((x) => off >= x.offset && off < x.offset + x.size);
      if (!s) return false;
      return /^__text$|^__stub|^__auth_stub/.test(s.name);
    };
    for (const pair of STR_KILL) {
      const from = pair[0], to = pair[1];
      if (from.length !== to.length) continue;
      const fb = new Uint8Array(from.length);
      for (let i = 0; i < from.length; i++) fb[i] = from.charCodeAt(i);
      const tb = new Uint8Array(to.length);
      for (let i = 0; i < to.length; i++) tb[i] = to.charCodeAt(i);
      let pos = fileStart;
      while (pos < fileEnd - fb.length) {
        const i = b.indexOf(fb[0], pos);
        if (i < 0 || i >= fileEnd - fb.length) break;
        pos = i + 1;
        let j = 1;
        while (j < fb.length && b[i + j] === fb[j]) j++;
        if (j !== fb.length) continue;
        /* biên: cho phép đứng sau dấu phân cách đường dẫn (vd "/var/jb/usr/bin/…")
           để đường dẫn lồng bên trong cũng bị đổi, không chỉ chuỗi đứng một mình */
        const prevB = i > fileStart ? b[i - 1] : 0;
        const nextB = b[i + fb.length];
        const prevOk = prevB === 0 || prevB === 0x2f;
        const nextOk = nextB === 0 || nextB === 0x2f || nextB === 0x2e || nextB === 0x5f;
        if (!prevOk || !nextOk) continue;
        if (skipSec(i)) continue;
        if (seen.has(i)) continue;
        if (out.length >= (cap || 600)) return out;
        seen.add(i);
        out.push({ off: i, from: from, to: to, want: tb, len: tb.length });
      }
    }
    return out;
  }

  /* ------------------------------------------------------ L4: STUB LAYER
     ptrace() trên iOS: chỉ anti-debug mới gọi. Vá stub = ptrace luôn trả 0
     (không "thành công" ⇒ PT_DENY_ATTACH bị vô hiệu) mà không đụng hàm khác. */
  function stubPatch(sl, b) {
    const st = sl.syms, dy = sl.dysym;
    if (!st || !dy || !dy.nindirectsyms) return [];
    const sec = sl.secs.find((s) => s.name === '__stubs') || sl.secs.find((s) => s.name === '__auth_stubs');
    if (!sec) return [];
    const stubSize = sec.r2 || (sec.name === '__auth_stubs' ? 16 : 12);
    if (stubSize < 12) return [];
    const cnt = Math.floor(sec.size / stubSize);
    const indBase = sl.off + dy.indirectsymoff;
    if (indBase + dy.nindirectsyms * 4 > b.length) return [];
    const strOff = sl.off + st.stroff;
    const out = [];
    for (let i = 0; i < cnt && i < 6000; i++) {
      const idxPos = indBase + (sec.r1 + i) * 4;
      if (idxPos + 4 > b.length) break;
      const sidx = u32(b, idxPos);
      if (sidx & 0x80000000) continue;
      if (sidx >= st.nsyms) continue;
      const np = sl.off + st.symoff + sidx * 16;
      if (np + 16 > b.length) continue;
      const nm = cstr(b, strOff + u32(b, np), 120);
      if (nm !== '_ptrace') continue;
      const off = sl.off + sec.offset + i * stubSize;
      if (off + 12 > b.length) continue;
      const want = new Uint8Array(12);
      w32(want, 0, MOV_X0_0); w32(want, 4, RET); w32(want, 8, NOP);
      out.push({ off: off, want: want, len: 12, name: 'ptrace', why: 'chặn PT_DENY_ATTACH (anti-debug)' });
    }
    return out;
  }

  /* ==================================================================== */
  /**
   * Lập kế hoạch vá cho MỘT binary (Uint8Array).
   * @returns {{patches:Array, stats:Object}}
   */
  function plan(bytes, opts) {
    opts = opts || {};
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const res = { patches: [], stats: { syms: 0, symTrue: 0, symFalse: 0, strs: 0, stubs: 0, slices: 0, hasSymtab: false } };
    const sls = slices(b);
    res.stats.slices = sls.length;
    const taken = new Set();

    for (const sl of sls) {
      /* ---- L2 symbols ---- */
      let cands = [];
      try { cands = symbolCandidates(sl, b); } catch (e) { cands = []; }
      if (cands.length) res.stats.hasSymtab = true;
      res.stats.syms += cands.length;
      if (cands.length) {
        /* để không ghi đè lên hàm quá ngắn: sắp theo địa chỉ, biết "hàm sau" ở đâu */
        const addrs = cands.map((c) => c.addr).sort((x, y) => x - y);
        const nextOf = (a) => { let lo = 0, hi = addrs.length; while (lo < hi) { const m = (lo + hi) >> 1; if (addrs[m] <= a) lo = m + 1; else hi = m; } return lo < addrs.length ? addrs[lo] : null; };
        let used = 0;
        for (const c of cands) {
          if (used >= (opts.maxSym || 40)) break;
          const v = classify(c.name);
          if (!v) continue;
          const off = va2off(sl, c.addr);
          if (off < 0 || off + 8 > b.length) continue;
          if (taken.has(off)) continue;
          const nxt = nextOf(c.addr);
          if (nxt !== null && c.addr + 8 > nxt) continue;
          const want = v > 0 ? retTrue() : retFalse();
          if (off % 4 !== 0) continue;
          taken.add(off);
          used++;
          if (v > 0) res.stats.symTrue++; else res.stats.symFalse++;
          res.patches.push({
            off: off, want: want, len: 8, layer: 'symbol', cat: v > 0 ? 'license' : 'detect',
            name: c.name.replace(/^_+/, '').slice(0, 90),
            why: v > 0 ? 'ép trả TRUE' : 'ép trả FALSE'
          });
        }
      }

      /* ---- L3 strings ---- */
      for (const k of strKills(sl, b, opts.maxStr || 400)) {
        if (taken.has(k.off)) continue;
        taken.add(k.off);
        res.stats.strs++;
        res.patches.push({ off: k.off, want: k.want, len: k.len, layer: 'string', cat: 'detect', name: k.from + ' → ' + k.to, why: 'chuỗi phát hiện jailbreak/hook' });
      }

      /* ---- L4 stubs ---- */
      for (const s of stubPatch(sl, b)) {
        if (taken.has(s.off)) continue;
        taken.add(s.off);
        res.stats.stubs++;
        res.patches.push({ off: s.off, want: s.want, len: s.len, layer: 'stub', cat: 'detect', name: s.name, why: s.why });
      }
    }
    return res;
  }

  const API = { plan: plan, slices: slices, classify: classify, STR_KILL: STR_KILL };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.V21 = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
