/**
 * Whether a project folder is the stand-in for a project on another Mac
 * (`~/.radius/remote-projects/<mac>/<folder>`, see remote-project.ts in main).
 * A chat there runs on that Mac, which brings its own sign-in, so nothing
 * about this Mac's providers should hold its messages.
 */
export function isRemoteProjectFolderPath(path: string | null | undefined): boolean {
  return typeof path === 'string' && /\/\.radius\/remote-projects\/[^/]+(\/|$)/u.test(path)
}
