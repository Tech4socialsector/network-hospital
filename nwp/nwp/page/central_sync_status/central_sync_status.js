frappe.pages['central-sync-status'].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: 'Central Sync Status',
		single_column: true,
	});

	new CentralSyncStatus(page);
};

// Which color/icon each record type gets, everywhere on the page — one
// place to change if a new synced doctype is ever added.
const TYPE_STYLE = {
	Registration: {
		bg: '#eef2ff',
		fg: '#4f46e5',
		icon: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
	},
	'Claim Form': {
		bg: '#f0f9ff',
		fg: '#0284c7',
		icon: '<path d="M7 3h7l5 5v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/>',
	},
	Budget: {
		bg: '#ecfdf5',
		fg: '#059669',
		icon: '<path d="M3 10l9-6 9 6"/><path d="M5 10v9M9 10v9M15 10v9M19 10v9"/><path d="M3 21h18"/>',
	},
	Disbursement: {
		bg: '#fffbeb',
		fg: '#d97706',
		icon: '<rect x="2" y="7" width="20" height="10" rx="2"/><circle cx="12" cy="12" r="2.3"/><path d="M6 7v10M18 7v10"/>',
	},
	Deletions: {
		bg: '#fdf2f2',
		fg: '#b91c1c',
		icon: '<path d="M4 7h16"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/><path d="M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13"/>',
	},
	Organizations: {
		bg: '#f1f2f8',
		fg: '#6b6880',
		icon: '<rect x="3" y="7" width="8" height="14" rx="1"/><rect x="13" y="3" width="8" height="18" rx="1"/><path d="M6 11h2M6 15h2M16 7h2M16 11h2M16 15h2"/>',
	},
};

// The reverse of STATUS_TYPE_LABEL on the Python side — needed to turn a
// clicked card/row's short label back into the real doctype name for the
// pending/failed drill-down calls.
const LABEL_TO_DOCTYPE = {
	Registration: 'Patient Registration',
	'Claim Form': 'Patient Claim Form',
	Budget: 'Network Hospital Budget',
	Disbursement: 'Budget Disbursement',
};

function svg_icon(pathData, color, size) {
	return `<svg viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${size}" height="${size}">${pathData}</svg>`;
}

// Opens the real record's form in a new tab — never an inline dialog, so
// this matches how every other drill-down in this app behaves.
function record_link(doctype, name) {
	const route = frappe.utils.get_form_link(doctype, name);
	return `<a href="${route}" target="_blank" rel="noopener">${frappe.utils.escape_html(name)}</a>`;
}

function status_badge(status) {
	const cls = status === 'Sent' ? 'nwp-badge-success' : status === 'Failed' ? 'nwp-badge-danger' : 'nwp-badge-warning';
	return `<span class="nwp-badge ${cls}">${frappe.utils.escape_html(status)}</span>`;
}

// Same colors as the stat cards, so a record type reads the same way
// wherever its label shows up on the page.
function type_pill(label) {
	const style = TYPE_STYLE[label] || { bg: '#f1f2f8', fg: '#6b6880' };
	return `<span class="nwp-type-pill" style="background:${style.bg};color:${style.fg};">${frappe.utils.escape_html(label)}</span>`;
}

class CentralSyncStatus {
	constructor(page) {
		this.page = page;
		this.ensure_style();
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_page_context',
			callback: (r) => {
				this.is_central = !!(r.message || {}).is_central;
				this.build();
			},
		});
	}

	build() {
		if (this.is_central) {
			this.make_central_intro();
			this.make_central_summary_panel();
			this.make_central_filters();
			this.make_org_status_area();
			this.refresh_org_status();
			return;
		}

		this.make_intro();
		this.make_summary_panel();
		this.make_fields_panel();
		this.make_recent_runs_panel();
		this.make_filters();
		this.make_deletion_table_area();
		this.refresh_deletions();
	}

	ensure_style() {
		if (document.getElementById('nwp-css-style')) return;
		const style = document.createElement('style');
		style.id = 'nwp-css-style';
		style.textContent = `
.nwp-css-panel{background:#fff;border:1px solid #f1f0f9;border-radius:14px;box-shadow:0 1px 3px rgba(20,16,60,.05);padding:18px 20px;margin-bottom:16px;}
.nwp-css-tag{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);margin-bottom:12px;}
.nwp-css-intro{color:#8b8aa0;font-size:13px;margin:-4px 0 16px;}

/* page header */
.nwp-page-header{display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;}
.nwp-page-header-left{display:flex;align-items:center;gap:14px;}
.nwp-page-logo{width:44px;height:44px;border-radius:12px;background:linear-gradient(135deg,#6366f1,#8b5cf6);display:flex;align-items:center;justify-content:center;flex-shrink:0;}
.nwp-page-title{font-size:20px;font-weight:800;margin:0;letter-spacing:-.3px;color:var(--text-color);}
.nwp-page-subtitle{font-size:13px;color:#8b8aa0;margin-top:2px;}

/* section header */
.nwp-section-header{display:flex;align-items:center;gap:10px;margin:4px 0 14px;}
.nwp-section-icon{width:30px;height:30px;border-radius:9px;display:flex;align-items:center;justify-content:center;flex-shrink:0;}
.nwp-section-title{font-size:14.5px;font-weight:700;color:var(--text-color);}
.nwp-section-caption{font-size:12px;color:#b2b0c4;}

/* fields panel */
.nwp-fields-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;}
.nwp-field-card{background:#f8f8fc;border-radius:10px;padding:12px 14px;}
.nwp-field-card.nwp-field-warn{background:var(--alert-bg-warning);}
.nwp-field-card-title{font-size:12px;font-weight:600;color:var(--text-color);margin-bottom:6px;}
.nwp-field-card-title.nwp-warn-text{color:var(--alert-text-warning);}
.nwp-field-card-body{font-size:12.5px;color:#8b8aa0;line-height:1.6;}
.nwp-never-shared{margin-top:14px;font-size:12px;color:var(--alert-text-warning);background:var(--alert-bg-warning);border-radius:8px;padding:10px 14px;}

/* stat tiles */
.nwp-stat-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px;margin-bottom:16px;}
.nwp-stat-grid-4{grid-template-columns:repeat(4,1fr);}
.nwp-stat-grid-5{grid-template-columns:repeat(5,1fr);}
@media (max-width:1100px){.nwp-stat-grid-5{grid-template-columns:repeat(3,1fr);}}
@media (max-width:900px){.nwp-stat-grid-4,.nwp-stat-grid-5{grid-template-columns:repeat(2,1fr);}}
@media (max-width:520px){.nwp-stat-grid-4,.nwp-stat-grid-5{grid-template-columns:1fr;}}
.nwp-stat-card{border:1px solid #f1f0f9;border-radius:14px;padding:16px 18px;background:#fff;box-shadow:0 1px 3px rgba(20,16,60,.05);position:relative;}
.nwp-stat-card-head{display:flex;align-items:center;gap:10px;margin-bottom:12px;}
.nwp-stat-icon{width:34px;height:34px;border-radius:10px;display:flex;align-items:center;justify-content:center;flex-shrink:0;}
.nwp-stat-label{font-size:13px;font-weight:600;color:#6b6880;}
.nwp-stat-value{font-size:30px;font-weight:800;color:var(--text-color);line-height:1.1;}
.nwp-stat-caption{font-size:12px;color:#b2b0c4;margin-bottom:10px;}
.nwp-stat-main-click{display:block;width:100%;background:none;border:none;padding:0;margin:0;text-align:left;cursor:pointer;font-family:inherit;}
.nwp-stat-main-click:hover .nwp-stat-value{text-decoration:underline;text-decoration-color:#d8d6ea;}
.nwp-record-status-btn{border:none;background:none;padding:0;cursor:pointer;font:inherit;}
.nwp-chip-row{display:flex;flex-wrap:wrap;gap:6px;}
.nwp-chip{font-size:11px;font-weight:600;padding:4px 10px;border-radius:999px;}
.nwp-chip-warning{background:#fff4e0;color:#b8740f;}
.nwp-chip-danger{background:#fdeaea;color:#d1403a;}
.nwp-chip-muted{background:#f1f2f8;color:#8b8aa0;}
.nwp-chip-success{background:#e7f8ef;color:#15803d;}
.nwp-chip-total{background:#eef0fb;color:#3c3a66;}
.nwp-chip-btn{border:none;cursor:pointer;font-family:inherit;}
.nwp-new-tag{position:absolute;top:14px;right:16px;font-size:9.5px;font-weight:700;letter-spacing:.4px;background:#dc2626;color:#fff;padding:2px 7px;border-radius:999px;}

/* ranked bar (claims by type of service) */
.nwp-rank-row{display:grid;grid-template-columns:140px 1fr 36px;align-items:center;gap:10px;padding:6px 0;}
.nwp-rank-label{font-size:12.5px;color:var(--text-color);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.nwp-rank-track{height:8px;border-radius:4px;background:#eef0f2;overflow:hidden;}
.nwp-rank-fill{height:100%;border-radius:4px;background:#4f46e5;}
.nwp-rank-value{font-size:12.5px;color:#8b8aa0;text-align:right;}

/* recent runs */
.nwp-runs-table{width:100%;border-collapse:collapse;font-size:12.5px;}
.nwp-runs-table th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.3px;color:#b2b0c4;font-weight:600;padding:0 10px 8px 0;border-bottom:1px solid #f1f0f9;}
.nwp-runs-table td{padding:8px 10px 8px 0;border-bottom:1px solid #f4f3fa;color:var(--text-color);vertical-align:top;}
.nwp-runs-table tr:last-child td{border-bottom:none;}
.nwp-runs-table th.nwp-col-financial{color:#059669;}
.nwp-badge{display:inline-block;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:600;white-space:nowrap;}
.nwp-badge-success{background:#e7f8ef;color:#15803d;}
.nwp-badge-warning{background:#fff4e0;color:#b8740f;}
.nwp-badge-danger{background:#fdeaea;color:#d1403a;}

/* record table */
.nwp-table-wrapper{margin-bottom:18px;}
.nwp-table-wrapper .dt-scrollable{border-radius:12px;border:1px solid #f1f0f9;}

/* org-reported status table */
.nwp-status-table{width:100%;border-collapse:collapse;font-size:12.5px;table-layout:fixed;}
.nwp-status-table th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.3px;color:#4f46e5;font-weight:700;padding:11px 12px;background:#eef0fb;border-bottom:2px solid #dcdffa;white-space:nowrap;}
.nwp-status-table td{padding:14px 12px 14px;border-bottom:1px solid #f1f0f9;vertical-align:middle;}
.nwp-status-table tr:last-child td{border-bottom:none;}
.nwp-status-table .nwp-col-type{width:11%;}
.nwp-type-pill{display:inline-block;padding:3px 10px;border-radius:999px;font-size:11.5px;font-weight:700;white-space:nowrap;}
.nwp-status-table .nwp-col-num{width:8%;}
.nwp-status-table .nwp-col-reason{width:49%;}
.nwp-org-group-row td{background:#eef0fb;padding:0;border-top:1px solid #f1f0f9;border-left:3px solid #4f46e5;}
.nwp-org-group-row:first-child td{border-top:none;}
.nwp-org-group-toggle{display:flex;align-items:center;gap:10px;width:100%;background:none;border:none;font-family:inherit;cursor:pointer;text-align:left;padding:10px 14px;color:inherit;}
.nwp-org-group-toggle:hover{background:#e6e8f8;}
.nwp-org-group-chevron{flex-shrink:0;color:#4f46e5;}
.nwp-org-group-name{font-weight:700;font-size:13px;color:#3c3a66;}
.nwp-org-group-glance{display:flex;gap:6px;margin-left:auto;}
.nwp-status-table tbody tr:not(.nwp-org-group-row):hover td{background:#fbfafd;}

/* Partner Organizations: give it the same card treatment as every other
   panel on the page instead of a bare table on the gray background */
.nwp-org-status-card{padding:18px 18px 8px;}
.nwp-org-status-toolbar{margin:0 0 16px;}
.nwp-org-status-section-label{margin:4px 0 10px;}
.nwp-org-sync-toggle{border-radius:10px;margin-top:4px;}
.nwp-status-reason{display:block;white-space:normal;line-height:1.45;}
.nwp-status-bar{display:flex;height:6px;border-radius:4px;overflow:hidden;background:#f1f0f7;min-width:120px;}
.nwp-status-asof{font-size:10.5px;color:#c2c0d1;margin-top:2px;}
.nwp-status-clickable{cursor:pointer;border:none;background:none;font:inherit;padding:0;text-decoration:underline;text-decoration-style:dotted;}

/* popup drill-down (Central Sync Status page only — not the main dashboard) */
.nwp-popup-overlay{position:fixed;inset:0;background:rgba(23,22,31,.45);z-index:999;display:none;align-items:center;justify-content:center;padding:24px;}
.nwp-popup-card{background:#fff;border-radius:14px;max-width:900px;width:100%;max-height:80vh;overflow:auto;box-shadow:0 20px 60px rgba(0,0,0,.25);display:flex;flex-direction:column;}
.nwp-popup-head{display:flex;align-items:center;gap:10px;padding:16px 20px;border-bottom:1px solid #f1f0f9;position:sticky;top:0;background:#fff;flex-shrink:0;}
.nwp-popup-title{font-size:14px;font-weight:700;flex:1;}
.nwp-popup-export-btn{border:1px solid #e3e1f0;background:#fff;color:#4f46e5;font-size:12px;font-weight:600;padding:6px 12px;border-radius:8px;cursor:pointer;}
.nwp-popup-export-btn:hover{background:#f6f5fd;}
.nwp-popup-close{border:none;background:#f4f3fa;color:#6b6880;width:28px;height:28px;border-radius:999px;cursor:pointer;font-size:15px;line-height:1;flex-shrink:0;}
.nwp-popup-table{width:100%;border-collapse:collapse;font-size:12.5px;}
.nwp-popup-table th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.3px;color:#b2b0c4;font-weight:600;padding:10px 20px 8px;border-bottom:1px solid #f1f0f9;}
.nwp-popup-table td{padding:9px 20px;border-top:1px solid #f4f3fa;vertical-align:top;}
.nwp-popup-hint{margin:14px 20px 0;font-size:12px;color:#b2b0c4;}
.nwp-records-datatable-wrapper{padding:12px 20px 4px;min-height:560px;}
.nwp-records-datatable-wrapper .dt-scrollable{min-height:540px;}
.nwp-records-pager{display:flex;align-items:center;justify-content:center;gap:16px;padding:12px 20px 20px;}
.nwp-records-page-btn{border:1px solid #e3e1f0;background:#fff;color:#4f46e5;font-size:12.5px;font-weight:600;padding:7px 14px;border-radius:8px;cursor:pointer;}
.nwp-records-page-btn:hover:not(:disabled){background:#f6f5fd;}
.nwp-records-page-btn:disabled{opacity:.4;cursor:default;}
.nwp-records-page-info{font-size:12px;color:#8b8aa0;}

/* search row — reused inside the org-breakdown popup and the Partner
   Organizations toolbar */
.nwp-popup-search-row{display:flex;align-items:center;gap:8px;border:1px solid #f1f0f9;border-radius:9px;padding:8px 12px;background:#fafafd;color:#b2b0c4;margin:14px 20px;}
.nwp-popup-search-row input{border:none;outline:none;background:transparent;font-family:inherit;font-size:13px;color:var(--text-color);width:100%;}
.nwp-org-sync-toggle{display:flex;align-items:center;gap:8px;width:100%;background:#fafafd;border:none;border-top:1px solid #f1f0f9;padding:12px 20px;font-size:12.5px;font-weight:600;color:#6b6880;text-align:left;cursor:pointer;font-family:inherit;}
.nwp-org-sync-toggle:hover{color:var(--text-color);}

/* deletion strip — pulled out of the main stat grid since it's a
   different kind of number (an audit note, not a running total) */
.nwp-deletion-strip{display:flex;align-items:center;gap:16px;padding:16px 18px;border-radius:14px;margin-bottom:16px;}
.nwp-deletion-strip-body{flex:1;min-width:0;}
.nwp-deletion-strip-title{font-weight:700;display:flex;align-items:center;gap:8px;}
.nwp-deletion-strip-caption{font-size:12.5px;opacity:.85;margin-top:2px;}
.nwp-deletion-strip-value{text-align:right;flex-shrink:0;}

/* Partner Organizations: search toolbar + needs-attention-first pattern */
.nwp-org-status-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:-6px 0 14px;}
.nwp-org-status-toolbar .nwp-popup-search-row{margin:0;min-width:260px;flex:1;max-width:360px;}
.nwp-org-status-count{font-size:12.5px;color:#b2b0c4;}
.nwp-org-status-section-label{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.3px;color:#8b8aa0;margin:0 0 8px;display:flex;align-items:center;gap:8px;}
`;
		document.head.appendChild(style);
	}

	// ---------- popup drill-down (explicit, page-specific exception to the
	// new-tab-only rule used elsewhere in this app) ----------

	ensure_popup() {
		if (this.$popup) return;
		this.$popup = $(`
			<div class="nwp-popup-overlay">
				<div class="nwp-popup-card">
					<div class="nwp-popup-head">
						<span class="nwp-popup-title"></span>
						<button class="nwp-popup-export-btn" style="display:none;">Export CSV</button>
						<button class="nwp-popup-close">&times;</button>
					</div>
					<div class="nwp-popup-body"></div>
				</div>
			</div>
		`).appendTo('body');
		this.$popup.on('click', (e) => {
			if (e.target === this.$popup.get(0)) this.close_popup();
		});
		this.$popup.find('.nwp-popup-close').on('click', () => this.close_popup());
	}

	// columns: [{label, render(row) -> html}] — defaults to the pending/
	// failed drill-down shape (Record / Status / Reason) used everywhere
	// except the "received records" drill-down, which builds its own
	// DataTable body (render_records_popup).
	open_popup(title, rows, columns) {
		columns =
			columns || [
				{ label: 'Record', render: (r) => frappe.utils.escape_html(r.record) },
				{ label: 'Status', render: (r) => status_badge(r.status) },
				{ label: 'Reason', render: (r) => `<span style="color:#8b8aa0;">${frappe.utils.escape_html(r.reason || '')}</span>` },
			];
		this.ensure_popup();
		this.$popup.find('.nwp-popup-title').text(title);
		this.$popup.find('.nwp-popup-export-btn').hide().off('click');
		const thead = columns.map((c) => `<th>${frappe.utils.escape_html(c.label)}</th>`).join('');
		const body = rows.length
			? rows.map((r) => `<tr>${columns.map((c) => `<td>${c.render(r)}</td>`).join('')}</tr>`).join('')
			: `<tr><td colspan="${columns.length}" class="text-muted">No records.</td></tr>`;
		this.$popup.find('.nwp-popup-body').html(`
			<table class="nwp-popup-table">
				<thead><tr>${thead}</tr></thead>
				<tbody>${body}</tbody>
			</table>
		`);
		this.$popup.css('display', 'flex');
	}

	// Stat-card drill-down: every matching record (not capped to a small
	// preview), shown in a real DataTable with its own Export CSV button —
	// respects whatever Organization/Hospital/Date filters are set at the
	// top of the page. Loaded 100 rows at a time ("Load 100 more") instead
	// of rendering everything at once, since this can run into the
	// thousands.
	open_received_records_popup(label) {
		const reference_doctype = LABEL_TO_DOCTYPE[label];
		if (!reference_doctype) return;
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_central_records',
			args: {
				filters: {
					reference_doctype,
					organization: this.organization_field.get_value(),
					hospital: this.hospital_field.get_value(),
					from_date: this.from_date_field.get_value(),
					to_date: this.to_date_field.get_value(),
				},
			},
			freeze: true,
			callback: (r) => {
				const rows = r.message || [];
				this.ensure_popup();
				this.$popup.find('.nwp-popup-title').text(`${label} — ${rows.length} received`);
				this._records_popup_rows = rows;
				this._records_popup_page = 0;
				this._records_popup_note = '';
				this.render_records_popup(label);
				this.$popup.css('display', 'flex');
			},
		});
	}

	// Total/Shared chip drill-down in Partner Organizations — central only
	// ever has the records that actually reached it (the "Shared" count),
	// never the ones the organization reports but hasn't sent yet, so
	// clicking either number shows the same synced records; clicking Total
	// says so, since what's listed can be fewer than the Total figure.
	open_org_records_popup(organization, reference_doctype, label, total) {
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_central_records',
			args: { filters: { reference_doctype, organization } },
			freeze: true,
			callback: (r) => {
				const rows = r.message || [];
				this.ensure_popup();
				this.$popup.find('.nwp-popup-title').text(`${organization} · ${label} — ${rows.length} received`);
				this._records_popup_rows = rows;
				this._records_popup_page = 0;
				this._records_popup_note =
					total && rows.length < total
						? `${organization} reports ${total} total for ${label} — only the ${rows.length} that have actually reached central can be listed here.`
						: '';
				this.render_records_popup(label);
				this.$popup.css('display', 'flex');
			},
		});
	}

	// kind: 'received' (central — Record/Organization/Hospital/Received At,
	// the default) or 'org' (this site's own data — Record/Type/Status/Why/
	// Sent At, with Pending/Failed status clickable to show the reason).
	render_records_popup(label, kind = 'received') {
		const PAGE_SIZE = 100;
		const rows = this._records_popup_rows || [];
		const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
		const page = Math.min(this._records_popup_page || 0, totalPages - 1);
		this._records_popup_page = page;
		const visible = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
		const note = this._records_popup_note || '';

		this.$popup.find('.nwp-popup-body').html(`
			${note ? `<p class="nwp-popup-hint">${note}</p>` : ''}
			<div class="nwp-records-datatable-wrapper"></div>
			<div class="nwp-records-pager"></div>
		`);

		let columns, data;
		if (kind === 'org') {
			const status_cell = (v, row, col, d) => {
				if (v === 'Sent') return status_badge(v);
				return `<button class="nwp-record-status-btn" data-reason="${frappe.utils.escape_html(d.Why || 'No reason given')}">${status_badge(v)}</button>`;
			};
			columns = [
				{ name: 'Record', width: 150, format: (v, row, col, d) => record_link(d._doctype, v) },
				{ name: 'Type', width: 100 },
				{ name: 'Status', width: 100, align: 'center', format: status_cell },
				{ name: 'Why', width: 260 },
				{ name: 'Sent At', width: 110 },
			].map((c) => Object.assign({ editable: false, resizable: true }, c));
			data = visible.map((row) => ({
				Record: row.record,
				Type: row.type,
				Status: row.status,
				Why: row.reason || row.error || '',
				'Sent At': row.pushed_at ? frappe.datetime.str_to_user(String(row.pushed_at).slice(0, 10)) : '',
				_doctype: row.doctype,
			}));
		} else {
			columns = [
				{ name: 'Record', width: 150, format: (v, row, col, d) => record_link(d._doctype, v) },
				{ name: 'Organization', width: 200 },
				{ name: 'Hospital', width: 200 },
				{ name: 'Received At', width: 130 },
			].map((c) => Object.assign({ editable: false, resizable: true }, c));
			data = visible.map((row) => ({
				Record: row.record,
				Organization: row.organization || '',
				Hospital: row.hospital || '',
				'Received At': row.received_at ? frappe.datetime.str_to_user(String(row.received_at).slice(0, 10)) : '',
				_doctype: row.doctype,
			}));
		}

		this._records_datatable = new frappe.DataTable(this.$popup.find('.nwp-records-datatable-wrapper').get(0), {
			columns: columns,
			data: data,
			layout: 'fluid',
			cellHeight: 35,
			serialNoColumn: true,
			checkboxColumn: false,
			noDataMessage: __('No records.'),
		});

		// Event delegation: DataTable re-renders its own DOM internally
		// (e.g. on column resize), so binding on the stable wrapper instead
		// of the buttons themselves means the handler survives that.
		this.$popup
			.find('.nwp-records-datatable-wrapper')
			.off('click', '.nwp-record-status-btn')
			.on('click', '.nwp-record-status-btn', (e) => {
				frappe.msgprint($(e.currentTarget).data('reason'));
			});

		if (totalPages > 1) {
			const from = page * PAGE_SIZE + 1;
			const to = Math.min((page + 1) * PAGE_SIZE, rows.length);
			this.$popup.find('.nwp-records-pager').html(`
				<button class="nwp-records-page-btn" data-dir="prev" ${page === 0 ? 'disabled' : ''}>&larr; Previous</button>
				<span class="nwp-records-page-info">${from}–${to} of ${rows.length} · Page ${page + 1} of ${totalPages}</span>
				<button class="nwp-records-page-btn" data-dir="next" ${page >= totalPages - 1 ? 'disabled' : ''}>Next &rarr;</button>
			`);
			this.$popup.find('.nwp-records-page-btn').on('click', (e) => {
				const dir = $(e.currentTarget).data('dir');
				this._records_popup_page = page + (dir === 'next' ? 1 : -1);
				this.render_records_popup(label, kind);
			});
		}

		this.$popup
			.find('.nwp-popup-export-btn')
			.show()
			.off('click')
			.on('click', () => this.export_records_popup_csv(label, kind));
	}

	export_records_popup_csv(label, kind = 'received') {
		const rows = this._records_popup_rows || [];
		if (!rows.length) {
			frappe.msgprint(__('Nothing to export.'));
			return;
		}
		const header =
			kind === 'org'
				? ['Record', 'Type', 'Status', 'Why', 'Sent At']
				: ['Record', 'Organization', 'Hospital', 'Received At'];
		const lines = [
			header,
			...rows.map((row) =>
				kind === 'org'
					? [row.record, row.type, row.status, row.reason || row.error || '', row.pushed_at || '']
					: [row.record, row.organization || '', row.hospital || '', row.received_at || '']
			),
		];
		const csv = lines.map((line) => line.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
		const blob = new Blob([csv], { type: 'text/csv' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `${label.toLowerCase().replace(/ /g, '-')}-${frappe.datetime.now_date()}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	}

	close_popup() {
		if (this.$popup) this.$popup.css('display', 'none');
	}

	open_pending_failed_popup(label, status) {
		const reference_doctype = LABEL_TO_DOCTYPE[label];
		if (!reference_doctype) return;
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_pending_failed_detail',
			args: { reference_doctype, status },
			freeze: true,
			callback: (r) => {
				const columns = [
					{ label: 'Record', render: (row) => record_link(reference_doctype, row.record) },
					{ label: 'Status', render: (row) => status_badge(row.status) },
					{
						label: 'Reason',
						render: (row) => `<span style="color:#8b8aa0;">${frappe.utils.escape_html(row.reason || '')}</span>`,
					},
				];
				this.open_popup(`${label} — ${status}`, r.message || [], columns);
			},
		});
	}

	open_deletion_popup(status) {
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_deletions',
			args: { filters: { status } },
			freeze: true,
			callback: (r) => {
				const rows = (r.message || []).map((d) => ({ record: d.record, status: d.status, reason: d.error || '' }));
				this.open_popup(`Deletions — ${status}`, rows);
			},
		});
	}

	open_org_status_popup(organization, reference_doctype, label, status) {
		// Not linked to a record like the other popups — "record" here is
		// the ORGANIZATION'S OWN name for it (self-reported, via Org Sync
		// Status Detail); it's Pending/Failed, meaning it hasn't actually
		// reached central yet, so no document with that name exists here
		// to open.
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_org_status_detail',
			args: { organization, reference_doctype, status },
			freeze: true,
			callback: (r) => this.open_popup(`${organization} · ${label} — ${status}`, r.message || []),
		});
	}

	open_org_deletion_popup(organization, reference_doctype, label) {
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_central_deletions',
			args: { filters: { organization, reference_doctype } },
			freeze: true,
			callback: (r) => {
				const rows = r.message || [];
				const columns = [
					{ label: 'Record', render: (row) => frappe.utils.escape_html(row.record) },
					{
						label: 'Deleted At',
						render: (row) => (row.deleted_at ? frappe.datetime.str_to_user(String(row.deleted_at).slice(0, 16)) : ''),
					},
				];
				this.open_popup(`${organization} · ${label} — Deleted`, rows, columns);
			},
		});
	}

	// ---------- intro / shared bits ----------

	make_intro() {
		$(`<div class="nwp-css-intro">What this site has shared with central, and what's still on the way.</div>`).appendTo(
			this.page.body
		);
	}

	make_summary_panel() {
		this.$summary = $('<div></div>').appendTo(this.page.body);
		this.load_summary();
	}

	load_summary() {
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_summary',
			callback: (r) => {
				this.summary_counts = (r.message || {}).counts || {};
				this.maybe_render_summary();
			},
		});
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_deletion_summary',
			callback: (r) => {
				this.deletion_summary = r.message || {};
				this.maybe_render_summary();
			},
		});
	}

	maybe_render_summary() {
		if (!this.summary_counts || !this.deletion_summary) return;
		this.render_summary(this.summary_counts, this.deletion_summary);
	}

	render_summary(counts, deletions) {
		const card = (label, c) => {
			const style = TYPE_STYLE[label] || { bg: '#f1f2f8', fg: '#6b6880', icon: '' };
			return `
				<div class="nwp-stat-card">
					<div class="nwp-stat-card-head">
						<div class="nwp-stat-icon" style="background:${style.bg};">${svg_icon(style.icon, style.fg, 18)}</div>
						<span class="nwp-stat-label">${frappe.utils.escape_html(label)}</span>
					</div>
					<button type="button" class="nwp-stat-main-click" data-label="${label}">
						<div class="nwp-stat-value">${c.sent}</div>
						<div class="nwp-stat-caption">sent to central — click to view</div>
					</button>
					<div class="nwp-chip-row">
						<button class="nwp-chip nwp-chip-warning nwp-chip-btn" data-label="${label}" data-status="Pending">${c.pending} pending</button>
						<button class="nwp-chip nwp-chip-danger nwp-chip-btn" data-label="${label}" data-status="Failed">${c.failed} failed</button>
						<span class="nwp-chip nwp-chip-muted">${c.this_month} this month</span>
					</div>
				</div>`;
		};

		const labels = Object.keys(counts);
		this.$summary.html(`
			<div class="nwp-stat-grid nwp-stat-grid-4">${labels.map((l) => card(l, counts[l])).join('')}</div>
			<div class="nwp-deletion-strip" style="background:${TYPE_STYLE.Deletions.bg};">
				<div class="nwp-stat-icon" style="background:rgba(255,255,255,.65);color:${TYPE_STYLE.Deletions.fg};">${svg_icon(TYPE_STYLE.Deletions.icon, TYPE_STYLE.Deletions.fg, 18)}</div>
				<div class="nwp-deletion-strip-body" style="color:${TYPE_STYLE.Deletions.fg};">
					<div class="nwp-deletion-strip-title">Deletions <span class="nwp-new-tag" style="position:static;">NEW</span></div>
					<div class="nwp-deletion-strip-caption">Records you deleted after they'd already synced to central.</div>
					<div class="nwp-chip-row" style="margin-top:8px;">
						<span class="nwp-chip" style="background:rgba(255,255,255,.65);color:#15803d;">${deletions.sent} sent</span>
						<button class="nwp-chip nwp-chip-warning nwp-chip-btn" data-deletion-status="Pending">${deletions.pending} pending</button>
						<button class="nwp-chip nwp-chip-danger nwp-chip-btn" data-deletion-status="Failed">${deletions.failed} failed</button>
					</div>
				</div>
				<div class="nwp-deletion-strip-value">
					<div class="nwp-stat-value" style="color:${TYPE_STYLE.Deletions.fg};font-size:26px;">${deletions.total}</div>
					<div style="font-size:12px;color:${TYPE_STYLE.Deletions.fg};opacity:.85;">deleted after sync</div>
				</div>
			</div>
		`);

		this.$summary.find('.nwp-stat-main-click').on('click', (e) => {
			this.open_org_type_records_popup($(e.currentTarget).data('label'));
		});
		this.$summary.find('.nwp-chip-btn[data-label]').on('click', (e) => {
			const $btn = $(e.currentTarget);
			this.open_pending_failed_popup($btn.data('label'), $btn.data('status'));
		});
		this.$summary.find('.nwp-chip-btn[data-deletion-status]').on('click', (e) => {
			this.open_deletion_popup($(e.currentTarget).data('deletion-status'));
		});
	}

	make_central_intro() {
		$(`<div class="nwp-css-intro">Data received from every partner organization, all in one place.</div>`).appendTo(
			this.page.body
		);
	}

	make_central_summary_panel() {
		this.$summary = $('<div></div>').appendTo(this.page.body);
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_central_summary',
			callback: (r) => {
				this.central_counts = (r.message || {}).counts || {};
				this.maybe_render_central_summary();
			},
		});
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_central_deletion_summary',
			callback: (r) => {
				this.central_deletion_summary = r.message || {};
				this.maybe_render_central_summary();
			},
		});
	}

	maybe_render_central_summary() {
		if (!this.central_counts || !this.central_deletion_summary) return;
		this.render_central_summary(this.central_counts, this.central_deletion_summary);
	}

	render_central_summary(counts, deletions) {
		const card = (label, c) => {
			const style = TYPE_STYLE[label] || { bg: '#f1f2f8', fg: '#6b6880', icon: '' };
			return `
				<div class="nwp-stat-card nwp-stat-card-clickable" data-label="${label}" style="cursor:pointer;">
					<div class="nwp-stat-card-head">
						<div class="nwp-stat-icon" style="background:${style.bg};">${svg_icon(style.icon, style.fg, 18)}</div>
						<span class="nwp-stat-label">${frappe.utils.escape_html(label)}</span>
					</div>
					<div class="nwp-stat-value">${c.total}</div>
					<div class="nwp-stat-caption">total received — click to view</div>
					<span class="nwp-chip nwp-chip-muted">${c.this_month} this month</span>
				</div>`;
		};

		const labels = Object.keys(counts);
		this.$summary.html(`
			<div class="nwp-stat-grid nwp-stat-grid-4">${labels.map((l) => card(l, counts[l])).join('')}</div>
			<div class="nwp-deletion-strip nwp-deletion-strip-clickable" style="background:${TYPE_STYLE.Deletions.bg};cursor:pointer;">
				<div class="nwp-stat-icon" style="background:rgba(255,255,255,.65);color:${TYPE_STYLE.Deletions.fg};">${svg_icon(TYPE_STYLE.Deletions.icon, TYPE_STYLE.Deletions.fg, 18)}</div>
				<div class="nwp-deletion-strip-body" style="color:${TYPE_STYLE.Deletions.fg};">
					<div class="nwp-deletion-strip-title">Deletions Received <span class="nwp-new-tag" style="position:static;">NEW</span></div>
					<div class="nwp-deletion-strip-caption">Removed on request of an organization — not a failure, just worth knowing about. Click to view.</div>
				</div>
				<div class="nwp-deletion-strip-value">
					<div class="nwp-stat-value" style="color:${TYPE_STYLE.Deletions.fg};font-size:26px;">${deletions.total}</div>
					<div style="font-size:12px;color:${TYPE_STYLE.Deletions.fg};opacity:.85;">${deletions.this_month} this month</div>
				</div>
			</div>
		`);

		this.$summary.find('.nwp-stat-card-clickable').on('click', (e) => {
			this.open_received_records_popup($(e.currentTarget).data('label'));
		});
		this.$summary.find('.nwp-deletion-strip-clickable').on('click', () => this.open_all_deletions_popup());
	}

	make_central_filters() {
		const page = this.page;
		this.organization_field = page.add_field({
			fieldname: 'organization',
			label: 'Organization',
			fieldtype: 'Link',
			options: 'Organization Name',
			change: () => {
				this.refresh_org_status();
			},
		});
		this.hospital_field = page.add_field({
			fieldname: 'hospital',
			label: 'Hospital',
			fieldtype: 'Link',
			options: 'Hospital With Organization',
		});
		this.from_date_field = page.add_field({
			fieldname: 'from_date',
			label: 'Received From',
			fieldtype: 'Date',
		});
		this.to_date_field = page.add_field({
			fieldname: 'to_date',
			label: 'Received To',
			fieldtype: 'Date',
		});
		page.add_menu_item('Export Received Records (CSV)', () => this.export_central_csv());
	}

	export_central_csv() {
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_central_records',
			args: {
				filters: {
					organization: this.organization_field.get_value(),
					hospital: this.hospital_field.get_value(),
					from_date: this.from_date_field.get_value(),
					to_date: this.to_date_field.get_value(),
				},
			},
			freeze: true,
			callback: (r) => {
				const rows = r.message || [];
				if (!rows.length) {
					frappe.msgprint(__('Nothing to export.'));
					return;
				}
				const header = ['Record', 'Type', 'Organization', 'Hospital', 'Received At'];
				const lines = [
					header,
					...rows.map((row) => [row.record, row.type, row.organization || '', row.hospital || '', row.received_at || '']),
				];
				const csv = lines.map((line) => line.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
				const blob = new Blob([csv], { type: 'text/csv' });
				const url = URL.createObjectURL(blob);
				const a = document.createElement('a');
				a.href = url;
				a.download = `central-received-${frappe.datetime.now_date()}.csv`;
				a.click();
				URL.revokeObjectURL(url);
			},
		});
	}

	// ---------- central: all deletions, on demand ----------
	// No standalone table for this — it's the same records already counted
	// in the strip above and the per-organization "Deleted" column below;
	// clicking either opens the exact list instead of keeping a third copy
	// of it permanently on the page.

	open_all_deletions_popup() {
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_central_deletions',
			args: { filters: { organization: this.organization_field.get_value() } },
			freeze: true,
			callback: (r) => {
				const rows = r.message || [];
				const columns = [
					{ label: 'Record', render: (row) => frappe.utils.escape_html(row.record) },
					{ label: 'Type', render: (row) => type_pill(row.type) },
					{ label: 'Organization', render: (row) => frappe.utils.escape_html(row.organization || '') },
					{
						label: 'Deleted At',
						render: (row) => (row.deleted_at ? frappe.datetime.str_to_user(String(row.deleted_at).slice(0, 16)) : ''),
					},
				];
				this.open_popup('Deletions Received', rows, columns);
			},
		});
	}

	// ---------- central: Partner Organizations ----------
	// The full story per organization+type in one place: how much they
	// really have, how much reached us, what's pending/failed and why,
	// and what they deleted after it synced. Replaces three separate
	// tables (received-by-org, reported-status, deletion counts) that
	// each only answered part of the question on their own.

	make_org_status_area() {
		$(`
			<div class="nwp-section-header">
				<div class="nwp-section-icon" style="background:${TYPE_STYLE.Organizations.bg};">${svg_icon(TYPE_STYLE.Organizations.icon, TYPE_STYLE.Organizations.fg, 16)}</div>
				<span class="nwp-section-title">Partner Organizations</span>
				<span class="nwp-new-tag" style="position:static;">NEW</span>
			</div>
		`).appendTo(this.page.body);

		const $card = $('<div class="nwp-css-panel nwp-org-status-card"></div>').appendTo(this.page.body);

		this.$org_status_toolbar = $(`
			<div class="nwp-org-status-toolbar">
				<div class="nwp-popup-search-row">
					<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>
					<input type="text" class="nwp-org-status-search-input" placeholder="Search organization…">
				</div>
				<span class="nwp-org-status-count"></span>
			</div>
		`).appendTo($card);
		this.$org_status_toolbar.find('.nwp-org-status-search-input').on('input', (e) => {
			this.org_status_search = e.target.value;
			this.render_org_status_table();
		});

		this.$org_status_panel = $('<div class="nwp-org-status-body"></div>').appendTo($card);
		this.org_status_search = '';
		this.org_status_show_synced = false;
		this.org_status_expanded = new Set();
	}

	refresh_org_status() {
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_org_status_summary',
			args: { filters: { organization: this.organization_field.get_value() } },
			callback: (r) => {
				this.org_status_rows = r.message || [];
				this.org_status_show_synced = false;
				this.org_status_expanded = new Set();
				this.render_org_status_table();
			},
		});
	}

	// One heading per organization instead of repeating its name on every
	// type row — groups rows that share the same organization (preserving
	// the order they arrived in) into { organization, asOf, rows }.
	_group_by_organization(rows) {
		const groups = [];
		const index = {};
		rows.forEach((row) => {
			if (!(row.organization in index)) {
				index[row.organization] = groups.length;
				groups.push({ organization: row.organization, asOf: row.reported_at, rows: [] });
			}
			groups[index[row.organization]].rows.push(row);
		});
		return groups;
	}

	_org_group_header_html(group, colspan) {
		const asOf = group.asOf ? frappe.datetime.str_to_user(String(group.asOf).slice(0, 16)) : '—';
		const expanded = this.org_status_expanded.has(group.organization);

		// Collapsed by default — but the counts that matter (pending/
		// failed/deleted) still show on the header itself, so collapsing
		// never hides the thing someone actually needs to notice.
		const totalPending = group.rows.reduce((s, r) => s + (r.pending || 0), 0);
		const totalFailed = group.rows.reduce((s, r) => s + (r.failed || 0), 0);
		const totalDeleted = group.rows.reduce((s, r) => s + (r.deleted || 0), 0);
		const glance = [];
		if (totalPending) glance.push(`<span class="nwp-chip nwp-chip-warning">${totalPending} pending</span>`);
		if (totalFailed) glance.push(`<span class="nwp-chip nwp-chip-danger">${totalFailed} failed</span>`);
		if (totalDeleted)
			glance.push(
				`<span class="nwp-chip" style="background:${TYPE_STYLE.Deletions.bg};color:${TYPE_STYLE.Deletions.fg};">${totalDeleted} deleted</span>`
			);

		return `
			<tr class="nwp-org-group-row">
				<td colspan="${colspan}">
					<button type="button" class="nwp-org-group-toggle" data-org="${frappe.utils.escape_html(group.organization)}">
						<svg class="nwp-org-group-chevron" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" style="transform:rotate(${expanded ? '90deg' : '0deg'});transition:transform .15s ease;"><path d="m9 6 6 6-6 6"/></svg>
						<span class="nwp-org-group-name">${frappe.utils.escape_html(group.organization)}</span>
						<span class="nwp-status-asof">as of ${asOf}</span>
						${glance.length ? `<span class="nwp-org-group-glance">${glance.join('')}</span>` : ''}
					</button>
				</td>
			</tr>`;
	}

	_org_status_row_html(row) {
		const recordAttrs = `data-org="${frappe.utils.escape_html(row.organization)}" data-doctype="${row.reference_doctype}" data-label="${row.type}" data-records="1"`;
		const totalChip = `<button class="nwp-chip nwp-chip-total nwp-chip-btn" ${recordAttrs} data-total="${row.total}">${row.total}</button>`;
		const sharedChip = `<button class="nwp-chip nwp-chip-success nwp-chip-btn" ${recordAttrs}>${row.sent}</button>`;
		const pendingCell = row.pending
			? `<button class="nwp-chip nwp-chip-warning nwp-chip-btn" data-org="${frappe.utils.escape_html(row.organization)}" data-doctype="${row.reference_doctype}" data-label="${row.type}" data-status="Pending">${row.pending}</button>`
			: '<span class="nwp-chip nwp-chip-muted">0</span>';
		const failedCell = row.failed
			? `<button class="nwp-chip nwp-chip-danger nwp-chip-btn" data-org="${frappe.utils.escape_html(row.organization)}" data-doctype="${row.reference_doctype}" data-label="${row.type}" data-status="Failed">${row.failed}</button>`
			: '<span class="nwp-chip nwp-chip-muted">0</span>';
		const deletedCell = row.deleted
			? `<button class="nwp-chip nwp-chip-btn" data-org="${frappe.utils.escape_html(row.organization)}" data-doctype="${row.reference_doctype}" data-label="${row.type}" data-deleted="1" style="background:${TYPE_STYLE.Deletions.bg};color:${TYPE_STYLE.Deletions.fg};">${row.deleted}</button>`
			: '<span class="nwp-chip nwp-chip-muted">0</span>';
		const reasonText = row.reason || '—';
		return `
			<tr>
				<td class="nwp-col-type">${type_pill(row.type)}</td>
				<td class="nwp-col-num" style="text-align:right;">${totalChip}</td>
				<td class="nwp-col-num" style="text-align:right;">${sharedChip}</td>
				<td class="nwp-col-num" style="text-align:right;">${pendingCell}</td>
				<td class="nwp-col-num" style="text-align:right;">${failedCell}</td>
				<td class="nwp-col-reason" style="color:#8b8aa0;">
					<span class="nwp-status-reason">${frappe.utils.escape_html(reasonText)}</span>
				</td>
				<td class="nwp-col-num" style="text-align:right;">${deletedCell}</td>
			</tr>`;
	}

	render_org_status_table() {
		const allRows = this.org_status_rows || [];
		if (!allRows.length) {
			this.$org_status_toolbar.hide();
			this.$org_status_panel.html('<div class="text-muted" style="font-size:13px;">No organization has reported its status yet.</div>');
			return;
		}
		this.$org_status_toolbar.show();
		this.$org_status_toolbar
			.find('.nwp-org-status-count')
			.text(`${allRows.length} organization row${allRows.length === 1 ? '' : 's'} reporting`);

		const query = (this.org_status_search || '').trim().toLowerCase();
		const matching = query ? allRows.filter((r) => (r.organization || '').toLowerCase().includes(query)) : allRows;

		// Group first, THEN decide which section an organization belongs
		// to — so one organization's rows (Registration, Claim Form,
		// Budget, Disbursement) always stay together as a single group.
		// An org with even one pending/failed/deleted row shows ALL of
		// its rows under Needs Attention (the already-fine ones just show
		// 0s), rather than splitting it with some types hidden away in
		// the fully-synced section below.
		const needsAttentionRowCount = matching.filter((r) => r.pending || r.failed || r.deleted).length;
		const allGroups = this._group_by_organization(matching);
		const needsAttentionGroups = allGroups.filter((g) => g.rows.some((r) => r.pending || r.failed || r.deleted));
		const fullySyncedGroups = allGroups.filter((g) => !g.rows.some((r) => r.pending || r.failed || r.deleted));

		let html = `
			<div class="nwp-org-status-section-label">
				Needs Attention <span class="nwp-chip nwp-chip-danger">${needsAttentionRowCount} row${needsAttentionRowCount === 1 ? '' : 's'}</span>
			</div>`;

		html += needsAttentionGroups.length
			? `<table class="nwp-status-table">
					<thead>
						<tr>
							<th class="nwp-col-type">Type</th>
							<th class="nwp-col-num" style="text-align:right;">Total</th>
							<th class="nwp-col-num" style="text-align:right;">Shared</th>
							<th class="nwp-col-num" style="text-align:right;">Pending</th>
							<th class="nwp-col-num" style="text-align:right;">Failed</th>
							<th class="nwp-col-reason">Why Pending / Failed</th>
							<th class="nwp-col-num" style="text-align:right;">Deleted</th>
						</tr>
					</thead>
					<tbody>${needsAttentionGroups
						.map(
							(group) =>
								this._org_group_header_html(group, 7) +
								(this.org_status_expanded.has(group.organization)
									? group.rows.map((r) => this._org_status_row_html(r)).join('')
									: '')
						)
						.join('')}</tbody>
				</table>`
			: `<div class="text-muted" style="font-size:12.5px;padding:0 0 14px;">Nothing needs attention${query ? ' matching your search' : ''}.</div>`;

		if (fullySyncedGroups.length) {
			const expanded = !!this.org_status_show_synced;
			const toggleLabel = expanded
				? 'Hide fully synced organizations'
				: `Show all ${fullySyncedGroups.length} fully synced organization${fullySyncedGroups.length === 1 ? '' : 's'}`;
			html += `
				<button class="nwp-org-sync-toggle">
					<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="transform:rotate(${expanded ? '180deg' : '0deg'});transition:transform .15s ease;"><path d="m6 9 6 6 6-6"/></svg>
					<span>${toggleLabel}</span>
				</button>`;
			if (expanded) {
				html += `
					<table class="nwp-status-table">
						<thead>
							<tr>
								<th class="nwp-col-type">Type</th>
								<th class="nwp-col-num" style="text-align:right;">Total</th>
								<th class="nwp-col-num" style="text-align:right;">Shared</th>
							</tr>
						</thead>
						<tbody>${fullySyncedGroups
							.map((group) => {
								if (!this.org_status_expanded.has(group.organization)) {
									return this._org_group_header_html(group, 3);
								}

								const synced_row_html = (row) => `
								<tr>
									<td class="nwp-col-type">${type_pill(row.type)}</td>
									<td class="nwp-col-num" style="text-align:right;"><button class="nwp-chip nwp-chip-total nwp-chip-btn" data-org="${frappe.utils.escape_html(row.organization)}" data-doctype="${row.reference_doctype}" data-label="${row.type}" data-records="1" data-total="${row.total}">${row.total}</button></td>
									<td class="nwp-col-num" style="text-align:right;"><button class="nwp-chip nwp-chip-success nwp-chip-btn" data-org="${frappe.utils.escape_html(row.organization)}" data-doctype="${row.reference_doctype}" data-label="${row.type}" data-records="1">${row.sent}</button></td>
								</tr>`;

								// Budget and Disbursement are always this low-volume (usually just
								// 1 record each) and belong to the same org's financial cycle — one
								// combined row for the pair reads clearer than two near-identical
								// rows each saying "1".
								const budgetRow = group.rows.find((r) => r.type === 'Budget');
								const disbursementRow = group.rows.find((r) => r.type === 'Disbursement');
								const otherRows = group.rows.filter((r) => r.type !== 'Budget' && r.type !== 'Disbursement');

								const combo_chip = (row, cls, value, withTotal) =>
									`<button class="nwp-chip ${cls} nwp-chip-btn" data-org="${frappe.utils.escape_html(row.organization)}" data-doctype="${row.reference_doctype}" data-label="${row.type}" data-records="1"${withTotal ? ` data-total="${row.total}"` : ''}>${value}</button>`;

								let rowsHtml = otherRows.map(synced_row_html).join('');
								if (budgetRow && disbursementRow) {
									rowsHtml += `
								<tr>
									<td class="nwp-col-type">${type_pill('Budget')}<span style="margin:0 2px;color:#c7c5d9;">+</span>${type_pill('Disbursement')}</td>
									<td class="nwp-col-num" style="text-align:right;">${combo_chip(budgetRow, 'nwp-chip-total', budgetRow.total, true)} <span style="color:#c7c5d9;">/</span> ${combo_chip(disbursementRow, 'nwp-chip-total', disbursementRow.total, true)}</td>
									<td class="nwp-col-num" style="text-align:right;">${combo_chip(budgetRow, 'nwp-chip-success', budgetRow.sent, false)} <span style="color:#c7c5d9;">/</span> ${combo_chip(disbursementRow, 'nwp-chip-success', disbursementRow.sent, false)}</td>
								</tr>`;
								} else {
									rowsHtml += [budgetRow, disbursementRow].filter(Boolean).map(synced_row_html).join('');
								}

								return this._org_group_header_html(group, 3) + rowsHtml;
							})
							.join('')}</tbody>
					</table>`;
			}
		}

		this.$org_status_panel.html(html);

		this.$org_status_panel.find('.nwp-chip-btn[data-deleted]').on('click', (e) => {
			const $btn = $(e.currentTarget);
			this.open_org_deletion_popup($btn.data('org'), $btn.data('doctype'), $btn.data('label'));
		});
		this.$org_status_panel.find('.nwp-chip-btn[data-status]').on('click', (e) => {
			const $btn = $(e.currentTarget);
			this.open_org_status_popup($btn.data('org'), $btn.data('doctype'), $btn.data('label'), $btn.data('status'));
		});
		this.$org_status_panel.find('.nwp-chip-btn[data-records]').on('click', (e) => {
			const $btn = $(e.currentTarget);
			this.open_org_records_popup($btn.data('org'), $btn.data('doctype'), $btn.data('label'), $btn.data('total'));
		});
		this.$org_status_panel.find('.nwp-org-sync-toggle').on('click', () => {
			this.org_status_show_synced = !this.org_status_show_synced;
			this.render_org_status_table();
		});
		this.$org_status_panel.find('.nwp-org-group-toggle').on('click', (e) => {
			const org = $(e.currentTarget).data('org');
			if (this.org_status_expanded.has(org)) {
				this.org_status_expanded.delete(org);
			} else {
				this.org_status_expanded.add(org);
			}
			this.render_org_status_table();
		});
	}

	// ---------- org-side: fields panel, recent runs ----------

	make_fields_panel() {
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_shared_fields',
			callback: (r) => {
				const fields = r.message || {};
				const cards = Object.keys(fields)
					.map((key) => {
						const isExcluded = key === 'Excluded By This Organization';
						return `
						<div class="nwp-field-card${isExcluded ? ' nwp-field-warn' : ''}">
							<div class="nwp-field-card-title${isExcluded ? ' nwp-warn-text' : ''}">${frappe.utils.escape_html(key)}</div>
							<div class="nwp-field-card-body">${fields[key].map(frappe.utils.escape_html).join(', ')}</div>
						</div>`;
					})
					.join('');

				$(`
					<div class="nwp-css-panel">
						<div class="nwp-css-tag">Fields We Share With Central</div>
						<div class="nwp-fields-grid">${cards}</div>
						<div class="nwp-never-shared">Never shared: assessment answers, internal remarks, draft/unapproved claims.</div>
					</div>
				`).appendTo(this.page.body);
			},
		});
	}

	make_recent_runs_panel() {
		this.$runs = $('<div class="nwp-css-panel"><div class="nwp-css-tag">Recent Sync Runs</div>Loading…</div>').appendTo(
			this.page.body
		);
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_recent_runs',
			callback: (r) => this.render_recent_runs(r.message || []),
		});
	}

	render_recent_runs(runs) {
		const badgeClass = (status) =>
			status === 'Success' ? 'nwp-badge-success' : status === 'Failed' ? 'nwp-badge-danger' : 'nwp-badge-warning';

		if (!runs.length) {
			this.$runs.html('<div class="nwp-css-tag">Recent Sync Runs</div><div class="text-muted" style="font-size:13px;">No runs logged yet.</div>');
			return;
		}

		const rows = runs
			.map(
				(run) => `
				<tr>
					<td>${frappe.datetime.str_to_user(run.run_at)}</td>
					<td><span class="nwp-badge ${badgeClass(run.status)}">${run.status}</span></td>
					<td>${run.registrations_pushed}</td>
					<td>${run.claims_pushed}</td>
					<td>${run.budgets_pushed || 0}</td>
					<td>${run.disbursements_pushed || 0}</td>
					<td>${run.failed_count}</td>
				</tr>`
			)
			.join('');

		this.$runs.html(`
			<div class="nwp-css-tag">Recent Sync Runs</div>
			<table class="nwp-runs-table">
				<thead><tr><th>When</th><th>Status</th><th>Registrations</th><th>Claims</th><th class="nwp-col-financial">Budgets</th><th class="nwp-col-financial">Disbursements</th><th>Failed</th></tr></thead>
				<tbody>${rows}</tbody>
			</table>
		`);
	}

	make_filters() {
		const page = this.page;
		this.status_field = page.add_field({
			fieldname: 'status',
			label: 'Status',
			fieldtype: 'Select',
			options: '\nSent\nPending\nFailed',
		});
		this.from_date_field = page.add_field({
			fieldname: 'from_date',
			label: 'Sent From',
			fieldtype: 'Date',
		});
		this.to_date_field = page.add_field({
			fieldname: 'to_date',
			label: 'Sent To',
			fieldtype: 'Date',
		});
		page.set_secondary_action('Refresh', () => this.refresh_all());
		page.add_menu_item('Export Patient Rows (CSV)', () => this.export_csv('patient'));
		page.add_menu_item('Export Financial Rows (CSV)', () => this.export_csv('financial'));
	}

	refresh_all() {
		this.load_summary();
		this.refresh_deletions();
	}

	export_csv(group) {
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_status',
			args: {
				filters: {
					group: group,
					status: this.status_field.get_value(),
					from_date: this.from_date_field.get_value(),
					to_date: this.to_date_field.get_value(),
				},
			},
			freeze: true,
			callback: (r) => {
				const rows = r.message || [];
				if (!rows.length) {
					frappe.msgprint(__('Nothing to export.'));
					return;
				}
				const header = ['Record', 'Type', 'Status', 'Why', 'Sent At', 'Last Modified'];
				const lines = [
					header,
					...rows.map((r) => [
						r.record,
						r.type,
						r.status,
						r.reason || r.error || '',
						r.pushed_at || '',
						r.modified || '',
					]),
				];
				const csv = lines.map((line) => line.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
				const blob = new Blob([csv], { type: 'text/csv' });
				const url = URL.createObjectURL(blob);
				const a = document.createElement('a');
				a.href = url;
				a.download = `central-sync-status-${group}-${frappe.datetime.now_date()}.csv`;
				a.click();
				URL.revokeObjectURL(url);
			},
		});
	}

	// Stat-card drill-down (org side): every individual record of this
	// type — Sent, Pending, and Failed alike — with the reason attached
	// for anything not Sent, so Pending/Failed rows are never a dead end.
	open_org_type_records_popup(label) {
		const reference_doctype = LABEL_TO_DOCTYPE[label];
		if (!reference_doctype) return;
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_status',
			args: {
				filters: {
					reference_doctype,
					status: this.status_field.get_value(),
					from_date: this.from_date_field.get_value(),
					to_date: this.to_date_field.get_value(),
				},
			},
			freeze: true,
			callback: (r) => {
				const rows = r.message || [];
				this.ensure_popup();
				this.$popup.find('.nwp-popup-title').text(`${label} — ${rows.length} record${rows.length === 1 ? '' : 's'}`);
				this._records_popup_rows = rows;
				this._records_popup_page = 0;
				this._records_popup_note = '';
				this.render_records_popup(label, 'org');
				this.$popup.css('display', 'flex');
			},
		});
	}

	// ---------- org-side: Deleted After Sync ----------

	make_deletion_table_area() {
		$(`
			<div class="nwp-section-header">
				<div class="nwp-section-icon" style="background:${TYPE_STYLE.Deletions.bg};">${svg_icon(TYPE_STYLE.Deletions.icon, TYPE_STYLE.Deletions.fg, 16)}</div>
				<span class="nwp-section-title">Deleted After Sync</span>
				<span class="nwp-new-tag" style="position:static;">NEW</span>
			</div>
		`).appendTo(this.page.body);
		const $count = $('<div class="text-muted" style="margin:-6px 0 10px;font-size:12.5px;"></div>').appendTo(this.page.body);
		this.$deletions_count = $count;
		this.$deletions_wrapper = $('<div class="nwp-table-wrapper"></div>').appendTo(this.page.body);
	}

	refresh_deletions() {
		this.$deletions_count.text('Loading...');
		frappe.call({
			method: 'nwp.nwp.page.central_sync_status.central_sync_status.get_deletions',
			callback: (r) => {
				const rows = r.message || [];
				this.deletion_rows = rows;
				this.$deletions_count.text(rows.length + ' row(s)');
				this.render_deletion_table(rows);
			},
		});
	}

	render_deletion_table(rows) {
		const columns = [
			{ name: 'Record', width: 150 },
			{ name: 'Type', width: 110 },
			{ name: 'Status', width: 100, align: 'center', format: (v) => status_badge(v) },
			{ name: 'Deleted On', width: 140 },
			{ name: 'Error', width: 220 },
		].map((c) => Object.assign({ editable: false, resizable: true }, c));

		const data = rows.map((row) => ({
			Record: row.record,
			Type: row.type,
			Status: row.status,
			'Deleted On': row.deleted_on ? frappe.datetime.str_to_user(String(row.deleted_on).slice(0, 10)) : '',
			Error: row.error || '',
		}));

		if (this.deletions_datatable) {
			this.deletions_datatable.refresh(data, columns);
			return;
		}
		this.deletions_datatable = new frappe.DataTable(this.$deletions_wrapper.get(0), {
			columns: columns,
			data: data,
			layout: 'fluid',
			cellHeight: 35,
			serialNoColumn: true,
			checkboxColumn: false,
			noDataMessage: __('Nothing deleted after sync yet'),
		});
	}
}
