#!/usr/bin/env node
// Prints which file of a skill to read on this operating system, so an agent
// loads one platform's instructions instead of all of them.
//
// Usage: node .agents/skills/resolve-platform.mjs <skill-name> [--platform darwin|linux|win32]
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const skillsRoot = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const flag = args.indexOf('--platform')
const platform = flag >= 0 ? args[flag + 1] : process.platform
const skill = args.find((value, index) => !value.startsWith('--') && (flag < 0 || index !== flag + 1))

const NAMES = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' }
const FILES = { linux: 'references/platform-linux.md', win32: 'references/platform-windows.md' }

function fail(message) {
  console.error(`error: ${message}`)
  process.exit(2)
}

if (!skill) {
  const skills = readdirSync(skillsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(skillsRoot, entry.name, 'SKILL.md')))
    .map((entry) => entry.name)
  fail(`usage: resolve-platform.mjs <skill-name> [--platform darwin|linux|win32]\nskills: ${skills.join(', ')}`)
}
if (!NAMES[platform]) fail(`unsupported platform "${platform}"; expected darwin, linux or win32`)

const skillDir = join(skillsRoot, skill)
if (!existsSync(join(skillDir, 'SKILL.md'))) fail(`unknown skill "${skill}"`)

const show = (path) => relative(process.cwd(), path) || path
const hasPlatformFiles = Object.values(FILES).some((file) => existsSync(join(skillDir, file)))
const platformFile = FILES[platform] ? join(skillDir, FILES[platform]) : null

let read
let note
if (!hasPlatformFiles) {
  read = join(skillDir, 'SKILL.md')
  note = 'This skill is not platform-specific.'
} else if (platform === 'darwin') {
  read = join(skillDir, 'SKILL.md')
  note = 'macOS is the platform this skill was written and verified on.'
} else if (platformFile && existsSync(platformFile)) {
  read = platformFile
  note = `Read this file instead of SKILL.md. Radius does not run on ${NAMES[platform]} yet, so it is an unverified starting point.`
} else {
  fail(`skill "${skill}" has no ${NAMES[platform]} notes`)
}

console.log(JSON.stringify({ skill, platform, read: show(read), note }, null, 2))
