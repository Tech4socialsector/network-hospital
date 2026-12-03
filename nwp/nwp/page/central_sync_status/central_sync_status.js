frappe.pages['central-sync-status'].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: 'Central Sync Status',
		single_column: true,
	});

	new CentralSyncStatus(page);
};

const METHOD = 'nwp.nwp.page.central_sync_status.central_sync_status.';

// Short label used on this page -> the real doctype name.
const LABEL_TO_DOCTYPE = {
	Registration: 'Patient Registration',
	'Claim Form': 'Patient Claim Form',
	Budget: 'Network Hospital Budget',
	Disbursement: 'Budget Disbursement',
};
const TYPE_LABELS = Object.keys(LABEL_TO_DOCTYPE);

// Which field holds the organization on each synced doctype (the budget
// calls it organization_name). Used to open filtered Frappe list views.
const ORG_FIELD = {
	'Patient Registration': 'organization',
	'Patient Claim Form': 'organization',
	'Network Hospital Budget': 'organization_name',
	'Budget Disbursement': 'organization',
};

// Column widths shared by "Received by type" and the organization table so
// their columns line up: name, four record types, last column.
const ALIGNED_COLS = '<colgroup><col style="width:28%"><col style="width:15%"><col style="width:15%"><col style="width:13%"><col style="width:15%"><col style="width:14%"></colgroup>';

// Data quality checks (Claim Quality Flag) shown on the central page.
const QUALITY_METHOD = 'nwp.nwp.doctype.claim_quality_flag.claim_quality_flag.';
const QUALITY_CHECKS = [
	{ key: 'Too Many Subsidies', label: 'Same patient claimed too many times', question: 'More than 5 approved claims for one patient at the same hospital', icon: 'building', tone: 'danger' },
	{ key: 'Duplicate Invoice Number', label: 'Same bill used twice', question: 'One invoice number used on more than one claim', icon: 'list', tone: 'warn' },
	{ key: 'Same Patient Same Visit', label: 'Same visit claimed twice', question: 'Same patient, same visit date, more than one claim — and NWP pays, or the same bill amount repeats', icon: 'calendar', tone: 'warn' },
	{ key: 'Approved Missing Document', label: 'Approved without documents', question: 'Claim approved but the prescription or final bill is missing', icon: 'alert', tone: 'danger' },
]

// Flag statuses as stored -> as people read them.
const FLAG_STATUS = { Open: 'Needs checking', Resolved: 'Checked – fixed', Ignored: 'Checked – not an issue' };

function cint_js(value) {
	return parseInt(value, 10) || 0;
}

// An organization whose last report is older than this is flagged "Old".
const STALE_AFTER_MS = 2 * 24 * 60 * 60 * 1000;

// One fixed colour per record type and per status, used by every chart,
// bar and dot on the page, so the same thing is always the same colour.
const TYPE_COLORS = {
	Registration: '#2490ef',
	'Claim Form': '#1e40af',
	Budget: '#0ea5a4',
	Disbursement: '#d946ef',
};

// Pending is called "Waiting" everywhere a person reads it.
const STATUS_LABEL = {
	Sent: 'Sent',
	Pending: 'Waiting',
	Failed: 'Failed',
	Success: 'Success',
	'Partial Failure': 'Partial failure',
	ready: 'Ready to send',
	awaiting: 'Awaiting approval',
};

const ICONS = {
	alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5h.01"/>',
	clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
	check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.5"/>',
	calendar: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
	sync: '<path d="M20 11a8 8 0 0 0-14.3-4.9L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16M20 20v-4h-4"/>',
	building: '<path d="M4 20V8l8-4 8 4v12M9 20v-4h6v4M8.5 10h.01M12 10h.01M15.5 10h.01M8.5 13.5h.01M12 13.5h.01M15.5 13.5h.01"/>',
	inbox: '<path d="M4 13.5 6.2 5h11.6L20 13.5V19H4z"/><path d="M4 13.5h4.5l1.2 2.2h4.6l1.2-2.2H20"/>',
	trash: '<path d="M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13"/>',
	list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
	download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
};

function icon(name) {
	return `<svg class="css-icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

function esc(value) {
	return frappe.utils.escape_html(String(value == null ? '' : value));
}

// Counts in Indian grouping; "—" when there is no data (0 is a real value).
function fmt(value) {
	if (value === null || value === undefined || value === '') return '—';
	return Number(value).toLocaleString('en-IN');
}

// One date format everywhere on the page: "2 Dec 2026, 09:12".
function fmt_datetime(value) {
	return value ? moment(String(value)).format('D MMM YYYY, HH:mm') : '—';
}

// The server returns at most this many rows per record type in a list.
const MAX_LIST_ROWS = 2000;

// Compact form for KPI cards, e.g. "2 Dec, 09:12" (full value in the tooltip).
// Rupees in Indian grouping, e.g. "₹ 16,47,813"; "—" when there is no value.
function money(value) {
	if (value === null || value === undefined || value === '') return '—';
	return `₹ ${Math.round(Number(value)).toLocaleString('en-IN')}`;
}

function fmt_short(value) {
	return value ? moment(String(value)).format('D MMM, HH:mm') : '—';
}

// "2026-11" -> "Nov '26"
function month_label(key) {
	const [y, m] = key.split('-').map(Number);
	return `${new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'short' })} '${String(y).slice(2)}`;
}

// Opens the real record's form in a new tab.
function record_link(doctype, name) {
	if (!doctype) return esc(name);
	return `<a class="css-record" href="${frappe.utils.get_form_link(doctype, name)}" target="_blank" rel="noopener">${esc(name)}</a>`;
}

function status_tone(status) {
	if (status === 'Sent' || status === 'Success') return 'ok';
	if (status === 'Failed') return 'danger';
	if (status === 'awaiting') return 'info';
	return 'warn';
}

// Coloured pill with a dot and the word, so colour is never the only cue.
function status_text(status) {
	return `<span class="css-pill css-pill-${status_tone(status)}"><span class="css-dot"></span>${esc(STATUS_LABEL[status] || status)}</span>`;
}

function type_text(label) {
	return `<span class="css-type"><span class="css-swatch" style="background:${TYPE_COLORS[label] || '#98a2b3'}"></span>${esc(label)}</span>`;
}

// A number that opens its list, or a muted zero that doesn't.
function num_link(value, attrs, tone = '') {
	if (!value) return '<span class="css-zero">0</span>';
	return `<button type="button" class="css-num ${tone ? `css-num-${tone}` : ''}" ${attrs}>${fmt(value)}</button>`;
}

// A tinted, clickable count chip (green / amber / red) — or a muted zero.
function chip_link(value, attrs, tone) {
	if (!value) return '<span class="css-zero">0</span>';
	return `<button type="button" class="css-chip-btn css-tone-${tone}" ${attrs}>${fmt(value)}</button>`;
}

// Turns a raw technical sync error into a sentence a person can act on;
// "" when the error isn't one we recognise (the raw text is shown then).
function explain_error(text) {
	const t = String(text || '').toLowerCase();
	if (/no scheme supplied|invalid url|missingschema|invalid schema/.test(t))
		return 'The Central Site URL in Sync Settings is empty or incomplete — it must be the full address, starting with https://';
	if (/\b401\b|\b403\b|unauthori[sz]ed|forbidden|authenticationerror|invalid api|api key/.test(t))
		return "The central site rejected this site's API Key / Secret — check them in Sync Settings.";
	if (/timed out|timeout|connectionerror|connection refused|max retries|name or service not known|failed to resolve/.test(t))
		return 'This site could not reach the central site — it may be down, or the URL may be wrong.';
	if (/valid file attached|file attached/.test(t))
		return "Some records have an attachment field that doesn't hold a real file — open those records and re-attach the file.";
	return '';
}

// Spreadsheet apps run a cell starting with = + - @ as a formula; a
// leading quote keeps it plain text.
function csv_cell(value) {
	let text = String(value == null ? '' : value);
	if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
	return `"${text.replace(/"/g, '""')}"`;
}

function download_csv(filename, header, rows) {
	if (!rows.length) {
		frappe.msgprint(__('Nothing to export.'));
		return;
	}
	const csv = [header, ...rows].map((line) => line.map(csv_cell).join(',')).join('\n');
	const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
	const a = document.createElement('a');
	a.href = url;
	a.download = filename;
	a.click();
	URL.revokeObjectURL(url);
}

class CentralSyncStatus {
	constructor(page) {
		this.page = page;
		this.ensure_style();
		this.$root = $('<div class="css-page"></div>').appendTo(page.body);
		frappe.call({
			method: METHOD + 'get_page_context',
			callback: (r) => {
				this.ctx = r.message || {};
				this.is_central = !!this.ctx.is_central;
				if (this.is_central) this.build_central();
				else this.build_org();
			},
		});
	}

	// ---------- shared building blocks ----------

	fetch(method, args = {}, type = 'POST') {
		return frappe.xcall(METHOD + method, args, type);
	}

	// Top of the page: a one-line context strip (which site, auto-sync,
	// when loaded) and a status banner that says, in words, whether
	// anything needs doing and what to do about it.
	hero(badge, facts = []) {
		this.$hero = $(`
			<div class="css-context">
				<span class="css-pill css-pill-info">${icon('sync')}${esc(badge)}</span>
				${facts.map((f) => `<span class="css-context-fact">${f}</span>`).join('')}
				<span class="css-updated css-muted"></span>
			</div>`).appendTo(this.$root);
	}

	mark_updated() {
		this.$root.removeClass('css-refreshing');
		this.$hero.find('.css-updated').text(`Updated ${frappe.datetime.now_time().slice(0, 5)}`);
	}

	open_settings() {
		frappe.set_route('Form', 'Org Sync Settings');
	}

	is_daily() {
		return this.ctx.sync_frequency === 'Daily At A Specific Time' && !!this.ctx.sync_time;
	}

	// When the next automatic sync is due, as a moment (null if off/unknown).
	next_sync(last) {
		if (!this.ctx.sync_enabled) return null;
		if (this.is_daily()) {
			const [h, m] = this.ctx.sync_time.split(':').map(Number);
			const next = moment().hours(h).minutes(m).seconds(0);
			return next.isAfter(moment()) ? next : next.add(1, 'day');
		}
		const every = this.ctx.poll_interval_minutes;
		if (!every) return null;
		const next = last ? moment(String(last.run_at)).add(every, 'minutes') : moment();
		return next.isAfter(moment()) ? next : moment();
	}

	auto_sync_fact() {
		const c = this.ctx;
		if (!c.sync_enabled) return '<span class="css-text-warn">Automatic sync is off — records are not being sent</span>';
		const when = this.is_daily()
			? `daily at ${esc(c.sync_time)}`
			: c.poll_interval_minutes
			? `every ${esc(c.poll_interval_minutes)} minutes`
			: esc((c.sync_frequency || '').toLowerCase());
		return `Automatic sync: <strong>on</strong>${when ? `, ${when}` : ''}<span class="css-next-sync"></span>`;
	}

	render_next_sync(last) {
		const next = this.next_sync(last);
		this.$hero
			.find('.css-next-sync')
			.text(next ? ` · next run ${next.calendar(null, { sameDay: '[today at] HH:mm', nextDay: '[tomorrow at] HH:mm', sameElse: 'D MMM [at] HH:mm' })}` : '');
	}

	skeleton(lines = 4) {
		return `<div class="css-pad">${Array.from({ length: lines }, (_, i) => `<div class="css-skel" style="width:${92 - i * 11}%"></div>`).join('')}</div>`;
	}

	block(title, extra = '', $parent = this.$root, subtitle = '') {
		const $block = $(`
			<section class="css-block">
				<div class="css-block-head">
					<div class="css-block-titles">
						<h3>${esc(title)}</h3>
						<div class="css-block-sub css-muted">${esc(subtitle)}</div>
					</div>
					${extra}
				</div>
				<div class="css-block-body">${this.skeleton()}</div>
			</section>
		`).appendTo($parent);
		return { $block, $body: $block.find('.css-block-body'), $sub: $block.find('.css-block-sub') };
	}

	show_error($body, retry) {
		$body.html(`<div class="css-pad css-error">${icon('alert')}<span>Couldn't load this section.</span> <button type="button" class="btn btn-default btn-xs">Retry</button></div>`);
		$body.find('.btn').on('click', retry);
	}

	empty($body, message) {
		$body.html(`<div class="css-empty">${icon('inbox')}<div>${esc(message)}</div></div>`);
	}

	// KPI cards; each one with an action opens its list.
	render_stats($el, stats) {
		$el.css('--css-kpi-count', stats.length);
		$el.html(
			stats
				.map((s) => {
					const tag = s.action ? 'button type="button"' : 'div';
					const close = s.action ? 'button' : 'div';
					return `
				<${tag} class="css-kpi css-tone-${s.tone || 'neutral'} ${s.alert ? 'css-kpi-alert' : ''} ${s.action ? 'css-clickable' : ''}" data-stat="${s.key}"
					${s.action ? `aria-label="${esc(`View ${s.label}`)}"` : ''}>
					<div class="css-kpi-top">
						<span class="css-kpi-icon">${icon(s.icon)}</span>
						<span class="css-kpi-label">${esc(s.label)}</span>
					</div>
					<div class="css-kpi-value ${s.raw ? 'css-kpi-text' : ''}">${s.raw ? s.value : fmt(s.value)}</div>
					<div class="css-kpi-note">${esc(s.note || '')}${s.action ? '<span class="css-kpi-arrow" aria-hidden="true">→</span>' : ''}</div>
				</${close}>`;
				})
				.join('')
		);
		$el.find('.css-clickable').on('click', (e) => {
			const stat = stats.find((s) => s.key === $(e.currentTarget).data('stat'));
			if (stat && stat.action) stat.action();
		});
	}

	// Lists open in a Frappe dialog: search, 50 rows a page, Export CSV.
	// columns: [{label, value(row) -> text, html(row)? -> html, num?}]
	// Drill-down list in a popup. Toolbar at the top: search, a From / To
	// range (when a column has date(row)), how many are shown, and Export
	// CSV — which exports exactly the rows you see (search, dates, sort).
	// Click a column heading to sort; click again to reverse.
	open_list(title, rows, columns, note = '') {
		const PAGE = 50;
		const state = { query: '', page: 0, from: '', to: '', sort: null, dir: 1 };
		const date_col = columns.find((c) => c.date);
		const sort_key = (c, row) => (c.date ? String(c.date(row) || '') : String(c.value(row) ?? ''));
		const filtered = () => {
			const list = rows.filter((row) => {
				if (state.query && !columns.some((c) => String(c.value(row) || '').toLowerCase().includes(state.query))) return false;
				if (date_col && (state.from || state.to)) {
					const day = String(date_col.date(row) || '').slice(0, 10);
					if (!day || (state.from && day < state.from) || (state.to && day > state.to)) return false;
				}
				return true;
			});
			if (state.sort !== null) {
				const c = columns[state.sort];
				list.sort((x, y) => sort_key(c, x).localeCompare(sort_key(c, y), undefined, { numeric: true, sensitivity: 'base' }) * state.dir);
			}
			return list;
		};
		const export_csv = () =>
			download_csv(
				`${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${frappe.datetime.now_date()}.csv`,
				columns.map((c) => c.label),
				filtered().map((row) => columns.map((c) => c.value(row)))
			);
		const dialog = new frappe.ui.Dialog({
			title: `${title} (${fmt(rows.length)})`,
			size: 'extra-large',
			fields: [{ fieldtype: 'HTML', fieldname: 'list' }],
		});
		const $wrap = dialog.fields_dict.list.$wrapper;
		const render = () => {
			const list = filtered();
			const pages = Math.max(1, Math.ceil(list.length / PAGE));
			state.page = Math.min(state.page, pages - 1);
			const visible = list.slice(state.page * PAGE, (state.page + 1) * PAGE);
			const narrowed = list.length !== rows.length;
			$wrap.find('.css-list-count').html(
				list.length
					? `Showing <strong>${fmt(state.page * PAGE + 1)}–${fmt(state.page * PAGE + visible.length)}</strong> of <strong>${fmt(list.length)}</strong>${narrowed ? ` <span class="css-muted">(filtered from ${fmt(rows.length)})</span>` : ''}`
					: 'Nothing to show'
			);
			$wrap
				.find('.css-list-export')
				.prop('disabled', !list.length)
				.find('span')
				.text(narrowed ? `Export ${fmt(list.length)} rows` : `Export all ${fmt(list.length)}`);
			$wrap.find('.css-list-clear').toggle(!!(state.query || state.from || state.to || state.sort !== null));
			$wrap.find('.css-list-table').html(`
				<table class="css-table">
					<thead><tr>${columns
						.map((c, i) => {
							const on = state.sort === i;
							const arrow = on ? (state.dir === 1 ? '↑' : '↓') : '↕';
							return `<th class="${c.num ? 'css-r' : ''}"><button type="button" class="css-sort-th ${on ? 'on' : ''}" data-col="${i}" aria-label="${esc(`Sort by ${c.label}`)}">${esc(c.label)} <span aria-hidden="true">${arrow}</span></button></th>`;
						})
						.join('')}</tr></thead>
					<tbody>${
						visible.length
							? visible
									.map((row) => `<tr>${columns.map((c) => `<td class="${c.num ? 'css-r' : ''}">${c.html ? c.html(row) : esc(c.value(row))}</td>`).join('')}</tr>`)
									.join('')
							: `<tr><td colspan="${columns.length}" class="css-muted css-center css-pad">No records${state.query || state.from || state.to ? ' match your search / dates' : ''}.</td></tr>`
					}</tbody>
				</table>`);
			$wrap.find('.css-list-pager').html(
				pages > 1
					? `<button type="button" class="btn btn-default btn-xs" data-dir="-1" ${state.page === 0 ? 'disabled' : ''}>Previous</button>
						<span class="css-muted">Page ${fmt(state.page + 1)} of ${fmt(pages)}</span>
						<button type="button" class="btn btn-default btn-xs" data-dir="1" ${state.page >= pages - 1 ? 'disabled' : ''}>Next</button>`
					: ''
			);
		};
		$wrap.html(`
			<div class="css-page css-list">
				${note ? `<div class="css-note">${icon('alert')}<span>${esc(note)}</span></div>` : ''}
				<div class="css-list-toolbar">
					<input type="search" class="form-control css-list-search" placeholder="Search this list" aria-label="Search this list">
					${
						date_col
							? `<label class="css-date-filter">${esc(date_col.label)} from <input type="date" class="form-control css-date-from"></label>
							   <label class="css-date-filter">to <input type="date" class="form-control css-date-to"></label>`
							: ''
					}
					<button type="button" class="btn btn-default btn-sm css-list-clear">Clear</button>
					<button type="button" class="btn btn-primary btn-sm css-list-export">${icon('download')}<span>Export</span></button>
				</div>
				<div class="css-list-count"></div>
				<div class="css-list-table"></div>
				<div class="css-list-pager"></div>
			</div>`);
		$wrap.on('input', '.css-list-search', (e) => {
			state.query = e.target.value.trim().toLowerCase();
			state.page = 0;
			render();
		});
		$wrap.on('change', '.css-date-from, .css-date-to', () => {
			state.from = $wrap.find('.css-date-from').val() || '';
			state.to = $wrap.find('.css-date-to').val() || '';
			state.page = 0;
			render();
		});
		$wrap.on('click', '.css-sort-th', (e) => {
			const col = Number($(e.currentTarget).data('col'));
			if (state.sort === col) state.dir = -state.dir;
			else {
				state.sort = col;
				state.dir = 1;
			}
			state.page = 0;
			render();
		});
		$wrap.on('click', '.css-list-clear', () => {
			Object.assign(state, { query: '', from: '', to: '', sort: null, dir: 1, page: 0 });
			$wrap.find('.css-list-search, .css-date-from, .css-date-to').val('');
			render();
		});
		$wrap.on('click', '.css-list-export', export_csv);
		$wrap.on('click', '.css-list-pager .btn', (e) => {
			state.page += Number($(e.currentTarget).data('dir'));
			render();
		});
		render();
		dialog.show();
	}

	reason_list(title, rows, note = '') {
		const columns = [
			{ label: 'Record', value: (r) => r.record, html: (r) => record_link(r.doctype, r.record) },
			{ label: 'Type', value: (r) => r.type || '', html: (r) => type_text(r.type || '') },
			{ label: 'Status', value: (r) => STATUS_LABEL[r.waiting || r.status] || r.status, html: (r) => status_text(r.waiting || r.status) },
			{ label: 'Reason', value: (r) => r.reason || r.error || '', html: (r) => `<span class="css-reason-text">${esc(r.reason || r.error || '')}</span>` },
		];
		// A plain-language "what to do" column, only when we recognise at least one error.
		if (rows.some((r) => explain_error(r.reason || r.error))) {
			columns.push({ label: 'What to do', value: (r) => explain_error(r.reason || r.error), html: (r) => `<span class="css-fix">${esc(explain_error(r.reason || r.error))}</span>` });
		}
		this.open_list(title, rows, columns, note);
	}

	// Small info tile at the bottom of the page with a "View" button.
	footer_tile(icon_name, title, text, on_view, tone = 'neutral') {
		const $tile = $(`
			<div class="css-tile css-tone-${tone}">
				<span class="css-kpi-icon">${icon(icon_name)}</span>
				<div class="css-tile-text"><strong>${esc(title)}</strong><div class="css-muted">${text}</div></div>
				<button type="button" class="btn btn-default btn-sm">View</button>
			</div>`).appendTo(this.$footer);
		$tile.find('.btn').on('click', on_view);
	}

	// =====================================================================
	// Organization site: what this site has sent to central
	// =====================================================================

	build_org() {
		this.page.set_secondary_action(__('Refresh'), () => this.load_org());
		this.page.add_menu_item(__('Sync Settings'), () => this.open_settings());
		this.page.add_menu_item(__('Export Patient Rows (CSV)'), () => this.export_org('patient'));
		this.page.add_menu_item(__('Export Financial Rows (CSV)'), () => this.export_org('financial'));
		// No page-level filters here: every count on this page is all time,
		// and each record list has its own search and date range instead.

		this.hero('Organization site', [this.auto_sync_fact()]);
		this.$stats = $('<div class="css-kpis"></div>').appendTo(this.$root);
		// Most useful first: per-type progress, then what the runs did, then trends.
		this.types = this.block('Sync progress by record type');
		this.runs = this.block('Recent sync runs');
		this.$footer = $('<div class="css-footer"></div>').appendTo(this.$root);
		this.load_org();
	}

	load_org() {
		this.$root.addClass('css-refreshing');
		Promise.all([this.fetch('get_summary'), this.fetch('get_deletion_summary'), this.fetch('get_recent_runs')])
			.then(([summary, deletions, runs]) => {
				this.counts = (summary || {}).counts || {};
				this.deletions = deletions || {};
				this.recent_runs = runs || [];
				this.render_org_stats();
				this.render_org_types();
				this.render_runs();
				this.render_org_footer();
				this.mark_updated();
			})
			.catch(() => {
				this.$root.removeClass('css-refreshing');
				this.$stats.empty();
				this.show_error(this.types.$body, () => this.load_org());
			});
	}

	org_sum(key) {
		return TYPE_LABELS.reduce((s, l) => s + ((this.counts[l] || {})[key] || 0), 0);
	}

	render_org_stats() {
		const failed = this.org_sum('failed');
		const ready = this.org_sum('ready');
		const awaiting = this.org_sum('awaiting');
		const last = this.recent_runs[0];
		this.render_next_sync(last);
		this.render_stats(this.$stats, [
			{
				key: 'failed',
				label: 'Failed',
				icon: 'alert',
				value: failed,
				note: failed ? 'Needs fixing' : 'Nothing failing',
				tone: failed ? 'danger' : 'ok',
				alert: !!failed,
				action: failed ? () => this.open_org_status_all('Failed') : null,
			},
			{
				key: 'ready',
				label: 'Ready to send',
				icon: 'clock',
				value: ready,
				note: 'Goes at the next sync',
				tone: 'warn',
				action: ready ? () => this.open_org_status_all('Pending', 'ready') : null,
			},
			{
				key: 'awaiting',
				label: 'Awaiting approval',
				icon: 'list',
				value: awaiting,
				note: 'Sent once the claim is approved',
				tone: 'info',
				action: awaiting ? () => this.open_org_status_all('Pending', 'awaiting') : null,
			},
			{ key: 'sent', label: 'Sent to central', icon: 'check', value: this.org_sum('sent'), note: 'All time', tone: 'ok', action: () => this.open_sent(null) },
		]);
	}

	render_org_types() {
		const row = (label) => {
			const c = this.counts[label] || {};
			const attrs = (kind) => `data-kind="${kind}" data-label="${esc(label)}"`;
			return `
				<tr>
					<td>
						<div class="css-type-cell">
							<span class="css-type-icon" style="--css-type:${TYPE_COLORS[label]}">${esc(label.charAt(0))}</span>
							<div><div class="css-type-name">${esc(label)}</div><div class="css-type-sub">${esc(LABEL_TO_DOCTYPE[label])}</div></div>
						</div>
					</td>
					<td class="css-r css-total">${fmt(c.total)}</td>
					<td class="css-r">${chip_link(c.sent, attrs('sent'), 'ok')}</td>
					<td class="css-r">${chip_link(c.ready, attrs('ready'), 'warn')}</td>
					<td class="css-r">${chip_link(c.awaiting, attrs('awaiting'), 'info')}</td>
					<td class="css-r">${chip_link(c.failed, attrs('Failed'), 'danger')}</td>
				</tr>`;
		};
		const all = (key) => this.org_sum(key);
		this.types.$body.html(`
			<table class="css-table css-types-table">
				<colgroup><col style="width:28%"><col style="width:12%"><col style="width:12%"><col style="width:16%"><col style="width:18%"><col style="width:14%"></colgroup>
				<thead><tr><th>Record type</th><th class="css-r">Total</th><th class="css-r">Sent</th><th class="css-r">Ready to send</th><th class="css-r">Awaiting approval</th><th class="css-r">Failed</th></tr></thead>
				<tbody>${TYPE_LABELS.map(row).join('')}</tbody>
				<tfoot><tr>
					<td>All types</td>
					<td class="css-r">${fmt(all('total'))}</td>
					<td class="css-r">${fmt(all('sent'))}</td>
					<td class="css-r">${fmt(all('ready'))}</td>
					<td class="css-r">${fmt(all('awaiting'))}</td>
					<td class="css-r">${fmt(all('failed'))}</td>
				</tr></tfoot>
			</table>`);
		this.types.$body.find('.css-chip-btn').on('click', (e) => {
			const $btn = $(e.currentTarget);
			const label = $btn.data('label');
			const kind = $btn.data('kind');
			if (kind === 'sent') this.open_sent(label);
			else if (kind === 'Failed') this.open_org_status(label, 'Failed');
			else this.open_org_status(label, 'Pending', kind);
		});
	}

	// The runs table shows 5; "Show all" expands in place.
	render_runs() {
		const SHOWN = 5;
		const runs = this.recent_runs;
		if (!runs.length) {
			this.empty(this.runs.$body, 'No sync has run yet. The first run happens at the time set in Org Sync Settings.');
			return;
		}
		const visible = this.show_all_runs ? runs : runs.slice(0, SHOWN);
		this.runs.$body.html(`
			<table class="css-table">
				<thead><tr><th>When</th><th>Result</th><th class="css-r">Records sent</th><th class="css-r">Failed</th><th></th></tr></thead>
				<tbody>${visible
					.map((run, i) => {
						const parts = [
							['Registrations', run.registrations_pushed],
							['Claims', run.claims_pushed],
							['Budgets', run.budgets_pushed],
							['Disbursements', run.disbursements_pushed],
						];
						const sent = parts.reduce((s, p) => s + (p[1] || 0), 0);
						const breakdown = parts.filter((p) => p[1]).map((p) => `${p[0]}: ${fmt(p[1])}`).join(' · ');
						return `
					<tr class="css-row-link" data-index="${i}" tabindex="0">
						<td class="css-nowrap">${esc(fmt_datetime(run.run_at))}</td>
						<td>${status_text(run.status)}</td>
						<td class="css-r" title="${esc(breakdown)}">${sent ? fmt(sent) : '<span class="css-zero">0</span>'}</td>
						<td class="css-r">${run.failed_count ? `<span class="css-text-danger">${fmt(run.failed_count)}</span>` : '<span class="css-zero">0</span>'}</td>
						<td class="css-r css-muted css-nowrap">Details →</td>
					</tr>`;
					})
					.join('')}</tbody>
			</table>
			${
				runs.length > SHOWN
					? `<div class="css-more"><button type="button" class="btn btn-default btn-xs css-toggle-runs">${
							this.show_all_runs ? 'Show fewer' : `Show all ${runs.length} runs`
					  }</button></div>`
					: ''
			}`);
		this.runs.$body.find('.css-toggle-runs').on('click', () => {
			this.show_all_runs = !this.show_all_runs;
			this.render_runs();
		});
		this.runs.$body.find('.css-row-link').on('click keydown', (e) => {
			if (e.type === 'keydown' && e.key !== 'Enter') return;
			this.open_run(visible[$(e.currentTarget).data('index')]);
		});
	}

	// Every record a run handled: what it sent (and exactly when) and what
	// failed, with each failed record's reason and where it stands now.
	open_run(run) {
		this.fetch('get_run_records', { run: run.name }, 'GET').then((data) => {
			data = data || {};
			const failed = data.failed || [];
			const sent = data.sent || [];
			const rows = [...failed, ...sent];
			const notes = [
				`${fmt(sent.length)} sent, ${fmt(failed.length + (data.more_failed || 0))} failed.`,
				data.window_start
					? `Records sent after the previous run finished (${fmt_datetime(data.window_start)}) and up to this run (${fmt_datetime(data.run_at)}).`
					: `Records sent up to this run (${fmt_datetime(data.run_at)}) — this is the first logged run.`,
			];
			if (data.more_failed) notes.push(`${fmt(data.more_failed)} more records failed in this run — the run log names only the first 20. "Failed" on the main page lists them all.`);
			const columns = [
				{ label: 'Record', value: (r) => r.record, html: (r) => record_link(r.doctype, r.record) },
				{ label: 'Type', value: (r) => r.type, html: (r) => type_text(r.type) },
				{ label: 'In this run', value: (r) => STATUS_LABEL[r.status] || r.status, html: (r) => status_text(r.status) },
				{ label: 'Synced at', date: (r) => r.synced_at, value: (r) => (r.synced_at ? fmt_datetime(r.synced_at) : ''), html: (r) => (r.synced_at ? esc(fmt_datetime(r.synced_at)) : '<span class="css-zero">—</span>') },
			];
			if (failed.length) {
				columns.push(
					{ label: 'Now', value: (r) => r.now || '', html: (r) => (r.now ? `<span class="css-muted">${esc(r.now)}</span>` : '') },
					{ label: 'Reason', value: (r) => r.reason || '', html: (r) => `<span class="css-reason-text">${esc(explain_error(r.reason) || r.reason || '')}</span>` }
				);
			}
			this.open_list(
				`Sync run · ${fmt_short(run.run_at)} · ${STATUS_LABEL[run.status] || run.status}`,
				rows,
				columns,
				notes.join(' ')
			);
		});
	}

	render_org_footer() {
		const d = this.deletions;
		this.$footer.empty();
		this.footer_tile(
			'trash',
			'Deleted after sync',
			`${fmt(d.total)} in total · ${fmt(d.sent)} sent · ${fmt(d.pending)} waiting${d.failed ? ` · <span class="css-text-danger">${fmt(d.failed)} failed</span>` : ''}`,
			() => this.open_org_deletions(),
			'rose'
		);
		this.footer_tile('list', 'Fields shared with central', 'Exactly which fields leave this site', () => this.open_fields(), 'teal');
	}

	list_title(status, waiting) {
		if (status === 'Failed') return 'Failed';
		return waiting === 'awaiting' ? 'Awaiting approval' : waiting === 'ready' ? 'Ready to send' : 'Waiting to send';
	}

	open_org_status(label, status, waiting = '') {
		const doctype = LABEL_TO_DOCTYPE[label];
		this.fetch('get_pending_failed_detail', { reference_doctype: doctype, status, waiting }).then((rows) => {
			rows = rows || [];
			this.reason_list(
				`${label} · ${this.list_title(status, waiting)}`,
				rows.map((r) => ({ ...r, doctype, type: label })),
				rows.length >= MAX_LIST_ROWS ? `Showing the latest ${fmt(MAX_LIST_ROWS)} — the count on the page includes all of them.` : ''
			);
		});
	}

	// All four types in one list, so a headline number opens in one click.
	fetch_status_all(status, waiting = '') {
		this.list_capped = false;
		return Promise.all(
			TYPE_LABELS.map((label) =>
				this.fetch('get_pending_failed_detail', { reference_doctype: LABEL_TO_DOCTYPE[label], status, waiting }).then((rows) => {
					rows = rows || [];
					if (rows.length >= MAX_LIST_ROWS) this.list_capped = true;
					return rows.map((r) => ({ ...r, doctype: LABEL_TO_DOCTYPE[label], type: label }));
				})
			)
		).then((lists) => [].concat(...lists));
	}

	open_org_status_all(status, waiting = '') {
		this.fetch_status_all(status, waiting).then((rows) =>
			this.reason_list(
				this.list_title(status, waiting),
				rows,
				this.list_capped ? `Each record type shows its latest ${fmt(MAX_LIST_ROWS)} — the count on the page includes all of them.` : ''
			)
		);
	}

	open_sent(label) {
		this.fetch('get_status', { filters: { status: 'Sent', reference_doctype: label ? LABEL_TO_DOCTYPE[label] : '' } }).then((rows) =>
			this.open_list(
				`${label || 'All types'} · Sent to central`,
				rows || [],
				[
					{ label: 'Record', value: (r) => r.record, html: (r) => record_link(r.doctype, r.record) },
					{ label: 'Type', value: (r) => r.type, html: (r) => type_text(r.type) },
					{ label: 'Sent at', value: (r) => (r.pushed_at ? fmt_datetime(r.pushed_at) : ''), date: (r) => r.pushed_at },
				],
				(rows || []).length >= MAX_LIST_ROWS ? `Showing the latest ${fmt(MAX_LIST_ROWS)} per record type.` : ''
			)
		);
	}

	open_org_deletions() {
		this.fetch('get_deletions').then((rows) =>
			this.open_list('Deleted after sync', rows || [], [
				{ label: 'Record', value: (r) => r.record },
				{ label: 'Type', value: (r) => r.type, html: (r) => type_text(r.type) },
				{ label: 'Status', value: (r) => STATUS_LABEL[r.status] || r.status, html: (r) => status_text(r.status) },
				{ label: 'Deleted on', value: (r) => fmt_datetime(r.deleted_on), date: (r) => r.deleted_on },
				{ label: 'Deleted by', value: (r) => r.deleted_by || '' },
				{ label: 'Error', value: (r) => r.error || '' },
			])
		);
	}

	open_fields() {
		this.fetch('get_shared_fields').then((fields) => {
			fields = fields || {};
			const dialog = new frappe.ui.Dialog({
				title: __('Fields shared with central'),
				size: 'large',
				fields: [{ fieldtype: 'HTML', fieldname: 'fields' }],
			});
			dialog.fields_dict.fields.$wrapper.html(`
				<div class="css-page">
					${Object.keys(fields)
						.map(
							(key) => `
						<div class="css-field-group">
							<div class="css-field-title">${esc(key)} <span class="css-muted">(${fields[key].length})</span></div>
							<div class="css-chips">${fields[key].map((f) => `<span class="css-chip ${/Excluded/.test(key) ? 'css-chip-off' : ''}">${esc(f)}</span>`).join('')}</div>
						</div>`
						)
						.join('')}
					<div class="css-note">${icon('alert')}<span>Never shared: assessment answers, internal remarks, draft/unapproved claims.</span></div>
				</div>`);
			dialog.show();
		});
	}

	// Asks what to export (status, sent-date range) instead of reading
	// filters off the page, then downloads it.
	export_org(group) {
		const dialog = new frappe.ui.Dialog({
			title: group === 'patient' ? __('Export patient records') : __('Export financial records'),
			fields: [
				{ fieldname: 'status', label: __('Status'), fieldtype: 'Select', options: '\nSent\nPending\nFailed', description: __('Leave empty for all') },
				{ fieldname: 'from_date', label: __('Sent from'), fieldtype: 'Date' },
				{ fieldname: 'to_date', label: __('Sent to'), fieldtype: 'Date', description: __('A date range only includes records that have been sent') },
			],
			primary_action_label: __('Export CSV'),
			primary_action: (values) => {
				dialog.hide();
				this.fetch('get_status', { filters: { ...values, group } }).then((rows) =>
					download_csv(
						`central-sync-status-${group}-${frappe.datetime.now_date()}.csv`,
						['Record', 'Type', 'Status', 'Why', 'Sent At', 'Last Modified'],
						(rows || []).map((r) => [r.record, r.type, STATUS_LABEL[r.status] || r.status, r.reason || r.error || '', r.pushed_at || '', r.modified || ''])
					)
				);
			},
		});
		dialog.show();
	}

	// =====================================================================
	// Central site: what every partner organization has sent here
	// =====================================================================

	build_central() {
		this.page.set_secondary_action(__('Refresh'), () => this.load_central());
		this.page.add_menu_item(__('Sync Settings'), () => this.open_settings());
		this.page.add_menu_item(__('Export Received Records (CSV)'), () => this.export_central());
		this.organization_field = this.page.add_field({
			fieldname: 'organization',
			label: __('Organization'),
			fieldtype: 'Link',
			options: 'Organization Name',
			change: () => {
				this.load_orgs();
				this.load_quality();
			},
		});
		this.hospital_field = this.page.add_field({ fieldname: 'hospital', label: __('Hospital'), fieldtype: 'Link', options: 'Hospital With Organization' });
		this.from_date_field = this.page.add_field({ fieldname: 'from_date', label: __('Received From'), fieldtype: 'Date' });
		this.to_date_field = this.page.add_field({ fieldname: 'to_date', label: __('Received To'), fieldtype: 'Date' });

		// Two tabs: sync status (default) and data quality. The tab bar also
		// carries the "Updated" time (mark_updated looks in this.$hero).
		this.$tabs = $(`
			<div class="css-tabs" role="tablist">
				<button type="button" class="css-tab" role="tab" data-tab="sync">${icon('sync')}<span>Sync status</span></button>
				<button type="button" class="css-tab" role="tab" data-tab="quality">${icon('list')}<span>Data quality</span><span class="css-tab-count"></span></button>
				<span class="css-updated css-muted"></span>
			</div>`).appendTo(this.$root);
		this.$hero = this.$tabs;
		this.$tab_sync = $('<div class="css-tab-panel"></div>').appendTo(this.$root);
		this.$tab_quality = $('<div class="css-tab-panel"></div>').appendTo(this.$root);
		this.$tabs.find('.css-tab').on('click', (e) => this.show_tab($(e.currentTarget).data('tab')));

		// --- Sync status tab ---
		this.$stats = $('<div class="css-kpis"></div>').appendTo(this.$tab_sync);
		// Received by type first (small, all organizations together), then
		// the per-organization table below it.
		this.types = this.block('Received by type', '', this.$tab_sync);
		this.orgs = this.block('Partner organizations', '', this.$tab_sync);
		this.$footer = $('<div class="css-footer"></div>').appendTo(this.$tab_sync);

		// --- Data quality tab: kept deliberately simple. One answer at the
		// top (is anything suspicious?), four plain checks, one list.
		this.qf = { check: '', status: 'Open', page: 0, hospital: '', open: '' };
		this.quality = this.block('Is there any suspicious claim?', '', this.$tab_quality);
		this.flags_block = this.block('Hospitals with suspicious claims', '', this.$tab_quality);
		this.page.add_menu_item(__('Export Suspicious Claims (CSV)'), () => this.export_flags());
		this.page.add_menu_item(__('Run Data Quality Checks Again'), () => this.rerun_checks());

		this.org_query = '';
		this.show_tab('sync');
		this.load_central();
	}

	show_tab(tab) {
		this.active_tab = tab;
		this.$tabs.find('.css-tab').each((_, el) => {
			const on = $(el).data('tab') === tab;
			$(el).toggleClass('active', on).attr('aria-selected', on ? 'true' : 'false');
		});
		this.$tab_sync.toggle(tab === 'sync');
		this.$tab_quality.toggle(tab === 'quality');
	}

	central_filters(extra = {}) {
		return {
			organization: this.organization_field.get_value() || '',
			hospital: this.hospital_field.get_value() || '',
			from_date: this.from_date_field.get_value() || '',
			to_date: this.to_date_field.get_value() || '',
			...extra,
		};
	}

	load_central() {
		this.$root.addClass('css-refreshing');
		Promise.all([this.fetch('get_central_summary'), this.fetch('get_central_deletion_summary')])
			.then(([summary, deletions]) => {
				this.received = (summary || {}).counts || {};
				this.central_deletions = deletions || {};
				this.render_received_types();
				this.render_central_footer();
				this.render_central_stats();
				this.mark_updated();
			})
			.catch(() => {
				this.$root.removeClass('css-refreshing');
				this.show_error(this.types.$body, () => this.load_central());
			});
		this.load_orgs();
		this.load_quality();
	}

	load_orgs() {
		const organization = this.organization_field.get_value() || '';
		this.fetch('get_org_status_summary', { filters: { organization } })
			.then((rows) => {
				this.org_rows = rows || [];
				if (this.received) this.render_received_types();
				this.render_orgs();
				this.render_central_stats();
			})
			.catch(() => this.show_error(this.orgs.$body, () => this.load_orgs()));
	}

	// Data quality flags (Claim Quality Flag): counts per organization and
	// check, plus every flag for the in-page review table. System Managers only.
	load_quality() {
		const organization = this.organization_field.get_value() || undefined;
		Promise.all([frappe.xcall(QUALITY_METHOD + 'get_summary', { organization }), frappe.xcall(QUALITY_METHOD + 'get_flags', { organization })])
			.then(([summary, flags]) => {
				this.quality_rows = summary || [];
				this.flag_rows = flags || [];
				this.quality_denied = false;
				this.render_quality();
				this.render_flags();
				this.render_orgs();
			})
			.catch(() => {
				this.quality_rows = [];
				this.flag_rows = [];
				this.quality_denied = true;
				this.render_quality();
			});
	}

	quality_open(organization, check_type) {
		return (this.quality_rows || [])
			.filter((r) => (!organization || r.organization === organization) && (!check_type || r.check_type === check_type))
			.reduce((s, r) => s + cint_js(r.open_count), 0);
	}

	render_quality() {
		const $count = this.$tabs.find('.css-tab-count');
		if (this.quality_denied) {
			$count.text('');
			this.flags_block.$block.hide();
			this.empty(this.quality.$body, 'Only System Managers can see the data quality checks.');
			return;
		}
		const org = this.organization_field.get_value() || '';
		const total = this.quality_open(org, '');
		$count.text(fmt(total)).toggleClass('css-tab-count-zero', !total);
		this.flags_block.$block.show();
		const hospitals = new Set(
			(this.flag_rows || []).filter((r) => r.status === 'Open' && (!org || r.organization === org)).map((r) => r.hospital || r.organization)
		).size;
		const answer = total
			? `<div class="css-dq-answer css-dq-answer-warn">${icon('alert')}<div><strong>Yes — ${fmt(total)} claim${total === 1 ? '' : 's'} at ${fmt(hospitals)} hospital${hospitals === 1 ? '' : 's'} need${total === 1 ? 's' : ''} checking.</strong><span>Pick a hospital below to see its claims and mark what you found.</span></div></div>`
			: `<div class="css-dq-answer css-dq-answer-ok">${icon('check')}<div><strong>No — nothing suspicious found${org ? ` at ${esc(org)}` : ''}.</strong><span>All claims passed the four checks below.</span></div></div>`;
		this.quality.$body.html(`<div class="css-dq-wrap">
			${answer}
			<div class="css-dq-checks">${QUALITY_CHECKS.map((c) => {
				const open = this.quality_open(org, c.key);
				return `<button type="button" class="css-dq-check ${open ? 'has' : ''} ${this.qf.check === c.key ? 'active' : ''}" data-check="${esc(c.key)}" aria-pressed="${this.qf.check === c.key}">
					<span class="css-dq-check-label">${esc(c.label)}</span>
					<span class="css-dq-check-help">${esc(c.question)}</span>
					<span class="css-dq-check-value">${open ? `${fmt(open)} to check` : '✓ None'}</span>
				</button>`;
			}).join('')}</div></div>`);
		this.quality.$body.find('.css-dq-check').on('click', (e) => {
			const check = $(e.currentTarget).data('check');
			this.set_flag_filter({ check: this.qf.check === check ? '' : check });
		});
	}

	set_flag_filter(changes) {
		if ('hospital' in changes && !('open' in changes)) changes = { ...changes, open: '' };
		Object.assign(this.qf, changes, { page: 0 });
		this.render_quality();
		this.render_flags();
	}

	filtered_flags() {
		const q = this.qf;
		const org = this.organization_field.get_value() || '';
		return (this.flag_rows || []).filter(
			(r) =>
				(!q.check || r.check_type === q.check) &&
				(!q.status || r.status === q.status) &&
				(!org || r.organization === org) &&
				(!q.hospital || (r.hospital || r.organization) === q.hospital)
		);
	}

	// One hospital's claims, grouped by problem: one heading per check
	// (with its count); click a heading to open its claims. Only "Needs
	// checking" by default.
	render_flags() {
		if (this.quality_denied || !this.flags_block) return;
		if (!this.qf.hospital) return this.render_flag_hospitals();
		const PAGE = 25;
		const q = this.qf;
		const rows = this.filtered_flags();
		const check = QUALITY_CHECKS.find((c) => c.key === q.check);
		const reviewed = (this.flag_rows || []).filter((r) => r.status !== 'Open').length;
		this.flags_block.$block.find('h3').text(`Claims to check at ${q.hospital}${check ? ` — ${check.label}` : ''} (${fmt(rows.length)})`);
		const claims = (r) => {
			const list = (r.claims_involved || '').split(',').map((c) => c.trim()).filter(Boolean);
			return list.map((c) => record_link('Patient Claim Form', c)).join(', ');
		};
		const groups = QUALITY_CHECKS.map((c) => ({ ...c, rows: rows.filter((r) => r.check_type === c.key) })).filter((g) => g.rows.length);
		// Which group is open: the one picked from the cards above, the one
		// clicked here, or the only one there is.
		const open_key = q.check || q.open || (groups.length === 1 ? groups[0].key : '');
		const table = (g) => {
			const pages = Math.max(1, Math.ceil(g.rows.length / PAGE));
			q.page = Math.min(q.page, pages - 1);
			const visible = g.rows.slice(q.page * PAGE, (q.page + 1) * PAGE);
			return `<table class="css-table css-dq-table">
					<colgroup><col style="width:48%"><col style="width:28%"><col style="width:24%"></colgroup>
					<thead><tr><th>Details</th><th>Claim</th><th>Your decision</th></tr></thead>
					<tbody>${visible
						.map(
							(r) => `<tr>
						<td class="css-dq-sub">${esc(r.detail || '')}</td>
						<td class="css-dq-claims">${claims(r) || '—'}</td>
						<td><select class="form-control input-xs css-flag-set css-flag-${esc(String(r.status || '').toLowerCase())}" data-name="${esc(r.name)}" aria-label="Your decision">
							${['Open', 'Resolved', 'Ignored'].map((st) => `<option value="${st}" ${r.status === st ? 'selected' : ''}>${FLAG_STATUS[st]}</option>`).join('')}
						</select></td>
					</tr>`
						)
						.join('')}</tbody>
				</table>
				${
					pages > 1
						? `<div class="css-list-pager">
							<button type="button" class="btn btn-default btn-xs" data-dir="-1" ${q.page === 0 ? 'disabled' : ''}>Previous</button>
							<span class="css-muted">${fmt(q.page * PAGE + 1)}–${fmt(Math.min((q.page + 1) * PAGE, g.rows.length))} of ${fmt(g.rows.length)}</span>
							<button type="button" class="btn btn-default btn-xs" data-dir="1" ${q.page >= pages - 1 ? 'disabled' : ''}>Next</button>
						</div>`
						: ''
				}`;
		};
		this.flags_block.$body.html(`
			<div class="css-dq-bar">
				<button type="button" class="btn btn-default btn-xs css-dq-back">← All hospitals</button>
				${check ? `<button type="button" class="btn btn-default btn-xs css-dq-clear">Show all checks</button>` : ''}
				<label class="css-dq-toggle"><input type="checkbox" class="css-dq-show-reviewed" ${q.status ? '' : 'checked'}> Also show claims already checked (${fmt(reviewed)})</label>
			</div>
			${
				groups.length
					? groups
							.map((g) => {
								const is_open = g.key === open_key;
								return `<div class="css-dq-group ${is_open ? 'open' : ''}">
								<button type="button" class="css-dq-group-head" data-check="${esc(g.key)}" aria-expanded="${is_open}">
									<span class="css-dq-group-arrow" aria-hidden="true">${is_open ? '▾' : '▸'}</span>
									<span class="css-dq-group-text"><strong>${esc(g.label)}</strong><span class="css-muted">${esc(g.question)}</span></span>
									<span class="css-dq-group-count">${fmt(g.rows.length)}</span>
								</button>
								${is_open ? `<div class="css-dq-group-body">${table(g)}</div>` : ''}
							</div>`;
							})
							.join('')
					: `<div class="css-empty">${icon('check')}<div>${q.status ? 'Nothing left to check.' : 'No suspicious claims.'}</div></div>`
			}`);
		const $b = this.flags_block.$body;
		$b.find('.css-dq-clear').on('click', () => this.set_flag_filter({ check: '' }));
		$b.find('.css-dq-back').on('click', () => this.set_flag_filter({ hospital: '', open: '' }));
		$b.find('.css-dq-show-reviewed').on('change', (e) => this.set_flag_filter({ status: e.target.checked ? '' : 'Open' }));
		$b.find('.css-dq-group-head').on('click', (e) => {
			const key = $(e.currentTarget).data('check');
			if (q.check) return; // a card above picked this check; keep it open
			q.open = key === open_key ? 'none' : key;
			q.page = 0;
			this.render_flags();
		});
		$b.find('.css-list-pager .btn').on('click', (e) => {
			q.page += Number($(e.currentTarget).data('dir'));
			this.render_flags();
		});
		$b.find('.css-flag-set').on('change', (e) => this.set_flag_status($(e.currentTarget).data('name'), e.target.value));
	}

	// First view: one row per hospital with what was found there, biggest
	// first. The claims themselves show only after picking a hospital.
	render_flag_hospitals() {
		const q = this.qf;
		const groups = {};
		this.filtered_flags().forEach((r) => {
			const key = r.hospital || r.organization || '—';
			const g = (groups[key] = groups[key] || { key, organization: r.organization, total: 0, checks: {} });
			g.total += 1;
			g.checks[r.check_type] = (g.checks[r.check_type] || 0) + 1;
		});
		const list = Object.values(groups).sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
		const check = QUALITY_CHECKS.find((c) => c.key === q.check);
		const reviewed = (this.flag_rows || []).filter((r) => r.status !== 'Open').length;
		this.flags_block.$block.find('h3').text(`Hospitals with suspicious claims${check ? ` — ${check.label}` : ''} (${fmt(list.length)})`);
		const found = (g) =>
			QUALITY_CHECKS.filter((c) => g.checks[c.key])
				.map((c) => `<div class="css-dq-found"><strong>${fmt(g.checks[c.key])}</strong> ${esc(c.label.toLowerCase())}</div>`)
				.join('');
		this.flags_block.$body.html(`
			<div class="css-dq-bar">
				${check ? `<button type="button" class="btn btn-default btn-xs css-dq-clear">Show all checks</button>` : ''}
				<label class="css-dq-toggle"><input type="checkbox" class="css-dq-show-reviewed" ${q.status ? '' : 'checked'}> Also count claims already checked (${fmt(reviewed)})</label>
			</div>
			${
				list.length
					? `<table class="css-table css-dq-table">
						<colgroup><col style="width:34%"><col style="width:36%"><col style="width:14%"><col style="width:16%"></colgroup>
						<thead><tr><th>Hospital</th><th>What was found</th><th class="css-r">Claims</th><th></th></tr></thead>
						<tbody>${list
							.map(
								(g) => `<tr class="css-dq-hosp" data-key="${esc(g.key)}" tabindex="0">
							<td><div class="css-dq-org">${esc(g.key)}</div>${g.organization && g.organization !== g.key ? `<div class="css-muted css-dq-sub">${esc(g.organization)}</div>` : ''}</td>
							<td>${found(g)}</td>
							<td class="css-r"><span class="css-dq-total">${fmt(g.total)}</span></td>
							<td class="css-r"><button type="button" class="btn btn-primary btn-xs css-dq-open" data-key="${esc(g.key)}">Check claims →</button></td>
						</tr>`
							)
							.join('')}</tbody>
					</table>`
					: `<div class="css-empty">${icon('check')}<div>No hospital has suspicious claims${check ? ' for this check' : ''}.</div></div>`
			}`);
		const $b = this.flags_block.$body;
		$b.find('.css-dq-clear').on('click', () => this.set_flag_filter({ check: '' }));
		$b.find('.css-dq-show-reviewed').on('change', (e) => this.set_flag_filter({ status: e.target.checked ? '' : 'Open' }));
		$b.find('.css-dq-hosp').on('click keydown', (e) => {
			if (e.type === 'keydown' && e.key !== 'Enter') return;
			this.set_flag_filter({ hospital: String($(e.currentTarget).data('key')) });
			this.flags_block.$block.get(0).scrollIntoView({ behavior: 'smooth', block: 'start' });
		});
	}

	set_flag_status(name, status) {
		frappe.xcall(QUALITY_METHOD + 'set_flag_status', { name, status }).then(() => {
			const row = (this.flag_rows || []).find((r) => r.name === name);
			if (row) row.status = status;
			frappe.show_alert({ message: __('Marked as {0}', [FLAG_STATUS[status] || status]), indicator: status === 'Open' ? 'orange' : 'green' }, 3);
			// Recount from the server so the cards and tab badge stay exact.
			frappe.xcall(QUALITY_METHOD + 'get_summary', { organization: this.organization_field.get_value() || undefined }).then((summary) => {
				this.quality_rows = summary || [];
				this.render_quality();
				this.render_flags();
				this.render_orgs();
			});
		});
	}

	rerun_checks() {
		frappe.confirm(__('Run all data quality checks again now? It looks at every claim and may take a minute.'), () =>
			frappe
				.xcall(QUALITY_METHOD + 'recompute_all', {}, 'POST', { freeze: true, freeze_message: __('Checking claims…') })
				.then(() => {
					frappe.show_alert({ message: __('Checks re-run'), indicator: 'green' }, 4);
					this.load_quality();
				})
		);
	}

	export_flags() {
		const rows = this.filtered_flags();
		download_csv(
			`data-quality-flags-${frappe.datetime.now_date()}.csv`,
			['Organization', 'Hospital', 'Check', 'Detail', 'Claims', 'Flagged At', 'Status'],
			rows.map((r) => [r.organization, r.hospital, r.check_type, r.detail, r.claims_involved, r.flagged_at, r.status])
		);
	}

	// Popup list of open flags (used from the organization popup).
	open_quality_flags(organization, check_type) {
		const rows = (this.flag_rows || []).filter(
			(r) => r.status === 'Open' && (!organization || r.organization === organization) && (!check_type || r.check_type === check_type)
		);
		const meta = QUALITY_CHECKS.find((c) => c.key === check_type);
		this.open_list(
			`${organization ? `${organization} · ` : ''}${meta ? meta.label : 'Data quality'} · Open flags`,
			rows,
			[
				{ label: 'Hospital', value: (r) => r.hospital || '' },
				{ label: 'Check', value: (r) => (QUALITY_CHECKS.find((c) => c.key === r.check_type) || {}).label || r.check_type },
				{ label: 'Detail', value: (r) => r.detail || '', html: (r) => `<span class="css-reason-text">${esc(r.detail || '')}</span>` },
				{
					label: 'Claims',
					value: (r) => r.claims_involved || '',
					html: (r) =>
						(r.claims_involved || '')
							.split(',')
							.map((c) => c.trim())
							.filter(Boolean)
							.map((c) => record_link('Patient Claim Form', c))
							.join(', '),
				},
				{ label: 'Flagged at', value: (r) => fmt_datetime(r.flagged_at), date: (r) => r.flagged_at },
			],
			'To mark these resolved or ignored, use the Data quality tab.'
		);
	}

	org_groups() {
		const groups = {};
		(this.org_rows || []).forEach((row) => {
			const g = (groups[row.organization] = groups[row.organization] || {
				organization: row.organization,
				reported_at: row.reported_at,
				rows: [],
				total: 0,
				sent: 0,
				pending: 0,
				failed: 0,
				deleted: 0,
			});
			g.rows.push(row);
			['total', 'sent', 'pending', 'failed', 'deleted'].forEach((k) => (g[k] += row[k] || 0));
			if (row.reported_at > g.reported_at) g.reported_at = row.reported_at;
		});
		// Organizations with failures first, then by name.
		return Object.values(groups).sort((a, b) => (b.failed > 0) - (a.failed > 0) || a.organization.localeCompare(b.organization));
	}

	render_central_stats() {
		if (!this.org_rows || !this.received) return;
		const rows = this.org_matrix_rows();
		const attention = rows.filter((o) => o.g.failed).length;
		const failed = rows.reduce((n, o) => n + o.g.failed, 0);
		const waiting = rows.reduce((n, o) => n + o.g.pending, 0);
		const received = (key) => TYPE_LABELS.reduce((n, l) => n + ((this.received[l] || {})[key] || 0), 0);
		const show = (filter) => () => {
			this.org_filter = filter;
			this.org_page = 0;
			this.render_orgs();
			this.orgs.$block.get(0).scrollIntoView({ behavior: 'smooth', block: 'start' });
		};
		// Every problem card counts hospitals (the same cards listed below);
		// the line underneath says how many records that means. Clicking a
		// card shows just those hospitals.
		const waiting_orgs = rows.filter((o) => o.g.pending).length;
		const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`;
		this.render_stats(this.$stats, [
			{
				key: 'attention',
				label: 'Hospitals with failed records',
				icon: 'alert',
				value: attention,
				note: attention ? `${plural(failed, 'record', 'records')} could not be sent` : 'Nothing failed',
				tone: attention ? 'danger' : 'ok',
				action: attention ? show('attention') : null,
			},
			{
				key: 'waiting',
				label: 'Hospitals with records waiting',
				icon: 'sync',
				value: waiting_orgs,
				note: waiting ? `${plural(waiting, 'record', 'records')} not sent yet` : 'Nothing waiting',
				tone: waiting_orgs ? 'warn' : 'ok',
				action: waiting_orgs ? show('waiting') : null,
			},
			{
				key: 'received',
				label: 'Records received at central',
				icon: 'inbox',
				value: received('total'),
				note: `From ${plural(rows.length, 'hospital', 'hospitals')}`,
				tone: 'ok',
				action: () => this.open_received(null),
			},
		]);
	}

	is_stale(group) {
		return group.reported_at && Date.now() - frappe.datetime.str_to_obj(group.reported_at).getTime() > STALE_AFTER_MS;
	}

	// Organization × record type matrix. Built to stay usable with hundreds
	// or thousands of organizations: quick filters with counts, search,
	// problems sorted first, 25 rows per page. Each cell shows what has
	// reached central, and what is still waiting / failed at the
	// organization (as it last reported). Clicking a cell opens those
	// records; clicking a name opens the organization's full picture.
	org_matrix_rows() {
		return this.org_groups().map((g) => {
			const name = g.organization;
			const cells = {};
			TYPE_LABELS.forEach((label) => {
				const r = g.rows.find((x) => x.type === label);
				cells[label] = {
					row: r,
					received: r ? r.sent || 0 : 0,
					failed: r ? r.failed || 0 : 0,
					waiting: r ? r.pending || 0 : 0,
				};
			});
			return { g, name, cells, stale: !g.reported_at || this.is_stale(g) };
		});
	}

	org_filter_match(o, filter) {
		if (filter === 'attention') return o.g.failed > 0;
		if (filter === 'waiting') return o.g.pending > 0;
		if (filter === 'stale') return o.stale;
		if (filter === 'ok') return !o.g.failed && !o.g.pending && !o.stale;
		return true;
	}

	render_orgs() {
		if (!this.org_rows) return;
		const PAGE = 24; // 3 or 4 cards per row both divide evenly
		// The main view is just every hospital's name, A–Z, with search.
		// Sent / waiting / failed and everything else is in the popup that
		// opens when a hospital is clicked.
		// The summary cards above can narrow the list (failed, waiting, not
		// reporting); "Show all" goes back to every hospital.
		this.org_filter = this.org_filter || 'all';
		this.org_page = this.org_page || 0;
		const all = this.org_matrix_rows();
		const query = this.org_query;
		const FILTER_LABEL = { attention: 'Hospitals with failed records', waiting: 'Hospitals with records waiting', stale: 'Hospitals not reporting' };
		const list = all
			.filter((o) => this.org_filter_match(o, this.org_filter) && (!query || o.name.toLowerCase().includes(query)))
			.sort((a, b) => a.name.localeCompare(b.name));
		const pages = Math.max(1, Math.ceil(list.length / PAGE));
		this.org_page = Math.min(this.org_page, pages - 1);
		const visible = list.slice(this.org_page * PAGE, (this.org_page + 1) * PAGE);
		this.orgs.$block.find('h3').text(`Hospitals (${fmt(all.length)})`);

		this.orgs.$body.html(`
			<div class="css-matrix-wrap">
				<div class="css-org-toolbar">
					<input type="search" class="form-control css-org-find" placeholder="Find hospital" aria-label="Find hospital" value="${esc(this.org_query || '')}">
					<span class="css-muted css-org-hint">Click a hospital to see all its details.</span>
				</div>
				${
					this.org_filter !== 'all'
						? `<div class="css-showing">Showing: <strong>${esc(FILTER_LABEL[this.org_filter] || '')}</strong> (${fmt(list.length)}) · <button type="button" class="css-inline-link css-show-all">Show all ${fmt(all.length)}</button></div>`
						: ''
				}
				${
					list.length
						? `<div class="css-ocards">${visible
								.map((o) => {
									// Card shows only the hospital name; clicking it opens the
									// hospital's details.
									return `<button type="button" class="css-ocard" data-org="${esc(o.name)}" title="${esc(o.name)}">
										<span class="css-ocard-avatar" aria-hidden="true">${icon('building')}</span>
										<span class="css-ocard-name">${esc(o.name)}</span>
									</button>`;
								})
								.join('')}</div>
						${
							pages > 1
								? `<div class="css-list-pager">
									<button type="button" class="btn btn-default btn-xs" data-dir="-1" ${this.org_page === 0 ? 'disabled' : ''}>Previous</button>
									<span class="css-muted">${fmt(this.org_page * PAGE + 1)}–${fmt(Math.min((this.org_page + 1) * PAGE, list.length))} of ${fmt(list.length)}</span>
									<button type="button" class="btn btn-default btn-xs" data-dir="1" ${this.org_page >= pages - 1 ? 'disabled' : ''}>Next</button>
								</div>`
								: ''
						}`
						: `<div class="css-empty">${icon('building')}<div>${query ? 'No organization matches that name.' : 'No organization in this group.'}</div></div>`
				}
			</div>`);

		const $b = this.orgs.$body;
		$b.find('.css-seg').on('click', (e) => {
			this.org_filter = $(e.currentTarget).data('filter');
			this.org_page = 0;
			this.render_orgs();
		});
		$b.find('.css-org-find').on('input', (e) => {
			const pos = e.target.selectionStart;
			this.org_query = e.target.value.trim().toLowerCase();
			this.org_page = 0;
			this.render_orgs();
			const el = this.orgs.$body.find('.css-org-find').get(0);
			el.focus();
			el.setSelectionRange(pos, pos);
		});
		$b.find('.css-org-sort select').on('change', (e) => {
			this.org_sort = e.target.value;
			this.org_page = 0;
			this.render_orgs();
		});
		$b.find('.css-show-all').on('click', () => {
			this.org_filter = 'all';
			this.org_page = 0;
			this.render_orgs();
		});
		$b.find('.css-list-pager .btn').on('click', (e) => {
			this.org_page += Number($(e.currentTarget).data('dir'));
			this.render_orgs();
		});
		const find = (name) => all.find((o) => o.name === name);
		$b.find('.css-ocard').on('click', (e) => this.open_org_detail(find($(e.currentTarget).data('org')).g));
		$b.find('.css-org-link').on('click keydown', (e) => {
			if (e.type === 'keydown' && e.key !== 'Enter') return;
			this.open_org_detail(find($(e.currentTarget).data('org')).g);
		});
	}

	// Everything about one organization in one place: totals by type (each
	// number opens its records), why things are waiting/failed, and its
	// open data quality flags.
	open_org_detail(g) {
		this.fetch('get_org_amounts', { organization: g.organization }, 'GET')
			.catch(() => null)
			.then((amounts) => this.render_org_detail(g, amounts));
	}

	render_org_detail(g, amounts) {
		// Main amount per type, after deleting (what central holds now).
		const amount_of = (type) => {
			if (!amounts || !amounts[type]) return null;
			const after = amounts[type].after || {};
			return type === 'Claim Form' ? after.nwp : after.amount;
		};
		const dialog = new frappe.ui.Dialog({
			title: g.organization,
			size: 'extra-large',
			fields: [{ fieldtype: 'HTML', fieldname: 'body' }],
		});
		dialog.$wrapper.addClass('css-org-dialog'); // almost full screen width
		const attrs = (row, kind) =>
			`data-doctype="${esc(row.reference_doctype)}" data-label="${esc(row.type)}" data-kind="${kind}" data-total="${row.total}"`;
		// Every record type, always: a type the organization's site has not
		// reported still shows, so nothing central holds goes missing here.
		const rows = TYPE_LABELS.map((label) => {
			const r = g.rows.find((x) => x.type === label);
			const amount = label === 'Registration' ? '<span class="css-zero">—</span>' : esc(money(amount_of(label)));
			if (!r)
				return `
			<tr>
				<td>${type_text(label)}<div class="css-org-reason">Not reported by the organization</div></td>
				<td class="css-r css-zero">—</td><td class="css-r css-zero">—</td><td class="css-r css-zero">—</td>
				<td class="css-r css-zero">—</td><td class="css-r css-zero">—</td><td class="css-r css-zero">—</td>
				<td class="css-r css-money">${amount}</td>
			</tr>`;
			return `
			<tr>
				<td>${type_text(r.type)}${r.reason ? `<div class="css-org-reason">${esc(r.reason)}</div>` : ''}</td>
				<td class="css-r css-total">${fmt((r.total || 0) + (r.deleted || 0))}</td>
				<td class="css-r">${num_link(r.sent, attrs(r, 'records'), 'ok')}</td>
				<td class="css-r">${num_link(r.pending, attrs(r, 'Pending'), 'warn')}</td>
				<td class="css-r">${num_link(r.failed, attrs(r, 'Failed'), 'danger')}</td>
				<td class="css-r">${num_link(r.deleted, attrs(r, 'deleted'), 'danger')}</td>
				<td class="css-r">${num_link(r.total, attrs(r, 'records'))}</td>
				<td class="css-r css-money">${amount}</td>
			</tr>`;
		}).join('');
		const unknown = amounts ? Object.values(amounts).reduce((n, a) => n + (a.unknown || 0), 0) : 0;
		const money_row = (label, type, key) => {
			const a = (amounts || {})[type] || {};
			const get = (part) => (a[part] || {})[key];
			return `<tr>
				<td>${esc(label)}</td>
				<td class="css-r css-money">${esc(money(get('before')))}</td>
				<td class="css-r css-money ${get('deleted') ? 'css-text-danger' : 'css-muted'}">${get('deleted') ? '− ' + esc(money(get('deleted'))) : '—'}</td>
				<td class="css-r css-money">${esc(money(get('after')))}</td>
			</tr>`;
		};
		const amount_cards = amounts
			? `<h4 class="css-dialog-heading">Amounts <span class="css-muted">— before deleting, deleted, and what is left</span></h4>
			   <div class="css-list-table">
				<table class="css-table">
					<thead><tr><th>Amount</th><th class="css-r">Before deleting</th><th class="css-r">Deleted</th><th class="css-r">Left after deleting</th></tr></thead>
					<tbody>
						${money_row('Total bill (claims)', 'Claim Form', 'bill')}
						${money_row('NWP contribution (claims)', 'Claim Form', 'nwp')}
						${money_row('Budget', 'Budget', 'amount')}
						${money_row('Disbursed', 'Disbursement', 'amount')}
					</tbody>
				</table>
			   </div>
			   ${
					unknown
						? `<p class="css-muted css-dialog-foot">${fmt(unknown)} older deletion${unknown === 1 ? ' was' : 's were'} logged before amounts were saved, so ${unknown === 1 ? 'its' : 'their'} amount is not in "Deleted".</p>`
						: ''
				}`
			: '';
		const checks = this.quality_denied
			? ''
			: `<h4 class="css-dialog-heading">Data quality — open flags</h4>
			   <div class="css-quality-grid css-quality-compact">${QUALITY_CHECKS.map((c) => {
						const open = this.quality_open(g.organization, c.key);
						return `<button type="button" class="css-quality-card css-tone-${open ? c.tone : 'ok'}" data-check="${esc(c.key)}" ${open ? '' : 'disabled'}>
							<div class="css-quality-head"><span class="css-quality-label">${esc(c.label)}</span></div>
							<div class="css-quality-value">${fmt(open)}</div>
						</button>`;
					}).join('')}</div>`;
		dialog.fields_dict.body.$wrapper.html(`
			<div class="css-page">
				<div class="css-org-detail-meta">
					Last reported ${esc(fmt_datetime(g.reported_at))}${this.is_stale(g) ? ' <span class="css-pill css-pill-warn">Old — no report for over 2 days</span>' : ''}
				</div>
				<div class="css-org-stats css-org-stats-wide">
					${[
						['Total on their site', g.total + g.deleted, 'before'],
						['Shared with central', g.sent],
						['Waiting', g.pending],
						['Failed', g.failed],
						['Deleted', g.deleted, 'deleted'],
						['Left after deleting', g.total, 'after'],
					]
						.map(([l, v, part]) => {
							// Money under the count: claims' total bill and NWP contribution.
							const claim = part && amounts ? (amounts['Claim Form'] || {})[part] || {} : null;
							const money_lines = claim
								? `<div class="css-org-stat-money"><span>Bill</span> ${esc(money(claim.bill))}</div>
								   <div class="css-org-stat-money"><span>NWP</span> ${esc(money(claim.nwp))}</div>`
								: '';
							// Deleted box opens the deletion list (shows who deleted each record).
							if (part === 'deleted' && v > 0) {
								return `<button type="button" class="css-org-stat css-who-open" title="See who deleted"><div class="css-org-stat-label">${l} ↗</div><div class="css-org-stat-value">${fmt(v)}</div>${money_lines}</button>`;
							}
							return `<div class="css-org-stat"><div class="css-org-stat-label">${l}</div><div class="css-org-stat-value">${fmt(v)}</div>${money_lines}</div>`;
						})
						.join('')}
				</div>
				<h4 class="css-dialog-heading">By record type <span class="css-muted">— click a number to see the records</span></h4>
				<div class="css-list-table">
					<table class="css-table">
						<thead><tr><th>Type</th><th class="css-r">Total on their site</th><th class="css-r">Shared</th><th class="css-r">Waiting</th><th class="css-r">Failed</th><th class="css-r">Deleted</th><th class="css-r">Left after deleting</th><th class="css-r">Amount left</th></tr></thead>
						<tbody>${rows}</tbody>
					</table>
				</div>
				${amount_cards}
				${checks}
				<p class="css-muted css-dialog-foot">Amount left: NWP contribution for claims, total budget for budgets, disbursed amount for disbursements.</p>
			</div>`);
		const $w = dialog.fields_dict.body.$wrapper;
		$w.find('.css-num').on('click', (e) => {
			const $btn = $(e.currentTarget);
			this.open_frappe_list(g.organization, $btn.data('doctype'), $btn.data('kind'));
		});
		$w.find('.css-who-open').on('click', () => this.open_frappe_list(g.organization, '', 'deleted-all'));
		$w.find('.css-quality-card').on('click', (e) => {
			const query = `organization=${encodeURIComponent(g.organization)}&check_type=${encodeURIComponent($(e.currentTarget).data('check'))}&status=Open`;
			window.open(`/app/claim-quality-flag?${query}`, '_blank', 'noopener');
		});
		dialog.show();
	}

	// Opens Frappe's own list view in a new tab, filtered to this
	// organization: the records themselves, the deletion log, or the
	// waiting / failed details the organization reported (with reasons).
	open_frappe_list(organization, doctype, kind) {
		let target = doctype;
		let filters = { [ORG_FIELD[doctype] || 'organization']: organization };
		if (kind === 'deleted-all') {
			target = 'Central Sync Deletion Log';
			filters = { organization };
		} else if (kind === 'deleted') {
			target = 'Central Sync Deletion Log';
			filters = { organization, reference_doctype: doctype };
		} else if (kind === 'Pending' || kind === 'Failed') {
			target = 'Org Sync Status Detail';
			filters = { organization, reference_doctype: doctype, status: kind };
		}
		const query = Object.entries(filters)
			.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
			.join('&');
		window.open(`/app/${frappe.router.slug(target)}?${query}`, '_blank', 'noopener');
	}

	// One row per record type, laid out like "Sync progress by record type"
	// on the organization page: what central has received, and — added up
	// from every organization's own report — what is still waiting, failed
	// or was deleted after reaching central.
	render_received_types() {
		const sum_reported = (label, key) =>
			(this.org_rows || []).filter((r) => r.type === label).reduce((n, r) => n + (r[key] || 0), 0);
		const value = (label, key) => (key === 'received' ? (this.received[label] || {}).total || 0 : sum_reported(label, key));
		const total = (key) => TYPE_LABELS.reduce((n, l) => n + value(l, key), 0);
		const plain = (v, tone) => (v ? `<span class="${tone ? `css-text-${tone}` : ''}">${fmt(v)}</span>` : '<span class="css-zero">0</span>');
		const row = (label) => `
			<tr>
				<td>
					<div class="css-type-cell">
						<span class="css-type-icon" style="--css-type:${TYPE_COLORS[label]}">${esc(label.charAt(0))}</span>
						<div><div class="css-type-name">${esc(label)}</div><div class="css-type-sub">${esc(LABEL_TO_DOCTYPE[label])}</div></div>
					</div>
				</td>
				<td class="css-r">${chip_link(value(label, 'received'), `data-label="${esc(label)}"`, 'ok')}</td>
				<td class="css-r">${plain(value(label, 'pending'), 'amber')}</td>
				<td class="css-r">${plain(value(label, 'failed'), 'danger')}</td>
				<td class="css-r">${plain(value(label, 'deleted'))}</td>
			</tr>`;
		this.types.$body.html(`
			<table class="css-table css-types-table">
				<colgroup><col style="width:32%"><col style="width:17%"><col style="width:17%"><col style="width:17%"><col style="width:17%"></colgroup>
				<thead><tr><th>Record type</th><th class="css-r">Received at central</th><th class="css-r">Waiting at organizations</th><th class="css-r">Failed at organizations</th><th class="css-r">Deleted</th></tr></thead>
				<tbody>${TYPE_LABELS.map(row).join('')}</tbody>
				<tfoot><tr>
					<td>All types</td>
					<td class="css-r">${fmt(total('received'))}</td>
					<td class="css-r">${fmt(total('pending'))}</td>
					<td class="css-r">${fmt(total('failed'))}</td>
					<td class="css-r">${fmt(total('deleted'))}</td>
				</tr></tfoot>
			</table>`);
		this.types.$body.find('.css-chip-btn').on('click', (e) => this.open_received($(e.currentTarget).data('label')));
	}

	render_central_footer() {
		const d = this.central_deletions;
		this.$footer.empty();
		this.footer_tile(
			'trash',
			'Deletions received',
			`${fmt(d.total)} in total · ${fmt(d.this_month)} this month · removed on request of an organization`,
			() => this.open_central_deletions(this.organization_field.get_value() || '', '', 'All types'),
			'rose'
		);
	}

	received_columns() {
		return [
			{ label: 'Record', value: (r) => r.record, html: (r) => record_link(r.doctype, r.record) },
			{ label: 'Type', value: (r) => r.type, html: (r) => type_text(r.type) },
			{ label: 'Organization', value: (r) => r.organization || '' },
			{ label: 'Hospital', value: (r) => r.hospital || '' },
			{ label: 'Received At', value: (r) => fmt_datetime(r.received_at) },
		];
	}

	open_received(label) {
		const filters = this.central_filters({ reference_doctype: label ? LABEL_TO_DOCTYPE[label] : '' });
		this.fetch('get_central_records', { filters }).then((rows) =>
			this.open_list(`${label || 'All types'} · Received`, rows || [], this.received_columns())
		);
	}

	// Central only holds what has reached it, so a Total click lists the
	// received records and says when the organization reports more.
	open_org_records(organization, doctype, label, total) {
		this.fetch('get_central_records', { filters: { organization, reference_doctype: doctype } }).then((rows) => {
			rows = rows || [];
			const note =
				total && rows.length < total
					? `${organization} reports ${fmt(total)} in total — only the ${fmt(rows.length)} that have reached central can be listed.`
					: '';
			this.open_list(`${organization} · ${label} · Received`, rows, this.received_columns(), note);
		});
	}

	open_org_report(organization, doctype, label, status) {
		this.fetch('get_org_status_detail', { organization, reference_doctype: doctype, status }).then((rows) =>
			this.reason_list(
				`${organization} · ${label} · ${STATUS_LABEL[status]}`,
				(rows || []).map((r) => ({ ...r, type: label }))
			)
		);
	}

	open_central_deletions(organization, doctype, label) {
		this.fetch('get_central_deletions', { filters: { organization, reference_doctype: doctype } }).then((rows) =>
			this.open_list(`${organization || 'All organizations'} · ${label} · Deleted`, rows || [], [
				{ label: 'Record', value: (r) => r.record },
				{ label: 'Type', value: (r) => r.type, html: (r) => type_text(r.type) },
				{ label: 'Organization', value: (r) => r.organization || '' },
				{ label: 'Deleted at', value: (r) => fmt_datetime(r.deleted_at), date: (r) => r.deleted_at },
				{ label: 'Deleted by', value: (r) => r.deleted_by || '', html: (r) => (r.deleted_by ? esc(r.deleted_by) : '<span class="css-muted">Not reported</span>') },
			])
		);
	}

	export_central() {
		this.fetch('get_central_records', { filters: this.central_filters() }).then((rows) =>
			download_csv(
				`central-received-${frappe.datetime.now_date()}.csv`,
				['Record', 'Type', 'Organization', 'Hospital', 'Received At'],
				(rows || []).map((r) => [r.record, r.type, r.organization || '', r.hospital || '', r.received_at || ''])
			)
		);
	}

	// ---------- styles: Frappe's own tokens, so it matches Desk and dark mode ----------

	ensure_style() {
		if (document.getElementById('css-sync-style-v2')) return;
		const style = document.createElement('style');
		style.id = 'css-sync-style-v2';
		style.textContent = `
.css-page{color:var(--text-color);font-size:13px;padding-bottom:24px;}
.css-page *{box-sizing:border-box;}
.css-page .css-r{text-align:right;font-variant-numeric:tabular-nums;}
.css-page .css-center{text-align:center;}
.css-page .css-nowrap{white-space:nowrap;}
.css-page .css-muted{color:var(--text-muted);}
.css-page .css-pad{padding:16px 20px;}
.css-page .css-text-danger{color:var(--text-on-red);font-weight:600;}
.css-page .css-text-warn{color:var(--text-on-orange);font-weight:600;}
.css-icon{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;flex:none;}
.css-refreshing .css-kpis,.css-refreshing .css-block-body,.css-refreshing .css-footer{opacity:.55;transition:opacity .15s;}
.css-tabs{display:flex;gap:6px;padding:6px;margin:0 0 16px;background:var(--card-bg);border:1px solid var(--border-color);border-radius:var(--border-radius-lg,12px);}
.css-tab{display:inline-flex;align-items:center;gap:8px;background:none;border:1px solid transparent;border-radius:9px;padding:8px 16px;font:inherit;font-size:14px;font-weight:600;color:var(--text-muted);cursor:pointer;}
.css-tab:hover{color:var(--text-color);background:var(--subtle-fg,var(--bg-light-gray));}
.css-tab.active{color:var(--text-on-blue);background:var(--bg-blue);border-color:color-mix(in srgb,#2490ef 35%,var(--border-color));font-weight:700;}
.css-tabs .css-updated{padding-right:8px;}
.css-tab:focus-visible{outline:2px solid #2490ef;outline-offset:2px;border-radius:6px;}
.css-tab-count{font-size:11.5px;font-weight:700;padding:1px 8px;border-radius:999px;background:var(--bg-orange);color:var(--text-on-orange);}
.css-tab-count:empty{display:none;}
.css-tab-count.css-tab-count-zero{background:var(--bg-green);color:var(--text-on-green);}
.css-quality-intro{display:flex;align-items:center;justify-content:space-between;gap:12px 20px;flex-wrap:wrap;padding:14px 18px;margin-bottom:16px;border:1px solid color-mix(in srgb,#2490ef 30%,var(--border-color));border-radius:var(--border-radius-lg,12px);background:var(--card-bg);}
.css-quality-intro .css-muted{font-size:12.5px;margin-top:2px;line-height:1.5;}
.css-quality-intro-title{font-weight:600;}
.css-quality-cta{font-size:12px;font-weight:600;margin-top:10px;color:var(--css-ink);}
.css-tone-ok .css-quality-cta{color:var(--text-muted);}
.css-quality-table td{padding-top:12px;padding-bottom:12px;}
.css-tabs{align-items:center;}
.css-quality-card.active{background:color-mix(in srgb,var(--css-accent) 10%,var(--card-bg));box-shadow:inset 0 0 0 1px var(--css-accent);}
.css-quality-unit{font-size:12px;font-weight:600;color:var(--text-muted);}
.css-flag-tools{display:flex;gap:8px;flex-wrap:wrap;align-items:center;}
.css-flag-tools .css-flag-search{width:240px;}
.css-flag-tools .css-flag-status{width:130px;}
.css-filter-chips{display:flex;gap:8px;flex-wrap:wrap;padding:12px 20px 0;}
.css-filter-chip{display:inline-flex;align-items:center;gap:6px;padding:3px 6px 3px 10px;border-radius:999px;background:var(--bg-blue);color:var(--text-on-blue);font-size:12px;font-weight:600;}
.css-filter-chip button{background:none;border:none;padding:0 4px;font-size:14px;line-height:1;color:inherit;cursor:pointer;}
.css-flag-set{width:112px;font-weight:600;}
.css-flag-open{color:var(--text-on-orange);}
.css-flag-resolved{color:var(--text-on-green);}
.css-flag-ignored{color:var(--text-muted);}
.css-org-stats.css-org-stats-money{grid-template-columns:repeat(4,minmax(0,1fr));margin:0 0 6px;}
.css-money{white-space:nowrap;font-weight:600;}
@media (max-width:640px){.css-org-stats.css-org-stats-money{grid-template-columns:repeat(2,minmax(0,1fr));}.css-flag-tools .css-flag-search{width:100%;}}
.css-matrix-wrap{padding:0;}
.css-matrix-wrap .css-matrix-filters{padding:14px 16px 0;}
.css-matrix-wrap .css-matrix-help{padding:12px 16px 0;margin-top:0;}
.css-segmented{display:inline-flex;margin:14px 16px 0;padding:3px;border-radius:10px;background:var(--subtle-fg,var(--bg-light-gray));border:1px solid var(--border-color);}
.css-seg{border:none;background:none;padding:5px 14px;border-radius:8px;font:inherit;font-size:12.5px;font-weight:600;color:var(--text-muted);cursor:pointer;}
.css-seg span{font-variant-numeric:tabular-nums;margin-left:4px;color:var(--text-color);}
.css-seg:hover{color:var(--text-color);}
.css-seg.active{background:var(--bg-blue);color:var(--text-on-blue);box-shadow:inset 0 0 0 1px color-mix(in srgb,#2490ef 35%,transparent);}
.css-seg.active span{color:var(--text-on-blue);}
.css-seg[data-filter=attention].active span{color:var(--text-on-red);}
.css-seg[data-filter=waiting].active span{color:#b7791f;}
.css-showing{margin:12px 16px 0;padding:8px 12px;border-radius:8px;background:var(--bg-blue);color:var(--text-on-blue);font-size:12.5px;}
.css-showing .css-inline-link{color:var(--text-on-blue);}
.css-matrix-wrap .css-list-pager{padding-bottom:14px;}
.css-matrix-filters{display:flex;gap:8px;flex-wrap:wrap;}
.css-matrix-filter{display:inline-flex;align-items:center;gap:6px;padding:5px 12px;border-radius:999px;border:1px solid var(--border-color);background:var(--card-bg);font:inherit;font-size:12.5px;font-weight:600;color:var(--text-muted);cursor:pointer;}
.css-matrix-filter span{font-variant-numeric:tabular-nums;color:var(--text-color);}
.css-matrix-filter:hover{color:var(--text-color);}
.css-matrix-filter.active{background:var(--bg-blue);border-color:color-mix(in srgb,#2490ef 40%,var(--border-color));color:var(--text-on-blue);}
.css-matrix-filter.active span{color:var(--text-on-blue);}
.css-quality-status{margin:0 0 14px;}
.css-quality-card .css-quality-caption{margin-top:8px;}
.css-matrix-help{font-size:12px;margin:10px 0 12px;}
.css-matrix-scroll{overflow-x:auto;max-height:70vh;overflow-y:auto;border-top:1px solid var(--border-color);}
.css-matrix thead th{position:sticky;top:0;z-index:1;}
.css-org-link{background:none;border:none;padding:0;font:inherit;font-weight:600;color:var(--text-color);text-align:left;cursor:pointer;}
.css-org-link:hover{text-decoration:underline;text-underline-offset:3px;}
.css-cell{display:flex;flex-direction:column;align-items:flex-end;width:100%;padding:5px 10px;line-height:1.3;border-radius:8px;border:none;font:inherit;cursor:pointer;text-align:right;}
.css-cell-main{font-size:14px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--text-color);}
.css-cell-sub{font-size:11.5px;color:var(--text-muted);}
.css-cell-ok{background:none;}
.css-cell-wait{background:none;}
.css-cell-wait .css-cell-sub{color:#b7791f;font-weight:600;}
.css-cell-danger{background:none;}
.css-cell-danger .css-cell-sub{color:var(--text-on-red);font-weight:700;}
.css-cell:hover .css-cell-main{text-decoration:underline;text-underline-offset:3px;}
.css-cell:focus-visible{outline:2px solid #2490ef;outline-offset:1px;}
.css-aligned{table-layout:fixed;}
.css-table.css-aligned th,.css-table.css-aligned td{padding:10px 16px;}
.css-table.css-matrix td{padding:5px 8px;}
.css-table.css-matrix td:first-child,.css-table.css-matrix th:first-child{padding-left:16px;}
.css-table.css-matrix td:last-child{padding-right:16px;}
.css-row-label{color:var(--text-muted);}
.css-strong{font-weight:700;}
.css-page .css-text-amber{color:#b7791f;font-weight:600;}
.css-cell-empty{text-align:right;color:var(--text-muted);}
.css-org-table{table-layout:fixed;}
.css-dq-wrap{padding:16px;}
.css-dq-table .css-flag-set{width:100%;max-width:220px;font-size:13px;}
.css-dq-answer{display:flex;align-items:flex-start;gap:12px;padding:14px 16px;border-radius:10px;margin-bottom:16px;border:1px solid;}
.css-dq-answer .css-icon{flex:none;width:22px;height:22px;margin-top:1px;}
.css-dq-answer strong{display:block;font-size:15px;}
.css-dq-answer span{display:block;font-size:13px;color:var(--text-muted);margin-top:2px;}
.css-dq-answer-warn{background:#fff8f1;border-color:#f6d9b8;color:#9a4b0a;}
.css-dq-answer-ok{background:#f2fbf5;border-color:#c6e9d2;color:#237032;}
.css-dq-checks{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:12px;}
.css-dq-check{display:flex;flex-direction:column;gap:6px;padding:14px 16px;background:var(--card-bg);border:1px solid var(--border-color);border-radius:10px;font:inherit;color:var(--text-color);text-align:left;cursor:pointer;transition:border-color .15s,box-shadow .15s;}
.css-dq-check:hover{border-color:#90c2f5;box-shadow:0 2px 8px rgba(36,144,239,.12);}
.css-dq-check.active{border-color:#2490ef;box-shadow:inset 0 0 0 1px #2490ef;}
.css-dq-check-label{font-size:14px;font-weight:600;}
.css-dq-check-help{font-size:12.5px;color:var(--text-muted);line-height:1.45;flex:1;}
.css-dq-check-value{font-size:13px;font-weight:700;color:#237032;}
.css-dq-check.has .css-dq-check-value{color:#c92a2a;}
.css-dq-bar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px 4px;}
.css-dq-toggle{display:inline-flex;align-items:center;gap:6px;margin:0;font-size:12.5px;font-weight:500;color:var(--text-muted);cursor:pointer;}
.css-dq-toggle input{margin:0;}
.css-dq-table{table-layout:fixed;}
.css-dq-group{border:1px solid var(--border-color);border-radius:10px;margin:0 16px 10px;overflow:hidden;}
.css-dq-group.open{border-color:#90c2f5;}
.css-dq-group-head{display:flex;align-items:center;gap:12px;width:100%;padding:12px 14px;background:var(--fg-color);border:0;text-align:left;font:inherit;color:inherit;cursor:pointer;}
.css-dq-group-head:hover{background:#f3f8fe;}
.css-dq-group.open .css-dq-group-head{background:#f3f8fe;border-bottom:1px solid var(--border-color);}
.css-dq-group-arrow{width:14px;color:var(--text-muted);}
.css-dq-group-text{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0;font-size:13px;}
.css-dq-group-text .css-muted{font-size:12px;}
.css-dq-group-count{font-size:13px;font-weight:700;color:#b54708;background:#fdf3e1;border-radius:999px;padding:2px 10px;}
.css-dq-group-body .css-dq-table{margin:0;}
.css-dq-table td{vertical-align:top;}
.css-dq-org,.css-dq-what{font-weight:600;}
.css-dq-sub{font-size:12px;margin-top:2px;line-height:1.45;}
.css-dq-claims{word-break:break-word;}
.css-dq-hosp{cursor:pointer;}
.css-dq-hosp:hover td{background:#f7fbff;}
.css-dq-found{font-size:13px;line-height:1.6;}
.css-dq-found strong{color:#c92a2a;}
.css-dq-total{font-size:16px;font-weight:700;color:#c92a2a;}
.css-ocard-legend{display:flex;align-items:center;gap:6px 18px;flex-wrap:wrap;padding:12px 16px 8px;font-size:12.5px;color:var(--text-color);}
.css-ocard-legend>span{display:inline-flex;align-items:center;gap:6px;}
.css-ocard-key{width:12px;height:12px;border-radius:4px;border:1.5px solid;}
.css-ocard-key-danger{background:#fdecec;border-color:#f0a3a3;}
.css-ocard-key-wait{background:#fdf3e1;border-color:#ecc77c;}
.css-ocard-key-ok{background:#e9f7ef;border-color:#9fd9b4;}
.css-org-hint{font-size:12.5px;}
.css-ocards .css-ocard .css-ocard-avatar{background:#eef5fd;color:#1e5fae;}
.css-org-dialog .modal-dialog{width:65vw !important;max-width:65vw !important;min-width:760px;margin:16px auto;}
.css-org-stats .css-who-open{border:1px solid transparent;text-align:left;font:inherit;color:inherit;cursor:pointer;}
.css-org-stats .css-who-open:hover{border-color:var(--border-color);}
.css-ocards{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;padding:4px 16px 16px;}
.css-ocards .css-ocard{display:flex;align-items:center;gap:10px;min-width:0;min-height:62px;padding:12px 14px;background:var(--card-bg);border:1px solid var(--border-color);border-radius:12px;font:inherit;color:var(--text-color);text-align:left;cursor:pointer;transition:border-color .15s,box-shadow .15s;}
.css-ocards .css-ocard:hover{border-color:var(--gray-400,#c0c6cc);box-shadow:0 1px 3px rgba(0,0,0,.06),0 4px 12px rgba(0,0,0,.05);}
.css-ocards .css-ocard:focus-visible{outline:2px solid #2490ef;outline-offset:1px;}
.css-ocard-head{display:flex;align-items:center;gap:10px;width:100%;min-width:0;}
.css-ocard-avatar{flex:none;width:32px;height:32px;border-radius:50%;background:var(--gray-100,#f3f3f3);color:var(--gray-700,#525252);display:inline-flex;align-items:center;justify-content:center;font-size:13px;font-weight:600;}
.css-ocard-avatar .css-icon{width:16px;height:16px;}
.css-ocards .css-ocard-ok{border-color:#c6e9d2;}
.css-ocards .css-ocard-wait{border-color:#f2dcae;}
.css-ocards .css-ocard-danger{border-color:#f5c6c6;}
.css-ocard-ok .css-ocard-avatar{background:#e9f7ef;color:#2f9e44;}
.css-ocard-wait .css-ocard-avatar{background:#fdf3e1;color:#b7791f;}
.css-ocard-danger .css-ocard-avatar{background:#fdecec;color:#e03636;}
.css-ocard-title{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;}
.css-ocard-name{font-size:14px;font-weight:600;line-height:1.35;color:var(--heading-color,var(--text-color));overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word;}
.css-ocard-meta{font-size:12px;color:var(--text-muted);}
.css-ocard-badge{flex:none;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:600;line-height:1.5;}
.css-ocard-badge-danger{background:#fdecec;color:#c92a2a;}
.css-ocard-badge-wait{background:#fdf3e1;color:#975a16;}
.css-ocard-badge-ok{background:#e9f7ef;color:#237032;}
.css-ocard-table{display:grid;align-items:center;column-gap:8px;width:100%;padding:8px 10px 4px;background:var(--subtle-fg,#f8f8f8);border-radius:8px;font-variant-numeric:tabular-nums;}
.css-ocard-th{font-size:11.5px;font-weight:500;color:var(--text-muted);padding-bottom:6px;border-bottom:1px solid var(--border-color);}
.css-ocard-r,.css-ocard-num{text-align:right;}
.css-ocard-label{font-size:12.5px;color:var(--text-color);padding:5px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.css-ocard-num{display:block;font-size:13px;font-weight:600;padding:5px 0;}
.css-ocard-zero{color:var(--gray-400,#a3a3a3);font-weight:400;}
.css-ocard-num.css-ocard-ok{color:#237032;}
.css-ocard-num.css-ocard-wait{color:#975a16;}
.css-ocard-num.css-ocard-danger{color:#c92a2a;}
.css-ocard-total{border-top:1px solid var(--border-color);font-weight:600;}
.css-ocard-label.css-ocard-total{padding-top:6px;}
.css-org-tr{cursor:pointer;}
.css-org-tr:focus{outline:2px solid #2490ef;outline-offset:-2px;}
.css-org-tr:hover .css-org-cell{text-decoration:underline;text-underline-offset:3px;}
.css-org-cell{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.css-status-word{display:inline-flex;align-items:center;gap:8px;font-weight:600;}
.css-status-danger{color:var(--text-on-red);}
.css-status-wait{color:#b7791f;}
.css-status-ok{color:var(--text-on-green);}
.css-page .css-text-stale{color:#c2410c;font-weight:600;}
.css-view-link{color:#1d6fd1;font-weight:600;white-space:nowrap;}
.css-fact-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:12px 0 4px;}
.css-fact-box{background:var(--subtle-fg,var(--bg-light-gray));border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:6px;}
.css-fact-title{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--text-muted);margin-bottom:2px;}
.css-fact-title .css-muted{text-transform:none;letter-spacing:0;font-weight:500;}
.css-fact{display:flex;justify-content:space-between;gap:12px;font-size:13px;}
.css-fact span{color:var(--text-muted);}
.css-fact strong{font-variant-numeric:tabular-nums;font-weight:700;}
.css-page .css-text-ok{color:var(--text-on-green);}
.css-all-good{display:flex;align-items:center;gap:8px;margin-top:16px;padding:10px 12px;border-radius:8px;background:color-mix(in srgb,#30a66d 8%,var(--card-bg));color:var(--text-on-green);font-weight:600;font-size:13px;}
@media (max-width:760px){.css-fact-grid{grid-template-columns:minmax(0,1fr);}}
.css-flags-table{table-layout:fixed;}
.css-flags-table td{vertical-align:middle;}
.css-one-line{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.css-flag-row{cursor:pointer;}
.css-flag-row.open td{background:var(--subtle-fg,var(--bg-light-gray));}
.css-flag-row:focus{outline:2px solid #2490ef;outline-offset:-2px;}
.css-flag-detail td{background:var(--subtle-fg,var(--bg-light-gray));padding-top:0 !important;}
.css-flag-detail-grid{display:grid;grid-template-columns:2fr 2fr 1fr;gap:16px;font-size:13px;line-height:1.5;padding-bottom:4px;}
.css-flag-detail-grid .css-muted{font-size:11.5px;font-weight:600;text-transform:uppercase;letter-spacing:.03em;}
.css-summary-line{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;padding:12px 16px;margin-bottom:16px;background:var(--card-bg);border:1px solid var(--border-color);border-radius:var(--border-radius-lg,12px);font-size:14px;}
.css-summary-label{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--text-muted);margin-right:6px;}
.css-summary-part{display:inline-flex;align-items:center;gap:7px;border:none;background:none;padding:4px 6px;border-radius:6px;font:inherit;font-weight:600;cursor:pointer;color:var(--text-color);}
.css-summary-part:hover:not([disabled]){background:var(--subtle-fg,var(--bg-light-gray));text-decoration:underline;text-underline-offset:3px;}
.css-summary-part[disabled]{cursor:default;color:var(--text-muted);}
.css-summary-danger{color:var(--text-on-red);}
.css-summary-stale{color:#c2410c;}
.css-summary-wait{color:#b7791f;}
.css-summary-sep{color:var(--text-muted);}
.css-org-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:14px 16px 0;}
.css-org-toolbar .css-segmented{margin:0;}
.css-org-toolbar .css-org-find{width:240px;}
.css-org-sort{display:flex;align-items:center;gap:6px;margin:0 0 0 auto;font-size:12.5px;font-weight:500;color:var(--text-muted);}
.css-org-sort select{width:150px;}
.css-reason-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px;}
.css-reason-list li{display:flex;gap:12px;align-items:baseline;font-size:13px;}
.css-reason-list li .css-type{min-width:130px;}
.css-reason-list li > span:last-child{color:var(--text-muted);}
@media (max-width:640px){.css-org-toolbar .css-org-find{width:100%;}.css-org-sort{margin-left:0;}}
.css-name-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));border-top:1px solid var(--border-color);}
.css-name-item{display:flex;align-items:center;gap:10px;padding:11px 16px;border:none;border-bottom:1px solid var(--border-color);border-right:1px solid var(--border-color);background:none;font:inherit;font-size:13px;font-weight:600;color:var(--text-color);text-align:left;cursor:pointer;min-width:0;}
.css-name-item:nth-child(3n){border-right:none;}
.css-name-item:hover{background:var(--subtle-fg,var(--bg-light-gray));}
.css-name-item:hover .css-name-text{text-decoration:underline;text-underline-offset:3px;}
.css-name-item:focus-visible{outline:2px solid #2490ef;outline-offset:-2px;}
.css-name-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;}
.css-name-old{color:#c2410c;font-size:12px;}
.css-split-dot{width:9px;height:9px;border-radius:50%;flex:none;display:inline-block;}
.css-dot-danger{background:#e03636;}
.css-dot-wait{background:#e0a33a;}
.css-dot-ok{background:#30a66d;}
.css-dot-key{display:inline-block;width:8px;height:8px;border-radius:50%;margin:0 3px 0 8px;vertical-align:middle;}
@media (max-width:1100px){.css-name-grid{grid-template-columns:repeat(2,minmax(0,1fr));}.css-name-item:nth-child(3n){border-right:1px solid var(--border-color);}.css-name-item:nth-child(2n){border-right:none;}}
@media (max-width:640px){.css-name-grid{grid-template-columns:minmax(0,1fr);}.css-name-item{border-right:none !important;}}
.css-block.css-block-plain{background:none;border:none;box-shadow:none;overflow:visible;}
.css-block.css-block-plain>.css-block-head{padding:4px 2px 12px;border-bottom:none;background:none;}
.css-block-plain>.css-block-body{overflow:visible;}
.css-org-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px;}
.css-org-card,.css-quality-card{text-align:left;font:inherit;color:inherit;cursor:pointer;background:var(--card-bg);border:1px solid color-mix(in srgb,var(--css-accent) 45%,var(--border-color));border-radius:var(--border-radius-lg,12px);transition:background-color .15s,border-color .15s;min-width:0;}
.css-org-card:hover,.css-quality-card:hover:not([disabled]){background:color-mix(in srgb,var(--css-accent) 8%,var(--card-bg));}
.css-org-card:focus-visible,.css-quality-card:focus-visible{outline:2px solid var(--css-accent);outline-offset:2px;}
.css-org-card{padding:14px 16px;display:flex;align-items:center;gap:12px;}
.css-org-status{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;}
.css-org-card-head{display:flex;align-items:flex-start;gap:12px;}
.css-org-card-title{flex:1;min-width:0;display:block;}
.css-org-name{display:block;font-size:14px;font-weight:700;color:var(--heading-color,var(--text-color));line-height:1.3;}
.css-org-reported{font-size:12px;color:var(--text-muted);margin-top:3px;}
.css-org-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;}
.css-org-stats-wide{grid-template-columns:repeat(6,minmax(0,1fr));margin:12px 0 18px;}
.css-org-stat{background:var(--subtle-fg,var(--bg-light-gray));border-radius:8px;padding:8px 10px;}
.css-org-stat-label{font-size:11.5px;color:var(--text-muted);font-weight:500;}
.css-org-stat-money{font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;margin-top:3px;color:var(--text-color);}
.css-org-stat-money span{display:inline-block;min-width:32px;font-weight:500;color:var(--text-muted);}
.css-org-stat-value{font-size:17px;font-weight:700;font-variant-numeric:tabular-nums;margin-top:2px;}
.css-org-detail-meta{font-size:13px;color:var(--text-muted);}
.css-dialog-heading{font-size:14px;font-weight:600;margin:18px 0 10px;}
.css-dialog-foot{font-size:12px;margin:14px 0 0;}
.css-quality-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:14px;}
.css-quality-card{padding:14px 16px;}
.css-quality-card[disabled]{cursor:default;opacity:.75;}
.css-quality-head{display:flex;align-items:center;gap:10px;}
.css-quality-label{font-size:13px;font-weight:600;}
.css-quality-value{font-size:24px;font-weight:700;margin-top:8px;font-variant-numeric:tabular-nums;color:var(--css-ink);}
.css-tone-ok .css-quality-value{color:var(--text-color);}
.css-quality-caption{font-size:12px;color:var(--text-muted);margin-top:4px;line-height:1.4;}
.css-quality-compact .css-quality-card{padding:10px 14px;}
.css-quality-compact .css-quality-value{font-size:20px;margin-top:4px;}
@media (max-width:900px){.css-org-stats-wide{grid-template-columns:repeat(3,minmax(0,1fr));}}
@media (max-width:640px){.css-org-grid{grid-template-columns:minmax(0,1fr);}}

/* context strip + status banner */
.css-context{display:flex;align-items:center;gap:8px 16px;flex-wrap:wrap;margin:6px 0 12px;font-size:12.5px;color:var(--text-muted);}
.css-context .css-pill{font-size:12.5px;padding:3px 10px;}
.css-context-fact strong{color:var(--text-color);}
.css-updated{font-size:12px;white-space:nowrap;margin-left:auto;}
.css-banner{display:flex;align-items:flex-start;gap:14px;padding:16px 20px;margin-bottom:16px;border-radius:var(--border-radius-lg,12px);border:1px solid color-mix(in srgb,var(--css-accent) 35%,var(--border-color));background:color-mix(in srgb,var(--css-accent) 9%,var(--card-bg));}
.css-banner .css-pad{padding:0;flex:1;}
.css-banner-icon{display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:10px;flex:none;background:var(--css-soft);color:var(--css-ink);}
.css-banner-icon .css-icon{width:20px;height:20px;}
.css-banner-main{flex:1;min-width:0;}
.css-banner-title{font-size:15px;font-weight:700;color:var(--heading-color,var(--text-color));line-height:1.35;}
.css-banner-line{margin-top:4px;color:var(--text-color);line-height:1.5;}
.css-banner-actions{display:flex;gap:8px;flex-wrap:wrap;align-self:center;}
.css-banner-actions:empty{display:none;}
.css-fix{display:inline-block;color:var(--text-on-blue);background:var(--bg-blue);padding:4px 8px;border-radius:6px;font-size:12px;line-height:1.4;min-width:220px;}
.css-reason-text{display:inline-block;font-size:12px;line-height:1.4;color:var(--text-muted);max-width:420px;word-break:break-word;}
/* pills, dots, swatches */
.css-pill{display:inline-flex;align-items:center;gap:6px;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:600;line-height:18px;white-space:nowrap;}
.css-pill .css-dot{width:6px;height:6px;border-radius:50%;background:currentColor;}
.css-pill-ok{background:var(--bg-green);color:var(--text-on-green);}
.css-pill-warn{background:var(--bg-orange);color:var(--text-on-orange);}
.css-pill-danger{background:var(--bg-red);color:var(--text-on-red);}
.css-pill-info{background:var(--bg-blue);color:var(--text-on-blue);}
.css-type{display:inline-flex;align-items:center;gap:8px;font-weight:500;white-space:nowrap;}
.css-swatch{width:10px;height:10px;border-radius:3px;flex:none;display:inline-block;}

/* KPI cards */
.css-kpis{display:grid;grid-template-columns:repeat(var(--css-kpi-count,5),minmax(0,1fr));gap:14px;margin-bottom:16px;}
.css-kpi{position:relative;min-width:0;text-align:left;font:inherit;color:inherit;background:var(--card-bg);border:1px solid var(--border-color);border-radius:var(--border-radius-lg,12px);padding:16px 18px 14px;overflow:hidden;}
.css-kpi.css-clickable{cursor:pointer;transition:box-shadow .15s,transform .15s;}
.css-kpi,.css-tile{transition:background-color .15s,border-color .15s;background:var(--card-bg) !important;border-color:color-mix(in srgb,var(--css-accent) 30%,var(--border-color)) !important;}
.css-kpi:hover,.css-tile:hover{background:color-mix(in srgb,var(--css-accent) 10%,var(--card-bg)) !important;border-color:color-mix(in srgb,var(--css-accent) 40%,var(--border-color)) !important;}
.css-kpi.css-clickable:focus-visible{outline:2px solid var(--primary,#2490ef);outline-offset:2px;}
.css-kpi-top{display:flex;align-items:center;gap:10px;}
.css-kpi-icon{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:8px;flex:none;background:var(--css-soft,var(--bg-gray));color:var(--css-ink,var(--text-on-gray));}
.css-kpi-label{font-size:12.5px;color:var(--text-muted);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.css-kpi-value{font-size:22px;font-weight:700;margin-top:10px;line-height:1.15;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.css-kpi-value.css-kpi-text{font-size:19px;line-height:30px;}
.css-kpi-note{display:flex;justify-content:space-between;gap:8px;font-size:12px;color:var(--text-muted);margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.css-kpi-arrow{color:var(--css-ink,var(--text-muted));font-weight:700;}
.css-tone-danger{--css-accent:#e03636;--css-soft:var(--bg-red);--css-ink:var(--text-on-red);}
.css-tone-warn{--css-accent:#f59e0b;--css-soft:var(--bg-orange);--css-ink:var(--text-on-orange);}
.css-tone-ok{--css-accent:#30a66d;--css-soft:var(--bg-green);--css-ink:var(--text-on-green);}
.css-tone-info{--css-accent:#2490ef;--css-soft:var(--bg-blue);--css-ink:var(--text-on-blue);}
.css-tone-neutral{--css-accent:var(--gray-400,#98a2b3);--css-soft:var(--bg-gray);--css-ink:var(--text-on-gray);}
.css-tone-rose{--css-accent:#e11d74;--css-soft:color-mix(in srgb,#e11d74 14%,var(--card-bg));--css-ink:#e11d74;}
.css-tone-teal{--css-accent:#0d9488;--css-soft:color-mix(in srgb,#0d9488 14%,var(--card-bg));--css-ink:#0d9488;}
.css-inline-link{background:none;border:none;padding:0;font:inherit;font-weight:600;color:var(--text-color);text-decoration:underline;text-underline-offset:3px;cursor:pointer;}
.css-kpi-alert .css-kpi-value{color:var(--css-ink);}

/* blocks */
.css-chart-row{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:16px;margin-bottom:16px;}
.css-chart-row .css-block{margin-bottom:0;display:flex;flex-direction:column;}
.css-chart-row .css-block-body{flex:1;display:flex;flex-direction:column;justify-content:center;}
.css-block{min-width:0;background:var(--card-bg);border:1px solid var(--border-color);border-radius:var(--border-radius-lg,12px);margin-bottom:16px;overflow:hidden;box-shadow:var(--shadow-xs,none);}
.css-block-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 20px;border-bottom:1px solid var(--border-color);flex-wrap:wrap;background:color-mix(in srgb,#2490ef 4%,var(--card-bg));}
.css-block-titles{min-width:0;}
.css-block-head h3{font-size:15.5px;font-weight:700;margin:0;color:var(--heading-color,var(--text-color));letter-spacing:-0.01em;}
.css-block-sub{font-size:12px;margin-top:2px;}
.css-block-sub:empty{display:none;}
.css-block-body{overflow-x:auto;}
.css-chart{padding:8px 12px 0;min-width:0;}
.css-chart .chart-container .title{display:none;}
.css-legend{padding:4px 12px 14px;display:flex;flex-direction:column;gap:2px;}
.css-legend-row{display:grid;grid-template-columns:12px 1fr auto 52px;align-items:center;gap:10px;padding:7px 10px;border-radius:8px;background:none;border:none;font:inherit;color:inherit;text-align:left;width:100%;}
.css-legend-row.css-clickable{cursor:pointer;}
.css-legend-row.css-clickable:hover{background:var(--subtle-fg,var(--bg-light-gray));}
.css-legend-label{font-weight:500;}
.css-legend-value{font-weight:600;font-variant-numeric:tabular-nums;text-align:right;}
.css-legend-pct{text-align:right;font-variant-numeric:tabular-nums;font-size:12px;}
.css-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:40px 20px;color:var(--text-muted);text-align:center;min-height:160px;}
.css-empty .css-icon{width:28px;height:28px;opacity:.6;}
.css-error{display:flex;align-items:center;gap:10px;color:var(--text-on-red);}
.css-skel{height:12px;border-radius:6px;margin:10px 0;background:linear-gradient(90deg,var(--bg-light-gray,#f3f3f3) 25%,var(--border-color) 50%,var(--bg-light-gray,#f3f3f3) 75%);background-size:200% 100%;animation:css-shimmer 1.2s infinite;}
@keyframes css-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}

/* tables */
.css-table{width:100%;border-collapse:collapse;}
.css-table th{font-size:12px;font-weight:600;color:var(--text-on-blue);padding:10px 20px;background:color-mix(in srgb,#2490ef 10%,var(--card-bg));border-bottom:1px solid color-mix(in srgb,#2490ef 25%,var(--border-color));white-space:nowrap;text-align:left;}
.css-table td{padding:11px 20px;border-bottom:1px solid var(--border-color);vertical-align:middle;}
.css-table tbody tr:last-child td{border-bottom:none;}
.css-table tbody tr:hover td{background:var(--subtle-fg,var(--bg-light-gray));}
.css-num{background:none;border:none;padding:2px 6px;margin:-2px -6px;border-radius:6px;font:inherit;font-weight:600;color:var(--text-color);cursor:pointer;font-variant-numeric:tabular-nums;text-decoration:underline;text-decoration-color:var(--border-color);text-underline-offset:3px;}
.css-num:hover{text-decoration-color:currentColor;background:var(--bg-gray);}
.css-num-ok{color:var(--text-on-green);}
.css-num-warn{color:var(--text-on-orange);}
.css-num-danger{color:var(--text-on-red);}
.css-zero{color:var(--text-muted);opacity:.6;}
.css-chip-btn{display:inline-flex;align-items:center;justify-content:flex-end;padding:2px 0;border:none;background:none;color:var(--css-ink);font:inherit;font-weight:700;font-variant-numeric:tabular-nums;cursor:pointer;transition:transform .12s,box-shadow .12s;}
.css-chip-btn:hover{text-decoration:underline;text-underline-offset:3px;}
.css-chip-btn:focus-visible{outline:2px solid var(--css-accent);outline-offset:2px;}
.css-types-table{table-layout:fixed;}.css-types-table .css-r{text-align:center;}
.css-types-table td{padding-top:14px;padding-bottom:14px;}
.css-type-cell{display:flex;align-items:center;gap:12px;}
.css-type-icon{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:10px;flex:none;font-weight:700;font-size:14px;color:var(--css-type);background:color-mix(in srgb,var(--css-type) 14%,var(--card-bg));}
.css-type-name{font-weight:600;}
.css-type-sub{font-size:12px;color:var(--text-muted);margin-top:1px;}
.css-total{font-weight:600;font-size:14px;}
.css-table tfoot td{padding:12px 20px;font-weight:700;border-top:2px solid var(--border-color);background:var(--subtle-fg,var(--bg-light-gray));font-variant-numeric:tabular-nums;}
.css-health-cell{min-width:170px;}
.css-health{display:flex;align-items:center;gap:10px;}
.css-bar{flex:1;display:flex;height:8px;border-radius:999px;overflow:hidden;background:var(--bg-gray);min-width:90px;}
.css-bar span{display:block;height:100%;}
.css-health-label{font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap;min-width:58px;}
.css-record{color:var(--text-color) !important;font-weight:600;white-space:nowrap;text-decoration:underline;text-decoration-color:var(--border-color);text-underline-offset:3px;}
.css-record:hover{text-decoration-color:currentColor;}
.css-row-link{cursor:pointer;}
.css-row-link:focus td{background:var(--subtle-fg,var(--bg-light-gray));outline:none;}
.css-more{padding:12px;text-align:center;border-top:1px solid var(--border-color);}
.css-org-row td{font-weight:500;}
.css-org-failing td:first-child{box-shadow:inset 3px 0 0 #e03636;}
.css-org-toggle{background:none;border:none;padding:0;font:inherit;font-weight:600;color:var(--text-color);cursor:pointer;display:flex;align-items:center;gap:8px;text-align:left;}
.css-caret{display:inline-flex;justify-content:center;width:14px;color:var(--text-muted);font-size:16px;transition:transform .15s;}
.css-caret.open{transform:rotate(90deg);}
.css-sub-row td{background:var(--subtle-fg,var(--bg-light-gray));padding-top:8px;padding-bottom:8px;}
.css-sub-label{padding-left:44px !important;}
.css-reason{font-size:12px;min-width:220px;max-width:340px;line-height:1.45;}
.css-org-row td:first-child{min-width:240px;max-width:380px;}
.css-org-reason{font-size:12px;font-weight:400;color:var(--text-muted);line-height:1.4;margin:3px 0 0 22px;}
.css-sub-label .css-org-reason{margin-left:18px;}
.css-search{width:240px;}

/* footer tiles */
.css-footer{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px;}
.css-tile{display:flex;align-items:center;gap:14px;padding:14px 18px;background:var(--card-bg);border:1px solid var(--border-color);border-radius:var(--border-radius-lg,12px);}
.css-tile-text{flex:1;min-width:0;}
.css-tile-text .css-muted{font-size:12px;margin-top:2px;}

/* dialogs */
.css-plain-list{padding-left:18px;margin:0;}
.css-plain-list li{margin-bottom:6px;}
.css-list-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;}
.css-list-toolbar .css-list-search{flex:1;min-width:220px;margin:0;}
.css-list-toolbar .css-list-export{display:inline-flex;align-items:center;gap:6px;margin-left:auto;}
.css-list-toolbar .css-list-export .css-icon{width:14px;height:14px;}
.css-list-count{font-size:12.5px;color:var(--text-color);margin:0 0 8px;}
.css-sort-th{background:none;border:none;padding:0;font:inherit;font-weight:600;color:inherit;cursor:pointer;white-space:nowrap;}
.css-sort-th span{opacity:.45;font-size:11px;}
.css-sort-th.on span,.css-sort-th:hover span{opacity:1;}
.css-list-filters{display:flex;align-items:center;gap:10px 14px;flex-wrap:wrap;margin-bottom:12px;}
.css-list-filters .css-list-search{flex:1;min-width:200px;}
.css-date-filter{display:flex;align-items:center;gap:6px;margin:0;font-size:12.5px;color:var(--text-muted);font-weight:500;white-space:nowrap;}
.css-date-filter input{width:150px;}
.css-list-count{font-size:12px;}
.css-note{display:flex;gap:8px;align-items:flex-start;padding:10px 12px;margin-bottom:12px;border-radius:8px;background:var(--bg-orange);color:var(--text-on-orange);font-size:12.5px;}
.css-list-table{max-height:60vh;overflow:auto;border:1px solid var(--border-color);border-radius:var(--border-radius,8px);}
.css-list-table thead th{position:sticky;top:0;z-index:1;}
.css-list-table .css-table th,.css-list-table .css-table td{padding-left:14px;padding-right:14px;}
.css-list-pager{display:flex;justify-content:center;align-items:center;gap:12px;margin-top:12px;}
.css-list-pager:empty{display:none;}
.css-field-group{margin-bottom:16px;}
.css-field-title{font-weight:600;margin-bottom:8px;}
.css-chips{display:flex;flex-wrap:wrap;gap:6px;}
.css-chip{padding:3px 9px;border-radius:999px;font-size:12px;background:var(--bg-gray);color:var(--text-on-gray);}
.css-chip-off{background:var(--bg-red);color:var(--text-on-red);text-decoration:line-through;}

@media (max-width:1200px){.css-kpis{grid-template-columns:repeat(3,minmax(0,1fr));}}
@media (max-width:991px){.css-chart-row{grid-template-columns:minmax(0,1fr);}}
@media (max-width:640px){
	.css-kpis{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;}
	.css-kpi{padding:14px;}
	.css-kpi-top{align-items:flex-start;}
	.css-kpi-label{white-space:normal;line-height:1.3;}
	.css-kpi-value{font-size:22px;}
	.css-banner{flex-wrap:wrap;padding:14px;}
	.css-banner-actions{width:100%;}
	.css-block-head{padding:12px 14px;}
	.css-table th,.css-table td{padding-left:14px;padding-right:14px;}
	.css-search{width:100%;}
}
@media (prefers-reduced-motion:reduce){.css-caret,.css-kpi.css-clickable{transition:none;}.css-skel{animation:none;}}
`;
		document.head.appendChild(style);
	}
}
