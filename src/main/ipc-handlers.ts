import { spawn } from 'node:child_process'
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import type {
  AppSettings,
  AppTheme,
  Attachment,
  ModelProviderInput,
  RuntimeInfo,
  ThinkingLevel,
  UIResponse
} from '../shared/models'
import type {
  CreateSessionRequest,
  DesktopNotificationPayload,
  EditUserMessageRequest,
  FetchModelsRequest,
  ImageActionPayload,
  NavigateTreeRequest,
  SendPromptRequest,
  SetBadgeCountPayload
} from '../shared/protocol'
import type {
  WorkspaceScheduledTaskInput,
  WorkspaceScheduledTaskPatch
} from '../shared/scheduled-task-types'
import {
  checkoutGitBranch,
  getGitBranches,
  getGitDiff,
  getGitStatus
} from './git-service'
import { terminalService } from './terminal-service'
import { updaterService } from './updater-service'
import {
  readClipboardPayload,
  writeClipboardImage,
  writeClipboardText
} from './clipboard-service'
import {
  listDirectoryEntries,
  listWorkspaceTree,
  materializeImageToTempFile,
  readFileAsAttachment,
  readFileForPreview,
  resolveImagePayloadBytes,
  resolveLocalTargetPath
} from './workspace-fs'
import type { WorkerHost } from './worker-host'

export interface IpcHandlerCallbacks {
  onThemeChange?: (theme: AppTheme) => void
  onSettingsChange?: (settings: AppSettings) => void
  onBadgeCountChange?: (payload: SetBadgeCountPayload) => void
}

export function registerIpcHandlers(
  workerHost: WorkerHost,
  callbacks?: IpcHandlerCallbacks
): void {
  // ============================================================================
  // app.*
  // ============================================================================
  ipcMain.handle('pi-desktop:app:getInfo', async (): Promise<RuntimeInfo> => {
    const platform =
      process.platform === 'win32' ||
      process.platform === 'darwin' ||
      process.platform === 'linux'
        ? process.platform
        : 'web'
    return {
      mode: 'electron',
      appVersion: app.getVersion() || '0.1.0',
      platform,
      piSdkVersion: workerHost.sdkVersion,
      piConfigDir: `${workerHost.dataDir} (models · plugins · sessions · skills)`,
      workerState: workerHost.workerState
    }
  })

  ipcMain.handle('pi-desktop:app:getSettings', async () => {
    const settings = await workerHost.call<AppSettings>('app.getSettings')
    if (settings) {
      workerHost.applyAppSettings(settings)
      callbacks?.onSettingsChange?.(settings)
    }
    return settings
  })

  ipcMain.handle(
    'pi-desktop:app:updateSettings',
    async (_e, patch: Partial<AppSettings>) => {
      if (patch?.theme) {
        callbacks?.onThemeChange?.(patch.theme)
      }
      const updated = await workerHost.call<AppSettings>('app.updateSettings', {
        patch
      })
      if (updated) {
        workerHost.applyAppSettings(updated)
        callbacks?.onSettingsChange?.(updated)
      }
      return updated
    }
  )

  ipcMain.handle('pi-desktop:app:restartWorker', () => workerHost.restart())

  ipcMain.handle('pi-desktop:app:getChangelog', () =>
    workerHost.call('app.getChangelog')
  )

  ipcMain.handle(
    'pi-desktop:app:notifyDesktop',
    (_e, payload: DesktopNotificationPayload) => {
      workerHost.showDesktopNotification(payload)
    }
  )

  ipcMain.handle(
    'pi-desktop:app:setBadgeCount',
    (_e, payload: SetBadgeCountPayload) => {
      callbacks?.onBadgeCountChange?.(payload)
    }
  )

  ipcMain.handle('pi-desktop:app:quit', () => {
    setImmediate(() => {
      app.quit()
    })
  })

  ipcMain.handle('pi-desktop:update:getState', () => updaterService.getState())

  ipcMain.handle('pi-desktop:update:check', () => updaterService.checkForUpdates())

  ipcMain.handle('pi-desktop:update:download', () => updaterService.downloadUpdate())

  ipcMain.handle('pi-desktop:update:install', () => updaterService.quitAndInstall())

  // ============================================================================
  // workspace.*
  // ============================================================================
  ipcMain.handle('pi-desktop:workspace:pickDirectory', async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: '选择项目工作区目录',
          properties: ['openDirectory', 'createDirectory']
        })
      : await dialog.showOpenDialog({
          title: '选择项目工作区目录',
          properties: ['openDirectory', 'createDirectory']
        })
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    const picked = result.filePaths[0]
    return {
      path: picked,
      name: basename(picked) || picked
    }
  })

  ipcMain.handle('pi-desktop:workspace:list', () =>
    workerHost.call('workspace.list')
  )

  ipcMain.handle(
    'pi-desktop:workspace:add',
    (_e, path: string, name?: string) =>
      workerHost.call('workspace.add', { path, name })
  )

  ipcMain.handle(
    'pi-desktop:workspace:remove',
    (_e, workspaceId: string) =>
      workerHost.call('workspace.remove', { workspaceId })
  )

  ipcMain.handle(
    'pi-desktop:workspace:reorder',
    (_e, workspaceIds: string[]) =>
      workerHost.call('workspace.reorder', { workspaceIds })
  )

  ipcMain.handle(
    'pi-desktop:workspace:openInExplorer',
    async (_e, targetPath: string, baseDir?: string) => {
      if (!targetPath) return
      const resolved = resolveLocalTargetPath(targetPath, baseDir)
      if (!resolved || !existsSync(resolved)) {
        throw new Error(`找不到文件或目录：${resolved || targetPath}`)
      }
      const stat = statSync(resolved)
      if (stat.isDirectory()) {
        const err = await shell.openPath(resolved)
        if (err) throw new Error(err)
      } else {
        shell.showItemInFolder(resolved)
      }
    }
  )

  ipcMain.handle(
    'pi-desktop:workspace:openWithDefaultApp',
    async (_e, targetPath: string, baseDir?: string) => {
      if (!targetPath) return
      const resolved = resolveLocalTargetPath(targetPath, baseDir)
      if (!resolved || !existsSync(resolved)) {
        throw new Error(`找不到文件或目录：${resolved || targetPath}`)
      }
      const err = await shell.openPath(resolved)
      if (err) {
        throw new Error(err)
      }
    }
  )

  ipcMain.handle(
    'pi-desktop:workspace:openExternal',
    async (_e, url: string) => {
      const clean = (url ?? '').trim()
      if (!/^(https?|mailto):/i.test(clean)) {
        return
      }
      await shell.openExternal(clean)
    }
  )

  ipcMain.handle(
    'pi-desktop:workspace:openInEditor',
    async (_e, targetPath: string, line?: number) => {
      if (!targetPath) return
      const target = line ? `${targetPath}:${line}` : targetPath
      try {
        const child = spawn(
          process.platform === 'win32' ? 'code.cmd' : 'code',
          ['--goto', target],
          { detached: true, stdio: 'ignore', shell: process.platform === 'win32' }
        )
        child.unref()
      } catch {
        await shell.openPath(targetPath)
      }
    }
  )

  // ============================================================================
  // session.*
  // ============================================================================
  ipcMain.handle('pi-desktop:session:list', (_e, workspaceId?: string) =>
    workerHost.call('session.list', { workspaceId })
  )

  ipcMain.handle(
    'pi-desktop:session:create',
    (_e, req: CreateSessionRequest) => workerHost.call('session.create', req)
  )

  ipcMain.handle('pi-desktop:session:get', (_e, sessionId: string) =>
    workerHost.call('session.get', { sessionId })
  )

  ipcMain.handle('pi-desktop:session:delete', (_e, sessionId: string) =>
    workerHost.call('session.delete', { sessionId })
  )

  ipcMain.handle(
    'pi-desktop:session:rename',
    (_e, sessionId: string, title: string) =>
      workerHost.call('session.rename', { sessionId, title })
  )

  ipcMain.handle(
    'pi-desktop:session:setArchived',
    (_e, sessionId: string, archived: boolean) =>
      workerHost.call('session.setArchived', { sessionId, archived })
  )

  ipcMain.handle('pi-desktop:session:clear', (_e, sessionId: string) =>
    workerHost.call('session.clear', { sessionId })
  )

  ipcMain.handle('pi-desktop:session:prompt', (_e, req: SendPromptRequest) =>
    workerHost.call('session.prompt', req, 60000)
  )

  ipcMain.handle(
    'pi-desktop:session:editMessage',
    (_e, req: EditUserMessageRequest) =>
      workerHost.call('session.editMessage', req, 60000)
  )

  ipcMain.handle(
    'pi-desktop:session:steer',
    (_e, sessionId: string, text: string, attachments?: Attachment[]) =>
      workerHost.call('session.steer', { sessionId, text, attachments })
  )

  ipcMain.handle(
    'pi-desktop:session:followUp',
    (_e, sessionId: string, text: string, attachments?: Attachment[]) =>
      workerHost.call('session.followUp', { sessionId, text, attachments })
  )

  ipcMain.handle(
    'pi-desktop:session:removeQueuedMessage',
    (_e, sessionId: string, queueId: string) =>
      workerHost.call('session.removeQueuedMessage', { sessionId, queueId })
  )

  ipcMain.handle(
    'pi-desktop:session:steerQueuedMessage',
    (_e, sessionId: string, queueId: string) =>
      workerHost.call('session.steerQueuedMessage', { sessionId, queueId })
  )

  ipcMain.handle(
    'pi-desktop:session:cancelBackgroundTask',
    (_e, sessionId: string, taskId: string) =>
      workerHost.call('session.cancelBackgroundTask', { sessionId, taskId })
  )

  ipcMain.handle(
    'pi-desktop:session:dismissBackgroundTask',
    (_e, sessionId: string, taskId: string) =>
      workerHost.call('session.dismissBackgroundTask', { sessionId, taskId })
  )

  ipcMain.handle(
    'pi-desktop:session:clearCompletedBackgroundTasks',
    (_e, sessionId: string) =>
      workerHost.call('session.clearCompletedBackgroundTasks', { sessionId })
  )

  ipcMain.handle('pi-desktop:session:abort', (_e, sessionId: string) =>
    workerHost.call('session.abort', { sessionId })
  )

  ipcMain.handle(
    'pi-desktop:session:setModel',
    (_e, sessionId: string, provider: string, modelId: string) =>
      workerHost.call('session.setModel', { sessionId, provider, modelId })
  )

  ipcMain.handle(
    'pi-desktop:session:setThinking',
    (_e, sessionId: string, level: ThinkingLevel) =>
      workerHost.call('session.setThinking', { sessionId, level })
  )

  ipcMain.handle(
    'pi-desktop:session:compact',
    (_e, sessionId: string, customInstructions?: string) =>
      workerHost.call('session.compact', { sessionId, customInstructions }, 120000)
  )

  ipcMain.handle('pi-desktop:session:getStats', (_e, sessionId: string) =>
    workerHost.call('session.getStats', { sessionId })
  )

  ipcMain.handle('pi-desktop:session:getForkMessages', (_e, sessionId: string) =>
    workerHost.call('session.getForkMessages', { sessionId })
  )

  ipcMain.handle(
    'pi-desktop:session:fork',
    (_e, sessionId: string, entryId: string) =>
      workerHost.call('session.fork', { sessionId, entryId })
  )

  ipcMain.handle('pi-desktop:session:clone', (_e, sessionId: string) =>
    workerHost.call('session.clone', { sessionId })
  )

  ipcMain.handle('pi-desktop:session:getTree', (_e, sessionId: string) =>
    workerHost.call('session.getTree', { sessionId })
  )

  ipcMain.handle(
    'pi-desktop:session:navigateTree',
    (_e, req: NavigateTreeRequest) =>
      workerHost.call('session.navigateTree', req, 120000)
  )

  ipcMain.handle(
    'pi-desktop:session:setEntryLabel',
    (_e, sessionId: string, entryId: string, label?: string) =>
      workerHost.call('session.setEntryLabel', { sessionId, entryId, label })
  )

  ipcMain.handle(
    'pi-desktop:session:pickExportPath',
    async (_e, defaultName?: string) => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const opts = {
        title: '导出会话',
        defaultPath: defaultName || 'pi-session.html',
        filters: [
          { name: 'HTML 交互式报告 (*.html)', extensions: ['html'] },
          { name: 'Pi JSONL 会话 (*.jsonl)', extensions: ['jsonl'] }
        ]
      }
      const result = win
        ? await dialog.showSaveDialog(win, opts)
        : await dialog.showSaveDialog(opts)
      if (result.canceled || !result.filePath) return null
      return result.filePath
    }
  )

  ipcMain.handle(
    'pi-desktop:session:export',
    (_e, sessionId: string, outputPath?: string, theme?: 'light' | 'dark') =>
      workerHost.call('session.export', { sessionId, outputPath, theme }, 60000)
  )

  ipcMain.handle('pi-desktop:session:pickImportPath', async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const opts = {
      title: '导入 Pi JSONL 会话',
      filters: [{ name: 'Pi 会话文件 (*.jsonl)', extensions: ['jsonl'] }],
      properties: ['openFile' as const]
    }
    const result = win
      ? await dialog.showOpenDialog(win, opts)
      : await dialog.showOpenDialog(opts)
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle(
    'pi-desktop:session:import',
    (_e, inputPath: string, workspaceId?: string) =>
      workerHost.call('session.import', { inputPath, workspaceId })
  )

  ipcMain.handle('pi-desktop:session:getCommands', (_e, sessionId: string) =>
    workerHost.call('session.getCommands', { sessionId })
  )

  ipcMain.handle('pi-desktop:session:reload', (_e, sessionId: string) =>
    workerHost.call('session.reload', { sessionId }, 30000)
  )

  // ============================================================================
  // model.* & provider.*
  // ============================================================================
  ipcMain.handle('pi-desktop:model:list', () => workerHost.call('model.list'))

  ipcMain.handle('pi-desktop:model:refresh', () =>
    workerHost.call('model.refresh')
  )

  ipcMain.handle('pi-desktop:provider:list', () =>
    workerHost.call('provider.list')
  )

  ipcMain.handle(
    'pi-desktop:provider:add',
    (_e, input: ModelProviderInput) =>
      workerHost.call('provider.add', { input })
  )

  ipcMain.handle(
    'pi-desktop:provider:update',
    (_e, providerId: string, input: ModelProviderInput) =>
      workerHost.call('provider.update', { providerId, input })
  )

  ipcMain.handle('pi-desktop:provider:delete', (_e, providerId: string) =>
    workerHost.call('provider.delete', { providerId })
  )

  ipcMain.handle(
    'pi-desktop:provider:checkConnectivity',
    (_e, providerId: string) =>
      workerHost.call('provider.checkConnectivity', { providerId }, 20000)
  )

  ipcMain.handle(
    'pi-desktop:provider:fetchModels',
    (_e, draft: FetchModelsRequest) =>
      workerHost.call('provider.fetchModels', { draft }, 20000)
  )

  // ============================================================================
  // ui.* & plugin.*
  // ============================================================================
  ipcMain.handle(
    'pi-desktop:ui:respond',
    (_e, requestId: string, response: UIResponse) =>
      workerHost.call('ui.respond', { requestId, response })
  )

  ipcMain.handle('pi-desktop:plugin:list', () =>
    workerHost.call('plugin.list')
  )

  ipcMain.handle(
    'pi-desktop:plugin:setEnabled',
    (_e, pluginId: string, enabled: boolean) =>
      workerHost.call('plugin.setEnabled', { pluginId, enabled })
  )

  ipcMain.handle('pi-desktop:plugin:delete', (_e, pluginId: string) =>
    workerHost.call('plugin.delete', { pluginId })
  )

  ipcMain.handle(
    'pi-desktop:plugin:invoke',
    (_e, pluginId: string, action: string, payload?: unknown) =>
      workerHost.call('plugin.invoke', { pluginId, action, payload })
  )

  // ============================================================================
  // instructions.* (Global AGENTS.md)
  // ============================================================================
  ipcMain.handle('pi-desktop:instructions:get', () =>
    workerHost.call('instructions.get')
  )

  ipcMain.handle(
    'pi-desktop:instructions:save',
    (_e, content: string) =>
      workerHost.call('instructions.save', { content })
  )

  // ============================================================================
  // scheduler.* (Workspace Scheduled Tasks)
  // ============================================================================
  ipcMain.handle('pi-desktop:scheduler:list', () =>
    workerHost.call('scheduler.list')
  )

  ipcMain.handle(
    'pi-desktop:scheduler:create',
    (_e, input: WorkspaceScheduledTaskInput) =>
      workerHost.call('scheduler.create', { input })
  )

  ipcMain.handle(
    'pi-desktop:scheduler:update',
    (_e, taskId: string, patch: WorkspaceScheduledTaskPatch) =>
      workerHost.call('scheduler.update', { taskId, patch })
  )

  ipcMain.handle('pi-desktop:scheduler:delete', (_e, taskId: string) =>
    workerHost.call('scheduler.delete', { taskId })
  )

  ipcMain.handle(
    'pi-desktop:scheduler:toggle',
    (_e, taskId: string, enabled: boolean) =>
      workerHost.call('scheduler.toggle', { taskId, enabled })
  )

  ipcMain.handle('pi-desktop:scheduler:runNow', (_e, taskId: string) =>
    workerHost.call('scheduler.runNow', { taskId })
  )

  // ============================================================================
  // fs.* (Right Sidebar File Tree & Preview)
  // ============================================================================
  ipcMain.handle(
    'pi-desktop:fs:listTree',
    (_e, rootDir: string, opts?: { showHidden?: boolean; maxDepth?: number }) =>
      listWorkspaceTree(rootDir, opts)
  )

  ipcMain.handle(
    'pi-desktop:fs:listDir',
    (_e, dirPath: string, rootDir?: string) =>
      listDirectoryEntries(dirPath, rootDir)
  )

  ipcMain.handle(
    'pi-desktop:fs:readPreview',
    (_e, targetPath: string, baseDir?: string) =>
      readFileForPreview(targetPath, baseDir)
  )

  ipcMain.handle(
    'pi-desktop:fs:readAsAttachment',
    (_e, targetPath: string, baseDir?: string) =>
      readFileAsAttachment(targetPath, baseDir)
  )

  ipcMain.handle(
    'pi-desktop:fs:saveImageCopy',
    async (_e, payload: ImageActionPayload) => {
      const { buffer, ext, suggestedName } = await resolveImagePayloadBytes(payload)
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      let defaultDir = ''
      try {
        defaultDir = app.getPath('downloads')
      } catch {
        defaultDir = app.getPath('desktop')
      }
      const defaultPath = defaultDir ? join(defaultDir, suggestedName) : suggestedName
      const opts = {
        title: '下载图像副本',
        defaultPath,
        filters: [
          {
            name: '图像文件',
            extensions: Array.from(
              new Set([ext, 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'])
            )
          },
          { name: '所有文件', extensions: ['*'] }
        ]
      }
      const result = win
        ? await dialog.showSaveDialog(win, opts)
        : await dialog.showSaveDialog(opts)
      if (result.canceled || !result.filePath) {
        return { saved: false }
      }
      writeFileSync(result.filePath, buffer)
      return { saved: true, filePath: result.filePath }
    }
  )

  ipcMain.handle(
    'pi-desktop:fs:revealImageInExplorer',
    async (_e, payload: ImageActionPayload) => {
      const targetPath = await materializeImageToTempFile(
        payload,
        app.getPath('temp')
      )
      shell.showItemInFolder(targetPath)
      return { filePath: targetPath }
    }
  )

  ipcMain.handle(
    'pi-desktop:fs:openImageExternal',
    async (_e, payload: ImageActionPayload) => {
      const targetPath = await materializeImageToTempFile(
        payload,
        app.getPath('temp')
      )
      const err = await shell.openPath(targetPath)
      if (err) {
        throw new Error(err)
      }
      return { filePath: targetPath }
    }
  )

  // ============================================================================
  // clipboard.* (System Clipboard Text / Image / Explorer Files)
  // ============================================================================
  ipcMain.handle('pi-desktop:clipboard:read', () => readClipboardPayload())

  ipcMain.handle('pi-desktop:clipboard:writeText', (_e, text: string) =>
    writeClipboardText(text ?? '')
  )

  ipcMain.handle(
    'pi-desktop:clipboard:writeImage',
    (_e, payload: ImageActionPayload) => writeClipboardImage(payload)
  )

  // ============================================================================
  // git.* (Branch, Status, Diff, Checkout)
  // ============================================================================
  ipcMain.handle('pi-desktop:git:status', (_e, cwd: string) =>
    getGitStatus(cwd)
  )

  ipcMain.handle(
    'pi-desktop:git:diff',
    (_e, cwd: string, filePath?: string, staged?: boolean) =>
      getGitDiff(cwd, filePath, staged)
  )

  ipcMain.handle('pi-desktop:git:branches', (_e, cwd: string) =>
    getGitBranches(cwd)
  )

  ipcMain.handle(
    'pi-desktop:git:checkout',
    (_e, cwd: string, branch: string) => checkoutGitBranch(cwd, branch)
  )

  // ============================================================================
  // terminal.* (Integrated Shell Terminal)
  // ============================================================================
  ipcMain.handle(
    'pi-desktop:terminal:create',
    (_e, opts?: { cwd?: string; title?: string }) =>
      terminalService.create(opts)
  )

  ipcMain.handle(
    'pi-desktop:terminal:write',
    (_e, terminalId: string, data: string) => {
      terminalService.write(terminalId, data)
    }
  )

  ipcMain.handle('pi-desktop:terminal:interrupt', (_e, terminalId: string) => {
    terminalService.interrupt(terminalId)
  })

  ipcMain.handle('pi-desktop:terminal:kill', (_e, terminalId: string) =>
    terminalService.kill(terminalId)
  )

  ipcMain.handle('pi-desktop:terminal:list', () => terminalService.list())
}
