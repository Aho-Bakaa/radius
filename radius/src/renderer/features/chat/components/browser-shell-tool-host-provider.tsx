/**
 * BrowserShellToolHostProvider — minimal `ToolHostContext` value for the
 * browser shell renderer.
 *
 * The browser shell has no native "open in editor" affordance and ships
 * without inspector-specific navigate/screenshot views. It wires the
 * permission approval flow:
 * `onPermissionReply` forwards the user's choice through the chat
 * preload bridge so each runner's permission router receives it.
 */

import * as React from 'react'
import { ExternalLink, Globe } from 'lucide-react'

// Subpath imports keep the renderer bundle scoped to the tools area; the
// chat-ui root barrel is reserved for cross-cutting starter symbols.
import { ToolHostProvider, type OpenInEditor, type RenderOpenInEditor, type ToolHostContextValue } from '@inspector/chat-ui/tools'
import type { BrowserToolTargetInfo } from '@inspector/chat-core/agent/browser-harness'
import { shimmerTextStyles } from '@inspector/chat-ui/styles'
import {
  buildRadiusCoreFileViewerPageUrl,
  parseFileViewerPageUrl,
} from '@shared/internal-pages/urls'
import type { BrowserShellRuntimeProvider } from '@shared/chat/contracts'
import {
  resolveChatFileNavigationTarget,
  resolveChatFileReference,
  resolveChatLinkNavigationTarget,
  type ChatLinkNavigationTarget,
} from '@shared/chat/link-navigation'
import { runtimeCatalogForProvider } from '../runtime/browser-shell-runtime-provider-data'
import { useInspectorScreenshotData } from '../host/use-inspector-screenshot-data'
import { useRenderableFavicon } from '@renderer/shared/hooks/use-renderable-favicon'
import { ComputerUseApplicationIcon } from './computer-use-application-icon'
import { preloadApplicationIcons } from './application-icon-cache'
import { createWorktreeLinkResolver } from './worktree-link-resolver'
import { resolveMarkdownImageSource } from './markdown-image-source'
import {
  faviconSourceForBrowserActivityTarget,
  type BrowserActivityFaviconTab,
} from './browser-activity-favicon'

// Resolve screenshots filed to disk at ingestion back to bytes on demand. Stable
// module-level object so the context value (and the hook reference Container
// calls) keep a constant identity across renders.
const BROWSER_SHELL_INSPECTOR_TOOL_RENDERERS: ToolHostContextValue['inspector'] = {
  useInspectorScreenshotData,
}

// Brand id from the harness runtime catalog (settings preferences snapshot).
// Module-level so the context value keeps a constant identity; the catalogs
// object is module state read lazily per call.
const brandForProvider: NonNullable<ToolHostContextValue['brandForProvider']> = (provider) =>
  runtimeCatalogForProvider(provider as BrowserShellRuntimeProvider | undefined)?.brand
const EMPTY_BROWSER_ACTIVITY_TABS: readonly BrowserActivityFaviconTab[] = []
// An http(s) href is never a local file reference or a file-viewer page, so
// markdown link hooks skip those parsers for the bulk of chat links.
const WEB_HREF_PATTERN = /^https?:/iu

function WebBrowserActivityFavicon({
  target,
  tabs,
  className,
}: {
  target: BrowserToolTargetInfo
  tabs: readonly BrowserActivityFaviconTab[]
  className?: string
}) {
  const rawFavicon = faviconSourceForBrowserActivityTarget(target, tabs)
  const { faviconSrc, faviconFailed, handleFaviconError } = useRenderableFavicon(
    rawFavicon,
  )
  // Opt-in diagnostics: set `globalThis.__radiusBrowserActivityFaviconDebug = true`
  // in the chat page console (or the host) to trace how each row's favicon
  // resolved. Internal pages are production Vite builds, so this cannot key
  // off import.meta.env.DEV.
  React.useEffect(() => {
    if (!(globalThis as { __radiusBrowserActivityFaviconDebug?: boolean }).__radiusBrowserActivityFaviconDebug) return
    console.info('[browser-activity-favicon]', JSON.stringify({
      target,
      tabs: tabs.map((tab) => ({
        tabId: tab.tabId,
        browserTabId: tab.browserTabId,
        url: tab.url,
        favicon: tab.favicon?.slice(0, 48),
      })),
      rawFavicon: rawFavicon?.slice(0, 96),
      faviconSrc: faviconSrc?.slice(0, 32),
      faviconFailed,
      hasBridge: typeof window.browserShell?.resolveTabSwitcherFavicon === 'function',
    }))
  }, [faviconFailed, faviconSrc, rawFavicon, tabs, target])
  if (!faviconSrc) {
    if (!rawFavicon || faviconFailed) {
      return (
        <Globe
          data-browser-activity-icon="fallback"
          className={className}
          strokeWidth={1.8}
        />
      )
    }
    return (
      <span
        aria-hidden="true"
        data-browser-activity-icon="loading"
        className={className}
      />
    )
  }
  return (
    <img
      src={faviconSrc}
      alt=""
      aria-hidden="true"
      className={`${className ?? ''} rounded-[2px]`}
      style={{ opacity: 1 }}
      onError={handleFaviconError}
    />
  )
}

function BrowserActivityFavicon({
  target,
  tabs,
  className,
}: {
  target: BrowserToolTargetInfo
  tabs: readonly BrowserActivityFaviconTab[]
  className?: string
}) {
  if (target.applicationId || target.applicationName) {
    return <ComputerUseApplicationIcon target={target} className={className} />
  }
  return <WebBrowserActivityFavicon target={target} tabs={tabs} className={className} />
}

import { useVisualizationHost } from './use-visualization-host'

interface BrowserShellToolHostProviderProps {
  conversationId?: string
  onVisualizationFollowUp?: (prompt: string) => void | Promise<unknown>
  isStreaming: boolean
  browserTabs?: readonly BrowserActivityFaviconTab[]
  workspacePath?: string
  onPlanReply?: ToolHostContextValue['onPlanReply']
  onOpenLink?: (target: ChatLinkNavigationTarget) => void | Promise<unknown>
  children: React.ReactNode
}

export function BrowserShellToolHostProvider({
  conversationId,
  onVisualizationFollowUp,
  isStreaming,
  browserTabs = EMPTY_BROWSER_ACTIVITY_TABS,
  workspacePath,
  onPlanReply,
  onOpenLink,
  children,
}: BrowserShellToolHostProviderProps) {
  const renderBrowserActivityIcon = React.useCallback<
    NonNullable<ToolHostContextValue['renderBrowserActivityIcon']>
  >(({ target, className }) => (
    <BrowserActivityFavicon target={target} tabs={browserTabs} className={className} />
  ), [browserTabs])
  const onPermissionReply = React.useCallback<
    NonNullable<ToolHostContextValue['onPermissionReply']>
  >((payload) => {
    return window.browserShell?.chatPermissionReply?.(payload)
      ?? Promise.resolve({
        ok: false as const,
        error: 'The Radius host is unavailable. Please try again.',
      })
  }, [])

  const openLinkHref = React.useCallback((href: string): boolean => {
    const target = resolveChatLinkNavigationTarget(href, { workspacePath })
    if (!target || !onOpenLink) return false
    void Promise.resolve(onOpenLink(target)).catch((error) => {
      console.error('[browser-shell] failed to open chat link', error)
    })
    return true
  }, [onOpenLink, workspacePath])

  const openInEditor = React.useCallback<OpenInEditor>((filePath, options) => {
    const projectPath = projectPathForFile(filePath, options?.workspacePath, workspacePath)
    const fileUrl = buildRadiusCoreFileViewerPageUrl({
      filePath,
      workspacePath: projectPath ?? undefined,
    })
    if (openLinkHref(fileUrl)) return
    if (!projectPath) return

    void window.browserShell?.projectGit?.openFile({
      projectPath,
      filePath,
    })
  }, [openLinkHref, workspacePath])

  const renderOpenInEditor = React.useCallback<RenderOpenInEditor>((filePath, options) => {
    const projectPath = projectPathForFile(filePath, options?.workspacePath, workspacePath)
    const className = options?.className ?? (
      options?.variant === 'button'
        ? 'inline-flex size-7 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/5 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-white/10 dark:hover:text-neutral-100'
        : 'truncate text-(--browser-chrome-icon) hover:text-(--chat-message-text)'
    )
    const label = options?.children ?? (
      options?.showLabel === false
        ? <ExternalLink className={options?.size === 'md' ? 'size-4' : 'size-3.5'} />
        : filePath
    )

    if (!projectPath && !onOpenLink) {
      return (
        <span className={className} title={filePath}>
          {label}
        </span>
      )
    }

    return (
      <button
        type="button"
        className={className}
        title={`Open ${filePath}`}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          void openInEditor(filePath, options)
        }}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {label}
      </button>
    )
  }, [onOpenLink, openInEditor, workspacePath])

  const normalizeMarkdownHref = React.useCallback((href: string) => {
    if (WEB_HREF_PATTERN.test(href)) return href
    return resolveChatFileNavigationTarget(href, { workspacePath })?.url ?? href
  }, [workspacePath])

  const resolveMarkdownImageSrc = React.useCallback((src: string) => {
    return resolveMarkdownImageSource(src, workspacePath, window.browserShell?.readTextFile)
  }, [workspacePath])

  const resolveIsWorktree = React.useMemo(
    () => createWorktreeLinkResolver(request => window.browserShell.readTextFile(request)),
    [],
  )
  const fileLinkFromMarkdownHref = React.useCallback<NonNullable<ToolHostContextValue['fileLinkFromMarkdownHref']>>((
    href,
    normalizedHref,
  ) => {
    const fileReference =
      (WEB_HREF_PATTERN.test(href)
        ? null
        : resolveChatFileReference(href, { workspacePath }) ?? parseFileViewerPageUrl(href)) ??
      (normalizedHref === href ? null : parseFileViewerPageUrl(normalizedHref))
    if (!fileReference) return null
    return {
      filePath: fileReference.filePath,
      line: fileReference.line,
      resolveIsWorktree,
    }
  }, [resolveIsWorktree, workspacePath])

  const openMarkdownFileHref = React.useCallback<NonNullable<ToolHostContextValue['openMarkdownFileHref']>>((href) => {
    return openLinkHref(href)
  }, [openLinkHref])

  const visualization = useVisualizationHost(conversationId, onVisualizationFollowUp, openLinkHref)

  const value = React.useMemo<ToolHostContextValue>(
    () => ({
      visualization,
      isGlobalStreaming: isStreaming,
      brandForProvider,
      shimmerStyle: shimmerTextStyles,
      pendingMcpToolCalls: [],
      approvalMode: 'run_everything',
      workspacePath,
      openInEditor,
      renderOpenInEditor,
      normalizeMarkdownHref,
      resolveMarkdownImageSrc,
      fileLinkFromMarkdownHref,
      openMarkdownFileHref,
      openLinkHref,
      renderBrowserActivityIcon,
      preloadBrowserActivityIcons: preloadApplicationIcons,
      onPermissionReply,
      onPlanReply,
      inspector: BROWSER_SHELL_INSPECTOR_TOOL_RENDERERS,
    }),
    [
      visualization,
      isStreaming,
      fileLinkFromMarkdownHref,
      openMarkdownFileHref,
      openLinkHref,
      onPermissionReply,
      normalizeMarkdownHref,
      resolveMarkdownImageSrc,
      onPlanReply,
      openInEditor,
      renderBrowserActivityIcon,
      renderOpenInEditor,
      workspacePath,
    ],
  )

  return <ToolHostProvider value={value}>{children}</ToolHostProvider>
}

function projectPathForFile(filePath: string, overrideWorkspacePath?: string, fallbackWorkspacePath?: string): string {
  const workspace = overrideWorkspacePath?.trim() || fallbackWorkspacePath?.trim() || ''
  return workspace || parentDirectoryForAbsolutePath(filePath)
}

function parentDirectoryForAbsolutePath(filePath: string): string {
  const trimmed = filePath.trim()
  if (!trimmed.startsWith('/')) return ''
  const lastSlash = trimmed.lastIndexOf('/')
  if (lastSlash <= 0) return '/'
  return trimmed.slice(0, lastSlash)
}
