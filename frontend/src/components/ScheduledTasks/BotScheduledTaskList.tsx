import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Loader2,
  MessageSquare,
  Pencil,
  Play,
  Sparkles,
  Trash2,
  XCircle
} from 'lucide-react'
import {
  computeNextRunAt,
  formatRelativeScheduleTime,
  formatScheduleHumanReadable,
  formatScheduleTimestamp
} from '@shared/schedule-utils'
import { dmChatId, type BotRoutine } from '@shared/pi-bot-types'
import { useAppStore } from '@/stores/app-store'
import { usePiBotStore } from '@/plugins/pi-bot/pi-bot-store'
import { BotAvatar } from '@/plugins/pi-bot/components/BotAvatar'

function statusBadge(routine: BotRoutine) {
  if (!routine.lastStatus) return null
  if (routine.lastStatus === 'ok') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-400">
        <CheckCircle2 className="h-3 w-3" />
        上次成功
      </span>
    )
  }
  if (routine.lastStatus === 'skipped') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-400">
        <AlertTriangle className="h-3 w-3" />
        上次跳过
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10.5px] font-medium text-rose-400">
      <XCircle className="h-3 w-3" />
      上次异常
    </span>
  )
}

function BotRoutineCard({
  routine,
  onEdit
}: {
  routine: BotRoutine
  onEdit: (routine: BotRoutine) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const bots = usePiBotStore((s) => s.snapshot.bots)
  const groups = usePiBotStore((s) => s.snapshot.groups)
  const runningStates = usePiBotStore((s) => s.snapshot.runtimeStates)
  const toggleRoutine = usePiBotStore((s) => s.toggleRoutine)
  const deleteRoutine = usePiBotStore((s) => s.deleteRoutine)
  const runRoutineNow = usePiBotStore((s) => s.runRoutineNow)
  const fetchSnapshot = usePiBotStore((s) => s.fetchSnapshot)
  const [running, setRunning] = useState(false)

  const bot = bots.find((b) => b.id === routine.botId)
  const targetChatId = routine.targetChatId || dmChatId(routine.botId)
  const isGroup = targetChatId.startsWith('group_')
  const targetGroup = isGroup ? groups.find((g) => g.id === targetChatId.slice(6)) : undefined
  const runtimeState = runningStates[routine.botId] ?? 'idle'

  const navigateToChat = () => {
    const app = useAppStore.getState()
    app.setScheduledTasksOpen(false)
    app.setActiveMainViewId('pi-bot:bots')
    void usePiBotStore.getState().selectChat(targetChatId)
  }

  const humanSchedule = useMemo(
    () =>
      formatScheduleHumanReadable({
        scheduleType: routine.scheduleType,
        cronExpr: routine.cronExpr,
        intervalMinutes: routine.intervalMinutes
      }),
    [routine.scheduleType, routine.cronExpr, routine.intervalMinutes]
  )

  const rawTooltip =
    routine.scheduleType === 'cron'
      ? `原始 Cron 表达式：${routine.cronExpr ?? ''}`
      : `固定间隔：每 ${routine.intervalMinutes ?? 120} 分钟`

  const nextRunAt = useMemo(
    () =>
      routine.enabled
        ? computeNextRunAt(
            {
              scheduleType: routine.scheduleType,
              cronExpr: routine.cronExpr,
              intervalMinutes: routine.intervalMinutes,
              createdAt: routine.createdAt,
              lastRunAt: routine.lastRunAt
            },
            new Date()
          )
        : null,
    [
      routine.enabled,
      routine.scheduleType,
      routine.cronExpr,
      routine.intervalMinutes,
      routine.createdAt,
      routine.lastRunAt
    ]
  )

  const modelLabel = routine.model
    ? routine.model.label || `${routine.model.provider} · ${routine.model.modelId}`
    : '跟随 Bot 默认模型'

  return (
    <div
      className={`rounded-2xl border transition-colors ${
        routine.enabled
          ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/60'
          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/30 opacity-75'
      }`}
    >
      <div className="flex flex-wrap items-start gap-3 p-4">
        <div className="flex min-w-[250px] flex-1 items-start gap-3">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            aria-label={expanded ? '收起任务详情' : '展开任务详情'}
            className="mt-1 rounded-lg p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            {expanded ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronRight className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            onClick={navigateToChat}
            title={`打开 ${bot?.name ?? 'Bot'} 对话`}
            className="mt-0.5 shrink-0 rounded-xl transition-transform hover:scale-105"
          >
            {bot ? (
              <BotAvatar spec={bot.avatar} state={runtimeState} size={36} />
            ) : (
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--bg-surface)] text-[11px] text-[var(--text-muted)]">
                ?
              </div>
            )}
          </button>

          <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={navigateToChat}
              className="inline-flex items-center gap-1.5 rounded-md bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
            >
              {bot?.name ?? routine.botId}
              <ExternalLink className="h-2.5 w-2.5 opacity-60" />
            </button>
            <span
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium ${
                routine.kind === 'proactive'
                  ? 'bg-violet-500/15 text-violet-300'
                  : 'bg-sky-500/15 text-sky-300'
              }`}
            >
              {routine.kind === 'proactive' ? (
                <>
                  <Sparkles className="h-3 w-3" />
                  Muse 主动发现
                </>
              ) : (
                <>
                  <Clock className="h-3 w-3" />
                  定时必达
                </>
              )}
            </span>
            {statusBadge(routine)}
            {!routine.enabled && (
              <span className="rounded-md bg-[var(--bg-canvas)] px-2 py-0.5 text-[10.5px] text-[var(--text-muted)]">
                已停用
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="mt-1 block max-w-full truncate text-left text-[14px] font-semibold text-[var(--text-primary)] hover:underline"
          >
            {routine.name}
          </button>

          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-[var(--text-secondary)]">
            <span
              title={rawTooltip}
              className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]"
            >
              <Clock className="h-3.5 w-3.5 text-sky-400" />
              {humanSchedule}
            </span>
            <span className="text-[var(--text-muted)]">·</span>
            {routine.enabled ? (
              nextRunAt ? (
                <span className="text-[var(--text-muted)]">
                  下次执行：
                  <span className="text-[var(--text-secondary)]">
                    {formatScheduleTimestamp(nextRunAt)}
                  </span>
                  <span className="ml-1">({formatRelativeScheduleTime(nextRunAt)})</span>
                </span>
              ) : (
                <span className="text-[var(--text-muted)]">暂无下次执行计划</span>
              )
            ) : (
              <span className="text-[var(--text-muted)]">启用后恢复调度</span>
            )}
          </div>
        </div>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <label
            className="relative inline-flex cursor-pointer items-center"
            title={routine.enabled ? '停用规则' : '启用规则'}
          >
            <input
              type="checkbox"
              checked={routine.enabled}
              onChange={(e) => void toggleRoutine(routine.id, e.target.checked)}
              className="peer sr-only"
            />
            <span className="h-5 w-9 rounded-full bg-[var(--border-strong)] transition-colors peer-checked:bg-[var(--accent)]" />
            <span className="absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-xs transition-transform peer-checked:translate-x-4" />
          </label>
          <button
            type="button"
            disabled={running}
            onClick={async () => {
              setRunning(true)
              try {
                await runRoutineNow(routine.id)
                void fetchSnapshot()
              } finally {
                setRunning(false)
              }
            }}
            title="立即执行"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] disabled:opacity-50"
          >
            {running ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">{running ? '执行中' : '立即执行'}</span>
          </button>
          <button
            type="button"
            onClick={() => onEdit(routine)}
            title="编辑规则"
            aria-label="编辑规则"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void deleteRoutine(routine.id)}
            title="删除规则"
            aria-label="删除规则"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-rose-500/10 hover:text-rose-400"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {expanded && (
        <div className="space-y-3 border-t border-[var(--border-subtle)] px-4 py-3.5 pl-12 text-xs">
          <div>
            <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
              <MessageSquare className="h-3 w-3" />
              完整 Prompt
            </div>
            <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-sans text-[11.5px] leading-relaxed text-[var(--text-primary)]">
              {routine.prompt}
            </pre>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)]">投递目标</div>
              <div className="mt-0.5 font-medium text-[var(--text-primary)]">
                {isGroup
                  ? `群聊 · ${targetGroup?.name ?? targetChatId.slice(6)}`
                  : `私聊 · ${bot?.name ?? routine.botId}`}
              </div>
              <button
                type="button"
                onClick={navigateToChat}
                className="mt-1 inline-flex items-center gap-1 text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                跳转对应对话
                <ExternalLink className="h-2.5 w-2.5" />
              </button>
            </div>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)]">模型 / 思考强度覆盖</div>
              <div className="mt-0.5 font-medium text-[var(--text-primary)]">{modelLabel}</div>
              <div className="mt-1 text-[10.5px] text-[var(--text-muted)]">
                思考强度：{routine.thinkingLevel ?? '跟随 Bot 默认'}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)]">触发规则与门控</div>
              <div className="mt-0.5 font-medium text-[var(--text-primary)]">{humanSchedule}</div>
              <div
                title={rawTooltip}
                className="mt-1 truncate font-mono text-[10.5px] text-[var(--text-muted)]"
              >
                {routine.scheduleType === 'cron'
                  ? `Cron: ${routine.cronExpr}`
                  : `间隔: ${routine.intervalMinutes} 分钟`}
              </div>
              {routine.kind === 'proactive' && (
                <div className="mt-1 text-[10.5px] text-[var(--text-muted)]">
                  价值阈值 ≥{routine.minScore ?? 7} · 冷却 {routine.cooldownMinutes ?? 120} 分钟 · 每日上限{' '}
                  {routine.dailyCap ?? 4} 次
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
            <span>
              摸鱼转发设置：
              <span className="text-[var(--text-secondary)]">
                {routine.forwardToFeishu ? '转发飞书卡片' : '不转发'}
              </span>
            </span>
            <span>·</span>
            <span>创建于 {formatScheduleTimestamp(routine.createdAt)}</span>
            <span>·</span>
            <span>更新于 {formatScheduleTimestamp(routine.updatedAt)}</span>
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                最近运行
              </span>
              {statusBadge(routine)}
            </div>
            {routine.lastRunAt ? (
              <>
                <div className="text-[10.5px] text-[var(--text-muted)]">
                  最近运行时间：{formatScheduleTimestamp(routine.lastRunAt)}
                </div>
                {routine.lastSummary && (
                  <p className="mt-1.5 whitespace-pre-wrap text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                    {routine.lastSummary}
                  </p>
                )}
              </>
            ) : (
              <p className="text-[11px] text-[var(--text-muted)]">该规则尚未执行过。</p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function BotScheduledTaskList({
  routines,
  onEdit
}: {
  routines: BotRoutine[]
  onEdit: (routine: BotRoutine) => void
}) {
  if (routines.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/30 p-10 text-center">
        <Sparkles className="mx-auto h-8 w-8 text-[var(--text-muted)]" />
        <div className="mt-3 text-sm font-medium text-[var(--text-primary)]">
          暂无匹配的 Bot 定时任务
        </div>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          点击右上角「+ 新建定时任务」，为任意 Bot 创建定时必达例程或 Muse 主动发现巡检。
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {routines.map((routine) => (
        <BotRoutineCard key={routine.id} routine={routine} onEdit={onEdit} />
      ))}
    </div>
  )
}
