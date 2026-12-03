/**
 * The timeline conversation View: the `sessionTimeline` wire value rendered as
 * one tab beside 对话/轨迹 (FR-U5, FR-L4).
 *
 * The component NEVER folds events: the projection value arrives through the
 * framework's `useProjection('sessionTimeline')` standard hook (the client
 * projection store keeps whole values pushed by the host's
 * `session.projections` stream). Labels and the child-cut map come from the
 * mounted `sessionTree` Remote; the rewind buttons open the sibling branch
 * dialog with a `redo-turn` origin.
 */

import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { UseProjection } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ConvViewProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: merges sessionTimeline into SessionProjectionMap for useProjection.
import type {} from '@modenicheng/dsh-session-tree-projection/types'
import type { SessionTimelineTurnSegment } from '@modenicheng/dsh-session-tree-projection/types'
import type { SessionTree, SessionTreeLabel } from '@modenicheng/dsh-session-tree/types'
import { BranchDialog } from '@modenicheng/dsh-client-ui-session-tree/src/client/dialog.tsx'
import type { SessionTreeApi } from '@modenicheng/dsh-client-ui-session-tree/src/remote.ts'
import type { DialogOrigin } from '@modenicheng/dsh-client-ui-session-tree/src/dialog.ts'
// Type-only: the branch dialog's translate namespace ('sessionTree') merge.
import type {} from '@modenicheng/dsh-client-ui-session-tree/src/client/locales.ts'

import { turnRowsOf, type RewindBlock } from '../rows.ts'
import { NS } from './locales.ts'
import { styles } from './styles.ts'

/** The translate bound to this plugin's namespace. */
type Copy = TranslateNS<typeof NS>
/** The translate bound to the sibling branch dialog's namespace. */
type DialogCopy = TranslateNS<'sessionTree'>

/** Business face the plugin injects beside the framework props. */
export interface TimelineInjected {
  /** The mounted `sessionTree` facade; absent when the tree panel is not installed. */
  readonly treeApi: SessionTreeApi | undefined
  /** The sibling branch dialog's translate, bound to its own namespace. */
  readonly dialogT: DialogCopy
  /** Navigate to a session (the child after a rewind). */
  readonly openSession: (sessionId: SessionId) => void
}

/** Full props of the timeline conversation View. */
export type TimelineViewProps = ConvViewProps & TimelineInjected & { readonly t: Copy }

/** Props the body actually reads; kept explicit for tests and clarity. */
interface ViewProps {
  readonly sessionId: SessionId | undefined
  readonly useProjection: UseProjection
  readonly t: Copy
  readonly dialogT: DialogCopy
  readonly treeApi: SessionTreeApi | undefined
  readonly openSession: (sessionId: SessionId) => void
}

/** One label chip's action set. */
interface LabelActions {
  readonly onClear: (label: SessionTreeLabel) => void
  readonly onAdd: (seq: number, name: string) => void
}

/** The timeline View body, factored over explicit props. */
export function TimelineViewBody(props: ViewProps): ReactNode {
  const { sessionId, useProjection, t, dialogT, treeApi, openSession } = props
  const view = useProjection('sessionTimeline')
  const [tree, setTree] = useState<SessionTree | undefined>(undefined)
  const [labels, setLabels] = useState<readonly SessionTreeLabel[]>([])
  const [nonce, setNonce] = useState(0)
  const [origin, setOrigin] = useState<DialogOrigin | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)

  const load = useCallback(async () => {
    if (sessionId === undefined || treeApi === undefined) return
    try {
      const lineage = await treeApi.lineage({ sessionId })
      const root = lineage[0] ?? sessionId
      const [loadedTree, loadedLabels] = await Promise.all([
        treeApi.tree({ sessionId: root }),
        treeApi.labels({ sessionId }),
      ])
      setTree(loadedTree)
      setLabels(loadedLabels)
      setError(undefined)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [sessionId, treeApi])

  useEffect(() => {
    void load()
  }, [load, nonce])

  const cuts = childCutSeqs(tree, sessionId)
  const rows = view === undefined ? [] : turnRowsOf(view, cuts, false)
  const labelsFor = (fromSeq: number, toSeq: number): readonly SessionTreeLabel[] =>
    labels.filter(
      (label) => label.seq >= fromSeq && label.seq <= (toSeq < 0 ? Number.MAX_SAFE_INTEGER : toSeq),
    )

  const labelActions: LabelActions = {
    onClear: (label) => {
      if (treeApi === undefined || sessionId === undefined) return
      void treeApi.setLabel({ sessionId, seq: label.seq }).then(() => setNonce((v) => v + 1))
    },
    onAdd: (seq, name) => {
      if (treeApi === undefined || sessionId === undefined || name.trim() === '') return
      void treeApi
        .setLabel({ sessionId, seq, name })
        .then(() => setNonce((v) => v + 1))
        .catch(() => setError('label rejected'))
    },
  }

  const title = t('view.title')
  return (
    <div role="region" aria-label={title} style={styles.root}>
      <div style={styles.toolbar}>
        <h2 style={styles.title}>{title}</h2>
        <button type="button" style={styles.button} onClick={() => setNonce((v) => v + 1)}>
          {t('view.refresh')}
        </button>
      </div>
      {error === undefined ? undefined : (
        <p role="alert" style={styles.error}>
          {error}
        </p>
      )}
      {view === undefined ? <p style={styles.hint}>{t('view.noProjection')}</p> : undefined}
      {view !== undefined && view.segments.length === 0 ? (
        <p style={styles.hint}>{t('view.empty')}</p>
      ) : undefined}
      {view !== undefined && treeApi === undefined ? (
        <p style={styles.hint}>{t('view.noRemote')}</p>
      ) : undefined}
      {view?.segments.map((segment, index) => {
        if (segment.kind === 'compaction') {
          return (
            <div key={`c-${String(segment.fromSeq)}-${String(index)}`} style={styles.marker}>
              {t('view.compaction', { seq: segment.fromSeq, nodes: segment.shadowedCount })}
            </div>
          )
        }
        if (segment.kind === 'branch-summary') {
          return (
            <div key={`b-${String(segment.fromSeq)}-${String(index)}`} style={styles.marker}>
              {t('view.branchSummary', { seq: segment.fromSeq, by: segment.generatedBy })}
            </div>
          )
        }
        const row = rows.find((candidate) => candidate.segment === segment)
        const toSeqEffective = segment.toSeq < 0 ? view.headSeq : segment.toSeq
        return (
          <TurnRowCard
            key={`t-${String(segment.fromSeq)}`}
            segment={segment}
            block={row?.block ?? (segment.userMessageSeq === undefined ? 'noPrompt' : false)}
            t={t}
            labels={labelsFor(segment.fromSeq, toSeqEffective)}
            labelActions={labelActions}
            treeAvailable={treeApi !== undefined}
            onRewind={
              segment.userMessageSeq === undefined || sessionId === undefined
                ? undefined
                : () =>
                    setOrigin({
                      sessionId,
                      messageSeq: segment.userMessageSeq as number,
                      boundary: 'redo-turn',
                    })
            }
          />
        )
      })}
      {origin === undefined || treeApi === undefined || sessionId === undefined ? undefined : (
        <BranchDialog
          origin={origin}
          api={treeApi}
          t={dialogT}
          openSession={openSession}
          onClose={() => setOrigin(undefined)}
        />
      )}
    </div>
  )
}

/** The framework-facing entry: bind the standard props into the body. */
export function SessionTimelineView(props: TimelineViewProps): ReactNode {
  const { t, dialogT, treeApi, openSession } = props
  const useProjection: UseProjection | undefined = props.useProjection
  if (useProjection === undefined) {
    return (
      <div role="region">
        <p style={styles.hint}>{t('view.noProjection')}</p>
      </div>
    )
  }
  return (
    <TimelineViewBody
      sessionId={props.sessionId}
      useProjection={useProjection}
      t={t}
      dialogT={dialogT}
      treeApi={treeApi}
      openSession={openSession}
    />
  )
}

/** One turn row: markers, sizes, rewind button, label editing. */
function TurnRowCard(props: {
  segment: SessionTimelineTurnSegment
  block: RewindBlock
  t: Copy
  labels: readonly SessionTreeLabel[]
  labelActions: LabelActions
  treeAvailable: boolean
  onRewind: (() => void) | undefined
}): ReactNode {
  const { segment, block, t, labels, labelActions, treeAvailable, onRewind } = props
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const size =
    segment.estimatedTokens === undefined
      ? t('view.turn.results', { chars: segment.toolResultChars })
      : `${t('view.turn.results', { chars: segment.toolResultChars })} · ${t('view.turn.tokens', { tokens: segment.estimatedTokens })}`
  const blockReason =
    block === 'running'
      ? t('view.rewindDisabled.running')
      : block === 'branched'
        ? t('view.rewindDisabled.branched')
        : t('view.rewindDisabled.noPrompt')
  return (
    <div style={styles.turn}>
      <div style={styles.turnHead}>
        <strong>{`#turn ${String(segment.turn)}`}</strong>
        <span style={styles.turnMeta}>{size}</span>
        <span style={styles.turnMeta}>
          {segment.toSeq < 0
            ? t('view.turn.open')
            : `${String(segment.fromSeq)}–${String(segment.toSeq)}`}
        </span>
        {onRewind !== undefined && treeAvailable ? (
          <button
            type="button"
            style={block === false ? styles.button : styles.buttonDisabled}
            disabled={block !== false}
            title={block === false ? t('view.rewind') : blockReason}
            onClick={onRewind}
          >
            {t('view.rewind')}
          </button>
        ) : undefined}
      </div>
      <div style={styles.prompt}>
        {segment.userTextHead === undefined ? t('view.turn.promptMissing') : segment.userTextHead}
      </div>
      {labels.map((label) => (
        <div key={`${String(label.seq)}-${label.name}`} style={styles.labelChip}>
          <span>{`● ${label.name} @${String(label.seq)}`}</span>
          {treeAvailable ? (
            <button
              type="button"
              style={styles.chipButton}
              aria-label={t('view.label.clear')}
              title={t('view.label.clear')}
              onClick={() => labelActions.onClear(label)}
            >
              ×
            </button>
          ) : undefined}
        </div>
      ))}
      {treeAvailable ? (
        adding ? (
          <div style={styles.labelEditor}>
            <input
              style={styles.input}
              value={draft}
              placeholder={t('view.label.placeHolder')}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button
              type="button"
              style={styles.button}
              onClick={() => {
                labelActions.onAdd(segment.userMessageSeq ?? segment.fromSeq, draft)
                setDraft('')
                setAdding(false)
              }}
            >
              {t('view.label.save')}
            </button>
            <button type="button" style={styles.button} onClick={() => setAdding(false)}>
              {t('view.label.cancel')}
            </button>
          </div>
        ) : (
          <button type="button" style={styles.chipButton} onClick={() => setAdding(true)}>
            {t('view.label.add')}
          </button>
        )
      ) : undefined}
    </div>
  )
}

/** Child cut seqs of the current session from the loaded subtree. */
function childCutSeqs(
  tree: SessionTree | undefined,
  sessionId: SessionId | undefined,
): readonly number[] {
  if (tree === undefined || sessionId === undefined) return []
  return tree.nodes
    .filter((node) => node.parentSessionId === sessionId && node.atSeq !== undefined)
    .map((node) => node.atSeq as number)
}
