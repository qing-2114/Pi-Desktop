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

const DIGITS_RE = /^\d+$/

function parseStrictInt(raw: string): number | null {
  const trimmed = raw.trim()
  if (!DIGITS_RE.test(trimmed)) return null
  const n = Number.parseInt(trimmed, 10)
  return Number.isSafeInteger(n) ? n : null
}

/**
 * Lightweight 5-field cron matcher: `minute hour dayOfMonth month dayOfWeek`
 * Supports `*`, `* /n`, `a`, `a/n`, `a-b`, `a-b/n`, and comma-separated lists.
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
    const segments = clean.split('/')
    if (segments.length > 2) continue
    const [rangePart, stepPart] = segments
    let step = 1
    if (stepPart !== undefined) {
      const parsedStep = parseStrictInt(stepPart)
      if (parsedStep === null || parsedStep < 1) continue
      step = parsedStep
    }

    if (rangePart === '*') {
      if ((value - min) % step === 0) return true
      continue
    }

    if (rangePart.includes('-')) {
      const bounds = rangePart.split('-')
      if (bounds.length !== 2) continue
      const parsedStart = parseStrictInt(bounds[0])
      const parsedEnd = parseStrictInt(bounds[1])
      if (parsedStart === null || parsedEnd === null) continue
      const start = Math.max(min, parsedStart)
      const end = Math.min(max, parsedEnd)
      if (start <= end && value >= start && value <= end) {
        if ((value - start) % step === 0) return true
      }
      continue
    }

    const num = parseStrictInt(rangePart)
    if (num === null || num < min || num > max) continue
    if (stepPart !== undefined) {
      if (value >= num && value <= max && (value - num) % step === 0) return true
    } else if (num === value) {
      return true
    }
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
      const step = parseStrictInt(stepPart)
      if (step === null || step < 1) return false
    }
    if (rangePart === '*') continue
    if (rangePart.includes('-')) {
      const bounds = rangePart.split('-')
      if (bounds.length !== 2) return false
      const start = parseStrictInt(bounds[0])
      const end = parseStrictInt(bounds[1])
      if (start === null || end === null) return false
      if (start < min || end > max || start > end) return false
      continue
    }
    const value = parseStrictInt(rangePart)
    if (value === null || value < min || value > max) return false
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

function buildFieldLookup(field: string, min: number, max: number): boolean[] {
  const table = new Array<boolean>(max + 1).fill(false)
  for (let v = min; v <= max; v++) {
    if (matchCronField(field, v, min, max)) {
      table[v] = true
    }
  }
  return table
}

function findNextTrue(table: boolean[], from: number, max: number): number {
  for (let v = from; v <= max; v++) {
    if (table[v]) return v
  }
  return -1
}

/**
 * Compute the next scheduled run timestamp (ms) for a schedule spec.
 * Returns null when the schedule can never fire again (invalid cron / impossible date / finished once task).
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

  const [minF, hourF, domF, monF, dowF] = expr.split(/\s+/)
  const minutes = buildFieldLookup(minF, 0, 59)
  const hours = buildFieldLookup(hourF, 0, 23)
  const doms = buildFieldLookup(domF, 1, 31)
  const months = buildFieldLookup(monF, 1, 12)
  const rawDows = buildFieldLookup(dowF, 0, 7)
  const dows = new Array<boolean>(7).fill(false)
  for (let d = 0; d <= 6; d++) {
    dows[d] = rawDows[d] || (d === 0 && rawDows[7])
  }

  if (
    findNextTrue(minutes, 0, 59) === -1 ||
    findNextTrue(hours, 0, 23) === -1 ||
    findNextTrue(doms, 1, 31) === -1 ||
    findNextTrue(months, 1, 12) === -1 ||
    findNextTrue(dows, 0, 6) === -1
  ) {
    return null
  }

  const cursor = new Date(fromMs)
  cursor.setSeconds(0, 0)
  cursor.setMinutes(cursor.getMinutes() + 1)

  // Scan up to 8 years ahead so Feb 29 leap-day expressions resolve cleanly while
  // skipping non-matching months/days/hours directly in O(1) time.
  const maxYear = cursor.getFullYear() + 8
  let safetySteps = 0

  while (cursor.getFullYear() <= maxYear && ++safetySteps <= 20_000) {
    const mon = cursor.getMonth() + 1
    if (!months[mon]) {
      cursor.setMonth(cursor.getMonth() + 1, 1)
      cursor.setHours(0, 0, 0, 0)
      continue
    }

    const dom = cursor.getDate()
    const dow = cursor.getDay()
    if (!doms[dom] || !dows[dow]) {
      cursor.setDate(dom + 1)
      cursor.setHours(0, 0, 0, 0)
      continue
    }

    const hour = cursor.getHours()
    if (!hours[hour]) {
      const nextHour = findNextTrue(hours, hour + 1, 23)
      if (nextHour !== -1) {
        cursor.setHours(nextHour, 0, 0, 0)
      } else {
        cursor.setDate(dom + 1)
        cursor.setHours(0, 0, 0, 0)
      }
      continue
    }

    const min = cursor.getMinutes()
    if (!minutes[min]) {
      const nextMin = findNextTrue(minutes, min + 1, 59)
      if (nextMin !== -1) {
        cursor.setMinutes(nextMin, 0, 0)
      } else {
        cursor.setHours(hour + 1, 0, 0, 0)
      }
      continue
    }

    return cursor.getTime()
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
  if (trimmed.includes('/')) return null
  if (trimmed === '1-5') return '工作日'
  if (trimmed === '0,6' || trimmed === '6,0' || trimmed === '6,7' || trimmed === '7,6') {
    return '周末'
  }
  if (trimmed === '0' || trimmed === '7') return '每周日'
  if (trimmed.includes(',')) {
    const rawParts = trimmed.split(',')
    const days: number[] = []
    for (const part of rawParts) {
      const parsed = parseStrictInt(part)
      if (parsed === null || parsed < 0 || parsed > 7) return null
      days.push(parsed)
    }
    if (days.length === 0) return null
    if (days.every((d) => d === 0 || d === 6 || d === 7)) return '周末'
    return days.map((d) => weekdayName(d)).join('、')
  }
  if (trimmed.includes('-')) {
    const bounds = trimmed.split('-')
    if (bounds.length !== 2) return null
    const s = parseStrictInt(bounds[0])
    const e = parseStrictInt(bounds[1])
    if (s === null || e === null || s < 0 || e > 7 || s > e) return null
    return `每${weekdayName(s)}至${weekdayName(e)}`
  }
  const num = parseStrictInt(trimmed)
  if (num === null || num < 0 || num > 7) return null
  return `每${weekdayName(num)}`
}

/**
 * Human readable Chinese description for a schedule, e.g.
 * `每天 09:00`, `工作日 18:30`, `每 30 分钟`, `单次 · 2025-01-01 09:00`.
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
    const step = parseStrictInt(minF.slice(2))
    if (step !== null && step >= 1) return `每 ${step} 分钟`
  }

  // Step hours (M */N * * *)
  if (hourF.startsWith('*/') && allDates && dowF === '*') {
    const step = parseStrictInt(hourF.slice(2))
    const m = parseStrictInt(minF)
    if (step !== null && step >= 1 && m !== null) {
      return m === 0 ? `每 ${step} 小时整点` : `每 ${step} 小时第 ${m} 分`
    }
  }

  // Hourly (M * * * *)
  if (hourF === '*' && allDates && dowF === '*') {
    if (minF === '*') return '每分钟'
    const m = parseStrictInt(minF)
    if (m !== null) return m === 0 ? '每小时整点' : `每小时第 ${m} 分`
  }

  const minute = parseStrictInt(minF)
  const hour = parseStrictInt(hourF)
  if (minute === null || hour === null) return `自定义 Cron ${expr}`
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
    const dom = parseStrictInt(domF)
    if (dom !== null) return `每月 ${dom} 日 ${time}`
  }

  // Yearly (M H D Mon *)
  if (dowF === '*') {
    const dom = parseStrictInt(domF)
    const mon = parseStrictInt(monF)
    if (dom !== null && mon !== null) {
      return `每年 ${mon} 月 ${dom} 日 ${time}`
    }
  }

  return `自定义 Cron ${expr}`
}
