// Crowdmark's logo, traced as seven rounded strokes and drawn in the current text colour so it
// sits with the Phosphor icons around it.
export function CrowdmarkIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="-22 -36 674 674"
      fill="none"
      stroke="currentColor"
      strokeWidth={55}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M191 61 305 175M37 202H200M145 296 30 410M172 401V562M266 455 381 569M372 428H534M399 68V230L600 33" />
    </svg>
  )
}
