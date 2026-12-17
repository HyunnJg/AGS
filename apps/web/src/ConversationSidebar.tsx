import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

export function ConversationSidebar({drawer, children}: {
  drawer: RefObject<HTMLDialogElement | null>;
  children: ReactNode;
}) {
  const dock = useRef<HTMLDivElement>(null);
  const [navigation] = useState(() => document.createElement("aside"));
  // A viewport resize or a panel change can bring back the dock while the drawer is open.
  const syncDock = useCallback(() => {
    const mobile = drawer.current;
    if (!mobile?.open || !dock.current || getComputedStyle(dock.current).display === "none") return;
    const focused = document.activeElement;
    mobile.close();
    if (focused instanceof HTMLElement && navigation.contains(focused)) focused.focus({preventScroll:true});
  }, [drawer, navigation]);
  useLayoutEffect(syncDock);
  useLayoutEffect(() => {
    const desktop = dock.current;
    const mobile = drawer.current;
    if (!desktop || !mobile) return;
    desktop.appendChild(navigation);
    // Keep navigation state and move its controls before the dialog assigns focus.
    const place = (event: ToggleEvent) => {
      (event.newState === "open" ? mobile : desktop).appendChild(navigation);
    };
    mobile.addEventListener("beforetoggle", place);
    window.addEventListener("resize", syncDock);
    return () => {
      mobile.removeEventListener("beforetoggle", place);
      window.removeEventListener("resize", syncDock);
    };
  }, [drawer, navigation, syncDock]);
  return <>
    <div className="sidebar-dock" ref={dock}/>
    <dialog id="conversation-sidebar" className="sidebar-drawer" aria-label="대화 목록" closedby="any" ref={drawer}/>
    {createPortal(children, navigation)}
  </>;
}
