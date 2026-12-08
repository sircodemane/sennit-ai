/** Three strands braided: two curves over a straight middle line. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true" fill="none" strokeWidth="2.6" strokeLinecap="round">
      <path d="M3 14 H25" stroke="var(--text-2)" opacity="0.35" />
      <path d="M3 9 C9 9, 9 19, 14 19 S19 9, 25 9" stroke="var(--accent)" />
      <path d="M3 19 C9 19, 9 9, 14 9 S19 19, 25 19" stroke="var(--text-2)" opacity="0.7" />
    </svg>
  )
}
