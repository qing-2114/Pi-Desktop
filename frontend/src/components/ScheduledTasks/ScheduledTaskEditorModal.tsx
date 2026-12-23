import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Bot,
  Calendar,
  Clock,
  Cpu,
  FolderOpen,
  Repeat,
  Timer,
  X
} from 'lucide-react'
import type { ThinkingLevel } from '@/types/models'
import type {
  WorkspaceScheduleType,
  WorkspaceScheduledTask,
  WorkspaceScheduledTaskInput,
  WorkspaceSessionMode
} from '@shared/scheduled-task-types'
import {
  formatRelativeScheduleTime,
  formatScheduleHumanReadable,
  isValidCronExpression
} from '@shared/schedule-utils'
import {
  dmChatId,
  groupChatId,
  type BotRoutine,
  type RoutineKind,
  type RoutineScheduleType
} from '@shared/pi-bot-types'
import { useAppStore, resolveDefaultModel } from '@/stores/app-store'
import { useScheduledTaskStore } from '@/stores/scheduled-task-store'
import { usePiBotStore } from '@/plugins/pi-bot/pi-bot-store'
import { isPluginEnabled } from '@/plugins/registry'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'

const DEFAULT_MODEL = '__default__'
const DEFAULT_THINKING = '__default__'
const DEFAULT_CHAT = '__dm__'

const CRON_PRESETS: Array<{ label: string; expr: string }> = [
  { label: '每天 09:00', expr: '0 9 * * *' },
  { label: '每天 18:30', expr: '30 18 * * *' },
  { label: '工作日 09:00', expr: '0 9 * * 1-5' },
  { label: '工作日 18:30', expr: '30 18 * * 1-5' },
  { label: '每周一 09:00', expr: '0 9 * * 1' },
  { label: '每月 1 日 09:00', expr: '0 9 1 * *' }
]

const INTERVAL_PRESETS: Array<{ label: string; minutes: number }> = [
  { label: '每 30 分钟', minutes: 30 },
  { label: '每 2 小时', minutes: 120 },
  { label: '每 6 小时', minutes: 360 },
  { label: '每 12 小时', minutes: 720 },
  { label: '每天', minutes: 1440 }
]

const THINKING_OPTIONS: Array<SelectOption<string>> = [
  { value: DEFAULT_THINKING, label: '跟随默认' },
  { value: 'off', label: 'Off' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'X-High' },
  { value: 'max', label: 'Max' }
]

export interface ScheduledTaskEditorTarget {
  scope: 'workspace' | 'bot'
  workspaceTask?: WorkspaceScheduledTask | null
  botRoutine?: BotRoutine | null
  defaultWorkspaceId?: string
  defaultBotId?: string
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function toDateTimeLocal(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function fromDateTimeLocal(value: string): number | undefined {
  if (!value.trim()) return undefined
  const ts = new Date(value).getTime()
  return Number.isFinite(ts) ? ts : undefined
}

function encodeModelValue(provider: string, id: string): string {
  return `${provider}::${id}`
}

export function ScheduledTaskEditorModal({
  target,
  onClose
}: {
  target: ScheduledTaskEditorTarget | null
  onClose: () => void
}) {
  const workspaces = useAppStore((s) => s.workspaces)
  const sessions = useAppStore((s) => s.sessions)
  const models = useAppStore((s) => s.models)
  const settings = useAppStore((s) => s.settings)

  const createTask = useScheduledTaskStore((s) => s.createTask)
  const updateTask = useScheduledTaskStore((s) => s.updateTask)

  const bots = usePiBotStore((s) => s.snapshot.bots)
  const groups = usePiBotStore((s) => s.snapshot.groups)
  const createRoutine = usePiBotStore((s) => s.createRoutine)
  const updateRoutine = usePiBotStore((s) => s.updateRoutine)

  const editingTask = target?.workspaceTask ?? null
  const editingRoutine = target?.botRoutine ?? null
  const piBotEnabled = isPluginEnabled(
    'pi-bot',
    settings.enabledPlugins,
    settings.deletedPlugins
  )

  const [scope, setScope] = useState<'workspace' | 'bot'>('workspace')
  const [workspaceId, setWorkspaceId] = useState('')
  const [botId, setBotId] = useState('')
  const [title, setTitle] = useState('')
  const [prompt, setPrompt] = useState('')
  const [scheduleType, setScheduleType] = useState<WorkspaceScheduleType>('cron')
  const [cronExpr, setCronExpr] = useState('0 9 * * *')
  const [intervalMinutesText, setIntervalMinutesText] = useState('60')
  const [runAtLocal, setRunAtLocal] = useState(() =>
    toDateTimeLocal(Date.now() + 3600_000)
  )
  const [sessionMode, setSessionMode] = useState<WorkspaceSessionMode>('new_session')
  const [targetSessionId, setTargetSessionId] = useState('')
  const [modelValue, setModelValue] = useState(DEFAULT_MODEL)
  const [thinkingValue, setThinkingValue] = useState<string>(DEFAULT_THINKING)
  const [forwardToFeishu, setForwardToFeishu] = useState(true)
  const [botKind, setBotKind] = useState<RoutineKind>('routine')
  const [targetChatId, setTargetChatId] = useState(DEFAULT_CHAT)
  const [minScoreText, setMinScoreText] = useState('7')
  const [cooldownMinutesText, setCooldownMinutesText] = useState('120')
  const [dailyCapText, setDailyCapText] = useState('4')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!target) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [target, saving, onClose])

  useEffect(() => {
    if (!target) return
    setError(null)
    setSaving(false)

    if (target.workspaceTask) {
      const t = target.workspaceTask
      setScope('workspace')
      setWorkspaceId(t.workspaceId)
      setTitle(t.title)
      setPrompt(t.prompt)
      setScheduleType(t.scheduleType)
      setCronExpr(t.cronExpr ?? '0 9 * * *')
      setIntervalMinutesText(String(t.intervalMinutes ?? 60))
      setRunAtLocal(toDateTimeLocal(t.runAt ?? Date.now() + 3600_000))
      setSessionMode(t.sessionMode)
      setTargetSessionId(t.targetSessionId ?? '')
      setForwardToFeishu(t.forwardToFeishu ?? true)
      setThinkingValue(t.thinkingLevel ?? DEFAULT_THINKING)
      const matchedModel = t.model
        ? models.find(
            (m) =>
              m.id === t.model?.id &&
              (m.provider === t.model.provider || m.providerId === t.model.provider)
          )
        : undefined
      setModelValue(
        matchedModel
          ? encodeModelValue(matchedModel.providerId ?? matchedModel.provider, matchedModel.id)
          : DEFAULT_MODEL
      )
      setBotKind('routine')
      setTargetChatId(DEFAULT_CHAT)
      return
    }

    if (target.botRoutine) {
      const r = target.botRoutine
      setScope('bot')
      setBotId(r.botId)
      setTitle(r.name)
      setPrompt(r.prompt)
      const rSchedule: RoutineScheduleType = r.scheduleType === 'cron' ? 'cron' : 'interval'
      setScheduleType(rSchedule)
      setCronExpr(r.cronExpr ?? '0 9 * * *')
      setIntervalMinutesText(String(Math.max(5, r.intervalMinutes ?? 120)))
      setBotKind(r.kind)
      setTargetChatId(
        !r.targetChatId || r.targetChatId === dmChatId(r.botId)
          ? DEFAULT_CHAT
          : r.targetChatId
      )
      setMinScoreText(String(r.minScore ?? 7))
      setCooldownMinutesText(String(r.cooldownMinutes ?? 120))
      setDailyCapText(String(r.dailyCap ?? 4))
      setForwardToFeishu(r.forwardToFeishu)
      setThinkingValue(r.thinkingLevel ?? DEFAULT_THINKING)
      const matchedModel = r.model
        ? models.find(
            (m) =>
              m.id === r.model?.modelId &&
              (m.provider === r.model.provider || m.providerId === r.model.provider)
          )
        : undefined
      setModelValue(
        matchedModel
          ? encodeModelValue(matchedModel.providerId ?? matchedModel.provider, matchedModel.id)
          : DEFAULT_MODEL
      )
      setSessionMode('new_session')
      setTargetSessionId('')
      return
    }

    const initialScope = piBotEnabled ? target.scope : 'workspace'
    setScope(initialScope)
    setWorkspaceId(target.defaultWorkspaceId ?? workspaces[0]?.id ?? '')
    setBotId(target.defaultBotId ?? bots[0]?.id ?? '')
    setTitle('')
    setPrompt('')
    setScheduleType('cron')
    setCronExpr('0 9 * * *')
    setIntervalMinutesText(initialScope === 'bot' ? '120' : '60')
    setRunAtLocal(toDateTimeLocal(Date.now() + 3600_000))
    setSessionMode('new_session')
    setTargetSessionId('')
    setModelValue(DEFAULT_MODEL)
    setThinkingValue(DEFAULT_THINKING)
    setForwardToFeishu(true)
    setBotKind('routine')
    setTargetChatId(DEFAULT_CHAT)
    setMinScoreText('7')
    setCooldownMinutesText('120')
    setDailyCapText('4')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target])

  const isEditing = Boolean(editingTask || editingRoutine)
  const effectiveScope = editingTask
    ? 'workspace'
    : editingRoutine
      ? 'bot'
      : piBotEnabled
        ? scope
        : 'workspace'

  const workspaceOptions = useMemo<Array<SelectOption<string>>>(() => {
    if (workspaces.length === 0) {
      return [{ value: '', label: '暂无可选工作区' }]
    }
    return workspaces.map((w) => ({ value: w.id, label: w.name, meta: w.path }))
  }, [workspaces])

  const botOptions = useMemo<Array<SelectOption<string>>>(() => {
    if (bots.length === 0) {
      return [{ value: '', label: '暂无可用 Bot（请先在 Bots 视图创建）' }]
    }
    return bots.map((b) => ({ value: b.id, label: b.name, meta: b.roleSummary }))
  }, [bots])

  const modelOptions = useMemo<Array<SelectOption<string>>>(() => {
    const fallback = resolveDefaultModel(models, settings.defaultModel)
    const options: Array<SelectOption<string>> = [
      {
        value: DEFAULT_MODEL,
        label: fallback ? `跟随默认（${fallback.provider} · ${fallback.name || fallback.id}）` : '跟随默认模型'
      }
    ]
    for (const m of models) {
      options.push({
        value: encodeModelValue(m.providerId ?? m.provider, m.id),
        label: m.name || m.id,
        meta: m.provider
      })
    }
    return options
  }, [models, settings.defaultModel])

  const targetSessionOptions = useMemo<Array<SelectOption<string>>>(() => {
    const options: Array<SelectOption<string>> = [
      { value: '', label: '首次运行时自动新建固定会话' }
    ]
    const list = Object.values(sessions)
      .filter(
        (s) =>
          s.workspaceId === workspaceId &&
          !s.archived &&
          s.source !== 'pi-bot' &&
          s.source !== 'feishu'
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 40)
    for (const s of list) {
      options.push({
        value: s.id,
        label: s.title || '新会话',
        meta: s.status !== 'idle' ? '执行中' : undefined
      })
    }
    return options
  }, [sessions, workspaceId])

  const botChatOptions = useMemo<Array<SelectOption<string>>>(() => {
    const bot = bots.find((b) => b.id === botId)
    const options: Array<SelectOption<string>> = [
      { value: DEFAULT_CHAT, label: `私聊 · ${bot?.name ?? '当前 Bot'}` }
    ]
    for (const g of groups) {
      options.push({
        value: groupChatId(g.id),
        label: `群聊 · ${g.name}`,
        meta: `${g.memberBotIds.length} 位成员`
      })
    }
    return options
  }, [bots, groups, botId])

  const scheduleTypeOptions: WorkspaceScheduleType[] =
    effectiveScope === 'bot' ? ['cron', 'interval'] : ['cron', 'interval', 'once']

  const minIntervalMinutes = effectiveScope === 'bot' ? 5 : 1
  const parsedIntervalMinutes = Number.parseInt(intervalMinutesText.trim(), 10)

  const schedulePreview = useMemo(() => {
    if (scheduleType === 'cron') {
      if (!isValidCronExpression(cronExpr.trim())) {
        return 'Cron 表达式无效（需 5 段：分 时 日 月 周）'
      }
      return formatScheduleHumanReadable({ scheduleType: 'cron', cronExpr })
    }
    if (scheduleType === 'interval') {
      if (
        !Number.isFinite(parsedIntervalMinutes) ||
        parsedIntervalMinutes < minIntervalMinutes
      ) {
        return `请输入不小于 ${minIntervalMinutes} 的整数分钟`
      }
      return formatScheduleHumanReadable({
        scheduleType: 'interval',
        intervalMinutes: parsedIntervalMinutes
      })
    }
    const ts = fromDateTimeLocal(runAtLocal)
    if (!ts) return '请选择单次触发时间'
    const next = ts > Date.now() ? formatRelativeScheduleTime(ts) : '已到期'
    return `${formatScheduleHumanReadable({ scheduleType: 'once', runAt: ts })}（${next}）`
  }, [scheduleType, cronExpr, parsedIntervalMinutes, minIntervalMinutes, runAtLocal])

  if (!target || (!piBotEnabled && editingRoutine)) return null

  const modalTitle = editingTask
    ? `编辑工作区定时任务 · ${editingTask.title}`
    : editingRoutine
      ? `编辑 Bot 定时任务 · ${editingRoutine.name}`
      : '新建定时任务'

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    if (!title.trim()) {
      setError('请填写任务标题')
      return
    }
    if (!prompt.trim()) {
      setError('请填写要执行的 Prompt')
      return
    }
    if (scheduleType === 'cron' && !isValidCronExpression(cronExpr.trim())) {
      setError('Cron 表达式无效，需为 5 段格式（分 时 日 月 周），例如 0 9 * * *')
      return
    }
    if (scheduleType === 'interval') {
      if (
        !Number.isFinite(parsedIntervalMinutes) ||
        parsedIntervalMinutes < minIntervalMinutes
      ) {
        setError(`间隔时间需为不小于 ${minIntervalMinutes} 的整数分钟`)
        return
      }
    }
    const resolvedIntervalMinutes = Math.max(
      minIntervalMinutes,
      Number.isFinite(parsedIntervalMinutes)
        ? Math.round(parsedIntervalMinutes)
        : minIntervalMinutes
    )
    const resolvedMinScore = Math.min(
      10,
      Math.max(1, Number.parseInt(minScoreText.trim(), 10) || 7)
    )
    const resolvedCooldownMinutes = Math.max(
      5,
      Number.parseInt(cooldownMinutesText.trim(), 10) || 120
    )
    const resolvedDailyCap = Math.max(
      1,
      Number.parseInt(dailyCapText.trim(), 10) || 4
    )
    const runAtTs =
      scheduleType === 'once' ? fromDateTimeLocal(runAtLocal) : undefined
    if (scheduleType === 'once' && !runAtTs) {
      setError('请选择单次触发的日期时间')
      return
    }

    const pickedModel =
      modelValue !== DEFAULT_MODEL
        ? models.find(
            (m) => encodeModelValue(m.providerId ?? m.provider, m.id) === modelValue
          )
        : undefined
    const thinkingLevel: ThinkingLevel | null =
      thinkingValue === DEFAULT_THINKING
        ? null
        : (thinkingValue as ThinkingLevel)

    setSaving(true)
    try {
      if (effectiveScope === 'workspace') {
        if (!workspaceId.trim()) {
          setError('请选择所属工作区')
          return
        }
        const input: WorkspaceScheduledTaskInput = {
          workspaceId,
          title: title.trim(),
          prompt: prompt.trim(),
          enabled: editingTask ? editingTask.enabled : true,
          scheduleType,
          cronExpr: scheduleType === 'cron' ? cronExpr.trim() : undefined,
          intervalMinutes:
            scheduleType === 'interval' ? resolvedIntervalMinutes : undefined,
          runAt: scheduleType === 'once' ? runAtTs : undefined,
          sessionMode,
          targetSessionId:
            sessionMode === 'reuse_session'
              ? targetSessionId.trim() || null
              : null,
          model: pickedModel
            ? {
                provider: pickedModel.providerId ?? pickedModel.provider,
                id: pickedModel.id,
                label: pickedModel.name || pickedModel.id
              }
            : null,
          thinkingLevel,
          forwardToFeishu
        }
        const result = editingTask
          ? await updateTask(editingTask.id, input)
          : await createTask(input)
        if (!result) return
        onClose()
        return
      }

      // Bot scope
      if (!botId.trim()) {
        setError('请选择归属 Bot（若列表为空请先在 Bots 视图创建 Bot）')
        return
      }
      const botScheduleType: RoutineScheduleType =
        scheduleType === 'cron' ? 'cron' : 'interval'
      const botModel = pickedModel
        ? {
            provider: pickedModel.providerId ?? pickedModel.provider,
            modelId: pickedModel.id,
            label: pickedModel.name || pickedModel.id
          }
        : null
      const chatId = targetChatId === DEFAULT_CHAT ? dmChatId(botId) : targetChatId
      const routinePatch = {
        name: title.trim(),
        kind: botKind,
        scheduleType: botScheduleType,
        cronExpr: botScheduleType === 'cron' ? cronExpr.trim() : undefined,
        intervalMinutes:
          botScheduleType === 'interval'
            ? Math.max(5, resolvedIntervalMinutes)
            : undefined,
        prompt: prompt.trim(),
        targetChatId: chatId,
        model: botModel,
        thinkingLevel,
        minScore: botKind === 'proactive' ? resolvedMinScore : undefined,
        cooldownMinutes:
          botKind === 'proactive' ? resolvedCooldownMinutes : undefined,
        dailyCap: botKind === 'proactive' ? resolvedDailyCap : undefined,
        forwardToFeishu
      }
      const result = editingRoutine
        ? await updateRoutine(editingRoutine.id, routinePatch)
        : await createRoutine({ botId, ...routinePatch, enabled: true })
      if (!result) return
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={modalTitle}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose()
      }}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-[680px] flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] animate-fade-in-up"
        style={{ boxShadow: 'var(--shadow-lg)' }}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              {modalTitle}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Scope & Owner */}
          <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                作用域与归属
              </span>
              {!isEditing && piBotEnabled && (
                <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      setScope('workspace')
                    }}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                      effectiveScope === 'workspace'
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <FolderOpen className="h-3 w-3" />
                    工作区
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setScope('bot')
                      if (scheduleType === 'once') setScheduleType('cron')
                      const parsed = Number.parseInt(intervalMinutesText.trim(), 10)
                      if (!Number.isFinite(parsed) || parsed < 5) {
                        setIntervalMinutesText('5')
                      }
                    }}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                      effectiveScope === 'bot'
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Bot className="h-3 w-3" />
                    Bot
                  </button>
                </div>
              )}
            </div>

            {effectiveScope === 'workspace' ? (
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  所属工作区
                </label>
                <CustomSelect
                  value={workspaceId}
                  options={workspaceOptions}
                  onChange={(nextWorkspaceId) => {
                    setWorkspaceId(nextWorkspaceId)
                    setTargetSessionId('')
                  }}
                  disabled={Boolean(editingTask)}
                  className="w-full"
                />
              </div>
            ) : (
              <div className="space-y-2.5">
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                    归属 Bot
                  </label>
                  <CustomSelect
                    value={botId}
                    options={botOptions}
                    onChange={setBotId}
                    disabled={Boolean(editingRoutine)}
                    className="w-full"
                  />
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      任务类型
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setBotKind('routine')}
                        className={`rounded-lg border py-1.5 text-[11px] font-medium transition-colors ${
                          botKind === 'routine'
                            ? 'border-sky-400 bg-sky-500/15 text-sky-300'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                        }`}
                      >
                        ⏰ 定时必达
                      </button>
                      <button
                        type="button"
                        onClick={() => setBotKind('proactive')}
                        className={`rounded-lg border py-1.5 text-[11px] font-medium transition-colors ${
                          botKind === 'proactive'
                            ? 'border-violet-400 bg-violet-500/15 text-violet-300'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                        }`}
                      >
                        ✨ Muse 主动发现
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      投递目标
                    </label>
                    <CustomSelect
                      value={targetChatId}
                      options={botChatOptions}
                      onChange={setTargetChatId}
                      className="w-full"
                    />
                  </div>
                </div>
                {botKind === 'proactive' && (
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="mb-1 block text-[10.5px] text-[var(--text-muted)]">
                        价值阈值 (1~10)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={10}
                        value={minScoreText}
                        onChange={(e) => setMinScoreText(e.target.value)}
                        onBlur={() => {
                          const v = Math.min(
                            10,
                            Math.max(1, Number.parseInt(minScoreText.trim(), 10) || 7)
                          )
                          setMinScoreText(String(v))
                        }}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[10.5px] text-[var(--text-muted)]">
                        冷却期 (分钟)
                      </label>
                      <input
                        type="number"
                        min={5}
                        value={cooldownMinutesText}
                        onChange={(e) => setCooldownMinutesText(e.target.value)}
                        onBlur={() => {
                          const v = Math.max(
                            5,
                            Number.parseInt(cooldownMinutesText.trim(), 10) || 120
                          )
                          setCooldownMinutesText(String(v))
                        }}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[10.5px] text-[var(--text-muted)]">
                        每日上限 (次)
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={dailyCapText}
                        onChange={(e) => setDailyCapText(e.target.value)}
                        onBlur={() => {
                          const v = Math.max(
                            1,
                            Number.parseInt(dailyCapText.trim(), 10) || 4
                          )
                          setDailyCapText(String(v))
                        }}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                任务标题 / 规则名称 *
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={
                  effectiveScope === 'bot'
                    ? '例如：每日 AI 工程动态简报 / 竞品更新主动巡检'
                    : '例如：每日代码健康巡检 / 每周依赖检查'
                }
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          {/* Schedule */}
          <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
              <Clock className="h-3.5 w-3.5 text-sky-400" />
              <span>触发规则</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {scheduleTypeOptions.map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    setScheduleType(st)
                    if (st === 'interval' && effectiveScope === 'bot') {
                      const next = Math.max(
                        5,
                        Number.isFinite(parsedIntervalMinutes) ? parsedIntervalMinutes : 5
                      )
                      setIntervalMinutesText(String(next))
                    }
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                    scheduleType === st
                      ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {st === 'cron' ? (
                    <>
                      <Calendar className="h-3 w-3" />
                      周期（Cron）
                    </>
                  ) : st === 'interval' ? (
                    <>
                      <Repeat className="h-3 w-3" />
                      固定间隔
                    </>
                  ) : (
                    <>
                      <Timer className="h-3 w-3" />
                      单次定时
                    </>
                  )}
                </button>
              ))}
            </div>

            {scheduleType === 'cron' && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {CRON_PRESETS.map((preset) => (
                    <button
                      key={preset.expr}
                      type="button"
                      onClick={() => setCronExpr(preset.expr)}
                      className={`rounded-full border px-2.5 py-1 text-[10.5px] font-medium transition-colors ${
                        cronExpr.trim() === preset.expr
                          ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center">
                  <input
                    type="text"
                    value={cronExpr}
                    onChange={(e) => setCronExpr(e.target.value)}
                    placeholder="自定义 5 段 Cron：分 时 日 月 周，例如 0 9 * * 1-5"
                    className={`w-full rounded-lg border bg-[var(--bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:outline-none ${
                      isValidCronExpression(cronExpr.trim())
                        ? 'border-[var(--border-subtle)] focus:border-[var(--accent)]'
                        : 'border-rose-500/60'
                    }`}
                  />
                  <span className="text-[11px] text-[var(--text-secondary)]">
                    {schedulePreview}
                  </span>
                </div>
              </div>
            )}

            {scheduleType === 'interval' && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {INTERVAL_PRESETS.map((preset) => (
                    <button
                      key={preset.minutes}
                      type="button"
                      onClick={() => setIntervalMinutesText(String(preset.minutes))}
                      className={`rounded-full border px-2.5 py-1 text-[10.5px] font-medium transition-colors ${
                        parsedIntervalMinutes === preset.minutes
                          ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center">
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 text-[11px] text-[var(--text-muted)]">每</span>
                    <input
                      type="number"
                      min={minIntervalMinutes}
                      value={intervalMinutesText}
                      onChange={(e) => setIntervalMinutesText(e.target.value)}
                      onBlur={() => {
                        const v = Math.max(
                          minIntervalMinutes,
                          Number.parseInt(intervalMinutesText.trim(), 10) ||
                            minIntervalMinutes
                        )
                        setIntervalMinutesText(String(v))
                      }}
                      className={`w-28 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none`}
                    />
                    <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                      分钟执行一次{effectiveScope === 'bot' ? '（最小 5 分钟）' : ''}
                    </span>
                  </div>
                  <span className="text-[11px] text-[var(--text-secondary)]">
                    {schedulePreview}
                  </span>
                </div>
              </div>
            )}

            {scheduleType === 'once' && (
              <div className="space-y-2">
                <input
                  type="datetime-local"
                  value={runAtLocal}
                  onChange={(e) => setRunAtLocal(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                />
                <div className="text-[11px] text-[var(--text-secondary)]">{schedulePreview}</div>
                <p className="text-[10.5px] text-[var(--text-muted)]">
                  单次任务触发成功后会自动置为停用状态，不会重复执行。
                </p>
              </div>
            )}
          </div>

          {/* Workspace execution session strategy */}
          {effectiveScope === 'workspace' && (
            <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-3.5">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                执行会话策略
              </span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setSessionMode('new_session')}
                  className={`rounded-xl border p-2.5 text-left transition-colors ${
                    sessionMode === 'new_session'
                      ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="text-[12px] font-medium text-[var(--text-primary)]">
                    新建会话
                  </div>
                  <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--text-muted)]">
                    每次到点在目标工作区自动创建一条新会话并执行 Prompt（标题带 [定时] 前缀）。
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setSessionMode('reuse_session')}
                  className={`rounded-xl border p-2.5 text-left transition-colors ${
                    sessionMode === 'reuse_session'
                      ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="text-[12px] font-medium text-[var(--text-primary)]">
                    复用固定会话
                  </div>
                  <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--text-muted)]">
                    绑定或首次自动创建固定会话，后续每次都在该会话中继续执行；会话正忙时本次跳过。
                  </p>
                </button>
              </div>
              {sessionMode === 'reuse_session' && (
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                    目标固定会话（可留空，首次运行时自动创建并回写绑定）
                  </label>
                  <CustomSelect
                    value={targetSessionId}
                    options={targetSessionOptions}
                    onChange={setTargetSessionId}
                    className="w-full"
                  />
                </div>
              )}
            </div>
          )}

          {/* Model & Thinking */}
          <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
              <Cpu className="h-3.5 w-3.5 text-indigo-400" />
              <span>模型与思考强度覆盖</span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  执行模型
                </label>
                <CustomSelect
                  value={modelValue}
                  options={modelOptions}
                  onChange={setModelValue}
                  className="w-full"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  思考强度（Thinking Level）
                </label>
                <CustomSelect
                  value={thinkingValue}
                  options={THINKING_OPTIONS}
                  onChange={setThinkingValue}
                  className="w-full"
                />
              </div>
            </div>
            <label className="flex cursor-pointer items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs">
              <span className="text-[var(--text-primary)]">
                {effectiveScope === 'bot'
                  ? '摸鱼模式转发飞书卡片'
                  : '摸鱼模式转发飞书摘要'}
              </span>
              <input
                type="checkbox"
                checked={forwardToFeishu}
                onChange={(e) => setForwardToFeishu(e.target.checked)}
                className="h-4 w-4 accent-indigo-500"
              />
            </label>
          </div>

          {/* Prompt */}
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
              完整 Prompt（到点发送给 Agent 的指令）*
            </label>
            <textarea
              rows={5}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="描述到点需要执行的具体任务、上下文与期望输出格式…"
              className="w-full resize-y rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-400">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="rounded-lg px-4 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {saving ? '保存中…' : isEditing ? '保存更改' : '创建定时任务'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  )
}
