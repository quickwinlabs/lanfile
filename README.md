# lanfile（局域网文件互传）

电脑开服务、手机浏览器扫码上传 —— 给 Windows（XP+）装一个「扫码收发」。
不依赖网盘、不出外网，单文件 exe，免安装。

- 下载页：<https://quickwinlabs.github.io/lanfile/>
- 底座：[quickwin](https://github.com/quickwinlabs/quickwin)（QuickJS + Win32 运行时）

![Windows 7 下的 lanfile](https://quickwinlabs.github.io/lanfile/screenshots/win7.png)

## 快速开始

```bash
npm install
npm run build        # tsc 类型检查 → rolldown → 图标 → 内嵌，产出 dist\lanfile.exe
dist\lanfile.exe     # 直接运行；-o CON 看 stdout，-o LOG 落日志
```

前置：Node.js/npm 22.18+。

## 功能

- **收**：手机浏览器开窗口里的地址（或扫左侧二维码），选文件上传到 exe 同级 `uploads\`
- **发**：点「添加文件」挑文件或文件夹，手机页「从电脑接收」里点链接下载
- **文字同步**：电脑端「文字」页签可直接编辑；手机页卡片实时同步（只留最新一条）
- **右键共享**：资源管理器右键「通过 lanfile 分享」（设置里可开关）
- **传输密码**（可选）：多人在同一网络时防误传
- **防火墙**：启动检测状态，被拦时提示一键放行（XP 无该接口，静默跳过）
- **单实例**：重复启动把新路径 `WM_COPYDATA` 转发给已有窗口
- **托盘**：最小化藏到托盘（可关）；关窗即退出

## 目录

| 文件 | 作用 |
| --- | --- |
| `src/main.tsx` | 入口：单实例、主窗 `createRoot` + 窗口级消息、UI（`App`/`QrView`/`TextPane`）、托盘 |
| `src/server.ts` | HTTP 服务端（上传/下载/密码门/路径安全） |
| `src/shares.ts` | 待共享文件列表（内存 store + 订阅） |
| `src/recv.ts` | 上传完成事件（提示音 / 通知条） |
| `src/texts.ts` | 共享文字（内存单条，双向同步） |
| `src/netif.ts` | 网卡地址枚举（存地址不存下标，自愈合） |
| `src/qrcode.ts` | lean-qr 出位图（排掉 shift_jis，指定黑白值） |
| `src/ctxmenu.ts` | 资源管理器右键菜单注册表项 |
| `src/wfile.ts` | 文件 stat/remove（替代 3.9 已删的 `os.stat`/`remove`） |
| `src/config.ts` | `APP_NAME`：窗口标题、exe 名、下载页标题的唯一来源 |
| `build.ts` | 底座（默认 `x86-nowasm`）、rolldown 打包、brotli 内嵌、下载页 |
| `icon.ts` | `assets/icon.svg` → ICO（16/32/48 BMP + 256 PNG，XP 只认 BMP） |
| `pages/index.html` | 下载页（`{{APP}}` 由 build.ts 替换） |
| `.github/workflows/ci.yml` | main push 构建并部署 Pages |

## 构建与发布

`npm run build` = `tsc && tsc -p tsconfig.build.json && node build.ts`：

1. 类型检查（运行时不开 DOM：`lib: es2024`、`types: quickwin`）
2. rolldown 打包（`gui`/`std`/`os`/`sock`/`ffi` 等运行时模块 `external`）
3. 图标盖进底座 exe（必须在嵌 JS 前）
4. `[exe][brotli(js)][u32 len]["QWBR"]` 内嵌

push 到 main 时 CI 自动构建并部署 Pages；`LIVE_BASE` 由 CI 推断成
`https://<owner>.github.io/<repo>`，因此额外产出 live 版（启动时拉最新代码，需联网；完整版代码内嵌 exe，可离线使用）
与 `dist/chunk-*.js`。仓库 Pages 的 Source 需设为 **GitHub Actions**。

## License

MIT
