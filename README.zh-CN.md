<div align="center">

# MeetingCopilot

**Windows / macOS 实时会议与面试助手**

实时转录对方说话 · 第一人称提词式回答 · 采集保护

<a href="https://github.com/JWM0203/MeetingCopilot/stargazers"><img src="https://img.shields.io/github/stars/JWM0203/MeetingCopilot?style=flat-square&logo=github&color=2a6df4" alt="GitHub stars"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-3da639?style=flat-square" alt="license"></a>
<a href="https://github.com/JWM0203/MeetingCopilot"><img src="https://img.shields.io/badge/GitHub-仓库-181717?style=flat-square&logo=github" alt="GitHub 仓库"></a>
<a href="https://gitee.com/jwm0302/MeetingCopilot"><img src="https://img.shields.io/badge/Gitee-国内镜像-C71D23?style=flat-square&logo=gitee" alt="Gitee 国内镜像"></a>
<a href="https://www.xiaohongshu.com/discovery/item/6a50df530000000007020f79?source=webshare&xhsshare=pc_web&xsec_token=ABbqtJXWoEQSYl-hNrBxJbXeGEZWoH6YjnAYj97pjKEpo=&xsec_source=pc_share"><img src="https://img.shields.io/badge/小红书-视频介绍-ff2442?style=flat-square&logo=xiaohongshu&logoColor=white" alt="小红书视频介绍"></a>

[English](README.md) · [功能亮点](#功能亮点) · [快速开始](#快速开始) · [分平台部署](#分平台部署) · [转录后端](#转录后端) · [协议](#协议)

</div>

---

![实时演示：边说边转录 + 自动回答](docs/demo.gif)

*真实录屏（非摆拍）：面试官话还没说完，左栏灰色实时字幕已经跟上；说完自动触发右栏回答，内容严格贴合你的简历、可直接照着念。*

### 🎬 三分钟真实使用实录

[![点击观看演示视频](docs/video-poster.jpg)](docs/MeetingCopilot-demo.mp4)

*点击观看（带声音）：拿一个英文播客和一个中文视频当"对方"——中英双语实时转录、内联翻译、中英文自动回答，屏幕上实测端到端延迟 0.94 秒。*

## 功能亮点

- 🎧 **直接听对方的声音，不进会**：Windows 采集系统回环音频；macOS 可采集全部系统声音，也可通过内置的本地 ScreenCaptureKit 辅助程序精确隔离一个正在运行的应用（Chrome、QQ、Zoom 等），BlackHole 仍可作为输入设备回退。麦克风为独立通道，可单独转录你自己的发言。
- ⚡ **流式转录，多种后端随心切**：豆包输入法非官方协议（默认、免 key）· 本地 FunASR 流式（免费且隐私，Python 引擎由应用自动拉起回收）· 本地 Whisper turbo（离线兜底，DirectML GPU）· 豆包语音 2.0 官方 API · 阿里云 `fun-asr-realtime` · MiMo 按段。说话中即出灰色实时字幕。
- 💾 **监听与存盘独立**：文本会话始终保存。语音助手默认只监听所选麦克风、不写音频（可在设置中开启）；会议助手默认把所有已启用输入分别存为对齐的 16 kHz WAV，并持续写入带时间逐字稿。AI 思考和播报不会暂停采集或存盘。
- 🗣️ **语音助手 / 会议助手显式双模式**：语音助手只把所选麦克风视为在对 AI 说话，静音片刻后自动回答并用系统语音播报；会议助手监听所有已启用通道，只有在句首或句尾被明确点名时才自动发言，其他问题只生成可人工批准的建议卡片。自有播报会按播放时间窗和转写相似度双重抑制，麦克风或指定应用中的新人声可立即打断播报。
- 🌍 **中英双语开箱即用**：一场会里中英夹着说，转录自动识别语言切换，不用动任何设置；答案语言点一下 `答:EN` 就切成英文提词，照样贴合你的简历——外企英文面试直接用。
- 🌐 **界面中英文一键切换**：按钮、提示、对话框、状态栏全部有中英两套文案，在 *设置 → 外观 → 界面语言* 里切换；首次启动自动跟随系统语言。界面语言与答案语言互相独立——可以英文界面配中文答案，反之亦然。
- 🧠 **第一人称提词式回答**：自带 key（BYOK），任何 OpenAI 兼容大模型均可（推荐 DeepSeek）。答案就是你能一字不改念出来的话——先结论后要点；行为题按 STAR 展开；技术题先思路再关键点、必要时给复杂度；绝不编造简历之外的经历。
- 📄 **简历 / 岗位 JD 双槽按会话导入**：支持 `.md/.txt/.docx/.pdf`，全部本地确定性解析、不上传。自动识别题型（行为 / 技术 / 寒暄）并附零延迟提示。
- 🔁 **滚动面试备忘**：每次回答后异步更新一份结构化备忘（已问问题 / 我已声称的事实 / 面试官关注点），一小时的面试前后不打架，每次请求的 token 数恒定不膨胀。
- 🚀 **前缀缓存预热**：点 ▶ 的同时发出一条 1-token 请求，提前建好大模型的 KV 前缀缓存，第一个真实问题直接命中（DeepSeek `prompt_cache_hit_tokens` 实测验证），采集期间自动保温。
- 🖼️ **框选截图问答**：拖框选中屏幕任意区域问视觉模型（MiMo / Gemini），框选层本身对录屏不可见。
- 🥷 **采集保护**：内容保护配合全局快捷键隐藏/呼出。Windows 可在受支持的采集方式中排除窗口；macOS 面对新版 ScreenCaptureKit 无法保证完全隐身。
- 🌗 **深色 / 浅色 / 跟随系统**三主题，答案区三档大字体，延迟 HUD，转录内联翻译，多会话隔离（每场会议独立的转录 + 对话 + 资料）。

| 深色 | 浅色 |
|---|---|
| ![深色主题](docs/main-dark.png) | ![浅色主题](docs/main-light.png) |

### 界面语言一键切换（中 ⇄ 英）

![界面语言从中文切换到英文](docs/language-switch.gif)

*设置 → 外观 → 界面语言：整个界面——标题栏、面板、悬浮提示、系统对话框——瞬间切换。英文界面截图见 [README.md](README.md)。*

### 同一场会里的中英双语

![双语演示：中英自动切换识别](docs/demo-bilingual.gif)

*先一个中文问题、再一个英文问题——同一会话、零设置改动，本地转录自动识别语言切换（都在 1.6 秒左右上屏）；点一下 `答:EN`，英文答案照样严格贴合同一份简历。*

![英文回答](docs/bilingual.png)

## 环境要求

| 组件 | 要求 |
|---|---|
| 操作系统 | Windows 10 / 11，或 Apple 芯片 macOS 14+ |
| 运行时 | Node.js ≥ 20 与 npm |
| 大模型 | 任意 OpenAI 兼容 API key——推荐 DeepSeek（快、便宜、带前缀缓存） |
| 本地流式转录（可选） | Python 3.10/3.11 + `funasr` + `torch`；支持 CUDA、Apple MPS 或 CPU 回退 |
| 本地 Whisper（离线兜底） | `whisper-large-v3-turbo` ONNX 权重；Windows 用 DirectML，其他平台用 CPU |
| 云端转录 | 默认使用豆包输入法非官方免 Key 协议；豆包语音、阿里云百炼和 MiMo 官方服务需要各自的 API Key |

## 快速开始

```bash
git clone https://github.com/JWM0203/MeetingCopilot.git
cd MeetingCopilot
npm install        # postinstall 自动应用 patches/（transformers.js 补丁，勿删）
npm run build      # 构建 main + preload + renderer 到 out/
npm start          # 跨平台；Windows 也可使用 start.bat
```

首次使用：

1. 打开 **⚙ 设置** → 选 *DeepSeek* 预设 → 填入你的 API key → 保存。
2. 新安装默认使用豆包输入法非官方免 Key 协议；如需更换，可在设置中选择本地 FunASR、官方豆包语音或其他后端。本地 FunASR 需要一次性配置 Python 环境。
3. 在标题栏选择 **语音助手** 或 **会议助手**，再点 **开始监听/开始录制**。语音助手会自动回答所选麦克风中的话；会议助手只有被点名才自动播报，其余问题显示建议卡片。也可以随时点气泡上的 **⚡答**。
4. 点 **📄 / 📋** 导入你的简历和岗位 JD，回答会牢牢贴合你的真实经历。

默认存盘位置为 `~/Documents/MeetingCopilot Recordings/YYYY-MM-DD/时间_会话名/`。可在 **设置 → 音频输入** 同时启用系统声音、指定应用、麦克风或其他输入设备并分别标注；每个输入在 `audio/` 下生成独立 WAV。逐字稿与来源、暂停区间和音轨状态记录在 `transcript.jsonl`、`transcript.md`、`live.json` 和 `manifest.json`。

> 🇨🇳 国内 npm / Electron 下载慢时，在项目根目录建 `.npmrc`：
> `registry=https://registry.npmmirror.com` 和
> `electron_mirror=https://npmmirror.com/mirrors/electron/`。

## 分平台部署

音频采集方式、Python 环境、隐身行为和快捷键因系统而异——每个系统有自己目录下的专属指南：

| 平台 | 音频采集 | 隐身 | 指南 |
|---|---|---|---|
| 🪟 **Windows 10 / 11** | 系统回环——零配置 | 窗口对采集不可见 | **[docs/windows/SETUP.zh-CN.md](docs/windows/SETUP.zh-CN.md)** |
| 🍎 **macOS 14+（Apple 芯片）** | 原生全系统/单应用采集；BlackHole 回退 | 尽力而为（ScreenCaptureKit 可能捕获） | **[docs/macos/SETUP.zh-CN.md](docs/macos/SETUP.zh-CN.md)** |

## 转录后端

| 后端 | 延迟 | 费用 | 隐私 | 说明 |
|---|---|---|---|---|
| 本地 FunASR 流式 | ~1.2–1.8 s | 免费 | ✅ 完全本地 | `Fun-ASR-Nano`（中英双优+标点）或 `paraformer` 真流式（纯中文，字幕更跟手） |
| 本地 Whisper turbo | Windows 支持的 GPU 上约 2 s | 免费 | ✅ 完全本地 | Windows 用 DirectML；其他平台 CPU 回退 |
| **豆包输入法协议（非官方，默认）** | 实时流式 | 当前免 API Key | 云端 | 匿名设备注册 + 短期凭据；非官方、可能随时失效 |
| 豆包语音 2.0 | 实时逐字 | 按量 / 并发 | 云端 | 优化双向流式 + 二遍识别，兼顾实时字幕和最终准确率 |
| 阿里云 `fun-asr-realtime` | 最佳 | 按量 | 云端 | 逐字流式，服务端断句带标点 |
| MiMo 按段 | ~1 s/段 | 按量 | 云端 | 简单的按句云端转录 |

### 本地流式 FunASR

一次性配好 Python 环境后，应用会**自动拉起并回收**引擎（`tools/funasr_stream_server.py`，`ws://127.0.0.1:10097`）——在设置里选中预设即可。当前选中的模型首次运行时从 ModelScope 自动下载（paraformer 约 880 MB，Nano 约 1.7 GB）。`--device auto` 自动选择 CUDA / Apple MPS / CPU，失败自动退回 CPU。

- **Windows**（conda 环境，NVIDIA 显卡）：见 [docs/windows/SETUP.zh-CN.md](docs/windows/SETUP.zh-CN.md#本地流式-funasr)
- **macOS**（项目 `.venv`，Apple MPS）：见 [docs/macos/SETUP.zh-CN.md](docs/macos/SETUP.zh-CN.md#本地流式-funasr)

Python 装在别处时，设置环境变量 `MC_FUNASR_PYTHON` 指向完整路径即可。

### 本地 Whisper turbo

把 [`onnx-community/whisper-large-v3-turbo-ONNX`](https://huggingface.co/onnx-community/whisper-large-v3-turbo-ONNX) 放到 `<userData>/models/onnx-community/whisper-large-v3-turbo-ONNX/`——Windows 为 `%APPDATA%/MeetingCopilot/`，macOS 为 `~/Library/Application Support/MeetingCopilot/`（`encoder_model_fp16.onnx`、`decoder_model_merged_quantized.onnx` 及 config/tokenizer 等文件）。编码器在 Windows 走 DirectML，其他平台走 CPU。

### 云端

- **豆包输入法协议（非官方、免 API Key，默认）**：新安装默认使用；已有设置保持原选择。首次启用会模拟匿名设备注册，把短期凭据缓存到应用 `userData/doubao-ime/credentials.json`（目录权限 `0700`、文件权限 `0600`），然后通过豆包输入法的 WebSocket + Protobuf + Opus 云端链路转写。它不会调用已安装输入法 App 的本地 API；协议来自逆向分析和社区实现，不受官方支持，不保证长期免费、稳定或合规适用于生产，音频会发送到豆包云端。
- **豆包语音 2.0**：在设置中选择“豆包语音 2.0（双向流式优化版）”，填入新版火山引擎控制台生成的 API Key。预设地址为 `wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async`，小时版 Resource ID 为 `volc.seedasr.sauc.duration`；若购买的是并发版，改为 `volc.seedasr.sauc.concurrent`。协议与鉴权说明见[火山引擎官方文档](https://www.volcengine.com/docs/6561/1354869)。
- **阿里云百炼**：地址 `wss://dashscope.aliyuncs.com/api-ws/v1/inference`，模型 `fun-asr-realtime` 或 `paraformer-realtime-v2`。
- **MiMo**：`https://api.xiaomimimo.com/v1`，模型 `mimo-v2.5-asr`。

真实连通性诊断会复用构建后的流式 worker 和中英文夹具，输出脱敏后的错误分类、修复动作、首次 partial/final 以及尾字延迟；不会打印 API Key 或输入法凭据内容：

```bash
npm run build
MC_RT_KEY='<火山引擎 API Key>' npm run diagnose:asr:doubao:speech2
npm run diagnose:asr:doubao:ime
```

Speech 2.0 默认诊断小时版；并发版可加 `MC_RT_MODEL=volc.seedasr.sauc.concurrent`。输入法诊断默认复用 MeetingCopilot 的凭据缓存，也可通过 `MC_DOUBAO_IME_CREDENTIALS` 指定仅用于诊断的缓存路径。

![设置面板](docs/settings.png)

## 开发

```bash
npm test            # 单元测试（prompt 组装 / VAD / 持久化 / 文档解析 / 流式协议）
npm run typecheck   # 双 tsconfig（主进程 + 渲染层）
npm run dev         # vite HMR 开发模式
npm run smoke:asr:realtime    # 通用流式转录协议冒烟（需设 MC_RT_URL / MC_RT_KEY）
```

架构一句话：Electron 主进程负责窗口、IPC 与路由；ASR 和崩溃可恢复录音分别运行在独立 **utilityProcess** 中；React 渲染层负责左侧逐字稿与右侧回答。持久状态使用普通 JSON/归档文件，绝不用 DOM 存储。

## 隐私

- API key 使用 Electron `safeStorage`（Windows DPAPI / macOS Keychain）加密落盘，永远不进渲染进程。
- 设置、会话和资料位于 Electron 用户数据目录；录音与逐字稿默认位于 `~/Documents/MeetingCopilot Recordings/`（可在设置中更改）。无遥测、无账号、无自建服务器。
- 用本地转录后端时，音频不出你的电脑；大模型自带 key，转录文本只发给你自己配置的服务商。
- 录音前请确认已经获得必要的知情同意，并遵守所在地法律、会议规则和组织的数据保留政策。

## 免责声明

本工具面向个人学习与辅助用途。会议 / 面试中能否使用实时辅助，取决于你所在地的法律与对方的规则——使用本软件产生的一切后果由使用者自行承担。

## 协议

**[Apache License 2.0](LICENSE)**——在协议条款下可自由使用、修改、再分发，包括商业用途。
