export type PageAddressBarDisplayMetadata = {
  displayPathLabel: string
  displayPathLabelTrailingSlash?: boolean
}

const RELEASE_MANAGER_PATHS = new Set([
  '/admin',
  '/admin/',
  '/admin/projects',
  '/admin/projects/',
  '/admin/desktop-updates',
  '/admin/desktop-updates/',
])

const PAGE_TITLE_PROTOCOLS = new Set(['http:', 'https:'])
const IGNORED_PAGE_TITLE_LABELS = new Set(['new tab', 'untitled', 'about:blank'])

function isReleaseManagerHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase()
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '0.0.0.0' ||
    normalized === '::1' ||
    normalized.endsWith('.localhost') ||
    normalized === 'radius.computer' ||
    normalized === 'www.radius.computer' ||
    normalized === 'radiusbrowser.com' ||
    normalized === 'www.radiusbrowser.com' ||
    normalized === 'release-kit.dev'
  )
}

function normalizeHostForComparison(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^www\./, '')
}

function normalizePageTitleLabel(rawTitle: string | undefined | null, url: URL): string | null {
  const title = rawTitle?.trim().replace(/\s+/g, ' ').replace(/\s+\|\s+/g, ' ')
  if (!title) return null

  const normalizedTitle = title.toLowerCase()
  if (IGNORED_PAGE_TITLE_LABELS.has(normalizedTitle)) return null

  const comparisonLabels = new Set([
    url.href.toLowerCase(),
    url.origin.toLowerCase(),
    url.hostname.toLowerCase(),
    normalizeHostForComparison(url.hostname),
  ])
  return comparisonLabels.has(normalizedTitle) ? null : title
}

export function derivePageAddressBarDisplayMetadata(
  rawUrl: string | undefined | null,
  pageTitle?: string | null,
): PageAddressBarDisplayMetadata | null {
  if (!rawUrl) return null

  try {
    const url = new URL(rawUrl)
    if (isReleaseManagerHost(url.hostname) && RELEASE_MANAGER_PATHS.has(url.pathname)) {
      return {
        displayPathLabel: 'ReleaseKit',
        displayPathLabelTrailingSlash: true,
      }
    }

    if (!PAGE_TITLE_PROTOCOLS.has(url.protocol)) return null

    const displayPathLabel = normalizePageTitleLabel(pageTitle, url)
    return displayPathLabel ? { displayPathLabel } : null
  } catch {
    return null
  }
}
