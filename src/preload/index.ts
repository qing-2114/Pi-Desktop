import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AppEvent,
  AppUpdateState,
  PiDesktopAPI,
  TerminalEvent
} from '../shared/protocol'

const api: PiDesktopAPI = {
  app: {
    getInfo: () => ipcRenderer.invoke('pi-desktop:app:getInfo'),
    getSettings: () => ipcRenderer.invoke('pi-desktop:app:getSettings'),
    updateSettings: (patch) =>
      ipcRenderer.invoke('pi-desktop:app:updateSettings', patch),
    restartWorker: () => ipcRenderer.invoke('pi-desktop:app:restartWorker'),
    getChangelog: () => ipcRenderer.invoke('pi-desktop:app:getChangelog'),
    notifyDesktop: (payload) =>
      ipcRenderer.invoke('pi-desktop:app:notifyDesktop', payload),
    setBadgeCount: (payload) =>
      ipcRenderer.invoke('pi-desktop:app:setBadgeCount', payload),
    quit: () => ipcRenderer.invoke('pi-desktop:app:quit'),
    getUpdateState: () => ipcRenderer.invoke('pi-desktop:update:getState'),
    checkForUpdates: () => ipcRenderer.invoke('pi-desktop:update:check'),
    downloadUpdate: () => ipcRenderer.invoke('pi-desktop:update:download'),
    quitAndInstallUpdate: () => ipcRenderer.invoke('pi-desktop:update:install'),
    subscribeUpdate: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        state: AppUpdateState
      ) => {
        listener(state)
      }
      ipcRenderer.on('pi-desktop:update:state', handler)
      return () => {
        ipcRenderer.removeListener('pi-desktop:update:state', handler)
      }
    }
  },

  workspace: {
    pickDirectory: () => ipcRenderer.invoke('pi-desktop:workspace:pickDirectory'),
    list: () => ipcRenderer.invoke('pi-desktop:workspace:list'),
    add: (path, name) => ipcRenderer.invoke('pi-desktop:workspace:add', path, name),
    remove: (workspaceId) =>
      ipcRenderer.invoke('pi-desktop:workspace:remove', workspaceId),
    reorder: (workspaceIds) =>
      ipcRenderer.invoke('pi-desktop:workspace:reorder', workspaceIds),
    openInExplorer: (targetPath, baseDir) =>
      ipcRenderer.invoke('pi-desktop:workspace:openInExplorer', targetPath, baseDir),
    openWithDefaultApp: (targetPath, baseDir) =>
      ipcRenderer.invoke(
        'pi-desktop:workspace:openWithDefaultApp',
        targetPath,
        baseDir
      ),
    openInEditor: (targetPath, line) =>
      ipcRenderer.invoke('pi-desktop:workspace:openInEditor', targetPath, line),
    openExternal: (url) =>
      ipcRenderer.invoke('pi-desktop:workspace:openExternal', url)
  },

  session: {
    list: (workspaceId) =>
      ipcRenderer.invoke('pi-desktop:session:list', workspaceId),
    create: (req) => ipcRenderer.invoke('pi-desktop:session:create', req),
    get: (sessionId) => ipcRenderer.invoke('pi-desktop:session:get', sessionId),
    delete: (sessionId) =>
      ipcRenderer.invoke('pi-desktop:session:delete', sessionId),
    rename: (sessionId, title) =>
      ipcRenderer.invoke('pi-desktop:session:rename', sessionId, title),
    setArchived: (sessionId, archived) =>
      ipcRenderer.invoke('pi-desktop:session:setArchived', sessionId, archived),
    clear: (sessionId) => ipcRenderer.invoke('pi-desktop:session:clear', sessionId),
    prompt: (req) => ipcRenderer.invoke('pi-desktop:session:prompt', req),
    editMessage: (req) => ipcRenderer.invoke('pi-desktop:session:editMessage', req),
    steer: (sessionId, text, attachments) =>
      ipcRenderer.invoke('pi-desktop:session:steer', sessionId, text, attachments),
    followUp: (sessionId, text, attachments) =>
      ipcRenderer.invoke('pi-desktop:session:followUp', sessionId, text, attachments),
    removeQueuedMessage: (sessionId, queueId) =>
      ipcRenderer.invoke('pi-desktop:session:removeQueuedMessage', sessionId, queueId),
    steerQueuedMessage: (sessionId, queueId) =>
      ipcRenderer.invoke('pi-desktop:session:steerQueuedMessage', sessionId, queueId),
    cancelBackgroundTask: (sessionId, taskId) =>
      ipcRenderer.invoke('pi-desktop:session:cancelBackgroundTask', sessionId, taskId),
    dismissBackgroundTask: (sessionId, taskId) =>
      ipcRenderer.invoke('pi-desktop:session:dismissBackgroundTask', sessionId, taskId),
    clearCompletedBackgroundTasks: (sessionId) =>
      ipcRenderer.invoke('pi-desktop:session:clearCompletedBackgroundTasks', sessionId),
    abort: (sessionId) => ipcRenderer.invoke('pi-desktop:session:abort', sessionId),
    setModel: (sessionId, provider, modelId) =>
      ipcRenderer.invoke('pi-desktop:session:setModel', sessionId, provider, modelId),
    setThinking: (sessionId, level) =>
      ipcRenderer.invoke('pi-desktop:session:setThinking', sessionId, level),
    compact: (sessionId, customInstructions) =>
      ipcRenderer.invoke('pi-desktop:session:compact', sessionId, customInstructions),
    getStats: (sessionId) =>
      ipcRenderer.invoke('pi-desktop:session:getStats', sessionId),
    getForkMessages: (sessionId) =>
      ipcRenderer.invoke('pi-desktop:session:getForkMessages', sessionId),
    fork: (sessionId, entryId) =>
      ipcRenderer.invoke('pi-desktop:session:fork', sessionId, entryId),
    clone: (sessionId) =>
      ipcRenderer.invoke('pi-desktop:session:clone', sessionId),
    getTree: (sessionId) =>
      ipcRenderer.invoke('pi-desktop:session:getTree', sessionId),
    navigateTree: (req) =>
      ipcRenderer.invoke('pi-desktop:session:navigateTree', req),
    setEntryLabel: (sessionId, entryId, label) =>
      ipcRenderer.invoke('pi-desktop:session:setEntryLabel', sessionId, entryId, label),
    pickExportPath: (defaultName) =>
      ipcRenderer.invoke('pi-desktop:session:pickExportPath', defaultName),
    export: (sessionId, outputPath, theme) =>
      ipcRenderer.invoke('pi-desktop:session:export', sessionId, outputPath, theme),
    pickImportPath: () =>
      ipcRenderer.invoke('pi-desktop:session:pickImportPath'),
    import: (inputPath, workspaceId) =>
      ipcRenderer.invoke('pi-desktop:session:import', inputPath, workspaceId),
    getCommands: (sessionId) =>
      ipcRenderer.invoke('pi-desktop:session:getCommands', sessionId),
    reload: (sessionId) =>
      ipcRenderer.invoke('pi-desktop:session:reload', sessionId)
  },

  model: {
    list: () => ipcRenderer.invoke('pi-desktop:model:list'),
    refresh: () => ipcRenderer.invoke('pi-desktop:model:refresh')
  },

  provider: {
    list: () => ipcRenderer.invoke('pi-desktop:provider:list'),
    add: (input) => ipcRenderer.invoke('pi-desktop:provider:add', input),
    update: (providerId, input) =>
      ipcRenderer.invoke('pi-desktop:provider:update', providerId, input),
    delete: (providerId) =>
      ipcRenderer.invoke('pi-desktop:provider:delete', providerId),
    checkConnectivity: (providerId) =>
      ipcRenderer.invoke('pi-desktop:provider:checkConnectivity', providerId),
    fetchModels: (draft) =>
      ipcRenderer.invoke('pi-desktop:provider:fetchModels', draft)
  },

  ui: {
    respond: (requestId, response) =>
      ipcRenderer.invoke('pi-desktop:ui:respond', requestId, response)
  },

  plugin: {
    list: () => ipcRenderer.invoke('pi-desktop:plugin:list'),
    setEnabled: (pluginId, enabled) =>
      ipcRenderer.invoke('pi-desktop:plugin:setEnabled', pluginId, enabled),
    delete: (pluginId) => ipcRenderer.invoke('pi-desktop:plugin:delete', pluginId),
    invoke: (pluginId, action, payload) =>
      ipcRenderer.invoke('pi-desktop:plugin:invoke', pluginId, action, payload)
  },

  instructions: {
    get: () => ipcRenderer.invoke('pi-desktop:instructions:get'),
    save: (content) => ipcRenderer.invoke('pi-desktop:instructions:save', content)
  },

  scheduler: {
    list: () => ipcRenderer.invoke('pi-desktop:scheduler:list'),
    create: (input) => ipcRenderer.invoke('pi-desktop:scheduler:create', input),
    update: (taskId, patch) =>
      ipcRenderer.invoke('pi-desktop:scheduler:update', taskId, patch),
    delete: (taskId) => ipcRenderer.invoke('pi-desktop:scheduler:delete', taskId),
    toggle: (taskId, enabled) =>
      ipcRenderer.invoke('pi-desktop:scheduler:toggle', taskId, enabled),
    runNow: (taskId) => ipcRenderer.invoke('pi-desktop:scheduler:runNow', taskId)
  },

  fs: {
    listTree: (rootDir, opts) =>
      ipcRenderer.invoke('pi-desktop:fs:listTree', rootDir, opts),
    listDir: (dirPath, rootDir) =>
      ipcRenderer.invoke('pi-desktop:fs:listDir', dirPath, rootDir),
    readPreview: (targetPath, baseDir) =>
      ipcRenderer.invoke('pi-desktop:fs:readPreview', targetPath, baseDir),
    readAsAttachment: (targetPath, baseDir) =>
      ipcRenderer.invoke('pi-desktop:fs:readAsAttachment', targetPath, baseDir),
    saveImageCopy: (payload) =>
      ipcRenderer.invoke('pi-desktop:fs:saveImageCopy', payload),
    revealImageInExplorer: (payload) =>
      ipcRenderer.invoke('pi-desktop:fs:revealImageInExplorer', payload),
    openImageExternal: (payload) =>
      ipcRenderer.invoke('pi-desktop:fs:openImageExternal', payload),
    getPathForFile: (file) => {
      try {
        return webUtils.getPathForFile(file) || ''
      } catch {
        return ''
      }
    }
  },

  clipboard: {
    read: () => ipcRenderer.invoke('pi-desktop:clipboard:read'),
    writeText: (text) =>
      ipcRenderer.invoke('pi-desktop:clipboard:writeText', text),
    writeImage: (payload) =>
      ipcRenderer.invoke('pi-desktop:clipboard:writeImage', payload)
  },

  git: {
    status: (cwd) => ipcRenderer.invoke('pi-desktop:git:status', cwd),
    diff: (cwd, filePath, staged) =>
      ipcRenderer.invoke('pi-desktop:git:diff', cwd, filePath, staged),
    branches: (cwd) => ipcRenderer.invoke('pi-desktop:git:branches', cwd),
    checkout: (cwd, branch) =>
      ipcRenderer.invoke('pi-desktop:git:checkout', cwd, branch)
  },

  terminal: {
    create: (opts) => ipcRenderer.invoke('pi-desktop:terminal:create', opts),
    write: (terminalId, data) =>
      ipcRenderer.invoke('pi-desktop:terminal:write', terminalId, data),
    interrupt: (terminalId) =>
      ipcRenderer.invoke('pi-desktop:terminal:interrupt', terminalId),
    kill: (terminalId) =>
      ipcRenderer.invoke('pi-desktop:terminal:kill', terminalId),
    list: () => ipcRenderer.invoke('pi-desktop:terminal:list'),
    subscribe: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        termEvent: TerminalEvent
      ) => {
        listener(termEvent)
      }
      ipcRenderer.on('pi-desktop:terminal:event', handler)
      return () => {
        ipcRenderer.removeListener('pi-desktop:terminal:event', handler)
      }
    }
  },

  subscribe: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, appEvent: AppEvent) => {
      listener(appEvent)
    }
    ipcRenderer.on('pi-desktop:event', handler)
    return () => {
      ipcRenderer.removeListener('pi-desktop:event', handler)
    }
  }
}

contextBridge.exposeInMainWorld('piDesktop', api)
