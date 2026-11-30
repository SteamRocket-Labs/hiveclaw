import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatArtifactPart } from './chatRuntime';

export interface SessionMessageOptions {
  inputId?: string;
  expectedSessionId?: string;
  displayContent?: string;
  planMode?: boolean;
  parts?: Array<Record<string, unknown>>;
}

export interface ArtifactContinuationContext {
  sessionId: string;
  send: (text: string, options?: SessionMessageOptions) => void | Promise<unknown>;
}

/** Where the canvas goes full screen (v3Cards.css): the form there waits behind one button instead of pinning
 * a third of the screen over the document, and folds back with 收起 or after a send. A phone does not become a
 * desktop, so this is read once. */
const PHONE_QUERY = '(max-width: 760px)';
const onPhone = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches;

export default function ArtifactContinuation({ artifact, workspaceAgentId, context, blocked, lastSavedHash }: {
  artifact: ChatArtifactPart;
  workspaceAgentId: string;
  context: ArtifactContinuationContext;
  blocked: boolean;
  lastSavedHash?: string | null;
}) {
  const { t } = useTranslation();
  const inputId = useId();
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [recorded, setRecorded] = useState(false);
  const [phone] = useState(onPhone);
  const [folded, setFolded] = useState(phone);
  const formRef = useRef<HTMLFormElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  // The control that took focus away by unmounting hands it to the next one (a keyboard or screen-reader member keeps their place).
  const focusNext = useRef<'text' | 'open' | null>(null);
  const draftRef = useRef('');
  const submitting = useRef(false);
  const mounted = useRef(true);
  const attempt = useRef<{ key: string; inputId: string } | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const next = focusNext.current === 'text' ? textRef.current : focusNext.current === 'open' ? openRef.current : null;
    focusNext.current = null;
    next?.focus();
  }, [folded]);

  const submit = async () => {
    const text = draftRef.current.trim();
    if (!text || blocked || submitting.current) return;
    const reference = { type: 'workspace_file_ref', agent_id: workspaceAgentId, path: artifact.path,
      ...(lastSavedHash ? { human_saved_hash: lastSavedHash } : {}) };
    const key = JSON.stringify([text, reference]);
    const request = attempt.current?.key === key
      ? attempt.current : { key, inputId: globalThis.crypto.randomUUID() };
    attempt.current = request;
    submitting.current = true;
    setPending(true);
    setError('');
    setRecorded(false);
    try {
      await context.send(text, { inputId: request.inputId, expectedSessionId: context.sessionId, parts: [reference],
        displayContent: `${artifact.name}\n${text}` });
      if (!mounted.current) return;
      if (draftRef.current.trim() === text) { draftRef.current = ''; setDraft(''); }
      attempt.current = null;
      setRecorded(true);
      if (phone) {
        // Done: the form folds back (the folded bar keeps saying it is recorded). Focus follows only if it was in the form.
        const active = document.activeElement;
        if (!active || active === document.body || formRef.current?.contains(active)) focusNext.current = 'open';
        setFolded(true);
      }
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : t('agent.chat.artifacts.continueFailed', 'Could not confirm this input. Your draft is kept; retry in this work.'));
    } finally {
      submitting.current = false;
      if (mounted.current) setPending(false);
    }
  };
  if (folded) {
    return <div className="artifact-continuation is-folded">
      {recorded && <p role="status">{t('agent.chat.artifacts.continueRecorded', 'Your input is recorded. Follow progress in this work.')}</p>}
      <button ref={openRef} type="button" className="btn btn-secondary" aria-expanded="false"
        onClick={() => { focusNext.current = 'text'; setRecorded(false); setFolded(false); }}>
        {t('agent.chat.artifacts.continueEdit', 'Keep editing')}
      </button>
    </div>;
  }
  return <form ref={formRef} className="artifact-continuation" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
    <label htmlFor={inputId}>{t('agent.chat.artifacts.continueLabel', 'Continue with this file')}</label>
    <p>{blocked
      ? t('agent.chat.artifacts.saveBeforeContinue', 'Save or resolve your current edits before continuing with the saved file.')
      : t('agent.chat.artifacts.continueSaved', 'Uses the saved workspace file in this work. The delivery preview stays unchanged.')}</p>
    <textarea id={inputId} ref={textRef} className="form-textarea" value={draft}
      onChange={(event) => { draftRef.current = event.target.value; setDraft(event.target.value); setRecorded(false); }} />
    {error && <p role="alert">{error}</p>}
    {recorded && <p role="status">{t('agent.chat.artifacts.continueRecorded', 'Your input is recorded. Follow progress in this work.')}</p>}
    <div className="artifact-continuation-actions">
      {phone && <button type="button" className="btn btn-ghost" onClick={() => { focusNext.current = 'open'; setFolded(true); }}>
        {t('agent.chat.artifacts.continueCollapse', 'Collapse')}
      </button>}
      <button type="submit" className="btn btn-primary" disabled={pending || blocked || !draft.trim()}>
        {pending ? t('agent.chat.artifacts.continuing', 'Recording…') : t('agent.chat.artifacts.continueHere', 'Continue in this work')}
      </button>
    </div>
  </form>;
}
