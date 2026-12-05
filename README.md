# Create-StationBroadcast Server

`Create-StationBroadcast`（Minecraft NeoForge 铁路广播模组）的**云端音频服务器**。
提供音频库清单同步、TTS 语音生成、车站 / 线路名称映射、模组上行信号（车站上报 / 广播触发）等能力，并内置一套 Web 管理页面。

## 功能特性

- **音频库清单 API**：向模组下发音频清单（token / 路径 / 大小 / 哈希 / 下载地址）与版本号，支持 ETag 增量同步。
- **TTS 语音生成**：对接 fish.audio，可生成中文 / 日文语音；音色与 API Key 全部通过环境变量配置。
- **名称映射**：`StaNam.txt` / `LineNam.txt` 维护车站 / 线路中英文名，供模组同步。
- **模组上行信号**：接收模组上报的车站注册、心跳、离线、广播事件。
- **Web 管理台**：`/public` 下的页面用于管理音频、生成语音、编辑清单与临时广播。

## 目录结构

```
CloudServer/
├─ server.js            # 主服务（Express + WebSocket）
├─ public/              # Web 管理页面
├─ Audio/               # 音频库（voice / beep / presets / music / line / station / Train）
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

## 许可

[MIT](./LICENSE)
