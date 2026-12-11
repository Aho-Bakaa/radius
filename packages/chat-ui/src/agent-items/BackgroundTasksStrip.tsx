import * as React from 'react'
import { Menu } from '@base-ui/react/menu'

export type BackgroundTaskStopStatus = 'stopped' | 'completed' | 'failed' | 'unreachable' | 'timeout'

export interface BackgroundTaskStripEntry {
  key: string
  taskId: string
  label: string
  isSubagent: boolean
}

export type BackgroundTaskStopHandler = (
  task: { taskId: string; label: string },
) => Promise<BackgroundTaskStopStatus>

/**
 * Conversation-scoped live Claude Code task tray. The host supplies tasks from
 * the SDK session registry; transcript rows are deliberately not consulted for
 * liveness. This keeps restarts and lost sessions from presenting stale tool
 * history as work that is still running.
 *
 * The summary pill expands around the task list. Hover previews the list,
 * while activating the button keeps it open for keyboard and touch use.
 *
 * Command rows offer a Stop action through their menu. The live registry
 * removes a row once the command has reached a terminal state.
 *
 * State-driven disclosure matches the surviving chat-ui disclosures
 * (WorkedActivityDisclosure, MemoryReadDisclosure), which are buttons with
 * React state rather than native <details>.
 */

const rowClassName = 'block h-8 w-full truncate rounded-xl px-1 py-1.5 text-center leading-5'

/** The normalizer's row label repeats the state the suffix carries; show the bare description. */
function taskDescription(label: string): string {
  return label.replace(/^Running in background: /, '')
}

type RowStopState = 'stopping' | 'stopped' | 'finished' | 'failed' | 'stop-failed'

function isSettledStopState(state: RowStopState | undefined): boolean {
  return state === 'stopped' || state === 'finished' || state === 'failed'
}

const STOP_STATE_SUFFIX: Record<RowStopState, string> = {
  stopping: 'stopping…',
  stopped: 'stopped',
  finished: 'finished',
  failed: 'failed',
  'stop-failed': 'couldn’t stop',
}

export function BackgroundTasksStrip({
  tasks,
  onStopTask,
}: {
  tasks: readonly BackgroundTaskStripEntry[]
  onStopTask?: BackgroundTaskStopHandler
}) {
  const [disclosure, setDisclosure] = React.useState<'closed' | 'hover' | 'open'>('closed')
  const open = disclosure !== 'closed'
  const panelRef = React.useRef<HTMLDivElement>(null)
  const summaryRef = React.useRef<HTMLButtonElement>(null)

  React.useEffect(() => {
    if (disclosure !== 'open') return

    const closeOnOutsidePress = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && !panelRef.current?.contains(target)
        && !target.closest('[data-background-task-menu]')) {
        setDisclosure('closed')
      }
    }
    document.addEventListener('pointerdown', closeOnOutsidePress)
    return () => document.removeEventListener('pointerdown', closeOnOutsidePress)
  }, [disclosure])
  const [stopStates, setStopStates] = React.useState<Record<string, RowStopState>>({})

  const setStopState = React.useCallback((taskId: string, state: RowStopState) => {
    setStopStates((prev) => ({ ...prev, [taskId]: state }))
  }, [])

  const handleStop = React.useCallback((task: { taskId: string; label: string }) => {
    if (!onStopTask) return
    setStopState(task.taskId, 'stopping')
    void onStopTask(task).then(
      (status) => {
        // Terminal registry truth settles the row in place with what actually
        // happened (including "it finished on its own while the stop was in
        // flight"); unconfirmed outcomes must not read as settled.
        setStopState(
          task.taskId,
          status === 'stopped' ? 'stopped'
            : status === 'completed' ? 'finished'
              : status === 'failed' ? 'failed'
                : 'stop-failed',
        )
      },
      () => setStopState(task.taskId, 'stop-failed'),
    )
  }, [onStopTask, setStopState])

  // A successful stop normally removes the task through the next registry
  // snapshot. Local state covers only the short request/notification gap.
  const stateFor = (task: BackgroundTaskStripEntry): RowStopState | undefined =>
    task.taskId ? stopStates[task.taskId] : undefined
  const runningCount = tasks.filter((task) => !isSettledStopState(stateFor(task))).length
  if (tasks.length === 0) return null
  const noun = tasks.every((task) => !task.isSubagent) ? 'command' : 'task'
  const count = runningCount || tasks.length
  const summary = `${count} background ${noun}${count === 1 ? '' : 's'}`
  const status = runningCount > 0 ? 'running' : 'stopped'
  const listHeight = `min(15rem, 35dvh, calc(${tasks.length} * 2rem + 0.5rem))`

  const panel = (
    <div
      ref={panelRef}
      data-background-tasks-strip=""
      className={[
        'pointer-events-auto absolute bottom-0 left-1/2 z-10 max-w-full -translate-x-1/2 overflow-hidden border border-[var(--chat-input-border)] bg-[var(--chat-input-bg)] text-[13px] font-medium text-(--theme-fg-muted) has-[>button:focus-visible]:outline-2 has-[>button:focus-visible]:outline-[var(--chat-input-send-bg)]',
        '[interpolate-size:allow-keywords] transition-[width,border-radius] duration-[var(--interaction-duration,80ms)] ease-out motion-reduce:transition-none',
        open ? 'w-72 rounded-2xl' : 'w-fit rounded-full',
      ].join(' ')}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') {
          setDisclosure((current) => current === 'closed' ? 'hover' : current)
        }
      }}
      onPointerLeave={(event) => {
        const focusInList = event.currentTarget.contains(document.activeElement)
          && document.activeElement !== summaryRef.current
        setDisclosure((current) => current === 'hover' ? (focusInList ? 'open' : 'closed') : current)
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open || !event.currentTarget.contains(event.target as Node)) return
        event.stopPropagation()
        setDisclosure('closed')
        summaryRef.current?.focus()
      }}
    >
      <button
        ref={summaryRef}
        type="button"
        aria-expanded={open}
        aria-label={`Claude Code · ${summary} ${status}`}
        className={[
          'flex w-full cursor-pointer cursor-interaction items-center justify-center overflow-hidden rounded-[inherit] px-2.5 text-center',
          'transition-[height,opacity] duration-[var(--interaction-duration,80ms)] ease-out motion-reduce:transition-none',
          open ? 'h-0 opacity-0' : 'h-8 opacity-100',
        ].join(' ')}
        onClick={() => setDisclosure((current) => current === 'open' ? 'closed' : 'open')}
      >
        <span>{runningCount > 0 ? summary : `${summary} stopped`}</span>
      </button>
      <div
        inert={!open}
        className={[
          'grid [contain:inline-size] transition-[grid-template-rows,opacity] duration-[var(--interaction-duration,80ms)] ease-out motion-reduce:transition-none',
          open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
        ].join(' ')}
      >
        <div className="min-h-0 overflow-hidden">
          <ol
            className="flex flex-col overflow-y-auto overscroll-contain p-1"
            style={{ maxHeight: listHeight }}
          >
            {tasks.map((task) => {
              const state = stateFor(task)
              const label = taskDescription(task.label)
              const canStop = onStopTask && (!state || state === 'stop-failed')
              return (
                <li key={task.key} data-background-tasks-strip-row="" className="shrink-0" title={label}>
                  {canStop ? (
                    <Menu.Root onOpenChange={(menuOpen) => {
                      if (menuOpen) setDisclosure('open')
                    }}>
                      <Menu.Trigger className={`${rowClassName} cursor-pointer hover:bg-[var(--browser-chrome-hover-bg)] focus-visible:bg-[var(--browser-chrome-hover-bg)]`}>
                        {label}
                      </Menu.Trigger>
                      <Menu.Portal>
                        <Menu.Positioner sideOffset={4} className="z-50">
                          <Menu.Popup data-background-task-menu="" className="rounded-lg border border-[var(--chat-input-border)] bg-[var(--chat-input-bg)] p-1 text-[13px] text-(--theme-fg-primary) shadow-md">
                            <Menu.Item
                              className="cursor-pointer rounded-md px-3 py-1.5 data-[highlighted]:bg-[var(--browser-chrome-hover-bg)]"
                              onClick={() => handleStop(task)}
                            >
                              Stop command
                            </Menu.Item>
                          </Menu.Popup>
                        </Menu.Positioner>
                      </Menu.Portal>
                    </Menu.Root>
                  ) : (
                    <span className={rowClassName}>{label}</span>
                  )}
                  {state ? <span role="status" className="sr-only">{STOP_STATE_SUFFIX[state]}</span> : null}
                </li>
              )
            })}
          </ol>
        </div>
      </div>
    </div>
  )

  // Reserve the list's height above the composer. Using fixed-height rows
  // keeps the slot stable while the panel widens and expands upward.
  return <div className="relative" style={{ height: `calc(max(2rem, ${listHeight}) + 2px)` }}>{panel}</div>
}
