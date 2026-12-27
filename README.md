# Better Music Party · 更好的一起听

**简体中文** · [English](README.en.md)　｜　[更新记录](CHANGELOG.md) · [下载发布包](https://github.com/Wynstella/better-music-party/releases) · [反馈问题](https://github.com/Wynstella/better-music-party/issues)

[![构建与双人播放测试](https://github.com/Wynstella/better-music-party/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/Wynstella/better-music-party/actions/workflows/build.yml) [![源码版本](https://img.shields.io/badge/source-Beta%203.0-65538b)](https://github.com/Wynstella/better-music-party/tree/beta3.0)

一个可以自己搭建的在线听歌房间。把链接发给朋友，大家轮流点歌，听到同一句歌词，在聊天里标出喜欢的那一秒。每个人都能单独选音质、调音量，或暂停自己的播放。

![四人听歌房间，左侧为同步歌词，右侧为专辑封面和聊天，底部为播放控制](docs/screenshots/room.jpg)

*截图来自 Beta 3.0 的实际网页。演示账号、聊天、曲目、封面和统计均为虚构数据。点击图片可查看大图。*

[加入房间](#join) · [搭建房间](#host) · [邀请朋友](#invite) · [音频助手](#audio) · [隐私与升级](#privacy) · [常见问题](#faq)

<a name="join"></a>
## 收到邀请后，怎么一起听？

1. 用浏览器打开房主发来的链接。若浏览器阻止自动播放，将鼠标移到底部进度条，点一下播放。
2. 点左下角 **点歌**，搜索歌曲、打开歌单，或拖入本地音频和同名的 `.lrc` 歌词。浏览歌手或专辑时，当前歌曲会继续播放。
3. 点歌曲旁的 **＋** 加入待播。**再点** 表示房间里今天有人点过这首歌。底部播放条右侧可以查看队列、点歌人和预计播放时间。
4. 想收藏歌曲时，在 **账号与设置 → 账号与歌单** 扫码登录自己的网易云账号。拇指是房间点赞，红心会加入你自己的网易云收藏。

| 从专辑点歌 | 查看接下来播什么 |
| --- | --- |
| [![专辑详情、逐首红心与整张专辑点歌](docs/screenshots/album.jpg)](docs/screenshots/album.jpg) | [![待播顺序、点歌人和预计播放时间](docs/screenshots/queue.jpg)](docs/screenshots/queue.jpg) |

房主可以选 **顺序播放** 或 **轮流点歌**，也可以开启空队列自动续播。默认由房主控制全房间暂停、切歌、拖动进度、调整顺序和删除他人的歌曲。房主可以单独开放部分操作。

## Beta 3.0 · 我的音乐档案

点右上角头像打开档案，齿轮仍然进入设置。

| 一起听报告 · 松石画报 | 音乐画像 · 暮色唱片 |
| --- | --- |
| [![听歌日历、每日收听与时段分布](docs/screenshots/report.jpg)](docs/screenshots/report.jpg) | [![六维收听分布、节拍估算与封面色谱](docs/screenshots/portrait.jpg)](docs/screenshots/portrait.jpg) |

- **找回某一天的歌。** 按近七天、本月、今年或全部查看，点日历里的日期回听。报告包含同听伙伴、常听歌曲与歌手排行，可选三种样式并保存长图。
- **看看自己常听什么。** 在「隐私与数据」中按需开启音乐画像和网易云栏目。进入网易云或画像页后自动加载已授权栏目，在本标签页内存中缓存 10 分钟，可手动刷新。画像结合听歌排行、最近播放、专辑、红心和歌单分析偏好。节拍和歌词语言是估算值，样本较少时显示条形图。
- **分清两种记录。** 网易云收藏不会增加音趴时长。「已播」每天换页，历史记录仍可在日历查看。旧版累计时长保留，个人逐曲明细从升级到 3.0 后开始记录，以北京时间分日。

[报告与授权说明](docs/beta-3.0.md)

<a name="host"></a>
## 搭建房间

每个实例提供一个房间。访客只需要浏览器，下面的步骤由房主完成。

| 想怎么运行 | 推荐入口 | 默认地址 |
| --- | --- | --- |
| 在 Windows 上用完整的 3.0 网页 | [从源码启动](#windows) | `127.0.0.1:5000` |
| 部署到已有服务器 | [Docker Compose](#docker) | `127.0.0.1:2706` |
| 不安装开发工具 | [Windows 预编译包](#release) | `127.0.0.1:5000` |

> **版本提示**　本文介绍 `main` 分支的 Beta 3.0。写作时最新 Windows 发布包是 Beta 2.0，功能有差异。GitHub 自动生成的 Source code 压缩包需要自行构建。

<a name="windows"></a>
### Windows 源码启动

准备 Git、Node.js 24、.NET 10 SDK 和可用的网易云音乐账号。在 PowerShell 中运行以下命令。已有仓库时，直接进入仓库根目录，从安装 pnpm 开始。

```powershell
git clone https://github.com/Wynstella/better-music-party.git
cd better-music-party
npm install -g pnpm@11.21.0
cd music-party
pnpm install --frozen-lockfile
pnpm build
cd ..
dotnet build MusicParty/MusicParty.csproj -c Release
dotnet publish MusicPartyLauncher/MusicPartyLauncher.csproj -c Release -r win-x64 --self-contained true -o MusicPartyLauncher/publish
.\MusicPartyLauncher\publish\MusicPartyLauncher.exe
```

启动器需要留在项目目录内。首次运行时，在启动器本地输入房主网易云 Cookie，点击 **启动音乐房间**。启动器会安装网易云接口依赖。服务就绪后打开 [本机房间](http://127.0.0.1:5000)，再用同一个网易云账号扫码登录网页，以获得房主权限。

<a name="docker"></a>
### Docker Compose

在项目根目录创建仅自己可读的 `.env`，单独一行填写 `MUSICPARTY_NETEASE_COOKIE='替换为房主的 Cookie'`。也可以通过部署环境注入同名变量。请勿提交该文件。

```sh
docker compose config --quiet
docker compose up --build -d
```

打开 [容器房间](http://127.0.0.1:2706)。默认配置将宿主机的 `2706` 映射到容器的 `5000`，可能允许其他设备直连。只供本机反代时，将端口映射改为 `127.0.0.1:2706:5000`。默认 Compose 未挂载持久卷，长期部署前请为后端配置 `DataPath` 并将卷挂载到同一路径。

<details>
<summary>可选音源与 Windows 打包</summary>

QQ 音乐需设置 `MUSICPARTY_QQ_COOKIE`，哔哩哔哩需设置 `MUSICPARTY_BILIBILI_SESSDATA`（仅值）。在默认 Compose 文件后追加相应配置，可组合使用。

```sh
docker compose -f docker-compose.yml -f docker-compose.qq.yml up --build -d
docker compose -f docker-compose.yml -f docker-compose.bilibili.yml up --build -d
```

如需自行制作 Windows 完整发布包，先准备独立的 MusicFlow 发布目录，确保其中没有个人配置或下载记录。日常从源码开房无需执行此步骤。

```powershell
.\scripts\build-release.ps1 -MusicFlowPublishPath "C:\Build\MusicFlow"
```

脚本将 ZIP 和 SHA-256 校验文件写入 `artifacts`。

</details>

<a name="release"></a>
### Windows 预编译包

从 [Releases](https://github.com/Wynstella/better-music-party/releases) 选择带 `windows-x64.zip` 的附件，完整解压，保留旁边的子目录。运行 `BetterMusicParty.exe`，输入房主 Cookie 后启动。包内含 Node.js 和 .NET 运行环境，使用在线音源仍需要联网。

<a name="invite"></a>
## 邀请朋友

先在本机点一首歌确认能播放，再将 HTTPS 反向代理或内网穿透指向房间入口。Windows 启动器使用 `127.0.0.1:5000`，默认 Docker 部署使用宿主机的 `127.0.0.1:2706`。将生成的 **HTTPS 地址** 发给朋友。

不要公开内部网页端口 `3001`、网易云接口端口 `3002` 或本地音频助手端口 `47836`。房间通过 SignalR 长轮询同步，代理应允许长请求。私人房间建议在代理入口限制访问。[SakuraFrp 自动 HTTPS 配置](https://doc.natfrp.com/frpc/auto-https.html)

<a name="audio"></a>
## 浏览器播放与 Windows 音频助手

浏览器默认就能收听。需要独立选择 USB DAC、使用 mpv 的 WASAPI 共享或独占输出，或将迷你播放器放到任务栏时，在**收听者自己的 Windows 电脑**上运行音频助手。

1. 打开 **设置 → 播放与音频 → 音频输出**，启动助手并输入本机显示的 8 位配对码。
2. 选择已有的 `mpv.exe` 或让助手安装便携版，再选择设备和输出模式。独占模式下其他程序可能暂时无法使用同一设备。
3. 按需开启任务栏迷你播放器。保持房间网页打开，播放器会跟随当前负责播放的标签页。

[音频助手与设备设置](docs/audio-output.md) · [任务栏播放器](docs/taskbar-mini.md)

<a name="privacy"></a>
## 隐私与升级

- **只在信任的房间登录。** 房间的网易云音源取决于房主账号权限。访客授权请求经过房间服务器，部署者在技术上能接触这些数据。共同偏好需双方同意。
- **仅本地模式**会阻止报告额外请求网易云数据，正常播放和歌单请求仍会联网。撤销授权不会删除过去的房间动态。
- **升级前先停服并备份。** Windows 默认使用 `%LOCALAPPDATA%\MusicParty` 保存房间数据，启动器将房主凭据加密保存在 `%LOCALAPPDATA%\MusicPartyLauncher\owner-cookie.bin`。请将备份、密钥、Cookie 和原始日志留在私密位置。前后端一起升级后，刷新已打开的页面。

<a name="faq"></a>
## 常见问题

| 现象 | 先检查这里 |
| --- | --- |
| 本机能打开，朋友一直连接中 | 确认发出的是公网 HTTPS 链接，代理指向房间入口并转发完整路径，允许长轮询。 |
| 看到歌词但没有声音 | 点击播放，检查是否由其他标签页接管。使用 mpv 时先切回浏览器播放，帮助定位输出设备问题。 |
| 能点歌却看不到房主控制 | 在网页中扫码登录与启动器音源相同的网易云账号。只绑定公开用户 ID 无法验证房主身份。 |
| 歌单或报告缺少数据 | 检查账号是否过期、栏目是否授权、是否开启仅本地模式。部分歌曲和字段取决于平台实际返回。 |

## 开发与致谢

前端位于 [music-party](music-party)，使用 Next.js、React 和 Chakra UI。[MusicParty](MusicParty) 提供 ASP.NET Core API 和 SignalR 房间服务。[启动器](MusicPartyLauncher) 与 [音频助手](MusicParty.Audio) 是独立的 Windows 程序。[构建流程](.github/workflows/build.yml) 包含播放时钟、历史记录、浏览器交互和双客户端同步测试。

基于 [EveElseIf/MusicParty](https://github.com/EveElseIf/MusicParty) 的 `a6e1634` 继续开发，保留原项目历史和署名。感谢 [NeteaseCloudMusicApi](https://github.com/Binaryify/NeteaseCloudMusicApi) 及其他依赖的维护者。本仓库未为原项目代码重新声明许可证，第三方组件遵循各自的许可。项目不提供音乐文件，仅使用你有权播放和分享的内容。
