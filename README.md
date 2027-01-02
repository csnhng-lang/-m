# Bot Discord — giới thiệu tài khoản khi @user

Bot Discord trả về **thẻ hồ sơ chi tiết** mỗi khi có người mention một thành viên, kèm danh sách
**các tài khoản liên kết** (GitHub, Steam, Riot, email…) do quản trị server tự nhập.

Repo có **hai bản chạy được, dùng chung dữ liệu và chung file `.env`**:

| Bản | Ngôn ngữ | Entry point | Dùng khi nào |
|---|---|---|---|
| **Node.js** (chính) | Node 18+ · discord.js 14 | `npm start` → `src/index.js` | Host mặc định Node.js, hoặc panel báo *"expects /package.json"* |
| Python | Python 3.11+ · discord.py 2.x | `python main.py` | Host runtime Python |

Cả hai đọc/ghi **cùng một** `data/accounts.json` với cùng cấu trúc, nên đổi qua lại không mất dữ liệu.

> Xem trước output thật: [`docs/preview.html`](docs/preview.html) (dựng từ code)
> hoặc `node scripts/preview.mjs` / `python scripts/preview_embed.py`

```
@Bot @user        →  bot trả lời bằng embed hồ sơ (mặc định)
@user             →  bot trả lời (nếu MENTION_TRIGGER=any)
!info @user       →  lệnh chữ
/whois user:@user →  lệnh slash (rieng_tu:true = chỉ mình bạn thấy)
```

---

## 1. Bot hiển thị những gì

**Từ Discord (công khai, ai trong server cũng thấy được):**

| Nhóm | Nội dung |
|---|---|
| Danh tính | ID, username, tên hiển thị, biệt danh trong server, là bot hay người |
| Thời gian | Ngày tạo tài khoản, ngày vào server, ngày boost — kèm "cách đây bao lâu" (tự đổi theo timezone người xem) |
| Vai trò | Vai trò cao nhất + danh sách vai trò, màu embed lấy theo vai trò cao nhất |
| Khác | Huy hiệu (Active Developer, Early Supporter…), banner, trạng thái online, hoạt động (nếu bật presence) |

**Từ kho dữ liệu của server (do admin nhập, không lấy từ đâu khác):**

| Nhóm | Nội dung |
|---|---|
| Tài khoản liên kết | Loại (github/steam/riot/…), handle, nhãn, link, đã xác minh chưa, ngày thêm |
| Ghi chú nội bộ | Chỉ người có quyền xem (xem mục 8) |
| GitHub công khai | Nếu bật `GITHUB_ENRICH`: tên, bio, số repo, follower, ngày tạo tài khoản GitHub |
| **Ra/vào kênh thoại** | Bot báo vào kênh chữ khi ai đó vào / rời / chuyển kênh thoại, kèm **giờ Việt Nam** dạng `21:35 (9 giờ 35 tối)`, ngày, và thời lượng đã ở trong kênh |
| **Lịch sử kênh thoại** | Lưu từng phiên (vào lúc nào, ra lúc nào, bao lâu) vào `data/voice-log.json`; xem lại bằng `/thoigian` |

**Bot KHÔNG làm và không thể làm:** không đọc email/số điện thoại/tin nhắn riêng của ai, không đăng nhập
vào tài khoản của người khác, không lấy dữ liệu từ server mà bot không ở trong, không gửi dữ liệu ra
ngoài (trừ gọi GitHub API công khai khi bạn bật tính năng đó).

---

## 2. Chạy bản Node.js (khuyến nghị)

```bash
git clone https://github.com/csnhng-lang/-m.git
cd ./-m            # tên repo có dấu "-" nên cần ./

npm ci             # hoặc: npm install
cp .env.example .env   # điền DISCORD_TOKEN (+ GUILD_ID)
npm start
```

Log khi chạy đúng:

```
07:14:27 | INFO    | accountbot | Đã nạp 0 hồ sơ từ data/accounts.json
07:14:28 | INFO    | accountbot | Đã đăng nhập: TenBot#1234
07:14:28 | INFO    | accountbot | Đã đồng bộ 4 lệnh vào guild 123456789012345678
```

Lệnh phụ:

```bash
npm test                            # 146 test (node:test), không cần token
npm run doctor                      # chẩn đoán: vì sao bot không chạy
npm run doctor -- --login           # kiểm tra token bằng cách đăng nhập thật
bash start.sh                       # khởi động kiểu panel: tự cài deps nếu thiếu rồi chạy bot
node scripts/preview.mjs            # xem trước embed hồ sơ + độ dài ký tự
node scripts/preview.mjs --voice    # xem trước thông báo ra/vào kênh thoại
node scripts/manage.mjs list        # CLI quản lý dữ liệu
```

## 2b. Deploy lên hosting (Botkeep, Pterodactyl, panel Node.js)

```
Runtime:   Node.js 18+  (Botkeep gợi ý Node 22)
Start:     npm start
Nguồn:     GitHub → csnhng-lang/-m → nhánh main
Secrets:   DISCORD_TOKEN, GUILD_ID … đặt ở mục Environment (KHÔNG upload .env)
```

Chi tiết + bảng sự cố: [`docs/DEPLOY-BOTKEEP.md`](docs/DEPLOY-BOTKEEP.md)

## 3. Chạy bản Python (tuỳ chọn)

```bash
python -m venv .venv && source .venv/bin/activate    # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env
python main.py                                      # hoặc: python bot.py
```

Trên panel Python, startup command là `python main.py` (hoặc `pip install -r requirements.txt && python main.py`).

## 4. Docker

```bash
docker build -f Dockerfile.node -t account-bot . && docker run --env-file .env -v ./data:/app/data account-bot
docker build -f Dockerfile -t account-bot-py .       # bản Python
```

---

## 5. Tạo bot trên Discord Developer Portal

1. Vào <https://discord.com/developers/applications> → **New Application**.
2. Tab **Bot** → **Reset Token** → copy vào `DISCORD_TOKEN`.
3. Vẫn tab **Bot**, bật **Privileged Gateway Intents**:
   - ✅ **MESSAGE CONTENT INTENT** — bắt buộc để bot đọc được mention.
   - ✅ **SERVER MEMBERS INTENT** — bắt buộc để lấy vai trò/ngày vào server.
   - ⬜ **PRESENCE INTENT** — tuỳ chọn (bật thì đặt `PRESENCE_INTENT=true`).
   - ✅ Kênh thoại **không cần** intent đặc biệt: `GUILD_VOICE_STATES` là intent thường, bot tự bật.
   - **Requires OAuth2 Code Grant** phải **TẮT**.
4. Tab **OAuth2 → URL Generator**: scope `bot` + `applications.commands`, quyền
   `View Channels`, `Send Messages`, `Embed Links`, `Read Message History` (= **84992**),
   và **View Audit Log** (= `128`) nếu dùng thông báo "bị ngắt kết nối / bị chuyển kênh" → tổng **85120**.
5. Mời bot bằng link mẫu (thay `YOUR_APP_ID`):

```
https://discord.com/api/oauth2/authorize?client_id=1572129077446578218&permissions=85120&scope=bot%20applications.commands
```

6. (Khuyến nghị) Điền `GUILD_ID` để lệnh slash hiện ngay thay vì chờ tới 1 giờ.

Chi tiết từng bước + bản dịch nhãn tiếng Việt: [`docs/INVITE.md`](docs/INVITE.md)

---

## 6. Cách dùng

| Cách | Ví dụ | Ai thấy kết quả |
|---|---|---|
| Mention bot + mention người | `@Bot @user` | Cả kênh |
| Mention trực tiếp (nếu `MENTION_TRIGGER=any`) | `@user` | Cả kênh |
| Lệnh chữ | `!info @user` | Cả kênh |
| Lệnh slash | `/whois user:@user` | Cả kênh (hoặc chỉ bạn với `rieng_tu:true`) |
| Menu chuột phải | Chuột phải vào người dùng → Ứng dụng → **Xem tài khoản** | Cả kênh |
| Trợ giúp | `/help` hoặc `@Bot` (không kèm ai) | Chỉ bạn |

Lệnh quản trị (cần quyền **Quản lý server**):

```
/taikhoan add user:@user type:github handle:csnhng-lang label:"GitHub chính" url:https://github.com/csnhng-lang verified:true
/taikhoan remove user:@user type:github handle:csnhng-lang
/taikhoan note user:@user note:"Đã xác minh danh tính"
/taikhoan list user:@user
/thoigian                          # giờ vào/ra kênh thoại + tổng thời gian của bạn
/thoigian user:@user               # của người khác (chỉ ID trong THOIGIAN_ALLOWED_IDS)
/kenhlog kenh:#log-thoai           # đặt kênh nhận thông báo vào/ra thoại (không cần sửa panel)
/kenhlog tat:true                  # tắt thông báo, vẫn lưu dữ liệu
/ngatketnoi user:@ai_do ly_do:"ồn quá"   # ngắt kết nối kèm lý do (hiện trong thông báo + Audit Log)
/chuyenkenh user:@ai_do kenh:#phong-2 ly_do:"chuyển nhóm"  # chuyển kênh kèm lý do
/treothoat kenh:#phong-choi       # treo bot 24/7 trong kênh thoại, tự vào lại khi bị văng/kéo ra
/treothoat                        # xem đang treo ở kênh nào
/treothoat tat:true               # tắt treo 24/7 và rời kênh
/nhac link:https://www.tiktok.com/@user/video/123...   # phát nhạc TikTok trong kênh thoại
/nhac                             # xem đang phát gì + hàng đợi
/nhac bo:true                     # bỏ bài đang phát
/nhac dung:true                   # dừng nhạc và xoá hàng đợi
/nhac roi:true                    # dừng nhạc và rời kênh thoại
/nhac luu:m1abc                   # phát lại một bài đã lưu trong kho
/luunhac link:https://www.tiktok.com/@user/video/123...   # lưu bài vào kho (không xoá sau khi phát)
/luunhac                          # xem kho nhạc đã lưu
/luunhac xoa:m1abc                # xoá một bài khỏi kho
```

Khi bot phát nhạc, thông báo **🎵 Đang phát** có 2 nút bấm ngay dưới: **⏹ Dừng** và **⏭ Bỏ bài**
(ai đang ở cùng kênh thoại hoặc có quyền Quản lý server mới bấm được).

---

## 7. Cấu hình (`.env` hoặc Environment của panel)

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `DISCORD_TOKEN` | — | **Bắt buộc.** Token bot |
| `GUILD_ID` | *(trống)* | ID server để đồng bộ lệnh slash ngay lập tức. **Trống cũng được**: bot tự đăng ký lệnh cho mọi server nó đang ở (hiện ngay) + bản toàn cục |
| `MENTION_TRIGGER` | `bot` | `bot` = phải mention bot rồi mention người; `any` = mention ai cũng trả lời (dễ spam); `off` = chỉ dùng lệnh |
| `COMMAND_PREFIX` | `!info` | Tiền tố lệnh chữ |
| `EPHEMERAL` | `false` | `true` = mọi kết quả `/whois` chỉ người gọi thấy |
| `COOLDOWN_SECONDS` | `8` | Chống spam: số giây tối thiểu giữa 2 lần xem cùng một người (`0` = tắt) |
| `PRIVACY_ROLE_ID` | *(trống)* | Role được xem ghi chú nội bộ + tài khoản `restricted` |
| `DATA_PATH` | `data/accounts.json` | Đường dẫn kho dữ liệu |
| `LOG_LEVEL` | `INFO` | `DEBUG`/`INFO`/`WARNING`/`ERROR` |
| `PRESENCE_INTENT` | `false` | Bật hiển thị online/hoạt động (phải bật intent ở Portal) |
| `GITHUB_ENRICH` | `false` | Tra hồ sơ GitHub công khai cho tài khoản `type=github` |
| `VOICE_LOG` | `true` | `false` = chỉ lưu file, **không** gửi thông báo (ghi nhận luôn bật) |
| `VOICE_LOG_CHANNEL_ID` | *(trống)* | ID kênh chữ để bot gửi thông báo ra/vào. Trống = chỉ ghi file |
| `VOICE_LOG_PATH` | `data/voice-log.json` | Nơi lưu lịch sử kênh thoại |
| `VOICE_LOG_MAX_DAYS` | `90` | Giữ lịch sử bao nhiêu ngày rồi tự dọn |
| `VOICE_NOTIFY_JOIN` | `true` | Có gửi thông báo khi vào kênh |
| `VOICE_NOTIFY_LEAVE` | `true` | Có gửi thông báo khi rời kênh |
| `THOIGIAN_ALLOWED_IDS` | `1406151499066900652` | Ai được dùng `/thoigian` (nhiều ID cách nhau dấu phẩy, `all` = mọi người). Không cần đặt nếu dùng đúng ID mặc định |
| `SETTINGS_PATH` | `data/settings.json` | Nơi lưu cấu hình đặt từ Discord (`/kenhlog`, `/treothoat`) |
| `VOICE_STAY_247` | `true` | Cho phép treo 24/7 trong kênh thoại. `false` = tắt hẳn tính năng |
| `VOICE_STAY_CHANNEL_ID` | *(trống)* | ID kênh thoại để treo sẵn từ Environment. Đặt bằng `/treothoat` trong Discord thì không cần biến này |
| `VOICE_STAY_SELF_MUTE` | `false` | Bot có **tự tắt tiếng** khi treo không. `false` (mặc định) = không tắt tiếng, phát nhạc được ngay |
| `VOICE_STAY_SELF_DEAF` | `true` | Bot có **tự điếc** (không nghe) khi treo không. Không ảnh hưởng phát nhạc |
| `MUSIC_ENABLED` | `true` | Bật tính năng phát nhạc TikTok (`/nhac`) |
| `MUSIC_MAX_MINUTES` | `0` | **0 = KHÔNG giới hạn** — phát được cả video 5 tiếng, thậm chí dài hơn. Đặt số phút (VD `120`) nếu muốn chặn |
| `MUSIC_MAX_QUEUE` | `20` | Số bài tối đa trong hàng đợi |
| `SPOTIFY_CLIENT_ID` | *(trống)* | Chỉ cần khi muốn đọc **album/playlist Spotify** (tạo app miễn phí ở Spotify Developer Dashboard) |
| `SPOTIFY_CLIENT_SECRET` | *(trống)* | Đi kèm Client ID ở trên |
| `MUSIC_BAR_STYLE` | `png` | Kiểu thanh tiến trình: `png` (ảnh tĩnh, mặc định) · `gif` (thanh động tự chạy trong máy người xem) · `text` (chỉ chữ, không gửi ảnh) |
| `MUSIC_BAR_GIF_SECONDS` | `10` | Độ dài mỗi vòng GIF (giây) — chỉ dùng khi `MUSIC_BAR_STYLE=gif` |
| `MUSIC_BAR_GIF_FPS` | `8` | Số hình/giây của thanh động (5–12) |
| `MUSIC_ADVANCE_POLL_MS` | `1000` | Nhịp tự kiểm tra "bài đã hết chưa" để sang bài kế (chống đứng im hàng đợi) |
| `MUSIC_AUTO_PAUSE_ALONE` | `true` | Chỉ còn mình bot trong kênh thoại thì **tự tạm dừng**, có người vào tự chạy tiếp (không thông báo). `false` = tắt |
| `MUSIC_STREAM_MAX_MINUTES` | `300` | Bài **ngắn hơn** mức này thì **phát trực tiếp** (không tải file, có tiếng sau ~2–3 giây). Mặc định `300` = phát trực tiếp tới **5 giờ**; dài hơn thì tải file (link CDN của YouTube chỉ sống ~6 giờ nên stream quá lâu dễ đứt); `0` = luôn tải file |
| `MUSIC_DIR` | `data/music` | Nơi lưu file tạm khi tải nhạc (tự xoá sau khi phát) |
| `MUSIC_LIBRARY_DIR` | `data/music-library` | Kho nhạc đã lưu (file `.ogg` + danh mục) |
| `MUSIC_LIBRARY_MAX` | `200` | Số bài tối đa trong kho; vượt thì tự xoá bài cũ nhất |
| `MUSIC_NOWPLAYING_REFRESH` | `3` | Bao nhiêu giây cập nhật thanh tiến trình một lần — **3 giây** (nhanh nhất Discord còn cho phép) nên thanh bám sát thời gian thật; `0` = tắt |
| `MUSIC_CARD_AUTO_DELETE` | `true` | Tự **xoá thẻ nhạc** khi bài hát kết thúc hoặc bị Dừng (Tạm dừng thì KHÔNG xoá) |
| `MUSIC_CARD_DELETE_DELAY` | `10` | Hết hàng đợi thì chờ bao nhiêu giây rồi xoá thẻ (`0` = xoá ngay) |
| `YTDLP_PATH` | *(trống)* | Đường dẫn `yt-dlp` nếu máy đã có sẵn; trống = bot tự tải lần đầu |
| `FFMPEG_PATH` | *(trống)* | Đường dẫn `ffmpeg` nếu máy đã có sẵn; trống = dùng binary của npm `ffmpeg-static` |
| `BOT_FORCE_START` | `false` | Bỏ qua khoá tiến trình (chỉ dùng khi panel để lại bot cũ treo mà Kill không được) |
| `GITHUB_TOKEN` | *(trống)* | Token GitHub của bạn để tăng hạn mức API (60 → 5.000 req/giờ). Không bắt buộc |

---

## 8. Riêng tư & an toàn

- **`visibility: public`** — ai xem hồ sơ cũng thấy.
- **`visibility: restricted`** — chỉ hiện với admin/Manage Server/role trong `PRIVACY_ROLE_ID`, **và**
  chỉ trong phản hồi riêng tư (`/whois ... rieng_tu:true` hoặc `EPHEMERAL=true`). Khi staff xem ở kênh
  công khai, mục đó bị ẩn kèm ghi chú "_N tài khoản nội bộ bị ẩn_".
- **Ghi chú nội bộ** theo cùng quy tắc.
- Mọi văn bản người dùng nhập (tên, biệt danh, handle, ghi chú) được **escape markdown** và **bỏ ký tự
  vô hình** trước khi vào embed — chặn `@everyone`, link giả, chữ giả mạo bằng ký tự zero-width.
  Bot luôn gửi với `allowedMentions: { parse: [] }` nên không ping ai.
- `type`, `url`, `visibility` được validate: URL chỉ nhận `http/https` (chặn `javascript:`).
- File dữ liệu ghi **atomic** (tmp + fsync + rename). File hỏng → bot **báo lỗi và dừng**, không tự ghi đè.
- Token chỉ đọc từ biến môi trường; log đã che token (`***abcd`). `.gitignore` chặn `.env`,
  `data/accounts.json`, `node_modules`, `uploads/`.
- Nhật ký thao tác quản trị (ai thêm/xoá tài khoản nào) ghi ra log mức `INFO`.

---

## 8b. Phát nhạc trong kênh thoại (`/nhac`)

```
/nhac link:https://www.tiktok.com/@user/video/7234567890123456789
/nhac link:https://soundcloud.com/artist/track
/nhac link:https://www.youtube.com/watch?v=dQw4w9WgXcQ
P! https://youtu.be/dQw4w9WgXcQ         (gõ chữ, không cần dấu /)
P! Chờ Đợi Có Đáng Sợ                   (tên bài)
P!  +  gửi kèm file nhạc                (đính kèm tin nhắn)
/nhac link:Chờ Đợi Có Đáng Sợ        (gõ tên bài, không cần link)
/nhac link:https://open.spotify.com/track/xxxx
/nhac file:<tải file mp3 từ máy lên>
```

**Nguồn nhạc bot nhận:**

| Nguồn | Cách hoạt động |
|---|---|
| **YouTube** (`youtube.com`, `youtu.be`, `music.youtube.com`, playlist) | phát **trực tiếp** từ CDN như TikTok, có tiếng sau ~2–3 giây; playlist thì xếp từng bài (tối đa 25) |
| TikTok | phát trực tiếp, có tiếng sau ~2–3 giây |
| SoundCloud (bài lẻ, set/playlist) | tải rồi phát; link `sets/` được xếp **tối đa 25 bài** một lần |
| Spotify (bài, album, playlist) | Spotify dùng **DRM** nên không lấy được file — bot đọc **tên bài** rồi tìm bản tương ứng trên **SoundCloud**. Bản tìm được mà là **DRM protected**/preview thì bot **tự thử bản kế tiếp** |
| Bandcamp · Mixcloud · Audiomack | tải rồi phát |
| Deezer (bài, album) | cũng là **DRM** như Spotify — bot đọc tên bài + ca sĩ qua API công khai của Deezer rồi tìm bản trên **SoundCloud** |
| File nhạc | đính kèm vào lệnh (`file:`) hoặc dán link `.mp3/.m4a/.aac/.ogg/.opus/.wav/.flac` — tối đa **25 MB** |
| Trang khác (Facebook, Vimeo, SoundCloud khác…) | đưa thẳng cho **yt-dlp** thử — hỗ trợ hơn 1.800 trang |
| **Gõ tên bài** (không cần link) | bot tìm **SoundCloud** trước, không có thì tìm **YouTube**, rồi phát bản khớp nhất |

**Lệnh gõ chữ `P!`** (nhanh hơn `/nhac` trên điện thoại — dùng chung đúng một bộ logic):

| Gõ | Việc |
|---|---|
| `P! <link>` | phát link (YouTube, TikTok, SoundCloud, Spotify, Deezer…) |
| `P! <tên bài>` | tự tìm SoundCloud → YouTube rồi phát |
| `P!` + gửi kèm **file nhạc** | phát file đính kèm (mp3, m4a, wav, ogg, flac ≤ 25 MB) |
| `P! bo` · `P! dung` · `P! roi` | bỏ bài · dừng · dừng và rời kênh |
| `P!` · `P! hangdoi` | xem đang phát + hàng đợi |
| `P! kho` · `P! luu <mã>` | xem kho nhạc · phát lại bài đã lưu |

Tiền tố mặc định là **`P!`** (không phân biệt hoa thường: `P!`, `p!` đều được, gõ dính liền `P!chờ đợi` cũng được).
Chọn `P!` vì server còn **bot nhạc khác cũng dùng `!p`** — trước đây hai bot tranh nhau trả lời. Đổi tiền tố bằng
`MUSIC_PREFIXES="P!,!nhac"`; đặt chuỗi rỗng để tắt. Lệnh chữ **không đụng** lệnh `/`, không tranh lệnh `!p` của bot khác.

- Link dán từ điện thoại (`vm.tiktok.com/...`, `vt.tiktok.com/...`, `on.soundcloud.com/...`) cũng được — bot tự theo dõi chuyển hướng.
- Bot phát **trong kênh thoại đang treo 24/7**; nếu chưa bật treo thì phát trong kênh thoại của người gõ lệnh
  và tự rời đi khi hết nhạc.
- Có hàng đợi: gõ `/nhac link:...` nhiều lần để xếp bài; `/nhac` để xem danh sách; `/nhac bo:true` bỏ bài.
- **Thanh tiến trình chạy theo đúng bài hát**: bot vẽ thanh thành **ảnh PNG** rộng 900 điểm ảnh rồi
  cập nhật mỗi **3 giây** (`MUSIC_NOWPLAYING_REFRESH`) — thanh nhích rất mịn như thanh phát của trình
  video thật, kèm mốc `0:42 ⎯ 2:39:42`. Vị trí lấy từ `playbackDuration` (số giây **âm thanh đã phát
  thật** do thư viện voice đếm), không phải đồng hồ treo tường, nên không bị chạy nhanh hơn bài.
  Cần quyền **Attach Files**; thiếu quyền đó bot tự quay về thanh ký tự `▰▰🔘▱▱` (vẫn chạy).
  Bài dài (quá 15 phút) thanh vẫn chạy tiếp, không bị đứng.
- **Thẻ điều khiển** (nút Tạm dừng / Tua / Bỏ bài + thanh tiến trình) nằm ngay trên **tin nhắn bot trả lời
  lệnh `/nhac`**: khi có tiếng, bot sửa chính tin "Đã nhận link" đó thành thẻ — nên thẻ **luôn hiện**, không
  phụ thuộc việc gửi tin mới. Nếu không sửa được tin cũ, bot gửi tin mới; nếu kênh chặn nút thì gửi bản
  không nút; nếu thiếu quyền gửi khung (`Embed Links`) thì gửi **chữ trơn** — kiểu gì cũng thấy bài đang phát.
- Thẻ "đang phát" **tự xoá** khi bài kết thúc / bị Dừng; phát bài mới thì thẻ cũ cũng bị xoá (tắt bằng `MUSIC_CARD_AUTO_DELETE=false`).
- Tin tạm **"⏳ Vẫn đang tải nhạc"** (chỉ hiện khi bài tải lâu) **tự xoá ngay khi thẻ nhạc hiện** — không còn cảnh hai tin chồng nhau;
  nếu bài đã phát được thì bot còn **không gửi** tin tạm đó nữa.
- **Thanh tiến trình bám đúng thời lượng bài**: vị trí lấy từ **số giây âm thanh đã thật sự phát** (không phải
  đồng hồ treo tường), kẹp ở 100% đúng lúc hết bài; nếu audio thật dài hơn metadata vài giây thì bot tự nới
  thời lượng cho khớp; mốc thời gian hiện `3:04:25` với bài dài hàng tiếng và có thêm **phần trăm**.
- **Tự tạm dừng khi phòng vắng**: chỉ còn **mình bot** trong kênh thoại thì nhạc tự tạm dừng, có người
  vào thì **tự chạy tiếp đúng chỗ cũ** — hoàn toàn im lặng, **không gửi tin thông báo** nào. Chỉ tự chạy
  lại bài do bot tự dừng; ai bấm "Tạm dừng" bằng tay thì vẫn dừng. Tắt bằng `MUSIC_AUTO_PAUSE_ALONE=false`.
  Bot đếm người bằng **dữ liệu gốc của Discord** (không tin bộ nhớ đệm), **ân hạn 10 giây** đầu mỗi bài và
  **kiểm lại sau 1,5 giây** trước khi dừng — nên không còn cảnh "dừng oan" làm im tiếng cả hàng đợi.
- **Tự sang bài kế tiếp trong hàng chờ**: bot không dựa mỗi vào sự kiện "hết bài" của Discord nữa.
  Mỗi giây bot tự kiểm tra: trình phát báo rảnh, hoặc đã phát đủ số giây của bài ⇒ **phát bài tiếp**.
  Bài treo (không nhích giây nào) thì sau 25 giây bot đẩy lại, quá 60 giây thì bỏ bài đó để hàng đợi
  chạy — **không còn cảnh phải bấm Tạm dừng → Chạy tiếp mới chịu sang bài**. Bài thêm đúng lúc hàng
  đợi vừa hết cũng không bị mất.
- **Luồng nguồn đứt giữa bài thì tự NỐI LẠI**: TikTok/YouTube đôi khi cắt luồng sau ~1 phút (bài còn
  hàng chục phút). Bot nhận ra "bài chưa hết mà luồng đã tắt" ⇒ mở lại luồng **đúng chỗ đang phát**
  (tối đa 3 lần); nếu nguồn vẫn chập chờn thì **tải hẳn file** rồi phát tiếp từ chỗ đó — không còn cảnh
  "phát 1 phút rồi im".
- **Không bao giờ "im tiếng dây chuyền"**: sang bài mới bot luôn **xoá cờ tạm dừng của bài trước**
  (lỗi cũ: gõ `P!` bài 1 rồi bài 2, cả hai bài cùng im). Thêm lưới an toàn: có bài, không ai bấm tạm dừng
  mà vị trí **không nhích quá 8 giây** thì bot tự chạy tiếp; kẹt quá **45 giây** thì bỏ bài đó để hàng đợi
  chạy tiếp — mọi việc diễn ra im lặng, chỉ ghi vào nhật ký.
- **Không giới hạn độ dài bài**: mặc định phát được cả video **5 tiếng** trở lên (`MUSIC_MAX_MINUTES=0`),
  hàng đợi tối đa **20 bài** (`MUSIC_MAX_QUEUE`). Muốn chặn lại thì đặt `MUSIC_MAX_MINUTES=120`.
- **Phát trực tiếp, không tải file**: bot lấy link nhạc rồi phát thẳng từ CDN của nguồn (YouTube, TikTok) — bấm lệnh là
  **có tiếng sau ~2–3 giây**, không chờ tải về đĩa, không chờ chuyển mã cả bài. Đo thật: bài 24 giây
  trước đây **4,5 giây** mới có tiếng, nay **2,7 giây**; bài dài (58 phút) trước phải tải cả file, nay
  vẫn ~2,7 giây. Mặc định áp dụng cho **mọi bài** (`MUSIC_STREAM_MAX_MINUTES=120`).
- **Tua khi đang phát trực tiếp**: bot mở lại luồng từ mốc mới. Bài dài mà kéo nhiều lần sẽ chờ lâu hơn
  cách tải file, nên nếu sếp ưu tiên tua mượt thì đặt `MUSIC_STREAM_MAX_MINUTES=15` — bài dài tự quay
  về tải file.
- Nếu CDN chặn, log ghi `phát trực tiếp không được (...) — chuyển sang tải file` và bot tự phát bằng file
  như cũ — sếp không phải làm gì.
- Video dài tải lâu: quá 20 giây bot nhắn thêm *"Vẫn đang tải nhạc"* để sếp biết nó không treo.
- Chống "rời/vào liên tục": tối đa **3 lần vào kênh trong 1 phút**, vượt thì bot tự nghỉ **5 phút**
  và ghi cảnh báo vào log (thường do hosting chặn UDP của thoại).
- Bot **không bị tắt tiếng** khi treo 24/7 (mặc định `VOICE_STAY_SELF_MUTE=false`) nên phát nhạc được ngay.
- Bot **không rời/vào kênh liên tục**: nếu đang bật tự-tắt-tiếng, lần đầu phát nhạc bot mở tiếng đúng **một lần**,
  các bài sau dùng lại kết nối đó. Hết nhạc bot vẫn ở trong kênh (nếu đang treo 24/7) và **giữ mic mở
  nhưng im lặng** cho tới khi khởi động lại hoặc dùng lại `/treothoat`.

**Lệnh slash chỉ đăng ký theo từng server** (hiện ngay, không phải chờ Discord) và **không** đăng ký
bản toàn cục nữa — nếu đăng ký cả hai, Discord sẽ hiện mỗi lệnh **2 lần** trong menu `/`. Server mới
được mời vào thì bot tự đăng ký lệnh ngay khi vào.

**Cách hoạt động:** `yt-dlp` tải phần audio → `ffmpeg` chuyển sang Ogg/Opus → `@discordjs/voice` (kèm
`@snazzah/davey` cho giao thức DAVE mà Discord bắt buộc từ 2025) phát vào kênh.

**Tốc độ:** bot phát **ngay khi có dữ liệu** — `ffmpeg` ghi Opus ra pipe và `@discordjs/voice` phát luôn,
không chờ chuyển mã hết bài (bài 5 phút: trước ~10 giây, nay ~0,1 giây). Bot cũng vào kênh thoại **song song**
với lúc tải nhạc và tự tải sẵn `yt-dlp` lúc khởi động, nên lần `/nhac` đầu tiên không phải chờ 40 MB.
Lần đầu dùng bot **tự tải `yt-dlp` (~40 MB)** về `data/bin/` — không cần cài gì trên panel.
`ffmpeg` là binary đi kèm npm `ffmpeg-static` (có sẵn sau `npm install`).

### Kho nhạc đã lưu (`/luunhac`)

| Lệnh | Việc |
|---|---|
| `/luunhac link:<link TikTok>` | Tải bài và **lưu vào kho** (file Opus nằm trên đĩa) |
| `/luunhac` | Xem kho (mã bài + tên + thời lượng) |
| `/luunhac xoa:<mã>` | Xoá bài khỏi kho (xoá cả file) |
| `/nhac luu:<mã>` | Phát lại bài đã lưu |

Lưu vào kho có lợi: **không phải tải lại** mỗi lần phát (phát gần như tức thì), **không phụ thuộc TikTok**
(kể cả khi TikTok chặn IP máy chủ), và giữ được bài gốc bị xoá sau này. Mặc định giữ tối đa
**200 bài** (`MUSIC_LIBRARY_MAX`), vượt thì tự xoá bài cũ nhất.

**Quyền bot cần:** **Connect** + **Speak** ở kênh thoại đó. Không cần quyền Nói nếu chỉ treo 24/7.

**Lưu ý:** file nhạc tải về được xoá ngay sau khi phát để không đầy ổ. TikTok có thể chặn IP của
máy chủ nước ngoài (`IP address is blocked`) — khi đó link đó tạm không phát được, thử video khác.
Sếp tự chịu trách nhiệm về bản quyền/nội dung mình phát, và nên xem lại điều khoản của TikTok.

---

## 9. Dữ liệu

File `data/accounts.json` (tự tạo khi chạy lần đầu). Mẫu: [`data/accounts.example.json`](data/accounts.example.json)

Lịch sử kênh thoại nằm ở `data/voice-log.json` (cũng ghi atomic, tự dọn phiên cũ hơn `VOICE_LOG_MAX_DAYS`):

```json
{
  "version": 1,
  "sessions": [
    {
      "userId": "123456789012345678",
      "channelId": "987654321098765432",
      "channelName": "Phòng chung",
      "joinedAt": "2026-11-17T14:35:00.000Z",
      "leftAt": "2026-11-17T15:10:00.000Z",
      "durationSeconds": 2100,
      "leftReason": "left"
    }
  ]
}
```

`joinedAt`/`leftAt` lưu **UTC** trong file; bot luôn hiển thị theo giờ Việt Nam (UTC+7).
Phiên bị bỏ dở vì bot restart được đánh dấu `leftReason: "restart"` (không rõ giờ ra nên không cộng vào tổng).

```json
{
  "version": 1,
  "users": {
    "123456789012345678": {
      "display_name": "Tên nội bộ",
      "notes": "Ghi chú chỉ staff thấy",
      "accounts": [
        {
          "type": "github",
          "handle": "csnhng-lang",
          "label": "GitHub chính",
          "url": "https://github.com/csnhng-lang",
          "visibility": "public",
          "verified": true,
          "added_at": "2026-01-01T00:00:00+00:00"
        }
      ]
    }
  }
}
```

Quản lý bằng CLI — **hai bản CLI tương đương, chọn cái nào cũng được**:

```bash
# Node.js
node scripts/manage.mjs list
node scripts/manage.mjs add --user 123456789012345678 --type steam --handle gaben --visibility restricted
node scripts/manage.mjs remove --user 123456789012345678 --type steam --handle gaben
node scripts/manage.mjs note --user 123456789012345678 --text "Đã xác minh"
node scripts/manage.mjs validate

# Python
python scripts/manage.py list
python scripts/manage.py add --user 123456789012345678 --type steam --handle gaben --visibility restricted
```

> Trên hosting, `data/accounts.json` **không** nằm trong git. Mỗi lần redeploy có thể bị dựng lại →
> trỏ `DATA_PATH` vào vùng lưu trữ bền và sao lưu định kỳ.

---

## 10. Kiến trúc

```
# Bản Node.js (chính)
src/index.js         Vòng đời bot: intents, đăng ký lệnh, mention, cooldown, mã thoát
src/voice.js         Ghi nhận ra/vào kênh thoại + định dạng giờ Việt Nam (sáng/trưa/chiều/tối/đêm)
src/settings.js      Cấu hình runtime trong data/settings.json (kênh log do /kenhlog đặt)
src/commands.js      Định nghĩa lệnh slash + xử lý interaction (whois/help/taikhoan/thoigian/menu)
src/render.js        Ghép Discord + store + GitHub thành embed; kiểm tra quyền staff
src/snapshot.js      Trích dữ liệu từ discord.js thành object thuần
src/embeds.js        Dựng embed + cắt theo giới hạn Discord (6000/1024/256)
src/store.js         Kho JSON: ghi atomic, validate schema, tuần tự hoá ghi
src/accounts.js      Kiểu dữ liệu + validate tài khoản/hồ sơ
src/text.js          Làm sạch văn bản, escape markdown, humanDelta, timestamp
src/github.js        GitHub API công khai: cache TTL, 404, rate limit
scripts/manage.mjs   CLI quản lý dữ liệu
scripts/preview.mjs  Xem trước embed trong terminal
test/                113 test (node:test)

# Bản Python (thay thế)
main.py              Entry point cho panel Python
bot.py, config.py, models.py, store.py, embeds.py, github_api.py
scripts/manage.py, scripts/preview_embed.py
tests/               137 test (pytest)
```

Kiểm tra chất lượng:

```bash
npm ci && npm test                       # Node
pip install -r requirements-dev.txt
ruff check . && pytest                   # Python
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) chạy cả hai bộ test mỗi lần push.

---

## 11. Sự cố thường gặp

| Hiện tượng | Nguyên nhân & cách xử lý |
|---|---|
| **Bật lên rồi tắt ngay** | Chạy `npm run doctor -- --login` trong Console của panel — nó chỉ đúng lỗi. 3 nguyên nhân hay gặp: (1) thiếu `DISCORD_TOKEN` ở Environment, (2) chưa cài dependency → startup `bash start.sh` hoặc `npm ci && npm start`, (3) Node < 18 |
| Log `Exit code: 2` + *Thiếu DISCORD_TOKEN* | Code chạy tốt, chỉ thiếu biến: tab Startup → Variables, hoặc tạo file `.env` ở thư mục gốc qua tab Files |
| `/ngatketnoi` báo *Bot thiếu quyền Di chuyển thành viên…* | Bật `Move Members` cho bot và kéo vai trò bot **lên trên** vai trò của người bị ngắt (Discord chặn mọi bot ngắt người có vai trò cao hơn) |
| Mỗi lần vào kênh thoại nhận **2 thông báo trùng** | Có 2 tiến trình bot cùng chạy: bot mới chặn bằng `data/bot.lock`, khởi động sẽ báo `mã thoát 6` kèm PID. Kill rồi Start lại |
| Thông báo "Rời kênh thoại" ghi **không rõ** | Phiên do tiến trình khác mở (xem dòng trên); hoặc bot vừa restart nên không thấy lúc vào |
| Panel báo Offline dù đã bấm Start | Xem tab Console: nếu là `[cấu hình] Thiếu DISCORD_TOKEN` → thêm secret; nếu không có dòng nào → startup command/project root sai |
| Log chỉ có `[1/5]…` rồi dừng | Thiếu cấu hình (thường là `DISCORD_TOKEN`) — xem dòng `[cấu hình]` ngay dưới |
| Panel báo `startup command expects /package.json` | Server đang ở runtime Node nhưng thiếu `package.json` ở **project root** → chọn đúng root là thư mục có `package.json`, hoặc dùng bản Python với runtime Python |
| `python: command not found` | Đang ở runtime Node.js → đổi runtime Python, hoặc dùng `npm start` |
| Bot online nhưng mention không phản hồi | Chưa bật **MESSAGE CONTENT INTENT**, hoặc `MENTION_TRIGGER=bot` mà bạn chỉ mention người |
| Lệnh slash không hiện | Chưa điền `GUILD_ID`, hoặc mời bot thiếu scope `applications.commands` |
| `DISCORD_TOKEN không hợp lệ hoặc đã bị thu hồi` | Token sai/đã reset → copy lại; kiểm tra *Requires OAuth2 Code Grant* đã tắt |
| `Used disallowed intents` | Portal chưa bật intent tương ứng với cấu hình (ví dụ `PRESENCE_INTENT=true`) |
| Bot không gửi được embed | Thiếu quyền `Embed Links`/`Send Messages` ở kênh đó (log có WARNING) |
| `Không nạp được dữ liệu: ... không phải JSON hợp lệ` | File dữ liệu bị sửa sai — bot dừng để bảo vệ dữ liệu. Chạy `manage.mjs validate` |
| `⚠️ Hết quota GitHub API` | Bật `GITHUB_ENRICH` mà chưa có `GITHUB_TOKEN` |

---

## 12. Push code lên GitHub

```bash
git add -A
git status                 # xác nhận KHÔNG có .env, data/accounts.json, node_modules
git commit -m "mô tả thay đổi"
git push
```

> Nếu bạn từng dán token GitHub ra chat/công cụ khác: vào GitHub → Settings → Developer settings →
> Fine-grained tokens → **Revoke** rồi tạo token mới. Token chỉ nên nằm trong `.env`, không nằm trong code.

---

## 13. Giới hạn đã biết

- Người **không ở trong server** chỉ hiện dữ liệu công khai của tài khoản Discord, không có vai trò/ngày vào server.
- Bot bỏ qua DM để tránh bị dùng làm công cụ tra cứu.
- `MENTION_TRIGGER=any` có thể gây spam ở kênh đông người — nên dùng `bot` (mặc định).
- Dữ liệu tài khoản liên kết do **admin nhập**, bot không tự xác minh quyền sở hữu; `verified` chỉ là nhãn.
- Chưa có web dashboard; mọi thao tác qua Discord hoặc CLI.

---

## 14. Giấy phép

MIT — xem [LICENSE](LICENSE).
