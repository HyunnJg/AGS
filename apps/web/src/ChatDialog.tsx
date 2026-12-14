import { useEffect, useRef, type ReactNode } from "react";

export function ChatDialog({
  title,
  heading = title,
  close,
  closeLabel,
  children,
  pending = false,
  className = "",
}: {
  title: string;
  heading?: string;
  close: () => void;
  closeLabel?: string;
  children: ReactNode;
  pending?: boolean;
  className?: string;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = panel.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={panel}
      className={`chat-dialog ${className}`}
      aria-label={title}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (!pending) close();
      }}
    >
      <div className="dialog-top">
        <h2>{heading}</h2>
        <button type="button" disabled={pending} aria-label={closeLabel ?? `${title} 닫기`} onClick={close}>
          {closeLabel ?? "닫기"}
        </button>
      </div>
      {children}
    </dialog>
  );
}
