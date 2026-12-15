import { useId } from 'react'

interface PiLogoProps {
  className?: string
  variant?: 'solid' | 'subtle-gradient'
}

/**
 * Official Pi (pi.dev / @earendil-works/pi-coding-agent) geometric mark.
 */
export function PiLogo({
  className = 'h-14 w-14',
  variant = 'solid'
}: PiLogoProps) {
  const gradientId = useId()
  const fill =
    variant === 'subtle-gradient' ? `url(#${gradientId})` : 'currentColor'

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="165.29 165.29 469.43 469.43"
      className={className}
      aria-hidden="true"
    >
      {variant === 'subtle-gradient' && (
        <defs>
          <linearGradient
            id={gradientId}
            gradientUnits="userSpaceOnUse"
            x1="400"
            y1="165.29"
            x2="400"
            y2="634.72"
          >
            <stop
              offset="0%"
              stopColor="var(--text-primary)"
              stopOpacity="0.28"
            />
            <stop
              offset="100%"
              stopColor="var(--text-primary)"
              stopOpacity="0.09"
            />
          </linearGradient>
        </defs>
      )}
      <path
        fill={fill}
        fillRule="evenodd"
        d="M165.29 165.29H517.36V400H400V517.36H282.65V634.72H165.29ZM282.65 282.65V400H400V282.65Z"
      />
      <path fill={fill} d="M517.36 400H634.72V634.72H517.36Z" />
    </svg>
  )
}
