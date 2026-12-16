import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export interface IsolatedAppPaths {
  dataRoot: string
  agentsMdPath: string
  modelsDir: string
  modelsJsonPath: string
  authJsonPath: string
  modelsStorePath: string
  modelsMetaPath: string
  pluginsDir: string
  sessionsDir: string
  agentDir: string
  appStatePath: string
  settingsPath: string
}

export function resolveAppPaths(): IsolatedAppPaths {
  const dataRoot = resolve(process.env.PI_APP_DATA_DIR || process.cwd())
  const agentsMdPath = join(dataRoot, 'AGENTS.md')
  const modelsDir = join(dataRoot, 'models')
  const pluginsDir = join(dataRoot, 'plugins')
  const sessionsDir = join(dataRoot, 'sessions')
  const agentDir = join(pluginsDir, '_pi-agent')

  for (const dir of [modelsDir, pluginsDir, sessionsDir, agentDir]) {
    mkdirSync(dir, { recursive: true })
  }

  // Ensure AGENTS.md exists in the isolated data root (seeding from packaged resource if available)
  if (!existsSync(agentsMdPath)) {
    const resourceTemplate = process.resourcesPath
      ? join(process.resourcesPath, 'AGENTS.md')
      : ''
    try {
      if (resourceTemplate && existsSync(resourceTemplate)) {
        copyFileSync(resourceTemplate, agentsMdPath)
      } else {
        writeFileSync(agentsMdPath, '', 'utf-8')
      }
    } catch {
      // ignore seed errors; will be created on first save
    }
  }

  return {
    dataRoot,
    agentsMdPath,
    modelsDir,
    modelsJsonPath: join(modelsDir, 'models.json'),
    authJsonPath: join(modelsDir, 'auth.json'),
    modelsStorePath: join(modelsDir, 'models-store.json'),
    modelsMetaPath: join(modelsDir, 'meta.json'),
    pluginsDir,
    sessionsDir,
    agentDir,
    appStatePath: join(sessionsDir, 'app-state.json'),
    settingsPath: join(pluginsDir, 'app-settings.json')
  }
}
