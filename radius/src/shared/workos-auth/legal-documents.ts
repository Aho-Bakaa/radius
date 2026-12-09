export const AUTH_LEGAL_DOCUMENTS = {
  terms: { label: 'Terms of Service', url: 'https://radius.computer/terms' },
  privacy: { label: 'Privacy Policy', url: 'https://radius.computer/privacy' },
} as const

export type AuthLegalDocument = keyof typeof AUTH_LEGAL_DOCUMENTS

export function authLegalDocumentUrl(document: unknown): string | null {
  if (document !== 'terms' && document !== 'privacy') return null
  return AUTH_LEGAL_DOCUMENTS[document].url
}
