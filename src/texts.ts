// texts —— 共享文字（最新一条）：手机网页与桌面「文字」页签共用
//
// 语义是"共享剪贴板"：只保留最新一条，任何一侧修改都会覆盖上一条。
// ts 用于手机端轮询去重（GET /t?since=<ts> 无变化返回 204）；单调递增，
// 避免同一毫秒内两次写入让轮询漏掉后一次。
// 服务端与 UI 在同一事件循环，set() 直接回调桌面刷新，不需要 IPC。
export interface TextState {
    text: string
    ts: number
}

let cur: TextState = { text: '', ts: 0 }
let onChange: (() => void) | null = null
let onPhoneFn: (() => void) | null = null   // 手机发来新文字（PUT /t）时通知：App 层据此切文字页签/自动复制
let lastFromPhone = false   // 最近一次 set 是否来自手机（PUT /t）；UI 据此区分"收到手机文字"

/** UI 注册刷新回调（传 null 注销）；文字变化后调用 */
export function onUpdate(fn: (() => void) | null): void {
    onChange = fn
}

/** App 注册"手机发来文字"回调（传 null 注销）；与 onUpdate 独立，页面未挂载时也能感知 */
export function onPhoneText(fn: (() => void) | null): void {
    onPhoneFn = fn
}

export function get(): TextState {
    return cur
}

/** 写入新文字；内容未变时不改 ts、不触发刷新（避免无意义的轮询响应） */
export function set(text: string): TextState {
    if (text === cur.text) return cur
    cur = { text, ts: Math.max(Date.now(), cur.ts + 1) }
    if (onChange) onChange()
    return cur
}

/** 手机端写入（PUT /t）：标记来源，UI 可据此在回显时区分"收到手机文字"。
 *  内容未变时不标来源（与 set 的提前 return 一致）：避免标记残留到下一次
 *  onUpdate（可能是电脑本地编辑触发）被 takeFromPhone 误消费。 */
export function setFromPhone(text: string): TextState {
    if (text === cur.text) return cur
    lastFromPhone = true
    const r = set(text)
    if (onPhoneFn) onPhoneFn()
    return r
}

/** 读并清除"最近一次来自手机"标记（onUpdate 回显时判断；本地编辑 set 不设标记） */
export function takeFromPhone(): boolean {
    const v = lastFromPhone
    lastFromPhone = false
    return v
}
