// server —— HttpServer 路由：列表页 / 流式下载 / 裸 PUT 上传
//
// 路由：
//   GET  /          手机端列表页（内联 CSS/JS，无外链资源）：文件链接 + 上传区
//   GET  /f/<id>    流式下载（64KB 块）；单区间 Range（手机浏览器预览视频必需）；
//                   Content-Disposition 带 RFC 5987 filename*（中文文件名不乱码）
//   PUT  /up?name=<相对路径>   手机→电脑上传：req.body（ReadableStream）直接管道
//                   写盘，不整包缓冲，GB 级安全。页面端用 fetch PUT（File 作 body），
//                   甩开 multipart 解析——两端都是自己的，无兼容包袱。
import { PtrArrayBuffer } from 'quickwin/lib/ffi/ctype.js'
import 'quickwin/lib/polyfill.js'   // URL / URLSearchParams / TextEncoder（上传路径解析、写配置）
import { createServer } from 'quickwin/lib/http-server.js'
import type { ServerHandler } from 'quickwin/lib/http-server.js'
import mobileHtml from './web/mobile.html' with { type: 'text' }   // rolldown 内联成字符串（build.ts 开 experimental.importAttributes）
import * as shares from './shares.js'
import * as texts from './texts.js'
import * as recv from './recv.js'
import * as wfile from './wfile.js'

const CHUNK = 65536
const TEXT_MAX = 64 * 1024   // 共享文字上限（64KB），超出返回 413

export let uploadDir = ''   // 启动时 setUploadDir 注入（配置里的 uploads，缺省 exe 同级）；
                            // UI 上换目录也会再次注入，server 立即改走新目录

export function setUploadDir(dir: string): void {
    uploadDir = dir
    wfile.mkdirs(uploadDir)
}

// 传输密码（空=不加密）：电脑端设置页注入；手机页未输对前功能被禁用。
// 局域网明文传递（与 URL 同级别），仅防误收/他人蹭传，非加密。
let pw = ''
export function setPw(p: string): void { pw = p }
// 密码经 URL query 传递（?pw=xxx）：fetch 与原生 <a> 下载统一都能带
function pwOk(u: URL): boolean { return pw === '' || u.searchParams.get('pw') === pw }
function forbidden(): Response { return new Response('forbidden', { status: 403 }) }

// ── 小工具 ──

function fmtSize(n: number): string {
    if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB'
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB'
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB'
    return n + ' B'
}

function esc(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Content-Disposition：ASCII 回退 + RFC 5987 filename*（非 ASCII 保真） */
function disposition(name: string): string {
    const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
    return 'attachment; filename="' + ascii + '"; filename*=UTF-8\'\'' + encodeURIComponent(name)
}

/** 上传相对路径清洗：拒绝对路径/盘符/..；段间统一反斜杠。非法 → '' */
function sanitizeRel(raw: string): string {
    if (!raw || raw.startsWith('/') || raw.startsWith('\\')) return ''
    const parts = raw.split(/[\\/]+/).filter((p) => p !== '' && p !== '.')
    if (parts.length === 0) return ''
    for (const p of parts) {
        if (p === '..' || /^[a-zA-Z]:$/.test(p)) return ''
    }
    return parts.join('\\')
}

// ── 列表页 ──

/** 「接收文件」卡片内容：首屏渲染与 /list 轮询共用 */
function listFragment(): string {
    const items = shares.all()
    const lis = items.map((e) =>
        '<li><label><input type="checkbox" class="dl" data-id="' + e.id
        + '" data-rel="' + esc(e.rel) + '" data-size="' + e.size + '"></label>'
        + '<a href="/f/' + e.id + '/' + encodeURIComponent(e.rel) + '" data-rel="' + esc(e.rel) + '" data-size="' + e.size + '">'
        + esc(e.rel) + '</a><span>' + fmtSize(e.size) + '</span></li>'
    ).join('')
    if (items.length === 0) {
        return '<p class="empty">暂无文件，传输后自动刷新</p>'
    }
    return '<div class="dlbar"><label><input type="checkbox" id="selall">全选</label>'
        + '<button id="dlsel" disabled>下载选中</button></div>'
        + '<ul>' + lis + '</ul>'
}

function listHtml(): Response {
    // 当前文字直出首屏：无 JS / 轮询失败（如 IE 无 fetch）时也能看到内容
    const curText = texts.get().text
    const curTs = texts.get().ts
    const textBody = curText
        ? esc(curText)
        : '<span class="empty">（暂无文字）</span>'
    // 页面模板在 src/web/mobile.html（rolldown `with {type:'text'}` 内联成字符串），
    // 6 处动态内容用 {{...}} 占位符在运行时替换（split/join 避免 $ 被当替换模式）
    const html = mobileHtml
        .split('{{TEXT}}').join(textBody)
        .split('{{COPY_ATTR}}').join(curText ? '' : ' disabled')
        .split('{{FILES}}').join(listFragment())
        .split('{{PW}}').join(pw ? '1' : '0')
        .split('{{TTS}}').join(String(curTs))
        .split('{{VER}}').join(String(shares.version()))
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
}

// ── 下载 ──

function download(id: number, range: string | null, headOnly: boolean): Response {
    const e = shares.get(id)
    if (!e) return new Response('not found', { status: 404 })
    const fd = wfile.openRead(e.abs)
    if (!fd) return new Response('cannot open', { status: 404 })
    const size = e.size

    let start = 0, end = size - 1, partial = false
    const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null
    if (m && (m[1] !== '' || m[2] !== '')) {
        if (m[1] === '') {          // bytes=-N：末尾 N 字节
            const n = parseInt(m[2], 10)
            start = size > n ? size - n : 0
            end = size - 1
        } else {
            start = parseInt(m[1], 10)
            end = m[2] === '' ? size - 1 : Math.min(parseInt(m[2], 10), size - 1)
        }
        if (size === 0 || start >= size || start > end) {
            wfile.close(fd)
            return new Response('range not satisfiable', {
                status: 416,
                headers: { 'Content-Range': 'bytes */' + size },
            })
        }
        partial = true
    }
    const len = end - start + 1

    const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': disposition(e.rel),
        'Accept-Ranges': 'bytes',
        'Content-Length': String(len),
    }
    if (partial) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size

    if (headOnly) {
        wfile.close(fd)
        return new Response(null, { status: partial ? 206 : 200, headers })
    }
    if (len === 0) {
        wfile.close(fd)
        return new Response(null, { status: partial ? 206 : 200, headers })
    }

    if (start > 0) wfile.seek(fd, start)
    let pos = start
    let closed = false
    const body = new ReadableStream<Uint8Array>({
        pull(controller) {
            if (closed || pos > end) {
                controller.close()
                return
            }
            const want = Math.min(CHUNK, end - pos + 1)
            const buf = new PtrArrayBuffer(want)
            const n = wfile.read(fd, buf, want)
            if (n <= 0) {
                closed = true
                wfile.close(fd)
                controller.close()
                return
            }
            pos += n
            // n < want 时按实际读取数截断（尾块）
            controller.enqueue(n === want
                ? new Uint8Array(buf)
                : new Uint8Array(buf.slice(0, n)))
        },
        cancel() {
            if (!closed) {
                closed = true
                wfile.close(fd)   // 客户端断开/中止：立即释放句柄
            }
        },
    })
    return new Response(body, { status: partial ? 206 : 200, headers })
}

// ── 上传 ──

async function upload(name: string | null, req: Request): Promise<Response> {
    const rel = sanitizeRel(name ?? '')
    if (rel === '') return new Response('bad name', { status: 400 })
    if (!req.body) return new Response('no body', { status: 400 })
    const abs = uploadDir + '\\' + rel
    const dir = abs.slice(0, abs.lastIndexOf('\\'))
    try { wfile.mkdirs(dir) } catch { /* open 时再报错 */ }
    const fd = wfile.openWrite(abs)
    if (!fd) return new Response('cannot write', { status: 500 })
    const reader = req.body.getReader()
    try {
        for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (!value || value.length === 0) continue
            const u8: Uint8Array = value
            let off = 0
            while (off < u8.byteLength) {
                const buf = new PtrArrayBuffer(u8.byteLength - off)
                new Uint8Array(buf).set(u8.subarray(off))
                const n = wfile.write(fd, buf, buf.byteLength)
                if (n <= 0) throw new Error('write failed')
                off += n
            }
        }
    } catch (e) {
        try { wfile.close(fd); wfile.removeFile(abs) } catch { /* 半截文件清理，尽力 */ }
        return new Response('upload failed', { status: 500 })
    }
    wfile.close(fd)
    recv.notifyUpload(rel)   // 桌面侧据此按配置提示（默认关闭）
    shares.addPath(abs, true)   // 收进的文件入共享列表（手机批次）：另一台手机可经电脑中继下载
    return new Response('ok', { status: 201 })
}

// ── 共享文字 ──

function textResponse(): Response {
    return new Response(JSON.stringify(texts.get()), {
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
        },
    })
}

/** PUT /t：body 为 UTF-8 纯文本，超限 413；成功后返回最新 {text, ts} */
async function putText(req: Request): Promise<Response> {
    if (!req.body) return new Response('no body', { status: 400 })
    const reader = req.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
        for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (!value || value.length === 0) continue
            total += value.length
            if (total > TEXT_MAX) {
                try { await reader.cancel() } catch { /* 尽力关闭 */ }
                return new Response('too large', { status: 413 })
            }
            chunks.push(value)
        }
    } catch {
        return new Response('read failed', { status: 500 })
    }
    const all = new Uint8Array(total)
    let off = 0
    for (const c of chunks) { all.set(c, off); off += c.length }
    const st = texts.setFromPhone(new TextDecoder('utf-8').decode(all))
    return new Response(JSON.stringify(st), {
        status: 200,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
        },
    })
}

// ── 路由 ──

export function buildHandler(): ServerHandler {
    return async (req) => {
        try {
            const u = new URL(req.url, 'http://lanfile/')
            const path = u.pathname
            if (req.method === 'GET' || req.method === 'HEAD') {
                if (path === '/' || path === '') return listHtml()
                // 密码验证：手机页输入密码后请求，返回 {ok}；未设密码恒 ok
                if (path === '/pw') {
                    const ok = pw === '' || u.searchParams.get('pw') === pw
                    return new Response(JSON.stringify({ ok }), {
                        headers: {
                            'Content-Type': 'application/json; charset=utf-8',
                            'Cache-Control': 'no-store',
                        },
                    })
                }
                // 手机端轮询：版本号 + 列表片段（只换列表区，不整页刷新以免丢输入）
                if (path === '/v') {
                    if (!pwOk(u)) return forbidden()
                    return new Response(JSON.stringify({ v: shares.version() }), {
                        headers: {
                            'Content-Type': 'application/json; charset=utf-8',
                            'Cache-Control': 'no-store',
                        },
                    })
                }
                if (path === '/list') {
                    if (!pwOk(u)) return forbidden()
                    return new Response(listFragment(), {
                        headers: {
                            'Content-Type': 'text/html; charset=utf-8',
                            'Cache-Control': 'no-store',
                        },
                    })
                }
                if (path === '/t') {
                    if (!pwOk(u)) return forbidden()
                    const since = u.searchParams.get('since')
                    if (since !== null && Number(since) === texts.get().ts) {
                        return new Response(null, {
                            status: 204,
                            headers: { 'Cache-Control': 'no-store' },
                        })
                    }
                    return textResponse()
                }
                // 文件名段（/<rel>）可选：URL 尾部带真实文件名让移动 webview 正确命名，
                // 避免「不认 download 属性 + RFC5987」时 fallback 成 .bin。
                const m = /^\/f\/(\d+)(\/.*)?$/
                    .exec(path)
                if (m) {
                    if (!pwOk(u)) return forbidden()
                    return download(parseInt(m[1], 10),
                        req.headers.get('range'), req.method === 'HEAD')
                }
            }
            if (req.method === 'PUT' && (path === '/up' || path === '/up/')) {
                if (!pwOk(u)) return forbidden()
                return await upload(u.searchParams.get('name'), req)
            }
            if (req.method === 'PUT' && path === '/t') {
                if (!pwOk(u)) return forbidden()
                return await putText(req)
            }
            if (req.method === 'POST' && path === '/batch') {
                if (!pwOk(u)) return forbidden()
                shares.clearPhone()   // 新手机上传批次开始：清掉上一批（磁盘文件不动）
                return new Response('ok', { status: 200 })
            }
            return new Response('not found', { status: 404 })
        } catch (e) {
            return new Response('error: ' + String(e), { status: 500 })
        }
    }
}

export function startServer(port: number): { port: number; fallback: boolean } {
    const server = createServer(buildHandler())
    let real = server.listen(port) === 0 ? port : -1
    let fallback = false
    if (real < 0) {
        // 端口被占（多半是另一个 lanfile）→ 系统分配
        if (server.listen(0) === 0) {
            real = server.address()?.port ?? -1
            fallback = true
        }
    }
    if (real < 0) throw new Error('listen failed')
    return { port: real, fallback }
}
