import { useLayoutEffect, useRef, type RefObject } from "react";

// The dialog owns the scroll lock and restores focus to its launcher on close.
export function useModal(initialFocus?: RefObject<HTMLElement | null>) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const modal = ref.current!;
    const launcher = document.activeElement;
    const { overflow, paddingRight } = document.body.style;
    const gutter = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    if (gutter > 0) document.body.style.paddingRight = gutter + "px";
    modal.showModal();
    initialFocus?.current?.focus({ preventScroll: true });
    return () => {
      modal.close();
      document.body.style.overflow = overflow;
      document.body.style.paddingRight = paddingRight;
      if (launcher instanceof HTMLElement && launcher.isConnected)
        launcher.focus({ preventScroll: true });
    };
  }, [initialFocus]);
  return ref;
}
