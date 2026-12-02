import type { ReactNode } from 'react';

export type ViewId = 'queue' | 'scan' | 'cvs' | 'coach' | 'settings';

interface NavItem {
  id: ViewId;
  label: string;
  icon: ReactNode;
}

const iconProps = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

const ITEMS: NavItem[] = [
  {
    id: 'queue',
    label: 'Onay Kuyruğu',
    icon: (
      <svg {...iconProps}>
        <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
        <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
      </svg>
    ),
  },
  {
    id: 'scan',
    label: 'Tarama Başlat',
    icon: (
      <svg {...iconProps}>
        <circle cx="12" cy="12" r="8" />
        <line x1="12" y1="1.5" x2="12" y2="4.5" />
        <line x1="12" y1="19.5" x2="12" y2="22.5" />
        <line x1="1.5" y1="12" x2="4.5" y2="12" />
        <line x1="19.5" y1="12" x2="22.5" y2="12" />
        <circle cx="12" cy="12" r="1.5" />
      </svg>
    ),
  },
  {
    id: 'cvs',
    label: "CV'ler & Profil",
    icon: (
      <svg {...iconProps}>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="16" y1="13" x2="8" y2="13" />
        <line x1="16" y1="17" x2="8" y2="17" />
      </svg>
    ),
  },
  {
    id: 'coach',
    label: 'Mülakat & Gelişim',
    icon: (
      <svg {...iconProps}>
        <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
        <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
      </svg>
    ),
  },
  {
    id: 'settings',
    label: 'Promptlar & Ayarlar',
    icon: (
      <svg {...iconProps}>
        <line x1="21" y1="6" x2="12" y2="6" />
        <line x1="8" y1="6" x2="3" y2="6" />
        <line x1="21" y1="12" x2="14" y2="12" />
        <line x1="10" y1="12" x2="3" y2="12" />
        <line x1="21" y1="18" x2="16" y2="18" />
        <line x1="12" y1="18" x2="3" y2="18" />
        <line x1="10" y1="4" x2="10" y2="8" />
        <line x1="14" y1="10" x2="14" y2="14" />
        <line x1="16" y1="16" x2="16" y2="20" />
      </svg>
    ),
  },
];

interface NavRailProps {
  active: ViewId;
  onSelect: (view: ViewId) => void;
  pendingCount: number;
  formCount: number;
}

export function NavRail({ active, onSelect, pendingCount, formCount }: NavRailProps) {
  return (
    <nav className="nav" aria-label="Ana gezinme">
      {ITEMS.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`nav-item${active === item.id ? ' is-active' : ''}`}
          onClick={() => onSelect(item.id)}
        >
          {item.icon}
          <span className="nav-label">{item.label}</span>
          {item.id === 'queue' && (pendingCount > 0 || formCount > 0) && (
            <span className="nav-count">
              {pendingCount}
              {formCount > 0 && <span className="nav-count-form"> · {formCount}</span>}
            </span>
          )}
        </button>
      ))}
    </nav>
  );
}
