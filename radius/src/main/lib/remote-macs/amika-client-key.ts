/**
 * Registers this Mac's SSH key with Amika as the person signed in to Radius,
 * so the person's other Macs accept it. Only the public key is uploaded; the
 * private key is created by Amika's CLI and never leaves this Mac.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface AmikaClientKeyDeps {
  /** Runs Amika's CLI as the signed-in person. */
  amika: (args: string[]) => Promise<{ code: number; output: string }>
  /** This Mac's name: the key is stored under it, one key per Mac. */
  name: string
  publicKeyPath?: string
}

export async function ensureAmikaClientKey(deps: AmikaClientKeyDeps): Promise<boolean> {
  const publicKey = deps.publicKeyPath ?? join(homedir(), '.ssh', 'amika_id_ed25519.pub')
  // `create` makes the keypair and uploads it; `push` uploads one that exists
  // and is a no-op when Amika already has it. `--force` replaces this Mac's
  // older key under the same name, never another Mac's.
  const command = existsSync(publicKey) ? 'push' : 'create'
  const result = await deps.amika(['secret', 'ssh-key', command, '--name', deps.name, '--force'])
  return result.code === 0
}
