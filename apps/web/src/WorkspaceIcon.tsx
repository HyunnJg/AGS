const icons = {
  document: "M14 2H5v20h14V7l-5-5Zm0 0v5h5M8 12h8m-8 4h5",
  command: "m3 8 4 4-4 4M10 6h11M10 12h8M10 18h11",
  tasks: "M9 5H5v16h14V5h-4M9 3h6v4H9zM8 14l3 3 5-6",
  media: "M6 3h15v14H6zM3 7v13h14M12 7l4 3-4 3z",
  history: "M3 5v5h5M3.5 10a9 9 0 1 1 .5 6M12 7v5l3 2",
  width: "M3 5v14M21 5v14M6 12h12m-9-3-3 3 3 3m6-6 3 3-3 3",
  copy: "M8 8h12v13H8zM15 8V3H3v12h5",
  more: "M5 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2M12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2M19 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2",
  speaker: "M3 9h4l5-4v14l-5-4H3zM16 9a5 5 0 0 1 0 6M19 6a9 9 0 0 1 0 12",
  raw: "m8 7-5 5 5 5m8-10 5 5-5 5M14 4l-4 16",
  expand: "M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5",
  close: "M6 6l12 12M6 18 18 6",
  pair: "M3 4h7v16H3zM14 4h7v16h-7z",
  left: "m15 6-6 6 6 6",
  right: "m9 6 6 6-6 6",
  save: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
  down: "m6 9 6 6 6-6",
  info: "M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0M12 11v5M12 7.8v.2",
  star: "M12 2l3 6.3 7 1-5 4.9 1.2 7L12 18l-6.2 3.2 1.2-7-5-4.9 7-1Z",
  check: "m5 12 4 4 10-10",
  adjust: "M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  search: "M17 10a7 7 0 1 0-14 0 7 7 0 1 0 14 0M15 15l6 6",
  image: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM3 17l5-5 4 4 4-5 5 5M14 8a1 1 0 1 0 2 0 1 1 0 1 0-2 0",
  video: "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM10 9l5 3-5 3Z",
  plugins: "M3 3h7v7H3zM3 14h7v7H3zM14 14h7v7h-7zM17.5 3v7M14 6.5h7",
  attach: "M20 11 11 20a6 6 0 0 1-8-9l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l9-9",
  files: "M3 18V5a1 1 0 0 1 1-1h5l3 3h7a1 1 0 0 1 1 1v2M3 19h16l3-8H6z",
  folder: "M2 18V5a1 1 0 0 1 1-1h6l3 3h9a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2M12 10v7m-3.5-3.5h7",
  knowledge: "M3 5q5-2 9 1 4-3 9-1v14q-5-2-9 1-4-3-9-1zM12 6v14",
  materials: "M3 4h4v16H3zM10 4v16M13 5l4-1 4 15-4 1zM3 8h4M3 16h4",
  web: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2",
  move: "M4 4v10a3 3 0 0 0 3 3h13m-5-5 5 5-5 5",
  review: "M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H9l-6 4V5a1 1 0 0 1 1-1ZM8 10l3 3 5-5",
  checkpoint: "M5 3h14v18l-7-4-7 4zM9 8h6m-6 4h4",
  handoff: "M14 3H5v18h14v-8M10 15l1-4 8-8 3 3-8 8z",
};

type WorkspaceIconName = keyof typeof icons;

export function WorkspaceIcon({name, size}: {name: WorkspaceIconName; size: number}) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>;
}
