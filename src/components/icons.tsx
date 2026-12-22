import type { JSX, ReactNode } from "react";

// Blender's own places in the navigation, drawn like barefoot-design's icons, which have none for a tank or mixing.
const Icon = ({ children }: { children: ReactNode }): JSX.Element => (
  <svg
    aria-hidden="true"
    className="bf-icon"
    fill="none"
    height="24"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth="1.75"
    viewBox="0 0 24 24"
    width="24"
  >
    {children}
  </svg>
);

export const TankIcon = (): JSX.Element => (
  <Icon>
    <path d="M10 3h4v3h-4z" />
    <path d="M7 10a4 4 0 0 1 4-4h2a4 4 0 0 1 4 4v11H7z" />
    <path d="M7 13h10M7 16.5h10" />
  </Icon>
);

export const TopOffIcon = (): JSX.Element => (
  <Icon>
    <path d="M5 10a3.5 3.5 0 0 1 7 0v11H5z" />
    <path d="M7.5 6.5V4h2v2.5" />
    <path d="M17.5 20V9M14.5 12l3-3 3 3" />
  </Icon>
);

export const MixIcon = (): JSX.Element => (
  <Icon>
    <circle cx="8" cy="8" r="4.5" />
    <circle cx="16" cy="8" r="4.5" />
    <circle cx="12" cy="15.5" r="4.5" />
  </Icon>
);

export const CalculatorIcon = (): JSX.Element => (
  <Icon>
    <rect x="5" y="3" width="14" height="18" rx="2" />
    <path d="M8.5 7h7M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16.5h.01M12 16.5h.01M15.5 16.5h.01" strokeWidth="2.25" />
  </Icon>
);
