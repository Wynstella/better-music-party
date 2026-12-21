# Better Music Party · 更好的一起听

**beta3.0** · 和朋友在同一段旋律里相遇。

基于 [EveElseIf/MusicParty](https://github.com/EveElseIf/MusicParty) 改进的多人同步听歌项目。房主在 Windows 上运行音乐房间，朋友通过浏览器加入，一起点歌、聊天、点赞。

## Beta 3.0 · 我的音乐档案

点击右上角头像，查看一起听报告、听歌日历和音乐画像。旧版累计时长保留，新增曲目明细从升级后开始记录。报告支持三种样式和长图导出。

网易云数据按栏目授权，支持仅本地模式。授权请求经过房间服务器，请只在信任的房间登录。共同偏好需要双方同意。[详细说明](docs/beta-3.0.md) · [更新记录](CHANGELOG.md)

## 功能

- **一起听**：统一播放进度，浏览搜索、歌单、歌手和专辑时持续播放，断线后重新同步。
- **搜索点歌**：网易云搜索、歌手热门歌曲、最近专辑、专辑内点歌；列表滚动加载，待播支持置顶和删除。
- **播放器**：封面、实时歌词、沉浸视图和进度同步。音质由每个人独立选择，默认请求无损，实际音质取决于账号和歌曲权限。
- **本地音频输出**：网页可连接 Windows 音频助手，用 mpv 选择 USB DAC、WASAPI 独占/共享和个人音量；缺少 mpv 时自动下载并校验便携版。[使用与构建说明](docs/audio-output.md)。
- **个人账号**：访客扫码登录自己的网易云后，可以收藏当前歌曲、关注歌手、读取歌单。公开账号绑定仅用于浏览歌单。
- **互动**：拇指点赞、红色实心收藏心形；聊天区用小字号同步显示加入、为具体歌曲点赞和加红心的动态。
- **启动器**：启动和停止本机服务、加密保存房主 Cookie、打开 SakuraFrp、复制邀请链接。
- **自适应界面**：支持电脑和手机，账号和偏好集中在设置窗口。

## 下载并运行（Windows x64）

Beta 3.0 可按下文从源码运行。[Releases](https://github.com/Wynstella/better-music-party/releases) 中的 Windows 预编译包请以实际标注的版本为准。下载后完整解压。

1. 双击 `BetterMusicParty.exe`，保留旁边的 `backend`、`web`、`netease`、`runtime` 和 `MusicFlow` 文件夹。
2. 首次运行在启动器内输入房主网易云 Cookie，点击「启动音乐房间」。有效期间无需反复输入。
3. 浏览器打开 [http://127.0.0.1:5000](http://127.0.0.1:5000)。首次听歌可能需要点击播放。
4. 访客可在「账号与设置」中修改昵称、扫码登录各自的网易云账号。

下载包包含 Node.js 和 .NET 运行环境，无需安装开发工具。仍需联网获取网易云的歌曲、封面及账号信息。其他系统请使用源码；本次只提供 Windows x64 二进制包。

### 外网一起听

SakuraFrp 或其他反向代理的隧道目标设为 **`127.0.0.1:5000`**。3001 是内部网页服务，3002 是网易云 API，分享入口请指向 5000。

HTTPS 的证书、域名和穿透节点由隧道服务提供。SakuraFrp 配置见 [自动 HTTPS 文档](https://doc.natfrp.com/frpc/auto-https.html)。在启动器填入实际公网地址后，复制链接邀请朋友。

本版本使用 SignalR 长轮询，不要求隧道支持 WebSocket。当前是单房间设计，访客可以点歌、切歌、调整进度及管理待播队列；需要限制访客时，可在代理或隧道入口设置访问控制。

### 登录保存

- 房主 Cookie 在 `%LOCALAPPDATA%\MusicPartyLauncher\owner-cookie.bin` 中使用 Windows DPAPI 加密保存。
- 访客授权加密保存在 `%LOCALAPPDATA%\MusicParty`；其中 `keys` 和 `users.dat` 属于私密运行数据。
- 应用保存登录，但网易云仍可使会话失效；届时重新登录即可。
- 关注和红心属于操作访客的账号，房间音源使用房主账号的权限。
- Cookie、运行数据及带凭据的配置不应提交到 GitHub。

### 从旧版升级

- 同时升级前端与后端。升级完成后，请刷新已经打开的房间页面，以使用新的播放和队列协议。
- 房主需要在浏览器的「账号与设置」中，使用房间配置的房主网易云账号扫码登录，才能暂停或恢复全房间播放以及下载歌曲。此前通过公开账号 ID 绑定的房主也需要扫码验证。原有公开绑定仍可用于浏览歌单。
- 待播队列最多容纳 100 首，房间同时最多处理 8 个歌曲信息查询。每分钟每位访客最多提交 100 次查询，全房间合计最多 150 次。遇到队列满或查询限额时，页面会提示原因，可在有名额后重试。

## 从源码运行

需要 Windows、Node.js 22.13 或更高版本、pnpm 11.21.0 和当前修补版本的 .NET 10 SDK。网页使用 Next.js 16，CI 和容器使用 Node.js 24 LTS。

```powershell
npm install -g pnpm@11.21.0
cd music-party
pnpm install --frozen-lockfile
pnpm build
cd ..
dotnet build MusicParty/MusicParty.csproj -c Release
dotnet publish MusicPartyLauncher/MusicPartyLauncher.csproj -c Release -r win-x64 --self-contained true -o MusicPartyLauncher/publish
.\MusicPartyLauncher\publish\MusicPartyLauncher.exe
```

源码启动器、Docker 和 Windows 发布包共享 `scripts/netease-provider` 的依赖锁，统一使用 `NeteaseCloudMusicApi@4.34.1`。源码启动器会在首次运行或依赖锁变更时安装依赖。启动器会检查端口占用和网页构建资源。请在房间关闭后再覆盖 `.next` 目录。

### 构建 Windows 发布包

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-release.ps1
```

打包前请用 `-MusicFlowPublishPath` 指定干净的 MusicFlow 发布目录，不要包含个人配置或下载记录。脚本在独立目录构建，输出 ZIP 和 SHA-256 校验文件到 `artifacts`。发布包包含 Next.js standalone 网页、独立运行的 .NET 10 后端和启动器。Windows x64 自包含的后端、启动器和音频助手至少使用 .NET 10.0.16。SDK 默认运行时低于这个版本时，构建会自动从 NuGet 恢复 10.0.16。构建需要联网恢复依赖，并下载当前 Node.js 版本对应的许可证。

### Docker Compose

默认启用网易云。先在 shell 环境中设置房主的 `MUSICPARTY_NETEASE_COOKIE`，或把它放在本地 `.env` 中，然后构建并启动当前仓库的容器。启动后使用 `http://127.0.0.1:2706`。

```sh
docker compose up --build -d
```

QQ 音乐和哔哩哔哩均需显式启用。配置所需环境变量后，将对应的配置文件加到 Compose 命令中。两份配置可同时使用。

| 可选来源 | 环境变量 | 添加到 Compose 命令 |
| --- | --- | --- |
| QQ 音乐 | `MUSICPARTY_QQ_COOKIE` | `-f docker-compose.qq.yml` |
| 哔哩哔哩 | `MUSICPARTY_BILIBILI_SESSDATA`（仅值） | `-f docker-compose.bilibili.yml` |

```sh
docker compose -f docker-compose.yml -f docker-compose.qq.yml up --build -d
```

使用相同的 `-f` 参数运行 `docker compose config --quiet` 可检查配置并避免输出已解析的凭据。Compose 校验必填变量，后端启动时检查输入格式并验证已启用的账号。

## 开发结构

| 目录 | 用途 |
| --- | --- |
| `music-party` | Next.js / React / Chakra UI 前端 |
| `MusicParty` | ASP.NET Core API、SignalR、队列和聊天动态 |
| `MusicPartyLauncher` | Windows 启动器 |
| `MusicParty.Audio` | 访客本地音频助手、mpv 安装和 WASAPI 输出 |
| `NeteaseCloudMusicApi` | 网易云适配层 |
| `MusicApiContract` | 音乐接口和数据模型 |
| `QQMusicApi`、`BilibiliApi` | 原项目保留的适配器，启动器默认关闭 |
| `scripts` | 发布构建脚本 |

此 beta 以网易云和 Windows 为主要使用场景。使用 Docker 时，音频助手仍需在访客自己的 Windows 电脑上运行。

## 来源与依赖

基于 [EveElseIf/MusicParty](https://github.com/EveElseIf/MusicParty) 的 `a6e1634` 版本继续开发，保留原项目历史及作者署名。音乐信息通过 [NeteaseCloudMusicApi](https://github.com/Binaryify/NeteaseCloudMusicApi) 获取。感谢原作者和依赖维护者。

本仓库没有为原项目代码重新声明许可证。第三方组件遵循各自许可证，下载包保留其许可文件。项目不提供音乐文件，可播放性和音质由音乐平台与账号权限决定。

更新内容见 [CHANGELOG.md](CHANGELOG.md)。
