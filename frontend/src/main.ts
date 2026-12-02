import { createApp } from 'vue'
import App from './App.vue'
import PerfOverlay from './components/PerfOverlay.vue'
import UsageOverlay from './components/UsageOverlay.vue'
import TrayPopover from './components/TrayPopover.vue'
import './assets/theme.css'
import './composables/useTheme' // 模块副作用：应用持久化主题，避免首屏闪烁

// 通过 URL hash 区分主窗口与悬浮窗：同一 SPA bundle，避免额外构建入口。
// 悬浮窗由后端 OverlayService 创建：
//   - "/#/overlay"        性能悬浮窗（CPU/内存/提交 三行文本）
//   - "/#/usage-overlay"  用量悬浮窗（Coding Plan 圆环图表）
// 托盘浮层由 TrayPopoverService 创建：
//   - "/#/tray-popover"   点托盘图标弹出的面板（底色由 Go 侧设为实心深色）
const hash = location.hash

if (hash === '#/overlay' || hash === '#/usage-overlay') {
  // 悬浮窗需要真正透明：覆盖 theme.css 中 html/body 的不透明背景。
  document.documentElement.style.background = 'transparent'
  document.body.style.background = 'transparent'
  createApp(hash === '#/overlay' ? PerfOverlay : UsageOverlay).mount('#app')
} else if (hash === '#/tray-popover') {
  // 托盘浮层：底色由窗口本身提供，这里只需去掉 body 背景与滚动条，
  // 避免圆角外的四角被主窗口配色填满、以及内容溢出时出现滚动条。
  document.documentElement.style.background = 'transparent'
  document.body.style.background = 'transparent'
  document.body.style.overflow = 'hidden'
  createApp(TrayPopover).mount('#app')
} else {
  const app = createApp(App)
  // 调试：把未捕获的组件/异步错误摘要写到窗口标题（生产环境无控制台可见）。
  app.config.errorHandler = (err, _inst, info) => {
    const msg = err instanceof Error ? `${err.message} @ ${err.stack?.split('\n')[1]?.trim() ?? ''}` : String(err)
    document.title = `ERR[${info}] ${msg}`.slice(0, 180)
  }
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason
    document.title = `REJ ${r instanceof Error ? r.message : String(r)}`.slice(0, 180)
  })
  app.mount('#app')
}
