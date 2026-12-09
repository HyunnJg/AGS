import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

export function ConversationSidebar({drawer, children}: {
  drawer: RefObject<HTMLDialogElement | null>;
  children: ReactNode;
}) {
  const dock = useRef<HTMLDivElement>(null);
  const [navigation] = useState(() => document.createElement("aside"));
  useLayoutEffect(() => {
    const desktop = dock.current;
    const mobile = drawer.current;
    if (!desktop || !mobile) return;
    desktop.appendChild(navigation);
    // Keep navigation state and move its controls before the dialog assigns focus.
    const place = (event: ToggleEvent) => {
      (event.newState === "open" ? mobile : desktop).appendChild(navigation);
    };
    const wide = window.matchMedia("(min-width: 768px)");
    const resize = () => { if (wide.matches && mobile.open) mobile.close(); };
    mobile.addEventListener("beforetoggle", place);
    wide.addEventListener("change", resize);
    return () => {
      mobile.removeEventListener("beforetoggle", place);
      wide.removeEventListener("change", resize);
    };
  }, [drawer, navigation]);
  return <>
    <div className="sidebar-dock" ref={dock}/>
    <dialog id="conversation-sidebar" className="sidebar-drawer" aria-label="대화 목록" closedby="any" ref={drawer}/>
    {createPortal(children, navigation)}
  </>;
}
