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
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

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
  skillsDir: string
  skillsCodeAgentDir: string
  skillsBotsDir: string
  skillsGeneralDir: string
  agentDir: string
  appStatePath: string
  settingsPath: string
  scheduledTasksPath: string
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
    isDirNonEmpty(join(resolvedTarget, 'skills', 'code-agent')) ||
    isDirNonEmpty(join(resolvedTarget, 'skills', 'bots')) ||
    isDirNonEmpty(join(resolvedTarget, 'skills', 'general')) ||
    existsSync(join(resolvedTarget, 'AGENTS.md'))
  if (targetHasData) {
    return
  }

  const legacyHasData =
    isDirNonEmpty(join(resolvedLegacy, 'models')) ||
    isDirNonEmpty(join(resolvedLegacy, 'plugins')) ||
    isDirNonEmpty(join(resolvedLegacy, 'sessions')) ||
    isDirNonEmpty(join(resolvedLegacy, 'skills')) ||
    existsSync(join(resolvedLegacy, 'AGENTS.md'))
  if (!legacyHasData) {
    return
  }

  mkdirSync(resolvedTarget, { recursive: true })

  for (const dirName of ['models', 'plugins', 'sessions', 'skills'] as const) {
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

function seedDefaultSkillsIfNeeded(skillsDir: string): void {
  const resourcesRoot = process.resourcesPath
    ? join(process.resourcesPath, 'default-skills')
    : ''
  if (!resourcesRoot || !existsSync(resourcesRoot)) {
    return
  }

  const markerPath = join(skillsDir, '.seeded-defaults.json')
  const seeded = new Set<string>()
  if (existsSync(markerPath)) {
    try {
      const parsed = JSON.parse(readFileSync(markerPath, 'utf-8')) as unknown
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string') seeded.add(item)
        }
      }
    } catch {
      // ignore corrupted marker file and rebuild cleanly
    }
  }

  let markerChanged = false
  for (const scope of ['code-agent', 'bots', 'general'] as const) {
    const srcScopeDir = join(resourcesRoot, scope)
    if (!existsSync(srcScopeDir)) continue

    let entries: string[] = []
    try {
      entries = readdirSync(srcScopeDir)
    } catch {
      continue
    }

    for (const entry of entries) {
      if (entry.startsWith('.')) continue
      const key = `${scope}/${entry}`
      if (seeded.has(key)) continue

      const srcPath = join(srcScopeDir, entry)
      const dstPath = join(skillsDir, scope, entry)
      try {
        if (!existsSync(dstPath)) {
          cpSync(srcPath, dstPath, {
            recursive: true,
            force: false,
            errorOnExist: false
          })
        }
        seeded.add(key)
        markerChanged = true
      } catch (err) {
        console.warn(`[pi-paths] Failed to seed default skill ${key}:`, err)
      }
    }
  }

  if (markerChanged) {
    try {
      writeFileSync(
        markerPath,
        `${JSON.stringify([...seeded].sort(), null, 2)}\n`,
        'utf-8'
      )
    } catch {
      // non-fatal
    }
  }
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
  const skillsDir = join(dataRoot, 'skills')
  const skillsCodeAgentDir = join(skillsDir, 'code-agent')
  const skillsBotsDir = join(skillsDir, 'bots')
  const skillsGeneralDir = join(skillsDir, 'general')
  const agentDir = join(pluginsDir, '_pi-agent')

  for (const dir of [
    modelsDir,
    pluginsDir,
    sessionsDir,
    skillsDir,
    skillsCodeAgentDir,
    skillsBotsDir,
    skillsGeneralDir,
    agentDir
  ]) {
    mkdirSync(dir, { recursive: true })
  }

  // Seed bundled default skills (e.g. general/writing-for-agents) once per skill
  seedDefaultSkillsIfNeeded(skillsDir)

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
    skillsDir,
    skillsCodeAgentDir,
    skillsBotsDir,
    skillsGeneralDir,
    agentDir,
    appStatePath: join(sessionsDir, 'app-state.json'),
    settingsPath: join(pluginsDir, 'app-settings.json'),
    scheduledTasksPath: join(sessionsDir, 'scheduled-tasks.json')
  }
}

function findGitRepoRoot(startDir: string): string | null {
  let dir = resolve(startDir)
  while (true) {
    if (existsSync(join(dir, '.git'))) {
      return dir
    }
    const parent = dirname(dir)
    if (parent === dir) {
      return null
    }
    dir = parent
  }
}

function collectProjectAgentsSkillDirs(
  cwd: string,
  globalAgentsSkillsDir: string
): string[] {
  const result: string[] = []
  const resolvedCwd = resolve(cwd)
  const gitRepoRoot = findGitRepoRoot(resolvedCwd)
  let dir = resolvedCwd

  while (true) {
    const candidate = join(dir, '.agents', 'skills')
    if (!isSamePath(candidate, globalAgentsSkillsDir) && existsSync(candidate)) {
      result.push(candidate)
    }
    if (gitRepoRoot && isSamePath(dir, gitRepoRoot)) {
      break
    }
    const parent = dirname(dir)
    if (parent === dir) {
      break
    }
    dir = parent
  }

  return result
}

export function resolveSessionSkillPaths(
  paths: IsolatedAppPaths,
  options: { isBotSession: boolean; cwd?: string }
): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  const addDir = (dirPath: string, ensureExists: boolean): void => {
    const resolved = resolve(dirPath)
    const key =
      process.platform === 'win32' ? resolved.toLowerCase() : resolved
    if (seen.has(key)) return
    if (ensureExists) {
      try {
        mkdirSync(resolved, { recursive: true })
      } catch {
        if (!existsSync(resolved)) return
      }
    } else if (!existsSync(resolved)) {
      return
    }
    seen.add(key)
    result.push(resolved)
  }

  if (options.isBotSession) {
    addDir(paths.skillsBotsDir, true)
    addDir(paths.skillsGeneralDir, true)
    return result
  }

  const globalAgentsSkillsDir = join(homedir(), '.agents', 'skills')

  // 1. Project-local .agents/skills (closest to cwd up to git root)
  if (options.cwd?.trim()) {
    for (const projectDir of collectProjectAgentsSkillDirs(
      options.cwd,
      globalAgentsSkillsDir
    )) {
      addDir(projectDir, false)
    }
  }

  // 2. Pi Desktop code-agent & general skills
  addDir(paths.skillsCodeAgentDir, true)
  addDir(paths.skillsGeneralDir, true)

  // 3. Global ~/.agents/skills compatibility
  addDir(globalAgentsSkillsDir, false)

  return result
}
