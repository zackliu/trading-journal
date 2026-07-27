/**
 * Appearance = machine-local UI preference. It chooses only HOW the derived browse highlight is
 * painted; it is never journal data, never part of a tag / query / saved view, and never persisted
 * into the journal database or a canvas. It lives beside the data-folder pointer in `config.json`.
 */

/** How the brief browse highlight is drawn around the annotations carrying the browsed tag. */
export const HIGHLIGHT_STYLES = ['pulse', 'focus', 'trace', 'halo'] as const;
export type HighlightStyle = (typeof HIGHLIGHT_STYLES)[number];

/** The highlight ink. A curated set so the halo always reads against a chart screenshot. */
export const HIGHLIGHT_ACCENTS = ['azure', 'amber', 'teal', 'violet', 'rose'] as const;
export type HighlightAccent = (typeof HIGHLIGHT_ACCENTS)[number];

export interface AppearanceSettings {
  highlightStyle: HighlightStyle;
  highlightAccent: HighlightAccent;
}

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  highlightStyle: 'pulse',
  highlightAccent: 'azure',
};

export function isHighlightStyle(value: unknown): value is HighlightStyle {
  return typeof value === 'string' && (HIGHLIGHT_STYLES as readonly string[]).includes(value);
}

export function isHighlightAccent(value: unknown): value is HighlightAccent {
  return typeof value === 'string' && (HIGHLIGHT_ACCENTS as readonly string[]).includes(value);
}
