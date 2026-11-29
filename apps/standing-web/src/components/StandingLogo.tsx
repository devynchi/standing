import { COLOR_TOKENS } from "@/design/tokens";

interface StandingLogoProps {
  size?: number;
  className?: string;
}

export function StandingLogo({ size = 32, className }: StandingLogoProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 32 32"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <rect width="32" height="32" rx="8" fill={COLOR_TOKENS.inkPrimary} />
      <circle cx="16" cy="8.2" r="3.1" fill={COLOR_TOKENS.accentPrimary} />
      <path
        d="M11 16C11 13.8 12.8 13 16 13C19.2 13 21 13.8 21 16V18.4C21 19.3 20.4 19.9 19.6 19.9V24H17.2V19.6H14.8V24H12.4V19.9C11.6 19.9 11 19.3 11 18.4V16Z"
        fill={COLOR_TOKENS.inkInverse}
      />
      <rect x="7.5" y="25.2" width="17" height="2.2" rx="1.1" fill={COLOR_TOKENS.inkInverse} />
    </svg>
  );
}
