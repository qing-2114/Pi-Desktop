import { useEffect, useMemo, useState } from 'react'
import {
  BookOpen,
  Check,
  Clock,
  Copy,
  Edit3,
  Eye,
  FileText,
  Loader2,
  MessageSquarePlus,
  Pin,
  Play,
  Plus,
  Save,
  ScrollText,
  Sparkles,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  Webhook,
  Zap
} from 'lucide-react'
import {
  PI_BOT_MEMORY_MAX_ITEMS,
  resolveGroupMode,
  type BotGroupMode,
  type BotProfile,
  type EventTriggerType,
  type RoutineKind,
  type RoutineScheduleType
} from '@shared/pi-bot-types'
import { formatCompactTime } from '@/utils/format'
import { isElectronRuntime } from '@/services/desktop-client'
import { MarkdownRenderer } from '@/components/ChatView/MarkdownRenderer'
import { usePiBotStore } from '../pi-bot-store'
import { BotAvatar } from './BotAvatar'

const GROUP_SOP_PRESETS = [
  {
    label: '选题→成稿→审校',
    content:
      '1. 选题/调研角色先完成事实核查与角度筛选，将完整简报通过 group_artifact_write 写入 `brief`，并在群聊中简要说明并 @写作角色 接手。\n2. 写作角色先调用 group_artifact_read 读取 `brief`，完成正文草稿写入 `draft`，并在群聊中发成稿并 @选题/审校角色 核对。\n3. 审校角色指出具体修改点，如需改稿再 @写作角色 修订并输出终稿 `final`。'
  },
  {
    label: '调研→分析→总结',
    content:
      '1. 情报/调研角色收集一手信息写入共享产物 `research`，并在群聊 @分析角色。\n2. 分析角色提炼关键结论与风险写入 `analysis`，完成后 @总管或总结角色 收尾交付。'
  },
  {
    label: '需求→实现→评审',
    content:
      '1. 产品/规划角色先明确目标与验收标准写入 `spec`，并 @开发角色 接手。\n2. 开发角色完成后汇报关键改动并 @评审角色 检查边界条件与缺陷。'
  }
]

export function BotDetailDrawer({
  onEditBot
}: {
  onEditBot: (bot: BotProfile) => void
}) {
  const snapshot = usePiBotStore((s) => s.snapshot)
  const activeChatId = usePiBotStore((s) => s.activeChatId)
  const botDetailsById = usePiBotStore((s) => s.botDetailsById)
  const drawerOpen = usePiBotStore((s) => s.drawerOpen)
  const drawerTab = usePiBotStore((s) => s.drawerTab)
  const setDrawerTab = usePiBotStore((s) => s.setDrawerTab)
  const groupDrawerTab = usePiBotStore((s) => s.groupDrawerTab)
  const setGroupDrawerTab = usePiBotStore((s) => s.setGroupDrawerTab)
  const loadBotDetail = usePiBotStore((s) => s.loadBotDetail)
  const updateBot = usePiBotStore((s) => s.updateBot)
  const deleteBot = usePiBotStore((s) => s.deleteBot)
  const upsertMemory = usePiBotStore((s) => s.upsertMemory)
  const deleteMemory = usePiBotStore((s) => s.deleteMemory)
  const clearMemories = usePiBotStore((s) => s.clearMemories)
  const consolidateMemories = usePiBotStore((s) => s.consolidateMemories)
  const readNote = usePiBotStore((s) => s.readNote)
  const writeNote = usePiBotStore((s) => s.writeNote)
  const deleteNote = usePiBotStore((s) => s.deleteNote)
  const createRoutine = usePiBotStore((s) => s.createRoutine)
  const toggleRoutine = usePiBotStore((s) => s.toggleRoutine)
  const deleteRoutine = usePiBotStore((s) => s.deleteRoutine)
  const runRoutineNow = usePiBotStore((s) => s.runRoutineNow)
  const createTrigger = usePiBotStore((s) => s.createTrigger)
  const toggleTrigger = usePiBotStore((s) => s.toggleTrigger)
  const deleteTrigger = usePiBotStore((s) => s.deleteTrigger)
  const testTriggerNow = usePiBotStore((s) => s.testTriggerNow)
  const updateGroup = usePiBotStore((s) => s.updateGroup)
  const deleteGroup = usePiBotStore((s) => s.deleteGroup)
  const nudgeGroupBot = usePiBotStore((s) => s.nudgeGroupBot)
  const readGroupArtifact = usePiBotStore((s) => s.readGroupArtifact)
  const writeGroupArtifact = usePiBotStore((s) => s.writeGroupArtifact)
  const deleteGroupArtifact = usePiBotStore((s) => s.deleteGroupArtifact)
  const runningGroups = usePiBotStore((s) => s.runningGroups)

  const isGroup = activeChatId.startsWith('group_')
  const activeBotId = !isGroup && activeChatId.startsWith('dm_') ? activeChatId.slice(3) : ''
  const activeGroupId = isGroup ? activeChatId.slice(6) : ''

  const activeBot = snapshot.bots.find((b) => b.id === activeBotId)
  const activeGroup = snapshot.groups.find((g) => g.id === activeGroupId)
  const detail = activeBotId ? botDetailsById[activeBotId] : undefined

  // Persona draft
  const [personaDraft, setPersonaDraft] = useState('')
  const [savingPersona, setSavingPersona] = useState(false)

  // Memory add/edit state
  const [newMemText, setNewMemText] = useState('')
  const [newMemPinned, setNewMemPinned] = useState(false)
  const [editingMemId, setEditingMemId] = useState<string | null>(null)
  const [editingMemText, setEditingMemText] = useState('')
  const [consolidatingMem, setConsolidatingMem] = useState(false)

  // Note viewer/editor
  const [openNoteSlug, setOpenNoteSlug] = useState<string | null>(null)
  const [noteContentDraft, setNoteContentDraft] = useState('')
  const [newNoteSlug, setNewNoteSlug] = useState('')
  const [creatingNote, setCreatingNote] = useState(false)

  // Routine creator
  const [addingRoutine, setAddingRoutine] = useState(false)
  const [rtnName, setRtnName] = useState('')
  const [rtnKind, setRtnKind] = useState<RoutineKind>('routine')
  const [rtnSchedType, setRtnSchedType] = useState<RoutineScheduleType>('cron')
  const [rtnCron, setRtnCron] = useState('0 9 * * *')
  const [rtnInterval, setRtnInterval] = useState(120)
  const [rtnPrompt, setRtnPrompt] = useState('')
  const [rtnMinScore, setRtnMinScore] = useState(7)
  const [rtnForward, setRtnForward] = useState(true)

  // Event trigger creator
  const [addingTrigger, setAddingTrigger] = useState(false)
  const [trgName, setTrgName] = useState('')
  const [trgType, setTrgType] = useState<EventTriggerType>('webhook')
  const [trgPrompt, setTrgPrompt] = useState('')
  const [trgWebhookSlug, setTrgWebhookSlug] = useState('')
  const [trgWebhookSecret, setTrgWebhookSecret] = useState('')
  const [trgWatchPath, setTrgWatchPath] = useState('')
  const [trgFileFilter, setTrgFileFilter] = useState('')
  const [trgRepoPath, setTrgRepoPath] = useState('')
  const [trgCooldownSec, setTrgCooldownSec] = useState(30)
  const [trgUseGate, setTrgUseGate] = useState(false)
  const [trgReportChief, setTrgReportChief] = useState(false)
  const [copiedTriggerId, setCopiedTriggerId] = useState<string | null>(null)

  // Group editor & shared artifacts
  const [grpNameDraft, setGrpNameDraft] = useState('')
  const [grpDescDraft, setGrpDescDraft] = useState('')
  const [grpSopDraft, setGrpSopDraft] = useState('')
  const [openArtifactSlug, setOpenArtifactSlug] = useState<string | null>(null)
  const [artifactContentDraft, setArtifactContentDraft] = useState('')
  const [artifactEditMode, setArtifactEditMode] = useState(false)
  const [creatingArtifact, setCreatingArtifact] = useState(false)
  const [newArtifactSlug, setNewArtifactSlug] = useState('')
  const [copiedArtifact, setCopiedArtifact] = useState(false)

  useEffect(() => {
    if (activeBotId) {
      void loadBotDetail(activeBotId)
    }
  }, [activeBotId, loadBotDetail])

  useEffect(() => {
    if (detail) {
      setPersonaDraft(detail.persona)
    }
  }, [detail?.bot.id, detail?.persona])

  useEffect(() => {
    if (activeGroup) {
      setGrpNameDraft(activeGroup.name)
      setGrpDescDraft(activeGroup.description ?? '')
      setGrpSopDraft(activeGroup.sop ?? '')
      setOpenArtifactSlug(null)
      setCreatingArtifact(false)
    }
  }, [activeGroup?.id, activeGroup?.name, activeGroup?.description, activeGroup?.sop])

  const botRoutines = useMemo(
    () => snapshot.routines.filter((r) => r.botId === activeBotId),
    [snapshot.routines, activeBotId]
  )

  const botTriggers = useMemo(
    () => (snapshot.triggers ?? []).filter((t) => t.botId === activeBotId),
    [snapshot.triggers, activeBotId]
  )

  if (!drawerOpen) return null
  const isElectron = isElectronRuntime()

  // ============================================================================
  // Group Chat Right Drawer (Settings & SOP | Shared Artifacts)
  // ============================================================================
  if (isGroup && activeGroup) {
    const memberSet = new Set(activeGroup.memberBotIds)
    const nonMembers = snapshot.bots.filter((b) => !memberSet.has(b.id))
    const currentMode: BotGroupMode = resolveGroupMode(activeGroup)
    const artifacts = snapshot.groupArtifactsByGroup?.[activeGroup.id] ?? []
    const groupBusy = Boolean(runningGroups[activeGroup.id])

    const handleOpenArtifact = async (slug: string) => {
      const doc = await readGroupArtifact(activeGroup.id, slug)
      setOpenArtifactSlug(slug)
      setArtifactContentDraft(doc?.content ?? '')
      setArtifactEditMode(false)
      setCreatingArtifact(false)
    }

    const handleCopyArtifact = () => {
      if (!artifactContentDraft) return
      void navigator.clipboard.writeText(artifactContentDraft).then(() => {
        setCopiedArtifact(true)
        setTimeout(() => setCopiedArtifact(false), 1800)
      })
    }

    return (
      <aside className="flex h-full w-[320px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)] overflow-hidden">
        <div
          className={`app-drag-region flex h-12 shrink-0 items-center border-b border-[var(--border-subtle)] px-4 ${
            isElectron ? 'pr-[144px]' : ''
          }`}
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <Users className="h-4 w-4 text-sky-400" />
            <span>群聊协作工作台</span>
          </div>
        </div>

        {/* Group Drawer Tabs */}
        <div className="grid shrink-0 grid-cols-2 gap-1 border-b border-[var(--border-subtle)] p-2">
          <button
            type="button"
            onClick={() => setGroupDrawerTab('settings')}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition-colors ${
              groupDrawerTab === 'settings'
                ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-2xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ScrollText className="h-3.5 w-3.5" />
            <span>编排与 SOP</span>
          </button>
          <button
            type="button"
            onClick={() => setGroupDrawerTab('artifacts')}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition-colors ${
              groupDrawerTab === 'artifacts'
                ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-2xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>共享产物</span>
            {artifacts.length > 0 && (
              <span className="rounded-full bg-indigo-500/15 px-1.5 text-[10px] font-semibold text-indigo-400 tabular-nums">
                {artifacts.length}
              </span>
            )}
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {groupDrawerTab === 'artifacts' ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    群共享产物区 (Artifacts)
                  </div>
                  <div className="text-[10.5px] text-[var(--text-muted)]">
                    Bot 之间接力共用的简报、草稿与终稿文档
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCreatingArtifact(true)
                    setOpenArtifactSlug(null)
                    setNewArtifactSlug('')
                    setArtifactContentDraft('')
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-foreground)]"
                >
                  <Plus className="h-3 w-3" />
                  新建
                </button>
              </div>

              {creatingArtifact && (
                <div className="space-y-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3">
                  <input
                    type="text"
                    value={newArtifactSlug}
                    onChange={(e) => setNewArtifactSlug(e.target.value)}
                    placeholder="文档标识，例如 brief / draft / final"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                  />
                  <textarea
                    rows={6}
                    value={artifactContentDraft}
                    onChange={(e) => setArtifactContentDraft(e.target.value)}
                    placeholder="# 文档标题&#10;&#10;在这里输入 Markdown 内容…"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCreatingArtifact(false)}
                      className="rounded-lg px-2.5 py-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={!newArtifactSlug.trim() || !artifactContentDraft.trim()}
                      onClick={async () => {
                        const slug = newArtifactSlug.trim()
                        await writeGroupArtifact(activeGroup.id, slug, artifactContentDraft)
                        setCreatingArtifact(false)
                        setOpenArtifactSlug(slug)
                        setArtifactEditMode(false)
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1 text-xs font-medium text-[var(--accent-foreground)] disabled:opacity-40"
                    >
                      <Save className="h-3 w-3" />
                      保存
                    </button>
                  </div>
                </div>
              )}

              {openArtifactSlug && (
                <div className="space-y-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3">
                  <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
                    <span className="truncate font-mono text-xs font-semibold text-[var(--text-primary)]">
                      {openArtifactSlug}.md
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={handleCopyArtifact}
                        title="复制全文"
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                      >
                        {copiedArtifact ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedArtifact ? '已复制' : '复制'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setArtifactEditMode((v) => !v)}
                        title={artifactEditMode ? '预览' : '编辑'}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                      >
                        {artifactEditMode ? (
                          <>
                            <Eye className="h-3 w-3" />
                            <span>预览</span>
                          </>
                        ) : (
                          <>
                            <Edit3 className="h-3 w-3" />
                            <span>编辑</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {artifactEditMode ? (
                    <>
                      <textarea
                        rows={10}
                        value={artifactContentDraft}
                        onChange={(e) => setArtifactContentDraft(e.target.value)}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-2 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)] focus:outline-none"
                      />
                      <div className="flex items-center justify-between">
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteGroupArtifact(activeGroup.id, openArtifactSlug)
                            setOpenArtifactSlug(null)
                          }}
                          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-rose-400 hover:bg-rose-500/10"
                        >
                          <Trash2 className="h-3 w-3" />
                          删除
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await writeGroupArtifact(
                              activeGroup.id,
                              openArtifactSlug,
                              artifactContentDraft
                            )
                            setArtifactEditMode(false)
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1 text-xs font-medium text-[var(--accent-foreground)]"
                        >
                          <Save className="h-3 w-3" />
                          保存修改
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="max-h-[420px] overflow-y-auto text-xs">
                      <MarkdownRenderer content={artifactContentDraft} />
                    </div>
                  )}
                </div>
              )}

              {artifacts.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-8 text-center text-xs text-[var(--text-muted)]">
                  暂无共享产物。群内 Bot 写作或调研时可自动写入这里，你也可以手动创建简报供它们接力读取。
                </div>
              ) : (
                <div className="space-y-1.5">
                  {artifacts.map((art) => {
                    const active = openArtifactSlug === art.slug
                    return (
                      <div
                        key={art.slug}
                        className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 transition-colors ${
                          active
                            ? 'border-indigo-400/50 bg-[var(--bg-canvas)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => void handleOpenArtifact(art.slug)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate text-xs font-medium text-[var(--text-primary)]">
                            {art.title}
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 font-mono text-[10.5px] text-[var(--text-muted)]">
                            <span>{art.slug}.md</span>
                            <span>·</span>
                            <span>{formatCompactTime(art.updatedAt)}</span>
                          </div>
                        </button>
                        <button
                          type="button"
                          title="删除产物"
                          onClick={async () => {
                            await deleteGroupArtifact(activeGroup.id, art.slug)
                            if (openArtifactSlug === art.slug) setOpenArtifactSlug(null)
                          }}
                          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Speaking Mode & Relay Controls */}
              <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3 text-xs">
                <div>
                  <div className="mb-1.5 font-medium text-[var(--text-primary)]">
                    群聊发言模式
                  </div>
                  <div className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 p-0.5">
                    {(
                      [
                        { id: 'relay', label: '接力协作' },
                        { id: 'roundtable', label: '全员圆桌' },
                        { id: 'mention_only', label: '仅 @ 触发' }
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() =>
                          void updateGroup(activeGroup.id, { mode: m.id })
                        }
                        className={`rounded-md py-1 text-[11px] font-medium transition-colors ${
                          currentMode === m.id
                            ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-2xs'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1.5 text-[10.5px] leading-relaxed text-[var(--text-muted)]">
                    {currentMode === 'relay'
                      ? '路由器选定第 1 位负责人先动手，再由 Bot 公开 @ 下一位依次接力。'
                      : currentMode === 'roundtable'
                        ? '群成员依次发言，认为无需补充的 Bot 可输出 [PASS] 静默跳过。'
                        : '仅当你明确 @某位 Bot 或点击成员头像点名时才回复。'}
                  </p>
                </div>

                <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2">
                  <span className="text-[var(--text-primary)]">接力协作上限（1~5 轮）</span>
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={activeGroup.maxHops}
                    onChange={(e) =>
                      void updateGroup(activeGroup.id, {
                        maxHops: Math.min(5, Math.max(1, Number(e.target.value) || 5))
                      })
                    }
                    className="w-14 rounded border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 py-0.5 text-center text-xs"
                  />
                </div>
                <label className="flex cursor-pointer items-center justify-between">
                  <span className="text-[var(--text-primary)]">摸鱼转发飞书</span>
                  <input
                    type="checkbox"
                    checked={activeGroup.forwardToFeishu}
                    onChange={(e) =>
                      void updateGroup(activeGroup.id, {
                        forwardToFeishu: e.target.checked
                      })
                    }
                    className="h-4 w-4 accent-indigo-500"
                  />
                </label>
              </div>

              {/* Group Info & Shared SOP */}
              <div className="space-y-2">
                <label className="block text-[11px] font-medium text-[var(--text-muted)]">
                  群名称
                </label>
                <input
                  type="text"
                  value={grpNameDraft}
                  onChange={(e) => setGrpNameDraft(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                />
                <label className="block text-[11px] font-medium text-[var(--text-muted)]">
                  群简介
                </label>
                <textarea
                  rows={2}
                  value={grpDescDraft}
                  onChange={(e) => setGrpDescDraft(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                />
                <div className="flex items-center justify-between pt-1">
                  <label className="text-[11px] font-medium text-[var(--text-muted)]">
                    群协作规范 / SOP（自动注入每位成员）
                  </label>
                </div>
                <div className="flex flex-wrap gap-1">
                  {GROUP_SOP_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => setGrpSopDraft(preset.content)}
                      className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                    >
                      + {preset.label}
                    </button>
                  ))}
                </div>
                <textarea
                  rows={5}
                  value={grpSopDraft}
                  onChange={(e) => setGrpSopDraft(e.target.value)}
                  placeholder="固定本群的协作分工、交接顺序和产物命名（例如：选题写 brief → @写作助手 写 draft → @选题助手 审校）"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs leading-relaxed text-[var(--text-primary)]"
                />
                <button
                  type="button"
                  onClick={() =>
                    void updateGroup(activeGroup.id, {
                      name: grpNameDraft,
                      description: grpDescDraft,
                      sop: grpSopDraft
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-[var(--accent-foreground)]"
                >
                  <Save className="h-3.5 w-3.5" />
                  保存群资料与 SOP
                </button>
              </div>

              {/* Members */}
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-[var(--text-muted)] uppercase">
                  群成员 ({activeGroup.memberBotIds.length})
                </div>
                <div className="space-y-1">
                  {activeGroup.memberBotIds.map((bid) => {
                    const b = snapshot.bots.find((x) => x.id === bid)
                    if (!b) return null
                    return (
                      <div
                        key={b.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2.5 py-1.5"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <BotAvatar spec={b.avatar} size={24} />
                          <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                            {b.name}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={groupBusy}
                            title={`点名让「${b.name}」接话`}
                            onClick={() => void nudgeGroupBot(activeGroup.id, b.id)}
                            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-indigo-400 disabled:opacity-40"
                          >
                            <MessageSquarePlus className="h-3.5 w-3.5" />
                          </button>
                          {activeGroup.memberBotIds.length > 1 && (
                            <button
                              type="button"
                              title="移出群聊"
                              onClick={() =>
                                void updateGroup(activeGroup.id, {
                                  memberBotIds: activeGroup.memberBotIds.filter(
                                    (id) => id !== b.id
                                  )
                                })
                              }
                              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-rose-400"
                            >
                              <UserMinus className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>

                {nonMembers.length > 0 && (
                  <div className="pt-2">
                    <div className="mb-1 text-[11px] text-[var(--text-muted)]">
                      拉入其他 Bot
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {nonMembers.map((b) => (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() =>
                            void updateGroup(activeGroup.id, {
                              memberBotIds: [...activeGroup.memberBotIds, b.id]
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                        >
                          <UserPlus className="h-3 w-3" />
                          {b.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="border-t border-[var(--border-subtle)] pt-3">
                <button
                  type="button"
                  onClick={() => void deleteGroup(activeGroup.id)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 py-1.5 text-xs font-medium text-rose-400 hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  解散群聊
                </button>
              </div>
            </div>
          )}
        </div>
      </aside>
    )
  }

  // ============================================================================
  // Single Bot Right Drawer (Overview | Memory | Routines)
  // ============================================================================
  if (!activeBot) return null

  const memories = detail?.memories ?? []
  const notes = detail?.notes ?? []
  const journal = detail?.journal ?? []

  return (
    <aside className="flex h-full w-[310px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
      {isElectron && (
        <div className="app-drag-region flex h-12 shrink-0 items-center border-b border-[var(--border-subtle)] px-4 pr-[144px]">
          <span className="truncate text-xs font-semibold text-[var(--text-secondary)]">
            Bot 详情
          </span>
        </div>
      )}
      {/* Tabs */}
      <div className="grid shrink-0 grid-cols-3 gap-1 border-b border-[var(--border-subtle)] p-2">
        {(
          [
            { id: 'overview', label: '概览' },
            { id: 'memory', label: `记忆 (${memories.length})` },
            { id: 'routines', label: `例程 (${botRoutines.length})` }
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setDrawerTab(tab.id)}
            className={`rounded-lg py-1.5 text-xs font-medium transition-colors ${
              drawerTab === tab.id
                ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-2xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
        {drawerTab === 'overview' && (
          <>
            <div className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3">
              <BotAvatar
                spec={activeBot.avatar}
                state={snapshot.runtimeStates[activeBot.id] ?? 'idle'}
                size={48}
                showStatusDot
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-[var(--text-primary)]">
                  {activeBot.name}
                </div>
                <div className="mt-0.5 line-clamp-2 text-[11.5px] text-[var(--text-muted)]">
                  {activeBot.roleSummary}
                </div>
              </div>
              <button
                type="button"
                onClick={() => onEditBot(activeBot)}
                title="编辑头像、模型与权限"
                className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
              >
                <Edit3 className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Quick Switches */}
            <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-secondary)]">默认模型</span>
                <span className="font-mono text-[11px] text-[var(--text-primary)]">
                  {activeBot.defaultModel
                    ? activeBot.defaultModel.label || activeBot.defaultModel.modelId
                    : snapshot.config.defaultBotModel
                      ? `${snapshot.config.defaultBotModel.label || snapshot.config.defaultBotModel.modelId}（团队默认）`
                      : '跟随应用默认'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-secondary)]">思考强度</span>
                <span className="font-mono text-[11px] text-[var(--text-primary)]">
                  {activeBot.defaultThinkingLevel
                    ? activeBot.defaultThinkingLevel
                    : `${snapshot.config.defaultBotThinkingLevel ?? 'medium'}（团队默认）`}
                </span>
              </div>
              <label className="flex cursor-pointer items-center justify-between border-t border-[var(--border-subtle)] pt-2">
                <span className="text-[var(--text-primary)]">摸鱼转发飞书</span>
                <input
                  type="checkbox"
                  checked={activeBot.forwardToFeishu}
                  onChange={(e) =>
                    void updateBot(activeBot.id, {
                      forwardToFeishu: e.target.checked
                    })
                  }
                  className="h-4 w-4 accent-indigo-500"
                />
              </label>
            </div>

            {/* Persona Editor */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  专属提示词（persona.md）
                </label>
                <button
                  type="button"
                  disabled={savingPersona}
                  onClick={async () => {
                    setSavingPersona(true)
                    try {
                      await updateBot(activeBot.id, { persona: personaDraft })
                    } finally {
                      setSavingPersona(false)
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--accent)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-foreground)] disabled:opacity-40"
                >
                  <Save className="h-3 w-3" />
                  保存
                </button>
              </div>
              <textarea
                rows={7}
                value={personaDraft}
                onChange={(e) => setPersonaDraft(e.target.value)}
                className="w-full resize-y rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            {!activeBot.isChief && (
              <div className="border-t border-[var(--border-subtle)] pt-3">
                <button
                  type="button"
                  onClick={() => void deleteBot(activeBot.id)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 py-1.5 text-xs font-medium text-rose-400 hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除该 Bot
                </button>
              </div>
            )}
          </>
        )}

        {drawerTab === 'memory' && (
          <>
            {/* Add Memory */}
            <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[var(--text-primary)]">
                  精选记忆 ({memories.length}/{PI_BOT_MEMORY_MAX_ITEMS})
                </span>
                <div className="flex items-center gap-2">
                  {memories.length >= 2 && (
                    <button
                      type="button"
                      disabled={consolidatingMem}
                      onClick={async () => {
                        setConsolidatingMem(true)
                        try {
                          await consolidateMemories(activeBot.id)
                        } finally {
                          setConsolidatingMem(false)
                        }
                      }}
                      title="使用模型自动合并语义重复、解决新旧矛盾并清理过时记忆（保留置顶项）"
                      className="inline-flex items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[11px] font-medium text-indigo-400 hover:bg-indigo-500/20 disabled:opacity-50"
                    >
                      {consolidatingMem ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3" />
                      )}
                      <span>{consolidatingMem ? '整理中…' : '立即整理'}</span>
                    </button>
                  )}
                  {memories.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void clearMemories(activeBot.id)}
                      className="text-[11px] text-rose-400 hover:underline"
                    >
                      清空
                    </button>
                  )}
                </div>
              </div>
              <textarea
                rows={2}
                value={newMemText}
                onChange={(e) => setNewMemText(e.target.value)}
                placeholder="手动添加一条长期记忆（≤ 300 字）…"
                className="w-full resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
              <div className="flex items-center justify-between">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={newMemPinned}
                    onChange={(e) => setNewMemPinned(e.target.checked)}
                    className="accent-indigo-500"
                  />
                  置顶优先注入
                </label>
                <button
                  type="button"
                  disabled={!newMemText.trim()}
                  onClick={async () => {
                    await upsertMemory(activeBot.id, {
                      content: newMemText.trim(),
                      pinned: newMemPinned
                    })
                    setNewMemText('')
                    setNewMemPinned(false)
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-foreground)] disabled:opacity-40"
                >
                  <Plus className="h-3 w-3" />
                  添加记忆
                </button>
              </div>
            </div>

            {/* Memory Cards */}
            <div className="space-y-1.5">
              {memories.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-4 text-center text-xs text-[var(--text-muted)]">
                  暂无精选记忆。单聊与群聊结束后会在后台自动提炼并去冲突，空闲时定期整理，也可手动添加。
                </div>
              ) : (
                memories.map((mem) => (
                  <div
                    key={mem.id}
                    className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5 text-xs"
                  >
                    {editingMemId === mem.id ? (
                      <div className="space-y-1.5">
                        <textarea
                          rows={2}
                          value={editingMemText}
                          onChange={(e) => setEditingMemText(e.target.value)}
                          className="w-full rounded border border-[var(--accent)] bg-[var(--bg-sidebar)] p-1.5 text-xs"
                        />
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setEditingMemId(null)}
                            className="text-[11px] text-[var(--text-muted)]"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await upsertMemory(activeBot.id, {
                                id: mem.id,
                                content: editingMemText.trim(),
                                pinned: mem.pinned
                              })
                              setEditingMemId(null)
                            }}
                            className="rounded bg-[var(--accent)] px-2 py-0.5 text-[11px] text-[var(--accent-foreground)]"
                          >
                            保存
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-start justify-between gap-2">
                          <p className="leading-relaxed text-[var(--text-primary)]">
                            {mem.pinned && (
                              <span className="mr-1 text-amber-400">📌</span>
                            )}
                            {mem.content}
                          </p>
                          <div className="flex shrink-0 items-center gap-0.5 opacity-60 group-hover:opacity-100">
                            <button
                              type="button"
                              title={mem.pinned ? '取消置顶' : '置顶'}
                              onClick={() =>
                                void upsertMemory(activeBot.id, {
                                  id: mem.id,
                                  content: mem.content,
                                  pinned: !mem.pinned
                                })
                              }
                              className={`rounded p-1 hover:bg-[var(--bg-surface)] ${
                                mem.pinned ? 'text-amber-400' : 'text-[var(--text-muted)]'
                              }`}
                            >
                              <Pin className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              title="编辑"
                              onClick={() => {
                                setEditingMemId(mem.id)
                                setEditingMemText(mem.content)
                              }}
                              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                            >
                              <Edit3 className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              title="删除"
                              onClick={() => void deleteMemory(activeBot.id, mem.id)}
                              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-rose-400"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                        {mem.tags && mem.tags.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {mem.tags.map((tag) => (
                              <span
                                key={tag}
                                className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                          <span>
                            {mem.source === 'manual'
                              ? '手动'
                              : mem.source === 'tool'
                                ? 'Bot 记录'
                                : mem.source === 'consolidated'
                                  ? '整理合并'
                                  : '自动提炼'}
                          </span>
                          <span>{formatCompactTime(mem.updatedAt)}</span>
                        </div>
                      </>
                    )}
                  </div>
                ))
              )}
            </div>

            {/* Layer 3: Notes */}
            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--text-primary)]">
                  <FileText className="h-3.5 w-3.5 text-sky-400" />
                  专项笔记 ({notes.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setCreatingNote((v) => !v)
                    setOpenNoteSlug(null)
                    setNewNoteSlug('')
                    setNoteContentDraft('')
                  }}
                  className="text-[11px] text-indigo-400 hover:underline"
                >
                  + 新建笔记
                </button>
              </div>

              {creatingNote && (
                <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs">
                  <input
                    type="text"
                    value={newNoteSlug}
                    onChange={(e) => setNewNoteSlug(e.target.value)}
                    placeholder="笔记标识 slug（如 project-notes）"
                    className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 py-1 text-xs"
                  />
                  <textarea
                    rows={4}
                    value={noteContentDraft}
                    onChange={(e) => setNoteContentDraft(e.target.value)}
                    placeholder="# 标题&#10;Markdown 笔记正文…"
                    className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2 text-xs"
                  />
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCreatingNote(false)}
                      className="text-[11px] text-[var(--text-muted)]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={!newNoteSlug.trim() || !noteContentDraft.trim()}
                      onClick={async () => {
                        await writeNote(
                          activeBot.id,
                          newNoteSlug.trim(),
                          noteContentDraft
                        )
                        setCreatingNote(false)
                      }}
                      className="rounded bg-[var(--accent)] px-2.5 py-0.5 text-[11px] text-[var(--accent-foreground)] disabled:opacity-40"
                    >
                      保存笔记
                    </button>
                  </div>
                </div>
              )}

              {notes.map((n) => (
                <div
                  key={n.slug}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        if (openNoteSlug === n.slug) {
                          setOpenNoteSlug(null)
                          return
                        }
                        const loaded = await readNote(activeBot.id, n.slug)
                        setOpenNoteSlug(n.slug)
                        setNoteContentDraft(loaded?.content ?? '')
                      }}
                      className="truncate text-left font-medium text-[var(--text-primary)] hover:underline"
                    >
                      {n.title}
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteNote(activeBot.id, n.slug)}
                      className="text-[var(--text-muted)] hover:text-rose-400"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                  {openNoteSlug === n.slug && (
                    <div className="mt-2 space-y-1.5">
                      <textarea
                        rows={5}
                        value={noteContentDraft}
                        onChange={(e) => setNoteContentDraft(e.target.value)}
                        className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2 font-mono text-[11px]"
                      />
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() =>
                            void writeNote(activeBot.id, n.slug, noteContentDraft)
                          }
                          className="rounded bg-[var(--accent)] px-2 py-0.5 text-[11px] text-[var(--accent-foreground)]"
                        >
                          更新笔记
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Layer 4: Recent Journal */}
            {journal.length > 0 && (
              <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
                <div className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--text-primary)]">
                  <BookOpen className="h-3.5 w-3.5 text-emerald-400" />
                  近期动态日志
                </div>
                <div className="space-y-1">
                  {journal.slice(-6).reverse().map((j) => (
                    <div
                      key={j.id}
                      className="rounded-lg bg-[var(--bg-canvas)]/50 px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]"
                    >
                      <span className="mr-1 font-mono text-[10px] text-[var(--text-muted)]">
                        [{j.kind}]
                      </span>
                      {j.summary}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {drawerTab === 'routines' && (
          <>
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                定时例程 & Muse 主动发现
              </span>
              <button
                type="button"
                onClick={() => setAddingRoutine((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-foreground)]"
              >
                <Plus className="h-3 w-3" />
                新建规则
              </button>
            </div>

            {addingRoutine && (
              <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs">
                <input
                  type="text"
                  value={rtnName}
                  onChange={(e) => setRtnName(e.target.value)}
                  placeholder="规则名称（如：每日 Git 晨报 / 工作区主动巡检）"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2.5 py-1.5 text-xs"
                />

                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setRtnKind('routine')}
                    className={`rounded-lg border py-1.5 text-[11px] font-medium ${
                      rtnKind === 'routine'
                        ? 'border-sky-400 bg-sky-500/15 text-sky-300'
                        : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                    }`}
                  >
                    ⏰ 定时必达
                  </button>
                  <button
                    type="button"
                    onClick={() => setRtnKind('proactive')}
                    className={`rounded-lg border py-1.5 text-[11px] font-medium ${
                      rtnKind === 'proactive'
                        ? 'border-violet-400 bg-violet-500/15 text-violet-300'
                        : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                    }`}
                  >
                    ✨ Muse 主动发现
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    value={rtnSchedType}
                    onChange={(e) =>
                      setRtnSchedType(e.target.value as RoutineScheduleType)
                    }
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 py-1.5 text-xs"
                  >
                    <option value="cron">Cron 定时</option>
                    <option value="interval">周期隔 N 分钟</option>
                  </select>

                  {rtnSchedType === 'cron' ? (
                    <input
                      type="text"
                      value={rtnCron}
                      onChange={(e) => setRtnCron(e.target.value)}
                      placeholder="0 9 * * *"
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 py-1.5 font-mono text-xs"
                    />
                  ) : (
                    <input
                      type="number"
                      min={5}
                      value={rtnInterval}
                      onChange={(e) =>
                        setRtnInterval(Math.max(5, Number(e.target.value) || 60))
                      }
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 py-1.5 text-xs"
                    />
                  )}
                </div>

                {rtnKind === 'proactive' && (
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                    <span>价值评分门控阈值（1~10）</span>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={rtnMinScore}
                      onChange={(e) =>
                        setRtnMinScore(
                          Math.min(10, Math.max(1, Number(e.target.value) || 7))
                        )
                      }
                      className="w-14 rounded border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 py-0.5 text-center text-xs"
                    />
                  </div>
                )}

                <textarea
                  rows={3}
                  value={rtnPrompt}
                  onChange={(e) => setRtnPrompt(e.target.value)}
                  placeholder="到点执行的指令或巡检目标…"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2 text-xs"
                />

                <label className="flex cursor-pointer items-center justify-between text-[11px]">
                  <span>摸鱼模式转发飞书</span>
                  <input
                    type="checkbox"
                    checked={rtnForward}
                    onChange={(e) => setRtnForward(e.target.checked)}
                    className="accent-indigo-500"
                  />
                </label>

                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAddingRoutine(false)}
                    className="px-2 py-1 text-[11px] text-[var(--text-muted)]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={!rtnName.trim() || !rtnPrompt.trim()}
                    onClick={async () => {
                      await createRoutine({
                        botId: activeBot.id,
                        name: rtnName.trim(),
                        kind: rtnKind,
                        scheduleType: rtnSchedType,
                        cronExpr: rtnSchedType === 'cron' ? rtnCron.trim() : undefined,
                        intervalMinutes:
                          rtnSchedType === 'interval' ? rtnInterval : undefined,
                        prompt: rtnPrompt.trim(),
                        minScore: rtnKind === 'proactive' ? rtnMinScore : undefined,
                        forwardToFeishu: rtnForward
                      })
                      setAddingRoutine(false)
                      setRtnName('')
                      setRtnPrompt('')
                    }}
                    className="rounded-lg bg-[var(--accent)] px-3 py-1 text-[11px] font-medium text-[var(--accent-foreground)] disabled:opacity-40"
                  >
                    保存规则
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-2">
              {botRoutines.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-4 text-center text-xs text-[var(--text-muted)]">
                  暂无定时任务或主动发现规则。
                </div>
              ) : (
                botRoutines.map((r) => (
                  <div
                    key={r.id}
                    className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          {r.kind === 'proactive' ? (
                            <Sparkles className="h-3.5 w-3.5 shrink-0 text-violet-400" />
                          ) : (
                            <Clock className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                          )}
                          <span className="truncate font-medium text-[var(--text-primary)]">
                            {r.name}
                          </span>
                        </div>
                        <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                          {r.scheduleType === 'cron'
                            ? `Cron: ${r.cronExpr}`
                            : `每 ${r.intervalMinutes} 分钟`}
                          {r.kind === 'proactive' ? ` · 阈值 ≥${r.minScore ?? 7}` : ''}
                        </div>
                      </div>

                      <input
                        type="checkbox"
                        checked={r.enabled}
                        onChange={(e) => void toggleRoutine(r.id, e.target.checked)}
                        className="h-4 w-4 accent-indigo-500"
                      />
                    </div>

                    <p className="line-clamp-2 text-[11px] text-[var(--text-secondary)]">
                      {r.prompt}
                    </p>

                    {r.lastSummary && (
                      <div className="rounded bg-[var(--bg-surface)]/70 px-2 py-1 text-[10.5px] text-[var(--text-muted)]">
                        最近：{r.lastSummary}
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => void runRoutineNow(r.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                      >
                        <Play className="h-3 w-3" />
                        立即执行
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteRoutine(r.id)}
                        className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Event-Driven Triggers Section */}
            <div className="mt-4 border-t border-[var(--border-subtle)] pt-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                  <Zap className="h-3.5 w-3.5 text-rose-400" />
                  外部事件触发器
                </span>
                <button
                  type="button"
                  onClick={() => setAddingTrigger((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                >
                  <Plus className="h-3 w-3" />
                  新建触发
                </button>
              </div>

              {addingTrigger && (
                <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs">
                  <input
                    type="text"
                    value={trgName}
                    onChange={(e) => setTrgName(e.target.value)}
                    placeholder="触发器名称（如：RSSHub Webhook 推送 / 代码提交审查）"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2.5 py-1.5 text-xs"
                  />

                  <select
                    value={trgType}
                    onChange={(e) => setTrgType(e.target.value as EventTriggerType)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 py-1.5 text-xs"
                  >
                    <option value="webhook">🌐 Webhook HTTP 回调</option>
                    <option value="file_change">📄 文件/目录变更监听</option>
                    <option value="git_commit">🔀 Git 新提交监听</option>
                    <option value="session_done">💻 桌面/飞书主会话完成</option>
                  </select>

                  {trgType === 'webhook' && (
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        type="text"
                        value={trgWebhookSlug}
                        onChange={(e) => setTrgWebhookSlug(e.target.value)}
                        placeholder="路径 slug（可选）"
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 py-1.5 font-mono text-xs"
                      />
                      <input
                        type="text"
                        value={trgWebhookSecret}
                        onChange={(e) => setTrgWebhookSecret(e.target.value)}
                        placeholder="密钥 secret（可选）"
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 py-1.5 font-mono text-xs"
                      />
                    </div>
                  )}

                  {trgType === 'file_change' && (
                    <div className="space-y-1.5">
                      <input
                        type="text"
                        value={trgWatchPath}
                        onChange={(e) => setTrgWatchPath(e.target.value)}
                        placeholder="监听文件或目录绝对路径（必填）"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2.5 py-1.5 font-mono text-xs"
                      />
                      <input
                        type="text"
                        value={trgFileFilter}
                        onChange={(e) => setTrgFileFilter(e.target.value)}
                        placeholder="后缀/关键词过滤，如 .md,.ts（可选）"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2.5 py-1.5 font-mono text-xs"
                      />
                    </div>
                  )}

                  {trgType === 'git_commit' && (
                    <input
                      type="text"
                      value={trgRepoPath}
                      onChange={(e) => setTrgRepoPath(e.target.value)}
                      placeholder="Git 仓库路径（留空默认取 Bot 关联工作区）"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2.5 py-1.5 font-mono text-xs"
                    />
                  )}

                  <textarea
                    rows={3}
                    value={trgPrompt}
                    onChange={(e) => setTrgPrompt(e.target.value)}
                    placeholder="事件触发时让 Bot 执行的分析与上报指令…"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2 text-xs"
                  />

                  <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                    <span>冷却时间（秒）</span>
                    <input
                      type="number"
                      min={5}
                      value={trgCooldownSec}
                      onChange={(e) =>
                        setTrgCooldownSec(Math.max(5, Number(e.target.value) || 30))
                      }
                      className="w-16 rounded border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 py-0.5 text-center text-xs"
                    />
                  </div>

                  <label className="flex cursor-pointer items-center justify-between text-[11px]">
                    <span>低价值事件静默过滤（Muse 评分门控）</span>
                    <input
                      type="checkbox"
                      checked={trgUseGate}
                      onChange={(e) => setTrgUseGate(e.target.checked)}
                      className="accent-indigo-500"
                    />
                  </label>

                  {!activeBot.isChief && (
                    <label className="flex cursor-pointer items-center justify-between text-[11px]">
                      <span>上报同时自动抄送主管 Bot</span>
                      <input
                        type="checkbox"
                        checked={trgReportChief}
                        onChange={(e) => setTrgReportChief(e.target.checked)}
                        className="accent-indigo-500"
                      />
                    </label>
                  )}

                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setAddingTrigger(false)}
                      className="px-2 py-1 text-[11px] text-[var(--text-muted)]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={
                        !trgName.trim() ||
                        !trgPrompt.trim() ||
                        (trgType === 'file_change' && !trgWatchPath.trim())
                      }
                      onClick={async () => {
                        await createTrigger({
                          botId: activeBot.id,
                          name: trgName.trim(),
                          type: trgType,
                          prompt: trgPrompt.trim(),
                          webhookSlug: trgWebhookSlug.trim() || undefined,
                          webhookSecret: trgWebhookSecret.trim() || undefined,
                          watchPath: trgWatchPath.trim() || undefined,
                          fileFilter: trgFileFilter.trim() || undefined,
                          repoPath: trgRepoPath.trim() || undefined,
                          cooldownSeconds: trgCooldownSec,
                          useValueGate: trgUseGate,
                          reportToChief: !activeBot.isChief && trgReportChief,
                          forwardToFeishu: true
                        })
                        setAddingTrigger(false)
                        setTrgName('')
                        setTrgPrompt('')
                        setTrgWebhookSlug('')
                        setTrgWebhookSecret('')
                        setTrgWatchPath('')
                        setTrgFileFilter('')
                        setTrgRepoPath('')
                      }}
                      className="rounded-lg bg-[var(--accent)] px-3 py-1 text-[11px] font-medium text-[var(--accent-foreground)] disabled:opacity-40"
                    >
                      保存触发器
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                {botTriggers.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-3 text-center text-xs text-[var(--text-muted)]">
                    暂无事件触发器（支持 Webhook、文件变更、Git 提交与桌面会话完成）。
                  </div>
                ) : (
                  botTriggers.map((t) => {
                    const webhookUrl =
                      t.type === 'webhook'
                        ? `${snapshot.webhookServer?.baseUrl ?? 'http://127.0.0.1:19820'}/hooks/${t.webhookSlug || t.id}`
                        : null
                    const typeLabel =
                      t.type === 'webhook'
                        ? 'Webhook'
                        : t.type === 'file_change'
                          ? '文件变更'
                          : t.type === 'git_commit'
                            ? 'Git 提交'
                            : '主会话完成'
                    return (
                      <div
                        key={t.id}
                        className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              {t.type === 'webhook' ? (
                                <Webhook className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                              ) : (
                                <Zap className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                              )}
                              <span className="truncate font-medium text-[var(--text-primary)]">
                                {t.name}
                              </span>
                            </div>
                            <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                              {typeLabel} · 冷却 {t.cooldownSeconds}s
                              {t.triggerCount ? ` · 已触发 ${t.triggerCount} 次` : ''}
                            </div>
                          </div>
                          <input
                            type="checkbox"
                            checked={t.enabled}
                            onChange={(e) => void toggleTrigger(t.id, e.target.checked)}
                            className="h-4 w-4 accent-indigo-500"
                          />
                        </div>

                        {webhookUrl && (
                          <div className="flex items-center justify-between gap-1 rounded bg-[var(--bg-surface)] px-2 py-1 font-mono text-[10px] text-[var(--text-secondary)]">
                            <span className="truncate">{webhookUrl}</span>
                            <button
                              type="button"
                              onClick={() => {
                                void navigator.clipboard.writeText(webhookUrl).then(() => {
                                  setCopiedTriggerId(t.id)
                                  setTimeout(() => setCopiedTriggerId(null), 1500)
                                })
                              }}
                              className="shrink-0 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                              title="复制 Webhook URL"
                            >
                              {copiedTriggerId === t.id ? (
                                <Check className="h-3 w-3 text-emerald-400" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                          </div>
                        )}

                        {t.watchPath && (
                          <div className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                            监听：{t.watchPath}
                          </div>
                        )}

                        <p className="line-clamp-2 text-[11px] text-[var(--text-secondary)]">
                          {t.prompt}
                        </p>

                        {t.lastSummary && (
                          <div className="rounded bg-[var(--bg-surface)]/70 px-2 py-1 text-[10.5px] text-[var(--text-muted)]">
                            最近：{t.lastSummary}
                          </div>
                        )}

                        <div className="flex items-center justify-end gap-1.5 pt-1">
                          <button
                            type="button"
                            onClick={() => void testTriggerNow(t.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                          >
                            <Play className="h-3 w-3" />
                            测试触发
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteTrigger(t.id)}
                            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  )
}
