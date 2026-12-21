import { useEffect, useState } from 'react'
import type { BotProfile } from '@shared/pi-bot-types'
import type { RendererPluginContext } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'
import { ScheduledTasksView } from '@/components/ScheduledTasks/ScheduledTasksView'
import { isWindowFocused } from '@/utils/window-focus'
import { usePiBotStore } from '../pi-bot-store'
import { BotChatList } from './BotChatList'
import { BotChatPane } from './BotChatPane'
import { BotDetailDrawer } from './BotDetailDrawer'
import { CreateBotModal } from './CreateBotModal'
import { CreateGroupModal } from './CreateGroupModal'

export function BotsWorkspace(_props: { ctx: RendererPluginContext }) {
  const loaded = usePiBotStore((s) => s.loaded)
  const activeChatId = usePiBotStore((s) => s.activeChatId)
  const scheduledTasksOpen = useAppStore((s) => s.scheduledTasksOpen)
  const unreadForActive = usePiBotStore(
    (s) => s.snapshot.unreadCounts[s.activeChatId] ?? 0
  )
  const fetchSnapshot = usePiBotStore((s) => s.fetchSnapshot)
  const selectChat = usePiBotStore((s) => s.selectChat)
  const botDetailsById = usePiBotStore((s) => s.botDetailsById)
  const loadBotDetail = usePiBotStore((s) => s.loadBotDetail)

  const [createBotOpen, setCreateBotOpen] = useState(false)
  const [editingBot, setEditingBot] = useState<BotProfile | null>(null)
  const [editingPersona, setEditingPersona] = useState('')
  const [createGroupOpen, setCreateGroupOpen] = useState(false)

  useEffect(() => {
    if (!loaded) {
      void fetchSnapshot()
    }
  }, [loaded, fetchSnapshot])

  useEffect(() => {
    if (!scheduledTasksOpen && activeChatId && unreadForActive > 0 && isWindowFocused()) {
      void selectChat(activeChatId)
    }
  }, [scheduledTasksOpen, activeChatId, unreadForActive, selectChat])

  const handleOpenEditBot = async (bot: BotProfile) => {
    setEditingBot(bot)
    const cached = botDetailsById[bot.id]
    if (cached) {
      setEditingPersona(cached.persona)
    } else {
      const detail = await loadBotDetail(bot.id)
      setEditingPersona(detail?.persona ?? '')
    }
    setCreateBotOpen(true)
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-1 overflow-hidden bg-[var(--bg-canvas)]">
      <BotChatList
        onCreateBot={() => {
          setEditingBot(null)
          setEditingPersona('')
          setCreateBotOpen(true)
        }}
        onCreateGroup={() => setCreateGroupOpen(true)}
      />

      {scheduledTasksOpen ? (
        <ScheduledTasksView standaloneTopBar />
      ) : (
        <>
          <BotChatPane onEditBot={(bot) => void handleOpenEditBot(bot)} />

          <BotDetailDrawer onEditBot={(bot) => void handleOpenEditBot(bot)} />
        </>
      )}

      <CreateBotModal
        open={createBotOpen}
        editingBot={editingBot}
        initialPersona={editingPersona}
        onClose={() => {
          setCreateBotOpen(false)
          setEditingBot(null)
        }}
      />

      <CreateGroupModal
        open={createGroupOpen}
        onClose={() => setCreateGroupOpen(false)}
      />
    </div>
  )
}
