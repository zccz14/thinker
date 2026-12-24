import React from 'react';

export function ThinkerLogo({ className = 'h-7 w-7' }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-label="Thinker"
    >
      <rect width="64" height="64" rx="14" className="fill-[var(--primary)]" />
      {/* Abstract Thinker: bowed geometric head, contemplative chin-propping arm, grounded seated pedestal */}
      <circle cx="35" cy="19" r="6.5" className="fill-[var(--primary-foreground)]" />
      <path
        d="M22 46C22 36 27 29.5 34.5 29.5H39.5C43 29.5 45.5 32 45.5 35.5C45.5 38.5 43.2 40.8 40 41.2L31.5 42.2V46H46V51H18V46H22Z"
        className="fill-[var(--primary-foreground)]"
      />
      <path
        d="M29.5 29.5L35 25.5"
        className="stroke-[var(--primary)]"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <circle cx="24" cy="24" r="2.2" className="fill-[var(--muted-foreground)]" />
    </svg>
  );
}
