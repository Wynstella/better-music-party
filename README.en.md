# Better Music Party

[简体中文](README.md) · **English**　|　[Changelog](CHANGELOG.md) · [Releases](https://github.com/Wynstella/better-music-party/releases) · [Report an issue](https://github.com/Wynstella/better-music-party/issues)

[![Build and two-client playback tests](https://github.com/Wynstella/better-music-party/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/Wynstella/better-music-party/actions/workflows/build.yml) [![Source version](https://img.shields.io/badge/source-Beta%203.0-65538b)](https://github.com/Wynstella/better-music-party/tree/beta3.0)

Host a listening room and send friends a link. Take turns picking songs, follow the same lyrics, and drop a timestamp into chat when your favorite part comes on. Everyone can choose their own audio quality, adjust the volume, or pause locally.

![Four listeners sharing a song, with synchronized lyrics, album artwork, chat and playback controls](docs/screenshots/room.jpg)

*These screenshots show the Chinese interface in Beta 3.0. The listeners, chat, songs, artwork and statistics are fictional. Click any screenshot for a larger view.*

[Join a room](#join) · [Host a room](#host) · [Invite friends](#invite) · [Audio helper](#audio) · [Privacy and upgrades](#privacy) · [Troubleshooting](#faq)

<a name="join"></a>
## Joining a friend’s room

1. Open the invitation link in your browser. If autoplay is blocked, hover over the progress bar at the bottom and press Play.
2. Click **点歌** (Request a song) in the lower left. Search by title, browse playlists, or drop in a local audio file with a matching `.lrc` file. Playback continues while you browse artists and albums.
3. Click **＋** to queue a song. **再点** means someone in the room already requested it today. Open the list at the right end of the playback bar to see who picked each song and when it should start.
4. To save a song, open **账号与设置 → 账号与歌单** (Settings → Account and playlists) and scan the QR code with your NetEase Cloud Music account. The thumbs-up is a room reaction. The heart saves a track to your own NetEase favorites.

| Pick songs from an album | See what’s playing next |
| --- | --- |
| [![Album details, favorites and whole-album requests](docs/screenshots/album.jpg)](docs/screenshots/album.jpg) | [![Upcoming songs with requester names and estimated start times](docs/screenshots/queue.jpg)](docs/screenshots/queue.jpg) |

The host can play requests in order or rotate between listeners, and optionally start recommendations when the queue runs out. By default, the host controls room-wide pause, skipping, seeking, reordering and removing other listeners’ requests. The host can delegate selected controls to guests.

## Beta 3.0 · Your music profile

Click your avatar in the upper right to open **我的音乐档案** (My music profile). The gear opens settings.

| Listening report · Turquoise | Music profile · Twilight vinyl |
| --- | --- |
| [![Listening calendar, daily totals and activity by hour](docs/screenshots/report.jpg)](docs/screenshots/report.jpg) | [![Listening patterns, estimated tempo and cover colors](docs/screenshots/portrait.jpg)](docs/screenshots/portrait.jpg) |

- **Revisit a day.** In **一起听报告**, choose the past seven days, this month, this year or all time. Click a date to revisit the music. See who listened with you, your top tracks and artists, then export a shareable image in one of three styles.
- **Explore your listening habits.** Opt into the profile and individual NetEase categories under **隐私与数据** (Privacy and data). Opening **网易云** or **音乐画像** automatically loads approved categories. Results stay in tab memory for ten minutes. Click **刷新已授权栏目** to refresh. Available categories include charts, recent tracks and albums, favorites and playlists. Tempo and lyric language are estimates. Small samples use bars instead of a radar chart.
- **Understand the totals.** NetEase favorites do not add to room listening time. The Played tab resets daily, while the calendar keeps past sessions. Earlier totals carry over. Per-track personal records start when you upgrade to 3.0. Days follow Beijing time (UTC+8).

[Report and consent details in Chinese](docs/beta-3.0.md)

<a name="host"></a>
## Hosting a room

One server instance hosts one room. Only the host needs to follow these steps. Guests can join with a browser.

| Goal | Start here | Default address |
| --- | --- | --- |
| Run the 3.0 web interface on Windows | [Build from source](#windows) | `127.0.0.1:5000` |
| Deploy on a server | [Docker Compose](#docker) | `127.0.0.1:2706` |
| Skip developer tools | [Windows binary](#release) | `127.0.0.1:5000` |

> **Version note**　This guide covers Beta 3.0 on `main`. At the time of writing, the latest prebuilt Windows package is Beta 2.0 and has fewer features. GitHub’s automatic Source code archives require a build.

<a name="windows"></a>
### Windows from source

Install Git, Node.js 24 and the .NET 10 SDK. Have a working NetEase Cloud Music account ready. Run these commands in PowerShell. If you already have a checkout, start at the pnpm installation step from the repository root.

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

Keep the launcher inside the project directory. Enter the host’s NetEase Cookie locally in the launcher and click **启动音乐房间** (Start room). The launcher installs the NetEase provider dependencies on first use. Once the services are ready, open the [local room](http://127.0.0.1:5000) and scan the QR code with the same account to unlock host controls.

<a name="docker"></a>
### Docker Compose

Create a private `.env` file in the repository root with a single line, `MUSICPARTY_NETEASE_COOKIE='replace with the host cookie'`. Alternatively, inject that variable through your deployment environment. Keep the file out of version control.

```sh
docker compose config --quiet
docker compose up --build -d
```

Open the [local room](http://127.0.0.1:2706). Compose maps host port `2706` to container port `5000`. This can expose the service to other devices. For a reverse proxy on the same host, bind to `127.0.0.1:2706:5000`. The default Compose file does not mount a persistent volume. For a long-lived installation, set `DataPath` on the backend and mount a volume at that path before starting the room.

<details>
<summary>Optional providers and Windows packaging</summary>

Set `MUSICPARTY_QQ_COOKIE` for QQ Music or `MUSICPARTY_BILIBILI_SESSDATA` for Bilibili (value only). Add the corresponding override after the base Compose file. You can use both overrides together.

```sh
docker compose -f docker-compose.yml -f docker-compose.qq.yml up --build -d
docker compose -f docker-compose.yml -f docker-compose.bilibili.yml up --build -d
```

To build a complete Windows distribution, supply a separate MusicFlow publish directory without personal settings or download history. You can skip this step when running from source.

```powershell
.\scripts\build-release.ps1 -MusicFlowPublishPath "C:\Build\MusicFlow"
```

The script writes a ZIP and its SHA-256 checksum to `artifacts`.

</details>

<a name="release"></a>
### Windows binary

Download the asset ending in `windows-x64.zip` from [Releases](https://github.com/Wynstella/better-music-party/releases). Extract the entire archive and keep the subdirectories alongside `BetterMusicParty.exe`. Run the launcher, enter the host’s NetEase Cookie and start the room. The package includes Node.js and .NET. Streaming services still require internet access.

<a name="invite"></a>
## Inviting friends

Play a song locally first. Point an HTTPS reverse proxy or tunnel at the room entry point. Use `127.0.0.1:5000` for the Windows launcher or `127.0.0.1:2706` for a default Docker deployment on the same host. Send friends the **public HTTPS URL**.

Keep the internal web server (`3001`), NetEase API (`3002`) and local audio helper (`47836`) private. Allow long-running requests for SignalR long polling. For a private room, restrict access at the proxy. [SakuraFrp automatic HTTPS guide in Chinese](https://doc.natfrp.com/frpc/auto-https.html)

<a name="audio"></a>
## Browser audio and the Windows helper

Browser playback works without the helper. For a USB DAC, shared or exclusive WASAPI output through mpv, or a taskbar mini player, run the helper on **each listener’s own Windows PC**.

1. Open **设置 → 播放与音频 → 音频输出** (Settings → Playback and audio → Audio output). Start the helper and enter the eight-digit pairing code it displays.
2. Select an existing `mpv.exe` or let the helper install a portable copy. Choose your device and output mode. Exclusive mode can temporarily prevent other apps from using the same device.
3. Optionally enable the taskbar player. Keep the room open in your browser. The player follows whichever tab currently owns playback.

Further reading in Chinese · [Audio setup](docs/audio-output.md) · [Taskbar player](docs/taskbar-mini.md)

<a name="privacy"></a>
## Privacy and upgrades

- **Only sign in to rooms you trust.** The host’s account determines NetEase playback availability. Authorized requests pass through the room server, so its operator can technically access that data. Comparing tastes requires both listeners to opt in.
- **Local-only mode** blocks additional NetEase requests for reports. Playback and playlists can still use the network. Revoking consent leaves past room activity intact.
- **Stop the room and back up before upgrading.** On Windows, room data defaults to `%LOCALAPPDATA%\MusicParty`. The launcher stores the encrypted host credential in `%LOCALAPPDATA%\MusicPartyLauncher\owner-cookie.bin`. Keep backups, keys, cookies and raw logs private. Upgrade the frontend and backend together and reload open tabs.

<a name="faq"></a>
## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The room works locally but guests stay disconnected | Share the public HTTPS link. Forward all paths to the room entry point and allow long polling. |
| Lyrics move but there is no sound | Press Play and check whether another tab owns playback. If using mpv, switch to browser audio to isolate device issues. |
| You can request songs but cannot see host controls | Sign in on the web with the same NetEase account used in the launcher. Linking a public user ID alone cannot verify ownership. |
| A playlist or report is missing data | Check the session, consent for that category and local-only mode. Available fields and tracks depend on the provider. |

## Development and credits

The [web client](music-party) uses Next.js, React and Chakra UI. The [ASP.NET Core backend](MusicParty) serves the API and SignalR room. The [launcher](MusicPartyLauncher) and [audio helper](MusicParty.Audio) are separate Windows applications. The [build workflow](.github/workflows/build.yml) tests playback timing, history, browser interactions and synchronization between two clients.

Based on [EveElseIf/MusicParty](https://github.com/EveElseIf/MusicParty) at `a6e1634`, with the original history and attribution preserved. Thanks to the maintainers of [NeteaseCloudMusicApi](https://github.com/Binaryify/NeteaseCloudMusicApi) and the other dependencies. This repository does not relicense the upstream code. Third-party components retain their own licenses. No music files are bundled. Only play and share content you have permission to use.
