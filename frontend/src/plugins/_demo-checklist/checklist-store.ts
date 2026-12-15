import { create } from 'zustand'

export interface ChecklistItem {
  id: string
  title: string
  done: boolean
  tag?: string
  createdAt: number
}

interface ChecklistState {
  items: ChecklistItem[]
  showCompleted: boolean
  autoOpenOnTool: boolean
  toggleItem: (id: string) => void
  addItem: (title: string, tag?: string) => ChecklistItem
  removeItem: (id: string) => void
  clearCompleted: () => void
  setShowCompleted: (val: boolean) => void
  setAutoOpenOnTool: (val: boolean) => void
  syncFromTool: (updates: Array<{ title: string; done?: boolean; tag?: string }>) => void
}

const initialItems: ChecklistItem[] = [
  {
    id: 'chk-1',
    title: '确认三栏工作台与深浅双主题 Token',
    done: true,
    tag: 'UI',
    createdAt: Date.now() - 1000 * 60 * 42
  },
  {
    id: 'chk-2',
    title: '验证 Thinking / Markdown / Shiki 流式渲染与代码高亮',
    done: true,
    tag: 'Chat',
    createdAt: Date.now() - 1000 * 60 * 28
  },
  {
    id: 'chk-3',
    title: '联调 read / write / edit / bash 工具折叠卡片',
    done: false,
    tag: 'Tools',
    createdAt: Date.now() - 1000 * 60 * 14
  },
  {
    id: 'chk-4',
    title: '体验 Extension UI 阻塞弹窗与 Toast 通知栈',
    done: false,
    tag: 'UX',
    createdAt: Date.now() - 1000 * 60 * 5
  }
]

export const useChecklistStore = create<ChecklistState>((set) => ({
  items: initialItems,
  showCompleted: true,
  autoOpenOnTool: true,
  toggleItem: (id) =>
    set((state) => ({
      items: state.items.map((item) =>
        item.id === id ? { ...item, done: !item.done } : item
      )
    })),
  addItem: (title, tag) => {
    const newItem: ChecklistItem = {
      id: `chk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: title.trim(),
      done: false,
      tag,
      createdAt: Date.now()
    }
    set((state) => ({ items: [newItem, ...state.items] }))
    return newItem
  },
  removeItem: (id) =>
    set((state) => ({
      items: state.items.filter((item) => item.id !== id)
    })),
  clearCompleted: () =>
    set((state) => ({
      items: state.items.filter((item) => !item.done)
    })),
  setShowCompleted: (showCompleted) => set({ showCompleted }),
  setAutoOpenOnTool: (autoOpenOnTool) => set({ autoOpenOnTool }),
  syncFromTool: (updates) =>
    set((state) => {
      const next = [...state.items]
      for (const u of updates) {
        const existingIdx = next.findIndex(
          (i) => i.title.toLowerCase() === u.title.toLowerCase()
        )
        if (existingIdx >= 0) {
          next[existingIdx] = {
            ...next[existingIdx],
            done: u.done ?? next[existingIdx].done,
            tag: u.tag ?? next[existingIdx].tag
          }
        } else {
          next.unshift({
            id: `chk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            title: u.title,
            done: Boolean(u.done),
            tag: u.tag ?? 'Agent',
            createdAt: Date.now()
          })
        }
      }
      return { items: next }
    })
}))
