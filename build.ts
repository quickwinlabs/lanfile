/// <reference types="node" />
// 构建：rolldown 打包 → 图标盖进底座 exe → brotli 内嵌
// 完整版 dist/<APP_NAME>.exe；设 LIVE_BASE（多个用逗号分隔）另产 live 版与下载页
// 内嵌格式：[exe][brotli(js)][u32 长度]["QWBR"]
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { brotliCompressSync } from 'node:zlib'
import { rolldown } from 'rolldown'
import { setIcon } from './icon.ts'
import { APP_NAME } from './src/config.ts'

// 换底座就改 BASE（可选 x64 | x64-nowasm | x86 | x86-nowasm）
const BASE = 'x86-nowasm'
const BASES = {
    'x64': 'qwin.exe',
    'x64-nowasm': 'qwin-nowasm.exe',
    'x86': 'qwin-x86.exe',
    'x86-nowasm': 'qwin-nowasm-x86.exe',
} as const

const ENTRY = 'src/main.tsx'
const ENTRY_LIVE = 'src/entry.ts'   // live 入口：只 import(main.tsx)，据此拆 chunk
const OUT = 'dist'
const ICON_SVG = 'assets/icon.svg'
// exe 文件名跟 src/config.ts 的 APP_NAME（脚手架按项目名改写）；sanitize 防手改出非法文件名
const appName = APP_NAME.replace(/[^a-z0-9._-]+/gi, '-') || 'app'
// 设成 GitHub Pages 地址（多个用逗号分隔）才产 live 版；CI 会自动推断
// 逗号在 base URL 里不会出现；每项去首尾空白（容忍 ", "）和尾部斜杠
const LIVE_BASES = (process.env.LIVE_BASE || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean)

// exe 运行时提供的内置模块；NODE_ENV/DEBUG 走生产版
const EXTERNALS = ['gui', 'std', 'os', 'sock', 'ffi', 'wolfssl', 'brotli']
// 构建时间（UTC+8，YYYY-MM-DD HH:mm）：设置页展示。define 注入为字符串字面量。
// 偏移 +8h 后用 getUTC* 取，无论构建机时区都显示北京时间。
const now = new Date(Date.now() + 8 * 3600 * 1000)
const pad2 = (n: number) => String(n).padStart(2, '0')
const buildTime = `${now.getUTCFullYear()}-${pad2(now.getUTCMonth() + 1)}-${pad2(now.getUTCDate())} ${pad2(now.getUTCHours())}:${pad2(now.getUTCMinutes())}`
const TRANSFORM = {
    jsx: 'react-jsx',
    define: {
        'process.env.NODE_ENV': '"production"',
        DEBUG: 'false',
        __BUILD_TIME__: JSON.stringify(buildTime),
    },
} as const

// BASE 必须是 BASES 的键（字面量），改错类型检查会拦（TS7053）
const exeName = BASES[BASE]
const exeSrc = `node_modules/quickwin/${exeName}`
// 底座缺失会在下方 readFileSync(exeSrc) 抛 ENOENT

/** [exe][brotli(js)][u32 长度]["QWBR"] */
function embed(exe: Buffer, js: Buffer): Buffer {
    const packed = brotliCompressSync(js)
    const tail = Buffer.alloc(8)
    tail.writeUInt32LE(packed.length)
    tail.write('QWBR', 4, 'ascii')
    return Buffer.concat([exe, packed, tail])
}

// QuickWin 不是浏览器也不是 Node：用中性平台，避免命中依赖的 browser/node 条件
// （browser 会把引用 DOM 的专属入口打进来，QuickWin 没有 DOM）；neutral 默认不解析
// mainFields，当前依赖都走 exports 不受影响
// experimental.importAttributes：启用 `import x from './y.html' with { type: 'text' }`
// 把非 JS 资源内联成字符串（server.ts 的手机页模板 src/web/mobile.html 走这里）
const roll = (input: string) => rolldown({
    input,
    external: EXTERNALS,
    platform: 'neutral',
    transform: TRANSFORM,
    experimental: { importAttributes: true },
})

// 图标盖进底座
let exe: Buffer = readFileSync(exeSrc)
if (existsSync(ICON_SVG)) {
    const plainLen = exe.length
    exe = setIcon(exe, ICON_SVG)
    console.log(`[1/3] icon ${ICON_SVG} (+${exe.length - plainLen}B)`)
} else {
    console.log(`[1/3] icon skipped (${ICON_SVG} 不存在)`)
}

// 完整版（单文件，动态 import 全内联）
console.log(`[2/3] rolldown full (base=${BASE} -> ${exeName})`)
rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })
await (await roll(ENTRY)).write({ file: `${OUT}/app.js`, format: 'es', codeSplitting: false })
const js = readFileSync(`${OUT}/app.js`)
const full = embed(exe, js)
writeFileSync(`${OUT}/${appName}.exe`, full)
console.log(`      ${OUT}/${appName}.exe: ${exeName} ${exe.length}B + js ${js.length}B -> brotli -> ${full.length}B`)

// live 版（入口 + hash chunk；exe 只内嵌远程 loader）
if (LIVE_BASES.length === 0) {
    console.log(`[3/3] live 跳过：设 LIVE_BASE 才产 ${OUT}/ 下的 live 文件`)
} else {
    console.log(`[3/3] live (${LIVE_BASES.join(', ')})`)
    await (await roll(ENTRY_LIVE)).write({
        dir: OUT,
        format: 'es',
        entryFileNames: 'entry.js',
        // --IMM-- 标记内容寻址的不可变 chunk：文件名带内容 hash，服务器可据此配 Cache-Control: immutable
        chunkFileNames: 'chunk-[name]--IMM--[hash].js',
        codeSplitting: {
            groups: [
                { name: 'react-vendor', test: /node_modules[\\/]react[\\/]/, priority: 20 },
                { name: 'vendor', test: /node_modules/, priority: 10 },
            ],
        },
    })
    // 缓存目录挪到 %TEMP%/<APP_NAME>（live loader 在拉 entry.js 前通过运行时必有的
    // HTTP 缓存 API 设置；TEMP/TMP 都没有就不动，走默认的 exe 同级 _cache）。
    // Win32 路径规范化会折叠重复分隔符，不必先去尾斜杠
    const loader =
        `import { getenv } from 'std'\n` +
        `const TEMP = getenv('TEMP') || getenv('TMP')\n` +
        `if (TEMP) __httpCache__.dir = TEMP + ${JSON.stringify('\\' + appName)}\n` +
        `const BASES = ${JSON.stringify(LIVE_BASES)}\n` +
        `for (const base of BASES) {\n` +
        `    try { await import(base + '/entry.js?ts=' + Date.now()); break }\n` +
        `    catch (e) { console.log('live entry load failed:', base, e) }\n` +
        `}\n`
    const liveExe = embed(exe, Buffer.from(loader, 'utf8'))
    writeFileSync(`${OUT}/${appName}-live.exe`, liveExe)
    console.log(`      ${OUT}/${appName}-live.exe: base ${exe.length}B + loader -> ${liveExe.length}B`)
}

// 下载页：把 pages/index.html 里的 {{APP}} 换成 APP_NAME（标题 + 两个下载链接），
// 这样改 config.ts 的 APP_NAME 后重新 build，页面就跟着变
const indexHtml = readFileSync('pages/index.html', 'utf8').replaceAll('{{APP}}', appName)
writeFileSync(`${OUT}/index.html`, indexHtml)
console.log(`      ${OUT}/index.html: {{APP}} -> ${appName}`)

// 下载页配图（可选）：pages/screenshots/ → dist/screenshots/，index.html 用相对路径引用
const SHOTS_SRC = 'pages/screenshots'
if (existsSync(SHOTS_SRC)) {
    cpSync(SHOTS_SRC, `${OUT}/screenshots`, { recursive: true })
    console.log(`      ${OUT}/screenshots: 来自 ${SHOTS_SRC}`)
}
