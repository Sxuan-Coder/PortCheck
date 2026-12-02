// Coding Plan 供应商元数据与用量展示工具。
// provider 枚举值与后端 codingplan.go 的常量一一对应
// （zhipu/kimi/minimax/zenmux/deepseek/opencode）。

export interface ProviderRegion {
  value: string // 存入 CodingPlanAccount.baseUrl
  label: string
}

export interface ProviderEndpoint {
  value: string // 存入 CodingPlanAccount.endpoint（openai / responses / anthropic）
  label: string
  url: string // 存入 CodingPlanAccount.baseUrl
}

export interface ProviderMeta {
  label: string
  short: string // 头像字母
  color: string // 头像 / 强调色
  keyHint: string // 表单占位提示
  regions?: ProviderRegion[] // zhipu / minimax 的国内/国际站选择
  endpoints?: ProviderEndpoint[] // opencode：OpenAI / Responses / Anthropic 三种接入端点
  needURL?: boolean // zenmux 需要用户填写完整查询端点
  urlHint?: string
  isBalance?: boolean // deepseek 余额型：卡片展示余额而非配额百分比，支持预警值
}

export const PROVIDERS: Record<string, ProviderMeta> = {
  zhipu: {
    label: '智谱 GLM',
    short: '智',
    color: '#3b82f6',
    keyHint: 'BigModel 开放平台 API Key',
    regions: [
      { value: 'https://open.bigmodel.cn', label: '国内站 open.bigmodel.cn' },
      { value: 'https://api.z.ai', label: '国际站 api.z.ai' },
    ],
  },
  kimi: {
    label: 'Kimi For Coding',
    short: 'K',
    color: '#8b5cf6',
    keyHint: 'Kimi API Key（api.kimi.com）',
  },
  minimax: {
    label: 'MiniMax',
    short: 'M',
    color: '#10b981',
    keyHint: 'MiniMax 开放平台 API Key',
    regions: [
      { value: 'https://api.minimaxi.com', label: '国内站 api.minimaxi.com' },
      { value: 'https://api.minimax.io', label: '国际站 api.minimax.io' },
    ],
  },
  zenmux: {
    label: 'ZenMux',
    short: 'Z',
    color: '#f59e0b',
    keyHint: 'ZenMux API Key',
    needURL: true,
    urlHint: '完整的用量查询端点 URL（https://…）',
  },
  opencode: {
    label: 'OpenCode Go',
    short: 'OC',
    color: '#f97316',
    keyHint: 'OpenCode Go API Key（opencode.ai/console）',
    endpoints: [
      { value: 'openai', label: 'OpenAI 兼容', url: 'https://opencode.ai/zen/go/v1' },
      { value: 'responses', label: 'Responses', url: 'https://opencode.ai/zen/go/v1' },
      { value: 'anthropic', label: 'Anthropic 兼容', url: 'https://opencode.ai/zen/go' },
    ],
  },
  deepseek: {
    label: 'DeepSeek',
    short: 'D',
    color: '#4D6BFE',
    keyHint: 'DeepSeek 开放平台 API Key（platform.deepseek.com）',
    isBalance: true,
  },
}

export function providerMeta(provider: string): ProviderMeta {
  return (
    PROVIDERS[provider] ?? {
      label: provider,
      short: provider.slice(0, 1).toUpperCase() || '?',
      color: 'var(--text-4)',
      keyHint: '',
    }
  )
}

export function defaultRegion(provider: string): string {
  return providerMeta(provider).regions?.[0]?.value ?? ''
}

export function defaultEndpoint(provider: string): string {
  return providerMeta(provider).endpoints?.[0]?.value ?? ''
}

// endpointURL 返回所选接入端点的 URL；未配置端点时回退 baseUrl。
export function endpointURL(provider: string, endpoint: string, baseUrl = ''): string {
  const list = providerMeta(provider).endpoints
  if (!list) return baseUrl
  return list.find((e) => e.value === endpoint)?.url ?? list[0]?.url ?? baseUrl
}

// 用量分级阈值与 cc-switch 一致：<70% 正常、70-89% 偏高、≥90% 告警。
export type UsageLevel = 'ok' | 'warn' | 'danger'

export function usageLevel(pct: number): UsageLevel {
  if (pct >= 90) return 'danger'
  if (pct >= 70) return 'warn'
  return 'ok'
}

export const LEVEL_COLOR: Record<UsageLevel, string> = {
  ok: 'var(--emerald)',
  warn: 'var(--amber)',
  danger: 'var(--red)',
}

// ── 余额型（DeepSeek）：预警分档与展示换算 ──

// 余额预警分档：余额不足调用、或 ≤ 预警值 → 红；≤ 预警值 ×3 → 橙；否则绿。
// 预警值 ≤ 0 表示未启用预警，恒为绿。
export function balanceLevel(balance: number, alert: number, available: boolean): UsageLevel {
  if (!available) return 'danger'
  if (alert <= 0) return 'ok'
  if (balance <= alert) return 'danger'
  if (balance <= alert * 3) return 'warn'
  return 'ok'
}

// 余额环形仪表的填充百分比：满环参照 = 预警值 ×10（"余额是预警线的几倍"的直觉刻度）。
// 未设预警值时恒满环（颜色恒绿，仅展示金额）。
export function balancePct(balance: number, alert: number): number {
  if (alert <= 0) return 100
  return Math.min(100, Math.max(0, (balance / (alert * 10)) * 100))
}

// 币种符号：CNY → ¥，其余（USD 等）→ $。
export function currencySymbol(currency: string): string {
  return currency === 'CNY' ? '¥' : '$'
}

// 余额金额格式化：≥100 取整（¥110），否则两位小数（¥87.50 / ¥9.35）。
export function formatAmount(n: number): string {
  return n >= 100 ? String(Math.round(n)) : n.toFixed(2)
}

// 重置倒计时，格式与 cc-switch 一致：4h41m / 2d22h；未知或已过期返回空串。
export function countdown(resetsAt: string | null | undefined, now: number): string {
  if (!resetsAt) return ''
  const diff = new Date(resetsAt).getTime() - now
  if (Number.isNaN(diff) || diff <= 0) return ''
  const h = Math.floor(diff / 3_600_000)
  const m = Math.floor((diff % 3_600_000) / 60_000)
  if (h >= 24) return `${Math.floor(h / 24)}d${h % 24}h`
  if (h > 0) return `${h}h${m}m`
  return `${m}m`
}

// ── 用量圆环：悬浮窗与托盘浮层共用同一套换算，避免两处各写一份分叉 ──

export interface QuotaBucket {
  label: string
  quota: CodingPlanQuotaView
}

// 只依赖用到的三个字段，避免 lib 反向依赖 Wails 生成的 models（类型也是运行时类）。
export interface CodingPlanQuotaView {
  usedPercent: number
  resetsAt: string
  usedLabel?: string
}

// 配额桶：按 5 小时 / 周 / 月顺序并排，缺失的桶自动跳过。
// 普通供应商最多两环，OpenCode Go 显示三环；余额型不参与（走 balanceOf）。
export function quotaBuckets(u: CodingPlanUsageView | null | undefined): QuotaBucket[] {
  if (!u || u.status !== 'ok' || u.balance) return []
  const list: QuotaBucket[] = []
  if (u.fiveHour) list.push({ label: '5h', quota: u.fiveHour })
  if (u.weekly) list.push({ label: '7d', quota: u.weekly })
  if (u.monthly) list.push({ label: '本月', quota: u.monthly })
  return list
}

export interface CodingPlanUsageView {
  status: string
  fiveHour?: CodingPlanQuotaView | null
  weekly?: CodingPlanQuotaView | null
  monthly?: CodingPlanQuotaView | null
  balance?: { currency: string; total: number; available: boolean } | null
}

// 按展示模式换算百分比：remaining 模式显示 100-已用。
export function dispPct(q: CodingPlanQuotaView, mode: 'used' | 'remaining'): number {
  return Math.min(100, Math.max(0, mode === 'remaining' ? 100 - q.usedPercent : q.usedPercent))
}

// 圆环颜色始终按「已用程度」分级，不受展示模式影响。
export function quotaColor(q: CodingPlanQuotaView): string {
  return LEVEL_COLOR[usageLevel(q.usedPercent)]
}

// usageSubtitle 生成账号副标题，悬浮窗与托盘浮层共用：
//   未加载 → 加载中…；密钥失效 / 查询失败 → 对应提示；
//   余额型 → 「余额 ¥xx · 预警 ¥xx」；
//   配额型 → 「重置 4h41m · 2d22h」（按 5h / 7d / 本月 顺序，与圆环一一对应）。
export function usageSubtitle(
  u: CodingPlanUsageView | null | undefined,
  alertAmount: number,
  now: number,
): string {
  if (!u) return '加载中…'
  if (u.status === 'expired') return '密钥失效'
  if (u.status === 'error') return '查询失败'
  if (u.balance) {
    if (!u.balance.available) return '余额不足，无法调用'
    const s = currencySymbol(u.balance.currency)
    const base = `余额 ${s}${u.balance.total.toFixed(2)}`
    return alertAmount > 0 ? `${base} · 预警 ${s}${alertAmount}` : base
  }
  const cds = quotaBuckets(u)
    .map((b) => countdown(b.quota.resetsAt, now))
    .filter(Boolean)
  if (cds.length) return `重置 ${cds.join(' · ')}`
  return '无配额数据'
}
