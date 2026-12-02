<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Events } from '@wailsio/runtime'
import { CodingPlanService, SettingsService } from '../../bindings/github.com/Sxuan-Coder/PortCheck'
import { OpenMainWindow, OpenSettings, SetHeight } from '../../bindings/github.com/Sxuan-Coder/PortCheck/traypopoverservice'
import type { CodingPlanAccount, CodingPlanUsage } from '../../bindings/github.com/Sxuan-Coder/PortCheck/models.js'
import { useMonitor } from '../composables/useMonitor'
import {
  balanceLevel,
  balancePct,
  dispPct,
  providerMeta,
  quotaBuckets,
  quotaColor,
  usageSubtitle,
  LEVEL_COLOR,
} from '../lib/codingplans'

// 托盘浮层：点任务栏托盘图标弹出的小面板，平时完全隐藏（零遮挡）。
// 关闭态由后端 TrayPopoverService 控制；本组件只负责渲染与自报高度。
// 内容分两块，由设置项 trayPopoverSections 决定：性能（CPU/内存/提交）+ 用量（圆环）。
// 窗口是实心深色背景（不是透明覆盖层），所以这里固定用暗色 token，
// 不跟随主窗口的亮色主题，避免亮色文字落在深色底上。

const MAX_ACCOUNTS = 3
const TICK_MS = 30 * 1000
const CLOCK_MS = 1000
const R = 15.5
const C = 2 * Math.PI * R

const { state } = useMonitor()

const accounts = ref<CodingPlanAccount[]>([])
const usages = ref<Record<string, CodingPlanUsage>>({})
const sections = ref<'both' | 'perf' | 'usage'>('both')
const mode = ref<'used' | 'remaining'>('used')
const now = ref(Date.now())
const lastUpdate = ref(0)
const refreshing = ref(false)

const root = ref<HTMLElement | null>(null)

const showPerf = computed(() => sections.value !== 'usage')
const showUsage = computed(() => sections.value !== 'perf')

const memPct = computed(() =>
  state.perf.memTotalGB > 0 ? (state.perf.memUsedGB / state.perf.memTotalGB) * 100 : 0,
)
const commitPct = computed(() =>
  state.perf.commitTotalGB > 0 ? (state.perf.commitUsedGB / state.perf.commitTotalGB) * 100 : 0,
)

// 进度条配色：与主窗口性能页一致的分级（<70 绿 / 70-89 橙 / ≥90 红）。
function barColor(pct: number): string {
  if (pct >= 90) return 'var(--red)'
  if (pct >= 70) return 'var(--amber)'
  return 'var(--emerald)'
}

const updatedAgo = computed(() => {
  if (!lastUpdate.value) return '等待数据…'
  const s = Math.max(0, Math.round((now.value - lastUpdate.value) / 1000))
  if (s < 3) return '刚刚更新'
  if (s < 60) return `${s} 秒前更新`
  return `${Math.floor(s / 60)} 分钟前更新`
})

const shownAccounts = () => accounts.value.slice(0, MAX_ACCOUNTS)
const moreCount = () => Math.max(0, accounts.value.length - MAX_ACCOUNTS)

// 余额型（DeepSeek）：环填充 = 余额余量（满环 = 预警值 ×10），颜色按预警分档。
function balanceOf(u: CodingPlanUsage | null | undefined) {
  if (!u || u.status !== 'ok') return null
  return u.balance ?? null
}
const balanceColor = (a: CodingPlanAccount, u: CodingPlanUsage | null | undefined) => {
  const b = balanceOf(u)
  return b ? LEVEL_COLOR[balanceLevel(b.total, a.alertAmount, b.available)] : 'rgba(255,255,255,0.25)'
}
const balancePctOf = (a: CodingPlanAccount, u: CodingPlanUsage | null | undefined) => {
  const b = balanceOf(u)
  return b ? balancePct(b.total, a.alertAmount) : 0
}
const ringOffset = (pct: number) => C * (1 - pct / 100)
const subtitle = (a: CodingPlanAccount, u: CodingPlanUsage | null | undefined) =>
  usageSubtitle(u, a.alertAmount, now.value)

async function refresh() {
  if (refreshing.value) return
  refreshing.value = true
  try {
    const list = await CodingPlanService.ListCodingPlans()
    const map: Record<string, CodingPlanUsage> = {}
    await Promise.all(
      list.map(async (a) => {
        try {
          map[a.id] = await CodingPlanService.QueryCodingPlanUsage(a.id)
        } catch {
          /* 单账号失败静默，保持其它行可用 */
        }
      }),
    )
    accounts.value = list
    usages.value = map
  } catch {
    /* 网络异常保持上次数据 */
  } finally {
    refreshing.value = false
    measure()
  }
}

// 事件载荷与用量悬浮窗一致：带 usages 时直接采用，否则全量重查。
function onChanged(ev: any) {
  const raw = ev && ev.data ? ev.data : ev
  const payload = raw && typeof raw === 'object' ? raw : null
  if (payload && payload.usages && typeof payload.usages === 'object') {
    usages.value = payload.usages as Record<string, CodingPlanUsage>
    measure()
    return
  }
  refresh()
}

// 设置页改「显示内容 / 已用或剩余」时即时生效（浮层窗口常驻隐藏，重开也读最新设置）。
function onConfig(ev: any) {
  const raw = ev && ev.data ? ev.data : ev
  const cfg = (raw && typeof raw === 'object' ? raw : {}) as { mode?: string; sections?: string }
  if (cfg.mode === 'used' || cfg.mode === 'remaining') mode.value = cfg.mode
  if (cfg.sections === 'both' || cfg.sections === 'perf' || cfg.sections === 'usage') {
    sections.value = cfg.sections
  }
  measure()
}

// measure 把内容实际高度报给后端，窗口随内容收缩，避免固定高度留白或裁切。
let measureTimer: number | undefined
function measure() {
  if (measureTimer) window.clearTimeout(measureTimer)
  measureTimer = window.setTimeout(() => {
    const el = root.value
    if (!el) return
    const h = Math.ceil(el.getBoundingClientRect().height)
    if (h > 0) SetHeight(h).catch(() => {})
  }, 30)
}

let tickTimer: number | undefined
let clockTimer: number | undefined
let observer: ResizeObserver | undefined

// 性能快照每次 tick 都是新对象，据此刷新「上次更新」文案。
watch(
  () => state.perf,
  (p) => {
    if (p) lastUpdate.value = Date.now()
  },
)

onMounted(async () => {
  try {
    const s = await SettingsService.GetSettings()
    if (s.usageOverlayMode === 'remaining') mode.value = 'remaining'
    if (s.trayPopoverSections === 'perf' || s.trayPopoverSections === 'usage') {
      sections.value = s.trayPopoverSections
    }
  } catch {
    /* 保持默认 */
  }

  refresh()
  measure()
  tickTimer = window.setInterval(() => (now.value = Date.now()), TICK_MS)
  clockTimer = window.setInterval(() => (now.value = Date.now()), CLOCK_MS)
  if (root.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => measure())
    observer.observe(root.value)
  }
})

onBeforeUnmount(() => {
  if (tickTimer) window.clearInterval(tickTimer)
  if (clockTimer) window.clearInterval(clockTimer)
  if (measureTimer) window.clearTimeout(measureTimer)
  observer?.disconnect()
  cancelChanged()
  cancelShown()
  cancelConfig()
})

// 每次展开都拉一次最新用量（平时不需要轮询）。
const cancelChanged = Events.On('codingplan:changed', onChanged)
const cancelShown = Events.On('tray-popover:shown', () => {
  now.value = Date.now()
  refresh()
  measure()
})
const cancelConfig = Events.On('usage-overlay:config', onConfig)
</script>

<template>
  <!-- 窗口背景是实心深色，不跟随主窗口亮色主题：暗色 token 在 .pop 上就地重定义 -->
  <div ref="root" class="pop">
    <header class="head">
      <div class="brand">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 17h4l2-6 3 9 2-7 2 4h5" />
        </svg>
      </div>
      <div class="head-txt">
        <div class="title">PortCheck</div>
        <div class="sub">{{ updatedAgo }}</div>
      </div>
      <div class="live"><i />实时</div>
    </header>

    <template v-if="showPerf">
      <div class="divider" />
      <section class="sec">
        <div class="sec-head"><span class="sec-title">性能</span></div>

        <div class="metric">
          <span class="m-label">CPU</span>
          <span class="m-bar"><span class="m-fill" :style="{ width: state.perf.cpuPercent + '%', background: barColor(state.perf.cpuPercent) }" /></span>
          <span class="m-val">{{ Math.round(state.perf.cpuPercent) }}%</span>
          <span class="m-detail">{{ state.perf.numCores }} 核</span>
        </div>
        <div class="metric">
          <span class="m-label">内存</span>
          <span class="m-bar"><span class="m-fill" :style="{ width: memPct + '%', background: barColor(memPct) }" /></span>
          <span class="m-val">{{ Math.round(memPct) }}%</span>
          <span class="m-detail">{{ state.perf.memUsedGB.toFixed(1) }}/{{ state.perf.memTotalGB.toFixed(0) }} GB</span>
        </div>
        <div class="metric">
          <span class="m-label">提交</span>
          <span class="m-bar"><span class="m-fill" :style="{ width: commitPct + '%', background: barColor(commitPct) }" /></span>
          <span class="m-val">{{ Math.round(commitPct) }}%</span>
          <span class="m-detail">{{ state.perf.commitUsedGB.toFixed(1) }}/{{ state.perf.commitTotalGB.toFixed(0) }} GB</span>
        </div>
      </section>
    </template>

    <template v-if="showUsage">
      <div class="divider" />
      <section class="sec">
        <div class="sec-head">
          <span class="sec-title">用量</span>
          <button class="sec-act" :disabled="refreshing" @click="refresh">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 12a9 9 0 1 1-3-6.7M21 4v5h-5" />
            </svg>
            刷新
          </button>
        </div>

        <div v-if="accounts.length === 0" class="empty">
          未配置账号，在「用量查询」页添加
        </div>

        <div v-for="a in shownAccounts()" :key="a.id" class="usage-row">
          <div class="rings">
            <!-- 余额型：单个金额圆环 -->
            <div v-if="balanceOf(usages[a.id])" class="ring-cell">
              <div class="ring-wrap">
                <svg class="ring" viewBox="0 0 36 36">
                  <circle class="track" cx="18" cy="18" :r="R" />
                  <circle
                    class="val"
                    cx="18"
                    cy="18"
                    :r="R"
                    :stroke="balanceColor(a, usages[a.id])"
                    :stroke-dasharray="C"
                    :stroke-dashoffset="ringOffset(balancePctOf(a, usages[a.id]))"
                  />
                </svg>
                <span class="ring-num">{{ Math.round(balancePctOf(a, usages[a.id])) }}</span>
              </div>
              <span class="ring-label">余额</span>
            </div>

            <!-- 配额型：5h / 7d / 本月 并排 -->
            <template v-else-if="quotaBuckets(usages[a.id]).length">
              <div v-for="(b, i) in quotaBuckets(usages[a.id])" :key="i" class="ring-cell">
                <div class="ring-wrap">
                  <svg class="ring" viewBox="0 0 36 36">
                    <circle class="track" cx="18" cy="18" :r="R" />
                    <circle
                      class="val"
                      cx="18"
                      cy="18"
                      :r="R"
                      :stroke="quotaColor(b.quota)"
                      :stroke-dasharray="C"
                      :stroke-dashoffset="ringOffset(dispPct(b.quota, mode))"
                    />
                  </svg>
                  <span class="ring-num">{{ Math.round(dispPct(b.quota, mode)) }}</span>
                </div>
                <span class="ring-label">{{ b.label }}</span>
              </div>
            </template>

            <div v-else class="ring-cell">
              <div class="ring-wrap">
                <svg class="ring" viewBox="0 0 36 36">
                  <circle class="track" cx="18" cy="18" :r="R" />
                </svg>
              </div>
              <span class="ring-label">—</span>
            </div>
          </div>

          <div class="usage-txt">
            <div class="usage-name">{{ a.name || providerMeta(a.provider).label }}</div>
            <div class="usage-sub" :title="subtitle(a, usages[a.id])">{{ subtitle(a, usages[a.id]) }}</div>
          </div>
        </div>

        <div v-if="moreCount() > 0" class="more">还有 {{ moreCount() }} 个账号，详见主窗口</div>
      </section>
    </template>

    <footer class="foot">
      <button class="btn primary" @click="OpenMainWindow()">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 9h18" />
        </svg>
        打开主面板
      </button>
      <button class="btn" @click="OpenSettings()">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1A1.6 1.6 0 0 0 9 19.4a1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1A1.6 1.6 0 0 0 4.6 9a1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z" />
        </svg>
        设置
      </button>
    </footer>
  </div>
</template>

<style scoped>
/* 固定暗色 token：窗口背景由 Go 侧设为实心 #0f1117，不跟随主窗口主题。 */
.pop {
  --text-1: #f3f4f6;
  --text-2: #d1d5db;
  --text-3: #9ca3af;
  --text-4: #6b7280;
  --hairline: rgba(255, 255, 255, 0.06);
  --hairline-strong: rgba(255, 255, 255, 0.1);
  --field-bg: rgba(255, 255, 255, 0.05);
  --field-bg-focus: rgba(255, 255, 255, 0.1);
  --brand: #14b8a6;
  --brand-light: #2dd4bf;
  --brand-glow: rgba(20, 184, 166, 0.15);
  --red: #ef4444;
  --amber: #f59e0b;
  --emerald: #10b981;
  --blue: #3b82f6;
  --purple: #8b5cf6;

  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 100vw;
  /* 与 Go 侧窗口背景色一致：窗口是实心深色（不用透明背景，
     否则 Wails 会给它加 WS_EX_TRANSPARENT 导致整个面板点不动）。 */
  background: #0f1117;
  color: var(--text-1);
  font-family: "Segoe UI", "Inter", -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
  user-select: none;
  overflow: hidden;
}

/* ---------- 头部 ---------- */
.head {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 11px 14px 9px;
}
.brand {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  background: linear-gradient(150deg, var(--brand-light), #0f766e);
  box-shadow: 0 2px 8px rgba(20, 184, 166, 0.35);
  flex-shrink: 0;
}
.brand svg {
  width: 13px;
  height: 13px;
  color: #04211d;
}
.head-txt {
  min-width: 0;
}
.title {
  font-size: 12.5px;
  font-weight: 600;
}
.sub {
  font-size: 10.5px;
  color: var(--text-4);
  margin-top: 1px;
}
.live {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 10px;
  color: var(--brand-light);
  padding: 3px 8px;
  border-radius: 99px;
  background: var(--brand-glow);
  flex-shrink: 0;
}
.live i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--brand-light);
  animation: breathe 2.4s ease-in-out infinite;
}
@keyframes breathe {
  0%,
  100% {
    opacity: 0.45;
  }
  50% {
    opacity: 1;
  }
}

.divider {
  height: 1px;
  background: var(--hairline);
  margin: 0 14px;
}

/* ---------- 分组 ---------- */
.sec {
  padding: 10px 14px 11px;
}
.sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.sec-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.09em;
  color: var(--text-4);
}
.sec-title::before {
  content: '';
  width: 3px;
  height: 9px;
  border-radius: 2px;
  background: var(--brand);
}
.sec-act {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  font-size: 10.5px;
}
.sec-act:hover:not(:disabled) {
  color: var(--brand-light);
  background: var(--field-bg);
}
.sec-act:disabled {
  opacity: 0.5;
  cursor: default;
}
.sec-act svg {
  width: 10px;
  height: 10px;
}

/* ---------- 性能三行 ---------- */
.metric {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 0;
}
.m-label {
  width: 30px;
  font-size: 11.5px;
  color: var(--text-3);
  flex-shrink: 0;
}
.m-bar {
  flex: 1;
  height: 5px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.07);
  overflow: hidden;
  display: block;
}
.m-fill {
  display: block;
  height: 100%;
  border-radius: 99px;
  transition: width 0.5s ease, background 0.3s;
}
.m-val {
  width: 38px;
  text-align: right;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.m-detail {
  width: 74px;
  text-align: right;
  font-size: 10px;
  color: var(--text-4);
  font-variant-numeric: tabular-nums;
}

/* ---------- 用量行 ---------- */
.empty {
  font-size: 11px;
  color: var(--text-4);
  padding: 8px 2px 4px;
}
.usage-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 6px 0;
}
.usage-row + .usage-row {
  border-top: 1px solid var(--hairline);
}
.rings {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
}
.ring-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
}
.ring-wrap {
  position: relative;
  width: 30px;
  height: 30px;
}
.ring {
  width: 30px;
  height: 30px;
  transform: rotate(-90deg);
}
.ring .track {
  fill: none;
  stroke: rgba(255, 255, 255, 0.1);
  stroke-width: 4.5;
}
.ring .val {
  fill: none;
  stroke-width: 4.5;
  stroke-linecap: round;
  transition: stroke-dashoffset 0.5s ease, stroke 0.3s;
}
.ring-num {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: 9.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.ring-label {
  font-size: 8.5px;
  color: var(--text-4);
  line-height: 1;
}
.usage-txt {
  min-width: 0;
  flex: 1;
}
.usage-name {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.usage-sub {
  font-size: 10px;
  color: var(--text-4);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.more {
  font-size: 10px;
  color: var(--text-4);
  padding-top: 6px;
}

/* ---------- 底部操作 ---------- */
.foot {
  display: flex;
  gap: 8px;
  padding: 10px 14px 12px;
  background: rgba(0, 0, 0, 0.16);
  border-top: 1px solid var(--hairline);
}
.btn {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 10px;
  font-size: 11.5px;
  border-radius: 8px;
  border: 1px solid var(--hairline);
  background: var(--field-bg);
  color: var(--text-2);
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.btn:hover {
  background: var(--field-bg-focus);
  border-color: var(--hairline-strong);
  color: var(--text-1);
}
.btn.primary {
  background: var(--brand-glow);
  border-color: rgba(20, 184, 166, 0.35);
  color: var(--brand-light);
}
.btn.primary:hover {
  background: rgba(20, 184, 166, 0.24);
}
.btn svg {
  width: 12px;
  height: 12px;
}
</style>
