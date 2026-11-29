import { fireEvent } from '@testing-library/react';

/** v3: a run is one live or activity line; the steps sit behind it. Opens the
 * line when it is closed and does nothing when the run already opened itself
 * (a failed run, or detailed-process mode while running). */
export function openRun(container: HTMLElement): void {
  const line = container.querySelector<HTMLElement>('.run-disclosure-header, [data-testid="run-live-line"]');
  if (line && line.getAttribute('aria-expanded') === 'false') fireEvent.click(line);
}

/** The step rows of the open run, in order. */
export function stepRows(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-testid="run-disclosure-step"]'));
}

/** The plain sentence of each step row (the row's own text, without detail chrome). */
export function stepSentences(container: HTMLElement): string[] {
  return stepRows(container).map((row) => (row.querySelector('.v3-step-text, .v3-step-toggle') as HTMLElement | null)?.textContent?.trim() ?? '');
}
