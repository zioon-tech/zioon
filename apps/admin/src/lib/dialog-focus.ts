import { useRef } from "react";

// Controlled dialogs may open from a table action rather than a Radix Trigger.
export function useDialogFocus(props: { onOpenAutoFocus?: (event: Event) => void; onCloseAutoFocus?: (event: Event) => void }) {
  const previous = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus(event: Event) {
      previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      props.onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus(event: Event) {
      props.onCloseAutoFocus?.(event);
      if (!event.defaultPrevented && previous.current?.isConnected) {
        event.preventDefault();
        previous.current.focus();
      }
    },
  };
}
