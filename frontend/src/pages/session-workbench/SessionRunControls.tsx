import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconArrowUp,
  IconPaperclip,
  IconPlus,
  IconShieldCheck,
  IconSquare,
  IconX,
} from '@tabler/icons-react';

export type SessionPermissionMode = 'auto' | 'default' | 'bypassPermissions';

export interface SessionPermissionOption {
  value: SessionPermissionMode;
  label: string;
  description: string;
}

export interface SessionRunControlsProps {
  disabled: boolean;
  canSend: boolean;
  running: boolean;
  composerMenuOpen: boolean;
  /** Keeps "+" reachable while sending is paused if remote tasks remain operable. */
  plusButtonDisabled?: boolean;
  permissionMenuOpen: boolean;
  permissionMode: SessionPermissionMode;
  permissionModeLabel: string;
  permissionModeVisible?: boolean;
  permissionOptions: SessionPermissionOption[];
  intentLabel?: string | null;
  modelLabel: string;
  modelTitle?: string;
  /** Kept for callers; v3 no longer shows the context percentage in the composer. */
  runtimeUsageLabel?: string;
  uploading: boolean;
  uploadProgress: number;
  /** Direct attach (the paperclip). Omit it and the paperclip is not shown. */
  onAttach?: () => void;
  attachDisabled?: boolean;
  onToggleComposerMenu: () => void;
  onTogglePermissionMenu: () => void;
  onPermissionModeChange: (mode: SessionPermissionMode) => void;
  onCancelUpload: () => void;
  canStop?: boolean;
  onStop: () => void;
  onSubmit: () => void;
}

export function SessionRunControls({
  disabled,
  canSend,
  running,
  composerMenuOpen,
  plusButtonDisabled,
  permissionMenuOpen,
  permissionMode,
  permissionModeLabel,
  permissionModeVisible = true,
  permissionOptions,
  intentLabel,
  modelLabel,
  modelTitle,
  uploading,
  uploadProgress,
  onAttach,
  attachDisabled,
  onToggleComposerMenu,
  onTogglePermissionMenu,
  onPermissionModeChange,
  onCancelUpload,
  canStop = true,
  onStop,
  onSubmit,
}: SessionRunControlsProps) {
  const { t } = useTranslation();
  return (
    <>
    {/* An upload in progress has a row of its own above the buttons, so the buttons never have to make room for it (390px). */}
    {uploading && uploadProgress >= 0 && (
      <div className="session-composer-upload" role="status" aria-live="polite">
        {uploadProgress <= 100 ? (
          <>
            <span className="session-composer-progress" aria-hidden="true">
              <span style={{ transform: `scaleX(${Math.max(0, Math.min(100, uploadProgress)) / 100})` }} />
            </span>
            <span>{uploadProgress}%</span>
          </>
        ) : (
          <>
            <progress className="session-composer-progress" aria-hidden="true" />
            <span>{t('agent.chat.composer.processing', 'Processing...')}</span>
          </>
        )}
        <button type="button" onClick={onCancelUpload} aria-label={t('common.cancel', 'Cancel')}>
          <IconX size={13} aria-hidden="true" />
        </button>
      </div>
    )}
    <div className="session-composer-controls">
      {onAttach && (
        <button
          type="button"
          data-testid="session-composer-attach"
          className="session-composer-icon-button"
          onClick={onAttach}
          aria-label={t('v3Shell.composer.attach', 'Add a file')}
          title={t('v3Shell.composer.attach', 'Add a file')}
          disabled={attachDisabled ?? disabled}
        >
          <IconPaperclip size={18} stroke={1.75} aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        className="session-composer-icon-button"
        onClick={onToggleComposerMenu}
        aria-label={t('agent.chat.composer.openMenu', 'Open composer actions')}
        aria-expanded={composerMenuOpen}
        aria-controls="session-composer-actions"
        disabled={plusButtonDisabled ?? disabled}
      >
        <IconPlus size={18} stroke={1.75} aria-hidden="true" />
      </button>
      {permissionModeVisible && (
        <button
          type="button"
          data-testid="session-composer-permission-badge"
          className="session-composer-permission-button"
          aria-label={t('agent.chat.composer.permissionTitle', 'Session permission mode')}
          aria-expanded={permissionMenuOpen}
          aria-controls="session-composer-permission-menu"
          onClick={onTogglePermissionMenu}
        >
          <IconShieldCheck size={15} stroke={1.8} aria-hidden="true" />
          {permissionModeLabel}
        </button>
      )}
      {(permissionModeVisible || permissionMenuOpen) && (
        <div
          id="session-composer-permission-menu"
          data-testid="session-composer-permission-menu"
          className="session-composer-menu session-composer-permission-menu"
          role="radiogroup"
          aria-label={t('agent.chat.composer.permissionTitle', 'Session permission mode')}
          hidden={!permissionMenuOpen}
        >
          {permissionOptions.map((option) => {
            const selected = option.value === permissionMode;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                data-testid={`session-composer-permission-mode-${option.value}`}
                className={selected ? 'is-selected' : undefined}
                onClick={() => onPermissionModeChange(option.value)}
              >
                <IconShieldCheck size={15} stroke={selected ? 2.2 : 1.7} aria-hidden="true" />
                <span>
                  <strong>{t(`agent.chat.composer.permissionMode.${option.value}`, option.label)}</strong>
                  <small>{t(`agent.chat.composer.permissionModeDesc.${option.value}`, option.description)}</small>
                </span>
              </button>
            );
          })}
        </div>
      )}
      {intentLabel && <span data-testid="session-composer-intent-badge" className="session-composer-intent">{intentLabel}</span>}
      <span className="session-composer-spacer" />
      {/* v3: the model is a small label. Switching stays where it is today (company console, for administrators). The context percentage is gone from here. */}
      <span data-testid="session-composer-model-badge" className="session-composer-model" title={modelTitle || t('agent.chat.composer.modelTitle', 'Model information')}>
        <span>{modelLabel}</span>
      </span>
      {/* v3: sending turns into stopping while a run is going; a typed follow-up still gets its send button beside it. */}
      {running && (
        <button
          type="button"
          data-testid="session-composer-stop"
          className="btn-stop-generation session-composer-stop"
          onClick={onStop}
          disabled={!canStop}
          aria-label={t('chat.stop', 'Stop')}
          title={t('chat.stop', 'Stop')}
        >
          <IconSquare size={13} fill="currentColor" aria-hidden="true" />
        </button>
      )}
      {(!running || canSend) && (
        <button
          type="button"
          data-testid="session-composer-send"
          className={`session-composer-send${canSend ? '' : ' is-idle'}`}
          onClick={onSubmit}
          disabled={!canSend}
          aria-label={t('chat.send')}
          title={t('chat.send')}
        >
          <IconArrowUp size={17} stroke={2.2} aria-hidden="true" />
        </button>
      )}
    </div>
    </>
  );
}
