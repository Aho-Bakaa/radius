/**
 * ChatSurfaceLayout — JSX shell composed by `ActiveChatSurface`.
 *
 * Owns the visual structure of the chat surface (transcript area +
 * banners-above-input + drop-zoned input wrapper) plus the measurement
 * state needed for fullscreen dock resizing. Mirrors the desktop's
 * `ChatWindowLayout` slot shape so a consumer wires:
 *   - `messagesContent`     → the rendered `ChatScrollableTranscript`
 *   - `inputContent`        → the rendered composer
 *   - `errorBanner`         → `BrowserShellChatErrorBanner` instance
 *   - `authFallbackBanner`  → `AuthFallbackBanner` instance
 *   - `permissionBanner`    → anchored agent permission approval prompt
 *   - `inputShellRef`       → ref attached to the drop-zone wrapper
 *   - `dragHandlers`        → drag enter/over/leave/drop on the wrapper
 *   - `fileInput`           → hidden `<input type=file>` for picker
 *   - `presentation`        → `default | fullscreen` (controls the
 *                             outer chrome and `ChatPageShell` wrap)
 *
 * Imports route through the chat-ui public surface (root barrel) so the
 * package layout can move without touching this consumer.
 */

import * as React from 'react'
import { flushSync } from 'react-dom'

import { ChatPageShell } from '@inspector/chat-ui'

import { useInputFrameHeightVar } from '@renderer/features/chat/host/hooks/use-input-frame-height-var'
import { useColResizeCursor } from '@renderer/shared/hooks/use-col-resize-cursor'
import { useDragHandle } from '@renderer/shared/hooks/use-drag-handle'

const MIN_FULLSCREEN_CHAT_CONTENT_WIDTH_PX = 280
export const CHAT_SURFACE_CONTENT_FADE_DURATION_MS = 520
const CHAT_SURFACE_CONTENT_FADE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

interface ChatSurfaceDragHandlers {
  onDragEnterCapture?: React.DragEventHandler<HTMLDivElement>
  onDragOverCapture?: React.DragEventHandler<HTMLDivElement>
  onDragLeaveCapture?: React.DragEventHandler<HTMLDivElement>
  onDropCapture?: React.DragEventHandler<HTMLDivElement>
}

interface ChatSurfaceLayoutProps {
  messagesContent: React.ReactNode
  inputContent: React.ReactNode
  errorBanner?: React.ReactNode
  authFallbackBanner?: React.ReactNode
  permissionBanner?: React.ReactNode
  /** Floating content over the transcript area, kept clear of the composer. */
  transcriptOverlay?: React.ReactNode
  inputShellRef?: React.Ref<HTMLDivElement>
  dragHandlers?: ChatSurfaceDragHandlers
  /** Hidden file input rendered inside the drop zone (picker target). */
  fileInput?: React.ReactNode
  /** Tracks file hover state; visual treatment is owned by the slotted composer. */
  isDragOver?: boolean
  bottomDock?: React.ReactNode
  bottomDockHeight?: number
  bottomDockOpen?: boolean
  bottomDockResizing?: boolean
  rightDock?: React.ReactNode
  rightDockOpen?: boolean
  rightDockWidth?: number
  rightDockMinWidth?: number
  rightDockMaxWidth?: number
  onRightDockWidthChange?: (width: number) => void
  compactInputGap?: boolean
  fadeOutContent?: boolean
  presentation?: 'default' | 'fullscreen'
  className?: string
  style?: React.CSSProperties
}

export interface BrowserShellChatComposerFrameProps {
  inputContent: React.ReactNode
  errorBanner?: React.ReactNode
  authFallbackBanner?: React.ReactNode
  permissionBanner?: React.ReactNode
  inputShellRef?: React.Ref<HTMLDivElement>
  dragHandlers?: ChatSurfaceDragHandlers
  fileInput?: React.ReactNode
  isDragOver?: boolean
  constrainWidth?: boolean
}

function assignRef<T>(ref: React.Ref<T> | undefined, value: T | null): void {
  if (!ref) return
  if (typeof ref === 'function') {
    ref(value)
    return
  }
  ref.current = value
}

export function BrowserShellChatComposerFrame({
  inputContent,
  errorBanner,
  authFallbackBanner,
  permissionBanner,
  inputShellRef,
  dragHandlers,
  fileInput,
  isDragOver = false,
  constrainWidth = true,
}: BrowserShellChatComposerFrameProps) {
  const dropZoneRef = React.useRef<HTMLDivElement | null>(null)
  const setDropZoneRef = React.useCallback((node: HTMLDivElement | null) => {
    dropZoneRef.current = node
    assignRef(inputShellRef, node)
  }, [inputShellRef])

  return (
    <div
      className={constrainWidth ? 'pointer-events-none relative mx-auto w-full max-w-3xl' : 'pointer-events-none relative w-full'}
    >
      {permissionBanner ? (
        <div className="px-2">
          {permissionBanner}
        </div>
      ) : null}
      {authFallbackBanner}
      {errorBanner}
      <div
        ref={setDropZoneRef}
        data-chat-input-drop-zone=""
        data-chat-input-frame-drop-active={isDragOver ? 'true' : undefined}
        className="pointer-events-none rounded-2xl transition-colors"
        {...dragHandlers}
      >
        {fileInput}
        {inputContent}
      </div>
    </div>
  )
}

export function ChatSurfaceLayout({
  transcriptOverlay,
  messagesContent,
  inputContent,
  errorBanner,
  authFallbackBanner,
  permissionBanner,
  inputShellRef,
  dragHandlers,
  fileInput,
  isDragOver = false,
  bottomDock,
  bottomDockHeight = 0,
  bottomDockOpen = false,
  bottomDockResizing = false,
  rightDock,
  rightDockOpen = false,
  rightDockWidth = 0,
  rightDockMinWidth = 0,
  rightDockMaxWidth = Number.MAX_SAFE_INTEGER,
  onRightDockWidthChange,
  compactInputGap = false,
  fadeOutContent = false,
  presentation = 'default',
  className,
  style,
}: ChatSurfaceLayoutProps) {
  const isFullscreen = presentation === 'fullscreen'
  const surfaceRef = React.useRef<HTMLDivElement | null>(null)
  const inputFrameRef = React.useRef<HTMLDivElement | null>(null)
  const [surfaceWidthPx, setSurfaceWidthPx] = React.useState(0)
  const [isRightDockResizeHandleHovered, setIsRightDockResizeHandleHovered] = React.useState(false)
  const activeBottomDockHeight = isFullscreen && bottomDockOpen ? bottomDockHeight : 0
  const activeRightDockMinWidth = React.useMemo(() => {
    if (surfaceWidthPx <= 0) return Math.max(0, rightDockMinWidth)
    const availableWidth = Math.max(0, surfaceWidthPx - MIN_FULLSCREEN_CHAT_CONTENT_WIDTH_PX)
    return Math.min(Math.max(0, rightDockMinWidth), availableWidth)
  }, [rightDockMinWidth, surfaceWidthPx])
  const activeRightDockMaxWidth = React.useMemo(() => {
    const configuredMaxWidth = Number.isFinite(rightDockMaxWidth)
      ? Math.max(activeRightDockMinWidth, rightDockMaxWidth)
      : rightDockMaxWidth
    if (surfaceWidthPx <= 0) return configuredMaxWidth
    const availableWidth = Math.max(0, surfaceWidthPx - MIN_FULLSCREEN_CHAT_CONTENT_WIDTH_PX)
    return Math.max(activeRightDockMinWidth, Math.min(configuredMaxWidth, availableWidth))
  }, [activeRightDockMinWidth, rightDockMaxWidth, surfaceWidthPx])
  const clampRightDockWidth = React.useCallback(
    (width: number) => Math.min(Math.max(width, activeRightDockMinWidth), activeRightDockMaxWidth),
    [activeRightDockMaxWidth, activeRightDockMinWidth],
  )
  const activeRightDockWidthPx = isFullscreen && rightDockOpen
    ? clampRightDockWidth(rightDockWidth)
    : 0
  const activeRightDockWidth = `${activeRightDockWidthPx}px`

  React.useEffect(() => {
    const surface = surfaceRef.current
    if (!surface || typeof ResizeObserver === 'undefined') return undefined
    const updateWidth = () => setSurfaceWidthPx(surface.clientWidth)
    updateWidth()
    const resizeObserver = new ResizeObserver(updateWidth)
    resizeObserver.observe(surface)
    return () => resizeObserver.disconnect()
  }, [])

  const { isDragging: isRightDockResizing, onPointerDown: onRightDockResizePointerDown } = useDragHandle({
    axis: 'x',
    direction: 'inverted',
    getCurrentValue: () => activeRightDockWidthPx,
    onChange: (nextWidth) => {
      if (!onRightDockWidthChange) return
      flushSync(() => onRightDockWidthChange(nextWidth))
    },
    clamp: clampRightDockWidth,
    disabled: !isFullscreen || !rightDockOpen || !onRightDockWidthChange,
  })

  useColResizeCursor(isRightDockResizing || isRightDockResizeHandleHovered)

  React.useEffect(() => {
    if (!isRightDockResizing) return undefined
    const previousUserSelect = document.body.style.userSelect
    const previousWebkitUserSelect = document.body.style.webkitUserSelect
    document.body.style.userSelect = 'none'
    document.body.style.webkitUserSelect = 'none'
    return () => {
      document.body.style.userSelect = previousUserSelect
      document.body.style.webkitUserSelect = previousWebkitUserSelect
    }
  }, [isRightDockResizing])

  useInputFrameHeightVar({
    surfaceRef,
    inputFrameRef,
    isFullscreen,
    bottomInsetExtra: activeBottomDockHeight,
  })

  const surfaceStyle = isFullscreen
    ? {
        ...style,
        ['--chat-transcript-bottom-inset' as string]: `${Math.max(96, activeBottomDockHeight + 96)}px`,
        ['--chat-bottom-dock-height' as string]: `${activeBottomDockHeight}px`,
      }
    : { ...style, background: 'var(--pane-bg-solid, var(--window-c-bg-base, #fff))' }
  const messagesFrameClassName = isFullscreen
    ? 'absolute inset-0 overflow-hidden'
    : 'min-h-0 flex-1 overflow-hidden'
  const contentFrameClassName = isFullscreen
    ? 'absolute inset-y-0 left-0 min-w-0 overflow-hidden'
    : 'relative flex h-full min-h-0 flex-col'
  const contentFrameTransition = [
    isFullscreen && !isRightDockResizing ? 'right 180ms cubic-bezier(0.22, 1, 0.36, 1)' : null,
    `opacity ${CHAT_SURFACE_CONTENT_FADE_DURATION_MS}ms ${CHAT_SURFACE_CONTENT_FADE_EASING}`,
  ].filter(Boolean).join(', ')
  const contentFrameStyle: React.CSSProperties = {
    ...(isFullscreen ? { right: activeRightDockWidth } : {}),
    opacity: fadeOutContent ? 0 : 1,
    transition: contentFrameTransition,
    pointerEvents: fadeOutContent ? 'none' : undefined,
  }
  const inputFrameClassName = isFullscreen
    ? `pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 pb-1 ${compactInputGap ? 'pt-1' : 'pt-4'}`
    : 'relative w-full shrink-0'
  const inputFrameStyle: React.CSSProperties | undefined = isFullscreen
    ? {
        bottom: activeBottomDockHeight,
        transition: bottomDockResizing ? 'none' : undefined,
      }
    : undefined
  const surface = (
    <div
      ref={surfaceRef}
      data-browser-shell-chat-presentation={presentation}
      className={`relative flex h-full min-h-0 flex-col ${className ?? ''}`.trim()}
      style={surfaceStyle}
    >
      <div className={contentFrameClassName} style={contentFrameStyle}>
        <div
          data-chat-transcript-frame=""
          className={transcriptOverlay && !isFullscreen ? `relative ${messagesFrameClassName}` : messagesFrameClassName}
        >
          {messagesContent}
          {transcriptOverlay && !isFullscreen ? (
            <div className="pointer-events-none absolute inset-0 z-30">{transcriptOverlay}</div>
          ) : null}
        </div>

        {transcriptOverlay && isFullscreen ? (
          // The fullscreen composer floats over the transcript; stay above it.
          <div
            className="pointer-events-none absolute inset-x-0 top-0 z-30"
            // Clear the composer and, when open, the bottom dock under it.
            style={{ bottom: `calc(var(--chat-input-frame-height, 0px) + ${activeBottomDockHeight}px)` }}
          >
            {transcriptOverlay}
          </div>
        ) : null}

        <div
          ref={inputFrameRef}
          data-chat-input-frame=""
          className={inputFrameClassName}
          style={inputFrameStyle}
        >
          <BrowserShellChatComposerFrame
            permissionBanner={permissionBanner}
            authFallbackBanner={authFallbackBanner}
            errorBanner={errorBanner}
            inputShellRef={inputShellRef}
            isDragOver={isDragOver}
            dragHandlers={dragHandlers}
            fileInput={fileInput}
            inputContent={inputContent}
            constrainWidth={isFullscreen}
          />
        </div>

      </div>

      {isFullscreen ? bottomDock : null}

      {isFullscreen ? (
        <div
          className="absolute right-0 top-0 z-40 overflow-hidden"
          style={{
            width: activeRightDockWidth,
            bottom: activeBottomDockHeight,
            transition: isRightDockResizing ? 'none' : 'width 180ms cubic-bezier(0.22, 1, 0.36, 1)',
            pointerEvents: rightDockOpen ? 'auto' : 'none',
          }}
        >
          {rightDock}
        </div>
      ) : null}

      {isFullscreen && rightDockOpen && onRightDockWidthChange ? (
        <div
          role="separator"
          aria-label="Resize diff viewer"
          aria-orientation="vertical"
          aria-valuemin={activeRightDockMinWidth}
          aria-valuemax={activeRightDockMaxWidth}
          aria-valuenow={activeRightDockWidthPx}
          className="group absolute top-0 z-50 w-4 cursor-col-resize"
          data-dragging={isRightDockResizing ? 'true' : 'false'}
          style={{
            right: `calc(${activeRightDockWidth} - 8px)`,
            bottom: activeBottomDockHeight,
            pointerEvents: 'auto',
          }}
          onPointerDown={(event) => {
            event.preventDefault()
            onRightDockResizePointerDown(event)
          }}
          onPointerEnter={() => setIsRightDockResizeHandleHovered(true)}
          onPointerLeave={() => setIsRightDockResizeHandleHovered(false)}
        />
      ) : null}

      {isFullscreen && rightDockOpen && onRightDockWidthChange ? (
        <div
          className={`pointer-events-none absolute z-50 w-1 rounded-full bg-neutral-500/40 transition-opacity ${
            isRightDockResizing || isRightDockResizeHandleHovered ? 'opacity-100' : 'opacity-0'
          }`}
          style={{
            top: 16,
            right: `calc(${activeRightDockWidth} - 2px)`,
            bottom: activeBottomDockHeight + 16,
          }}
        />
      ) : null}
    </div>
  )

  return isFullscreen ? <ChatPageShell style={style} contentWidth="full">{surface}</ChatPageShell> : surface
}
