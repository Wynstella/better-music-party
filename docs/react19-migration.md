# React 19 迁移计划

本次保留 Next.js 16.5.1、React 和 React DOM 18.3.1。升级在独立分支和隔离端口进行，保留现有启动包作为回退版本。

1. 用 npm ls 核对 Chakra UI 2、Emotion、Framer Motion 6 和歌词组件的 peerDependencies。先将不兼容的依赖升级至支持 React 19 的版本，每项单独回归。若需跨 Chakra 大版本，先单独迁移 Drawer、Portal、Accordion、焦点管理及主题。
2. 同时升级 react、react-dom 及两者的 @types 至兼容的 19.x，提交锁文件。保留 Pages Router。排查全局 JSX 命名空间、无初始值的 useRef、隐式返回 DOM 节点的 ref 回调以及已移除的 ReactDOM API。
3. 在干净目录执行 npm ci、npx tsc --noEmit、npm run build，确认无 peer 冲突。重建桌面包的 Web 运行依赖和入口，禁止混用 React 18 的 node_modules。
4. 用模拟房间验证普通与沉浸歌词、双轨切歌、后台恢复、mpv 切换、重复挂载时的事件解绑、弹层焦点、拖动排序、红心、下载进度和重连。比较亮暗主题截图与控制台水合警告，确认单次操作只发送一次。
5. 任一播放中断、重复点歌、弹层失焦或构建失败均暂停发布。回退时整体恢复旧 Web 包与对应锁文件，不改房间数据。
