<div><a name="cover"></a></div>

<h1 align="center"><img src="docs/cover.webp" width="100%" alt="Better Music Party 音趴 · 自托管听歌房 · Porter Robinson《Nurture》及浅色模式色样"></h1>

**Better Music Party（音趴）** 是一个可以自己搭在电脑或服务器上的同步听歌房。房主开好房间，朋友打开浏览器链接就能同步听同一首歌、一起点歌和聊天。

做这个项目的初衷很简单。大多数「一起听」工具都长得像带了播放条的聊天室，界面挤满按钮，听久了很累。而很多好看的独立播放器又只能自己一个人听。

> 音趴想把这两件事合在一起——**它首先得是一个平时愿意一直开在屏幕上的播放器**，然后才是一间可以拉朋友进来的客厅。

<p align="center"><samp><b>SIDE A</b></samp> <sub><a href="#colour">封面与色彩</a> / <a href="#type">排版与歌词</a> / <a href="#motion">过渡与质感</a></sub><br>
<samp><b>SIDE B</b></samp> <sub><a href="#library">曲库与输出</a> / <a href="#room">同步与档案</a> / <a href="#host">部署与说明</a></sub></p>

<p align="center"><sub><a href="docs/guide.md">使用指南</a> · <a href="#host">部署与下载</a> · <a href="https://github.com/Wynstella/better-music-party/blob/main/CHANGELOG.md">更新记录</a> · <a href="README.en.md">English</a></sub></p>

<p align="center">
  <a href="#colour"><img src="docs/press/side-a.svg" width="100%" alt="Side A"></a>
</p>

<a name="colour"></a>

## <sub><img src="docs/press/a1.svg" width="57" alt="A1"></sub> 让封面接管整个画面

打开播放页时，界面上只留最核心的几样东西。左侧歌名和歌词，右侧专辑封面，底部一条半透明播放栏。剩下的空间全部交给从封面提取出来的动态渐变背景。

很多播放器做封面取色，会把整张图直接糊成底色，或者简单抓一两个高饱和主色硬铺上去。结果往往两头不讨好。遇到色彩浓烈的封面，页面像打翻了颜料，字根本看不清。遇到黑白、浅灰或留白很多的封面，算法又容易把边角一点杂色强行拉亮，弄得脏兮兮的。

音趴把封面取色放进了 **OKLCH 色彩空间**。在这个空间里，明度、彩度和色相彼此独立，调亮或压暗时不容易偏色，也更容易控制不同封面之间的观感一致性。

<p align="center">
  <a href="docs/screenshots/fantasy.jpg"><img src="docs/screenshots/fantasy.jpg" width="100%" alt="周杰伦《简单爱》浅色播放页，左侧歌词和右侧的《范特西》封面"></a><br>
  <img src="docs/press/fantasy.svg" width="100%" alt="《范特西》背景色 #FF9B97、#9A9893、#FFD598、#FF807E，歌词色 #9D0000 和发光色 #D9072F">
</p>

<p align="center"><sub><samp>01 — 04</samp>　背景四色　　 <samp>05</samp>　浅色歌词主色　　 <samp>06</samp>　深色发光色</sub></p>

播放每首歌时，播放器会先统计整张封面的明度分布和平均彩度，再抽出四支背景色。面积最大的候选色做**底色**，**辅色**兼顾面积与色相差，再加一支提亮用的**高光色**，以及底色与强调色混合出的**过渡色**。

更重要的是，浅色和深色模式并没有做成简单的反色处理。浅色模式下，四支背景色会被收进偏轻盈的明度区间，避免整屏发灰。切到[深色模式](docs/screenshots/fantasy-dark.jpg)时，明度槽位会重新排布，背景沉下来，同时保留封面的色相倾向。

<sub><img src="docs/press/ink.svg" width="20" alt=""></sub> **浅色模式下的歌词主色**　`#9D0000`　在浅色背景上直接用封面原色往往对比度不够。播放器会保留强调色的色相，单独把明度压低到足够清晰的范围，让高亮歌词稳稳浮在粉红或浅绿背景之上。

<sub><img src="docs/press/glow.svg" width="20" alt=""></sub> **深色模式下的发光色**　`#D9072F`　深色背景下，当前歌词和封面边缘光晕会改用亮一些的强调色，并混入一定比例的冷白，既压得住暗场，又不会刺眼。

<p align="center">
  <a href="docs/screenshots/chopin.jpg"><img src="docs/screenshots/chopin.jpg" width="49%" alt="周杰伦《夜曲》暖灰播放页"></a>
  <a href="docs/screenshots/good-faith.jpg"><img src="docs/screenshots/good-faith.jpg" width="49%" alt="Madeon《No Fear No More》蓝绿色播放页"></a><br>
  <img src="docs/press/editions.svg" width="100%" alt="《十一月的肖邦》与《Good Faith》背景色样">
</p>

<p align="center"><sub><b>左</b>　周杰伦《夜曲》 · 《十一月的肖邦》　　／　　<b>右</b>　Madeon《No Fear No More》 · 《Good Faith》</sub></p>

取色时我们刻意没有忽略白色和中性像素。如果一张专辑封面原本就是大面积灰白天色，比如《十一月的肖邦》，它的背景就该带着克制的暖灰，黑白封面也会把彩度上限压得很低，不会凭空给你染出一块彩色。

而换到《Good Faith》这样高饱和的电子专辑，青蓝和灰蓝就会自然铺开。不同风格的唱片放进去，页面气质会跟着一起变。

<details>
<summary><strong>取色与背景渲染的实现细节</strong>　<sub>OKLCH · Color Thief · WebGL 2</sub></summary>

1. **取样与量化**　浏览器将封面缩放到 192 × 192 的画布后，使用 Color Thief 在 OKLCH 空间内提取候选色（保留白色像素），同时扫描像素统计全图明度中位数、去头去尾后的明度跨度以及平均彩度。
2. **动态反差与彩度约束**　整张封面的明度中位数决定背景整体偏亮还是偏暗，明度跨度决定四色之间的层次反差。平均彩度极低的黑白或低饱和封面会自动收紧彩度上限。
3. **连续渐变与降级**　背景由 `@paper-design/shaders-react` 的 WebGL 2 `MeshGradient` 驱动，并叠加轻微颗粒感以减少大面积渐变的色带。为避免高分屏空耗显卡，背景渲染限制了最大像素数，窗口失焦时降低帧率，标签页切到后台或被弹窗遮挡时暂停流动。若设备不支持 WebGL 2 或上下文丢失，会自动回退到同色系 CSS 渐变。

[取色算法](https://github.com/Wynstella/better-music-party/blob/main/music-party/src/utils/covercolor.ts)　·　[封面读取与缓存](https://github.com/Wynstella/better-music-party/blob/main/music-party/src/components/usecoverpalette.ts)　·　[背景渲染](https://github.com/Wynstella/better-music-party/blob/main/music-party/src/components/atmosphere.tsx)

</details>

<p align="center">
  <img src="docs/press/rule-a2.svg" width="100%" alt="">
</p>

<a name="type"></a>

## <sub><img src="docs/press/a2.svg" width="57" alt="A2"></sub> 像读内页一样看歌词

播放页上文字不多，所以字体的气质会直接定调。歌名区域用了高对比度的衬线体。英文配了自托管的 *Bodoni Moda* 可变字体，中文配了 *Noto Serif SC*。横细竖粗的笔画在大字号下很有印刷感，放在动态背景上也能立得住。

真正需要连续阅读的歌词区则换回笔画均匀的无衬线体。衬线体适合做标题，拿来一行行滚着看反而容易视觉疲劳。两者分开处理，标题有辨识度，歌词读起来也轻松。

<p align="center">
  <img src="docs/press/focus.svg" width="36.2%" alt="当前行中心距歌词区顶部 42%">
  <a href="docs/screenshots/fantasy-dark.jpg"><img src="docs/screenshots/type-detail.jpg" width="61.5%" alt="深色模式下的歌词局部，点击查看完整页面"></a>
</p>

<p align="center"><sub>歌词焦点位于可视区顶部往下约 42% 处　／　点击右侧局部查看深色完整播放页</sub></p>

歌词区把当前行略微抬高到**中线以上**，把更多余量留给即将唱到的下一句。切换行时，列表由弹簧物理模型驱动滚动，带一点自然的惯性和阻尼。如果某句歌词很长发生折行，或者临时打开了翻译和罗马音，播放器会重新测量行高，把整组文字的视觉中心拉回同一条基准线。

当前行保持完全清晰，远离焦点的行会按距离逐级缩小、变淡并轻微模糊——唱过的行淡得比未唱的行更快一些，视线自然会往前看。

<sub><img src="docs/press/dots.svg" width="39" alt=""></sub> **间奏与自由浏览**　遇到较长的纯音乐前奏或间奏，下一句上方会出现三个律动圆点提示等待。用滚轮上下翻看整首歌词时，周围几行会自动恢复清晰。停手几秒后，视图再平滑回到当前播放位置。

<sub><img src="docs/press/shift.svg" width="25" alt=""></sub> **逐字推进**　歌词数据沿用 `@applemusic-like-lyrics/core` 的结构。只要音源带有逐字时间轴，高亮就会顺着每个字平缓扫过，并在字尾留一点短暂余晖。普通 LRC 则干净地按行同步。

**原文、中文翻译和罗马音**可以各自独立开关，关掉原文时，翻译或罗马音会自动放大成主行。

**时间微调**　如果蓝牙耳机有延迟，可以在「歌词」设置里以 `0.1 秒` 为步进微调本机偏移（不影响房间里的其他人）。拥有进度控制权时，直接点任意一句歌词，整个房间都会跳到那一句，跳转时会自动扣掉你的个人偏移量。

<p align="center">
  <img src="docs/press/rule-a3.svg" width="100%" alt="">
</p>

<a name="motion"></a>

## <sub><img src="docs/press/a3.svg" width="57" alt="A3"></sub> 切歌的节奏，以及可调的一切

很多人注意不到切歌瞬间的生硬感，直到把它拆开来做才会发现差别有多大。

<p align="center">
  <a href="docs/screenshots/nurture.jpg"><img src="docs/screenshots/nurture.jpg" width="49%" alt="Porter Robinson《Look at the Sky》浅色模式"></a>
  <a href="docs/screenshots/nurture-dark.jpg"><img src="docs/screenshots/nurture-dark.jpg" width="49%" alt="Porter Robinson《Look at the Sky》深色模式"></a><br>
  <img src="docs/press/nurture.svg" width="100%" alt="《Nurture》浅色与深色模式色样对照">
</p>

<p align="center"><sub><b>Porter Robinson</b>　Look at the Sky · <i>Nurture</i>　　浅色模式 / 深色模式</sub></p>

在音趴里，切歌时**旧歌名先退场，歌词稍晚半拍跟上**。新封面淡入到位之后，四周的流动背景还会继续平滑过渡一小段时间才落定。

<p align="center">
  <img src="docs/press/cut.svg" width="100%" alt="切歌时序，旧文字层保留 600 毫秒，新封面淡入 640 毫秒，背景色过渡 820 毫秒">
</p>

为了减少网络慢导致的「封面换好了、过两秒背景又突然闪变」的割裂感，播放器会提前解码下一首歌的封面，并在内存中缓存最近的配色结果。如果新色板实在算得太晚，宁可先沿用当前背景，也不硬切。

如果这首歌有可用的**动态封面**，播放时封套会淡入循环视频。开启**音乐律动**后，封面外圈的光晕会随着歌曲低频分析结果轻微起伏，即便把背景流动冻结住，光晕也能独立响应鼓点。播放条里还提供了可选的**波形进度条**，等音频分析就绪后自动替换普通滑块。

<sub><img src="docs/press/spark.svg" width="18" alt=""></sub> **外观与背景设置**　<sub>仅保存于当前浏览器，互不干扰</sub>

<a href="docs/screenshots/appearance.jpg"><img align="right" src="docs/screenshots/appearance.jpg" width="47%" alt="外观与背景设置面板"></a>

每个人对界面浓淡的偏好不一样，所以把主要的视觉参数都放进了右上角的设置面板里。

- **浅色 / 深色与主题色**　除默认松石绿外提供多套预设和自定义色板，用来决定按钮与高亮控件的色调。播放页背景依然交给封面本身。
- **背景强度与流速**　强度支持 `0%–150%`（超过 100% 会进一步提高饱和度），流速支持 `0–2x`，也可以一键「冻结」让渐变停在当前画面，切歌时只换色不流动。
- **毛玻璃与折射材质**　弹窗和浮层保留磨砂效果，支持的浏览器还会在小按钮边缘显示 Glasswork 折射。面板模糊度可以在 `0%–200%` 之间调节。

系统如果开启了「减少动态效果」，背景流动、切歌缓动和封面跨窗飞行都会自动简化，保证观感稳定。

<br clear="all">

<details>
<summary><strong>动效性能与细节控制</strong>　<sub>切歌时序 · 缓存 · 低配回退</sub></summary>

- **预解码与防闪烁**　播放器缓存最近 32 张封面的调色结果，并提前请求下一首封面的图像解码。已有配色时，若新曲色板在切歌 420 ms 后才就绪，则跳过本次背景重绘。
- **硬件自适应**　在逻辑处理器不超过 4 个的设备上，自动简化弹窗动效并跳过封面跨窗飞行。带折射效果的按钮移除时会释放对应的 SVG 滤镜，使用滚轮或调整窗口大小时会清理封面过渡副本。

[切歌时序与播放舞台](https://github.com/Wynstella/better-music-party/blob/main/music-party/src/components/musicplayer.tsx)　·　[歌词舞台](https://github.com/Wynstella/better-music-party/blob/main/music-party/src/components/lyricstage.tsx)　·　[动态封面与律动](https://github.com/Wynstella/better-music-party/blob/main/music-party/src/components/trackfx.tsx)

</details>

<p align="center"><sub><a href="docs/screenshots/appearance.jpg">外观设置原图</a>　 ／　 <a href="docs/guide.md#display">完整显示参数</a>　 ／　 <a href="#library">翻到 B 面　↓</a></sub></p>

<p align="center">
  <a href="#library"><img src="docs/press/side-b.svg" width="100%" alt="Side B"></a>
</p>

<a name="library"></a>

## <sub><img src="docs/press/b1.svg" width="57" alt="B1"></sub> 线上曲库、本地无损，以及直通声卡

好看的壳子下面，音源和回放能力得跟得上日常使用。

音趴以**网易云音乐**为核心在线音源（Docker 部署也支持按需扩展 QQ 音乐和哔哩哔哩音源）。点歌面板支持[搜歌](docs/screenshots/search-desktop.jpg)、翻看歌手主页、热门曲目、每日推荐和个人歌单。

点进一张专辑，封面旁会露出一截黑胶唱片，曲目按原始专辑顺序排列，可以单曲点播，也能一键把整张专辑顺序或随机加入队列，或者直接分享到房间聊天里。

扫码登录自己的账号后，播放栏里的红心可以直接把当前歌收进自己的网易云「我喜欢的音乐」，房间里的拇指点赞则单独计数，两个动作分开不串味。

<p align="center">
  <a href="docs/screenshots/collection.jpg"><img src="docs/screenshots/collection.jpg" width="46.4%" alt="共享曲库专辑封面视图"></a>
  <a href="docs/screenshots/album.jpg"><img src="docs/screenshots/album.jpg" width="51.6%" alt="周杰伦《范特西》专辑详情页"></a>
</p>

<p align="center"><sub><samp>LOCAL LIBRARY</samp>　共享曲库 · 按封面浏览　　／　　<samp>ALBUM VIEW</samp>　专辑详情与整张点播</sub></p>

<details>
<summary><strong>本地无损的两种用法</strong>　<sub>临时拖入点歌 · 共享本地曲库</sub></summary>

如果你电脑里存了不少无损文件或者流媒体上找不到的版本，本地曲库有两种用法。

- **临时拖入点歌**　直接把音频文件（支持 FLAC、WAV、MP3、M4A、OGG、Opus，单首上限 300 MB）和可选的同名 `.lrc` 歌词拖进点歌窗口，上传后房间里所有人都能同步听到这个版本。
- **房主本地曲库与共享**　房主可以按文件夹、歌手、首字母或专辑封面墙浏览整座本地音乐库，并用网易云资料自动补全歌手、专辑和封面。**补全结果只写入曲库索引，绝不改动你的原始音频文件。** 开启「共享本地曲库」后，朋友可以直接在「共享曲库」里按封面翻找点歌，文件管理权限依然留在房主手里。

</details>

网页浏览器听歌已经够方便，但如果你桌面上接了 **USB DAC（小尾巴或解码耳放）**，或者习惯在干活时盯着任务栏看一句歌词，可以顺手装上配套的 [Windows 音频助手](https://github.com/Wynstella/better-music-party/blob/main/docs/audio-output.md)（`BetterMusicParty.Audio.exe`）。

<details>
<summary><strong>Windows 音频助手与桌面扩展</strong>　<sub>mpv · WASAPI · 任务栏歌词</sub></summary>

- **本机 mpv 与 WASAPI 输出**　在网页里填入助手显示的 8 位配对码，再开启「使用 mpv 本地播放」。可以选用已有的 `mpv.exe`，也可以让助手下载并校验便携版。网页里可以直接切换输出设备和 **WASAPI 共享 / 独占模式**。房间同步、切歌、逐字歌词全部照旧，只有声音走你选定的本地声卡。
- **Windows 11 任务栏迷你播放器**　配对后可开启[任务栏歌词条](https://github.com/Wynstella/better-music-party/blob/main/docs/taskbar-mini.md)，在主屏底部任务栏空白处显示缩略封面、歌名和实时歌词。它只读探测系统图标位置并自动避让，不修改 Explorer 或任何任务栏美化工具。鼠标移上去能直接暂停、切歌或点红心，全屏看视频或空间不足时自动让位。浏览器播放和 mpv 播放都支持。

</details>

<p align="center">
  <img src="docs/press/rule-b2.svg" width="100%" alt="">
</p>

<a name="room"></a>

## <sub><img src="docs/press/b2.svg" width="57" alt="B2"></sub> 同步一起听，也记下听过的歌

多人听歌最怕进度老是飘、时不时卡顿重拉。人一多，还怕一个人连点十几首歌把队全占了。

音趴的房间后端用 ASP.NET Core + SignalR 维护一条统一的播放时间线。前端时钟对网络抖动做了容错和连续性校验——小范围误差不乱跳，连续确认漂移才会校正，避免听歌时被频繁「拉进度」打断。

<p align="center">
  <a href="docs/screenshots/queue.jpg"><img src="docs/press/up-next.webp" width="100%" alt="待播列表封面带，点击查看完整播放列表与预计开播时间"></a>
</p>

<p align="center"><sub>点击上方封面查看桌面端<a href="docs/screenshots/queue.jpg">实机播放列表与预计开播时间</a></sub></p>

操作上，音趴把「影响大家」和「只影响自己」划得很清楚。

<sub><img src="docs/press/pair.svg" width="26" alt=""></sub> **全房间同步**　所有人听同一首歌的同一段。切歌、拖动进度、置顶、拖拽排序或删歌会同步给在场成员，房主可以在「房间管理」里按项开关访客权限。聊天输入框旁的小钟图标能把当前歌名和播放进度直接引用进消息里，聊到某段编曲或副歌时不用再手动报时间。

<sub><img src="docs/press/solo.svg" width="26" alt=""></sub> **个人独立控制**　临时有事按暂停，房间照常往下播，回来继续听会自动追上大家当前的进度。音量、音质档位、歌词偏移、外观设置和本地声卡输出都可以各自调节。

人少时用**顺序播放**，按提交时间顺序放，适合连听整张专辑。人多时切到**轮流点歌**，系统按点歌人分轮次穿插排布，每人每轮先放一首，同时保留各自的点歌次序。

桌面端待播列表会实时算出每首歌的**预计开播时间**，有人切歌或调整顺序时自动重算。房主还可以限制单人待播上限，或开启「空队列自动续播」，在队列播完后用相似歌曲或房间电台接着放。

<details>
<summary><strong>轮流点歌示例</strong>　<sub>同一轮每人一首，实时推算开播时间</sub></summary>

| 开播 | 曲名 / 歌手 | 点歌人 |
| :-- | :-- | :-- |
| <samp>22:15</samp> | **群青**<br><sub>YOASOBI</sub> | River<br><sup>第 1 轮</sup> |
| <samp>22:19</samp> | **Look at the Sky**<br><sub>Porter Robinson</sub> | Mika<br><sup>第 1 轮</sup> |
| <samp>22:25</samp> | **打上花火**<br><sub>Daoko / 米津玄師</sub> | 小舟<br><sup>第 1 轮</sup> |
| <samp>22:29</samp> | **Sea Of Voices**<br><sub>Porter Robinson</sub> | 小满<br><sup>第 1 轮</sup> |
| <samp>22:34</samp> | **夜曲**<br><sub>周杰伦</sub> | River<br><sup>第 2 轮</sup> |
| <samp>22:38</samp> | **No Fear No More**<br><sub>Madeon</sub> | Mika<br><sup>第 2 轮</sup> |

[轮流点歌](https://github.com/Wynstella/better-music-party/blob/main/MusicParty/Studio.cs)　·　[播放时钟同步](https://github.com/Wynstella/better-music-party/blob/main/music-party/src/utils/playbackclock.ts)

</details>

### 音乐档案、一起听报告与音乐画像

点右上角头像可以打开**我的音乐档案**。除了按天翻看的听歌日历，还能按最近 7 天、当月、当年或全部时间生成**一起听报告**——统计你听过的时长、常听曲目与歌手、24 小时听歌分布，以及和哪位朋友同听最久、最长的一场音趴听了多久。

如果双方都在隐私设置里同意，还能看到彼此的共同偏好和默契度。报告支持在浏览器里直接导出 `1080 × 1920` 长图，提供封面取色、暮色唱片、松石画报三种配色样式。

<details>
<summary><strong>音乐画像与数据授权</strong>　<sub>封面色谱 · 听歌偏好 · 本地导入</sub></summary>

如果你愿意在「隐私与数据」里按栏目开启授权，浏览器还会结合你的网易云听歌记录在本地生成**音乐画像**（包含封面色谱、偏好变化，样本充足时还会显示六维雷达）。

云端查询会经过房间服务器，浏览器只在当前标签页内存中缓存 10 分钟。你可以随时开启「仅本地模式」关闭报告的额外查询，也可以直接导入本地 JSON 清单。详细统计口径与隐私说明见 [Beta 3.0 文档](https://github.com/Wynstella/better-music-party/blob/main/docs/beta-3.0.md) 和 [隐私与备份说明](docs/guide.md#privacy)。

</details>

<p align="center">
  <img src="docs/press/rule-b3.svg" width="100%" alt="">
</p>

<a name="host"></a>

## <sub><img src="docs/press/b3.svg" width="57" alt="B3"></sub> 自己搭一间房

每个部署实例对应一间独立的音乐房。房主需要准备一台听歌期间保持开机的电脑或服务器，以及一个可用的网易云音乐账号（可播曲目与最高音质取决于音源及账号本身权限）。朋友加入时不需要装任何东西，打开链接就能听。

> [!NOTE]
> **关于版本差异**　本文展示的界面和功能（音乐档案、轮流点歌、新版共享曲库、任务栏播放器等）对应仓库的 **`main` 分支**。指南里链接的免编译 [Windows x64 压缩包](docs/guide.md#release) 为 **Beta 2.0**，界面和功能会旧一些。想体验完整新版，建议通过下面的源码或 Docker 方式部署。

| 部署方式 | 默认端口 | 适合场景 |
| :-- | --: | :-- |
| [Windows 源码启动](docs/guide.md#windows)<br><sub>`main`</sub> | `5000` | 自用电脑，带图形启动器与本地曲库 |
| [Docker Compose](docs/guide.md#docker)<br><sub>`main`</sub> | `2706` | 服务器或 NAS 长期开房，可扩展音源 |
| [Windows x64 压缩包](docs/guide.md#release)<br><sub>Beta 2.0</sub> | `5000` | 免编译试用，内置 Node.js 与 .NET 运行时 |

<details>
<summary><strong>部署准备</strong>　<sub>Windows 运行环境 · Docker 数据卷</sub></summary>

**Windows 源码运行**　准备好 Git、Node.js 24 和 .NET 10 SDK，构建前端与后端并发布启动器后，将启动器留在仓库目录运行，填入房主的网易云 Cookie，点击「启动音乐房间」即可。完整命令见 [Windows 源码指南](docs/guide.md#windows)。

**Docker Compose 部署**　克隆仓库后，在根目录新建仅自己可读的 `.env` 文件写入 `MUSICPARTY_NETEASE_COOKIE`。**长期使用前请务必通过 `docker-compose.override.yml` 给后端的 `DataPath` 挂载持久卷**，否则重建容器会丢失房间记录与密钥。完整配置及 QQ 音乐 / 哔哩哔哩扩展见 [Docker 指南](docs/guide.md#docker)。

</details>

<sub><img src="docs/press/shift.svg" width="25" alt=""></sub> **拉朋友进房**　先在本机打开房间点一首歌确认能出声，再在网页「账号与设置 → 账号与歌单」里用同一网易云账号扫码登录，确认「房间管理」菜单出现。随后通过 HTTPS 反向代理或内网穿透（如 SakuraFrp）将外网入口指到房间端口（Windows `5000` / Docker `2706`），自己从外网地址打开确认正常后，再在「聊天与邀请」里复制链接发给朋友。

<details>
<summary><strong>常见问题速查</strong>　<sub>外网连不上 / 进房没声音 / 权限缺失</sub></summary>

- **朋友打不开链接或一直显示连接中**　确认发出的不是 `localhost` 或 `127.0.0.1`。如果页面能加载但不同步，检查反向代理是否正确转发 `/music`、`/api` 与静态资源，且没有提前掐断 SignalR 长轮询。只需暴露房间主端口，内部端口 `3001`、`3002` 与本地音频助手端口 `47836` 不要对外开放。
- **歌词在走但没有声音**　浏览器通常会拦截首次自动播放，把鼠标移到底部播放条点一次播放即可。同时开了多个房间标签页时，点击播放也会把声音切换到当前页。
- **能点歌但看不到「房间管理」**　仅填写公开用户 ID 只能看歌单，房主身份需要用开房时对应的网易云账号在网页内扫码验证。

更多排查步骤、备份与升级注意事项见 [使用指南 · 常见问题](docs/guide.md#faq)。

</details>

<p align="center">
  <img src="docs/press/end.svg" width="100%" alt="唱片尾纹">
</p>

<p align="center"><a href="#cover"><strong>↑　回到封面</strong></a>　 <samp>BMP–002　/　33⅓</samp></p>

<p align="center"><a href="docs/guide.md">使用指南</a> · <a href="https://github.com/Wynstella/better-music-party/blob/main/docs/audio-output.md">音频助手</a> · <a href="https://github.com/Wynstella/better-music-party/blob/main/docs/taskbar-mini.md">任务栏播放器</a> · <a href="docs/guide.md#privacy">隐私与备份</a> · <a href="https://github.com/Wynstella/better-music-party/blob/main/CHANGELOG.md">更新记录</a> · <a href="https://github.com/Wynstella/better-music-party/issues">问题反馈</a></p>

<p align="center"><sub>网页播放器基于 Next.js、React 与 Chakra UI 构建，房间服务基于 ASP.NET Core 与 SignalR。</sub><br>
<sub>本项目基于 <a href="https://github.com/EveElseIf/MusicParty">EveElseIf/MusicParty</a> 继续开发，感谢 <a href="https://github.com/Binaryify/NeteaseCloudMusicApi">NeteaseCloudMusicApi</a>、Color Thief、Paper Shaders、Glasswork、AMLL 等上游项目与维护者。<a href="docs/guide.md#credits">完整致谢与说明</a></sub><br>
<sub>页面截图来自桌面网页端演示环境，曲目资料、封面与片头署名来自本地曲库，播放使用静音轨，成员及点歌记录为演示数据。项目本身不提供任何音乐文件，请仅播放与分享你有权使用的内容。</sub></p>
