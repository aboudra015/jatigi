export interface UIMotionOptions {
  /** Zone observée (document par défaut). */
  root?: ParentNode;
  /** Curseur personnalisé (souris uniquement). Défaut : false. */
  cursor?: boolean;
  /** Défilement doux des ancres. Défaut : true. */
  smoothScroll?: boolean;
  /** Bouton retour en haut ; false ou absent pour ne pas l'afficher. */
  backToTop?: false | { label?: string; threshold?: number };
  /** Part visible d'un élément avant son apparition (0–1). Défaut : 0.12. */
  revealThreshold?: number;
}

/** Active les 10 micro-interactions et renvoie une fonction de nettoyage. */
export function initUIMotion(options?: UIMotionOptions): () => void;
