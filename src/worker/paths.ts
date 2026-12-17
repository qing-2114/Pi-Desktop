import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const PACKAGED_DATA_DIR_NAME = '.pi_desktop'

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

function isDirNonEmpty(dirPath: string): boolean {
  if (!existsSync(dirPath)) return false
  try {
    return readdirSync(dirPath).length > 0
  } catch {
    return false
  }
}

function isSamePath(a: string, b: string): boolean {
  const normA = resolve(a)
  const normB = resolve(b)
  return process.platform === 'win32'
    ? normA.toLowerCase() === normB.toLowerCase()
    : normA === normB
}

function isSubPath(parentDir: string, candidatePath: string): boolean {
  const rel = relative(parentDir, candidatePath)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && rel !== `.${sep}`
}

function rewriteMigratedSessionPaths(
  appStatePath: string,
  legacySessionsDir: string,
  targetSessionsDir: string
): void {
  if (!existsSync(appStatePath)) return
  try {
    const raw = readFileSync(appStatePath, 'utf-8')
    const parsed = JSON.parse(raw) as {
      sessions?: Record<string, { sessionFile?: string }>
    }
    if (!parsed || typeof parsed !== 'object' || !parsed.sessions) return

    let changed = false
    const normLegacySessions = resolve(legacySessionsDir)
    const normTargetSessions = resolve(targetSessionsDir)

    for (const meta of Object.values(parsed.sessions)) {
      if (!meta || typeof meta.sessionFile !== 'string' || !meta.sessionFile) {
        continue
      }
      const normSessionFile = resolve(meta.sessionFile)
      const rel = relative(normLegacySessions, normSessionFile)
      const matchesLegacy =
        process.platform === 'win32'
          ? normSessionFile
              .toLowerCase()
              .startsWith(`${normLegacySessions.toLowerCase()}${sep}`)
          : isSubPath(normLegacySessions, normSessionFile)

      if (matchesLegacy && rel && !rel.startsWith('..') && !isAbsolute(rel)) {
        meta.sessionFile = join(normTargetSessions, rel)
        changed = true
      }
    }

    if (changed) {
      writeFileSync(appStatePath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf-8')
    }
  } catch (err) {
    console.warn('[pi-paths] Failed to rewrite migrated sessionFile paths:', err)
  }
}

function migrateLegacyDataIfNeeded(legacyRoot: string, dataRoot: string): void {
  const trimmedLegacy = legacyRoot.trim()
  if (!trimmedLegacy) return

  const resolvedLegacy = resolve(trimmedLegacy)
  const resolvedTarget = resolve(dataRoot)
  if (isSamePath(resolvedLegacy, resolvedTarget) || !existsSync(resolvedLegacy)) {
    return
  }

  // Only perform one-time migration when the target data root has no user data yet
  const targetHasData =
    isDirNonEmpty(join(resolvedTarget, 'models')) ||
    isDirNonEmpty(join(resolvedTarget, 'plugins')) ||
    isDirNonEmpty(join(resolvedTarget, 'sessions')) ||
    existsSync(join(resolvedTarget, 'AGENTS.md'))
  if (targetHasData) {
    return
  }

  const legacyHasData =
    isDirNonEmpty(join(resolvedLegacy, 'models')) ||
    isDirNonEmpty(join(resolvedLegacy, 'plugins')) ||
    isDirNonEmpty(join(resolvedLegacy, 'sessions')) ||
    existsSync(join(resolvedLegacy, 'AGENTS.md'))
  if (!legacyHasData) {
    return
  }

  mkdirSync(resolvedTarget, { recursive: true })

  for (const dirName of ['models', 'plugins', 'sessions'] as const) {
    const srcDir = join(resolvedLegacy, dirName)
    const dstDir = join(resolvedTarget, dirName)
    if (!isDirNonEmpty(srcDir)) continue
    try {
      cpSync(srcDir, dstDir, {
        recursive: true,
        force: false,
        errorOnExist: false
      })
    } catch (err) {
      console.warn(`[pi-paths] Failed to migrate legacy ${dirName} directory:`, err)
    }
  }

  const legacyAgentsMd = join(resolvedLegacy, 'AGENTS.md')
  const targetAgentsMd = join(resolvedTarget, 'AGENTS.md')
  if (existsSync(legacyAgentsMd) && !existsSync(targetAgentsMd)) {
    try {
      copyFileSync(legacyAgentsMd, targetAgentsMd)
    } catch (err) {
      console.warn('[pi-paths] Failed to migrate legacy AGENTS.md:', err)
    }
  }

  rewriteMigratedSessionPaths(
    join(resolvedTarget, 'sessions', 'app-state.json'),
    join(resolvedLegacy, 'sessions'),
    join(resolvedTarget, 'sessions')
  )
}

export function resolveAppPaths(): IsolatedAppPaths {
  const dataRoot = resolve(
    process.env.PI_APP_DATA_DIR?.trim() ||
      (process.env.NODE_ENV === 'production'
        ? join(homedir(), PACKAGED_DATA_DIR_NAME)
        : process.cwd())
  )

  if (process.env.PI_APP_LEGACY_DATA_DIR) {
    migrateLegacyDataIfNeeded(process.env.PI_APP_LEGACY_DATA_DIR, dataRoot)
  }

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
