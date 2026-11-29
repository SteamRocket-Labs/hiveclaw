import { useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { IconUpload, IconX } from '@tabler/icons-react';

export default function LibraryUploadModal({
  onClose,
  children,
}: {
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="v3-promo-overlay" role="presentation" onClick={onClose}>
      <div
        className="v3-promo-modal v3-upload-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('v3Library.mine.uploadModalTitle', 'Upload to My files')}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="v3-promo-head">
          <IconUpload size={17} stroke={1.75} className="v3-promo-head-ic" aria-hidden="true" />
          <b>{t('v3Library.mine.uploadModalTitle', 'Upload to My files')}</b>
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
          {t('v3Library.mine.uploadModalIntro', 'Only you and colleagues helping you can read these files.')}
        </p>

        <div className="v3-upload-body">{children}</div>
      </div>
    </div>
  );
}
