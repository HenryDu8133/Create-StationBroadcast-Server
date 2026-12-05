# Create-StationBroadcast Server

[![CI](https://github.com/HenryDu8133/Create-StationBroadcast-Server/actions/workflows/ci.yml/badge.svg)](https://github.com/HenryDu8133/Create-StationBroadcast-Server/actions/workflows/ci.yml)

**简体中文** | [English](#english-documentation)

`Create-StationBroadcast`（Minecraft NeoForge 铁路广播模组）的**云端音频服务器**。
提供音频库清单同步、TTS 语音生成、车站 / 线路名称映射、模组上行信号（车站上报 / 广播触发）等能力，并内置一套 Web 管理页面。

> 本仓库**不包含任何音频素材**（`Audio/` 目录已被移除）。部署方需按下方《音频素材》自行制作 / 录制或通过 TTS 生成后再运行。

## 功能特性

- **音频库清单 API**：向模组下发音频清单（token / 路径 / 大小 / 哈希 / 下载地址）与版本号，支持 ETag 增量同步。
- **TTS 语音生成**：对接 fish.audio，可生成中文 / 日文语音；音色与 API Key 全部通过环境变量配置。
- **名称映射**：`StaNam.txt` / `LineNam.txt` 维护车站 / 线路中英文名，供模组同步。
- **模组上行信号**：接收模组上报的车站注册、心跳、离线、广播事件。
- **Web 管理台**：`public/` 下的页面用于管理音频、生成语音、编辑清单与临时广播。

## 目录结构

```
CloudServer/
├─ server.js            # 主服务（Express + WebSocket）
├─ public/              # Web 管理页面
├─ Audio/               # 音频库（需自行准备，见《音频素材》；仓库内不含）
├─ list.txt             # 站号 -> 音频文件清单
├─ StaNam.txt           # 车站名称映射
├─ LineNam.txt          # 线路名称映射
├─ ecosystem.config.js  # pm2 部署配置
└─ package.json
```

运行时会在本目录下自动创建 `tmp/`、`temp-broadcast/`、`public/uploads/`、`server-data.json`（均已 gitignore）。

## 环境要求

- Node.js 18+（推荐 20/22）
- 如需 TTS：一个 [fish.audio](https://fish.audio) API Key

## 快速开始

```bash
npm install
# 配置环境变量（见下表），至少提供 TTS 相关项才能使用语音生成
npm start            # 等价于 node server.js，默认监听 8999
```

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8999` | HTTP / WebSocket 监听端口 |
| `STABROADCAST_API_BASE` | 空 | 外部管理台地址（可选，留空则相关联动不可用） |
| `STABROADCAST_AUDIO_API_BASE` | 空 | 对模组下发的音频下载域名前缀；留空则清单返回相对地址 |
| `MOD_API_TOKEN` | 空 | 模组上行接口鉴权 Token，留空则不校验 |
| `MOD_NODE_TTL_MS` | `90000` | 模组节点离线判定时长（毫秒） |
| `MOD_TTS_TTL_MS` | `1800000` | 模组 TTS 临时文件存活时长（毫秒） |
| `FISH_API_KEY` | 空 | fish.audio API Key（TTS 必需） |
| `TTS_MODEL` | `s2.1-pro-free` | TTS 模型 |
| `ZH_REFERENCE_ID` | 空 | 中文音色 ID（TTS 必需） |
| `JA_REFERENCE_ID` / `EN_REFERENCE_ID` | 空 | 日文 / 英文音色 ID |
| `TTS_API_URL` | `https://api.fish.audio/v1/tts` | TTS 接口地址，可指向自建中转 |
| `TTS_USE_PROXY` | 随 `TTS_API_URL` | 是否经代理请求 TTS |
| `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 等 | 空 | 代理地址 |
| `TTS_REQUEST_TIMEOUT_MS` | `20000` | TTS 请求超时 |
| `TTS_MAX_ATTEMPTS` | `2` | TTS 最大重试次数 |
| `TTS_PROXY_CONNECT_TIMEOUT_MS` | `5000` | 代理连接超时 |

> 音色 ID（`reference_id`）与 API Key 不随仓库分发，需由部署方自行在 fish.audio 创建后通过环境变量提供。前端页面会通过 `GET /api/ui-config` 读取这些值，不会写死在代码里。

## 音频素材（部署前必读）

服务端以 **token = 文件名（去掉扩展名）** 识别音频。模组播报时按模板顺序请求一组 token，服务端把对应文件下发给客户端。**仓库内不含任何音频，请自行录制 / 制作，或通过 Web 管理台的 TTS 功能生成。**

**命名规则**

- 语言前缀：`ch-`（中文）、`ja-`（日文）、`en-`（英文）；共享提示音无前缀。
- 支持格式：`.wav` / `.mp3` / `.ogg` / `.flac` / `.m4a` / `.aac` / `.opus`（服务端会自动转码为 `.dfpwm` 供模组使用）。
- 文件名即 token，例如 `ja-nextsta.wav` 的 token 为 `ja-nextsta`。

**目录职责**

| 目录 | 内容 |
| --- | --- |
| `Audio/beep/` | 共享提示音（无语言前缀，如 `ksts`、`fc1`、`doorwarn`、`lsts`） |
| `Audio/voice/` | 语言前缀语音片段（`ch-` / `ja-`，如 `ja-nextsta`、`ch-delay1`） |
| `Audio/station/` | 车站名音频（如 `ch-北京南` / `ja-北京南`） |
| `Audio/line/` | 线路名音频（如 `ch-line1` / `ja-line1`） |
| `Audio/Train/` | 车次名音频（如 `ch-G1234` / `ja-G1234`） |
| `Audio/music/` | 背景音乐（自行上传） |
| `Audio/presets/` | 音乐预设 |

### ① 共享提示音（无语言前缀，放 `Audio/beep/`）

| token | 用途 |
| --- | --- |
| `ksts` | 进站 / 到站提示钟声（各播报开头 stinger） |
| `fc1` | 发车提示音 |
| `doorwarn` | 关门提示音 |
| `lsts` | 临时广播默认开头音（`/api/temp-broadcast` 的 `prefixName` 默认值） |

### ② 固定语音片段（每个 token 需 `ch-` / `ja-` 各一份，放 `Audio/voice/`）

| token | 用途 |
| --- | --- |
| `jz1` `jz2` `jz3` `jz4` | 进站引导语句的连接片段（approaching） |
| `clc` | 列车信息引导片段（车次播报衔接语） |
| `zt` | 到站 / 终到提示片段 |
| `to` | "开往 / 前往" 引导片段 |
| `nextsta` | "下一站" 引导片段 |
| `warn` | 播报收尾提示片段 |
| `fc1` `fc2` `fc3` `fc4` | 发车引导语句片段（departure） |
| `doorwarn` | 关门提示（语言版本） |
| `delay1` `delay2` `delay3` `delay4` | 延误播报片段 |
| `cancel1` `cancel2` | 列车取消 / 停运播报片段 |

> 例如需要准备 `ja-jz1.wav` … `ja-jz4.wav`、`ch-jz1.wav` … `ch-jz4.wav`，其余同理。

### ③ 延误原因 token（每个需 `ch-` / `ja-` 各一份，放 `Audio/voice/`）

模组把列车的延误原因 ID 映射为下列 token，缺失时回退到 `default_delay`。

| token | 触发原因（模组内 ID） |
| --- | --- |
| `default_delay` | 默认 / 未匹配到的延误原因（回退） |
| `prev` | 上一趟列车所致（`previous_journey`） |
| `delaytrain` | 前方列车（`train_ahead`） |
| `prio` | 其他优先列车（`priority_other_train`） |
| `signal` | 信号故障（`signal_malfunction`） |
| `track` | 轨道故障（`broken_track`） |
| `staff` | 人员不足（`staff_shortage`） |
| `ops` | 调度受限 / 站台占用（`no_route`、`platform_occupied`） |
| `oos` | 停运 / 暂停（`cancelled`、`schedule_paused`） |
| `stalled` | 中途停摆 |
| `extended_stop` | 延长停站 |
| `derailed` | 脱轨 |
| `special` | 其他特殊原因（自定义） |

### ④ 附加事件 token（每个需 `ch-` / `ja-` 各一份，放 `Audio/voice/`）

| token | 用途 |
| --- | --- |
| `schwait1` | 时刻表等待（schedule_wait） |
| `schdone1` `schdone2` | 时刻表完成（schedule_complete） |
| `blocked1` | 线路封闭 / 止步（end_of_tracks） |
| `observer` | 观察员 / 巡视提示（track_observer） |
| `msg` | 时刻表消息（schedule_message） |

### ⑤ 动态 token（按实际内容命名，通常由管理台 TTS 生成）

| 形态 | 说明 | 目录 |
| --- | --- | --- |
| `<lang>-<数字>` | 站台号，如 `ch-4` / `ja-4` | `Audio/voice/` |
| `<lang>-<车站名>` | 车站 / 终点 / 下一站，如 `ch-北京南` | `Audio/station/` |
| `<lang>-<线路名>` | 线路，如 `ch-line1` | `Audio/line/` |
| `<lang>-<车次名>` | 车次，如 `ch-G1234` | `Audio/Train/` |
| `<lang>-<数字>min` | 延误分钟，如 `ja-5min`（中文为 `ch-5`） | `Audio/voice/` |
| `<lang>-status-<文本>` / `<lang>-waypoint-<文本>` | 自定义文本 / 道岔 | `Audio/voice/` |

> 站台号、车站名、线路名、车次名等随玩家存档变化的内容，建议通过 Web 管理台（`public/generator.html`）的 TTS 功能批量生成，无需手工录制。

## 主要 API

模组对接：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/mod/audio-index` | 音频库清单（token / URL / hash / 分类 / 版本） |
| GET | `/api/mod/name-map` | 车站 / 线路中英文名映射 |
| POST | `/api/mod/station-report` | 车站注册 / 心跳上报 |
| POST | `/api/mod/station-offline` | 车站离线 |
| POST | `/api/mod/train-report` | 上报车次，触发缺失车次语音生成 |
| POST | `/api/mod/event` | 广播触发事件 |
| POST | `/api/mod/tts` | 模组侧 TTS 请求 |

管理 / 前端：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/ui-config` | 前端读取 TTS 模型 / 音色 ID |
| GET | `/api/files` | 音频文件清单 |
| GET/POST | `/api/files/content` | 读写 `list.txt` / `StaNam.txt` / `LineNam.txt` |
| GET | `/api/names` | 名称映射查询 |
| POST | `/api/tts/generate` | 生成 TTS 语音 |
| POST | `/api/upload/*` | 上传各类音频 |
| GET | `/media/audio/*` | 音频文件访问 |

## 部署（pm2）

```bash
npm install -g pm2
pm2 start ecosystem.config.js
```

## 持续集成

仓库内置 GitHub Actions 冒烟测试（[`.github/workflows/ci.yml`](./.github/workflows/ci.yml)）：在 `main` 分支的 push 与 PR 上自动执行 `npm install`、启动服务，并校验管理台页面、共享静态资源与主要 API 均可正常访问。可在本地复现相同流程：

```bash
npm install
PORT=8999 node server.js &
curl -sf http://127.0.0.1:8999/api/ui-config
```

## 许可

[MIT](./LICENSE)

---

# English Documentation

[简体中文](#create-stationbroadcast-server) | **English**

The **cloud audio server** for the `Create-StationBroadcast` Minecraft NeoForge mod. It provides audio-library manifest sync, TTS voice generation, station/line name mapping, mod uplink signals (station report / broadcast trigger), and a built-in web admin UI.

> This repository ships **no audio assets** (the `Audio/` directory has been removed). Deployers must prepare or generate the audio described in **Audio Assets** below before running.

## Features

- **Audio index API**: serves the mod an audio manifest (token / path / size / hash / download URL) with a version, supporting ETag incremental sync.
- **TTS generation**: integrates with fish.audio to generate Chinese/Japanese speech; voice and API key are fully environment-configured.
- **Name mapping**: `StaNam.txt` / `LineNam.txt` hold station/line names for the mod to sync.
- **Mod uplink signals**: receives station registration, heartbeat, offline and broadcast events.
- **Web admin UI**: pages under `public/` manage audio, generate speech, edit manifests and compose temporary broadcasts.

## Directory Layout

```
CloudServer/
├─ server.js            # Main service (Express + WebSocket)
├─ public/              # Web admin pages
├─ Audio/               # Audio library (you must provide it; not shipped, see "Audio Assets")
├─ list.txt             # Station code -> audio file manifest
├─ StaNam.txt           # Station name mapping
├─ LineNam.txt          # Line name mapping
├─ ecosystem.config.js  # pm2 deployment config
└─ package.json
```

At runtime the server creates `tmp/`, `temp-broadcast/`, `public/uploads/` and `server-data.json` in this directory (all gitignored).

## Requirements

- Node.js 18+ (20/22 recommended)
- A [fish.audio](https://fish.audio) API key if you need TTS

## Quick Start

```bash
npm install
# Configure the env vars below; at least the TTS ones are needed for speech generation
npm start            # same as `node server.js`, listens on 8999 by default
```

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8999` | HTTP / WebSocket port |
| `STABROADCAST_API_BASE` | empty | External admin base URL (optional) |
| `STABROADCAST_AUDIO_API_BASE` | empty | URL prefix for audio downloads; empty returns relative URLs |
| `MOD_API_TOKEN` | empty | Auth token for mod uplink endpoints; empty disables the check |
| `MOD_NODE_TTL_MS` | `90000` | Mod node offline timeout (ms) |
| `MOD_TTS_TTL_MS` | `1800000` | TTL of mod TTS temp files (ms) |
| `FISH_API_KEY` | empty | fish.audio API key (required for TTS) |
| `TTS_MODEL` | `s2.1-pro-free` | TTS model |
| `ZH_REFERENCE_ID` | empty | Chinese voice ID (required for TTS) |
| `JA_REFERENCE_ID` / `EN_REFERENCE_ID` | empty | Japanese / English voice IDs |
| `TTS_API_URL` | `https://api.fish.audio/v1/tts` | TTS endpoint (can point to a proxy) |
| `TTS_USE_PROXY` | derived from `TTS_API_URL` | Whether to use a proxy for TTS |
| `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` etc. | empty | Proxy address |
| `TTS_REQUEST_TIMEOUT_MS` | `20000` | TTS request timeout |
| `TTS_MAX_ATTEMPTS` | `2` | Max TTS retries |
| `TTS_PROXY_CONNECT_TIMEOUT_MS` | `5000` | Proxy connect timeout |

> Voice IDs (`reference_id`) and the API key are not distributed with the repo. Create them on fish.audio and provide them via environment variables. The front-end reads them through `GET /api/ui-config`; they are never hard-coded.

## Audio Assets (read before deploying)

The server identifies audio by **token = file name without extension**. During an announcement the mod requests a sequence of tokens, and the server serves the matching files. **No audio is bundled — record/produce it yourself, or generate it via the Web UI's TTS feature.**

**Naming rules**

- Language prefix: `ch-` (Chinese), `ja-` (Japanese), `en-` (English); shared beeps have no prefix.
- Supported formats: `.wav` / `.mp3` / `.ogg` / `.flac` / `.m4a` / `.aac` / `.opus` (the server transcodes to `.dfpwm` for the mod).
- The file name is the token, e.g. `ja-nextsta.wav` has token `ja-nextsta`.

**Directory responsibilities**

| Directory | Content |
| --- | --- |
| `Audio/beep/` | Shared beeps (no prefix, e.g. `ksts`, `fc1`, `doorwarn`, `lsts`) |
| `Audio/voice/` | Language-prefixed voice clips (`ch-` / `ja-`, e.g. `ja-nextsta`, `ch-delay1`) |
| `Audio/station/` | Station name audio (e.g. `ch-Beijing-South`) |
| `Audio/line/` | Line name audio (e.g. `ch-line1`) |
| `Audio/Train/` | Train name audio (e.g. `ch-G1234`) |
| `Audio/music/` | Background music (upload your own) |
| `Audio/presets/` | Music presets |

### 1. Shared beeps (no prefix, `Audio/beep/`)

| Token | Purpose |
| --- | --- |
| `ksts` | Approach/arrival chime (leading stinger of announcements) |
| `fc1` | Departure stinger |
| `doorwarn` | Door-closing warning |
| `lsts` | Default leading stinger for temporary broadcasts (default `prefixName` of `/api/temp-broadcast`) |

### 2. Fixed voice clips (provide both `ch-` and `ja-`, `Audio/voice/`)

| Token | Purpose |
| --- | --- |
| `jz1` `jz2` `jz3` `jz4` | Connector phrases for the approaching announcement |
| `clc` | Train-info connector phrase |
| `zt` | Arrival / terminal phrase |
| `to` | "to / bound for" phrase |
| `nextsta` | "next station" phrase |
| `warn` | Closing prompt phrase |
| `fc1` `fc2` `fc3` `fc4` | Departure announcement phrases |
| `doorwarn` | Door-closing prompt (language version) |
| `delay1` `delay2` `delay3` `delay4` | Delay announcement phrases |
| `cancel1` `cancel2` | Cancellation / suspension announcement phrases |

> For example, provide `ja-jz1.wav` … `ja-jz4.wav` and `ch-jz1.wav` … `ch-jz4.wav`; likewise for the rest.

### 3. Delay-reason tokens (provide both `ch-` and `ja-`, `Audio/voice/`)

The mod maps a train's delay cause ID to these tokens, falling back to `default_delay` when missing.

| Token | Cause (mod ID) |
| --- | --- |
| `default_delay` | Default / unmatched cause (fallback) |
| `prev` | Previous journey (`previous_journey`) |
| `delaytrain` | Train ahead (`train_ahead`) |
| `prio` | Other priority train (`priority_other_train`) |
| `signal` | Signal malfunction (`signal_malfunction`) |
| `track` | Broken track (`broken_track`) |
| `staff` | Staff shortage (`staff_shortage`) |
| `ops` | No route / platform occupied (`no_route`, `platform_occupied`) |
| `oos` | Cancelled / paused (`cancelled`, `schedule_paused`) |
| `stalled` | Stalled mid-route |
| `extended_stop` | Extended stop |
| `derailed` | Derailed |
| `special` | Other special cause (custom) |

### 4. Extra event tokens (provide both `ch-` and `ja-`, `Audio/voice/`)

| Token | Purpose |
| --- | --- |
| `schwait1` | Schedule wait |
| `schdone1` `schdone2` | Schedule complete |
| `blocked1` | End of tracks / blocked |
| `observer` | Track observer |
| `msg` | Schedule message |

### 5. Dynamic tokens (named by content, usually generated via the Web UI TTS)

| Form | Description | Directory |
| --- | --- | --- |
| `<lang>-<number>` | Platform number, e.g. `ch-4` / `ja-4` | `Audio/voice/` |
| `<lang>-<station>` | Station / terminal / next station, e.g. `ch-Beijing-South` | `Audio/station/` |
| `<lang>-<line>` | Line, e.g. `ch-line1` | `Audio/line/` |
| `<lang>-<train>` | Train name, e.g. `ch-G1234` | `Audio/Train/` |
| `<lang>-<number>min` | Delay minutes, e.g. `ja-5min` (`ch-5` in Chinese) | `Audio/voice/` |
| `<lang>-status-<text>` / `<lang>-waypoint-<text>` | Custom text / waypoint | `Audio/voice/` |

> Content that changes with the save (platform numbers, station/line/train names) is best generated in bulk via the TTS feature of the Web UI (`public/generator.html`) rather than recorded by hand.

## Main API

Mod-facing:

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/mod/audio-index` | Audio manifest (token / URL / hash / category / version) |
| GET | `/api/mod/name-map` | Station/line name mapping |
| POST | `/api/mod/station-report` | Station registration / heartbeat |
| POST | `/api/mod/station-offline` | Station offline |
| POST | `/api/mod/train-report` | Report a train, triggering generation of missing train voice |
| POST | `/api/mod/event` | Broadcast trigger event |
| POST | `/api/mod/tts` | Mod-side TTS request |

Admin / front-end:

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/ui-config` | Front-end reads TTS model / voice IDs |
| GET | `/api/files` | Audio file manifest |
| GET/POST | `/api/files/content` | Read/write `list.txt` / `StaNam.txt` / `LineNam.txt` |
| GET | `/api/names` | Name mapping lookup |
| POST | `/api/tts/generate` | Generate TTS speech |
| POST | `/api/upload/*` | Upload audio |
| GET | `/media/audio/*` | Audio file access |

## Deployment (pm2)

```bash
npm install -g pm2
pm2 start ecosystem.config.js
```

## Continuous Integration

The repo ships a GitHub Actions smoke test ([`.github/workflows/ci.yml`](./.github/workflows/ci.yml)): on every push / PR to `main` it runs `npm install`, starts the server, and verifies the admin pages, shared static assets and main API endpoints are reachable. Reproduce it locally with:

```bash
npm install
PORT=8999 node server.js &
curl -sf http://127.0.0.1:8999/api/ui-config
```

## License

[MIT](./LICENSE)
