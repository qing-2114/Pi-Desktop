import { useRef, useState } from 'react'
import { Dices, Image as ImageIcon, Sparkles, Upload } from 'lucide-react'
import type {
  BotAvatarAccessory,
  BotAvatarEyes,
  BotAvatarGeometricSpec,
  BotAvatarPalette,
  BotAvatarShape,
  BotAvatarSpec,
  BotRuntimeState
} from '@shared/pi-bot-types'
import { createRandomClientAvatar } from '../pi-bot-store'
import { BotAvatar } from './BotAvatar'

const SHAPES: Array<{ value: BotAvatarShape; label: string }> = [
  { value: 'orb', label: '圆球' },
  { value: 'squircle', label: '圆角块' },
  { value: 'cloud', label: '云朵' },
  { value: 'triangle', label: '三角团' },
  { value: 'droplet', label: '水滴' },
  { value: 'capsule', label: '软枕' }
]

const EYES: Array<{ value: BotAvatarEyes; label: string }> = [
  { value: 'pill', label: '胶囊眼' },
  { value: 'slant', label: '斜眼' },
  { value: 'dots', label: '大小眼' },
  { value: 'peek', label: '偷看' },
  { value: 'wide', label: '大胶囊' },
  { value: 'happy', label: '弯眼' }
]

const TILTS: Array<{ value: number; label: string }> = [
  { value: -12, label: '左倾' },
  { value: -6, label: '微左' },
  { value: 0, label: '正立' },
  { value: 8, label: '微右' },
  { value: 14, label: '右倾' }
]

const ACCESSORIES: Array<{ value: BotAvatarAccessory; label: string }> = [
  { value: 'none', label: '极简无配饰' },
  { value: 'crown', label: '皇冠' },
  { value: 'halo', label: '光环' },
  { value: 'sparkle', label: '星芒' }
]

const PALETTES: Array<{ name: string; palette: BotAvatarPalette }> = [
  {
    name: '曜石黑',
    palette: { primary: '#111111', secondary: '#111111', bg: 'transparent', accent: '#FFFFFF' }
  },
  {
    name: '活力橙',
    palette: { primary: '#FF5E00', secondary: '#FF5E00', bg: 'transparent', accent: '#FFFFFF' }
  },
  {
    name: '暖阳黄',
    palette: { primary: '#F59B0B', secondary: '#F59B0B', bg: 'transparent', accent: '#FFFFFF' }
  },
  {
    name: '翠玉青',
    palette: { primary: '#00B39B', secondary: '#00B39B', bg: 'transparent', accent: '#FFFFFF' }
  },
  {
    name: '紫罗兰',
    palette: { primary: '#8B5CF6', secondary: '#8B5CF6', bg: 'transparent', accent: '#FFFFFF' }
  },
  {
    name: '晴空蓝',
    palette: { primary: '#0B7CFF', secondary: '#0B7CFF', bg: 'transparent', accent: '#FFFFFF' }
  },
  {
    name: '玫红粉',
    palette: { primary: '#F52585', secondary: '#F52585', bg: 'transparent', accent: '#FFFFFF' }
  },
  {
    name: '雾岩灰',
    palette: { primary: '#71717A', secondary: '#71717A', bg: 'transparent', accent: '#FFFFFF' }
  },
  {
    name: '可可棕',
    palette: { primary: '#8C5A34', secondary: '#8C5A34', bg: 'transparent', accent: '#FFFFFF' }
  }
]

function ensureGeo(spec: BotAvatarSpec): BotAvatarGeometricSpec {
  if (spec.mode === 'geometric') return spec
  return {
    mode: 'geometric',
    shape: spec.fallback?.shape ?? 'squircle',
    palette: spec.fallback?.palette ?? PALETTES[3].palette,
    eyes: spec.fallback?.eyes ?? 'pill',
    accessory: spec.fallback?.accessory ?? 'none',
    tilt: spec.fallback?.tilt ?? -6,
    seed: spec.fallback?.seed
  }
}

export function AvatarEditor({
  value,
  onChange
}: {
  value: BotAvatarSpec
  onChange: (next: BotAvatarSpec) => void
}) {
  const [previewState, setPreviewState] = useState<BotRuntimeState>('idle')
  const [uploadErr, setUploadErr] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const geo = ensureGeo(value)

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setUploadErr(null)
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 2 * 1024 * 1024) {
      setUploadErr('图片不能超过 2MB')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onChange({
          mode: 'image',
          imageDataUrl: reader.result,
          fallback: {
            shape: geo.shape,
            palette: geo.palette,
            eyes: geo.eyes,
            accessory: geo.accessory,
            tilt: geo.tilt,
            seed: geo.seed
          }
        })
      }
    }
    reader.readAsDataURL(file)
    e.target.value = ''
  }

  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-3.5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        {/* Live Preview */}
        <div className="flex flex-col items-center gap-2.5 sm:w-28 sm:shrink-0">
          <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-[var(--bg-canvas)]/75 ring-1 ring-[var(--border-subtle)]">
            <BotAvatar spec={value} state={previewState} size={64} />
          </div>
          <div className="flex items-center gap-1">
            {(['idle', 'thinking', 'working'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setPreviewState(st)}
                className={`rounded px-1.5 py-0.5 text-[10px] transition-colors ${
                  previewState === st
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                    : 'bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {st === 'idle' ? '待机' : st === 'thinking' ? '思考' : '工作'}
              </button>
            ))}
          </div>
        </div>

        {/* Mode & Controls */}
        <div className="min-w-0 flex-1 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => onChange(geo)}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors ${
                  value.mode === 'geometric'
                    ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                <Sparkles className="h-3 w-3" />
                极简几何
              </button>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors ${
                  value.mode === 'image'
                    ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                <ImageIcon className="h-3 w-3" />
                上传图片
              </button>
            </div>

            <button
              type="button"
              onClick={() => onChange(createRandomClientAvatar())}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface)]"
            >
              <Dices className="h-3.5 w-3.5" />
              随机换一个
            </button>
          </div>

          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            onChange={handleFileChange}
          />

          {value.mode === 'image' ? (
            <div className="flex items-center justify-between rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)]/70 px-3 py-2 text-xs text-[var(--text-secondary)]">
              <span>已选择自定义图片头像</span>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1 font-medium text-[var(--text-primary)] hover:underline"
              >
                <Upload className="h-3 w-3" />
                重新上传
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {/* Solid Color Palette */}
              <div className="flex items-center gap-1.5">
                <span className="w-8 shrink-0 text-[11px] text-[var(--text-muted)]">
                  色彩
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {PALETTES.map((p) => {
                    const active =
                      geo.palette.primary.toLowerCase() ===
                      p.palette.primary.toLowerCase()
                    return (
                      <button
                        key={p.name}
                        type="button"
                        title={p.name}
                        onClick={() => onChange({ ...geo, palette: { ...p.palette } })}
                        style={{ backgroundColor: p.palette.primary }}
                        className={`h-5 w-5 rounded-full border border-white/20 transition-transform ${
                          active
                            ? 'scale-115 ring-2 ring-[var(--text-primary)] ring-offset-1 ring-offset-[var(--bg-canvas)]'
                            : 'opacity-90 hover:scale-105 hover:opacity-100'
                        }`}
                      />
                    )
                  })}
                </div>
              </div>

              {/* Shape */}
              <div className="flex items-center gap-1.5">
                <span className="w-8 shrink-0 text-[11px] text-[var(--text-muted)]">
                  形态
                </span>
                <div className="flex flex-wrap gap-1">
                  {SHAPES.map((s) => (
                    <button
                      key={s.value}
                      type="button"
                      onClick={() => onChange({ ...geo, shape: s.value })}
                      className={`rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                        geo.shape === s.value
                          ? 'bg-[var(--accent)] font-medium text-[var(--accent-foreground)]'
                          : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Eyes */}
              <div className="flex items-center gap-1.5">
                <span className="w-8 shrink-0 text-[11px] text-[var(--text-muted)]">
                  眼神
                </span>
                <div className="flex flex-wrap gap-1">
                  {EYES.map((eye) => {
                    const isSelected =
                      geo.eyes === eye.value ||
                      (eye.value === 'pill' && geo.eyes === 'round')
                    return (
                      <button
                        key={eye.value}
                        type="button"
                        onClick={() => onChange({ ...geo, eyes: eye.value })}
                        className={`rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                          isSelected
                            ? 'bg-[var(--accent)] font-medium text-[var(--accent-foreground)]'
                            : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {eye.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Tilt */}
              <div className="flex items-center gap-1.5">
                <span className="w-8 shrink-0 text-[11px] text-[var(--text-muted)]">
                  倾角
                </span>
                <div className="flex flex-wrap gap-1">
                  {TILTS.map((t) => (
                    <button
                      key={t.value}
                      type="button"
                      onClick={() => onChange({ ...geo, tilt: t.value })}
                      className={`rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                        (geo.tilt ?? -6) === t.value
                          ? 'bg-[var(--accent)] font-medium text-[var(--accent-foreground)]'
                          : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Minimal Accessory */}
              <div className="flex items-center gap-1.5">
                <span className="w-8 shrink-0 text-[11px] text-[var(--text-muted)]">
                  点缀
                </span>
                <div className="flex flex-wrap gap-1">
                  {ACCESSORIES.map((acc) => (
                    <button
                      key={acc.value}
                      type="button"
                      onClick={() => onChange({ ...geo, accessory: acc.value })}
                      className={`rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                        geo.accessory === acc.value
                          ? 'bg-[var(--accent)] font-medium text-[var(--accent-foreground)]'
                          : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {acc.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {uploadErr && <p className="text-xs text-rose-400">{uploadErr}</p>}
        </div>
      </div>
    </div>
  )
}
