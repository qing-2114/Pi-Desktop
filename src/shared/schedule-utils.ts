/**
 * Shared pure schedule utilities used by both the pi-bot scheduler and the
 * unified workspace scheduled task scheduler, as well as the renderer UI.
 * Must stay free of Node.js / DOM APIs.
 */

export interface ScheduleSpec {
  scheduleType: 'cron' | 'interval' | 'once'
  cronExpr?: string
  intervalMinutes?: number
  runAt?: number
  createdAt?: number
  lastRunAt?: number
}

/**
 * Lightweight 5-field cron matcher: `minute hour dayOfMonth month dayOfWeek`
 * Supports `*`, `* /n`, `a-b`, `a-b/n`, and comma-separated lists.
 */
export function matchCronField(
  field: string,
  value: number,
  min: number,
  max: number
): boolean {
  const trimmed = field.trim()
  if (!trimmed || trimmed === '*') return true

  for (const part of trimmed.split(',')) {
    const clean = part.trim()
    if (!clean) continue
    const [rangePart, stepPart] = clean.split('/')
    const step = stepPart ? Math.max(1, Number.parseInt(stepPart, 10) || 1) : 1

    if (rangePart === '*') {
      if ((value - min) % step === 0) return true
      continue
    }

    if (rangePart.includes('-')) {
      const [sStr, eStr] = rangePart.split('-')
      const start = Math.max(min, Number.parseInt(sStr, 10))
      const end = Math.min(max, Number.parseInt(eStr, 10))
      if (!Number.isNaN(start) && !Number.isNaN(end) && value >= start && value <= end) {
        if ((value - start) % step === 0) return true
      }
      continue
    }

    const num = Number.parseInt(rangePart, 10)
    if (!Number.isNaN(num) && num === value) return true
  }

  return false
}

export function matchesCronExpression(expr: string, date: Date): boolean {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) return false
  const [minF, hourF, domF, monF, dowF] = parts
  const dow = date.getDay() // 0-6 (Sunday = 0)
  const dowMatch =
    matchCronField(dowF, dow, 0, 7) || (dow === 0 && matchCronField(dowF, 7, 0, 7))
  return (
    matchCronField(minF, date.getMinutes(), 0, 59) &&
    matchCronField(hourF, date.getHours(), 0, 23) &&
    matchCronField(domF, date.getDate(), 1, 31) &&
    matchCronField(monF, date.getMonth() + 1, 1, 12) &&
    dowMatch
  )
}

function isValidCronField(field: string, min: number, max: number): boolean {
  const trimmed = field.trim()
  if (!trimmed) return false
  const parts = trimmed.split(',')
  for (const part of parts) {
    const clean = part.trim()
    if (!clean) return false
    const segments = clean.split('/')
    if (segments.length > 2) return false
    const [rangePart, stepPart] = segments
    if (stepPart !== undefined) {
      const step = Number(stepPart)
      if (!Number.isInteger(step) || step < 1) return false
    }
    if (rangePart === '*') continue
    if (rangePart.includes('-')) {
      const bounds = rangePart.split('-')
      if (bounds.length !== 2) return false
      const start = Number(bounds[0])
      const end = Number(bounds[1])
      if (!Number.isInteger(start) || !Number.isInteger(end)) return false
      if (start < min || end > max || start > end) return false
      continue
    }
    const value = Number(rangePart)
    if (!Number.isInteger(value) || value < min || value > max) return false
  }
  return true
}

export function isValidCronExpression(expr: string): boolean {
  if (!expr) return false
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) return false
  const ranges: Array<[number, number]> = [
    [0, 59],
    [0, 23],
    [1, 31],
    [1, 12],
    [0, 7]
  ]
  for (let i = 0; i < 5; i++) {
    if (!isValidCronField(parts[i], ranges[i][0], ranges[i][1])) return false
  }
  return true
}

/**
 * Compute the next scheduled run timestamp (ms) for a schedule spec.
 * Returns null when the schedule can never fire again (invalid cron / finished once task).
 */
export function computeNextRunAt(
  schedule: ScheduleSpec,
  fromDate: Date = new Date()
): number | null {
  const fromMs = fromDate.getTime()

  if (schedule.scheduleType === 'once') {
    const runAt = schedule.runAt
    if (!runAt || !Number.isFinite(runAt)) return null
    if (schedule.lastRunAt && schedule.lastRunAt >= runAt) return null
    return runAt
  }

  if (schedule.scheduleType === 'interval') {
    const intervalMs =
      Math.max(1, Math.round(Number(schedule.intervalMinutes ?? 60) || 60)) * 60_000
    const base = schedule.lastRunAt ?? schedule.createdAt ?? fromMs
    let next = base + intervalMs
    if (next <= fromMs) {
      const steps = Math.floor((fromMs - base) / intervalMs) + 1
      next = base + steps * intervalMs
    }
    return next
  }

  const expr = schedule.cronExpr?.trim()
  if (!expr || !isValidCronExpression(expr)) return null

  const cursor = new Date(fromMs)
  cursor.setSeconds(0, 0)
  cursor.setMinutes(cursor.getMinutes() + 1)
  const limit = fromMs + 400 * 24 * 60 * 60 * 1000
  while (cursor.getTime() <= limit) {
    if (matchesCronExpression(expr, cursor)) {
      return cursor.getTime()
    }
    cursor.setMinutes(cursor.getMinutes() + 1)
  }
  return null
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatScheduleTimestamp(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function formatRelativeScheduleTime(
  ts: number,
  nowMs: number = Date.now()
): string {
  const diff = ts - nowMs
  if (diff <= 0) return '已到期'
  const totalMinutes = Math.round(diff / 60_000)
  if (totalMinutes < 60) return `${Math.max(1, totalMinutes)} 分钟后`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours < 24) {
    return minutes > 0 ? `${hours} 小时 ${minutes} 分钟后` : `${hours} 小时后`
  }
  const days = Math.floor(hours / 24)
  const restHours = hours % 24
  return restHours > 0 ? `${days} 天 ${restHours} 小时后` : `${days} 天后`
}

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function weekdayName(day: number): string {
  return WEEKDAY_NAMES[day === 7 ? 0 : day] ?? `周${day}`
}

function describeDowField(dowF: string): string | null {
  const trimmed = dowF.trim()
  if (trimmed === '*') return null
  if (trimmed === '1-5') return '工作日'
  if (trimmed === '0,6' || trimmed === '6,0') return '周末'
  if (trimmed === '0' || trimmed === '7') return '每周日'
  if (trimmed.includes(',')) {
    const days = trimmed.split(',').map((v) => Number.parseInt(v, 10))
    if (days.some((d) => Number.isNaN(d))) return null
    if (days.every((d) => d === 0 || d === 6 || d === 7)) return '周末'
    return days.map((d) => weekdayName(d)).join('、')
  }
  if (trimmed.includes('-')) {
    const [s, e] = trimmed.split('-').map((v) => Number.parseInt(v, 10))
    if (Number.isNaN(s) || Number.isNaN(e)) return null
    return `每${weekdayName(s)}至${weekdayName(e)}`
  }
  const num = Number.parseInt(trimmed, 10)
  if (Number.isNaN(num) || num < 0 || num > 7) return null
  return `每${weekdayName(num)}`
}

/**
 * Human readable Chinese description for a schedule, e.g.
 * `每天 09:00`, `工作日 18:30`, `每 30 分钟`, `单次 2025-01-01 09:00`.
 */
export function formatScheduleHumanReadable(schedule: ScheduleSpec): string {
  if (schedule.scheduleType === 'once') {
    if (!schedule.runAt || !Number.isFinite(schedule.runAt)) return '单次定时（未设置时间）'
    return `单次 · ${formatScheduleTimestamp(schedule.runAt)}`
  }

  if (schedule.scheduleType === 'interval') {
    const minutes = Math.max(1, Math.round(Number(schedule.intervalMinutes ?? 60) || 60))
    if (minutes % 1440 === 0) return `每 ${minutes / 1440} 天`
    if (minutes % 60 === 0) return `每 ${minutes / 60} 小时`
    if (minutes > 60) {
      return `每 ${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`
    }
    return `每 ${minutes} 分钟`
  }

  const expr = schedule.cronExpr?.trim()
  if (!expr) return '未设置 Cron'
  if (!isValidCronExpression(expr)) return `自定义 Cron ${expr}`
  const [minF, hourF, domF, monF, dowF] = expr.split(/\s+/)
  const allDates = domF === '*' && monF === '*'

  // Every minute
  if (minF === '*' && hourF === '*' && allDates && dowF === '*') return '每分钟'

  // Step minutes (*/N * * * *)
  if (minF.startsWith('*/') && hourF === '*' && allDates && dowF === '*') {
    const step = Number.parseInt(minF.slice(2), 10)
    if (step >= 1) return `每 ${step} 分钟`
  }

  // Step hours (M */N * * *)
  if (hourF.startsWith('*/') && allDates && dowF === '*') {
    const step = Number.parseInt(hourF.slice(2), 10)
    const m = Number.parseInt(minF, 10)
    if (step >= 1 && !Number.isNaN(m)) {
      return m === 0 ? `每 ${step} 小时整点` : `每 ${step} 小时第 ${m} 分`
    }
  }

  // Hourly (M * * * *)
  if (hourF === '*' && allDates && dowF === '*') {
    if (minF === '*') return '每分钟'
    const m = Number.parseInt(minF, 10)
    if (!Number.isNaN(m)) return m === 0 ? '每小时整点' : `每小时第 ${m} 分`
  }

  const minute = Number.parseInt(minF, 10)
  const hour = Number.parseInt(hourF, 10)
  if (Number.isNaN(minute) || Number.isNaN(hour)) return `自定义 Cron ${expr}`
  const time = `${pad2(hour)}:${pad2(minute)}`

  // Daily / weekly
  if (allDates) {
    if (dowF === '*') return `每天 ${time}`
    const dowDesc = describeDowField(dowF)
    if (dowDesc) return `${dowDesc} ${time}`
    return `自定义 Cron ${expr}`
  }

  // Monthly (M H D * *)
  if (monF === '*' && dowF === '*') {
    const dom = Number.parseInt(domF, 10)
    if (!Number.isNaN(dom)) return `每月 ${dom} 日 ${time}`
  }

  // Yearly (M H D Mon *)
  if (dowF === '*') {
    const dom = Number.parseInt(domF, 10)
    const mon = Number.parseInt(monF, 10)
    if (!Number.isNaN(dom) && !Number.isNaN(mon)) {
      return `每年 ${mon} 月 ${dom} 日 ${time}`
    }
  }

  return `自定义 Cron ${expr}`
}
