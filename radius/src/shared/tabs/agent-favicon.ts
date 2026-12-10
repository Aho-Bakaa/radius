import { BRAND_ICON_GLYPHS, type BrandIconName } from '@inspector/brand-icons/glyphs'

// Kept out of page-favicon.ts: that module is also loaded by plain Node build
// scripts, which cannot read the glyph table's named exports.

const LIGHT_THEME_MARK_COLOR = '#22201A'
const DARK_THEME_MARK_COLOR = '#FFFFFF'
// Claude's own colours: a white spark on the clay tile, in both themes.
const CLAUDE_TILE_COLOR = '#D97757'
const CLAUDE_SPARK_COLOR = '#FFFFFF'

function dataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/**
 * Wrecking ball: a chat tab wears its agent's mark, not the Radius logo.
 * Claude is its app tile (white spark on clay). Every other mark takes the
 * theme's foreground colour.
 */
export function getAgentBrandFaviconDataUri(
  icon: BrandIconName | null | undefined,
  theme?: 'dark' | 'light' | null,
): string | null {
  if (!icon) return null
  const paths = BRAND_ICON_GLYPHS[icon]?.paths
  if (!paths?.length) return null
  const marks = paths.map(path => `<path d="${path}"/>`).join('')
  if (icon === 'claude') {
    // The spark sits at 64% of the tile, centred.
    return dataUri(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24">`
      + `<rect width="24" height="24" rx="5.5" fill="${CLAUDE_TILE_COLOR}"/>`
      + `<g transform="translate(4.32 4.32) scale(0.64)" fill="${CLAUDE_SPARK_COLOR}">${marks}</g></svg>`)
  }
  const fill = theme === 'dark' ? DARK_THEME_MARK_COLOR : LIGHT_THEME_MARK_COLOR
  return dataUri(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="${fill}" fill-rule="evenodd">${marks}</svg>`)
}
