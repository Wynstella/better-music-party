<div><a name="cover"></a></div>

<h1 align="center"><img src="docs/cover.webp" width="100%" alt="Better Music Party · A self-hosted listening room · Nurture by Porter Robinson and the light-mode palette"></h1>

**Better Music Party (音趴)** is a listening room you can host on a computer or server. Share a link and friends can hear the same part of the same song, take turns picking tracks and chat in a browser.

We started this project because so many listening rooms feel like chat apps with a play bar. The controls crowd the screen, and after a while we’d rather close the window. Some of our favourite standalone players, meanwhile, only let us listen on our own.

> We wanted both. **First, a player we’d happily leave on screen all day.** Then a room we could invite friends into.

<p align="center"><samp><b>SIDE A</b></samp> <sub><a href="#colour">Colour</a> / <a href="#type">Lyrics</a> / <a href="#motion">Motion</a></sub><br>
<samp><b>SIDE B</b></samp> <sub><a href="#library">Library</a> / <a href="#room">Room</a> / <a href="#host">Setup</a></sub></p>

<p align="center"><sub><a href="docs/guide.en.md">Guide</a> · <a href="#host">Get started</a> · <a href="https://github.com/Wynstella/better-music-party/blob/main/CHANGELOG.md">Changes</a> · <a href="README.md">简体中文</a></sub></p>

<p align="center">
  <a href="#colour"><img src="docs/press/side-a.svg" width="100%" alt="Side A"></a>
</p>

<a name="colour"></a>

## <sub><img src="docs/press/a1.svg" width="57" alt="A1"></sub> Colours from the sleeve

The player keeps the track title and lyrics on the left, the album cover on the right and a translucent strip of controls at the bottom. The rest of the screen belongs to a slowly shifting gradient drawn from the cover.

Blurring the sleeve or picking its brightest colour can go wrong in two ways. A vivid album can drown out the text. A mostly white or grey sleeve can turn the whole page the colour of a tiny mark in one corner.

We work in **OKLCH** so we can adjust lightness and chroma while keeping a close hold on the hue. That gives very different covers a similar range of contrast.

<p align="center">
  <a href="docs/screenshots/fantasy.jpg"><img src="docs/screenshots/fantasy.jpg" width="100%" alt="Simple Love by Jay Chou in light mode, with a deep red credit on the left and Fantasy on the right"></a><br>
  <img src="docs/press/fantasy.svg" width="100%" alt="Background #FF9B97, #9A9893, #FFD598, #FF807E. Ink #9D0000. Glow #D9072F.">
</p>

<p align="center"><sub><samp>01 — 04</samp>　Background　 /　 <samp>05</samp>　Ink in light mode　 /　 <samp>06</samp>　Glow in dark mode</sub></p>

The player measures the distribution of lightness and the average chroma across the sleeve. The most common candidate becomes the **base**. The **secondary** colour depends on both coverage and hue distance. A **highlight** and a **blend** of base and accent complete the set.

Light mode keeps those four colours in a relatively bright range. Switch to [dark mode](docs/screenshots/fantasy-dark.jpg) and the player rearranges the lightness of the four swatches while keeping the hues of the original artwork.

<sub><img src="docs/press/ink.svg" width="20" alt=""></sub> **Ink**　`#9D0000`　In light mode the player darkens the accent until the current line stands out against pale pinks and greens.

<sub><img src="docs/press/glow.svg" width="20" alt=""></sub> **Glow**　`#D9072F`　In dark mode the current lyric and the halo around the sleeve use a brighter accent mixed with a little cool white.

<p align="center">
  <a href="docs/screenshots/chopin.jpg"><img src="docs/screenshots/chopin.jpg" width="49%" alt="Nocturne by Jay Chou with a grey backdrop"></a>
  <a href="docs/screenshots/good-faith.jpg"><img src="docs/screenshots/good-faith.jpg" width="49%" alt="No Fear No More by Madeon against turquoise"></a><br>
  <img src="docs/press/editions.svg" width="100%" alt="Background colours from November’s Chopin and Good Faith">
</p>

<p align="center"><sub><b>Left</b>　Jay Chou · 夜曲 · <i>November’s Chopin</i>　 /　 <b>Right</b>　Madeon · No Fear No More · <i>Good Faith</i></sub></p>

We deliberately count white and neutral pixels. The pale sky on *November’s Chopin* gives the background a warm grey cast. A black-and-white cover puts a tight cap on how colourful the backdrop can get.

Switch to a saturated sleeve like *Good Faith* and the same space fills with cyan and blue-grey.

<details>
<summary><strong>How the palette and mesh work</strong>　<sub>OKLCH · Color Thief · WebGL 2</sub></summary>

1. **Sampling**　The browser draws the cover on a 192 × 192 canvas. Color Thief selects candidate colours in OKLCH. A separate pass measures median lightness, the spread between the 10th and 90th percentiles and average chroma.
2. **Contrast**　Median lightness sets the overall brightness. The spread sets the contrast between slots. Low-chroma images get a lower chroma ceiling.
3. **Rendering**　The WebGL 2 `MeshGradient` from `@paper-design/shaders-react` adds subtle grain. The player caps the pixel count on high-resolution displays, lowers the frame rate when the window loses focus and stops the flow when the page is hidden or covered by a dialog. A CSS gradient takes over if WebGL 2 is unavailable or loses its context.

[Colour selection](https://github.com/Wynstella/better-music-party/blob/main/music-party/src/utils/covercolor.ts)　·　[Cover cache](https://github.com/Wynstella/better-music-party/blob/main/music-party/src/components/usecoverpalette.ts)　·　[Background renderer](https://github.com/Wynstella/better-music-party/blob/main/music-party/src/components/atmosphere.tsx)

</details>

<p align="center">
  <img src="docs/press/rule-a2.svg" width="100%" alt="">
</p>

<a name="type"></a>

## <sub><img src="docs/press/a2.svg" width="57" alt="A2"></sub> Reading the lyrics

Type sets the tone on a page with so few words. Track titles use a high-contrast serif. We host the variable *Bodoni Moda* font ourselves and use *Noto Serif SC* for Chinese. The difference between thick and thin strokes gives large titles the feel of printed type.

For lyrics, the eye has to follow line after line as the page scrolls. A sans serif with more even strokes makes that easier.

<p align="center">
  <img src="docs/press/focus.svg" width="36.2%" alt="Active line centred 42% down the lyrics pane">
  <a href="docs/screenshots/fantasy-dark.jpg"><img src="docs/screenshots/type-detail.jpg" width="61.5%" alt="Jay Chou producer credit in the lyrics pane. Open the full dark-mode player."></a>
</p>

<p align="center"><sub>The active line sits 42% down the pane　 /　 Click the detail to open the full dark player</sub></p>

The current line sits **just above centre**, leaving more room for the next one. A damped spring carries the lyrics from line to line. When a line wraps or you add a translation or romanisation, the player measures the new block and returns its centre to the same position.

The current line stays sharp. The others shrink, fade and blur slightly with distance. Previous lines fade a little faster, so you can read ahead.

<sub><img src="docs/press/dots.svg" width="39" alt=""></sub> **Instrumental breaks and scrolling**　Three dots appear above the next line during a long intro or break. Scroll to read the rest and the surrounding lines sharpen. Stop for a few seconds to return to the live position.

<sub><img src="docs/press/shift.svg" width="25" alt=""></sub> **Word timing**　The lyric view uses the line structure from `@applemusic-like-lyrics/core`. With timed words, the highlight travels through each one and leaves a brief glow. Regular LRC files follow whole lines.

Switch the **original, translation and romanisation** on or off independently. Hide the original and the other lines grow larger.

**Timing adjustments**　Offset the lyrics for Bluetooth headphones in `0.1 s` steps under **歌词**. This only affects your display. If you have permission to seek, clicking a lyric takes the entire room to that line, subtracting your personal offset.

<p align="center">
  <img src="docs/press/rule-a3.svg" width="100%" alt="">
</p>

<a name="motion"></a>

## <sub><img src="docs/press/a3.svg" width="57" alt="A3"></sub> Between tracks

A track change can feel abrupt until you give the different parts of the screen slightly different timings.

<p align="center">
  <a href="docs/screenshots/nurture.jpg"><img src="docs/screenshots/nurture.jpg" width="49%" alt="Look at the Sky in light mode"></a>
  <a href="docs/screenshots/nurture-dark.jpg"><img src="docs/screenshots/nurture-dark.jpg" width="49%" alt="Look at the Sky in dark mode"></a><br>
  <img src="docs/press/nurture.svg" width="100%" alt="Nurture in light and dark, four colours per mode">
</p>

<p align="center"><sub><b>Porter Robinson</b>　Look at the Sky · <i>Nurture</i>　　Light / Dark</sub></p>

**The old title fades first. The lyrics follow a moment later.** Once the sleeve has faded in, the background keeps changing for a fraction of a second.

<p align="center">
  <img src="docs/press/cut.svg" width="100%" alt="Track change. Previous text layer retained for 600 ms, artwork fades in over 640 ms, colours settle by 820 ms.">
</p>

A slow connection can leave the new sleeve in place for a while before the colours suddenly change. We decode the next cover in advance and cache recent palettes. If a palette arrives too late, the player can keep the current colours for this track.

Where available, **animated artwork** fades into a looping video. **音乐律动** lets bass energy change the size of the halo even when you freeze the mesh. The optional **waveform** replaces the regular progress bar once analysis finishes.

<sub><img src="docs/press/spark.svg" width="18" alt=""></sub> **Appearance and background**　<sub>Preferences stay in this browser</sub>

<a href="docs/screenshots/appearance.jpg"><img align="right" src="docs/screenshots/appearance.jpg" width="47%" alt="Appearance settings over Look at the Sky"></a>

Open the gear in the upper right to set how much of the artwork you want to see through the interface.

- **Mode and theme colour**　Use a preset or pick a colour for buttons and accents. The default is turquoise. The sleeve still sets the background.
- **Strength and speed**　Intensity runs from `0–150%`. Above 100% it raises saturation. Speed runs from `0–2×`. Freeze the mesh to keep the colours changing only when you switch tracks.
- **Glass**　Panels have a frosted surface. Small controls add Glasswork edge refraction in supported browsers. Panel blur runs from `0–200%`.

The system’s reduced-motion preference simplifies the mesh, track changes and cover transitions between windows.

<br clear="all">

<details>
<summary><strong>Motion and performance</strong>　<sub>Timing · Cache · Fallbacks</sub></summary>

- **Decoding**　Up to 32 palettes stay in memory. With a palette already in place, the player skips a new one that takes longer than 420 ms to arrive after a track change.
- **Window transitions**　On devices reporting four or fewer logical processors, dialogs use simpler motion and skip the flying sleeve. Removing a decorated button releases its SVG filter. Using the wheel or resizing the window clears the temporary cover.

[Player and transitions](https://github.com/Wynstella/better-music-party/blob/main/music-party/src/components/musicplayer.tsx)　·　[Lyric stage](https://github.com/Wynstella/better-music-party/blob/main/music-party/src/components/lyricstage.tsx)　·　[Cover video and pulse](https://github.com/Wynstella/better-music-party/blob/main/music-party/src/components/trackfx.tsx)

</details>

<p align="center"><sub><a href="docs/screenshots/appearance.jpg">Full screenshot</a>　 ／　 <a href="docs/guide.en.md#display">Display settings</a>　 ／　 <a href="#library">Turn to Side B　↓</a></sub></p>

<p align="center">
  <a href="#library"><img src="docs/press/side-b.svg" width="100%" alt="Side B"></a>
</p>

<a name="library"></a>

## <sub><img src="docs/press/b1.svg" width="57" alt="B1"></sub> From the library to your DAC

We also wanted to use the player every day with our own music and audio equipment.

**NetEase Cloud Music** is the main online source. Docker users can enable QQ Music and Bilibili as well. From the request panel, [search for a song](docs/screenshots/search-desktop.jpg), visit an artist, browse popular tracks or choose from daily recommendations and personal playlists.

Open an album and a vinyl record slips out of its sleeve beside the original track list. Pick a few songs, queue the record in order or on shuffle, or share the whole album in chat.

Sign in with your own NetEase account to save a track with the heart. The thumb counts reactions in the room separately.

<p align="center">
  <a href="docs/screenshots/collection.jpg"><img src="docs/screenshots/collection.jpg" width="46.4%" alt="Album grid in dark mode during Look at the Sky"></a>
  <a href="docs/screenshots/album.jpg"><img src="docs/screenshots/album.jpg" width="51.6%" alt="Fantasy and its ten tracks during Simple Love"></a>
</p>

<p align="center"><sub><samp>LOCAL LIBRARY</samp>　Browse by cover　 /　 <samp>ALBUM VIEW</samp>　Queue a record</sub></p>

<details>
<summary><strong>Local audio</strong>　<sub>Drop in a file · Share a library</sub></summary>

For lossless files and versions missing from streaming services, there are two ways to play your own music.

- **Drop a file into the request panel**　Upload FLAC, WAV, MP3, M4A, OGG or Opus files up to 300 MB each. Add an optional `.lrc` file with the same base name. Everyone in the room can hear that version.
- **Share the host’s library**　Browse by folder, artist, initial or album cover. NetEase can fill gaps in the artist, album and artwork fields. **Matches update the index and leave your audio files untouched.** Turn on **共享本地曲库** to let guests request songs. File management stays with the host.

</details>

For a USB DAC or a line of lyrics on your Windows taskbar, pair the [Windows audio helper](https://github.com/Wynstella/better-music-party/blob/main/docs/audio-output.md) (`BetterMusicParty.Audio.exe`).

<details>
<summary><strong>Windows audio and desktop controls</strong>　<sub>mpv · WASAPI · Taskbar lyrics</sub></summary>

- **mpv and WASAPI**　Enter the eight-digit code in the web player and enable local mpv playback. Use an existing `mpv.exe` or let the helper download and verify a portable copy. Choose a device and shared or exclusive WASAPI output in the browser. Room sync, track changes and lyrics continue to work.
- **Windows 11 taskbar**　The [mini player](https://github.com/Wynstella/better-music-party/blob/main/docs/taskbar-mini.md) places artwork, title and live lyrics in free space on the primary bottom taskbar. It reads icon positions without modifying Explorer. Hover to pause, skip or save a track when permitted. The player hides when space is tight or a full-screen window covers the display. It works with browser and mpv playback.

</details>

<p align="center">
  <img src="docs/press/rule-b2.svg" width="100%" alt="">
</p>

<a name="room"></a>

## <sub><img src="docs/press/b2.svg" width="57" alt="B2"></sub> Listening together

Two things can spoil a group session quickly. The player keeps jumping to catch up, or one person fills the queue with a dozen songs.

ASP.NET Core and SignalR keep a shared room timeline. The browser ignores small heartbeat errors and checks for consistent drift across multiple samples before correcting playback.

<p align="center">
  <a href="docs/screenshots/queue.jpg"><img src="docs/press/up-next.webp" width="100%" alt="Six covers after Simple Love. Click to open the actual desktop queue."></a>
</p>

<p align="center"><sub>Click the sleeves to open the <a href="docs/screenshots/queue.jpg">desktop queue and estimated start times</a>.</sub></p>

The player separates room controls from personal settings.

<sub><img src="docs/press/pair.svg" width="26" alt=""></sub> **Whole room**　Skipping, seeking, moving a track to the top, reordering and removing songs affect everyone. The host can grant individual permissions. The clock in chat inserts the current song and timestamp into a message.

<sub><img src="docs/press/solo.svg" width="26" alt=""></sub> **Just you**　Pause locally and the room keeps playing. Resume to catch up. Each listener can set their own volume, quality, lyric offset, appearance and audio device.

Choose **顺序播放** for requests in order, ideal for a full album. **轮流点歌** takes one track per listener per round and keeps each person’s picks in their original order.

The desktop queue recalculates **estimated start times** after skips and reordering. Hosts can limit pending requests per person and let similar tracks or room radio take over when the queue runs out.

<details>
<summary><strong>Rotation example</strong>　<sub>One request per person each round</sub></summary>

| Start | Track / Artist | DJ |
| :-- | :-- | :-- |
| <samp>22:15</samp> | **群青**<br><sub>YOASOBI</sub> | River<br><sup>Round 1</sup> |
| <samp>22:19</samp> | **Look at the Sky**<br><sub>Porter Robinson</sub> | Mika<br><sup>Round 1</sup> |
| <samp>22:25</samp> | **打上花火**<br><sub>Daoko / 米津玄師</sub> | Xiaozhou<br><sup>Round 1</sup> |
| <samp>22:29</samp> | **Sea Of Voices**<br><sub>Porter Robinson</sub> | Xiaoman<br><sup>Round 1</sup> |
| <samp>22:34</samp> | **夜曲**<br><sub>周杰伦</sub> | River<br><sup>Round 2</sup> |
| <samp>22:38</samp> | **No Fear No More**<br><sub>Madeon</sub> | Mika<br><sup>Round 2</sup> |

[Queue rotation](https://github.com/Wynstella/better-music-party/blob/main/MusicParty/Studio.cs)　·　[Playback clock](https://github.com/Wynstella/better-music-party/blob/main/music-party/src/utils/playbackclock.ts)

</details>

### Listening history, reports and profiles

Click your avatar to open **我的音乐档案**. Browse the calendar by day or open a report for the past seven days, this month, this year or all available history. It includes listening time, favourite tracks and artists, a 24-hour distribution, your most frequent listening partners by time and the longest shared session.

Two people can compare shared tastes when both opt in. Save a `1080 × 1920` poster in the browser with the sleeve palette, **暮色唱片** or **松石画报**.

<details>
<summary><strong>Listening profiles and consent</strong>　<sub>Cover colours · Taste over time · JSON</sub></summary>

Choose individual NetEase categories under **隐私与数据** to generate a profile in the browser. It includes a cover colour strip, changes in taste and a six-axis radar chart when there is enough data.

Queries pass through the room server. The browser caches results in the current tab for ten minutes. Local-only mode disables extra report queries. You can also import a local JSON list. [Beta 3.0 details](https://github.com/Wynstella/better-music-party/blob/main/docs/beta-3.0.md) · [Privacy and backups](docs/guide.en.md#privacy)

</details>

<p align="center">
  <img src="docs/press/rule-b3.svg" width="100%" alt="">
</p>

<a name="host"></a>

## <sub><img src="docs/press/b3.svg" width="57" alt="B3"></sub> Host a room

Each instance runs one room. Hosts need a computer or server that stays on during the session and a NetEase Cloud Music account. Available music and quality depend on the source and account. Guests only need a link and a browser.

> [!NOTE]
> **Versions**　The player, music profiles, queue rotation, shared library and taskbar controls shown here are from `main`. The [Windows x64 ZIP](docs/guide.en.md#release) linked in the guide is **Beta 2.0**. Use the source build or Docker for the full set of features.

| Run | Port | Best for |
| :-- | --: | :-- |
| [Windows source](docs/guide.en.md#windows)<br><sub>`main`</sub> | `5000` | Personal computer with launcher and local library |
| [Docker Compose](docs/guide.en.md#docker)<br><sub>`main`</sub> | `2706` | Server or NAS with optional sources |
| [Windows ZIP](docs/guide.en.md#release)<br><sub>Beta 2.0</sub> | `5000` | Quick trial with Node.js and .NET included |

<details>
<summary><strong>Before launch</strong>　<sub>Windows prerequisites · Docker storage</sub></summary>

**Windows**　Install Git, Node.js 24 and the .NET 10 SDK. Build the client and backend and publish the launcher. Keep the launcher in the repository. Enter the host’s NetEase Cookie and click **启动音乐房间**. [Build instructions](docs/guide.en.md#windows)

**Docker Compose**　Put `MUSICPARTY_NETEASE_COOKIE` in a private `.env` at the repository root. **Mount a volume at the backend’s `DataPath` in `docker-compose.override.yml`** to keep records and keys when you recreate the container. [Docker and extra sources](docs/guide.en.md#docker)

</details>

<sub><img src="docs/press/shift.svg" width="25" alt=""></sub> **Invite listeners**　Test a track locally. Scan the QR code under **账号与设置 → 账号与歌单** with the host’s NetEase account and check for **房间管理**. Point an HTTPS reverse proxy or tunnel to the room port, `5000` on Windows or `2706` for Docker. Open the public address before copying the link in **聊天与邀请**.

<details>
<summary><strong>Troubleshooting</strong>　<sub>Access · Sound · Host controls</sub></summary>

- **Cannot connect**　A link to `localhost` or `127.0.0.1` points to the listener’s own computer. Preserve `/music`, `/api` and static assets. Allow SignalR long polling. Keep ports `3001`, `3002` and the local helper’s `47836` private.
- **Lyrics move but there is no sound**　Hover over the play bar and press Play once. If several room tabs are open, this also transfers playback to the current one.
- **Missing host controls**　A public user ID only enables playlist browsing. Scan the QR code with the same account used to start the room.

[More troubleshooting](docs/guide.en.md#faq) · [Backups and upgrades](docs/guide.en.md#privacy)

</details>

<p align="center">
  <img src="docs/press/end.svg" width="100%" alt="Runout">
</p>

<p align="center"><a href="#cover"><strong>↑　Back to sleeve</strong></a>　 <samp>BMP–002　/　33⅓</samp></p>

<p align="center"><a href="docs/guide.en.md">Guide</a> · <a href="https://github.com/Wynstella/better-music-party/blob/main/docs/audio-output.md">Audio helper</a> · <a href="https://github.com/Wynstella/better-music-party/blob/main/docs/taskbar-mini.md">Taskbar</a> · <a href="docs/guide.en.md#privacy">Privacy</a> · <a href="https://github.com/Wynstella/better-music-party/blob/main/CHANGELOG.md">Changes</a> · <a href="https://github.com/Wynstella/better-music-party/issues">Issues</a></p>

<p align="center"><sub>Web player built with Next.js, React and Chakra UI. Room service built with ASP.NET Core and SignalR.</sub><br>
<sub>Based on <a href="https://github.com/EveElseIf/MusicParty">EveElseIf/MusicParty</a>. Thanks to the maintainers of <a href="https://github.com/Binaryify/NeteaseCloudMusicApi">NeteaseCloudMusicApi</a>, Color Thief, Paper Shaders, Glasswork and AMLL. <a href="docs/guide.en.md#credits">Credits</a></sub><br>
<sub>Desktop screenshots use local metadata, artwork and credits, a silent track and staged room activity. No music files are included. Only play and share material you have permission to use.</sub></p>
