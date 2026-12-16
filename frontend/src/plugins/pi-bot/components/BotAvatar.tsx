import type {
  BotAvatarAccessory,
  BotAvatarEyes,
  BotAvatarGeometricSpec,
  BotAvatarShape,
  BotAvatarSpec,
  BotRuntimeState
} from '@shared/pi-bot-types'

const DEFAULT_GEO: BotAvatarGeometricSpec = {
  mode: 'geometric',
  shape: 'squircle',
  palette: {
    primary: '#00B39B',
    secondary: '#00B39B',
    bg: 'transparent',
    accent: '#FFFFFF'
  },
  eyes: 'pill',
  accessory: 'none',
  tilt: -8
}

function isVeryDarkHex(hex: string): boolean {
  const clean = hex.replace('#', '').trim()
  if (clean.length !== 6) return false
  const r = Number.parseInt(clean.slice(0, 2), 16)
  const g = Number.parseInt(clean.slice(2, 4), 16)
  const b = Number.parseInt(clean.slice(4, 6), 16)
  if ([r, g, b].some(Number.isNaN)) return false
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return lum < 0.16
}

function getEyeCenterOffset(shape: BotAvatarShape): { dx: number; dy: number } {
  switch (shape) {
    case 'triangle':
      return { dx: 1, dy: 4 }
    case 'droplet':
      return { dx: -1, dy: 6 }
    case 'cloud':
      return { dx: 0, dy: 3 }
    case 'orb':
      return { dx: 2, dy: -2 }
    case 'capsule':
      return { dx: -1, dy: 2 }
    case 'squircle':
    default:
      return { dx: 1, dy: 1 }
  }
}

export interface BotAvatarProps {
  spec?: BotAvatarSpec
  state?: BotRuntimeState
  size?: number
  unread?: boolean
  showStatusDot?: boolean
  className?: string
}

export function BotAvatar({
  spec,
  state = 'idle',
  size = 36,
  unread = false,
  showStatusDot = false,
  className = ''
}: BotAvatarProps) {
  const isThinking = state === 'thinking'
  const isWorking = state === 'working'
  const isWaiting = state === 'waiting'
  const isError = state === 'error'

  // Custom uploaded image avatar
  if (spec?.mode === 'image' && spec.imageDataUrl) {
    return (
      <div
        style={{ width: size, height: size }}
        className={`relative inline-flex shrink-0 items-center justify-center rounded-xl ${className}`}
      >
        <img
          src={spec.imageDataUrl}
          alt="Bot Avatar"
          className={`h-full w-full rounded-xl object-cover ring-1 ${
            isThinking
              ? 'ring-indigo-400 animate-pulse'
              : isWorking
                ? 'ring-emerald-400'
                : isError
                  ? 'ring-rose-500'
                  : 'ring-[var(--border-subtle)]'
          }`}
        />
        {renderBadges(state, unread, showStatusDot)}
      </div>
    )
  }

  const geo: BotAvatarGeometricSpec =
    spec?.mode === 'geometric'
      ? spec
      : spec?.mode === 'image' && spec.fallback
        ? { mode: 'geometric', ...spec.fallback }
        : DEFAULT_GEO

  const fill = geo.palette.primary || '#00B39B'
  const needsDarkRim = isVeryDarkHex(fill)
  const tilt = typeof geo.tilt === 'number' ? geo.tilt : -6
  const { dx, dy } = getEyeCenterOffset(geo.shape)

  const motionClass = isWorking
    ? 'pibot-avatar-working'
    : isThinking
      ? 'pibot-avatar-thinking'
      : 'pibot-body-breathe'

  return (
    <div
      style={{ width: size, height: size }}
      className={`relative inline-flex shrink-0 items-center justify-center select-none ${className}`}
    >
      <svg
        viewBox="0 0 64 64"
        width={size}
        height={size}
        className="overflow-visible"
      >
        {/* Main flat geometric character silhouette */}
        <g className={motionClass}>
          <g transform={`rotate(${tilt} 32 32)`}>
            {renderFlatShape(geo.shape, fill, needsDarkRim)}

            {/* Pure crisp white eyes with organic blink / gaze motion */}
            <g transform={`translate(${dx}, ${dy})`}>
              <g
                className={
                  isThinking
                    ? 'pibot-eyes-thinking'
                    : state === 'idle'
                      ? 'pibot-eyes-blink'
                      : ''
                }
              >
                {renderMinimalEyes(geo.eyes)}
              </g>
            </g>

            {/* Optional ultra-minimal flat accessory */}
            {renderMinimalAccessory(geo.accessory)}
          </g>
        </g>

        {/* Thinking floating white/tinted dots */}
        {isThinking && (
          <g fill={needsDarkRim ? '#E5E7EB' : fill}>
            <circle cx="51" cy="14" r="2.2">
              <animate
                attributeName="opacity"
                values="0.25;1;0.25"
                dur="1.1s"
                begin="0s"
                repeatCount="indefinite"
              />
            </circle>
            <circle cx="57" cy="9" r="3">
              <animate
                attributeName="opacity"
                values="0.25;1;0.25"
                dur="1.1s"
                begin="0.3s"
                repeatCount="indefinite"
              />
            </circle>
          </g>
        )}

        {/* Waiting indicator */}
        {isWaiting && (
          <circle
            cx="54"
            cy="12"
            r="5"
            fill="#F59E0B"
            stroke="#FFFFFF"
            strokeWidth="1.8"
          />
        )}
      </svg>

      {renderBadges(state, unread, showStatusDot)}
    </div>
  )
}

function renderBadges(
  state: BotRuntimeState,
  unread: boolean,
  showStatusDot: boolean
) {
  return (
    <>
      {unread && (
        <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-rose-500 ring-2 ring-[var(--bg-sidebar)]" />
      )}
      {showStatusDot && !unread && state !== 'idle' && (
        <span
          className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--bg-sidebar)] ${
            state === 'working'
              ? 'bg-emerald-400 animate-pulse'
              : state === 'thinking'
                ? 'bg-indigo-400 animate-pulse'
                : state === 'waiting'
                  ? 'bg-amber-400'
                  : 'bg-rose-500'
          }`}
        />
      )}
    </>
  )
}

function renderFlatShape(
  shape: BotAvatarShape,
  fill: string,
  needsDarkRim: boolean
) {
  const rimProps = needsDarkRim
    ? { stroke: 'rgba(255,255,255,0.24)', strokeWidth: 1.8 }
    : {}

  switch (shape) {
    case 'orb':
      return <circle cx="32" cy="33" r="24" fill={fill} {...rimProps} />

    case 'cloud':
      return (
        <path
          d="M 32 10 C 41 10, 46 16, 46 23 C 53 24, 57 30, 56 38 C 55 46, 48 51, 41 50 C 38 53, 26 53, 23 50 C 16 51, 9 46, 8 38 C 7 30, 11 24, 18 23 C 18 16, 23 10, 32 10 Z"
          fill={fill}
          {...rimProps}
        />
      )

    case 'triangle':
      return (
        <path
          d="M 32 9 C 37 9, 41 16, 48 31 C 55 45, 56 52, 46 54 C 38 55, 26 55, 18 54 C 8 52, 9 45, 16 31 C 23 16, 27 9, 32 9 Z"
          fill={fill}
          {...rimProps}
        />
      )

    case 'droplet':
      return (
        <path
          d="M 30 11 Q 32 8 34 11 C 38 18, 52 28, 52 40 C 52 50, 43 56, 32 56 C 21 56, 12 50, 12 40 C 12 28, 26 18, 30 11 Z"
          fill={fill}
          {...rimProps}
        />
      )

    case 'capsule':
      return (
        <path
          d="M 16 14 C 24 10, 40 10, 48 14 C 53 17, 54 24, 53 33 C 52 43, 51 49, 46 52 C 38 55, 26 55, 18 52 C 13 49, 12 43, 11 33 C 10 24, 11 17, 16 14 Z"
          fill={fill}
          {...rimProps}
        />
      )

    case 'cat':
      return (
        <path
          d="M 14 25 L 17 10 C 17.5 8, 20 8, 22 10 L 28 17 C 30.5 16.5, 33.5 16.5, 36 17 L 42 10 C 44 8, 46.5 8, 47 10 L 50 25 C 53 30, 54 38, 51 45 C 48 51, 41 54, 32 54 C 23 54, 16 51, 13 45 C 10 38, 11 30, 14 25 Z"
          fill={fill}
          {...rimProps}
        />
      )

    case 'ghost':
      return (
        <path
          d="M 12 34 C 12 17, 20 10, 32 10 C 44 10, 52 17, 52 34 L 52 50 C 52 53, 48 54, 46 51 L 42 48 L 37 52 C 35 54, 33 54, 32 52 L 27 48 L 22 52 C 20 54, 17 53, 16 51 L 12 50 Z"
          fill={fill}
          {...rimProps}
        />
      )

    case 'hexagon':
      return (
        <path
          d="M 32 8 C 35 8, 38 9, 41 11 L 51 17 C 54 19, 56 22, 56 26 L 56 38 C 56 42, 54 45, 51 47 L 41 53 C 38 55, 35 56, 32 56 C 29 56, 26 55, 23 53 L 13 47 C 10 45, 8 42, 8 38 L 8 26 C 8 22, 10 19, 13 17 L 23 11 C 26 9, 29 8, 32 8 Z"
          fill={fill}
          {...rimProps}
        />
      )

    case 'squircle':
    default:
      return (
        <rect
          x="10"
          y="10"
          width="44"
          height="44"
          rx="16"
          fill={fill}
          {...rimProps}
        />
      )
  }
}

function renderMinimalEyes(eyes: BotAvatarEyes) {
  switch (eyes) {
    case 'slant':
      return (
        <g fill="#F8FAFC">
          <rect
            x="20"
            y="24"
            width="6"
            height="14.5"
            rx="3"
            transform="rotate(22 23 31)"
          />
          <rect
            x="36"
            y="24"
            width="6"
            height="14.5"
            rx="3"
            transform="rotate(-18 39 31)"
          />
        </g>
      )

    case 'dots':
      return (
        <g fill="#F8FAFC">
          <ellipse cx="24" cy="33" rx="5.2" ry="6.2" />
          <ellipse cx="38.5" cy="33.5" rx="6.2" ry="5.8" />
        </g>
      )

    case 'peek':
      return (
        <g fill="#F8FAFC">
          <ellipse cx="25.5" cy="34.5" rx="4.2" ry="5.2" />
          <ellipse cx="36" cy="31.5" rx="2.9" ry="3.4" />
        </g>
      )

    case 'wide':
      return (
        <g fill="#F8FAFC" transform="rotate(-14 32 32)">
          <rect x="20.5" y="21.5" width="7.8" height="19.5" rx="3.9" />
          <rect x="35.5" y="21.5" width="7.8" height="19.5" rx="3.9" />
        </g>
      )

    case 'happy':
      return (
        <g
          fill="none"
          stroke="#F8FAFC"
          strokeWidth="4.4"
          strokeLinecap="round"
        >
          <path d="M 19.5 34 Q 24 27 28.5 34" />
          <path d="M 35.5 34 Q 40 27 44.5 34" />
        </g>
      )

    case 'pixel':
      return (
        <g fill="#F8FAFC">
          <rect x="21" y="26" width="6.5" height="12" rx="1.5" />
          <rect x="36.5" y="26" width="6.5" height="12" rx="1.5" />
        </g>
      )

    case 'star':
      return (
        <g fill="#F8FAFC">
          <polygon points="24,25 26,30 31,30.5 27,34 28.2,39 24,36.2 19.8,39 21,34 17,30.5 22,30" />
          <polygon points="40,25 42,30 47,30.5 43,34 44.2,39 40,36.2 35.8,39 37,34 33,30.5 38,30" />
        </g>
      )

    case 'glasses':
      return (
        <g>
          <circle
            cx="24"
            cy="32"
            r="6.2"
            fill="none"
            stroke="#F8FAFC"
            strokeWidth="2.8"
          />
          <circle
            cx="40"
            cy="32"
            r="6.2"
            fill="none"
            stroke="#F8FAFC"
            strokeWidth="2.8"
          />
          <line
            x1="30.2"
            y1="32"
            x2="33.8"
            y2="32"
            stroke="#F8FAFC"
            strokeWidth="2.6"
          />
          <circle cx="24" cy="32" r="2.2" fill="#F8FAFC" />
          <circle cx="40" cy="32" r="2.2" fill="#F8FAFC" />
        </g>
      )

    case 'visor':
      return (
        <g fill="#F8FAFC">
          <rect x="19" y="28.5" width="26" height="7.5" rx="3.75" opacity="0.92" />
        </g>
      )

    case 'round':
    case 'pill':
    default:
      return (
        <g fill="#F8FAFC">
          <rect x="21.5" y="24.5" width="6.2" height="15" rx="3.1" />
          <rect x="35.5" y="24.5" width="6.2" height="15" rx="3.1" />
        </g>
      )
  }
}

function renderMinimalAccessory(accessory: BotAvatarAccessory) {
  switch (accessory) {
    case 'crown':
      return (
        <path
          d="M 22 10 L 24 3 L 28.5 7.5 L 32 2 L 35.5 7.5 L 40 3 L 42 10 Z"
          fill="#FBBF24"
          strokeLinejoin="round"
        />
      )
    case 'halo':
      return (
        <ellipse
          cx="32"
          cy="5"
          rx="11"
          ry="2.6"
          fill="none"
          stroke="#FDE047"
          strokeWidth="2.4"
        />
      )
    case 'sparkle':
      return (
        <path
          d="M 52 8 L 53.6 12 L 57.5 13.5 L 53.6 15 L 52 19 L 50.4 15 L 46.5 13.5 L 50.4 12 Z"
          fill="#FBBF24"
        />
      )
    case 'antenna':
      return (
        <g>
          <line
            x1="32"
            y1="10"
            x2="32"
            y2="4"
            stroke="#F8FAFC"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
          <circle cx="32" cy="3.5" r="3" fill="#FBBF24" />
        </g>
      )
    case 'headphones':
      return (
        <g>
          <path
            d="M 9 32 C 9 14, 19 6, 32 6 C 45 6, 55 14, 55 32"
            fill="none"
            stroke="#F8FAFC"
            strokeWidth="3"
            strokeLinecap="round"
          />
          <rect x="6.5" y="27" width="5" height="12" rx="2.5" fill="#F8FAFC" />
          <rect x="52.5" y="27" width="5" height="12" rx="2.5" fill="#F8FAFC" />
        </g>
      )
    case 'badge':
      return (
        <g transform="translate(45, 45)">
          <circle cx="6" cy="6" r="6" fill="#FBBF24" />
          <path
            d="M 3.5 6 L 5.2 7.8 L 8.8 4.2"
            fill="none"
            stroke="#111111"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      )
    case 'none':
    default:
      return null
  }
}
