/**
 * Bande décorative de la barre latérale : motifs géométriques originaux
 * (losanges, chevrons, points), dans l'esprit des tissus maliens.
 */
export function Bogolan({ className }: { className?: string }) {
  return (
    <svg className={className} aria-hidden="true" focusable="false" preserveAspectRatio="xMidYMin slice" viewBox="0 0 96 480">
      <defs>
        <pattern id="bg-motif" width="48" height="96" patternUnits="userSpaceOnUse">
          <path d="M24 6 L42 24 L24 42 L6 24 Z" fill="none" stroke="#B9832B" strokeWidth="2.5" />
          <circle cx="24" cy="24" r="3.5" fill="#F5F7FA" />
          <path d="M0 58 L12 50 L24 58 L36 50 L48 58" fill="none" stroke="#F5F7FA" strokeOpacity="0.55" strokeWidth="2" />
          <path d="M0 70 L12 62 L24 70 L36 62 L48 70" fill="none" stroke="#F5F7FA" strokeOpacity="0.55" strokeWidth="2" />
          <circle cx="8" cy="84" r="2" fill="#B9832B" />
          <circle cx="24" cy="84" r="2" fill="#B9832B" />
          <circle cx="40" cy="84" r="2" fill="#B9832B" />
        </pattern>
      </defs>
      <rect width="96" height="480" fill="url(#bg-motif)" />
    </svg>
  );
}
