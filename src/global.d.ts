// 非 JS 资源的内联模块声明：src/web/*.html 由 rolldown 的
// `experimental.importAttributes` + `with { type: 'text' }` 内联成字符串（default export）
declare module '*.html' {
    const html: string
    export default html
}
// 构建时间（build.ts define 注入，字符串字面量）：设置页展示
declare const __BUILD_TIME__: string
