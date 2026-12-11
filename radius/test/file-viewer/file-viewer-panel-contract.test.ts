import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const FILE_VIEWER_PANEL_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/file-viewer/components/file-viewer-panel.tsx'),
  'utf8',
)
const FILE_TREE_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/components/project-git-diff-file-tree.tsx'),
  'utf8',
)
const MAIN_SOURCE = readFileSync(join(process.cwd(), 'src/main/index.ts'), 'utf8')
const EDITING_SOURCE = readFileSync(join(process.cwd(), 'src/renderer/features/file-viewer/use-file-viewer-editing.ts'), 'utf8')
const FILE_PREVIEW_STREAM_SOURCE = readFileSync(
  join(process.cwd(), 'src/main/lib/files/file-preview-stream.ts'),
  'utf8',
)
const FILE_PREVIEW_PROTOCOL_SOURCE = readFileSync(
  join(process.cwd(), 'src/main/features/files/file-preview-protocol.ts'),
  'utf8',
)
const REGISTER_SCHEME_SOURCE = readFileSync(
  join(process.cwd(), 'src/main/features/radius-webui-resource-bundles/register-scheme.ts'),
  'utf8',
)

test('file viewer keeps the file tree closed until the toolbar toggle is used', () => {
  assert.match(
    FILE_VIEWER_PANEL_SOURCE,
    /const \[fileTreeOpen, setFileTreeOpen\] = React\.useState\(false\)/,
  )
  assert.match(FILE_VIEWER_PANEL_SOURCE, /onClick=\{toggleFileTree\}/)
  assert.deepEqual(FILE_VIEWER_PANEL_SOURCE.match(/\bsetFileTreeOpen\([^\n]*/g), [
    'setFileTreeOpen((current) => !current)',
  ])
})

test('the file tree can reveal the active workspace file when it is open', () => {
  assert.match(
    FILE_VIEWER_PANEL_SOURCE,
    /const \[selectedFileTreeScrollRequestKey, setSelectedFileTreeScrollRequestKey\] = React\.useState\(\(\) => fileTreeScrollRequestKeyForPayload\(payload\)\)/,
  )
  assert.match(FILE_VIEWER_PANEL_SOURCE, /setSelectedFileTreeScrollRequestKey\(fileTreeScrollRequestKeyForPayload\(nextPayload\)\)/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /collapseDirectoriesByDefault/)
  assert.match(
    FILE_VIEWER_PANEL_SOURCE,
    /const selectFileFromTree = React\.useCallback\(\(fileKey: string\) => \{[\s\S]*?setSelectedFileTreeScrollRequestKey\(null\)/,
  )
  assert.match(FILE_VIEWER_PANEL_SOURCE, /scrollSelectedFileIntoView=\{selectedFileTreeScrollRequestKey !== null\}/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /scrollSelectedFileIntoViewRequestKey=\{selectedFileTreeScrollRequestKey\}/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /selectedFileKey=\{selectedFileKey\}/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /commitFileViewerNavigation\(\{/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /setPayload: setActivePayload/)
  assert.doesNotMatch(FILE_VIEWER_PANEL_SOURCE, /history\.pushState\(null, '', buildRadiusCoreFileViewerPageUrl/)
  assert.match(FILE_TREE_SOURCE, /data-project-git-diff-file-tree-row=""/)
  assert.match(FILE_TREE_SOURCE, /onClick=\{\(\) => onSelectFile\(node\.fileKey\)\}/)
})

test('file viewer history failures stay in diagnostics and never display a notification', () => {
  assert.doesNotMatch(FILE_VIEWER_PANEL_SOURCE, /navigationWarning|setNavigationWarning|data-file-viewer-navigation-warning/)
  assert.doesNotMatch(FILE_VIEWER_PANEL_SOURCE, /The file opened, but Radius|Back\/Forward history/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /console\.warn\('\[file-viewer\] failed to initialize browser history'/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /console\.warn\('\[file-viewer\] failed to reconcile browser history'/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /console\.warn\('\[file-viewer\] selected file but failed to update browser history'/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /<FileViewerStatusMessage title="Unable to open file" subtitle=\{error\}/)
})

test('file viewer header renders a breadcrumb path without size or file count detail', () => {
  assert.match(FILE_VIEWER_PANEL_SOURCE, /function getFileViewerBreadcrumbSegments/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /workspaceName \? \[workspaceName, \.\.\.segments\] : segments/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /const FileViewerBreadcrumb = React\.memo/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /aria-label="File path"/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /<ChevronRight/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /<FileViewerBreadcrumb/)
  assert.doesNotMatch(FILE_VIEWER_PANEL_SOURCE, /data-file-viewer-toolbar-detail/)
  assert.doesNotMatch(FILE_VIEWER_PANEL_SOURCE, /formatBytes/)
  assert.doesNotMatch(FILE_VIEWER_PANEL_SOURCE, /fileListDetail/)
})

test('file viewer header exposes file actions and app open options', () => {
  assert.match(FILE_VIEWER_PANEL_SOURCE, /PROJECT_GIT_OPEN_FILE_APP_OPTIONS/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /FILE_VIEWER_OPEN_APP_IDS = \['vscode', 'cursor', 'zed', 'terminal', 'warp', 'xcode'\]/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /FILE_VIEWER_OPEN_IN_FOLDER_APP: ProjectGitOpenFileExternalApp = 'finder'/)
  assert.doesNotMatch(FILE_VIEWER_PANEL_SOURCE, /Default app/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /FILE_VIEWER_OPEN_APP_ICON_URLS/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /settings\/editor-icons\/vscode\.svg/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /settings\/editor-icons\/cursor\.svg/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /settings\/editor-icons\/zed\.png/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /settings\/editor-icons\/terminal\.png/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /settings\/editor-icons\/warp\.png/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /settings\/editor-icons\/xcode\.svg/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /settings\/editor-icons\/finder\.png/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /useProjectGitPreferredEditorPreference/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /const \{ preferredEditor, setPreferredEditor \} = useProjectGitPreferredEditorPreference\(\)/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /className="flex h-8 w-full items-center gap-2\.5 rounded-md/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /className="relative flex h-7 shrink-0 items-stretch/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /aria-label="File options"/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /Copy path/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /Copy file contents/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /Enable word wrap/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /navigator\.clipboard\.writeText\(filePath\)/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /navigator\.clipboard\.writeText\(response\.content\)/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /overflow: wordWrap \? 'wrap' as const : 'scroll' as const/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /aria-label=\{`Open in \$\{preferredEditorLabel\}`\}/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /<span>Open in \{preferredEditorLabel\}<\/span>/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /openFileWithApp\(preferredEditor\)/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /<FileViewerExternalAppIcon app=\{preferredEditor\} \/>/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /aria-label="Choose app"/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /setPreferredEditor\(option\.id\)/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /openFileWithApp\(option\.id\)/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /\.\.\.\(app \? \{ app \} : \{\}\)/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /Open in folder/)
  assert.doesNotMatch(FILE_VIEWER_PANEL_SOURCE, /aria-label="Refresh file"/)
  assert.match(FILE_TREE_SOURCE, /className="relative z-10 shrink-0 px-2\.5 py-2"/)
  assert.match(FILE_TREE_SOURCE, /group\/clear[^"\n]*z-20[^"\n]*text-neutral-500/)
  assert.match(FILE_TREE_SOURCE, /top-\[calc\(100%\+7px\)\] z-50/)
})

test('file viewer sends supported rich files through bounded tokenized streams', () => {
  assert.match(MAIN_SOURCE, /getBrowserShellFilePreviewMedia\(filePath\)/)
  assert.match(MAIN_SOURCE, /BROWSER_SHELL_FILE_PREVIEW_MAX_BYTES/)
  assert.match(MAIN_SOURCE, /createBrowserShellFilePreviewUrl\(\{/)
  assert.match(MAIN_SOURCE, /previewUrl: createBrowserShellFilePreviewUrl/)
  assert.doesNotMatch(MAIN_SOURCE, /toString\('base64'\)/)
  assert.doesNotMatch(MAIN_SOURCE, /fileUrl: `data:/)
  assert.doesNotMatch(MAIN_SOURCE, /pathToFileURL\(filePath\)/)
  assert.match(FILE_PREVIEW_STREAM_SOURCE, /stats\.size > entry\.maxBytes/)
  assert.match(FILE_PREVIEW_STREAM_SOURCE, /handle\.createReadStream/)
  assert.match(FILE_PREVIEW_STREAM_SOURCE, /Content-Range/)
  assert.match(MAIN_SOURCE, /previewKind: previewMedia\.kind/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /const FileViewerMedia = React\.memo/)
  assert.doesNotMatch(FILE_VIEWER_PANEL_SOURCE, /new Blob\(/)
  assert.doesNotMatch(FILE_VIEWER_PANEL_SOURCE, /URL\.createObjectURL/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /data-file-viewer-media-kind=\{response\.previewKind\}/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /response\.previewKind === 'image'/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /<img[\s\S]*?src=\{response\.previewUrl\}/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /<video[\s\S]*?src=\{response\.previewUrl\}/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /controls[\s\S]*?preload="metadata"/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /<iframe[\s\S]*?src=\{response\.previewUrl\}/)
  assert.doesNotMatch(
    FILE_VIEWER_PANEL_SOURCE,
    /<iframe[\s\S]*?sandbox=/,
    'sandboxed blob URLs have an opaque origin that leaves Chromium PDF previews blank',
  )
  assert.match(FILE_VIEWER_PANEL_SOURCE, /isTextFileResponse\(response\)/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /\{textResponse \? \([\s\S]*?Copy file contents/)
  assert.doesNotMatch(FILE_VIEWER_PANEL_SOURCE, /Loading file/)
  assert.doesNotMatch(FILE_VIEWER_PANEL_SOURCE, /const \[loading, setLoading\]/)
})

test('file preview scheme receives all privileges in the shared pre-ready registration', () => {
  assert.match(REGISTER_SCHEME_SOURCE, /protocol\.registerSchemesAsPrivileged\(\[/)
  assert.match(REGISTER_SCHEME_SOURCE, /BROWSER_SHELL_FILE_PREVIEW_SCHEME/)
  assert.match(REGISTER_SCHEME_SOURCE, /supportFetchAPI: true/)
  assert.match(REGISTER_SCHEME_SOURCE, /corsEnabled: true/)
  assert.match(REGISTER_SCHEME_SOURCE, /stream: true/)
  assert.doesNotMatch(FILE_PREVIEW_PROTOCOL_SOURCE, /registerSchemesAsPrivileged/)
  assert.match(FILE_PREVIEW_PROTOCOL_SOURCE, /browserSession\.protocol\.handle/)
})

test('file editing uses Pierre edit sessions and an explicitly scoped write bridge', () => {
  assert.match(FILE_VIEWER_PANEL_SOURCE, /from '@pierre\/diffs\/edit'/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /<EditProvider createEditor=\{createFileEditor\}/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /edit=\{editing\}/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /onAttach:[\s\S]*?setAttachedEditor\(editor\)/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /connectFileViewerFocus\(\{ document, window,/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /focusEditor: \(\) => focusFileViewerEditor\(attachedEditor, targetLine, targetColumn\)/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /onEditComplete=\{rejectFileEdit\}/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /selectedLines=\{editing \? undefined : selectedLines\}/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /if \(!allowFileNavigation\(\)\) return/)
  assert.match(EDITING_SOURCE, /window.addEventListener\('beforeunload'/)
  assert.match(EDITING_SOURCE, /expectedRevision: session.original.revision/)
  assert.match(EDITING_SOURCE, /!file.truncated && file.revision/)
  assert.match(MAIN_SOURCE, /writeBrowserShellTextFile\(request\)/)
  const capabilities = JSON.parse(readFileSync(join(process.cwd(), 'src/shared/radius-core-surfaces/capabilities.json'), 'utf8'))
  assert.ok(capabilities.surfaces.files.requestPaths.includes('fs.write'))
  assert.ok(!capabilities.apiPathGroups.request.fs.includes('fs.write'))
})

test('file editing actions live below the scrollable content without an edit-mode toggle', () => {
  const header = FILE_VIEWER_PANEL_SOURCE.slice(FILE_VIEWER_PANEL_SOURCE.indexOf('<header'), FILE_VIEWER_PANEL_SOURCE.indexOf('</header>'))
  assert.doesNotMatch(header, /editing\.(discard|save|startEditing)/)
  assert.doesNotMatch(FILE_VIEWER_PANEL_SOURCE, /aria-label="Edit file"|editor\.focus\(/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /<main className="[^"]*flex-1[^"]*overflow-hidden/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /<\/main>\s*\{textResponse \? \(\s*<FileViewerEditBar/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /onDiscard=\{editing\.discard\}/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /onSave=\{editing\.save\}/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /onDiscardCancelled: restoreEditorFocus/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /focusRef=\{codeRef\}/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /editorRef\.current\?\.focus\(\{ preventScroll: true \}\)/)
  assert.match(FILE_VIEWER_PANEL_SOURCE, /onAttach: \(editor: Editor<'file'>\) => \{\s*editorRef\.current = editor\s*setAttachedEditor\(editor\)/)
})
