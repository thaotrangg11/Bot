/* iOSPatch v4 — UI · credit Oreo Tool */
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  const STEPS = [
    { key: 'Đọc cấu trúc IPA', label: 'Đọc cấu trúc IPA' },
    { key: 'Tìm binary chứa license', label: 'Tìm binary chứa license' },
    { key: 'Chọn hàm cần patch', label: 'Chọn hàm cần patch' },
    { key: 'Ghi byte vào binary', label: 'Ghi byte vào binary' },
    { key: 'Kiểm tra bản vá', label: 'Kiểm tra bản vá' },
    { key: 'Đổi tên menu + tên app', label: 'Đổi tên + thương hiệu' },
    { key: 'Nhúng dylib quảng cáo', label: 'Nhúng dylib quảng cáo' },
    { key: '__zip', label: 'Đóng gói IPA' }
  ];

  const state = {
    file: null,
    blob: null,
    items: null,
    adBytes: null,
    adName: null,
    zipName: null,
    started: 0,
    stepIndex: -1,
    running: false
  };

  /* ---------------------------------------------------------------- utils */
  function fmt(n) {
    if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
    return n + ' B';
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  /* ------------------------------------------------- ảnh splash (dylib quảng cáo)
     Người dùng chọn ảnh -> nén JPEG (cạnh dài ≤ 1200px) -> nhúng vào Frameworks/OreoAd.jpg.
     Không chọn ảnh -> null, dylib dùng ảnh mặc định bên trong. */
  async function decodeImage(file) {
    if (typeof createImageBitmap === 'function') {
      try { return await createImageBitmap(file); } catch (e) { /* Safari cũ -> fallback */ }
    }
    return await new Promise((res, rej) => {
      const im = new Image();
      const u = URL.createObjectURL(file);
      im.onload = () => { URL.revokeObjectURL(u); res(im); };
      im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('không đọc được ảnh')); };
      im.src = u;
    });
  }
  async function loadSplashImage() {
    const el = $('#adImg');
    const f = el && el.files && el.files[0];
    if (!f) return null;
    try {
      const src = await decodeImage(f);
      const max = 1200;
      const sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight;
      const k = Math.min(1, max / Math.max(sw, sh));
      const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      const cx = cv.getContext('2d');
      cx.fillStyle = '#000';
      cx.fillRect(0, 0, w, h);
      cx.drawImage(src, 0, 0, w, h);
      if (src.close) src.close();
      const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.86));
      if (!blob) return null;
      return new Uint8Array(await blob.arrayBuffer());
    } catch (e) {
      return null;
    }
  }
  /* Ảnh poster -> PNG (giữ tỉ lệ, cạnh dài ≤ 1672 như poster của các bản crack đang chạy).
     Dùng để THAY file ảnh khởi động trong app — không nhúng code, không thể văng. */
  async function loadPosterPng() {
    const el = $('#adImg');
    const f = el && el.files && el.files[0];
    if (!f) return null;
    try {
      const src = await decodeImage(f);
      const max = 1672;
      const sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight;
      const k = Math.min(1, max / Math.max(sw, sh));
      const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      const cx = cv.getContext('2d');
      cx.fillStyle = '#000';
      cx.fillRect(0, 0, w, h);
      cx.drawImage(src, 0, 0, w, h);
      if (src.close) src.close();
      const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
      if (!blob) return null;
      return new Uint8Array(await blob.arrayBuffer());
    } catch (e) {
      return null;
    }
  }
  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { a.remove(); }, 1000);
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
  }

  /* ------------------------------------------------------------- log areas */
  const detailEl = () => (document.getElementById('screen-done').hidden ? $('#logDetail') : $('#logDetail2'));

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
      const ico = st === 'done' ? '✓' : st === 'active' ? '◐' : st === 'fail' ? '✕' : '○';
      return '<div class="step ' + st + '" data-i="' + i + '"><span class="ico">' + ico + '</span><span>' + esc(s.label) + '</span></div>';
    }).join('');
    const done = STEPS.filter((s) => s.state === 'done').length;
    $('#stepCount').textContent = done + '/' + STEPS.length;
  }

  function stepDone(key) {
    const i = STEPS.findIndex((s) => s.key === key || s.label === key);
    if (i >= 0) { STEPS[i].state = 'done'; renderSteps(); }
  }
  function stepActive(key) {
    const i = STEPS.findIndex((s) => s.key === key || s.label === key);
    if (i < 0) return;
    for (let j = 0; j < i; j++) if (STEPS[j].state !== 'done') STEPS[j].state = 'done';
    STEPS[i].state = 'active';
    state.stepIndex = i;
    renderSteps();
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

  /* ------------------------------------------------------- verdict / chẩn đoán */
  function showPrognosis(d, n) {
    const el = $('#prognosis');
    if (!el || !d) return;
    const bits = [];
    bits.push('tên hàm đọc được ' + (d.readable || 0) + '%');
    bits.push((d.protected && d.protected.length) ? ('có ' + d.protected.length + ' khối chống sửa') : 'không thấy khối chống sửa');
    if (d.extraText && d.extraText.length) bits.push('code phụ ' + d.extraText.join(','));
    if (d.serverHint && d.serverHint.length) bits.push('có hàm nghi hỏi server');
    bits.push('sẽ vá ' + n + ' hàm');
    el.className = 'prognosis ' + ((d.licenseRatio || 0) < 30 ? 'warn' : '');
    el.innerHTML = '<b>Chẩn đoán gói:</b> ' + esc(bits.join(' · '));
    el.hidden = false;
  }

  function renderVerdict(v) {
    const box = $('#verdict');
    if (!box || !v) return;
    box.className = 'verdict ' + v.level;
    const lines = v.lines.map((l) => '<div class="vline ' + (l.k || 'dim') + '">' + esc(l.m) + '</div>').join('');
    const risks = v.risks.map((r) => '<div class="vrisk">• ' + esc(r) + '</div>').join('');
    box.innerHTML =
      '<div class="vhead">' + esc(v.headline) + '</div>' +
      '<div class="vsub">' + esc(v.sub) + '</div>' +
      '<div class="vlines">' + lines + '</div>' +
      '<details class="vmore"><summary>Vì sao kết luận vậy? · lưu ý khi cài</summary>' + risks + '</details>';
    box.hidden = false;
  }

  /* lỗi bất ngờ: không bao giờ để màn hình đứng im ở 0% nữa */
  function onFatal(err) {
    state.running = false;
    const msg = (err && err.message) ? err.message : String(err);
    console.log('[iOSPatch] fatal', err);
    try { stepFail(); } catch (e) {}
    try { detail('\u2718 Lỗi không mong đợi: ' + msg, 'err'); } catch (e) {}
    try { showError(msg, err); } catch (e) { alert('Lỗi: ' + msg); }
  }

  /* ----------------------------------------------------------------- setup */
  const drop = $('#drop');
  drop.addEventListener('click', () => $('#file').click());
  $('#file').addEventListener('change', (e) => { if (e.target.files[0]) start(e.target.files[0]).catch(onFatal); });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => {
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) start(f).catch(onFatal);
  });

  $('#btnCopy').addEventListener('click', () => copyLog($('#logDetail')));
  $('#btnCopy2').addEventListener('click', () => copyLog($('#logDetail2')));
  /* chọn ảnh splash -> xem trước ngay */
  const adImgEl = $('#adImg');
  function showDefaultSplash() {
    const box = $('#adImgPreview');
    if (!box) return;
    try {
      const A = window.ADLIB;
      if (!A || !A.defaultImage) { box.innerHTML = ''; return; }
      box.innerHTML = '<span class="dim tiny">Chưa chọn ảnh → giữ nguyên ảnh khởi động gốc của game. Chọn ảnh poster của bạn ở trên để thay.</span>';
    } catch (e) { box.innerHTML = ''; }
  }
  showDefaultSplash();
  if (adImgEl) adImgEl.addEventListener('change', () => {
    const box = $('#adImgPreview');
    const f = adImgEl.files && adImgEl.files[0];
    if (!box) return;
    if (!f) { showDefaultSplash(); return; }
    const u = URL.createObjectURL(f);
    box.innerHTML = '<span class="dim tiny">Xem trước (đúng tỉ lệ sẽ hiện trên máy):</span><br>'
      + '<img src="' + u + '" alt="splash">';
    const im = box.querySelector('img');
    if (im) im.addEventListener('load', () => URL.revokeObjectURL(u), { once: true });
  });
  $('#btnRestart').addEventListener('click', reset);

  function copyLog(el) {
    const txt = el.innerText || '';
    if (navigator.clipboard) navigator.clipboard.writeText(txt).catch(() => {});
    const b = el.id === 'logDetail' ? $('#btnCopy') : $('#btnCopy2');
    if (b) { const o = b.textContent; b.textContent = 'đã copy'; setTimeout(() => (b.textContent = o), 1200); }
  }

  /* Chạy lại cùng 1 file (dùng cho nút "thử vá liều") */
  function reset2Rerun(file) {
    if (state.running) return;
    state.items = null; state.blob = null; state.adBytes = null; state.stepIndex = -1;
    STEPS.forEach((s) => (s.state = 'todo'));
    $('#logDetail').innerHTML = '';
    $('#logDetail2').innerHTML = '';
    $('#stats').innerHTML = '';
    $('#actions').innerHTML = '';
    $('#verdict').hidden = true;
    $('#file').value = '';
    renderSteps();
    start(file).catch(onFatal);
  }

  function reset() {
    state.running = false;
    state.file = null; state.blob = null; state.items = null;
    state.adBytes = null; state.started = 0; state.stepIndex = -1;
    STEPS.forEach((s) => (s.state = 'todo'));
    $('#logDetail').innerHTML = '';
    $('#logDetail2').innerHTML = '';
    $('#stats').innerHTML = '';
    $('#actions').innerHTML = '';
    $('#doneIco').textContent = '✅';
    $('#doneIco').className = 'done-ico';
    $('#file').value = '';
    progress(0, 'bắt đầu');
    renderSteps();
    showScreen('start');
  }

  /* Kiểm tra riêng: cài dylib quảng cáo vào gói này có văng không (không cần vá license) */
  async function preflight(btnSel, outSel) {
    const btn = $(btnSel || '#btnPreflight');
    const out = $(outSel || '#preflightOut');
    const file = state.file || ($('#file') && $('#file').files && $('#file').files[0]);
    if (!file) { out.className = 'pf-out warn'; out.innerHTML = '⚠️ Chọn file .ipa trước đã.'; return; }
    btn.disabled = true;
    out.className = 'pf-out dim';
    out.innerHTML = 'Đang mở gói và kiểm tra dylib…';
    try {
      const reader = ZP.makeReader(
        async (a, b) => new Uint8Array(await file.slice(a, b).arrayBuffer()),
        file.size,
        async (a, b) => file.slice(a, b)
      );
      const entries = await ZP.zipList(reader);
      const adUrl = ($('#adUrl').value || '').trim() || 'https://t.me/miralji';
      const adDelay = parseInt($('#adDelay').value, 10) || 2500;
      const adUnlock0 = $('#adUnlock') ? $('#adUnlock').checked : false;
      const chk = await ZP.preflightDylib(reader, entries, { ad: { url: adUrl, delay: adDelay, fit: 0, unlock: adUnlock0 } });
      const head = chk.level === 'ok' ? '✅ CÀI ĐƯỢC — không thấy dấu hiệu văng do dylib'
        : chk.level === 'warn' ? '⚠️ CÀI ĐƯỢC NHƯNG CÓ RỦI RO'
        : '❌ KHẢ NĂNG CAO LÀ VĂNG — đừng bật dylib cho gói này';
      const cls = chk.level === 'ok' ? 'ok' : chk.level === 'warn' ? 'warn' : 'err';
      out.className = 'pf-out ' + cls;
      out.innerHTML = '<b>' + head + '</b><br><span class="dim">Gói: ' + chk.binary + ' · dylib ' + (chk.dylib || 'OreoTool.dylib') + ' · ' + (chk.arch || 'arm64') + '</span><ul>'
        + chk.items.map((i) => '<li class="' + (i.k === 'err' ? 'err' : i.k === 'warn' ? 'warn' : i.k === 'ok' ? 'ok' : 'dim') + '">'
          + (i.k === 'err' ? '✖ ' : i.k === 'warn' ? '⚠ ' : i.k === 'ok' ? '✔ ' : '· ') + i.m + '</li>').join('')
        + '</ul>';
      btn.disabled = false;
    } catch (err) {
      out.className = 'pf-out err';
      out.innerHTML = '❌ Không kiểm tra được: ' + err.message;
      btn.disabled = false;
    }
  }

  /* gắn nút kiểm tra dylib ngay khi trang load */
  const pfBtn1 = document.getElementById('btnPreflight');
  const pfBtn2 = document.getElementById('btnPreflight2');
  if (pfBtn1) pfBtn1.onclick = () => preflight('#btnPreflight', '#preflightOut');
  if (pfBtn2) pfBtn2.onclick = () => preflight('#btnPreflight2', '#preflightOut2');

  /* ------------------------------------------------------------------ main */
  async function start(file) {
    if (state.running) return;
    state.running = true;
    state.file = file;
    state.started = Date.now();
    $('#logDetail').innerHTML = '';
    $('#logDetail2').innerHTML = '';
    STEPS.forEach((s) => (s.state = 'todo'));
    renderSteps();
    showScreen('run');
    $('#runTitle').textContent = 'Đang xử lý ' + file.name;
    progress(0, 'mở file…');

    detail('IPA bạn vừa chọn: ' + file.name, 'hi');
    detail('Dung lượng: ' + fmt(file.size) + ' · sửa lần cuối: ' + new Date(file.lastModified).toLocaleString(), 'dim');
    detail('Đọc trực tiếp từ chính file này — không dùng lại kết quả của lần chạy trước.', 'dim');
    detail('Thiết bị: ' + ((navigator.userAgent.indexOf('Mobile') >= 0 || window.innerWidth < 800) ? 'điện thoại' : 'máy tính'), 'dim');

    const adUrl = $('#adUrl').value.trim() || 'https://t.me/miralji';
    const posterOn = $('#adOn') ? $('#adOn').checked : true;
    const adLinkOn = $('#adLink') ? $('#adLink').checked : true;
    const adEvery = $('#adEvery') ? $('#adEvery').checked : false;
    const adUnlockOn = $('#adUnlock') ? $('#adUnlock').checked : false;
    const adDelay = parseInt($('#adDelay').value, 10) || 4500;
    const strong = $('#strongMode').checked;
    const blindOn = $('#blindOn') && $('#blindOn').checked;

    let poster = null;
    if (posterOn) {
      poster = await loadPosterPng();
      detail(poster
        ? 'Ảnh khởi động: thay bằng ảnh của bạn (' + fmt(poster.length) + ' PNG) — cách này không thêm code, không thể văng'
        : 'Ảnh khởi động: chưa chọn ảnh → giữ ảnh gốc của game', poster ? 'ok' : 'dim');
    }
    detail('Mở link Telegram: ' + (adLinkOn
      ? 'BẬT (dylib tối giản, chỉ mở link, không tạo cửa sổ · chờ ' + (adDelay / 1000).toFixed(1) + 's)'
      : 'TẮT (không nhúng dylib gì cả — an toàn tuyệt đối)'), 'dim');

    const brandOn = $('#brandOn').checked;
    const brandName = ($('#brandName').value || '').trim();
    const brandShort = ($('#brandShort').value || '').trim();

    try {
      const reader = ZP.makeReader(
        async (a, b) => new Uint8Array(await file.slice(a, b).arrayBuffer()),
        file.size,
        async (a, b) => file.slice(a, b)
      );

      stepActive('Đọc cấu trúc IPA');
      progress(1, 'đọc danh sách file trong IPA…');
      const entries = await ZP.zipList(reader);
      detail('IPA có ' + entries.length + ' file bên trong', 'dim');
      stepDone('Đọc cấu trúc IPA');

      const res = await ZP.autoPatch(reader, entries, { ad: { enabled: adLinkOn, url: adUrl, delay: adDelay, img: null, fit: 0, unlock: adUnlockOn, anti: adUnlockOn, every: adEvery, launchImg: poster }, strong: strong, blind: !!blindOn, fixEnt: !$('#fixEnt') || $('#fixEnt').checked, brand: { enabled: brandOn, name: brandName, short: brandShort } }, {
        step: (title, pct) => {
          stepActive(title);
          progress(pct * 0.62, title.toLowerCase() + '…');
        },
        detail: (m, cls) => detail(m, cls === 'ok' ? 'ok' : cls === 'err' ? 'err' : cls === 'warn' ? 'warn' : ''),
        prognosis: (d, n) => showPrognosis(d, n)
      });

      detail('Đã quét ' + res.scanned + ' binary Mach-O · patch ' + res.targets.length + ' binary', 'dim');
      stepDone('Tìm binary chứa license');
      stepDone('Chọn hàm cần patch');
      stepDone('Ghi byte vào binary');
      stepDone('Kiểm tra bản vá');
      if (brandOn) stepDone('Đổi tên menu + tên app');

      if (res.brand && (res.brand.appName || res.brand.title)) {
        detail('Rebrand: tên app → "' + (res.brand.appName || '-') + '" · tiêu đề menu đổi ' + res.brand.title + ' chỗ', 'ok');
      } else if (brandOn) {
        detail('Rebrand: không đổi được gì (xem nhật ký)', 'warn');
      }

      if (res.launchImg) {
        detail('Ảnh khởi động đã thay: ' + res.launchImg.name.split('/').pop() + ' ('
          + fmt(res.launchImg.from) + ' → ' + fmt(res.launchImg.to) + ') — không có code, không thể văng', 'ok');
      }
      if (res.ad && res.ad.bytes) {
        state.adBytes = res.ad.bytes;
        state.adName = res.ad.name.split('/').pop();
        stepDone('Nhúng dylib quảng cáo');
      } else if (adOn) {
        stepDone('Nhúng dylib quảng cáo');
      }

      stepActive('__zip');
      progress(62, 'chuẩn bị đóng gói…');
      const items = await ZP.buildItems(reader, entries, res.replaced, res.added, {
        progress: (p) => progress(62 + p * 8, 'đóng gói ' + Math.round(p * 100) + '%')
      });
      // ② kiểm tra đóng gói: mở lại từng entry trong ZIP vừa tạo, đối chiếu CRC + vùng vá
      stepActive('Kiểm tra bản vá');
      progress(71, 'mở lại IPA vừa đóng để đối chiếu…');
      const changedNames = Array.from(res.replaced.keys());
      let zv;
      try {
        zv = await ZP.verifyZip(entries, items, res.verify.patchedNames, res.added, res.verify.windows, {
          progress: (p, m) => { if (m) progress(71, m + '…'); }
        }, changedNames);
      } catch (e) {
        zv = { ok: false, entries: items.length, checks: [{ k: 'err', m: 'không kiểm tra lại được gói: ' + (e.message || e) }], deep: [] };
      }
      const verdict = ZP.finalVerdict(res.verify, zv, res);
      state.verdict = verdict;
      detail(verdict.headline, verdict.level === 'fail' ? 'err' : 'ok');
      verdict.lines.forEach((l) => detail('   ' + l.m, l.k === 'ok' ? 'ok' : l.k === 'err' ? 'err' : l.k === 'warn' ? 'warn' : 'dim'));
      if (!zv.ok) zv.checks.forEach((c) => detail('   ' + c.m, c.k === 'ok' ? 'ok' : 'err'));

      // giải phóng bộ nhớ của binary đã patch
      res.replaced = null;

      state.items = items;
      state.zipName = file.name.replace(/\.ipa$/i, '') + '_patched.ipa';

      const canSaveToDisk = typeof window.showSaveFilePicker === 'function' && location.protocol.indexOf('http') === 0;
      if (canSaveToDisk) {
        progress(72, 'sẵn sàng ghi ra file…');
      } else {
        progress(72, 'nén IPA (đừng đóng tab)…');
        const blob = await ZP.writeZipToBlob(items, (p) => progress(72 + p * 26, 'nén ' + Math.round(p * 100) + '%'));
        state.blob = blob;
      }

      progress(100, 'xong');
      stepDone('__zip');
      showResult(res, file, canSaveToDisk, verdict);
    } catch (err) {
      stepFail();
      const msg = (err && err.message) ? err.message : String(err);
      detail('✘ ' + msg, 'err');
      showError(msg, err);
      if (err && err.code === 'UNITY') {
        const m = err.meta;
        const lines = [];
        if (m) {
          const top = Object.keys(m.counts || {}).sort((a, b) => m.counts[b] - m.counts[a]).slice(0, 6)
            .map((k) => k + '×' + m.counts[k]).join(' · ');
          lines.push({ k: 'warn', m: '② Quét global-metadata.dat (' + m.mb + 'MB): ' + (top || 'không thấy chuỗi license') });
          if (m.samples && m.samples.length) lines.push({ k: 'dim', m: '③ Chuỗi nghi license trong game: ' + m.samples.slice(0, 6).join(', ') });
        }
        renderVerdict({
          level: 'fail',
          headline: '⚠️ CHƯA TÌM ĐƯỢC ĐIỂM NÀO ĐỂ VÁ TRONG GÓI NÀY',
          sub: 'Em đã quét 4 lớp (ObjC · ký hiệu hàm · chuỗi phát hiện · anti-debug) mà không thấy gì ghi được. Có thể gói đã bị packer mã hoá hoặc đã được vá sẵn từ trước. Bác tải script Frida bên dưới để vá lúc chạy.',
          lines: [{ k: 'err', m: '① ' + msg }].concat(lines),
          risks: [
            'Đây là kết luận chắc chắn, không phải đoán: gói có UnityFramework + global-metadata.dat.',
            'Đừng gửi khách bản này — vá mù vào class không liên quan license thì cài lên vẫn đòi key.'
          ]
        });
        $('#doneTitle').textContent = 'Gói Unity — cần cách vá khác';
        $('#doneWarn').textContent = 'Bấm nút dưới để tải script vá lúc chạy (Frida) cho đúng gói này.';
        const mkBtn = (txt, cls, fn) => {
          const b = document.createElement('button');
          b.className = 'btn' + (cls ? ' ' + cls : '');
          b.textContent = txt;
          b.addEventListener('click', fn);
          $('#actions').appendChild(b);
        };
        if (!blindOn) {
          mkBtn('🎲 Thử vá liều gói này', 'ghost', () => {
            const c = $('#blindOn');
            if (c) { c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); }
            detail('Đã bật vá liều — chạy lại trên đúng file này…', 'warn');
            reset2Rerun(file);
          });
        }
        mkBtn('⬇ Tải script Frida cho gói này', '', () => {
          const txt = ZP.buildUnityFridaScript({
            app: (file && file.name ? file.name.replace(/\.ipa$/i, '') : 'game Unity'),
            samples: (m && m.samples) || []
          });
          const blob = new Blob([txt], { type: 'text/javascript' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'unity_hook.js';
          document.body.appendChild(a);
          a.click();
          setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
          detail('✔ Đã tạo unity_hook.js — chạy: frida -U -f <bundle-id> -l unity_hook.js --no-pause', 'ok');
        });

      }
    } finally {
      state.running = false;
    }
  }

  /* --------------------------------------------------------------- results */
  function showResult(res, file, canSaveToDisk, verdict) {
    const secs = ((Date.now() - state.started) / 1000).toFixed(1);
    const fnCount = res.applied.length;
    const sizeOnDisk = state.blob ? state.blob.size : null;
    const bad = verdict && verdict.level === 'fail';

    $('#doneIco').textContent = bad ? '❌' : '✅';
    $('#doneIco').className = 'done-ico' + (bad ? ' bad' : '');
    const antiMeta = res.anti || null;
    const LY = res.layers || null;
    const deepOnly = !!(LY && !LY.objc && ((LY.symbol || 0) + (LY.string || 0) + (LY.stub || 0)));
    $('#doneTitle').textContent = bad ? 'Kiểm tra không đạt'
      : res.antiCheat ? ('Xong — ' + fnCount + ' điểm' + (res.ent && res.ent.changed ? ' + đã sửa quyền' : ''))
      : antiMeta ? ('Xong — xử lý ' + fnCount + ' điểm chặn')
        : deepOnly ? ('Xong — vá ' + fnCount + ' điểm (4 lớp)')
          : ('Patch xong — ' + fnCount + ' điểm');
    const subBin = (res.applied && res.applied[0] && res.applied[0].binary) || res.binary.name;
    $('#doneSub').textContent = subBin.replace(/^Payload\//, '');
    renderVerdict(verdict);

    const stats = [];
    stats.push(stat('IPA gốc', file.name));
    stats.push(stat('Hàm đã patch', String(fnCount), 'ok'));
    const appliedBin = (res.applied && res.applied[0] && res.applied[0].binary) || (res.binary && res.binary.name) || '';
    stats.push(stat('Binary', appliedBin.split('/').pop()));
    stats.push(stat('File trong IPA', String(res.fileCount || '')));
    const blindMeta = res.blind;
    stats.push(stat(antiMeta ? 'Nhóm điểm chặn' : 'Class license',
      antiMeta ? (antiMeta.cats || []).join(', ')
        : blindMeta ? (blindMeta.classes || []).join(', ') : (res.binary.scoreName || '—')));
    if (res.targets && res.targets.length > 1) stats.push(stat('Binary đã patch', String(res.targets.length)));
    if (res.ent && res.ent.changed) stats.push(stat('Quyền đã sửa', 'bỏ ' + (res.ent.removed || []).length + ' quyền App Store', 'ok'));
    if (res.antiCheat) stats.push(stat('Lớp bảo vệ', (res.antiCheat.found || []).map((x) => x.name).join(', ')));
    stats.push(stat('Thời gian', secs + 's'));
    // tom tat ket qua crack bang loi nguoi
    const k = { bool: 0, ret0: 0, gate: 0, void: 0 };
    for (const a of res.applied) k[a.kind] = (k[a.kind] || 0) + 1;
    const parts = [];
    if (k.bool) parts.push(k.bool + ' cờ cấp phép → YES');
    if (k.ret0) parts.push(k.ret0 + (antiMeta ? ' điểm phát hiện → "không phát hiện"' : ' cờ hết hạn / cần key → NO'));
    if (k.gate) parts.push(k.gate + ' cổng xác thực → mở luôn');
    if (k['void']) parts.push(k['void'] + ' hộp thoại nhập key → chặn');
    if (LY) {
      stats.push(stat('Lớp đã vá', 'ObjC ' + (LY.objc || 0) + ' · ký hiệu hàm ' + (LY.symbol || 0)
        + ' · chuỗi phát hiện ' + (LY.string || 0) + ' · anti-debug ' + (LY.stub || 0)));
    }
    if (antiMeta) {
      stats.push(stat('Kết quả', res.antiCheat
        ? (antiMeta.fns + ' điểm môi trường đã vá · quyền đã sửa để ký lại được')
        : (antiMeta.fns + ' điểm chặn đã gỡ (jailbreak / ký lại / debugger) — không phải bẻ license')));
    } else if (res.blind && !(k.bool + k.ret0 + k.gate + (k['void'] || 0))) {
      stats.push(stat('Kết quả crack', res.blind.fns + ' getter ép trả 1 (VÁ LIỀU — đoán, chưa chắc là cờ license)'));
    } else {
      stats.push(stat('Kết quả crack', parts.join(' · ')));
    }
    if (res.ad && res.ad.bytes) stats.push(stat('Dylib quảng cáo', 'đã nhúng', 'ok'));
    else if (res.ad && res.ad.error) stats.push(stat('Dylib quảng cáo', 'bỏ qua', 'warn'));
    if (sizeOnDisk) stats.push(stat('Dung lượng', fmt(sizeOnDisk)));
    $('#stats').innerHTML = stats.join('');

    const acts = [];
    const canDl = !verdict || verdict.canDownload;
    if (canDl && canSaveToDisk) {
      acts.push('<button class="btn" id="btnSave">⬇️ Lưu IPA xuống máy</button>');
    } else if (canDl && state.blob) {
      acts.push('<button class="btn" id="btnSave">⬇️ Tải IPA (' + fmt(state.blob.size) + ')</button>');
    } else if (!canDl) {
      acts.push('<button class="btn" id="btnSave" disabled>⛔ Không cho tải — kiểm tra không đạt</button>');
    }
    if (state.adBytes) acts.push('<button class="btn alt" id="btnDylib">Tải riêng .dylib</button>');
    acts.push('<button class="btn alt" id="btnAgain">↺ File khác</button>');
    $('#actions').innerHTML = acts.join('');

    const warn = $('#doneWarn');
    if (!canSaveToDisk && file.size > 250 * 1048576) {
      warn.textContent = '⚠ File lớn: nếu điện thoại báo lỗi khi tải, hãy mở trên máy tính (Chrome/Edge) — bản trên máy tính ghi thẳng ra đĩa, không tốn RAM.';
    } else {
      warn.textContent = '';
    }

    const bSave = $('#btnSave');
    if (bSave) bSave.addEventListener('click', () => save(bSave));
    const bDylib = $('#btnDylib');
    if (bDylib) bDylib.addEventListener('click', () => {
      download(new Blob([state.adBytes]), state.adName);
    });
    $('#btnAgain').addEventListener('click', reset);

    // log chi tiết đầy đủ ở màn hình kết quả
    const d2 = $('#logDetail2');
    d2.innerHTML = $('#logDetail').innerHTML;
    showScreen('done');
  }

  function stat(k, v, cls) {
    return '<div class="stat ' + (cls || '') + '"><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div></div>';
  }

  async function save(btn) {
    if (state.blob) {
      download(state.blob, state.zipName);
      btn.textContent = '✓ Đã tải xuống';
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
      await ZP.writeZip(state.items, async (x) => { await w.write(x); }, (p, i) => {
        btn.textContent = '⏳ đang ghi ' + Math.round(p * 100) + '% (' + i + '/' + state.items.length + ')';
      });
      await w.close();
      btn.textContent = '✓ Đã lưu file';
      detail('Đã ghi ' + state.zipName + ' ra đĩa', 'ok');
    } catch (err) {
      if (err && err.name === 'AbortError') {
        btn.textContent = old;
        detail('Bạn đã huỷ lưu file', 'dim');
      } else {
        // hộp thoại lưu file lỗi → quay về cách tải thường
        detail('Không ghi trực tiếp được (' + (err.message || err) + ') — chuyển sang tải qua bộ nhớ…', 'warn');
        try {
          const blob = await ZP.writeZipToBlob(state.items, (p) => { btn.textContent = '⏳ nén ' + Math.round(p * 100) + '%'; });
          state.blob = blob;
          download(blob, state.zipName);
          btn.textContent = '✓ Đã tải xuống';
        } catch (e2) {
          btn.textContent = old;
          detail('Lỗi khi tạo file: ' + (e2.message || e2), 'err');
        }
      }
    } finally {
      btn.disabled = false;
    }
  }

  function showError(msg, err) {
    $('#doneIco').textContent = '❌';
    $('#doneIco').className = 'done-ico bad';
    $('#doneTitle').textContent = 'Không patch được';
    $('#doneSub').textContent = msg;
    $('#stats').innerHTML = '';
    $('#actions').innerHTML = '<button class="btn alt" id="btnAgain">↺ Thử file khác</button>';
    $('#btnAgain').addEventListener('click', reset);
    $('#doneWarn').textContent = (err instanceof RangeError)
      ? 'Có thể do máy hết RAM — thử trên máy tính.'
      : '';
    $('#logDetail2').innerHTML = $('#logDetail').innerHTML;
    showScreen('done');
  }

  /* --------------------------------------------------------------- startup */
  renderSteps();
  progress(0, 'sẵn sàng');
  if (typeof window.showSaveFilePicker !== 'function') {
    $('#adNote').textContent = 'Dylib 16 KB · arm64 · trình duyệt này sẽ tải IPA qua bộ nhớ, file lớn nên mở bằng Chrome/Edge trên máy tính.';
  }
  if (location.protocol === 'file:') {
    detail('Mở bằng file:// — nên chạy qua Netlify hoặc localhost để trình duyệt cho phép đọc file lớn.', 'warn');
  }
  window.addEventListener('unhandledrejection', (ev) => {
    if (state.running) onFatal(ev.reason);
  });
})();
