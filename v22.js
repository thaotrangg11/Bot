/* iOSPatch v22 — "bác sĩ quyền" (entitlements) + nhận diện anti-cheat
   Mục đích: sửa đúng thứ làm app CHẾT NGAY sau khi ký lại, và nói thật gói nào
   không có gì để bẻ (game online). Không đoán bừa, chỉ dựa vào file trong gói.

   Tại sao cần: app App Store mang entitlement chỉ dành cho App Store
   (aps-environment, com.apple.developer.*, keychain-access-groups của team khác).
   Ký lại bằng Apple ID free -> profile không có mấy quyền đó -> iOS chặn cài / chặn chạy
   => "tải được, ký lại rồi cài thử" là văng. Đây là lỗi số 1, không phải license.
*/
(function (global) {
  'use strict';

  /* quyền tối thiểu mà Apple ID free / Sideloadly / ESign ký được */
  const MIN_ENT = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '\t<key>application-identifier</key>',
    '\t<string>$(AppIdentifierPrefix)$(CFBundleIdentifier)</string>',
    '\t<key>keychain-access-groups</key>',
    '\t<array>',
    '\t\t<string>$(AppIdentifierPrefix)$(CFBundleIdentifier)</string>',
    '\t</array>',
    '</dict>',
    '</plist>',
    ''
  ].join('\n');

  /* entitlement chỉ có trên bản App Store / team riêng -> phải bỏ khi ký lại */
  const APPSTORE_ONLY = [
    { key: 'aps-environment', label: 'push (aps-environment) — chỉ bản App Store có' },
    { key: 'beta-reports-active', label: 'beta-reports-active — chỉ TestFlight' },
    { key: 'com.apple.developer.associated-domains', label: 'associated-domains — cần App ID riêng' },
    { key: 'com.apple.developer.applesignin', label: 'Sign in with Apple — cần App ID riêng' },
    { key: 'com.apple.developer.kernel.increased-memory-limit', label: 'tăng giới hạn RAM — chỉ bản App Store' },
    { key: 'com.apple.developer.kernel.extended-virtual-addressing', label: 'extended virtual addressing — chỉ bản App Store' },
    { key: 'com.apple.developer.icloud-container-identifiers', label: 'iCloud — cần App ID riêng' },
    { key: 'com.apple.developer.ubiquity-kvstore-identifier', label: 'iCloud KV — cần App ID riêng' },
    { key: 'com.apple.developer.networking.networkextension', label: 'NetworkExtension — cần quyền đặc biệt' },
    { key: 'com.apple.developer.healthkit', label: 'HealthKit — cần quyền đặc biệt' },
    { key: 'com.apple.developer.homekit', label: 'HomeKit — cần quyền đặc biệt' },
    { key: 'com.apple.developer.nfc.readersession.formats', label: 'NFC — cần quyền đặc biệt' },
    { key: 'com.apple.developer.siri', label: 'Siri — cần quyền đặc biệt' },
    { key: 'com.apple.developer.pass-type-identifiers', label: 'Wallet — cần quyền đặc biệt' },
    { key: 'com.apple.developer.team-identifier', label: 'team-identifier của team cũ' },
    { key: 'get-task-allow', label: 'get-task-allow (chỉ bản dev)' }
  ];

  function textOf(bytes) {
    try { return new TextDecoder('utf-8').decode(bytes); } catch (_) { return ''; }
  }

  /* Đọc Entitlement.entitlements (hoặc *.entitlements trong .app) và trả về bản tối thiểu */
  function entitlementFix(xml) {
    const s = String(xml || '');
    const removed = [];
    APPSTORE_ONLY.forEach((e) => {
      if (s.indexOf('<key>' + e.key + '</key>') >= 0) removed.push(e.label);
    });
    /* keychain group của team khác (không phải $(AppIdentifierPrefix)...) */
    const kg = s.match(/<key>keychain-access-groups<\/key>\s*<array>([\s\S]*?)<\/array>/);
    if (kg) {
      const groups = (kg[1].match(/<string>([^<]*)<\/string>/g) || []).map((x) => x.replace(/<\/?string>/g, ''));
      const foreign = groups.filter((g) => g.indexOf('$(') < 0);
      if (foreign.length) removed.push('keychain group của team khác: ' + foreign.slice(0, 2).join(', '));
    }
    return { xml: MIN_ENT, removed: removed, changed: removed.length > 0 || !/application-identifier/.test(s) };
  }

  /* ---- nhận diện anti-cheat / SDK bảo vệ của game online ---- */
  const ANTI = [
    { re: /\/anogs\.framework\//i, name: 'Tencent ACE (AnoSDK)', note: 'chặn jailbreak + kiểm tra app bị sửa, có xác thực phía server' },
    { re: /\/BqCCS\.framework\//i, name: 'Tencent ACE (BqCCS)', note: 'module chống gian lận của ACE' },
    { re: /\/aovai\.framework\//i, name: 'Tencent AI anti-cheat (aovai)', note: 'phát hiện hook / sửa bộ nhớ' },
    { re: /\/CrashSight/i, name: 'Tencent CrashSight', note: 'báo cáo crash + dấu hiệu môi trường lạ' },
    { re: /\/DataDomeSDK\.framework\//i, name: 'DataDome', note: 'chống bot / chống request lạ' },
    { re: /\/wukong\.framework\//i, name: 'Tencent Wukong', note: 'lớp bảo vệ của Tencent' },
    { re: /\/anort\.framework\//i, name: 'Tencent AnoRT', note: 'runtime bảo vệ của ACE' },
    { re: /MSDKAppSetting\.bundle|MSDKWebViewResource/i, name: 'Tencent MSDK', note: 'đăng nhập + kiểm tra môi trường' }
  ];

  function antiCheatOf(entries) {
    const names = (entries || []).map((e) => (typeof e === 'string' ? e : e.name));
    const found = [];
    ANTI.forEach((a) => {
      if (names.some((n) => a.re.test(n))) found.push({ name: a.name, note: a.note });
    });
    return { found: found, online: found.length > 0 };
  }

  const API = { MIN_ENT: MIN_ENT, entitlementFix: entitlementFix, antiCheatOf: antiCheatOf, textOf: textOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.V22 = API;
})(typeof window !== 'undefined' ? window : globalThis);
