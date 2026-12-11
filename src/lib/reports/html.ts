import { markdownToHtml } from './render';
import { DEFAULT_STYLE, styleVars, type ReportStyle } from './style';

/**
 * The findings report as one self-contained HTML file (#238): the same Markdown as the DOCX and PDF,
 * with an overview first (the verdict and charts that filter the requirements), and every code the
 * report defines (F-07, R-03, L-1, DOC-02, ITV-01, …) linked wherever it is cited, with links back.
 * No network requests: styles and the script are inline.
 */
export type Tone = 'neutral' | 'ok' | 'info' | 'warn' | 'danger';
export interface HtmlOverview {
	verdict: string;
	results: { result: string; tone: Tone; n: number }[];
	rows: {
		id: string;
		requirement: string;
		source: string;
		result: string;
		tone: Tone;
		finding: string;
		priority: string;
	}[];
}
export interface HtmlWords {
	overview: string;
	contents: string;
	verdict: string;
	byResult: string;
	bySource: string;
	byPriority: string;
	requirements: string;
	result: string;
	noPriority: string;
	showAll: string;
	showing: (n: number, of: number) => string;
	filtered: (what: string) => string;
	citedBy: string;
	top: string;
	columns: { finding: string; requirement: string; source: string };
	priorityLabel: string;
	/** High, medium, low: the order of the priority chart. */
	priorities: string[];
	figures: { requirements: string; concluded: string; findings: string; nonconformities: string };
}

const esc = (s: string) =>
	s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** The codes a report defines and cites: F-07, R-03, L-1, DOC-02, SYS-1, ITV-01, OBV-12, REQ-04, … */
const CODE = /\b([A-Z]{1,5}-\d{1,4})\b/g;
const OWN = /^([A-Z]{1,5}-\d{1,4})\b/;
const textOf = (html: string) =>
	html
		.replace(/<[^>]+>/g, '')
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.trim();

/**
 * Anchors, links and back-links in the report body. A heading that starts with a code defines it (the
 * first one, so part 6 rather than part 7); a table row whose first cell is a code defines it (the last
 * one, so the annexes rather than page one). Every other mention links to it, and each definition lists
 * where it is cited.
 */
export function linkReport(
	body: string,
	citedBy: string
): { html: string; toc: { id: string; text: string }[] } {
	const parts = body.split(/(<[^>]+>)/);
	const defs = new Map<string, number>(); // code → index of the opening tag that gets the id
	const headingIds = new Map<number, string>();
	const toc: { id: string; text: string }[] = [];
	// Pass 1: what defines what.
	let section = 0;
	for (let i = 0; i < parts.length; i++) {
		const t = parts[i]!;
		const h = t.match(/^<h([1-3])>$/);
		if (h) {
			const close = parts.indexOf(`</h${h[1]}>`, i);
			const text = textOf(parts.slice(i + 1, close).join(''));
			const own = text.match(OWN)?.[1];
			// A heading defines its code over any table row, and the first heading wins.
			if (own && !headingIds.has(defs.get(own) ?? -1)) {
				defs.set(own, i);
				headingIds.set(i, own);
			} else if (h[1] === '2') {
				const id = `part-${++section}`;
				headingIds.set(i, id);
				toc.push({ id, text });
			}
			continue;
		}
		if (t === '<tr>' && parts[i + 1]?.trim() === '' && parts[i + 2] === '<td>') {
			const code = textOf(parts[i + 3] ?? '');
			if (/^[A-Z]{1,5}-\d{1,4}$/.test(code) && !headingIds.has(defs.get(code) ?? -1)) defs.set(code, i);
		} else if (t === '<tr>' && parts[i + 1] === '<td>') {
			const code = textOf(parts[i + 2] ?? '');
			if (/^[A-Z]{1,5}-\d{1,4}$/.test(code) && !headingIds.has(defs.get(code) ?? -1)) defs.set(code, i);
		}
	}
	const rowIds = new Map<number, string>();
	for (const [code, i] of defs) if (!headingIds.has(i)) rowIds.set(i, code);
	const labels = new Map<string, string>(toc.map((x) => [x.id, x.text]));

	// Pass 2: ids, links, and where each code is cited.
	const cites = new Map<string, Set<string>>();
	const out: string[] = [];
	let heading = '';
	let defining = false;
	let row = '';
	let inLink = 0;
	let lastTd = -1;
	for (let i = 0; i < parts.length; i++) {
		const t = parts[i]!;
		if (t.startsWith('<')) {
			if (headingIds.has(i)) {
				const id = headingIds.get(i)!;
				heading = id;
				defining = OWN.test(id);
				out.push(t.replace(/^<(h[1-3])>$/, `<$1 id="${id}">`));
				continue;
			}
			if (rowIds.has(i)) {
				row = rowIds.get(i)!;
				out.push(`<tr id="${row}">`);
				continue;
			}
			if (t === '<tr>') row = '';
			if (/^<\/h[1-3]>$/.test(t) && defining) {
				defining = false;
				out.push(t, `\uE000${heading}\uE000`);
				continue;
			}
			if (t === '</td>') lastTd = out.length;
			if (t === '</tr>' && row && lastTd >= 0) out.splice(lastTd, 0, `\uE000${row}\uE000`);
			if (t === '</tr>') row = '';
			if (t.startsWith('<a ')) inLink++;
			if (t === '</a>') inLink = Math.max(0, inLink - 1);
			if (t.startsWith('<table')) out.push('<div class="tbl">');
			out.push(t);
			if (t === '</table>') out.push('</div>');
			continue;
		}
		if (inLink) {
			out.push(t);
			continue;
		}
		const here = row || heading;
		out.push(
			t.replace(CODE, (code) => {
				if (!defs.has(code) || code === here) return code;
				if (here) {
					if (!cites.has(code)) cites.set(code, new Set());
					cites.get(code)!.add(here);
				}
				return `<a href="#${code}">${code}</a>`;
			})
		);
	}
	const html = out.join('').replace(/\uE000([^\uE000]+)\uE000/g, (_, code: string) => {
		const from = [...(cites.get(code) ?? [])];
		if (!from.length) return '';
		const links = from
			.map((x) => `<a href="#${x}">${esc(OWN.test(x) ? x : (labels.get(x) ?? x))}</a>`)
			.join(', ');
		return `<span class="cited">${esc(citedBy)}: ${links}</span>`;
	});
	return { html, toc };
}

const TONE_ORDER: Tone[] = ['danger', 'warn', 'info', 'ok', 'neutral'];

function stacked(
	segments: { label: string; n: number; tone: Tone }[],
	dim: string,
	total: number,
	title: string
): string {
	let x = 0;
	const rects = segments
		.filter((s) => s.n > 0)
		.map((s) => {
			const w = (s.n / Math.max(total, 1)) * 100;
			const r = `<rect x="${x.toFixed(3)}%" y="0" width="${w.toFixed(3)}%" height="100%" class="t-${s.tone}" data-dim="${dim}" data-value="${esc(s.label)}"><title>${esc(s.label)}: ${s.n}</title></rect>`;
			x += w;
			return r;
		})
		.join('');
	return `<svg class="bar" role="img" aria-label="${esc(title)}" preserveAspectRatio="none">${rects}</svg>`;
}

function chip(dim: string, value: string, label: string, n: number, tone: Tone | null): string {
	return `<button type="button" class="chip" data-dim="${dim}" data-value="${esc(value)}" aria-pressed="false">${tone ? `<span class="dot t-${tone}" aria-hidden="true"></span>` : ''}${esc(label)} <b>${n}</b></button>`;
}

function figure(label: string, n: string, note = ''): string {
	return `<div class="figure"><span class="label">${esc(label)}</span><span class="n">${esc(n)}</span>${note ? `<span class="note">${esc(note)}</span>` : ''}</div>`;
}

export function overviewHtml(o: HtmlOverview, w: HtmlWords, linked: Set<string>): string {
	const total = o.rows.length;
	const concluded = o.rows.filter((r) => r.tone !== 'neutral' || r.finding).length;
	const resultTone = new Map(o.results.map((r) => [r.result, r.tone]));
	const order = (a: string, b: string) =>
		TONE_ORDER.indexOf(resultTone.get(a) ?? 'neutral') - TONE_ORDER.indexOf(resultTone.get(b) ?? 'neutral');
	const results = [...o.results].sort((a, b) => order(a.result, b.result));
	const bar = stacked(
		results.map((r) => ({ label: r.result, n: r.n, tone: r.tone })),
		'result',
		total,
		w.byResult
	);
	const sources = [...new Set(o.rows.map((r) => r.source))];
	const bySource = sources
		.map((src) => {
			const rows = o.rows.filter((r) => r.source === src);
			const segs = results.map((r) => ({
				label: r.result,
				n: rows.filter((x) => x.result === r.result).length,
				tone: r.tone
			}));
			return `<div class="src"><button type="button" class="chip" data-dim="source" data-value="${esc(src)}" aria-pressed="false">${esc(src)} <b>${rows.length}</b></button>${stacked(
				segs,
				'result',
				rows.length,
				`${src}: ${segs
					.filter((s) => s.n)
					.map((s) => `${s.label} ${s.n}`)
					.join(', ')}`
			)}</div>`;
		})
		.join('');
	const withFinding = o.rows.filter((r) => r.finding);
	const rank = (p: string) => (w.priorities.includes(p) ? w.priorities.indexOf(p) : w.priorities.length);
	const priorities = [...new Set(withFinding.map((r) => r.priority || w.noPriority))].sort(
		(a, b) => rank(a) - rank(b)
	);
	const maxP = Math.max(
		1,
		...priorities.map((p) => withFinding.filter((r) => (r.priority || w.noPriority) === p).length)
	);
	const byPriority = priorities
		.map((p) => {
			const n = withFinding.filter((r) => (r.priority || w.noPriority) === p).length;
			return `<div class="prio"><button type="button" class="chip" data-dim="priority" data-value="${esc(p)}" aria-pressed="false">${esc(p)} <b>${n}</b></button><span class="meter" aria-hidden="true"><span style="width:${((n / maxP) * 100).toFixed(1)}%"></span></span></div>`;
		})
		.join('');
	const link = (code: string) => (code && linked.has(code) ? `<a href="#${code}">${code}</a>` : esc(code));
	const rows = o.rows
		.map(
			(r) =>
				`<tr data-result="${esc(r.result)}" data-source="${esc(r.source)}" data-priority="${esc(r.finding ? r.priority || w.noPriority : '')}"><td>${link(r.id)}</td><td>${esc(r.requirement)}</td><td>${esc(r.source)}</td><td><span class="badge t-${r.tone}">${esc(r.result)}</span></td><td>${link(r.finding)}</td><td>${esc(r.priority)}</td></tr>`
		)
		.join('');
	return `<section class="overview" id="overview" aria-labelledby="overview-title">
<h2 id="overview-title">${esc(w.overview)}</h2>
<div class="verdict"><span class="label">${esc(w.verdict)}</span><p>${esc(o.verdict)}</p></div>
<div class="figures">${figure(w.figures.requirements, String(total))}${figure(w.figures.concluded, `${Math.round((concluded / Math.max(total, 1)) * 100)}%`, `${concluded} / ${total}`)}${figure(w.figures.findings, String(withFinding.length))}${figure(w.figures.nonconformities, String(o.rows.filter((r) => r.tone === 'danger').length))}</div>
<div class="cards">
<div class="card wide"><h3>${esc(w.byResult)}</h3>${bar}<div class="chips">${results.map((r) => chip('result', r.result, r.result, r.n, r.tone)).join('')}</div></div>
${sources.length > 1 ? `<div class="card"><h3>${esc(w.bySource)}</h3>${bySource}</div>` : ''}
${withFinding.length ? `<div class="card"><h3>${esc(w.byPriority)}</h3>${byPriority}</div>` : ''}
</div>
<div class="card wide"><div class="filterbar"><h3>${esc(w.requirements)}</h3><span id="showing" aria-live="polite">${esc(w.showing(total, total))}</span><button type="button" class="chip" id="show-all" hidden>${esc(w.showAll)}</button></div>
<div class="tbl"><table id="req-table"><thead><tr><th>ID</th><th>${esc(w.columns.requirement)}</th><th>${esc(w.columns.source)}</th><th>${esc(w.result)}</th><th>${esc(w.columns.finding)}</th><th>${esc(w.priorityLabel)}</th></tr></thead><tbody>${rows}</tbody></table></div></div>
</section>`;
}

const CSS = `
:root{--bg:#ffffff;--surface:#f6f7f9;--muted:#5b6270;--mark:#fff3bf;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#14161a;--surface:#1d2026;--ink:#e8eaee;--heading:#f2f3f5;--muted:#a3a9b4;--border:#353a43;--th-bg:#262a31;--th-ink:#e8eaee;--stripe:#1a1d22;--accent:#7fb0ff;--ok:#5fc98d;--info:#7fb0ff;--warn:#f0b44c;--danger:#ff8a80;--neutral:#9aa0ab;--mark:#4d4420}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 var(--body-font)}
h1,h2,h3{font-family:var(--heading-font);color:var(--heading)}
img.logo{display:block;max-width:220px;max-height:64px;margin:0 0 12px}
main{max-width:1080px;margin:0 auto;padding:24px 16px 64px}
h1{font-size:1.9rem;line-height:1.2;margin:.2em 0 .6em}h2{font-size:1.4rem;margin:2.2em 0 .6em;padding-top:.6em;border-top:1px solid var(--border)}h3{font-size:1.1rem;margin:1.6em 0 .5em}
a{color:var(--accent)}a:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
:target{background:var(--mark);scroll-margin-top:16px}h1,h2,h3,tr{scroll-margin-top:16px}
.tbl{overflow-x:auto;margin:.6em 0 1.2em}table{border-collapse:collapse;width:100%;font-size:.95rem}
th,td{border:1px solid var(--border);padding:6px 10px;text-align:left;vertical-align:top}th{background:var(--th-bg);color:var(--th-ink)}
tbody tr:nth-child(even){background:var(--stripe)}
.cited{display:block;margin-top:4px;color:var(--muted);font-size:.85rem}h2+.cited,h3+.cited{margin-top:-.3em;margin-bottom:.6em}
nav.toc{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px 16px;margin:1em 0}
nav.toc ol{margin:.3em 0 0;padding-left:1.2em;columns:2 260px}
.overview h2{border-top:0;margin-top:.4em}
.verdict{border-left:4px solid var(--accent);background:var(--surface);padding:12px 16px;border-radius:6px;margin-bottom:16px}.verdict p{margin:.2em 0 0;font-size:1.1rem}
.label{color:var(--muted);font-size:.85rem;text-transform:uppercase;letter-spacing:.04em}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;margin-bottom:16px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px 16px}.card.wide{grid-column:1/-1}.card h3{margin:.2em 0 .6em}
svg.bar{display:block;width:100%;height:28px;border-radius:6px;overflow:hidden;background:var(--border)}svg.bar rect{cursor:pointer}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.chip{display:inline-flex;align-items:center;gap:6px;min-height:44px;padding:0 12px;border:1px solid var(--border);border-radius:22px;background:var(--bg);color:var(--ink);font:inherit;font-size:.92rem;cursor:pointer}
.chip[aria-pressed=true]{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
.dot{width:12px;height:12px;border-radius:50%}
.src,.prio{display:grid;grid-template-columns:minmax(120px,40%) 1fr;gap:10px;align-items:center;margin:6px 0}.src svg.bar{height:18px}
.meter{display:block;height:14px;background:var(--border);border-radius:7px;overflow:hidden}.meter span{display:block;height:100%;background:var(--accent)}
.filterbar{display:flex;flex-wrap:wrap;align-items:center;gap:12px}.filterbar h3{margin:0}#showing{color:var(--muted)}
.badge{display:inline-block;padding:1px 8px;border-radius:10px;font-size:.85rem;border:1px solid currentColor;white-space:nowrap}
.t-ok{fill:var(--ok);background-color:var(--ok)}.t-info{fill:var(--info);background-color:var(--info)}.t-warn{fill:var(--warn);background-color:var(--warn)}.t-danger{fill:var(--danger);background-color:var(--danger)}.t-neutral{fill:var(--neutral);background-color:var(--neutral)}
.badge.t-ok{color:var(--ok);background:none}.badge.t-info{color:var(--info);background:none}.badge.t-warn{color:var(--warn);background:none}.badge.t-danger{color:var(--danger);background:none}.badge.t-neutral{color:var(--neutral);background:none}
.top{display:inline-block;margin-top:2em}
[hidden]{display:none!important}
td:first-child a,.cited a,td a[href^="#"]{white-space:nowrap}#req-table td:first-child{white-space:nowrap}
.kv td:first-child{width:30%;font-weight:600}.kv th:empty{width:0}
dl.meta{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:0 0 1em}dl.meta dt{color:var(--muted)}dl.meta dd{margin:0}
.figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:16px}
.figure{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:10px 14px;display:flex;flex-direction:column}.figure .n{font-size:1.8rem;font-weight:700;line-height:1.2}.figure .note{color:var(--muted);font-size:.85rem}
@media print{body{font-size:11pt}main{max-width:none;padding:0}nav.toc,.chip,#show-all,.top{display:none}.card,.verdict{break-inside:avoid}a{color:inherit;text-decoration:none}h2{break-before:page;border-top:0}.overview h2{break-before:auto}tr{break-inside:avoid}}
`;

const SCRIPT = `(()=>{const t=document.getElementById('req-table');if(!t)return;const rows=[...t.tBodies[0].rows];const all=document.getElementById('show-all');const out=document.getElementById('showing');const W=JSON.parse(document.getElementById('words').textContent);let f=null;function apply(){let n=0;for(const r of rows){const ok=!f||r.dataset[f.dim]===f.value;r.hidden=!ok;if(ok)n++}out.textContent=(f?W.filtered.replace('%s',f.value)+' · ':'')+W.showing.replace('%n',n).replace('%m',rows.length);all.hidden=!f;for(const c of document.querySelectorAll('.chip[data-dim]'))c.setAttribute('aria-pressed',String(!!f&&c.dataset.dim===f.dim&&c.dataset.value===f.value))}
function pick(dim,value){f=f&&f.dim===dim&&f.value===value?null:{dim,value};apply();if(f)t.closest('.card').scrollIntoView({block:'nearest'})}
document.addEventListener('click',e=>{const el=e.target.closest('[data-dim]');if(el)pick(el.dataset.dim,el.dataset.value)});all.addEventListener('click',()=>{f=null;apply()})})();`;

export function findingsReportHtml(input: {
	markdown: string;
	language: string;
	overview: HtmlOverview;
	words: HtmlWords;
	/** The instance's report style (#239); the app's own when not given. */
	style?: ReportStyle;
}): string {
	const st = input.style ?? DEFAULT_STYLE;
	const title = textOf(markdownToHtml(input.markdown.split('\n')[0] ?? ''));
	const linkedReport = linkReport(markdownToHtml(input.markdown), input.words.citedBy);
	const toc = linkedReport.toc;
	// Label and value tables (Finding details, Non-conformity, Auditee's response) read as such.
	const html = linkedReport.html.replace(
		/<table>(\s*<thead>\s*<tr>\s*<th>[^<]*<\/th>\s*<th><\/th>)/g,
		'<table class="kv">$1'
	);
	const linked = new Set([...html.matchAll(/ id="([A-Z]{1,5}-\d{1,4})"/g)].map((m) => m[1]!));
	// The title and the cover lines first, then the overview, the contents and the parts.
	const firstPart = html.indexOf('<h2');
	// The cover lines (**Engagement:** …) as a list of terms, not one paragraph.
	const cover = (firstPart >= 0 ? html.slice(0, firstPart) : html).replace(
		/<p>((?:<strong>[^<]*:<\/strong>[^\n]*\n?)+)<\/p>/,
		(_, lines: string) =>
			`<dl class="meta">${lines
				.trim()
				.split('\n')
				.map((l) => l.replace(/^<strong>([^<]*):<\/strong>\s*(.*)$/, '<dt>$1</dt><dd>$2</dd>'))
				.join('')}</dl>`
	);
	const rest = firstPart >= 0 ? html.slice(firstPart) : '';
	const w = input.words;
	const words = JSON.stringify({
		showing: w.showing(-1, -2).replace('-1', '%n').replace('-2', '%m'),
		filtered: w.filtered('%s')
	});
	const nav = `<nav class="toc" aria-label="${esc(w.contents)}"><strong>${esc(w.contents)}</strong><ol><li><a href="#overview">${esc(w.overview)}</a></li>${toc.map((x) => `<li><a href="#${x.id}">${esc(x.text)}</a></li>`).join('')}</ol></nav>`;
	return `<!doctype html>
<html lang="${esc(input.language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${esc(title)}</title>
<style>:root{${styleVars(st)}}${CSS}</style>
</head>
<body>
<main id="top">
${st.logo ? `<img class="logo" src="${esc(st.logo)}" alt="">` : ''}
${cover}
${overviewHtml(input.overview, w, linked)}
${nav}
${rest}
<a class="top" href="#top">${esc(w.top)}</a>
</main>
<script type="application/json" id="words">${words.replace(/</g, '\\u003c')}</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
