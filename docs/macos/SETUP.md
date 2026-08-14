# macOS Setup Guide

[简体中文](SETUP.zh-CN.md) · [Windows guide](../windows/SETUP.md)

The macOS port keeps the whole pipeline — streaming ASR, teleprompter answers,
resume/JD grounding — and provides three other-party audio sources:

1. **All system audio** captures the Mac's complete output mix and labels it
   generically as `System audio`.
2. **One application only** uses the bundled local ScreenCaptureKit helper to
   isolate a running app by bundle id and labels transcripts as Chrome, QQ,
   Zoom, and so on. Isolation is per application, not per browser tab.
3. **Ordinary/virtual input** keeps BlackHole and similar devices available as
   a compatibility fallback.

Stealth remains best-effort: recent ScreenCaptureKit clients may capture the
window, so full invisibility is not guaranteed on macOS.

Engineering details live in the [port SDD](macos-port-sdd.md).

## Requirements

| Component | Requirement |
|---|---|
| OS | Apple-silicon macOS 14+ |
| Runtime | Node.js ≥ 20 and npm |
| LLM | Any OpenAI-compatible API key — DeepSeek recommended |
| Local streaming ASR *(optional)* | Python 3.10/3.11 in a project `.venv`; Apple MPS with CPU fallback |
| System-audio capture | built-in full-system and per-app capture; optional [BlackHole](https://github.com/ExistentialAudio/BlackHole) fallback |
| Cloud ASR | Default unofficial keyless Doubao Input Method protocol; official providers require their own API keys |

## Install & run

```bash
git clone https://github.com/JWM0203/MeetingCopilot.git
cd MeetingCopilot
npm install        # postinstall applies patches/ (transformers.js patch — do not remove)
npm run build
npm start
```

## Audio: choose all system audio or one application

Use the audio-source selector in the title bar:

1. Choose **All system audio** to capture every app without inventing a source
   attribution.
2. Under **Capture one application only**, choose a running Chrome, QQ, Zoom,
   or other app. Only that app's audio is captured, and its stable bundle id is
   attached to every transcript segment.
3. Open the selector again after launching an app to refresh the list. Apps
   that are not producing capturable audio do not produce transcript text.

The first use asks for macOS system-audio recording permission. Capture,
application identification, and PCM framing stay local; whether final text is
uploaded depends on the ASR backend you choose.

If your macOS version or a particular app is incompatible, use BlackHole as a
fallback:

1. **Install BlackHole** (2-channel build is enough):
   ```bash
   brew install blackhole-2ch
   ```
2. **Create a Multi-Output Device** so you still *hear* the meeting:
   open **Audio MIDI Setup** → `+` → *Create Multi-Output Device* → check both
   your speakers/headphones **and** BlackHole 2ch.
3. **Send system output to it**: System Settings → Sound → Output → select the
   Multi-Output Device. Sound now plays through your speakers *and* mirrors
   into BlackHole.
4. **Pick BlackHole in MeetingCopilot**: choose *BlackHole 2ch* in the title-bar
   audio selector, then press **▶ Start** (grant microphone permission on first
   use).

Echo cancellation / noise suppression / auto gain are disabled on this channel
so the virtual device's PCM arrives untouched; the separate **🎤** channel keeps
normal microphone processing for your own voice.

## Local streaming FunASR

Validated project-local setup on Apple silicon:

```bash
# from the repo root
python3.11 -m venv .venv
.venv/bin/pip install -r requirements-funasr.txt
npm start
```

The app discovers `.venv` automatically (resolution order: `MC_FUNASR_PYTHON`
env var → project `.venv/bin/python` → `python3` → `python`). `--device auto`
tries CUDA, then Apple MPS, then CPU; accelerator initialization failures retry
on CPU automatically. Only the selected FunASR model is loaded to keep memory
bounded on 8 GB machines — switching models restarts the sidecar (60–90 s).
The selected model downloads from ModelScope on first run (~880 MB for
paraformer, ~1.7 GB for Nano).

## Stealth limits

The `Stealth` toggle still applies Electron content protection, and legacy
capture APIs respect it. However, apps built on modern **ScreenCaptureKit**
may capture the window anyway — treat stealth as best-effort on macOS. The
global hotkeys default to **Command+B** (hide/show) and **Command+Shift+S**
(region-screenshot Q&A).

## Data locations

- Settings / sessions / materials: `~/Library/Application Support/MeetingCopilot/` (plain JSON)
- API keys: encrypted at rest via the macOS Keychain (`safeStorage`)
- Audio / transcripts: `~/Documents/MeetingCopilot Recordings/` by default;
  change it under Settings → Archive

Start creates one aligned WAV under `audio/` for every enabled input and continuously
appends `transcript.jsonl`, `transcript.md`, and `live.json`. If microphone
access is denied, the other-party recording and transcript continue with an
explicit warning. Obtain any required participant consent and follow applicable
law, meeting policy, and organizational retention rules before recording.
