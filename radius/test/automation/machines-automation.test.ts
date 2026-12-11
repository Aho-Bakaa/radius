import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { appMachines } from '@main/features/automation/machines-automation.ts'

describe('radius app machines', () => {
  it('reports the hosts switch_workspace offers, by how each is reached', async () => {
    const result = await appMachines({
      cloudMacs: () => true,
      otherMacs: async () => true,
      listHosts: () => [
        { name: 'Cloud Mac 1', displayName: 'Cloud Mac', target: 'cloud:vm_0123456789abcdef01234567', cloudVmId: 'vm_0123456789abcdef01234567', cloudVmState: 'stopped' },
        { name: 'studio', target: 'studio', machineId: 'm-1', user: 'me', hostname: 'studio.local' },
        { name: 'barn', target: 'amika:barn', machineId: 'm-2' },
        { name: 'mini', target: 'mini', fromSshConfig: true },
      ],
    })
    assert.deepEqual(result, {
      otherMacs: true,
      cloudMacs: true,
      hosts: [
        { name: 'Cloud Mac 1', kind: 'cloud_mac', target: 'cloud:vm_0123456789abcdef01234567', displayName: 'Cloud Mac', cloudVmState: 'stopped' },
        { name: 'studio', kind: 'machine', target: 'studio', user: 'me', hostname: 'studio.local' },
        { name: 'barn', kind: 'machine', target: 'amika:barn' },
        { name: 'mini', kind: 'ssh_host', target: 'mini' },
      ],
    })
  })
})
