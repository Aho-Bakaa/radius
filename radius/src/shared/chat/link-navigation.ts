import {
  buildRadiusCoreFileViewerPageUrl,
  isBrowserRenderedLocalFilePath,
  parseLocalFileReferenceUrl,
  resolveInternalPageAlias,
  shouldRenderLocalFileUrl,
  type FileViewerPageUrlPayload,
} from '../internal-pages/urls'
import { parseRadiusCoreSurfaceUrl } from '../radius-core-surfaces'

export type ChatLinkNavigationKind = 'web' | 'internal-split'

export interface ChatLinkNavigationTarget {
  kind: ChatLinkNavigationKind
  url: string
}

function resolveChatFileLink(
  rawHref: string,
  workspacePath: string | undefined,
): { reference: FileViewerPageUrlPayload; fileUrl: URL | null } | null {
  const href = rawHref.trim()
  if (!href || href.startsWith('#') || href.startsWith('?')) return null
  const anchor = /#L(\d+)(?:C(\d+))?(?:-L\d+)?$/u.exec(href)
  const pathHref = anchor ? href.slice(0, anchor.index) : href

  let resolvedHref = pathHref
  let reference = parseLocalFileReferenceUrl(pathHref)
  if (pathHref.startsWith('/')) {
    // Treat queries and fragments on HTML paths like their file: URL equivalents.
    const absoluteFileHref = `file://${pathHref}`
    const absoluteReference = parseLocalFileReferenceUrl(absoluteFileHref)
    if (absoluteReference && isBrowserRenderedLocalFilePath(absoluteReference.filePath)) {
      resolvedHref = absoluteFileHref
      reference = absoluteReference
    }
  }
  if (!reference) {
    const root = workspacePath?.trim()
    if (!root?.startsWith('/')) return null
    const hasScheme = /^[a-z][a-z\d+.-]*:/iu.test(pathHref)
    const isFilenameWithLocation = /^[^/?#:]+\.[^/?#:]+:\d+(?::\d+)?$/u.test(pathHref)
    if (hasScheme && !isFilenameWithLocation) return null
    const base = new URL('file:///')
    base.pathname = `${root.replace(/\/+$/u, '').split('/').map(encodeURIComponent).join('/')}/`
    resolvedHref = new URL(`./${pathHref}`, base).href
    reference = parseLocalFileReferenceUrl(resolvedHref)
    if (!reference) return null
  }
  if (anchor) {
    const line = Number(anchor[1])
    const column = Number(anchor[2])
    reference.line ??= Number.isSafeInteger(line) && line > 0 ? line : null
    reference.column ??= Number.isSafeInteger(column) && column > 0 ? column : null
  }
  return { reference, fileUrl: /^file:/iu.test(resolvedHref) ? new URL(resolvedHref) : null }
}

export function resolveChatFileReference(
  rawHref: string,
  options: { workspacePath?: string } = {},
): FileViewerPageUrlPayload | null {
  return resolveChatFileLink(rawHref, options.workspacePath)?.reference ?? null
}

export function resolveChatFileNavigationTarget(
  rawHref: string,
  options: { workspacePath?: string } = {},
): ChatLinkNavigationTarget | null {
  const link = resolveChatFileLink(rawHref, options.workspacePath)
  if (!link) return null
  const { reference, fileUrl } = link
  if (fileUrl && shouldRenderLocalFileUrl(fileUrl, reference)) {
    return { kind: 'web', url: fileUrl.href }
  }
  return {
    kind: 'internal-split',
    url: buildRadiusCoreFileViewerPageUrl({
      ...reference,
      workspacePath: reference.workspacePath ?? options.workspacePath,
    }),
  }
}

export function resolveChatLinkNavigationTarget(
  rawHref: string,
  options: { workspacePath?: string } = {},
): ChatLinkNavigationTarget | null {
  const href = rawHref.trim()
  if (!href || href.startsWith('#')) return null

  const fileTarget = resolveChatFileNavigationTarget(href, options)
  if (fileTarget) return fileTarget

  const normalizedUrl = resolveInternalPageAlias(href)
  try {
    const url = new URL(normalizedUrl)
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return { kind: 'web', url: url.href }
    }
    if (
      url.protocol === 'radius:' ||
      url.protocol === 'chrome:' ||
      url.protocol === 'about:' ||
      parseRadiusCoreSurfaceUrl(normalizedUrl)
    ) {
      return { kind: 'internal-split', url: normalizedUrl }
    }
  } catch {
    return null
  }

  return null
}
