# TMS-Linux — Time Mini Stream

สตูดิโอสตรีม/อัดหน้าจอและ Android สำหรับ Linux

## ภาพรวม

TMS-Linux จับภาพหน้าจอผ่าน DRM/KMS หรืออุปกรณ์ Android ผ่าน scrcpy รวมฉากและส่ง H.264/AAC ไป RTMP พร้อมอัดไฟล์ในเครื่อง TTS และเสียงคอมเมนต์ TikTok backend เป็น Node.js กับเครื่องมือ C สำหรับ KMS/media หน้าต่างเปิดผ่าน shared TMA และ runtime FFmpeg/libva/Mesa AMD-only ฝังอยู่ใน bundle ของแอป

## ฟีเจอร์

- จับภาพเดสก์ท็อปผ่าน DRM/KMS และจับภาพ Android ผ่าน scrcpy
- สตรีม RTMP/FLV ด้วยตัวเข้ารหัสฮาร์ดแวร์ `h264_vaapi`
- อัดไฟล์ MP4 ในเครื่องพร้อม remux/transcode
- ระบบ overlay, scene และผสมเสียง
- TTS และ TikTok comment gateway
- ใช้ shared TMA UI shell พร้อม KMS preview/overlay bridge
- ฝัง FFmpeg + libva + Mesa เฉพาะ AMD ไว้ใน `runtime/` ตามเวอร์ชันใน `ffmpeg-build.conf` และ `mesa-build.conf`
- ทำงานที่ localhost พอร์ต `8654` (`TMS_PORT`)

## ความต้องการ

- Linux x86_64 ที่มี Wayland session
- Node.js 18.17 ขึ้นไป
- GPU AMD ที่มี VA-API render node สำหรับ encode/decode H.264 แบบฮาร์ดแวร์
- root (sudo/pkexec) สำหรับติดตั้ง Node.js และ DRM/KMS broker — ถามครั้งเดียวตอนเปิดแอปครั้งแรก (ข้ามด้วย `TMS_SKIP_BROKER_SETUP=1`)
- GitHub Actions runner สำหรับ build โดย workflow จะดึง release ของ TMA-Linux, FFmpeg-Build และ Mesa-Build

## วิธีรัน

```bash
./setup               # ตัวติดตั้ง TME/TSL บน TMR (หน้าตาแบบ TMG/TMA)
~/TM-Forge/TMS/run-tms.sh
```

`setup` (Linux) เป็นตัวสร้าง shortcut ทั้งสอง: **Start Menu** → `~/.local/share/applications/tms.desktop` และ **Desktop** → `$XDG_DESKTOP_DIR/TMS.desktop` (ค่าเริ่มต้น `~/Desktop/TMS.desktop` จาก `~/.config/user-dirs.dirs`) ส่วน GNOME ต้องคลิกขวา → Allow Launching ก่อนจึงจะกดได้

ไม่มี `install.sh` แล้ว — หน้าที่ย้ายไป `run-tms.sh` ตอนเปิดแอปครั้งแรก: ถ้าไม่มี Node.js จะลงให้ผ่าน `dnf install nodejs` และถ้า DRM/KMS broker (`tmforge-tms-kms-broker.service`), polkit action `com.tmforge.tms.capture-screen` หรือ passwordless rule ยังไม่มี/เก่ากว่าใน bundle จะเรียก `install-kms-broker.sh` ให้ (ถามสิทธิ์ผู้ดูแลระบบครั้งเดียว) ติดตั้งเองล่วงหน้าได้ด้วย `sudo ~/TM-Forge/TMS/install-kms-broker.sh ~/TM-Forge/TMS` หรือข้ามด้วย `TMS_SKIP_BROKER_SETUP=1`

แอปมาพร้อม scrcpy ตาม `SCRCPY_VERSION` ใน `build-settings.conf` (ปัจจุบัน `5.2`) ใน `tools/scrcpy/` ของ bundle และจะค้นหา scrcpy จาก path ใหม่ `~/TM-Forge/TMS/tools/scrcpy` หรือใช้ `TMS_SCRCPY_ROOT` ถ้ากำหนดเอง

## ตั้งเวอร์ชัน (build-settings.conf)

แก้เวอร์ชันทั้งหมดได้ที่ไฟล์ `build-settings.conf` หน้า root ของ repo ก่อน `./build.sh` / `./pack.sh` / `./update.sh`:

- `APP_VERSION` — เวอร์ชันของ TMS (ชื่อ bundle/tarball/release)
- `TMR_VERSION` — release ของ TMG-Runtime ที่ใช้เป็น setup installer template
- `SCRCPY_VERSION` — release ของ scrcpy ที่ฝังใน `tools/scrcpy`
- `TMA_VERSION` — release ของ TMA-Linux (`latest` หรือ `vX.Y.Z`)

ค่าใน `build-settings.conf` ถูกคัดลอกเข้า bundle และใช้ตอน build/update โดยตรง (override ชั่วคราวได้ด้วย env ชื่อเดียวกับ key) legacy files อย่าง `APP_VERSION`/`TMR_VERSION` ยังอยู่ใน repo เพื่อความเข้ากันได้

ตัว launcher จะตรวจสอบ runtime สื่อที่ฝังอยู่และ shared TMA bridge เริ่มเซิร์ฟเวอร์ Node แล้วเปิดหน้าต่าง TMA ด้วย `--app-id TMS --size 1280x720 --open-url`

## build บน GitHub

workflow ของ GitHub Actions build บน GitHub เท่านั้น:

1. ดึง release ล่าสุดของ TMA-Linux สำหรับ binary `tma`
2. ดึง `ffmpeg-build.conf` และ `mesa-build.conf` เพื่อเลือกเวอร์ชัน FFmpeg/libva/Mesa ที่ต้องใช้ แล้วดึง release ของ FFmpeg-Build และ Mesa-Build มาประกอบ `runtime/` (FFmpeg/libva/Mesa AMD + headers/pkg-config) พร้อมตรวจว่าเวอร์ชันตรงกับ config
3. compile เครื่องมือ KMS/media ด้วย runtime นั้น
4. แพ็กและ สร้าง release ของ TMS

- repository: `https://github.com/TM-Forge/TMS-Linux`
- workflow: `.github/workflows/build-release.yml`
- trigger: `workflow_dispatch` (สั่ง build เองผ่าน GitHub Actions)
- asset ที่ได้: `tms-linux-<version>.tar.gz` พร้อม `.sha256`

## asset ของ release

`tms-linux-<version>.tar.gz` มี bundle `tms-<version>/` ที่รันได้ ประกอบด้วย TMA runtime, `runtime/` สื่อ, `src/`, `web/`, `TTS/`, `tools/` (รวม `tools/scrcpy/` และ `tools/tms-kms-broker`), `packaging/` (systemd unit + polkit policy), launcher, ไฟล์ desktop, `setup` (ตัวติดตั้ง TME/TSL บน TMR หน้าตาแบบ TMG/TMA), และ `install-kms-broker.sh` สำหรับติดตั้ง broker ไปที่ระบบ ไม่ต้องใช้ `/usr/bin/ffmpeg` หรือ Mesa ของระบบ

## การตั้งค่า

| ตัวแปร | ค่าเริ่มต้น | คำอธิบาย |
|---|---|---|
| `TMS_PORT` | `8654` | พอร์ต HTTP ของเซิร์ฟเวอร์ TMS |
| `TMS_LOG_LEVEL` | `warn` | ระดับ log |
| `TMS_DATA_DIR` | `~/.tms-stream` | ตำแหน่งเก็บข้อมูล TMS |
| `TMS_RECORDINGS_DIR` | `~/Videos/TMS` | โฟลเดอร์ไฟล์ MP4 ที่อัด |
| `TMS_VAAPI_DEVICE` | ตรวจอัตโนมัติ | DRM render node ที่ใช้ VA-API |

## repo ที่เกี่ยวข้อง

- [TMA-Linux](https://github.com/TM-Forge/TMA-Linux)
- [TMA-Windows](https://github.com/TM-Forge/TMA-Windows)
- [TMB-Linux](https://github.com/TM-Forge/TMB-Linux)
- [TMG-Linux](https://github.com/TM-Forge/TMG-Linux)
- [TML-Linux](https://github.com/TM-Forge/TML-Linux)
- [TMSystem](https://github.com/TM-Forge/TMSystem)

## สัญญาอนุญาต

GPL-3.0-or-later ดูรายละเอียดได้ที่ [LICENSE](LICENSE)
