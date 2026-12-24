# TMS-Linux — Time Mini Stream

Screen and Android streaming/recording studio for TMOS Linux.

## Overview

TMS captures the desktop through DRM/KMS or an Android device through scrcpy, composites scenes and publishes H.264/AAC to RTMP, with local recording, TTS and TikTok comment playback. Its backend is Node.js with native C KMS/media tools, its window is opened by the shared TMA runtime, and its FFmpeg/libva/AMD-Mesa runtime is embedded in the app bundle.

## Features

- DRM/KMS desktop capture and Android/scrcpy capture.
- RTMP/FLV streaming with `h264_vaapi` hardware encoding.
- Local MP4 recording and remux/transcode.
- Overlay, scene and audio mixing support.
- TTS and TikTok comment gateway playback.
- Shared TMA UI shell with KMS preview/overlay bridge.
- Embedded FFmpeg `n9.1` + libva `2.24.1` + AMD-only Mesa `26.3.2` in `runtime/`.
- Runs on localhost port `8654` (`TMS_PORT`).

## Requirements

- Linux x86_64 with a Wayland session.
- Node.js 18.17 or newer.
- AMD GPU with VA-API render node for hardware H.264 encode/decode.
- GitHub Actions runner for builds; the release workflow fetches TMA-Linux and TMB-Linux release assets.

## Run

```bash
./run-tms.sh
```

The launcher verifies the embedded media runtime and shared TMA bridge, starts the Node server, then opens the shared TMA window with `--app-id TMS --open-url`.

## Build on GitHub

The GitHub Actions workflow builds on GitHub only:

1. Fetches the latest TMA-Linux release for the shared `tma` binary.
2. Fetches the latest TMB-Linux release and extracts its bundled `runtime/` (FFmpeg/libva/AMD-Mesa) plus headers/pkg-config.
3. Compiles the native KMS/media tools against that runtime.
4. Packages and publishes the TMS release.

- Repository: `https://github.com/TMOS-Ecosystem/TMS-Linux`
- Workflow: `.github/workflows/build-release.yml`
- Trigger: `workflow_dispatch` or a `v*` tag push.
- Output asset: `tms-linux-<version>.tar.gz` (+ `.sha256`).

## Release assets

`tms-linux-<version>.tar.gz` contains the runnable `tms-<version>/` bundle with TMA runtime, `runtime/` media stack, `src/`, `web/`, `TTS/`, `tools/`, launcher and desktop entry. No system `/usr/bin/ffmpeg` or system Mesa driver is required.

## Configuration

| Variable | Default | Description |
|---|---|---|
| `TMS_PORT` | `8654` | HTTP port for the TMS server. |
| `TMS_LOG_LEVEL` | `warn` | Log level. |
| `TMS_DATA_DIR` | `~/.tms-stream` | Persistent TMS data root. |
| `TMS_RECORDINGS_DIR` | `~/Videos/TMS` | MP4 recording output directory. |
| `TMS_VAAPI_DEVICE` | auto-detect | DRM render node used for VA-API. |
| `TMA_BIN` | fetched release | Override the shared TMA binary path. |
| `TMA_RELEASE_TAG` | `latest` | TMA-Linux release tag to fetch. |
| `TMB_RELEASE_TAG` | `latest` | TMB-Linux release tag for the media runtime. |

## Related repositories

- [TMA-Linux](https://github.com/TMOS-Ecosystem/TMA-Linux)
- [TMB-Linux](https://github.com/TMOS-Ecosystem/TMB-Linux)
- [TMG-Linux](https://github.com/TMOS-Ecosystem/TMG-Linux)
- [TML-Linux](https://github.com/TMOS-Ecosystem/TML-Linux)
- [TMSystem](https://github.com/TMOS-Ecosystem/TMSystem)

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
