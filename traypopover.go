package main

import (
	"context"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// 托盘浮层尺寸：宽固定，高度由前端渲染后上报（SetHeight）。
const (
	trayPopoverWidth       = 316
	trayPopoverDefaultSize = 360
	trayPopoverMinHeight   = 180
	trayPopoverMaxHeight   = 640
)

// 锚定托盘图标时的间距（DIP）。
const trayPopoverAnchorOffset = 8

// 托盘浮层加载的 URL：与主窗口共享同一 SPA bundle，靠 hash 路由分发。
const trayPopoverURL = "/#/tray-popover"

// 浮层显示时广播，前端据此拉取一次最新用量（窗口常驻隐藏，不靠定时器空转）。
const trayPopoverShownEvent = "tray-popover:shown"

// trayPopoverClickGuard 是「因失焦刚收起」的点击忽略窗口：
// 浮层可见时点托盘图标，先由 HideOnFocusLost 收起，随后 WM_LBUTTONUP 才到达，
// 若不忽略这次点击就会「收起 → 立刻重新展开」。双击的第一下同理。
const trayPopoverClickGuard = 300 * time.Millisecond

// trayTooltipInterval 限制托盘 tooltip 摘要的刷新频率（emitTick 每秒调用）。
const trayTooltipInterval = 2 * time.Second

// TrayPopoverService 管理「托盘浮层」：一个挂在托盘图标下方的小窗口，
// 平时隐藏（零遮挡），左键点托盘图标展开，失焦或 Esc 自动收起。
// 与 OverlayService 的悬浮窗完全独立：可以只开其中一个，也可以都开。
type TrayPopoverService struct {
	mu sync.Mutex

	win     application.Window
	enabled bool
	height  int

	// lastHiddenAt 记录浮层最近一次因失焦/Hide 收起的时刻，用于吞掉紧随其后的托盘点击。
	lastHiddenAt time.Time
	// lastTooltipAt 是 tooltip 摘要上次刷新的时刻（emitTick 每秒回调）。
	lastTooltipAt time.Time

	// visible 给采样节奏用：避免每个 tick 都向 UI 线程查窗口可见性。
	visible atomic.Bool

	tray *application.SystemTray
}

// trayPopoverSvc 是包级单例：main.go 在创建托盘后接线，monitor 用它刷新 tooltip。
var trayPopoverSvc = &TrayPopoverService{}

// ServiceStartup 读取持久化开关；窗口本身不在启动时创建，
// 与悬浮窗同样的理由：避免启动期多个 WebView2 同时冷启动争抢资源。
func (s *TrayPopoverService) ServiceStartup(_ context.Context, _ application.ServiceOptions) error {
	s.mu.Lock()
	s.height = trayPopoverDefaultSize
	s.mu.Unlock()

	if st, err := (&SettingsService{}).GetSettings(); err == nil {
		s.mu.Lock()
		s.enabled = st.TrayPopoverEnabled
		s.mu.Unlock()
	}
	return nil
}

// ServiceShutdown 关闭浮层窗口，避免退出时残留句柄。
func (s *TrayPopoverService) ServiceShutdown() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.win != nil {
		s.win.Close()
		s.win = nil
	}
	s.visible.Store(false)
	return nil
}

// attachTray 由 main.go 在创建系统托盘后调用（非 RPC，不生成前端绑定）。
func (s *TrayPopoverService) attachTray(tray *application.SystemTray) {
	s.mu.Lock()
	s.tray = tray
	s.mu.Unlock()
}

// Enable 是前端可调用的 RPC：开启/关闭托盘浮层。
// 关闭时销毁窗口（而不是仅隐藏），否则窗口句柄与 WebView2 进程会常驻。
func (s *TrayPopoverService) Enable(enabled bool) error {
	s.mu.Lock()
	s.enabled = enabled
	s.mu.Unlock()

	if enabled {
		return nil
	}
	// 关闭时把 tooltip 还原成静态文案，避免残留最后一次的 CPU/内存摘要。
	s.mu.Lock()
	tray := s.tray
	s.mu.Unlock()
	if tray != nil {
		tray.SetTooltip("PortCheck")
	}
	s.mu.Lock()
	win := s.win
	s.win = nil
	s.mu.Unlock()
	s.visible.Store(false)
	if win != nil {
		win.Close()
		// 销毁置顶窗口同样扰动 DWM 合成，主窗口需要重绘（详见 refreshMainWindow）。
		refreshMainWindow()
	}
	return nil
}

// enabled 读取当前开关（非 RPC）。
func (s *TrayPopoverService) isEnabled() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.enabled
}

// toggleFromTray 处理托盘图标左键单击（非 RPC）。
// 已因失焦刚收起时忽略本次点击，避免「点一下关不掉」。
func (s *TrayPopoverService) toggleFromTray() {
	if !s.isEnabled() {
		return
	}

	s.mu.Lock()
	recentlyHidden := time.Since(s.lastHiddenAt) < trayPopoverClickGuard
	s.mu.Unlock()
	if recentlyHidden {
		return
	}

	if s.visible.Load() {
		s.Hide()
		return
	}
	_ = s.Show()
}

// Show 展开浮层：懒创建窗口，锚定到托盘图标，然后聚焦。
func (s *TrayPopoverService) Show() error {
	if !s.isEnabled() {
		return nil
	}
	app := application.Get()
	if app == nil {
		return nil
	}

	s.mu.Lock()
	win := s.win
	height := s.height
	s.mu.Unlock()

	if win == nil {
		created := app.Window.NewWithOptions(application.WebviewWindowOptions{
			Title:            "PortCheck Tray",
			Width:            trayPopoverWidth,
			Height:           height,
			Frameless:        true,
			AlwaysOnTop:      true,
			DisableResize:    true,
			Hidden:           true, // 先隐藏创建，避免首帧白闪
			HideOnFocusLost:  true, // 核心：点别处即收起
			HideOnEscape:     true,
			BackgroundColour: application.NewRGB(15, 17, 23),
			URL:              trayPopoverURL,
			Windows: application.WindowsWindow{
				HiddenOnTaskbar: true,
				// 保留 Win11 的圆角与投影（不关闭 frameless 装饰）
			},
		})
		// 失焦与隐藏都由同一条路径记录时刻：HideOnFocusLost 触发的是 WindowLostFocus。
		created.RegisterHook(events.Common.WindowLostFocus, func(*application.WindowEvent) {
			s.noteHidden()
		})
		created.RegisterHook(events.Common.WindowHide, func(*application.WindowEvent) {
			s.noteHidden()
		})

		s.mu.Lock()
		s.win = created
		win = created
		s.mu.Unlock()
	}

	// 先 Show 再修样式再 Focus：fixOverlayExStyle 会清掉 Wails 给
	// HiddenOnTaskbar 加的 WS_EX_NOACTIVATE，NOACTIVATE 状态下 Focus 不生效。
	win.Show()
	fixOverlayExStyle(win)
	s.anchor(win)
	win.Focus()

	s.visible.Store(true)
	// 置顶小窗的显示会扰动 DWM 合成，主窗口需要整区重绘 + 复位滚动偏移，
	// 否则内容区会整块发黑或叠进别的窗口旧像素（详见 refreshMainWindow）。
	refreshMainWindow()
	if app2 := application.Get(); app2 != nil {
		app2.Event.EmitEvent(&application.CustomEvent{Name: trayPopoverShownEvent})
	}
	return nil
}

// Hide 收起浮层（仅隐藏，窗口与 WebView2 保留以换取秒开）。
func (s *TrayPopoverService) Hide() {
	s.mu.Lock()
	win := s.win
	s.mu.Unlock()
	s.visible.Store(false)
	if win != nil {
		win.Hide()
	}
	s.noteHidden()
	// 与 Show 对称：收起同样是一次合成扰动，主窗口要重绘。
	refreshMainWindow()
}

// noteHidden 记录收起时刻，供 toggleFromTray 判断「这次点击是在关」。
func (s *TrayPopoverService) noteHidden() {
	s.mu.Lock()
	s.lastHiddenAt = time.Now()
	s.mu.Unlock()
	s.visible.Store(false)
}

// SetHeight 由浮层前端在渲染完成后上报内容高度（DIP），窗口高度跟随并重新锚定。
// 高度不持久化：每次展开都会重新上报，省掉一个设置项与一段迁移逻辑。
func (s *TrayPopoverService) SetHeight(height int) error {
	if height < trayPopoverMinHeight {
		height = trayPopoverMinHeight
	}
	if height > trayPopoverMaxHeight {
		height = trayPopoverMaxHeight
	}

	s.mu.Lock()
	s.height = height
	win := s.win
	s.mu.Unlock()

	if win == nil {
		return nil
	}
	win.SetSize(trayPopoverWidth, height)
	// 锚点在下沿：尺寸变了必须重算位置，否则会从托盘图标往上「长出来」错位。
	if s.visible.Load() {
		s.anchor(win)
	}
	return nil
}

// OpenMainWindow 是浮层「打开主面板」按钮的 RPC：唤起主窗口并收起浮层。
func (s *TrayPopoverService) OpenMainWindow() error {
	if mainWindow != nil {
		mainWindow.Show().Focus()
	}
	s.Hide()
	return nil
}

// OpenSettings 是浮层「设置」按钮的 RPC：唤起主窗口并跳到设置页。
func (s *TrayPopoverService) OpenSettings() error {
	if mainWindow != nil {
		mainWindow.Show().Focus()
		if app := application.Get(); app != nil {
			app.Event.EmitEvent(&application.CustomEvent{
				Name: "app:navigate",
				Data: map[string]any{"tab": "settings"},
			})
		}
	}
	s.Hide()
	return nil
}

// anchor 让窗口贴到托盘图标附近（下沿居中于图标）。
// 交给 Wails 的 PositionWindow：它自己读任务栏方位与托盘 bounds，
// 比手算 WorkArea 更稳（任务栏换边 / 多显示器都能跟随）。
func (s *TrayPopoverService) anchor(win application.Window) {
	s.mu.Lock()
	tray := s.tray
	s.mu.Unlock()
	if tray == nil {
		return
	}
	_ = tray.PositionWindow(win, trayPopoverAnchorOffset)
}

// visibleForCadence 供 monitor 的采样节奏决策使用（非 RPC）。
func (s *TrayPopoverService) visibleForCadence() bool {
	return s.visible.Load()
}

// updateTooltip 用最新性能快照刷新托盘悬停提示，零点击也能看到关键数字。
// 由 monitor 每秒调用一次，内部按 2 秒节流；未接托盘时静默返回。
func (s *TrayPopoverService) updateTooltip(perf PerfSnapshot) {
	s.mu.Lock()
	tray := s.tray
	enabled := s.enabled
	since := time.Since(s.lastTooltipAt)
	if !enabled || since < trayTooltipInterval {
		s.mu.Unlock()
		return
	}
	s.lastTooltipAt = time.Now()
	s.mu.Unlock()

	if tray == nil {
		return
	}
	memPct := 0.0
	if perf.MemTotalGB > 0 {
		memPct = perf.MemUsedGB / perf.MemTotalGB * 100
	}
	tray.SetTooltip(fmt.Sprintf("PortCheck · CPU %.0f%% · 内存 %.0f%%", perf.CPUPercent, memPct))
}
