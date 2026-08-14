<div align="center">

# MeetingCopilot

**Real-time meeting & interview copilot for Windows and macOS**

Live transcription of the other side · first-person teleprompter answers · capture protection

<a href="https://github.com/JWM0203/MeetingCopilot/stargazers"><img src="https://img.shields.io/github/stars/JWM0203/MeetingCopilot?style=flat-square&logo=github&color=2a6df4" alt="GitHub stars"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-3da639?style=flat-square" alt="license"></a>
<a href="https://github.com/JWM0203/MeetingCopilot"><img src="https://img.shields.io/badge/GitHub-repo-181717?style=flat-square&logo=github" alt="GitHub repo"></a>
<a href="https://gitee.com/jwm0302/MeetingCopilot"><img src="https://img.shields.io/badge/Gitee-China%20mirror-C71D23?style=flat-square&logo=gitee" alt="Gitee mirror"></a>
<a href="https://www.xiaohongshu.com/discovery/item/6a50df530000000007020f79?source=webshare&xhsshare=pc_web&xsec_token=ABbqtJXWoEQSYl-hNrBxJbXeGEZWoH6YjnAYj97pjKEpo=&xsec_source=pc_share"><img src="https://img.shields.io/badge/小红书-视频介绍-ff2442?style=flat-square&logo=xiaohongshu&logoColor=white" alt="小红书视频介绍"></a>

[简体中文](README.zh-CN.md) · [Features](#features) · [Quick Start](#quick-start) · [Platform Setup](#platform-setup) · [ASR Backends](#asr-backends) · [License](#license)

</div>

---

![Live demo: real-time transcription + auto answer](docs/demo.gif)

*Real capture, no mockup: the interviewer's voice is transcribed while they are still speaking (left, live gray subtitle), and a read-aloud answer grounded in your resume streams in automatically (right).*

### 🎬 3-minute real-world walkthrough

[![Watch the demo video](docs/video-poster.jpg)](docs/MeetingCopilot-demo.mp4)

*Click to watch (with sound): using an English podcast and a Chinese vlog as the "other side" — live transcription of both languages, inline translation, auto answers in Chinese and English, 0.94 s end-to-end latency on screen.*

## Features

- 🎧 **Hears the other side directly — no meeting bot.** Windows captures system loopback audio. On macOS you can capture the full system mix or isolate one running app (Chrome, QQ, Zoom, and so on) with the bundled local ScreenCaptureKit helper; BlackHole remains an input-device fallback. An independent microphone channel transcribes your own voice separately.
- ⚡ **Streaming ASR with switchable backends** — the unofficial keyless Doubao Input Method protocol (default), local FunASR streaming (free, private; the Python sidecar is auto-spawned and reaped by the app), local Whisper turbo (offline fallback, DirectML GPU), the official Doubao Speech 2.0 API, Alibaba Cloud `fun-asr-realtime`, and MiMo per-segment. Live gray partial subtitles appear while speech is still in progress.
- 💾 **Listening and archiving are independent** — Text sessions are always saved. Voice mode listens only to its selected microphone and does not write audio by default (opt-in in Settings); Meeting mode archives every enabled input as aligned 16 kHz WAV tracks plus timecoded transcripts. AI thinking and playback never pause capture or persistence.
- 🗣️ **Explicit Voice assistant / Meeting assistant modes** — Voice mode treats only its selected microphone as directed to AI, waits for the end of the turn, then answers with the system voice. Meeting mode listens to every enabled channel, speaks automatically only after an explicit name at the start or end of an utterance, and turns other questions into approval-gated suggestion cards. Playback-time overlap plus transcript similarity suppresses the assistant's own voice; new microphone or isolated-application speech can interrupt playback.
- 🌍 **Bilingual (zh / en) out of the box** — the ASR detects Chinese↔English switches automatically mid-meeting, with no settings to touch; one click on the answer-language toggle (`A:EN`) and the teleprompter output flips to English too. Built for English interviews and code-switching conversations.
- 🌐 **Fully English or Chinese interface** — every label, tooltip, dialog and status message is available in both languages. Switch under *Settings → Appearance → UI Language*; first launch follows your OS language automatically. UI language and answer language are independent, so you can run an English UI while reading Chinese answers, or vice versa.
- 🧠 **First-person teleprompter answers** — bring your own key, any OpenAI-compatible LLM (DeepSeek recommended). Answers are written to be read aloud verbatim: conclusion first, then 2-3 short points; STAR for behavioral questions; idea → key points → complexity for technical ones. Never invents experience beyond your resume.
- 📄 **Per-session resume + JD slots** — import `.md/.txt/.docx/.pdf`; parsing is local and deterministic, nothing gets uploaded. Question-type detection (behavioral / technical / smalltalk) appends a zero-latency answering hint.
- 🔁 **Rolling interview memo** — a structured summary (questions asked / facts you claimed / interviewer focus) updates asynchronously after each answer, so a 60-minute interview stays self-consistent while per-request tokens stay flat.
- 🚀 **Prefix-cache prewarm** — pressing ▶ fires a 1-token request that pre-builds the LLM provider's KV prefix cache, so the first real answer prefills from cache (verified via DeepSeek `prompt_cache_hit_tokens`); kept warm automatically during capture.
- 🖼️ **Region-screenshot Q&A** — drag-select any screen region (the selection overlay itself is invisible to recording) and ask a vision model (MiMo / Gemini) about it.
- 🥷 **Capture protection** — content protection plus a global hide/show hotkey. Windows excludes the window from supported captures; macOS cannot guarantee invisibility against modern ScreenCaptureKit clients.
- 🌗 **Dark / light / follow-system themes**, 3-step answer font size, latency HUD, inline translation, multi-session with fully isolated transcript + chat + material per meeting.

| Dark | Light |
|---|---|
| ![dark theme, English UI](docs/main-dark-en.png) | ![light theme, English UI](docs/main-light-en.png) |

### One click between the English and Chinese UI

![Switching the UI language from Chinese to English](docs/language-switch.gif)

*Settings → Appearance → UI Language: the whole interface — title bar, panels, tooltips, dialogs — flips instantly. The screenshots above show the English UI; the Chinese one is in [README.zh-CN.md](README.zh-CN.md).*

### Bilingual in one session

![Bilingual demo: automatic zh/en switching](docs/demo-bilingual.gif)

*A Chinese question, then an English one — same session, nothing reconfigured. The local ASR picks up the language switch automatically (both at ~1.6 s), and after one click on `答:EN` the answer streams out in English, still grounded in the same resume.*

![bilingual answer](docs/bilingual.png)

## Requirements

| Component | Requirement |
|---|---|
| OS | Windows 10 / 11, or Apple-silicon macOS 14+ |
| Runtime | Node.js ≥ 20 and npm |
| LLM | Any OpenAI-compatible API key — DeepSeek recommended (fast, cheap, prefix caching) |
| Local streaming ASR *(optional)* | Python 3.10/3.11 with `funasr` + `torch`; CUDA, Apple MPS, or CPU fallback |
| Local Whisper *(offline fallback)* | `whisper-large-v3-turbo` ONNX weights; DirectML on Windows, CPU elsewhere |
| Cloud ASR | Default unofficial keyless Doubao Input Method protocol; official Doubao Speech, Alibaba Cloud DashScope, and MiMo require their own API keys |

## Quick Start

```bash
git clone https://github.com/JWM0203/MeetingCopilot.git
cd MeetingCopilot
npm install        # postinstall applies patches/ (transformers.js patch — do not remove)
npm run build      # builds main + preload + renderer into out/
npm start          # cross-platform; Windows can also use start.bat
```

First run:

1. Open **⚙ Settings** → pick the *DeepSeek* preset → paste your API key → save. (The UI follows your OS language; switch it any time under *Appearance → UI Language*.)
2. Pick an ASR backend if you want to change the default unofficial keyless Doubao Input Method protocol. Local FunASR needs a one-time Python environment; supported cloud APIs need their own keys.
3. Choose **Voice assistant** or **Meeting assistant** in the title bar, then press **Start listening / Start recording**. Voice mode answers its selected microphone automatically; Meeting mode speaks only when addressed and keeps other questions as suggestion cards. You can still click **⚡Ans** on any bubble.
4. Import your resume / JD via **📄 / 📋** so answers are grounded in your real experience.

Archives default to `~/Documents/MeetingCopilot Recordings/YYYY-MM-DD/time_session/`. Configure multiple labeled system, application, microphone, or input-device sources under **Settings → Audio inputs**. Each enabled source gets an independent aligned WAV under `audio/`; transcripts, source metadata, pause ranges, and track status are stored in `transcript.jsonl`, `transcript.md`, `live.json`, and `manifest.json`.

> 🇨🇳 If npm / Electron downloads are slow in China, create a `.npmrc` containing
> `registry=https://registry.npmmirror.com` and
> `electron_mirror=https://npmmirror.com/mirrors/electron/`.

## Platform Setup

Audio capture, Python setup, stealth behavior and hotkeys differ per platform —
each OS has its own guide under its own directory:

| Platform | Audio capture | Stealth | Guide |
|---|---|---|---|
| 🪟 **Windows 10 / 11** | system loopback — zero config | window excluded from captures | **[docs/windows/SETUP.md](docs/windows/SETUP.md)** |
| 🍎 **macOS 14+ (Apple silicon)** | full-system or per-app native capture; BlackHole fallback | best-effort (ScreenCaptureKit may capture) | **[docs/macos/SETUP.md](docs/macos/SETUP.md)** |

## ASR Backends

| Backend | Latency | Cost | Privacy | Notes |
|---|---|---|---|---|
| Local FunASR streaming | ~1.2–1.8 s | free | ✅ fully local | `Fun-ASR-Nano` (zh+en, punctuation) or `paraformer` true streaming (zh-only, snappier subtitles) |
| Local Whisper turbo | ~2 s on supported Windows GPUs | free | ✅ fully local | DirectML on Windows; CPU fallback elsewhere |
| **Doubao Input Method protocol** *(unofficial; default)* | realtime | currently no API key | cloud | anonymous registration + short-lived credentials; unsupported and may break |
| Doubao Speech 2.0 | live character streaming | usage / concurrency | cloud | optimized duplex streaming plus second-pass final recognition |
| Aliyun `fun-asr-realtime` | best | pay-per-use | cloud | word-by-word streaming, server-side punctuation |
| MiMo per-segment | ~1 s/seg | pay-per-use | cloud | simple per-utterance cloud ASR |

### Local streaming FunASR

One-time Python environment, then the app **auto-spawns and reaps** the sidecar
(`tools/funasr_stream_server.py`, `ws://127.0.0.1:10097`) — selecting the preset
in Settings is all you do. The selected model downloads automatically from
ModelScope on first run (~880 MB for paraformer, ~1.7 GB for Nano). `--device
auto` picks CUDA / Apple MPS / CPU with automatic CPU fallback.

- **Windows** (conda env, NVIDIA GPU): see [docs/windows/SETUP.md](docs/windows/SETUP.md#local-streaming-funasr)
- **macOS** (project `.venv`, Apple MPS): see [docs/macos/SETUP.md](docs/macos/SETUP.md#local-streaming-funasr)

If your Python lives elsewhere, set `MC_FUNASR_PYTHON` to its full path.

### Local Whisper turbo

Place [`onnx-community/whisper-large-v3-turbo-ONNX`](https://huggingface.co/onnx-community/whisper-large-v3-turbo-ONNX) under `<userData>/models/onnx-community/whisper-large-v3-turbo-ONNX/` — `%APPDATA%/MeetingCopilot/` on Windows, `~/Library/Application Support/MeetingCopilot/` on macOS (`encoder_model_fp16.onnx`, `decoder_model_merged_quantized.onnx`, plus config/tokenizer files). The encoder uses DirectML on Windows and CPU elsewhere.

### Cloud

- **Doubao Input Method protocol (unofficial; no API key; default)**: fresh installs use it automatically; existing settings keep their stored choice. First use emulates anonymous device registration, caches short-lived credentials under the app's `userData/doubao-ime/credentials.json` (`0700` directory, `0600` file), then transcribes through the input method's WebSocket + Protobuf + Opus cloud path. It does not call a local API in the installed input method app. This reverse-engineered/community protocol is unsupported, may stop being free or working, may be unsuitable for production use, and sends audio to Doubao cloud.
- **Doubao Speech 2.0**: select the optimized duplex preset and enter the API Key from the new Volcengine console. The preset uses `wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async` and the duration-billed Resource ID `volc.seedasr.sauc.duration`; use `volc.seedasr.sauc.concurrent` for the concurrency SKU. See the [official Volcengine protocol documentation](https://www.volcengine.com/docs/6561/1354869).
- **Aliyun DashScope**: endpoint `wss://dashscope.aliyuncs.com/api-ws/v1/inference`, model `fun-asr-realtime` or `paraformer-realtime-v2`.
- **MiMo**: `https://api.xiaomimimo.com/v1`, model `mimo-v2.5-asr`.

The live connectivity diagnostics reuse the built streaming worker and zh/en fixtures. They report redacted error categories with actions, first-partial/final timing, and final-tail latency without printing API keys or Input Method credential contents:

```bash
npm run build
MC_RT_KEY='<Volcengine API Key>' npm run diagnose:asr:doubao:speech2
npm run diagnose:asr:doubao:ime
```

Speech 2.0 defaults to the duration SKU; set `MC_RT_MODEL=volc.seedasr.sauc.concurrent` for the concurrency SKU. The Input Method diagnostic reuses the MeetingCopilot credential cache by default; `MC_DOUBAO_IME_CREDENTIALS` can point it at a diagnostic-only cache.

![settings panel, English UI](docs/settings-en.png)

## Development

```bash
npm test            # unit tests (prompt building / VAD / stores / doc parsing / ASR protocol)
npm run typecheck   # dual tsconfig (main + renderer)
npm run dev         # vite HMR dev mode
npm run smoke:asr:realtime    # streaming-ASR protocol smoke (set MC_RT_URL / MC_RT_KEY)
```

Architecture in one line: the Electron main process owns windows, IPC and routing; ASR and crash-tolerant recording each run in dedicated **utilityProcess** instances, while the React renderer owns the transcript and answer UI. Persistent state uses plain JSON/archive files, never DOM storage.

## Privacy

- API keys are encrypted at rest with Electron `safeStorage` (Windows DPAPI / macOS Keychain) and never reach the renderer process.
- Settings, sessions and materials live under Electron's per-user `userData` directory. Recordings and transcripts default to `~/Documents/MeetingCopilot Recordings/` and can be redirected in Settings. No telemetry, no accounts, no hosted server.
- With the local ASR backends, audio never leaves your machine; with BYOK LLMs, transcripts go only to the provider you configured.
- Record only with the required participant consent and in accordance with applicable law, meeting policy, and organizational retention rules.

## Disclaimer

This tool is intended for personal learning and assistive use. Whether and how real-time assistance may be used in meetings or interviews depends on your local laws and the policies of the other party — you are solely responsible for how you use this software.

## License

**[Apache License 2.0](LICENSE)** — free to use, modify and redistribute, including commercially, under the terms of the license.
