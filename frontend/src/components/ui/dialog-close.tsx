import { PortalIcon } from "@/components/brand/portal-icon";

/**
 * The X in a dialog's top corner: closes without acting, like Cancel, and is disabled
 * while Cancel is. It comes last in the dialog, so a field still gets focus first.
 */
export function DialogClose({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      className="dialog-close"
      aria-label="Close"
      disabled={disabled}
      onClick={onClick}
    >
      <PortalIcon name="close" className="size-5" />
    </button>
  );
}
