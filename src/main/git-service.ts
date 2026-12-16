import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, normalize } from 'node:path'
import type {
  GitChangeStatus,
  GitDiffResult,
  GitFileChange,
  GitStatusInfo
} from '../shared/protocol'

function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 15000
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=false', ...args],
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 12 * 1024 * 1024,
        windowsHide: true
      },
      (err, stdout, stderr) => {
        const code =
          err && typeof (err as NodeJS.ErrnoException).code === 'number'
            ? Number((err as NodeJS.ErrnoException).code)
            : err
              ? 1
              : 0
        resolve({
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          code
        })
      }
    )
  })
}

function parseNumstat(output: string): Map<string, { additions: number; deletions: number }> {
  const map = new Map<string, { additions: number; deletions: number }>()
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const add = parts[0] === '-' ? 0 : Number.parseInt(parts[0], 10) || 0
    const del = parts[1] === '-' ? 0 : Number.parseInt(parts[1], 10) || 0
    let filePath = parts.slice(2).join('\t').trim()
    // Handle rename syntax like "dir/{old => new}" or "old => new"
    if (filePath.includes(' => ')) {
      filePath = filePath.replace(/\{[^{}]*? => ([^{}]*?)\}/g, '$1')
      const arrowIdx = filePath.lastIndexOf(' => ')
      if (arrowIdx !== -1) {
        filePath = filePath.slice(arrowIdx + 4)
      }
    }
    const prev = map.get(filePath)
    if (prev) {
      prev.additions += add
      prev.deletions += del
    } else {
      map.set(filePath, { additions: add, deletions: del })
    }
  }
  return map
}

function mapPorcelainChar(ch: string): GitChangeStatus {
  switch (ch) {
    case 'A':
      return 'A'
    case 'D':
      return 'D'
    case 'R':
    case 'C':
      return 'R'
    case 'U':
      return 'U'
    case '?':
      return '?'
    default:
      return 'M'
  }
}

export async function getGitStatus(cwd: string): Promise<GitStatusInfo> {
  if (!cwd || !existsSync(cwd)) {
    return {
      isRepo: false,
      branch: '',
      ahead: 0,
      behind: 0,
      detached: false,
      changes: [],
      error: '目录不存在'
    }
  }

  const top = await runGit(cwd, ['rev-parse', '--show-toplevel'])
  if (top.code !== 0 || !top.stdout.trim()) {
    return {
      isRepo: false,
      branch: '',
      ahead: 0,
      behind: 0,
      detached: false,
      changes: []
    }
  }

  const rootDir = normalize(top.stdout.trim())
  const [statusRes, numstatUnstaged, numstatStaged] = await Promise.all([
    runGit(rootDir, ['status', '--porcelain=v1', '-b', '-uall']),
    runGit(rootDir, ['diff', '--numstat']),
    runGit(rootDir, ['diff', '--cached', '--numstat'])
  ])

  const unstagedStats = parseNumstat(numstatUnstaged.stdout)
  const stagedStats = parseNumstat(numstatStaged.stdout)

  let branch = ''
  let ahead = 0
  let behind = 0
  let detached = false
  const changes: GitFileChange[] = []

  const lines = statusRes.stdout.split(/\r?\n/)
  for (const line of lines) {
    if (!line) continue
    if (line.startsWith('## ')) {
      const header = line.slice(3).trim()
      if (header.startsWith('HEAD (no branch)') || header.startsWith('HEAD (')) {
        detached = true
        const shaRes = await runGit(rootDir, ['rev-parse', '--short', 'HEAD'])
        branch = shaRes.stdout.trim() ? `HEAD@${shaRes.stdout.trim()}` : 'HEAD'
      } else if (header.startsWith('No commits yet on ')) {
        branch = header.replace('No commits yet on ', '').trim()
      } else {
        const bracketMatch = /\[([^\]]+)\]$/.exec(header)
        if (bracketMatch) {
          const info = bracketMatch[1]
          const aheadM = /ahead (\d+)/.exec(info)
          const behindM = /behind (\d+)/.exec(info)
          if (aheadM) ahead = Number.parseInt(aheadM[1], 10) || 0
          if (behindM) behind = Number.parseInt(behindM[1], 10) || 0
        }
        const withoutBracket = header.replace(/\s*\[[^\]]+\]$/, '')
        const dotIdx = withoutBracket.indexOf('...')
        branch = (dotIdx >= 0 ? withoutBracket.slice(0, dotIdx) : withoutBracket).trim()
      }
      continue
    }

    if (line.length < 4) continue
    const x = line[0]
    const y = line[1]
    let relPath = line.slice(3).trim()
    if (relPath.startsWith('"') && relPath.endsWith('"')) {
      relPath = relPath.slice(1, -1)
    }
    if (relPath.includes(' -> ')) {
      relPath = relPath.split(' -> ').pop()!.trim()
    }
    const posixRel = relPath.replace(/\\/g, '/')
    const fullPath = join(rootDir, relPath)

    if (x === '?' && y === '?') {
      changes.push({
        path: fullPath,
        relativePath: posixRel,
        status: '?',
        staged: false
      })
      continue
    }

    if (x !== ' ' && x !== '?') {
      const st = stagedStats.get(posixRel)
      changes.push({
        path: fullPath,
        relativePath: posixRel,
        status: mapPorcelainChar(x),
        staged: true,
        additions: st?.additions,
        deletions: st?.deletions
      })
    }

    if (y !== ' ' && y !== '?') {
      const st = unstagedStats.get(posixRel)
      changes.push({
        path: fullPath,
        relativePath: posixRel,
        status: mapPorcelainChar(y),
        staged: false,
        additions: st?.additions,
        deletions: st?.deletions
      })
    }
  }

  return {
    isRepo: true,
    rootDir,
    branch: branch || 'HEAD',
    ahead,
    behind,
    detached,
    changes
  }
}

function countDiffStats(diffText: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+')) additions++
    else if (line.startsWith('-')) deletions++
  }
  return { additions, deletions }
}

function buildUntrackedDiff(rootDir: string, relativePath: string): GitDiffResult | null {
  const fullPath = join(rootDir, relativePath)
  if (!existsSync(fullPath)) return null
  try {
    const stat = statSync(fullPath)
    if (stat.isDirectory() || stat.size > 512 * 1024) {
      return {
        path: relativePath,
        diff: `--- /dev/null\n+++ b/${relativePath}\n@@ -0,0 +1,1 @@\n+[新文件过大或为目录：${stat.size} bytes]`,
        isEmpty: false,
        additions: 0,
        deletions: 0
      }
    }
    const raw = readFileSync(fullPath)
    // Check for null byte -> binary
    for (let i = 0; i < Math.min(raw.length, 4096); i++) {
      if (raw[i] === 0) {
        return {
          path: relativePath,
          diff: `diff --git a/${relativePath} b/${relativePath}\nnew file\nBinary files /dev/null and b/${relativePath} differ`,
          isEmpty: false,
          additions: 0,
          deletions: 0
        }
      }
    }
    const text = raw.toString('utf-8')
    const lines = text.split(/\r?\n/)
    const header = [
      `diff --git a/${relativePath} b/${relativePath}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${relativePath}`,
      `@@ -0,0 +1,${lines.length} @@`
    ]
    const body = lines.map((l) => `+${l}`)
    return {
      path: relativePath,
      diff: [...header, ...body].join('\n'),
      isEmpty: false,
      additions: lines.length,
      deletions: 0
    }
  } catch {
    return null
  }
}

export async function getGitDiff(
  cwd: string,
  filePath?: string,
  staged = false
): Promise<GitDiffResult> {
  if (!cwd || !existsSync(cwd)) {
    return { path: filePath, diff: '', isEmpty: true, additions: 0, deletions: 0 }
  }

  const top = await runGit(cwd, ['rev-parse', '--show-toplevel'])
  if (top.code !== 0 || !top.stdout.trim()) {
    return { path: filePath, diff: '', isEmpty: true, additions: 0, deletions: 0 }
  }
  const rootDir = normalize(top.stdout.trim())

  const args = ['diff', '--no-color']
  if (staged) {
    args.push('--cached')
  }
  if (filePath) {
    args.push('--', filePath)
  }

  let res = await runGit(rootDir, args)
  let diff = res.stdout.trimEnd()

  // If requesting diff for a specific file and unstaged diff is empty, also check HEAD / cached / untracked
  if (!diff && filePath && !staged) {
    const headRes = await runGit(rootDir, ['diff', '--no-color', 'HEAD', '--', filePath])
    if (headRes.code === 0 && headRes.stdout.trim()) {
      diff = headRes.stdout.trimEnd()
    } else {
      const untracked = await runGit(rootDir, [
        'ls-files',
        '--others',
        '--exclude-standard',
        '--',
        filePath
      ])
      if (untracked.stdout.trim()) {
        const synthesized = buildUntrackedDiff(rootDir, filePath)
        if (synthesized) return synthesized
      }
    }
  }

  if (!diff) {
    return { path: filePath, diff: '', isEmpty: true, additions: 0, deletions: 0 }
  }

  const stats = countDiffStats(diff)
  return {
    path: filePath,
    diff,
    isEmpty: false,
    additions: stats.additions,
    deletions: stats.deletions
  }
}

export async function getGitBranches(
  cwd: string
): Promise<{ current: string; branches: string[] }> {
  if (!cwd || !existsSync(cwd)) {
    return { current: '', branches: [] }
  }
  const res = await runGit(cwd, ['branch', '--no-color'])
  if (res.code !== 0) {
    return { current: '', branches: [] }
  }
  let current = ''
  const branches: string[] = []
  for (const rawLine of res.stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.startsWith('* ')) {
      const name = line.slice(2).trim()
      current = name
      branches.push(name)
    } else {
      branches.push(line)
    }
  }
  return { current, branches }
}

export async function checkoutGitBranch(cwd: string, branch: string): Promise<void> {
  const clean = branch.trim()
  if (!clean) throw new Error('分支名称不能为空')
  const res = await runGit(cwd, ['checkout', clean])
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `切换分支 ${clean} 失败`)
  }
}
