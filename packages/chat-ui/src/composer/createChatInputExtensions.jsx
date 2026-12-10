'use client';
import Placeholder from '@tiptap/extension-placeholder';
import { Mention } from '@tiptap/extension-mention';
import StarterKit from '@tiptap/starter-kit';
import { ReactNodeViewRenderer } from '@tiptap/react';
import { shouldAutoLinkComposerUrl } from './pastedLinks';
const MentionWithPath = Mention.extend({
    addAttributes() {
        const parentAttrs = this.parent?.() || {};
        return {
            ...parentAttrs,
            path: {
                default: null,
                parseHTML: (element) => element.getAttribute('data-path'),
                renderHTML: (attributes) => {
                    if (!attributes.path) {
                        return {};
                    }
                    return {
                        'data-path': attributes.path,
                    };
                },
            },
            reactPropsSummary: {
                default: null,
                parseHTML: (element) => element.getAttribute('data-react-props-summary'),
                renderHTML: (attributes) => {
                    if (!attributes.reactPropsSummary) {
                        return {};
                    }
                    return {
                        'data-react-props-summary': attributes.reactPropsSummary,
                    };
                },
            },
            startLine: {
                default: null,
                parseHTML: (element) => {
                    const value = element.getAttribute('data-start-line');
                    if (value == null)
                        return null;
                    const parsed = Number.parseInt(value, 10);
                    return Number.isNaN(parsed) ? null : parsed;
                },
                renderHTML: (attributes) => {
                    if (typeof attributes.startLine !== 'number') {
                        return {};
                    }
                    return {
                        'data-start-line': attributes.startLine,
                    };
                },
            },
            endLine: {
                default: null,
                parseHTML: (element) => {
                    const value = element.getAttribute('data-end-line');
                    if (value == null)
                        return null;
                    const parsed = Number.parseInt(value, 10);
                    return Number.isNaN(parsed) ? null : parsed;
                },
                renderHTML: (attributes) => {
                    if (typeof attributes.endLine !== 'number') {
                        return {};
                    }
                    return {
                        'data-end-line': attributes.endLine,
                    };
                },
            },
            statusColor: {
                default: null,
                parseHTML: (element) => element.getAttribute('data-status-color'),
                renderHTML: (attributes) => {
                    if (!attributes.statusColor) {
                        return {};
                    }
                    return {
                        'data-status-color': attributes.statusColor,
                    };
                },
                keepOnSplit: false,
            },
            parentInstantiationContext: {
                default: null,
                parseHTML: (element) => {
                    const value = element.getAttribute('data-parent-instantiation-context');
                    if (!value)
                        return null;
                    try {
                        return JSON.parse(value);
                    }
                    catch {
                        return null;
                    }
                },
                renderHTML: (attributes) => {
                    if (!attributes.parentInstantiationContext) {
                        return {};
                    }
                    return {
                        'data-parent-instantiation-context': JSON.stringify(attributes.parentInstantiationContext),
                    };
                },
            },
            domElementContext: {
                default: null,
                parseHTML: (element) => {
                    const value = element.getAttribute('data-dom-element-context');
                    if (!value)
                        return null;
                    try {
                        return JSON.parse(value);
                    }
                    catch {
                        return null;
                    }
                },
                renderHTML: (attributes) => {
                    if (!attributes.domElementContext) {
                        return {};
                    }
                    return {
                        'data-dom-element-context': JSON.stringify(attributes.domElementContext),
                    };
                },
            },
            // Browser-tab / web-url chip metadata. Without these registered as
            // custom node attributes, TipTap's ProseMirror schema validation
            // strips them on serialize, which leaves `extractMentionContextsFromJSON`
            // (and the host's tab-attachment pipeline) with no URL to fetch.
            url: {
                default: null,
                parseHTML: (element) => element.getAttribute('data-url'),
                renderHTML: (attributes) => {
                    if (!attributes.url) {
                        return {};
                    }
                    return {
                        'data-url': attributes.url,
                    };
                },
            },
            favicon: {
                default: null,
                parseHTML: (element) => element.getAttribute('data-favicon'),
                renderHTML: (attributes) => {
                    if (!attributes.favicon) {
                        return {};
                    }
                    return {
                        'data-favicon': attributes.favicon,
                    };
                },
            },
            tabId: {
                default: null,
                parseHTML: (element) => element.getAttribute('data-tab-id'),
                renderHTML: (attributes) => {
                    if (!attributes.tabId) {
                        return {};
                    }
                    return {
                        'data-tab-id': attributes.tabId,
                    };
                },
            },
            kind: {
                default: null,
                parseHTML: (element) => element.getAttribute('data-kind'),
                renderHTML: (attributes) => {
                    if (!attributes.kind) {
                        return {};
                    }
                    return {
                        'data-kind': attributes.kind,
                    };
                },
            },
            // Comma-separated `tab:<id>` list embedded on tab-group / all-tabs
            // chips so resolution doesn't need a live tab manager handle.
            tabIds: {
                default: null,
                parseHTML: (element) => element.getAttribute('data-tab-ids'),
                renderHTML: (attributes) => {
                    if (!attributes.tabIds) {
                        return {};
                    }
                    return {
                        'data-tab-ids': attributes.tabIds,
                    };
                },
            },
            tabContexts: {
                default: null,
                parseHTML: (element) => element.getAttribute('data-tab-contexts'),
                renderHTML: (attributes) => {
                    if (!attributes.tabContexts) {
                        return {};
                    }
                    return {
                        'data-tab-contexts': attributes.tabContexts,
                    };
                },
            },
        };
    },
});
export function createChatInputExtensions({ placeholder = '', mentionSuggestion, slashCommandSuggestion, mentionNodeView, enableSlashCommands = true, } = {}) {
    const MentionExtension = mentionNodeView
        ? MentionWithPath.extend({
            addNodeView() {
                return ReactNodeViewRenderer(mentionNodeView);
            },
        })
        : MentionWithPath;
    const extensions = [
        StarterKit.configure({
            heading: false,
            blockquote: false,
            codeBlock: false,
            horizontalRule: false,
            bulletList: false,
            orderedList: false,
            listItem: false,
            bold: false,
            italic: false,
            strike: false,
            code: false,
            hardBreak: {},
            link: {
                enableClickSelection: false,
                HTMLAttributes: {
                    'data-chat-composer-link': '',
                },
                openOnClick: false,
                shouldAutoLink: shouldAutoLinkComposerUrl,
            },
        }),
        Placeholder.configure({
            placeholder,
        }),
        ...(mentionSuggestion || mentionNodeView
            ? [
                MentionExtension.configure({
                    HTMLAttributes: {
                        class: 'mention',
                    },
                    renderText({ node }) {
                        return node.attrs.label ?? node.attrs.id ?? '';
                    },
                    renderHTML({ options, node }) {
                        return [
                            'span',
                            options.HTMLAttributes,
                            node.attrs.label ?? node.attrs.id ?? '',
                        ];
                    },
                    ...(mentionSuggestion ? { suggestion: mentionSuggestion } : {}),
                }),
            ]
            : []),
        ...(enableSlashCommands && slashCommandSuggestion
            ? [
                Mention.extend({
                    name: 'slashCommand',
                }).configure({
                    HTMLAttributes: {
                        class: 'slash-command',
                    },
                    renderText({ node }) {
                        return `/${node.attrs.label ?? node.attrs.id ?? ''}`;
                    },
                    renderHTML({ options, node }) {
                        return [
                            'span',
                            options.HTMLAttributes,
                            `/${node.attrs.label ?? node.attrs.id ?? ''}`,
                        ];
                    },
                    suggestion: slashCommandSuggestion,
                }),
            ]
            : []),
    ];
    return extensions;
}
