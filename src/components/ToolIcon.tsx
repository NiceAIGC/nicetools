import type { ReactNode } from "react";

interface ToolIconProps {
  id: string;
  size?: number;
  className?: string;
}

const ICONS: Record<string, ReactNode> = {
  "photo-watermark": (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <circle cx="8" cy="10" r="1.5" />
      <path d="m21 15-4.5-4.5L7 20M17 3v4M15 5h4" />
    </>
  ),
  "alarm-clock": (
    <>
      <circle cx="12" cy="13" r="7" />
      <path d="M12 9v4l2.5 1.5M5 5l2-2M19 5l-2-2M8 21h8" />
    </>
  ),
  "llm-connectivity": (
    <>
      <path d="M9 3v4M15 3v4M7 7h10v4a5 5 0 0 1-10 0V7ZM12 16v5M9 21h6" />
    </>
  ),
  "llm-cost": (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20v-2a5 5 0 0 1 5-5h2M15 11h6v9h-6zM17 14h2M17 17h2" />
    </>
  ),
  "prompt-cache-probe": (
    <>
      <path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3M8 15h8" />
    </>
  ),
  "json-value-extractor": (
    <>
      <path d="M8 4H6a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h2M16 4h2a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-2" />
    </>
  ),
  "text-delimiter": (
    <>
      <path d="M4 5h16M4 12h10M4 19h16M18 10l3 2-3 2" />
    </>
  ),
  "doc-scan": (
    <>
      <path d="M6 3h9l4 4v14H6zM14 3v5h5M8 12h9M8 16h6" />
    </>
  ),
  "business-card": (
    <>
      <rect x="2.5" y="5.5" width="19" height="13" rx="2" />
      <circle cx="8" cy="11" r="1.7" />
      <path d="M5.5 15.5c.5-1.5 4.5-1.5 5 0M13 10h6M13 14h4" />
    </>
  ),
  "llm-admission": (
    <>
      <path d="M12 3 4.5 6v6c0 4.6 3.1 7.7 7.5 9 4.4-1.3 7.5-4.4 7.5-9V6L12 3Z" />
      <path d="m8.5 12 2.3 2.3 4.7-5" />
    </>
  ),
  "cloud-notes": (
    <>
      <rect x="4" y="4" width="16" height="17" rx="2" />
      <path d="M8 9h8M8 13h8M8 17h5" />
    </>
  ),
  "svg-preview": (
    <>
      <path d="M5 19C5 11 19 13 19 5" />
      <circle cx="5" cy="19" r="2" />
      <circle cx="19" cy="5" r="2" />
      <path d="M3 19h6M15 5h6" />
    </>
  ),
  "two-factor": (
    <>
      <rect x="5" y="2.5" width="14" height="19" rx="3" />
      <path d="M9 7h6M9 11h6M9 15h3" />
      <circle cx="15.5" cy="16.5" r="1.5" />
    </>
  ),
  "data-masking": (
    <>
      <path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6Z" />
      <circle cx="12" cy="12" r="2.5" />
      <path d="m4 4 16 16" />
    </>
  ),
  "text-diff": (
    <>
      <rect x="3" y="4" width="7" height="16" rx="1.5" />
      <rect x="14" y="4" width="7" height="16" rx="1.5" />
      <path d="M5.5 9h2M5.5 13h2M16.5 9h2M16.5 13h2" />
    </>
  ),
  "js-encrypt": (
    <>
      <path d="M8 8 4 12l4 4M16 8l4 4-4 4M13.5 5l-3 14" />
    </>
  ),
  "perpetual-calendar": (
    <>
      <rect x="3" y="4" width="18" height="17" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18M8 14h2M14 14h2M8 17h2M14 17h2" />
    </>
  ),
};

const FALLBACK: ReactNode = (
  <>
    <rect x="4" y="4" width="16" height="16" rx="4" />
    <path d="M8 12h8M12 8v8" />
  </>
);

export default function ToolIcon({ id, size = 24, className }: ToolIconProps) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {ICONS[id] ?? FALLBACK}
    </svg>
  );
}
