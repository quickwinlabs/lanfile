// shares —— 共享条目表：扁平 id → 磁盘路径
//
// 列表页/下载链接只暴露自增 id，不暴露路径；文件与文件夹统一入表：
// 文件夹在 addPath 时递归展开为多个条目（rel 带相对路径，如 `相册\a.jpg`）。
// 上限保护：深度 8、总数 5000——防止误把整个用户目录拖进来卡死 UI。
import * as wfile from './wfile.js'

export interface ShareEntry {
    id: number
    abs: string     // 磁盘绝对路径（反斜杠规范）
    rel: string     // 列表/下载展示名（含文件夹前缀）
    size: number
    fromPhone: boolean   // 手机上传批次条目：/batch 新批次时整批替换（磁盘文件不动）
}

const MAX_FILES = 5000
const MAX_DEPTH = 8

const entries: ShareEntry[] = []
let nextId = 1
let ver = 0
let onChange: (() => void) | null = null

/** 列表版本：条目增删时递增（手机端轮询据此判断要不要刷新） */
export function version(): number {
    return ver
}

/** UI 注册刷新回调（条目增删后调用） */
export function onUpdate(fn: () => void): void {
    onChange = fn
}

function norm(abs: string): string {
    return abs.replace(/\//g, '\\').replace(/\\+$/, '')
}

/** 已存在同路径（或互为前缀的重复文件夹）时跳过；返回新增条数 */
export function addPath(abs: string, fromPhone = false): number {
    const p = norm(abs)
    if (!p) return 0
    const st = wfile.stat(p)
    if (!st) return 0
    if (entries.some((e) => e.abs === p)) return 0
    let added = 0
    if (st.isDir) {
        added = walkDir(p, '', 0, fromPhone)
    } else {
        if (push(p, p.slice(p.lastIndexOf('\\') + 1), st.size, fromPhone)) added = 1
    }
    if (added > 0 && onChange) { ver++; onChange() }
    return added
}

function push(abs: string, rel: string, size: number, fromPhone: boolean): boolean {
    if (entries.length >= MAX_FILES) return false
    entries.push({ id: nextId++, abs, rel, size, fromPhone })
    return true
}

function walkDir(dir: string, prefix: string, depth: number, fromPhone: boolean): number {
    if (depth > MAX_DEPTH) return 0
    let added = 0
    for (const it of wfile.listDir(dir)) {
        const abs = dir + '\\' + it.name
        const rel = prefix ? prefix + '\\' + it.name : it.name
        if (it.isDir) {
            added += walkDir(abs, rel, depth + 1, fromPhone)
        } else {
            if (push(abs, rel, it.size, fromPhone)) added++
        }
        if (entries.length >= MAX_FILES) break
    }
    return added
}

/** 清空共享条目表（不删磁盘文件）；本来为空则不回调 */
export function clear(): void {
    if (entries.length === 0) return
    entries.length = 0
    nextId = 1
    ver++
    if (onChange) onChange()
}

/** 移除所有手机上传批次条目（磁盘文件不动）；新批次开始前调用，电脑手动条目保留 */
export function clearPhone(): void {
    let removed = 0
    for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i].fromPhone) { entries.splice(i, 1); removed++ }
    }
    if (removed > 0) { ver++; if (onChange) onChange() }
}

export function all(): readonly ShareEntry[] {
    return entries
}

export function get(id: number): ShareEntry | null {
    return entries.find((e) => e.id === id) ?? null
}

export function totalSize(): number {
    return entries.reduce((s, e) => s + e.size, 0)
}
