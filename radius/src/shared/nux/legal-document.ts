export type NuxLegalDocument = 'terms' | 'privacy'

// Native callbacks select a document, never an arbitrary navigation URL.
export function nuxLegalDocumentUrl(document: unknown): string | null {
  if (document === 'terms') return 'https://radius.computer/terms'
  if (document === 'privacy') return 'https://radius.computer/privacy'
  return null
}
