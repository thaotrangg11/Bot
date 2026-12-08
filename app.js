/* iOSPatch v22 — Điều phối giao diện, kiểm tra lỗi văng & đóng gói IPA */
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);

  const STEPS = [
    { key: 'read', label: 'Đọc cấu trúc IPA' },
    { key: 'audit', label: 'Kiểm tra binary & quyền' },
    { key: 'assets', label: 'Cập nhật tài nguyên' },
    { key: 'pack', label: 'Đóng gói & kiểm chứng CRC' },
    { key: 'done', label: 'Hoàn tất' }
  ];

  const state = {
    file: null,
    blob: null,
    items: null,
    zipName: null,
    started: 0,
    stepIndex: -1,
    running: false
  };

  function fmt(n) {
    if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
    return n + ' B';
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  async function decodeImage(file) {
    if (typeof createImageBitmap === 'function') {
      try { return await createImageBitmap(file); } catch (_) {}
    }
    return await new Promise((res, rej) => {
      const im = new Image();
      const u = URL.createObjectURL(file);
      im.onload = () => { URL.revokeObjectURL(u); res(im); };
      im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('Không đọc được ảnh')); };
      im.src = u;
    });
  }

  async function loadPosterPng() {
    const el = $('#adImg');
    const f = el && el.files && el.files[0];
    if (!f) return null;
    try {
      const src = await decodeImage(f);
      const max = 1672;
      const sw = src.width || src.naturalWidth;
      const sh = src.height || src.naturalHeight;
      const k = Math.min(1, max / Math.max(sw, sh));
      const w = Math.max(1, Math.round(sw * k));
      const h = Math.max(1, Math.round(sh * k));
      const cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      const cx = cv.getContext('2d');
      cx.fillStyle = '#000';
      cx.fillRect(0, 0, w, h);
      cx.drawImage(src, 0, 0, w, h);
      if (src.close) src.close();
      const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
      if (!blob) return null;
      return new Uint8Array(await blob.arrayBuffer());
    } catch (_) {
      return null;
    }
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 1000);
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
  }

  const detailEl = () => ($('#screen-done').hidden ? $('#logDetail') : $('#logDetail2'));

  function detail(msg, cls) {
    const el = detailEl();
    if (!el) return;
    const line = document.createElement('div');
    if (cls) line.className = cls;
    line.textContent = msg;
    el.appendChild(line);
    el.scrollTop = el.scrollHeight;
    const other = el.id === 'logDetail' ? $('#logDetail2') : $('#logDetail');
    if (other) other.appendChild(line.cloneNode(true));
  }

  function renderSteps() {
    $('#logSteps').innerHTML = STEPS.map((s, i) => {
      const st = s.state || 'todo';
      const labelSt = st === 'done' ? 'Xong' : st === 'active' ? 'Đang chạy' : st === 'fail' ? 'Lỗi' : 'Chờ';
      return '<div class="step ' + st + '" data-i="' + i + '"><span>' + esc(s.label) + '</span><span>' + labelSt + '</span></div>';
    }).join('');
    const done = STEPS.filter((s) => s.state === 'done').length;
    $('#stepCount').textContent = done + '/' + STEPS.length;
  }

  function stepActive(key) {
    const i = STEPS.findIndex((s) => s.key === key);
    if (i < 0) return;
    for (let j = 0; j < i; j++) if (STEPS[j].state !== 'done') STEPS[j].state = 'done';
    STEPS[i].state = 'active';
    state.stepIndex = i;
    renderSteps();
  }

  function stepDone(key) {
    const i = STEPS.findIndex((s) => s.key === key);
    if (i >= 0) {
      STEPS[i].state = 'done';
      renderSteps();
    }
  }

  function stepFail() {
    if (state.stepIndex >= 0) STEPS[state.stepIndex].state = 'fail';
    renderSteps();
  }

  function progress(pct, sub) {
    const p = Math.max(0, Math.min(100, pct));
    $('#bar').style.width = p + '%';
    $('#runPct').textContent = Math.round(p) + '%';
    if (sub) $('#runSub').textContent = sub;
  }

  function showScreen(name) {
    $('#screen-start').hidden = name !== 'start';
    $('#screen-run').hidden = name !== 'run';
    $('#screen-done').hidden = name !== 'done';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function renderVerdict(v) {
    const box = $('#verdict');
    if (!box || !v) return;
    box.className = 'verdict ' + (v.ok ? 'ok' : 'fail');
    const lines = (v.lines || []).map((l) => '<div class="vline ' + (l.k || 'dim') + '">' + esc(l.m) + '</div>').join('');
    box.innerHTML =
      '<div class="vhead">' + esc(v.headline) + '</div>' +
      '<div class="vsub">' + esc(v.sub) + '</div>' +
      '<div class="vlines">' + lines + '</div>';
    box.hidden = false;
  }

  /* ---------------- KIỂM TRA LỖI VĂNG IPA ---------------- */
  async function runCrashCheck(file) {
    const box = $('#crashResult');
    if (!box) return;
    if (!file) {
      box.className = 'audit-box warn';
      box.innerHTML = '<div class="audit-head">CHƯA CÓ FILE IPA</div><div class="audit-sub">Chọn hoặc thả file .ipa vào ô phía trên trước.</div>';
      box.hidden = false;
      return;
    }
    box.className = 'audit-box';
    box.innerHTML = '<div class="audit-head">ĐANG KIỂM TRA...</div><div class="audit-sub">' + esc(file.name) + ' (' + fmt(file.size) + ')</div>';
    box.hidden = false;

    try {
      const reader = ZP.makeReader(
        async (a, b) => new Uint8Array(await file.slice(a, b).arrayBuffer()),
        file.size,
        async (a, b) => file.slice(a, b)
      );
      const entries = await ZP.zipList(reader);
      const rep = await ZP.auditCrashRisk(reader, entries);
      box.className = 'audit-box ' + rep.level;
      box.innerHTML =
        '<div class="audit-head">' + esc(rep.headline) + '</div>' +
        '<div class="audit-sub">' + esc(rep.summary) + '</div>' +
        '<ul class="audit-list">' +
        rep.checks.map((c) => '<li class="' + (c.k || 'dim') + '">' + esc(c.m) + '</li>').join('') +
        '</ul>';
    } catch (err) {
      box.className = 'audit-box err';
      box.innerHTML = '<div class="audit-head">LỖI ĐỌC FILE IPA</div><div class="audit-sub">' + esc(err.message || String(err)) + '</div>';
    }
  }

  /* ---------------- SỰ KIỆN KÉO THẢ ---------------- */
  const drop = $('#drop');
  drop.addEventListener('click', () => $('#file').click());
  $('#file').addEventListener('change', (e) => { if (e.target.files[0]) processIpa(e.target.files[0]); });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => {
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) processIpa(f);
  });

  const crashDrop = $('#crashDrop');
  if (crashDrop) {
    crashDrop.addEventListener('click', () => $('#crashFile').click());
    $('#crashFile').addEventListener('change', (e) => { if (e.target.files[0]) runCrashCheck(e.target.files[0]); });
    ['dragenter', 'dragover'].forEach((ev) => crashDrop.addEventListener(ev, (e) => { e.preventDefault(); crashDrop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => crashDrop.addEventListener(ev, (e) => { e.preventDefault(); crashDrop.classList.remove('over'); }));
    crashDrop.addEventListener('drop', (e) => {
      const f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) runCrashCheck(f);
    });
  }

  const btnCheckLoaded = $('#btnCheckLoaded');
  if (btnCheckLoaded) btnCheckLoaded.addEventListener('click', () => runCrashCheck(state.file));

  const adImgEl = $('#adImg');
  if (adImgEl) {
    adImgEl.addEventListener('change', () => {
      const box = $('#adImgPreview');
      const f = adImgEl.files && adImgEl.files[0];
      if (!box) return;
      if (!f) { box.innerHTML = ''; return; }
      const u = URL.createObjectURL(f);
      box.innerHTML = '<img src="' + u + '" alt="preview">';
      const im = box.querySelector('img');
      if (im) im.addEventListener('load', () => URL.revokeObjectURL(u), { once: true });
    });
  }

  function copyLog(el) {
    const txt = el.innerText || '';
    if (navigator.clipboard) navigator.clipboard.writeText(txt).catch(() => {});
    const b = el.id === 'logDetail' ? $('#btnCopy') : $('#btnCopy2');
    if (b) {
      const old = b.textContent;
      b.textContent = 'Đã chép';
      setTimeout(() => (b.textContent = old), 1200);
    }
  }
  $('#btnCopy').addEventListener('click', () => copyLog($('#logDetail')));
  $('#btnCopy2').addEventListener('click', () => copyLog($('#logDetail2')));
  $('#btnRestart').addEventListener('click', reset);

  function reset() {
    state.running = false;
    state.file = null;
    state.blob = null;
    state.items = null;
    state.stepIndex = -1;
    STEPS.forEach((s) => (s.state = 'todo'));
    $('#logDetail').innerHTML = '';
    $('#logDetail2').innerHTML = '';
    $('#stats').innerHTML = '';
    $('#actions').innerHTML = '';
    $('#verdict').hidden = true;
    $('#file').value = '';
    progress(0, 'Sẵn sàng');
    renderSteps();
    showScreen('start');
  }

  function stat(k, v, cls) {
    return '<div class="stat ' + (cls || '') + '"><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div></div>';
  }

  /* ---------------- LUỒNG XỬ LÝ & ĐÓNG GÓI ---------------- */
  async function processIpa(file) {
    if (state.running) return;
    state.running = true;
    state.file = file;
    state.started = Date.now();
    if ($('#btnCheckLoaded')) $('#btnCheckLoaded').hidden = false;

    $('#logDetail').innerHTML = '';
    $('#logDetail2').innerHTML = '';
    STEPS.forEach((s) => (s.state = 'todo'));
    renderSteps();
    showScreen('run');
    $('#runTitle').textContent = 'Đang xử lý ' + file.name;
    progress(5, 'Đọc cấu trúc ZIP...');

    detail('File: ' + file.name + ' (' + fmt(file.size) + ')', 'hi');

    try {
      const reader = ZP.makeReader(
        async (a, b) => new Uint8Array(await file.slice(a, b).arrayBuffer()),
        file.size,
        async (a, b) => file.slice(a, b)
      );

      stepActive('read');
      const entries = await ZP.zipList(reader);
      const appName = ZP.detectAppName(entries);
      if (!appName) throw new Error('Không tìm thấy Payload/*.app hợp lệ trong file IPA.');
      detail('Ứng dụng: ' + appName + '.app (' + entries.length + ' mục)', 'dim');
      stepDone('read');

      stepActive('audit');
      progress(25, 'Kiểm tra Mach-O & entitlements...');
      const audit = await ZP.auditCrashRisk(reader, entries);
      audit.checks.forEach((c) => detail('  [' + c.k.toUpperCase() + '] ' + c.m, c.k === 'err' ? 'err' : c.k === 'warn' ? 'warn' : 'ok'));

      if (audit.level === 'err') {
        const fatalMsg = (audit.checks.find((c) => c.k === 'err') || {}).m || 'Lỗi cấu trúc binary.';
        throw new Error(fatalMsg);
      }

      const replaced = new Map();
      let entRemoved = 0;

      // Sửa quyền entitlements nếu bật
      const fixEntOn = !$('#fixEnt') || $('#fixEnt').checked;
      if (fixEntOn && typeof window.V22 !== 'undefined') {
        const entCands = entries.filter((e) => !/\/$/.test(e.name) && /^Payload\/[^/]+\.app\/[^/]*\.entitlements$/i.test(e.name));
        const pickEnt = entCands.find((e) => /Entitlement\.entitlements$/i.test(e.name)) || entCands[0];
        if (pickEnt) {
          const cur = await ZP.readEntry(reader, pickEnt);
          const fix = window.V22.entitlementFix(window.V22.textOf(cur));
          replaced.set(pickEnt.name, new TextEncoder().encode(fix.xml));
          entRemoved = fix.removed.length;
          detail('Đã cập nhật ' + pickEnt.name.split('/').pop() + ' (loại bỏ ' + entRemoved + ' quyền App Store)', 'ok');
        }
      }
      stepDone('audit');

      stepActive('assets');
      progress(50, 'Cập nhật tài nguyên tuỳ chọn...');
      let launchReplaced = false;
      const posterOn = $('#adOn') && $('#adOn').checked;
      if (posterOn) {
        const png = await loadPosterPng();
        if (png) {
          const pick = entries.find((e) => !/\/$/.test(e.name) && /\/(AOVLaunchScreen|LaunchScreen|SplashScreen)[^/]*\.(png|jpg|jpeg)$/i.test(e.name));
          if (pick) {
            replaced.set(pick.name, png);
            launchReplaced = true;
            detail('Đã thay ảnh khởi động: ' + pick.name.split('/').pop(), 'ok');
          } else {
            detail('Không tìm thấy file ảnh khởi động tiêu chuẩn trong gói — giữ nguyên.', 'dim');
          }
        }
      }

      const brandOn = $('#brandOn') && $('#brandOn').checked;
      const brandName = ($('#brandName') && $('#brandName').value || '').trim();
      let renamed = false;
      if (brandOn && brandName) {
        const infoEntry = entries.find((e) => e.name === 'Payload/' + appName + '.app/Info.plist');
        if (infoEntry) {
          const pb = await ZP.readEntry(reader, infoEntry);
          const r = ZP.renamePlist(pb, brandName);
          replaced.set(infoEntry.name, r.bytes);
          renamed = true;
          detail('Đổi tên ứng dụng: "' + (r.old || appName) + '" -> "' + brandName + '"', 'ok');
        }
      }
      stepDone('assets');

      stepActive('pack');
      progress(75, 'Đóng gói & kiểm chứng CRC32...');
      const items = await ZP.buildItems(reader, entries, replaced, [], {
        progress: (p) => progress(75 + p * 20, 'Đóng gói ' + Math.round(p * 100) + '%')
      });
      const changedNames = Array.from(replaced.keys());
      const zv = await ZP.verifyZip(entries, items, [], [], new Map(), {}, changedNames);
      if (!zv.ok) {
        const badZip = (zv.checks.find((c) => c.k === 'err') || {}).m || 'Lỗi kiểm chứng CRC32 sau khi đóng gói.';
        throw new Error(badZip);
      }
      stepDone('pack');

      stepActive('done');
      progress(100, 'Hoàn tất');
      stepDone('done');

      state.items = items;
      state.zipName = file.name.replace(/\.ipa$/i, '') + '_signed_ready.ipa';
      const canSaveToDisk = typeof window.showSaveFilePicker === 'function' && location.protocol.indexOf('http') === 0;
      if (!canSaveToDisk) {
        state.blob = await ZP.writeZipToBlob(items);
      }

      const secs = ((Date.now() - state.started) / 1000).toFixed(1);
      $('#doneTitle').textContent = 'Hoàn tất xử lý';
      $('#doneSub').textContent = appName + '.app';

      renderVerdict({
        ok: true,
        headline: 'ĐÃ XỬ LÝ THÀNH CÔNG',
        sub: 'Gói IPA đạt kiểm chứng toàn vẹn CRC32 và sẵn sàng ký lại bằng ESign / Sideloadly / TrollStore.',
        lines: [
          { k: 'ok', m: 'Quyền (Entitlements): ' + (fixEntOn ? ('đã tối giản, bỏ ' + entRemoved + ' quyền App Store') : 'giữ nguyên') },
          { k: 'ok', m: 'Tài nguyên: ' + (launchReplaced ? 'đã thay ảnh khởi động' : 'giữ nguyên ảnh') + (renamed ? ' · đã đổi tên app' : '') },
          { k: 'ok', m: 'Kiểm chứng ZIP: đủ ' + items.length + ' mục, khớp 100% CRC32' }
        ]
      });

      $('#stats').innerHTML = [
        stat('IPA gốc', file.name),
        stat('Ứng dụng', appName + '.app', 'ok'),
        stat('Số mục ZIP', String(items.length)),
        stat('Thời gian', secs + 's')
      ].join('');

      const acts = [];
      if (canSaveToDisk) {
        acts.push('<button class="btn" id="btnSave" type="button">Lưu IPA xuống máy</button>');
      } else if (state.blob) {
        acts.push('<button class="btn" id="btnSave" type="button">Tải IPA (' + fmt(state.blob.size) + ')</button>');
      }
      acts.push('<button class="btn alt" id="btnAgain" type="button">Chọn file khác</button>');
      $('#actions').innerHTML = acts.join('');

      const bSave = $('#btnSave');
      if (bSave) bSave.addEventListener('click', () => saveFile(bSave));
      $('#btnAgain').addEventListener('click', reset);

      $('#logDetail2').innerHTML = $('#logDetail').innerHTML;
      showScreen('done');
    } catch (err) {
      stepFail();
      const msg = (err && err.message) ? err.message : String(err);
      detail('Lỗi: ' + msg, 'err');

      const reasons = [];
      if (/cryptid/i.test(msg)) {
        reasons.push({ k: 'err', m: 'Lý do: Binary trong gói vẫn đang mã hoá FairPlay (cryptid != 0) từ App Store, không thể xử lý.' });
        reasons.push({ k: 'warn', m: 'Hướng xử lý: Sử dụng bản IPA đã được giải mã (decrypted IPA).' });
      } else if (/LC_CODE_SIGNATURE/i.test(msg)) {
        reasons.push({ k: 'err', m: 'Lý do: Có thư viện Mach-O bên trong bị thiếu header chữ ký code.' });
      } else {
        reasons.push({ k: 'err', m: 'Lý do: ' + msg });
      }

      $('#doneTitle').textContent = 'Không thể xử lý file này';
      $('#doneSub').textContent = file ? file.name : '';
      renderVerdict({
        ok: false,
        headline: 'KHÔNG XỬ LÝ ĐƯỢC',
        sub: msg,
        lines: reasons
      });

      $('#stats').innerHTML = '';
      $('#actions').innerHTML = '<button class="btn alt" id="btnAgain" type="button">Thử file khác</button>';
      $('#btnAgain').addEventListener('click', reset);
      $('#logDetail2').innerHTML = $('#logDetail').innerHTML;
      showScreen('done');
    } finally {
      state.running = false;
    }
  }

  async function saveFile(btn) {
    if (state.blob) {
      download(state.blob, state.zipName);
      btn.textContent = 'Đã tải xuống';
      return;
    }
    if (!state.items) return;
    btn.disabled = true;
    const old = btn.textContent;
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: state.zipName,
        types: [{ description: 'IPA', accept: { 'application/octet-stream': ['.ipa'] } }]
      });
      const w = await handle.createWritable();
      await ZP.writeZip(state.items, async (x) => { await w.write(x); }, (p) => {
        btn.textContent = 'Đang ghi ' + Math.round(p * 100) + '%';
      });
      await w.close();
      btn.textContent = 'Đã lưu file';
    } catch (err) {
      if (err && err.name !== 'AbortError') {
        const blob = await ZP.writeZipToBlob(state.items);
        state.blob = blob;
        download(blob, state.zipName);
        btn.textContent = 'Đã tải xuống';
      } else {
        btn.textContent = old;
      }
    } finally {
      btn.disabled = false;
    }
  }

  renderSteps();
  progress(0, 'Sẵn sàng');
})();
