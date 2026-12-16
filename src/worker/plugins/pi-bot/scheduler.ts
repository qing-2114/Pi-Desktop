import { randomUUID } from 'node:crypto'
import type { WorkerPluginContext } from '../../../shared/plugin-types'
import {
  dmChatId,
  type BotGroup,
  type BotNotificationPayload,
  type BotProfile,
  type BotRoutine,
  type BotTimelineMessage,
  type PiBotConfig
} from '../../../shared/pi-bot-types'
import type { BotMemoryManager } from './memory-manager'
import type { PiBotStorage } from './storage'
import type { BotThreadRuntime } from './thread-runtime'

/**
 * Lightweight 5-field cron matcher: `minute hour dayOfMonth month dayOfWeek`
 * Supports `*`, `* /n`, `a-b`, `a-b/n`, and comma-separated lists.
 */
export function matchCronField(field: string, value: number, min: number, max: number): boolean {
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

function localDateKey(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function minuteKey(d = new Date()): string {
  return `${localDateKey(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export interface SchedulerCallbacks {
  getConfig: () => PiBotConfig
  getRoutines: () => BotRoutine[]
  updateRoutineInternal: (
    routineId: string,
    updater: (r: BotRoutine) => BotRoutine
  ) => void
  getBot: (botId: string) => BotProfile | undefined
  getGroup: (groupId: string) => BotGroup | undefined
  onNotification: (payload: BotNotificationPayload) => void
  onStateChanged: () => void
}

interface ProactiveEvalResult {
  worthNotifying: boolean
  score: number
  urgency: 'low' | 'normal' | 'high'
  title: string
  summary: string
  message: string
}

export class BotScheduler {
  private timer: ReturnType<typeof setInterval> | null = null
  private runningIds = new Set<string>()
  private lastCronFireKey = new Map<string, string>()

  constructor(
    private readonly storage: PiBotStorage,
    private readonly memory: BotMemoryManager,
    private readonly runtime: BotThreadRuntime,
    private readonly callbacks: SchedulerCallbacks
  ) {}

  start(getCtx: () => WorkerPluginContext | null): void {
    this.stop()
    this.timer = setInterval(() => {
      const ctx = getCtx()
      if (!ctx) return
      void this.tick(ctx)
    }, 30_000)
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private async tick(ctx: WorkerPluginContext): Promise<void> {
    const now = new Date()
    const nowMs = now.getTime()
    const curMinKey = minuteKey(now)
    const routines = this.callbacks.getRoutines()

    for (const routine of routines) {
      if (!routine.enabled) continue
      if (this.runningIds.has(routine.id)) continue

      let shouldFire = false
      if (routine.scheduleType === 'cron') {
        if (
          routine.cronExpr &&
          this.lastCronFireKey.get(routine.id) !== curMinKey &&
          matchesCronExpression(routine.cronExpr, now)
        ) {
          this.lastCronFireKey.set(routine.id, curMinKey)
          shouldFire = true
        }
      } else {
        const intervalMs = Math.max(5, routine.intervalMinutes ?? 120) * 60_000
        const lastRun = routine.lastRunAt ?? routine.createdAt
        if (nowMs - lastRun >= intervalMs) {
          shouldFire = true
        }
      }

      if (shouldFire) {
        void this.executeRoutine(ctx, routine.id, false)
      }
    }
  }

  async runRoutineNow(
    ctx: WorkerPluginContext,
    routineId: string
  ): Promise<{ status: 'ok' | 'skipped' | 'error'; summary: string }> {
    return this.executeRoutine(ctx, routineId, true)
  }

  private async executeRoutine(
    ctx: WorkerPluginContext,
    routineId: string,
    manualTrigger: boolean
  ): Promise<{ status: 'ok' | 'skipped' | 'error'; summary: string }> {
    if (this.runningIds.has(routineId)) {
      return { status: 'skipped', summary: '该例程正在执行中' }
    }

    const routine = this.callbacks.getRoutines().find((r) => r.id === routineId)
    if (!routine) {
      return { status: 'error', summary: `未找到例程：${routineId}` }
    }
    const bot = this.callbacks.getBot(routine.botId)
    if (!bot) {
      return { status: 'error', summary: `未找到关联 Bot：${routine.botId}` }
    }

    const cfg = this.callbacks.getConfig()
    const now = Date.now()
    const today = localDateKey()

    // Muse proactive pre-check: Cooldown & Daily Cap gates (skip only on automatic ticks)
    if (routine.kind === 'proactive' && !manualTrigger) {
      const cooldownMs =
        Math.max(5, routine.cooldownMinutes ?? cfg.defaultProactiveCooldownMinutes) *
        60_000
      if (routine.lastNotifiedAt && now - routine.lastNotifiedAt < cooldownMs) {
        this.callbacks.updateRoutineInternal(routine.id, (r) => ({
          ...r,
          lastRunAt: now,
          lastStatus: 'skipped',
          lastSummary: '处于冷却期内，静默跳过'
        }))
        return { status: 'skipped', summary: '处于冷却期内，静默跳过' }
      }

      const dailyCap = Math.max(1, routine.dailyCap ?? cfg.defaultProactiveDailyCap)
      const countToday =
        routine.dailyNotifyDate === today ? (routine.dailyNotifyCount ?? 0) : 0
      if (countToday >= dailyCap) {
        this.callbacks.updateRoutineInternal(routine.id, (r) => ({
          ...r,
          lastRunAt: now,
          lastStatus: 'skipped',
          lastSummary: `已达今日主动提醒上限（${dailyCap} 次）`
        }))
        return { status: 'skipped', summary: `已达今日主动提醒上限（${dailyCap} 次）` }
      }
    }

    this.runningIds.add(routineId)
    const chatId = routine.targetChatId || dmChatId(bot.id)
    const isGroup = chatId.startsWith('group_')
    const group = isGroup ? this.callbacks.getGroup(chatId.slice('group_'.length)) : undefined
    const chatTitle = isGroup ? (group?.name ?? chatId) : bot.name

    try {
      if (routine.kind === 'routine') {
        // Scheduled routine: always runs in Side Session and delivers result card + bot message
        const res = await this.runtime.runSideSession(ctx, {
          bot,
          kind: 'routine',
          title: `定时例程 · ${routine.name}`,
          taskPrompt: routine.prompt,
          parentChatId: chatId,
          attachCardToChat: true,
          model: routine.model ?? bot.defaultModel,
          thinkingLevel: routine.thinkingLevel ?? bot.defaultThinkingLevel,
          subtaskDepth: 1
        })

        const finishedAt = Date.now()
        if (res.status !== 'completed') {
          const errText = res.errorMessage || '定时例程执行异常'
          this.callbacks.updateRoutineInternal(routine.id, (r) => ({
            ...r,
            lastRunAt: finishedAt,
            lastStatus: 'error',
            lastSummary: errText.slice(0, 200)
          }))
          this.memory.appendJournal(bot.id, 'routine', `定时例程「${routine.name}」执行失败：${errText}`)
          this.callbacks.onNotification({
            notificationId: `rtn-err-${randomUUID().slice(0, 8)}`,
            botId: bot.id,
            botName: bot.name,
            chatId,
            chatType: isGroup ? 'group' : 'dm',
            chatTitle,
            kind: 'error',
            urgency: 'high',
            title: `定时例程异常 · ${routine.name}`,
            summary: errText.slice(0, 500),
            forwardToFeishu: routine.forwardToFeishu && bot.forwardToFeishu,
            timestamp: finishedAt
          })
          this.callbacks.onStateChanged()
          return { status: 'error', summary: errText }
        }

        const content = res.finalText || '（定时例程执行完成，无文本输出）'
        const botMsg: BotTimelineMessage = {
          id: `rtn-${finishedAt}-${randomUUID().slice(0, 6)}`,
          chatId,
          kind: 'bot',
          botId: bot.id,
          botName: bot.name,
          content,
          modelLabel: res.helper.modelLabel,
          thinkingLevel: res.helper.thinkingLevel,
          badge: 'routine',
          createdAt: finishedAt,
          completedAt: finishedAt
        }
        this.storage.appendChatMessage(chatId, botMsg)
        ctx.emit('chat_message', { chatId, message: botMsg })

        this.callbacks.updateRoutineInternal(routine.id, (r) => ({
          ...r,
          lastRunAt: finishedAt,
          lastStatus: 'ok',
          lastSummary: content.replace(/\s+/g, ' ').slice(0, 140),
          lastNotifiedAt: finishedAt
        }))
        this.memory.appendJournal(
          bot.id,
          'routine',
          `定时例程「${routine.name}」已完成：${content.replace(/\s+/g, ' ').slice(0, 140)}`
        )
        this.callbacks.onNotification({
          notificationId: `rtn-${randomUUID().slice(0, 8)}`,
          botId: bot.id,
          botName: bot.name,
          chatId,
          chatType: isGroup ? 'group' : 'dm',
          chatTitle,
          kind: 'routine',
          urgency: 'normal',
          title: `定时完成 · ${routine.name}`,
          summary: content.slice(0, 550),
          forwardToFeishu: routine.forwardToFeishu && bot.forwardToFeishu,
          timestamp: finishedAt
        })
        this.callbacks.onStateChanged()
        return { status: 'ok', summary: content.slice(0, 160) }
      }

      // Muse Proactive Discovery: silent Side Session probe (full tools incl. bash & web_search) + Value Score Gate
      const minScore = routine.minScore ?? cfg.defaultProactiveMinScore
      const proactivePrompt = [
        '你正在执行一次后台静默「Muse 主动发现巡检」。你可以自由使用联网搜索（`web_search`）、终端命令（`bash`，如 curl / python / git 等）以及你的记忆和笔记工具（`bot_note_read` / `bot_note_write`）来检查目标动态。',
        `巡检规则名称：${routine.name}`,
        `巡检指令：${routine.prompt}`,
        '',
        '建议：如果巡检涉及持续跟踪外部更新（如博主帖子、网页、仓库、接口变化），请先用 `bot_note_read` 读取上次记录的最新状态游标；发现新更新时再用 `bot_note_write` 更新游标以避免重复上报。',
        '',
        '完成巡检后，请严格按照以下 JSON 格式输出你的自评结论（不要包裹额外说明）：',
        '{',
        '  "worthNotifying": true 或 false,',
        '  "score": 1到10的整数（只有真正有价值、值得主动找用户聊的发现才给 >= 7 分；无异常/无新进展请给 <= 4 分）,',
        '  "urgency": "low" | "normal" | "high",',
        '  "title": "简短标题（≤20字）",',
        '  "summary": "简明摘要（≤200字，用于系统通知与飞书卡片）",',
        '  "message": "以你自然贴心的同事口吻发给用户的开场消息（Markdown）"',
        '}'
      ].join('\n')

      const res = await this.runtime.runSideSession(ctx, {
        bot,
        kind: 'proactive',
        title: `Muse 主动巡检 · ${routine.name}`,
        taskPrompt: proactivePrompt,
        parentChatId: chatId,
        attachCardToChat: false, // Only attach to timeline if it passes the value gate!
        model: routine.model ?? bot.defaultModel,
        thinkingLevel: routine.thinkingLevel ?? 'low',
        readOnly: false,
        subtaskDepth: 1
      })

      const finishedAt = Date.now()
      if (res.status !== 'completed') {
        const errText = res.errorMessage || '主动巡检执行异常'
        this.callbacks.updateRoutineInternal(routine.id, (r) => ({
          ...r,
          lastRunAt: finishedAt,
          lastStatus: 'error',
          lastSummary: errText.slice(0, 160)
        }))
        this.callbacks.onStateChanged()
        return { status: 'error', summary: errText }
      }

      const evalResult = this.parseProactiveEval(res.finalText)

      // Value Score Gate
      if (!evalResult || !evalResult.worthNotifying || evalResult.score < minScore) {
        const skipReason = evalResult
          ? `价值评分 ${evalResult.score}/${minScore}，静默不打扰`
          : '未发现需要提醒的高价值事项，静默跳过'
        this.callbacks.updateRoutineInternal(routine.id, (r) => ({
          ...r,
          lastRunAt: finishedAt,
          lastStatus: 'skipped',
          lastSummary: skipReason
        }))
        this.callbacks.onStateChanged()
        return { status: 'skipped', summary: skipReason }
      }

      // Passed all gates -> attach collapsible inspection card + natural bot message!
      const helperCard: BotTimelineMessage = {
        id: `hc-${res.helper.id}`,
        chatId,
        kind: 'helper_card',
        helper: {
          ...res.helper,
          resultSummary: `价值评分 ${evalResult.score}/10 · ${evalResult.summary}`
        },
        createdAt: finishedAt - 1
      }
      this.storage.appendChatMessage(chatId, helperCard)
      ctx.emit('chat_message', { chatId, message: helperCard })

      const botMsg: BotTimelineMessage = {
        id: `pro-${finishedAt}-${randomUUID().slice(0, 6)}`,
        chatId,
        kind: 'bot',
        botId: bot.id,
        botName: bot.name,
        content: evalResult.message || evalResult.summary,
        modelLabel: res.helper.modelLabel,
        thinkingLevel: res.helper.thinkingLevel,
        badge: 'proactive',
        createdAt: finishedAt,
        completedAt: finishedAt
      }
      this.storage.appendChatMessage(chatId, botMsg)
      ctx.emit('chat_message', { chatId, message: botMsg })

      const nextDailyCount =
        routine.dailyNotifyDate === today ? (routine.dailyNotifyCount ?? 0) + 1 : 1
      this.callbacks.updateRoutineInternal(routine.id, (r) => ({
        ...r,
        lastRunAt: finishedAt,
        lastStatus: 'ok',
        lastSummary: `[${evalResult.score}/10] ${evalResult.title}`,
        lastNotifiedAt: finishedAt,
        dailyNotifyDate: today,
        dailyNotifyCount: nextDailyCount
      }))

      this.memory.appendJournal(
        bot.id,
        'proactive',
        `主动发现「${evalResult.title}」(评分 ${evalResult.score}/10)：${evalResult.summary}`
      )

      this.callbacks.onNotification({
        notificationId: `pro-${randomUUID().slice(0, 8)}`,
        botId: bot.id,
        botName: bot.name,
        chatId,
        chatType: isGroup ? 'group' : 'dm',
        chatTitle,
        kind: 'proactive',
        urgency: evalResult.urgency,
        title: evalResult.title || `主动发现 · ${routine.name}`,
        summary: evalResult.summary || evalResult.message.slice(0, 400),
        forwardToFeishu: routine.forwardToFeishu && bot.forwardToFeishu,
        timestamp: finishedAt
      })
      this.callbacks.onStateChanged()

      return { status: 'ok', summary: evalResult.title }
    } finally {
      this.runningIds.delete(routineId)
    }
  }

  private parseProactiveEval(raw: string): ProactiveEvalResult | null {
    const cleaned = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim()
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start === -1 || end <= start) return null
    try {
      const obj = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>
      const score = Number(obj.score ?? 0)
      const urgencyRaw = String(obj.urgency ?? 'normal')
      const urgency: 'low' | 'normal' | 'high' =
        urgencyRaw === 'low' || urgencyRaw === 'high' ? urgencyRaw : 'normal'
      return {
        worthNotifying: Boolean(obj.worthNotifying),
        score: Number.isFinite(score) ? score : 0,
        urgency,
        title: String(obj.title ?? '').trim(),
        summary: String(obj.summary ?? '').trim(),
        message: String(obj.message ?? '').trim()
      }
    } catch {
      return null
    }
  }
}
