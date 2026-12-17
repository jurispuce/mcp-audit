/** Outline icon paths on a 24px grid (Lucide-compatible style), as used in the design previews. */
export const ICONS = {
	home: 'M4 11l8-7 8 7v9H4z',
	setup: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
	plan: 'M5 6h14v14H5zM5 10h14M9 3v4M15 3v4',
	run: 'M7 5l12 7-12 7z',
	findings: 'M6 5h12v15H6zM9 12l2 2 4-4',
	library: 'M5 4h11a3 3 0 013 3v13H8a3 3 0 01-3-3z',
	settings: 'M12 9a3 3 0 100 6 3 3 0 000-6zM4 12h2M18 12h2M12 4v2M12 18v2',
	spark: 'M12 3v6M12 15v6M3 12h6M15 12h6',
	back: 'M15 5l-7 7 7 7',
	chevron: 'M6 9l6 6 6-6',
	close: 'M6 6l12 12M18 6L6 18',
	list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
	signout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
	search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4',
	guide: 'M12 21a9 9 0 100-18 9 9 0 000 18zM9.6 9.5a2.5 2.5 0 114 2c-.9.6-1.6 1.2-1.6 2.5M12 17h.01',
	// The fixes on the requirements list (#201).
	tag: 'M20.6 13.4l-7.2 7.2a2 2 0 01-2.8 0L2 12V2h10l8.6 8.6a2 2 0 010 2.8zM7 7h.01',
	exclude: 'M12 3a9 9 0 100 18 9 9 0 000-18zM5.6 5.6l12.8 12.8',
	pen: 'M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z',
	matrix: 'M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18',
	include: 'M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3',
	// Add evidence after fieldwork and review AI's redraft (#206).
	addfile: 'M14 3H6a2 2 0 00-2 2v14a2 2 0 002 2h12a2 2 0 002-2V9zM14 3v6h6M12 12v6M9 15h6',
	compare: 'M9 3H5a2 2 0 00-2 2v14a2 2 0 002 2h4M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4M12 2v20',
	// The evidence of a requirement on its page (#222).
	nofile: 'M14 3H6a2 2 0 00-2 2v14a2 2 0 002 2h12a2 2 0 002-2V9zM14 3v6h6M9.5 12.5l5 5M14.5 12.5l-5 5',
	unlink:
		'M10 13a5 5 0 007.5.5l3-3a5 5 0 00-7-7l-1.7 1.7M14 11a5 5 0 00-7.5-.5l-3 3a5 5 0 007 7l1.7-1.7M3 3l18 18',
	// Delete an imported library source (#269).
	trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3'
} as const;
export type IconName = keyof typeof ICONS;
