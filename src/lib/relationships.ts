import type { GraphLink, GraphRequirement, GraphSource, LibraryGraph } from '#lib/domain/library-graph.ts';

/**
 * The graph behind Library, Relationships (#266): indexes, coverage, the trace from one requirement
 * across every source, and the layouts the views draw. Pure functions, so the screen stays thin.
 */

export const LINK_TYPES = ['implements', 'details', 'explains', 'equivalent', 'conflicts'] as const;
export type LinkType = (typeof LINK_TYPES)[number];

export interface Group {
	/** "internal" for the engagement's internal requirements, otherwise the source code. */
	key: string;
	name: string;
	short: string;
	type: GraphSource['type'];
	sources: GraphSource[];
}

export interface Node extends GraphRequirement {
	source: GraphSource;
	group: string;
	/** Has sub-requirements, or is not audited itself. */
	heading: boolean;
	ins: Link[];
	outs: Link[];
	/** Position in its group's document order. */
	order: number;
}

export interface Link extends GraphLink {
	from: Node;
	to: Node;
}

export interface Pair {
	key: string;
	from: string;
	to: string;
	count: number;
}

export interface Graph {
	groups: Group[];
	group: Map<string, Group>;
	nodes: Map<string, Node>;
	list: Node[];
	links: Link[];
	children: Map<string | null, Node[]>;
	/** Source groups linked to each other, most links first. */
	pairs: Pair[];
}

export type Show = (l: Link) => boolean;

export function buildGraph(data: LibraryGraph): Graph {
	const groups: Group[] = [];
	const group = new Map<string, Group>();
	const sourceById = new Map(data.sources.map((s) => [s.id, s]));
	for (const s of data.sources) {
		const key = s.type === 'internal' ? 'internal' : s.code;
		let g = group.get(key);
		if (!g) {
			g = {
				key,
				name: s.type === 'internal' ? 'Internal requirements' : s.title,
				short: s.type === 'internal' ? 'Internal' : s.code,
				type: s.type,
				sources: []
			};
			group.set(key, g);
			groups.push(g);
		}
		g.sources.push(s);
	}
	const rank = { internal: 0, standard: 1, law: 2 } as const;
	groups.sort((a, b) => rank[a.type] - rank[b.type] || a.short.localeCompare(b.short));

	const nodes = new Map<string, Node>();
	for (const r of data.requirements) {
		const source = sourceById.get(r.sourceId);
		if (!source) continue;
		nodes.set(r.id, {
			...r,
			source,
			group: source.type === 'internal' ? 'internal' : source.code,
			heading: !r.auditable,
			ins: [],
			outs: [],
			order: 0
		});
	}
	const children = new Map<string | null, Node[]>();
	for (const n of nodes.values()) {
		const p = n.parentId && nodes.has(n.parentId) ? n.parentId : null;
		const list = children.get(p) ?? [];
		list.push(n);
		children.set(p, list);
	}
	for (const list of children.values())
		list.sort((a, b) => a.position - b.position || a.ref.localeCompare(b.ref));
	for (const n of nodes.values()) if (children.get(n.id)?.length) n.heading = true;

	const links: Link[] = [];
	for (const l of data.links) {
		const from = nodes.get(l.fromId);
		const to = nodes.get(l.toId);
		if (!from || !to) continue;
		const link = { ...l, from, to };
		links.push(link);
		from.outs.push(link);
		to.ins.push(link);
	}
	const count = new Map<string, number>();
	for (const l of links)
		if (l.from.group !== l.to.group) {
			const k = `${l.from.group}>${l.to.group}`;
			count.set(k, (count.get(k) ?? 0) + 1);
		}
	const pairs = [...count.entries()]
		.map(([key, n]) => {
			const [from, to] = key.split('>') as [string, string];
			return { key, from, to, count: n };
		})
		.sort((a, b) => b.count - a.count);

	const g: Graph = { groups, group, nodes, list: [...nodes.values()], links, children, pairs };
	for (const grp of groups) treeOrder(g, grp.key).forEach((row, i) => row.node && (row.node.order = i));
	return g;
}

export interface TreeRow {
	node?: Node;
	/** For internal requirements: the document a run of rows comes from. */
	doc?: GraphSource;
	depth: number;
}

/** A group's requirements in document order, depth first; internal requirements under their document. */
export function treeOrder(g: Graph, key: string): TreeRow[] {
	const grp = g.group.get(key);
	if (!grp) return [];
	const ids = new Set(grp.sources.map((s) => s.id));
	const out: TreeRow[] = [];
	const walk = (parent: string, depth: number) => {
		for (const n of g.children.get(parent) ?? []) {
			out.push({ node: n, depth });
			walk(n.id, depth + 1);
		}
	};
	const roots = (g.children.get(null) ?? []).filter((n) => ids.has(n.sourceId));
	if (key === 'internal') {
		const byRef = (a: Node, b: Node) => refNumber(a.ref) - refNumber(b.ref) || a.ref.localeCompare(b.ref);
		for (const s of grp.sources) {
			const own = roots.filter((n) => n.sourceId === s.id).sort(byRef);
			if (!own.length) continue;
			out.push({ doc: s, depth: 0 });
			for (const n of own) {
				out.push({ node: n, depth: 0 });
				walk(n.id, 1);
			}
		}
	} else
		for (const n of roots) {
			out.push({ node: n, depth: 0 });
			walk(n.id, 1);
		}
	return out;
}

const refNumber = (ref: string) => Number(ref.match(/(\d+)/)?.[1] ?? 0);

export interface Coverage {
	total: number;
	/** At least one confirmed link points to it. */
	covered: number;
	/** Only proposed links point to it. */
	proposedOnly: number;
	/** Nothing points to it. */
	gaps: number;
}

/**
 * How much of a group has something mapped to it; headings are not counted. With `from`, only links
 * from that group count (one mapping); without, links from any group.
 */
export function coverage(g: Graph, key: string, show: Show = () => true, from?: string): Coverage {
	const rs = g.list.filter((n) => n.group === key && !n.heading);
	let covered = 0;
	let proposedOnly = 0;
	for (const n of rs) {
		const ins = n.ins.filter((l) => show(l) && (!from || l.from.group === from));
		if (ins.some((l) => l.status === 'confirmed')) covered++;
		else if (ins.length) proposedOnly++;
	}
	return { total: rs.length, covered, proposedOnly, gaps: rs.length - covered - proposedOnly };
}

/** Whether a group is mapped to by another, so a requirement in it with nothing mapped is a gap. */
export const isTarget = (g: Graph, key: string) => g.pairs.some((p) => p.to === key);
export const isGap = (g: Graph, n: Node, show: Show) =>
	isTarget(g, n.group) && !n.heading && !n.ins.some(show);

export function search(g: Graph, query: string, limit = 30): Node[] {
	const q = query.trim().toLowerCase();
	if (!q) return [];
	const degree = (n: Node) => n.ins.length + n.outs.length;
	return g.list
		.filter((n) => n.ref.toLowerCase().includes(q) || n.title.toLowerCase().includes(q))
		.sort(
			(a, b) =>
				Number(!a.ref.toLowerCase().startsWith(q)) - Number(!b.ref.toLowerCase().startsWith(q)) ||
				degree(b) - degree(a) ||
				a.ref.localeCompare(b.ref)
		)
		.slice(0, limit);
}

/** A requirement and all its sub-requirements. */
export function withDescendants(g: Graph, n: Node): Node[] {
	const out = [n];
	for (const c of g.children.get(n.id) ?? []) out.push(...withDescendants(g, c));
	return out;
}

export interface TraceNode {
	node: Node;
	/** 0 for the requirement traced; negative maps to it, positive it maps to. */
	layer: number;
	/** The sub-requirement the link starts from, when rolled up to a heading. */
	via: Node | null;
}

export interface TraceEdge {
	from: string;
	to: string;
	link: Link;
}

export interface TraceOptions {
	depth: number;
	/** Roll the links of sub-requirements up to the requirement traced. */
	subs: boolean;
	/** Groups to include; the requirement traced is always shown. */
	sets: Set<string>;
	show: Show;
}

/**
 * One requirement against every source: what maps to it, step by step to the left, and what it maps
 * to, to the right. A requirement appears once, at the first step it is reached.
 */
export function trace(g: Graph, centreId: string, o: TraceOptions) {
	const centre = g.nodes.get(centreId);
	const nodes = new Map<string, TraceNode>();
	const edges: TraceEdge[] = [];
	if (!centre) return { nodes, edges };
	const members = o.subs ? withDescendants(g, centre) : [centre];
	const own = new Set(members.map((m) => m.id));
	nodes.set(centre.id, { node: centre, layer: 0, via: null });
	for (const dir of [1, -1] as const) {
		let front: [string, Node[]][] = [[centre.id, members]];
		for (let d = 1; d <= o.depth; d++) {
			const next: [string, Node[]][] = [];
			for (const [id, ms] of front)
				for (const m of ms)
					for (const l of dir > 0 ? m.outs : m.ins) {
						const other = dir > 0 ? l.to : l.from;
						if (!o.show(l) || own.has(other.id) || !o.sets.has(other.group)) continue;
						if (!nodes.has(other.id)) {
							nodes.set(other.id, { node: other, layer: dir * d, via: m.id !== id ? m : null });
							next.push([other.id, [other]]);
						}
						if (nodes.get(other.id)!.layer === dir * d)
							edges.push(dir > 0 ? { from: id, to: other.id, link: l } : { from: other.id, to: id, link: l });
					}
			front = next;
		}
	}
	return { nodes, edges };
}

export interface Point {
	x: number;
	y: number;
}

export interface TraceLayout {
	pos: Record<string, Point>;
	heads: { x: number; y: number; label: string; key: string }[];
	columns: { x: number; layer: number }[];
	more: { x: number; y: number; count: number }[];
	width: number;
	height: number;
}

export const CARD = { w: 240, h: 76, gap: 8, head: 28, col: 64, top: 40, max: 60 };

/** Columns by step, each grouped by source (by document for internal requirements). */
export function traceLayout(g: Graph, t: ReturnType<typeof trace>, viewHeight = 800): TraceLayout {
	const layers = new Map<number, TraceNode[]>();
	for (const n of t.nodes.values()) layers.set(n.layer, [...(layers.get(n.layer) ?? []), n]);
	const keys = [...layers.keys()].sort((a, b) => a - b);
	const groupRank = new Map(g.groups.map((x, i) => [x.key, i]));
	const cols = keys.map((layer) => {
		const all = layers
			.get(layer)!
			.sort(
				(a, b) =>
					groupRank.get(a.node.group)! - groupRank.get(b.node.group)! ||
					a.node.sourceId.localeCompare(b.node.sourceId) ||
					a.node.order - b.node.order
			);
		const shown = all.slice(0, CARD.max);
		let h = 0;
		let last = '';
		const items: { n?: TraceNode; label?: string; key?: string; y: number }[] = [];
		for (const n of shown) {
			if (n.node.sourceId !== last) {
				last = n.node.sourceId;
				const label = n.node.group === 'internal' ? n.node.source.title : g.group.get(n.node.group)!.name;
				items.push({ label, key: `${layer}:${last}`, y: h });
				h += CARD.head;
			}
			items.push({ n, y: h });
			h += CARD.h + CARD.gap;
		}
		return { layer, items, h, extra: all.length - shown.length };
	});
	const maxH = Math.max(0, ...cols.map((c) => c.h));
	const minLayer = keys[0] ?? 0;
	const pos: Record<string, Point> = {};
	const heads: TraceLayout['heads'] = [];
	const more: TraceLayout['more'] = [];
	for (const c of cols) {
		const x = (c.layer - minLayer) * (CARD.w + CARD.col);
		// Short columns sit beside the top of a long one, so the traced card stays on screen.
		const off = CARD.top + Math.max(0, Math.min((maxH - c.h) / 2, (viewHeight - 260) / 2 - c.h / 2));
		for (const it of c.items)
			if (it.n) pos[it.n.node.id] = { x, y: off + it.y };
			else heads.push({ x, y: off + it.y, label: it.label!, key: it.key! });
		if (c.extra) more.push({ x, y: off + c.h, count: c.extra });
	}
	return {
		pos,
		heads,
		more,
		columns: cols.map((c) => ({ x: (c.layer - minLayer) * (CARD.w + CARD.col), layer: c.layer })),
		width: keys.length * CARD.w + Math.max(0, keys.length - 1) * CARD.col,
		height: CARD.top + maxH + 40
	};
}

export const ROW = { h: 28, top: 8 };

export interface MappingRow extends TreeRow {
	key: string;
	side: 'from' | 'to';
	index: number;
}

/** The two columns of a mapping between two groups. */
export function mappingRows(g: Graph, pair: Pair, show: Show, linkedOnly: boolean) {
	const links = g.links.filter((l) => show(l) && l.from.group === pair.from && l.to.group === pair.to);
	const linked = new Set(links.flatMap((l) => [l.from.id, l.to.id]));
	const column = (key: string, side: 'from' | 'to'): MappingRow[] => {
		let rows = treeOrder(g, key);
		if (linkedOnly) {
			// Keep linked requirements and the headings and documents above them.
			const keep = new Set<string>();
			for (const r of rows)
				if (r.node && linked.has(r.node.id)) {
					keep.add(r.node.id);
					keep.add(`doc:${r.node.sourceId}`);
					let p = r.node.parentId ? g.nodes.get(r.node.parentId) : undefined;
					while (p) {
						keep.add(p.id);
						p = p.parentId ? g.nodes.get(p.parentId) : undefined;
					}
				}
			rows = rows.filter((r) => keep.has(r.node ? r.node.id : `doc:${r.doc!.id}`));
		}
		return rows.map((r, index) => ({ ...r, key: r.node ? r.node.id : `doc:${r.doc!.id}`, side, index }));
	};
	return { links, from: column(pair.from, 'from'), to: column(pair.to, 'to') };
}

/**
 * Where each row of a mapping goes. With nothing selected, every row in order. With a requirement
 * selected, only it, the requirements linked to it and the headings above them, packed around the
 * selected row so it stays where it was; the rest fold into the row above them and are hidden.
 */
export function mappingTargets(
	g: Graph,
	cols: { from: MappingRow[]; to: MappingRow[]; links: Link[] },
	selected: string | null,
	current: Record<string, number>
): { y: Record<string, number>; shown: Set<string>; height: number; linked: number } {
	const y: Record<string, number> = {};
	const shown = new Set<string>();
	const all = [...cols.from, ...cols.to];
	const sel = selected ? all.find((r) => r.key === selected) : undefined;
	if (!sel) {
		for (const r of all) {
			y[r.key] = ROW.top + r.index * ROW.h;
			shown.add(r.key);
		}
		return {
			y,
			shown,
			height: ROW.top + Math.max(cols.from.length, cols.to.length) * ROW.h + 24,
			linked: 0
		};
	}
	const focus = new Set([sel.key]);
	for (const l of cols.links) {
		if (l.from.id === sel.key) focus.add(l.to.id);
		if (l.to.id === sel.key) focus.add(l.from.id);
	}
	for (const id of focus) {
		shown.add(id);
		const n = g.nodes.get(id)!;
		shown.add(`doc:${n.sourceId}`);
		let p = n.parentId ? g.nodes.get(n.parentId) : undefined;
		while (p) {
			shown.add(p.id);
			p = p.parentId ? g.nodes.get(p.parentId) : undefined;
		}
	}
	const anchor = current[sel.key] ?? ROW.top + sel.index * ROW.h;
	for (const side of [cols.from, cols.to]) {
		const visible = side.filter((r) => shown.has(r.key));
		const k0 = side.includes(sel) ? visible.indexOf(sel) : (visible.length - 1) / 2;
		// Each column moves down only as far as it needs to start below the top.
		const shift = Math.max(0, ROW.top - (anchor - k0 * ROW.h));
		visible.forEach((r, k) => (y[r.key] = anchor + (k - k0) * ROW.h + shift));
	}
	for (const side of [cols.from, cols.to]) {
		const first = side.find((r) => shown.has(r.key));
		let last = first ? y[first.key]! : ROW.top;
		for (const r of side) {
			if (shown.has(r.key)) last = y[r.key]!;
			else y[r.key] = last;
		}
	}
	return { y, shown, height: Math.max(...Object.values(y)) + ROW.h + 24, linked: focus.size - 1 };
}

/** Eases from one set of positions to another over `ms`, calling `frame` with the positions each frame. */
export function animate<T extends Record<string, number | Point>>(
	from: T,
	to: T,
	ms: number,
	frame: (now: T, done: boolean) => void
): () => void {
	const mix = (a: number | Point | undefined, b: number | Point, k: number): number | Point => {
		if (typeof b === 'number') {
			const s = typeof a === 'number' ? a : b;
			return s + (b - s) * k;
		}
		const s = a && typeof a === 'object' ? a : b;
		return { x: s.x + (b.x - s.x) * k, y: s.y + (b.y - s.y) * k };
	};
	const at = (k: number) => {
		const out: Record<string, number | Point> = {};
		for (const key in to) out[key] = mix(from[key], to[key]!, k);
		return out as T;
	};
	if (ms <= 0 || typeof requestAnimationFrame === 'undefined') {
		frame(at(1), true);
		return () => {};
	}
	const t0 = performance.now();
	let raf = 0;
	const step = (now: number) => {
		const t = Math.min(1, (now - t0) / ms);
		const k = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
		frame(at(k), t === 1);
		if (t < 1) raf = requestAnimationFrame(step);
	};
	raf = requestAnimationFrame(step);
	return () => cancelAnimationFrame(raf);
}

/** Colours, as design tokens: internal requirements, standards, laws; and one per link type. */
export const GROUP_COLOUR: Record<GraphSource['type'], string> = {
	internal: 'var(--ai)',
	standard: 'var(--accent)',
	law: 'var(--ink-muted)'
};
export const LINK_COLOUR: Record<LinkType, string> = {
	implements: 'var(--ai)',
	details: 'var(--accent)',
	explains: 'var(--ink-muted)',
	equivalent: 'var(--ok)',
	conflicts: 'var(--danger)'
};
export const nodeLabel = (g: Graph, n: Node) =>
	n.group === 'internal' ? n.ref : `${g.group.get(n.group)!.short} ${n.ref}`;
export const prefersReducedMotion = () =>
	typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
