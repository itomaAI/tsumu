/* 単色の線画アイコン（線幅は CSS の 1.8）。絵文字は使わない（環境ごとに彩色されるため） */
const P = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;

export const ICONS = {
  // 積まれた三つの石
  mark: P('<rect x="4" y="15" width="16" height="5" rx="2.5"/><rect x="6.5" y="9.5" width="11" height="4.5" rx="2.25"/><rect x="9" y="4.5" width="6" height="4" rx="2"/>'),
  search: P('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>'),
  x: P('<path d="M6 6l12 12M18 6L6 18"/>'),
  menu: P('<path d="M4 7h16M4 12h16M4 17h10"/>'),
  sync: P('<path d="M20 11a8 8 0 0 0-14.3-4.3L4 9"/><path d="M4 4v5h5"/><path d="M4 13a8 8 0 0 0 14.3 4.3L20 15"/><path d="M20 20v-5h-5"/>'),
  settings: P('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  pin: P('<path d="M9 4h6l-1 5 3 3v2H7v-2l3-3-1-5z"/><path d="M12 14v6"/>'),
  edit: P('<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>'),
  copy: P('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>'),
  trash: P('<path d="M4 7h16M10 11v6M14 11v6"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/>'),
  chevL: P('<path d="M15 6l-6 6 6 6"/>'),
  chevR: P('<path d="M9 6l6 6-6 6"/>'),
  dot: P('<circle cx="12" cy="12" r="2.5"/>'),
  hash: P('<path d="M5 9h14M5 15h14M10 4l-2 16M16 4l-2 16"/>'),
  checkbox: P('<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>'),
  indent: P('<path d="M4 6h16M11 12h9M11 18h9"/><path d="M4 10l3 2.5L4 15"/>'),
  outdent: P('<path d="M4 6h16M11 12h9M11 18h9"/><path d="M7 10l-3 2.5L7 15"/>'),
  reply: P('<path d="M9 7L4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 6 6v1"/>'),
  link: P('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  quote: P('<path d="M7 7h4v4c0 3-2 5-4 6M14 7h4v4c0 3-2 5-4 6"/>')
};

/** data-icon="名前" の要素にアイコンを入れる */
export function paintIcons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) {
    const svg = ICONS[el.dataset.icon];
    if (svg && !el.firstElementChild) el.insertAdjacentHTML('afterbegin', svg);
  }
}