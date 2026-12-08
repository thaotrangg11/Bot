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
  const MOV_W0_5 = 0x528000A0;          // mov w0, #5
  const MOVZ_X0_7FF0 = 0xD28FFE00;      // movz x0, #0x7FF0, lsl #48  (bit của +inf)
  const FMOV_D0_X0 = 0x9E670000;        // fmov d0, x0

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

  /* kind 'gate' gọi block(YES). blockReg = số thứ tự đối số (1-based) của block.
     ObjC: x0=self, x1=_cmd, x2=arg1, x3=arg2 …  →  block ở arg k thì thanh ghi là x(k+1). */
  function gateCode(argIndex) {
    const reg = Math.max(2, Math.min(5, argIndex + 1));
    const cbz = 0xB4000000 | (5 << 5) | reg;        // cbz x{reg}, +20
    const ldr = 0xF9400800 | (reg << 5) | 9;        // ldr x9, [x{reg}, #16]
    const mov = 0xAA0003E0 | (reg << 16);           // mov x0, x{reg}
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
  const NOISE = /(delegate|aggregate|navigate|investigate|propagate|mitigate|gateway|label|button|view|image|layer|icon|count|title|font|color|colour|frame|height|width|index|string|cell|badge|timestamp|notification)/i;

  /* Tách tên thành từ: 'MGProWebLicense' -> [mg,pro,web,license]
     để 'keyboardWillShow' không bị tính là 'key' như kiểu so khớp chuỗi con. */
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

  /* Từ khoá nhận biết hàm UI — patch mấy hàm này vô nghĩa và dễ làm hỏng giao diện */
  const UI_NOISE = /^(button|view|label|cell|image|icon|layer|font|color|colour|frame|width|height|index|count|badge|notification|title|text|field|table|collection|scroll|webview|tap|tapped|drag|gesture|animation|animate|layout|constraint|storyboard|nib|xib)$/;

  function argCount(sel) { return (sel.match(/:/g) || []).length; }
  /* tiền tố predicate phải là MỘT từ riêng: isUnlocked ✓ · cancelAutoDismissTimer ✗ */
  const PRED_SET = new Set(['is', 'has', 'can', 'should', 'was', 'needs', 'need', 'allows', 'allow', 'does', 'did', 'will', 'supports', 'contains', 'match']);
  /* chỉ coi là 'gate' khi tên hàm nói rõ là cổng kiểm tra — không đụng hàm mạng/ callback chung */
  const SAFE_GATE = /(gate|withunlocked|unlock|requirelicense|checklicense|verifylicense|validatepurchase|licensegate)/i;

  /* ================= BỘ LUẬT CRACK (đã đối chiếu bản crack thật) =================
     Cờ mở khoá: trả YES. Đây là 3 hàm mà bản crack thật của bạn sửa (authorized /
     isUnlocked / gateWithUnlocked:) nên luôn được ưu tiên tuyệt đối. */
  const BOOL_YES = /^(authorized|authorised|isunlocked|unlocked|islicensed|licensed|isactivated|activated|isregistered|isvalid|ispaid|ispurchased|haslicense|islifetime|ispermanent|allowaccess)$/i;
  /* Cờ chặn / hết hạn: trả NO */
  const DENY_YES = /^(keyexpired|isexpired|hasexpired|isblocked|islocked|isrevoked|licensemissing|needskey|needslicense|needsregistration|requireskey|requirelicense|showskeyform|shouldshowkeyform)$/i;
  /* Cổng xác thực nhận block: PHẢI gọi block(YES) — chỉ return 1 là completion không
     bao giờ chạy → menu không mở (đây chính là lỗi bản trước). */
  const GATE_SEL = /(^gate|gatewith|withunlocked|unlockwith|verifywith|authorizewith)/i;
  /* Hàm UI hỏi key: chặn hẳn để không bao giờ hiện hộp thoại nhập key */
  const UI_KILL = /^(showloginform.*|showexpiredform.*|showkeyform.*|presentactivationui.*|openactivationpage.*|showactivation.*|promptforkey.*|requestkey.*|showlicenseprompt.*)$/i;
  const UI_KILL_CLS = /(status|login|licen|activ|key|unlock|auth)/i;
  /* Tuyệt đối không patch: setter, cờ "đang xử lý/đang hiện", cờ "có yêu cầu chờ duyệt"
     (bật YES mấy cái này làm app tưởng đang chờ duyệt → hiện form nhập key) */
  const NEVER_TOUCH = /^(has\w*request|is\w*inprogress|isinprogress|isshowing|isloading|isbusy|isenabled|ishidden|isfirstresponder|isselected|ishighlighted|isvisible)$/i;

  /* Chọn hàm tự động — không cần người dùng hiểu gì.
     Nguyên tắc an toàn:
     - chỉ patch hàm trả BOOL (predicate is/has/can…) hoặc hàm void nhận block (gọi block(YES))
     - KHÔNG patch getter trả object (licenseExpiresAt…) → trả con trỏ 0x1 = crash
     - KHÔNG patch setter ở chế độ thường */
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
    /* ===== BỘ LUẬT v7: state / hạn license =====
       App dùng SDK kiểu LQNew / MGProWeb đọc thẳng BIẾN state để quyết định có hiện
       form nhập key hay không: state == 1 hoặc 5 mới coi là đã kích hoạt.
       Chỉ vá mỗi "authorized" là KHÔNG đủ (đây đúng là lỗi bản cũ) → phải ép luôn
       getter state về 5, và ép hạn license về +inf để không bị coi là hết hạn. */
    const LICENSE_CLS = /(licen[cs]|activ|authoriz|auth$|unlock|premium|paywall|entitle|keymanager|keyview|keyui)/i;
    /* Class của SDK bên thứ ba (thanh toán, analytics, crash, ads) — tên hàm nghe như
       license ("authorized", "isValid", "isPaid") nhưng KHÔNG phải license của app.
       Bản v8 vá đúng mấy class này nên báo "vá trượt" — chặn ngay từ đây. */
    const JUNK_CLS = /(^APM|AFSDK|BTPayment|^BT[A-Z]|MPMSP|MPaaS|AWSCore|AWSS3|AWSCognito|FBSDK|Firebase|GADBanner|CrashSight|IJKMedia|Bugly|Weex|RCTBridge|SDWebImage|GoogleToolbox|Protobuf|TTAd|BUAd|GDT|UMeng|Sensors|AppsFlyer|Adjust|Branch|DataDome|PixUI|Centauri|MNA|MSDK|GSDK|INTSDK)/i;
    const STATE_SEL = /^(state|storedstate|licensestate|licensestatus|activationstate|authstate|authstatus|keystate|currentlicensestate)$/i;
    const DEADLINE_SEL = /^(verifieddeadline|licensedeadline|licenceDeadline|authorizationdeadline|expiryinterval|expiresinterval|licensetimeinterval)$/i;
    const DEADLINE_SEL_FIX = /^(verifieddeadline|licensedeadline|licencedeadline|expiryinterval|expiresinterval|licensetimeinterval)$/i;

    for (const { cls } of scored) {
      const cands = [];
      const hasFlag = cls.methods.some((m) => BOOL_YES.test(m.sel) || EXACT_BOOL.test(m.sel));
      const licenseCls = LICENSE_CLS.test(cls.name);
      const strongSel = cls.methods.filter((m) => BOOL_YES.test(m.sel) || GATE_SEL.test(m.sel) ||
        STATE_SEL.test(m.sel) || UI_KILL.test(m.sel)).length;
      /* Chỉ đụng vào class có dấu hiệu license thật: tên class license, hoặc ≥2 hàm
         xác thực. Không có bằng chứng thì bỏ, thà báo "không vá được" còn hơn xuất
         file vá trượt mà vẫn ghi "xong". */
      if (!licenseCls && !strong && strongSel < 2) continue;
      if (JUNK_CLS.test(cls.name) && !licenseCls) continue;
      for (const m of cls.methods) {
        const sel = m.sel;
        const l = sel.toLowerCase();
        const mt = tokens(sel);
        if (mt.some((t) => UI_NOISE.test(t))) continue;          // hàm giao diện → bỏ
        const n = argCount(sel);
        const isGetter = n === 0;
        const isSetter = n === 1 && /^set[A-Z]/.test(sel);
        const predicate = PRED_SET.has((mt[0] || '').toLowerCase());
        let kind = null, weight = 0, why = '';

        if (isGetter && hasFlag && licenseCls && STATE_SEL.test(sel)) {
          kind = 'ret5'; weight = 99;                             // state → 5 (đã kích hoạt)
          why = 'biến state quyết định hiện form nhập key → ép 5';
        } else if (isGetter && hasFlag && DEADLINE_SEL_FIX.test(sel)) {
          kind = 'dinf'; weight = 97;                             // hạn license → vô hạn
          why = 'hạn license → +inf (không bao giờ hết hạn)';
        } else if (UI_KILL.test(sel) && UI_KILL_CLS.test(cls.name)) {
          kind = 'void'; weight = 99;                             // chặn hộp thoại nhập key hiện ra
          why = 'hàm hiện form nhập key → chặn (void)';
        } else if (NEVER_TOUCH.test(sel)) {
          continue;                                               // cờ trạng thái nội bộ → không đụng
        } else if (isGetter && DENY_YES.test(sel)) {
          kind = 'ret0'; weight = 94;                             // keyExpired / needsKey… → NO
          why = 'cờ hết hạn / cần key → trả NO';
        } else if (isGetter && BOOL_YES.test(sel)) {
          kind = 'bool'; weight = 100;                            // authorized / isUnlocked → YES
          why = 'cờ cấp phép → trả YES';
        } else if (!isSetter && n >= 1 && n <= 3 && GATE_SEL.test(sel)) {
          kind = 'gate'; weight = 98;                             // gateWithUnlocked:(block) → block(YES)
          why = 'cổng xác thực nhận block → gọi block(YES)';
        } else if (isGetter && strong && predicate && mt.some((t) => METH_WORDS[t] >= 4)) {
          kind = 'bool'; weight = 60;                             // cờ phụ → chỉ ở chế độ mạnh
          why = 'cờ phụ trong class license → trả YES';
        } else {
          continue;                                               // còn lại: không đụng (tránh crash)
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

  /* ------------------------------------------------------------------ patch */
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

  /* --------------------------------------------------- blind (vá liều) mode
     Dùng khi tên hàm bị xoá/mã hoá (selector toàn số: "0","1","2"…) và class
     vẫn còn tên kiểu gate/license. Không đọc được type encoding thì đoán bằng
     HÌNH DẠNG CODE: hàm ngắn (≤8 lệnh), không gọi hàm, kết thúc bằng RET
     => getter trả cờ. Vá thành "mov w0,#1; ret". Rủi ro: có thể văng app. */
  const BLIND_GATE = /gate|licen|activ|unlock|premium|purchase|receipt|entitle|subscri|vip|cheat|serial|register|auth/i;

  function getterShape(sl, va) {
    if (!va) return 0;
    let n = 0;
    for (let i = 0; i < 10; i++) {
      const w = sl.u32at(va + i * 4);
      if (w === null) return 0;
      const x = w >>> 0;
      if (x === 0xD65F03C0 || (x & 0xFFFFFC1F) === 0xD65F0000) return n + 1;  // ret
      if ((x >>> 26) === 0x25 || (x >>> 26) === 0x05) return 0;               // B/BL: không phải getter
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

  /* Vá liều (blind): tên hàm bị mã hoá thì phải đoán. Đoán có luật, không bừa:
     - chỉ xét class tên kiểu gate/key/licen/menu (BLIND_GATE)
     - bỏ class rác: crash/log/net/http/payment/analytics/time/orientation…
     - ưu tiên class có NHIỀU selector toàn số (dấu hiệu packer giấu tên hàm của mod menu)
     - chỉ vá hàm getter ngắn (2..14 lệnh), bỏ setter/init/dealloc */
  const BLIND_NOISE = /(crash|report|log|analytics|apm|net|http|url|websocket|socket|payment|pay|billing|receipt|sdk|ads?|track|metric|orientation|interface|device|screen|date|time|uuid|util|helper|test|debug)/i;
  /* selector đọc được = chuỗi ASCII hợp lệ; packer hay để lại rác 3-4 byte */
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
  /* Selector hệ thống: vá vào là hỏng object (construct/destruct/init/dealloc).
     .cxx_construct từng bị chọn nhầm làm hỏng app — chặn tuyệt đối. */
  const BLIND_BANNED = /^(\.cxx_construct|\.cxx_destruct|dealloc|init|initialize|load|awake|copy|mutableCopy|alloc|new|retain|release|autorelease|description|isEqual:|hash|class|self|zone)$/;

  function blindPlan(sl, classes, limit) {
    const cap = limit || 8;
    const ranked = [];
    for (const c of classes) {
      if (!c || BLIND_NOISE.test(c.name)) continue;
      /* tên class phải chứa "gate"/"key"/"licen"… như MỘT TỪ, không phải mảnh của từ khác
         (GGDelegateObserver chứa "deleGATe" → từng bị chọn nhầm) */
      if (!BLIND_GATE.test(c.name) || /(delegate|observer|navigat|aggregat|investigat|propagat|mitigat|gateway)/i.test(c.name)) continue;
      const st = blindScore(c);
      if (!st.num) continue;                       // class không có selector số → không phải kiểu packer
      ranked.push({ c: c, st: st });
    }
    ranked.sort((a, b) => b.st.sc - a.st.sc || b.st.num - a.st.num);
    const out = [];
    for (const r of ranked) {
      for (const m of r.c.methods) {
        if (BLIND_BANNED.test(m.sel)) continue;
        const read = selReadable(m.sel);
        if (read && !/^\d+$/.test(m.sel)) continue;  // tên đọc được mà không phải số → để luật thường lo
        const nArgs = read ? (m.sel.match(/:/g) || []).length : 0;
        if (nArgs > 1) continue;                   // getter 0 đối số / setter 1 đối số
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

  /* ============================================== ANTI-DETECT (v9) =========
     Hàm "phát hiện môi trường": máy jailbreak / app bị ký lại / có debugger /
     binary bị sửa / bị hook. Đây KHÔNG phải license — nhưng sau khi ký lại
     (ESign / Sideloadly / TrollStore) chính mấy hàm này làm app thoát ngay hoặc
     chặn đăng nhập. Vá = trả "không phát hiện" (false).
     Bộ luật để hẹp có chủ đích: chỉ tên hàm nói rõ ràng, không đụng setter,
     không đụng isProxy của NSProxy (sửa là văng app). */
  const ANTI_RULES = [
    {
      cat: 'jailbreak', label: 'jailbreak',
      re: /^(checkjailbreak|checkjailbreakpreventhook|isjailbreak|isjailbroken|isdevicejailbroken|jailbroken|isjailbreakpreventhook|isjailbrokenwithskipadvancedjailbreakvalidation|isdevicejailbrokenwithskipadvancedjailbreakvalidation|hascydia|hasfrida|hassubstrate|detectjailbreak|isroothidden|isrooted)$/i
    },
    {
      cat: 'resign', label: 'chữ ký / mobileprovision',
      re: /^(hasembeddedmobileprovision|hasprovisioningprofile|hasembeddedprofile|isresigned|checkmobileprovision|hasmobileprovision)$/i
    },
    {
      cat: 'debug', label: 'debugger',
      re: /^(isdebuggerattached|isbeingdebugged|isdebuggerconnected|ptraceattached|isdebugmodeenabled)$/i
    },
    {
      cat: 'integrity', label: 'toàn vẹn binary',
      re: /^(isintegrityenabled|istampered|isbinarymodified|verifybinaryintegrity|checkintegrity|isbinarytampered)$/i
    },
    {
      cat: 'hook', label: 'hook / tweak',
      re: /^(ishooked|hashookedmodules|istweaked|detecthook|isinjected|hasinjection)$/i
    }
  ];
  /* Tuyệt đối không đụng: setter, proxy nền của ObjC, hàm cấu hình chung */
  const ANTI_NEVER = /^(set[A-Z]|isproxy$|description$|hash$)/;
  const ANTI_JUNK_CLS = /(weakproxy|nsproxy|^_YY.*Proxy$)/i;

  /** Quét class ObjC → danh sách điểm phát hiện môi trường có thể vá. */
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
        const nArgs = argCount(sel);
        if (nArgs > 1) continue;                 /* chỉ getter hoặc 1 tham số */
        out.push({
          cls: c.name, sel: sel, imp: m.imp, kind: 'ret0', blockArg: 1,
          cat: rule.cat, label: rule.label,
          why: 'chặn phát hiện ' + rule.label + ' → luôn trả "không phát hiện"'
        });
      }
    }
    return out;
  }

  /** Gom kế hoạch anti-detect của nhiều binary thành mảng target dùng chung với applyPlan. */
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

  /* Đọc đầy đủ load command của TỪNG slice (thin hoặc fat). Dùng cho cả patch lẫn
     bước kiểm tra trước khi nhúng dylib. */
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

  /* Thêm LC_LOAD_DYLIB vào binary chính — dùng chỗ trống trong header.
     Fat binary: phải nhúng vào TỪNG slice, thiếu slice nào slice đó không nạp dylib. */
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
        return {
          ok: false,
          reason: 'header không đủ chỗ ở slice 0x' + s.cputype.toString(16) + ' (cần ' + cmdsize + ' byte, còn ' + free + ')'
        };
      }
      if (free < freeMin) freeMin = free;
      const lc = new Uint8Array(cmdsize);
      w32(lc, 0, LC_LOAD_DYLIB);
      w32(lc, 4, cmdsize);
      w32(lc, 8, 24);          // name offset
      w32(lc, 12, 2);          // timestamp
      w32(lc, 16, 0x10000);    // current version
      w32(lc, 20, 0x10000);    // compat version
      lc.set(nameBuf, 24);

      bytes.set(lc, s.hdrEnd);
      w32(bytes, s.base + 16, s.ncmds + 1);
      w32(bytes, s.base + 20, u32(bytes, s.base + 20) + cmdsize);
      done.push(s.hdrEnd);
    }
    return { ok: true, offset: done[0], size: cmdsize, free: freeMin, slices: done.length, spots: done.map((o) => ({ off: o, len: cmdsize })) };
  }

  /* ================= KÝ AD-HOC CHO MACH-O (giống ldid -S) =================
     Mọi binary trong app iOS đều phải có LC_CODE_SIGNATURE. Dylib tự dựng bằng tay
     thì không có chữ ký → bước ký lại trên máy (ESign / Sideloadly / dịch vụ ký)
     chết giữa đường → cài ra báo "Tệp ứng dụng có lỗi". Hàm này gắn CodeDirectory
     SHA-256 + SuperBlob đúng chuẩn Apple (cờ CS_ADHOC). */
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

  /** Ký ad-hoc. Trả { ok, bytes, size, pages, already } */
  async function signMachOAdHoc(bytes, ident) {
    const b = bytes.slice();
    let slices = [];
    try { slices = parseMachoSlices(b); } catch (e) { return { ok: false, reason: e.message }; }
    if (!slices.length) return { ok: false, reason: 'không phải Mach-O 64-bit' };
    if (slices.length !== 1 || slices[0].base !== 0) return { ok: false, reason: 'fat binary — chưa hỗ trợ' };
    let s = slices[0];
    let base = b;
    let haveSigCmd = false;
    if (s.hasSig) {
      /* Đã có chữ ký cũ: byte trong dylib vừa bị sửa (URL / thời gian / chế độ) nên chữ ký cũ vô hiệu.
         Cắt blob cũ rồi ký lại — dùng lại đúng lệnh LC_CODE_SIGNATURE đã có, không thêm lệnh mới. */
      if (s.sigCmdAt && s.sigDataoff > 0 && s.sigDataoff <= base.length) {
        base = base.subarray(0, s.sigDataoff);
        haveSigCmd = true;
        s = parseMachoSlices(base)[0];
      } else {
        return { ok: true, bytes: b, already: true, pages: 0, size: 0 };
      }
    }

    const LC_SIG = 16;
    const PAD = 0x4000;             /* chừa 16KB sau blob để tool ký lại trên máy còn chỗ */
    const free = (s.firstSec === Infinity ? s.hdrEnd + 4096 : s.firstSec) - s.hdrEnd;
    if (!haveSigCmd && free < LC_SIG) return { ok: false, reason: 'header không đủ chỗ cho LC_CODE_SIGNATURE (' + free + ' byte)' };

    const rawId = TE.encode(String(ident || 'dylib').slice(0, 60) + '\0');
    /* tên định danh đệm 0 đến mốc 4 byte: mảng hash phải bắt đầu ở offset chia hết cho 4 (như codesign của Apple) */
    const id = new Uint8Array(Math.ceil(rawId.length / 4) * 4);
    id.set(rawId);
    const PAGE = 4096;
    const dataoff = align(base.length, PAGE);   /* ranh giới trang: trang cuối luôn đủ 4096 byte */
    const nCode = Math.ceil(dataoff / PAGE);
    const hashStart = 88 + id.length;   /* = hashOffset: vị trí BẮT ĐẦU mảng hash, không phải vị trí kết thúc */
    const CD_LEN = hashStart + nCode * 32;
    const sbLen = align(20 + CD_LEN, 16);

    const out = new Uint8Array(dataoff + sbLen + PAD);
    out.set(base, 0);

    /* 1) LC_CODE_SIGNATURE: ghi đè lệnh cũ, hoặc thêm mới vào chỗ trống header */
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

    /* 2) sửa segment cho chuẩn: __TEXT dài đúng bội số trang, __LINKEDIT phủ luôn chữ ký */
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

    /* 3) CodeDirectory: SHA-256 từng trang */
    const cd = new Uint8Array(CD_LEN);
    w32be(cd, 0, 0xfade0c02);
    w32be(cd, 4, CD_LEN);
    w32be(cd, 8, 0x20400);
    w32be(cd, 12, 2);               /* CS_ADHOC */
    w32be(cd, 16, hashStart);       /* hashOffset: bắt đầu mảng hash */
    w32be(cd, 20, 88);
    w32be(cd, 24, 0);               /* nSpecialSlots */
    w32be(cd, 28, nCode);
    w32be(cd, 32, dataoff);         /* codeLimit */
    cd[36] = 32; cd[37] = 2; cd[38] = 0; cd[39] = 12;
    cd.set(id, 88);
    const hashBase = hashStart;
    for (let i = 0; i < nCode; i++) {
      const a = i * PAGE;
      let blk = out.subarray(a, Math.min(a + PAGE, dataoff));
      if (blk.length < PAGE) {           /* Apple băm ĐỦ 1 trang, trang cuối đệm 0 — thiếu bước này là chữ ký sai */
        const pad = new Uint8Array(PAGE); pad.set(blk); blk = pad;
      }
      const h = await sha256Bytes(blk);
      cd.set(h, hashBase + i * 32);
    }

    /* 4) SuperBlob */
    const sb = new Uint8Array(sbLen);
    w32be(sb, 0, 0xfade0cc0);
    w32be(sb, 4, sbLen);
    w32be(sb, 8, 1);
    w32be(sb, 12, 0);               /* CSSLOT_CODEDIRECTORY */
    w32be(sb, 16, 20);
    sb.set(cd, 20);
    out.set(sb, dataoff);

    return { ok: true, bytes: out, size: sbLen, pages: nCode, codeLimit: dataoff };
  }

  /** Kiểm tra chữ ký: có LC_CODE_SIGNATURE + hash từng trang còn khớp không */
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
    const cdOff = rd32be(sb, 16);
    const cd = sb.subarray(cdOff);
    if (rd32be(cd, 0) !== 0xfade0c02) return { ok: false, reason: 'CodeDirectory hỏng' };
    const nCode = rd32be(cd, 28), hashBase = rd32be(cd, 16), limit = rd32be(cd, 32);
    /* chặn CodeDirectory khai báo sai chỗ: hashOffset phải nằm trong blob và đủ chỗ cho nCode trang */
    const cdLen = rd32be(cd, 4);
    if (hashBase < 88 || hashBase + nCode * 32 > cdLen) {
      return { ok: false, reason: 'hashOffset sai (' + hashBase + ' + ' + nCode + '×32 > ' + cdLen + ')', pages: nCode, bad: nCode };
    }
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

  /* ================= KIỂM TRA TRƯỚC KHI NHÚNG DYLIB =================
     Trả lời câu "nhúng dylib vào có văng app không" bằng dữ kiện trong binary,
     không phải phỏng đoán: chỗ trống header, __RESTRICT, mã hoá, kiến trúc,
     platform/minOS, thư viện phụ thuộc, chống sửa, ký. */
  function checkInjection(mainBytes, dylibBytes, injectPath) {
    const items = [];
    const add = (k, m) => items.push({ k: k, m: m });
    let fatal = 0, warns = 0;

    let mains = [], dyl = [];
    try { mains = parseMachoSlices(mainBytes); } catch (e) { add('err', 'không đọc được binary chính: ' + e.message); fatal++; }
    try { dyl = parseMachoSlices(dylibBytes); } catch (e) { add('err', 'dylib hỏng: ' + e.message); fatal++; }
    if (!mains.length && !fatal) { add('err', 'binary chính không phải Mach-O 64-bit → không nhúng được'); fatal++; }
    if (!dyl.length && !fatal) { add('err', 'dylib không phải Mach-O 64-bit'); fatal++; }

    if (mains.length) {
      /* 1. chỗ trống trong header */
      const cmdsize = align(24 + TE.encode(injectPath + '\0').length, 8);
      let minFree = Infinity;
      for (const s of mains) {
        const free = (s.firstSec === Infinity ? s.hdrEnd + 4096 : s.firstSec) - s.hdrEnd;
        if (free < minFree) minFree = free;
      }
      if (minFree < cmdsize) {
        add('err', 'header không đủ chỗ nhúng (' + minFree + '/' + cmdsize + ' byte) → phải dời __TEXT, dễ văng');
        fatal++;
      } else {
        add('ok', 'header còn ' + minFree + ' byte trống (cần ' + cmdsize + ') → nhúng không dời code');
      }

      /* 2. __RESTRICT */
      if (mains.some((s) => s.restrict)) {
        add('err', '__RESTRICT: iOS chỉ nạp dylib hệ thống → dylib ngoài KHÔNG được nạp (app chạy nhưng không có quảng cáo)');
        fatal++;
      } else add('ok', 'không có __RESTRICT');

      /* 3. mã hoá */
      if (mains.some((s) => s.hasCrypt && s.cryptid !== 0)) {
        add('err', 'binary CHƯA giải mã (cryptid≠0) → vá/nhúng đều vô nghĩa, cài lên văng ngay');
        fatal++;
      } else add('ok', 'binary đã giải mã (cryptid=0)');

      /* 4. kiến trúc */
      const mset = mains.map((s) => s.cputype);
      const dset = dyl.length ? dyl.map((s) => s.cputype) : [];
      if (dset.length) {
        const miss = mset.filter((c) => dset.indexOf(c) < 0);
        if (miss.length === mset.length) {
          add('err', 'lệch kiến trúc: app 0x' + mset[0].toString(16) + ' · dylib 0x' + dset[0].toString(16) + ' → không nạp trên máy');
          fatal++;
        } else if (miss.length) {
          add('warn', 'dylib thiếu slice 0x' + miss.map((c) => c.toString(16)).join(',0x') + ' → chỉ máy còn lại mới nạp');
          warns++;
        } else add('ok', 'kiến trúc khớp (' + (mset.length > 1 ? mset.length + ' slice' : 'arm64') + ')');
      }

      /* 5. dylib build cho nền nào */
      for (const s of dyl) {
        if (s.platform === 1) { add('err', 'dylib build cho macOS → iOS không nạp'); fatal++; }
        else if (s.platform === 7) { add('err', 'dylib build cho iOS Simulator → máy thật không nạp'); fatal++; }
        else if (s.platform === 2) add('ok', 'dylib build cho iOS ' + (s.minos || '?') + ' · SDK ' + (s.sdk || '?'));
        else if (s.platform === -1) { add('warn', 'dylib không khai platform → đoán theo minOS'); warns++; }
      }
      if (dyl.some((s) => s.hasCrypt && s.cryptid !== 0)) { add('err', 'dylib bị mã hoá → không chạy được'); fatal++; }

      /* 6. minOS */
      const dv = dyl.map((s) => s.minos).filter(Boolean).sort(cmpVer).pop();
      const mv = mains.map((s) => s.minos).filter(Boolean).sort(cmpVer).pop();
      if (dv && mv && cmpVer(dv, mv) > 0) {
        add('warn', 'dylib đòi iOS ' + dv + ' > app ' + mv + ' → máy iOS cũ có thể không nạp');
        warns++;
      } else if (dv && mv) add('ok', 'minOS dylib ' + dv + ' ≤ app ' + mv);

      /* 7. phụ thuộc trong dylib */
      const deps = [];
      dyl.forEach((s) => s.deps.forEach((d) => deps.push(d)));
      const hard = deps.filter((d) => !/^\/usr\/lib\/|^\/System\//.test(d));
      if (hard.length) {
        add('warn', 'dylib cần thêm: ' + hard.join(', ') + ' → phải có sẵn trong app, thiếu là văng khi nạp');
        warns++;
      } else add('ok', 'dylib chỉ dùng lib hệ thống → không cần thêm file');

      /* 8. chống sửa / ký */
      if (mains.some((s) => s.integ)) {
        add('warn', 'app có section tự kiểm tra toàn vẹn (__intseal/__integrity) → sửa xong có thể bị chặn lúc chạy');
        warns++;
      }
      if (mains.some((s) => s.hasSig)) {
        add('info', 'sau khi nhúng phải KÝ LẠI (Sideloadly / Esign / TrollStore) — không ký là văng, không liên quan dylib');
      }
      if (mains.some((s) => s.deps.indexOf(injectPath) >= 0)) {
        add('warn', 'binary đã có lệnh nạp cho dylib này → không thêm lần 2 (nạp trùng cũng văng)');
        warns++;
      }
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
      if (cmd === LC_LOAD_DYLIB || cmd === 0x18 || cmd === 0x1f) {
        const no = u32(bytes, p + 8);
        out.push(cstrBuf(bytes, p + no, sz - no));
      }
      p += sz;
    }
    return out;
  }

  /* ==================================================================== ZIP */
  function makeReader(read, size, readBlob) {
    return {
      size: size,
      read: read,
      readBlob: readBlob || (async (a, b) => new Blob([await read(a, b)]))
    };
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
    let total = u16(tail, eocd + 10);
    let cdSize = u32(tail, eocd + 12);
    let cdOff = u32(tail, eocd + 16);

    if (eocd >= 20 && u32(tail, eocd - 20) === 0x07064b50) {
      const z64Off = u64(tail, eocd - 20 + 8);
      const z = await reader.read(z64Off, z64Off + 56);
      if (z.length >= 56 && u32(z, 0) === 0x06064b50) {
        total = u64(z, 32); cdSize = u64(z, 40); cdOff = u64(z, 48);
      }
    }
    if (cdOff + cdSize > size) throw new Error('central directory hỏng');

    const cd = await reader.read(cdOff, cdOff + cdSize);
    const entries = [];
    let p = 0;
    for (let i = 0; i < total; i++) {
      if (p + 46 > cd.length || u32(cd, p) !== 0x02014b50) break;
      const flags = u16(cd, p + 8);
      const method = u16(cd, p + 10);
      const mtime = u16(cd, p + 12);
      const mdate = u16(cd, p + 14);
      const crc = u32(cd, p + 16);
      let csize = u32(cd, p + 20);
      let usize = u32(cd, p + 24);
      const nameLen = u16(cd, p + 28);
      const extraLen = u16(cd, p + 30);
      const cmtLen = u16(cd, p + 32);
      const extAttr = u32(cd, p + 38);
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

  /* Giải nén vào buffer cấp trước — tránh cấp phát 2 lần 130MB */
  async function readEntry(reader, e, onProgress) {
    const off = await entryDataOffset(reader, e);
    const blob = await reader.readBlob(off, off + e.csize);
    if (e.method === 0) return new Uint8Array(await blob.arrayBuffer());
    if (e.method !== 8) throw new Error('nén kiểu ' + e.method + ' không hỗ trợ');
    if (typeof DecompressionStream === 'undefined') throw new Error('trình duyệt quá cũ (cần Chrome 103+/Safari 16.4+)');
    const rd = blob.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const out = new Uint8Array(e.usize);
    let p = 0;
    while (true) {
      const { done, value } = await rd.read();
      if (done) break;
      if (p + value.length > out.length) throw new Error('kích thước giải nén không khớp');
      out.set(value, p);
      p += value.length;
      if (onProgress) onProgress(p / e.usize);
    }
    if (p !== e.usize) throw new Error('giải nén thiếu byte (' + p + '/' + e.usize + ')');
    return out;
  }

  /* Chỉ đọc N byte đầu — dùng để xem header mà không phải giải nén cả file */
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

  /* ------------------------------------------------------- ZIP item builder */
  function localHeader(item) {
    const h = new Uint8Array(30 + item.nameBytes.length);
    w32(h, 0, 0x04034b50);
    w16(h, 4, 20);
    w16(h, 6, item.flags & ~0x08);
    w16(h, 8, item.method);
    w16(h, 10, item.mtime);
    w16(h, 12, item.mdate);
    w32(h, 14, item.crc);
    w32(h, 18, item.csize);
    w32(h, 22, item.usize);
    w16(h, 26, item.nameBytes.length);
    w16(h, 28, 0);
    h.set(item.nameBytes, 30);
    return h;
  }

  function centralHeader(item, off) {
    const h = new Uint8Array(46 + item.nameBytes.length);
    w32(h, 0, 0x02014b50);
    w16(h, 4, 0x0314);   // made by Unix, zip 2.0 -> giữ được quyền file
    w16(h, 6, 20);
    w16(h, 8, item.flags & ~0x08);
    w16(h, 10, item.method);
    w16(h, 12, item.mtime);
    w16(h, 14, item.mdate);
    w32(h, 16, item.crc);
    w32(h, 20, item.csize);
    w32(h, 24, item.usize);
    w16(h, 28, item.nameBytes.length);
    w16(h, 30, 0);
    w16(h, 32, 0);
    w16(h, 34, 0);
    w16(h, 36, 0);
    w32(h, 38, item.extAttr);
    w32(h, 42, off);
    h.set(item.nameBytes, 46);
    return h;
  }

  function eocdRecord(count, cdSize, cdOff) {
    const b = new Uint8Array(22);
    w32(b, 0, 0x06054b50);
    w16(b, 8, count);
    w16(b, 10, count);
    w32(b, 12, cdSize);
    w32(b, 16, cdOff);
    return b;
  }

  /**
   * items: [{name, nameBytes, flags, method, mtime, mdate, crc, csize, usize, extAttr, data}]
   * data: Blob | Uint8Array (đã nén sẵn theo item.method)
   */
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
      cdParts.push(h);
      cdSize += h.length;
    }
    for (const h of cdParts) await sink(h);
    await sink(eocdRecord(items.length, cdSize, offset));
    return { size: offset + cdSize + 22 };
  }

  async function writeZipToBlob(items, onProgress) {
    const parts = [];
    const sink = async (x) => { parts.push(x); };
    await writeZip(items, sink, onProgress);
    return new Blob(parts, { type: 'application/octet-stream' });
  }

  /* ------------------------------------------------------------- candidates */
  const ENGINE_RE = /(UnityFramework|il2cpp|CrashSight|AWSCore|AWSS3|AWSCognito|IJKMedia|DataDome|anogs|anort|pixui|PixUI|videotexture|libRapidXml|BqCCS|NetTool|GoogleToolbox|FBSDK|Firebase|Promises|nanopb|Protobuf)/i;

  function isBinaryCandidate(e) {
    if (e.name.endsWith('/')) return false;
    if (!e.name.startsWith('Payload/')) return false;
    if (e.name.indexOf('/_CodeSignature/') >= 0) return false;
    const base = e.name.split('/').pop();
    if (!base) return false;
    const m = base.match(/\.([A-Za-z0-9]{1,8})$/);
    if (m && !/^dylib$/i.test(m[1])) return false;   // có đuôi file lạ → không phải binary
    if (e.usize < 4096) return false;
    return true;
  }

  // dấu hiệu mod-menu / license gate nằm ngay trong tên file
  const MENU_HINT = /(menu|modmenu|mod|hack|cheat|esp\b|aim|licen[cs]|key|premium|vip|unlock|crack|tweak|patcher?)/i;

  function candidateRank(e, appName) {
    const parts = e.name.split('/');
    const base = parts[parts.length - 1];
    if (parts.length === 3 && base === appName) return 0;                    // app chính
    if (/\/Frameworks\/[^/]+\.framework\/[^/]+$/.test(e.name)) {
      return ENGINE_RE.test(e.name) ? 3 : 1;                                  // framework của app
    }
    if (/\.dylib$/i.test(base)) return 2;
    return 2;
  }

  /**
   * Thứ tự quét. v4 xếp theo rank rồi size TĂNG dần → binary chính 0,1 MB được
   * xét trước và vì mọi điểm = 0 nên bị chọn, còn engine/ dylib lớn thì bị cắt
   * ở mốc 24 file. v5 đảo lại: tên gợi ý menu/license trước, rồi file lớn trước.
   */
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

  /* ============================================================ pipeline */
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
    const out = [];
    for (const e of entries) {
      if (!isBinaryCandidate(e)) continue;
      out.push({ e: e, rank: candidateRank(e, appName), order: orderKey(e, appName), size: e.usize });
    }
    // ưu tiên: tên gợi ý menu/license → dylib của app → app chính/khung lớn → engine
    out.sort((a, b) => b.order - a.order || b.size - a.size);

    const keep = [];
    for (const c of out) {
      if (keep.length >= 60) break;
      try {
        const head = await readPrefix(reader, c.e, 4096);
        if (!looksLikeMachO(head)) continue;
        keep.push(c);
      } catch (_) { /* skip */ }
    }
    if (hooks && hooks.detail) hooks.detail('Ứng viên Mach-O: ' + keep.length + ' file — quét hết, không cắt bớt');
    return keep;
  }

  /* tìm nhanh chuỗi ASCII trong mảng byte, không decode cả file */
  function indexOfAscii(bytes, needle, limit) {
    const n = needle.length;
    const end = Math.min(bytes.length, limit || bytes.length) - n;
    const c0 = needle.charCodeAt(0);
    for (let i = 0; i <= end; i++) {
      if (bytes[i] !== c0) continue;
      let j = 1;
      while (j < n && bytes[i + j] === needle.charCodeAt(j)) j++;
      if (j === n) return i;
    }
    return -1;
  }

  /** đọc 1 binary và rút ra mọi thứ cần để chấm điểm + chẩn đoán */
  function inspectBinary(bytes) {
    const slices = loadSlices(bytes);
    const classes = [];
    let encrypted = 0;
    let hasSwift = false;
    for (const sl of slices) {
      if (sl.hasCryptInfo && sl.cryptid) encrypted = sl.cryptid;
      try {
        if (sl.section('__swift5_types') || sl.section('__swift5_typeref') || sl.section('__swift5_fieldmd')) hasSwift = true;
      } catch (_) {}
      try { classes.push.apply(classes, parseClasses(sl)); } catch (_) {}
    }
    const wide = Math.min(bytes.length, 96 << 20);
    const il2cpp = indexOfAscii(bytes, 'il2cpp_init', wide) >= 0
      || indexOfAscii(bytes, 'global-metadata', Math.min(bytes.length, 16 << 20)) >= 0;
    return { slices: slices, classes: classes, encrypted: encrypted, swift: hasSwift, il2cpp: il2cpp };
  }

  /**
   * Tìm binary chứa license. Đọc theo thứ tự: file nhỏ / framework của app trước,
   * engine khổng lồ sau. Dừng ngay khi gặp class license rõ ràng.
   */
  async function scanForLicense(reader, entries, opts, hooks, budget) {
    const appName = detectAppName(entries);
    const cands = await listCandidates(reader, entries, appName, hooks);
    const maxFiles = opts.maxFiles || 40;
    const budgetBytes = budget || 1536 * 1048576;
    let spent = 0, best = null, bestScore = -1, scanned = 0;
    const hits = [], weak = [];
    const seen = [];
    const antiPool = [];                       /* điểm phát hiện môi trường (jailbreak/resign/...) */

    for (let i = 0; i < cands.length && scanned < maxFiles; i++) {
      const c = cands[i];
      if (spent + c.size > budgetBytes && scanned >= 6) {
        if (hooks && hooks.detail) hooks.detail('Dừng quét: đã đọc ' + (spent / 1048576 | 0) + ' MB (hạn mức), bỏ qua ' + (cands.length - i) + ' file nhỏ còn lại');
        break;
      }
      const short = c.e.name.replace(/^Payload\/[^/]+\//, '');
      if (hooks && hooks.detail) hooks.detail('Xét ' + short + ' · ' + (c.size / 1048576).toFixed(1) + ' MB');
      let bytes;
      try { bytes = await readEntry(reader, c.e); } catch (err) { continue; }
      spent += c.size; scanned++;
      if (!looksLikeMachO(bytes)) {
        if (hooks && hooks.detail) hooks.detail('  ⚠ không phải Mach-O (file khác hoặc đã bị cắt) — bỏ qua');
        continue;
      }

      let info;
      try { info = inspectBinary(bytes); }
      catch (e1) {
        if (hooks && hooks.detail) hooks.detail('  ⚠ đọc cấu trúc lỗi: ' + (e1 && e1.message ? e1.message : e1));
        continue;
      }
      seen.push({ name: short, classes: info.classes.length, encrypted: info.encrypted, swift: info.swift, il2cpp: info.il2cpp, size: c.size });

      if (info.encrypted) {
        if (hooks && hooks.detail) hooks.detail('  ⚠ bị mã hoá (cryptid=' + info.encrypted + ') — không đọc được, bỏ qua');
        continue;
      }
      const sc = licenseScore(info.classes);
      /* anti-detect: nhặt luôn điểm phát hiện môi trường trong binary này.
         Chỉ giữ kế hoạch (không giữ bytes) để không ngốn RAM với gói 500MB. */
      try {
        const ap = antiDetectPlan(info.classes);
        if (ap.length) {
          antiPool.push({ entry: c.e, size: c.size, plan: ap, classes: info.classes.length });
          if (hooks && hooks.detail) {
            hooks.detail('  · điểm phát hiện môi trường: ' + ap.length + ' hàm (' +
              Array.from(new Set(ap.map((x) => x.label))).join(', ') + ')');
          }
        }
      } catch (_) { /* bỏ qua */ }
      const pathBonus = MENU_HINT.test(c.e.name) ? 2 : 0;
      const total = sc.best + pathBonus;
      if (hooks && hooks.detail) {
        hooks.detail('  → ' + info.classes.length + ' class ObjC · điểm license ' + sc.best
          + (sc.bestName ? ' (' + sc.bestName + ')' : '') + (info.swift ? ' · Swift' : '') + (info.il2cpp ? ' · IL2CPP' : ''));
      }
      const hit = {
        entry: c.e, bytes: bytes, slices: info.slices, classes: info.classes,
        score: total, scoreName: sc.bestName, per: sc.per, size: c.size, pathHint: pathBonus > 0
      };
      // "trúng" khi có class license thật, hoặc file tên rõ ràng là menu/mod mà có class key/menu
      if (sc.best >= 6) hits.push(hit);
      else if ((pathBonus > 0 && sc.best >= 2) || sc.best >= 4) weak.push(hit);
      // chọn: điểm cao hơn, hoà thì file lớn hơn (launcher 0,1 MB không thể thắng game 129 MB)
      if (total > bestScore || (total === bestScore && best && c.size > best.size)) {
        best = hit; bestScore = total;
      }
      if (sc.best >= 12) break;                  // chắc chắn trúng → dừng sớm cho nhanh
    }

    hits.sort((a, b) => b.score - a.score || b.size - a.size);
    const diag = diagnose(entries, seen, scanned, cands.length);
    if (!best) throw new Error('Không tìm thấy binary Mach-O nào trong Payload/ để patch.');

    // Không có class license rõ ràng, nhưng có class tên menu/mod/key → vẫn thử, và nói rõ trong log
    if (!hits.length && weak.length) {
      weak.sort((a, b) => b.score - a.score || b.classes.length - a.classes.length || b.size - a.size);
      best = weak[0];
      best.hits = weak.slice(0, 3);
      best.weak = true;
      best.scanned = scanned;
      best.diag = diag;
      best.anti = antiPool;
      return best;
    }

    // nếu mọi thứ 0 điểm thì đừng chọn bừa: trả về kèm chẩn đoán rõ ràng
    if (!hits.length) {
      best.hits = []; best.scanned = scanned; best.diag = diag;
      best.anti = antiPool;
      best.reason = 'Đã quét ' + scanned + '/' + cands.length + ' binary nhưng không có class ObjC nào chứa license/key. ' + diag.text;
      return best;
    }
    best.hits = hits;
    best.weakHits = weak;                       // class gate/mod điểm thấp (3..5) vẫn là gate thật
    best.scanned = scanned;
    best.diag = diag;
    best.anti = antiPool;
    return best;
  }

  /** chẩn đoán khi quét trượt: nói đúng lý do thay vì "không tìm thấy" chung chung */
  /* ------------------------------------------------------ Unity / IL2CPP */
  function detectUnity(entries) {
    const md = entries.find((e) => /Data\/Managed\/Metadata\/global-metadata\.dat$/i.test(e.name))
      || entries.find((e) => /global-metadata\.dat$/i.test(e.name)) || null;
    const fw = entries.find((e) => /\/UnityFramework\.framework\/UnityFramework$/.test(e.name)) || null;
    const dlls = entries.filter((e) => /\/Data\/Managed\/[^/]+\.dll$/i.test(e.name));
    return { unity: !!(md || fw), meta: md, framework: fw, dlls: dlls };
  }

  const IL2CPP_KEYS = ['licen', 'activat', 'unlock', 'purchase', 'receipt', 'entitle', 'premium', 'productid', 'expire', 'subscription', 'trial'];

  /* Đọc global-metadata.dat của game Unity: license của game Unity nằm ở đây (C#),
     không phải ObjC. Quét để nói cho người dùng biết chính xác license nằm đâu,
     thay vì báo "không tìm thấy" chung chung. */
  async function scanIl2cppMeta(reader, entry, log) {
    const bytes = await readEntry(reader, entry);
    const arr = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) { const c = bytes[i]; arr[i] = (c >= 32 && c < 127) ? c : 0x20; }
    const s = TD.decode(arr);
    const low = s.toLowerCase();
    const counts = {};
    for (const k of IL2CPP_KEYS) {
      let idx = 0, n = 0;
      while ((idx = low.indexOf(k, idx)) >= 0) { n++; idx += k.length; }
      if (n) counts[k] = n;
    }
    const samples = [];
    const re = /[A-Za-z_][A-Za-z0-9_]{2,40}(?:licen|activat|unlock|purchase|entitle)[A-Za-z0-9_]{0,30}/gi;
    let m;
    while ((m = re.exec(s)) && samples.length < 10) {
      if (samples.indexOf(m[0]) < 0) samples.push(m[0]);
    }
    return { counts: counts, samples: samples, mb: Math.round(bytes.length / 1048576) };
  }

  /* Dựng lỗi UNITY kèm nội dung quét global-metadata.dat — dùng ở 2 chỗ:
     (1) gói Unity mà không có class license đủ mạnh, (2) gói Unity mà kế hoạch vá rỗng. */
  async function unityRefusal(entries, reader, log) {
    const u = detectUnity(entries);
    let meta = null;
    if (u.meta) {
      log('Gói là Unity/IL2CPP → license nằm trong code C#, đang quét global-metadata.dat…', 'warn');
      try { meta = await scanIl2cppMeta(reader, u.meta, log); } catch (e) { log('Không đọc được metadata: ' + e.message, 'warn'); }
    }
    const parts = [];
    parts.push('Gói này là game Unity (IL2CPP).');
    if (meta && Object.keys(meta.counts).length) {
      parts.push('Trong global-metadata.dat (' + meta.mb + 'MB) có chuỗi license: '
        + Object.keys(meta.counts).map((k) => k + '×' + meta.counts[k]).join(', ') + '.');
      if (meta.samples.length) parts.push('Tên hàm nghi license: ' + meta.samples.slice(0, 6).join(', ') + '.');
    } else if (u.meta) {
      parts.push('global-metadata.dat không lộ chuỗi license dạng đọc được (đã mã hoá tên).');
    } else {
      parts.push('Có UnityFramework nhưng không thấy global-metadata.dat.');
    }
    parts.push('License kiểu này chỉ sửa được trong code C# (dump IL2CPP) hoặc chặn lúc app chạy bằng Frida — vá ObjC chỉ ra vô nghĩa. Nên em dừng ở đây chứ không xuất file hỏng.');
    const err = new Error(parts.join(' '));
    err.code = 'UNITY';
    err.meta = meta;
    return err;
  }

  function diagnose(entries, seen, scanned, total) {
    const unityEntry = entries.some((e) => /global-metadata\.dat$|UnityFramework|il2cpp/i.test(e.name));
    const il2cpp = unityEntry || seen.some((s) => s.il2cpp);
    const swift = seen.filter((s) => s.swift).length;
    const enc = seen.filter((s) => s.encrypted).length;
    const cls = seen.reduce((a, b) => a + b.classes, 0);
    const lines = [];
    lines.push('Đã đọc ' + scanned + '/' + total + ' binary · tổng ' + cls + ' class ObjC'
      + (enc ? ' · ' + enc + ' binary bị mã hoá' : '') + '.');
    if (il2cpp) {
      lines.push('App này là Unity IL2CPP: code game nằm trong global-metadata.dat (C#→C++), không có class ObjC để patch.');
      lines.push('Cách xử lý cần dump IL2CPP (Il2CppDumper) rồi patch metadata/offset — bản web không làm được.');
    } else if (swift && !cls) {
      lines.push('Binary là Swift thuần (mangled name __Tf…), không có ObjC classlist để dò hàm.');
      lines.push('Muốn patch phải đọc __swift5_types + demangle rồi sửa function — ngoài phạm vi bản web.');
    } else if (!cls) {
      lines.push('Không binary nào có section __objc_classname (app có thể đã strip ObjC hoặc dùng engine khác).');
    }
    lines.push('Gợi ý: nếu license do server kiểm tra thì patch local chỉ mở được giao diện, không qua được xác thực.');
    return { text: lines.join(' '), unity: il2cpp, swift: swift, encrypted: enc, classes: cls, scanned: scanned, total: total };
  }

  /**
   * Toàn bộ quy trình: tìm → patch → (tuỳ chọn) nhúng dylib quảng cáo.
   * Trả về { replaced: Map, added: [...], report }
   */
  /* Chọn ảnh splash: ảnh người dùng (web đã nén JPEG) > ảnh mặc định trong dylib.
     Ảnh hỏng/quá nhỏ thì bỏ qua, dùng ảnh mặc định -> không bao giờ làm hỏng gói. */
  function pickSplashImage(img, defFn) {
    /* nhận JPEG (FF D8) và PNG (89 50 4E 47) — UIImage trong dylib đọc được cả hai */
    const ok = (b) => b && typeof b.length === 'number' && b.length > 1024 &&
      ((b[0] === 0xFF && b[1] === 0xD8) || (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47));
    if (ok(img)) return img instanceof Uint8Array ? img : new Uint8Array(img);
    if (typeof defFn === 'function') {
      try { const d = defFn(); if (d && d.length > 1024) return d; } catch (e) {}
    }
    return null;
  }

  /* Kiểm tra RIÊNG: nhúng dylib quảng cáo vào gói này có làm app văng / không nạp không?
     Trả lời được cả khi chưa vá license (dùng cho nút "kiểm tra trước khi cài"). */
  async function preflightDylib(reader, entries, opts) {
    opts = opts || {};
    const ad = opts.ad || {};
    const appName = detectAppName(entries);
    const mainBin = findMainBinary(entries, appName);
    if (!mainBin) throw new Error('Không thấy binary chính của app trong IPA này.');
    const sub = /\/Frameworks\//.test(mainBin.name) ? mainBin : null;
    const target = sub || mainBin;
    const bytes = await readEntry(reader, target);
    const built = (global.ADLIB && global.ADLIB.build)
      ? global.ADLIB.build(ad.url || 'https://t.me/miralji', ad.delay || 4500, ad.fit,
          { image: pickSplashImage(ad.img, global.ADLIB.defaultImage), unlock: ad.unlock, anti: ad.anti })
      : null;
    if (!built) throw new Error('không dựng được dylib để kiểm tra');
    const chk = checkInjection(bytes, built.bytes, built.path);
    chk.binary = target.name.split('/').pop();
    chk.dylib = built.name;
    chk.arch = built.arch || 'arm64';
    return chk;
  }

  /* =============== v21: TẦNG SÂU (ký hiệu / chuỗi / stub) ===============
     v20 chỉ vá được bảng hàm ObjC. Game Unity (IL2CPP), app Swift, app C++,
     app Flutter không có bảng đó → engine cũ in ra "không có license để bẻ".
     Tầng này đọc LC_SYMTAB (ký hiệu C/C++/Swift), section chuỗi (đường dẫn
     jailbreak, DYLD_*, frida…) và stub ptrace → vá được cả binary không ObjC. */

  /** chọn binary đáng quét tầng sâu: app chính, UnityFramework, framework an ninh, file lớn */
  function pickDeepTargets(entries, mainBin, found, targets) {
    const pri = new Map();
    const add = (e, p) => {
      if (!e || !e.name || e.name.endsWith('/')) return;
      if (!/^Payload\//.test(e.name) || /_CodeSignature/.test(e.name)) return;
      const cur = pri.get(e.name);
      if (cur === undefined || p < cur) pri.set(e.name, p);
    };
    if (mainBin) add(mainBin, 0);
    entries.forEach((e) => { if (/\/UnityFramework\.framework\/UnityFramework$/.test(e.name)) add(e, 0); });
    ((found && found.hits) || []).concat((found && found.weakHits) || []).forEach((h) => add(h.entry, 0));
    entries.forEach((e) => {
      if (!/^Payload\/[^/]+\.app\/Frameworks\/[^/]+\/[^/]+$/.test(e.name)) return;
      const base = e.name.split('/').pop();
      if (/cheat|hack|guard|shield|security|secur|protect|jailbr|tweak|hook|modmenu|licen|premium|vip|sign/i.test(base)) add(e, 1);
    });
    (targets || []).forEach((t) => add(t.entry, 0));
    const sizeOf = (n) => { const e = entries.find((x) => x.name === n); return e ? (e.usize || 0) : 0; };
    return Array.from(pri.entries())
      .map(([name, p]) => ({ name: name, p: p, size: sizeOf(name) }))
      .sort((a, b) => a.p - b.p || b.size - a.size);
  }

  async function runDeepLayers(reader, entries, mainBin, found, targets, applied, opts, log) {
    const out = { counts: { symbol: 0, string: 0, stub: 0 }, patches: [], targets: [], binaries: [], details: [] };
    const V = global.V21;
    if (!V || typeof V.plan !== 'function') {
      log('Module tầng sâu không có trong trang → bỏ qua bước này.', 'warn');
      return out;
    }
    const maxBins = opts.maxDeepBins || 6;
    const maxBytes = 340 * 1048576;
    const list = pickDeepTargets(entries, mainBin, found, targets)
      .filter((x) => x.size > 4096 && x.size <= maxBytes)
      .slice(0, maxBins);
    if (!list.length) { log('Không có binary nào phù hợp để quét tầng sâu.', 'warn'); return out; }

    const occ = new Map();                     /* vùng ObjC đã vá: không ghi đè */
    for (const a of applied) {
      if (!occ.has(a.binary)) occ.set(a.binary, []);
      occ.get(a.binary).push([a.off, a.off + (a.len || 4)]);
    }

    for (const it of list) {
      const e = entries.find((x) => x.name === it.name);
      if (!e) continue;
      let t = targets.find((x) => x.entry.name === it.name);
      let bytes = t && t.bytes ? t.bytes : null;
      if (!bytes) {
        try { bytes = await readEntry(reader, e); } catch (_) { continue; }
      }
      if (!bytes || !looksLikeMachO(bytes)) continue;
      let res;
      try { res = V.plan(bytes, { maxSym: opts.maxSym || 40 }); }
      catch (err) { log('  · ' + it.name.split('/').pop() + ': ' + err.message, 'warn'); continue; }
      if (!res || !res.patches || !res.patches.length) {
        log('  · ' + it.name.split('/').pop() + ': ' + (res.stats.syms || 0) + ' ký hiệu — không có điểm nào cần vá');
        continue;
      }
      const used = occ.get(it.name) || [];
      const keep = res.patches.filter((p) => !used.some((u) => p.off < u[1] && p.off + p.len > u[0]));
      if (!keep.length) continue;

      const short = it.name.split('/').pop();
      let n = 0;
      keep.forEach((p) => {
        const before = bytes.slice(p.off, p.off + p.len);
        bytes.set(p.want, p.off);
        const got = bytes.subarray(p.off, p.off + p.len);
        const okb = got.length === p.len && got.every((v, i) => v === p.want[i]);
        out.patches.push({
          cls: p.layer === 'symbol' ? 'C' : p.layer === 'string' ? 'STR' : 'ASM',
          sel: p.name, imp: p.off, off: p.off, kind: 'raw', len: p.len, want: p.want,
          blockArg: 0, binary: it.name, layer: p.layer, cat: p.cat,
          before: hexBytes(before, p.len), after: okb ? p.name : 'GHI LỖI'
        });
        if (!okb) return;
        n++;
        out.counts[p.layer] = (out.counts[p.layer] || 0) + 1;
        out.details.push({ layer: p.layer, name: p.name, why: p.why, binary: short });
        log('  ✔ ' + p.layer + ' ' + short + ' · ' + p.name + ' @0x' + p.off.toString(16) + ' · ' + p.why, 'ok');
      });
      if (!n) continue;
      if (!t) {
        t = { entry: e, bytes: bytes, slices: [], classes: [], score: 0, scoreName: 'v21', plan: [], size: e.usize || bytes.length };
        out.targets.push(t);
      }
      t.bytes = bytes;
      if (!t.plan || !t.plan.length) t.plan = [{ cls: 'v21', sel: 'deep' }];
      out.binaries.push(short);
    }
    return out;
  }

  async function autoPatch(reader, entries, opts, hooks) {
    opts = opts || {};
    const log = (m, k) => hooks && hooks.detail && hooks.detail(m, k);
    const step = (t, p) => hooks && hooks.step && hooks.step(t, p);

    step('Đọc cấu trúc IPA', 3);
    const appName = detectAppName(entries);
    const mainBin = findMainBinary(entries, appName);
    if (!appName) throw new Error('Không thấy Payload/*.app trong IPA này.');
    log('App: ' + appName + '.app · ' + entries.length + ' file');

    /* ---- v22: nhận diện anti-cheat của game online (để nói thật cái gì bẻ được) ---- */
    let antiCheat = null;
    try {
      if (typeof global.V22 !== 'undefined') antiCheat = global.V22.antiCheatOf(entries);
    } catch (_) { antiCheat = null; }
    if (antiCheat && antiCheat.found.length) {
      log('Gói có lớp bảo vệ: ' + antiCheat.found.map((x) => x.name).join(' · '), 'warn');
      log('    → đây là game online: nội dung (skin, tướng, kim cương) nằm trên server, trong file không có gì để bẻ.', 'dim');
    }

    step('Tìm binary chứa license', 10);
    const found = await scanForLicense(reader, entries, opts, hooks);
    log('Chọn: ' + found.entry.name + ' · điểm ' + found.score + (found.scoreName ? ' · ' + found.scoreName : ''), 'ok');
    if (found.weak) log('App này không có class license rõ ràng — chọn theo tên menu/mod và các class có hàm key.', 'warn');
    if (!found.hits || !found.hits.length) {
      /* v21: không có bảng ObjC KHÔNG còn là ngõ cụt — tầng sau vẫn vá được
         ký hiệu C/C++/Swift, chuỗi phát hiện và stub ptrace. */
      log('Không thấy class license ObjC nào — chuyển sang quét tầng sâu (ký hiệu · chuỗi · anti-debug).', 'warn');
    }

    /* ---- Unity / IL2CPP: license nằm trong code C#, vá ObjC là vá mù ---- */
    /* Tách binary "code game" (UnityFramework) khỏi binary "gate/mod menu".
       Gói game mod: UnityFramework luôn to nhất và cũng hay có vài class tên license,
       nhưng cái chặn thật nằm ở framework của mod (SKYCheat, aovnet…). Vá UnityFramework
       = vá mù → app vẫn đòi key. Ưu tiên framework mod khi nó có class license/gate. */
    const isUnityBin = (h) => !!h && /UnityFramework|UnityFrame/i.test(String(h.entry && h.entry.name || ''));
    const allHits = ((found.hits || []).concat(found.weakHits || []).length
      ? (found.hits || []).concat(found.weakHits || [])
      : (found && found.entry ? [found] : [])).filter(Boolean);
    const gateHits = allHits.filter((h) => !isUnityBin(h) && h.score >= 2)
      .sort((a, b) => b.score - a.score || b.classes.length - a.classes.length || b.size - a.size);
    const strongHit = gateHits.some((h) => h.score >= 12) || allHits.some((h) => !isUnityBin(h) && h.score >= 12);
    const isUnity = !!((found.diag && found.diag.unity) || detectUnity(entries).unity);
    if (gateHits.length && isUnityBin(found)) {
      log('Gói có code Unity (game) nhưng license thật nằm ở ' + gateHits[0].entry.name.split('/').pop()
        + ' (điểm ' + gateHits[0].score + (gateHits[0].scoreName ? ' · ' + gateHits[0].scoreName : '') + ') → vá chỗ đó, bỏ qua code game', 'ok');
    }

    /* ---- BLIND MODE (người dùng tự bật ô "vá liều"): tên hàm bị mã hoá ---- */
    let blindInfo = null;
    if (opts.blind) {
      const bHit = gateHits[0] || found;
      const sl0 = (bHit.slices && bHit.slices[0]) || (found.slices && found.slices[0]);
      blindInfo = { on: true, bin: (bHit.entry && bHit.entry.name) || '' };
      let cl0 = [];
      try { cl0 = parseClasses(sl0); } catch (_) { cl0 = []; }
      const st = selectorStats(cl0);
      const bp = blindPlan(sl0, cl0);
      if (bp.length) {
        blindInfo = { on: true, bin: blindInfo.bin, plan: bp, fns: bp.length, selRatio: st.ratio, classes: Array.from(new Set(bp.map((b) => b.cls))) };
        log('VÁ LIỀU: ' + bp.length + ' hàm getter ngắn trong class gate (' + blindInfo.classes.join(', ') + ') · selector bị mã hoá ' + st.ratio + '%', 'warn');
        bp.forEach((b) => log('    -[' + b.cls + ' ' + b.sel + '] · ' + b.why, 'warn'));
      } else {
        log('Đã bật vá liều nhưng không có class gate nào chứa hàm getter ngắn để vá.', 'warn');
      }
    }

    const first = (found.slices && found.slices[0]) || { hasCryptInfo: false, cryptid: 0 };
    if (first.hasCryptInfo && first.cryptid !== 0) {
      throw new Error('Binary CHƯA decrypt (cryptid=' + first.cryptid + '). Cần bản đã decrypt mới patch được.');
    }

    step('Chọn hàm cần patch', 30);
    let targets = (gateHits.length ? gateHits.concat(allHits.filter((h) => !isUnityBin(h) && gateHits.indexOf(h) < 0))
      : (found.hits || [found])).slice(0, 3);
    let plan = [];
    targets.forEach((t) => {
      t.plan = autoPlan(t.classes, { strong: !!opts.strong });
      if (t.plan.length) log('· ' + t.entry.name.split('/').pop() + ' → ' + t.plan.length + ' hàm');
      t.plan.forEach((p) => log('    -[' + p.cls + ' ' + p.sel + '] · ' + p.kind + (p.why ? ' · ' + p.why : '')));
    });
    /* ---- ANTI-DETECT (v9): gói không có license nào để vá (game / app thuần),
       nhưng có điểm phát hiện môi trường (jailbreak / ký lại / debugger / toàn vẹn).
       Đây chính là thứ làm app thoát ngay sau khi ESign/Sideloadly ký lại. */
    let antiTargets = [];
    const antiPool = found.anti || [];
    if (!plan.length && !blindInfo && antiPool.length) {
      step('Tìm điểm phát hiện môi trường', 26);
      const pool = antiPool.slice(0, 4);
      for (const a of pool) {
        const short = a.entry.name.replace(/^Payload\/[^/]+\//, '');
        let bytes;
        try { bytes = await readEntry(reader, a.entry); } catch (_) { continue; }
        if (!looksLikeMachO(bytes)) continue;
        let info;
        try { info = inspectBinary(bytes); } catch (_) { continue; }
        const ap = antiDetectPlan(info.classes);
        if (!ap.length) continue;
        antiTargets.push({
          entry: a.entry, bytes: bytes, slices: info.slices, classes: info.classes,
          score: ap.length, scoreName: 'anti-detect', per: [],
          plan: ap.map((x) => ({ cls: x.cls, sel: x.sel, kind: x.kind, blockArg: x.blockArg, why: x.why, cat: x.cat })),
          size: bytes.length, anti: true
        });
        log('  · ' + short + ' → ' + ap.length + ' điểm chặn (' + Array.from(new Set(ap.map((x) => x.label))).join(', ') + ')', 'warn');
      }
      if (antiTargets.length) {
        const totalAnti = antiTargets.reduce((n, t) => n + t.plan.length, 0);
        log('Gói này KHÔNG có license/key để vá — nhưng có ' + totalAnti + ' điểm phát hiện môi trường. Vá mấy điểm đó (đây là lý do app thoát sau khi ký lại).', 'warn');
      }
    }

    /* không có license → dùng kế hoạch anti-detect */
    let antiMode = false;
    if (!plan.length && antiTargets.length) {
      targets = antiTargets;
      plan = targets.reduce((acc, t) => acc.concat(t.plan), []);
      antiMode = true;
      const byCat = {};
      plan.forEach((p) => { byCat[p.cat || 'other'] = (byCat[p.cat || 'other'] || 0) + 1; });
      log('KẾ HOẠCH CHẶN PHÁT HIỆN: ' + plan.length + ' hàm — ' +
        Object.keys(byCat).map((k) => k + '×' + byCat[k]).join(', '), 'ok');
      plan.slice(0, 12).forEach((p) => log('    -[' + p.cls + ' ' + p.sel + '] · ' + p.why));
    }

    if (blindInfo && (blindInfo.plan || []).length && !antiMode) {
      const bt = targets.find((t) => t.entry && t.entry.name === blindInfo.bin) || targets[0];
      bt.plan = blindInfo.plan;
      log('Dùng kế hoạch VÁ LIỀU cho ' + targets[0].entry.name.split('/').pop() + ' (' + blindInfo.fns + ' hàm)', 'warn');
    }
    plan = targets.reduce((acc, t) => acc.concat(t.plan), []);
    /* ---- tu dong vá lieu: quet ten ham truot (packer ma hoa) -> thu blind tren class gate ---- */
    if (!plan.length && !blindInfo && !antiTargets.length) {
      const bh = gateHits[0] || targets[0];
      const sl1 = bh && bh.slices && bh.slices[0];
      if (sl1) {
        let cl1 = [];
        try { cl1 = parseClasses(sl1); } catch (_) { cl1 = []; }
        const st1 = selectorStats(cl1);
        const bp1 = blindPlan(sl1, cl1);
        if (bp1.length) {
          blindInfo = {
            on: true, auto: true, bin: (bh.entry && bh.entry.name) || '',
            plan: bp1, fns: bp1.length, selRatio: st1.ratio,
            classes: Array.from(new Set(bp1.map((b) => b.cls)))
          };
          log('Tên hàm license bị mã hoá → TỰ ĐỘNG chuyển sang VÁ LIỀU: ' + bp1.length
            + ' hàm getter trong class gate (' + blindInfo.classes.join(', ') + ')', 'warn');
          bp1.slice(0, 8).forEach((b) => log('    -[' + b.cls + ' ' + b.sel + '] · ' + b.why, 'warn'));
          const bt = targets.find((t) => t.entry && t.entry.name === blindInfo.bin) || targets[0];
          bt.plan = bp1;
          plan = targets.reduce((acc, t) => acc.concat(t.plan), []);
        }
      }
    }

    if (!plan.length) {
      /* v21: gói Unity / Swift / C++ / Flutter không có bảng ObjC vẫn đi tiếp.
         Không còn chuyện dừng ngang rồi báo "không có license để bẻ". */
      log('Lớp ObjC không có điểm nào — chuyển hẳn sang tầng sâu (ký hiệu · chuỗi · anti-debug).', 'warn');
    }
    if (hooks && hooks.prognosis) hooks.prognosis(diagnose(targets, plan), plan.length);

    step('Ghi byte vào binary', 40);
    let applied = [], missing = [], skipped = [];
    for (const t of targets) {
      if (!t.plan.length) continue;
      for (const sl of t.slices) {
        let classes;
        try { classes = parseClasses(sl); } catch (_) { continue; }
        const res = applyPlan(sl, classes, t.plan);
        res.applied.forEach((a) => { a.binary = t.entry.name; applied.push(a); });
        missing.push.apply(missing, res.missing);
        skipped.push.apply(skipped, res.skipped);
      }
    }
    applied.forEach((a) => log('  ✔ ' + a.binary.split('/').pop() + ' -[' + a.cls + ' ' + a.sel + '] @0x' + a.imp.toString(16) + '  ' + a.before + ' → ' + a.after, 'ok'));

    /* ---- v21: TẦNG SÂU — ký hiệu C/C++/Swift + chuỗi phát hiện + stub ptrace ----
       Đây là thứ v20 thiếu: game Unity (IL2CPP), app Swift, app C++, app Flutter
       không có bảng hàm ObjC, nhưng vẫn có ký hiệu + chuỗi để vá. */
    const layers = { objc: applied.length, symbol: 0, string: 0, stub: 0, binaries: [], details: [] };
    step('Quét tầng sâu (ký hiệu · chuỗi · anti-debug)', 42);
    try {
      const deep = await runDeepLayers(reader, entries, mainBin, found, targets, applied, opts, log);
      layers.symbol = deep.counts.symbol || 0;
      layers.string = deep.counts.string || 0;
      layers.stub = deep.counts.stub || 0;
      layers.binaries = deep.binaries || [];
      layers.details = deep.details || [];
      deep.patches.forEach((x) => applied.push(x));
      deep.targets.forEach((t) => { if (targets.indexOf(t) < 0) targets.push(t); });
      const tot = layers.symbol + layers.string + layers.stub;
      if (tot) {
        log('TẦNG SÂU: vá ' + tot + ' điểm — ' + layers.symbol + ' ký hiệu hàm · '
          + layers.string + ' chuỗi phát hiện · ' + layers.stub + ' chặn debugger', 'ok');
      }
    } catch (e) {
      log('Tầng sâu bỏ qua: ' + (e && e.message ? e.message : e), 'warn');
    }

    if (!applied.length) throw new Error('Không patch được điểm nào (xem nhật ký chi tiết).');

    // kiểm chứng độc lập: đọc lại từ buffer, parse lại class, so byte
    function verifyPatched() {
      let ok = 0;
      for (const a of applied) {
        const t = targets.find((x) => x.entry.name === a.binary);
        if (!t || !t.bytes) continue;
        const nArgs = (String(a.sel).match(/:/g) || []).length;
        const want = a.want || buildPatch(a.kind, a.blockArg || nArgs || 1);
        if (a.kind === 'raw') {
          const got = t.bytes.subarray(a.off, a.off + want.length);
          if (got.length === want.length && got.every((v, i) => v === want[i])) ok++;
          continue;
        }
        const sl = loadSlices(t.bytes)[0];
        const cls = parseClasses(sl);
        let hits = findMethod(cls, a.cls, a.sel);
        if (a.imp) {
          const by = [];
          for (const c of cls) if (!a.cls || c.name === a.cls) for (const m of c.methods) if (m.imp === a.imp) by.push(m);
          if (by.length) hits = by;
        }
        if (!hits.length) continue;
        const off = sl.va2off(hits[0].imp);
        if (off < 0) continue;
        const got = sl.b.subarray(off, off + want.length);
        if (got.every((v, i) => v === want[i])) ok++;
      }
      return ok;
    }
    const verified = verifyPatched();
    log('Kiểm chứng lại: ' + verified + '/' + applied.length + ' điểm đúng byte', verified === applied.length ? 'ok' : 'err');
    if (verified !== applied.length) throw new Error('Byte sau khi ghi không khớp — huỷ, không xuất file hỏng.');

    const replaced = new Map();
    targets.forEach((t) => { if (t.plan.length) replaced.set(t.entry.name, t.bytes); });

    /* ---- v22: BÁC SĨ QUYỀN (entitlements) ----
       App App Store mang quyền chỉ dành cho App Store (aps-environment, com.apple.developer.*,
       keychain group của team khác). Ký lại bằng Apple ID free => profile không có mấy quyền đó
       => iOS chặn cài / chặn chạy. Đây là lý do số 1 của "ký lại rồi cài là văng". */
    let entInfo = null;
    if (opts.fixEnt !== false && typeof global.V22 !== 'undefined') {
      step('Sửa quyền (entitlements)', 48);
      const cands = entries.filter((e) => !/\/$/.test(e.name) && /^Payload\/[^/]+\.app\/[^/]*\.entitlements$/i.test(e.name));
      const pick = cands.find((e) => /Entitlement\.entitlements$/i.test(e.name)) || cands[0];
      if (!pick) {
        log('Không có file .entitlements trong gói → bỏ qua bước sửa quyền (tool ký sẽ tự tạo).', 'dim');
        entInfo = { changed: false, removed: [], note: 'no-file' };
      } else {
        try {
          const cur = await readEntry(reader, pick);
          const fix = global.V22.entitlementFix(global.V22.textOf(cur));
          const out = new TextEncoder().encode(fix.xml);
          replaced.set(pick.name, out);
          entInfo = { changed: fix.changed, removed: fix.removed, file: pick.name };
          if (fix.removed.length) {
            log('Sửa quyền để Apple ID free / ESign ký được — bỏ ' + fix.removed.length + ' quyền chỉ bản App Store mới có:', 'ok');
            fix.removed.slice(0, 8).forEach((r) => log('    − ' + r, 'dim'));
          } else {
            log('Quyền trong gói vốn đã ký lại được — không cần bỏ gì.', 'ok');
          }
        } catch (e) {
          log('Không sửa được quyền: ' + (e && e.message ? e.message : e), 'warn');
          entInfo = { changed: false, removed: [], note: 'error' };
        }
      }
    }

    /* ---- rebrand: đổi tên menu trong mod + tên app ---- */
    const textChanges = new Map();
    const brand = opts.brand || {};
    const brandInfo = { title: 0, appName: null, note: '' };
    if (brand.enabled && brand.name) {
      step('Đổi tên menu + tên app', 50);
      const infoEntry = entries.find((e) => e.name === 'Payload/' + appName + '.app/Info.plist');
      let oldDisplay = '';
      if (infoEntry) {
        try {
          const pb = await readEntry(reader, infoEntry);
          try { const pl = parseBplist(pb); oldDisplay = pl.CFBundleDisplayName || ''; } catch (e) { log('Info.plist: ' + e.message, 'warn'); }
          try {
            const r = renamePlist(pb, brand.name);
            replaced.set(infoEntry.name, r.bytes);
            log('Tên app: "' + (r.old || '') + '" → "' + brand.name + '"', 'ok');
            brandInfo.appName = brand.name;
          } catch (e) { log('Không đổi được tên app: ' + e.message, 'warn'); }
        } catch (e) { log('Không đọc được Info.plist: ' + e.message, 'warn'); }
      }
      if (brand.short) {
        let total = 0;
        targets.forEach((t) => {
          if (!t.bytes) return;
          const ch = [];
          const n = rebrandStrings(t.bytes, oldDisplay, brand.short, log, ch);
          if (n) { total += n; replaced.set(t.entry.name, t.bytes); if (ch.length) textChanges.set(t.entry.name, ch); }
        });
        brandInfo.title = total;
        if (!total) {
          log('Không thấy chuỗi tiêu đề "' + oldDisplay + '" dạng đọc được (packer mã hoá tên hàm/chuỗi) → chỉ đổi tên app.', 'warn');
          brandInfo.note = 'menu-title-encrypted';
        }
      }
    }

    /* ---- ẢNH KHỞI ĐỘNG: thay thẳng file ảnh trong app, KHÔNG thêm code nào ----
       Đây đúng là cách các bản crack đang chạy làm (Miusu / ZOROxYOUNG / TUMADAM / LQ):
       file Payload/<app>.app/AOVLaunchScreenImage.png bị thay bằng poster của họ.
       Không có dylib, không có cửa sổ, không có gì chạy lúc mở app ⇒ không thể văng. */
    let launchInfo = null;
    const ad = opts.ad || {};
    if (ad.launchImg && ad.launchImg.length) {
      const png = ad.launchImg;
      const okPng = png.length > 32 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47;
      const lists = [
        /\/AOVLaunchScreenImage\.png$/i,
        /\/AOVLaunchScreen[^\/]*\.(png|jpg|jpeg)$/i,
        /\/LaunchScreen[^\/]*\.(png|jpg|jpeg)$/i,
        /\/SplashScreen[^\/]*\.(png|jpg|jpeg)$/i
      ];
      let pick = null;
      for (const re of lists) {
        pick = entries.find((e) => !/\/$/.test(e.name) && re.test(e.name));
        if (pick) break;
      }
      if (!okPng) {
        log('— Ảnh khởi động không phải PNG hợp lệ → bỏ qua phần này (crack vẫn chạy)', 'warn');
      } else if (!pick) {
        log('— Gói này không có file ảnh khởi động quen thuộc → bỏ qua phần ảnh (crack vẫn chạy)', 'warn');
      } else {
        const from = pick.usize || pick.csize || 0;
        replaced.set(pick.name, png);
        launchInfo = { name: pick.name, from: from, to: png.length };
        log('Thay ảnh khởi động: ' + pick.name.split('/').pop() + ' · ' + from.toLocaleString('vi-VN')
          + ' → ' + png.length.toLocaleString('vi-VN') + ' byte · không thêm dòng code nào', 'ok');
      }
    }

    /* ---- dylib quảng cáo ---- */
    let adInfo = null;
    let injection = null;
    const injExtras = [];
    if (ad.enabled && mainBin) {
      step('Nhúng dylib quảng cáo', 55);
      try {
        let mainBytes = replaced.get(mainBin.name);
        if (!mainBytes) mainBytes = await readEntry(reader, mainBin);
        /* ẢNH SPLASH: ưu tiên ảnh người dùng thả vào, không có thì dùng ảnh mặc định.
           v17: ảnh nhúng THẲNG vào section __aimg của dylib — không thêm file .jpg rời nữa. */
        const splash = pickSplashImage(ad.img, global.ADLIB && global.ADLIB.defaultImage);
        const built = (global.ADLIB && global.ADLIB.build)
          ? global.ADLIB.build(ad.url, ad.delay, ad.fit, { image: splash, unlock: ad.unlock, anti: ad.anti })
          : (opts.adBuilder ? opts.adBuilder(ad.url) : null);
        if (!built) throw new Error('không có template dylib');
        if (built.imgNote) log('— ' + built.imgNote, 'warn');
        const imgBytes = built.imgEmbedded ? null : splash;

        /* KÝ AD-HOC: binary nào trong app iOS cũng phải có LC_CODE_SIGNATURE.
           Thiếu chữ ký → bước ký lại (ESign / dịch vụ ký) chết → cài báo "Tệp ứng dụng có lỗi". */
        let dylibBytes = built.bytes;
        let signInfo = null;
        try {
          const signed = await signMachOAdHoc(built.bytes, built.name);
          if (signed.ok) {
            dylibBytes = signed.bytes;
            signInfo = { pages: signed.pages, size: signed.size, already: !!signed.already };
            if (!signed.already) {
              log('Ký ad-hoc ' + built.name + ': CodeDirectory SHA-256 ' + signed.pages + ' trang · ' + signed.size + ' byte', 'ok');
            }
          } else {
            signInfo = { error: signed.reason };
            log('Không ký được dylib: ' + signed.reason + ' → vẫn nhúng, nhưng phải ký lại trên máy mới cài được', 'warn');
          }
        } catch (e) {
          signInfo = { error: e.message };
          log('Không ký được dylib: ' + e.message, 'warn');
        }
        const sigCheck = await verifyAdHocSignature(dylibBytes);

        /* KIỂM TRA TRƯỚC KHI NHÚNG: dylib có làm app văng / không nạp không */
        const chk = checkInjection(mainBytes, dylibBytes, built.path);
        injection = chk;
        log('— Kiểm tra nhúng ' + built.name + ' vào ' + mainBin.name.split('/').pop()
          + ': ' + (chk.level === 'ok' ? 'AN TOÀN' : chk.level === 'warn' ? 'CÓ CẢNH BÁO' : 'CHẮC CHẮN LỖI'), chk.level === 'ok' ? 'ok' : chk.level === 'warn' ? 'warn' : 'err');
        chk.items.forEach((it) => {
          log('   ' + (it.k === 'ok' ? '✔' : it.k === 'err' ? '✖' : it.k === 'warn' ? '⚠' : '·') + ' ' + it.m,
            it.k === 'err' ? 'err' : it.k === 'warn' ? 'warn' : '');
        });

        if (chk.level === 'bad') {
          /* Văng chắc chắn → KHÔNG nhúng, giữ app sống, chỉ vá license */
          log('✖ Dylib này sẽ làm app văng / không nạp → em bỏ phần nhúng, giữ nguyên app. Vẫn vá license bình thường.', 'err');
          adInfo = { error: 'kiểm tra không đạt: ' + (chk.items.filter((i) => i.k === 'err').map((i) => i.m)[0] || ''), skipped: true, check: chk };
        } else {
          const inj = injectDylibLoad(mainBytes, built.path);
          if (!inj.ok) throw new Error('không nhúng được vào ' + mainBin.name + ': ' + inj.reason);
          if (inj.spots) inj.spots.forEach((sp) => injExtras.push({ name: mainBin.name, off: sp.off, len: sp.len }));
          replaced.set(mainBin.name, mainBytes);
          const dirName = 'Payload/' + appName + '.app/Frameworks/';
          const dylibEntryName = dirName + built.name;
          const hasDir = entries.some((x) => x.name.startsWith(dirName));
          log('Nhúng ' + built.name + ' → ' + built.path + ' (' + inj.size + ' byte LC_LOAD_DYLIB'
            + (inj.slices > 1 ? ' · ' + inj.slices + ' slice' : '') + ')', 'ok');
          log('  dylib chỉ mở link: chờ ' + ((built.delayMs || 4500) / 1000).toFixed(1) + 's sau khi app vào → mở '
            + built.url + ' (1 lần / lần cài). Không tạo cửa sổ, không quét class.', 'ok');
          if (built.unlock) log('  mở khoá runtime: BẬT (tuỳ chọn — quét class license lúc 2.5s)', 'warn');
          adInfo = { name: dylibEntryName, bytes: dylibBytes, path: built.path, url: built.url, needDir: !hasDir, dir: dirName, check: chk,
            imgName: dirName + (built.imgName || 'OreoAd.jpg'), img: imgBytes, delayMs: built.delayMs,
            sign: signInfo, sigCheck: sigCheck };
        }
      } catch (err) {
        log('Bỏ qua dylib: ' + err.message, 'warn');
        adInfo = { error: err.message };
      }
    }

    /* ---- KIỂM TRA LẠI (bắt buộc): so từng byte với bản gốc trong chính file IPA ---- */
    step('Kiểm tra bản vá', 52);
    log('— Kiểm tra lại: mở lại binary gốc trong IPA, so từng byte với bản đã vá…', 'hi');
    const verify = await verifyPatchBytes(reader, targets, applied, replaced, textChanges, hooks, injExtras);
    log('KIỂM TRA ' + (verify.ok ? 'ĐẠT' : 'KHÔNG ĐẠT') + ' · ' + verify.fns + ' hàm · ' + verify.bytes +
      ' byte đã đổi · lệch ngoài vùng vá: ' + verify.outside, verify.ok ? 'ok' : 'err');
    verify.diagnosis = diagnose(targets, applied);
    verify.injection = injection;
    const addedItems = adInfo && adInfo.bytes
      ? (adInfo.needDir
          ? [{ name: adInfo.dir, dir: true }, { name: adInfo.name, bytes: adInfo.bytes }].concat(adInfo.img ? [{ name: adInfo.imgName, bytes: adInfo.img }] : [])
          : [{ name: adInfo.name, bytes: adInfo.bytes }].concat(adInfo.img ? [{ name: adInfo.imgName, bytes: adInfo.img }] : []))
      : [];
    try {
      verify.signatures = await auditSignatures(reader, entries, replaced, addedItems);
      log('— Chữ ký binary: ' + verify.signatures.signed + '/' + verify.signatures.checked + ' đã ký'
        + (verify.signatures.unsigned.length ? ' · THIẾU: ' + verify.signatures.unsigned.slice(0, 3).join(', ') : ''),
        verify.signatures.unsigned.length ? 'warn' : 'ok');
    } catch (e) { /* không chặn luồng */ }
    verify.appliedList = applied.map((a) => ({
      cls: a.cls, sel: a.sel, imp: a.imp, off: a.off, kind: a.kind, len: a.len,
      after: a.after, binary: a.binary
    }));

    return {
      verify: verify,
      appName: appName,
      fileCount: entries.length,
      binary: { name: found.entry.name, score: found.score, scoreName: found.scoreName, classes: found.classes.length },
      targets: targets.map((t) => ({ name: t.entry.name, score: t.score, fns: t.plan.length })),
      scanned: found.scanned || 0,
      plan: plan,
      applied: applied,
      missing: missing,
      skipped: skipped,
      replaced: replaced,
      added: addedItems,
      ad: adInfo,
      launchImg: launchInfo,
      injection: injection,
      brand: brandInfo,
      mainBinary: mainBin ? mainBin.name : null,
      ent: entInfo,
      antiCheat: antiCheat && antiCheat.found.length ? antiCheat : null,
      layers: (layers.objc + layers.symbol + layers.string + layers.stub) ? layers : null,
      blind: blindInfo ? { fns: blindInfo.fns, classes: blindInfo.classes, selRatio: blindInfo.selRatio } : null,
      anti: antiMode ? {
        fns: plan.length,
        cats: Array.from(new Set(plan.map((p) => p.cat))),
        classes: Array.from(new Set(plan.map((p) => p.cls))),
        binaries: targets.map((t) => t.entry.name)
      } : null
    };
  }

  /* ================= SOI CHỮ KÝ TOÀN BỘ BINARY TRONG GÓI =================
     Bài học: dylib nhúng mà không có LC_CODE_SIGNATURE -> bước ký lại trên máy
     chết giữa đường -> cài báo "Tệp ứng dụng có lỗi". Hàm này quét mọi Mach-O
     (kể cả file mới thêm) và chỉ ra đứa nào chưa có chữ ký. */
  async function auditSignatures(reader, entries, replaced, added) {
    const names = [];
    for (const e of entries) {
      if (e.name.endsWith('/')) continue;
      if (!/^Payload\//.test(e.name)) continue;
      if (e.name.indexOf('/_CodeSignature/') >= 0) continue;
      names.push(e.name);
    }
    for (const a of (added || [])) if (!a.dir && a.bytes && /^Payload\//.test(a.name)) names.push(a.name);

    const addedMap = new Map((added || []).filter((a) => !a.dir && a.bytes).map((a) => [a.name, a.bytes]));
    let checked = 0, signed = 0, noSig = [], bad = [];
    for (const name of names) {
      let bytes = null;
      try {
        if (replaced && replaced.has(name)) bytes = replaced.get(name);
        else if (addedMap.has(name)) bytes = addedMap.get(name);
        else {
          const e = entries.find((x) => x.name === name);
          if (!e) continue;
          bytes = await readPrefix(reader, e, Math.min(e.usize, 262144));
        }
      } catch (_) { continue; }
      if (!bytes || bytes.length < 32) continue;
      let slices = [];
      try { slices = parseMachoSlices(bytes); } catch (_) { continue; }
      if (!slices.length) continue;          /* không phải Mach-O -> bỏ qua */
      checked++;
      if (slices.every((x) => x.hasSig)) signed++;
      else noSig.push(name.split('/').pop());
    }
    return { checked: checked, signed: signed, unsigned: noSig, bad: bad };
  }

  /** Biến kết quả thành danh sách item ZIP (nén lại phần đã sửa, copy phần còn lại) */
  async function buildItems(reader, entries, replaced, added, hooks) {
    const items = [];
    let done = 0;
    const total = entries.length + (added ? added.length : 0);
    for (const e of entries) {
      const base = {
        name: e.name, nameBytes: e.nameBytes, flags: e.flags, mtime: e.mtime, mdate: e.mdate, extAttr: e.extAttr
      };
      if (e.name.endsWith('/')) {
        items.push(Object.assign(base, { method: 0, crc: 0, csize: 0, usize: 0, data: new Uint8Array(0) }));
      } else if (replaced.has(e.name)) {
        const bytes = replaced.get(e.name);
        const crc = crc32(bytes);
        const def = await deflateToBlob(bytes);
        let data, method, csize;
        if (def && def.size < bytes.length) { data = def.blob; method = 8; csize = def.size; }
        else { data = bytes; method = 0; csize = bytes.length; }
        items.push(Object.assign(base, { method: method, crc: crc, csize: csize, usize: bytes.length, data: data }));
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
        items.push({
          name: a.name, nameBytes: TE.encode(a.name), flags: 0, mtime: 0, mdate: 0x21, extAttr: 0o40755 << 16,
          method: 0, crc: 0, csize: 0, usize: 0, data: new Uint8Array(0)
        });
        done++;
        continue;
      }
      const bytes = a.bytes;
      const crc = crc32(bytes);
      const def = await deflateToBlob(bytes);
      let data, method, csize;
      if (def && def.size < bytes.length) { data = def.blob; method = 8; csize = def.size; }
      else { data = bytes; method = 0; csize = bytes.length; }
      items.push({
        name: a.name, nameBytes: TE.encode(a.name), flags: 0, mtime: 0, mdate: 0x21, extAttr: 0o100755 << 16,
        method: method, crc: crc, csize: csize, usize: bytes.length, data: data
      });
      done++;
    }
    return items;
  }

  /* --------------------------------------------------------------- summary */
  function summarize(slices) {
    let classes = 0, methods = 0, cryptid = 0, hasCrypt = false, cpu = 0;
    for (const sl of slices) {
      if (sl.hasCryptInfo) { hasCrypt = true; cryptid = Math.max(cryptid, sl.cryptid); }
      const cls = parseClasses(sl);
      classes += cls.length;
      for (const c of cls) methods += c.methods.length;
      cpu = sl.cputype;
    }
    return { classes, methods, cryptid, hasCrypt, cpu };
  }

/* ====== REBRAND: đổi tên menu trong mod + đổi tên app ngoài màn hình ====== */

  function bpReadU(b, o, size) { let v = 0; for (let i = 0; i < size; i++) v = v * 256 + b[o + i]; return v; }
  /* số nguyên CÓ DẤU: plist lưu -1 bằng 8 byte 0xFFFF… nếu đọc unsigned sẽ thành 1.8e19 */
  function bpReadS(b, o, size) {
    const v = bpReadU(b, o, size);
    if (size >= 8) return v >= 9007199254740992 ? v - 18446744073709551616 : v;
    if (size === 4) return v >= 2147483648 ? v - 4294967296 : v;
    if (size === 2) return v >= 32768 ? v - 65536 : v;
    return v >= 128 ? v - 256 : v;
  }
  function bpDouble(b, o) { return new DataView(b.buffer, b.byteOffset + o, 8).getFloat64(0, false); }

  /** đọc binary plist -> object (dict/array/string/số/bool/date/data) */
  function parseBplist(bytes) {
    if (bytes.length < 40) throw new Error('plist quá nhỏ');
    if (TD.decode(bytes.subarray(0, 8)) !== 'bplist00') throw new Error('không phải bplist');
    const t = bytes.subarray(bytes.length - 32);
    const offSize = t[6], refSize = t[7];
    const topObject = bpReadU(t, 16, 8);
    const offTable = bpReadU(t, 24, 8);
    const cache = new Map();
    const objOff = (i) => bpReadU(bytes, offTable + i * offSize, offSize);

    function readLen(p) {
      const m = bytes[p];
      let len = m & 15, q = p + 1;
      if (len === 15) {
        const im = bytes[q], sz = 1 << (im & 15); q++;
        len = bpReadU(bytes, q, sz); q += sz;
      }
      return { len: len, p: q };
    }

    function parse(i) {
      if (cache.has(i)) return cache.get(i);
      const off = objOff(i);
      const m = bytes[off], hi = m >> 4, lo = m & 15;
      let val = null;
      if (hi === 0x0) {
        val = m === 0x08 ? false : m === 0x09 ? true : null;
        cache.set(i, val); return val;
      }
      if (hi === 0x1) val = bpReadS(bytes, off + 1, 1 << lo);
      else if (hi === 0x2) val = lo === 3 ? bpDouble(bytes, off + 1) : bpReadU(bytes, off + 1, 1 << lo);
      else if (hi === 0x3) val = new Date((978307200 + bpDouble(bytes, off + 1)) * 1000);
      else if (hi === 0x4 || hi === 0x5 || hi === 0x6) {
        const r = readLen(off);
        if (hi === 0x4) val = bytes.slice(r.p, r.p + r.len);
        else if (hi === 0x5) val = TD.decode(bytes.subarray(r.p, r.p + r.len));
        else { let s = ''; for (let k = 0; k < r.len; k++) s += String.fromCharCode((bytes[r.p + 2 * k] << 8) | bytes[r.p + 2 * k + 1]); val = s; }
      } else if (hi === 0xA || hi === 0xC || hi === 0xD) {
        const r = readLen(off), q = r.p;
        if (hi === 0xA) { val = []; for (let k = 0; k < r.len; k++) val.push(parse(bpReadU(bytes, q + k * refSize, refSize))); }
        else if (hi === 0xD) {
          val = {};
          for (let k = 0; k < r.len; k++) {
            const key = parse(bpReadU(bytes, q + k * refSize, refSize));
            val[String(key)] = parse(bpReadU(bytes, q + (r.len + k) * refSize, refSize));
          }
        } else val = { $data: Array.prototype.slice.call(bytes.subarray(q, q + r.len)) };
      }
      cache.set(i, val);
      return val;
    }
    return parse(topObject);
  }

  function xmlEsc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function xmlPlist(v, indent) {
    indent = indent || '';
    const inner = indent + '\t';
    if (v === null || v === undefined) return indent + '<string></string>';
    if (typeof v === 'boolean') return indent + (v ? '<true/>' : '<false/>');
    if (typeof v === 'number') return indent + (Number.isInteger(v) ? '<integer>' + v + '</integer>' : '<real>' + v + '</real>');
    if (typeof v === 'string') return indent + '<string>' + xmlEsc(v) + '</string>';
    if (v instanceof Date) return indent + '<date>' + v.toISOString().replace(/\.\d+Z$/, 'Z') + '</date>';
    if (v && Object.prototype.hasOwnProperty.call(v, '$data')) {
      let s = '';
      for (let i = 0; i < v.$data.length; i++) s += String.fromCharCode(v.$data[i]);
      return indent + '<data>' + btoa(s) + '</data>';
    }
    if (Array.isArray(v)) {
      if (!v.length) return indent + '<array/>';
      return indent + '<array>\n' + v.map((x) => xmlPlist(x, inner)).join('\n') + '\n' + indent + '</array>';
    }
    const keys = Object.keys(v);
    if (!keys.length) return indent + '<dict/>';
    return indent + '<dict>\n' + keys.map((k) => inner + '<key>' + xmlEsc(k) + '</key>\n' + xmlPlist(v[k], inner)).join('\n') + '\n' + indent + '</dict>';
  }

  function xmlPlistDoc(obj) {
    return TE.encode('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n' +
      xmlPlist(obj) + '\n</plist>\n');
  }

  /**
   * Thay chuỗi tiêu đề menu ngay tại chỗ (không đổi cấu trúc file).
   * Chỉ thay khi chuỗi mới <= chuỗi cũ và chuỗi cũ đứng riêng (2 đầu là NUL).
   */
  function rebrandStrings(bytes, oldName, newShort, log, changes) {
    if (!oldName || !newShort) return 0;
    const nb = TE.encode(newShort);
    const variants = [[oldName, newShort], [oldName.toUpperCase(), newShort.toUpperCase()]];
    let done = 0;
    for (const [v, out] of variants) {
      const ob = TE.encode(v);
      const nbv = TE.encode(out);
      if (!ob.length) continue;
      if (nbv.length > ob.length) continue;
      for (let i = 0; i + ob.length <= bytes.length; i++) {
        if (bytes[i] !== ob[0]) continue;
        let j = 1;
        while (j < ob.length && bytes[i + j] === ob[j]) j++;
        if (j !== ob.length) continue;
        const before = i === 0 ? 0 : bytes[i - 1];
        const after = i + ob.length >= bytes.length ? 0 : bytes[i + ob.length];
        if (before !== 0 || after !== 0) continue;
        for (let k = 0; k < ob.length; k++) bytes[i + k] = k < nbv.length ? nbv[k] : 0;
        if (changes) changes.push({ off: i, len: ob.length });
        log('  ✔ tiêu đề "' + v + '" → "' + out + '"  @0x' + i.toString(16), 'ok');
        done++;
        break;
      }
    }
    return done;
  }

  /** đổi CFBundleDisplayName / CFBundleName -> xuất plist XML (độ dài tuỳ ý) */
  function renamePlist(bytes, newName) {
    const head = TD.decode(bytes.subarray(0, Math.min(64, bytes.length)));
    if (head.indexOf('<?xml') >= 0 || head.indexOf('<plist') >= 0) {
      // plist XML: thay thẳng giá trị
      let txt = TD.decode(bytes);
      const re = /(<key>CFBundle(?:DisplayName|Name)<\/key>\s*<string>)([\s\S]*?)(<\/string>)/g;
      const old = (txt.match(/<key>CFBundleDisplayName<\/key>\s*<string>([\s\S]*?)<\/string>/) || [])[1] || '';
      txt = txt.replace(re, (m, a, v, b) => a + xmlEsc(newName) + b);
      return { bytes: TE.encode(txt), old: old };
    }
    const pl = parseBplist(bytes);
    if (!pl || typeof pl !== 'object' || Array.isArray(pl)) throw new Error('plist không phải dict');
    const old = pl.CFBundleDisplayName;
    pl.CFBundleDisplayName = newName;
    if (pl.CFBundleName) pl.CFBundleName = newName;
    return { bytes: xmlPlistDoc(pl), old: old };
  }

/* ==========================================================================
   KIỂM TRA BẢN VÁ (chạy sau khi ghi byte, trước khi đóng gói)
   Không cần người dùng đưa thêm "IPA gốc": chính file họ vừa thả LÀ bản gốc,
   và ta mở lại nó một lần nữa để so với bản đã sửa trong bộ nhớ.
     1) so từng byte: mọi byte khác phải nằm đúng trong vùng đã khai báo
     2) parse lại Mach-O + ObjC từ đầu: hàm license phải còn đó, địa chỉ không đổi
     3) sau khi đóng ZIP: mở lại từng entry, CRC + byte trong vùng vá phải khớp
   ========================================================================== */

  function patchWindows(applied, textChanges, extras) {
    const all = [], byName = new Map();
    const push = (name, w) => {
      all.push(w);
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(w);
    };
    for (const a of applied) {
      const nArgs = (a.sel.match(/:/g) || []).length;
      push(a.binary, {
        name: a.binary, off: a.off, len: a.len, kind: a.kind, cls: a.cls, sel: a.sel,
        raw: a.kind === 'raw',
        want: a.want || buildPatch(a.kind, a.blockArg || nArgs || 1)
      });
    }
    if (textChanges && textChanges.forEach) {
      textChanges.forEach((list, name) => {
        for (const c of list) push(name, { name: name, off: c.off, len: c.len, text: true });
      });
    }
    /* vùng do nhúng dylib (LC_LOAD_DYLIB trong header) — không phải hàm, phải khai báo
       để bước đối chiếu byte không coi đó là "sửa ngoài vùng vá" rồi báo file hỏng. */
    for (const x of (extras || [])) push(x.name, { name: x.name, off: x.off, len: x.len, lc: true });
    return { all: all, byName: byName };
  }

  /** So bản trong RAM với bản gốc giải nén lại từ IPA (stream, không cấp phát 2×). */
  async function diffOriginal(reader, entry, patched, windows, onProgress) {
    const off = await entryDataOffset(reader, entry);
    const blob = await reader.readBlob(off, off + entry.csize);
    const res = { len: 0, diff: 0, outside: 0, outsideAt: [], hit: new Array(windows.length).fill(0) };

    const scan = (chunk) => {
      const start = res.len;
      const n = Math.min(chunk.length, patched.length - start);
      for (let i = 0; i < n; i++) {
        if (chunk[i] === patched[start + i]) continue;
        res.diff++;
        const abs = start + i;
        let inside = false;
        for (let r = 0; r < windows.length; r++) {
          const w = windows[r];
          if (abs >= w.off && abs < w.off + w.len) { res.hit[r]++; inside = true; break; }
        }
        if (!inside) {
          res.outside++;
          if (res.outsideAt.length < 6) res.outsideAt.push(abs);
        }
      }
      res.len += chunk.length;
      if (onProgress) onProgress(Math.min(1, res.len / (entry.usize || 1)));
    };

    if (entry.method === 0) {
      scan(new Uint8Array(await blob.arrayBuffer()));
    } else {
      if (typeof DecompressionStream === 'undefined') throw new Error('trình duyệt quá cũ');
      const rd = blob.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      while (true) {
        const { done, value } = await rd.read();
        if (done) break;
        scan(value);
      }
    }
    if (res.len !== patched.length) {
      res.lenMismatch = true;
    }
    return res;
  }

  async function verifyPatchBytes(reader, targets, applied, replaced, textChanges, hooks, extras) {
    const log = (m, k) => hooks && hooks.detail && hooks.detail(m, k);
    const win = patchWindows(applied, textChanges, extras);
    const res = {
      ok: true, fns: applied.length, bytes: 0, diff: 0, outside: 0, mismatch: 0,
      parseFail: 0, binaries: [], checks: [], risks: [],
      patchedNames: Array.from(new Set(applied.map((a) => a.binary))),
      windows: win.byName
    };

    for (const name of res.patchedNames) {
      const short = name.split('/').pop();
      const t = targets.find((x) => x.entry.name === name);
      const patched = replaced.get(name);
      const list = win.byName.get(name) || [];
      if (!t || !patched) {
        res.ok = false;
        res.checks.push({ k: 'err', m: short + ': không mở lại được binary sau khi vá' });
        continue;
      }

      /* --- 1. so byte với bản gốc --- */
      let d;
      try {
        d = await diffOriginal(reader, t.entry, patched, list, (p) => {
          if (hooks && hooks.progress) hooks.progress(p, 'đối chiếu ' + short + ' ' + Math.round(p * 100) + '%');
        });
      } catch (err) {
        res.ok = false;
        res.checks.push({ k: 'err', m: short + ': không đọc lại được bản gốc (' + err.message + ')' });
        continue;
      }
      res.diff += d.diff;
      const bin = { name: name, fns: list.filter((w) => !w.text && !w.lc).length, diff: d.diff, outside: d.outside, parse: 'ok' };
      if (d.lenMismatch) {
        res.ok = false; bin.parse = 'fail';
        res.checks.push({ k: 'err', m: short + ': độ dài binary đổi sau khi vá' });
      }
      if (d.outside > 0) {
        res.ok = false;
        res.outside += d.outside;
        res.checks.push({
          k: 'err',
          m: short + ': ' + d.outside + ' byte bị đổi NGOÀI vùng vá (0x' + d.outsideAt.map((x) => x.toString(16)).join(', 0x') + ')'
        });
      } else {
        res.checks.push({ k: 'ok', m: short + ': ' + d.diff + ' byte đổi, tất cả đều nằm trong vùng vá' });
      }

      /* --- 2. trong vùng vá phải đúng byte mong muốn --- */
      let bad = 0;
      for (const w of list) {
        if (w.text || w.lc) continue;
        if (w.off % 4 !== 0 && !w.raw) bad++;
        const got = patched.subarray(w.off, w.off + w.len);
        if (got.length !== w.want.length) { bad++; continue; }
        for (let i = 0; i < w.want.length; i++) if (got[i] !== w.want[i]) { bad++; break; }
      }
      res.mismatch += bad;
      if (bad) {
        res.ok = false;
        res.checks.push({ k: 'err', m: short + ': ' + bad + ' hàm có byte không khớp sau khi ghi' });
      }

      /* --- 3. vùng vá phải nằm trong một section __text (kể cả __PRIME_TEXT của packer) --- */
      const inText = (w) => (t.slices || []).some((sl) => {
        return sl.sections.some((sec) => {
          if (sec.name !== '__text') return false;
          const s = sl.va2off(sec.addr);
          return s >= 0 && w.off >= s && w.off + w.len <= s + sec.size;
        });
      });
      const textBad = list.filter((w) => !w.text && !w.lc && !w.raw && !inText(w)).length;
      if (textBad) {
        res.ok = false;
        res.checks.push({ k: 'err', m: short + ': ' + textBad + ' chỗ vá nằm ngoài __TEXT,__text' });
      }

      /* --- 4. parse lại binary đã vá từ đầu --- */
      let cls2 = [];
      try {
        for (const sl of loadSlices(patched)) cls2 = cls2.concat(parseClasses(sl));
      } catch (err) {
        res.ok = false; res.parseFail++;
        bin.parse = 'fail';
        res.checks.push({ k: 'err', m: short + ': parse lại hỏng — ' + err.message });
      }
      if (cls2.length) {
        let same = 0, moved = 0, tableBad = 0;
        for (const a of applied) {
          if (a.binary !== name) continue;
          if (a.kind === 'raw') { same++; continue; }   /* vá tầng sâu: không phải method ObjC */
          let h = findMethod(cls2, a.cls, a.sel);
          if (a.imp) {
            const by = [];
            for (const c of cls2) if (!a.cls || c.name === a.cls) for (const m of c.methods) if (m.imp === a.imp) by.push(m);
            if (by.length) h = by;
          }
          if (!h.length || h[0].imp !== a.imp) { moved++; continue; }
          same++;
        }
        for (const a of applied) {
          if (a.binary !== name || a.kind === 'raw') continue;
          const cB = (t.classes || []).find((c) => c.name === a.cls);
          const cA = cls2.find((c) => c.name === a.cls);
          if (cB && cA && cB.methods.length !== cA.methods.length) tableBad++;
        }
        bin.reparse = same + '/' + bin.fns;
        if (moved) {
          res.ok = false;
          res.checks.push({ k: 'err', m: short + ': ' + moved + ' hàm bị lệch địa chỉ sau khi vá' });
        }
        if (tableBad) {
          res.ok = false;
          res.checks.push({ k: 'err', m: short + ': bảng method của class license bị đổi (' + tableBad + ')' });
        }
        if (!moved && !tableBad) {
          res.checks.push({ k: 'ok', m: short + ': parse lại ' + same + '/' + bin.fns + ' hàm — địa chỉ và bảng class không đổi' });
        }
      }

      res.bytes += list.reduce((s, w) => s + w.len, 0);
      res.binaries.push(bin);
      log('  ✓ ' + short + ': ' + bin.fns + ' hàm, ' + d.diff + ' byte đổi, ngoài vùng vá ' + d.outside, d.outside ? 'err' : 'ok');
    }

    return res;
  }

  /** Chẩn đoán: tên hàm đọc được bao nhiêu %, có khối chống sửa, có dấu hiệu khoá server. */
  function diagnose(targets, planLike) {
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
    /* độ tin cậy: hàm được vá có nằm trong class nghi license không? */
    const LIC = /(licen|activ|authoriz|unlock|premium|paywall|entitle|keymanager|keyview|keyui|serial|trial|vip)/i;
    const list = (planLike || []).filter((p) => p && p.kind !== 'raw');   /* v21: vá tầng sâu không tính vào tỉ lệ class license */
    let lc = 0;
    for (const p of list) if (p && p.cls && LIC.test(p.cls)) lc++;
    out.licenseRatio = list.length ? Math.round((lc / list.length) * 100) : 0;
    out.classesPatched = Array.from(new Set(list.map((p) => p.cls).filter(Boolean)));
    return out;
  }

  /** Mở lại đúng entry đã nén trong ZIP, tính CRC và so các vùng vá. */
  async function verifyItemStream(item, windows) {
    /* data có thể là Blob (file nén lại) hoặc Uint8Array (file ghi thẳng) -> đưa về Blob */
    if (item && typeof item.data !== 'object' || item.data === null) { /* giữ nguyên */ }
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
        if (w.text) { winOk++; }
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
      while (true) {
        const { done, value } = await rd.read();
        if (done) break;
        scan(value);
      }
    } else {
      return { ok: false, reason: 'method nén ' + item.method, size: 0, crc: 0, winOk: 0, winBad: win.length };
    }
    while (wi < win.length) { wi++; winBad++; }
    return {
      ok: size === item.usize && ((crc ^ 0xFFFFFFFF) >>> 0) === item.crc && winBad === 0,
      size: size, crc: (crc ^ 0xFFFFFFFF) >>> 0, winOk: winOk, winBad: winBad
    };
  }

  /** Kiểm tra gói ZIP vừa đóng: đủ file, file không vá giữ nguyên, file vá mở lại khớp. */
  async function verifyZip(entries, items, patchedNames, added, windows, hooks, changedNames) {
    const res = { ok: true, entries: items.length, checks: [], deep: [] };
    const pset = new Set(patchedNames || []);
    const cset = new Set(changedNames || patchedNames || []);
    const byName = new Map(items.map((i) => [i.name, i]));
    const expect = entries.length + ((added && added.length) || 0);

    if (items.length !== expect) {
      res.ok = false;
      res.checks.push({ k: 'err', m: 'số mục trong ZIP sai: ' + items.length + ' / ' + expect });
    }
    let missing = 0, changed = 0;
    const badNames = [];
    for (const e of entries) {
      const it = byName.get(e.name);
      if (!it) { missing++; continue; }
      if (cset.has(e.name)) {
        /* file cố ý sửa: binary thì bắt buộc giữ nguyên kích thước (vá tại chỗ),
           plist/rebrand được phép đổi kích thước */
        if (pset.has(e.name) && it.usize !== e.usize) { changed++; badNames.push(e.name + ' (kích thước binary đổi)'); }
      } else if (it.usize !== e.usize || it.crc !== e.crc) {
        changed++;
        badNames.push(e.name + (it.usize !== e.usize ? ' (kích thước)' : ' (CRC)'));
      }
    }
    if (missing) {
      res.ok = false;
      res.checks.push({ k: 'err', m: missing + ' file bị mất khi đóng gói' });
    }
    if (changed) {
      res.ok = false;
      res.checks.push({ k: 'err', m: changed + ' file bị đổi ngoài ý muốn: ' + badNames.slice(0, 3).join(', ') });
    }
    if (!missing && !changed) {
      res.checks.push({ k: 'ok', m: 'ZIP đủ ' + items.length + ' mục · các file không vá giữ nguyên CRC' });
    }

    for (const name of cset) {
      const it = byName.get(name);
      if (!it) continue;
      const ws = (pset.has(name) && windows && windows.get) ? (windows.get(name) || []) : [];
      let d;
      try {
        d = await verifyItemStream(it, ws);
      } catch (err) {
        d = { ok: false, reason: err.message, winBad: ws.length, winOk: 0 };
      }
      res.deep.push({ name: name, ok: d.ok, size: d.size, winOk: d.winOk, winBad: d.winBad });
      if (!d.ok) {
        res.ok = false;
        res.checks.push({
          k: 'err',
          m: name.split('/').pop() + ': mở lại từ ZIP không khớp' +
            (d.reason ? ' (' + d.reason + ')' : ' · ' + (d.winBad || 0) + ' vùng vá sai')
        });
      } else {
        res.checks.push({ k: 'ok', m: name.split('/').pop() + ': mở lại từ ZIP khớp 100% (' + d.winOk + ' vùng vá)' });
      }
      if (hooks && hooks.progress) hooks.progress(1, 'mở lại ' + name.split('/').pop());
    }
    return res;
  }

  /** Ghép kết quả kiểm tra thành kết luận cho người dùng. */
  function finalVerdict(v, z, meta) {
    const d = (v && v.diagnosis) || {};
    const okBytes = !!(v && v.ok);
    const okZip = !!(z && z.ok);
    const fns = (v && v.fns) || 0;
    const bytes = (v && v.bytes) || 0;
    /* dylib quảng cáo: nhúng vào có làm app văng không (kiểm tra trước khi nhúng) */
    const inj = (v && v.injection) || null;
    const injBad = !!(inj && inj.level === 'bad');
    const injErr = inj ? inj.items.filter((i) => i.k === 'err').map((i) => i.m) : [];
    const good = okBytes && okZip; /* dylib loi khong lam hong file - xu ly rieng o duoi */

    /* Khả năng qua được license — dựa trên dấu hiệu tĩnh, KHÔNG phải kết quả kiểm tra file */
    const reasons = [];
    let score = 0;
    if ((d.readable || 0) < 50) { score += 2; reasons.push('tên hàm chỉ đọc được ' + (d.readable || 0) + '% (packer mã hoá)'); }
    else if ((d.readable || 0) < 80) { score += 1; reasons.push('tên hàm đọc được ' + (d.readable || 0) + '%'); }
    if (d.protected && d.protected.length) { score += 1; reasons.push(d.protected.length + ' khối chống sửa (' + d.protected.slice(0, 3).join(', ') + ')'); }
    if (d.serverHint && d.serverHint.length) { score += 1; reasons.push(d.serverHint.length + ' hàm nghi hỏi server'); }
    if (fns > 0 && fns < 3) { score += 1; reasons.push('chỉ vá được ' + fns + ' hàm'); }
    const blindMeta = (meta && meta.blind) || null;
    const patchedCls = (d.classesPatched || []).join(' ');
    const gateIsh = /gate|key|licen|unlock|activ|premium|vip|crack|check|auth|verif|valid|paywall|menu|mod|sys/i.test(patchedCls);
    if (gateIsh) {
      reasons.push('vá đúng class gate của mod menu (' + (d.classesPatched || []).slice(0, 2).join(', ') + ') nhưng tên hàm bị giấu nên không chấm % được');
    } else if ((d.licenseRatio || 0) < 30) {
      score += 3;
      reasons.push('hàm vá nằm ở class KHÔNG liên quan license (' + ((d.classesPatched || []).slice(0, 3).join(', ') || '?') + ') → dễ vá trượt');
    } else if ((d.licenseRatio || 0) < 60) {
      score += 1;
      reasons.push('chỉ ' + d.licenseRatio + '% hàm vá thuộc class license');
    }
    let chance = score >= 3 ? 'thấp' : score >= 1 ? 'vừa' : 'cao';
    /* Vá liều: không đọc được tên hàm → không thể biết trúng hay trượt, luôn hạ xuống THẤP */
    const blind = (meta && meta.blind) || null;
    if (blind) {
      chance = 'thấp';
      reasons.push('vá liều ' + blind.fns + ' getter trong class ' + (blind.classes || []).slice(0, 2).join(', ') + ' (selector bị mã hoá ' + blind.selRatio + '%)');
    }
    const chanceTxt = chance === 'cao' ? 'CAO' : chance === 'vừa' ? 'VỪA' : 'THẤP';

    /* ---- v21: gói không có license ObjC → đã vá bằng tầng sâu ---- */
    const anti = (meta && meta.anti) || null;
    const layersMeta = (meta && meta.layers) || null;
    const LY = layersMeta || { objc: 0, symbol: 0, string: 0, stub: 0, details: [], binaries: [] };
    const deepTotal = (LY.symbol || 0) + (LY.string || 0) + (LY.stub || 0);
    const ANTI_CAT_VI = {
      jailbreak: 'máy jailbreak', resign: 'chữ ký / mobileprovision',
      debug: 'debugger', integrity: 'toàn vẹn binary', hook: 'hook / tweak'
    };
    const layerLine = layersMeta
      ? { k: 'dim', m: 'Các lớp đã vá: ObjC ' + (LY.objc || 0) + ' · ký hiệu hàm ' + (LY.symbol || 0) + ' · chuỗi phát hiện ' + (LY.string || 0) + ' · anti-debug ' + (LY.stub || 0) }
      : null;
    const layerDetailLines = (LY.details || []).slice(0, 10).map((d) => ({
      k: 'dim', m: '   · [' + d.layer + '] ' + d.binary + ' — ' + d.name + ' (' + d.why + ')'
    }));
    const sigLine = (v && v.signatures)
      ? { k: v.signatures.unsigned && v.signatures.unsigned.length ? 'warn' : 'dim',
          m: 'Chữ ký binary: ' + v.signatures.signed + '/' + v.signatures.checked + ' đã ký'
            + (v.signatures.unsigned && v.signatures.unsigned.length ? ' · thiếu: ' + v.signatures.unsigned.slice(0, 3).join(', ') : '') }
      : null;
    const injLine = inj ? {
      k: injBad ? 'err' : inj.level === 'warn' ? 'warn' : 'ok',
      m: 'Dylib quảng cáo: ' + (injBad ? 'KHÔNG nhúng (app sẽ văng)' : inj.level === 'warn' ? 'nhúng được, có cảnh báo' : 'nhúng an toàn')
        + (inj.items.filter((i) => i.k === 'err').length ? ' · lỗi: ' + inj.items.filter((i) => i.k === 'err')[0].m : '')
    } : null;

    /* ---- v22: GAME ONLINE có anti-cheat (ACE/Tencent…) ----
       Vẫn xuất file bình thường, nhưng nói đúng: đã xử lý gì, còn cái gì nằm trên server.
       Không dùng câu "không có license để bẻ" làm tiêu đề nữa. */
    const ac = (meta && meta.antiCheat) || null;
    if (ac) {
      const names = (ac.found || []).map((x) => x.name);
      const ent = (meta && meta.ent) || null;
      const lines4 = [];
      lines4.push({ k: good ? 'ok' : 'err', m: '① Byte trong binary: ' + (okBytes ? 'ĐẠT' : 'KHÔNG ĐẠT') + ' — ' + fns + ' điểm / ' + bytes + ' byte, đổi ngoài vùng vá: ' + ((v && v.outside) || 0) });
      lines4.push({ k: good ? 'ok' : 'err', m: '② Đóng gói IPA: ' + (okZip ? 'ĐẠT' : 'KHÔNG ĐẠT') + ' — mở lại từ ZIP, đối chiếu CRC từng file' });
      if (layerLine) lines4.push(layerLine);
      if (ent && ent.changed) {
        lines4.push({ k: 'ok', m: '③ Quyền (entitlements): ĐÃ SỬA — bỏ ' + ent.removed.length + ' quyền chỉ bản App Store mới có → ký bằng Apple ID free được, hết cảnh cài xong văng' });
      } else if (ent) {
        lines4.push({ k: 'dim', m: '③ Quyền (entitlements): gói vốn đã ký lại được, không phải sửa' });
      }
      lines4.push({ k: 'warn', m: '④ Lớp bảo vệ có trong gói: ' + names.join(' · ') });
      layerDetailLines.slice(0, 6).forEach((l) => lines4.push(l));
      if (injLine) lines4.push(injLine);
      if (sigLine) lines4.push(sigLine);
      const risks4 = [
        'Gói này là game online: skin / tướng / kim cương / VIP nằm trên server nhà phát hành — không có dòng code nào trong file để mở, vá byte không đổi được số dư.',
        'Máy đã jailbreak thì lớp ' + names[0] + ' sẽ đá ra ("device has been jailbroken"); muốn chơi thì dùng máy không jailbreak.',
        'Phải ký lại trước khi cài (ESign / Sideloadly / TrollStore). Ký xong mở app — nếu vẫn văng thì gửi file log .ips, đọc là biết chết ở đâu.',
        'Kiểm tra này chứng minh file đúng từng byte và đóng gói nguyên vẹn; chạy được hay không phải cài thử trên máy.'
      ];
      return {
        level: good ? 'anti' : 'fail', good: good, canDownload: good,
        headline: good ? '✅ XONG — ' + fns + ' ĐIỂM ĐÃ VÁ · QUYỀN ĐÃ SỬA · FILE ĐÚNG TỪNG BYTE' : '❌ KIỂM TRA KHÔNG ĐẠT — ĐỪNG TẢI',
        sub: good
          ? 'Đã vá ' + fns + ' điểm phát hiện môi trường và sửa quyền để ký lại bằng Apple ID free được. Tải về → ký → cài.'
          : 'Bản vá lỗi byte hoặc đóng gói sai, tải về cũng không cài được.',
        lines: lines4, risks: risks4,
        fns: fns, bytes: bytes, chance: 'n/a', chanceTxt: 'không áp dụng',
        reasons: [], anti: anti, antiCheat: ac, ent: ent, layers: layersMeta
      };
    }

    if (anti) {
      const cats = (anti.cats || []).map((c) => ANTI_CAT_VI[c] || c);
      const clsList = (anti.classes || []);
      const lines2 = [];
      lines2.push({ k: good ? 'ok' : 'err', m: '① Byte trong binary: ' + (okBytes ? 'ĐẠT' : 'KHÔNG ĐẠT') + ' — ' + fns + ' điểm / ' + bytes + ' byte, đổi ngoài vùng vá: ' + ((v && v.outside) || 0) });
      lines2.push({ k: good ? 'ok' : 'err', m: '② Đóng gói IPA: ' + (okZip ? 'ĐẠT' : 'KHÔNG ĐẠT') + ' — mở lại từ ZIP, đối chiếu CRC từng file' });
      if (layerLine) lines2.push(layerLine);
      lines2.push({ k: 'ok', m: '③ Điểm chặn đã xử lý: ' + fns + ' — ' + cats.join(', ') });
      lines2.push({ k: 'dim', m: '④ Class đã sửa: ' + clsList.slice(0, 5).join(', ') + (clsList.length > 5 ? '…' : '') });
      layerDetailLines.forEach((l) => lines2.push(l));
      if (injLine) lines2.push(injLine);
      if (sigLine) lines2.push(sigLine);
      const risks2 = [
        'Chữ ký cũ đã hỏng — phải ký lại bằng Sideloadly / ESign / TrollStore, không ký là văng ngay.',
        'Khoá kiểu IL2CPP (code C# trong game) không sửa được bằng byte trong file — cần script Frida hoặc bản mod có sẵn.',
        'Mua bán trong app (skin, kim cương, VIP…) do server quyết định — vá file không đổi được số dư.',
        'Kiểm tra này chứng minh file đúng byte + đóng gói nguyên vẹn. Phải cài thử trên máy mới biết chạy.'
      ];
      const headTxt = good ? '✅ ĐÃ XỬ LÝ ' + fns + ' ĐIỂM CHẶN — FILE ĐÚNG TỪNG BYTE' : '❌ KIỂM TRA KHÔNG ĐẠT — ĐỪNG TẢI';
      const subTxt = good
        ? 'Đã vá ' + fns + ' điểm (' + cats.join(', ') + ') — đây là thứ làm app thoát ngay sau khi ký lại. Tải về, ký lại rồi cài thử.'
        : 'Bản vá bị lỗi byte hoặc đóng gói sai. Tải về cũng không cài được.';
      return {
        level: good ? 'anti' : 'fail', good: good, canDownload: good,
        headline: headTxt, sub: subTxt, lines: lines2, risks: risks2,
        fns: fns, bytes: bytes, chance: 'n/a', chanceTxt: 'không áp dụng',
        reasons: [], anti: anti, layers: layersMeta
      };
    }

    /* ---- CHỈ TẦNG SÂU: gói không có ObjC (Unity IL2CPP / Swift / C++ / Flutter) ---- */
    if (layersMeta && !layersMeta.objc && deepTotal) {
      const bd = [];
      if (LY.symbol) bd.push(LY.symbol + ' ký hiệu hàm');
      if (LY.string) bd.push(LY.string + ' chuỗi phát hiện');
      if (LY.stub) bd.push(LY.stub + ' chặn debugger');
      const lines3 = [];
      lines3.push({ k: good ? 'ok' : 'err', m: '① Byte trong binary: ' + (okBytes ? 'ĐẠT' : 'KHÔNG ĐẠT') + ' — ' + fns + ' điểm / ' + bytes + ' byte, đổi ngoài vùng vá: ' + ((v && v.outside) || 0) });
      lines3.push({ k: good ? 'ok' : 'err', m: '② Đóng gói IPA: ' + (okZip ? 'ĐẠT' : 'KHÔNG ĐẠT') + ' — mở lại từ ZIP, đối chiếu CRC từng file' });
      lines3.push(layerLine);
      lines3.push({ k: 'ok', m: '③ Đã vá: ' + bd.join(' · ') + ' — trên ' + ((LY.binaries || []).join(', ') || 'binary chính') });
      layerDetailLines.forEach((l) => lines3.push(l));
      if (injLine) lines3.push(injLine);
      if (sigLine) lines3.push(sigLine);
      const risks3 = [
        'Chữ ký cũ đã hỏng — phải ký lại bằng Sideloadly / ESign / TrollStore.',
        'Gói này không có bảng hàm ObjC nên khoá (nếu nằm trong code C#/IL2CPP) phải vá lúc chạy: dùng script Frida kèm theo, hoặc bản mod có sẵn.',
        'Mua bán trong app do server quyết định — vá file không đổi được số dư.'
      ];
      return {
        level: good ? 'ok' : 'fail', good: good, canDownload: good,
        headline: good ? '✅ ĐÃ VÁ ' + fns + ' ĐIỂM — FILE ĐÚNG TỪNG BYTE' : '❌ KIỂM TRA KHÔNG ĐẠT — ĐỪNG TẢI',
        sub: good ? 'Gói không có bảng hàm ObjC (game Unity / app Swift / C++), em vá ở tầng khác: ' + bd.join(' · ')
          + '. Tải về → ký lại → cài thử. Nếu vẫn đòi key, tải script Frida bên dưới.' : 'Bản vá bị lỗi byte hoặc đóng gói sai.',
        lines: lines3, risks: risks3,
        fns: fns, bytes: bytes, chance: 'n/a', chanceTxt: 'không áp dụng',
        reasons: [], layers: layersMeta
      };
    }

    let level, headline, sub, canDownload;
    if (injBad) {
      /* dylib KHONG duoc nhung (engine tu bo) -> van giao ban da va license, khong co quang cao */
      level = 'warn';
      headline = '⚠️ ĐÃ VÁ ' + fns + ' HÀM — NHƯNG KHÔNG NHÚNG ĐƯỢC DYLIB QUẢNG CÁO';
      sub = 'Bản tải về KHÔNG có dylib (em tự bỏ phần nhúng): ' + injErr.slice(0, 2).join(' · ') +
        '. License đã vá bình thường — muốn có quảng cáo thì phải sửa dylib rồi làm lại.';
      canDownload = good;
    } else if (!good) {
      level = 'fail';
      headline = '❌ KIỂM TRA KHÔNG ĐẠT — ĐỪNG TẢI';
      sub = 'Bản vá bị lỗi byte hoặc đóng gói sai. Tải về cũng không cài được.';
      canDownload = false;
    } else if (chance === 'thấp') {
      level = 'warn';
      headline = (blind ? '⚠️ ĐÃ VÁ LIỀU ' + fns + ' HÀM — PHẢI CÀI THỬ MỚI BIẾT'
        : '⚠️ ĐÃ VÁ ' + fns + ' HÀM — NHƯNG KHẢ NĂNG QUA LICENSE: THẤP');
      sub = 'File đúng byte, tải được. Điểm cần để ý: ' + reasons.join(' · ') + '. Cài thử rồi báo em chỗ còn chặn, em chỉnh tiếp.';
      canDownload = true;
    } else if (chance === 'vừa') {
      level = 'warn2';
      headline = '✅ ĐÃ VÁ ' + fns + ' HÀM — FILE ĐÚNG TỪNG BYTE (khả năng: vừa)';
      sub = 'Tải được. Còn rủi ro: ' + reasons.join(' · ') + '. Ký lại rồi cài thử.';
      canDownload = true;
    } else {
      level = 'ok';
      headline = '✅ ĐÃ VÁ ' + fns + ' HÀM — FILE ĐÚNG TỪNG BYTE';
      sub = 'Tải được. Ký lại bằng Sideloadly / Esign / TrollStore rồi cài.';
      canDownload = true;
    }

    const lines = [];
    lines.push({ k: good ? 'ok' : 'err', m: '① Byte trong binary: ' + (okBytes ? 'ĐẠT' : 'KHÔNG ĐẠT') + ' — ' + fns + ' hàm / ' + bytes + ' byte, đổi ngoài vùng vá: ' + ((v && v.outside) || 0) });
    lines.push({ k: good ? 'ok' : 'err', m: '② Đóng gói IPA: ' + (okZip ? 'ĐẠT' : 'KHÔNG ĐẠT') + ' — mở lại từ ZIP, đối chiếu CRC từng file' });
    lines.push({ k: 'dim', m: '③ Class: ' + (d.classes || 0) + ' · method: ' + (d.methods || 0) + ' · tên hàm đọc được: ' + (d.readable || 0) + '%' });
    if (layerLine) lines.push(layerLine);
    layerDetailLines.slice(0, 5).forEach((l) => lines.push(l));
    lines.push({ k: (d.protected && d.protected.length) ? 'warn' : 'dim', m: '④ Chống sửa: ' + ((d.protected && d.protected.length) ? d.protected.join(', ') : 'không thấy') });
    if (d.extraText && d.extraText.length) lines.push({ k: 'dim', m: '⑤ Segment code phụ: ' + d.extraText.join(', ') + ' (code bị dời chỗ, vẫn vá được)' });
    if (d.classesPatched && d.classesPatched.length) {
      lines.push({
        k: (d.licenseRatio || 0) >= 60 ? 'ok' : 'warn',
        m: '⑥ Class đã vá: ' + d.classesPatched.slice(0, 4).join(', ') +
          (d.classesPatched.length > 4 ? '…' : '') + (blindMeta
            ? ' · vá liều trong class gate (tên hàm bị giấu → không chấm % được)'
            : ' · ' + (d.licenseRatio || 0) + '% thuộc nhóm license')
      });
    }
    lines.push({ k: chance === 'cao' ? 'ok' : chance === 'vừa' ? 'warn' : 'err', m: '⑦ Khả năng qua license: ' + chanceTxt + ' — ' + (reasons.length ? reasons.join(' · ') : 'không thấy dấu hiệu cản') });
    if (inj) {
      const bad = inj.items.filter((i) => i.k === 'err');
      const warn = inj.items.filter((i) => i.k === 'warn');
      const head = injBad ? '✖ KHÔNG nhúng (app sẽ văng)' : inj.level === 'warn' ? '⚠ nhúng được, có cảnh báo' : '✔ nhúng an toàn';
      lines.push({
        k: injBad ? 'err' : inj.level === 'warn' ? 'warn' : 'ok',
        m: '⑧ Dylib quảng cáo: ' + head + ' — ' + inj.path.split('/').pop() +
          (bad.length ? ' · lỗi: ' + bad[0].m : '') + (warn.length ? ' · ' + warn.length + ' cảnh báo' : '')
      });
      inj.items.forEach((it) => {
        if (it.k === 'err' || it.k === 'warn' || it.k === 'info') {
          lines.push({ k: it.k === 'err' ? 'err' : it.k === 'warn' ? 'warn' : 'dim', m: '    · ' + it.m });
        }
      });
    }

    if (blind) {
      lines.push({
        k: 'warn',
        m: '⑨ Cách vá: VÁ LIỀU — ' + blind.fns + ' hàm getter trong ' + (blind.classes || []).join(', ') +
          ' · tên hàm bị mã hoá ' + blind.selRatio + '% (engine đoán theo hình dạng code, không đọc được tên)'
      });
    }

    const risks = [];
    risks.push('Chữ ký cũ đã hỏng — phải ký lại, không ký là văng ngay.');
    if (blind) risks.push('Vá liều = đoán: hàm getter được ép trả 1. Có thể mở được khoá, cũng có thể làm sai logic (sai số liệu, văng khi mở menu). Bắt buộc cài thử trên máy trước khi giao khách.');
    if (inj && inj.level === 'ok') risks.push('Dylib quảng cáo: đã kiểm tra header/__RESTRICT/kiến trúc/minOS — nhúng được. Nhưng lúc chạy dylib mở Safari bằng link của bạn: nếu máy không có Safari hoặc link sai là không mở được (app vẫn sống).');
    if (d.serverHint && d.serverHint.length) risks.push('Có hàm nghi hỏi server (' + d.serverHint[0] + ') → nếu vẫn đòi key thì là khoá phía server, vá file không cứu được.');
    risks.push('Kiểm tra này chứng minh file đúng byte + đóng gói nguyên vẹn. Không chứng minh app chạy trên máy — cái đó phải cài thử.');

    return {
      level: level, good: good, canDownload: canDownload, headline: headline, sub: sub,
      lines: lines, risks: risks, fns: fns, bytes: bytes,
      chance: chance, chanceTxt: chanceTxt, reasons: reasons
    };
  }

  /** Sinh script Frida để vá lúc chạy cho game Unity/IL2CPP (dùng đúng tên hàm đã quét trong metadata). */
  function buildUnityFridaScript(meta) {
    const samples = ((meta && meta.samples) || []).filter(Boolean).slice(0, 80);
    const app = (meta && meta.app) ? String(meta.app) : 'game Unity (IL2CPP)';
    const L = [];
    L.push('/* ' + app + ' - hook Unity/IL2CPP luc chay (sinh tu metadata cua goi) */');
    L.push('/*');
    L.push(' * Dung:');
    L.push(' *   1) May iPhone da jailbreak, hoac TrollStore + frida-server dang chay.');
    L.push(' *   2) May tinh: pip install frida-tools');
    L.push(' *   3) frida -U -f <BUNDLE_ID> -l unity_hook.js --no-pause');
    L.push(' * Log se in ra [HIT] ten ham + class moi khi game goi ham nghi license.');
    L.push(' */');
    L.push('(function () {');
    L.push("  'use strict';");
    L.push('  var NAMES = ' + JSON.stringify(samples) + ';');
    L.push("  var KEYS = ['unlock','licen','activat','premium','purchase','receipt','entitle','trial','subscri','vip'];");
    L.push('  var hooked = {}, hits = 0, seen = 0;');
    L.push('  function want(n) {');
    L.push("    var s = String(n || '').toLowerCase();");
    L.push('    if (!s) return false;');
    L.push('    for (var i = 0; i < NAMES.length; i++) if (s === String(NAMES[i]).toLowerCase()) return true;');
    L.push('    for (var j = 0; j < KEYS.length; j++) if (s.indexOf(KEYS[j]) >= 0) return true;');
    L.push('    return false;');
    L.push('  }');
    L.push('  function exp(n) {');
    L.push('    try { var p = Module.getExportByName(null, n); if (p) return p; } catch (e) {}');
    L.push("    try { return Module.getExportByName('UnityFramework', n); } catch (e) {}");
    L.push('    return null;');
    L.push('  }');
    L.push("  function need(n) { var p = exp(n); if (!p) throw new Error('thieu export ' + n); return p; }");
    L.push('  var A;');
    L.push('  try {');
    L.push('    A = {');
    L.push("      dg: new NativeFunction(need('il2cpp_domain_get'), 'pointer', []),");
    L.push("      ga: new NativeFunction(need('il2cpp_domain_get_assemblies'), 'pointer', ['pointer', 'pointer']),");
    L.push("      ai: new NativeFunction(need('il2cpp_assembly_get_image'), 'pointer', ['pointer']),");
    L.push("      ic: new NativeFunction(need('il2cpp_image_get_class_count'), 'uint32', ['pointer']),");
    L.push("      ig: new NativeFunction(need('il2cpp_image_get_class'), 'pointer', ['pointer', 'uint32']),");
    L.push("      cn: new NativeFunction(need('il2cpp_class_get_name'), 'pointer', ['pointer']),");
    L.push("      cnsp: new NativeFunction(need('il2cpp_class_get_namespace'), 'pointer', ['pointer']),");
    L.push("      cm: new NativeFunction(need('il2cpp_class_get_methods'), 'pointer', ['pointer', 'pointer']),");
    L.push("      mn: new NativeFunction(need('il2cpp_method_get_name'), 'pointer', ['pointer']),");
    L.push("      rt: new NativeFunction(need('il2cpp_method_get_return_type'), 'pointer', ['pointer']),");
    L.push("      tt: new NativeFunction(need('il2cpp_type_get_type'), 'uint32', ['pointer'])");
    L.push('    };');
    L.push("  } catch (e) { console.log('[Zaka] khong dung duoc il2cpp: ' + e.message); return; }");
    L.push('  function cstr(p) { try { return p.isNull() ? "" : p.readUtf8String(); } catch (e) { return ""; } }');
    L.push('  function hookAt(addr, label, isBool, isInt) {');
    L.push('    var key = addr.toString();');
    L.push('    if (hooked[key]) return;');
    L.push('    hooked[key] = 1;');
    L.push('    try {');
    L.push('      Interceptor.attach(addr, {');
    L.push('        onEnter: function () { this.t0 = Date.now(); },');
    L.push('        onLeave: function (ret) {');
    L.push('          hits++;');
    L.push("          console.log('[HIT] ' + label + ' -> tra ' + (isBool ? 'TRUE' : (isInt ? '1' : 'nguyen ban')));");
    L.push('          if (isBool) ret.replace(1);');
    L.push('          else if (isInt) ret.replace(1);');
    L.push('        }');
    L.push('      });');
    L.push("      console.log('[Zaka] da hook ' + label);");
    L.push("    } catch (e) { console.log('[Zaka] hook loi ' + label + ': ' + e.message); }");
    L.push('  }');
    L.push('  function scan() {');
    L.push('    var dom = A.dg();');
    L.push('    if (dom.isNull()) { console.log("[Zaka] chua co domain - doi game load xong roi chay lai"); return false; }');
    L.push('    var cnt = Memory.alloc(Process.pointerSize);');
    L.push('    var arr = A.ga(dom, cnt);');
    L.push('    var n = cnt.readULong();');
    L.push("    console.log('[Zaka] so assembly: ' + n);");
    L.push('    for (var i = 0; i < n; i++) {');
    L.push('      var asm = arr.add(i * Process.pointerSize).readPointer();');
    L.push('      var img = A.ai(asm);');
    L.push('      if (img.isNull()) continue;');
    L.push('      var cc = A.ic(img);');
    L.push('      for (var c = 0; c < cc; c++) {');
    L.push('        var k = A.ig(img, c);');
    L.push('        if (k.isNull()) continue;');
    L.push('        var cname = cstr(A.cn(k));');
    L.push('        var ns = cstr(A.cnsp(k));');
    L.push("        var iter = Memory.alloc(Process.pointerSize);");
    L.push('        iter.writePointer(NULL);');
    L.push('        var m;');
    L.push('        while (!(m = A.cm(k, iter)).isNull()) {');
    L.push('          var mname = cstr(A.mn(m));');
    L.push('          seen++;');
    L.push('          if (want(mname)) {');
    L.push('            var ty = A.tt(A.rt(m));');
    L.push('            var addr = m.readPointer();');
    L.push('            if (!addr.isNull()) hookAt(addr, (ns ? ns + "." : "") + cname + "." + mname, ty === 2, ty === 8);');
    L.push('          }');
    L.push('        }');
    L.push('      }');
    L.push('    }');
    L.push("    console.log('[Zaka] da quet ' + seen + ' ham, hook ' + Object.keys(hooked).length + ', hook co san ' + zakaReady());");
    L.push('    return Object.keys(hooked).length > 0;');
    L.push('  }');
    L.push('  function zakaReady() { return 1; }');
    L.push('  var ok = scan();');
    L.push("  if (!ok) { console.log('[Zaka] chua hook duoc ham nao. Thu: doi game vao man hinh dang nhap roi chay lai script, hoac gui ten ham trong log cho Zaka.'); }");
    L.push("  console.log('[Zaka] xong. Gio bam vao phan bi khoa key de xem [HIT] xuat hien khong.');");
    L.push('})();');
    return L.join('\n') + '\n';
  }

  const API = {

    KIND_LABEL, buildPatch, decodePatch, loadSlices, looksLikeMachO, parseClasses,
    licenseScore, autoPlan, guessKind, findMethod, applyPlan, summarize,
    injectDylibLoad, listLoadDylibs, rebrandStrings, renamePlist, parseBplist, xmlPlistDoc,
    signMachOAdHoc, verifyAdHocSignature, codeSigInfo,
    zipList, readEntry, readPrefix, entryDataOffset, writeZip, writeZipToBlob,
    makeReader, crc32, deflateToBlob, isBinaryCandidate, candidateRank,
    detectAppName, findMainBinary, listCandidates, scanForLicense, autoPatch, buildItems,
    verifyPatchBytes, verifyZip, verifyItemStream, finalVerdict, diagnose, patchWindows,
    getterShape, blindPlan, selectorStats, checkInjection, preflightDylib,
    antiDetectPlan, buildAntiTargets, ANTI_RULES,
    buildUnityFridaScript,
    CPU_ARM64, CPU_ARM64_32, CPU_X86_64
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
    /* Kiểm tra nhanh rủi ro văng khi ký lại / cài: cryptid, __RESTRICT, toàn vẹn, quyền */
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

  /* Bản chẩn đoán thống nhất cho target/plan để tránh bị ghi đè */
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

  global.ZP = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
