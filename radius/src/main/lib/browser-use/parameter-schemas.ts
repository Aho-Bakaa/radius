import type { JsonSchema } from './types.ts'

const cropSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['x', 'y', 'width', 'height'],
  properties: {
    x: { type: 'number', description: 'Viewport CSS pixel x coordinate.' },
    y: { type: 'number', description: 'Viewport CSS pixel y coordinate.' },
    width: { type: 'number', description: 'Viewport CSS pixel width.' },
    height: { type: 'number', description: 'Viewport CSS pixel height.' },
  },
}

export const BrowserObserveParams: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    screenshot: { type: 'boolean', description: 'Include a viewport screenshot image and metadata. Defaults to true.' },
    visibleDom: { type: 'boolean', description: 'Include the conservative visible DOM projection with node ids and boxes. Defaults to false.' },
    maxChars: { type: 'number', description: 'Maximum visible text excerpt length for observation and visible DOM.' },
    crop: cropSchema,
    format: { type: 'string', enum: ['png', 'jpeg'] },
    quality: { type: 'number', description: 'JPEG quality from 1 to 100.' },
    timeoutMs: { type: 'number', description: 'Optional timeout from 100 to 10000 milliseconds.' },
    quietMs: { type: 'number', description: 'Wait up to this many milliseconds for stable page signals before observing. 0 (default) observes immediately; maximum 5000.' },
  },
}

export const BrowserNavigateParams: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['url'],
  properties: {
    url: { type: 'string', description: 'Absolute http(s) URL to load in the active Radius browser tab.' },
    groupTitle: {
      type: 'string',
      description: 'Concise task title for the non-pinned tab group Radius creates only if this call must open a new agent-owned tab. Existing tabs keep their current tab and group layout.',
    },
    timeoutMs: { type: 'number', description: 'Optional timeout from 1000 to 30000 milliseconds.' },
  },
}

export const BrowserTabsParams: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    service: {
      type: 'string',
      enum: ['email'],
      description: 'For email tasks, also return previously verified email accounts on the current browser profile.',
    },
  },
}

export const FigmaCopySvgParams: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    nodeUrl: {
      type: 'string',
      description:
        'Optional figma.com node URL (with ?node-id=…) to select before exporting. If omitted, the currently selected node is exported.',
    },
    savePath: {
      type: 'string',
      description:
        'Optional absolute file path to write the SVG to. If omitted, the SVG is written to a temp file and the path is returned.',
    },
  },
}

export const BrowserClaimTabParams: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    tabId: {
      anyOf: [{ type: 'string' }, { type: 'number' }],
      description: 'Tab id from browser_tabs/openBrowserTabs or a `tab_...` handle from the Radius CLI. Use it only when the record has no targetId.',
    },
    browserTabId: {
      anyOf: [{ type: 'string' }, { type: 'number' }],
      description: 'Accepted for compatibility: the same number as targetId without the wc: prefix. Prefer targetId.',
    },
    targetId: { type: 'string', description: 'The tab\'s id as tool results report it, such as wc:123 (tab.targetId, targetDelta.opened[0].targetId, a browser_tabs row). Preferred.' },
    url: { type: 'string', description: 'Exact tab URL from browser_tabs/openBrowserTabs.' },
  },
}

export const BrowserRunParams: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['code'],
  properties: {
    title: {
      type: 'string',
      maxLength: 80,
      description: 'Short user-facing description of what the code does.',
    },
    code: {
      type: 'string',
      description:
        'Async JavaScript body in a persistent browser workbench. Globals include browser, tab, page, helpers, context, sleep, and cdp. Use globalThis.* for state across calls and return the value you want to inspect.',
    },
    timeoutMs: { type: 'number', description: 'Optional timeout from 1000 to 30000 milliseconds.' },
    groupTitle: {
      type: 'string',
      description: 'Concise task title for the non-pinned tab group Radius creates only if this browser_run must open a new agent-owned tab. Existing tabs keep their current tab and group layout.',
    },
  },
}

export const BrowserSaveSkillParams: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['content'],
  properties: {
    kind: { type: 'string', enum: ['helper', 'domain', 'interaction', 'workflow'] },
    name: { type: 'string' },
    domain: { type: 'string' },
    content: { type: 'string' },
  },
}
