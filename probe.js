/* probe.js — soi gói IPA: class license + mức bảo vệ. credit Oreo Tool */
(function () {
  'use strict';
  const ZP = window.ZP;
  const $ = (s) => document.querySelector(s);

  const BOOL_SEL = /^(isunlocked|unlocked|ispremium|ispro|islicensed|licensed|isactivated|activated|authorized|isauthorized|isregistered|registered|ispurchased|ispaid|paid|isvalid|valid|hastrial|isvip|vip|canuse|isallowed)$/i;
  const GATE_SEL = /(withunlocked|requirelicense|checklicense|verifylicense|validatepurchase|^gate|gatewith|isgate)/i;
  const NOISE_SEL = /^(set)?(delegate|aggregate|navigate|investigate|gateway|label|button|view|layer|icon|title|font|color|frame|height|width|index|cell|badge|timestamp|notification|target|number|count|type|state|status|message):?$/i;
  const CLS_WORD = /(licen|authoriz|auth|activat|entitle|paywall|purchase|premium|vip|member|subscri|unlock|key|serial|trial|gate)/i;

  const PROTO_SECT = ['__integrity', '__intseal', '__dcb_trap', '__virt_map', '__virt_entries', '__PROTECT'];

  function printableRatio(sl, sec) {
    if (!sec) return 1;
    const n = Math.min(sec.size, 400000);
    const buf = sl.read(sec.addr, n);
    if (!buf) return 0;
    let ok = 0, tot = 0;
    for (let i = 0; i < buf.length; i++) {
      const c = buf[i];
      if (c === 0) continue;
      tot++;
      if (c >= 32 && c < 127) ok++;
    }
    return tot ? ok / tot : 1;
  }

  function probeSlice(sl, name) {
    const cls = ZP.parseClasses(sl);
    const flags = [];
    const secNames = new Set(sl.sections.map((s) => s.name));
    for (const p of PROTO_SECT) if (secNames.has(p)) flags.push('khối chống sửa: ' + p);
    if (secNames.has('__PRIME_TEXT')) flags.push('segment code phụ: __PRIME_TEXT');
    let badSel = 0, totSel = 0;
    for (const c of cls) for (const m of c.methods) {
      totSel++;
      const ok = m.sel && m.sel.length >= 3 && /^[\x20-\x7e]+$/.test(m.sel) && /[A-Za-z]{2}/.test(m.sel);
      if (!ok) badSel++;
    }
    const r = totSel ? 1 - badSel / totSel : 1;
    if (r < 0.8) flags.push('tên hàm bị mã hoá (chỉ ' + Math.round(r * 100) + '% đọc được)');
    const withM = cls.filter((c) => c.methods.length > 0).length;
    if (cls.length > 0 && withM === 0) flags.push('classlist có nhưng method list không đọc được (chained/encrypted)');

    const cands = [];
    for (const c of cls) {
      const clsHit = CLS_WORD.test(c.name);
      for (const m of c.methods) {
        if (!m.sel) continue;
        if (NOISE_SEL.test(m.sel)) continue;
        const isBool = BOOL_SEL.test(m.sel.replace(/^set/, ''));
        const isGate = GATE_SEL.test(m.sel);
        if ((isBool || isGate) && (clsHit || /licen|unlock|gatewith|activ|authoriz|premium|vip/i.test(m.sel))) {
          cands.push({ cls: c.name, sel: m.sel, imp: m.imp, kind: isGate ? (m.sel.indexOf(':') >= 0 ? 'gate' : 'bool') : 'bool' });
        }
      }
    }
    return { name, classes: cls.length, methods: cls.reduce((a, c) => a + c.methods.length, 0), flags, cands };
  }

  /* Byte đầu hàm có trùng chữ ký đã vá không? (không cần IPA gốc để so) */
  function patchedKind(sl, imp) {
    const off = sl.va2off(imp);
    if (off < 0) return null;
    const b = sl.b.subarray(off, off + 16);
    for (const kind of ['bool', 'ret0', 'ret5', 'void']) {
      const want = ZP.buildPatch(kind, 1);
      let ok = true;
      for (let i = 0; i < want.length; i++) if (b[i] !== want[i]) { ok = false; break; }
      if (ok) return kind;
    }
    return null;
  }

  async function run(file) {
    const log = $('#log');
    log.textContent = '';
    const say = (t) => { log.textContent += t + '\n'; };
    say('• Đọc IPA…');
    const reader = ZP.makeReader(file);
    const list = await ZP.zipList(reader);
    const entries = list.entries || list;
    const appName = ZP.detectAppName(entries);
    say('• App: ' + appName);
    const cands = await ZP.listCandidates(reader, entries, appName);
    say('• Binary Mach-O tìm thấy: ' + cands.length);
    let anyProtected = false;
    let anyPatched = false;
    for (const c of cands) {
      const entry = c.entry || c;
      const size = entry.usize || entry.size || 0;
      if (size < 20000) continue;
      const data = await reader.readEntry(entry);
      let slices;
      try { slices = ZP.loadSlices(data); } catch (e) { continue; }
      let best = null;
      for (const sl of slices) {
        const p = probeSlice(sl, entry.name);
        if (!best || p.classes > best.classes) { best = p; best.sliceObj = sl; }
      }
      if (!best) continue;
      say('\n■ ' + entry.name.split('/').pop() + '  (' + (size / 1048576).toFixed(1) + ' MB)');
      say('   class: ' + best.classes + ' · method: ' + best.methods);
      if (best.flags.length) {
        anyProtected = true;
        say('   ⚠ BẢO VỆ: ' + best.flags.join(' · '));
      } else {
        say('   ✓ không thấy dấu hiệu mã hoá tên hàm');
      }
      if (best.cands.length) {
        let done = 0;
        say('   hàm license nghi ngờ (' + best.cands.length + '):');
        for (const x of best.cands.slice(0, 14)) {
          const sl0 = best.sliceObj;
          const done0 = patchedKind(sl0, x.imp);
          if (done0) done++;
          say('     - [' + x.cls + ' ' + x.sel + '] → ' + (done0 ? 'ĐÃ VÁ (' + done0 + ')' : 'CHƯA VÁ'));
        }
        say('   → ' + done + '/' + Math.min(best.cands.length, 14) + ' hàm đã được vá trong file này');
        if (done > 0) anyPatched = true;
      } else {
        say('   (không có hàm license đọc được bằng tên)');
      }
    }
    say('\n' + (anyPatched
      ? 'KẾT LUẬN: file này ĐÃ ĐƯỢC VÁ (thấy chữ ký mov w0,#1 ; ret trong hàm license). Không cần IPA gốc để biết — chỉ cần nhìn byte đầu hàm.'
      : 'KẾT LUẬN: file này CHƯA vá (các hàm license vẫn là code gốc).' +
        (anyProtected ? ' Có binary bị bảo vệ → patch mù rất dễ văng app.' : ' Không thấy dấu hiệu bảo vệ → dùng trang chính để patch.')));
  }

  const inp = $('#file');
  $('#drop').addEventListener('click', () => inp.click());
  inp.addEventListener('change', () => { if (inp.files[0]) run(inp.files[0]); });
  const drop = $('#drop');
  ['dragover', 'dragenter'].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add('hot'); }));
  ['dragleave', 'drop'].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.remove('hot'); }));
  drop.addEventListener('drop', (ev) => { const f = ev.dataTransfer.files[0]; if (f) run(f); });
})();
