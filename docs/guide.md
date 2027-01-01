# Better Music Party 使用指南

[返回首页](../README.md) · [加入](#join) · [搭建](#host) · [邀请](#invite) · [音频助手](#audio) · [排错](#faq) · [备份](#privacy) · [English](guide.en.md)

<a name="join"></a>

## 加入房间

1. **打开朋友发来的链接。** 电脑和手机浏览器都能听。没声音时，点一下底部的播放键。临时暂停只影响自己，恢复播放时会自动跟上大家。
2. **点一首歌。** 打开「点歌」，搜索歌曲或翻看歌单和专辑。点 **＋** 加入待播。看到「再点」，说明今天房间里已经有人点过这首歌。
3. **看看还要等多久。** 点播放条右侧的「播放列表」，查看点歌人和播放顺序。电脑端还会显示预计开播时间。刚才错过的歌在「已播」里。

[![搜索周杰伦的歌曲，点加号加入队列](screenshots/search-desktop.jpg)](screenshots/search-desktop.jpg)

[查看待播时间](screenshots/queue.jpg) · [查看专辑页](screenshots/album.jpg)

点**拇指**给这首歌点赞，房间里的人都看得到。点**红心**把歌收藏到自己的网易云「我喜欢的音乐」。收藏前，先在「账号与设置 → 账号与歌单」扫码登录。授权请求会经过房间服务器，[只在信任的房间登录](#privacy)。

### 播放自己电脑里的歌

把音频和同名歌词一起拖进「点歌」窗口，比如 `简单爱.flac` 和 `简单爱.lrc`。歌词可选，文件会上传到房间服务器。支持 MP3、FLAC、WAV、M4A、OGG 和 Opus，单首上限 300 MB。

房主可以在「点歌 → 本地音乐库」按歌手、专辑或文件夹浏览，用网易云资料补全曲目信息。补全结果只写入本地索引，原文件保持不变。开启「房间管理 → 共享本地曲库」后，朋友也能从「共享曲库」点歌，文件仍由房主管理。

[![Porter Robinson《Look at the Sky》实机播放页](screenshots/nurture.jpg)](screenshots/nurture.jpg)

### 听歌日历与报告

点右上角头像，打开「我的音乐档案 → 一起听报告」。选择日期查看当天歌单，或按时段查看常听的歌手、曲目和一起听的时长。报告可以保存为长图。

在「隐私与数据」里开启**音乐画像**，选好允许读取的网易云栏目。浏览器会根据已授权的排行、最近播放和收藏等资料生成画像。两个人都同意后，才能查看共同偏好。[了解统计方式与授权范围](https://github.com/Wynstella/better-music-party/blob/main/docs/beta-3.0.md)

<a name="display"></a>

## 歌词、封面与背景

点房间右上角的齿轮进入「账号与设置」。下表中的显示偏好保存在当前浏览器。设置窗口里的「恢复默认」只重置所在分组。

[![播放 Look at the Sky 时打开的外观与背景设置](screenshots/appearance.jpg)](screenshots/appearance.jpg)

| 设置入口 | 调节范围 | 作用 |
| :-- | :-- | :-- |
| 歌词 → 歌词字号 | 75%～150% | 每次调整 5%，换行后重新对齐当前行 |
| 歌词 → 歌词时间偏移 | −5～+5 秒 | 负值延后，正值提前。可用 0.1 秒和 0.5 秒微调 |
| 外观与背景 → 背景强度 | 0～150% | 调低后背景变淡，超过 100% 会增加饱和度 |
| 外观与背景 → 背景流动速度 | 0～2 倍 | 点「冻结」保留配色并暂停流动，再点「恢复流动」回到之前的速度 |
| 外观与背景 → 毛玻璃模糊 | 0～200% | 只改变面板背后的模糊程度，调到 0 即可关闭 |

**原文、翻译、罗马音**分别开关。歌曲需要有对应的歌词数据。关闭原文后，翻译或罗马音会放大。歌词偏移只校正本机显示，点击歌词跳转时会扣除这个偏移量。

**动态封面**使用歌曲可用的封面视频。**音乐律动**读取低频分析结果，调整封面外侧的光晕。两者可以分别关闭。「播放与音频」里的**波形进度条**也依赖音频分析，分析完成前显示普通进度条。

右上角齿轮里的**主题色**用于按钮等界面元素。播放页另按专辑封面取色。在「外观模式」切换浅色或深色，可对照[同一首歌的两套配色](../README.md#motion)。

<a name="host"></a>

## 搭建房间

每个实例提供一间房。房主需要一个可用的网易云音乐账号，曲目和音质取决于音源与账号权限。朋友只需浏览器。

| 启动方式 | 版本 | 端口 |
| --- | --- | --- |
| [Windows ZIP](#release) | Beta 2.0 | `5000` |
| [Windows 源码](#windows) | `main` | `5000` |
| [Docker](#docker) | `main` | `2706` |

> [!NOTE]
> 本文对应截图使用的 `main` 分支。想用**音乐档案、轮流点歌和新版曲库**，请从源码启动或用 Docker 部署。`beta3.0` 标签提供源码，本指南链接的 Windows 压缩包为 **Beta 2.0**。

<a name="release"></a>

### Windows 下载

[**下载 Windows x64 ZIP · Beta 2.0**](https://github.com/Wynstella/better-music-party/releases/download/beta2.0/better-music-party-beta2.0-windows-x64.zip)

[SHA-256 校验值](https://github.com/Wynstella/better-music-party/releases/download/beta2.0/SHA256SUMS.txt) · [所有发布版本](https://github.com/Wynstella/better-music-party/releases)

压缩包已包含 Node.js 和 .NET 运行环境。完整解压，保留随附目录，双击 `BetterMusicParty.exe`。在启动器里输入房主的网易云 Cookie，点击「启动音乐房间」，打开[本机房间](http://127.0.0.1:5000)试听，再[邀请朋友](#invite)。

<a name="windows"></a>

### Windows 源码启动

准备 Git、Node.js 24 和 .NET 10 SDK。在 PowerShell 中运行以下命令。已有 pnpm 11.21.0 时可跳过第三行。

```powershell
git clone https://github.com/Wynstella/better-music-party.git
Set-Location better-music-party
npm.cmd install -g pnpm@11.21.0
Set-Location music-party
pnpm.cmd install --frozen-lockfile
pnpm.cmd build
Set-Location ..
dotnet build MusicParty/MusicParty.csproj -c Release
dotnet publish MusicPartyLauncher/MusicPartyLauncher.csproj -c Release `
  -r win-x64 --self-contained true -o MusicPartyLauncher/publish
.\MusicPartyLauncher\publish\MusicPartyLauncher.exe
```

请把启动器留在仓库内。输入房主的网易云 Cookie，点击「启动音乐房间」。首次启动会安装网易云接口依赖。服务就绪后，打开[本机房间](http://127.0.0.1:5000)，再[登录房主账号并邀请朋友](#invite)。

<details>
<summary>更改曲库目录、提供音频助手下载或打包 Windows 版</summary>

- 当前 [启动器源码](https://github.com/Wynstella/better-music-party/blob/main/MusicPartyLauncher/LauncherForm.cs) 将 `MusicDownloadPath` 设为 `E:\Music`。音乐在其他位置时，把它改成实际目录后重新发布启动器。曲库扫描会跳过符号链接和目录联接。
- 想让访客从网页下载音频助手，在仓库根目录运行 `.\scripts\build-audio-helper.ps1`，再构建前端。脚本会把 EXE 和校验文件写入 `music-party/public/downloads`。
- 制作完整发布包还需要一份不含个人配置或下载记录的 MusicFlow 发布目录。运行 `.\scripts\build-release.ps1 -MusicFlowPublishPath "C:\Build\MusicFlow"`，将示例路径换成实际目录。产物在 `artifacts`。

</details>

<a name="docker"></a>

### Docker Compose

准备 Git 和带 Compose v2 的 Docker。先获取源码。

```sh
git clone https://github.com/Wynstella/better-music-party.git
cd better-music-party
```

在仓库根目录新建仅自己可读的 `.env`，填入下方变量。也可以通过部署环境注入同名变量。不要提交或分享这个文件。

```dotenv
MUSICPARTY_NETEASE_COOKIE='替换为房主的网易云 Cookie'
```

**长期使用请先配置持久化。** 默认 [Compose 文件](https://github.com/Wynstella/better-music-party/blob/main/docker-compose.yml) 没有挂载数据卷。首次启动前，在同一目录新建 `docker-compose.override.yml`，让房间记录和密钥在重建容器后仍然保留。

```yaml
services:
  backend:
    environment:
      DataPath: /data
    volumes:
      - room-data:/data

volumes:
  room-data:
```

默认端口映射为 `2706:5000`，其他设备可能直接访问。若反向代理位于同一台主机，建议将 `docker-compose.yml` 中的映射改为 `127.0.0.1:2706:5000`。

```sh
docker compose config --quiet
docker compose up --build -d
docker compose ps
```

在同一台电脑上打开[本机房间](http://127.0.0.1:2706)。部署在远程服务器时，先[配置 HTTPS 入口](#invite)。

<details>
<summary>同时启用 QQ 音乐或哔哩哔哩</summary>

按需在 `.env` 增加 `MUSICPARTY_QQ_COOKIE` 或 `MUSICPARTY_BILIBILI_SESSDATA`。后者只填 SESSDATA 的值。下面的命令同时启用两者，保留上面的数据卷。只需要一个音源时，删掉另一行对应的 `-f` 参数。

```sh
docker compose -f docker-compose.yml -f docker-compose.override.yml \
  -f docker-compose.qq.yml \
  -f docker-compose.bilibili.yml \
  up --build -d
```

</details>

<a name="invite"></a>

## 邀请朋友

1. **登录房主账号。** 在网页的「账号与设置 → 账号与歌单」里，用开房时提供 Cookie 的网易云账号扫码登录。点一首歌，确认能播放。
2. **让朋友能访问。** 将 HTTPS 反向代理或内网穿透指向房间入口。Windows 用 `127.0.0.1:5000`，同机代理访问 Docker 用 `127.0.0.1:2706`。保留完整路径并允许 SignalR 长轮询。私人房间建议在代理入口限制访问。
3. **把链接发给朋友。** 用手机移动网络打开 HTTPS 地址，确认能听后再分享。新版网页的「聊天与邀请 → 复制房间链接」会复制当前地址，请先从外网入口进房。`127.0.0.1` 和 `localhost` 只能在本机使用。

只对外开放房间入口。`3001`、`3002` 和 `47836` 分别留给内部网页、网易云接口和[本地音频助手](#audio)。[SakuraFrp 自动 HTTPS 配置](https://doc.natfrp.com/frpc/auto-https.html)

**人多时，试试轮流点歌。** 房主在「房间管理」里可以切换排队方式、限制每人的待播数量，分别开放切歌、调整进度、排序和删除权限。在「播放与音频」里打开「空队列自动续播」，可以选择相似歌曲或房间电台。有人点歌时，手动点播优先。

<a name="audio"></a>

## Windows 音频助手

浏览器直接播放时，每个人都能单独调音量和音质。想用 USB DAC、mpv 或任务栏歌词，请在**你自己听歌的电脑**上运行助手。

1. 在「播放与音频 → 音频输出」下载并打开 Windows x64 助手，把助手显示的 8 位配对码填回网页。
2. 选择已有的 `mpv.exe` 或由助手安装便携版，再选择设备和 WASAPI 共享或独占模式。独占时，其他程序可能暂时无法使用该设备。
3. 只想看任务栏歌词，配对后开启「任务栏迷你播放器」即可。浏览器播放也能用，请保持房间网页打开。

[音频助手与设备设置](https://github.com/Wynstella/better-music-party/blob/main/docs/audio-output.md) · [任务栏播放器与快捷键](https://github.com/Wynstella/better-music-party/blob/main/docs/taskbar-mini.md)

<a name="faq"></a>

## 常见问题

<details>
<summary><strong>本机能听，为什么朋友一直在连接？</strong></summary>

先用移动网络测试发出去的地址。如果页面能打开但一直没有同步，检查反代有没有转发 `/music`、`/api` 和网页静态资源，长轮询请求是否被提前中断。代理目标应是房间入口。

</details>

<details>
<summary><strong>歌词在走，为什么没有声音？</strong></summary>

将鼠标移到底部进度条，点击播放。多开了几个标签页时，这一步也会把播放权交给当前页。使用 mpv 时先切回浏览器播放，再检查助手配对、输出设备和音量。

</details>

<details>
<summary><strong>能点歌，为什么没有房间管理？</strong></summary>

先确认正在使用 `main` 版本。仅绑定公开用户 ID 可以浏览歌单，房主身份需要扫码验证。核对网页登录账号和开房所用的网易云账号是否一致。

</details>

<details>
<summary><strong>为什么歌单、听歌报告或音乐画像缺少数据？</strong></summary>

检查扫码登录是否过期，并在「隐私与数据」确认已授权栏目。仅本地模式会阻止报告额外查询网易云，播放和歌单仍会联网。个人逐曲明细从升级到 Beta 3.0 后开始记录，旧版累计时长保留。房间「已播」按北京时间每天更新，过去的记录仍可在日历中查看。

</details>

<a name="privacy"></a>

## 账号、备份与升级

- **账号隐私**　房间部署者在技术上可以接触授权返回的数据。你可以在「账号与歌单」关闭「同步网易云听歌记录」。关闭后停止上报，已提交的记录会保留。撤销报告授权也不会清除之前的房间动态。
- **备份与升级**　升级前先停服并备份数据和密钥。Windows 默认使用 `%LOCALAPPDATA%\MusicParty`，启动器将房主凭据加密保存在 `%LOCALAPPDATA%\MusicPartyLauncher\owner-cookie.bin`。Docker 请备份 `DataPath` 对应的卷。前后端一起升级后刷新网页。
- **反馈问题**　请附上部署方式、版本、浏览器和复现步骤。请勿上传 Cookie、密钥、原始日志或未脱敏的配置文件。

<a name="credits"></a>

## 开发与致谢

[构建与双客户端播放测试](https://github.com/Wynstella/better-music-party/actions/workflows/build.yml)　[更新记录](https://github.com/Wynstella/better-music-party/blob/main/CHANGELOG.md) · [提交问题](https://github.com/Wynstella/better-music-party/issues)

[网页播放器](https://github.com/Wynstella/better-music-party/tree/main/music-party) 使用 Next.js、React 和 Chakra UI。[房间服务](https://github.com/Wynstella/better-music-party/tree/main/MusicParty) 使用 ASP.NET Core 和 SignalR 维护播放进度、队列和聊天。[Windows 启动器](https://github.com/Wynstella/better-music-party/tree/main/MusicPartyLauncher) 负责开房，[音频助手](https://github.com/Wynstella/better-music-party/tree/main/MusicParty.Audio) 负责本机输出。

安装前端依赖后，在仓库根目录运行播放时钟与队列测试。完整的浏览器交互及双客户端同步检查见 [CI 工作流](https://github.com/Wynstella/better-music-party/blob/main/.github/workflows/build.yml)。

```sh
node --test tools/playback-clock.test.cjs tools/HistoryChecks/queue-protocol.test.cjs
```

Better Music Party 基于 [EveElseIf/MusicParty](https://github.com/EveElseIf/MusicParty) 的 `a6e1634` 继续开发，保留原项目历史和署名。感谢 [NeteaseCloudMusicApi](https://github.com/Binaryify/NeteaseCloudMusicApi) 和其他依赖的维护者。

截图使用本地曲库的曲名、歌手、时长、内嵌封面和 LRC 署名，在隔离的网页客户端中以静音轨演示。房间成员和点播记录为演示数据。[《范特西》发行信息](https://music.apple.com/us/album/%E8%8C%83%E7%89%B9%E8%A5%BF/1721454234)参照 Apple Music，专辑美术归各自权利人所有。

本仓库未为原项目代码重新声明许可证，第三方组件遵循各自许可。项目不提供音乐文件，请只播放和分享你有权使用的内容。
