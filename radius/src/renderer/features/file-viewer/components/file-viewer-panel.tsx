import * as React from 'react'
import { flushSync } from 'react-dom'
import { Virtualizer } from '@pierre/diffs'
import { Editor, type EditorFactory } from '@pierre/diffs/edit'
import { EditProvider, File as PierreFile, VirtualizerContext, WorkerPoolContextProvider, type FileEditChangeHandler } from '@pierre/diffs/react'
import { useFileViewerEditing } from '../use-file-viewer-editing'
import { InternalPageLoading } from '@renderer/internal-pages/shared/internal-page-loading'
import { FileViewerEditBar } from './file-viewer-edit-bar'
import { FileViewerMarkdown } from './file-viewer-markdown'
import './file-viewer-markdown.css'
import DiffsWorkerUrl from '../../project-git/project-git-diffs-worker.ts?worker&url'
import {
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Eye,
  FileText,
  FolderOpen,
  MoreHorizontal,
  WrapText,
} from 'lucide-react'

import { useColResizeCursor } from '@renderer/shared/hooks/use-col-resize-cursor'
import { useDragHandle } from '@renderer/shared/hooks/use-drag-handle'
import { useLatestRef } from '@renderer/shared/hooks/use-latest-ref'
import { getFilePageFaviconDataUri } from '@renderer/features/tabs/lib/chat-page-favicon'
import { useProjectGitPreferredEditorPreference } from '@renderer/features/project-git/diff/hooks/use-project-git-preferred-editor'
import {
  BROWSER_SHELL_LIST_WORKSPACE_FILES_MAX_FILES,
  BROWSER_SHELL_READ_TEXT_FILE_MAX_BYTES,
  type BrowserShellListWorkspaceFilesResponse,
  type BrowserShellWorkspaceFileEntry,
  type BrowserShellReadTextFileResponse,
} from '@shared/files/contracts'
import {
  parseFileViewerPageUrl,
  type FileViewerPageUrlPayload,
} from '@shared/internal-pages/urls'
import {
  PROJECT_GIT_OPEN_FILE_APP_OPTIONS,
  type ProjectGitOpenFileExternalApp,
} from '@shared/project-git/contracts'
import { ProjectGitDiffFileTree } from '@renderer/features/project-git/diff/components/project-git-diff-file-tree'
import { DIFF_STYLE, DIFF_THEME } from '@renderer/features/project-git/diff/lib/project-git-diff-rendering'
import type { FileEntry } from '@renderer/features/project-git/diff/lib/project-git-diff-panel-types'
import { commitFileViewerNavigation, createFileViewerHistory } from '../lib/file-viewer-navigation'
import { connectFileViewerFocus, focusFileViewerEditor } from '../lib/file-viewer-focus'

const FileViewerMarkdownEditor = React.lazy(() => import('./file-viewer-markdown-editor'))

type FileViewerWindow = Window & {
  chrome?: {
    corona?: {
      fs?: {
        read?: (request: { path: string; maxBytes?: number }) => Promise<unknown>
        list?: (request: { rootPath: string; selectedPath?: string | null; maxFiles?: number }) => Promise<unknown>
      }
    }
  }
}

type FileViewerTreeFileEntry = FileEntry & {
  absolutePath: string
}

interface FileViewerPanelProps {
  payload: FileViewerPageUrlPayload
}

type BrowserShellTextFileResponse = Extract<
  BrowserShellReadTextFileResponse,
  { success: true; previewKind: 'text' }
>

type BrowserShellMediaFileResponse = Extract<
  BrowserShellReadTextFileResponse,
  { success: true; previewKind: 'image' | 'pdf' | 'video' }
>

function isTextFileResponse(
  response: BrowserShellReadTextFileResponse | null,
): response is BrowserShellTextFileResponse {
  return response?.success === true && response.previewKind === 'text'
}

function isMediaFileResponse(
  response: BrowserShellReadTextFileResponse | null,
): response is BrowserShellMediaFileResponse {
  return response?.success === true && response.previewKind !== 'text'
}

const FILE_VIEWER_SCROLLER_STYLE = {
  scrollbarColor: 'rgba(115, 115, 115, 0.35) transparent',
} as React.CSSProperties

const FILE_VIEWER_SCROLLER_CLASS_NAME = [
  'browser-shell-diff-scroller h-full min-h-0 min-w-0 overflow-x-hidden overflow-y-auto',
  'border-t border-[var(--window-c-separator,#e5e5e5)]',
  '[scrollbar-width:thin]',
  '[&::-webkit-scrollbar]:h-2',
  '[&::-webkit-scrollbar]:w-2',
  '[&::-webkit-scrollbar-track]:bg-transparent',
  '[&::-webkit-scrollbar-thumb]:rounded-full',
  '[&::-webkit-scrollbar-thumb]:border-2',
  '[&::-webkit-scrollbar-thumb]:border-solid',
  '[&::-webkit-scrollbar-thumb]:border-transparent',
  '[&::-webkit-scrollbar-thumb]:bg-neutral-500/35',
  '[&::-webkit-scrollbar-thumb]:bg-clip-content',
  'dark:[&::-webkit-scrollbar-thumb]:bg-neutral-400/35',
].join(' ')

const DEFAULT_FILE_VIEWER_FILE_TREE_WIDTH_PX = 300
const MIN_FILE_VIEWER_FILE_TREE_WIDTH_PX = 220
const MAX_FILE_VIEWER_FILE_TREE_WIDTH_PX = 520
const MIN_FILE_VIEWER_CONTENT_WIDTH_PX = 280

// The file body renders through @pierre/diffs — the same worker-pool shiki
// highlighter and virtualizer the project-git diff panel uses — so
// highlighting stays off the main thread and only visible lines hit the DOM.
const FILE_VIEWER_WORKER_POOL_OPTIONS = {
  workerFactory: () => new Worker(DiffsWorkerUrl, { type: 'module' }),
  poolSize: 2,
} as const

const FILE_VIEWER_HIGHLIGHTER_OPTIONS = {
  theme: DIFF_THEME,
} as const

// Must match --diffs-line-height in DIFF_STYLE; used to compute the target
// scroll offset because virtualized target lines may not be in the DOM.
const FILE_VIEWER_LINE_HEIGHT_PX = 22

const createFileEditor: EditorFactory<undefined, undefined> = (type, options) => new Editor(type, options)
const rejectFileEdit = () => 'reject' as const

const FILE_VIEWER_CODE_CSS = /* css */ `
[data-diffs-header] {
  display: none;
}

[data-code] {
  box-sizing: border-box;
  scrollbar-width: thin;
  scrollbar-color: rgba(115, 115, 115, 0.35) transparent;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
`

const FILE_VIEWER_CODE_STYLE = {
  ...DIFF_STYLE,
  display: 'block',
  minWidth: 0,
} satisfies React.CSSProperties
const FILE_VIEWER_OPEN_APP_IDS = ['vscode', 'cursor', 'zed', 'terminal', 'warp', 'xcode'] as const satisfies ReadonlyArray<ProjectGitOpenFileExternalApp>
const FILE_VIEWER_OPEN_IN_FOLDER_APP: ProjectGitOpenFileExternalApp = 'finder'
const FILE_VIEWER_OPEN_APP_ICON_URLS: Partial<Record<ProjectGitOpenFileExternalApp, string>> = {
  appcode: new URL('../../../../../assets/settings/editor-icons/appcode.svg', import.meta.url).href,
  clion: new URL('../../../../../assets/settings/editor-icons/clion.svg', import.meta.url).href,
  cursor: new URL('../../../../../assets/settings/editor-icons/cursor.svg', import.meta.url).href,
  datagrip: new URL('../../../../../assets/settings/editor-icons/datagrip.svg', import.meta.url).href,
  finder: new URL('../../../../../assets/settings/editor-icons/finder.png', import.meta.url).href,
  fleet: new URL('../../../../../assets/settings/editor-icons/fleet.svg', import.meta.url).href,
  ghostty: new URL('../../../../../assets/settings/editor-icons/ghostty.svg', import.meta.url).href,
  goland: new URL('../../../../../assets/settings/editor-icons/goland.svg', import.meta.url).href,
  intellij: new URL('../../../../../assets/settings/editor-icons/intellij.svg', import.meta.url).href,
  iterm: new URL('../../../../../assets/settings/editor-icons/iterm.png', import.meta.url).href,
  phpstorm: new URL('../../../../../assets/settings/editor-icons/phpstorm.svg', import.meta.url).href,
  pycharm: new URL('../../../../../assets/settings/editor-icons/pycharm.svg', import.meta.url).href,
  rider: new URL('../../../../../assets/settings/editor-icons/rider.svg', import.meta.url).href,
  rubymine: new URL('../../../../../assets/settings/editor-icons/rubymine.svg', import.meta.url).href,
  rustrover: new URL('../../../../../assets/settings/editor-icons/rustrover.svg', import.meta.url).href,
  sublime: new URL('../../../../../assets/settings/editor-icons/sublime.svg', import.meta.url).href,
  terminal: new URL('../../../../../assets/settings/editor-icons/terminal.png', import.meta.url).href,
  vscode: new URL('../../../../../assets/settings/editor-icons/vscode.svg', import.meta.url).href,
  'vscode-insiders': new URL('../../../../../assets/settings/editor-icons/vscode-insiders.svg', import.meta.url).href,
  warp: new URL('../../../../../assets/settings/editor-icons/warp.png', import.meta.url).href,
  webstorm: new URL('../../../../../assets/settings/editor-icons/webstorm.svg', import.meta.url).href,
  windsurf: new URL('../../../../../assets/settings/editor-icons/windsurf.svg', import.meta.url).href,
  xcode: new URL('../../../../../assets/settings/editor-icons/xcode.svg', import.meta.url).href,
  zed: new URL('../../../../../assets/settings/editor-icons/zed.png', import.meta.url).href,
}

function getFileName(path: string): string {
  const normalized = path.trim().replace(/[\\/]+$/u, '')
  if (!normalized) return 'File'
  return normalized.split(/[\\/]/u).pop() || normalized
}

function pathSegments(path: string): string[] {
  return path
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
}

function getParentPath(path: string): string {
  const trimmed = path.trim()
  const slash = trimmed.lastIndexOf('/')
  if (slash <= 0) return '/'
  return trimmed.slice(0, slash)
}

function getProjectPathForFile(filePath: string, workspacePath?: string | null): string {
  return workspacePath?.trim() || getParentPath(filePath)
}

function normalizeAbsolutePath(path: string): string {
  return path.trim().replace(/\\/g, '/').replace(/\/+$/u, '')
}

function pathIsInsideRoot(filePath: string, rootPath: string): boolean {
  const normalizedFilePath = normalizeAbsolutePath(filePath)
  const normalizedRootPath = normalizeAbsolutePath(rootPath)
  return normalizedFilePath === normalizedRootPath || normalizedFilePath.startsWith(`${normalizedRootPath}/`)
}

function getWorkspaceRootPath(filePath: string, workspacePath?: string | null): string {
  const normalizedWorkspacePath = workspacePath?.trim()
  if (normalizedWorkspacePath && pathIsInsideRoot(filePath, normalizedWorkspacePath)) {
    return normalizedWorkspacePath
  }
  return getParentPath(filePath)
}

function fileTreeScrollRequestKeyForPayload(payload: FileViewerPageUrlPayload): string | null {
  return payload.workspacePath?.trim() ? normalizeAbsolutePath(payload.filePath) : null
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function getFileTreePath(filePath: string, workspacePath?: string | null): string {
  const normalizedFilePath = filePath.trim().replace(/\\/g, '/')
  const normalizedWorkspacePath = workspacePath?.trim().replace(/\\/g, '/').replace(/\/+$/u, '') ?? ''
  if (normalizedWorkspacePath && normalizedFilePath.startsWith(`${normalizedWorkspacePath}/`)) {
    return normalizedFilePath.slice(normalizedWorkspacePath.length + 1)
  }
  return normalizedFilePath.replace(/^\/+/u, '')
}

function getFileViewerBreadcrumbSegments(filePath: string, workspacePath?: string | null): string[] {
  const normalizedFilePath = normalizeAbsolutePath(filePath)
  const normalizedWorkspacePath = workspacePath ? normalizeAbsolutePath(workspacePath) : ''
  const workspaceName = normalizedWorkspacePath ? getFileName(normalizedWorkspacePath) : ''
  const relativePath = workspaceName && pathIsInsideRoot(normalizedFilePath, normalizedWorkspacePath)
    ? getFileTreePath(normalizedFilePath, normalizedWorkspacePath)
    : normalizedFilePath
  const segments = pathSegments(relativePath)
  return workspaceName ? [workspaceName, ...segments] : segments
}

function currentWorkspaceFileEntry(filePath: string, rootPath: string): BrowserShellWorkspaceFileEntry {
  return {
    path: getFileTreePath(filePath, rootPath) || getFileName(filePath),
    absolutePath: filePath,
  }
}

function createFileTreeEntry(file: BrowserShellWorkspaceFileEntry): FileViewerTreeFileEntry {
  const key = `file:${file.absolutePath}`
  return {
    key,
    absolutePath: file.absolutePath,
    path: file.path || getFileName(file.absolutePath),
    status: 'modified',
    additions: 0,
    deletions: 0,
    hasLineStats: false,
    baseBlobOid: null,
    currentBlobOid: null,
    isBinary: false,
    revision: key,
    mode: 'unstaged',
    exactBodyKey: key,
    revisionBodyKey: key,
    bodyFamilyKey: key,
    bodyMetadata: null,
    load: { kind: 'pending' },
  }
}

function getFileViewerOpenAppOptions(): Array<{ id: ProjectGitOpenFileExternalApp; label: string }> {
  return FILE_VIEWER_OPEN_APP_IDS.flatMap((id) => {
    const option = PROJECT_GIT_OPEN_FILE_APP_OPTIONS.find(candidate => candidate.id === id)
    if (!option) return []
    return [{
      id,
      label: option.label,
    }]
  })
}

function getFileViewerOpenAppLabel(app: ProjectGitOpenFileExternalApp): string {
  if (app === FILE_VIEWER_OPEN_IN_FOLDER_APP) return 'folder'
  return PROJECT_GIT_OPEN_FILE_APP_OPTIONS.find((option) => option.id === app)?.label ?? 'app'
}

function normalizeReadResponse(value: unknown, path: string): BrowserShellReadTextFileResponse {
  if (value && typeof value === 'object' && 'success' in value) {
    return value as BrowserShellReadTextFileResponse
  }
  return {
    success: false,
    path,
    error: 'File viewer response was invalid.',
  }
}

function normalizeListResponse(value: unknown, rootPath: string): BrowserShellListWorkspaceFilesResponse {
  if (value && typeof value === 'object' && 'success' in value) {
    return value as BrowserShellListWorkspaceFilesResponse
  }
  return {
    success: false,
    rootPath,
    files: [],
    error: 'File list response was invalid.',
  }
}

async function readTextFile(path: string): Promise<BrowserShellReadTextFileResponse> {
  const request = {
    path,
    maxBytes: BROWSER_SHELL_READ_TEXT_FILE_MAX_BYTES,
  }
  const coronaRead = (window as FileViewerWindow).chrome?.corona?.fs?.read
  if (typeof coronaRead === 'function') {
    return normalizeReadResponse(await coronaRead(request), path)
  }
  return window.browserShell.readTextFile(request)
}

async function listWorkspaceFiles(rootPath: string, selectedPath: string): Promise<BrowserShellListWorkspaceFilesResponse> {
  const request = {
    rootPath,
    selectedPath,
    maxFiles: BROWSER_SHELL_LIST_WORKSPACE_FILES_MAX_FILES,
  }
  const coronaList = (window as FileViewerWindow).chrome?.corona?.fs?.list
  if (typeof coronaList === 'function') {
    return normalizeListResponse(await coronaList(request), rootPath)
  }
  return window.browserShell.listWorkspaceFiles(request)
}

function getCurrentDocumentTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light'
  const root = document.documentElement
  return root.classList.contains('dark') || root.dataset.theme === 'dark' ? 'dark' : 'light'
}

function useIsDarkMode() {
  const [isDarkMode, setIsDarkMode] = React.useState(() => {
    return getCurrentDocumentTheme() === 'dark'
  })

  React.useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const root = document.documentElement
    const update = () => {
      setIsDarkMode(getCurrentDocumentTheme() === 'dark')
    }
    if (typeof MutationObserver === 'undefined') return undefined
    const observer = new MutationObserver(update)
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    return () => observer.disconnect()
  }, [])

  return isDarkMode
}

function setFileViewerDocumentMetadata(filePath: string, line: number | null, theme: 'light' | 'dark'): void {
  const title = `${getFileName(filePath)}${line ? `:${line}` : ''}`
  document.title = title

  let favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"][data-file-viewer-favicon]')
  if (!favicon) {
    favicon = document.createElement('link')
    favicon.rel = 'icon'
    favicon.type = 'image/svg+xml'
    favicon.setAttribute('data-file-viewer-favicon', 'true')
    document.head.appendChild(favicon)
  }
  favicon.type = 'image/svg+xml'
  favicon.href = getFilePageFaviconDataUri(filePath, theme)
  favicon.dataset.fileViewerFaviconPath = filePath
}

function FileViewerStatusMessage({
  title,
  subtitle,
}: {
  title: string
  subtitle?: string
}) {
  return (
    <div className="absolute inset-0 flex min-h-0 flex-col items-center justify-center px-6 text-center">
      <div className="text-[13px] font-medium leading-5 text-neutral-700 dark:text-neutral-200">
        {title}
      </div>
      {subtitle ? (
        <div className="mt-1 max-w-md text-[12px] leading-5 text-neutral-400 dark:text-neutral-500">
          {subtitle}
        </div>
      ) : null}
    </div>
  )
}

const FileViewerBreadcrumb = React.memo(function FileViewerBreadcrumb({
  filePath,
  segments,
  targetLine,
}: {
  filePath: string
  segments: string[]
  targetLine: number | null
}) {
  const visibleSegments = segments.length > 0 ? segments : [getFileName(filePath)]
  const breadcrumbItems: Array<{ key: string; segment: string }> = []
  let segmentKey = ''
  for (const segment of visibleSegments) {
    segmentKey = segmentKey ? `${segmentKey}/${segment}` : segment
    breadcrumbItems.push({ key: segmentKey, segment })
  }
  const firstItemKey = breadcrumbItems[0]?.key
  const lastItemKey = breadcrumbItems[breadcrumbItems.length - 1]?.key

  return (
    <nav
      aria-label="File path"
      className="flex h-7 min-w-0 items-center overflow-hidden px-1.5 text-[13px] leading-5"
      title={filePath}
    >
      {breadcrumbItems.map(({ key, segment }) => {
        const isLast = key === lastItemKey
        return (
          <React.Fragment key={key}>
            {key !== firstItemKey ? (
              <ChevronRight
                aria-hidden="true"
                className="mx-1.5 size-3.5 shrink-0 text-neutral-400 dark:text-neutral-600"
                strokeWidth={1.8}
              />
            ) : null}
            <span
              className={[
                'min-w-0 truncate',
                isLast
                  ? 'font-medium text-neutral-950 dark:text-neutral-100'
                  : 'shrink-0 text-neutral-500 dark:text-neutral-400',
              ].join(' ')}
            >
              {segment}
              {isLast && targetLine ? <span className="font-normal text-neutral-400 dark:text-neutral-500">:{targetLine}</span> : null}
            </span>
          </React.Fragment>
        )
      })}
    </nav>
  )
})

function FileViewerToolbarIconButton({
  active = false,
  children,
  className,
  disabled = false,
  label,
  onClick,
  pressed,
  title,
  ...buttonProps
}: {
  active?: boolean
  children: React.ReactNode
  className?: string
  disabled?: boolean
  label: string
  onClick: () => void
  pressed?: boolean
  title?: string
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className' | 'disabled' | 'onClick' | 'title'>) {
  return (
    <button
      type="button"
      {...buttonProps}
      className={[
        'grid size-7 shrink-0 place-items-center rounded-[10px] text-neutral-600 transition-colors',
        'hover:bg-neutral-100 hover:text-neutral-950',
        'disabled:cursor-default disabled:opacity-40',
        'dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-50',
        active ? 'bg-neutral-100 text-neutral-950 dark:bg-neutral-800 dark:text-neutral-50' : '',
        className ?? '',
      ].join(' ')}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={pressed}
      title={title ?? label}
    >
      {children}
    </button>
  )
}

function FileViewerMenuItem({
  children,
  icon,
  onSelect,
}: {
  children: React.ReactNode
  icon: React.ReactNode
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] font-normal text-neutral-800 transition-colors hover:bg-neutral-100 dark:text-neutral-100 dark:hover:bg-neutral-800"
      role="menuitem"
      onClick={onSelect}
    >
      <span className="grid size-4 shrink-0 place-items-center text-neutral-500 dark:text-neutral-400">
        {icon}
      </span>
      <span className="min-w-0 truncate">{children}</span>
    </button>
  )
}

function FileViewerExternalAppIcon({ app }: { app: ProjectGitOpenFileExternalApp }) {
  const iconUrl = FILE_VIEWER_OPEN_APP_ICON_URLS[app]
  if (iconUrl) {
    return (
      <img
        src={iconUrl}
        alt=""
        className="size-4 rounded-[3px] object-contain"
        draggable={false}
      />
    )
  }

  return <Code2 className="size-4 rounded-[3px] text-neutral-600 dark:text-neutral-300" strokeWidth={1.8} />
}

function useDismissableFileViewerPopover<T extends HTMLElement>({
  open,
  rootRef,
  onClose,
}: {
  open: boolean
  rootRef: React.RefObject<T | null>
  onClose: () => void
}) {
  React.useEffect(() => {
    if (!open) return undefined

    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return
      onClose()
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }

    window.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)

    return () => {
      window.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [onClose, open, rootRef])
}

type FileViewerEditorHandle = { focus: () => void }

const FileViewerCode = React.memo(function FileViewerCode({
  cacheKey,
  content,
  filePath,
  targetLine,
  targetColumn,
  wordWrap,
  onRendered,
  editing,
  onEditChange,
  focusRef,
  isDarkMode,
}: {
  cacheKey: string
  content: string
  filePath: string
  targetLine: number | null
  targetColumn: number | null
  wordWrap: boolean
  onRendered?: () => void
  editing: boolean
  onEditChange: FileEditChangeHandler<undefined, undefined>
  focusRef: React.Ref<FileViewerEditorHandle>
  isDarkMode: boolean
}) {
  const editorRef = React.useRef<Editor<'file'> | null>(null)
  const [attachedEditor, setAttachedEditor] = React.useState<Editor<'file'> | null>(null)
  React.useImperativeHandle(focusRef, () => ({
    focus: () => editorRef.current?.focus({ preventScroll: true }),
  }), [])
  React.useEffect(() => {
    if (!attachedEditor) return
    return connectFileViewerFocus({ document, window,
      focusEditor: () => focusFileViewerEditor(attachedEditor, targetLine, targetColumn) })
  }, [attachedEditor, targetLine, targetColumn])
  const onRenderedRef = useLatestRef(onRendered)
  const file = React.useMemo(() => ({
    name: filePath,
    contents: content,
    cacheKey,
  }), [cacheKey, content, filePath])
  const options = React.useMemo(() => ({
    theme: DIFF_THEME,
    themeType: (isDarkMode ? 'dark' : 'light') as 'dark' | 'light',
    disableFileHeader: true,
    overflow: wordWrap ? 'wrap' as const : 'scroll' as const,
    unsafeCSS: FILE_VIEWER_CODE_CSS,
    onPostRender: () => {
      onRenderedRef.current?.()
    },
  }), [isDarkMode, onRenderedRef, wordWrap])
  const selectedLines = React.useMemo(
    () => (targetLine ? { start: targetLine, end: targetLine } : null),
    [targetLine],
  )
  const editorOptions = React.useMemo(() => ({
    ownsVerticalViewport: true,
    onAttach: (editor: Editor<'file'>) => {
      editorRef.current = editor
      setAttachedEditor(editor)
    },
  }), [])

  return (
    <PierreFile
      className="block w-full min-w-0"
      file={file}
      edit={editing}
      editorOptions={editorOptions}
      onEditChange={onEditChange}
      onEditComplete={rejectFileEdit}
      options={options}
      selectedLines={editing ? undefined : selectedLines}
      style={FILE_VIEWER_CODE_STYLE}
    />
  )
})

const FileViewerMedia = React.memo(function FileViewerMedia({
  response,
}: {
  response: BrowserShellMediaFileResponse
}) {
  const [loadFailed, setLoadFailed] = React.useState(false)
  const fileName = getFileName(response.path)

  if (loadFailed) {
    return (
      <FileViewerStatusMessage
        title="Unable to preview file"
        subtitle={`Radius could not decode ${fileName} as ${response.mimeType}.`}
      />
    )
  }

  return (
    <div
      className="flex h-full min-h-0 w-full min-w-0 items-center justify-center overflow-auto bg-neutral-50 p-6 dark:bg-black"
      data-file-viewer-media-kind={response.previewKind}
      data-file-viewer-media-type={response.mimeType}
    >
      {response.previewKind === 'image' ? (
        <img
          src={response.previewUrl}
          alt={fileName}
          className="block max-h-full max-w-full object-contain"
          decoding="async"
          draggable={false}
          onError={() => setLoadFailed(true)}
        />
      ) : response.previewKind === 'video' ? (
        <video
          src={response.previewUrl}
          aria-label={fileName}
          className="block max-h-full max-w-full bg-black object-contain shadow-sm"
          controls
          playsInline
          preload="metadata"
          onError={() => setLoadFailed(true)}
        />
      ) : (
        // The tokenized preview URL streams from the profile session without
        // copying the file through the host/page message bridge.
        <iframe
          src={response.previewUrl}
          title={fileName}
          className="block h-full min-h-[480px] w-full border-0 bg-white"
          onError={() => setLoadFailed(true)}
        />
      )}
    </div>
  )
})

export function FileViewerPanel({ payload }: FileViewerPanelProps) {
  const isDarkMode = useIsDarkMode()
  const [activePayload, setActivePayload] = React.useState(payload)
  const [markdownViewOverride, setMarkdownViewOverride] = React.useState<{
    payload: FileViewerPageUrlPayload
    preview: boolean
  } | null>(null)
  const filePath = activePayload.filePath
  const targetLine = activePayload.line ?? null
  const workspaceRootPath = React.useMemo(
    () => getWorkspaceRootPath(filePath, activePayload.workspacePath),
    [activePayload.workspacePath, filePath],
  )
  const [response, setResponse] = React.useState<BrowserShellReadTextFileResponse | null>(null)
  const [fileListResponse, setFileListResponse] = React.useState<BrowserShellListWorkspaceFilesResponse | null>(null)
  const [, setFileListLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const requestIdRef = React.useRef(0)
  const loadedFilePathRef = React.useRef<string | null>(null)
  const scrolledPayloadKeyRef = React.useRef<string | null>(null)
  const fileListRequestIdRef = React.useRef(0)
  const contentGridRef = React.useRef<HTMLDivElement | null>(null)
  const scrollerRef = React.useRef<HTMLDivElement | null>(null)
  const codeRef = React.useRef<FileViewerEditorHandle | null>(null)
  const markdownEditorRef = React.useRef<FileViewerEditorHandle | null>(null)
  const navigationHistoryRef = React.useRef<ReturnType<typeof createFileViewerHistory> | null>(null)
  const [codeVirtualizer] = React.useState(() => new Virtualizer())
  const scrollerCallbackRef = React.useCallback((node: HTMLDivElement | null) => {
    scrollerRef.current = node
    if (node) codeVirtualizer.setup(node)
    else codeVirtualizer.cleanUp()
  }, [codeVirtualizer])
  const [contentGridWidthPx, setContentGridWidthPx] = React.useState(0)
  const [fileTreeOpen, setFileTreeOpen] = React.useState(false)
  const [selectedFileTreeScrollRequestKey, setSelectedFileTreeScrollRequestKey] = React.useState(() => fileTreeScrollRequestKeyForPayload(payload))
  const [fileTreeWidthPx, setFileTreeWidthPx] = React.useState(DEFAULT_FILE_VIEWER_FILE_TREE_WIDTH_PX)
  const [isFileTreeResizeHandleHovered, setIsFileTreeResizeHandleHovered] = React.useState(false)
  const [wordWrapEnabled, setWordWrapEnabled] = React.useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = React.useState(false)
  const [openMenuOpen, setOpenMenuOpen] = React.useState(false)
  const moreMenuRootRef = React.useRef<HTMLDivElement | null>(null)
  const openMenuRootRef = React.useRef<HTMLDivElement | null>(null)
  const { preferredEditor, setPreferredEditor } = useProjectGitPreferredEditorPreference()

  React.useEffect(() => {
    setFileViewerDocumentMetadata(filePath, targetLine, isDarkMode ? 'dark' : 'light')
  }, [filePath, targetLine, isDarkMode])

  const loadFile = React.useCallback(async () => {
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setError(null)

    try {
      const nextResponse = await readTextFile(filePath)
      if (requestIdRef.current !== requestId) return
      loadedFilePathRef.current = filePath
      setResponse(nextResponse)
      setError(nextResponse.success ? null : nextResponse.error)
    } catch (loadError) {
      if (requestIdRef.current !== requestId) return
      loadedFilePathRef.current = filePath
      setResponse(null)
      setError(loadError instanceof Error ? loadError.message : String(loadError))
    }
  }, [filePath])

  // Read the selected path through a ref so the workspace listing only
  // refetches when the root changes, not on every file selection. Files
  // missing from a stale listing are prepended client-side by
  // `fileTreeFiles` below.
  const selectedFilePathRef = useLatestRef(filePath)
  const loadWorkspaceFiles = React.useCallback(async () => {
    const requestId = fileListRequestIdRef.current + 1
    fileListRequestIdRef.current = requestId
    setFileListLoading(true)

    try {
      const nextResponse = await listWorkspaceFiles(workspaceRootPath, selectedFilePathRef.current)
      if (fileListRequestIdRef.current !== requestId) return
      setFileListResponse(nextResponse)
    } catch (loadError) {
      if (fileListRequestIdRef.current !== requestId) return
      setFileListResponse({
        success: false,
        rootPath: workspaceRootPath,
        files: [],
        error: loadError instanceof Error ? loadError.message : String(loadError),
      })
    } finally {
      if (fileListRequestIdRef.current === requestId) setFileListLoading(false)
    }
  }, [selectedFilePathRef, workspaceRootPath])

  const fileTreeFiles = React.useMemo(
    () => {
      const fallbackFile = currentWorkspaceFileEntry(filePath, workspaceRootPath)
      const files = fileListResponse?.success && fileListResponse.files.length > 0
        ? fileListResponse.files
        : [fallbackFile]
      const selectedFilePath = normalizeAbsolutePath(filePath)
      const hasSelectedFile = files.some((file) => normalizeAbsolutePath(file.absolutePath) === selectedFilePath)
      return (hasSelectedFile ? files : [fallbackFile, ...files]).map(createFileTreeEntry)
    },
    [fileListResponse, filePath, workspaceRootPath],
  )
  const selectedFileKey = React.useMemo(() => {
    const selectedFilePath = normalizeAbsolutePath(filePath)
    return fileTreeFiles.find((file) => normalizeAbsolutePath(file.absolutePath) === selectedFilePath)?.key
      ?? fileTreeFiles[0]?.key
      ?? null
  }, [filePath, fileTreeFiles])
  const hasFileTree = Boolean(selectedFileKey)
  const activeFileTreeMinWidth = React.useMemo(() => {
    if (contentGridWidthPx <= 0) return MIN_FILE_VIEWER_FILE_TREE_WIDTH_PX
    const availableWidth = Math.max(0, contentGridWidthPx - MIN_FILE_VIEWER_CONTENT_WIDTH_PX)
    return Math.min(MIN_FILE_VIEWER_FILE_TREE_WIDTH_PX, availableWidth)
  }, [contentGridWidthPx])
  const activeFileTreeMaxWidth = React.useMemo(() => {
    const configuredMaxWidth = Math.max(activeFileTreeMinWidth, MAX_FILE_VIEWER_FILE_TREE_WIDTH_PX)
    if (contentGridWidthPx <= 0) return configuredMaxWidth
    const availableWidth = Math.max(0, contentGridWidthPx - MIN_FILE_VIEWER_CONTENT_WIDTH_PX)
    return Math.max(activeFileTreeMinWidth, Math.min(configuredMaxWidth, availableWidth))
  }, [activeFileTreeMinWidth, contentGridWidthPx])
  const canOpenFileTree = hasFileTree && (contentGridWidthPx <= 0 || activeFileTreeMaxWidth > 0)
  const clampFileTreeWidth = React.useCallback(
    (width: number) => Math.round(clampNumber(width, activeFileTreeMinWidth, activeFileTreeMaxWidth)),
    [activeFileTreeMaxWidth, activeFileTreeMinWidth],
  )
  const activeFileTreeWidthPx = fileTreeOpen && canOpenFileTree ? clampFileTreeWidth(fileTreeWidthPx) : 0

  React.useEffect(() => {
    const grid = contentGridRef.current
    if (!grid || typeof ResizeObserver === 'undefined') return undefined
    const updateWidth = () => setContentGridWidthPx(grid.clientWidth)
    updateWidth()
    const resizeObserver = new ResizeObserver(updateWidth)
    resizeObserver.observe(grid)
    return () => resizeObserver.disconnect()
  }, [])

  const { isDragging: isResizingFileTree, onPointerDown: onFileTreeResizePointerDown } = useDragHandle({
    axis: 'x',
    direction: 'inverted',
    getCurrentValue: () => activeFileTreeWidthPx,
    onChange: (nextWidth) => {
      flushSync(() => {
        setFileTreeWidthPx(nextWidth)
      })
    },
    clamp: clampFileTreeWidth,
    disabled: !fileTreeOpen || !canOpenFileTree,
  })
  const fileViewerContentGridStyle = React.useMemo<React.CSSProperties>(() => ({
    ['--project-git-diff-file-tree-width' as string]: `${activeFileTreeWidthPx}px`,
    transition: isResizingFileTree
      ? 'none'
      : 'grid-template-columns 160ms cubic-bezier(0.22, 1, 0.36, 1)',
  }), [activeFileTreeWidthPx, isResizingFileTree])

  useColResizeCursor(isResizingFileTree || (fileTreeOpen && isFileTreeResizeHandleHovered))

  React.useEffect(() => {
    if (!isResizingFileTree) return undefined
    const previousUserSelect = document.body.style.userSelect
    const previousWebkitUserSelect = document.body.style.webkitUserSelect
    document.body.style.userSelect = 'none'
    document.body.style.webkitUserSelect = 'none'
    return () => {
      document.body.style.userSelect = previousUserSelect
      document.body.style.webkitUserSelect = previousWebkitUserSelect
    }
  }, [isResizingFileTree])

  React.useEffect(() => {
    void loadFile()
    return () => {
      requestIdRef.current += 1
    }
  }, [loadFile])

  React.useEffect(() => {
    void loadWorkspaceFiles()
    return () => {
      fileListRequestIdRef.current += 1
    }
  }, [loadWorkspaceFiles])

  // The worker pool caches highlighted files by this key; mtime and size
  // capture content identity without hashing the content itself.
  const responseBelongsToActiveFile = loadedFilePathRef.current === filePath
  const textResponse = responseBelongsToActiveFile && isTextFileResponse(response) ? response : null
  const mediaResponse = responseBelongsToActiveFile && isMediaFileResponse(response) ? response : null
  const fileCacheKey = textResponse
    ? `file-viewer:${textResponse.path}:${textResponse.mtimeMs ?? 'unknown'}:${textResponse.readBytes}`
    : null
  const restoreEditorFocus = React.useCallback(() => {
    const editor = markdownEditorRef.current ?? codeRef.current
    editor?.focus()
  }, [])
  const canPreviewMarkdown = Boolean(textResponse && /\.(?:md|mdx|markdown|mdown|mkd)$/i.test(filePath))
  const showMarkdownPreview = canPreviewMarkdown && (
    markdownViewOverride?.payload === activePayload ? markdownViewOverride.preview : targetLine === null
  )
  const editing = useFileViewerEditing({
    file: textResponse,
    autoSave: showMarkdownPreview,
    onSaved: setResponse,
    onDiscard: loadFile,
    onDiscardCancelled: restoreEditorFocus,
  })
  const showMarkdownEditor = showMarkdownPreview && editing.editing
  const hasMarkdownDraft = showMarkdownEditor && (editing.dirty || editing.saving)
  const waitingForMarkdownSave = hasMarkdownDraft && !editing.saveError
  const allowFileNavigation = editing.allowNavigation
  const copyDraft = editing.copyDraft

  React.useEffect(() => {
    try {
      navigationHistoryRef.current = createFileViewerHistory(window.history, () => {
        const navigation = (window as Window & { navigation?: { currentEntry?: { index: number } } }).navigation
        const index = navigation?.currentEntry?.index
        return index !== undefined && index >= 0 ? index : undefined
      })
    } catch (error) {
      console.warn('[file-viewer] failed to initialize browser history', error)
    }
    return () => { navigationHistoryRef.current = null }
  }, [])

  React.useEffect(() => {
    const handlePopState = () => {
      const nextPayload = parseFileViewerPageUrl(window.location.href)
      if (!nextPayload) return
      const history = navigationHistoryRef.current
      if (!history) return
      const sameFile = nextPayload.filePath === filePath
      const navigation = history.traverse(() => (sameFile && !hasMarkdownDraft) || allowFileNavigation())
      if (navigation.error) {
        console.warn('[file-viewer] failed to reconcile browser history', {
          error: navigation.error,
          filePath: nextPayload.filePath,
        })
      }
      if (!navigation.accepted) return
      setActivePayload(nextPayload)
      if (sameFile && hasMarkdownDraft) void loadFile()
      setSelectedFileTreeScrollRequestKey(fileTreeScrollRequestKeyForPayload(nextPayload))
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [allowFileNavigation, filePath, hasMarkdownDraft, loadFile])

  // Virtualized target lines may not exist in the DOM, so the scroll offset
  // is computed from the fixed line height instead of an element lookup.
  const scrollToTargetLine = React.useCallback(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    if (!targetLine) {
      scroller.scrollTo({ top: 0 })
      return
    }
    const lineTop = (targetLine - 1) * FILE_VIEWER_LINE_HEIGHT_PX
    scroller.scrollTo({
      top: Math.max(0, lineTop - (scroller.clientHeight - FILE_VIEWER_LINE_HEIGHT_PX) / 2),
    })
  }, [targetLine])

  // Auto-scroll only when the loaded content belongs to the current payload
  // and we have not scrolled for this file/line yet. Refreshing the same
  // payload keeps the user's scroll position; scrolling stale content while
  // a newly selected file is still loading is skipped. Pierre renders the
  // body asynchronously, so this re-runs from onPostRender and defers until
  // the scroller is tall enough to reach the target line.
  const maybeAutoScrollToTargetLine = React.useCallback(() => {
    if (loadedFilePathRef.current !== filePath) return
    const scroller = scrollerRef.current
    if (!scroller) return
    const payloadKey = `${filePath}\n${targetLine ?? ''}`
    if (scrolledPayloadKeyRef.current === payloadKey) return
    if (targetLine && scroller.scrollHeight < targetLine * FILE_VIEWER_LINE_HEIGHT_PX) return
    scrolledPayloadKeyRef.current = payloadKey
    scrollToTargetLine()
  }, [filePath, scrollToTargetLine, targetLine])

  React.useLayoutEffect(() => {
    if (loadedFilePathRef.current !== filePath) return
    if (!textResponse) {
      scrolledPayloadKeyRef.current = null
      return
    }
    maybeAutoScrollToTargetLine()
  }, [filePath, maybeAutoScrollToTargetLine, textResponse])

  const toggleFileTree = React.useCallback(() => {
    if (!canOpenFileTree) return
    setFileTreeOpen((current) => !current)
  }, [canOpenFileTree])

  const closeMoreMenu = React.useCallback(() => setMoreMenuOpen(false), [])
  const closeOpenMenu = React.useCallback(() => setOpenMenuOpen(false), [])

  useDismissableFileViewerPopover({
    open: moreMenuOpen,
    rootRef: moreMenuRootRef,
    onClose: closeMoreMenu,
  })

  useDismissableFileViewerPopover({
    open: openMenuOpen,
    rootRef: openMenuRootRef,
    onClose: closeOpenMenu,
  })

  const selectFileFromTree = React.useCallback((fileKey: string) => {
    const selectedFile = fileTreeFiles.find((file) => file.key === fileKey)
    if (!selectedFile) return
    if (navigationHistoryRef.current?.restoring) return
    setSelectedFileTreeScrollRequestKey(null)
    if (normalizeAbsolutePath(selectedFile.absolutePath) === normalizeAbsolutePath(filePath)) {
      scrollToTargetLine()
      return
    }
    if (!allowFileNavigation()) return
    const nextPayload = {
      filePath: selectedFile.absolutePath,
      workspacePath: workspaceRootPath,
    }
    const navigation = commitFileViewerNavigation({
      currentUrl: window.location.href,
      history: navigationHistoryRef.current ?? window.history,
      payload: nextPayload,
      setPayload: setActivePayload,
    })
    if (navigation.error) {
      console.warn('[file-viewer] selected file but failed to update browser history', {
        error: navigation.error,
        filePath: nextPayload.filePath,
        url: navigation.url,
      })
    }
  }, [allowFileNavigation, filePath, fileTreeFiles, scrollToTargetLine, workspaceRootPath])

  const openFileWithApp = React.useCallback((app?: ProjectGitOpenFileExternalApp) => {
    const projectPath = getProjectPathForFile(filePath, activePayload.workspacePath)
    void window.browserShell.projectGit.openFile({
      projectPath,
      filePath,
      ...(app ? { app } : {}),
    })
  }, [activePayload.workspacePath, filePath])

  const copyFilePath = React.useCallback(() => {
    void navigator.clipboard.writeText(filePath)
  }, [filePath])

  const copyFileContents = React.useCallback(() => {
    void (async () => {
      if (await copyDraft()) return
      if (loadedFilePathRef.current === filePath && isTextFileResponse(response)) {
        await navigator.clipboard.writeText(response.content)
        return
      }
      const nextResponse = await readTextFile(filePath)
      if (isTextFileResponse(nextResponse)) await navigator.clipboard.writeText(nextResponse.content)
    })()
  }, [copyDraft, filePath, response])

  const openAppOptions = React.useMemo(() => getFileViewerOpenAppOptions(), [])
  const preferredEditorLabel = getFileViewerOpenAppLabel(preferredEditor)

  const breadcrumbSegments = React.useMemo(
    () => getFileViewerBreadcrumbSegments(filePath, workspaceRootPath),
    [filePath, workspaceRootPath],
  )

  return (
    <section className="browser-shell-diff-panel relative flex h-full w-full min-w-0 flex-col overflow-hidden bg-white dark:bg-neutral-950" aria-label="File viewer">
      <header className="relative z-50 flex shrink-0 flex-col overflow-visible border-b" style={{ borderColor: 'var(--window-c-separator, #e5e5e5)' }}>
        <div className="grid h-[37px] shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-1 pl-2 pr-1">
          <div className="min-w-0 text-[13px] font-normal">
            <FileViewerBreadcrumb
              filePath={filePath}
              segments={breadcrumbSegments}
              targetLine={targetLine}
            />
          </div>
          <div data-file-viewer-toolbar-actions="" className="flex shrink-0 items-center gap-1">
            {canPreviewMarkdown ? (
              <FileViewerToolbarIconButton
                active={showMarkdownPreview}
                disabled={editing.dirty || editing.saving}
                label="Markdown preview"
                pressed={showMarkdownPreview}
                title={editing.dirty || editing.saving
                  ? waitingForMarkdownSave
                    ? 'Waiting for automatic save'
                    : 'Save or discard changes to switch views'
                  : showMarkdownPreview ? 'Show Markdown source' : 'Show Markdown preview'}
                onClick={() => {
                  scrolledPayloadKeyRef.current = null
                  setMarkdownViewOverride({ payload: activePayload, preview: !showMarkdownPreview })
                }}
              >
                {showMarkdownPreview ? <Code2 className="size-4" /> : <Eye className="size-4" />}
              </FileViewerToolbarIconButton>
            ) : null}
            <div ref={moreMenuRootRef} className="relative shrink-0">
              <button
                type="button"
                className={[
                  'grid size-7 shrink-0 place-items-center rounded-[10px] text-neutral-500 transition-colors',
                  'hover:bg-neutral-100 hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-50',
                  moreMenuOpen ? 'bg-neutral-100 text-neutral-950 dark:bg-neutral-800 dark:text-neutral-50' : '',
                ].join(' ')}
                aria-haspopup="menu"
                aria-expanded={moreMenuOpen}
                aria-label="File options"
                title="File options"
                onClick={() => {
                  setOpenMenuOpen(false)
                  setMoreMenuOpen((current) => !current)
                }}
              >
                <MoreHorizontal className="size-4" strokeWidth={2} />
              </button>
              {moreMenuOpen ? (
                <div
                  className="absolute right-0 top-full z-50 mt-1 w-56 rounded-xl border border-neutral-200 bg-white p-1 shadow-lg dark:border-neutral-800 dark:bg-neutral-950"
                  role="menu"
                >
                  <FileViewerMenuItem
                    icon={<Copy className="size-4" strokeWidth={1.8} />}
                    onSelect={() => {
                      copyFilePath()
                      setMoreMenuOpen(false)
                    }}
                  >
                    Copy path
                  </FileViewerMenuItem>
                  {textResponse ? (
                    <>
                      <FileViewerMenuItem
                        icon={<FileText className="size-4" strokeWidth={1.8} />}
                        onSelect={() => {
                          copyFileContents()
                          setMoreMenuOpen(false)
                        }}
                      >
                        Copy file contents
                      </FileViewerMenuItem>
                      {!showMarkdownPreview ? (
                        <FileViewerMenuItem
                          icon={<WrapText className="size-4" strokeWidth={1.8} />}
                          onSelect={() => {
                            setWordWrapEnabled((current) => !current)
                            setMoreMenuOpen(false)
                          }}
                        >
                          {wordWrapEnabled ? 'Disable word wrap' : 'Enable word wrap'}
                        </FileViewerMenuItem>
                      ) : null}
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
            <div ref={openMenuRootRef} className="relative flex h-7 shrink-0 items-stretch rounded-[10px] border border-neutral-200 bg-white text-[13px] font-normal text-neutral-900 dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-100">
              <button
                type="button"
                className="flex h-full items-center gap-1.5 rounded-l-[10px] px-2 transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-800"
                onClick={() => {
                  setOpenMenuOpen(false)
                  openFileWithApp(preferredEditor)
                }}
                aria-label={`Open in ${preferredEditorLabel}`}
                title={`Open in ${preferredEditorLabel}`}
              >
                <FileViewerExternalAppIcon app={preferredEditor} />
                <span>Open in {preferredEditorLabel}</span>
              </button>
              <button
                type="button"
                className={[
                  'grid h-full w-6 place-items-center rounded-r-[10px] border-l border-neutral-200 transition-colors',
                  'hover:bg-neutral-100 dark:border-neutral-800 dark:hover:bg-neutral-800',
                  openMenuOpen ? 'bg-neutral-100 dark:bg-neutral-800' : '',
                ].join(' ')}
                aria-haspopup="menu"
                aria-expanded={openMenuOpen}
                aria-label="Choose app"
                title="Choose app"
                onClick={() => {
                  setMoreMenuOpen(false)
                  setOpenMenuOpen((current) => !current)
                }}
              >
                <ChevronDown className="size-3.5 text-neutral-500 dark:text-neutral-400" strokeWidth={1.8} />
              </button>
              {openMenuOpen ? (
                <div
                  className="absolute right-0 top-full z-50 mt-1 w-52 rounded-xl border border-neutral-200 bg-white p-1 shadow-lg dark:border-neutral-800 dark:bg-neutral-950"
                  role="menu"
                >
                  {openAppOptions.map((option) => (
                    <FileViewerMenuItem
                      key={option.id}
                      icon={<FileViewerExternalAppIcon app={option.id} />}
                      onSelect={() => {
                        setOpenMenuOpen(false)
                        void setPreferredEditor(option.id).catch((error) => {
                          console.warn('[file-viewer] failed to update preferred editor', error)
                        })
                        openFileWithApp(option.id)
                      }}
                    >
                      {option.label}
                    </FileViewerMenuItem>
                  ))}
                  <div className="my-0.5 h-px bg-neutral-200 dark:bg-neutral-800" />
                  <FileViewerMenuItem
                    icon={<FileViewerExternalAppIcon app={FILE_VIEWER_OPEN_IN_FOLDER_APP} />}
                    onSelect={() => {
                      void setPreferredEditor(FILE_VIEWER_OPEN_IN_FOLDER_APP).catch((error) => {
                        console.warn('[file-viewer] failed to update preferred editor', error)
                      })
                      openFileWithApp(FILE_VIEWER_OPEN_IN_FOLDER_APP)
                      setOpenMenuOpen(false)
                    }}
                  >
                    Open in folder
                  </FileViewerMenuItem>
                </div>
              ) : null}
            </div>
            <FileViewerToolbarIconButton
              active={fileTreeOpen}
              data-project-git-diff-file-tree-toggle=""
              disabled={!canOpenFileTree}
              label={fileTreeOpen ? 'Hide files' : 'Show files'}
              onClick={toggleFileTree}
              pressed={fileTreeOpen}
              title={fileTreeOpen ? 'Hide files' : 'Show files'}
            >
              <FolderOpen className="size-4" strokeWidth={1.8} />
            </FileViewerToolbarIconButton>
          </div>
        </div>
      </header>

      <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-white dark:bg-neutral-950">
        <div
          ref={contentGridRef}
          className={[
            'browser-shell-diff-content-grid relative h-full min-h-0 min-w-0',
            fileTreeOpen && canOpenFileTree
              ? 'browser-shell-diff-content-grid--with-tree'
              : 'browser-shell-diff-content-grid--single',
          ].join(' ')}
          style={fileViewerContentGridStyle}
        >
          <div className="relative h-full min-h-0 min-w-0 overflow-hidden bg-white dark:bg-neutral-950">
            {error ? (
              <FileViewerStatusMessage title="Unable to open file" subtitle={error} />
            ) : mediaResponse ? (
              <FileViewerMedia
                key={`${mediaResponse.path}:${mediaResponse.mtimeMs ?? 'unknown'}:${mediaResponse.sizeBytes}`}
                response={mediaResponse}
              />
            ) : textResponse && showMarkdownPreview ? (
              <div className={FILE_VIEWER_SCROLLER_CLASS_NAME} style={FILE_VIEWER_SCROLLER_STYLE}>
                {showMarkdownEditor ? (
                  <React.Suspense fallback={<FileViewerMarkdown content={textResponse.content} truncated={textResponse.truncated} />}>
                    <FileViewerMarkdownEditor
                      content={textResponse.content}
                      focusRef={markdownEditorRef}
                      onChange={editing.updateDraft}
                    />
                  </React.Suspense>
                ) : <FileViewerMarkdown content={textResponse.content} truncated={textResponse.truncated} />}
              </div>
            ) : textResponse && fileCacheKey ? (
              <div ref={scrollerCallbackRef} inert={editing.saving} className={FILE_VIEWER_SCROLLER_CLASS_NAME} style={FILE_VIEWER_SCROLLER_STYLE}>
                <WorkerPoolContextProvider
                  poolOptions={FILE_VIEWER_WORKER_POOL_OPTIONS}
                  highlighterOptions={FILE_VIEWER_HIGHLIGHTER_OPTIONS}
                >
                  <VirtualizerContext.Provider value={codeVirtualizer}>
                    <EditProvider createEditor={createFileEditor}>
                      {/* Keyed by body identity so every loaded file gets a fresh
                        Pierre instance — mounted instances do not reliably
                        re-render to different contents (same pattern as
                        DiffFileSection). The name comes from the response, not
                        the active payload, so name/contents/cacheKey always
                        describe the same snapshot while the next file loads. */}
                      <FileViewerCode
                        key={fileCacheKey}
                        cacheKey={fileCacheKey}
                        content={textResponse.content}
                        filePath={textResponse.path || filePath}
                        targetLine={targetLine}
                        targetColumn={activePayload.column ?? null}
                        wordWrap={wordWrapEnabled}
                        onRendered={maybeAutoScrollToTargetLine}
                        editing={editing.editing}
                        onEditChange={editing.onEditChange}
                        focusRef={codeRef}
                        isDarkMode={isDarkMode}
                      />
                    </EditProvider>
                  </VirtualizerContext.Provider>
                </WorkerPoolContextProvider>
              </div>
            ) : <InternalPageLoading kind="file" />}
          </div>
          {fileTreeOpen && canOpenFileTree ? (
            <ProjectGitDiffFileTree
              collapseDirectoriesByDefault
              files={fileTreeFiles}
              scrollSelectedFileIntoView={selectedFileTreeScrollRequestKey !== null}
              scrollSelectedFileIntoViewRequestKey={selectedFileTreeScrollRequestKey}
              selectedFileKey={selectedFileKey}
              onSelectFile={selectFileFromTree}
            />
          ) : null}
          {fileTreeOpen && canOpenFileTree ? (
            <div
              data-project-git-diff-file-tree-resize-handle=""
              role="separator"
              aria-label="Resize files"
              aria-orientation="vertical"
              aria-valuemin={activeFileTreeMinWidth}
              aria-valuemax={activeFileTreeMaxWidth}
              aria-valuenow={activeFileTreeWidthPx}
              className="group absolute top-0 z-30 w-4 cursor-col-resize"
              data-dragging={isResizingFileTree ? 'true' : 'false'}
              style={{
                right: `calc(${activeFileTreeWidthPx}px - 8px)`,
                bottom: 0,
              }}
              onPointerDown={(event) => {
                event.preventDefault()
                onFileTreeResizePointerDown(event)
              }}
              onPointerEnter={() => setIsFileTreeResizeHandleHovered(true)}
              onPointerLeave={() => setIsFileTreeResizeHandleHovered(false)}
            />
          ) : null}
          {fileTreeOpen && canOpenFileTree ? (
            <div
              data-project-git-diff-file-tree-resize-affordance=""
              className={`pointer-events-none absolute z-30 w-1 rounded-full bg-neutral-500/40 transition-opacity ${
                isResizingFileTree || isFileTreeResizeHandleHovered ? 'opacity-100' : 'opacity-0'
              }`}
              style={{
                top: 16,
                right: `calc(${activeFileTreeWidthPx}px - 2px)`,
                bottom: 16,
              }}
            />
          ) : null}
        </div>
      </main>
      {textResponse ? (
        <FileViewerEditBar
          canEdit={editing.canEdit && (!showMarkdownEditor || Boolean(editing.saveError))}
          dirty={editing.dirty}
          saving={editing.saving}
          saveError={editing.saveError}
          recoveryPath={editing.recoveryPath}
          onDiscard={editing.discard}
          onSave={editing.save}
        />
      ) : null}
    </section>
  )
}
