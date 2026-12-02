import { ref } from 'vue'
import { SettingsService } from '../../bindings/github.com/Sxuan-Coder/PortCheck'
import { Apply as ApplyOverlay, ApplyUsage as ApplyUsageOverlay } from '../../bindings/github.com/Sxuan-Coder/PortCheck/overlayservice'
import { Enable as EnableTrayPopover } from '../../bindings/github.com/Sxuan-Coder/PortCheck/traypopoverservice'
import { useTheme } from './useTheme'
import { useToast } from './useToast'

export interface AppSettings {
  theme: string
  refreshIntervalMs: number
  language: string
  processScope: 'currentUser' | 'system'
  overlayEnabled: boolean
  overlayPosition: 'topLeft' | 'topRight'
  overlayColor: 'white' | 'red' | 'green' | 'blue' | 'yellow'
  overlayFontSize: number
  usageOverlayEnabled: boolean
  usageOverlayPosition: 'topLeft' | 'topRight'
  usageOverlayMode: 'used' | 'remaining'
  usageOverlayRows: number
  codingPlanRefreshMinutes: number
  trayPopoverEnabled: boolean
  trayPopoverSections: 'both' | 'perf' | 'usage'
}

const settings = ref<AppSettings>({
  theme: 'dark',
  refreshIntervalMs: 1000,
  language: 'zh-CN',
  processScope: 'currentUser',
  overlayEnabled: false,
  overlayPosition: 'topRight',
  overlayColor: 'white',
  overlayFontSize: 12,
  usageOverlayEnabled: false,
  usageOverlayPosition: 'topRight',
  usageOverlayMode: 'used',
  usageOverlayRows: 1,
  codingPlanRefreshMinutes: 5,
  trayPopoverEnabled: false,
  trayPopoverSections: 'both',
})

// loaded 标记后端配置是否已成功加载到内存。save/applyOverlay 前必须为 true，
// 否则会用上面的默认值覆盖磁盘里的真实配置（特别是被 AppTitlebar/QuickCommand 的
// setThemeMode → save 在设置页挂载前误触时）。
// 注意：dev 模式 HMR 可能重载本模块，loaded 不能跨重载持久，故每次 onMounted
// 都应调 load()（内部用 loaded 去重，正常运行只读一次后端）。
const loaded = ref(false)

export function useSettings() {
  const { toast } = useToast()
  const { set: setTheme } = useTheme()

  // load 从后端读取持久化配置填充内存。force=true 时绕过 loaded 缓存强制重读，
  // 用于 dev 热更新后同步磁盘最新值。
  async function load(force = false) {
    if (loaded.value && !force) return
    try {
      const s = await SettingsService.GetSettings()
      const overlayColors = ['white', 'red', 'green', 'blue', 'yellow'] as const
      settings.value = {
        theme: s.theme || 'dark',
        refreshIntervalMs: s.refreshIntervalMs || 1000,
        language: s.language || 'zh-CN',
        processScope: s.processScope === 'system' ? 'system' : 'currentUser',
        overlayEnabled: !!s.overlayEnabled,
        overlayPosition: s.overlayPosition === 'topLeft' ? 'topLeft' : 'topRight',
        overlayColor: (overlayColors as readonly string[]).includes(s.overlayColor)
          ? (s.overlayColor as AppSettings['overlayColor'])
          : 'white',
        overlayFontSize: Number.isFinite(s.overlayFontSize) && s.overlayFontSize >= 10 && s.overlayFontSize <= 18
          ? s.overlayFontSize
          : 12,
        usageOverlayEnabled: !!s.usageOverlayEnabled,
        usageOverlayPosition: s.usageOverlayPosition === 'topLeft' ? 'topLeft' : 'topRight',
        usageOverlayMode: s.usageOverlayMode === 'remaining' ? 'remaining' : 'used',
        usageOverlayRows: Math.min(4, Math.max(1, Number(s.usageOverlayRows) || 1)),
        codingPlanRefreshMinutes: [1, 3, 5, 10, 15, 30].includes(s.codingPlanRefreshMinutes)
          ? s.codingPlanRefreshMinutes
          : 5,
        trayPopoverEnabled: !!s.trayPopoverEnabled,
        trayPopoverSections: (['both', 'perf', 'usage'] as const).includes(
          s.trayPopoverSections as 'both' | 'perf' | 'usage',
        )
          ? (s.trayPopoverSections as 'both' | 'perf' | 'usage')
          : 'both',
      }
      loaded.value = true

      // 以运行时主题为准：localStorage 始终记录用户最后一次切换（标题栏切换只写它）。
      // 后端 settings.json 仅作持久化镜像，若不同步则静默对齐，避免反向覆盖导致主题跳变。
      const { theme } = useTheme()
      if ((theme.value as string) !== settings.value.theme) {
        settings.value.theme = theme.value as string
        try {
          await SettingsService.SaveSettings(settings.value)
        } catch {
          /* 忽略同步失败 */
        }
      }
    } catch {
      // 保持默认值
    }
  }

  // ensureLoaded 保证 save/applyOverlay 在加载完成后再执行，
  // 避免设置页未挂载时被外部（标题栏主题切换）误触 save 而用默认值覆盖磁盘。
  async function ensureLoaded() {
    if (!loaded.value) await load()
  }

  // setThemeMode 统一所有主题切换入口（标题栏/设置页/速启指令）：
  // 同时更新运行时主题并持久化到后端 settings.json。
  async function setThemeMode(cls: 'dark' | 'light') {
    settings.value.theme = cls
    setTheme(cls)
    await save()
  }

  async function save() {
    await ensureLoaded()
    try {
      await SettingsService.SaveSettings(settings.value)
      toast('设置已保存', 'success')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  async function setAutostart(enabled: boolean) {
    try {
      await SettingsService.SetAutostart(enabled)
      toast(enabled ? '已开启开机自启' : '已关闭开机自启', 'success')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  // blurActiveElement 移除当前焦点。悬浮窗创建/销毁会瞬间压扁主窗口 WebView2
  // 渲染面，浏览器会为保持「聚焦元素」可见而滚动根视口，恢复后偏移卡死（表现为
  // 页面整体上移、下方留黑、拖拽失效）。开关/位置变更前先 blur，让浏览器没有
  // 需要保持可见的聚焦元素，从源头避免该滚动（Go 侧另有 scrollIntoView 兜底）。
  function blurActiveElement() {
    const el = document.activeElement as HTMLElement | null
    if (el && el !== document.body) el.blur()
  }

  // applyOverlay 同步悬浮窗运行时状态并静默持久化（不弹"设置已保存" toast，避免打扰）。
  // 由设置页开关 / 位置下拉调用，立即生效。
  async function applyOverlay() {
    await ensureLoaded()
    blurActiveElement()
    try {
      await ApplyOverlay(settings.value.overlayEnabled, settings.value.overlayPosition)
      await SettingsService.SaveSettings(settings.value)
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  // applyUsageOverlay 同理：同步「用量悬浮窗」（Coding Plan 圆环图表）并静默持久化。
  async function applyUsageOverlay() {
    await ensureLoaded()
    blurActiveElement()
    try {
      await ApplyUsageOverlay(settings.value.usageOverlayEnabled, settings.value.usageOverlayPosition)
      await SettingsService.SaveSettings(settings.value)
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  // applyTrayPopover 同步「托盘浮层」运行时开关并静默持久化。
  // 与两个悬浮窗完全独立：可单独开关，也可同时开启。
  async function applyTrayPopover() {
    await ensureLoaded()
    blurActiveElement()
    try {
      await EnableTrayPopover(settings.value.trayPopoverEnabled)
      await SettingsService.SaveSettings(settings.value)
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  // enableUsageOverlayIfDisabled 供用量查询页调用：用户添加首个 Coding Plan 账号时
  // 默认开启用量悬浮窗（已开启则不动）。返回是否本次实际开启，供调用方提示。
  async function enableUsageOverlayIfDisabled(): Promise<boolean> {
    await ensureLoaded()
    if (settings.value.usageOverlayEnabled) return false
    settings.value.usageOverlayEnabled = true
    try {
      await ApplyUsageOverlay(true, settings.value.usageOverlayPosition)
      await SettingsService.SaveSettings(settings.value)
      return true
    } catch (e) {
      settings.value.usageOverlayEnabled = false // 回滚，避免内存态与实际窗口不一致
      toast(e instanceof Error ? e.message : String(e), 'error')
      return false
    }
  }

  return {
    settings,
    loaded,
    load,
    ensureLoaded,
    save,
    setAutostart,
    setThemeMode,
    applyOverlay,
    applyUsageOverlay,
    applyTrayPopover,
    enableUsageOverlayIfDisabled,
  }
}
