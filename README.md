# iOSPatch v22 — Oreo Tool · vá 4 lớp + sửa quyền (entitlements) + nhận diện anti-cheat

Web tĩnh, chạy **100% trong trình duyệt**. Không server, không upload, không gọi mạng.
Mở file IPA → tự dò → tự patch → tự đóng gói. Bạn không phải chọn binary, không phải chọn hàm.

credit: **Oreo Tool** · Tele [@miralji](https://t.me/miralji)


## 0bis. v22 — sửa QUYỀN (entitlements) và nói thật về game online

Hai thứ v21 còn thiếu, và cả hai đều là lý do thật làm khách "ký lại rồi cài là văng":

**① `v22.js` — bác sĩ quyền.** App tải từ App Store mang entitlement chỉ bản App Store mới có:
`aps-environment`, `com.apple.developer.*` (associated-domains, iCloud, applesignin,
increased-memory-limit, extended-virtual-addressing…), `beta-reports-active`,
`get-task-allow`, và keychain group của team khác. Ký lại bằng Apple ID free / ESign
thì profile không có mấy quyền đó → iOS chặn cài hoặc chặn chạy.
v22 đọc `Payload/*.app/*.entitlements`, liệt kê quyền sai, thay bằng hồ sơ tối thiểu:

```xml
<key>application-identifier</key><string>$(AppIdentifierPrefix)$(CFBundleIdentifier)</string>
<key>keychain-access-groups</key><array><string>$(AppIdentifierPrefix)$(CFBundleIdentifier)</string></array>
```

Bật/tắt bằng checkbox **Sửa quyền** (mặc định BẬT). Tắt thì giữ nguyên file gốc.

**② Nhận diện anti-cheat.** Quét tên file trong gói: `anogs`, `BqCCS`, `aovai`,
`CrashSight`, `DataDomeSDK`, `wukong`, `anort`, `MSDK…`. Gặp là biết ngay gói game online,
và kết luận đổi giọng: **đã vá được gì** (môi trường, chữ ký, debugger) và **cái gì nằm
trên server** (skin, kim cương, VIP) — không còn câu "gói này không có license để bẻ" làm
tiêu đề, vì nó vô nghĩa với người dùng.

`finalVerdict` thêm nhánh `meta.antiCheat` + `meta.ent`; `app.js` hiển thị thêm 2 dòng
thống kê "Quyền đã sửa" và "Lớp bảo vệ". Không đổi API cũ — `V22` là module riêng
(`window.V22`), nạp trước `zcore.js`.

Test thật: IPA Liên Quân 240 MB → 24 điểm vá · bỏ 5 quyền App Store · nhận 8 thư viện
bảo vệ · đóng gói ĐẠT · tải 242,7 MB OK · 0 lỗi JS.

## 0. v21 — vá được cả gói KHÔNG có bảng hàm ObjC (Unity / Swift / C++ / Flutter)

**Vấn đề của v20:** engine chỉ biết đúng một lớp — bảng hàm ObjC (`__objc_classlist`).
Gặp game Unity (IL2CPP), app Swift, app C++ hay Flutter thì bảng đó rỗng → tool in ra
"gói này không có license để bẻ" rồi dừng. Đó không phải "không có gì để vá", mà là
**tìm sai chỗ**.

**v21 quét 4 lớp, lớp nào có điểm thì vá lớp đó:**

| Lớp | Đọc gì | Ví dụ vá được | Ghi chú |
|---|---|---|---|
| L1 ObjC | `__objc_classlist` → method list | `-[LQNewLicenseManager authorized]`, `state`, `keyExpired`, form nhập key | như v20 |
| L2 SYMBOLS | `LC_SYMTAB` (nlist_64) — tên hàm C / C++ (mangled) / Swift (mangled) | `isPremium`, `hasPurchased`, `validateReceipt`, `isJailbroken`, `isDebuggerAttached`, `...IsPatchedArchive...` | 1 binary Unity có thể có 60.000 ký hiệu |
| L3 STRINGS | mọi section dữ liệu (`__cstring`, `__const`, `__DATA_DIRTY`, section riêng của packer) | `/Applications/Cydia.app`, `/var/jb`, `DYLD_INSERT_LIBRARIES`, `FridaGadget`, `substrate`… | đổi **cùng độ dài**, không đổi kích thước file |
| L4 STUBS | `__stubs` + bảng indirect symbol | stub `_ptrace` → `mov x0,#0; ret` (chặn `PT_DENY_ATTACH`) | chỉ đụng stub, không đụng code khác |

**Đo thật trên gói của bạn (chạy trong Chrome, không phải script ngoài):**

| Gói | v20 | v21 |
|---|---|---|
| `Prime_OREO_v16.ipa` (470 MB, 602 file, Unity IL2CPP) | dừng, báo "không có license" | **66 điểm** (4 ký hiệu + 62 chuỗi) trên `UnityFramework` + `aovnet`, kiểm tra ĐẠT, đóng gói lại ĐẠT |
| `mini.ipa` (78 MB, mod aovnet) | 11 hàm ObjC | **91 điểm** (11 ObjC + 6 ký hiệu + 74 chuỗi), ĐẠT |

Bộ phân loại tên dùng **token** chứ không regex thô — đã loại đúng mấy ca khớp nhầm:
`tfunlock`, `tapmNativeQueueIsFull`, `google::protobuf::strings::Substitute`,
`ImGui::IsItemActivated`, `mbedtls_x509_crt_is_revoked`.

**Vẫn không làm được (nói thẳng):** khoá nằm trong code C# của game Unity (IL2CPP) thì
byte trong file không sửa được logic — phải vá lúc chạy (script Frida kèm theo) hoặc dùng
bản mod có sẵn. Khoá kiểm tra phía server cũng vậy.

---

## 0b. v20 — "sao bản của người ta có quảng cáo mà không văng?" (đã tìm ra, có bằng chứng)

Mổ 5 gói crack đang chạy được trên máy thật (Miusu / ZOROxYOUNG / TUMADAM / FREE MIGUL / LQ 1.64.11789525)
và so từng file với 12 gói gốc. Kết quả:

| Gói | `Payload/kgvn.app/AOVLaunchScreenImage.png` | Ghi chú |
|---|---|---|
| gói gốc (12 gói) | 37.889 byte, md5 `88cd7e529f…` | ảnh gốc của game, PNG kiểu CgBI 1136×640 |
| Miusu | **1.359.358** byte | ảnh quảng cáo của họ |
| ZOROxYOUNG | **2.384.925** byte | ảnh quảng cáo của họ |
| TUMADAM | **2.767.254** byte | ảnh quảng cáo của họ |
| FREE MIGUL | **3.253.983** byte | ảnh quảng cáo của họ |
| LQ 11789525 | **2.794.500** byte (1672×941) | đúng tấm poster TiOSVN bác gửi |

Tức là: **"quảng cáo" của họ không phải dylib — họ thay thẳng file ảnh khởi động trong app.**
Không có một dòng code nào chạy lúc mở app ⇒ **không có gì để văng**.

Còn dylib quảng cáo của họ (2 file 79.424 byte, `Data/data.dylib` + `TMESLiveSDK_Resources.bundle/id.lproj/key.dylib`)
mổ ra: `__text` chỉ **912 byte**, `__cstring` **96 byte**, **không có ảnh nhúng**, và chỉ làm đúng 1 việc —
đăng ký 1 observer rồi `openURL` sang `t.me/...` một lần, chống lặp bằng `NSUserDefaults`.
Không tạo cửa sổ.

So với bản v16→v19 của mình: dylib **tạo UIWindow + UIImageView** và **quét `objc_getClassList`
+ `method_setImplementation` toàn bộ class lúc ~1,5 giây**. Đúng mốc app chết. Đó là 2 thứ đã bị bỏ.

### v20 làm gì

1. **Ảnh quảng cáo = thay file `AOVLaunchScreenImage.png`** (đúng cách của họ) — 0 dòng code, không thể văng.
   Ảnh được đổi sang PNG ngay trong trình duyệt, giữ tỉ lệ, cạnh dài ≤ 1672.
2. **Dylib bản 20 tối giản**: chỉ chờ app lên hẳn rồi `openURL` **1 lần** (giữ cờ trong `NSUserDefaults`).
   - **Không** `UIWindow` · **không** `makeKeyAndVisible` · **không** `addSubview` · **không** `UIImageView`
   - **Không** quét class, **không** swizzle khi mặc định
   - Kiểm bằng `strings`: 0 lần xuất hiện `UIWindow` / `makeKeyAndVisible` / `addSubview` / `UIImageView` / `UIViewController`
3. **Mở khoá runtime thành tuỳ chọn, mặc định TẮT** (trước đây luôn bật). Bật thì chỉ còn quét
   class license, **bỏ qua toàn bộ class hệ thống** (`NS* UI* CA* CF* SK* AV* WK* …`) — v16–v19 quét cả class Apple.
4. **Tắt hẳn dylib**: gói chỉ còn vá byte + ảnh khởi động.

### Số đo (bản v20, gói LQ `1.64.11789525`, 455 MB)

| Kiểm | Kết quả |
|---|---|
| Chạy đúng giao diện (Chrome headless), ảnh + dylib bật | 0% → **100% trong 9,6 s**, 0 lỗi JS |
| Số file trong IPA ra | 417 (416 gốc + 1 dylib), `unzip -t` **No errors** |
| Ảnh khởi động trong IPA ra | **md5 khớp 100%** với ảnh poster nạp vào (1.168.599 byte PNG) |
| `OreoTool.dylib` trong IPA | 251.808 byte, **md5 khớp** bản ký ad-hoc, **57/57 trang SHA-256**, bad = 0 |
| Nhúng | `LC_LOAD_DYLIB @executable_path/Frameworks/OreoTool.dylib` trong `kgvn` (72 byte) |
| Vá license | 7 hàm · 56 byte · **lệch ngoài vùng vá = 0** · chữ ký binary 27/27 |
| Live | `index.html` / `app.js` / `zcore.js` / `adlib.js` md5 **khớp local**, tiêu đề `iOSPatch v20` |

### Vẫn còn treo (nói thật)

- **Không có iPhone** ⇒ chưa cài thử bản IPA đã vá trên máy thật được.
- Nếu vẫn văng khi đã tắt dylib: thì không phải dylib. Cần log `Cài đặt → Quyền riêng tư & Bảo mật →
  Phân tích & Cải thiện → Dữ liệu phân tích` (file `kgvn…ips`).

---


## 0a. v19 — sửa lỗi web đứng im ở 0% "mở file…" (bản v18 trên mạng KHÔNG có bản này)

Triệu chứng: bật "Dylib quảng cáo" rồi thả IPA → thanh tiến trình đứng nguyên 0% / "mở file…",
không báo lỗi, bấm lại cũng không chạy (vì cờ đang-chạy bị kẹt).

Nguyên nhân thật (đã đo, không đoán): trong `app.js` hàm `start()`, biến `adUnlock` được **dùng
trước khi khai báo** — khối `if (adOn) { … adUnlock … }` nằm phía trên dòng `const adUnlock = …`.
JavaScript ném `ReferenceError: Cannot access 'adUnlock' before initialization` ngay tại đó, và vì
chỗ ném nằm **ngoài** `try/catch` nên lỗi bị nuốt im lặng → màn hình đứng ở 0%.

Đo trên bản cũ: đứng 42 giây, 1 lỗi `ReferenceError`, không chạy tiếp.
Đo trên bản v19: 0% → 100% trong 6–7 giây.

Đã sửa:
- Dời `const adUnlock` (và `strong`, `blindOn`) lên **trước** khối `if (adOn)`.
- Thêm `onFatal()` + bắt `unhandledrejection`: từ nay mọi lỗi bất ngờ đều hiện màn hình lỗi
  kèm lý do, tự mở khoá cờ đang-chạy — không bao giờ "chết im" ở 0% nữa.
- Nhãn phiên bản trên web đổi thành v19 (trước đó phần chữ vẫn ghi v17 dù file JS đã v18 — đúng như bác phản ánh).

Test bằng Chrome headless, **bấm đúng giao diện** (bật dylib → nạp file), không gọi thẳng engine:
| Gói | Bản | Kết quả |
|---|---|---|
| mini 81MB | v17 cũ | ĐỨNG 42s ở 0%, `ReferenceError` |
| mini 81MB | v19 | 100% trong 6.2s, 11 hàm, 0 lỗi |
| 451MB | v19 | 100% trong 10.6s, 7 điểm chặn, 0 lỗi |
| 566MB (Liên Quân) | **v19 live** | 100% trong 7.0s, 6 hàm, 0 lỗi |

> Bài học: các bản test trước đây chỉ gọi thẳng `ZP.autoPatch()` nên **không bao giờ chạm vào hàm
> `start()` của giao diện** — đó là lý do lỗi này lọt qua tận v18.

---

## 0b. v18 — sửa đúng chỗ "dylib quảng cáo cài vào bị văng"

Em mổ 7 gói crack của kênh khác (bác gửi 12/11) và lấy **con dylib quảng cáo đang chạy được trên máy thật**
ra làm chuẩn. Khác biệt nằm ở **vòng đời cửa sổ**, không phải ở chỗ build:

| Việc | v17 | v18 |
|---|---|---|
| `makeKeyAndVisible` | CÓ gọi (cướp key window của Unity) | **KHÔNG bao giờ gọi** |
| `resignKeyWindow` | CÓ gọi | **KHÔNG bao giờ gọi** |
| Tạo `UIWindow` | chỉ `initWithFrame:` | **`initWithWindowScene:`** (iOS 13+), fallback `initWithFrame:` |
| Thời điểm hiện | +350ms sau khi nạp, bất kể app đang khởi động | **chờ `applicationState == 0`** rồi mới hiện |
| Chạm vào màn hình | cửa sổ nuốt chạm | `userInteractionEnabled = NO` → chạm xuyên xuống game |
| Chế độ | 1 = vừa khung, 2 = phủ kín | thêm **0 = KHÔNG tạo cửa sổ nào** (chỉ mở link Telegram 1 lần) |

Lý do: dylib quảng cáo của kênh khác (BeeBranding 50KB / ResourceManager 79KB) **không hề gọi
`makeKeyAndVisible`**. Gọi nó trong lúc Unity đang dựng scene = app mất key window → đúng kiểu
"hiện splash 2 giây rồi tắt". Nếu máy vẫn khó tính: chọn chế độ **0** trong web — khi đó dylib
không tạo cửa sổ nào cả, chỉ chờ app active rồi mở link (giống hệt con 79KB kia, đã chạy được).

> Ghi chú trung thực: v17 từng đoán nguyên nhân là `minOS = 18.0` của dylib. **Sai** — dylib của
> kênh khác khai `minOS 14.0` và `15.0` vẫn chạy bình thường. v17 hạ xuống 12.0 vẫn nên giữ
> (an toàn hơn), nhưng nó **không phải** nguyên nhân gây văng.

## 0. v17 — điều đã đổi (đọc trước khi sửa code)

**Con dylib quảng cáo giờ do TRÌNH BIÊN DỊCH THẬT sinh ra, không còn header Mach-O tự đắp tay.**

Trước đây `adlib.js` chứa một dylib do code tự dựng từng byte (segment/LC viết tay). Kiểu đó luôn có
rủi ro: thiếu `__unwind_info`, `__eh_frame`, `DYSYMTAB`, `BUILD_VERSION`, sai `__LINKEDIT`… — và đó
đúng là kiểu lỗi làm app mở lên rồi tắt, không có hộp thoại nào.

v17 làm lại từ gốc:

| Trước (≤ v16) | v17 |
|---|---|
| Dylib tự đắp header bằng JS | Dylib biên dịch bằng **clang/ld64** (zig cc), target `arm64-ios.12.0` |
| Cấu hình ghi ở offset cứng `0x4300` | Cấu hình nằm trong section `__DATA,__acfg`, tìm theo **magic `OREOCFG1`** |
| Ảnh là file rời `Frameworks/OreoAd.jpg` | Ảnh nhúng thẳng vào section `__DATA,__aimg` (≤ 172KB) |
| Không có phần mở khoá | `flags` bit0 = **swizzle ObjC runtime** (`authorized`, `isUnlocked`, `state`, `verifiedDeadline`…) |
| Thời gian ghi kiểu u64 nanosecond | Ghi thẳng **mili giây (u32)** |

### Cấu trúc `__acfg` (byte trong section, magic ở offset 0)

| Offset | Kiểu | Nội dung |
|---|---|---|
| 0 | char[8] | `OREOCFG1` |
| 8 | char[384] | URL mở ra (Telegram) |
| 392 | u32 | `delay_ms` — hiện ảnh bao lâu |
| 396 | u32 | `mode` — 1 = vừa khung, 2 = phủ kín |
| 400 | u32 | `flags` — bit0 mở khoá runtime, bit1 anti-detect |
| 404 | u32 | `img_len` |
| 408 | u32 | `img_off` — offset ảnh trong file (build script điền) |
| 412 | u32 | `img_cap` — sức chứa section ảnh |
| 416 | u32 | `tick_ms` — nhịp poll trạng thái app (250) |
| 420 | u32 | `show_at_ms` — trễ trước khi hiện ảnh (350) |
| 424 | char[32] | ghi chú |

### Vòng đời dylib lúc app chạy

1. `+350ms`: dựng `UIWindow` riêng (level 2.000.001), `UIImageView` full màn hình từ `NSData`
2. hiện `delay_ms` → gọi `openURL:options:completionHandler:` mở link
3. poll `applicationState` mỗi 250ms: thấy app rời foreground rồi **quay lại** mới gỡ màn hình → vào game
4. `openURL` fail → gỡ sau 2.1s · không rời app → gỡ sau 9s · chốt cứng 7.5 phút
5. nếu `flags & 1`: +1.5s sau, quét toàn bộ class ObjC và thay IMP của các method license

### Muốn build lại dylib

Bộ build nằm trong thư mục `dylib-kit/` của gói source này:

```bash
./build.sh ảnh-splash.jpg      # cần zig (pip install ziglang)
```

Nó chạy: `clang -target aarch64-ios.12.0 -dynamiclib` → ghi config + ảnh → ký ad-hoc → in ra số trang
đã băm. Sau đó chạy `python3 gen_adlib.py` để nhúng dylib mới vào `adlib.js` (dạng base64).

> **Bắt buộc**: mọi symbol của Apple đều lấy qua `dlsym`, chỉ còn `dlopen/dlsym/malloc/free` là
> undefined — và chúng được tham chiếu qua con trỏ (non-lazy bind). Lý do: linker `ld64.lld` hiện
> **crash** khi phải sinh lazy-bind cho symbol flat. Đừng đổi về gọi trực tiếp.

---

## 1. Đưa lên Netlify (30 giây)

1. Vào **https://app.netlify.com/drop**
2. Kéo **cả thư mục** vừa giải nén vào (nhớ `index.html` nằm ở gốc, đừng lồng trong thư mục con)
3. Netlify trả link `https://...netlify.app` → mở bằng điện thoại/máy tính là dùng được

Không cần build, không cần cài gì. Cũng có thể mở trực tiếp `index.html` trên máy tính.

## 2. Cách dùng

1. Thả file `.ipa` vào ô đầu tiên (hoặc bấm để chọn)
2. Ngồi đợi — máy tự chạy 6 bước, xem ở 2 khung nhật ký:
   - **① Tiến trình**: đang ở bước nào
   - **② Chi tiết**: class license tìm được, từng hàm bị sửa, byte trước/sau
3. Xong → bấm **Lưu IPA xuống máy** (trên Chrome/Edge máy tính: ghi thẳng ra đĩa, không tốn RAM)
4. Ký lại rồi cài: **Sideloadly / Esign / TrollStore**

> Chữ ký cũ hỏng sau khi patch là bình thường — mọi tool đều vậy, ký lại là xong.

## 3. v9 — gói KHÔNG có license (game, app thuần)

Trước v9: gặp gói không có class license là dừng, báo lỗi "game Unity — không vá được".
Nhưng thực tế đa số gói đó vẫn có thứ để sửa: **điểm phát hiện môi trường** — chính là thứ làm
app thoát ngay sau khi bạn ký lại bằng ESign/Sideloadly.

v9 tự chuyển sang chế độ đó và vá:

| Nhóm | Ví dụ hàm | Vá thành |
|---|---|---|
| jailbreak | `checkJailBreak`, `jailbroken`, `hasCydia`, `hasFrida` | "không phát hiện" |
| ký lại | `hasEmbeddedMobileprovision` | "không có provisioning" |
| debugger | `isDebuggerAttached`, `isDebuggerConnected` | "không có debugger" |
| toàn vẹn | `isIntegrityEnabled`, `isTampered` | "không bị sửa" |
| hook | `hasHookedModules`, `isTweaked` | "không bị hook" |

Kết luận riêng (màu xanh dương): **"ĐÃ XỬ LÝ N ĐIỂM CHẶN"** — không giả vờ là đã bẻ được license.
Luật hẹp có chủ đích: không đụng setter, không đụng `isProxy` của NSProxy (sửa là văng app).

**Không làm được (và nói thẳng trên trang):** khoá phía server, mua đồ trong game (skin/kim cương) —
số dư do server giữ, sửa file không đổi được.

## 3. Nó tự làm những gì

| Bước | Máy làm gì |
|---|---|
| Quét | Liệt kê **mọi** binary Mach-O trong `Payload/` — kể cả `Frameworks/*.framework/*` và `*.dylib` |
| Chấm điểm | Đọc ObjC classlist của từng binary, chấm điểm các class kiểu `*License*`, `*Authoriz*` và các hàm `isUnlocked / authorized / gateWithUnlocked:` … |
| Chọn | Ưu tiên binary nhỏ / framework của app trước, engine khổng lồ (Unity…) sau → nhanh hơn nhiều |
| Patch | Tự chọn hàm: getter bool → `mov w0,#1; ret`, cờ xấu (`needsRegistration`, `keyExpired`) → `mov w0,#0; ret`, hàm `gate…` → gọi block với `YES` |
| Kiểm chứng | Đọc lại từng byte sau khi ghi, sai một byte là **huỷ**, không xuất file hỏng |
| Đóng gói | Nén lại đúng 1 binary, các file khác copy nguyên luồng nén cũ → nhanh, không phình file |

Nếu license nằm rải ở nhiều binary (app + SDK dylib), tool patch tối đa 3 binary cùng lúc.

**d) Dylib quảng cáo bị "văng" app**
Dylib cũ mang theo **khối chữ ký code cũ** (LC_CODE_SIGNATURE trỏ vào blob 16 KB đã hỏng) → iOS dlopen xong kiểm chữ ký là chết. Bản này:
- **Bỏ hẳn** `LC_CODE_SIGNATURE` khỏi dylib trước khi nhúng → tool ký lại (Sideloadly/Esign) ký sạch, không đụng blob rác nào
- Đổi tên thành `OreoTool.dylib`, `LC_ID_DYLIB = @rpath/OreoTool.dylib`
- Kiểm tra chỗ trống trong header binary chính trước khi thêm `LC_LOAD_DYLIB` (hết chỗ thì bỏ dylib + ghi rõ trong nhật ký, không làm hỏng IPA)
- Trong **Tuỳ chọn nâng cao** có công tắc **Tắt dylib** — muốn IPA sạch chỉ crack thì tắt đi

Nếu ký xong vẫn văng: tắt công tắc dylib rồi chạy lại để xác nhận nguyên nhân nằm ở dylib hay ở bản ký.

**e) Crack đã kiểm chứng bằng cách so trực tiếp với bản crack chạy được**
So từng byte vùng code của `aovnet` với bản crack của bạn bạn (bản Nokey chạy được thật):

| Hàm | Bản bạn | Bản Oreo Tool |
|---|---|---|
| `-[LQNewLicenseManager authorized]` | `mov w0,#1; ret` | giống hệt |
| `-[MGProWebLicense isUnlocked]` | `mov w0,#1; ret` | giống hệt |
| `-[MGProWebLicense gateWithUnlocked:]` | nhảy sang helper, `x1 = block`, trả YES | gọi thẳng block với `YES` |

Ngoài 3 hàm đó, bản này patch thêm 8 chỗ **cùng loại, an toàn** — hộp thoại nhập key không còn hiện ra:
`showLoginForm`, `showExpiredForm`, `openActivationPage`, `presentActivationUI` → `ret`;
`needsRegistration`, `keyExpired` → `NO`; `LQNewAPIServer authorized`, `HNAOVStreamHost authorized` → `YES`.

Kết quả chạy thật trên `Migul.ipa` của bạn: patch 11 hàm · đổi đúng 54 byte · đọc lại 11/11 khớp · 455 file · `unzip -t` sạch.

## 4. Dylib quảng cáo

Bật ở thẻ **Dylib quảng cáo**, nhập link Telegram của bạn (mặc định `https://t.me/miralji`), chọn thời điểm mở.

Khi patch xong, tool sẽ:
1. Thêm `Payload/<App>.app/Frameworks/OreoTool.dylib` (16 KB, arm64) vào IPA
2. Thêm lệnh `LC_LOAD_DYLIB → @executable_path/Frameworks/OreoTool.dylib` vào binary chính

Khi app chạy: sau N giây → `UIApplication.sharedApplication` → `NSURL URLWithString:` → `openURL:`
→ mở đúng link của bạn một lần mỗi lần khởi động.

Dylib được tạo thủ công (không cần Xcode/SDK), đã kiểm chứng bằng:
- **LIEF**: parse đúng header / segment / section / dyld info
- **Unicorn (giả lập ARM64)**: chạy thật hàm constructor, xác nhận đúng chuỗi gọi runtime và đúng URL

Nếu binary chính **hết chỗ trống trong header** (hiếm), tool bỏ qua dylib và ghi rõ trong nhật ký — khi đó nhúng bằng Sideloadly.

## 5. Giới hạn thật (nói trước cho khỏi mất thời gian)

- Binary phải **đã decrypt** (`cryptid = 0`). App tải từ App Store còn mã hoá thì không patch được.
- App **Swift thuần / Flutter / IL2CPP** không có ObjC classlist → tool báo không tìm thấy.
- License **kiểm tra phía server** → patch local chỉ mở phần UI, không mở được dữ liệu server trả về.
- App có **anti-tamper / kiểm tra chữ ký / jailbreak detection** có thể crash sau khi patch.
- Tool patch theo *tên hàm*; app đặt tên lạ hoàn toàn thì có thể cần chỉnh tay (mục Tuỳ chọn nâng cao).

## 6. Hiệu năng (đo thật trên IPA 523 MB)

| Việc | Thời gian |
|---|---|
| Quét + chọn binary + patch + kiểm chứng | ~1 giây |
| Đóng gói lại 455 file | ~4–5 giây |
| Tổng | **~5–6 giây** |

Bản cũ mất ~9,5 giây và làm treo tab. Bản này:
- Giải nén vào buffer cấp trước (không cấp phát 2 lần 130 MB)
- Không nén lại cả file, chỉ nén binary đã sửa
- Ghi thẳng ra đĩa bằng File System Access API (Chrome/Edge) → không giữ 500 MB trong RAM
- Nhả buffer binary ngay sau khi nén xong

## 7. Cấu trúc

```
index.html    giao diện
style.css     theme tối
app.js        luồng chạy + 2 khung nhật ký + lưu file
zcore.js      Mach-O / ObjC / patch / ZIP / tự dò license
adlib.js      template dylib quảng cáo (16 KB, base64)
```

## 8. Quyền riêng tư

Không có `fetch`, không có analytics, không upload. File IPA chỉ được đọc trong máy bạn.

---

Chỉ dùng cho app bạn sở hữu hoặc có quyền can thiệp.

---

## 9. Bản v4 (11/11) — sửa đúng những lỗi bạn báo

**a) Nhật ký ghi sai tên IPA**
Dòng đầu khung Chi tiết giờ ghi đúng **file bạn vừa chọn**: tên + dung lượng + giờ sửa lần cuối, kèm câu "Đọc trực tiếp từ chính file này".
Nếu vẫn thấy tên cũ, nghĩa là trình duyệt đang mở **bản web cũ trong cache** → Ctrl+F5 (hoặc xoá cache) rồi thả lại file.

**b) Patch xong app crash ngay khi mở (kể cả khi không bật dylib)**
Nguyên nhân: bản cũ patch cả những hàm **trả về object** (`licenseExpiresAt`, `currentLicense`…) thành `return 1` → app gọi `[NSDate ...]` trên con trỏ 0x1 → crash tức thì.
Bản v5:
- Hàm trả về **object / struct / float** → **không patch** (ghi vào nhật ký lý do)
- Hàm `gate…` chỉ patch khi **đối số thật sự là block**, đúng thanh ghi (trước đây hard-code `x2`, hàm 2–3 tham số là sai)
- Hàm khởi tạo / hàm hệ thống / hàm quá ngắn → bỏ qua
- Chế độ "mạnh" (tuỳ chọn) mới patch setters và các hàm còn lại

**c) Nhảy cóc khi một binary không đọc được**
Binary nào không phải Mach-O hoặc lỗi cấu trúc, giờ ghi rõ lý do trong nhật ký thay vì im lặng bỏ qua — bạn thấy được nó quét cái gì, bỏ cái gì.

Ngoài ra: bấm "File khác" rồi thả file mới không còn bị kẹt ở trạng thái "đang chạy".

---

## 4. Trang "Soi gói" (`check.html`) — v5

Thả IPA vào là máy báo:

- Binary nào giữ mod, bao nhiêu class / method
- **Có bị bảo vệ không**: khối chống sửa `__integrity / __intseal / __dcb_trap / __virt_map`,
  segment code phụ `__PRIME_TEXT`, và **tỉ lệ tên hàm đọc được** — dưới 80% là tên hàm đã bị mã hoá
- Danh sách hàm license đọc được (`authorized`, `isUnlocked`, `gateWithUnlocked:`…) để biết patch cái nào

Đo thật trên 4 gói:

| Gói | class | tên hàm đọc được | hàm license tìm ra |
|---|---|---|---|
| Prime Antiban | 55 | 100% | `LQNewLicenseManager authorized`, `LQNewAPIServer authorized` |
| Migul | 72 | 100% | + `MGProWebLicense isUnlocked`, `gateWithUnlocked:` |
| Liên Quân Chấp Tố | 68 | **0%** | (không đọc được) |
| kgvn / SKYCheat | 53 | **0%** | (không đọc được) |

→ Gói 0% thì patch theo tên là bất khả thi; phải chạy runtime (Frida) trên máy thật mới bóc được.

---

## 10. Bản v6 (11/11) — thương hiệu của bạn

Thêm thẻ **Thương hiệu của bạn (rebrand)** ở trang đầu:

| Ô | Tác dụng |
|---|---|
| **Tên app ngoài màn hình** | Ghi lại `Info.plist` (`CFBundleDisplayName` + `CFBundleName`) → tên hiện dưới icon trên điện thoại. Độ dài tuỳ ý. |
| **Tên ngắn cho tiêu đề menu** | Thay chuỗi tiêu đề nằm trong binary của mod (ví dụ `Prime Antiban`) → tên của bạn. |

Vì sao phải có 2 ô: tiêu đề menu nằm trong binary với **ô chữ cố định độ dài** (13 ký tự với
"Prime Antiban"), nên tên ngắn phải ≤ tên gốc. Tên app ngoài màn hình thì ghi lại cả file plist
nên không giới hạn độ dài.

Đo thật trên `Prime_Antiban_NewIPA_AuthStable_20261028`:
- `CFBundleDisplayName` "Prime Antiban" → "Oreo Tool - Telegram @miralji" (plist XML đọc lại bằng
  `plistlib` của Python: đúng)
- tiêu đề trong `aovnet`: `Prime Antiban` → `Oreo @miralji`, `PRIME ANTIBAN` → `OREO @MIRALJI`
  (đọc lại byte: 2/2 chỗ, không đổi kích thước file)

**Gói bị packer mã hoá chuỗi** (SKYCheat / 131Cheat / Liên Quân Chấp Tố — tỉ lệ tên hàm đọc được 0%)
thì không tìm thấy chuỗi tiêu đề để thay; tool ghi rõ trong nhật ký và chỉ đổi tên app ngoài màn hình.

**Không đụng vào link API trong binary.** Link kiểu `https://antih4x.solstice.wtf` là **server cấp
key / cấu hình menu** chứ không phải link thông tin — sửa nó là mod mất dữ liệu, dễ treo. Nên tool
để nguyên.
