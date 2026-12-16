interface FeishuIconProps {
  className?: string
}

/**
 * Official-style Feishu / Lark geometric wing mark.
 */
export function FeishuIcon({ className = 'h-4 w-4' }: FeishuIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M5.1 3.35C4.55 3.12 3.96 3.56 4.02 4.15L4.98 13.52C5.04 14.08 5.42 14.55 5.95 14.72L11.6 16.52L5.1 3.35Z"
        fill="#00D6B9"
      />
      <path
        d="M5.1 3.35L14.2 11.45L20.38 8.78C20.9 8.55 20.92 7.82 20.42 7.56L5.72 3.32C5.51 3.26 5.29 3.27 5.1 3.35Z"
        fill="#3370FF"
      />
      <path
        d="M20.38 8.78L11.6 16.52L5.95 14.72C5.38 14.54 4.88 15.16 5.24 15.65L8.72 20.38C9.04 20.82 9.68 20.86 10.05 20.46L20.66 9.52C20.96 9.21 20.78 8.61 20.38 8.78Z"
        fill="#1456F0"
      />
    </svg>
  )
}
