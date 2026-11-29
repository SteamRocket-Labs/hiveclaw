import { useEffect, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { IconBuilding, IconCheck, IconSend, IconX } from '@tabler/icons-react';

import {
  companyKnowledgeApi,
  type CompanyKnowledgeArea,
} from '../../api/domains/companyKnowledge';
import './PersonalKnowledgePromotionCard.css';

interface PersonalKnowledgePromotionFormProps {
  title: string;
  area: CompanyKnowledgeArea;
  purpose: string;
  attested: boolean;
  pending: boolean;
  error: unknown;
  onTitleChange: (value: string) => void;
  onAreaChange: (value: CompanyKnowledgeArea) => void;
  onPurposeChange: (value: string) => void;
  onAttestedChange: (value: boolean) => void;
  onSubmit: (event: FormEvent) => void;
  onCancel: () => void;
}

export function PersonalKnowledgePromotionForm({
  title,
  area,
  purpose,
  attested,
  pending,
  error,
  onTitleChange,
  onAreaChange,
  onPurposeChange,
  onAttestedChange,
  onSubmit,
  onCancel,
}: PersonalKnowledgePromotionFormProps) {
  const { t } = useTranslation();
  const canSubmit = attested && purpose.trim().length > 0 && title.trim().length > 0 && !pending;

  return (
    <form className="personal-kb-company-form" onSubmit={onSubmit}>
      <div className="personal-kb-company-form-copy">
        <strong>{t('personalKnowledge.companyReviewTitle', 'Submit to Company review')}</strong>
        <small>
          {t(
            'personalKnowledge.companyReviewDescription',
            'This creates a review request. It does not publish or share this item automatically.',
          )}
        </small>
      </div>
      <label>
        <span>{t('personalKnowledge.companyReviewDocumentTitle', 'Company title')}</span>
        <input
          value={title}
          maxLength={300}
          onChange={(event) => onTitleChange(event.target.value)}
        />
      </label>
      <label>
        <span>{t('personalKnowledge.companyReviewArea', 'Company area')}</span>
        <select
          value={area}
          onChange={(event) => onAreaChange(event.target.value as CompanyKnowledgeArea)}
        >
          <option value="general">{t('companyKnowledge.areas.general', 'General')}</option>
          <option value="policies">{t('companyKnowledge.areas.policies', 'Policies')}</option>
          <option value="team_notes">{t('companyKnowledge.areas.teamNotes', 'Team notes')}</option>
          <option value="playbooks">{t('companyKnowledge.areas.playbooks', 'Playbooks')}</option>
          <option value="operations">{t('companyKnowledge.areas.operations', 'Operations')}</option>
        </select>
      </label>
      <label>
        <span>{t('personalKnowledge.companyReviewPurpose', 'Why should the company review this?')}</span>
        <textarea
          value={purpose}
          maxLength={1000}
          rows={3}
          onChange={(event) => onPurposeChange(event.target.value)}
        />
      </label>
      <label className="personal-kb-company-attestation">
        <input
          type="checkbox"
          checked={attested}
          onChange={(event) => onAttestedChange(event.target.checked)}
        />
        <span>
          {t(
            'personalKnowledge.companyReviewAttestation',
            'I confirm this Personal Knowledge item may enter Company review.',
          )}
        </span>
      </label>
      {Boolean(error) && (
        <div role="alert" className="personal-kb-company-error">
          {t(
            'personalKnowledge.companyReviewError',
            'The review request could not be submitted. Your Personal Knowledge item was not changed.',
          )}
        </div>
      )}
      <div className="personal-kb-company-form-actions">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>
          {t('common.cancel', 'Cancel')}
        </button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={!canSubmit}>
          {pending
            ? t('personalKnowledge.companyReviewSubmitting', 'Submitting...')
            : t('personalKnowledge.companyReviewSubmit', 'Submit to Company review')}
        </button>
      </div>
    </form>
  );
}

export interface PersonalKnowledgePromotionModalProps {
  documentKey: string;
  documentTitle: string;
  onClose: () => void;
  onSubmitted: (submitted: { documentKey: string; title: string; area: CompanyKnowledgeArea }) => void;
}

export function PersonalKnowledgePromotionModal({
  documentKey,
  documentTitle,
  onClose,
  onSubmitted,
}: PersonalKnowledgePromotionModalProps) {
  const { t } = useTranslation();
  const [title, setTitle] = useState(documentTitle);
  const [area, setArea] = useState<CompanyKnowledgeArea>('general');
  const [purpose, setPurpose] = useState('');
  const [attested, setAttested] = useState(false);

  useEffect(() => {
    setTitle(documentTitle);
  }, [documentTitle]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const mutation = useMutation({
    mutationFn: () =>
      companyKnowledgeApi.submitPersonal({
        documentKey,
        title,
        area,
        purpose,
      }),
    onSuccess: () => {
      onSubmitted({ documentKey, title: title.trim() || documentTitle, area });
    },
  });

  const canSubmit = attested && purpose.trim().length > 0 && title.trim().length > 0 && !mutation.isPending;

  const primaryAreas: Array<{ value: CompanyKnowledgeArea; label: string; desc: string }> = [
    {
      value: 'general',
      label: t('v3Library.promotion.areas.general', 'General'),
      desc: t('v3Library.promotion.areas.general_desc', 'General company references and guides (visibility is set by administrators)'),
    },
    {
      value: 'team_notes',
      label: t('v3Library.promotion.areas.team_notes', 'Team notes'),
      desc: t('v3Library.promotion.areas.team_notes_desc', 'Processes, notes, and working records organized by a team'),
    },
  ];

  const extraAreas: Array<{ value: CompanyKnowledgeArea; label: string }> = [
    { value: 'policies', label: t('v3Library.promotion.areas.policies', 'Policies') },
    { value: 'playbooks', label: t('v3Library.promotion.areas.playbooks', 'Playbooks') },
    { value: 'operations', label: t('v3Library.promotion.areas.operations', 'Operations') },
  ];

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) mutation.mutate();
  };

  return (
    <div className="v3-promo-overlay" role="presentation" onClick={onClose}>
      <div
        className="v3-promo-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('v3Library.promotion.title', 'Submit to company knowledge')}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="v3-promo-head">
          <IconSend size={17} stroke={1.75} className="v3-promo-head-ic" aria-hidden="true" />
          <b>{t('v3Library.promotion.title', 'Submit to company knowledge')}</b>
          <button
            type="button"
            className="ui-icon-btn"
            aria-label={t('v3Library.close', 'Close')}
            onClick={onClose}
          >
            <IconX size={17} stroke={1.75} />
          </button>
        </div>

        <p className="v3-promo-intro">
          {t('v3Library.promotion.intro', '"{{title}}" will be published after review. A copy is published while your original stays in My files.',
            { title: documentTitle },
          )}
        </p>

        <form className="v3-promo-form" onSubmit={handleSubmit}>
          <div className="v3-promo-field">
            <span className="v3-promo-label">{t('v3Library.promotion.scopeLabel', 'Category')}</span>
            <div
              className="v3-promo-opts"
              role="radiogroup"
              aria-label={t('v3Library.promotion.scopeLabel', 'Category')}
            >
              {primaryAreas.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={area === opt.value}
                  className="v3-promo-opt"
                  onClick={() => setArea(opt.value)}
                >
                  <span className="v3-promo-radio" aria-hidden="true" />
                  <span className="v3-promo-opt-body">
                    <b>{opt.label}</b>
                    <span>{opt.desc}</span>
                  </span>
                </button>
              ))}
              <div className="v3-promo-extra-areas">
                {extraAreas.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={area === opt.value}
                    className="v3-promo-area-chip"
                    onClick={() => setArea(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <label className="v3-promo-field">
            <span className="v3-promo-label">{t('v3Library.promotion.reasonLabel', 'Why add this to company knowledge?')}</span>
            <textarea
              className="v3-promo-input"
              rows={2}
              maxLength={1000}
              value={purpose}
              onChange={(event) => setPurpose(event.target.value)}
              placeholder={t('v3Library.promotion.reasonPlaceholder', 'Explain briefly why this helps the team',
              )}
            />
          </label>

          <label className="v3-promo-attest">
            <input
              type="checkbox"
              checked={attested}
              onChange={(event) => setAttested(event.target.checked)}
            />
            <span>
              {t('v3Library.promotion.attestLabel', 'I confirm this item may enter company review (nothing is published before approval)',
              )}
            </span>
          </label>

          <p className="v3-promo-meta">
            {t('v3Library.promotion.reviewerHint', 'A company administrator will review your submission. Nothing is shared with others before approval.')}
          </p>

          {mutation.isError && (
            <div role="alert" className="personal-kb-company-error">
              {t('v3Library.promotion.error', 'Could not submit for review. Your original file was not changed.')}
            </div>
          )}

          <div className="v3-promo-actions">
            <button type="button" className="btn" onClick={onClose}>
              {t('v3Library.promotion.cancel', 'Cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
              {mutation.isPending
                ? t('v3Library.promotion.submitting', 'Submitting…')
                : t('v3Library.promotion.submit', 'Submit for review')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function PersonalKnowledgePromotionCard({
  documentKey,
  documentTitle,
  onSubmitted,
}: {
  documentKey: string;
  documentTitle: string;
  onSubmitted?: (submitted: { documentKey: string; title: string; area: CompanyKnowledgeArea }) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  return (
    <div className="personal-kb-company-entry">
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        onClick={() => {
          setSubmitted(false);
          setOpen(true);
        }}
      >
        <IconBuilding size={14} stroke={1.7} />
        {t('v3Library.mine.submitToCompany', 'Submit to company knowledge')}
      </button>
      {submitted && (
        <small className="personal-kb-company-success" role="status">
          <IconCheck size={13} stroke={1.8} />
          {t('v3Library.mine.submittedNotice', 'Submitted. Waiting for a company administrator to review. Nothing is shared with others before approval.')}
        </small>
      )}
      {open && (
        <PersonalKnowledgePromotionModal
          documentKey={documentKey}
          documentTitle={documentTitle}
          onClose={() => setOpen(false)}
          onSubmitted={(info) => {
            setSubmitted(true);
            setOpen(false);
            onSubmitted?.(info);
          }}
        />
      )}
    </div>
  );
}
