# macOS 部署指南

[English](SETUP.md) · [Windows 指南](../windows/SETUP.zh-CN.md)

macOS 版保留了完整链路——流式转录、提词式回答、简历/JD 贴合——并提供三种「对方」音频来源：

1. **系统声音（全部）**：采集当前 Mac 的整个系统混音，来源统一显示为「系统音频」。
2. **仅采集指定应用**：标题栏列出可采集的运行中应用，由本机 ScreenCaptureKit 按 bundle id 隔离；转录显示 Chrome、QQ、Zoom 等应用名。隔离粒度是应用，不是浏览器标签页。
3. **普通/虚拟输入**：选择 BlackHole 等输入设备作为兼容回退。

隐身仍是尽力而为：新版 ScreenCaptureKit 客户端可能捕获窗口，macOS 上无法保证完全隐身。

工程细节见 [移植 SDD](macos-port-sdd.md)。

## 环境要求

| 组件 | 要求 |
|---|---|
| 操作系统 | Apple 芯片 macOS 14+ |
| 运行时 | Node.js ≥ 20 与 npm |
| 大模型 | 任意 OpenAI 兼容 API key——推荐 DeepSeek |
| 本地流式转录（默认） | 项目 `.venv` 里的 Python 3.10/3.11；Apple MPS，自动 CPU 回退 |
| 系统声音采集 | 内置全系统与单应用采集；[BlackHole](https://github.com/ExistentialAudio/BlackHole) 为可选回退 |
| 云端转录（可选） | 阿里云百炼（DashScope）key，或 MiMo key |

## 安装与启动

```bash
git clone https://github.com/JWM0203/MeetingCopilot.git
cd MeetingCopilot
npm install        # postinstall 自动应用 patches/（transformers.js 补丁，勿删）
npm run build
npm start
```

## 音频：选择全部系统声音或指定应用

在标题栏的音频来源下拉框中：

1. 选 **系统声音（全部）**，会采集所有应用发出的声音，不猜测具体来源。
2. 在 **仅采集指定应用** 下选择 Chrome、QQ、Zoom 等运行中的应用，只采集该应用的音频，并用稳定的 bundle id 绑定来源标签。
3. 应用启动后再打开下拉框即可刷新列表；没有可采集音频的应用不会产生转写。

首次使用需要允许 MeetingCopilot 录制系统音频。采集、应用识别和 PCM 分帧均在本机完成；最终文本是否上传取决于你选择的 ASR 后端。

如果系统版本或特定应用不兼容，可使用 BlackHole 回退：

1. **安装 BlackHole**（2 声道版即可）：
   ```bash
   brew install blackhole-2ch
   ```
2. **创建多输出设备**，保证你自己还能听到会议声音：打开**音频 MIDI 设置** → `+` → *创建多输出设备* → 同时勾选你的扬声器/耳机**和** BlackHole 2ch。
3. **把系统输出指向它**：系统设置 → 声音 → 输出 → 选择该多输出设备。此后声音照常从扬声器播放，同时镜像进 BlackHole。
4. **在 MeetingCopilot 里添加 BlackHole**：打开 **设置 → 音频输入**，添加“输入设备”并选择 *BlackHole 2ch*，再点击顶栏红色录音按钮（首次需授权麦克风）。

“输入设备”关闭回声消除/降噪/自动增益，虚拟设备的 PCM 原样进入转录；本地麦克风作为另一个可配置输入保留正常语音处理，默认标注为“我”。

## 本地流式 FunASR（默认转录后端）

Apple 芯片上已验证的项目内环境：

```bash
# 在仓库根目录执行
python3.11 -m venv .venv
.venv/bin/pip install -r requirements-funasr.txt
npm start
```

应用会自动发现 `.venv`（查找顺序：环境变量 `MC_FUNASR_PYTHON` → 项目 `.venv/bin/python` → `python3` → `python`）。`--device auto` 依次尝试 CUDA、Apple MPS、CPU；加速器初始化失败自动退回 CPU。应用只加载当前选中的一个 FunASR 模型，控制 8 GB 机型的内存占用——切换模型会重启引擎（60–90 秒）。选中的模型首次运行时从 ModelScope 自动下载（paraformer 约 880 MB，Nano 约 1.7 GB）。

## 隐身限制

「隐身」开关仍会应用 Electron 内容保护，旧式采集 API 会遵守；但基于新版 **ScreenCaptureKit** 的应用可能仍能捕获窗口——macOS 上请把隐身当作尽力而为。全局快捷键默认 **Command+B**（隐藏/呼出）、**Command+Shift+S**（框选截图问答）。

## 数据位置

- 设置 / 会话 / 资料：`~/Library/Application Support/MeetingCopilot/`（纯 JSON）
- API key：经 macOS 钥匙串（`safeStorage`）加密落盘
- 录音 / 逐字稿：默认 `~/Documents/MeetingCopilot Recordings/`，可在「设置 → 存盘」更改

点击红色录音按钮后，默认同时采集标注为“对方”的系统声音和标注为“我”的本地麦克风；每个启用输入在 `audio/` 下拥有独立 WAV，并实时追加 `transcript.jsonl`、`transcript.md` 和 `live.json`。拒绝某一路权限时其他输入继续工作，状态栏和 manifest 会明确提示降级。录音前请获得必要的知情同意，并遵守所在地法律、会议规则和组织的数据保留政策。
