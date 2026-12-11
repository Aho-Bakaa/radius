/**
 * IncrementalAgentProcessor - Efficient stateful event processing
 *
 * Instead of rebuilding all items from scratch on every update (O(n) per update),
 * this processor maintains state across updates and only processes NEW events
 * since the last update (O(k) where k = new events).
 *
 * Inspired by VSCode's chat rendering architecture which uses similar
 * incremental diffing and state tracking for efficient streaming.
 */
import { isBashExploreCommand, isImageProcessingEdit, isExploreLikeTool, isInspectorNativeTool, } from './agent/tool-detection';
import { groupInterleavedBatches } from './agent/group-interleaved';
import { isCompactionItem, isPlanItem, isSubagentItem } from './agent/tool-semantics';
import { legacyInterleavedModeForSource } from './agent/legacy-harness-compat';
import { reconcileText } from './agent/reconcile-text';
import { isTurnFilePatchEvent, mergeFilePatchSnapshot } from './agent/file-patch-snapshot';
function isSyntheticPermissionCallId(callId) {
    return (callId.startsWith('codex-permission-') ||
        callId.startsWith('claude-permission-') ||
        callId.startsWith('permission-'));
}
/**
 * Statuses the item sort treats as in-progress: non-background tools with one
 * of these statuses float past completed items to the end of the transcript.
 * Any tool that can float must be settled once its run is over (result, error,
 * or abandonment) — a floater from a finished run lands after the next run's
 * items and splits the run grouping.
 */
function isInProgressToolStatus(status) {
    return status === 'started' || status === 'streaming';
}
function recordValue(value) {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value
        : undefined;
}
/**
 * Stateful processor that efficiently handles incremental event updates.
 * Maintains internal state to avoid rebuilding from scratch on each update.
 */
export class IncrementalAgentProcessor {
    // Event tracking
    processedEventCount = 0;
    allEvents = [];
    // Item state maps (keyed by unique identifiers)
    thinkingByRunId = new Map();
    thinkingListByRunId = new Map();
    assistantBySegmentId = new Map();
    assistantListByRunId = new Map();
    activeAssistantByRunId = new Map();
    assistantBoundaryPrefixBySegmentKey = new Map();
    toolByCallId = new Map();
    // Track which tools belong to which thinking item (for nesting) - legacy, kept for reference
    toolParentThinkingKey = new Map();
    // The latest turn-wide file snapshot per turn, shared by the edit tools of
    // that turn (see mergeFilePatchSnapshot).
    turnFileSnapshotByTurnId = new Map();
    // Adapter tracking for agent-specific behavior
    adapterId;
    // Harness-declared interleaved grouping mode (turn.started payload); when
    // unset the legacy adapterId source map decides.
    interleavedToolGrouping;
    // Per-run declared modes — mixed-provider conversations resolve grouping
    // per turn, never from the processor-global adapter.
    interleavedModeByRunId = new Map();
    // Codex-specific: Track interleaved batches per run for InterleavedExploreItem
    // Each batch is separated by assistant text
    interleavedBatchesByRunId = new Map();
    // Track which tools are part of an interleaved sequence (to skip in normal output)
    toolsInInterleaved = new Set();
    // Sequence counters
    thinkingSequenceByRunId = new Map();
    assistantSequenceByRunId = new Map();
    itemCounter = 0;
    // Run tracking
    defaultRunCounter = 0;
    activeDefaultRunId = null;
    // Track all runIds we've seen to detect new runs
    seenRunIds = new Set();
    // Output cache (invalidated on changes)
    cachedItems = null;
    cachedRuns = null;
    isDirty = false;
    /**
     * Effective interleaved grouping for one run's events: per-run declared
     * mode → globally declared mode → the legacy source map keyed by the
     * EVENT's own adapter. The event-level fallback matters in mixed-provider
     * conversations: the processor-global adapterId is whichever harness spoke
     * first, and (pre-capability journals) a claude turn following a cursor
     * turn would otherwise inherit cursor's explore-and-edits mode and shed
     * its plain commands as standalone rows.
     */
    interleavedMode(runId, eventAdapter) {
        if (runId) {
            const perRun = this.interleavedModeByRunId.get(runId);
            if (perRun)
                return perRun;
        }
        return this.interleavedToolGrouping ?? legacyInterleavedModeForSource(eventAdapter ?? this.adapterId);
    }
    adapterOf(evt) {
        return evt.__adapter ?? this.adapterId;
    }
    /**
     * Process events incrementally. Only processes events not yet seen.
     * Returns the full list of items (can be used with diff-based rendering).
     */
    processEvents(events, options) {
        // Store adapterId for use in nesting logic
        if (options?.adapterId !== undefined) {
            this.adapterId = options.adapterId;
        }
        if (options?.interleavedToolGrouping !== undefined) {
            this.interleavedToolGrouping = options.interleavedToolGrouping;
        }
        if (options?.interleavedToolGroupingByRunId) {
            for (const [runId, mode] of Object.entries(options.interleavedToolGroupingByRunId)) {
                this.interleavedModeByRunId.set(runId, mode);
            }
        }
        // Auto-detect adapter from events if not explicitly set
        if (!this.adapterId && events.length > 0) {
            for (const evt of events) {
                const evtWithAdapter = evt;
                if (evtWithAdapter.__adapter) {
                    this.adapterId = evtWithAdapter.__adapter;
                    break;
                }
            }
        }
        // Fast path: no new events
        if (events.length === this.processedEventCount && !this.isDirty) {
            return {
                events: this.allEvents,
                items: this.cachedItems ?? [],
                runs: this.cachedRuns ?? [],
            };
        }
        // Process only new events
        const newEvents = events.slice(this.processedEventCount);
        for (const evt of newEvents) {
            this.applyEvent(evt);
        }
        this.allEvents = events;
        this.processedEventCount = events.length;
        this.isDirty = true;
        // Finalize if not streaming
        if (!options?.isStreaming) {
            this.finalizeActiveItems();
        }
        // Rebuild cached outputs
        this.rebuildCache();
        return {
            events: this.allEvents,
            items: this.cachedItems ?? [],
            runs: this.cachedRuns ?? [],
        };
    }
    /**
     * Get the current items without processing new events.
     * Useful for rendering when you know nothing has changed.
     */
    getCurrentItems() {
        if (this.cachedItems === null) {
            this.rebuildCache();
        }
        return this.cachedItems ?? [];
    }
    /**
     * Get the current runs without processing new events.
     */
    getCurrentRuns() {
        if (this.cachedRuns === null) {
            this.rebuildCache();
        }
        return this.cachedRuns ?? [];
    }
    /**
     * Reset the processor state (e.g., for a new conversation)
     */
    reset() {
        this.processedEventCount = 0;
        this.allEvents = [];
        this.thinkingByRunId.clear();
        this.thinkingListByRunId.clear();
        this.assistantBySegmentId.clear();
        this.assistantListByRunId.clear();
        this.activeAssistantByRunId.clear();
        this.assistantBoundaryPrefixBySegmentKey.clear();
        this.toolByCallId.clear();
        this.toolParentThinkingKey.clear();
        this.turnFileSnapshotByTurnId.clear();
        this.interleavedBatchesByRunId.clear();
        this.toolsInInterleaved.clear();
        this.thinkingSequenceByRunId.clear();
        this.assistantSequenceByRunId.clear();
        // Append-only item lists (declared next to their apply methods below).
        // A reset that misses one duplicates its items on every out-of-order
        // rebuild re-feed (RadiusAgentEventReducer resets + replays all events).
        this.systemItems = [];
        this.errorItems = [];
        this.logItems = [];
        this.itemCounter = 0;
        this.defaultRunCounter = 0;
        this.activeDefaultRunId = null;
        this.seenRunIds.clear();
        this.cachedItems = null;
        this.cachedRuns = null;
        this.isDirty = false;
    }
    // ============================================================================
    // Private: Event Application
    // ============================================================================
    nextKey(prefix) {
        return `${prefix}-${this.itemCounter++}`;
    }
    // Helper to get or create current interleaved batch for a run
    getCurrentInterleavedBatch(runId, timestampMs) {
        let batches = this.interleavedBatchesByRunId.get(runId);
        if (!batches) {
            batches = [];
            this.interleavedBatchesByRunId.set(runId, batches);
        }
        let currentBatch = batches[batches.length - 1];
        if (!currentBatch || currentBatch.isComplete) {
            currentBatch = { items: [], startedAtMs: timestampMs ?? Date.now(), isComplete: false, startKeyNum: this.itemCounter };
            const activeAssistant = this.activeAssistantByRunId.get(runId);
            if (activeAssistant) {
                currentBatch.promoteBeforeKey = activeAssistant.key;
            }
            batches.push(currentBatch);
        }
        if (!currentBatch.startedAtMs) {
            currentBatch.startedAtMs = timestampMs ?? Date.now();
        }
        return currentBatch;
    }
    markInterleavedBatchActivity(batch, timestampMs) {
        const activityAtMs = timestampMs ?? Date.now();
        batch.lastActivityAtMs = batch.lastActivityAtMs === undefined
            ? activityAtMs
            : Math.max(batch.lastActivityAtMs, activityAtMs);
    }
    markInterleavedItemActivity(runId, itemKey, timestampMs) {
        const batches = this.interleavedBatchesByRunId.get(runId);
        if (!batches)
            return;
        for (const batch of batches) {
            if (batch.items.some((item) => item.kind === 'tool' && item.key === itemKey)) {
                this.markInterleavedBatchActivity(batch, timestampMs);
                return;
            }
        }
    }
    // Helper to close current interleaved batch (called when assistant text arrives)
    closeCurrentInterleavedBatch(runId, timestampMs, options = {}) {
        const batches = this.interleavedBatchesByRunId.get(runId);
        if (batches && batches.length > 0) {
            const currentBatch = batches[batches.length - 1];
            if (currentBatch && currentBatch.items.length > 0) {
                currentBatch.isComplete = true;
                // Only set completedAtMs once - don't overwrite with later timestamps
                if (!currentBatch.completedAtMs) {
                    currentBatch.completedAtMs = options.preferLastActivity
                        ? currentBatch.lastActivityAtMs ?? timestampMs ?? Date.now()
                        : timestampMs ?? currentBatch.lastActivityAtMs ?? Date.now();
                }
            }
        }
    }
    // Helper to finalize all batches for runs OTHER than the specified run
    // This is called when a new run starts to ensure previous runs' UI state is finalized
    finalizeBatchesForPreviousRuns(currentRunId, timestampMs) {
        for (const [runId, batches] of this.interleavedBatchesByRunId) {
            if (runId === currentRunId)
                continue; // Skip current run
            for (const batch of batches) {
                if (!batch.isComplete && batch.items.length > 0) {
                    batch.isComplete = true;
                    if (!batch.completedAtMs) {
                        batch.completedAtMs = batch.lastActivityAtMs ?? timestampMs ?? Date.now();
                    }
                }
            }
        }
    }
    resolveRunId(runId, timestampMs) {
        let resolvedRunId;
        if (runId === 'default') {
            if (!this.activeDefaultRunId) {
                this.activeDefaultRunId = `default-${this.defaultRunCounter++}`;
            }
            resolvedRunId = this.activeDefaultRunId;
        }
        else {
            this.activeDefaultRunId = null;
            resolvedRunId = runId;
        }
        // When we see a new runId for the first time, finalize all batches from previous runs
        // This ensures that if a user stops a message and starts a new one, the old run's
        // "Exploring" shimmer stops even if isStreaming never transitioned to false between runs
        if (!this.seenRunIds.has(resolvedRunId)) {
            this.seenRunIds.add(resolvedRunId);
            this.finalizeBatchesForPreviousRuns(resolvedRunId, timestampMs);
            this.settleAbandonedItemsForPreviousRuns(resolvedRunId, timestampMs);
        }
        return resolvedRunId;
    }
    /**
     * Settle live items left behind by earlier runs when a new run begins.
     *
     * Only one run streams at a time, so a new run's first event proves every
     * earlier run is over — but a run can end without its terminal `result`
     * event ever reaching this processor (a cancelled Codex turn: the renderer
     * detaches from the stream immediately while `turn/interrupt` resolves
     * asynchronously, so the journal's terminal events are never applied).
     *
     * A stale in-progress tool is not cosmetic: the item sort floats live tools
     * to the end of the list, so a stuck tool from a previous run lands after
     * the new run's items and splits the run grouping into a phantom trailing
     * run — the transcript then anchors "last run" to that fragment and
     * collapses the genuinely-streaming block after every tool completion.
     *
     * Background rows are exempt: they legitimately outlive their run and
     * settle through their own lifecycle events. A late completion for a
     * settled tool still applies normally and records the real result.
     */
    settleAbandonedItemsForPreviousRuns(currentRunId, timestampMs) {
        for (const tool of this.toolByCallId.values()) {
            if (tool.runId === currentRunId || tool.tool?.background)
                continue;
            if (tool.status === 'pending' || isInProgressToolStatus(tool.status)) {
                tool.status = 'cancelled';
                if (tool.completedAtMs === undefined) {
                    tool.completedAtMs = timestampMs ?? Date.now();
                }
                this.dispelPermissionRequest(tool);
            }
        }
        for (const runId of this.thinkingListByRunId.keys()) {
            if (runId === currentRunId)
                continue;
            this.completeThinkingItemsForRun(runId, timestampMs);
        }
    }
    /** Mark every thinking item recorded for a run complete and stamp its end time. */
    completeThinkingItemsForRun(runId, timestampMs) {
        for (const thinking of this.thinkingListByRunId.get(runId) ?? []) {
            thinking.isComplete = true;
            if (!thinking.completedAtMs) {
                thinking.completedAtMs = timestampMs ?? Date.now();
            }
        }
        this.thinkingByRunId.delete(runId);
    }
    applyEvent(evt) {
        const runId = this.resolveRunId(evt.runId, evt.timestampMs);
        switch (evt.type) {
            case 'thinking':
                this.applyThinkingEvent(evt, runId);
                break;
            case 'question_resolved': {
                const item = this.assistantBySegmentId.get(evt.itemId);
                if (item?.asyncQuestions)
                    item.questionResolution = evt.resolution;
                break;
            }
            case 'assistant':
                this.applyAssistantEvent(evt, runId);
                break;
            case 'tool_call':
                this.applyToolCallEvent(evt, runId);
                break;
            case 'result':
                this.applyResultEvent(runId, evt.timestampMs);
                if (evt.runId === 'default') {
                    this.activeDefaultRunId = null;
                }
                break;
            case 'system':
                this.applySystemEvent(evt, runId);
                break;
            case 'error':
                this.applyErrorEvent(evt, runId);
                if (evt.runId === 'default') {
                    this.activeDefaultRunId = null;
                }
                break;
            case 'log':
                this.applyLogEvent(evt, runId);
                break;
            // Not projected into agent items today (kept explicit so a new
            // AgentEventType cannot be silently dropped — it must be classified here).
            case 'context':
            case 'unknown':
                break;
            default: {
                const _exhaustive = evt;
                void _exhaustive;
                break;
            }
        }
        this.isDirty = true;
    }
    getOrCreateThinking(runId) {
        let item = this.thinkingByRunId.get(runId);
        if (!item || item.isComplete) {
            item = {
                kind: 'thinking',
                key: this.nextKey('thinking'),
                runId,
                text: '',
                isComplete: false,
            };
            const seq = this.thinkingSequenceByRunId.get(runId) ?? 0;
            this.thinkingSequenceByRunId.set(runId, seq + 1);
            const list = this.thinkingListByRunId.get(runId) ?? [];
            list.push(item);
            this.thinkingListByRunId.set(runId, list);
            this.thinkingByRunId.set(runId, item);
        }
        return item;
    }
    applyThinkingEvent(evt, runId) {
        const usesInterleavedBatches = this.interleavedMode(runId, this.adapterOf(evt)) !== 'off';
        // For adapters that use interleaved batches (Codex, Claude Code): track thinking in current batch
        if (usesInterleavedBatches) {
            const batch = this.getCurrentInterleavedBatch(runId, evt.timestampMs);
            this.markInterleavedBatchActivity(batch, evt.timestampMs);
            // When a new thinking block starts, create a new segment
            // This ensures subsequent deltas go into the new segment, not the previous one
            if (evt.subtype === 'started') {
                // Create a new empty segment - deltas will append to it
                const key = this.nextKey('thinking-segment');
                batch.items.push({
                    kind: 'thinking-segment',
                    key,
                    text: '',
                });
            }
            else if (evt.text && (evt.subtype === 'delta' || evt.subtype === 'completed')) {
                // Check if last item is a thinking segment - if so, append to it
                const lastItem = batch.items[batch.items.length - 1];
                if (lastItem && lastItem.kind === 'thinking-segment') {
                    ;
                    lastItem.text += evt.text;
                }
                else {
                    // Create new thinking segment
                    const key = this.nextKey('thinking-segment');
                    batch.items.push({
                        kind: 'thinking-segment',
                        key,
                        text: evt.text,
                    });
                }
            }
            return;
        }
        // Non-Codex: use original ThinkingItem logic
        const item = this.getOrCreateThinking(runId);
        if (evt.subtype === 'started') {
            item.isComplete = false;
            if (evt.timestampMs && !item.startedAtMs) {
                item.startedAtMs = evt.timestampMs;
            }
        }
        else if (evt.subtype === 'delta') {
            if (evt.text) {
                item.text += evt.text;
            }
            if (evt.timestampMs && !item.startedAtMs) {
                item.startedAtMs = evt.timestampMs;
            }
            item.isComplete = false;
        }
        else if (evt.subtype === 'completed') {
            item.isComplete = true;
            this.thinkingByRunId.delete(runId);
            if (evt.text) {
                item.text = evt.text;
            }
            const now = evt.timestampMs ?? Date.now();
            if (!item.startedAtMs) {
                item.startedAtMs = now;
            }
            item.completedAtMs = now;
        }
    }
    completeActiveThinking(runId, timestampMs) {
        const activeThinking = this.thinkingByRunId.get(runId);
        if (activeThinking && !activeThinking.isComplete) {
            activeThinking.isComplete = true;
            if (!activeThinking.completedAtMs) {
                activeThinking.completedAtMs = timestampMs ?? Date.now();
            }
            this.thinkingByRunId.delete(runId);
        }
    }
    nextAssistantSegmentId(runId) {
        const current = this.assistantSequenceByRunId.get(runId) ?? 0;
        const next = current + 1;
        this.assistantSequenceByRunId.set(runId, next);
        return `${runId}-segment-${next}`;
    }
    assistantSegmentKey(runId, segmentId) {
        return `${runId}::${segmentId}`;
    }
    splitActiveAssistantAtCurrentItem(runId) {
        const activeAssistant = this.activeAssistantByRunId.get(runId);
        if (!activeAssistant?.text)
            return;
        activeAssistant.isFinal = true;
        this.activeAssistantByRunId.delete(runId);
        const segmentKey = this.assistantSegmentKey(runId, activeAssistant.segmentId);
        const previousPrefix = this.assistantBoundaryPrefixBySegmentKey.get(segmentKey) ?? '';
        const nextPrefix = activeAssistant.text.startsWith(previousPrefix)
            ? activeAssistant.text
            : `${previousPrefix}${activeAssistant.text}`;
        this.assistantBoundaryPrefixBySegmentKey.set(segmentKey, nextPrefix);
        this.assistantBySegmentId.delete(activeAssistant.segmentId);
    }
    stripAssistantBoundaryPrefix(runId, modelCallId, text) {
        if (!modelCallId)
            return text;
        const prefix = this.assistantBoundaryPrefixBySegmentKey.get(this.assistantSegmentKey(runId, modelCallId));
        if (!prefix || !text.startsWith(prefix))
            return text;
        return text.slice(prefix.length);
    }
    shouldStripAssistantBoundaryPrefix(evt) {
        if (evt.isFinal)
            return true;
        if (!evt.raw || typeof evt.raw !== 'object')
            return false;
        const raw = evt.raw;
        return raw.type === 'message_update' && raw.assistantMessageEvent?.type !== 'text_delta';
    }
    ensureAssistant(runId, modelCallId) {
        if (modelCallId) {
            const existing = this.assistantBySegmentId.get(modelCallId);
            if (existing)
                return existing;
        }
        let activeItem = this.activeAssistantByRunId.get(runId);
        if (!activeItem || activeItem.isFinal) {
            const segmentId = modelCallId ?? this.nextAssistantSegmentId(runId);
            activeItem = {
                kind: 'assistant',
                key: this.nextKey('assistant'),
                runId,
                segmentId,
                text: '',
                isFinal: false,
            };
            this.activeAssistantByRunId.set(runId, activeItem);
            this.assistantBySegmentId.set(segmentId, activeItem);
            const list = this.assistantListByRunId.get(runId) ?? [];
            list.push(activeItem);
            this.assistantListByRunId.set(runId, list);
        }
        if (modelCallId && activeItem.segmentId !== modelCallId) {
            if (activeItem.text) {
                // The modelCallId changed and the active item already has text — this is
                // a new text segment (e.g., text → tool_use → more text).  Finalize the
                // old item so the new segment gets a fresh AssistantItem.  Without this,
                // reconcileText concatenates unrelated segments during replay.
                activeItem.isFinal = true;
                this.activeAssistantByRunId.delete(runId);
                activeItem = {
                    kind: 'assistant',
                    key: this.nextKey('assistant'),
                    runId,
                    segmentId: modelCallId,
                    text: '',
                    isFinal: false,
                };
                this.activeAssistantByRunId.set(runId, activeItem);
                this.assistantBySegmentId.set(modelCallId, activeItem);
                const list = this.assistantListByRunId.get(runId) ?? [];
                list.push(activeItem);
                this.assistantListByRunId.set(runId, list);
            }
            else {
                // Item was just created with no text — safe to remap its segmentId
                this.assistantBySegmentId.delete(activeItem.segmentId);
                activeItem.segmentId = modelCallId;
                this.assistantBySegmentId.set(modelCallId, activeItem);
            }
        }
        return activeItem;
    }
    applyAssistantEvent(evt, runId) {
        // Implicitly complete thinking when assistant text arrives
        this.completeActiveThinking(runId, evt.timestampMs);
        const text = this.shouldStripAssistantBoundaryPrefix(evt)
            ? this.stripAssistantBoundaryPrefix(runId, evt.modelCallId, evt.text)
            : evt.text;
        if (!text)
            return;
        // Close all interleaved batches when substantive assistant text arrives.
        // Whitespace-only deltas (e.g. leading "\n\n") would otherwise prematurely
        // collapse the explore phase and let an in-progress thinking/tool stream
        // render after the assistant block.
        if (this.interleavedMode(runId, this.adapterOf(evt)) !== 'off' && text.trim().length > 0) {
            this.closeCurrentInterleavedBatch(runId, evt.timestampMs);
        }
        const item = this.ensureAssistant(runId, evt.modelCallId);
        if (evt.startedAtMs !== undefined) {
            item.startedAtMs = evt.startedAtMs;
        }
        else if (item.startedAtMs === undefined) {
            // Text carries the only timing signal in turns that open with prose:
            // without it the work header freezes at "Working for 1s" until the
            // first tool or thinking item brings a timestamp.
            item.startedAtMs = evt.timestampMs ?? Date.now();
        }
        if (evt.asyncQuestions)
            item.asyncQuestions = evt.asyncQuestions;
        if (evt.phase)
            item.phase = evt.phase;
        if (evt.delivery)
            item.delivery = evt.delivery;
        if (evt.memoryCitation) {
            item.memoryCitation = evt.memoryCitation;
        }
        if (evt.isFinal) {
            // `isFinal:true` events carry the canonical full message text
            // (codex emits this on `item/completed agentMessage`, claude-code
            // on `result`, etc.). The streamed deltas should sum to this
            // text — but models can amend their output between the final
            // delta and the completion event (added emojis, prefix tweaks,
            // etc.). When the texts diverge, `reconcileText`'s prefix/suffix
            // heuristics fail and would fall through to plain concatenation,
            // doubling the message body. Trust the canonical final text on
            // isFinal:true and replace instead of reconciling. Streaming
            // deltas during the same message are still appended via
            // `reconcileText` below.
            item.text = text;
            item.isFinal = true;
            this.activeAssistantByRunId.delete(runId);
        }
        else {
            item.text = reconcileText(item.text, text);
            item.isFinal = false;
        }
    }
    ensureTool(callId, label, toolName) {
        let item = this.toolByCallId.get(callId);
        if (!item) {
            item = {
                kind: 'tool',
                key: this.nextKey('tool'),
                runId: 'default',
                callId,
                label,
                toolName,
                status: 'started',
            };
            this.toolByCallId.set(callId, item);
        }
        else {
            // Update label and toolName if we now have a better name
            // (e.g., was "Tool"/"Running tool" initially, now have specific name like "Read")
            const hadGenericName = !item.toolName || item.toolName.toLowerCase() === 'tool' || item.toolName.toLowerCase() === 'unknown';
            const hasSpecificName = toolName && toolName.toLowerCase() !== 'tool' && toolName.toLowerCase() !== 'unknown';
            if (hadGenericName && hasSpecificName) {
                item.label = label;
                item.toolName = toolName;
            }
        }
        return item;
    }
    applyToolCallEvent(evt, runId) {
        // Skip image processing events (edit with empty path - AI processing attached image)
        // These shouldn't interrupt the UI flow or cancel "Planning next moves"
        // IMPORTANT: Some adapters emit an initial edit tool_call with empty args while
        // input is still being assembled. If we suppress these started events, the UI
        // shows no "Editing ..." placeholder and appears to hang.
        //
        // Only suppress image-processing edits when the tool call is completed.
        if (evt.subtype === 'completed') {
            const existingPayload = this.toolByCallId.get(evt.callId)?.payload;
            const imageEditPayload = {
                args: evt.args ?? existingPayload?.args,
                result: evt.result ?? existingPayload?.result,
            };
            if (isImageProcessingEdit(evt.toolName, evt.toolLabel, imageEditPayload)) {
                return;
            }
        }
        // NOTE: Tool calls happen DURING thinking, not after.
        // We do NOT complete thinking when tool calls arrive.
        // Thinking is only completed by: assistant text, result event, or explicit completion.
        // Check if this is a new tool (before ensureTool creates it)
        const isNewTool = !this.toolByCallId.has(evt.callId);
        // When a NEW tool call is observed, mark the current assistant segment as
        // final. This ensures proper interleaving: assistant text → tool → new
        // assistant text (each new chunk gets its own item with a higher key).
        //
        // IMPORTANT (OpenCode/Claude Code): some tools only emit a `completed`
        // event (tool_result) without a preceding `started` event, and many
        // adapters reuse the same modelCallId across tools. If we don't finalize
        // here, subsequent assistant deltas keep appending to the pre-tool
        // assistant item, making post-tool text visually render above the tools.
        if (isNewTool) {
            const activeAssistant = this.activeAssistantByRunId.get(runId);
            if (activeAssistant && activeAssistant.text) {
                activeAssistant.isFinal = true;
                this.activeAssistantByRunId.delete(runId);
            }
        }
        const item = this.ensureTool(evt.callId, evt.toolLabel, evt.toolName);
        item.runId = runId;
        if (evt.tool) {
            item.tool = evt.tool;
        }
        if (evt.planProposal) {
            item.planProposal = evt.planProposal;
        }
        if (evt.labelAuthoritative === true && evt.toolLabel) {
            // Adapter-vouched relabel (live background-task activity, completion
            // past-tense). Ordinary re-emits never touch labels — see the flag docs.
            item.label = evt.toolLabel;
        }
        if (isNewTool && item.startedAtMs === undefined) {
            item.startedAtMs = evt.timestampMs ?? Date.now();
        }
        const usesInterleavedBatches = this.interleavedMode(runId, this.adapterOf(evt)) !== 'off';
        // For adapters that use interleaved batches: add work tools to the current batch
        // on FIRST occurrence (regardless of subtype - some adapters might send
        // 'completed' first).
        if (usesInterleavedBatches && isNewTool) {
            const label = item.label.toLowerCase();
            const toolName = (item.toolName || '').toLowerCase();
            // Plan/todo tools must be checked BEFORE edit tools because 'todowrite'.includes('write') is true.
            // Deliberately NOT `kind === 'todos'`: task-tracking tools (Claude's
            // TaskCreate/TaskUpdate, cron tools) declare `todos` but have always
            // been absorbed into batches — only the plan kind and the legacy
            // todo/codexplan NAMES render standalone.
            const isPlanTool = isPlanItem(item.tool, item.toolName)
                || toolName === 'codexplan' || toolName.includes('todo');
            // Prefer the structured metadata `kind` (set by adapters via
            // `getToolKind`, which uses word-boundary matching). Fall back to
            // word-bounded regex on label/toolName for adapters that don't
            // populate `tool.kind`. Substring matching like `toolName.includes('edit')`
            // wrongly captures MCP tools whose names happen to contain "edit"
            // (e.g. `pencil_get_editor_state` → "editor"), kicking them out of
            // the interleaved batch and rendering them standalone.
            const evtTool = evt.tool;
            const kindFromMetadata = evtTool?.kind;
            const isEditByKind = kindFromMetadata === 'edit' || kindFromMetadata === 'write';
            const isEditByPattern = !isPlanTool && (/\b(edit|write|patch|modify)\b/.test(label) ||
                /(?:^|_)(edit|write|patch|str_replace|apply_diff)(?:$|_)/.test(toolName));
            const isEditTool = !isPlanTool && (isEditByKind || isEditByPattern);
            // Subagent rows render standalone with spinner/shimmer. They must NOT
            // be absorbed into interleaved batches: their labels keep updating
            // while the subagent runs, and a collapsed "Ran …" group must never be
            // repainted by later activity.
            const isTaskTool = isSubagentItem(item.tool, item.toolName);
            // Context compaction is runtime housekeeping, not agent exploration; it
            // renders as its own status row instead of joining a "Ran …" group.
            const isCompactionTool = isCompactionItem(item.tool, item.toolName);
            if (isTaskTool || isCompactionTool) {
                // Standalone tools close the current batch so their dedicated UI stays visible.
                this.closeCurrentInterleavedBatch(runId, evt.timestampMs);
            }
            else if (isInspectorNativeTool(item.toolName)) {
                // Radius native tools (screenshot, navigate, scroll) close the batch
                // and render standalone so the screenshot image / navigation is visible
                // inline in the chat instead of being collapsed into "Explored …".
                this.closeCurrentInterleavedBatch(runId, evt.timestampMs);
            }
            else if (!isPlanTool) {
                // For Codex Desktop-style streams (Codex, OpenCode, Pi): add all
                // non-plan tools to interleaved batches.
                // For Claude Code/Cursor: add explore-like tools plus file edits.
                // IMPORTANT: Use evt.args for payload check since item.payload isn't set yet
                const eventPayload = evt.args ? { args: evt.args } : item.payload;
                const isExploreLike = item.tool?.isExploreLike ?? isExploreLikeTool(item.toolName, item.label, eventPayload);
                const isPermissionLifecycleTool = Boolean(evt.permissionRequest) || isSyntheticPermissionCallId(evt.callId);
                const shouldAddToInterleaved = !isPermissionLifecycleTool &&
                    (this.interleavedMode(runId, this.adapterOf(evt)) === 'all' ||
                        isExploreLike ||
                        isEditTool);
                if (shouldAddToInterleaved) {
                    const batch = this.getCurrentInterleavedBatch(runId, evt.timestampMs);
                    this.markInterleavedBatchActivity(batch, evt.timestampMs);
                    batch.items.push(item);
                    this.toolsInInterleaved.add(item.key);
                    // Update startKeyNum if this tool's key is lower (ensures correct ordering)
                    const toolKeyNum = parseInt(item.key.split('-').pop() ?? '0', 10);
                    if (toolKeyNum < batch.startKeyNum) {
                        batch.startKeyNum = toolKeyNum;
                    }
                }
            }
            // Plan tools skip the interleaved batch logic and render as standalone items
        }
        if (!item.toolName && evt.toolName) {
            item.toolName = evt.toolName;
        }
        if (evt.tool) {
            item.tool = evt.tool;
        }
        if (evt.questionResponse)
            item.questionResponse = evt.questionResponse;
        if (evt.subtype === 'pending') {
            // Tool call held back by an explicit permission prompt. Surface
            // the prompt details on the ToolItem so the renderer can show
            // an approval card; carry args through so the same card shows
            // the command/path the user is approving.
            item.status = 'pending';
            if (evt.args) {
                item.payload = {
                    args: evt.args,
                    ...(evt.projectPath ? { projectPath: evt.projectPath } : {}),
                };
            }
            if (evt.permissionRequest) {
                item.permissionRequest = evt.permissionRequest;
            }
        }
        else if (evt.subtype === 'started') {
            item.status = 'started';
            // Stale permission prompts are dispelled the moment the runner
            // confirms the tool actually started executing.
            this.dispelPermissionRequest(item);
            if (evt.args) {
                item.payload = {
                    args: evt.args,
                    ...(evt.projectPath ? { projectPath: evt.projectPath } : {}),
                };
            }
            // Retroactive bash classification: when a Bash tool's command arrives
            // (after the initial empty-args started event), classify it as
            // explore-like and absorb into the current interleaved batch. Until
            // this point the tool is hidden via groupInterleavedBatches'
            // skipBashWithoutCommand option to avoid a "Running command" flash.
            if (usesInterleavedBatches &&
                !isNewTool &&
                !this.toolsInInterleaved.has(item.key) &&
                evt.args &&
                isBashExploreCommand({ args: evt.args })) {
                const batch = this.getCurrentInterleavedBatch(runId, evt.timestampMs);
                this.markInterleavedBatchActivity(batch, evt.timestampMs);
                batch.items.push(item);
                this.toolsInInterleaved.add(item.key);
                const toolKeyNum = parseInt(item.key.split('-').pop() ?? '0', 10);
                if (toolKeyNum < batch.startKeyNum) {
                    batch.startKeyNum = toolKeyNum;
                }
            }
        }
        else if (evt.subtype === 'streaming') {
            const existingPayload = item.payload ?? {};
            const existingOutput = existingPayload.streamingOutput ?? '';
            const rawRecord = recordValue(evt.raw);
            const rawType = rawRecord?.type ?? rawRecord?.kind;
            const isFilePatchSnapshot = rawType === 'file.patch.updated';
            const nextStreamingOutput = isFilePatchSnapshot
                ? (evt.streamingOutput ?? '')
                : existingOutput + (evt.streamingOutput ?? '');
            if (isFilePatchSnapshot) {
                const turnKey = typeof rawRecord?.turnId === 'string' && rawRecord.turnId ? rawRecord.turnId : runId;
                const merged = mergeFilePatchSnapshot(existingPayload, evt, this.turnFileSnapshotByTurnId.get(turnKey));
                if (isTurnFilePatchEvent(evt) && merged.turnFileSnapshot) {
                    this.turnFileSnapshotByTurnId.set(turnKey, merged.turnFileSnapshot);
                }
                item.payload = merged;
            }
            else {
                item.payload = {
                    ...existingPayload,
                    streamingOutput: nextStreamingOutput,
                };
            }
            // Set status to streaming to show streaming content in UI
            if (item.status !== 'completed') {
                item.status = 'streaming';
            }
            // For Task tools, set streamingContent and accumulate activity/content history
            if (isSubagentItem(item.tool, item.toolName) && evt.streamingOutput) {
                item.streamingContent = evt.streamingOutput;
                // Accumulate activity history for subtitle
                if (!item.activityHistory) {
                    item.activityHistory = [];
                }
                // Only add if different from the last entry (avoid duplicates)
                const lastActivityEntry = item.activityHistory[item.activityHistory.length - 1];
                if (lastActivityEntry !== evt.streamingOutput) {
                    item.activityHistory.push(evt.streamingOutput);
                }
                // Also add to structured content history for expanded view
                if (!item.contentHistory) {
                    item.contentHistory = [];
                }
                // Complete any active thinking entry before adding tool entry
                const lastContentEntry = item.contentHistory[item.contentHistory.length - 1];
                if (lastContentEntry && lastContentEntry.type === 'thinking' && !lastContentEntry.completedAtMs) {
                    lastContentEntry.completedAtMs = evt.timestampMs ?? Date.now();
                }
                // Skip consecutive duplicate tool entries (same guard as activityHistory)
                if (!(lastContentEntry && lastContentEntry.type === 'tool' && lastContentEntry.content === evt.streamingOutput)) {
                    item.contentHistory.push({ type: 'tool', content: evt.streamingOutput });
                }
            }
        }
        else if (evt.subtype === 'label_update') {
            // Update the tool's label with a better description (e.g., from child session title)
            item.label = evt.toolLabel;
            // Also update the args.description in the payload
            const existingPayload = item.payload ?? {};
            const existingArgs = existingPayload.args ?? {};
            item.payload = {
                ...existingPayload,
                args: { ...existingArgs, description: evt.toolLabel },
            };
        }
        else if (evt.subtype === 'thinking_delta') {
            // Accumulate thinking text from child session for Task tools
            if (isSubagentItem(item.tool, item.toolName) && evt.thinkingDelta) {
                if (!item.thinkingHistory) {
                    item.thinkingHistory = '';
                }
                item.thinkingHistory += evt.thinkingDelta;
                // Also add to structured content history for expanded view
                if (!item.contentHistory) {
                    item.contentHistory = [];
                }
                // Append to the last thinking entry if it exists, otherwise create new
                const lastEntry = item.contentHistory[item.contentHistory.length - 1];
                if (lastEntry && lastEntry.type === 'thinking') {
                    lastEntry.content += evt.thinkingDelta;
                }
                else {
                    // Create new thinking entry with start timestamp
                    item.contentHistory.push({
                        type: 'thinking',
                        content: evt.thinkingDelta,
                        startedAtMs: evt.timestampMs ?? Date.now()
                    });
                }
            }
        }
        else if (evt.subtype === 'text_delta') {
            // Accumulate text from child session for Task tools
            if (isSubagentItem(item.tool, item.toolName) && evt.textDelta) {
                // Add to structured content history for expanded view
                if (!item.contentHistory) {
                    item.contentHistory = [];
                }
                // Complete any active thinking entry before adding text
                const lastContentEntry = item.contentHistory[item.contentHistory.length - 1];
                if (lastContentEntry && lastContentEntry.type === 'thinking' && !lastContentEntry.completedAtMs) {
                    lastContentEntry.completedAtMs = evt.timestampMs ?? Date.now();
                }
                // Append to the last text entry if it exists, otherwise create new
                if (lastContentEntry && lastContentEntry.type === 'text') {
                    lastContentEntry.content += evt.textDelta;
                }
                else {
                    item.contentHistory.push({ type: 'text', content: evt.textDelta });
                }
            }
        }
        else if (evt.subtype === 'completed') {
            // Complete any active thinking entry when tool completes
            if (item.contentHistory) {
                const lastContentEntry = item.contentHistory[item.contentHistory.length - 1];
                if (lastContentEntry && lastContentEntry.type === 'thinking' && !lastContentEntry.completedAtMs) {
                    lastContentEntry.completedAtMs = evt.timestampMs ?? Date.now();
                }
            }
            item.status = 'completed';
            if (item.completedAtMs === undefined) {
                item.completedAtMs = evt.timestampMs ?? Date.now();
            }
            this.dispelPermissionRequest(item);
            const existingPayload = item.payload ?? {};
            // Merge args from started event with args from completed event
            // The completed event may have more complete args (e.g., old_string/new_string for edits)
            const existingArgs = existingPayload.args ?? {};
            const newArgs = evt.args ?? {};
            const mergedArgs = { ...existingArgs, ...newArgs };
            item.payload = {
                args: mergedArgs,
                ...(evt.projectPath || existingPayload.projectPath
                    ? { projectPath: evt.projectPath ?? existingPayload.projectPath }
                    : {}),
                result: evt.result,
                ...(existingPayload.turnFileSnapshot ? { turnFileSnapshot: existingPayload.turnFileSnapshot } : {}),
                ...(existingPayload.streamingOutput ? { streamingOutput: existingPayload.streamingOutput } : {}),
            };
        }
        else if (evt.subtype === 'cancelled' || evt.subtype === 'skipped') {
            item.status = evt.subtype;
            if (item.completedAtMs === undefined) {
                item.completedAtMs = evt.timestampMs ?? Date.now();
            }
            this.dispelPermissionRequest(item);
            const existingPayload = item.payload ?? {};
            const existingArgs = existingPayload.args ?? {};
            const newArgs = evt.args ?? {};
            const mergedArgs = { ...existingArgs, ...newArgs };
            item.payload = {
                args: mergedArgs,
                ...(existingPayload.turnFileSnapshot ? { turnFileSnapshot: existingPayload.turnFileSnapshot } : {}),
                ...(evt.projectPath || existingPayload.projectPath
                    ? { projectPath: evt.projectPath ?? existingPayload.projectPath }
                    : {}),
                ...(evt.result !== undefined
                    ? { result: evt.result }
                    : existingPayload.result !== undefined
                        ? { result: existingPayload.result }
                        : {}),
                ...(evt.streamingOutput || existingPayload.streamingOutput
                    ? { streamingOutput: evt.streamingOutput ?? existingPayload.streamingOutput }
                    : {}),
            };
        }
        if (usesInterleavedBatches && this.toolsInInterleaved.has(item.key)) {
            this.markInterleavedItemActivity(runId, item.key, evt.timestampMs);
        }
    }
    /**
     * Drop the approval card from a tool item once the runtime has
     * confirmed a new lifecycle state (started / completed / cancelled /
     * skipped). Centralised so future lifecycle additions can't forget
     * to dispel a stale prompt and leave the renderer wedged on an
     * approval UI for a tool that's already moved on.
     */
    dispelPermissionRequest(item) {
        if (item.permissionRequest) {
            item.permissionRequest = undefined;
        }
    }
    applyResultEvent(runId, timestampMs) {
        // Mark all assistants for this run as complete
        const assistants = this.assistantListByRunId.get(runId) ?? [];
        for (const item of assistants) {
            item.isFinal = true;
        }
        this.activeAssistantByRunId.delete(runId);
        // Mark all thinking for this run as complete
        this.completeThinkingItemsForRun(runId, timestampMs);
        // Mark all in-progress tools for this run as completed
        // This ensures tools don't get stuck in "started" state when the run ends.
        // Background rows are exempt (same rule as settleAbandonedItemsForPreviousRuns):
        // the turn legitimately ends while a backgrounded command/subagent still
        // runs, and its row must stay live until its own lifecycle event settles it
        // (task completion, or the explicit cancel sweep on user stop/teardown).
        for (const tool of this.toolByCallId.values()) {
            if (tool.runId !== runId)
                continue;
            if (tool.permissionRequest) {
                this.dispelPermissionRequest(tool);
                tool.status = 'cancelled';
                tool.completedAtMs ??= timestampMs ?? Date.now();
            }
            else if (isInProgressToolStatus(tool.status) && !tool.tool?.background) {
                tool.status = 'completed';
                tool.completedAtMs ??= timestampMs ?? Date.now();
            }
        }
        this.closeCurrentInterleavedBatch(runId, timestampMs);
    }
    systemItems = [];
    applySystemEvent(evt, runId) {
        if (evt.display === 'status') {
            this.closeCurrentInterleavedBatch(runId, evt.timestampMs, { preferLastActivity: true });
            this.completeActiveThinking(runId, evt.timestampMs);
        }
        const item = {
            kind: 'system',
            key: this.nextKey('system'),
            level: evt.level,
            message: evt.message,
            display: evt.display,
            presentation: evt.presentation,
            details: evt.details,
            runId,
        };
        if (evt.display === 'status') {
            this.splitActiveAssistantAtCurrentItem(runId);
        }
        this.systemItems.push(item);
    }
    errorItems = [];
    applyErrorEvent(evt, runId) {
        // Get source from event's __adapter field or from processor's adapterId
        const evtWithAdapter = evt;
        const source = evtWithAdapter.__adapter || this.adapterId;
        // Mark all in-progress tools for this run as completed when error occurs
        // This prevents tools from being stuck in "started" state and getting
        // displaced by the sort logic that pushes in-progress tools to the end.
        // Background rows are exempt: a turn error does not stop the backgrounded
        // command/subagent, whose row settles through its own lifecycle events.
        for (const [, tool] of this.toolByCallId) {
            if (tool.runId === runId && isInProgressToolStatus(tool.status) && !tool.tool?.background) {
                tool.status = 'completed';
                if (tool.completedAtMs === undefined) {
                    tool.completedAtMs = evt.timestampMs ?? Date.now();
                }
                tool.payload = { ...(tool.payload || {}), error: { message: evt.message } };
            }
        }
        const lastError = this.errorItems[this.errorItems.length - 1];
        if (lastError?.runId === runId && lastError.message === evt.message && lastError.source === source) {
            return;
        }
        this.errorItems.push({
            kind: 'error',
            key: this.nextKey('error'),
            runId,
            message: evt.message,
            source,
            ...(evt.details ? { details: evt.details } : {}),
        });
    }
    logItems = [];
    applyLogEvent(evt, runId) {
        this.logItems.push({
            kind: 'log',
            key: this.nextKey('log'),
            runId,
            text: evt.text,
            source: evt.source,
        });
    }
    // ============================================================================
    // Private: Cache Rebuilding
    // ============================================================================
    finalizeActiveItems() {
        // Complete any remaining active thinking items
        for (const [_runId, thinkingItem] of this.thinkingByRunId.entries()) {
            if (!thinkingItem.isComplete) {
                thinkingItem.isComplete = true;
                if (!thinkingItem.completedAtMs) {
                    thinkingItem.completedAtMs = Date.now();
                }
            }
        }
        this.thinkingByRunId.clear();
        // Complete any remaining active interleaved batches (Codex)
        // This ensures "Exploring" shimmer stops when streaming stops (e.g., user stops message)
        for (const batches of this.interleavedBatchesByRunId.values()) {
            for (const batch of batches) {
                if (!batch.isComplete && batch.items.length > 0) {
                    batch.isComplete = true;
                    if (!batch.completedAtMs) {
                        batch.completedAtMs = batch.lastActivityAtMs ?? Date.now();
                    }
                }
            }
        }
    }
    rebuildCache() {
        // Collect all items in order
        // IMPORTANT: We shallow-clone items so React.memo sees new references
        // when properties change. The processor mutates items in-place, so without
        // cloning, prev and next in React.memo comparisons would be the same object.
        const items = [];
        // Add thinking items (shallow clone to create new references)
        for (const list of this.thinkingListByRunId.values()) {
            for (const item of list) {
                items.push({ ...item });
            }
        }
        // Add assistant items (shallow clone)
        let assistantCount = 0;
        for (const list of this.assistantListByRunId.values()) {
            assistantCount += list.length;
            for (const item of list) {
                items.push({ ...item });
            }
        }
        // Add tool items (shallow clone)
        for (const item of this.toolByCallId.values()) {
            items.push({ ...item });
        }
        // Add system, error, log items (shallow clone)
        for (const item of this.systemItems) {
            items.push({ ...item });
        }
        for (const item of this.errorItems) {
            items.push({ ...item });
        }
        for (const item of this.logItems) {
            items.push({ ...item });
        }
        // Sort items by their key counter, but push in-progress tools to the end
        // This ensures completed items appear in the order they were created,
        // while still-running items appear last (as they're still in progress)
        //
        // Background task rows (backgrounded subagents/commands) are exempt: they
        // stay running long after later text streams, so floating them would
        // permanently detach them from the text that introduced them — anchor
        // those in creation order instead.
        const floatsAsInProgressTool = (item) => item.kind === 'tool' &&
            isInProgressToolStatus(item.status) &&
            !item.tool?.background;
        items.sort((a, b) => {
            const aNum = parseInt(a.key.split('-').pop() ?? '0', 10);
            const bNum = parseInt(b.key.split('-').pop() ?? '0', 10);
            const aIsInProgressTool = floatsAsInProgressTool(a);
            const bIsInProgressTool = floatsAsInProgressTool(b);
            if (aIsInProgressTool !== bIsInProgressTool) {
                // In-progress tools go to the end
                return aIsInProgressTool ? 1 : -1;
            }
            // Otherwise, maintain creation order
            return aNum - bNum;
        });
        // Group explore tools and nest within thinking
        this.cachedItems = this.groupAndNestItems(items);
        this.cachedRuns = this.groupIntoRuns(this.cachedItems);
        this.isDirty = false;
    }
    /**
     * Groups items for output.
     * For adapters with interleaved batches (Codex, Claude Code): Creates InterleavedExploreItems.
     * For other agents: Returns items unchanged.
     */
    groupAndNestItems(items) {
        // Grouping only matters once some event actually batched; when no run
        // used interleaved mode the maps are empty and pass-through is identical.
        const usesInterleavedBatches = this.interleavedBatchesByRunId.size > 0
            || this.interleavedMode() !== 'off';
        const grouped = [];
        if (usesInterleavedBatches) {
            const result = groupInterleavedBatches(items, this.interleavedBatchesByRunId, this.toolsInInterleaved, { skipBashWithoutCommand: true });
            return result;
        }
        // Standard item processing for adapters without interleaved batches (no nesting or explore grouping)
        for (const item of items) {
            grouped.push(item);
        }
        return grouped;
    }
    groupIntoRuns(items) {
        const runs = [];
        let currentRun = null;
        let currentRunId = null;
        // Keys are derived from the run id, not from the run's position in this
        // pass. A positional key changes for every later run whenever a run is
        // added or reordered earlier in the list (a background-task follow-up turn,
        // a buffered flush on tab return), and a changed key makes React remount
        // that run's entire subtree: drawer, rows, text drains and entrance fades.
        const runOrdinalByRunId = new Map();
        const ensureRun = (runId) => {
            if (!currentRun || currentRun.runId !== runId) {
                const ordinal = runOrdinalByRunId.get(runId) ?? 0;
                runOrdinalByRunId.set(runId, ordinal + 1);
                currentRun = {
                    key: ordinal === 0 ? `agent-run-${runId}` : `agent-run-${runId}-${ordinal}`,
                    runId,
                    turnIndex: runs.length,
                    items: [],
                };
                runs.push(currentRun);
            }
            return currentRun;
        };
        for (const item of items) {
            const itemRunId = typeof item.runId === 'string'
                ? item.runId
                : null;
            if (itemRunId && itemRunId !== currentRunId) {
                currentRun = null;
            }
            const targetRunId = itemRunId ?? currentRunId ?? 'default';
            const run = ensureRun(targetRunId);
            currentRunId = run.runId;
            run.items.push(item);
        }
        return runs;
    }
}
/**
 * Create a new incremental processor instance.
 * Each chat session should have its own processor instance.
 */
export function createIncrementalProcessor() {
    return new IncrementalAgentProcessor();
}
/**
 * Stateless one-shot wrapper: build agent items from a full event list using a
 * throwaway processor. Use for `useMemo`-style call sites that don't keep a
 * persistent session (e.g. ChatWindow agent run derivations, planning view).
 *
 * Long-lived sessions should construct an `IncrementalAgentProcessor` directly
 * to keep the O(k) incremental advantage.
 */
export function buildAgentItemsOnce(events, options) {
    return new IncrementalAgentProcessor().processEvents(events, options).items;
}
/**
 * Stateless one-shot wrapper: full processed agent data (events + items + runs).
 */
export function processAgentDataOnce(events, options) {
    return new IncrementalAgentProcessor().processEvents(events, options);
}
