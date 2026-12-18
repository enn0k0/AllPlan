import { ReactNode } from 'react';

/** Schlichte Strich-Symbole (24er-Raster, currentColor) für Kopfzeile und Sheets. */
function Svg({ size = 22, children }: { size?: number; children: ReactNode }) {
  return (
    <svg className="ic" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">{children}</svg>
  );
}

export const GearIcon = () => (
  <Svg>
    <path d="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.54 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.65 8.86a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51.97Z" />
  </Svg>
);

/** Verwalten: Liste mit Häkchen */
export const ManageIcon = () => (
  <Svg>
    <path d="m3.5 6.5 1.6 1.6 2.9-3.1" />
    <path d="m3.5 13.5 1.6 1.6 2.9-3.1" />
    <path d="M11 7h9.5M11 14h9.5M11 20h9.5" />
    <circle cx="5.6" cy="20" r="1" />
  </Svg>
);

export const PlusIcon = () => (
  <Svg><path d="M12 5v14M5 12h14" /></Svg>
);

export const UndoIcon = () => (
  <Svg>
    <path d="M9 14 4 9l5-5" />
    <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
  </Svg>
);

export const CloseIcon = () => (
  <Svg><path d="M6 6l12 12M18 6 6 18" /></Svg>
);

export const ChevronLeft = () => (
  <Svg size={20}><path d="m15 18-6-6 6-6" /></Svg>
);

export const ChevronRight = () => (
  <Svg size={20}><path d="m9 18 6-6-6-6" /></Svg>
);

/** Projekte: Board mit drei Spalten */
export const ProjectsIcon = () => (
  <Svg>
    <rect x="3.5" y="4" width="17" height="16" rx="2.5" />
    <path d="M9.2 4v16M14.8 4v16" />
    <path d="M5.6 7.5h1.6M11.2 7.5h1.6M16.8 7.5h1.6M5.6 10.5h1.6M11.2 10.5h1.6" />
  </Svg>
);

/** Fokuszeit: Zielscheibe */
export const FocusIcon = () => (
  <Svg>
    <circle cx="12" cy="12" r="8.5" />
    <circle cx="12" cy="12" r="4.5" />
    <circle cx="12" cy="12" r="1" />
  </Svg>
);

/** Neu planen: zwei Pfeile im Kreis */
export const ReplanIcon = () => (
  <Svg size={20}>
    <path d="M20 11a8 8 0 0 0-14.6-4.5L4 8" />
    <path d="M4 3.5V8h4.5" />
    <path d="M4 13a8 8 0 0 0 14.6 4.5L20 16" />
    <path d="M20 20.5V16h-4.5" />
  </Svg>
);
