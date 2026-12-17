# plugscape-plugin-hgmj

红果漫剧的 [Plugscape](https://github.com/muedsa/plugscape) 视频源插件。

## 已实现能力

- **首页**：「热播漫剧」「最新漫剧」两个栏目并行加载，单栏失败不丢另一栏。
- **订阅渠道**：`hot`、`latest` 分别对应首页两个栏目，共用请求缓存。
- **目录**：读取上游 selector 动态生成筛选组；除 `genre` 外的筛选值都会透传到 `select_items`，包括接口新增的画风、类型、状态等维度。分页基于 20 条一页的偏移游标。
- **搜索**：App 搜索 tab（`tab_type=19`），每页最多 20 条；游标按关键词和下一页页码保存到宿主存储，30 分钟过期、最多 30 条。首页第一次搜索需要时会注册匿名播放设备。
- **详情**：按照源脚本的 host/body 兜底顺序获取详情，合并多体裁的响应结构，提取并按 `vid_index` 排序 `vid`，返回剧集元信息和分集。首页/目录列表缓存 30 秒、selector 10 分钟、详情 5 分钟，失败不缓存。
- **取流与 CENC**：`resolvePlay()` 走 v5 三条路径 → legacy 两个 host → `fallback_api`。用 `spade_a` 推导 CENC 内容密钥；加密的 spade URL 交给宿主原生 SHA-512 与 AES-CBC 解密。返回的每个地址都带自己的 `drm: { type: "clearkey", keys: [{ key }] }`，并附带其他清晰度作为 `alternatives`。
- **清晰度设置**：`quality` 可选择自动（按源脚本的编码/清晰度逻辑）或 1080/720/540/480/360；未命中时选择距离最近的一档。设置实现见 `src/config.ts`。
- **静态弹幕**：`getDanmaku(episode)` 按 `seriesId/vid` 拉取评论列表，最多 16 个窗口、400 条；按时间和文本去重并排序，时间使用毫秒，白色 `0xffffff`。结果缓存 5 分钟并合并并发请求；首窗失败可重试，后续窗口失败保留已取部分。
- **调试设置**：`debugPlayback` 默认关闭；开启后 `resolvePlay()` 会额外打印完整的返回值（含 CENC 内容密钥），用于临时排查。
- **暂未实现**：`related`（源脚本本身返回空）。

## 目录

```text
src/index.ts                 插件入口与能力装配
src/home.ts                  首页、渠道
src/catalog.ts               目录配置、筛选与分页
src/search.ts                搜索入口
src/detail.ts                详情映射
src/playback.ts              resolvePlay 与 PlaybackDescriptor / ClearKey 映射
src/danmaku.ts               静态弹幕入口、缓存与并发合并
src/client.ts                通用 App 签名 POST
src/config.ts                quality / debugPlayback 设置读取
src/device.ts                通用设备号、匿名播放设备注册与 Cookie
src/http.ts                  宿主 HTTP/JSON 包装与错误归类
src/mappers.ts               卡片、详情、封面等字段归一化
src/cache.ts                 会话内请求缓存与并发合并
src/media.ts                 video_list 解析、spade URL/密钥推导与清晰度选择
src/api/                     目录、搜索、详情、取流模型与评论接口的请求和响应解析
src/protocol/                签名、SM3/MD5、AesV3/v5、protobuf、Argus/Ladon 与请求头
scripts/build.mjs            esbuild 单文件构建
scripts/package.mjs          生成可安装 ZIP
test/                        协议黄金向量、MockHost 集成、可选线上冒烟
```

## 开发

需要 Node.js 24+ 与 pnpm 12.29.0。

```sh
pnpm install
pnpm run typecheck
pnpm test
pnpm run build      # 生成 dist/main.js 与 dist/plugin.json
pnpm run package    # 生成 dist/plugscape-plugin-hgmj-1.0.0.zip
pnpm run check      # typecheck + test + build
pnpm run lint:check
```

`@plugscape/sdk` 与 `@plugscape/testing` 来自 GitHub Packages，首次安装需要拥有 `read:packages` 权限的 `NODE_AUTH_TOKEN`。仓库里的 `.npmrc` 只声明了 `@muedsa` 的 registry；请把 `//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}` 放进用户级 `.npmrc`，或通过环境变量提供令牌。

线上冒烟测试默认跳过。需要确认当前上游接口可用时再开启（会真实请求 hgmj 的 App API，并注册匿名播放设备）：

```sh
HGMJ_LIVE=1 pnpm test
```

PowerShell 可用 `$env:HGMJ_LIVE = "1"; pnpm test`。线上测试还会调用 `resolvePlay` 和 `getDanmaku`，检查 CENC 密钥、备用地址和弹幕结构；它只断言结构与存在性，不把当前视频标题、数量或封面写入固定断言。

## 安装

1. 执行 `pnpm run package`。
2. 在 Plugscape 打开「插件源 → 安装插件」，选择 `dist/plugscape-plugin-hgmj-1.0.0.zip`。
3. 安装后可使用插件首页、订阅渠道、目录、搜索、详情、取流（需要宿主支持 SDK 3.6.0 的 ClearKey）与静态弹幕。
