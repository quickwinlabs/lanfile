// 非 JS 资源的内联模块声明：src/web/*.html 由 rolldown 的
// `experimental.importAttributes` + `with { type: 'text' }` 内联成字符串（default export）
declare module '*.html' {
    const html: string
    export default html
}
