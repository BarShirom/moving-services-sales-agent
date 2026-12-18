const paths = {
  truck: (
    <>
      <path d="M4 21V9a2 2 0 0 1 2-2h13v14H11m8-10h5l4 6v4h-1m-8 0h2M2 12h8M1 16h6" />
      <circle cx="8" cy="22" r="3" />
      <circle cx="24" cy="22" r="3" />
    </>
  ),
  shop: (
    <>
      <path d="M4 12v8h16v-8M3 9l2-6h14l2 6m-18 0a3 3 0 1 0 6 0m0 0a3 3 0 1 0 6 0m0 0a3 3 0 1 0 6 0M9 9l1-6m5 6-1-6M10 20v-5h4v5" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="7" r="4" />
      <path d="M4 21v-2c0-3.5 3.5-5.5 8-5.5s8 2 8 5.5v2" />
    </>
  ),
  restart: (
    <>
      <path d="M3 4v6h6M3 10a9 9 0 1 1 1 7" />
    </>
  ),
  send: (
    <>
      <path d="M21 3 3 12l18 9-3-9zM18 12H4" fill="none" />
    </>
  ),
  spark: (
    <>
      <path d="M10 4Q9.5 12 2 13q7.5.5 8 9 1-8 8-9-7-1-8-9Z" fill="currentColor" strokeWidth=".8" />
      <path d="m18.5 2 .9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9Z" fill="currentColor" strokeWidth=".8" />
    </>
  ),
  check: (
    <>
      <path d="m5 12 4 4L19 6" />
    </>
  ),
  tick: (
    <>
      <path d="m2 12 5 5 9-10M10 15l2 2L22 7" />
    </>
  ),
  end: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
  x: (
    <>
      <path d="M6 6l12 12M6 18 18 6" />
    </>
  ),
  dot: (
    <>
      <circle cx="12" cy="12" r="6" />
      <circle cx="12" cy="12" r="2.5" fill="currentColor" />
    </>
  ),
  pin: (
    <>
      <path d="M19.5 10c0 6-7.5 12-7.5 12S4.5 16 4.5 10a7.5 7.5 0 0 1 15 0Z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
  date: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M7 3v4m10-4v4M3 10h18" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5m0-9v.5" />
    </>
  ),
  box: <path d="m3 7 9-4 9 4v10l-9 4-9-4ZM3 7l9 4 9-4M12 11v10M7 5l10 4v5" />,
};

export function Icon({ name, className = '' }: { name: keyof typeof paths; className?: string }) {
  return (
    <svg className={'icon ' + className} viewBox={name === 'truck' ? '0 0 32 32' : '0 0 24 24'} aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

export function AgentIcon() {
  return (
    <span className="botIcon">
      <Icon name="spark" />
    </span>
  );
}

const illustrations = {
  refrigerator: (
    <>
      <rect x="21" y="4" width="27" height="46" rx="4" fill="#8fb4c9" />
      <rect x="18" y="4" width="25" height="46" rx="3" fill="#dcecf4" />
      <path d="M18 20h30M23 11v5m0 9v7M22 50v2m19-2v2" />
      <path d="M30 9h8" stroke="#93afbf" />
    </>
  ),
  dresser: (
    <>
      <path fill="#be8155" d="m15 18 10-6h29v32l-9 5V18Z" />
      <path fill="#fed398" d="m15 18 9-6h30l-9 6Z" />
      <rect fill="#f3bb7a" x="12" y="18" width="34" height="30" rx="2" />
      <path d="M12 28h34M12 38h34m-30 10v4m26-4v4M27 23h4m-4 10h4m-4 10h4" />
    </>
  ),
  box: (
    <>
      <path fill="#f8ce8b" d="M10 28h22v21H10zM32 28h23v21H32zM21 7h23v21H21z" />
      <path fill="#d3a36b" d="M55 28l5-3v20l-5 4zm-11 0V7l4-3v21z" />
      <path fill="#ffe6b6" d="M10 28l6-3h5v3zm34 0 4-3h12l-5 3zM21 7l5-3h22l-4 3Z" />
      <path fill="#fff3d7" strokeWidth="1.2" d="M18 28h6v8h-6zm22 0h6v8h-6zM29 7h6v8h-6z" />
      <path d="M14 44h5m18 0h5m-17-21h5" />
    </>
  ),
};

export function ItemIcon({ type }: { type: string | null }) {
  if (type !== 'refrigerator' && type !== 'dresser' && type !== 'box') return <Icon name="box" />;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 68 56"
      fill="none"
      stroke="#344f55"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.65"
    >
      <ellipse cx="34" cy="50" rx="28" ry="4" fill="#edf1f5" stroke="none" />
      {illustrations[type]}
    </svg>
  );
}
