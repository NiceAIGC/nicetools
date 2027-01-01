import type { ReactNode } from "react";

interface ToolIconProps {
  id: string;
  size?: number;
  className?: string;
}

const ICONS: Record<string, ReactNode> = {
  "photo-watermark": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#E0F2FE" />
      <rect x="4" y="5.5" width="16" height="12.5" rx="2.5" fill="#FFFFFF" stroke="#0284C7" strokeWidth="1.4" />
      <circle cx="8.5" cy="9.5" r="1.6" fill="#FBBF24" />
      <path d="M5.8 16.4 9.6 12.8l2.5 2.1 2.3-1.9 3 3.1Z" fill="#22C55E" />
      <circle cx="18" cy="18" r="3.2" fill="#F97316" />
      <path d="M16.5 18h3M18 16.5v3" stroke="#FFFFFF" strokeWidth="1.2" strokeLinecap="round" />
    </>
  ),
  "alarm-clock": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#FEF2F2" />
      <path d="m7 4.5-2.5 2M17 4.5l2.5 2" stroke="#F59E0B" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="12" cy="13" r="7" fill="#FB7185" stroke="#DC2626" strokeWidth="1.3" />
      <circle cx="12" cy="13" r="5" fill="#FFFFFF" />
      <path d="M12 9.5V13l2.4 1.5" fill="none" stroke="#1E293B" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8.5 21h7" stroke="#DC2626" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  "llm-connectivity": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#EEF2FF" />
      <path d="M12 12 7 7.5M12 12l5.5-3.5M12 12v5" stroke="#A5B4FC" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="12" cy="12" r="2.8" fill="#6366F1" />
      <circle cx="6.5" cy="7" r="2.1" fill="#06B6D4" />
      <circle cx="18" cy="8" r="2.1" fill="#F59E0B" />
      <circle cx="12" cy="18" r="2.1" fill="#22C55E" />
    </>
  ),
  "llm-cost": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#FFFBEB" />
      <circle cx="9.5" cy="11" r="6" fill="#F59E0B" stroke="#D97706" strokeWidth="1.2" />
      <circle cx="9.5" cy="11" r="4.2" fill="#FDE68A" />
      <path d="M9.5 7.7v6.6M11.6 9.3c-.6-.6-3.5-.8-3.5.8 0 1.8 3.4.8 3.4 2.7 0 1.5-2.6 1.5-3.4.7" fill="none" stroke="#92400E" strokeWidth="1.1" strokeLinecap="round" />
      <path d="M16.5 16v-4M18.5 16v-6" stroke="#14B8A6" strokeWidth="1.8" strokeLinecap="round" />
    </>
  ),
  "prompt-cache-probe": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#FFF7ED" />
      <path d="M9.5 4.5h5M10.5 4.5v5.2l-4 6.8a1.8 1.8 0 0 0 1.5 2.7h8a1.8 1.8 0 0 0 1.5-2.7l-4-6.8V4.5" fill="#FFFFFF" stroke="#F97316" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M8.2 14.5h7.6l-2.4 4H9.6Z" fill="#38BDF8" />
      <path d="M9.5 17.2h5.1l-.9 1.5H10Z" fill="#8B5CF6" />
      <circle cx="10.6" cy="16.1" r="0.9" fill="#BBF7D0" />
      <circle cx="13.4" cy="12.1" r="1" fill="#FBBF24" />
    </>
  ),
  "json-value-extractor": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#EFF6FF" />
      <path d="M8.6 5.2C6.8 5.2 7.1 7 7.1 8.2c0 1.5-.1 2.3-1.9 3.3 1.8 1 1.9 1.8 1.9 3.3 0 1.2-.3 3 1.5 3M15.4 5.2c1.8 0 1.5 1.8 1.5 3 0 1.5.1 2.3 1.9 3.3-1.8 1-1.9 1.8-1.9 3.3 0 1.2.3 3-1.5 3" fill="none" stroke="#2563EB" strokeWidth="1.7" strokeLinecap="round" />
      <path d="m12 8.2.9 2 2.1.2-1.6 1.4.5 2.1-1.9-1.2-1.9 1.2.5-2.1-1.6-1.4 2.1-.2Z" fill="#F59E0B" />
    </>
  ),
  "text-delimiter": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#ECFEFF" />
      <path d="M4.5 7h5M4.5 12h4M4.5 17h5" stroke="#0E7490" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M18.5 7h1M18.5 12h1M18.5 17h1" stroke="#0891B2" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M11 6.5c0 3 2 3 2 5.5s-2 2.5-2 5.5" fill="none" stroke="#F97316" strokeWidth="1.9" strokeLinecap="round" />
    </>
  ),
  "doc-scan": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#F0F9FF" />
      <path d="M7 4.5h7.5l3 3v11.5H7Z" fill="#FFFFFF" stroke="#3B82F6" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M14.5 4.5v3h3" fill="#BFDBFE" stroke="#3B82F6" strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M4.8 8V5.2h2.8M19.2 8V5.2h-2.8M4.8 16v2.8h2.8M19.2 16v2.8h-2.8" fill="none" stroke="#06B6D4" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M9 11.5h4.5M9 14.5h3.2" stroke="#22C55E" strokeWidth="1.4" strokeLinecap="round" />
    </>
  ),
  "business-card": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#F5F3FF" />
      <rect x="3.5" y="6" width="17" height="12" rx="2.2" fill="#FFFFFF" stroke="#7C3AED" strokeWidth="1.3" />
      <path d="M4.5 8.3h15" stroke="#F97316" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="8.7" cy="12.4" r="1.7" fill="#60A5FA" />
      <path d="M12.5 11.5h5M12.5 14.5h3.5" stroke="#8B5CF6" strokeWidth="1.3" strokeLinecap="round" />
    </>
  ),
  "llm-admission": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#ECFDF5" />
      <path d="M12 3.8 5.2 6.6v5.2c0 4.2 2.8 7.2 6.8 8.4 4-1.2 6.8-4.2 6.8-8.4V6.6Z" fill="#10B981" stroke="#059669" strokeWidth="1.2" strokeLinejoin="round" />
      <path d="m8.7 11.8 2.2 2.2 4.5-4.8" fill="none" stroke="#FEF3C7" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="17.8" cy="5.7" r="2" fill="#FBBF24" />
    </>
  ),
  "cloud-notes": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#F0F9FF" />
      <path d="M6.2 16.2a3.6 3.6 0 0 1 .3-7.1 4.6 4.6 0 0 1 8.8-1 3.8 3.8 0 0 1 2.4 7.2Z" fill="#38BDF8" />
      <rect x="10.2" y="10" width="9" height="9.5" rx="1.8" fill="#FDE68A" stroke="#F59E0B" strokeWidth="1.1" />
      <path d="M12.5 13h4.3M12.5 15.4h3.2" stroke="#B45309" strokeWidth="1.2" strokeLinecap="round" />
      <circle cx="10.2" cy="11.5" r="1.5" fill="#F97316" />
    </>
  ),
  "svg-preview": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#FAF5FF" />
      <path d="M5.2 18.3C5.2 11.5 18.8 13.2 18.8 5.7" fill="none" stroke="#A855F7" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M5.2 6.3h12M18.2 5.7v12" stroke="#E9D5FF" strokeWidth="1.2" strokeDasharray="2 2" strokeLinecap="round" />
      <rect x="3.7" y="16.8" width="3" height="3" rx="0.8" fill="#EC4899" />
      <circle cx="18.8" cy="5.7" r="1.7" fill="#06B6D4" />
      <circle cx="12" cy="12.3" r="1.3" fill="#FBBF24" />
    </>
  ),
  "two-factor": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#F0FDFA" />
      <rect x="6.5" y="4" width="9.5" height="16" rx="2.6" fill="#14B8A6" stroke="#0F766E" strokeWidth="1.2" />
      <rect x="8.1" y="6.3" width="6.3" height="10.2" rx="1.4" fill="#FFFFFF" />
      <path d="M9.7 8.2h1.2v1.2H9.7ZM11.8 8.2h1.2v1.2h-1.2ZM9.7 10.3h1.2v1.2H9.7ZM11.8 10.3h1.2v1.2h-1.2ZM10.8 14.2h1" fill="#0F766E" stroke="#0F766E" strokeWidth="0.8" strokeLinecap="round" />
      <circle cx="17.5" cy="16.5" r="2.6" fill="#F59E0B" />
      <path d="M16.3 16.5h2.4" stroke="#FFFFFF" strokeWidth="1.2" strokeLinecap="round" />
    </>
  ),
  "data-masking": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#F5F3FF" />
      <path d="M3.3 12s3.1-5.4 8.7-5.4 8.7 5.4 8.7 5.4-3.1 5.4-8.7 5.4S3.3 12 3.3 12Z" fill="#EDE9FE" stroke="#8B5CF6" strokeWidth="1.3" />
      <circle cx="12" cy="12" r="2.8" fill="#8B5CF6" />
      <circle cx="12" cy="12" r="1.1" fill="#DDD6FE" />
      <path d="m4.4 4.4 15.2 15.2" stroke="#EF4444" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  "text-diff": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#F8FAFC" />
      <rect x="4" y="5" width="6.8" height="14" rx="1.6" fill="#DCFCE7" stroke="#22C55E" strokeWidth="1.2" />
      <rect x="13.2" y="5" width="6.8" height="14" rx="1.6" fill="#FEE2E2" stroke="#EF4444" strokeWidth="1.2" />
      <path d="M5.8 8.5h3.1M5.8 11.5h2.4M15.2 8.5h3.1M15.2 11.5h3.1M15.2 14.5h2.4" stroke="#15803D" strokeWidth="1.1" strokeLinecap="round" />
      <path d="M15.2 14.5h2.4" stroke="#B91C1C" strokeWidth="1.1" strokeLinecap="round" />
    </>
  ),
  "js-encrypt": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#FEFCE8" />
      <rect x="4" y="4.5" width="11" height="11" rx="2" fill="#FACC15" stroke="#CA8A04" strokeWidth="1.2" />
      <text x="9.5" y="12" textAnchor="middle" fontSize="5.7" fontWeight="800" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace" fill="#713F12">JS</text>
      <rect x="13" y="12" width="7.2" height="6.8" rx="1.5" fill="#8B5CF6" />
      <path d="M14.7 12v-1.5a2 2 0 0 1 4 0V12" fill="none" stroke="#6D28D9" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="16.6" cy="15.2" r="0.8" fill="#FDE68A" />
    </>
  ),
  "perpetual-calendar": (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#FFF1F2" />
      <rect x="4" y="5.5" width="16" height="14.5" rx="2.4" fill="#FFFFFF" stroke="#E11D48" strokeWidth="1.3" />
      <path d="M4 9.4h16" stroke="#FB7185" strokeWidth="2" />
      <path d="M8 3.8v3M16 3.8v3" stroke="#F59E0B" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="8.2" cy="12.8" r="1.1" fill="#3B82F6" />
      <circle cx="12" cy="12.8" r="1.1" fill="#3B82F6" />
      <circle cx="15.8" cy="12.8" r="1.1" fill="#F43F5E" />
      <circle cx="8.2" cy="16.4" r="1.1" fill="#3B82F6" />
      <circle cx="12" cy="16.4" r="1.1" fill="#F59E0B" />
      <circle cx="15.8" cy="16.4" r="1.1" fill="#3B82F6" />
    </>
  ),
  weather: (
    <>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#E0F2FE" />
      <circle cx="8.2" cy="8.4" r="3.2" fill="#FBBF24" stroke="#F59E0B" strokeWidth="1" />
      <path d="M8.2 3.3v1.2M3.4 8.4h1.2M4.9 5.1l.9.9M11.4 5.1l-.9.9" stroke="#F59E0B" strokeWidth="1.2" strokeLinecap="round" />
      <path d="M7.4 16.8h10.1a3 3 0 0 0 .4-6 5 5 0 0 0-9.4-1.6 3.8 3.8 0 0 0-1.1 7.6Z" fill="#FFFFFF" stroke="#0EA5E9" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M9.4 19.2 8.6 21M13 19.2 12.2 21M16.6 19.2 15.8 21" stroke="#2563EB" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="18.8" cy="18.8" r="1.5" fill="#38BDF8" />
    </>
  ),
};

const FALLBACK: ReactNode = (
  <>
    <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#F1F5F9" />
    <rect x="4" y="4" width="7" height="7" rx="2" fill="#3B82F6" />
    <rect x="13" y="4" width="7" height="7" rx="2" fill="#F59E0B" />
    <rect x="4" y="13" width="7" height="7" rx="2" fill="#22C55E" />
    <rect x="13" y="13" width="7" height="7" rx="2" fill="#EC4899" />
    <path d="M12 7v10M7 12h10" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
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
      className={className}
    >
      {ICONS[id] ?? FALLBACK}
    </svg>
  );
}
