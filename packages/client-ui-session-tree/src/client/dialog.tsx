/**
 * The branch dialog component, driven by `src/dialog.ts`'s state machine.
 *
 * Flow (the machine owns it): the boundary is chosen by whoever opens the
 * dialog, so the first step is the tail question — skipped when the
 * conversation pins a policy — then the summary model when `summarize` wins,
 * then a review step whose confirm runs `api.fork(toForkRequest(state),
 * signal)`. Success navigates to the child session; the workspace package's
 * toast is a closed union only its own service can raise, so failure feedback
 * is the inline status line instead.
 */

import * as React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

import {
  back,
  chooseSummarizer,
  chooseTail,
  openDialog,
  toForkRequest,
  type DialogOrigin,
  type DialogState,
} from '../dialog.ts'
import type { SessionTreeApi } from '../remote.ts'
import { NS } from './locales.ts'
import { panelStyles } from './styles.ts'

/** The namespace-bound translate the panel injects. */
type Copy = TranslateNS<typeof NS>

/** Dependencies the panel injects when it opens the dialog. */
export interface BranchDialogProps {
  /** Where the branch is cut: session, message seq and boundary kind. */
  readonly origin: DialogOrigin
  /** The mounted `sessionTree` facade. */
  readonly api: SessionTreeApi
  /** The namespace-bound translate. */
  readonly t: Copy
  /** Navigate to a session (the child on success). */
  readonly openSession: (sessionId: SessionId) => void
  /** Close the dialog without acting. */
  readonly onClose: () => void
}

type ForkStatus =
  | { readonly kind: 'editing' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'failed'; readonly message: string }

/** What `defaults()` returns, as the machine reads it. */
interface LoadedDefaults {
  readonly tailPolicy: 'summarize' | 'discard' | 'ask'
  readonly summarizer: { mode: 'session' } | { mode: 'fixed'; provider: string; model: string }
  readonly candidates: readonly {
    provider: string
    model: string
    label?: string
    contextWindow?: number
  }[]
}

/** The branch dialog for one cut point. */
export function BranchDialog(props: BranchDialogProps): ReactNode {
  const { origin, api, t, openSession, onClose } = props
  const [state, setState] = useState<DialogState | undefined>(undefined)
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [status, setStatus] = useState<ForkStatus>({ kind: 'editing' })
  const abort = useRef<AbortController | undefined>(undefined)

  useEffect(() => {
    let active = true
    api
      .defaults({ sessionId: origin.sessionId })
      .then((defaults: LoadedDefaults) => {
        if (active) setState(openDialog(origin, defaults))
      })
      .catch((error: unknown) => {
        if (active) setLoadError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      active = false
      abort.current?.abort()
    }
  }, [api, origin])

  const confirm = useCallback(async () => {
    if (state === undefined) return
    const controller = new AbortController()
    abort.current = controller
    setStatus({ kind: 'pending' })
    try {
      const result = await api.fork(toForkRequest(state), controller.signal)
      openSession(result.childSessionId as SessionId)
      onClose()
    } catch (error) {
      if (controller.signal.aborted) return
      setStatus({ kind: 'failed', message: error instanceof Error ? error.message : String(error) })
    }
  }, [api, onClose, openSession, state])

  if (loadError !== undefined) {
    return (
      <DialogFrame t={t} onClose={onClose}>
        <p className="stree-status" role="alert">
          {loadError}
        </p>
      </DialogFrame>
    )
  }
  if (state === undefined) {
    return (
      <DialogFrame t={t} onClose={onClose}>
        <p className="stree-status">{t('panel.loading')}</p>
      </DialogFrame>
    )
  }

  const previous = back(state)
  return (
    <DialogFrame t={t} onClose={status.kind === 'pending' ? undefined : onClose}>
      {state.step === 'tail' ? (
        <>
          <p className="stree-dialog__question">{t('dialog.tail')}</p>
          <Option
            label={t('dialog.summarize')}
            checked={state.tailPolicy === 'summarize'}
            onPick={() => setState(chooseTail(state, 'summarize'))}
          />
          <Option
            label={t('dialog.discard')}
            checked={state.tailPolicy === 'discard'}
            onPick={() => setState(chooseTail(state, 'discard'))}
          />
        </>
      ) : state.step === 'model' ? (
        <>
          <p className="stree-dialog__question">{t('dialog.model')}</p>
          <Option
            label={t('dialog.modelSession')}
            checked={state.summarizer.mode === 'session'}
            onPick={() => setState(chooseSummarizer(state, { mode: 'session' }))}
          />
          {state.candidates.map((candidate) => (
            <Option
              key={`${candidate.provider}/${candidate.model}`}
              label={candidate.label ?? `${candidate.provider}/${candidate.model}`}
              checked={
                state.summarizer.mode === 'fixed' &&
                state.summarizer.provider === candidate.provider &&
                state.summarizer.model === candidate.model
              }
              onPick={() =>
                setState(
                  chooseSummarizer(state, {
                    mode: 'fixed',
                    provider: candidate.provider,
                    model: candidate.model,
                  }),
                )
              }
            />
          ))}
        </>
      ) : (
        <>
          <p className="stree-dialog__question">{t('dialog.boundary')}</p>
          <p className="stree-status">
            {t(state.origin.boundary === 'redo-turn' ? 'dialog.redo' : 'dialog.continue')}
          </p>
          <p className="stree-dialog__question">{t('dialog.tail')}</p>
          <p className="stree-status">
            {state.tailPolicy === 'summarize' ? t('dialog.summarize') : t('dialog.discard')}
          </p>
          {state.tailPolicy === 'summarize' ? (
            <>
              <p className="stree-dialog__question">{t('dialog.model')}</p>
              <p className="stree-status">
                {state.summarizer.mode === 'session'
                  ? t('dialog.modelSession')
                  : `${state.summarizer.provider}/${state.summarizer.model}`}
              </p>
            </>
          ) : undefined}
        </>
      )}
      {status.kind === 'failed' ? (
        <p className="stree-status" role="alert">
          {t('toast.failed')}: {status.message}
        </p>
      ) : undefined}
      <div className="stree-dialog__actions">
        {previous !== undefined ? (
          <button
            type="button"
            className="stree-button"
            disabled={status.kind === 'pending'}
            onClick={() => setState(previous)}
          >
            {t('dialog.back')}
          </button>
        ) : undefined}
        {state.step === 'model' ? (
          <button
            type="button"
            className="stree-button"
            onClick={() => setState({ ...state, step: 'ready' })}
          >
            {t('dialog.confirm')}
          </button>
        ) : (
          <button
            type="button"
            className="stree-button"
            disabled={status.kind === 'pending'}
            onClick={() => void confirm()}
          >
            {status.kind === 'pending' ? '…' : t('dialog.confirm')}
          </button>
        )}
      </div>
    </DialogFrame>
  )
}

/** One choice row; the radio input is the machine's, the label is copy. */
function Option(props: { label: string; checked: boolean; onPick: () => void }): ReactNode {
  return (
    <label className="stree-option">
      <input type="radio" checked={props.checked} onChange={props.onPick} />
      <span className="stree-option__text">{props.label}</span>
    </label>
  )
}

/** The fixed overlay with one card; the cancel button closes it. */
function DialogFrame(props: { t: Copy; onClose?: () => void; children: ReactNode }): ReactNode {
  return (
    <div
      className="stree-dialog"
      role="dialog"
      aria-modal="true"
      aria-label={props.t('dialog.title')}
    >
      {panelStyles(React)}
      <div className="stree-dialog__card">
        <h3 className="stree-dialog__title">{props.t('dialog.title')}</h3>
        {props.children}
        {props.onClose === undefined ? undefined : (
          <div className="stree-dialog__actions">
            <button type="button" className="stree-button" onClick={props.onClose}>
              {props.t('dialog.cancel')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
