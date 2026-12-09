// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Editor } from '@tiptap/react'
import { expect, it, vi } from 'vitest'
import { ChatInput } from '../../../packages/chat-ui/src/composer/ChatInput'
import type { ChatInputEditorContent } from '../../../packages/chat-ui/src/composer/composerTypes'
import { FirstChatSubmit, matchesSubmittedChatDraft } from '../../src/renderer/internal-pages/chat/first-chat-submit'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

it.each(['unchanged', 'new text', 'new link', 'identical draft', 'rejected', 'timeout'] as const)(
  'first-submit clears immediately and preserves input through delayed delivery: %s', async change => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const outbox = new FirstChatSubmit(100, 1_000)
    const initialHtml = '<p>Check <a href="https://example.com/old">this recording</a></p>'
    const originalAttachment = { id: 'recording', originalName: 'screen.mov', absolutePath: '/tmp/screen.mov', mimeType: 'video/quicktime' }
    const newerAttachment = { ...originalAttachment, id: 'new-file', originalName: 'next.mov', absolutePath: '/tmp/next.mov' }
    let editorRef: React.MutableRefObject<Editor | null>
    let submitted: ChatInputEditorContent | undefined
    let draft = { text: '', html: '' }
    let attachments = [originalAttachment]
    let updateAttachments: React.Dispatch<React.SetStateAction<typeof attachments>>
    let setLiveTurn: React.Dispatch<React.SetStateAction<boolean>>
    let pending: Promise<unknown> | null | undefined
    const post = vi.fn()
    const stop = vi.fn()
    function Harness() {
      const [content, setContent] = React.useState(draft)
      const [files, setFiles] = React.useState(attachments)
      const [liveTurn, setLive] = React.useState(false)
      const starting = React.useSyncExternalStore(outbox.subscribe, outbox.getIsStarting)
      updateAttachments = setFiles
      attachments = files
      setLiveTurn = setLive
      React.useEffect(() => { if (liveTurn) outbox.finishStarting() }, [liveTurn])
      return <ChatInput value={content.text} onChange={() => {}}
        isStreaming={starting || liveTurn} sendDisabled={starting} onStop={liveTurn ? stop : undefined}
        editor={{
          htmlValue: content.html,
          onEditorReady: ref => { editorRef = ref },
          onContentChange: next => { draft = next; setContent(next) },
          onSendWithContent: value => {
            submitted = value
            const snapshot = { text: value.plainText ?? value.text, html: value.html }
            const sentIds = new Set(files.map(file => file.id))
            pending = outbox.submit({ clientMessageId: 'first', prompt: value.text, htmlContent: value.html, imageAttachments: files },
              post, undefined, () => {
                if (matchesSubmittedChatDraft(draft, snapshot)) editorRef.current?.commands.clearContent()
                setFiles(current => current.filter(item => !sentIds.has(item.id)))
              })
          },
        }} attachments={{ items: files.map(file => ({ id: file.id, kind: 'file', title: file.originalName, countsForSubmit: true })) }} />
    }
    const generating = () => container.querySelector('.generating-indicator')
    try {
      await act(async () => { root.render(<Harness />) })
      const editor = editorRef!.current!
      await act(async () => { editor.commands.setContent(initialHtml) })
      await act(async () => { editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
      expect(submitted?.text).toContain('[this recording](https://example.com/old)')
      expect(submitted?.plainText).toBe('Check this recording')
      expect(post).toHaveBeenCalledTimes(1)
      const savedPayload = post.mock.calls[0][0]
      expect(savedPayload.imageAttachments).toEqual([originalAttachment])
      expect(savedPayload.htmlContent).toContain('https://example.com/old')
      expect(editor.getText()).toBe('')
      expect(attachments).toEqual([])
      expect(generating()).not.toBeNull()
      expect(generating()?.textContent).not.toContain('Stop')
      expect(container.querySelector('button[aria-label="Send message"]')).toBeNull()
      expect(container.querySelector('button[aria-label="Starting run"] span[aria-hidden="true"]')).not.toBeNull()
      expect(container.querySelector<HTMLButtonElement>('button[aria-label="Starting run"]')?.disabled).toBe(true)

      const nextHtml = change === 'unchanged' ? '<p></p>'
        : change === 'new text' ? '<p>A new draft</p>'
        : change === 'new link' ? initialHtml.replace('/old', '/new') : initialHtml
      await act(async () => {
        editor.commands.setContent(nextHtml)
        updateAttachments(current => [...current, newerAttachment])
      })
      const nextText = editor.getText()
      const nextCanonicalHtml = editor.getHTML()
      expect(nextText).toBe(change === 'unchanged' ? '' : change === 'new text' ? 'A new draft' : 'Check this recording')
      await act(async () => { vi.advanceTimersByTime(200) }) // Lost receipts trigger retries before acceptance.
      expect(post.mock.calls.every(([payload]) => payload === savedPayload)).toBe(true)
      expect(editor.getHTML()).toBe(nextCanonicalHtml)
      if (change === 'rejected' || change === 'timeout') {
        await act(async () => {
          if (change === 'timeout') vi.advanceTimersByTime(800)
          else outbox.settle({ clientMessageId: 'first', ok: false, error: 'delivery failed' })
          await pending
        })
        expect(generating()).toBeNull()
        expect(editor.getHTML()).toBe(nextCanonicalHtml)
        expect(attachments).toEqual([newerAttachment])
        await act(async () => { pending = outbox.retry(post) })
        expect(generating()).not.toBeNull()
      }
      await act(async () => {
        outbox.settle({ clientMessageId: 'first', ok: true, browserTabId: 1, chatId: 'chat' })
        await pending
      })
      expect(editor.getText()).toBe(nextText)
      expect(editor.getHTML()).toBe(nextCanonicalHtml)
      expect(attachments).toEqual([newerAttachment])
      expect(post.mock.calls.every(([payload]) => payload === savedPayload)).toBe(true)
      expect(generating()).not.toBeNull() // Receipt arrived; live subscription still pending.
      await act(async () => { setLiveTurn(true) })
      expect(outbox.getIsStarting()).toBe(false)
      expect(generating()).not.toBeNull()
      await act(async () => { generating()?.querySelector('button')?.click() })
      expect(stop).toHaveBeenCalledTimes(1)
      await act(async () => { setLiveTurn(false) })
      expect(generating()).toBeNull()
      expect(editor.getHTML()).toBe(nextCanonicalHtml)
    } finally {
      await act(async () => { root.unmount() })
      outbox.dispose()
      container.remove()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  },
)
