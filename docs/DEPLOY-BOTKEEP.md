# Triển khai trên Botkeep (hoặc panel tương tự)

## 0. Lỗi "expects /package.json" và cách xử lý

Panel báo:

```
Server ready — add your code
Your server is available. The startup command expects /package.json,
which is not present yet.
```

**Nguyên nhân:** server đang chạy runtime **Node.js** (`npm start`), mà lúc đó project root **chưa có**
`package.json` (bản Python trước đây không có file này).

**Trạng thái hiện tại:** repo **đã có** `package.json` ở root → chỉ cần chọn đúng nguồn code và startup
command, không phải đổi runtime nữa.

| Nếu panel của bạn | Runtime | Startup command |
|---|---|---|
| Node.js (mặc định, khuyến nghị) | Node 18+ (tốt nhất Node 22) | `npm start` |
| Python | Python 3.11+ | `python main.py` |

## 1. Deploy bản Node.js

1. **Tạo/giữ server kiểu Node.js.** Chọn phiên bản **Node 22** nếu có (tối thiểu 18).
2. **Nguồn code:** *GitHub* → repo `csnhng-lang/-m` → nhánh `main`.
   Hoặc tải ZIP → *Upload files* → giải nén sao cho **`package.json` nằm ngay ở project root**.
3. **Startup command** — chọn một trong ba, theo thứ tự an toàn giảm dần:

   | Lệnh | Khi nào dùng |
   |---|---|
   | `bash start.sh` | **Khuyến nghị.** Tự cài dependency nếu thiếu, in môi trường, rồi chạy bot — sai ở đâu thấy ngay ở đó |
   | `npm ci && npm start` | Panel chưa cài dependency (`Cannot find package 'discord.js'`) |
   | `npm start` | Chắc chắn `node_modules` đã có |

4. **Environment / Secrets** (mục này thay cho `.env` — **không upload `.env`**):

   | Biến | Giá trị |
   |---|---|
   | `DISCORD_TOKEN` | token bot (bắt buộc) |
   | `GUILD_ID` | ID server Discord (để lệnh slash hiện ngay) |
   | `MENTION_TRIGGER` | `bot` (mặc định) hoặc `any` |
   | `PRIVACY_ROLE_ID` | ID role được xem dữ liệu nội bộ (tuỳ chọn) |
   | `DATA_PATH` | đường dẫn file dữ liệu trên vùng lưu trữ bền (xem mục 3) |
   | `LOG_LEVEL` | `INFO` |
   | `PRESENCE_INTENT` | `false` (bật `true` nếu đã bật Presence Intent ở Portal) |
   | `GITHUB_ENRICH` / `GITHUB_TOKEN` | tuỳ chọn |

5. Bấm **Start**, mở **Console**. Log đúng sẽ như sau:

   ```
   07:14:27 | INFO    | accountbot | Đã nạp 0 hồ sơ từ data/accounts.json
   07:14:28 | INFO    | accountbot | Đã đăng nhập: TenBot#1234
   07:14:28 | INFO    | accountbot | Đã đồng bộ 4 lệnh vào guild 123456789012345678
   ```

## 2. Deploy bản Python (nếu muốn dùng runtime Python)

1. Server kiểu **Python**, chọn **Python 3.11+**.
2. Nguồn code như trên; project root là thư mục có `main.py`.
3. Startup command: `python main.py`, hoặc `pip install -r requirements.txt && python main.py`.
4. Environment: cùng bảng biến như trên.
5. Bản Python và bản Node dùng **chung** `data/accounts.json` — đổi runtime không mất dữ liệu.

## 3. Dữ liệu sống sót qua lần deploy lại

`data/accounts.json` **không** nằm trong git (đã `.gitignore`). Mỗi lần *Redeploy* từ GitHub, thư mục dự
án có thể bị dựng lại → mất dữ liệu tài khoản đã nhập.

- Nếu panel có **vùng lưu trữ bền**, trỏ `DATA_PATH` vào đó, ví dụ `/home/container/data/accounts.json`.
- Sao lưu định kỳ: tải file JSON về, hoặc `node scripts/manage.mjs list` / `python scripts/manage.py list`.
- Sau mỗi lần deploy, kiểm tra: `node scripts/manage.mjs validate` (hoặc bản Python).

## 3b. Cập nhật code bằng "Check repository" → "Sync repository"

Quy trình chuẩn trên panel (Botkeep/Pterodactyl), làm đúng thứ tự:

| Bước | Bấm gì | Phải thấy gì |
|---|---|---|
| 1 | **Check repository** | Danh sách commit mới, commit đầu phải trùng `git log -1` ở máy bạn (VD `f9ea674 …`). Nếu không thấy commit mới: kiểm tra lại nhánh `main` và token/quyền đọc repo |
| 2 | **Sync repository** | Panel kéo code mới về (thêm file mới như `src/musicCard.js`). Bước này **chỉ đổi file trên đĩa** |
| 3 | **Restart / Redeploy** | Bắt buộc — Syncing **không** tắt tiến trình đang chạy, nên bot vẫn chạy code cũ nếu bỏ bước này |
| 4 | Xem log | `Đã đồng bộ 11 lệnh vào <server>…` + các dòng `Nhạc: …` của bản mới |

Lưu ý quan trọng khi Sync:

- Tiến trình cũ (VD PID 28) vẫn giữ `data/bot.lock`. Nếu sau bước 3 log báo
  `Đã có tiến trình bot khác đang chạy (PID …)` và bot thoát với **mã 6**, thì phải **Kill** hẳn rồi
  **Start** lại (hoặc xoá `data/bot.lock`) — Sync không dọn được khoá này.
- Sync **không** xoá dữ liệu: `data/accounts.json`, `data/settings.json`, `data/voice-log.json`,
  `data/music-library/` đều nằm ngoài git nên vẫn còn nguyên. `.env` (token) cũng không bị đụng.
- Nếu Sync kiểu "chỉ ghi đè file cũ, không thêm file mới" thì bot sẽ chết với
  `Cannot find module './musicCard.js'` (hoặc `./musicNotify.js`). Cách sửa: bấm Redeploy để panel
  clone lại từ đầu, hoặc tạo file trống đó rồi Sync lại.
- Muốn kiểm tra nhanh panel đã chạy bản mới: gõ `/nhac <link>`; tin nhắn trả lời phải là
  **"Đang lấy nhạc — … kèm thẻ có nút Tạm dừng / Tua / Bỏ bài"**.
- Thanh tiến trình được vẽ thành **ảnh** (nhích mịn như thanh phát thật) nên bot cần quyền
  **Attach Files** ở kênh chat; thiếu thì tự chuyển sang thanh ký tự `▰▰🔘▱▱` (log ghi rõ).

## 4. Đừng quên phía Discord

- Bot đã mời vào server bằng link có scope `bot` + `applications.commands` (xem `docs/INVITE.md`).
- **Developer Portal → Bot:** bật **MESSAGE CONTENT INTENT** và **SERVER MEMBERS INTENT**.
  Thiếu MESSAGE CONTENT là bot chạy mà **không trả lời** khi bị mention.

## 4b. Bot "bật lên rồi tắt ngay" — chẩn đoán 60 giây

Panel chỉ hiện vài dòng log cuối nên rất dễ mất nguyên nhân. Chạy trong Console của panel:

```
npm run doctor -- --login
```

Nó tự kiểm tra và in kết quả từng mục:

```
✅ Phiên bản Node: v22.x
✅ Thư mục làm việc: /home/container
❌ dependency discord.js: CHƯA cài (node_modules không có discord.js)
     → Đặt startup command thành `npm ci && npm start`
❌ DISCORD_TOKEN: CHƯA ĐẶT
     → Panel → Environment/Secrets → thêm DISCORD_TOKEN
✅ Đăng nhập thử: thành công: TenBot#1234 · 1 server
KẾT LUẬN: 2 lỗi chặn khởi động — sửa theo mũi tên ở trên.
```

Ba nguyên nhân theo thứ tự hay gặp:

| # | Nguyên nhân | Dấu hiệu | Cách sửa |
|---|---|---|---|
| 1 | Chưa cài dependency | log `Cannot find package 'discord.js'` | startup command: `npm ci && npm start` |
| 2 | Thiếu `DISCORD_TOKEN` | log `[cấu hình] Thiếu DISCORD_TOKEN…` (mã thoát 2) | thêm secret ở Environment |
| 3 | Token sai / đã Reset | `DISCORD_TOKEN không hợp lệ hoặc đã bị thu hồi` (mã thoát 4) | Reset Token → dán lại |

Ngoài ra bot giờ log **từng bước khởi động** `[1/5] … [5/5]`, nên nhìn dòng cuối là biết nó chết ở đâu.
Nếu panel yêu cầu process phải mở cổng, bot tự mở endpoint `/` trên `HEALTH_PORT`, `SERVER_PORT` hoặc `PORT`
(panel tự đặt biến nào thì bot dùng biến đó) — trả `{"ok":true}` để panel thấy tiến trình còn sống.

### Đọc log trên panel

| Tab | Việc cần làm |
|---|---|
| **Console** | Sau khi bấm Start, xem 10 dòng cuối. Có thể gõ lệnh trực tiếp: `node scripts/doctor.mjs --login` |
| **Startup** | Kiểm tra đúng startup command (`bash start.sh`) và project root |
| **Files** | Xác nhận `package.json` nằm ngay thư mục gốc, không nằm trong thư mục con |
| **Environment** | Xác nhận có `DISCORD_TOKEN` (và `GUILD_ID`) |


## 4c. Panel Pterodactyl: đặt DISCORD_TOKEN ở đâu?

Botkeep chạy trên nền Pterodactyl. Log `Exit code: 2` + thông báo *Thiếu DISCORD_TOKEN* nghĩa là
**code đã chạy tốt**, chỉ thiếu biến môi trường. Hai cách đặt, chọn cách nào panel cho phép:

**Cách 1 — biến môi trường của panel (ưu tiên)**

Tab **Startup** → mục *Variables* / *Environment Variables* → điền `DISCORD_TOKEN`, `GUILD_ID` → Save → Start.
Nếu egg của server không cho thêm biến tuỳ ý thì dùng cách 2.

**Cách 2 — file `.env` trên server**

Tab **Files** → vào thư mục gốc (nơi có `package.json`) → *New File* → tên `.env` → nội dung:

```
DISCORD_TOKEN=token_cua_bot
GUILD_ID=123456789012345678
```

File này **không** đẩy lên GitHub (đã có trong `.gitignore`), nên an toàn.
Bot đọc `.env` ở thư mục đang chạy **và** ở thư mục gốc project, nên chạy từ đâu cũng được.

Sau khi lưu: bấm **Restart**. Nếu panel báo *Aborting automatic restart, last crash occurred less than 60 seconds ago* —
đó chỉ là chống crash-loop, đợi ~60 giây rồi bấm Start lại.

**Cách 3 — file `token.txt` (khi panel "ẩn" hoặc không cho tạo file `.env`)**

Tab **Files** → thư mục gốc → **New File** → tên `token.txt` (không có dấu chấm) → dán token → Save.
Bot tự tìm `token.txt`, `token`, `DISCORD_TOKEN.txt`, `data/token.txt` ở thư mục chạy và thư mục gốc.
Console sẽ in: `[cấu hình] đã đọc DISCORD_TOKEN từ file …`.

**Nếu vẫn `Exit code: 2` sau khi tạo `.env`**, kiểm tra 4 điểm:

1. File phải tên đúng `.env` (không phải `.env.txt`, `env`, `dotenv`)
2. Nằm **cùng thư mục** với `package.json`
3. Dòng phải là `DISCORD_TOKEN=abc.def.ghi` — không dấu cách quanh `=`, không ngoặc kép
4. Tab Files có thể ẩn file bắt đầu bằng dấu chấm → bật "Show hidden files" để thấy nó

Bot chấp nhận cả ba tên biến: `DISCORD_TOKEN`, `BOT_TOKEN`, `TOKEN` (dùng tên nào cũng được).
Nếu đặt sai tên, log sẽ in *"Phát hiện biến gần giống: …"* để biết ngay.

**Kiểm tra nhanh trong Console:**

```
node scripts/doctor.mjs --login
```


## 4d. Bot chạy ~10 giây rồi tự tắt

Triệu chứng này khác lỗi token: bot **đã vào tới gateway** rồi mới chết. Ba nguyên nhân, theo thứ tự:

| # | Nguyên nhân | Dấu hiệu trong Console | Cách xử lý |
|---|---|---|---|
| 1 | **Panel kill vì không thấy cổng mở** (Pterodactyl/Botkeep có "Address") | log dừng đột ngột sau `[3/5]`, không có dòng lỗi nào | Bot tự mở health endpoint trên `SERVER_PORT`/`PORT`/`HEALTH_PORT` — cần bản ≥ `f88e489` và **Redeploy** |
| 2 | Promise bị từ chối (gateway chớp) làm process tự thoát | `unhandledRejection` | Bản mới chỉ ghi log, **không** thoát nữa |
| 3 | Thiếu privileged intent | `Used disallowed intents` ngay khi đăng nhập | bật Message Content + Server Members |

## 4e. Đọc log chẩn đoán mới

```
... | INFO | accountbot | [heartbeat] đang chạy · uptime 60s · 1 server · ping 42ms · ws READY
... | WARNING | accountbot | Shard 0 mất kết nối: code 1006
... | INFO | accountbot | Shard 0 đang kết nối lại...
... | INFO | accountbot | Shard 0 đã kết nối lại (replay 3 sự kiện)
```

- Có `[heartbeat]` = bot còn sống thật (mặc định 60s/lần, đổi bằng `HEARTBEAT_SECONDS`).
- `ws READY` là trạng thái websocket; nếu mãi không READY thì mạng của host bị chặn gateway Discord.


## 6. Thông báo ra/vào kênh thoại

Bot ghi nhận mỗi lần ai đó **vào / rời / chuyển** kênh thoại, gửi thông báo vào một kênh chữ
và lưu lịch sử để xem lại bằng `/thoigian`.

### Bật trong 2 bước

1. Tạo một kênh chữ (ví dụ `#log-thoại`), chuột phải → **Copy Channel ID**
   (bật Developer Mode trong Discord: Settings → Advanced → Developer Mode)
2. Thêm vào Environment (hoặc `.env`):

```
VOICE_LOG_CHANNEL_ID=123456789012345678
VOICE_LOG_PATH=data/voice-log.json
VOICE_LOG_MAX_DAYS=90
VOICE_NOTIFY_JOIN=true
VOICE_NOTIFY_LEAVE=true
# Treo 24/7 trong kênh thoại (không bắt buộc — đặt bằng /treothoat trong Discord cũng được)
VOICE_STAY_247=true
VOICE_STAY_CHANNEL_ID=
# false = bot không tự tắt tiếng khi treo (cần cho phát nhạc)
VOICE_STAY_SELF_MUTE=false
VOICE_STAY_SELF_DEAF=true
# Phát nhạc TikTok trong kênh thoại
MUSIC_ENABLED=true
MUSIC_MAX_MINUTES=0          # 0 = không giới hạn độ dài (phát được video 5 tiếng trở lên)
MUSIC_MAX_QUEUE=20
# Bài ngắn hơn mức này (phút) thì phát TRỰC TIẾP, không tải file.
# 120 = mọi bài đều phát trực tiếp; hạ 15 nếu muốn bài dài tải file cho tua mượt; 0 = luôn tải file
MUSIC_STREAM_MAX_MINUTES=300 # bài ≤ 5 giờ thì phát trực tiếp, dài hơn thì tải file
# Chỉ cần khi muốn đọc album/playlist Spotify (Spotify Developer Dashboard, miễn phí)
SPOTIFY_CLIENT_ID=
SPOTIFY_CLIENT_SECRET=
MUSIC_LIBRARY_DIR=data/music-library
MUSIC_LIBRARY_MAX=200
# Cập nhật thanh tiến trình mỗi 5 giây => thanh nhích đều như đang chạy (0 = tắt)
MUSIC_NOWPLAYING_REFRESH=3
# Tự xoá thẻ nhạc khi hết bài / bị Dừng (tạm dừng thì không xoá)
MUSIC_CARD_AUTO_DELETE=true
MUSIC_CARD_DELETE_DELAY=10
THOIGIAN_ALLOWED_IDS=1406151499066900652
```

**Ghi nhận luôn bật** — không có cấu hình nào tắt được việc lưu giờ vào/ra.
`VOICE_LOG=false` chỉ tắt phần gửi thông báo; dữ liệu vẫn được lưu.

**Không muốn sửa panel?** Vào Discord gõ:

```
/kenhlog kenh:#log-thoai
```

Bot lưu lựa chọn vào `data/settings.json` và dùng ngay, không cần restart. Lệnh này dành cho
ID trong `THOIGIAN_ALLOWED_IDS` hoặc người có quyền Quản lý server. `/kenhlog tat:true` để tắt
thông báo (dữ liệu vẫn được lưu).

**Ai được dùng `/thoigian`:** mặc định chỉ ID trong `THOIGIAN_ALLOWED_IDS`
(mặc định `1406151499066900652`). Người khác gõ lệnh sẽ nhận
*"Bạn không có quyền dùng lệnh này."* Đặt `THOIGIAN_ALLOWED_IDS=all` để mở cho mọi người,
hoặc nhiều ID cách nhau bằng dấu phẩy.

Bot cần quyền **View Channel** + **Send Messages** ở kênh đó (role của bot đã có `Send Messages`).

### Không cần bật intent gì thêm ở Portal

`GUILD_VOICE_STATES` là intent **thường**, không nằm trong nhóm privileged —
khác với MESSAGE CONTENT / SERVER MEMBERS. Bot tự khai báo khi `VOICE_LOG=true`.

### Bị ngắt kết nối / bị chuyển kênh

Discord không gửi kèm "ai đã làm" trong sự kiện thoại, nên bot đọc **Audit Log**:

| Việc xảy ra | Thông báo |
|---|---|
| Người tự rời kênh | 🔈 Rời kênh thoại — *Hình thức: Tự rời kênh* |
| Bị quản trị viên ngắt kết nối | 🔇 **Bị ngắt kết nối khỏi kênh thoại** — *Người thực hiện: … (ID)*, có lý do nếu có |
| Tự chuyển sang kênh khác | 🔀 Chuyển kênh thoại — ghi kênh cũ và kênh mới |
| Bị chuyển sang kênh khác | ➡️ **Bị chuyển sang kênh thoại khác** — *Người thực hiện: … (ID)* |

### Thông báo hiện đúng người dùng lệnh

Vì bot là bên thực hiện thao tác, Discord ghi **BOT** vào Audit Log. Muốn thông báo hiện đúng
quản trị viên đã gõ lệnh, bot ghi nhớ hành động (`src/voiceActions.js`, hạn 15 giây) rồi ghép với
sự kiện thoại tương ứng. Kết quả:

```
🔇 Bị ngắt kết nối khỏi kênh thoại
ngbt (1414221797955469422)
Người thực hiện: @Trung
Lý do: ồn quá
Kênh bị ngắt: #Box Sét ➤ ngủ
Vào lúc: 22:42 (10 giờ 42 tối)
Thứ Sáu, 18/12/2026
Ra lúc: 22:55 (10 giờ 55 tối)
Thời gian trong kênh: 13 phút
```

Nếu người bị ngắt bởi **thành viên khác không qua bot** (dùng menu Discord), bot quay sang đọc
Audit Log — vẫn hiện đúng người thực hiện, chỉ không có lý do (Discord không lưu lý do ở thao tác thủ công).

### Treo 24/7 trong kênh thoại (`/treothoat`)

Sếp **không cần sửa Environment trên panel** — đặt ngay trong Discord:

**Lệnh gõ chữ (nhanh trên điện thoại):** `P! <link>` · `P! <tên bài>` · **gửi kèm file nhạc sau `P!`** ·
`P! bo` (bỏ bài) · `P! dung` (dừng) · `P! roi` (rời kênh) · `P!` (hàng đợi) · `P! kho`, `P! luu <mã>`.
Tiền tố mặc định **`P!`** (không phân biệt hoa thường, gõ dính liền được) — chọn vậy vì server còn bot nhạc
khác dùng `!p`. Đổi bằng `MUSIC_PREFIXES` (rỗng = tắt), ví dụ `MUSIC_PREFIXES="P!,!nhac"`.
Lệnh chữ dùng chung logic với `/nhac` nên có đủ thẻ điều khiển + thanh tiến trình.

| Việc | Lệnh (gõ trong Discord) |
|---|---|
| Treo bot ở kênh thoại | `/treothoat kenh:#phong-choi` |
| Xem đang treo ở đâu | `/treothoat` |
| Tắt và cho bot rời kênh | `/treothoat tat:true` |

Bot vào kênh ở chế độ **điếc nhưng KHÔNG tắt tiếng** (mặc định) để phát nhạc được ngay mà không phải
rời/vào kênh lại. Muốn bot treo im lặng hoàn toàn thì đặt `VOICE_STAY_SELF_MUTE=true`
(khi đó lần đầu phát nhạc bot sẽ vào lại kênh một lần để mở tiếng); `VOICE_STAY_SELF_DEAF=false`
nếu muốn bot nghe được mọi người (không cần cho phát nhạc).

Tự vào lại khi:

- mất kết nối tới máy chủ thoại của Discord (`disconnected` / `destroyed`);
- bị người khác **kéo ra khỏi kênh**;
- bị **chuyển sang kênh khác**.

Thời gian chờ giữa các lần thử: **5s → 10s → 20s → 40s → 60s → 120s** (sau đó lặp lại 120s),
nối lại được thì lần sau tính lại từ 5s. Kênh đã chọn lưu vào `data/settings.json` nên
bot khởi động lại (redeploy) vẫn tự vào lại đúng kênh đó.

**Quyền bot cần ở kênh thoại đó:** ✅ **Xem kênh** (View Channel) + ✅ **Kết nối** (Connect).
Không cần quyền Nói. Nếu thiếu, bot ghi log `Treo 24/7: không vào được kênh…` hoặc
`không tìm thấy kênh … (hoặc bot không có quyền xem)`.

Lưu ý: bot phải **thấp hơn** không ai ở trên nó về vai trò để không bị người khác kéo ra liên tục —
nếu có người cố tình kéo ra, bot sẽ vào lại ngay, có thể lặp vài lần.

### Phát nhạc trong kênh thoại (`/nhac`)

Bot nhận link **YouTube** (`youtube.com`, `youtu.be`, `music.youtube.com`, playlist), **TikTok**,
**SoundCloud** (kể cả set/playlist), **Spotify**, **Deezer**, **Bandcamp**, **Mixcloud**, **Audiomack**,
**trang lạ** (yt-dlp thử) và **file nhạc** (đính kèm `file:` hoặc link `.mp3/.m4a/.wav/.ogg/.flac`, tối đa 25 MB).
Không cần link: **gõ thẳng tên bài** vào ô `link` — bot tìm SoundCloud trước, không có thì tìm YouTube.

YouTube và TikTok phát **trực tiếp** từ CDN (không tải cả file), có tiếng sau ~2–3 giây.

Spotify dùng DRM nên không bot nào lấy được file: bot đọc tên bài qua oEmbed công khai rồi tìm bản
tương ứng trên **SoundCloud**. Log ghi: `Nhạc: link Spotify "<tên bài>" → phát bản SoundCloud: <url>`.
Không tìm thấy thì bot báo rõ để sếp dán link SoundCloud trực tiếp.

| Việc | Lệnh (gõ trong Discord) |
|---|---|
| Phát một video YouTube | `/nhac link:https://www.youtube.com/watch?v=...` |
| Phát nhạc theo tên bài | `/nhac link:Chờ Đợi Có Đáng Sợ` |
| Phát một video TikTok | `/nhac link:https://www.tiktok.com/@user/video/123...` |
| Xem đang phát + hàng đợi | `/nhac` |
| Bỏ bài đang phát | `/nhac bo:true` |
| Dừng và xoá hàng đợi | `/nhac dung:true` |
| Dừng và rời kênh | `/nhac roi:true` |
| Dừng nhanh | Bấm nút **⏹ Dừng** ngay dưới thông báo *🎵 Đang phát* (cạnh nút **⏭ Bỏ bài**) |
| Lưu bài vào kho | `/luunhac link:<link bài>` |
| Xem kho / xoá | `/luunhac` · `/luunhac xoa:<mã>` |
| Phát lại bài đã lưu | `/nhac luu:<mã>` |

**Phòng vắng thì tự dừng nhạc:** chỉ còn mình bot trong kênh thoại là nhạc tự tạm dừng, có người vào
thì tự chạy tiếp đúng chỗ cũ — **không gửi tin thông báo** nào. Tắt bằng `MUSIC_AUTO_PAUSE_ALONE=false`.

Tin tạm *⏳ Vẫn đang tải nhạc* tự xoá khi thẻ nhạc hiện (hoặc khi hết nhạc) — kênh không bị hai tin chồng nhau.

Bot phát **trong kênh đang treo 24/7** nếu đã bật `/treothoat`; nếu chưa thì phát trong kênh thoại
của người gõ lệnh và tự rời khi hết nhạc.

#### Cần gì trên panel

| Thứ | Cách có |
|---|---|
| `ffmpeg` | **Không cần cài** — đi kèm npm `ffmpeg-static` sau `npm install` (binary ~80 MB trong `node_modules`) |
| `yt-dlp` | **Không cần cài** — lần đầu dùng bot tự tải (~40 MB) về `data/bin/yt-dlp` |
| Quyền bot | **Connect** + **Speak** ở kênh thoại |
| Dung lượng | Video ngắn ~1–5 MB; video 2 giờ ~90 MB (file Opus 96 kbps). File tạm xoá ngay sau khi phát. **Kho nhạc thì giữ lại** — mỗi bài ~0,7 MB/phút, tối đa 200 bài (`MUSIC_LIBRARY_MAX`), đặt `MUSIC_LIBRARY_DIR` vào vùng bền để không mất khi redeploy |

Nếu panel chặn tải file từ GitHub, sếp đặt biến `YTDLP_PATH` trỏ tới một file `yt-dlp` có sẵn
(ví dụ tải sẵn rồi upload qua File Manager của panel).

#### Lỗi thường gặp

| Hiện tượng | Nguyên nhân / cách sửa |
|---|---|
| **Bot Redeploy xong nhưng vẫn chạy code cũ** (log `Đã có tiến trình bot khác đang chạy (PID …)`, exit code 6) | Panel chưa tắt hẳn tiến trình cũ nên bản mới không khởi động được. Từ bản này bot **tự dọn khoá treo**: nếu tiến trình giữ khoá quá **2 phút** không cập nhật nhịp tim thì bot mới tắt nó và chạy tiếp (log `Khoá tiến trình cũ bị treo … đã dọn`). Muốn chắc chắn: bấm **Kill** rồi **Start**, hoặc xoá `data/bot.lock`. Cần chạy chồng bằng được: `BOT_FORCE_START=true` |
| **Mỗi lệnh hiện 2 lần trong menu `/`** | Trước đây bot đăng ký lệnh **cả guild lẫn toàn cục** nên Discord hiện 2 bản. Đã sửa: chỉ đăng ký theo từng server (hiện ngay) và **xoá bản toàn cục**. Sau khi Redeploy, nếu vẫn còn bản cũ thì đóng hẳn Discord rồi mở lại (bản toàn cục bị xoá có thể cần vài phút để mọi máy nhận) |
| **Bot vẫn vào/ra kênh liên tục (bản trước `DIAG`)** | Nguyên nhân thật: logic "kiểm tra lại" của bot hiểu kết nối ở trạng thái `connecting` là "chưa ở đúng kênh" nên vào lại mỗi 5 giây. **Đã bỏ hẳn** logic đó: giờ bot chỉ vào lại khi Discord báo bot bị kéo ra / chuyển kênh, hoặc kết nối thật sự `disconnected` |
| **`/nhac` xong mà lâu mới có tiếng** | Đã tối ưu: bot phát luôn bằng luồng Opus (không chờ chuyển mã cả bài), vào kênh song song lúc tải, tải sẵn `yt-dlp` khi khởi động. Log `Nhạc: đang phát "…" — chờ 3.2s (tải 2.9s).` cho biết thời gian thật. Nếu vẫn chậm >15 giây thì do mạng máy chủ ra TikTok chậm |
| **Bot trong kênh nhưng nhạc không phát ra** | Từ 2025 Discord bắt buộc giao thức **DAVE** (mã hoá đầu-cuối). `@discordjs/voice` phải ≥ **0.19.2** + `@snazzah/davey`. Log khởi động ghi `Thoại: đủ thư viện (@discordjs/voice 0.19.2 · … · DAVE 0.1.12)`. Nếu thiếu DAVE → kết nối kẹt ở `connecting`, không phát được âm thanh |
| **Bot vẫn vào/ra kênh liên tục** | Xem log: `Treo 24/7: trạng thái thoại connecting → disconnected` lặp lại = **mạng thoại UDP bị chặn** ở hosting (hoặc thiếu thư viện). Bot đã có giới hạn: tối đa **3 lần vào kênh/phút**, vượt thì tự nghỉ 5 phút. Kiểm tra dòng `Thoại: đủ thư viện (mã hoá + opus + ffmpeg)` lúc khởi động |
| **Bot vào/ra kênh thoại liên tục sau khi `/nhac`** | Đã sửa từ bản `SELF_MOVE_GRACE_MS`: bot bỏ qua sự kiện voice do **chính nó** vừa rời kênh cũ (trước đây bị hiểu là "bị kéo ra" nên vào lại mãi). Nếu vẫn gặp: Redeploy bản mới nhất |
| **Bot bị tắt tiếng (icon mic gạch) dù không ai bấm** | Trước bản này bot tự tắt tiếng khi treo 24/7. Từ bản mới mặc định **không** tắt tiếng: `VOICE_STAY_SELF_MUTE=false`. Sếp nào thích treo im lặng thì đặt `true` |
| **Sau khi phát nhạc, mic bot vẫn mở** | Bình thường: bot giữ kết nối để không nhảy ra vào |
| **Video dài tải rất lâu / báo "Vẫn đang tải nhạc"** | Bình thường với video 1–2 giờ: bot tải xong mới phát (không stream trực tiếp), chờ 30–90 giây |
| **Sync repo xong mà không thấy lệnh `/nhac`** | Bot **chưa khởi động lại** — Sync chỉ kéo code, phải bấm **Redeploy/Restart**. Sau đó xem log dòng `Đã đồng bộ 10 lệnh vào guild …`; nếu ghi `9 lệnh` là bản cũ vẫn đang chạy. Cuối cùng **thoát hẳn app Discord rồi mở lại** (mobile hay cache menu lệnh) |
| *Lệnh hiện chậm / mất cả tiếng* | Bản cũ chỉ đẩy lệnh toàn cục khi thiếu `GUILD_ID`. **Từ bản `23ce3a2+`**: bot đăng ký lệnh cho **mọi server nó đang ở** ngay khi khởi động → hiện ngay, không cần `GUILD_ID` |
| *TikTok đang chặn IP máy chủ bot…* | TikTok chặn IP datacenter — thử video khác, hoặc chấp nhận là link đó không phát được |
| *Bot thiếu quyền Kết nối hoặc Nói…* | Cấp **Connect** + **Speak** cho vai trò bot ở kênh thoại |
| *Video dài … vượt giới hạn … phút* | Chỉ xảy ra khi sếp **tự đặt** `MUSIC_MAX_MINUTES`. Mặc định `0` = **không giới hạn** |
| *Không tìm thấy ffmpeg* | Chạy lại `npm install` trên panel (cần `ffmpeg-static` trong `package.json`) |
| *Thiếu yt-dlp và không tải được…* | Panel chặn mạng ra ngoài → đặt `YTDLP_PATH` |
| *Hiện bot chỉ phát nhạc từ link TikTok* | Dán đúng link `tiktok.com`, `vm.tiktok.com`… |

#### Đã kiểm chứng

Chạy thật trên bản `303ff89`+ với link TikTok công khai:
`yt-dlp` lấy audio 24 giây (376 KB) → `ffmpeg` chuyển Ogg/Opus (299 KB) → `@discordjs/voice`
nhận đúng `ogg/opus`. File tạm được xoá sau khi phát.

### Ghi lý do khi ngắt

| Cách | Việc |
|---|---|
| `/ngatketnoi user:@ai_do ly_do:"ồn quá"` | Bot ngắt kết nối **và ghi lý do vào Audit Log** → thông báo có lý do |
| `/chuyenkenh user:@ai_do kenh:#phong-2 ly_do:"..."` | Chuyển kênh kèm lý do (ô chọn kênh **chỉ hiện kênh thoại**) |
| `/treothoat kenh:#phong-choi` | Bot treo 24/7 trong kênh thoại đó, tự vào lại khi bị văng hoặc bị kéo ra |

Lệnh `/ngatketnoi`, `/chuyenkenh` cần quyền **Move Members** (Di chuyển thành viên) cho cả
người dùng và bot. **Bot không ngắt được người có vai trò cao hơn hoặc bằng vai trò của bot** —
Discord chặn việc này ở mọi bot, không phải lỗi code.

Nếu lệnh báo lỗi, bot dịch sẵn sang tiếng Việt:

| Bot báo | Nguyên nhân |
|---|---|
| *Bot thiếu quyền Di chuyển thành viên, hoặc người này có vai trò cao hơn…* | bật `Move Members` cho bot + kéo vai trò bot lên cao hơn |
| *Bot thiếu quyền Xem kênh ở kênh đó* | cấp quyền xem kênh thoại cho bot |
| *Người này hiện không ở trong kênh thoại nào* | người đó đã ra rồi |
| *Đây là kênh chữ. Hãy chọn một kênh thoại* | chọn nhầm kênh chữ — bấm lại lệnh, danh sách chỉ hiện kênh thoại 🔊 |

**Vì sao không dùng `isVoiceBased()`:** hàm này của discord.js kiểm tra `'bitrate' in channel`,
mà kênh lấy từ lệnh slash không mang thuộc tính đó → trả `false` dù là kênh thoại thật.
Bot giờ kiểm tra bằng **type số** (2 = thoại, 13 = sân khấu) là dữ liệu Discord gửi kèm.

Để biết chắc Discord coi kênh đó là loại gì, xem Console sau khi chạy lệnh:

```
[chuyenkenh] kênh đích: test · id 1234567890 · type 2
```

`type 2` = kênh thoại, `type 13` = sân khấu, `type 0` = kênh chữ, `type 4` = danh mục. Lý do truyền qua API nên Discord tự ghi vào Audit Log — ai xem Audit Log
cũng thấy lý do, không chỉ riêng bot.

**Cần quyền `View Audit Log`** (bit 128) cho bot, nếu không bot vẫn hoạt động nhưng
chỉ báo "tự rời / tự chuyển". Cách cấp nhanh: Server Settings → Roles → role của bot →
bật **View Audit Log**. Hoặc mời lại bot bằng link có `permissions=85120`
(xem `docs/INVITE.md`).

### Chống chạy trùng (thông báo bị gửi 2 lần)

Bot tự tạo khoá `data/bot.lock`. Nếu khởi động mà đã có tiến trình khác đang giữ khoá, bot dừng
ngay với mã thoát **6** và in PID của tiến trình kia. Đây là nguyên nhân phổ biến của:

- mỗi lần ai vào kênh mà nhận **2 thông báo giống nhau**
- thông báo "Rời kênh thoại" ghi **"không rõ"** kênh/thời lượng (phiên do tiến trình kia mở)

Nếu chắc chắn không có bot nào khác: bấm **Kill** trên panel rồi **Start** lại.

### Chỉ theo dõi một server

Nếu bot ở nhiều server mà chỉ muốn nhận thông báo của một server, đặt `GUILD_ID=<ID server đó>`.
Embed có ghi tên server ở footer để phân biệt.

### Thông báo trông như thế này

```
🔊 Vào kênh thoại
Trung (123456789)
Kênh: #Phòng chung
Vào lúc: 21:35 (9 giờ 35 tối)
Thứ Ba, 17/11/2026

🔈 Rời kênh thoại
Kênh đã rời: #Phòng chung
Vào lúc: 21:35 (9 giờ 35 tối)
Ra lúc: 22:10 (10 giờ 10 tối)
Thời gian trong kênh: 35 phút
```

Múi giờ luôn là **giờ Việt Nam (UTC+7)**, kể cả khi server host ở nước ngoài.
Ngoài giờ 24h còn có cách nói tự nhiên: sáng (5–11h), trưa (11–13h), chiều (13–18h),
tối (18–23h), đêm (23–5h).

### Dữ liệu bền qua redeploy

`data/voice-log.json` nằm cùng chỗ `data/accounts.json`. Nếu panel dựng lại thư mục khi redeploy,
đặt `VOICE_LOG_PATH` vào vùng bền, ví dụ `/home/container/data/voice-log.json`.

Khi bot restart, các phiên đang mở được đánh dấu `leftReason: "restart"` thay vì bị tính sai giờ ra.

## 5. Sự cố thường gặp trên panel

| Hiện tượng | Nguyên nhân / cách xử lý |
|---|---|
| `startup command expects /package.json` | Project root chưa có `package.json` → `package.json` phải nằm ngay thư mục gốc được chọn (không nằm trong thư mục con) |
| `Cannot find package 'discord.js'` | Chưa cài dependency → startup `npm ci && npm start` |
| `ERR_REQUIRE_ESM` / lỗi `import` | Node quá cũ → chọn Node 18+, tốt nhất 22 |
| `python: command not found` | Runtime là Node.js → dùng `npm start`, hoặc đổi sang server Python |
| Log dừng ngay, báo `Thiếu DISCORD_TOKEN` | Chưa đặt secret `DISCORD_TOKEN` ở mục Environment |
| `DISCORD_TOKEN không hợp lệ hoặc đã bị thu hồi` | Token sai/đã reset, hoặc bật *Requires OAuth2 Code Grant* ở Portal |
| `Used disallowed intents` | Portal chưa bật intent tương ứng (Message Content / Server Members / Presence) |
| Bot online nhưng không trả lời khi @user | Chưa bật **MESSAGE CONTENT INTENT** |
| Không thấy trạng thái online | Chưa đặt `PRESENCE_INTENT=true` (và chưa bật intent ở Portal) |
| OOM / bị kill với 512 MB RAM | Bot rất nhẹ (1 tiến trình, không DB). Kiểm tra `GITHUB_ENRICH`, giảm `LOG_LEVEL` |
