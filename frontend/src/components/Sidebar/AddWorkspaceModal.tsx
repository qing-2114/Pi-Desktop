import { useEffect, useRef, useState } from 'react'
import { Folder, FolderPlus, X } from 'lucide-react'
import { useAppStore } from '@/stores/app-store'
import { getDesktopAPI } from '@/services/desktop-client'

interface SelectedFolder {
  id: string
  name: string
  path: string
}

declare global {
  interface Window {
    showDirectoryPicker?: (options?: {
      id?: string
      mode?: 'read' | 'readwrite'
    }) => Promise<{ name: string }>
  }
}

export function AddWorkspaceModal() {
  const { addWorkspaceOpen, setAddWorkspaceOpen, addWorkspace, pushToast } =
    useAppStore()
  const [name, setName] = useState('')
  const [folders, setFolders] = useState<SelectedFolder[]>([])
  const [picking, setPicking] = useState(false)
  const fallbackInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!addWorkspaceOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addWorkspaceOpen])

  if (!addWorkspaceOpen) return null

  const handleClose = () => {
    setName('')
    setFolders([])
    setAddWorkspaceOpen(false)
  }

  const addSelectedFolder = (folderName: string, displayPath?: string) => {
    const cleanName = folderName.trim()
    if (!cleanName) return
    const resolvedPath = displayPath || cleanName
    setFolders((prev) => {
      if (prev.some((f) => f.name === cleanName && f.path === resolvedPath)) {
        return prev
      }
      return [
        ...prev,
        {
          id: `dir-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: cleanName,
          path: resolvedPath
        }
      ]
    })
    setName((prev) => (prev.trim() ? prev : cleanName))
  }

  const handlePickDirectory = async () => {
    const api = getDesktopAPI()
    if (api) {
      try {
        setPicking(true)
        const picked = await api.workspace.pickDirectory()
        if (picked) {
          addSelectedFolder(picked.name, picked.path)
        }
      } catch (err) {
        pushToast(
          `打开目录选择器失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
      } finally {
        setPicking(false)
      }
      return
    }

    if (typeof window.showDirectoryPicker === 'function') {
      try {
        setPicking(true)
        const dirHandle = await window.showDirectoryPicker({
          id: 'pi-project-root',
          mode: 'read'
        })
        addSelectedFolder(dirHandle.name, dirHandle.name)
      } catch (err) {
        // User cancelled the native Explorer dialog
        if (err instanceof DOMException && err.name === 'AbortError') {
          return
        }
        // Fallback to hidden webkitdirectory input if File System Access API fails
        fallbackInputRef.current?.click()
      } finally {
        setPicking(false)
      }
      return
    }

    fallbackInputRef.current?.click()
  }

  const handleFallbackInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files || files.length === 0) return
    const first = files[0] as File & { webkitRelativePath?: string }
    const rel = first.webkitRelativePath || ''
    const rootName = rel.split('/')[0] || first.name
    if (rootName) {
      addSelectedFolder(rootName, rootName)
    } else {
      pushToast('未能识别所选文件夹名称', 'warning')
    }
    e.target.value = ''
  }

  const canSubmit = Boolean(name.trim() || folders.length > 0)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!canSubmit) return
    const primaryFolder = folders[0]
    const finalName = name.trim() || primaryFolder?.name || '未命名项目'
    const finalPath = primaryFolder?.path || finalName
    addWorkspace(finalName, finalPath)
    handleClose()
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-project-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose()
      }}
    >
      <div
        className="w-full max-w-[540px] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-6 animate-fade-in-up"
        style={{ boxShadow: 'var(--shadow-lg)' }}
      >
        {/* Header */}
        <div className="flex items-center justify-between">
          <h2
            id="create-project-title"
            className="text-lg font-semibold tracking-tight text-[var(--text-primary)]"
          >
            创建项目
          </h2>
          <button
            type="button"
            onClick={handleClose}
            aria-label="关闭弹窗"
            className="rounded-lg p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-5">
          {/* Split-Prefix Project Name Input */}
          <div className="flex h-11 items-center overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] transition-colors focus-within:border-[var(--accent)]">
            <div className="flex h-full w-11 shrink-0 items-center justify-center border-r border-[var(--border-subtle)] text-[var(--text-secondary)]">
              <Folder className="h-4 w-4" />
            </div>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="项目名称"
              autoFocus
              className="h-full min-w-0 flex-1 bg-transparent px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
          </div>

          {/* Source Folder Area */}
          <div>
            <div className="mb-2.5 text-xs font-semibold text-[var(--text-primary)]">
              源文件夹
            </div>

            {/* Hidden fallback native directory picker */}
            <input
              ref={fallbackInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={handleFallbackInputChange}
              {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
            />

            <div className="flex min-h-[140px] flex-col justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 p-4">
              {folders.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 py-3 text-center">
                  <div className="text-xs text-[var(--text-secondary)]">
                    在
                    <span className="mx-1 font-semibold text-[var(--text-primary)]">
                      此电脑
                    </span>
                    上添加文件夹
                  </div>
                  <button
                    type="button"
                    disabled={picking}
                    onClick={() => void handlePickDirectory()}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface-hover)] px-4 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-canvas)] disabled:opacity-50"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                    <span>{picking ? '正在打开...' : '添加'}</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  {folders.map((folder) => (
                    <div
                      key={folder.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Folder className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-[var(--text-primary)]">
                            {folder.name}
                          </div>
                          <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                            此电脑 / {folder.path}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setFolders((prev) =>
                            prev.filter((item) => item.id !== folder.id)
                          )
                        }
                        aria-label={`移除文件夹 ${folder.name}`}
                        className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}

                  <div className="pt-1 text-center">
                    <button
                      type="button"
                      disabled={picking}
                      onClick={() => void handlePickDirectory()}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                    >
                      <FolderPlus className="h-3.5 w-3.5" />
                      <span>重新添加文件夹</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={handleClose}
              className="rounded-full px-4 py-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="rounded-full bg-[var(--accent)] px-5 py-2 text-xs font-medium text-[var(--accent-foreground)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-35"
            >
              创建项目
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
