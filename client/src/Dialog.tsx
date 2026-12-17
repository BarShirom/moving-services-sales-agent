import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Icon } from './Icon';

/** Native modal supplies focus containment, inert background and Escape. */
export function Dialog({
  title,
  children,
  onClose,
  alert = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  alert?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const trigger = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      // A successful action can replace the opening button altogether.
      queueMicrotask(() => {
        if (document.querySelector('dialog[open]')) return;
        const target =
          trigger instanceof HTMLElement && trigger.isConnected && !trigger.matches(':disabled') && trigger !== document.body
            ? trigger
            : (document.querySelector<HTMLElement>(
                '.session-recovery button, .accept-quote-button:enabled, .approve-button:enabled',
              ) ??
              document.querySelector<HTMLElement>('.detail:enabled') ??
              document.getElementById('conversation'));
        target?.focus({ preventScroll: true });
      });
    };
  }, []);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.scrollTop = 0;
    const target = dialog.querySelector<HTMLElement>('[data-initial-focus]') ?? dialog.querySelector<HTMLElement>('.x');
    target?.focus({ preventScroll: true });
  }, [title]);
  return (
    <dialog
      ref={ref}
      role={alert ? 'alertdialog' : 'dialog'}
      aria-labelledby={titleId}
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="reviewHead">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="x" aria-label="סגירה" onClick={onClose}>
          <Icon name="x" />
        </button>
      </div>
      <div className="bodyModal">{children}</div>
    </dialog>
  );
}
