import { linkTarget } from "./link-target"
import { directoryArgument, type DirectoryNavigation } from "./directories"
import { needsLocalWakefulness, type PowerControl } from "./power-control"
import { parseHandoffArgument } from "./handoff-command"
import type {
  HandoffPhase,
  MachineNavigation,
  MachineRuntime,
} from "./machines"
import { threadContext } from "./thread-context"
import {
  submissionConversation,
  submissionPresentationChange,
} from "./submission-presentation"
import { agentRoster, agentRosterRoot } from "./agent-roster"
import { compactionBlockReason } from "./compaction"
import { executeGoalCommand } from "./goal-command"
import {
  SideChatCoordinator,
  currentSideChat,
  sideChatForChild,
  sideChatForThread,
  type SideChatAction,
} from "./side-chat"
import {
  adjacentSearchMatch,
  defaultTranscriptWindowPolicy,
  findSearchMatches,
  firstContentPoint,
  moveByMessage,
  moveByWord,
  moveBySemanticBlock,
  moveByUrl,
  referenceText,
  selectedText,
  urlAt,
  urlCandidateInScope,
  urlCandidates,
  graphemeCount,
  TranscriptRuntime,
  type LogicalPoint,
  type TranscriptDamage,
  type TranscriptRevealRequest,
  type TranscriptRuntimeInput,
  type TranscriptState,
  type UrlCandidate,
} from "@vimex/transcript"
import {
  isThemeName,
  themeNames,
  type PreferenceStore,
} from "./display-preferences"
import {
  parseCommand,
  reduceInteraction,
  validateCommand,
  resolveCommandName,
  commandDescriptors,
  type ExCommand,
} from "@vimex/interaction"
import {
  captureLocalState,
  emptyLocalState,
  localViewChanged,
  restoreThreadView,
  sameLocalState,
  type LocalState,
  type SavedThreadView,
} from "./local-state"
import {
  captureWorkbenchLifecycle,
  workbenchLifecycleChanged,
  workbenchLifecycleSignature,
  type WorkbenchLifecycleSnapshot,
} from "./workbench-observation"
import {
  captureWorkbenchLayout,
  captureWorkbenchPresentation,
  captureWorkbenchPublicationContext,
  threadForPresentation,
  workbenchLayoutChanged,
  workbenchPresentationChanged,
  type WorkbenchLayoutSnapshot,
  type WorkbenchPublicationContext,
  type WorkbenchPublicationHost,
} from "./workbench-publications"
import {
  initialWorkbench,
  activeWorkspace,
  createWorkspace,
  type ThreadWorkspace,
  type WorkbenchState,
  type WorkbenchCommand,
  type WorkbenchEffect,
} from "./workbench-state"
import { transitionWorkbench } from "./reduce-workbench"
import {
  forkBoundary,
  itemId,
  persistentConversationTurnIds,
  previewTitle,
  threadId,
  turnItemIdsHave,
  type ThreadId,
  type TurnId,
  type ItemId,
  type ConversationEvent,
} from "@vimex/conversation"
import type {
  ConversationGateway,
  MentionCandidate,
  MentionSearchKind,
  SessionSnapshot,
} from "@vimex/conversation"
import type { ApprovalGateway } from "@vimex/approvals"
import type { RuntimeConnection, RuntimeEvent } from "./runtime-connection"
import type { AvailableModel, ModelCatalog } from "./model-catalog"
import type {
  WorkbenchActions,
  TranscriptAction,
  TranscriptPresentationHost,
  TranscriptPresentationId,
} from "./workbench-actions"
import { validateAnswers } from "@vimex/approvals"
import type { DisplayPreferences } from "./display-preferences"
import { createRpcEventReplay } from "./rpc-event-replay"
import {
  NavigationHistory,
  navigationLocation,
  restoreNavigationLocation,
  hasRecordedJump,
  type NavigationLocation,
} from "./navigation-history"
import { invalidateRuntimeState } from "./runtime-recovery"
import {
  ConversationIngress,
  type ConversationIngressScheduler,
} from "./conversation-ingress"
import type { ConversationState } from "@vimex/conversation"
import { bindProvisionalWorkspace } from "./session-binding"
import {
  captureStartupReadiness,
  type StartupReadiness,
} from "./startup-readiness"

export interface ResumeCommandTarget {
  thread: string
  cwd: string
  machine: string
}

export interface ControllerPorts {
  directories?: DirectoryNavigation
  machines?: MachineNavigation
  conversation: ConversationGateway
  approvals: ApprovalGateway
  connection: RuntimeConnection
  models: ModelCatalog
  resolveDirectory(base: string, path: string): string
  clipboard: { writeText(text: string): Promise<void> }
  formatResumeCommand?(target: ResumeCommandTarget): Promise<string>
  images?: {
    fromClipboard(): Promise<{ label: string; path: string } | undefined>
    fromPath(path: string): Promise<{ label: string; path: string }>
  }
  openUrl(url: string): Promise<void>
  quit(): void
  /** Legacy broad observer retained for compatibility and tests. */
  onState?(state: WorkbenchState): void
  onLocalState?(state: LocalState, machineId?: string): void
  onLifecycle?(state: WorkbenchLifecycleSnapshot): void
  onPerformanceMark?(mark: {
    kind: "submit" | "navigation"
    phase:
      | "accepted"
      | "attempted"
      | "input"
      | "state_published"
      | "adapter_start"
      | "request_sent"
      | "next_thread_activity"
      | "next_thread_content"
      | "next_thread_content_committed"
    operationId?: string
    burstId?: string
    atMs: number
    detail?: {
      transcriptItems?: number
      visibleBlocks?: number
      action?: Parameters<
        NonNullable<WorkbenchActions["performanceNavigationInput"]>
      >[0]
    }
  }): void
  exportPerformance?(): Promise<string>
  accountStatus?(): Promise<string>
  localState?: LocalState
  power?: PowerControl
  preferences?: PreferenceStore
  busySubmit?: "queue" | "steer"
  conversationIngressScheduler?: ConversationIngressScheduler
  conversationIngressCadenceMs?: number
}
const profiledNavigationCommands = new Set([
  "cursor.move",
  "cursor.reveal",
  "jump.to",
  "jump.back",
  "jump.forward",
  "mark.jump",
  "search.jump",
  "viewport.anchor",
  "tail.attach",
])
const navigationBurstIdleMs = 120
const navigationBurstAssociationMs = 250
function isNonUserContentEvent(
  event: ConversationEvent,
  conversation?: ConversationState,
): boolean {
  if (event.type === "item.started" || event.type === "item.completed")
    return event.item.kind !== "user"
  if (event.type !== "item.delta" || !conversation) return false
  const kind = conversation.items[event.itemId]?.kind
  return kind !== undefined && kind !== "user"
}
interface TranscriptRuntimeHint {
  canonicalOnly?: boolean
  canonicalDamageByThread?: Readonly<Record<string, TranscriptDamage>>
  reveal?: {
    threadId: ThreadId
    presentationId: TranscriptPresentationId
    request: TranscriptRevealRequest
  }
  foldItemIds?: readonly ItemId[]
}

/** Returns bounded damage only when pre-event chronology proves a local change or tail admission. */
export function incrementalConversationEventDamage(
  conversation: ConversationState | undefined,
  event: ConversationEvent,
): Extract<TranscriptDamage, { kind: "blocks" }> | undefined {
  if (event.type === "item.delta")
    return { kind: "blocks", itemIds: [event.itemId] }
  if (!conversation) return undefined
  // A lifecycle report can also update an earlier child assignment row.
  if (
    (event.type === "item.started" || event.type === "item.completed") &&
    event.item.kind === "agent"
  )
    return undefined
  if (event.type === "turn.started") {
    return conversation.turns[event.turnId]
      ? undefined
      : { kind: "blocks", itemIds: [] }
  }
  if (event.type === "item.started") {
    const turn = conversation.turns[event.item.turnId]
    return !conversation.items[event.item.id] &&
      turn?.status === "running" &&
      conversation.turnIds.at(-1) === event.item.turnId &&
      !turnItemIdsHave(turn.itemIds, event.item.id)
      ? { kind: "blocks", itemIds: [event.item.id] }
      : undefined
  }
  if (event.type === "turn.completed") {
    const turn = conversation.turns[event.turnId]
    return turn?.status === "running" &&
      conversation.activeTurnId === event.turnId &&
      conversation.turnIds.at(-1) === event.turnId &&
      turn.itemIds.length <= 1
      ? { kind: "blocks", itemIds: [] }
      : undefined
  }
  if (event.type !== "item.completed") return undefined
  const existing = conversation.items[event.item.id]
  const turn = conversation.turns[event.item.turnId]
  return existing?.turnId === event.item.turnId &&
    Boolean(turn && turnItemIdsHave(turn.itemIds, event.item.id))
    ? { kind: "blocks", itemIds: [event.item.id] }
    : undefined
}

export class VimexController
  implements
    WorkbenchActions,
    TranscriptPresentationHost,
    WorkbenchPublicationHost
{
  private state = initialWorkbench()
  private draftPublicationBefore?: WorkbenchState
  private draftPublicationTimer?: ReturnType<typeof setTimeout>

  flushDraft = (): void => {
    if (this.draftPublicationBefore) this.setState(this.state)
  }

  private takeDraftPublication(): WorkbenchState | undefined {
    const before = this.draftPublicationBefore
    this.draftPublicationBefore = undefined
    if (this.draftPublicationTimer) clearTimeout(this.draftPublicationTimer)
    this.draftPublicationTimer = undefined
    return before
  }
  private backgroundTerminalRequest = 0
  private readonly ingress: ConversationIngress
  private readonly transcriptRuntimes = new Map<
    TranscriptPresentationId,
    TranscriptRuntime
  >()
  /** Invalidates an older presentation pass when a runtime listener mutates authority reentrantly. */
  private runtimeSyncEpoch = 0
  private readonly urlChoiceIndexes = new WeakMap<
    readonly UrlCandidate[],
    Readonly<{
      members: WeakSet<object>
      firstByUrl: ReadonlyMap<string, UrlCandidate>
    }>
  >()
  private linkPreviewRequest?: AbortController
  private revealRevision = 0
  private readonly sides = new SideChatCoordinator({
    state: () => this.state,
    update: (side) => {
      let next = {
        ...this.state,
        sideChats: { ...this.state.sideChats, [side.parentId]: side },
      }
      const workspace = side.threadId
        ? next.workspaces[side.threadId]
        : undefined
      if (side.status === "quitting" && side.threadId && workspace)
        next = {
          ...next,
          workspaces: {
            ...next.workspaces,
            [side.threadId]: {
              ...workspace,
              composer: {
                ...workspace.composer,
                outbox: workspace.composer.outbox.map((message) =>
                  message.status === "queued"
                    ? {
                        ...message,
                        status: "failed" as const,
                        reason:
                          "Canceled because side chat is quitting; retry explicitly if retirement fails",
                      }
                    : message,
                ),
              },
            },
          },
        }
      this.setState(next)
    },
    discard: (parent) => {
      const sideChats = { ...this.state.sideChats }
      delete sideChats[parent]
      this.setState({ ...this.state, sideChats })
    },
    remove: (parent, retired) => {
      this.ingress.flush()
      const sideRuntime = this.transcriptRuntimes.get("side")
      if (sideRuntime?.getThreadId() === retired) {
        sideRuntime.dispose()
        this.transcriptRuntimes.delete("side")
      }
      const sideChats = { ...this.state.sideChats }
      delete sideChats[parent]
      const summaries = { ...this.state.summaries }
      delete summaries[retired]
      const workspaces = { ...this.state.workspaces }
      delete workspaces[retired]
      this.navigationHistory.removeThread(retired)
      this.loaded.delete(retired)
      this.buffered.delete(retired)
      const approvals = {
        order: this.state.approvals.order.filter(
          (id) => this.state.approvals.byId[id]?.threadId !== retired,
        ),
        byId: Object.fromEntries(
          Object.entries(this.state.approvals.byId).filter(
            ([, approval]) => approval.threadId !== retired,
          ),
        ),
      }
      const compactingThreads = { ...this.state.compactingThreads }
      delete compactingThreads[retired]
      const interruptingTurns = { ...this.state.interruptingTurns }
      delete interruptingTurns[retired]
      const questions = Object.fromEntries(
        Object.entries(this.state.questions).filter(
          ([, request]) => request.threadId !== retired,
        ),
      )
      this.setState({
        ...this.state,
        sideChats,
        summaries,
        workspaces,
        approvals,
        questions,
        compactingThreads,
        interruptingTurns,
        threadOrder: this.state.threadOrder.filter((id) => id !== retired),
        favoriteThreadIds: this.state.favoriteThreadIds.filter(
          (id) => id !== retired,
        ),
        agentRelationships: this.state.agentRelationships.filter(
          (link) => link.childId !== retired && link.parentId !== retired,
        ),
        retiredSideThreadIds: [
          ...new Set([...this.state.retiredSideThreadIds, retired]),
        ],
      })
    },
    focus: (id) => {
      this.historyNavigation = undefined
      return this.navigateThread(id)
    },
    hydrate: (snapshot) => this.hydrate(snapshot, false),
    fork: async (parent) => {
      if (!this.ports.conversation.forkSideThread)
        throw new Error("This runtime cannot create side chats")
      const epoch = this.runtimeEpoch
      const snapshot = await this.ports.conversation.forkSideThread(parent)
      if (!this.currentRuntime(epoch))
        throw new Error("Runtime changed while creating side chat")
      return snapshot
    },
    retire: async (id) => {
      if (!this.ports.conversation.retireThread)
        throw new Error("This runtime cannot retire side chats")
      const epoch = this.runtimeEpoch
      const assertRuntime = () => {
        if (!this.currentRuntime(epoch))
          throw new Error("Runtime changed while quitting side chat")
      }
      await Promise.all([
        ...(this.threadContinuations.get(id) ?? []),
        this.threadMutations.get(id)?.catch(() => {}),
      ])
      assertRuntime()
      if (!this.loaded.has(id)) {
        const epoch = this.runtimeEpoch
        const snapshot = await this.ports.conversation.resumeThread(id)
        if (!this.currentRuntime(epoch))
          throw new Error("Runtime changed while quitting side chat")
        this.hydrate(snapshot, false)
      }
      if (!sideChatForChild(this.state, id)?.ephemeral)
        await this.ports.conversation.clearGoal?.(id)
      assertRuntime()
      const turn = this.state.workspaces[id]?.conversation.activeTurnId
      if (turn) await this.ports.conversation.interruptTurn(id, turn)
      assertRuntime()
      await this.ports.conversation.retireThread(id)
      assertRuntime()
    },
    send: (id, text) => {
      const epoch = this.runtimeEpoch
      const pending = this.launch(async () => {
        await this.threadMutations.get(id)?.catch(() => {})
        if (!this.currentRuntime(epoch) || this.state.machineChanging) return
        if (!this.loaded.has(id)) {
          this.notice(
            "Open the side chat successfully before sending a question",
          )
          return
        }
        const draft = this.state.workspaces[id]?.composer
        this.dispatch({ type: "composer.change", threadId: id, text })
        this.dispatch({
          type: "composer.submit",
          threadId: id,
          intent: "next-turn",
          clientMessageId: crypto.randomUUID(),
        })
        if (draft?.text)
          this.dispatch({
            type: "composer.change",
            threadId: id,
            text: draft.text,
            cursorOffset: draft.cursorOffset,
          })
      })
      this.trackContinuation(id, pending)
    },
    quote: (id, text) => {
      const previous = this.state.workspaces[id]?.composer.text ?? ""
      const next = `${previous}${previous ? "\n\n" : ""}${text
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")}`
      this.dispatch({
        type: "composer.change",
        threadId: id,
        text: next,
        cursorOffset: next.length,
      })
      this.dispatch({
        type: "interaction.command",
        threadId: id,
        command: { type: "focus.set", surface: "composer" },
      })
    },
    presentedTranscript: (id) => {
      const context = this.presentationContext("side")
      return context?.threadId === id ? context.transcript : undefined
    },
    notice: (message) => this.notice(message),
    launch: (operation) => {
      this.launch(operation)
    },
  })
  sideChat = (action: SideChatAction, question?: string): void =>
    this.sides.action(action, question)
  anchorThread = (
    id: ThreadId,
    point: LogicalPoint,
    preferredScreenRow: number,
  ): void => {
    this.dispatch({
      type: "transcript.command",
      threadId: id,
      command: { type: "viewport.anchor", point, preferredScreenRow },
    })
  }
  private readonly listeners = new Set<() => void>()
  private readonly layoutListeners = new Set<() => void>()
  private readonly presentationListeners: Record<
    TranscriptPresentationId,
    Set<() => void>
  > = { main: new Set(), side: new Set() }
  private layoutSnapshot!: WorkbenchLayoutSnapshot
  private publicationContext!: WorkbenchPublicationContext
  private readonly presentationSnapshots = new Map<
    TranscriptPresentationId,
    WorkbenchState
  >()
  private readonly pending = new Set<Promise<void>>()
  private readonly threadContinuations = new Map<ThreadId, Set<Promise<void>>>()
  private readonly loaded = new Set<ThreadId>()
  private catalogThreadIds = new Set<ThreadId>()
  private agentCatalogRevision = 0
  private sessionCatalogRequest?: Promise<void>
  private readonly buffered = new Map<ThreadId, ConversationEvent[]>()
  private readonly resumes = new Map<ThreadId, Promise<SessionSnapshot>>()
  private unsubscribe?: () => void
  private catalogRequest?: {
    epoch: number
    promise: Promise<readonly AvailableModel[]>
  }
  private readonly navigationHistory = new NavigationHistory()
  private historyNavigation?: { queue: ("back" | "forward")[] }
  private navigationRevision = 0
  private initialization?: Promise<void>
  private initializationSettled = false
  private initialResume?: string
  private initialResumeMode?: "picker" | "last"
  private initialStartAttempted = false
  private readonly machineStates = new Map<
    string,
    { state: WorkbenchState; localState: LocalState }
  >()
  private handoffBrowseRequest = 0
  private unsubscribePower?: () => void
  private machineManagementPending = false
  private restartPending = false
  private restartBarrier?: Promise<void>
  private runtimeEpoch = 0
  private readonly answering = new Map<string, symbol>()
  private readonly pendingImages = new Map<ThreadId, number>()
  private readonly pendingSubmitActivity = new Map<
    ThreadId,
    {
      operationId: string
      nextThreadActivity: boolean
      nextThreadContent: boolean
      nextThreadContentCommitted: boolean
    }
  >()
  private navigationPerformanceSequence = 0
  private navigationBurstSequence = 0
  private activeNavigationBurst?: { id: string; lastInputAtMs: number }
  private pendingNavigationInput?: { operationId: string; atMs: number }
  private readonly threadMutations = new Map<ThreadId, Promise<void>>()
  private preferenceTail: Promise<void> = Promise.resolve()
  private preferenceRevision = 0
  private desiredPreferences?: DisplayPreferences
  private recoveryViews: Record<string, SavedThreadView> = {}
  private initialDirectory?: string
  private initialModel?: string
  private closing = false
  private closePromise?: Promise<void>
  private localStateSnapshot: LocalState
  private lifecycleSignature: string
  private signalClosing!: () => void
  private readonly closingSignal = new Promise<void>((resolve) => {
    this.signalClosing = resolve
  })
  constructor(private readonly ports: ControllerPorts) {
    this.ingress = new ConversationIngress(
      (events) => this.commitConversationEvents(events),
      {
        scheduler: ports.conversationIngressScheduler,
        cadenceMs: ports.conversationIngressCadenceMs,
        onError: (error) =>
          this.notice(error instanceof Error ? error.message : String(error)),
      },
    )
    this.state = {
      ...this.state,
      machine: ports.machines?.current,
      machines: ports.machines?.list(),
      favoriteThreadIds: [
        ...new Set(ports.localState?.favoriteThreadIds ?? []),
      ].map(threadId),
      sideChats: Object.freeze(
        Object.fromEntries(
          Object.entries(ports.localState?.sideChats ?? {}).map(
            ([id, side]) => [
              id,
              side.inheritedTurnIds
                ? {
                    ...side,
                    inheritedTurnIds: persistentConversationTurnIds(
                      side.inheritedTurnIds,
                    ),
                  }
                : side,
            ],
          ),
        ),
      ),
      retiredSideThreadIds: (ports.localState?.retiredSideThreadIds ?? []).map(
        threadId,
      ),
    }
    if (ports.power) {
      this.state = { ...this.state, power: ports.power.getSnapshot() }
      this.unsubscribePower = ports.power.subscribe(() => {
        const power = ports.power!.getSnapshot()
        this.setState({
          ...this.state,
          power,
          ...(power.error
            ? { error: `Caffeinate unavailable: ${power.error}` }
            : {}),
        })
      })
    }
    if (ports.preferences) {
      this.desiredPreferences = ports.preferences.initial
      this.state = { ...this.state, preferences: ports.preferences.initial }
    }
    this.localStateSnapshot = ports.localState ?? emptyLocalState()
    this.lifecycleSignature = workbenchLifecycleSignature(
      captureWorkbenchLifecycle(this.state),
    )
    this.publicationContext = captureWorkbenchPublicationContext(this.state)
    this.layoutSnapshot = captureWorkbenchLayout(
      this.state,
      this.publicationContext,
    )
    this.presentationSnapshots.set(
      "main",
      captureWorkbenchPresentation(this.state, "main", this.publicationContext),
    )
    this.presentationSnapshots.set(
      "side",
      captureWorkbenchPresentation(this.state, "side", this.publicationContext),
    )
  }
  private performanceMark(
    kind: "submit" | "navigation",
    phase:
      | "accepted"
      | "attempted"
      | "input"
      | "state_published"
      | "adapter_start"
      | "request_sent"
      | "next_thread_activity"
      | "next_thread_content"
      | "next_thread_content_committed",
    operationId: string,
    detail?: {
      transcriptItems?: number
      visibleBlocks?: number
      action?: Parameters<
        NonNullable<WorkbenchActions["performanceNavigationInput"]>
      >[0]
    },
    burstId?: string,
  ): void {
    if (!this.ports.onPerformanceMark) return
    const atMs = performance.now()
    try {
      this.ports.onPerformanceMark({
        kind,
        phase,
        operationId,
        ...(burstId ? { burstId } : {}),
        atMs,
        detail,
      })
    } catch {
      // Measurements must never affect an interaction.
    }
  }
  private navigationPerformanceDetail(
    state: WorkbenchState,
    thread?: ThreadId,
  ): { transcriptItems?: number; visibleBlocks?: number } {
    const target = thread ?? state.activeThreadId
    const transcriptItems = target
      ? state.workspaces[target]?.transcript.order.length
      : undefined
    const presentation = this.activeTranscriptPresentation()
    const runtime = presentation
      ? this.transcriptRuntimes.get(presentation)
      : undefined
    const visibleBlocks =
      runtime && runtime.getThreadId() === target
        ? runtime.getSnapshot().window.blocks.length
        : undefined
    return { transcriptItems, visibleBlocks }
  }
  performanceNavigationInput: NonNullable<
    WorkbenchActions["performanceNavigationInput"]
  > = (action) => {
    if (!this.ports.onPerformanceMark || this.closing) return
    const atMs = performance.now()
    if (
      !this.activeNavigationBurst ||
      atMs - this.activeNavigationBurst.lastInputAtMs > navigationBurstIdleMs
    )
      this.activeNavigationBurst = {
        id: `navigation-burst-${++this.navigationBurstSequence}`,
        lastInputAtMs: atMs,
      }
    else this.activeNavigationBurst.lastInputAtMs = atMs
    const operationId = `navigation-${++this.navigationPerformanceSequence}`
    this.pendingNavigationInput = { operationId, atMs }
    this.performanceMark(
      "navigation",
      "input",
      operationId,
      { action },
      this.activeNavigationBurst.id,
    )
  }
  getSnapshot = (): WorkbenchState => this.state
  getStartupReadiness = (): StartupReadiness =>
    captureStartupReadiness(this.state)

  /** Creates the local-first workspace that makes the composer usable before Codex is ready. */
  prepareDraft(
    cwd: string,
    model?: string,
    saved?: import("./local-state").SavedThreadView,
  ): void {
    if (this.closing || this.state.provisionalThreadIds.length) return
    const id = threadId(`local-${crypto.randomUUID()}`)
    this.setState({
      ...this.state,
      activeThreadId: id,
      provisionalThreadIds: [id],
      threadOrder: [id, ...this.state.threadOrder],
      summaries: {
        ...this.state.summaries,
        [id]: {
          id,
          title: "new session",
          titleSource: "untitled",
          model: model ?? "",
          reasoningEffort: "",
          cwd,
          status: "idle",
          canAcceptDirectInput: true,
        },
      },
      workspaces: {
        ...this.state.workspaces,
        [id]: saved
          ? restoreThreadView(createWorkspace(id), saved)
          : createWorkspace(id),
      },
    })
  }
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  getLayoutSnapshot = (): WorkbenchLayoutSnapshot => this.layoutSnapshot
  subscribeLayout = (listener: () => void): (() => void) => {
    this.layoutListeners.add(listener)
    return () => this.layoutListeners.delete(listener)
  }
  getPresentationSnapshot = (
    presentationId: TranscriptPresentationId,
  ): WorkbenchState => this.presentationSnapshots.get(presentationId)!
  subscribePresentation = (
    presentationId: TranscriptPresentationId,
    listener: () => void,
  ): (() => void) => {
    this.presentationListeners[presentationId].add(listener)
    return () => this.presentationListeners[presentationId].delete(listener)
  }

  private presentationThread(
    state: WorkbenchState,
    presentationId: TranscriptPresentationId,
  ): ThreadId | undefined {
    return threadForPresentation(
      state,
      presentationId,
      state === this.state ? this.publicationContext : undefined,
    )
  }
  private canonicalDamage(
    before: ThreadWorkspace | undefined,
    after: ThreadWorkspace,
  ): TranscriptDamage {
    if (!before || before.canonicalGeneration !== after.canonicalGeneration)
      return { kind: "full" }
    if (before.canonicalRevision === after.canonicalRevision)
      return { kind: "none" }
    const ids = new Set<ItemId>(
      [
        ...Object.keys(before.conversation.items),
        ...Object.keys(after.conversation.items),
      ].map((id) => id as ItemId),
    )
    const changed = [...ids].filter(
      (id) => before.conversation.items[id] !== after.conversation.items[id],
    )
    const turnPresentationChanged =
      before.conversation.turnIds !== after.conversation.turnIds ||
      Object.keys(before.conversation.turns).some((id) => {
        const left = before.conversation.turns[id],
          right = after.conversation.turns[id]
        return (
          !left ||
          !right ||
          left.status !== right.status ||
          left.startedAt !== right.startedAt ||
          left.completedAt !== right.completedAt ||
          left.durationMs !== right.durationMs
        )
      }) ||
      Object.keys(after.conversation.turns).some(
        (id) => !before.conversation.turns[id],
      )
    return turnPresentationChanged
      ? { kind: "full" }
      : changed.length
        ? { kind: "blocks", itemIds: changed }
        : { kind: "full" }
  }
  private runtimeInput(
    presentationId: TranscriptPresentationId,
    state: WorkbenchState,
    before?: WorkbenchState,
    hint: TranscriptRuntimeHint = {},
  ): TranscriptRuntimeInput | undefined {
    const thread = this.presentationThread(state, presentationId)
    const workspace = thread ? state.workspaces[thread] : undefined
    if (!thread || !workspace) return undefined
    const previous = before?.workspaces[thread]
    const submissionChange = submissionPresentationChange(previous, workspace)
    const side = sideChatForChild(state, thread)
    const transcriptChanged =
      previous && previous.transcript !== workspace.transcript
    const presentationDamage: TranscriptDamage =
      hint.canonicalOnly || !transcriptChanged
        ? { kind: "none" }
        : previous.transcript.folded !== workspace.transcript.folded
          ? hint.foldItemIds?.length
            ? { kind: "folds", itemIds: hint.foldItemIds }
            : { kind: "layout" }
          : { kind: "view" }
    return {
      threadId: thread,
      canonicalGeneration: workspace.canonicalGeneration,
      canonicalRevision: workspace.canonicalRevision,
      conversation: submissionConversation(workspace),
      transcript: workspace.transcript,
      mode:
        workspace.transcript.viewport.kind === "tail" ? "follow" : "detached",
      canonicalDamage:
        (previous?.pendingSubmissions?.length ||
          workspace.pendingSubmissions?.length) &&
        (previous?.pendingSubmissions !== workspace.pendingSubmissions ||
          previous?.conversation !== workspace.conversation)
          ? previous?.conversation === workspace.conversation
            ? {
                kind: "blocks",
                itemIds: [
                  ...new Set(
                    [
                      ...(previous.pendingSubmissions ?? []),
                      ...(workspace.pendingSubmissions ?? []),
                    ].map((message) => itemId(message.id)),
                  ),
                ],
              }
            : previous &&
                previous.pendingSubmissions === workspace.pendingSubmissions &&
                previous.conversation.turns === workspace.conversation.turns &&
                previous.conversation.turnIds === workspace.conversation.turnIds
              ? (hint.canonicalDamageByThread?.[thread] ??
                this.canonicalDamage(previous, workspace))
              : { kind: "full" }
          : (hint.canonicalDamageByThread?.[thread] ??
            this.canonicalDamage(previous, workspace)),
      presentationDamage,
      reveal:
        hint.reveal?.threadId === thread &&
        hint.reveal.presentationId === presentationId
          ? hint.reveal.request
          : undefined,
      excludedTurnIds: side?.inheritedTurnIds,
      ...submissionChange,
    }
  }
  private syncTranscriptRuntimes(
    before: WorkbenchState,
    state: WorkbenchState,
    hint: TranscriptRuntimeHint = {},
  ): void {
    const epoch = ++this.runtimeSyncEpoch
    for (const [presentationId, runtime] of this.transcriptRuntimes) {
      if (epoch !== this.runtimeSyncEpoch) return
      const input = this.runtimeInput(presentationId, state, before, hint)
      if (input) runtime.update(input)
      // Runtime listeners are synchronous and may commit a newer Workbench
      // state. That nested pass starts again at the first presentation; the
      // older pass must not continue and overwrite a later presentation with
      // its captured state.
      if (epoch !== this.runtimeSyncEpoch) return
    }
  }
  transcriptRuntime = (
    presentationId: TranscriptPresentationId,
  ): TranscriptRuntime | undefined => {
    if (this.closing) return undefined
    const input = this.runtimeInput(presentationId, this.state)
    if (!input) return undefined
    let runtime = this.transcriptRuntimes.get(presentationId)
    if (!runtime) {
      runtime = new TranscriptRuntime(input, {
        windowPolicy: defaultTranscriptWindowPolicy,
      })
      this.transcriptRuntimes.set(presentationId, runtime)
    }
    return runtime
  }

  /** Resolves presentation-owned reads without moving authority into React. */
  private presentationContext(presentationId: TranscriptPresentationId):
    | {
        threadId: ThreadId
        workspace: ThreadWorkspace
        transcript: TranscriptState
        displayedCanonicalRevision: number
      }
    | undefined {
    const threadId = this.presentationThread(this.state, presentationId)
    const workspace = threadId ? this.state.workspaces[threadId] : undefined
    const runtime = this.transcriptRuntime(presentationId)
    if (!threadId || !workspace || runtime?.getThreadId() !== threadId)
      return undefined
    const frame = runtime.getSnapshot()
    return {
      threadId,
      workspace,
      transcript: frame.transcript,
      displayedCanonicalRevision: frame.displayedCanonicalRevision,
    }
  }

  private activeTranscriptPresentation(): TranscriptPresentationId | undefined {
    const active = this.state.activeThreadId
    if (!active) return undefined
    if (this.presentationThread(this.state, "side") === active) return "side"
    if (this.presentationThread(this.state, "main") === active) return "main"
    return undefined
  }

  private readTranscript(
    command: Extract<
      TranscriptAction,
      { type: "reference" | "copy" | "url.open" }
    >,
  ): void {
    const context = this.presentationContext(command.presentationId)
    if (!context) return
    const { threadId, workspace, transcript, displayedCanonicalRevision } =
      context
    if (command.type === "reference") {
      const text = referenceText(transcript, "source")
      if (!text) {
        this.notice("No transcript content selected")
        return
      }
      const draft =
        [
          workspace.composer.text,
          text
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n"),
        ]
          .filter(Boolean)
          .join("\n\n") + "\n\n"
      this.dispatch({
        type: "composer.change",
        threadId,
        text: draft,
        cursorOffset: graphemeCount(draft),
      })
      this.dispatch({
        type: "interaction.command",
        threadId,
        command: { type: "mode.insert" },
      })
      return
    }
    if (command.type === "copy") {
      const summary = command.renderedSummary
      const useSummary =
        command.format === "plain" &&
        summary &&
        transcript.selection?.anchor.itemId === summary.itemId &&
        transcript.selection.head.itemId === summary.itemId &&
        transcript.folded[summary.itemId] &&
        transcript.projectionById[summary.itemId]?.nodeKind !== "message"
      const text = useSummary
        ? summary.text
        : selectedText(transcript, command.format)
      if (text === undefined) return
      const shape = transcript.selection?.shape ?? "character"
      this.dispatch({ type: "transcript.yank", threadId, text, shape })
      return
    }

    if (command.url || command.candidate) {
      const owner = this.state.urlChoiceOwner
      const pickerChoices = this.state.urlChoices
      const pickerIndex =
        pickerChoices && this.urlChoiceIndexes.get(pickerChoices)
      const chosen =
        command.candidate ?? pickerIndex?.firstByUrl.get(command.url ?? "")
      const exact =
        chosen &&
        pickerIndex?.members.has(chosen) &&
        urlCandidateInScope(transcript, chosen, owner?.scope ?? "current-item")
      if (
        !owner ||
        owner.threadId !== threadId ||
        owner.machineId !== (this.state.machine?.id ?? "local") ||
        owner.canonicalGeneration !== workspace.canonicalGeneration ||
        owner.presentationId !== command.presentationId ||
        owner.displayedCanonicalRevision !== displayedCanonicalRevision ||
        !exact
      ) {
        this.notice("That URL is no longer available in the active picker")
        return
      }
      this.openTranscriptLink(chosen.url, threadId, command.presentationId)
      return
    }
    const selected = transcript.selection
      ? urlCandidates(transcript, "selection")
      : []
    const underCursor = selected.length ? undefined : urlAt(transcript)
    const candidates = selected.length
      ? selected
      : urlCandidates(transcript, "current-item")
    const url =
      (selected.length === 1 ? selected[0]?.url : underCursor) ??
      (candidates.length === 1 ? candidates[0]?.url : undefined)
    if (url) {
      this.openTranscriptLink(url, threadId, command.presentationId)
    } else if (candidates.length > 1) {
      const firstByUrl = new Map<string, UrlCandidate>()
      for (const candidate of candidates)
        if (!firstByUrl.has(candidate.url))
          firstByUrl.set(candidate.url, candidate)
      this.urlChoiceIndexes.set(
        candidates,
        Object.freeze({
          members: new WeakSet(candidates),
          firstByUrl,
        }),
      )
      this.dispatch({
        type: "url.picker",
        threadId,
        choices: candidates,
        owner: {
          threadId,
          machineId: this.state.machine?.id ?? "local",
          canonicalGeneration: workspace.canonicalGeneration,
          presentationId: command.presentationId,
          displayedCanonicalRevision,
          scope: selected.length ? "selection" : "current-item",
        },
      })
    } else this.notice("No URL at this transcript position")
  }

  private openTranscriptLink(
    destination: string,
    threadId: ThreadId,
    presentationId: TranscriptPresentationId,
  ): void {
    if (this.state.machineChanging) return
    let target: ReturnType<typeof linkTarget>
    try {
      target = linkTarget(destination)
    } catch (error) {
      this.notice(String(error))
      return
    }
    if (target.kind === "web") {
      this.dispatch({ type: "url.picker", threadId, url: target.url })
      return
    }
    const workspace = this.state.workspaces[threadId]
    const cwd = this.state.summaries[threadId]?.cwd
    if (!workspace || !cwd) {
      this.notice("Session working directory is unavailable for this file link")
      return
    }
    const path = this.ports.resolveDirectory(cwd, target.path)
    const machineId = this.state.machine?.id ?? "local"
    const preview: NonNullable<WorkbenchState["linkPreview"]> = {
      threadId,
      presentationId,
      machineId,
      path,
      line: target.line,
      loading: true,
    }
    this.linkPreviewRequest?.abort()
    const request = new AbortController()
    this.linkPreviewRequest = request
    const epoch = this.runtimeEpoch
    const reader = this.ports.conversation.readLinkPreview?.bind(
      this.ports.conversation,
    )
    this.setState({
      ...this.state,
      linkPreview: preview,
      urlChoices: undefined,
      urlChoiceOwner: undefined,
      workspaces: {
        ...this.state.workspaces,
        [threadId]: {
          ...workspace,
          interaction: reduceInteraction(workspace.interaction, {
            type: "overlay.open",
            overlay: "link-preview",
          }),
        },
      },
    })
    const current = () =>
      this.currentRuntime(epoch) &&
      !request.signal.aborted &&
      this.state.linkPreview === preview &&
      (this.state.machine?.id ?? "local") === machineId &&
      this.presentationThread(this.state, presentationId) === threadId &&
      this.state.workspaces[threadId]?.interaction.overlay === "link-preview"
    this.launch(async () => {
      try {
        const content = await reader?.(path, request.signal)
        if (current())
          this.setState({
            ...this.state,
            linkPreview: {
              ...preview,
              loading: false,
              content,
              ...(content === undefined
                ? {
                    error:
                      "Preview unavailable: choose a text file no larger than 2 MiB",
                  }
                : {}),
            },
          })
      } catch (error) {
        if (current())
          this.setState({
            ...this.state,
            linkPreview: { ...preview, loading: false, error: String(error) },
          })
      }
    })
  }

  private readLinkAction(
    command: Extract<TranscriptAction, { type: "link.action" }>,
  ): void {
    const context = this.presentationContext(command.presentationId)
    if (
      this.state.machineChanging ||
      !context ||
      context.threadId !== command.threadId ||
      command.machineId !== (this.state.machine?.id ?? "local") ||
      command.canonicalGeneration !== context.workspace.canonicalGeneration ||
      context.displayedCanonicalRevision !==
        command.displayedCanonicalRevision ||
      !urlCandidateInScope(context.transcript, command.candidate, "all")
    ) {
      this.notice("That link is no longer available in this transcript")
      return
    }
    // The label is derived from the current document, never trusted from a mouse payload.
    const candidate = urlCandidates(
      { ...context.transcript, cursor: command.candidate.from },
      "current-item",
    ).find(
      (candidate) =>
        candidate.itemId === command.candidate.itemId &&
        candidate.url === command.candidate.url &&
        candidate.from.graphemeOffset ===
          command.candidate.from.graphemeOffset &&
        candidate.to.graphemeOffset === command.candidate.to.graphemeOffset,
    )
    if (!candidate) return
    if (command.action === "open")
      this.openTranscriptLink(
        candidate.url,
        command.threadId,
        command.presentationId,
      )
    else {
      const text =
        command.action === "copy-address" ? candidate.url : candidate.text
      // Mouse copy also feeds Vimex's paste register, without changing focus,
      // mode, selection, or the link picker's open state.
      this.dispatch({
        type: "interaction.command",
        threadId: command.threadId,
        command: {
          type: "register.set",
          register: { text, shape: "character" },
        },
      })
      this.launch(async () => {
        await this.ports.clipboard.writeText(text)
        this.notice(
          command.action === "copy-address"
            ? "Link address copied"
            : "Link text copied",
        )
      })
    }
  }

  private showLinkPicker(presentationId: TranscriptPresentationId): void {
    const context = this.presentationContext(presentationId)
    if (!context || this.state.machineChanging) return
    const choices = urlCandidates(context.transcript, "all")
    const firstByUrl = new Map<string, UrlCandidate>()
    for (const candidate of choices)
      if (!firstByUrl.has(candidate.url))
        firstByUrl.set(candidate.url, candidate)
    this.urlChoiceIndexes.set(choices, {
      members: new WeakSet(choices),
      firstByUrl,
    })
    this.dispatch({
      type: "url.picker",
      threadId: context.threadId,
      choices,
      owner: {
        threadId: context.threadId,
        presentationId,
        machineId: this.state.machine?.id ?? "local",
        canonicalGeneration: context.workspace.canonicalGeneration,
        displayedCanonicalRevision: context.displayedCanonicalRevision,
        scope: "all",
      },
    })
  }

  private setState(
    state: WorkbenchState,
    hint: TranscriptRuntimeHint = {},
  ): void {
    if (this.closing) return
    const preview = state.linkPreview
    if (
      preview &&
      ((state.machine?.id ?? "local") !== preview.machineId ||
        this.presentationThread(state, preview.presentationId) !==
          preview.threadId ||
        state.workspaces[preview.threadId]?.interaction.overlay !==
          "link-preview" ||
        state.machineChanging)
    ) {
      this.linkPreviewRequest?.abort()
      state = { ...state, linkPreview: undefined }
    }
    const previousPreview = this.state.linkPreview
    if (
      previousPreview &&
      (!state.linkPreview ||
        state.linkPreview.threadId !== previousPreview.threadId)
    ) {
      const previousWorkspace = state.workspaces[previousPreview.threadId]
      if (previousWorkspace?.interaction.overlay === "link-preview")
        state = {
          ...state,
          workspaces: {
            ...state.workspaces,
            [previousPreview.threadId]: {
              ...previousWorkspace,
              interaction: reduceInteraction(previousWorkspace.interaction, {
                type: "overlay.close",
              }),
            },
          },
        }
    }
    const power = this.ports.power?.getSnapshot()
    if (power && state.power !== power) state = { ...state, power }
    if (this.state === state && !this.draftPublicationBefore) return
    const before = this.takeDraftPublication() ?? this.state
    this.state = state
    const viewChanges = this.prepareWorkbenchViews(before)
    this.syncTranscriptRuntimes(before, state, hint)
    this.notifyWorkbenchViews(viewChanges)
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        /* observers cannot roll back an authoritative state change */
      }
    }
    this.publishExternalObservers(before)
  }

  private prepareWorkbenchViews(before: WorkbenchState): {
    layout: boolean
    presentations: readonly TranscriptPresentationId[]
  } {
    const beforeContext = this.publicationContext
    const afterContext = captureWorkbenchPublicationContext(
      this.state,
      beforeContext,
    )
    const layout = workbenchLayoutChanged(
      before,
      this.state,
      beforeContext,
      afterContext,
    )
    if (layout) {
      this.layoutSnapshot = captureWorkbenchLayout(this.state, afterContext)
    }
    const presentations = (["main", "side"] as const).filter(
      (presentationId) => {
        if (
          !workbenchPresentationChanged(
            before,
            this.state,
            presentationId,
            beforeContext,
            afterContext,
          )
        )
          return false
        this.presentationSnapshots.set(
          presentationId,
          captureWorkbenchPresentation(
            this.state,
            presentationId,
            afterContext,
          ),
        )
        return true
      },
    )
    this.publicationContext = afterContext
    return { layout, presentations }
  }

  private notifyWorkbenchViews(changes: {
    layout: boolean
    presentations: readonly TranscriptPresentationId[]
  }): void {
    if (changes.layout) {
      for (const listener of this.layoutListeners) {
        try {
          listener()
        } catch {
          /* one view cannot suppress its peers */
        }
      }
    }
    for (const presentationId of changes.presentations) {
      for (const listener of this.presentationListeners[presentationId]) {
        try {
          listener()
        } catch {
          /* one pane cannot suppress its peer */
        }
      }
    }
  }

  private publishExternalObservers(
    before: WorkbenchState,
    changedThreadIds?: readonly ThreadId[],
  ): void {
    this.ports.power?.setRequired(needsLocalWakefulness(this.state))
    try {
      this.ports.onState?.(this.state)
    } catch {
      /* legacy observers are isolated */
    }

    if (localViewChanged(before, this.state, changedThreadIds)) {
      const next = captureLocalState(
        this.state,
        this.localStateSnapshot,
        before,
      )
      if (!sameLocalState(next, this.localStateSnapshot)) {
        this.localStateSnapshot = next
        try {
          this.ports.onLocalState?.(next, this.state.machine?.id ?? "local")
        } catch {
          /* persistence owns its failure policy */
        }
      }
    }

    if (workbenchLifecycleChanged(before, this.state)) {
      const lifecycle = captureWorkbenchLifecycle(this.state)
      const lifecycleSignature = workbenchLifecycleSignature(lifecycle)
      if (lifecycleSignature !== this.lifecycleSignature) {
        this.lifecycleSignature = lifecycleSignature
        try {
          this.ports.onLifecycle?.(lifecycle)
        } catch {
          /* lifecycle integrations are advisory */
        }
      }
    }
  }
  private retiringThread(id: ThreadId): boolean {
    const side = sideChatForChild(this.state, id)
    return (
      this.state.retiredSideThreadIds.includes(id) ||
      side?.status === "quitting"
    )
  }
  private trackContinuation(
    id: ThreadId,
    pending: Promise<void> | undefined,
  ): void {
    if (!pending) return
    const continuations =
      this.threadContinuations.get(id) ?? new Set<Promise<void>>()
    continuations.add(pending)
    this.threadContinuations.set(id, continuations)
    void pending.finally(() => {
      continuations.delete(pending)
      if (!continuations.size) this.threadContinuations.delete(id)
    })
  }
  /** Applies one ingress cadence as one canonical publication. */
  private commitConversationEvents(events: readonly ConversationEvent[]): void {
    this.flushDraft()
    const beforeBatch = this.state
    let state = beforeBatch
    const navigationHistory = this.navigationHistory.clone()
    const effects: WorkbenchEffect[] = []
    const damagedItems = new Map<ThreadId, Set<ItemId>>()
    const fullDamage = new Set<ThreadId>()
    for (const event of events) {
      if (state.retiredSideThreadIds.includes(event.threadId)) continue
      const before = state
      const result = transitionWorkbench(before, {
        type: "conversation.event",
        event,
      })
      if (result.state !== before) {
        const incrementalDamage = incrementalConversationEventDamage(
          before.workspaces[event.threadId]?.conversation,
          event,
        )
        if (!incrementalDamage) {
          fullDamage.add(event.threadId)
          damagedItems.delete(event.threadId)
        } else if (!fullDamage.has(event.threadId)) {
          const ids = damagedItems.get(event.threadId) ?? new Set<ItemId>()
          for (const itemId of incrementalDamage.itemIds) ids.add(itemId)
          damagedItems.set(event.threadId, ids)
        }
      }
      navigationHistory.reproject(before, result.state, event.threadId)
      state = result.state
      effects.push(...result.effects)
    }
    if (state === this.state) {
      for (const event of events)
        if (event.type === "turn.completed")
          this.pendingSubmitActivity.delete(event.threadId)
      return
    }
    this.navigationHistory.adopt(navigationHistory)
    const canonicalDamageByThread: Record<string, TranscriptDamage> = {}
    for (const id of fullDamage) canonicalDamageByThread[id] = { kind: "full" }
    for (const [id, itemIds] of damagedItems)
      canonicalDamageByThread[id] = { kind: "blocks", itemIds: [...itemIds] }
    this.state = state
    const viewChanges = this.prepareWorkbenchViews(beforeBatch)
    this.syncTranscriptRuntimes(beforeBatch, state, {
      canonicalOnly: true,
      canonicalDamageByThread,
    })
    this.notifyWorkbenchViews(viewChanges)
    if (!this.closing) {
      // Canonical commit is authoritative even if a renderer observer is faulty.
      for (const listener of this.listeners) {
        try {
          listener()
        } catch {
          /* observers cannot roll back an ingress commit */
        }
      }
      this.publishExternalObservers(beforeBatch, [
        ...new Set(events.map((event) => event.threadId)),
      ])
      for (const event of events) {
        const pending = this.pendingSubmitActivity.get(event.threadId)
        if (
          pending &&
          !pending.nextThreadContentCommitted &&
          isNonUserContentEvent(
            event,
            state.workspaces[event.threadId]?.conversation,
          )
        ) {
          pending.nextThreadContentCommitted = true
          this.performanceMark(
            "submit",
            "next_thread_content_committed",
            pending.operationId,
          )
        }
        if (event.type === "turn.completed")
          this.pendingSubmitActivity.delete(event.threadId)
      }
    }
    if (this.closing) {
      this.publishExternalObservers(beforeBatch, [
        ...new Set(events.map((event) => event.threadId)),
      ])
      return
    }
    for (const effect of effects) {
      const pending = this.launch(() => this.effect(effect))
      if (
        effect.type === "conversation.turn.start" ||
        effect.type === "conversation.turn.steer"
      )
        this.trackContinuation(effect.threadId, pending)
    }
  }
  dispatch(command: WorkbenchCommand): void {
    if (this.closing) return
    if (
      this.state.machineChanging &&
      [
        "composer.submit",
        "composer.retry",
        "composer.flush",
        "approval.resolve",
        "thread.fork.request",
      ].includes(command.type)
    )
      return
    if (
      "threadId" in command &&
      command.threadId &&
      this.state.retiredSideThreadIds.includes(command.threadId)
    )
      return
    if (
      command.type === "conversation.event" &&
      this.state.retiredSideThreadIds.includes(command.event.threadId)
    )
      return
    const recipient =
      command.type === "composer.submit" || command.type === "composer.retry"
        ? (command.threadId ?? this.state.activeThreadId)
        : command.type === "approval.resolve"
          ? this.state.approvals.byId[command.approvalId]?.threadId
          : undefined
    if (
      recipient &&
      this.threadMutations.has(recipient) &&
      (command.type === "composer.submit" || command.type === "composer.retry")
    ) {
      this.notice(
        "Wait for session settings to finish changing before submitting",
      )
      return
    }
    if (recipient && this.retiringThread(recipient)) {
      this.notice("Side chat is quitting; new work is paused")
      return
    }
    const performanceKind =
      command.type === "composer.submit"
        ? "submit"
        : (command.type === "transcript.command" ||
              command.type === "transcript.navigate") &&
            profiledNavigationCommands.has(command.command.type)
          ? "navigation"
          : undefined
    const performanceOperationId =
      performanceKind === "submit"
        ? command.type === "composer.submit"
          ? command.clientMessageId
          : undefined
        : performanceKind === "navigation"
          ? this.pendingNavigationInput &&
            performance.now() - this.pendingNavigationInput.atMs < 250
            ? this.pendingNavigationInput.operationId
            : `navigation-${++this.navigationPerformanceSequence}`
          : undefined
    const performanceBurstId =
      performanceKind === "navigation" &&
      this.activeNavigationBurst &&
      performance.now() - this.activeNavigationBurst.lastInputAtMs <
        navigationBurstAssociationMs
        ? this.activeNavigationBurst.id
        : undefined
    if (performanceKind === "navigation")
      this.pendingNavigationInput = undefined
    if (performanceKind && performanceOperationId)
      this.performanceMark(
        performanceKind,
        performanceKind === "submit" ? "attempted" : "accepted",
        performanceOperationId,
        performanceKind === "navigation" &&
          (command.type === "transcript.command" ||
            command.type === "transcript.navigate")
          ? this.navigationPerformanceDetail(this.state, command.threadId)
          : undefined,
        performanceBurstId,
      )
    const before = this.state
    const result = transitionWorkbench(before, command)
    const submitAccepted =
      command.type === "composer.submit" &&
      recipient !== undefined &&
      !before.workspaces[recipient]?.composer.outbox.some(
        (message) => message.id === command.clientMessageId,
      ) &&
      Boolean(
        result.state.workspaces[recipient]?.composer.outbox.some(
          (message) => message.id === command.clientMessageId,
        ),
      )
    if (submitAccepted && performanceOperationId)
      this.performanceMark("submit", "accepted", performanceOperationId)
    if (command.type === "conversation.event")
      this.navigationHistory.reproject(
        before,
        result.state,
        command.event.threadId,
      )
    const transcriptCommand =
      command.type === "transcript.command" ||
      command.type === "transcript.navigate"
        ? command.command
        : undefined
    const localJump =
      transcriptCommand &&
      (transcriptCommand.type === "jump.to" ||
        transcriptCommand.type === "search.jump" ||
        transcriptCommand.type === "mark.jump") &&
      hasRecordedJump(before, result.state)
    const switched = before.activeThreadId !== result.state.activeThreadId
    if (localJump || switched) {
      this.navigationHistory.seed(before)
      const origin = navigationLocation(before)
      if (origin) {
        const explicit =
          transcriptCommand && "origin" in transcriptCommand
            ? transcriptCommand.origin
            : undefined
        this.navigationHistory.record(
          explicit
            ? {
                ...origin,
                cursor: explicit.point,
                viewport: { kind: "point", ...explicit },
              }
            : origin,
        )
      }
      if (localJump) {
        this.navigationRevision++
        this.historyNavigation = undefined
      }
    }
    const revealThread =
      command.type === "transcript.command" ||
      command.type === "transcript.navigate"
        ? (command.threadId ?? before.activeThreadId)
        : undefined
    const priorTranscript = revealThread
      ? before.workspaces[revealThread]?.transcript
      : undefined
    const nextTranscript = revealThread
      ? result.state.workspaces[revealThread]?.transcript
      : undefined
    const targetCommand =
      transcriptCommand &&
      (transcriptCommand.type === "cursor.move" ||
        transcriptCommand.type === "cursor.reveal" ||
        transcriptCommand.type === "jump.to" ||
        transcriptCommand.type === "search.jump" ||
        transcriptCommand.type === "selection.swap" ||
        transcriptCommand.type === "jump.back" ||
        transcriptCommand.type === "jump.forward" ||
        transcriptCommand.type === "mark.jump")
    const revealChanged =
      priorTranscript &&
      nextTranscript &&
      (priorTranscript.cursor?.itemId !== nextTranscript.cursor?.itemId ||
        priorTranscript.cursor?.graphemeOffset !==
          nextTranscript.cursor?.graphemeOffset ||
        JSON.stringify(priorTranscript.viewport) !==
          JSON.stringify(nextTranscript.viewport) ||
        priorTranscript.folded !== nextTranscript.folded)
    const revealPoint =
      targetCommand && revealChanged && nextTranscript
        ? nextTranscript.viewport.kind === "point"
          ? nextTranscript.viewport.point
          : nextTranscript.cursor
        : undefined
    const revealReason: TranscriptRevealRequest["reason"] =
      command.type === "transcript.navigate" && command.revealReason
        ? command.revealReason
        : transcriptCommand?.type === "search.jump"
          ? "search"
          : transcriptCommand?.type === "mark.jump"
            ? "mark"
            : transcriptCommand &&
                (transcriptCommand.type === "jump.to" ||
                  transcriptCommand.type === "jump.back" ||
                  transcriptCommand.type === "jump.forward")
              ? "jump"
              : "cursor"
    const presentationId = this.activeTranscriptPresentation()
    const explicitFoldItem =
      transcriptCommand?.type === "fold.set" ||
      transcriptCommand?.type === "fold.toggle"
        ? transcriptCommand.itemId
        : undefined
    const revealedFoldItem =
      revealPoint &&
      priorTranscript?.folded[revealPoint.itemId] &&
      !nextTranscript?.folded[revealPoint.itemId]
        ? revealPoint.itemId
        : undefined
    const directConversationDamage =
      command.type === "conversation.event"
        ? incrementalConversationEventDamage(
            before.workspaces[command.event.threadId]?.conversation,
            command.event,
          )
        : undefined
    const hint: TranscriptRuntimeHint = {
      ...(explicitFoldItem || revealedFoldItem
        ? { foldItemIds: [explicitFoldItem ?? revealedFoldItem!] }
        : {}),
      ...(command.type === "conversation.event" && directConversationDamage
        ? {
            canonicalDamageByThread: {
              [command.event.threadId]: directConversationDamage,
            },
          }
        : {}),
      ...(revealThread && revealPoint && presentationId
        ? {
            reveal: {
              threadId: revealThread,
              presentationId,
              request: {
                id: ++this.revealRevision,
                point: revealPoint,
                reason: revealReason,
              },
            },
          }
        : {}),
    }
    this.setState(result.state, hint)
    if (
      performanceKind &&
      performanceOperationId &&
      (performanceKind === "submit"
        ? submitAccepted
        : priorTranscript !== nextTranscript && result.state !== before)
    )
      this.performanceMark(
        performanceKind,
        "state_published",
        performanceOperationId,
        performanceKind === "navigation" && revealThread
          ? this.navigationPerformanceDetail(this.state, revealThread)
          : undefined,
        performanceBurstId,
      )
    for (const effect of result.effects) {
      const pending = this.launch(() => this.effect(effect))
      if (
        effect.type === "conversation.turn.start" ||
        effect.type === "conversation.turn.steer"
      )
        this.trackContinuation(effect.threadId, pending)
      if (effect.type === "approval.resolve") {
        const id = before.approvals.byId[effect.approvalId]?.threadId
        if (id) this.trackContinuation(id, pending)
      }
    }
  }
  private launch(
    operation: () => Promise<void>,
    localOnly = false,
  ): Promise<void> | undefined {
    if (this.closing || (this.state.machineChanging && !localOnly))
      return undefined
    const promise = (async () => operation())().catch((error) => {
      if (!this.closing)
        this.notice(error instanceof Error ? error.message : String(error))
    })
    this.pending.add(promise)
    void promise.finally(() => this.pending.delete(promise))
    return promise
  }
  async settle(): Promise<void> {
    this.flushDraft()
    do {
      this.ingress.flush()
      if (this.pending.size) await Promise.all([...this.pending])
    } while (this.pending.size || this.ingress.hasPending)
  }
  notice(message: string): void {
    this.setState({ ...this.state, error: message })
  }

  private register(summary: SessionSnapshot["summary"]): void {
    this.registerSummaries([summary])
  }
  private registerSummaries(
    summaries: readonly SessionSnapshot["summary"][],
  ): readonly SessionSnapshot["summary"][] {
    const effective = new Map<ThreadId, SessionSnapshot["summary"]>()
    const visible = summaries
      .filter(
        (summary) => !this.state.retiredSideThreadIds.includes(summary.id),
      )
      .map((summary) => {
        const current =
          effective.get(summary.id) ?? this.state.summaries[summary.id]
        const withKnownCapability =
          current?.canAcceptDirectInput !== undefined &&
          summary.canAcceptDirectInput === undefined
            ? { ...summary, canAcceptDirectInput: current.canAcceptDirectInput }
            : summary
        const next =
          (current?.titleSource === "name" && summary.titleSource !== "name") ||
          (current?.titleSource === "preview" &&
            summary.titleSource === "untitled")
            ? {
                ...withKnownCapability,
                title: current.title,
                titleSource: current.titleSource,
              }
            : withKnownCapability
        effective.set(summary.id, next)
        return next
      })
    this.dispatch({ type: "threads.register", summaries: visible })
    return visible
  }
  private async refreshAgentCatalog(): Promise<void> {
    const root = agentRosterRoot(this.state)
    if (!root || !this.ports.conversation.listAgentThreads) return
    const epoch = this.runtimeEpoch
    const before = this.state.summaries
    const revision = ++this.agentCatalogRevision
    const summaries = await this.ports.conversation.listAgentThreads(root)
    if (
      !this.currentRuntime(epoch) ||
      revision !== this.agentCatalogRevision ||
      agentRosterRoot(this.state) !== root
    )
      return
    for (const summary of summaries) {
      if (this.state.retiredSideThreadIds.includes(summary.id)) continue
      // A live status notification received during this lookup wins over its snapshot.
      if (this.state.summaries[summary.id] === before[summary.id])
        this.register(summary)
      if (summary.parentThreadId)
        this.dispatch({
          type: "agent.link",
          link: {
            parentId: summary.parentThreadId,
            childId: summary.id,
            itemId: itemId(`thread:${summary.id}`),
            relation: "spawned",
          },
        })
    }
  }
  private refreshSessionCatalog(): Promise<void> {
    if (this.sessionCatalogRequest) return this.sessionCatalogRequest
    const epoch = this.runtimeEpoch
    const request = (async () => {
      const published = new Map<ThreadId, SessionSnapshot["summary"]>()
      const registered = new Map<ThreadId, SessionSnapshot["summary"]>()
      const summaries = await this.ports.conversation.listThreads((page) => {
        if (!this.currentRuntime(epoch)) return
        for (const summary of this.registerSummaries(page))
          registered.set(summary.id, summary)
        for (const summary of page) {
          published.set(summary.id, summary)
          this.catalogThreadIds.add(summary.id)
        }
      })
      if (!this.currentRuntime(epoch)) return
      const previous = this.catalogThreadIds
      const visibleSummaries = summaries.filter(
        (summary) => !this.state.retiredSideThreadIds.includes(summary.id),
      )
      const current = new Set(visibleSummaries.map((summary) => summary.id))
      this.registerSummaries(
        visibleSummaries.filter(
          (summary) =>
            published.get(summary.id) !== summary &&
            (!registered.has(summary.id) ||
              this.state.summaries[summary.id] === registered.get(summary.id)),
        ),
      )
      const state = this.state
      const local = state.threadOrder.filter(
        (id) =>
          !previous.has(id) ||
          (id === state.activeThreadId && !current.has(id)),
      )
      const threadOrder = [
        ...new Set([
          ...local,
          ...visibleSummaries.map((summary) => summary.id),
        ]),
      ]
      const favoriteThreadIds = state.favoriteThreadIds.filter((id) =>
        current.has(id),
      )
      this.catalogThreadIds = current
      this.setState({ ...state, threadOrder, favoriteThreadIds })
    })()
    this.sessionCatalogRequest = request
    void request.then(
      () => {
        if (this.sessionCatalogRequest === request)
          this.sessionCatalogRequest = undefined
      },
      () => {
        if (this.sessionCatalogRequest === request)
          this.sessionCatalogRequest = undefined
      },
    )
    return request
  }
  private async unlessClosing<T>(
    operation: Promise<T>,
  ): Promise<{ value: T } | undefined> {
    return Promise.race([
      operation.then((value) => ({ value })),
      this.closingSignal.then(() => undefined),
    ])
  }
  private currentRuntime(epoch: number): boolean {
    return !this.closing && epoch === this.runtimeEpoch
  }
  private hydrate(snapshot: SessionSnapshot, focus: boolean): void {
    this.ingress.flush()
    if (this.state.retiredSideThreadIds.includes(snapshot.summary.id)) return
    this.register(snapshot.summary)
    const provisionalId = this.state.provisionalThreadIds[0]
    let boundProvisional = false
    if (provisionalId && provisionalId !== snapshot.summary.id) {
      const bound = bindProvisionalWorkspace(
        this.state,
        provisionalId,
        snapshot.summary.id,
      )
      if (bound !== this.state) {
        this.setState({
          ...bound,
        })
        boundProvisional = true
      }
    }
    const side = sideChatForChild(this.state, snapshot.summary.id)
    const parentTurns =
      side && this.state.workspaces[side.parentId]?.conversation.turns
    if (
      side &&
      side.inheritedTurnIds === undefined &&
      parentTurns &&
      Object.keys(parentTurns).length
    ) {
      const inheritedTurnIds = persistentConversationTurnIds(
        [
          ...new Set(
            snapshot.events.flatMap((event) =>
              "turnId" in event
                ? [event.turnId]
                : "item" in event
                  ? [event.item.turnId]
                  : [],
            ),
          ),
        ].filter((id) => parentTurns[id]),
      )
      this.setState({
        ...this.state,
        sideChats: {
          ...this.state.sideChats,
          [side.parentId]: { ...side, inheritedTurnIds },
        },
      })
    }
    if (
      this.recoveryViews[snapshot.summary.id] &&
      !this.loaded.has(snapshot.summary.id)
    ) {
      const generation =
        (this.state.workspaces[snapshot.summary.id]?.canonicalGeneration ??
          -1) + 1
      this.setState({
        ...this.state,
        workspaces: {
          ...this.state.workspaces,
          [snapshot.summary.id]: createWorkspace(
            snapshot.summary.id,
            generation,
          ),
        },
      })
    }
    this.ingress.replay(snapshot.events)
    const saved =
      this.recoveryViews[snapshot.summary.id] ??
      this.ports.localState?.threads[snapshot.summary.id]
    const workspace = this.state.workspaces[snapshot.summary.id]
    if (saved && workspace && !this.loaded.has(snapshot.summary.id))
      this.setState({
        ...this.state,
        workspaces: {
          ...this.state.workspaces,
          [snapshot.summary.id]: restoreThreadView(workspace, saved),
        },
      })
    delete this.recoveryViews[snapshot.summary.id]
    this.loaded.add(snapshot.summary.id)
    const buffered = this.buffered.get(snapshot.summary.id) ?? []
    this.buffered.delete(snapshot.summary.id)
    for (const event of buffered) this.ingress.push(event)
    this.ingress.flush()
    if (boundProvisional)
      this.dispatch({ type: "composer.flush", threadId: snapshot.summary.id })
    if (focus)
      this.dispatch({ type: "thread.switch", threadId: snapshot.summary.id })
  }
  initialize(
    cwd: string,
    model?: string,
    resume?: string,
    resumeMode?: "picker" | "last",
  ): Promise<void> {
    if (this.closing) return Promise.resolve()
    return (this.initialization ??= this.runInitialize(
      cwd,
      model,
      resume,
      resumeMode,
    ).finally(() => {
      this.initializationSettled = true
    }))
  }
  private async runInitialize(
    cwd: string,
    model?: string,
    resume?: string,
    resumeMode?: "picker" | "last",
  ): Promise<void> {
    const epoch = this.runtimeEpoch
    const navigation = this.navigationRevision
    this.initialDirectory = cwd
    this.initialModel = model
    this.initialResume = resume
    this.initialResumeMode = resumeMode
    this.unsubscribe = this.ports.connection.subscribe((event) =>
      this.receive(event),
    )
    try {
      if (
        !(await this.unlessClosing(this.ports.connection.connect())) ||
        !this.currentRuntime(epoch)
      )
        return
      this.dispatch({ type: "connection.changed", connection: "connected" })
      // Resume and picker flows hydrate an existing thread. A local draft
      // belongs only to the cold-start new-session path; creating one for
      // resume would let early keystrokes be copied into the resumed thread
      // during binding. Deferring it until connect also lets an immediate
      // close cancel initialization without publishing a provisional state.
      if (!this.state.activeThreadId && !resume && !resumeMode)
        this.prepareDraft(cwd, model)
      const summaries =
        resumeMode && !resume
          ? await this.unlessClosing(this.ports.conversation.listThreads())
          : {
              value:
                [] as readonly import("@vimex/conversation").ThreadSummary[],
            }
      if (!summaries || !this.currentRuntime(epoch)) return
      this.catalogThreadIds = new Set(
        summaries.value.map((summary) => summary.id),
      )
      this.registerSummaries(summaries.value)
      if (resumeMode && !resume) {
        const matching = summaries.value
          .filter(
            (summary) =>
              this.ports.resolveDirectory(cwd, summary.cwd) ===
                this.ports.resolveDirectory(cwd, cwd) &&
              !this.state.retiredSideThreadIds.includes(summary.id) &&
              !summary.parentThreadId,
          )
          .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        resume = matching[0]?.id
        if (!resume)
          throw new Error(
            `No sessions found for ${cwd}. Run vimex to start a new session.`,
          )
      }
      if (resume && this.state.retiredSideThreadIds.includes(threadId(resume)))
        throw new Error("This side chat was quit and cannot be reopened")
      this.initialResume = resume
      if (!resume) this.initialStartAttempted = true
      const snapshot = await this.unlessClosing(
        resume
          ? this.ports.conversation.resumeThread(threadId(resume))
          : this.ports.conversation.startThread(cwd, model),
      )
      if (!snapshot || !this.currentRuntime(epoch)) return
      this.hydrate(snapshot.value, navigation === this.navigationRevision)
      if (resumeMode === "picker" && navigation === this.navigationRevision)
        this.dispatchInteraction({ type: "overlay.open", overlay: "sessions" })
    } catch (error) {
      if (!this.currentRuntime(epoch)) return
      this.dispatch({
        type: "connection.changed",
        connection: "error",
        error: String(error),
      })
      throw error
    }
  }
  private receive(event: RuntimeEvent): void {
    if (
      event.type === "conversation" &&
      this.state.retiredSideThreadIds.includes(event.event.threadId)
    )
      return
    if (
      event.type === "subagent.link" &&
      (this.state.retiredSideThreadIds.includes(event.link.childId) ||
        this.state.retiredSideThreadIds.includes(event.link.parentId))
    )
      return
    if (
      event.type === "approval" &&
      this.state.retiredSideThreadIds.includes(event.approval.threadId)
    )
      return
    if (
      event.type === "question.requested" &&
      this.state.retiredSideThreadIds.includes(event.request.threadId)
    )
      return
    if (event.type === "conversation") {
      const pending = this.pendingSubmitActivity.get(event.event.threadId)
      if (pending) {
        if (!pending.nextThreadActivity) {
          pending.nextThreadActivity = true
          this.performanceMark(
            "submit",
            "next_thread_activity",
            pending.operationId,
          )
        }
        if (
          !pending.nextThreadContent &&
          isNonUserContentEvent(
            event.event,
            this.state.workspaces[event.event.threadId]?.conversation,
          )
        ) {
          pending.nextThreadContent = true
          this.performanceMark(
            "submit",
            "next_thread_content",
            pending.operationId,
          )
        }
      }
    }
    if (event.type !== "conversation") this.ingress.flush()
    switch (event.type) {
      case "compaction":
        this.dispatch({ type: "compaction.observed", observation: event })
        break
      case "question.requested":
        this.dispatch({ type: "question.received", request: event.request })
        break
      case "question.resolved":
        this.dispatch({ type: "question.resolved", id: event.id })
        break
      case "subagent.link":
        this.dispatch({ type: "agent.link", link: event.link })
        break
      case "conversation":
        if (!this.loaded.has(event.event.threadId)) {
          const queue = this.buffered.get(event.event.threadId) ?? []
          queue.push(event.event)
          this.buffered.set(event.event.threadId, queue)
        } else this.ingress.push(event.event)
        break
      case "summary":
        this.register(event.summary)
        break
      case "metadata":
        this.dispatch({
          type: "thread.summary.patch",
          threadId: event.threadId,
          patch: event.patch,
        })
        break
      case "approval":
        this.dispatch({ type: "approval.received", approval: event.approval })
        break
      case "approval.resolved":
        this.dispatch({ type: "approval.resolved", approvalId: event.id })
        break
      case "disconnected": {
        // Restart already invalidated the old runtime and owns this connecting state.
        if (event.reason === "restart" && this.restartPending) break
        this.historyNavigation = undefined
        this.pendingNavigationInput = undefined
        this.activeNavigationBurst = undefined
        this.runtimeEpoch++
        this.pendingSubmitActivity.clear()
        this.navigationRevision++
        const result = transitionWorkbench(this.state, {
          type: "connection.changed",
          connection: "disconnected",
          error: event.message,
        })
        this.answering.clear()
        this.threadMutations.clear()
        this.setState(invalidateRuntimeState(result.state))
        break
      }
      case "reconnected":
        if (!this.restartPending && !this.state.machineChanging)
          this.recoverConnection()
        break
      case "notice":
        this.notice(event.message)
        break
      default: {
        const unreachable: never = event
        throw new Error(`Unhandled runtime event: ${String(unreachable)}`)
      }
    }
  }
  private loadModels() {
    const epoch = this.runtimeEpoch
    if (this.catalogRequest?.epoch === epoch) return this.catalogRequest.promise
    this.setState({ ...this.state, modelCatalogError: undefined })
    const promise = this.ports.models
      .listModels()
      .then((models) => {
        if (this.currentRuntime(epoch))
          this.setState({
            ...this.state,
            availableModels: models,
            modelCatalogError: undefined,
          })
        return models
      })
      .catch((error) => {
        if (this.currentRuntime(epoch))
          this.setState({
            ...this.state,
            modelCatalogError:
              error instanceof Error ? error.message : String(error),
          })
        if (this.catalogRequest?.promise === promise)
          this.catalogRequest = undefined
        throw error
      })
    this.catalogRequest = { epoch, promise }
    return promise
  }
  dispatchInteraction: WorkbenchActions["dispatchInteraction"] = (command) => {
    const active = this.state.activeThreadId
    if (
      active &&
      this.state.summaries[active]?.canAcceptDirectInput === false &&
      !this.state.workspaces[active]?.interaction.overlay &&
      (command.type === "mode.insert" ||
        (command.type === "focus.set" && command.surface === "composer"))
    ) {
      this.notice("Send instructions to this child through its parent")
      return
    }
    if (
      (command.type === "overlay.open" && command.overlay === "agents") ||
      command.type === "overlay.close"
    )
      if (this.state.agentPickerTargets)
        this.setState({ ...this.state, agentPickerTargets: undefined })
    this.dispatch({ type: "interaction.command", command })
    if (command.type === "overlay.open" && command.overlay === "agents")
      this.launch(() => this.refreshAgentCatalog())
    if (command.type === "overlay.open" && command.overlay === "sessions")
      this.launch(() => this.refreshSessionCatalog())
    if (
      command.type === "mode.command" ||
      (command.type === "overlay.open" && command.overlay === "models")
    ) {
      this.launch(async () => {
        await this.loadModels()
      })
    }
  }
  changeDraft: WorkbenchActions["changeDraft"] = (
    text,
    cursorOffset,
    publication,
  ) => {
    if (this.closing) return
    if (publication === "deferred") {
      // Keep the authoritative buffer current for commands and submissions,
      // without waking pane subscribers, transcript layout or persistence on
      // the native input stack. The UI flushes after painting the character.
      const next = transitionWorkbench(this.state, {
        type: "composer.change",
        text,
        cursorOffset,
      }).state
      if (next !== this.state) {
        this.draftPublicationBefore ??= this.state
        this.state = next
        this.draftPublicationTimer ??= setTimeout(this.flushDraft, 50)
      }
    } else this.dispatch({ type: "composer.change", text, cursorOffset })
    if (/^\/(?:models?|thinking)(?:\s|$)/.test(text) && !this.catalogRequest)
      this.launch(async () => {
        await this.loadModels()
      })
    const id = this.state.activeThreadId
    return id ? this.state.workspaces[id]?.composer.revision : undefined
  }
  searchMentions = async (
    query: string,
    kind: MentionSearchKind,
    cwd: string,
    signal?: AbortSignal,
  ): Promise<readonly MentionCandidate[]> =>
    (await this.ports.conversation.searchMentions?.(
      query,
      kind,
      cwd,
      signal,
    )) ?? []
  readMentionPreview = async (
    path: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> =>
    this.ports.conversation.readMentionPreview?.(path, signal)
  attachImageFromClipboard: WorkbenchActions["attachImageFromClipboard"] = (
    cursorOffset,
  ) => {
    const threadId = this.state.activeThreadId
    if (!threadId || !this.ports.images || this.state.machineChanging) return
    const at =
      cursorOffset ?? this.state.workspaces[threadId]?.composer.cursorOffset
    this.importImage(threadId, async () => {
      const image = await this.ports.images!.fromClipboard()
      if (!image) {
        this.notice("No image found on the host clipboard")
        return
      }
      this.dispatch({
        type: "composer.image.attach",
        threadId,
        image: { ...image, id: crypto.randomUUID() },
        cursorOffset: at,
      })
    })
  }
  attachImageFromPath: WorkbenchActions["attachImageFromPath"] = (
    path,
    cursorOffset,
  ) => {
    const threadId = this.state.activeThreadId
    if (!threadId || !this.ports.images || this.state.machineChanging) return
    const at =
      cursorOffset ?? this.state.workspaces[threadId]?.composer.cursorOffset
    this.importImage(threadId, async () => {
      const image = await this.ports.images!.fromPath(path)
      this.dispatch({
        type: "composer.image.attach",
        threadId,
        image: { ...image, id: crypto.randomUUID() },
        cursorOffset: at,
      })
    })
  }
  attachMention: WorkbenchActions["attachMention"] = (
    candidate,
    cursorOffset,
  ) => {
    if (this.state.machineChanging) {
      this.notice(
        "Wait for the machine change before adding file, skill, or plugin references",
      )
      return
    }
    const threadId = this.state.activeThreadId
    if (!threadId) return
    this.dispatch({
      type: "composer.mention.attach",
      threadId,
      mention: { ...candidate, id: crypto.randomUUID() },
      cursorOffset,
    })
  }
  private importImage(
    threadId: ThreadId,
    operation: () => Promise<void>,
  ): void {
    this.pendingImages.set(
      threadId,
      (this.pendingImages.get(threadId) ?? 0) + 1,
    )
    const pending = this.launch(operation)
    if (!pending) {
      this.pendingImages.delete(threadId)
      return
    }
    void pending.finally(() => {
      const count = (this.pendingImages.get(threadId) ?? 1) - 1
      if (count) this.pendingImages.set(threadId, count)
      else this.pendingImages.delete(threadId)
    })
  }
  removeImage: WorkbenchActions["removeImage"] = (id) =>
    this.dispatch({ type: "composer.image.remove", imageId: id })
  submit: WorkbenchActions["submit"] = (intent) => {
    if (this.closing || this.state.machineChanging) return false
    const thread = this.state.activeThreadId
    if (
      thread &&
      this.state.summaries[thread]?.canAcceptDirectInput === false
    ) {
      this.notice(
        "This child is controlled by its parent. Return to the parent to send instructions.",
      )
      return false
    }
    if (thread && this.pendingImages.has(thread)) {
      this.notice("Image is still attaching; send again when its chip appears")
      return false
    }
    const workspace = thread ? this.state.workspaces[thread] : undefined
    if (thread && this.threadMutations.has(thread)) {
      this.notice(
        "Wait for session settings to finish changing before submitting",
      )
      return false
    }
    const draft = workspace?.composer.text ?? ""
    if (draft.startsWith("!") && !draft.startsWith("!!")) {
      const command = draft.slice(1)
      if (!command.trim()) {
        this.notice("Type a shell command after !")
        return false
      }
      if (workspace?.composer.images.length) {
        this.notice("Remove image attachments before running a shell command")
        return false
      }
      if (!thread || this.state.connection !== "connected") {
        this.notice("Open a connected session before running a shell command")
        return false
      }
      if (this.retiringThread(thread) || this.state.compactingThreads[thread]) {
        this.notice(
          "Wait for this session to become ready before running a shell command",
        )
        return false
      }
      const run = this.ports.conversation.shellCommand
      if (!run) {
        this.notice("This runtime does not support shell commands")
        return false
      }
      const epoch = this.runtimeEpoch
      this.dispatch({
        type: "composer.change",
        threadId: thread,
        text: "",
        cursorOffset: 0,
      })
      const pending = this.launch(async () => {
        try {
          await run(thread, command)
        } catch (error) {
          if (!this.currentRuntime(epoch)) return
          // Restore the command only when the user has not started another draft.
          if (this.state.workspaces[thread]?.composer.text === "")
            this.dispatch({
              type: "composer.change",
              threadId: thread,
              text: draft,
              cursorOffset: workspace?.composer.cursorOffset ?? 0,
            })
          throw error
        }
      })
      this.trackContinuation(thread, pending)
      return true
    }
    const escapedBangDraft = draft.startsWith("!!")
    if (escapedBangDraft && thread)
      this.dispatch({
        type: "composer.change",
        threadId: thread,
        text: draft.slice(1),
        cursorOffset: Math.max(0, workspace!.composer.cursorOffset - 1),
      })
    const clientMessageId = crypto.randomUUID()
    this.dispatch({
      type: "composer.submit",
      intent,
      clientMessageId,
    })
    const outgoing = thread
      ? this.state.workspaces[thread]?.composer.outbox.find(
          (message) => message.id === clientMessageId,
        )
      : undefined
    if (
      escapedBangDraft &&
      !outgoing &&
      thread &&
      this.state.workspaces[thread]?.composer.text === draft.slice(1)
    )
      this.dispatch({
        type: "composer.change",
        threadId: thread,
        text: draft,
        cursorOffset: workspace?.composer.cursorOffset ?? 0,
      })
    const summary = thread ? this.state.summaries[thread] : undefined
    if (summary?.titleSource === "untitled" && outgoing)
      this.dispatch({
        type: "thread.summary.patch",
        threadId: summary.id,
        patch: {
          title: previewTitle(outgoing.text || "Image"),
          titleSource: "preview",
        },
      })
    return Boolean(outgoing)
  }
  retryOutgoing = (id: string): void =>
    this.dispatch({ type: "composer.retry", clientMessageId: id })
  unqueueOutgoing: WorkbenchActions["unqueueOutgoing"] = (id) => {
    const threadId = this.state.activeThreadId
    if (!threadId) return false
    if (
      !this.state.workspaces[threadId]?.composer.outbox.some(
        (message) => message.id === id && message.status === "queued",
      )
    )
      return false
    this.dispatch({ type: "composer.unqueue", threadId, clientMessageId: id })
    return !this.state.workspaces[threadId]?.composer.outbox.some(
      (message) => message.id === id,
    )
  }
  removeQueuedOutgoing: WorkbenchActions["removeQueuedOutgoing"] = (id) => {
    const threadId = this.state.activeThreadId
    if (!threadId) return false
    if (
      !this.state.workspaces[threadId]?.composer.outbox.some(
        (message) => message.id === id && message.status === "queued",
      )
    )
      return false
    this.dispatch({
      type: "composer.removeQueued",
      threadId,
      clientMessageId: id,
    })
    return !this.state.workspaces[threadId]?.composer.outbox.some(
      (message) => message.id === id,
    )
  }
  copyText = (text: string): void => {
    this.launch(() => this.ports.clipboard.writeText(text), true)
  }
  resolveApproval: WorkbenchActions["resolveApproval"] = (
    approvalId,
    choiceId,
  ) => {
    const approval = this.state.approvals.byId[approvalId]
    if (!approval) return
    this.dispatch({ type: "approval.resolve", approvalId, choiceId })
  }
  answerQuestions = (
    id: string,
    answers: Readonly<Record<string, string | readonly string[]>>,
  ): void => {
    const request = this.state.questions[id]
    if (this.state.machineChanging) return
    if (!request || this.answering.has(id)) return
    if (this.retiringThread(request.threadId)) {
      this.notice("Side chat is quitting; new work is paused")
      return
    }
    const token = Symbol(id)
    const epoch = this.runtimeEpoch
    this.answering.set(id, token)
    const response = this.launch(async () => {
      try {
        validateAnswers(request, answers)
        if (!this.ports.approvals.respondToQuestions)
          throw new Error("This runtime cannot answer questions")
        await this.ports.approvals.respondToQuestions(id, answers)
        if (
          this.currentRuntime(epoch) &&
          this.answering.get(id) === token &&
          this.state.questions[id] === request
        ) {
          this.dispatch({ type: "question.resolved", id })
        }
      } catch (error) {
        if (this.currentRuntime(epoch) && this.answering.get(id) === token)
          throw error
      } finally {
        if (this.answering.get(id) === token) this.answering.delete(id)
      }
    })
    this.trackContinuation(request.threadId, response)
  }
  requestFork = (selected?: ItemId): void => {
    const workspace = activeWorkspace(this.state)
    const boundary =
      workspace &&
      forkBoundary(
        workspace.conversation,
        selected ?? workspace.transcript.cursor?.itemId,
      )
    if (!boundary) {
      this.notice("Select a user message from a completed turn to fork")
      return
    }
    this.setState({ ...this.state, pendingFork: boundary })
    this.dispatchInteraction({ type: "overlay.open", overlay: "fork" })
  }
  cancelFork = (): void => {
    this.setState({ ...this.state, pendingFork: undefined })
    this.dispatchInteraction({ type: "overlay.close" })
  }
  confirmFork = (): void => {
    const boundary = this.state.pendingFork
    if (!boundary || this.state.activeThreadId !== boundary.threadId) {
      this.cancelFork()
      return
    }
    this.cancelFork()
    this.dispatch({
      type: "thread.fork.request",
      threadId: boundary.threadId,
      throughTurnId: boundary.turnId,
    })
  }
  openChildThread = (id: ThreadId): void => {
    if (!agentRoster(this.state).some((row) => row.threadId === id)) {
      this.notice("This agent is not in the current conversation")
      return
    }
    this.dispatchInteraction({ type: "overlay.close" })
    this.openThread(id)
  }
  returnToParent = (): void => {
    const parent = threadContext(this.state).parentId
    if (!parent) {
      this.notice("This session has no known parent")
      return
    }
    this.dispatchInteraction({ type: "overlay.close" })
    this.openThread(parent)
  }
  cycleAgent = (direction: "previous" | "next"): void => {
    const active = this.state.activeThreadId
    if (!active) return
    const parent = threadContext(this.state).parentId ?? active
    const family = [
      ...new Set([
        parent,
        ...this.state.agentRelationships
          .filter(
            (link) =>
              link.parentId === parent &&
              link.relation === "spawned" &&
              !sideChatForChild(this.state, link.childId) &&
              !this.state.retiredSideThreadIds.includes(link.childId),
          )
          .map((link) => link.childId),
      ]),
    ]
    if (family.length < 2) {
      this.notice("No other agents in this session family")
      return
    }
    const index = family.indexOf(active)
    const target =
      index < 0
        ? parent
        : family[
            (index + (direction === "next" ? 1 : family.length - 1)) %
              family.length
          ]
    if (target) this.openThread(target)
  }
  private clearNavigationIntent(): void {
    if (
      !this.state.pendingFork &&
      !this.state.urlChoices &&
      !this.state.urlChoiceOwner
    )
      return
    let next = this.state.pendingFork
      ? { ...this.state, pendingFork: undefined }
      : this.state
    const owner = next.urlChoiceOwner
    next = owner
      ? transitionWorkbench(next, {
          type: "url.picker",
          threadId: owner.threadId,
        }).state
      : next.urlChoices
        ? { ...next, urlChoices: undefined, urlChoiceOwner: undefined }
        : next
    this.setState(next)
  }
  /** Recover a replacement proxy without restarting the shared daemon. */
  private recoverConnection(): void {
    this.ingress.flush()
    const epoch = this.runtimeEpoch
    const id = this.state.activeThreadId
    const revision = this.navigationRevision
    const resumeIds = new Set(this.loaded)
    if (id) resumeIds.add(id)
    this.recoveryViews = captureLocalState(
      this.state,
      emptyLocalState(),
    ).threads
    this.loaded.clear()
    this.buffered.clear()
    this.resumes.clear()
    this.setState({ ...this.state, connection: "connecting", error: undefined })
    this.launch(async () => {
      try {
        const boundIds = [...resumeIds].filter(
          (resumeId) => !this.state.provisionalThreadIds.includes(resumeId),
        )
        if (!boundIds.length && this.initialDirectory) {
          let resume = this.initialResume
          if (!resume && this.initialResumeMode) {
            const summaries = await this.ports.conversation.listThreads()
            if (!this.currentRuntime(epoch)) return
            this.registerSummaries(summaries)
            resume = summaries
              .filter(
                (summary) =>
                  this.ports.resolveDirectory(
                    this.initialDirectory!,
                    summary.cwd,
                  ) ===
                    this.ports.resolveDirectory(
                      this.initialDirectory!,
                      this.initialDirectory!,
                    ) &&
                  !summary.parentThreadId &&
                  !this.state.retiredSideThreadIds.includes(summary.id),
              )
              .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0]?.id
            if (!resume)
              throw new Error(
                `No sessions found for ${this.initialDirectory}. Use :new to start a session.`,
              )
          }
          if (resume || !this.initialStartAttempted) {
            if (!resume) this.initialStartAttempted = true
            const snapshot = resume
              ? await this.ports.conversation.resumeThread(threadId(resume))
              : await this.ports.conversation.startThread(
                  this.initialDirectory,
                  this.initialModel,
                )
            if (!this.currentRuntime(epoch)) return
            this.hydrate(snapshot, revision === this.navigationRevision)
            if (this.initialResumeMode === "picker")
              this.dispatchInteraction({
                type: "overlay.open",
                overlay: "sessions",
              })
          } else {
            this.setState({
              ...this.state,
              connection: "connected",
              error:
                "Connection restored, but the previous new-session request was not acknowledged. Use :sessions to find it or :new to start another; the request was not replayed.",
            })
            return
          }
        }
        for (const resumeId of boundIds) {
          if (this.state.provisionalThreadIds.includes(resumeId)) continue
          const snapshot = await this.ports.conversation.resumeThread(resumeId)
          if (!this.currentRuntime(epoch)) return
          // Local editing/navigation remains live during the network wait. Restore
          // the latest view, not the one captured when reconnection began.
          const latest = captureLocalState(this.state, emptyLocalState())
            .threads[resumeId]
          const interaction = this.state.workspaces[resumeId]?.interaction
          if (latest) this.recoveryViews[resumeId] = latest
          this.hydrate(
            snapshot,
            resumeId === id && revision === this.navigationRevision,
          )
          const restored = this.state.workspaces[resumeId]
          if (interaction && restored)
            this.setState({
              ...this.state,
              workspaces: {
                ...this.state.workspaces,
                [resumeId]: {
                  ...restored,
                  interaction: {
                    ...restored.interaction,
                    mode: interaction.mode,
                    surface: interaction.surface,
                    lastNormalSurface: interaction.lastNormalSurface,
                  },
                },
              },
            })
        }
        if (this.currentRuntime(epoch))
          this.setState({
            ...this.state,
            connection: "connected",
            error: undefined,
          })
      } catch (error) {
        if (this.currentRuntime(epoch))
          this.setState({
            ...this.state,
            connection: "error",
            error: String(error),
          })
      }
    })
  }

  private manageMachine(argument: string): boolean {
    if (this.ports.machines?.list().some((machine) => machine.id === argument))
      return false
    const match = /^(add|rename|remove|favorite)(?:\s+(.*))?$/.exec(argument)
    if (!match) return false
    const action = match[1]!
    if (
      this.closing ||
      this.machineManagementPending ||
      this.state.machineChanging
    ) {
      this.notice("Wait for the pending machine operation")
      return true
    }
    const fail = (error: string) => {
      this.setState({
        ...this.state,
        machineManagement: { pending: false, error },
      })
      this.notice(error)
    }
    const rest = match[2]?.trim() ?? ""
    const fields = rest.split(/\s+/)
    const id = fields[0] ?? ""
    const label = rest.slice(id.length).trim()
    const usage =
      action === "add"
        ? "machine add <name> <ssh-host>"
        : action === "rename"
          ? "machine rename <name> <display label>"
          : action === "favorite"
            ? "machine favorite <name>"
            : "machine remove <name>"
    if (
      !id ||
      (action === "add" && fields.length !== 2) ||
      (action === "rename" && !label) ||
      ((action === "remove" || action === "favorite") && fields.length !== 1)
    ) {
      fail(`Usage: :${usage}`)
      return true
    }
    const machines = this.ports.machines
    if (
      !machines ||
      !(action === "favorite"
        ? machines.setFavorite
        : machines[action as "add" | "rename" | "remove"])
    ) {
      fail("Machine management is unavailable")
      return true
    }
    if (id === "local" && action !== "favorite") {
      fail("The local machine cannot be changed or removed")
      return true
    }
    if (action === "remove" && id === this.state.machine?.id) {
      fail("Switch to another machine before removing this connection")
      return true
    }
    const favorite = !machines.list().find((machine) => machine.id === id)
      ?.favorite
    this.machineManagementPending = true
    this.setState({ ...this.state, machineManagement: { pending: true } })
    this.launch(async () => {
      try {
        if (action === "add") await machines.add!({ id, sshHost: fields[1]! })
        else if (action === "rename") await machines.rename!(id, label)
        else if (action === "favorite")
          await machines.setFavorite!(id, favorite)
        else {
          await machines.remove!(id)
          // A later connection may reuse this ID for a different host. Never
          // resume the removed host's active thread against that new runtime.
          this.machineStates.delete(id)
        }
        if (this.closing) return
        const list = machines.list()
        const current = list.find(
          (machine) => machine.id === this.state.machine?.id,
        )
        for (const [cachedId, cached] of this.machineStates) {
          const machine = list.find((entry) => entry.id === cachedId)
          if (machine)
            cached.state = { ...cached.state, machine, machines: list }
        }
        this.setState({
          ...this.state,
          machines: list,
          machineManagement: { pending: false },
          machine: current ?? this.state.machine,
        })
        this.notice(
          action === "add"
            ? `Added machine ${id}`
            : action === "rename"
              ? `Renamed ${id} to ${label}`
              : action === "favorite"
                ? `${favorite ? "Favorited" : "Unfavorited"} machine ${id}`
                : `Removed connection ${id}; the machine and its work are unchanged`,
        )
      } catch (error) {
        if (!this.closing)
          fail(error instanceof Error ? error.message : String(error))
      } finally {
        this.machineManagementPending = false
      }
    })
    return true
  }

  private openHandoffPicker(targetId: string): void {
    const machines = this.ports.machines
    if (!machines?.listHandoffDestinations) {
      this.changeMachine(targetId, true)
      return
    }
    const threadId = this.state.activeThreadId
    const sourceId = this.state.machine?.id ?? "local"
    if (!threadId || this.state.provisionalThreadIds.includes(threadId)) {
      this.notice("Start a session before handing it off")
      return
    }
    if (sourceId === targetId) {
      this.notice("Choose another machine for handoff")
      return
    }
    this.setState({
      ...this.state,
      handoffPicker: {
        sourceId,
        targetId,
        threadId,
        cwd: this.state.summaries[threadId]?.cwd ?? this.initialDirectory ?? "",
        loading: true,
      },
    })
    this.dispatchInteraction({ type: "overlay.open", overlay: "handoff" })
    this.preflightHandoffPicker()
  }

  private preflightHandoffPicker(): void {
    const picker = this.state.handoffPicker
    if (!picker || !this.currentHandoffPicker(picker)) return
    const preflight = this.ports.machines?.preflightHandoff
    if (!preflight) {
      this.browseHandoffDestination()
      return
    }
    const request = ++this.handoffBrowseRequest
    const epoch = this.runtimeEpoch
    this.setState({
      ...this.state,
      handoffPicker: {
        ...picker,
        loading: true,
        phase: "checking",
        error: undefined,
        preflightError: false,
      },
    })
    this.launch(async () => {
      try {
        await preflight({
          sourceId: picker.sourceId,
          targetId: picker.targetId,
          threadId: picker.threadId,
          cwd: picker.cwd,
        })
        if (
          request !== this.handoffBrowseRequest ||
          !this.currentRuntime(epoch) ||
          !this.currentHandoffPicker(picker)
        )
          return
        this.setState({
          ...this.state,
          handoffPicker: {
            ...picker,
            loading: false,
            phase: undefined,
            preflightError: false,
            error: undefined,
          },
        })
        this.browseHandoffDestination()
      } catch (error) {
        if (
          request !== this.handoffBrowseRequest ||
          !this.currentRuntime(epoch) ||
          !this.currentHandoffPicker(picker)
        )
          return
        this.setState({
          ...this.state,
          handoffPicker: {
            ...picker,
            loading: false,
            phase: undefined,
            preflightError: true,
            error: String(error),
          },
        })
      }
    })
  }

  private currentHandoffPicker(
    picker: NonNullable<WorkbenchState["handoffPicker"]>,
  ): boolean {
    const id = this.state.activeThreadId
    return (
      !this.closing &&
      !this.state.machineChanging &&
      id === picker.threadId &&
      (this.state.machine?.id ?? "local") === picker.sourceId &&
      this.state.handoffPicker?.targetId === picker.targetId &&
      this.state.workspaces[id!]?.interaction.overlay === "handoff"
    )
  }

  private cwdRequest = 0
  browseCwd = (directory?: string): void => {
    const picker = this.state.cwdPicker
    const port = this.ports.directories
    if (!picker) return
    const request = ++this.cwdRequest
    const epoch = this.runtimeEpoch
    const current = () =>
      this.currentRuntime(epoch) &&
      request === this.cwdRequest &&
      this.state.activeThreadId === picker.threadId &&
      this.state.workspaces[picker.threadId]?.interaction.overlay === "cwd"
    this.setState({
      ...this.state,
      cwdPicker: { ...picker, loading: true, error: undefined },
    })
    this.launch(async () => {
      try {
        if (!port)
          throw new Error("Directory browsing is unavailable on this runtime")
        const listing = await port.list(
          picker.listing?.directory ?? picker.cwd,
          directoryArgument(directory ?? picker.cwd),
        )
        if (current())
          this.setState({
            ...this.state,
            cwdPicker: { ...picker, loading: false, listing },
          })
      } catch (error) {
        if (current())
          this.setState({
            ...this.state,
            cwdPicker: { ...picker, loading: false, error: String(error) },
          })
      }
    })
  }
  chooseCwd = (directory: string): void => {
    const id = this.state.activeThreadId
    const summary = id ? this.state.summaries[id] : undefined
    if (!id || !summary) return
    const fail = (error: string) => {
      this.notice(error)
      if (this.state.cwdPicker?.threadId === id)
        this.setState({
          ...this.state,
          cwdPicker: { ...this.state.cwdPicker, loading: false, error },
        })
    }
    if (
      this.state.workspaces[id]?.conversation.activeTurnId ||
      this.threadMutations.has(id) ||
      this.threadContinuations.has(id)
    ) {
      fail(
        "Wait for the session's current work to finish before changing directory",
      )
      return
    }
    const port = this.ports.directories
    if (!port) {
      fail("Directory validation is unavailable on this runtime")
      return
    }
    if (this.closing || this.state.machineChanging || this.retiringThread(id))
      return
    this.launchThreadMutation(id, async (epoch) => {
      try {
        const cwd = await port.resolve(
          summary.cwd,
          directoryArgument(directory),
        )
        if (!this.currentRuntime(epoch)) return
        await this.ports.conversation.updateSettings(id, { cwd })
        if (!this.currentRuntime(epoch)) return
        this.dispatch({
          type: "thread.summary.patch",
          threadId: id,
          patch: { cwd, gitBranch: undefined },
        })
        if (
          this.state.activeThreadId === id &&
          this.state.workspaces[id]?.interaction.overlay === "cwd"
        )
          this.dispatchInteraction({ type: "overlay.close" })
        this.notice(`Working directory: ${cwd}`)
      } catch (error) {
        if (this.currentRuntime(epoch)) fail(String(error))
      }
    })
  }

  browseHandoffDestination = (directory?: string): void => {
    const picker = this.state.handoffPicker
    const list = this.ports.machines?.listHandoffDestinations
    if (!picker || !list || !this.currentHandoffPicker(picker)) return
    if (picker.phase === "checking" || picker.transferring) return
    if (picker.preflightError) {
      this.preflightHandoffPicker()
      return
    }
    const request = ++this.handoffBrowseRequest
    const epoch = this.runtimeEpoch
    this.setState({
      ...this.state,
      handoffPicker: { ...picker, loading: true, error: undefined },
    })
    this.launch(async () => {
      try {
        const listing = await list.call(this.ports.machines, {
          sourceId: picker.sourceId,
          targetId: picker.targetId,
          cwd: picker.cwd,
          directory,
        })
        if (
          request !== this.handoffBrowseRequest ||
          !this.currentRuntime(epoch) ||
          !this.currentHandoffPicker(picker)
        )
          return
        this.setState({
          ...this.state,
          handoffPicker: {
            ...picker,
            listing,
            loading: false,
            error: undefined,
          },
        })
      } catch (error) {
        if (
          request !== this.handoffBrowseRequest ||
          !this.currentRuntime(epoch) ||
          !this.currentHandoffPicker(picker)
        )
          return
        this.setState({
          ...this.state,
          handoffPicker: { ...picker, loading: false, error: String(error) },
        })
      }
    })
  }

  chooseHandoffDestination = (cwd?: string, isolated = false): void => {
    const picker = this.state.handoffPicker
    if (!picker || !this.currentHandoffPicker(picker)) return
    if (picker.loading || picker.transferring || picker.preflightError) return
    const sourceCwd =
      this.state.summaries[this.state.activeThreadId!]?.cwd ??
      this.initialDirectory ??
      ""
    if (sourceCwd !== picker.cwd) {
      const error = "The source directory changed; reopen handoff"
      this.setState({
        ...this.state,
        handoffPicker: { ...picker, loading: false, error },
      })
      this.notice(error)
      return
    }
    this.changeMachine(picker.targetId, true, cwd, isolated)
    if (this.currentHandoffPicker(picker) && this.state.error)
      this.setState({
        ...this.state,
        handoffPicker: { ...picker, loading: false, error: this.state.error },
      })
  }

  favoriteHandoffDestination = (destinationCwd: string): void => {
    const picker = this.state.handoffPicker
    const save = this.ports.machines?.setHandoffDestinationFavorite
    if (
      !picker ||
      picker.loading ||
      !save ||
      !this.currentHandoffPicker(picker)
    )
      return
    const favorite = !picker.listing?.entries.find(
      (entry) => entry.cwd === destinationCwd,
    )?.favorite
    const request = ++this.handoffBrowseRequest
    this.setState({
      ...this.state,
      handoffPicker: { ...picker, loading: true, error: undefined },
    })
    this.launch(async () => {
      try {
        await save.call(this.ports.machines, {
          sourceId: picker.sourceId,
          targetId: picker.targetId,
          cwd: picker.cwd,
          destinationCwd,
          favorite,
        })
        if (
          request !== this.handoffBrowseRequest ||
          !this.currentHandoffPicker(picker)
        )
          return
        this.setState({
          ...this.state,
          handoffPicker: {
            ...picker,
            loading: false,
            error: undefined,
            listing: picker.listing
              ? {
                  ...picker.listing,
                  entries: picker.listing.entries.map((entry) =>
                    entry.cwd === destinationCwd
                      ? { ...entry, favorite }
                      : entry,
                  ),
                }
              : undefined,
          },
        })
      } catch (error) {
        if (
          request !== this.handoffBrowseRequest ||
          !this.currentHandoffPicker(picker)
        )
          return
        this.setState({
          ...this.state,
          handoffPicker: { ...picker, loading: false, error: String(error) },
        })
      }
    })
  }

  private changeMachine(
    targetId: string,
    handoff: boolean,
    destinationCwd?: string,
    isolated = false,
  ): void {
    const machines = this.ports.machines
    if (!machines) {
      this.notice("Machine connections are unavailable")
      return
    }
    if (targetId === (this.state.machine?.id ?? "local")) {
      this.dispatchInteraction({ type: "overlay.close" })
      return
    }
    if (
      this.state.machineChanging ||
      (this.initialization && !this.initializationSettled) ||
      this.restartPending ||
      this.pending.size ||
      this.pendingImages.size
    ) {
      this.notice("Wait for pending operations before changing machines")
      return
    }
    const sourceId = this.state.activeThreadId
    if (
      handoff &&
      (!sourceId || this.state.provisionalThreadIds.includes(sourceId))
    ) {
      this.notice("Start a session before handing it off")
      return
    }
    if (handoff && this.state.connection !== "connected") {
      this.notice("Reconnect the source before handing off")
      return
    }
    const hasHostMentions = () =>
      Boolean(
        sourceId && this.state.workspaces[sourceId]?.composer.mentions.length,
      )
    const mentionNotice =
      "Remove draft file, skill, or plugin references before handoff; reselect them on the destination"
    if (handoff && hasHostMentions()) {
      this.notice(mentionNotice)
      return
    }
    if (handoff && !machines.handoff) {
      this.notice(
        "Native session handoff is not supported by this connection; your session remains here",
      )
      return
    }
    if (
      handoff &&
      Object.values(this.state.workspaces).some(
        (workspace) => workspace.conversation.activeTurnId,
      )
    ) {
      this.notice("Wait for the active turn to finish before handing off")
      return
    }
    if (
      handoff &&
      Object.values(this.state.workspaces).some(
        (workspace) => workspace.composer.outbox.length > 0,
      )
    ) {
      this.notice("Resolve queued or uncertain messages before handing off")
      return
    }
    if (
      handoff &&
      (this.state.approvals.order.length ||
        Object.keys(this.state.questions).length)
    ) {
      this.notice("Resolve pending approvals and questions before handing off")
      return
    }
    const picker =
      handoff &&
      this.state.handoffPicker &&
      this.currentHandoffPicker(this.state.handoffPicker)
        ? this.state.handoffPicker
        : undefined
    const epoch = this.runtimeEpoch
    let progressActive = true
    if (!picker) this.dispatchInteraction({ type: "overlay.close" })
    const fail = (message: string) => {
      this.notice(message)
      if (picker && this.state.handoffPicker?.targetId === picker.targetId)
        this.setState({
          ...this.state,
          handoffPicker: { ...this.state.handoffPicker, error: message },
        })
    }
    const progress = (phase: HandoffPhase) => {
      if (
        !progressActive ||
        !picker ||
        !this.currentRuntime(epoch) ||
        !this.state.machineChanging ||
        this.state.handoffPicker?.targetId !== picker.targetId
      )
        return
      this.setState({
        ...this.state,
        handoffPicker: {
          ...this.state.handoffPicker,
          transferring: true,
          phase,
          error: undefined,
        },
      })
    }
    this.launch(async () => {
      this.setState({
        ...this.state,
        ...(picker
          ? {
              handoffPicker: {
                ...picker,
                transferring: true,
                phase: "checking" as const,
                error: undefined,
              },
            }
          : {}),
        machineChanging: true,
        machineDestination: machines
          .list()
          .find((machine) => machine.id === targetId) ?? { id: targetId },
        error: undefined,
      })
      let destination: MachineRuntime | undefined
      let adopted = false
      let stagedDetach: (() => void) | undefined
      const stagedEvents: RuntimeEvent[] = []
      try {
        const result = handoff
          ? await machines.handoff!({
              sourceId: this.state.machine?.id ?? "local",
              targetId,
              destinationCwd,
              isolated,
              onProgress: progress,
              threadId: sourceId!,
              cwd:
                this.state.summaries[sourceId!]?.cwd ??
                this.initialDirectory ??
                "",
            })
          : await machines.open(targetId)
        destination = result
        if (!this.currentRuntime(epoch))
          throw new Error("Source connection changed while preparing handoff")
        if (result.machine.id !== targetId)
          throw new Error("Machine connection returned the wrong destination")
        stagedDetach = result.connection.subscribe((event) => {
          if (adopted && this.ports.connection === result.connection)
            this.receive(event)
          else stagedEvents.push(event)
        })
        await result.connection.connect()
        if (this.closing) return
        const cached = this.machineStates.get(targetId)
        const resumeId =
          handoff && "threadId" in result
            ? threadId(result.threadId as string)
            : cached?.state.activeThreadId
        const isProvisional =
          !handoff &&
          resumeId &&
          cached?.state.provisionalThreadIds.includes(resumeId)
        const snapshot =
          resumeId && !isProvisional
            ? await result.conversation.resumeThread(resumeId)
            : await result.conversation.startThread(
                result.cwd,
                this.initialModel,
              )
        const summaries = await result.conversation.listThreads()
        if (this.closing) return
        if (stagedEvents.some((event) => event.type === "disconnected"))
          throw new Error("Destination disconnected while preparing")
        if (handoff && hasHostMentions()) throw new Error(mentionNotice)
        if (!this.currentRuntime(epoch))
          throw new Error("Source connection changed while preparing handoff")
        progress("switching")
        await result.commit?.()
        if (this.closing) return
        this.ingress.flush()
        const source = this.state
        const sourceMachine = source.machine?.id ?? "local"
        const sourceLocal = captureLocalState(source, this.localStateSnapshot)
        const sourceCache = {
          ...source,
          machineChanging: false,
          machineDestination: undefined,
        }
        if (handoff && sourceId) {
          sourceCache.activeThreadId = undefined
          sourceCache.threadOrder = sourceCache.threadOrder.filter(
            (id) => id !== sourceId,
          )
          sourceCache.summaries = Object.fromEntries(
            Object.entries(sourceCache.summaries).filter(
              ([id]) => id !== sourceId,
            ),
          )
          sourceCache.workspaces = Object.fromEntries(
            Object.entries(sourceCache.workspaces).filter(
              ([id]) => id !== sourceId,
            ),
          )
        }
        this.machineStates.set(sourceMachine, {
          state: sourceCache,
          localState: sourceLocal,
        })
        try {
          this.ports.onLocalState?.(sourceLocal, sourceMachine)
        } catch {
          // Persistence owns its error policy; a committed handoff must still
          // adopt the destination instead of exposing the archived source.
        }
        const oldConnection = this.ports.connection
        this.unsubscribe?.()
        this.unsubscribe = undefined
        ++this.runtimeEpoch
        ++this.navigationRevision
        this.historyNavigation = undefined
        this.navigationHistory.adopt(new NavigationHistory())
        this.loaded.clear()
        this.buffered.clear()
        this.resumes.clear()
        this.answering.clear()
        this.threadMutations.clear()
        this.catalogThreadIds.clear()
        this.catalogRequest = undefined
        this.sessionCatalogRequest = undefined
        this.pendingSubmitActivity.clear()
        this.ports.conversation = result.conversation
        this.ports.approvals = result.approvals
        this.ports.connection = result.connection
        this.ports.models = result.models
        this.ports.directories = result.directories
        if (result.resolveDirectory)
          this.ports.resolveDirectory = result.resolveDirectory
        this.ports.localState =
          cached?.localState ?? result.localState ?? emptyLocalState()
        this.localStateSnapshot = this.ports.localState
        this.recoveryViews = { ...this.localStateSnapshot.threads }
        if (handoff && sourceId && resumeId)
          this.recoveryViews[resumeId] = sourceLocal.threads[sourceId]!
        this.initialDirectory = result.cwd
        this.initialResume = snapshot?.summary.id
        this.initialResumeMode = undefined
        this.initialStartAttempted = true
        const next = cached?.state ?? initialWorkbench()
        this.setState({
          ...invalidateRuntimeState(next),
          machine: result.machine,
          machines: machines.list(),
          machineChanging: false,
          machineDestination: undefined,
          cwdPicker: undefined,
          handoffPicker: undefined,
          preferences: source.preferences,
          connection: "connected",
          error: undefined,
        })
        adopted = true
        this.unsubscribe = stagedDetach
        this.registerSummaries(summaries)
        if (snapshot) this.hydrate(snapshot, true)
        else if (!this.state.activeThreadId)
          this.prepareDraft(result.cwd, this.initialModel)
        for (const event of stagedEvents) this.receive(event)
        if (!handoff && !cached)
          this.dispatchInteraction({
            type: "overlay.open",
            overlay: "sessions",
          })
        await oldConnection.close().catch(() => {})
      } catch (error) {
        fail(`Machine change failed: ${String(error)}`)
      } finally {
        progressActive = false
        if (!adopted) {
          stagedDetach?.()
          await destination
            ?.rollback?.()
            .catch((error) => fail(`Handoff rollback failed: ${String(error)}`))
          await destination?.connection.close().catch(() => {})
        }
        if (!this.closing)
          this.setState({
            ...this.state,
            machineChanging: false,
            machineDestination: undefined,
            ...(picker &&
            !adopted &&
            this.state.handoffPicker?.targetId === picker.targetId
              ? {
                  handoffPicker: {
                    ...this.state.handoffPicker,
                    loading: false,
                    transferring: false,
                    phase: undefined,
                  },
                }
              : {}),
          })
      }
    })
  }

  restart = (): void => {
    if (this.restartPending || this.closing || this.state.machineChanging)
      return
    this.ingress.flush()
    const ephemeralSides = Object.values(this.state.sideChats).filter(
      (side) => side.ephemeral,
    )
    if (ephemeralSides.length) {
      const retired = new Set(
        ephemeralSides.flatMap((side) =>
          side.threadId ? [side.threadId] : [],
        ),
      )
      for (const child of retired) {
        this.navigationHistory.removeThread(child)
        this.loaded.delete(child)
        this.buffered.delete(child)
      }
      const activeSide = ephemeralSides.find(
        (side) => side.threadId === this.state.activeThreadId,
      )
      this.setState({
        ...this.state,
        activeThreadId: activeSide?.parentId ?? this.state.activeThreadId,
        sideChats: Object.fromEntries(
          Object.entries(this.state.sideChats).filter(
            ([, side]) => !side.ephemeral,
          ),
        ),
        summaries: Object.fromEntries(
          Object.entries(this.state.summaries).filter(
            ([id]) => !retired.has(threadId(id)),
          ),
        ),
        workspaces: Object.fromEntries(
          Object.entries(this.state.workspaces).filter(
            ([id]) => !retired.has(threadId(id)),
          ),
        ),
        threadOrder: this.state.threadOrder.filter((id) => !retired.has(id)),
        favoriteThreadIds: this.state.favoriteThreadIds.filter(
          (id) => !retired.has(id),
        ),
        agentRelationships: this.state.agentRelationships.filter(
          (link) => !retired.has(link.childId) && !retired.has(link.parentId),
        ),
        retiredSideThreadIds: [
          ...new Set([...this.state.retiredSideThreadIds, ...retired]),
        ],
      })
    }
    this.restartPending = true
    this.historyNavigation = undefined
    const epoch = ++this.runtimeEpoch
    const id = this.state.activeThreadId
    this.recoveryViews = captureLocalState(
      this.state,
      emptyLocalState(),
    ).threads
    const revision = ++this.navigationRevision
    this.clearNavigationIntent()
    this.answering.clear()
    this.loaded.clear()
    this.buffered.clear()
    this.resumes.clear()
    this.threadMutations.clear()
    this.setState({
      ...invalidateRuntimeState(this.state),
      connection: "connecting",
      error: undefined,
    })
    const operation = this.launch(async () => {
      try {
        // Pending RPCs settle on transport close; never replay their submissions.
        await this.ports.connection.restart()
        if (!this.currentRuntime(epoch)) return
        this.setState({ ...this.state, connection: "connected" })
        // A cold-start draft has no server thread to resume. Recreate a real
        // thread and let hydrate bind the preserved local composer/outbox.
        if (id && !this.state.provisionalThreadIds.includes(id)) {
          const snapshot = await this.ports.conversation.resumeThread(id)
          if (this.currentRuntime(epoch))
            this.hydrate(snapshot, revision === this.navigationRevision)
          const background = new Set(
            Object.values(this.state.sideChats).flatMap((side) =>
              side.threadId ? [side.parentId, side.threadId] : [],
            ),
          )
          background.delete(id)
          for (const other of background) {
            if (!this.currentRuntime(epoch)) return
            const resumed = await this.ports.conversation.resumeThread(other)
            if (this.currentRuntime(epoch)) this.hydrate(resumed, false)
          }
        } else if (this.initialDirectory) {
          const snapshot = await this.ports.conversation.startThread(
            this.initialDirectory,
            this.initialModel,
          )
          if (this.currentRuntime(epoch))
            this.hydrate(snapshot, revision === this.navigationRevision)
        }
      } catch (error) {
        if (!this.currentRuntime(epoch)) return
        this.dispatch({
          type: "connection.changed",
          connection: "error",
          error: String(error),
        })
        throw error
      } finally {
        this.restartPending = false
      }
    })
    this.restartBarrier = operation
    void operation?.finally(() => {
      if (this.restartBarrier === operation) this.restartBarrier = undefined
    })
  }
  toggleFavorite = (id: ThreadId): void =>
    this.dispatch({ type: "thread.favorite.toggle", threadId: id })
  renameThread = (id: ThreadId, title: string): void => {
    const name = title.replace(/\s+/gu, " ").trim()
    if (!name) {
      this.notice("A session name cannot be empty")
      return
    }
    this.launchThreadMutation(id, async (epoch) => {
      await this.ports.conversation.renameThread(id, name)
      if (this.currentRuntime(epoch)) {
        if (!this.state.summaries[id])
          this.dispatch({
            type: "thread.register",
            summary: {
              id,
              title: name,
              titleSource: "name",
              cwd: this.initialDirectory ?? "",
              model: "",
              reasoningEffort: "",
              status: "idle",
            },
          })
        else
          this.dispatch({
            type: "thread.summary.patch",
            threadId: id,
            patch: { title: name, titleSource: "name" },
          })
      }
    })
  }
  openThread = (id: ThreadId): void => {
    this.historyNavigation = undefined
    this.navigateThread(id)
  }
  private navigateHistory(direction: "back" | "forward"): void {
    if (this.historyNavigation) {
      if (this.historyNavigation.queue.length < 100)
        this.historyNavigation.queue.push(direction)
      return
    }
    this.navigationHistory.seed(this.state)
    const target = this.navigationHistory.peek(direction)
    if (!target) return
    const pending =
      !this.loaded.has(target.threadId) || Boolean(this.restartBarrier)
    const request = { queue: [] as ("back" | "forward")[] }
    if (pending) this.historyNavigation = request
    const operation = this.navigateThread(target.threadId, {
      direction,
      target,
    })
    if (pending)
      void operation?.finally(() => {
        if (this.historyNavigation !== request) return
        this.historyNavigation = undefined
        if (this.state.activeThreadId !== target.threadId) return
        for (const next of request.queue) this.navigateHistory(next)
      })
  }
  private navigateThread(
    id: ThreadId,
    restore?: { direction: "back" | "forward"; target: NavigationLocation },
  ): Promise<void> | undefined {
    if (this.state.retiredSideThreadIds.includes(id)) {
      this.notice("This side chat was quit and cannot be reopened")
      return
    }
    const revision = ++this.navigationRevision
    const epoch = this.runtimeEpoch
    return this.launch(async () => {
      if (this.restartBarrier) await this.restartBarrier
      if (!this.currentRuntime(epoch) || this.state.connection !== "connected")
        return
      if (!this.loaded.has(id)) {
        let pending = this.resumes.get(id)
        if (!pending) {
          pending = this.ports.conversation.resumeThread(id)
          this.resumes.set(id, pending)
        }
        try {
          let snapshot: SessionSnapshot
          try {
            snapshot = await pending
          } catch (error) {
            if (this.currentRuntime(epoch)) throw error
            return
          }
          if (!this.currentRuntime(epoch)) return
          if (!this.loaded.has(id)) this.hydrate(snapshot, false)
        } finally {
          if (this.resumes.get(id) === pending) this.resumes.delete(id)
        }
      }
      if (this.currentRuntime(epoch) && revision === this.navigationRevision) {
        const origin = navigationLocation(this.state)
        if (
          restore &&
          (!origin ||
            !this.navigationHistory.commit(
              restore.direction,
              restore.target,
              origin,
            ))
        )
          return
        const side = sideChatForChild(this.state, id)
        const sourceThread = this.state.activeThreadId
        const prepared = sourceThread
          ? transitionWorkbench(this.state, {
              type: "interaction.command",
              threadId: sourceThread,
              command: { type: "overlay.close" },
            }).state
          : this.state
        const visible =
          side && !side.visible && side.status !== "quitting"
            ? {
                ...prepared,
                sideChats: {
                  ...prepared.sideChats,
                  [side.parentId]: { ...side, visible: true },
                },
              }
            : prepared
        if (restore) {
          const switched = transitionWorkbench(visible, {
            type: "thread.switch",
            threadId: id,
          }).state
          const foldedCursor =
            restore.target.cursor &&
            switched.workspaces[id]?.transcript.folded[
              restore.target.cursor.itemId
            ]
              ? restore.target.cursor.itemId
              : undefined
          const restored = restoreNavigationLocation(switched, restore.target)
          const transcript = restored.workspaces[id]?.transcript
          const point =
            transcript?.viewport.kind === "point"
              ? transcript.viewport.point
              : undefined
          const presentationId =
            threadForPresentation(restored, "side") === id
              ? "side"
              : threadForPresentation(restored, "main") === id
                ? "main"
                : undefined
          this.setState(restored, {
            ...(foldedCursor ? { foldItemIds: [foldedCursor] } : {}),
            ...(point && presentationId
              ? {
                  reveal: {
                    threadId: id,
                    presentationId,
                    request: {
                      id: ++this.revealRevision,
                      point,
                      reason: "history" as const,
                    },
                  },
                }
              : {}),
          })
        } else {
          const switched = transitionWorkbench(visible, {
            type: "thread.switch",
            threadId: id,
          }).state
          const closed = transitionWorkbench(switched, {
            type: "interaction.command",
            threadId: id,
            command: { type: "overlay.close" },
          }).state
          if (this.state.activeThreadId !== closed.activeThreadId) {
            this.navigationHistory.seed(this.state)
            if (origin) this.navigationHistory.record(origin)
          }
          const transcript = closed.workspaces[id]?.transcript
          const point =
            transcript?.viewport.kind === "point"
              ? transcript.viewport.point
              : undefined
          const presentationId =
            threadForPresentation(closed, "side") === id
              ? "side"
              : threadForPresentation(closed, "main") === id
                ? "main"
                : undefined
          this.setState(
            closed,
            point && presentationId
              ? {
                  reveal: {
                    threadId: id,
                    presentationId,
                    request: {
                      id: ++this.revealRevision,
                      point,
                      reason: "thread",
                    },
                  },
                }
              : undefined,
          )
        }
      }
    })
  }
  interrupt = (): void => {
    if (this.state.machineChanging) return
    const workspace = activeWorkspace(this.state)
    const turn = workspace?.conversation.activeTurnId
    if (
      !workspace ||
      !turn ||
      this.state.interruptingTurns[workspace.conversation.threadId] === turn
    )
      return
    const thread = workspace.conversation.threadId
    this.dispatch({
      type: "turn.interrupt.requested",
      threadId: thread,
      turnId: turn,
    })
    this.launch(async () => {
      try {
        await this.ports.conversation.interruptTurn(thread, turn)
      } catch (error) {
        this.dispatch({
          type: "turn.interrupt.failed",
          threadId: thread,
          turnId: turn,
        })
        throw error
      }
    })
  }
  transcript = (command: TranscriptAction): void => {
    if (command.type === "link.action") {
      this.readLinkAction(command)
      return
    }
    if (command.type === "link.picker") {
      this.showLinkPicker(command.presentationId)
      return
    }
    if (command.type === "child.open") {
      const read = this.presentationContext(command.presentationId)
      if (!read) return
      const { threadId, workspace, transcript } = read
      if (threadId !== this.state.activeThreadId) return
      const id = transcript.cursor?.itemId
      const item = id ? workspace.conversation.items[id] : undefined
      const children =
        item?.kind === "agent"
          ? item.agentThreadIds.filter((childId) =>
              this.state.agentRelationships.some(
                (link) =>
                  link.parentId === threadId && link.childId === childId,
              ),
            )
          : []
      if (children.length === 1) this.openChildThread(children[0]!)
      else if (children.length > 1) {
        this.dispatchInteraction({ type: "overlay.open", overlay: "agents" })
        this.setState({ ...this.state, agentPickerTargets: children })
      } else this.notice("No child conversation on this row")
      return
    }
    if (
      command.type === "reference" ||
      command.type === "copy" ||
      command.type === "url.open"
    ) {
      this.readTranscript(command)
      return
    }
    const workspace = activeWorkspace(this.state)
    if (!workspace) return
    const move = (
      point?: LogicalPoint,
      record = true,
      revealReason?: TranscriptRevealRequest["reason"],
      preserveFolds = false,
      preferredScreenRow = 2,
    ) => {
      if (!point) return
      this.dispatch(
        record
          ? {
              type: "transcript.navigate",
              command: {
                type: "jump.to",
                target: { point, preferredScreenRow },
                preserveFolds,
              },
              revealReason,
            }
          : {
              type: "transcript.navigate",
              command: {
                type: "cursor.reveal",
                point,
                preferredScreenRow: 2,
                preserveFolds,
              },
            },
      )
    }
    const preserveVisual = () =>
      workspace.interaction.surface === "transcript" &&
      Boolean(workspace.transcript.selection) &&
      (workspace.interaction.mode === "visual" ||
        workspace.interaction.mode === "command")
    const navigationFocusMode = (): "normal" | "visual" =>
      preserveVisual() ? "visual" : "normal"
    const navigationOrigin = () =>
      workspace.interaction.surface === "transcript" &&
      workspace.transcript.cursor
        ? { point: workspace.transcript.cursor, preferredScreenRow: 0 }
        : workspace.transcript.viewport.kind === "point"
          ? {
              point: workspace.transcript.viewport.point,
              preferredScreenRow:
                workspace.transcript.viewport.preferredScreenRow,
            }
          : undefined
    switch (command.type) {
      case "navigate": {
        const direction = command.motion.endsWith("previous")
          ? "backward"
          : "forward"
        const count = Math.max(1, command.count ?? 1)
        const transcript = workspace.transcript
        if (
          command.motion.startsWith("word-") ||
          command.motion.startsWith("WORD-")
        ) {
          const presentation = this.activeTranscriptPresentation()
          const frame = presentation
            ? this.transcriptRuntime(presentation)?.getSnapshot()
            : undefined
          const motion = command.motion.endsWith("previous")
            ? "previous"
            : command.motion.endsWith("end")
              ? "end"
              : "next"
          move(
            moveByWord(
              transcript,
              motion,
              transcript.cursor,
              count,
              command.motion.startsWith("WORD-"),
              {
                isItemHidden: (itemId) => {
                  const batch = frame?.window.activityBatchByItem[itemId]
                  return Boolean(
                    batch &&
                    itemId !== batch.leadItemId &&
                    frame?.window.activityPresentation[batch.blockKeys[0]!]
                      ?.kind === "activity-lead",
                  )
                },
              },
            ),
            false,
            undefined,
            true,
          )
        } else if (command.motion.startsWith("block-")) {
          const presentation = this.activeTranscriptPresentation()
          const frame = presentation
            ? this.transcriptRuntime(presentation)?.getSnapshot()
            : undefined
          const target = moveBySemanticBlock(
            transcript,
            direction,
            transcript.cursor,
            count,
            {
              isItemHidden: (itemId) => {
                const batch = frame?.window.activityBatchByItem[itemId]
                return Boolean(
                  batch &&
                  itemId !== batch.leadItemId &&
                  frame?.window.activityPresentation[batch.blockKeys[0]!]
                    ?.kind === "activity-lead",
                )
              },
            },
          )
          move(
            target,
            true,
            undefined,
            true,
            target && presentation
              ? this.transcriptRuntime(presentation)?.navigationScreenRow(
                  target,
                  direction,
                  command.viewportRows,
                )
              : undefined,
          )
        } else if (command.motion.startsWith("url-"))
          move(
            moveByUrl(transcript, direction, transcript.cursor, {
              count,
              wrap: true,
            }),
            true,
            "url",
          )
        else if (command.motion === "first-content")
          move(firstContentPoint(transcript), false, undefined, true)
        else
          move(moveByMessage(transcript, direction, transcript.cursor, count))
        break
      }
      case "search": {
        const query = command.query || workspace.transcript.search?.query || ""
        const matches = findSearchMatches(workspace.transcript, query)
        const target = adjacentSearchMatch(
          workspace.transcript,
          matches,
          command.direction,
        )?.from
        if (target)
          this.dispatch({
            type: "transcript.navigate",
            focusMode: navigationFocusMode(),
            command: {
              type: "search.jump",
              search: { query, direction: command.direction },
              target: { point: target, preferredScreenRow: 2 },
            },
          })
        else
          this.dispatch({
            type: "transcript.navigate",
            focusMode: navigationFocusMode(),
            command: {
              type: "search.set",
              query,
              direction: command.direction,
            },
          })
        if (!matches.length) this.notice(`Pattern not found: ${query}`)
        break
      }
      case "search.next": {
        const search = workspace.transcript.search
        if (!search) {
          this.notice("Search with / or ? first")
          break
        }
        const direction = command.reverse
          ? search.direction === "forward"
            ? "backward"
            : "forward"
          : search.direction
        const target = adjacentSearchMatch(
          workspace.transcript,
          findSearchMatches(workspace.transcript, search.query),
          direction,
          workspace.transcript.cursor,
          { count: command.count },
        )?.from
        if (target)
          this.dispatch({
            type: "transcript.navigate",
            focusMode: navigationFocusMode(),
            command: {
              type: "search.jump",
              target: { point: target, preferredScreenRow: 2 },
            },
          })
        break
      }
      case "selection.swap":
        this.dispatch({ type: "transcript.command", command })
        break
      case "cursor.move":
        this.dispatch({
          type: "transcript.command",
          command: {
            type: "cursor.move",
            point: command.target,
            preferredScreenRow: command.preferredScreenRow,
          },
        })
        break
      case "jump": {
        if (!workspace.transcript.projectionById[command.target.itemId]) break
        const originRow =
          command.originPreferredScreenRow ??
          (command.origin &&
          workspace.transcript.viewport.kind === "point" &&
          workspace.transcript.viewport.point.itemId ===
            command.origin.itemId &&
          workspace.transcript.viewport.point.graphemeOffset ===
            command.origin.graphemeOffset
            ? workspace.transcript.viewport.preferredScreenRow
            : 0)
        this.dispatch({
          type: "transcript.navigate",
          focusMode:
            Boolean(command.extend) && preserveVisual() ? "visual" : "normal",
          command: {
            type: "jump.to",
            preserveFolds: command.preserveFolds,
            target: {
              point: command.target,
              preferredScreenRow: command.preferredScreenRow ?? 2,
            },
            origin: command.origin
              ? { point: command.origin, preferredScreenRow: originRow }
              : undefined,
            clearSelection: !command.extend,
          },
        })
        break
      }
      case "jump.back":
      case "jump.forward": {
        this.navigateHistory(command.type === "jump.back" ? "back" : "forward")
        break
      }
      case "mark.set": {
        const transcript = workspace.transcript
        if (!/^[a-zA-Z]$/.test(command.name)) {
          this.notice(`Invalid mark: ${command.name}`)
          break
        }
        const point =
          workspace.interaction.surface === "transcript" && transcript.cursor
            ? transcript.cursor
            : transcript.viewport.kind === "point"
              ? transcript.viewport.point
              : (transcript.cursor ??
                (() => {
                  const itemId = transcript.order.at(-1),
                    projection = itemId
                      ? transcript.projectionById[itemId]
                      : undefined
                  return itemId && projection
                    ? { itemId, graphemeOffset: projection.sourceSpans.length }
                    : undefined
                })())
        if (!point) {
          this.notice("No transcript position to mark")
          break
        }
        const preferredScreenRow =
          transcript.viewport.kind === "point" &&
          transcript.viewport.point.itemId === point.itemId &&
          transcript.viewport.point.graphemeOffset === point.graphemeOffset
            ? transcript.viewport.preferredScreenRow
            : 0
        this.dispatch({
          type: "transcript.command",
          command: {
            type: "mark.set",
            name: command.name,
            target: { point, preferredScreenRow },
          },
        })
        break
      }
      case "mark.jump": {
        const target = workspace.transcript.marks[command.name]
        if (!target) {
          this.notice(`Mark not set: ${command.name}`)
          break
        }
        const changesDisplay =
          workspace.transcript.folded[target.point.itemId] ||
          workspace.transcript.cursor?.itemId !== target.point.itemId ||
          workspace.transcript.cursor.graphemeOffset !==
            target.point.graphemeOffset ||
          workspace.transcript.viewport.kind !== "point" ||
          workspace.transcript.viewport.point.itemId !== target.point.itemId ||
          workspace.transcript.viewport.point.graphemeOffset !==
            target.point.graphemeOffset ||
          workspace.transcript.viewport.preferredScreenRow !==
            target.preferredScreenRow
        this.dispatch({
          type: "transcript.navigate",
          focusMode: changesDisplay ? navigationFocusMode() : undefined,
          command: { ...command, origin: navigationOrigin() },
        })
        break
      }
      case "selection.begin":
      case "selection.shape":
        this.dispatch({ type: "transcript.command", command })
        break
      case "selection.clear":
        this.dispatch({ type: "transcript.command", command })
        break
      case "viewport.anchor":
        this.dispatch({ type: "transcript.command", command })
        break
      case "viewport.tail": {
        this.dispatch({
          type: "transcript.command",
          command: { type: "tail.attach" },
        })
        break
      }
      case "viewport.scroll": {
        const point = workspace.transcript.cursor
        if (point)
          this.dispatch({
            type: "transcript.command",
            command: { type: "viewport.anchor", point, preferredScreenRow: 0 },
          })
        break
      }
      case "fold.set":
      case "fold.all":
      case "fold.defaults":
        this.dispatch({ type: "transcript.command", command })
        break
      case "fork":
        this.requestFork(command.itemId)
        break
    }
  }
  executeCommand = (
    line: string,
    presentationId?: TranscriptPresentationId,
  ): void => {
    if (/^[/?]/.test(line)) {
      this.transcript({
        type: "search",
        query: line.slice(1),
        direction: line[0] === "/" ? "forward" : "backward",
      })
      return
    }
    if (presentationId) {
      const context = this.presentationContext(presentationId)
      if (context)
        this.dispatch({
          type: "interaction.command",
          threadId: context.threadId,
          command: { type: "mode.normal" },
        })
    } else this.dispatchInteraction({ type: "mode.normal" })
    this.runCommand(parseCommand(line), presentationId)
  }
  executeNamedCommand = (
    name: string,
    presentationId?: TranscriptPresentationId,
  ): void => this.runCommand(parseCommand(name), presentationId)
  private savePreferences(next: DisplayPreferences): void {
    const revision = ++this.preferenceRevision
    this.desiredPreferences = next
    const operation = this.preferenceTail
      .then(async () => {
        await this.ports.preferences?.save(next)
        this.setState({ ...this.state, preferences: next })
      })
      .catch((error) => {
        if (revision === this.preferenceRevision)
          this.desiredPreferences = this.state.preferences
        throw error
      })
    this.preferenceTail = operation.catch(() => {})
    this.launch(() => operation)
  }
  private launchThreadMutation(
    id: ThreadId,
    operation: (epoch: number) => Promise<void>,
  ): void {
    if (this.closing || this.state.machineChanging) return
    if (this.retiringThread(id)) {
      this.notice("Side chat is quitting; new work is paused")
      return
    }
    const epoch = this.runtimeEpoch
    const previous = this.threadMutations.get(id) ?? Promise.resolve()
    const pending = previous
      .catch(() => {})
      .then(async () => {
        if (
          !this.currentRuntime(epoch) ||
          this.state.machineChanging ||
          this.retiringThread(id)
        )
          return
        try {
          await operation(epoch)
        } catch (error) {
          if (this.currentRuntime(epoch)) throw error
        }
      })
    this.threadMutations.set(id, pending)
    this.launch(async () => {
      try {
        await pending
      } finally {
        if (this.threadMutations.get(id) === pending)
          this.threadMutations.delete(id)
      }
    })
  }
  refreshBackgroundTerminals = (): void => {
    const active = this.state.activeThreadId
    const list = this.ports.conversation.listBackgroundTerminals
    if (!active || !list) {
      this.setState({
        ...this.state,
        backgroundTerminals: {
          loading: false,
          rows: [],
          error: active
            ? "This runtime does not support background terminals"
            : "Open a session to view background terminals",
        },
      })
      return
    }
    const request = ++this.backgroundTerminalRequest
    const epoch = this.runtimeEpoch
    let root = active
    const parents = new Map(
      this.state.agentRelationships.map((link) => [
        link.childId,
        link.parentId,
      ]),
    )
    const seenParents = new Set<string>()
    while (parents.has(root) && !seenParents.has(root)) {
      seenParents.add(root)
      root = parents.get(root)!
    }
    const ids = [root]
    for (let index = 0; index < ids.length; index++)
      for (const link of this.state.agentRelationships)
        if (link.parentId === ids[index] && !ids.includes(link.childId))
          ids.push(link.childId)
    this.setState({
      ...this.state,
      backgroundTerminals: { loading: true, rows: [] },
    })
    this.launch(async () => {
      const results = await Promise.allSettled(
        ids.map((id) => list.call(this.ports.conversation, id)),
      )
      if (
        !this.currentRuntime(epoch) ||
        request !== this.backgroundTerminalRequest ||
        this.state.activeThreadId !== active
      )
        return
      const rows = results.flatMap((result) =>
        result.status === "fulfilled" ? result.value : [],
      )
      const failures = results.filter((result) => result.status === "rejected")
      this.setState({
        ...this.state,
        backgroundTerminals: {
          loading: false,
          rows,
          ...(failures.length
            ? {
                error: `Could not inspect ${failures.length} session${failures.length === 1 ? "" : "s"}`,
              }
            : {}),
        },
      })
    })
  }
  stopBackgroundTerminal = (threadId: ThreadId, processId: string): void => {
    const terminate = this.ports.conversation.terminateBackgroundTerminal
    if (!terminate) {
      this.notice("This runtime does not support stopping background terminals")
      return
    }
    const epoch = this.runtimeEpoch
    const active = this.state.activeThreadId
    this.launch(async () => {
      const terminated = await terminate.call(
        this.ports.conversation,
        threadId,
        processId,
      )
      if (!this.currentRuntime(epoch) || this.state.activeThreadId !== active)
        return
      this.notice(
        terminated
          ? `Stopped background terminal ${processId}`
          : `Background terminal ${processId} is no longer running`,
      )
      this.refreshBackgroundTerminals()
    })
  }
  stopAllBackgroundTerminals = (): void => {
    const terminate = this.ports.conversation.terminateBackgroundTerminal
    if (!terminate) {
      this.notice("This runtime does not support stopping background terminals")
      return
    }
    const rows = [
      ...new Map(
        this.state.backgroundTerminals.rows.map((row) => [
          `${row.threadId}:${row.processId}`,
          row,
        ]),
      ).values(),
    ]
    if (!rows.length) {
      this.notice("No running background terminals")
      return
    }
    const epoch = this.runtimeEpoch
    const active = this.state.activeThreadId
    this.launch(async () => {
      const results = await Promise.allSettled(
        rows.map((row) =>
          terminate.call(this.ports.conversation, row.threadId, row.processId),
        ),
      )
      if (!this.currentRuntime(epoch) || this.state.activeThreadId !== active)
        return
      const stopped = results.filter(
        (result) => result.status === "fulfilled" && result.value,
      ).length
      this.notice(
        stopped === rows.length
          ? `Stopped ${stopped} background terminal${stopped === 1 ? "" : "s"}`
          : `Stopped ${stopped} of ${rows.length} background terminals`,
      )
      this.refreshBackgroundTerminals()
    })
  }
  private runCommand(
    parsed: ExCommand,
    presentationId?: TranscriptPresentationId,
  ): void {
    if (parsed.kind === "empty") return
    if (parsed.kind === "unknown") {
      this.notice(`Unknown command: ${parsed.name}`)
      return
    }
    const invalid = validateCommand(parsed)
    if (invalid) {
      this.notice(invalid)
      return
    }
    const { name: command, argument } = parsed
    const transcriptPresentation =
      presentationId ?? this.activeTranscriptPresentation()
    if (this.state.machineChanging) {
      const error = "Connecting to machine; commands are paused"
      if (command === "machine")
        this.setState({
          ...this.state,
          machineManagement: { pending: false, error },
        })
      this.notice(error)
      return
    }
    switch (command) {
      case "caffeinate": {
        const power = this.ports.power
        if (!power) {
          this.notice("Caffeinate is unavailable in this runtime")
          break
        }
        if (!["", "on", "off", "toggle"].includes(argument)) {
          this.notice("Usage: :caffeinate [on|off|toggle]")
          break
        }
        const enabled =
          argument === "on"
            ? true
            : argument === "off"
              ? false
              : !power.getSnapshot().enabled
        this.launch(async () => {
          await power.setEnabled(enabled)
        })
        break
      }
      case "machine":
        if (!this.ports.machines) {
          const error = "Machine connections are unavailable"
          this.setState({
            ...this.state,
            machineManagement: { pending: false, error },
          })
          this.notice(error)
        } else if (argument) {
          if (!this.manageMachine(argument)) this.changeMachine(argument, false)
        } else
          this.dispatchInteraction({
            type: "overlay.open",
            overlay: "machines",
          })
        break
      case "handoff":
        try {
          const selection = parseHandoffArgument(argument)
          if (selection.isolated || selection.destinationCwd !== undefined)
            this.changeMachine(
              selection.targetId,
              true,
              selection.destinationCwd,
              selection.isolated,
            )
          else this.openHandoffPicker(selection.targetId)
        } catch (error) {
          this.notice(String(error))
        }
        break
      case "compact": {
        const id = this.state.activeThreadId
        if (!id) {
          this.notice("Open a session before compacting")
          break
        }
        if (this.state.compactingThreads[id]) break
        if (this.retiringThread(id)) {
          this.notice("Side chat is quitting; new work is paused")
          break
        }
        const blocked = compactionBlockReason(this.state, id)
        if (blocked) {
          this.notice(blocked)
          break
        }
        const compact = this.ports.conversation.compactThread
        if (!compact) {
          this.notice("This runtime does not support compaction")
          break
        }
        const epoch = this.runtimeEpoch
        const request = {
          phase: "requested" as const,
          requestId: crypto.randomUUID(),
        }
        this.setState({
          ...this.state,
          error: undefined,
          compactingThreads: { ...this.state.compactingThreads, [id]: request },
        })
        const pending = this.launch(async () => {
          try {
            await compact.call(this.ports.conversation, id)
          } catch (error) {
            if (
              !this.currentRuntime(epoch) ||
              this.state.compactingThreads[id]?.requestId !== request.requestId
            )
              return
            this.dispatch({
              type: "compaction.observed",
              observation: {
                threadId: id,
                phase: "failed",
                error: `Compaction failed: ${String(error)}`,
              },
            })
          }
        })
        this.trackContinuation(id, pending)
        break
      }
      case "goal": {
        const id = this.state.activeThreadId
        if (!id) {
          this.notice("Open a session before setting a goal")
          break
        }
        this.launchThreadMutation(id, async (epoch) => {
          const message = await executeGoalCommand(
            this.ports.conversation,
            id,
            argument,
          )
          if (this.currentRuntime(epoch) && this.state.activeThreadId === id)
            this.notice(message)
        })
        break
      }
      case "submit":
        this.submit(
          argument === "queue"
            ? "next-turn"
            : argument === "steer" || this.ports.busySubmit === "steer"
              ? "steer"
              : "next-turn",
        )
        break
      case "performance": {
        if (!this.ports.exportPerformance) {
          this.notice("Performance export is unavailable")
          break
        }
        this.launch(async () => {
          const path = await this.ports.exportPerformance!()
          if (!this.closing) this.notice(`Performance trace saved: ${path}`)
        })
        break
      }
      case "diff": {
        const targetId = this.presentationThread(
          this.state,
          transcriptPresentation ?? "main",
        )
        const workspace = targetId ? this.state.workspaces[targetId] : undefined
        if (!targetId || !workspace) {
          this.notice("Open a session before changing diff layout")
          break
        }
        const current = workspace.transcript.diffView ?? "stacked"
        const requested = argument.trim()
        const next = requested
          ? requested === "side-by-side"
            ? "side-by-side"
            : "stacked"
          : current === "stacked"
            ? "side-by-side"
            : "stacked"
        this.setState({
          ...this.state,
          workspaces: {
            ...this.state.workspaces,
            [targetId]: {
              ...workspace,
              transcript: { ...workspace.transcript, diffView: next },
            },
          },
        })
        this.notice(
          `Diff layout: ${next === "stacked" ? "stacked" : "side by side"}`,
        )
        break
      }
      case "insert":
        this.dispatchInteraction({ type: "mode.insert" })
        break
      case "normal":
        this.dispatchInteraction({ type: "mode.normal" })
        break
      case "visual": {
        const transcript = activeWorkspace(this.state)?.transcript
        const first = transcript?.order[0]
        const point =
          transcript?.cursor ??
          (first ? { itemId: first, graphemeOffset: 0 } : undefined)
        if (!point) {
          this.notice("No transcript content to select")
          break
        }
        this.dispatchInteraction({ type: "focus.set", surface: "transcript" })
        this.transcript({
          type: "cursor.move",
          target: point,
          preferredScreenRow: 2,
          extend: false,
        })
        this.transcript({ type: "selection.begin", shape: "character" })
        this.dispatchInteraction({ type: "mode.visual" })
        break
      }
      case "theme":
      case "syntax": {
        if (!argument) {
          this.notice(
            `${command}: ${[...themeNames, ...(command === "syntax" ? ["theme"] : [])].join(", ")}`,
          )
          break
        }
        if (
          !isThemeName(argument) &&
          !(command === "syntax" && argument === "theme")
        ) {
          this.notice(`Unknown ${command}: ${argument}`)
          break
        }
        const current = this.desiredPreferences ??
          this.state.preferences ?? {
            theme: "ember-tide" as const,
            syntaxTheme: "theme" as const,
          }
        const next =
          command === "theme" && isThemeName(argument)
            ? { ...current, theme: argument }
            : {
                ...current,
                syntaxTheme: argument as typeof current.syntaxTheme,
              }
        this.savePreferences(next)
        break
      }
      case "quit":
        this.ports.quit()
        break
      case "sessions": {
        if (!argument) {
          this.dispatchInteraction({
            type: "overlay.open",
            overlay: "sessions",
          })
        } else this.openThread(threadId(argument))
        break
      }
      case "manual":
        this.dispatchInteraction({ type: "overlay.open", overlay: "manual" })
        break
      case "help": {
        const name = resolveCommandName(argument)
        if (name === "manual")
          this.dispatchInteraction({ type: "overlay.open", overlay: "manual" })
        else if (name)
          this.notice(
            `:${commandDescriptors[name].usage} — ${commandDescriptors[name].description}`,
          )
        else this.dispatchInteraction({ type: "overlay.open", overlay: "help" })
        break
      }
      case "favorite": {
        const id = this.state.activeThreadId
        if (!id) break
        const favorite = this.state.favoriteThreadIds.includes(id)
        const next = argument ? argument === "on" : !favorite
        if (next !== favorite) this.toggleFavorite(id)
        this.notice(
          next ? "Session favorited" : "Session removed from favorites",
        )
        break
      }
      case "tail":
      case "follow":
        this.transcript({ type: "viewport.tail" })
        break
      case "approvals":
      case "questions":
      case "agents":
        this.dispatchInteraction({ type: "overlay.open", overlay: command })
        break
      case "status":
        if (!this.ports.accountStatus) {
          this.notice("Account usage is unavailable")
          break
        }
        this.launch(async () => {
          try {
            this.notice(await this.ports.accountStatus!())
          } catch (error) {
            this.notice(`Could not load account usage: ${String(error)}`)
          }
        })
        break
      case "permission": {
        const id = this.state.activeThreadId
        if (!id) {
          this.notice("Open a session before changing permissions")
          break
        }
        const mode = argument.toLowerCase()
        const settings =
          mode === "ask"
            ? {
                permissions: ":workspace",
                approvalPolicy: "on-request" as const,
                approvalsReviewer: "user" as const,
              }
            : mode === "approve"
              ? {
                  permissions: ":workspace",
                  approvalPolicy: "on-request" as const,
                  approvalsReviewer: "auto_review" as const,
                }
              : mode === "full"
                ? {
                    permissions: ":danger-full-access",
                    approvalPolicy: "never" as const,
                    approvalsReviewer: "user" as const,
                  }
                : undefined
        if (!settings) {
          this.notice("Usage: :permission <ask|approve|full>")
          break
        }
        this.launchThreadMutation(id, async (epoch) => {
          await this.ports.conversation.updateSettings(id, settings)
          if (this.currentRuntime(epoch))
            this.notice(`Permission mode: ${mode}`)
        })
        break
      }
      case "cwd": {
        const id = this.state.activeThreadId
        const summary = id ? this.state.summaries[id] : undefined
        if (!id || !summary) break
        if (argument) this.chooseCwd(argument)
        else {
          this.setState({
            ...this.state,
            cwdPicker: { threadId: id, cwd: summary.cwd, loading: false },
          })
          this.dispatchInteraction({ type: "overlay.open", overlay: "cwd" })
          this.browseCwd()
        }
        break
      }
      case "model":
      case "thinking": {
        if (command === "model" && !argument) {
          this.dispatchInteraction({ type: "overlay.open", overlay: "models" })
          break
        }
        const id = this.state.activeThreadId
        if (!id || !this.state.summaries[id]) break
        this.launchThreadMutation(id, async (epoch) => {
          const summary = this.state.summaries[id]
          if (!summary) return
          const models = await this.loadModels()
          if (!this.currentRuntime(epoch)) return
          if (!argument) {
            this.notice(
              `Reasoning: ${models.find((m) => m.id === summary.model)?.efforts.join(", ") ?? "unavailable"}`,
            )
            return
          }
          if (command === "thinking") {
            const current = models.find((model) => model.id === summary.model)
            if (!current?.efforts.includes(argument))
              throw new Error(`Unsupported reasoning effort: ${argument}`)
            await this.ports.conversation.updateSettings(id, {
              effort: argument,
            })
            if (this.currentRuntime(epoch))
              this.dispatch({
                type: "thread.summary.patch",
                threadId: id,
                patch: { reasoningEffort: argument },
              })
          } else {
            const [modelId, effort, ...extra] = argument.trim().split(/\s+/)
            if (extra.length)
              throw new Error("Usage: :model <model-id> [thinking-level]")
            const model = models.find((candidate) => candidate.id === modelId)
            if (!model) throw new Error(`Unknown model: ${modelId}`)
            if (effort && !model.efforts.includes(effort))
              throw new Error(
                `Unsupported reasoning effort for ${model.id}: ${effort}`,
              )
            await this.ports.conversation.updateSettings(id, {
              model: model.id,
              ...(effort ? { effort } : {}),
            })
            if (this.currentRuntime(epoch))
              this.dispatch({
                type: "thread.summary.patch",
                threadId: id,
                patch: {
                  model: model.id,
                  ...(effort ? { reasoningEffort: effort } : {}),
                },
              })
          }
        })
        break
      }
      case "new": {
        const summary = this.state.activeThreadId
          ? this.state.summaries[this.state.activeThreadId]
          : undefined
        if (summary) {
          const revision = ++this.navigationRevision
          const epoch = this.runtimeEpoch
          this.clearNavigationIntent()
          this.launch(async () => {
            let snapshot: SessionSnapshot
            try {
              snapshot = await this.ports.conversation.startThread(
                argument
                  ? this.ports.resolveDirectory(summary.cwd, argument)
                  : summary.cwd,
                summary.model,
              )
            } catch (error) {
              if (this.currentRuntime(epoch)) throw error
              return
            }
            if (this.currentRuntime(epoch))
              this.hydrate(snapshot, revision === this.navigationRevision)
          })
        }
        break
      }
      case "approve":
      case "reject": {
        const approval = this.state.approvals.order
          .map((id) => this.state.approvals.byId[id])
          .find(
            (a) =>
              a !== undefined &&
              a.threadId === this.state.activeThreadId &&
              (a.status === "pending" || a.status === "failed"),
          )
        const choices =
          command === "approve"
            ? ["accept", "approved"]
            : ["decline", "denied", "cancel", "abort"]
        const choice = approval?.choices.find((c) => choices.includes(c.id))
        if (approval && choice) this.resolveApproval(approval.id, choice.id)
        else this.notice("Open :approvals to choose a response")
        break
      }
      case "side": {
        const verbs: SideChatAction[] = [
          "open",
          "close",
          "quit",
          "refresh",
          "maximize",
          "reset",
          "parent",
          "side",
          "cycle",
          "quote",
        ]
        const action =
          argument === "focus parent"
            ? "parent"
            : argument === "focus side"
              ? "side"
              : argument
        this.sideChat(
          verbs.includes(action as SideChatAction)
            ? (action as SideChatAction)
            : "open",
          verbs.includes(action as SideChatAction) ? undefined : argument,
        )
        break
      }
      case "parent":
        this.returnToParent()
        break
      case "restart":
        this.restart()
        break
      case "ps":
        this.dispatchInteraction({ type: "overlay.open", overlay: "processes" })
        this.refreshBackgroundTerminals()
        break
      case "stop":
        if (!argument) this.stopAllBackgroundTerminals()
        else {
          const matches = this.state.backgroundTerminals.rows.filter(
            (row) => row.processId === argument,
          )
          if (matches.length === 1)
            this.stopBackgroundTerminal(matches[0]!.threadId, argument)
          else
            this.notice(
              matches.length
                ? `Process ID ${argument} is ambiguous; select it in :ps`
                : `Process ID ${argument} not found; refresh :ps`,
            )
        }
        break
      case "fork":
        this.transcript({ type: "fork" })
        break
      case "fold":
      case "unfold":
        this.transcript({ type: "fold.all", folded: command === "fold" })
        break
      case "copy":
      case "yank": {
        if (command === "copy" && !argument) {
          const { formatResumeCommand } = this.ports
          if (!formatResumeCommand) {
            this.notice(
              "Session resume commands are unavailable in this runtime",
            )
            break
          }
          const { resumeTarget } = captureWorkbenchLifecycle(this.state)
          if (!resumeTarget?.thread) {
            this.notice("Start a session before copying its resume command")
            break
          }
          if (
            sideChatForChild(this.state, this.state.activeThreadId)?.ephemeral
          ) {
            this.notice("Temporary side chats have no saved session to resume")
            break
          }
          const { thread, cwd, machine } = resumeTarget
          this.launch(async () => {
            const text = await formatResumeCommand({ thread, cwd, machine })
            if (this.closing) return
            await this.ports.clipboard.writeText(text)
            if (!this.closing) this.notice("Copied session resume command")
          })
          break
        }
        const context = transcriptPresentation
          ? this.presentationContext(transcriptPresentation)
          : undefined
        const transcript = context?.transcript
        const format = argument === "markdown" ? "source" : "plain"
        if (transcript?.selection && transcriptPresentation)
          this.transcript({
            type: "copy",
            format,
            presentationId: transcriptPresentation,
          })
        else {
          const id = transcript?.cursor?.itemId ?? transcript?.order.at(-1)
          const projection = id ? transcript?.projectionById[id] : undefined
          if (!projection) {
            this.notice("No transcript content to copy")
            break
          }
          const text =
            format === "source" ? projection.source : projection.plain
          this.dispatch({
            type: "interaction.command",
            threadId: context!.threadId,
            command: {
              type: "register.set",
              register: { text, shape: "character" },
            },
          })
          this.copyText(text)
          this.notice("Copied current transcript block")
        }
        break
      }
      case "open": {
        if (argument) {
          this.setState({
            ...this.state,
            urlChoices: undefined,
            urlChoiceOwner: undefined,
          })
          this.launch(() => this.ports.openUrl(argument))
        } else if (transcriptPresentation)
          this.transcript({
            type: "url.open",
            presentationId: transcriptPresentation,
          })
        break
      }
      case "rename": {
        const id = this.state.activeThreadId
        if (id && argument) this.renameThread(id, argument)
        break
      }
      case "files":
      case "skills":
      case "plugins":
      case "grep":
        this.notice(`Use /${command} in the composer to open its picker`)
        break
      default: {
        const unreachable: never = command
        throw new Error(`Unhandled command: ${String(unreachable)}`)
      }
    }
  }
  private async effect(effect: WorkbenchEffect): Promise<void> {
    const epoch = this.runtimeEpoch
    switch (effect.type) {
      case "conversation.turn.start":
      case "conversation.turn.steer": {
        const mutation = this.threadMutations.get(effect.threadId)
        if (mutation) await mutation.catch(() => {})
        if (
          !this.currentRuntime(epoch) ||
          this.state.machineChanging ||
          this.retiringThread(effect.threadId)
        )
          return
        this.pendingSubmitActivity.set(effect.threadId, {
          operationId: effect.clientMessageId,
          nextThreadActivity: false,
          nextThreadContent: false,
          nextThreadContentCommitted: false,
        })
        this.performanceMark("submit", "adapter_start", effect.clientMessageId)
        const onRequestSent = () =>
          this.performanceMark("submit", "request_sent", effect.clientMessageId)
        try {
          let submittedTurn: TurnId | undefined
          // Composer parts already use the transport-neutral conversation
          // input shape. Preserve mention and skill parts here; collapsing
          // every non-text part to an image silently turns picker attachments
          // into image inputs at the gateway boundary.
          const input = effect.input
          const turn =
            this.state.workspaces[effect.threadId]?.conversation.activeTurnId
          if (effect.type === "conversation.turn.steer" && turn)
            await this.ports.conversation.steerTurn(
              effect.threadId,
              turn,
              effect.text,
              effect.clientMessageId,
              input,
              onRequestSent,
            )
          else {
            const events = await this.ports.conversation.startTurn(
              effect.threadId,
              effect.text,
              effect.clientMessageId,
              input,
              onRequestSent,
            )
            if (!this.currentRuntime(epoch)) return
            submittedTurn = events.find(
              (event) => event.type === "turn.started",
            )?.turnId
            // RPC snapshots may predate already-observed live deltas/completion.
            this.ingress.flush()
            const initial = this.state.workspaces[effect.threadId]?.conversation
            if (!initial) return
            const replay = createRpcEventReplay(initial)
            for (const event of events) {
              const current =
                this.state.workspaces[effect.threadId]?.conversation
              if (current && replay(current, event))
                this.receive({ type: "conversation", event })
            }
          }
          if (this.currentRuntime(epoch))
            this.dispatch({
              type: "composer.ack",
              threadId: effect.threadId,
              clientMessageId: effect.clientMessageId,
              turnId: submittedTurn,
            })
        } catch (error) {
          if (
            this.pendingSubmitActivity.get(effect.threadId)?.operationId ===
            effect.clientMessageId
          )
            this.pendingSubmitActivity.delete(effect.threadId)
          if (!this.currentRuntime(epoch)) return
          this.dispatch({
            type: "composer.fail",
            threadId: effect.threadId,
            clientMessageId: effect.clientMessageId,
            reason: String(error),
          })
          throw error
        }
        break
      }
      case "approval.resolve":
        try {
          await this.ports.approvals.resolveApproval(
            effect.approvalId,
            effect.choiceId,
          )
          if (this.currentRuntime(epoch))
            this.dispatch({
              type: "approval.resolved",
              approvalId: effect.approvalId,
            })
        } catch (error) {
          if (!this.currentRuntime(epoch)) return
          this.dispatch({
            type: "approval.failed",
            approvalId: effect.approvalId,
            error: String(error),
          })
          throw error
        }
        break
      case "conversation.thread.fork": {
        const revision = ++this.navigationRevision
        let snapshot: SessionSnapshot
        try {
          snapshot = await this.ports.conversation.forkThread(
            effect.threadId,
            effect.throughTurnId,
          )
        } catch (error) {
          if (this.currentRuntime(epoch)) throw error
          return
        }
        if (this.currentRuntime(epoch))
          this.hydrate(snapshot, revision === this.navigationRevision)
        break
      }
      case "clipboard.write":
        await this.ports.clipboard.writeText(effect.text)
        break
      case "url.open":
        await this.ports.openUrl(effect.url)
        break
      case "viewport.restore":
        break // The renderer observes the unchanged semantic anchor after reflow.
    }
  }
  close(): Promise<void> {
    return (this.closePromise ??= this.runClose())
  }
  private async runClose(): Promise<void> {
    this.flushDraft()
    this.closing = true
    this.linkPreviewRequest?.abort()
    this.unsubscribePower?.()
    this.ports.power?.dispose()
    this.pendingNavigationInput = undefined
    this.activeNavigationBurst = undefined
    this.pendingSubmitActivity.clear()
    const errors: unknown[] = []
    try {
      this.ingress.close()
    } catch (error) {
      errors.push(error)
    }
    this.signalClosing()
    this.navigationRevision++
    this.unsubscribe?.()
    this.unsubscribe = undefined
    try {
      await this.ports.connection.close()
    } catch (error) {
      errors.push(error)
    }
    if (this.initialization) {
      try {
        await this.initialization
      } catch (error) {
        errors.push(error)
      }
    }
    try {
      await this.settle()
    } catch (error) {
      errors.push(error)
    }
    this.buffered.clear()
    this.resumes.clear()
    for (const runtime of this.transcriptRuntimes.values()) runtime.dispose()
    this.transcriptRuntimes.clear()
    this.listeners.clear()
    this.layoutListeners.clear()
    this.presentationListeners.main.clear()
    this.presentationListeners.side.clear()
    if (errors.length)
      throw new AggregateError(errors, "Vimex controller shutdown failed")
  }
}
