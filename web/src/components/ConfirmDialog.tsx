import { AlertTriangle, X } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
  type SyntheticEvent,
} from 'react';
import { Button, Textarea, cn } from './Ui';

export interface ConfirmDialogPayload {
  reason: string;
  checked: boolean;
}

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (payload: ConfirmDialogPayload) => void | Promise<void>;
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'primary' | 'warning';
  loading?: boolean;
  showReason?: boolean;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  reasonRequired?: boolean;
  initialReason?: string;
  checkboxLabel?: string;
  checkboxDescription?: string;
  initialChecked?: boolean;
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'danger',
  loading = false,
  showReason = false,
  reasonLabel = 'Reason',
  reasonPlaceholder = 'Enter details...',
  reasonRequired = false,
  initialReason = '',
  checkboxLabel,
  checkboxDescription,
  initialChecked = false,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();
  const checkboxId = useId();

  const [reason, setReason] = useState(initialReason);
  const [checked, setChecked] = useState(initialChecked);
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

    if (open) {
      setReason(initialReason);
      setChecked(initialChecked);
      setReasonError(undefined);
      if (!dialog.open) {
        dialog.showModal();
      }
      window.requestAnimationFrame(() => {
        cancelButtonRef.current?.focus();
      });
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, initialReason, initialChecked]);

  const handleNativeCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    if (!loading) {
      onClose();
    }
  };

  const handleBackdropClick = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target === dialogRef.current && !loading) {
      onClose();
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (loading) {
      return;
    }

    const trimmedReason = reason.trim();
    if (showReason && reasonRequired && !trimmedReason) {
      setReasonError(`${reasonLabel} is required.`);
      return;
    }

    setReasonError(undefined);
    await onConfirm({
      reason: trimmedReason,
      checked,
    });
  };

  const confirmVariant = variant === 'danger' ? 'danger' : 'primary';

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={handleNativeCancel}
      onClick={handleBackdropClick}
      className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl"
    >
      <form onSubmit={handleSubmit} className="flex flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-6 py-4">
          <div className="flex items-start gap-3">
            <span
              className={cn(
                'mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg',
                variant === 'danger'
                  ? 'bg-rose-50 text-rose-700'
                  : variant === 'warning'
                    ? 'bg-amber-50 text-amber-800'
                    : 'bg-teal-50 text-[#0F766E]',
              )}
              aria-hidden="true"
            >
              <AlertTriangle className="h-5 w-5" />
            </span>
            <div>
              <h2
                id={titleId}
                className="font-display text-base font-semibold text-slate-900"
              >
                {title}
              </h2>
              {description ? (
                <div id={descriptionId} className="mt-1 text-sm text-slate-600">
                  {description}
                </div>
              ) : null}
            </div>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={onClose}
            aria-label="Close dialog"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {showReason || checkboxLabel ? (
          <div className="space-y-4 px-6 py-4">
            {showReason ? (
              <Textarea
                label={reasonRequired ? `${reasonLabel} *` : reasonLabel}
                placeholder={reasonPlaceholder}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (reasonError) {
                    setReasonError(undefined);
                  }
                }}
                error={reasonError}
                disabled={loading}
                rows={3}
              />
            ) : null}

            {checkboxLabel ? (
              <label
                htmlFor={checkboxId}
                className="flex cursor-pointer items-start gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3"
              >
                <input
                  id={checkboxId}
                  type="checkbox"
                  checked={checked}
                  disabled={loading}
                  onChange={(e) => setChecked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E]"
                />
                <span className="text-sm">
                  <span className="block font-medium text-slate-900">
                    {checkboxLabel}
                  </span>
                  {checkboxDescription ? (
                    <span className="mt-0.5 block text-xs text-slate-600">
                      {checkboxDescription}
                    </span>
                  ) : null}
                </span>
              </label>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-col-reverse gap-2 border-t border-slate-100 bg-slate-50/70 px-6 py-3.5 sm:flex-row sm:justify-end">
          <Button
            ref={cancelButtonRef}
            type="button"
            variant="secondary"
            size="md"
            autoFocus
            disabled={loading}
            onClick={onClose}
          >
            {cancelLabel}
          </Button>
          <Button
            type="submit"
            variant={confirmVariant}
            size="md"
            loading={loading}
          >
            {confirmLabel}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
