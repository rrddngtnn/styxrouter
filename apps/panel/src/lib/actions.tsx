import { useConfirmation, type ConfirmationRequest } from "../components/ConfirmationDialog";
import { useTranslator } from "./useTranslator.ts";
import { useRef, useState, type ReactNode } from "react";
import { Dialog } from "@radix-ui/themes";
import { toast } from "sonner";
import { Copy, Check, KeyRound, X } from "lucide-react";
import { ApiError } from "./api.ts";
import { createOperationGuard } from "./operation-guard.ts";

/** Runs an async action, tracks busy/error, fires a Sonner toast, and refreshes the list afterwards. */
export function useAction(onDone?: () => void) {
  const tr = useTranslator();
  const [busy, setBusy] = useState<string | null>(null);
  const guard = useRef(createOperationGuard());
  const [error, setError] = useState<string | null>(null);
  const confirmation = useConfirmation();
  async function run<T>(label: string, fn: () => Promise<T>, review?: string | ConfirmationRequest): Promise<T | undefined> {
    return guard.current.run(async () => {
    if (review && !await confirmation.confirm(typeof review === 'string' ? {title:tr('Confirm action'),description:tr(review),resource:label,action:tr(label.startsWith('revoke')?'Revoke':'Delete'),danger:true} : review)) return undefined;
    setBusy(label);
    setError(null);
    try {
      const out = await fn();
      await onDone?.();
      return out;
    } catch (e) {
      const msg = e instanceof ApiError || e instanceof Error ? e.message : String(e);
      setError(tr(msg));
      toast.error(tr(msg));
      return undefined;
    } finally {
      setBusy(null);
    }
    });
  }
  return { busy, error, run, confirmationDialog: confirmation.dialog, clearError: () => setError(null) };
}

/**
 * Reusable Linear/Radix Modal Dialog.
 */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  maxWidth = "520px",
  returnFocusFallback,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  maxWidth?: string;
  returnFocusFallback?: () => HTMLElement | null;
}): ReactNode {
  const tr = useTranslator();
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content className="styx-modal" style={{ maxWidth }}
        onOpenAutoFocus={() => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = opener.current;
          if (target?.isConnected && !target.matches(":disabled")) target.focus();
          if (document.activeElement !== target) returnFocusFallback?.()?.focus();
        }}>
        <div className="styx-modal-head">
          <div>
            <Dialog.Title className="styx-modal-title">{title}</Dialog.Title>
            {description ? (
              <Dialog.Description className="styx-modal-desc">{description}</Dialog.Description>
            ) : null}
          </div>
          <Dialog.Close>
            <button type="button" className="btn-ghost styx-icon-btn" aria-label={tr("Close modal")}>
              <X size={16} />
            </button>
          </Dialog.Close>
        </div>
        <div className="styx-modal-body">{children}</div>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/** A secret the server shows exactly once (new or regenerated API key), rendered inside a clean modal/banner. */
export function SecretBanner({ title, secret, onDismiss }: { title: string; secret: string; onDismiss: () => void }): ReactNode {
  const tr = useTranslator();
  const [copied, setCopied] = useState(false);

  function copy() {
    navigator.clipboard?.writeText(secret).then(
      () => {
        setCopied(true);
        toast.success(tr("API key copied to clipboard"));
      },
      () => setCopied(false),
    );
  }

  return (
    <div className="secret-banner" role="status">
      <div className="secret-banner-head">
        <KeyRound size={16} />
        <strong>{title}</strong>
      </div>
      <p className="muted">{tr("Copy this key now. For security, only its prefix is stored in plaintext and it cannot be shown again.")}</p>
      <code className="secret-value">{secret}</code>
      <div className="row-actions">
        <button type="button" className="btn-add" onClick={copy}>
          {copied ? <><Check size={14} />{tr("Copied")}</> : <><Copy size={14} />{tr("Copy key")}</>}
        </button>
        <button type="button" className="btn-ghost" onClick={onDismiss}>{tr("I have saved it")}</button>
      </div>
    </div>
  );
}
