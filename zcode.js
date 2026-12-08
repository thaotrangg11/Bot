/* ==========================================================================
 * iospatch web core v4 — Mach-O license patcher + dylib injector + ZIP engine
 * credit: Tele @miralji
 *
 * Runs 100% in the browser. No file ever leaves the device, no network calls.
 * ========================================================================== */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ bytes */
  const TD = new TextDecoder('utf-8', { fatal: false });
  const TE = new TextEncoder();

  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const i32 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
  const u64 = (b, o) => u32(b, o) + u32(b, o + 4) * 4294967296;
  const rd32be = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  function w32(b, o, v) { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; b[o + 2] = (v >>> 16) & 255; b[o + 3] = (v >>> 24) & 255; }
  function w16(b, o, v) { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; }
  function w32be(b, o, v) { b[o] = (v >>> 24) & 255; b[o + 1] = (v >>> 16) & 255; b[o + 2] = (v >>> 8) & 255; b[o + 3] = v & 255; }
  function w64(b, o, v) {
    const hi = Math.floor(v / 4294967296), lo = v - hi * 4294967296;
    w32(b, o, lo); w32(b, o + 4, hi);
  }
  function align(n, a) { return Math.ceil(n / a) * a; }
  function cstrBuf(b, o, n) {
    let e = o; const end = Math.min(o + n, b.length);
    while (e < end && b[e] !== 0) e++;
    return TD.decode(b.subarray(o, e));
  }
  function hexBytes(b, n) {
    let s = '';
    for (let i = 0; i < n && i < b.length; i++) s += (i ? ' ' : '') + b[i].toString(16).padStart(2, '0');
    return s;
  }

  /* ------------------------------------------------------------------ crc32 */
  const CRCT = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = CRCT[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  /* ================================================================ Mach-O */
  const MH_MAGIC_64 = 0xFEEDFACF;
  const FAT_MAGIC = 0xCAFEBABE;
  const FAT_MAGIC_64 = 0xCAFEBABF;
  const LC_SEGMENT_64 = 0x19;
  const LC_LOAD_DYLIB = 0xc;
  const LC_ENCRYPTION_INFO = 0x21;
  const LC_ENCRYPTION_INFO_64 = 0x2c;
  const LC_CODE_SIGNATURE = 0x1d;
  const LC_ID_DYLIB = 0xd;
  const LC_RPATH = 0x8000001c;
  const LC_BUILD_VERSION = 0x32;
  const LC_VERSION_MIN_IPHONEOS = 0x25;
  const CPU_ARM64 = 0x0100000C;
  const CPU_ARM64_32 = 0x0200000C;
  const CPU_X86_64 = 0x01000007;

  const MOV_W0_1 = 0x52800020;
  const MOV_W0_0 = 0x52800000;
  const RET = 0xD65F03C0;
  const CBZ_X2_20 = 0xB40000A2;
  const CBZ_X1_20 = 0xB40000A1;
  const LDR_X9_X2_16 = 0xF9400849;
  const LDR_X9_X1_16 = 0xF9400829;
  const MOV_X0_X2 = 0xAA0203E0;
  const MOV_X0_X1 = 0xAA0103E0;
  const MOV_W1_1 = 0x52800021;
  const BR_X9 = 0xD61F0120;
  const MOV_W0_5 = 0x528000A0;
  const MOVZ_X0_7FF0 = 0xD28FFE00;
  const FMOV_D0_X0 = 0x9E670000;

  const MNEMONIC = {
    [MOV_W0_1]: 'mov w0, #1', [MOV_W0_0]: 'mov w0, #0', [RET]: 'ret',
    [CBZ_X2_20]: 'cbz x2, +20', [CBZ_X1_20]: 'cbz x1, +20',
    [LDR_X9_X2_16]: 'ldr x9, [x2, #16]', [LDR_X9_X1_16]: 'ldr x9, [x1, #16]',
    [MOV_X0_X2]: 'mov x0, x2', [MOV_X0_X1]: 'mov x0, x1',
    [MOV_W1_1]: 'mov w1, #1', [BR_X9]: 'br x9',
    [MOV_W0_5]: 'mov w0, #5', [MOVZ_X0_7FF0]: 'movz x0, #0x7FF0, lsl #48',
    [FMOV_D0_X0]: 'fmov d0, x0'
  };

  const KIND_LABEL = {
    bool: 'mov w0,#1 ; ret', ret0: 'mov w0,#0 ; ret', gate: 'gọi block với YES',
    void: 'ret (chặn UI nhập key)', ret5: 'mov w0,#5 ; ret (state = đã kích hoạt)',
    dinf: 'trả +inf cho hạn license'
  };

  function gateCode(argIndex) {
    const reg = Math.max(2, Math.min(5, argIndex + 1));
    const cbz = 0xB4000000 | (5 << 5) | reg;
    const ldr = 0xF9400800 | (reg << 5) | 9;
    const mov = 0xAA0003E0 | (reg << 16);
    MNEMONIC[cbz] = 'cbz x' + reg + ', +20';
    MNEMONIC[ldr] = 'ldr x9, [x' + reg + ', #16]';
    MNEMONIC[mov] = 'mov x0, x' + reg;
    return [cbz, ldr, mov, MOV_W1_1, BR_X9, RET];
  }

  function buildPatch(kind, blockArg) {
    let w;
    if (kind === 'bool') w = [MOV_W0_1, RET];
    else if (kind === 'ret0') w = [MOV_W0_0, RET];
    else if (kind === 'void') w = [RET];
    else if (kind === 'gate') w = gateCode(blockArg || 1);
    else if (kind === 'ret5') w = [MOV_W0_5, RET];
    else if (kind === 'dinf') w = [MOVZ_X0_7FF0, FMOV_D0_X0, RET];
    else throw new Error('kind không hợp lệ: ' + kind);
    const out = new Uint8Array(w.length * 4);
    w.forEach((x, i) => w32(out, i * 4, x));
    return out;
  }

  function decodePatch(code) {
    const p = [];
    for (let i = 0; i + 4 <= code.length; i += 4) p.push(MNEMONIC[u32(code, i)] || ('0x' + u32(code, i).toString(16).padStart(8, '0')));
    return p.join(' ; ');
  }

  /* ------------------------------------------------------------------ slice */
  class Slice {
    constructor(buf, offset, label) {
      this.b = buf;
      this.off = offset;
      this.label = label || 'thin';
      this.segments = [];
      this.sections = [];
      this.cputype = 0;
      this.cryptid = 0;
      this.hasCryptInfo = false;
      this.parse();
    }

    parse() {
      const b = this.b, o = this.off;
      if (u32(b, o) !== MH_MAGIC_64) throw new Error('không phải Mach-O 64-bit');
      this.cputype = u32(b, o + 4);
      const ncmds = u32(b, o + 16);
      let p = o + 32;
      for (let i = 0; i < ncmds; i++) {
        const cmd = u32(b, p);
        const cmdsize = u32(b, p + 4);
        if (cmdsize < 8 || p + cmdsize > b.length) break;
        if (cmd === LC_SEGMENT_64) {
          const seg = {
            name: cstrBuf(b, p + 8, 16),
            vmaddr: u64(b, p + 24),
            vmsize: u64(b, p + 32),
            fileoff: u64(b, p + 40),
            filesize: u64(b, p + 48),
            sections: []
          };
          const nsects = u32(b, p + 64);
          let q = p + 72;
          for (let s = 0; s < nsects; s++) {
            const sec = {
              name: cstrBuf(b, q, 16),
              segname: cstrBuf(b, q + 16, 16),
              addr: u64(b, q + 32),
              size: u64(b, q + 40),
              offset: u32(b, q + 48)
            };
            this.sections.push(sec);
            seg.sections.push(sec);
            q += 80;
          }
          this.segments.push(seg);
        } else if (cmd === LC_ENCRYPTION_INFO_64 || cmd === LC_ENCRYPTION_INFO) {
          this.hasCryptInfo = true;
          this.cryptid = u32(b, p + 16);
        }
        p += cmdsize;
      }
      this.headerEnd = p;
    }

    va2off(va) {
      for (const s of this.segments) {
        if (va >= s.vmaddr && va < s.vmaddr + s.vmsize) {
          const d = va - s.vmaddr;
          if (d < s.filesize) return this.off + s.fileoff + d;
        }
      }
      return -1;
    }

    read(va, n) {
      const o = this.va2off(va);
      if (o < 0 || o + n > this.b.length) return null;
      return this.b.subarray(o, o + n);
    }

    u64at(va) { const r = this.read(va, 8); return r ? u64(r, 0) : null; }
    u32at(va) { const r = this.read(va, 4); return r ? u32(r, 0) : null; }
    cstr(va, max) {
      const o = this.va2off(va);
      if (o < 0 || o >= this.b.length) return null;
      return cstrBuf(this.b, o, max || 512);
    }
    section(name, segname) {
      for (const s of this.sections) if (s.name === name && (!segname || s.segname === segname)) return s;
      return null;
    }
  }

  function looksLikeMachO(head) {
    if (!head || head.length < 4) return false;
    const le = u32(head, 0), be = rd32be(head, 0);
    return le === MH_MAGIC_64 || le === 0xFEEDFACE || be === FAT_MAGIC || be === FAT_MAGIC_64;
  }

  function loadSlices(data) {
    const b = data instanceof Uint8Array ? data : new Uint8Array(data);
    const be = rd32be(b, 0);
    if (be === FAT_MAGIC || be === FAT_MAGIC_64) {
      const n = rd32be(b, 4);
      const out = [];
      for (let i = 0; i < n; i++) {
        const base = 8 + i * (be === FAT_MAGIC ? 20 : 32);
        const cputype = rd32be(b, base);
        const off = be === FAT_MAGIC ? rd32be(b, base + 8) : u64(b, base + 8);
        const size = be === FAT_MAGIC ? rd32be(b, base + 12) : u64(b, base + 12);
        if (off + size > b.length) continue;
        out.push(new Slice(b, off, 'fat[' + i + '] 0x' + cputype.toString(16) + ' ' + (size / 1048576).toFixed(1) + 'MB'));
      }
      return out;
    }
    if (u32(b, 0) === MH_MAGIC_64) return [new Slice(b, 0, 'arm64')];
    throw new Error('không phải Mach-O / fat binary');
  }

  /* ------------------------------------------------------------------- ObjC */
  function fixPtr(sl, raw) {
    if (!raw) return null;
    const masks = [0xFFFFFFFFF, 0x7FFFFFFFFFFF, 0xFFFFFFFFFFFF, 0xFFFFFFFFFFFFFF];
    for (const m of masks) {
      const c = raw & m;
      if (c && sl.va2off(c) >= 0) return c;
    }
    return null;
  }

  function parseClasses(sl) {
    const sec = sl.section('__objc_classlist');
    if (!sec) return [];
    const out = [];
    const n = Math.floor(sec.size / 8);
    for (let i = 0; i < n; i++) {
      const clsVa = fixPtr(sl, sl.u64at(sec.addr + i * 8));
      if (!clsVa) continue;
      let roVa = fixPtr(sl, sl.u64at(clsVa + 0x20));
      if (!roVa) continue;
      roVa &= ~7;
      const nameVa = fixPtr(sl, sl.u64at(roVa + 0x18));
      if (!nameVa) continue;
      const cname = sl.cstr(nameVa, 256);
      if (!cname) continue;
      const mlVa = fixPtr(sl, sl.u64at(roVa + 0x20));
      const methods = mlVa ? parseMethodList(sl, mlVa, cname) : [];
      out.push({ name: cname, va: clsVa, methods: methods });
    }
    return out;
  }

  function parseMethodList(sl, mlVa, cname) {
    const methods = [];
    const head = sl.read(mlVa, 8);
    if (!head) return methods;
    const ef = u32(head, 0);
    const count = u32(head, 4);
    const relative = !!(ef & 0x80000000);
    let esz = ef & 0xFFFF;
    if (relative) esz = 12;
    else if (esz === 0) esz = 24;
    if (count > 30000 || esz < 12) return methods;
    const base = mlVa + 8;
    const buf = sl.read(base, esz * count);
    if (!buf) return methods;
    for (let i = 0; i < count; i++) {
      const ea = base + i * esz;
      let selVa, imp;
      if (relative) {
        selVa = fixPtr(sl, ea + i32(buf, i * esz));
        imp = fixPtr(sl, ea + i32(buf, i * esz + 8));
      } else {
        selVa = fixPtr(sl, u64(buf, i * esz));
        imp = fixPtr(sl, u64(buf, i * esz + 16));
      }
      if (!selVa || !imp) continue;
      const sel = sl.cstr(selVa, 512);
      if (!sel) continue;
      methods.push({ cls: cname, sel: sel, imp: imp });
    }
    return methods;
  }

  /* ------------------------------------------------------------------ score */
  const EXACT_BOOL = /^(isunlocked|unlocked|ispremium|ispro|islicensed|licensed|isactivated|activated|authorized|isauthorized|isregistered|registered|ispurchased|purchased|issubscribed|subscribed|ispaid|paid|isvalid|isvalidkey|istrial|hastrial|isvip|vip|canuse|isallowed|allowaccess)$/i;
  const NEG_FLAG = /^(needs|require|requires|keyexpired|isexpired|hasexpired|expired|isblocked|blocked|locked|isfree|iscracked|licensemissing|nosubscription)(?=$|:)/i;
  const GATE = /(gate|withunlocked|requirelicense|checklicense|verifylicense|validatepurchase)/i;

  function tokens(name) {
    return String(name)
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[^A-Za-z0-9]+/g, ' ')
      .trim().toLowerCase().split(' ').filter(Boolean);
  }
  const CLS_WORDS = {
    license: 6, licence: 6, licens: 6, authorization: 5, authoriz: 5, auth: 3,
    activator: 5, activate: 3, entitlement: 4, entitle: 4, paywall: 5,
    purchase: 3, premium: 5, vip: 4, membership: 3, member: 2, subscription: 3,
    unlock: 4, key: 4, serial: 4, crack: 5, trial: 2, menu: 2, modmenu: 6, gate: 3
  };
  const METH_WORDS = {
    unlock: 5, license: 5, licence: 5, key: 5, serial: 4, premium: 4, vip: 4,
    activate: 4, activation: 4, authorized: 4, authorised: 4, isvalid: 3, valid: 2,
    register: 2, registered: 2, purchase: 3, subscribe: 3, subscribed: 3,
    entitlement: 3, trial: 3, expired: 3, paywall: 4, crack: 4, gate: 3, pro: 2
  };

  function licenseScore(classes) {
    let best = 0, bestName = '', total = 0;
    const per = [];
    for (const c of classes) {
      let s = 0;
      const ct = tokens(c.name);
      for (const t of ct) if (CLS_WORDS[t]) s += CLS_WORDS[t];
      let mscore = 0;
      for (const m of c.methods) {
        const mt = tokens(m.sel);
        let w = 0;
        for (const t of mt) if (METH_WORDS[t]) w = Math.max(w, METH_WORDS[t]);
        mscore += w;
      }
      s += Math.min(mscore >> 1, 8);
      per.push({ name: c.name, score: s, methods: c.methods.length });
      total += s;
      if (s > best) { best = s; bestName = c.name; }
    }
    per.sort((a, b) => b.score - a.score);
    return { best: best, bestName: bestName, total: total, per: per.slice(0, 6) };
  }

  const UI_NOISE = /^(button|view|label|cell|image|icon|layer|font|color|colour|frame|width|height|index|count|badge|notification|title|text|field|table|collection|scroll|webview|tap|tapped|drag|gesture|animation|animate|layout|constraint|storyboard|nib|xib)$/;

  function argCount(sel) { return (sel.match(/:/g) || []).length; }
  const PRED_SET = new Set(['is', 'has', 'can', 'should', 'was', 'needs', 'need', 'allows', 'allow', 'does', 'did', 'will', 'supports', 'contains', 'match']);
  const BOOL_YES = /^(authorized|authorised|isunlocked|unlocked|islicensed|licensed|isactivated|activated|isregistered|isvalid|ispaid|ispurchased|haslicense|islifetime|ispermanent|allowaccess)$/i;
  const DENY_YES = /^(keyexpired|isexpired|hasexpired|isblocked|islocked|isrevoked|licensemissing|needskey|needslicense|needsregistration|requireskey|requirelicense|showskeyform|shouldshowkeyform)$/i;
  const GATE_SEL = /(^gate|gatewith|withunlocked|unlockwith|verifywith|authorizewith)/i;
  const UI_KILL = /^(showloginform.*|showexpiredform.*|showkeyform.*|presentactivationui.*|openactivationpage.*|showactivation.*|promptforkey.*|requestkey.*|showlicenseprompt.*)$/i;
  const UI_KILL_CLS = /(status|login|licen|activ|key|unlock|auth)/i;
  const NEVER_TOUCH = /^(has\w*request|is\w*inprogress|isinprogress|isshowing|isloading|isbusy|isenabled|ishidden|isfirstresponder|isselected|ishighlighted|isvisible)$/i;

  function autoPlan(classes, opts) {
    opts = opts || {};
    const strong = !!opts.strong;
    const maxFns = opts.maxFns || 12;
    const scored = [];
    for (const c of classes) {
      let s = 0;
      for (const t of tokens(c.name)) if (CLS_WORDS[t]) s += CLS_WORDS[t];
      let bonus = 0;
      for (const m of c.methods) {
        const sel = m.sel;
        if (EXACT_BOOL.test(sel)) bonus += 2;
        else if (NEG_FLAG.test(sel)) bonus += 1;
        for (const t of tokens(sel)) if (METH_WORDS[t] >= 4) { bonus += 2; break; }
      }
      s += Math.min(bonus, 6);
      if (s >= 4) scored.push({ cls: c, score: s });
    }
    scored.sort((a, b) => b.score - a.score);

    const plan = [];
    const seen = new Set();
    const LICENSE_CLS = /(licen[cs]|activ|authoriz|auth$|unlock|premium|paywall|entitle|keymanager|keyview|keyui)/i;
    const JUNK_CLS = /(^APM|AFSDK|BTPayment|^BT[A-Z]|MPMSP|MPaaS|AWSCore|AWSS3|AWSCognito|FBSDK|Firebase|GADBanner|CrashSight|IJKMedia|Bugly|Weex|RCTBridge|SDWebImage|GoogleToolbox|Protobuf|TTAd|BUAd|GDT|UMeng|Sensors|AppsFlyer|Adjust|Branch|DataDome|PixUI|Centauri|MNA|MSDK|GSDK|INTSDK)/i;
    const STATE_SEL = /^(state|storedstate|licensestate|licensestatus|activationstate|authstate|authstatus|keystate|currentlicensestate)$/i;
    const DEADLINE_SEL_FIX = /^(verifieddeadline|licensedeadline|licencedeadline|expiryinterval|expiresinterval|licensetimeinterval)$/i;

    for (const { cls } of scored) {
      const cands = [];
      const hasFlag = cls.methods.some((m) => BOOL_YES.test(m.sel) || EXACT_BOOL.test(m.sel));
      const licenseCls = LICENSE_CLS.test(cls.name);
      const strongSel = cls.methods.filter((m) => BOOL_YES.test(m.sel) || GATE_SEL.test(m.sel) ||
        STATE_SEL.test(m.sel) || UI_KILL.test(m.sel)).length;
      if (!licenseCls && !strong && strongSel < 2) continue;
      if (JUNK_CLS.test(cls.name) && !licenseCls) continue;
      for (const m of cls.methods) {
        const sel = m.sel;
        const mt = tokens(sel);
        if (mt.some((t) => UI_NOISE.test(t))) continue;
        const n = argCount(sel);
        const isGetter = n === 0;
        const isSetter = n === 1 && /^set[A-Z]/.test(sel);
        const predicate = PRED_SET.has((mt[0] || '').toLowerCase());
        let kind = null, weight = 0, why = '';

        if (isGetter && hasFlag && licenseCls && STATE_SEL.test(sel)) {
          kind = 'ret5'; weight = 99;
          why = 'biến state quyết định hiện form nhập key → ép 5';
        } else if (isGetter && hasFlag && DEADLINE_SEL_FIX.test(sel)) {
          kind = 'dinf'; weight = 97;
          why = 'hạn license → +inf (không bao giờ hết hạn)';
        } else if (UI_KILL.test(sel) && UI_KILL_CLS.test(cls.name)) {
          kind = 'void'; weight = 99;
          why = 'hàm hiện form nhập key → chặn (void)';
        } else if (NEVER_TOUCH.test(sel)) {
          continue;
        } else if (isGetter && DENY_YES.test(sel)) {
          kind = 'ret0'; weight = 94;
          why = 'cờ hết hạn / cần key → trả NO';
        } else if (isGetter && BOOL_YES.test(sel)) {
          kind = 'bool'; weight = 100;
          why = 'cờ cấp phép → trả YES';
        } else if (!isSetter && n >= 1 && n <= 3 && GATE_SEL.test(sel)) {
          kind = 'gate'; weight = 98;
          why = 'cổng xác thực nhận block → gọi block(YES)';
        } else if (isGetter && strong && predicate && mt.some((t) => METH_WORDS[t] >= 4)) {
          kind = 'bool'; weight = 60;
          why = 'cờ phụ trong class license → trả YES';
        } else {
          continue;
        }
        if (kind) cands.push({ sel: sel, kind: kind, weight: weight, why: why, blockArg: kind === 'gate' ? n : 0 });
      }
      cands.sort((a, b) => b.weight - a.weight);
      for (const c of cands.slice(0, 6)) {
        const key = cls.name + ':' + c.sel;
        if (seen.has(key)) continue;
        seen.add(key);
        plan.push({ cls: cls.name, sel: c.sel, kind: c.kind, score: c.weight, why: c.why, blockArg: c.blockArg });
        if (plan.length >= maxFns) return plan;
      }
    }
    return plan;
  }

  function guessKind(sel) {
    const s = sel.toLowerCase();
    if (GATE.test(s)) return 'gate';
    if (NEG_FLAG.test(s)) return 'ret0';
    return 'bool';
  }

  function findMethod(classes, cls, sel) {
    const hits = [];
    for (const c of classes) {
      if (c.name !== cls) continue;
      for (const m of c.methods) if (m.sel === sel || m.sel === sel + ':') hits.push(m);
    }
    return hits;
  }

  function allImps(classes) {
    const set = new Set();
    for (const c of classes) for (const m of c.methods) if (m.imp) set.add(m.imp);
    return Array.from(set).sort((a, b) => a - b);
  }
  function nextImp(imps, addr) {
    let lo = 0, hi = imps.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (imps[mid] <= addr) lo = mid + 1; else hi = mid; }
    return lo < imps.length ? imps[lo] : null;
  }

  const BLIND_GATE = /gate|licen|activ|unlock|premium|purchase|receipt|entitle|subscri|vip|cheat|serial|register|auth/i;
  const BLIND_NOISE = /(crash|report|log|analytics|apm|net|http|url|websocket|socket|payment|pay|billing|receipt|sdk|ads?|track|metric|orientation|interface|device|screen|date|time|uuid|util|helper|test|debug)/i;
  const BLIND_BANNED = /^(\.cxx_construct|\.cxx_destruct|dealloc|init|initialize|load|awake|copy|mutableCopy|alloc|new|retain|release|autorelease|description|isEqual:|hash|class|self|zone)$/;

  function getterShape(sl, va) {
    if (!va) return 0;
    let n = 0;
    for (let i = 0; i < 10; i++) {
      const w = sl.u32at(va + i * 4);
      if (w === null) return 0;
      const x = w >>> 0;
      if (x === 0xD65F03C0 || (x & 0xFFFFFC1F) === 0xD65F0000) return n + 1;
      if ((x >>> 26) === 0x25 || (x >>> 26) === 0x05) return 0;
      n++;
      if (n > 8) return 0;
    }
    return 0;
  }

  function selectorStats(classes) {
    let all = 0, num = 0;
    for (const c of classes) for (const m of c.methods) {
      all++;
      if (/^\d+$/.test(m.sel)) num++;
    }
    return { all: all, numeric: num, ratio: all ? Math.round((num / all) * 100) : 0 };
  }

  function selReadable(sel) { return !!sel && /^[A-Za-z0-9_:+\-]{2,}$/.test(sel); }

  function blindScore(c) {
    let num = 0, all = 0;
    for (const m of c.methods) { all++; if (!selReadable(m.sel) || /^\d+$/.test(m.sel)) num++; }
    const ratio = all ? num / all : 0;
    let sc = Math.round(ratio * 60);
    if (/gate|key|licen|unlock|activ|premium|vip|crack|check|auth|verif|valid|paywall/i.test(c.name)) sc += 40;
    if (/menu|mod|sys/i.test(c.name)) sc += 10;
    if (num >= 6) sc += 15;
    return { sc: sc, ratio: ratio, num: num, all: all };
  }

  function blindPlan(sl, classes, limit) {
    const cap = limit || 8;
    const ranked = [];
    for (const c of classes) {
      if (!c || BLIND_NOISE.test(c.name)) continue;
      if (!BLIND_GATE.test(c.name) || /(delegate|observer|navigat|aggregat|investigat|propagat|mitigat|gateway)/i.test(c.name)) continue;
      const st = blindScore(c);
      if (!st.num) continue;
      ranked.push({ c: c, st: st });
    }
    ranked.sort((a, b) => b.st.sc - a.st.sc || b.st.num - a.st.num);
    const out = [];
    for (const r of ranked) {
      for (const m of r.c.methods) {
        if (BLIND_BANNED.test(m.sel)) continue;
        const read = selReadable(m.sel);
        if (read && !/^\d+$/.test(m.sel)) continue;
        const nArgs = read ? (m.sel.match(/:/g) || []).length : 0;
        if (nArgs > 1) continue;
        const len = getterShape(sl, m.imp);
        if (!len || len < 2 || len > 14) continue;
        out.push({
          cls: r.c.name, sel: m.sel, imp: m.imp, kind: 'bool', blockArg: 1,
          why: 'getter ' + len + ' lệnh · selector ' + (read ? 'mã hoá số' : 'rác/không đọc được')
            + ' · class điểm ' + r.st.sc + ' (' + Math.round(r.st.ratio * 100) + '% selector giấu tên)'
        });
        if (out.length >= cap) return out;
      }
    }
    return out;
  }

  const ANTI_RULES = [
    { cat: 'jailbreak', label: 'jailbreak', re: /^(checkjailbreak|checkjailbreakpreventhook|isjailbreak|isjailbroken|isdevicejailbroken|jailbroken|isjailbreakpreventhook|isjailbrokenwithskipadvancedjailbreakvalidation|isdevicejailbrokenwithskipadvancedjailbreakvalidation|hascydia|hasfrida|hassubstrate|detectjailbreak|isroothidden|isrooted)$/i },
    { cat: 'resign', label: 'chữ ký / mobileprovision', re: /^(hasembeddedmobileprovision|hasprovisioningprofile|hasembeddedprofile|isresigned|checkmobileprovision|hasmobileprovision)$/i },
    { cat: 'debug', label: 'debugger', re: /^(isdebuggerattached|isbeingdebugged|isdebuggerconnected|ptraceattached|isdebugmodeenabled)$/i },
    { cat: 'integrity', label: 'toàn vẹn binary', re: /^(isintegrityenabled|istampered|isbinarymodified|verifybinaryintegrity|checkintegrity|isbinarytampered)$/i },
    { cat: 'hook', label: 'hook / tweak', re: /^(ishooked|hashookedmodules|istweaked|detecthook|isinjected|hasinjection)$/i }
  ];
  const ANTI_NEVER = /^(set[A-Z]|isproxy$|description$|hash$)/;
  const ANTI_JUNK_CLS = /(weakproxy|nsproxy|^_YY.*Proxy$)/i;

  function antiDetectPlan(classes) {
    const out = [];
    for (const c of (classes || [])) {
      if (ANTI_JUNK_CLS.test(c.name)) continue;
      for (const m of c.methods || []) {
        const sel = String(m.sel || '');
        if (!sel || ANTI_NEVER.test(sel)) continue;
        const bare = sel.replace(/:+$/, '');
        let rule = null;
        for (const r of ANTI_RULES) { if (r.re.test(bare)) { rule = r; break; } }
        if (!rule) continue;
        if (argCount(sel) > 1) continue;
        out.push({
          cls: c.name, sel: sel, imp: m.imp, kind: 'ret0', blockArg: 1,
          cat: rule.cat, label: rule.label,
          why: 'chặn phát hiện ' + rule.label + ' → luôn trả "không phát hiện"'
        });
      }
    }
    return out;
  }

  function buildAntiTargets(antiHits) {
    const out = [];
    (antiHits || []).forEach((a) => {
      if (!a || !a.plan || !a.plan.length) return;
      out.push({
        entry: a.entry, bytes: a.bytes, slices: a.slices, classes: a.classes,
        score: a.plan.length, scoreName: 'anti-detect', per: [],
        plan: a.plan.map((p) => ({ cls: p.cls, sel: p.sel, kind: p.kind, blockArg: p.blockArg, why: p.why, cat: p.cat })),
        size: (a.bytes && a.bytes.length) || 0, anti: true
      });
    });
    return out;
  }

  function applyPlan(sl, classes, items) {
    const imps = allImps(classes);
    const applied = [], missing = [], skipped = [];
    for (const it of items) {
      let hits = findMethod(classes, it.cls, it.sel);
      if (it.imp) {
        const byImp = [];
        for (const c of classes) {
          if (it.cls && c.name !== it.cls) continue;
          for (const m of c.methods) if (m.imp === it.imp) byImp.push(m);
        }
        if (byImp.length) hits = byImp;
      }
      if (!hits.length) { missing.push(it.cls + ' ' + it.sel); continue; }
      for (const m of hits) {
        const nArgs = (String(it.sel).match(/:/g) || []).length;
        const code = buildPatch(it.kind, it.blockArg || nArgs || 1);
        const off = sl.va2off(m.imp);
        if (off < 0) { skipped.push('-' + m.cls + ' ' + m.sel + ': không map được địa chỉ'); continue; }
        const nxt = nextImp(imps, m.imp);
        if (nxt !== null && m.imp + code.length > nxt) {
          skipped.push('-' + m.cls + ' ' + m.sel + ': hàm quá ngắn (' + (nxt - m.imp) + ' byte)');
          continue;
        }
        const before = sl.b.slice(off, off + code.length);
        if (before.every((v, i) => v === code[i])) {
          skipped.push('-' + m.cls + ' ' + m.sel + ': đã patch sẵn');
          continue;
        }
        sl.b.set(code, off);
        const after = sl.b.subarray(off, off + code.length);
        if (!after.every((v, i) => v === code[i])) { skipped.push('-' + m.cls + ' ' + m.sel + ': ghi byte lỗi'); continue; }
        applied.push({
          cls: m.cls, sel: m.sel, imp: m.imp, off: off, kind: it.kind, len: code.length, blockArg: it.blockArg || nArgs,
          before: hexBytes(before, code.length), after: decodePatch(after)
        });
      }
    }
    return { applied, missing, skipped };
  }

  /* ---------------------------------------------------------- inject dylib */
  function verStr(v) {
    return [(v >>> 16) & 0xffff, (v >>> 8) & 0xff, v & 0xff].join('.');
  }
  function cmpVer(a, b) {
    const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) {
      const d = (pa[i] || 0) - (pb[i] || 0);
      if (d) return d;
    }
    return 0;
  }

  function parseMachoSlices(bytes) {
    const b = bytes;
    const out = [];
    if (!b || b.length < 32) return out;
    const be = rd32be(b, 0);
    const bases = [];
    if (be === FAT_MAGIC || be === FAT_MAGIC_64) {
      const n = rd32be(b, 4);
      for (let i = 0; i < n; i++) {
        const base = 8 + i * (be === FAT_MAGIC ? 20 : 32);
        const off = be === FAT_MAGIC ? rd32be(b, base + 8) : u64(b, base + 8);
        if (off > 0 && off + 32 <= b.length) bases.push(off);
      }
    } else bases.push(0);

    for (const base of bases) {
      if (u32(b, base) !== MH_MAGIC_64) continue;
      const ncmds = u32(b, base + 16);
      const info = {
        base: base, cputype: u32(b, base + 4), cpusub: u32(b, base + 8), ncmds: ncmds,
        hdrEnd: 0, firstSec: Infinity, cryptid: 0, hasCrypt: false, deps: [], rpaths: [],
        platform: -1, minos: '', sdk: '', idName: '', hasSig: false, restrict: false, segs: [], integ: false
      };
      let p = base + 32;
      for (let i = 0; i < ncmds; i++) {
        if (p + 8 > b.length) break;
        const cmd = u32(b, p), sz = u32(b, p + 4);
        if (sz < 8 || p + sz > b.length) break;
        if (cmd === LC_SEGMENT_64) {
          const sname = cstrBuf(b, p + 8, 16);
          info.segs.push(sname);
          if (sname === '__RESTRICT' || sname === '__restrict') info.restrict = true;
          const nsects = u32(b, p + 64);
          let q = p + 72;
          for (let s = 0; s < nsects; s++) {
            const sec = cstrBuf(b, q, 16);
            const off = u32(b, q + 48);
            if (sec === '__restrict') info.restrict = true;
            if (/^(__intseal|__integrity|__intintegrity)$/i.test(sec)) info.integ = true;
            if (off > 0 && off < info.firstSec) info.firstSec = off;
            q += 80;
          }
        } else if (cmd === LC_ENCRYPTION_INFO_64 || cmd === LC_ENCRYPTION_INFO) {
          info.hasCrypt = true;
          info.cryptid = u32(b, p + 16);
        } else if (cmd === LC_LOAD_DYLIB || cmd === 0x18 || cmd === 0x1f || cmd === 0x20) {
          const no = u32(b, p + 8);
          if (no >= 8 && no < sz) info.deps.push(cstrBuf(b, p + no, sz - no));
        } else if (cmd === LC_RPATH) {
          const no = u32(b, p + 8);
          if (no >= 8 && no < sz) info.rpaths.push(cstrBuf(b, p + no, sz - no));
        } else if (cmd === LC_BUILD_VERSION) {
          info.platform = u32(b, p + 8);
          info.minos = verStr(u32(b, p + 12));
          info.sdk = verStr(u32(b, p + 16));
        } else if (cmd === LC_VERSION_MIN_IPHONEOS) {
          info.platform = 2; info.minos = verStr(u32(b, p + 8));
        } else if (cmd === LC_ID_DYLIB) {
          const no = u32(b, p + 8);
          if (no >= 8 && no < sz) info.idName = cstrBuf(b, p + no, sz - no);
        } else if (cmd === LC_CODE_SIGNATURE) {
          info.hasSig = true; info.sigCmdAt = p;
          info.sigDataoff = u32(b, p + 8); info.sigSize = u32(b, p + 12);
        }
        p += sz;
      }
      info.hdrEnd = p;
      out.push(info);
    }
    return out;
  }

  function injectDylibLoad(bytes, dylibPath) {
    const slices = parseMachoSlices(bytes);
    if (!slices.length) return { ok: false, reason: 'không phải Mach-O 64-bit' };
    const nameBuf = TE.encode(dylibPath + '\0');
    const cmdsize = align(24 + nameBuf.length, 8);
    const done = [];
    let freeMin = Infinity;

    for (const s of slices) {
      const free = (s.firstSec === Infinity ? s.hdrEnd + 4096 : s.firstSec) - s.hdrEnd;
      if (free < cmdsize) {
        return { ok: false, reason: 'header không đủ chỗ ở slice 0x' + s.cputype.toString(16) + ' (cần ' + cmdsize + ' byte, còn ' + free + ')' };
      }
      if (free < freeMin) freeMin = free;
      const lc = new Uint8Array(cmdsize);
      w32(lc, 0, LC_LOAD_DYLIB);
      w32(lc, 4, cmdsize);
      w32(lc, 8, 24);
      w32(lc, 12, 2);
      w32(lc, 16, 0x10000);
      w32(lc, 20, 0x10000);
      lc.set(nameBuf, 24);

      bytes.set(lc, s.hdrEnd);
      w32(bytes, s.base + 16, s.ncmds + 1);
      w32(bytes, s.base + 20, u32(bytes, s.base + 20) + cmdsize);
      done.push(s.hdrEnd);
    }
    return { ok: true, offset: done[0], size: cmdsize, free: freeMin, slices: done.length, spots: done.map((o) => ({ off: o, len: cmdsize })) };
  }

  async function sha256Bytes(u8) {
    const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
    const d = await globalThis.crypto.subtle.digest('SHA-256', ab);
    return new Uint8Array(d);
  }

  function codeSigInfo(bytes) {
    const out = { has: false, slices: 0, dataoff: 0, datasize: 0, valid: false, reason: '' };
    let slices = [];
    try { slices = parseMachoSlices(bytes); } catch (e) { out.reason = e.message; return out; }
    out.slices = slices.length;
    if (!slices.length) { out.reason = 'không phải Mach-O'; return out; }
    if (!slices.every((s) => s.hasSig)) { out.reason = 'thiếu LC_CODE_SIGNATURE'; return out; }
    out.has = true;
    out.ok = true;
    return out;
  }

  async function signMachOAdHoc(bytes, ident) {
    const b = bytes.slice();
    let slices = [];
    try { slices = parseMachoSlices(b); } catch (e) { return { ok: false, reason: e.message }; }
    if (!slices.length) return { ok: false, reason: 'không phải Mach-O 64-bit' };
    if (slices.length !== 1 || slices[0].base !== 0) return { ok: false, reason: 'fat binary — chưa hỗ trợ' };
    let s = slices[0];
    let base = b;
    let haveSigCmd = false;
    if (s.hasSig && s.sigCmdAt && s.sigDataoff > 0 && s.sigDataoff <= base.length) {
      base = base.subarray(0, s.sigDataoff);
      haveSigCmd = true;
      s = parseMachoSlices(base)[0];
    }

    const LC_SIG = 16;
    const PAD = 0x4000;
    const free = (s.firstSec === Infinity ? s.hdrEnd + 4096 : s.firstSec) - s.hdrEnd;
    if (!haveSigCmd && free < LC_SIG) return { ok: false, reason: 'header không đủ chỗ cho LC_CODE_SIGNATURE (' + free + ' byte)' };

    const rawId = TE.encode(String(ident || 'dylib').slice(0, 60) + '\0');
    const id = new Uint8Array(Math.ceil(rawId.length / 4) * 4);
    id.set(rawId);
    const PAGE = 4096;
    const dataoff = align(base.length, PAGE);
    const nCode = Math.ceil(dataoff / PAGE);
    const hashStart = 88 + id.length;
    const CD_LEN = hashStart + nCode * 32;
    const sbLen = align(20 + CD_LEN, 16);

    const out = new Uint8Array(dataoff + sbLen + PAD);
    out.set(base, 0);

    if (haveSigCmd) {
      w32(out, s.sigCmdAt + 8, dataoff);
      w32(out, s.sigCmdAt + 12, sbLen);
    } else {
      w32(out, s.hdrEnd, 0x1d);
      w32(out, s.hdrEnd + 4, LC_SIG);
      w32(out, s.hdrEnd + 8, dataoff);
      w32(out, s.hdrEnd + 12, sbLen);
      w32(out, s.base + 16, s.ncmds + 1);
      w32(out, s.base + 20, u32(out, s.base + 20) + LC_SIG);
    }

    const segsAt = [];
    let p = s.base + 32;
    for (let i = 0; i < s.ncmds; i++) {
      const cmd = u32(out, p), sz = u32(out, p + 4);
      if (cmd === LC_SEGMENT_64) segsAt.push({ at: p, name: cstrBuf(out, p + 8, 16), fileoff: u64(out, p + 40), filesize: u64(out, p + 48) });
      p += sz;
    }
    for (let i = 0; i < segsAt.length; i++) {
      const sg = segsAt[i];
      if (sg.name === '__TEXT' && sg.fileoff === 0) {
        const next = segsAt[i + 1] ? segsAt[i + 1].fileoff : align(sg.filesize, PAGE);
        const want = Math.min(align(sg.filesize, PAGE), next);
        if (want > sg.filesize) { w64(out, sg.at + 48, want); w64(out, sg.at + 32, Math.max(u64(out, sg.at + 32), want)); }
      }
      if (sg.name === '__LINKEDIT') {
        const newSize = dataoff + sbLen + PAD - sg.fileoff;
        w64(out, sg.at + 48, newSize);
        w64(out, sg.at + 32, align(newSize, PAGE));
      }
    }

    const cd = new Uint8Array(CD_LEN);
    w32be(cd, 0, 0xfade0c02);
    w32be(cd, 4, CD_LEN);
    w32be(cd, 8, 0x20400);
    w32be(cd, 12, 2);
    w32be(cd, 16, hashStart);
    w32be(cd, 20, 88);
    w32be(cd, 24, 0);
    w32be(cd, 28, nCode);
    w32be(cd, 32, dataoff);
    cd[36] = 32; cd[37] = 2; cd[38] = 0; cd[39] = 12;
    cd.set(id, 88);
    for (let i = 0; i < nCode; i++) {
      const a = i * PAGE;
      let blk = out.subarray(a, Math.min(a + PAGE, dataoff));
      if (blk.length < PAGE) {
        const pad = new Uint8Array(PAGE); pad.set(blk); blk = pad;
      }
      const h = await sha256Bytes(blk);
      cd.set(h, hashStart + i * 32);
    }

    const sb = new Uint8Array(sbLen);
    w32be(sb, 0, 0xfade0cc0);
    w32be(sb, 4, sbLen);
    w32be(sb, 8, 1);
    w32be(sb, 12, 0);
    w32be(sb, 16, 20);
    sb.set(cd, 20);
    out.set(sb, dataoff);

    return { ok: true, bytes: out, size: sbLen, pages: nCode, codeLimit: dataoff };
  }

  async function verifyAdHocSignature(bytes) {
    const info = codeSigInfo(bytes);
    if (!info.has) return { ok: false, reason: info.reason || 'không có chữ ký' };
    const s = parseMachoSlices(bytes)[0];
    let p = 32, dataoff = 0, datasize = 0;
    for (let i = 0; i < s.ncmds; i++) {
      const cmd = u32(bytes, p), sz = u32(bytes, p + 4);
      if (cmd === 0x1d) { dataoff = u32(bytes, p + 8); datasize = u32(bytes, p + 12); break; }
      p += sz;
    }
    if (!dataoff || dataoff > bytes.length) return { ok: false, reason: 'LC_CODE_SIGNATURE sai' };
    const sb = bytes.subarray(dataoff, dataoff + datasize);
    if (rd32be(sb, 0) !== 0xfade0cc0) return { ok: false, reason: 'SuperBlob hỏng' };
    const cd = sb.subarray(rd32be(sb, 16));
    if (rd32be(cd, 0) !== 0xfade0c02) return { ok: false, reason: 'CodeDirectory hỏng' };
    const nCode = rd32be(cd, 28), hashBase = rd32be(cd, 16), limit = rd32be(cd, 32), cdLen = rd32be(cd, 4);
    if (hashBase < 88 || hashBase + nCode * 32 > cdLen) return { ok: false, reason: 'hashOffset sai', pages: nCode, bad: nCode };
    if (limit > dataoff || limit > bytes.length) return { ok: false, reason: 'codeLimit sai', pages: nCode, bad: nCode };
    let bad = 0;
    for (let i = 0; i < nCode; i++) {
      const a = i * 4096, z = Math.min(a + 4096, limit);
      const h = await sha256Bytes(bytes.subarray(a, z));
      const slot = cd.subarray(hashBase + i * 32, hashBase + (i + 1) * 32);
      for (let k = 0; k < 32; k++) if (slot[k] !== h[k]) { bad++; break; }
    }
    return { ok: bad === 0, pages: nCode, bad: bad, dataoff: dataoff, datasize: datasize };
  }

  function checkInjection(mainBytes, dylibBytes, injectPath) {
    const items = [];
    const add = (k, m) => items.push({ k: k, m: m });
    let fatal = 0, warns = 0;
    let mains = [], dyl = [];
    try { mains = parseMachoSlices(mainBytes); } catch (e) { add('err', 'không đọc được binary chính: ' + e.message); fatal++; }
    try { dyl = parseMachoSlices(dylibBytes); } catch (e) { add('err', 'dylib hỏng: ' + e.message); fatal++; }

    if (mains.length) {
      const cmdsize = align(24 + TE.encode(injectPath + '\0').length, 8);
      let minFree = Infinity;
      for (const s of mains) {
        const free = (s.firstSec === Infinity ? s.hdrEnd + 4096 : s.firstSec) - s.hdrEnd;
        if (free < minFree) minFree = free;
      }
      if (minFree < cmdsize) { add('err', 'header không đủ chỗ nhúng (' + minFree + '/' + cmdsize + ' byte)'); fatal++; }
      else add('ok', 'header còn ' + minFree + ' byte trống (cần ' + cmdsize + ')');

      if (mains.some((s) => s.restrict)) { add('err', '__RESTRICT: iOS chặn nạp dylib ngoài'); fatal++; }
      else add('ok', 'không có __RESTRICT');

      if (mains.some((s) => s.hasCrypt && s.cryptid !== 0)) { add('err', 'binary CHƯA giải mã (cryptid≠0)'); fatal++; }
      else add('ok', 'binary đã giải mã (cryptid=0)');

      const dv = dyl.map((s) => s.minos).filter(Boolean).sort(cmpVer).pop();
      const mv = mains.map((s) => s.minos).filter(Boolean).sort(cmpVer).pop();
      if (dv && mv && cmpVer(dv, mv) > 0) { add('warn', 'dylib đòi iOS ' + dv + ' > app ' + mv); warns++; }
      else if (dv && mv) add('ok', 'minOS dylib ' + dv + ' ≤ app ' + mv);
    }

    const level = fatal ? 'bad' : (warns ? 'warn' : 'ok');
    return { level: level, fatal: fatal, warns: warns, items: items, path: injectPath };
  }

  function listLoadDylibs(bytes) {
    const out = [];
    if (u32(bytes, 0) !== MH_MAGIC_64) return out;
    const ncmds = u32(bytes, 16);
    let p = 32;
    for (let i = 0; i < ncmds; i++) {
      const cmd = u32(bytes, p), sz = u32(bytes, p + 4);
      if (sz < 8) break;
      if (cmd === LC_LOAD_DYLIB || cmd === 0x18 || cmd === 0x1f) out.push(cstrBuf(bytes, p + u32(bytes, p + 8), sz - u32(bytes, p + 8)));
      p += sz;
    }
    return out;
  }

  /* ==================================================================== ZIP */
  function makeReader(read, size, readBlob) {
    return { size: size, read: read, readBlob: readBlob || (async (a, b) => new Blob([await read(a, b)])) };
  }

  async function zipList(reader) {
    const size = reader.size;
    const tailLen = Math.min(size, 66000);
    const tail = await reader.read(size - tailLen, size);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('file không phải ZIP/IPA hợp lệ');
    let total = u16(tail, eocd + 10), cdSize = u32(tail, eocd + 12), cdOff = u32(tail, eocd + 16);
    if (eocd >= 20 && u32(tail, eocd - 20) === 0x07064b50) {
      const z64Off = u64(tail, eocd - 20 + 8);
      const z = await reader.read(z64Off, z64Off + 56);
      if (z.length >= 56 && u32(z, 0) === 0x06064b50) { total = u64(z, 32); cdSize = u64(z, 40); cdOff = u64(z, 48); }
    }
    if (cdOff + cdSize > size) throw new Error('central directory hỏng');
    const cd = await reader.read(cdOff, cdOff + cdSize);
    const entries = [];
    let p = 0;
    for (let i = 0; i < total; i++) {
      if (p + 46 > cd.length || u32(cd, p) !== 0x02014b50) break;
      const flags = u16(cd, p + 8), method = u16(cd, p + 10), mtime = u16(cd, p + 12), mdate = u16(cd, p + 14);
      const crc = u32(cd, p + 16);
      let csize = u32(cd, p + 20), usize = u32(cd, p + 24);
      const nameLen = u16(cd, p + 28), extraLen = u16(cd, p + 30), cmtLen = u16(cd, p + 32), extAttr = u32(cd, p + 38);
      let lho = u32(cd, p + 42);
      const nameBytes = cd.slice(p + 46, p + 46 + nameLen);
      const name = TD.decode(nameBytes);
      let ex = p + 46 + nameLen;
      const exEnd = ex + extraLen;
      while (ex + 4 <= exEnd) {
        const tag = u16(cd, ex), ln = u16(cd, ex + 2);
        if (tag === 0x0001) {
          let q = ex + 4;
          if (usize === 0xFFFFFFFF) { usize = u64(cd, q); q += 8; }
          if (csize === 0xFFFFFFFF) { csize = u64(cd, q); q += 8; }
          if (lho === 0xFFFFFFFF) { lho = u64(cd, q); q += 8; }
        }
        ex += 4 + ln;
      }
      entries.push({ name, nameBytes, flags, method, mtime, mdate, crc, csize, usize, lho, extAttr, dataOff: -1 });
      p = exEnd + cmtLen;
    }
    return entries;
  }

  async function entryDataOffset(reader, e) {
    if (e.dataOff >= 0) return e.dataOff;
    const h = await reader.read(e.lho, e.lho + 30);
    if (h.length < 30 || u32(h, 0) !== 0x04034b50) throw new Error('local header hỏng: ' + e.name);
    e.dataOff = e.lho + 30 + u16(h, 26) + u16(h, 28);
    return e.dataOff;
  }

  async function readEntry(reader, e, onProgress) {
    const off = await entryDataOffset(reader, e);
    const blob = await reader.readBlob(off, off + e.csize);
    if (e.method === 0) return new Uint8Array(await blob.arrayBuffer());
    if (e.method !== 8) throw new Error('nén kiểu ' + e.method + ' không hỗ trợ');
    const rd = blob.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const out = new Uint8Array(e.usize);
    let p = 0;
    while (true) {
      const { done, value } = await rd.read();
      if (done) break;
      out.set(value, p);
      p += value.length;
      if (onProgress) onProgress(p / e.usize);
    }
    return out;
  }

  async function readPrefix(reader, e, n) {
    const off = await entryDataOffset(reader, e);
    const blob = await reader.readBlob(off, off + e.csize);
    if (e.method === 0) return new Uint8Array(await blob.slice(0, n).arrayBuffer());
    const rd = blob.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    let out = new Uint8Array(Math.min(n, e.usize));
    let p = 0;
    while (p < out.length) {
      const { done, value } = await rd.read();
      if (done) break;
      const take = Math.min(value.length, out.length - p);
      out.set(value.subarray(0, take), p);
      p += take;
    }
    try { await rd.cancel(); } catch (_) {}
    return out.subarray(0, p);
  }

  async function deflateToBlob(bytes) {
    if (typeof CompressionStream === 'undefined') return null;
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const rd = stream.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await rd.read();
      if (done) break;
      chunks.push(value); total += value.length;
    }
    return { blob: new Blob(chunks), size: total };
  }

  function localHeader(item) {
    const h = new Uint8Array(30 + item.nameBytes.length);
    w32(h, 0, 0x04034b50); w16(h, 4, 20); w16(h, 6, item.flags & ~0x08); w16(h, 8, item.method);
    w16(h, 10, item.mtime); w16(h, 12, item.mdate); w32(h, 14, item.crc); w32(h, 18, item.csize);
    w32(h, 22, item.usize); w16(h, 26, item.nameBytes.length); w16(h, 28, 0);
    h.set(item.nameBytes, 30);
    return h;
  }

  function centralHeader(item, off) {
    const h = new Uint8Array(46 + item.nameBytes.length);
    w32(h, 0, 0x02014b50); w16(h, 4, 0x0314); w16(h, 6, 20); w16(h, 8, item.flags & ~0x08);
    w16(h, 10, item.method); w16(h, 12, item.mtime); w16(h, 14, item.mdate); w32(h, 16, item.crc);
    w32(h, 20, item.csize); w32(h, 24, item.usize); w16(h, 28, item.nameBytes.length);
    w32(h, 38, item.extAttr); w32(h, 42, off);
    h.set(item.nameBytes, 46);
    return h;
  }

  function eocdRecord(count, cdSize, cdOff) {
    const b = new Uint8Array(22);
    w32(b, 0, 0x06054b50); w16(b, 8, count); w16(b, 10, count); w32(b, 12, cdSize); w32(b, 16, cdOff);
    return b;
  }

  async function writeZip(items, sink, onProgress) {
    let offset = 0;
    const cdItems = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const lh = localHeader(it);
      await sink(lh);
      await sink(it.data);
      cdItems.push({ it: it, off: offset });
      offset += lh.length + it.csize;
      if (onProgress && (i % 8 === 0 || i === items.length - 1)) onProgress((i + 1) / items.length, i + 1);
    }
    let cdSize = 0;
    const cdParts = [];
    for (const r of cdItems) {
      const h = centralHeader(r.it, r.off);
      cdParts.push(h); cdSize += h.length;
    }
    for (const h of cdParts) await sink(h);
    await sink(eocdRecord(items.length, cdSize, offset));
    return { size: offset + cdSize + 22 };
  }

  async function writeZipToBlob(items, onProgress) {
    const parts = [];
    await writeZip(items, async (x) => { parts.push(x); }, onProgress);
    return new Blob(parts, { type: 'application/octet-stream' });
  }

  const ENGINE_RE = /(UnityFramework|il2cpp|CrashSight|AWSCore|AWSS3|AWSCognito|IJKMedia|DataDome|anogs|anort|pixui|PixUI|videotexture|libRapidXml|BqCCS|NetTool|GoogleToolbox|FBSDK|Firebase|Promises|nanopb|Protobuf)/i;
  const MENU_HINT = /(menu|modmenu|mod|hack|cheat|esp|aim|licen[cs]|key|premium|vip|unlock|crack|tweak|patcher?)/i;

  function isBinaryCandidate(e) {
    if (e.name.endsWith('/') || !e.name.startsWith('Payload/') || e.name.indexOf('/_CodeSignature/') >= 0) return false;
    const base = e.name.split('/').pop();
    if (!base) return false;
    const m = base.match(/\.([A-Za-z0-9]{1,8})$/);
    if (m && !/^dylib$/i.test(m[1])) return false;
    return e.usize >= 4096;
  }

  function candidateRank(e, appName) {
    const parts = e.name.split('/');
    const base = parts[parts.length - 1];
    if (parts.length === 3 && base === appName) return 0;
    if (/\/Frameworks\/[^/]+\.framework\/[^/]+$/.test(e.name)) return ENGINE_RE.test(e.name) ? 3 : 1;
    return 2;
  }

  function orderKey(e, appName) {
    const parts = e.name.split('/');
    const base = parts[parts.length - 1];
    let k = 0;
    if (MENU_HINT.test(base)) k += 100;
    if (/\.dylib$/i.test(base)) k += 30;
    if (parts.length === 3 && base === appName) k += 20;
    if (/\/Frameworks\/[^/]+\.framework\/[^/]+$/.test(e.name) && !ENGINE_RE.test(e.name)) k += 15;
    if (ENGINE_RE.test(e.name)) k -= 45;
    return k;
  }

  function detectAppName(entries) {
    for (const e of entries) {
      const m = e.name.match(/^Payload\/([^/]+)\.app\/([^/]+)$/);
      if (m && m[1] === m[2]) return m[1];
    }
    const first = entries.find((e) => e.name.startsWith('Payload/') && e.name.split('/').length > 1);
    return first ? first.name.split('/')[1].replace(/\.app$/, '') : '';
  }

  function findMainBinary(entries, appName) {
    for (const e of entries) {
      const m = e.name.match(/^Payload\/([^/]+)\.app\/([^/]+)$/);
      if (m && m[1] === m[2] && m[1] === appName) return e;
    }
    for (const e of entries) {
      const m = e.name.match(/^Payload\/([^/]+)\.app\/([^/]+)$/);
      if (m && m[1] === m[2]) return e;
    }
    return null;
  }

  async function listCandidates(reader, entries, appName, hooks) {
    const out = entries.filter(isBinaryCandidate).map((e) => ({
      e: e, rank: candidateRank(e, appName), order: orderKey(e, appName), size: e.usize
    }));
    out.sort((a, b) => b.order - a.order || b.size - a.size);
    const keep = [];
    for (const c of out) {
      if (keep.length >= 60) break;
      try {
        const head = await readPrefix(reader, c.e, 4096);
        if (looksLikeMachO(head)) keep.push(c);
      } catch (_) {}
    }
    if (hooks && hooks.detail) hooks.detail('Ứng viên Mach-O: ' + keep.length + ' file');
    return keep;
  }

  async function buildItems(reader, entries, replaced, added, hooks) {
    const items = [];
    let done = 0;
    const total = entries.length + (added ? added.length : 0);
    for (const e of entries) {
      const base = { name: e.name, nameBytes: e.nameBytes, flags: e.flags, mtime: e.mtime, mdate: e.mdate, extAttr: e.extAttr };
      if (e.name.endsWith('/')) {
        items.push(Object.assign(base, { method: 0, crc: 0, csize: 0, usize: 0, data: new Uint8Array(0) }));
      } else if (replaced.has(e.name)) {
        const bytes = replaced.get(e.name);
        const crc = crc32(bytes);
        const def = await deflateToBlob(bytes);
        items.push(Object.assign(base, def && def.size < bytes.length
          ? { method: 8, crc: crc, csize: def.size, usize: bytes.length, data: def.blob }
          : { method: 0, crc: crc, csize: bytes.length, usize: bytes.length, data: bytes }));
      } else {
        const off = await entryDataOffset(reader, e);
        const blob = await reader.readBlob(off, off + e.csize);
        items.push(Object.assign(base, { method: e.method, crc: e.crc, csize: e.csize, usize: e.usize, data: blob }));
      }
      done++;
      if (hooks && hooks.progress && done % 4 === 0) hooks.progress(done / total);
    }
    for (const a of (added || [])) {
      if (a.dir || !a.bytes) {
        items.push({ name: a.name, nameBytes: TE.encode(a.name), flags: 0, mtime: 0, mdate: 0x21, extAttr: 0o40755 << 16, method: 0, crc: 0, csize: 0, usize: 0, data: new Uint8Array(0) });
      } else {
        const crc = crc32(a.bytes);
        const def = await deflateToBlob(a.bytes);
        items.push(Object.assign({ name: a.name, nameBytes: TE.encode(a.name), flags: 0, mtime: 0, mdate: 0x21, extAttr: 0o100755 << 16 },
          def && def.size < a.bytes.length
            ? { method: 8, crc: crc, csize: def.size, usize: a.bytes.length, data: def.blob }
            : { method: 0, crc: crc, csize: a.bytes.length, usize: a.bytes.length, data: a.bytes }));
      }
      done++;
    }
    return items;
  }

  function bpReadU(b, o, size) { let v = 0; for (let i = 0; i < size; i++) v = v * 256 + b[o + i]; return v; }
  function bpReadS(b, o, size) {
    const v = bpReadU(b, o, size);
    if (size >= 8) return v >= 9007199254740992 ? v - 18446744073709551616 : v;
    if (size === 4) return v >= 2147483648 ? v - 4294967296 : v;
    if (size === 2) return v >= 32768 ? v - 65536 : v;
    return v >= 128 ? v - 256 : v;
  }
  function bpDouble(b, o) { return new DataView(b.buffer, b.byteOffset + o, 8).getFloat64(0, false); }

  function parseBplist(bytes) {
    if (bytes.length < 40 || TD.decode(bytes.subarray(0, 8)) !== 'bplist00') throw new Error('không phải bplist');
    const t = bytes.subarray(bytes.length - 32);
    const offSize = t[6], refSize = t[7], topObject = bpReadU(t, 16, 8), offTable = bpReadU(t, 24, 8);
    const cache = new Map();
    const objOff = (i) => bpReadU(bytes, offTable + i * offSize, offSize);
    function readLen(p) {
      const m = bytes[p]; let len = m & 15, q = p + 1;
      if (len === 15) { const im = bytes[q], sz = 1 << (im & 15); q++; len = bpReadU(bytes, q, sz); q += sz; }
      return { len: len, p: q };
    }
    function parse(i) {
      if (cache.has(i)) return cache.get(i);
      const off = objOff(i), m = bytes[off], hi = m >> 4, lo = m & 15;
      let val = null;
      if (hi === 0x0) { val = m === 0x08 ? false : m === 0x09 ? true : null; cache.set(i, val); return val; }
      if (hi === 0x1) val = bpReadS(bytes, off + 1, 1 << lo);
      else if (hi === 0x2) val = lo === 3 ? bpDouble(bytes, off + 1) : bpReadU(bytes, off + 1, 1 << lo);
      else if (hi === 0x3) val = new Date((978307200 + bpDouble(bytes, off + 1)) * 1000);
      else if (hi === 0x4 || hi === 0x5 || hi === 0x6) {
        const r = readLen(off);
        if (hi === 0x4) val = bytes.slice(r.p, r.p + r.len);
        else if (hi === 0x5) val = TD.decode(bytes.subarray(r.p, r.p + r.len));
        else { let s = ''; for (let k = 0; k < r.len; k++) s += String.fromCharCode((bytes[r.p + 2 * k] << 8) | bytes[r.p + 2 * k + 1]); val = s; }
      } else if (hi === 0xA || hi === 0xD) {
        const r = readLen(off), q = r.p;
        if (hi === 0xA) { val = []; for (let k = 0; k < r.len; k++) val.push(parse(bpReadU(bytes, q + k * refSize, refSize))); }
        else { val = {}; for (let k = 0; k < r.len; k++) val[String(parse(bpReadU(bytes, q + k * refSize, refSize)))] = parse(bpReadU(bytes, q + (r.len + k) * refSize, refSize)); }
      }
      cache.set(i, val);
      return val;
    }
    return parse(topObject);
  }

  function xmlEsc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  function xmlPlist(v, indent) {
    indent = indent || '';
    const inner = indent + '\t';
    if (v === null || v === undefined) return indent + '<string></string>';
    if (typeof v === 'boolean') return indent + (v ? '<true/>' : '<false/>');
    if (typeof v === 'number') return indent + (Number.isInteger(v) ? '<integer>' + v + '</integer>' : '<real>' + v + '</real>');
    if (typeof v === 'string') return indent + '<string>' + xmlEsc(v) + '</string>';
    if (v instanceof Date) return indent + '<date>' + v.toISOString().replace(/\.\d+Z$/, 'Z') + '</date>';
    if (Array.isArray(v)) return v.length ? indent + '<array>\n' + v.map((x) => xmlPlist(x, inner)).join('\n') + '\n' + indent + '</array>' : indent + '<array/>';
    const keys = Object.keys(v);
    return keys.length ? indent + '<dict>\n' + keys.map((k) => inner + '<key>' + xmlEsc(k) + '</key>\n' + xmlPlist(v[k], inner)).join('\n') + '\n' + indent + '</dict>' : indent + '<dict/>';
  }

  function xmlPlistDoc(obj) {
    return TE.encode('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n' + xmlPlist(obj) + '\n</plist>\n');
  }

  function renamePlist(bytes, newName) {
    const head = TD.decode(bytes.subarray(0, Math.min(64, bytes.length)));
    if (head.indexOf('<?xml') >= 0 || head.indexOf('<plist') >= 0) {
      let txt = TD.decode(bytes);
      const old = (txt.match(/<key>CFBundleDisplayName<\/key>\s*<string>([\s\S]*?)<\/string>/) || [])[1] || '';
      txt = txt.replace(/(<key>CFBundle(?:DisplayName|Name)<\/key>\s*<string>)([\s\S]*?)(<\/string>)/g, (m, a, v, b) => a + xmlEsc(newName) + b);
      return { bytes: TE.encode(txt), old: old };
    }
    const pl = parseBplist(bytes);
    if (!pl || typeof pl !== 'object' || Array.isArray(pl)) throw new Error('plist không phải dict');
    const old = pl.CFBundleDisplayName;
    pl.CFBundleDisplayName = newName;
    if (pl.CFBundleName) pl.CFBundleName = newName;
    return { bytes: xmlPlistDoc(pl), old: old };
  }

  async function verifyItemStream(item, windows) {
    if (item && (item.data instanceof Uint8Array || (item.data && item.data.buffer && typeof item.data.arrayBuffer !== 'function'))) {
      item.data = new Blob([item.data]);
    }
    const win = (windows || []).slice().sort((a, b) => a.off - b.off);
    let crc = 0xFFFFFFFF, size = 0, wi = 0, winOk = 0, winBad = 0, carry = new Uint8Array(0);
    const scan = (chunk) => {
      const start = size;
      for (let i = 0; i < chunk.length; i++) crc = CRCT[(crc ^ chunk[i]) & 0xff] ^ (crc >>> 8);
      let view = chunk, viewStart = start;
      if (carry.length) {
        view = new Uint8Array(carry.length + chunk.length);
        view.set(carry, 0); view.set(chunk, carry.length);
        viewStart = start - carry.length;
      }
      while (wi < win.length) {
        const w = win[wi];
        if (w.off < viewStart) { wi++; winBad++; continue; }
        if (w.off + w.len > viewStart + view.length) break;
        const a = w.off - viewStart;
        if (w.text) winOk++;
        else {
          let ok = true;
          for (let i = 0; i < w.want.length; i++) if (view[a + i] !== w.want[i]) { ok = false; break; }
          if (ok) winOk++; else winBad++;
        }
        wi++;
      }
      const keep = Math.min(64, view.length);
      carry = view.subarray(view.length - keep).slice();
      size += chunk.length;
    };
    if (item.method === 0) scan(new Uint8Array(await item.data.arrayBuffer()));
    else if (item.method === 8) {
      const rd = item.data.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      while (true) { const { done, value } = await rd.read(); if (done) break; scan(value); }
    } else return { ok: false, reason: 'method nén ' + item.method, size: 0, crc: 0, winOk: 0, winBad: win.length };
    while (wi < win.length) { wi++; winBad++; }
    return { ok: size === item.usize && ((crc ^ 0xFFFFFFFF) >>> 0) === item.crc && winBad === 0, size: size, crc: (crc ^ 0xFFFFFFFF) >>> 0, winOk: winOk, winBad: winBad };
  }

  async function verifyZip(entries, items, patchedNames, added, windows, hooks, changedNames) {
    const res = { ok: true, entries: items.length, checks: [], deep: [] };
    const pset = new Set(patchedNames || []);
    const cset = new Set(changedNames || patchedNames || []);
    const byName = new Map(items.map((i) => [i.name, i]));
    const expect = entries.length + ((added && added.length) || 0);
    if (items.length !== expect) { res.ok = false; res.checks.push({ k: 'err', m: 'số mục trong ZIP sai: ' + items.length + ' / ' + expect }); }
    let missing = 0, changed = 0;
    const badNames = [];
    for (const e of entries) {
      const it = byName.get(e.name);
      if (!it) { missing++; continue; }
      if (cset.has(e.name)) {
        if (pset.has(e.name) && it.usize !== e.usize) { changed++; badNames.push(e.name + ' (kích thước binary đổi)'); }
      } else if (it.usize !== e.usize || it.crc !== e.crc) {
        changed++; badNames.push(e.name + (it.usize !== e.usize ? ' (kích thước)' : ' (CRC)'));
      }
    }
    if (missing) { res.ok = false; res.checks.push({ k: 'err', m: missing + ' file bị mất khi đóng gói' }); }
    if (changed) { res.ok = false; res.checks.push({ k: 'err', m: changed + ' file bị đổi ngoài ý muốn: ' + badNames.slice(0, 3).join(', ') }); }
    if (!missing && !changed) res.checks.push({ k: 'ok', m: 'ZIP đủ ' + items.length + ' mục · các file không vá giữ nguyên CRC' });

    for (const name of cset) {
      const it = byName.get(name);
      if (!it) continue;
      const ws = (pset.has(name) && windows && windows.get) ? (windows.get(name) || []) : [];
      let d;
      try { d = await verifyItemStream(it, ws); } catch (err) { d = { ok: false, reason: err.message, winBad: ws.length, winOk: 0 }; }
      res.deep.push({ name: name, ok: d.ok, size: d.size, winOk: d.winOk, winBad: d.winBad });
      if (!d.ok) {
        res.ok = false;
        res.checks.push({ k: 'err', m: name.split('/').pop() + ': mở lại từ ZIP không khớp' + (d.reason ? ' (' + d.reason + ')' : ' · ' + (d.winBad || 0) + ' vùng vá sai') });
      } else {
        res.checks.push({ k: 'ok', m: name.split('/').pop() + ': mở lại từ ZIP khớp 100% (' + d.winOk + ' vùng vá)' });
      }
    }
    return res;
  }

  /* Kiểm tra rủi ro văng khi ký lại / cài: cryptid, __RESTRICT, toàn vẹn, entitlements */
  async function auditCrashRisk(reader, entries) {
    const checks = [];
    let hasErr = false;
    let hasWarn = false;

    const appName = detectAppName(entries);
    const mainBin = findMainBinary(entries, appName);
    if (!mainBin) {
      return {
        level: 'err',
        headline: 'THIẾU BINARY CHÍNH',
        summary: 'Không tìm thấy binary chính của ứng dụng trong Payload/.',
        checks: [{ k: 'err', m: 'Không định vị được binary chính trong Payload/*.app.' }]
      };
    }

    const binTargets = entries.filter((e) => !e.name.endsWith('/') && /^Payload\//.test(e.name) && e.name.indexOf('/_CodeSignature/') < 0 && e.usize >= 4096);
    let checkedMacho = 0;

    for (const e of binTargets) {
      if (checkedMacho >= 40) break;
      let head;
      try { head = await readPrefix(reader, e, 4096); } catch (_) { continue; }
      if (!looksLikeMachO(head)) continue;
      checkedMacho++;

      let slices = [];
      try { slices = parseMachoSlices(head); } catch (_) { continue; }
      const short = e.name.split('/').pop();

      for (const sl of slices) {
        if (sl.hasCrypt && sl.cryptid !== 0) {
          hasErr = true;
          checks.push({ k: 'err', m: short + ' (' + sl.base + '): chưa giải mã (cryptid=' + sl.cryptid + ')' });
        }
        if (sl.restrict) {
          hasWarn = true;
          checks.push({ k: 'warn', m: short + ': có __RESTRICT — iOS có thể chặn nạp dylib ngoài' });
        }
        if (sl.integ) {
          hasWarn = true;
          checks.push({ k: 'warn', m: short + ': có section kiểm tra toàn vẹn (__intseal/__integrity)' });
        }
      }
    }

    if (!hasErr) {
      checks.push({ k: 'ok', m: 'Đã kiểm tra ' + checkedMacho + ' Mach-O: không thấy binary nào bị khoá cryptid != 0' });
    }

    const entEntries = entries.filter((e) => !e.name.endsWith('/') && /^Payload\/[^/]+\.app\/[^/]*\.entitlements$/i.test(e.name));
    if (entEntries.length && typeof globalThis.V22 !== 'undefined') {
      const cur = await readEntry(reader, entEntries[0]);
      const fix = globalThis.V22.entitlementFix(globalThis.V22.textOf(cur));
      if (fix.removed.length) {
        hasWarn = true;
        checks.push({ k: 'warn', m: entEntries[0].name.split('/').pop() + ' có ' + fix.removed.length + ' quyền chỉ bản App Store mới có' });
      } else {
        checks.push({ k: 'ok', m: entEntries[0].name.split('/').pop() + ': quyền tương thích ký lại' });
      }
    }

    const level = hasErr ? 'err' : (hasWarn ? 'warn' : 'ok');
    const headline = hasErr ? 'PHÁT HIỆN LỖI CHẶN CHẠY' : (hasWarn ? 'CÓ CẢNH BÁO KHI KÝ LẠI' : 'CẤU TRÚC GÓI ỔN');
    const summary = hasErr
      ? 'Gói có binary đang mã hoá hoặc cấu trúc lỗi — ký lại vẫn không chạy được.'
      : (hasWarn ? 'Có thể xử lý qua entitlements/tài nguyên, cần kiểm tra kỹ sau khi ký.' : 'Không phát hiện lỗi cấu trúc rõ ràng trong các binary đã soi.');

    return { level, headline, summary, checks };
  }

  /* Chẩn đoán thống nhất (đặt tên diagnosePlan để không đè hàm khác) */
  function diagnosePlan(targets, planLike) {
    const out = { readable: 0, classes: 0, methods: 0, protected: [], serverHint: [] };
    const t = (targets || []).find((x) => x.classes && x.classes.length) || (targets || [])[0];
    if (!t) return out;
    let tot = 0, good = 0;
    for (const c of (t.classes || [])) {
      for (const m of c.methods) {
        tot++;
        if (m.sel && m.sel.length >= 3 && /^[\x20-\x7e]+$/.test(m.sel) && /[A-Za-z]{2}/.test(m.sel)) good++;
      }
    }
    out.classes = (t.classes || []).length;
    out.methods = tot;
    out.readable = tot ? Math.round((good / tot) * 100) : 0;
    const secNames = new Set();
    const segNames = new Set();
    for (const tt of (targets || [])) for (const sl of (tt.slices || [])) {
      for (const s of sl.sections) secNames.add(s.name);
      for (const g of (sl.segments || [])) segNames.add(g.name);
    }
    const PROT = ['__integrity', '__intseal', '__dcb_trap', '__virt_map', '__virt_entries', '__PROTECT'];
    out.protected = PROT.filter((n) => secNames.has(n));
    out.extraText = Array.from(segNames).filter((n) => n !== '__TEXT' && /TEXT/i.test(n));
    const SRV = /(request|fetch|server|remote|checkkey|activationapi|validateserver)/i;
    for (const p of (planLike || [])) {
      if (p && p.sel && SRV.test(p.sel)) out.serverHint.push('-' + p.cls + ' ' + p.sel);
    }
    const LIC = /(licen|activ|authoriz|unlock|premium|paywall|entitle|keymanager|keyview|keyui|serial|trial|vip)/i;
    const list = (planLike || []).filter((p) => p && p.kind !== 'raw');
    let lc = 0;
    for (const p of list) if (p && p.cls && LIC.test(p.cls)) lc++;
    out.licenseRatio = list.length ? Math.round((lc / list.length) * 100) : 0;
    out.classesPatched = Array.from(new Set(list.map((p) => p.cls).filter(Boolean)));
    return out;
  }

  const API = {
    KIND_LABEL, buildPatch, decodePatch, loadSlices, looksLikeMachO, parseClasses,
    licenseScore, autoPlan, guessKind, findMethod, applyPlan,
    injectDylibLoad, listLoadDylibs, renamePlist, parseBplist, xmlPlistDoc,
    signMachOAdHoc, verifyAdHocSignature, codeSigInfo,
    zipList, readEntry, readPrefix, entryDataOffset, writeZip, writeZipToBlob,
    makeReader, crc32, deflateToBlob, isBinaryCandidate, candidateRank,
    detectAppName, findMainBinary, listCandidates, buildItems,
    verifyZip, verifyItemStream, auditCrashRisk, diagnosePlan,
    getterShape, blindPlan, selectorStats, checkInjection,
    antiDetectPlan, buildAntiTargets, ANTI_RULES,
    CPU_ARM64, CPU_ARM64_32, CPU_X86_64
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.ZP = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
