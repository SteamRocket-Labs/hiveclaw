import { useTranslation } from 'react-i18next';

import {
  approvalRequestPresentation,
  type ApprovalRequestLike,
} from '../utils/approvalRequestPresentation';
import './ApprovalRequestSummary.css';

type ApprovalRequestSummaryProps = {
  approval: ApprovalRequestLike;
  showDetails?: boolean;
  showTitle?: boolean;
  /** Admin list: keep model-written text and the exact command behind a 详情 fold; a system sentence stays visible. */
  foldDetails?: boolean;
};

export default function ApprovalRequestSummary({
  approval,
  showDetails = false,
  showTitle = true,
  foldDetails = false,
}: ApprovalRequestSummaryProps) {
  const { t } = useTranslation();
  const presentation = approvalRequestPresentation(approval);
  // The free-text reason (unless a system sentence replaced it) and the fields: the part that can carry engineering text.
  const body = (
    <>
      {!presentation.reason && presentation.description ? (
        <div className="approval-request-description">{presentation.description}</div>
      ) : null}
      {presentation.fields.length > 0 ? (
        <dl className="approval-request-fields">
          {presentation.fields.map((field) => (
            <div key={field.key} className="approval-request-field">
              <dt>{t(`approvalRequest.fields.${field.key}`, field.key)}</dt>
              <dd>
                {field.code ? <code>{field.value}</code> : field.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </>
  );

  return (
    <div className="approval-request-summary">
      {showTitle ? (
        <div className="approval-request-title">
          {t(
            `approvalRequest.actions.${presentation.actionKey}`,
            presentation.actionFallback,
          )}
        </div>
      ) : null}
      {showDetails && presentation.reason ? (
        <div className="approval-request-description">
          {t(`approvalRequest.reasons.${presentation.reason.key}`, presentation.reason.fallback)}
        </div>
      ) : null}
      {showDetails && (foldDetails ? (
        (!presentation.reason && presentation.description) || presentation.fields.length > 0 ? (
          <details className="approval-request-fold">
            <summary>{t('approvalRequest.fold', 'Details')}</summary>
            {body}
          </details>
        ) : null
      ) : body)}
    </div>
  );
}
