frappe.pages["claim-quality-checks"].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: "Data Quality & Fraud Checks",
		single_column: true,
	});

	new ClaimQualityChecks(page);
};

// One place to change a check's label/colour/icon if a new check is ever added.
const CHECK_META = {
	"Too Many Subsidies": {
		label: "Too Many Subsidies",
		caption: "Same patient, same hospital, more than 5 Approved claims",
		bg: "#fff1f2",
		fg: "#be123c",
		icon: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
	},
	"Duplicate Invoice Number": {
		label: "Duplicate Invoice Number",
		caption: "Same hospital, same invoice number on more than one claim",
		bg: "#fff7ed",
		fg: "#c2410c",
		icon: '<path d="M7 3h7l5 5v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/>',
	},
	"Same Patient Same Visit": {
		label: "Same Patient, Same Visit",
		caption: "Same patient, hospital and Date of Visit on more than one claim",
		bg: "#fefce8",
		fg: "#a16207",
		icon: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
	},
	"Approved Missing Document": {
		label: "Approved, Missing Document",
		caption: "Marked Approved with no Prescription or Final Bill uploaded",
		bg: "#f0f9ff",
		fg: "#0369a1",
		icon: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="m9 15 2 2 4-4"/>',
	},
};
const CHECK_TYPES = Object.keys(CHECK_META);

const PAGE_SIZE = 100;

function svg_icon(pathData, color, size) {
	return `<svg viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${size}" height="${size}">${pathData}</svg>`;
}

function record_link(doctype, name) {
	const route = frappe.utils.get_form_link(doctype, name);
	return `<a href="${route}" target="_blank" rel="noopener">${frappe.utils.escape_html(
		name
	)}</a>`;
}

function status_chip(status) {
	const cls =
		status === "Open"
			? "nwp-cqc-chip-danger"
			: status === "Resolved"
			? "nwp-cqc-chip-success"
			: "nwp-cqc-chip-muted";
	return `<span class="nwp-cqc-chip ${cls}">${frappe.utils.escape_html(status)}</span>`;
}

class ClaimQualityChecks {
	constructor(page) {
		this.page = page;
		this.filters = { organization: "", check_type: "", status: "Open" };
		this.table_page = 0;
		this.ensure_style();
		this.build();
		this.load_organizations();
		this.refresh();
	}

	ensure_style() {
		if (document.getElementById("nwp-cqc-style")) return;
		const style = document.createElement("style");
		style.id = "nwp-cqc-style";
		style.textContent = `
.nwp-cqc-panel{background:#fff;border:1px solid #f1f0f9;border-radius:14px;box-shadow:0 1px 3px rgba(20,16,60,.05);padding:18px 20px;margin-bottom:16px;}
.nwp-cqc-intro{color:#8b8aa0;font-size:13px;margin:-4px 0 16px;}
.nwp-cqc-header-row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:6px;}
.nwp-cqc-asof{font-size:12px;color:#b2b0c4;}

.nwp-cqc-filters{display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;margin-bottom:4px;}
.nwp-cqc-filter-field{min-width:200px;}

.nwp-cqc-kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px;margin-bottom:16px;}
.nwp-cqc-kpi-card{border:1px solid #f1f0f9;border-radius:14px;padding:16px 18px;background:#fff;box-shadow:0 1px 3px rgba(20,16,60,.05);text-align:left;cursor:pointer;font-family:inherit;width:100%;}
.nwp-cqc-kpi-card.active{border-color:#c7c5d9;box-shadow:0 0 0 2px #eef0fb inset;}
.nwp-cqc-kpi-head{display:flex;align-items:center;gap:10px;margin-bottom:12px;}
.nwp-cqc-kpi-icon{width:34px;height:34px;border-radius:10px;display:flex;align-items:center;justify-content:center;flex-shrink:0;}
.nwp-cqc-kpi-label{font-size:13px;font-weight:600;color:#6b6880;}
.nwp-cqc-kpi-value{font-size:30px;font-weight:800;color:var(--text-color);line-height:1.1;}
.nwp-cqc-kpi-caption{font-size:11.5px;color:#b2b0c4;margin-top:6px;line-height:1.4;}
.nwp-cqc-kpi-total{font-size:12px;color:#8b8aa0;margin-top:2px;}

.nwp-cqc-toolbar{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;flex-wrap:wrap;gap:8px;}
.nwp-cqc-count{font-size:12.5px;color:#8b8aa0;}

.nwp-cqc-table{width:100%;border-collapse:collapse;font-size:12.5px;}
.nwp-cqc-table th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.3px;color:#fff;font-weight:700;padding:10px 12px;background:#4f46e5;}
.nwp-cqc-table th:first-child{border-top-left-radius:8px;}
.nwp-cqc-table th:last-child{border-top-right-radius:8px;}
.nwp-cqc-table td{padding:10px 12px;border-bottom:1px solid #f4f3fa;vertical-align:top;color:var(--text-color);}
.nwp-cqc-table tr:last-child td{border-bottom:none;}
.nwp-cqc-col-detail{color:#6b6880;max-width:280px;}
.nwp-cqc-chip{font-size:11px;font-weight:600;padding:4px 10px;border-radius:999px;display:inline-block;}
.nwp-cqc-chip-danger{background:#fdeaea;color:#d1403a;}
.nwp-cqc-chip-success{background:#e7f8ef;color:#15803d;}
.nwp-cqc-chip-muted{background:#f1f2f8;color:#8b8aa0;}
.nwp-cqc-type-pill{font-size:11px;font-weight:600;padding:3px 9px;border-radius:999px;white-space:nowrap;}
.nwp-cqc-status-select{font-size:12px;}

.nwp-cqc-pager{display:flex;align-items:center;justify-content:center;gap:12px;margin-top:14px;}
.nwp-cqc-page-btn{border:1px solid #e3e1f0;background:#fff;border-radius:8px;padding:5px 12px;font-size:12.5px;cursor:pointer;}
.nwp-cqc-page-btn:disabled{opacity:.4;cursor:default;}
.nwp-cqc-page-info{font-size:12px;color:#8b8aa0;}
.nwp-cqc-empty{color:#8b8aa0;font-size:13px;padding:20px 0;text-align:center;}
`;
		document.head.appendChild(style);
	}

	build() {
		this.page.set_secondary_action("Recompute Now", () => this.recompute());

		$(`
			<div class="nwp-cqc-header-row">
				<div class="nwp-cqc-intro">Automatic checks across every partner organization's claims — flags are reviewed here, not auto-fixed.</div>
				<span class="nwp-cqc-asof"></span>
			</div>
		`).appendTo(this.page.body);
		this.$asof = this.page.body.find(".nwp-cqc-asof");

		const $filterPanel = $('<div class="nwp-cqc-panel nwp-cqc-filters"></div>').appendTo(
			this.page.body
		);

		this.organization_field = frappe.ui.form.make_control({
			df: {
				fieldtype: "Select",
				label: "Organization",
				fieldname: "organization",
				options: ["", "All Organizations"],
			},
			parent: $('<div class="nwp-cqc-filter-field"></div>').appendTo($filterPanel),
			render_input: true,
		});
		this.organization_field.set_value("All Organizations");
		this.organization_field.$input.on("change", () => {
			this.filters.organization =
				this.organization_field.get_value() === "All Organizations"
					? ""
					: this.organization_field.get_value();
			this.table_page = 0;
			this.refresh();
		});

		this.status_field = frappe.ui.form.make_control({
			df: {
				fieldtype: "Select",
				label: "Status",
				fieldname: "status",
				options: ["Open", "Resolved", "Ignored", "All Statuses"],
			},
			parent: $('<div class="nwp-cqc-filter-field"></div>').appendTo($filterPanel),
			render_input: true,
		});
		this.status_field.set_value("Open");
		this.status_field.$input.on("change", () => {
			this.filters.status =
				this.status_field.get_value() === "All Statuses"
					? ""
					: this.status_field.get_value();
			this.table_page = 0;
			this.render_table();
		});

		this.$kpi_grid = $('<div class="nwp-cqc-kpi-grid"></div>').appendTo(this.page.body);
		CHECK_TYPES.forEach((check_type) => {
			const meta = CHECK_META[check_type];
			const $card = $(`
				<button type="button" class="nwp-cqc-kpi-card" data-check="${check_type}">
					<div class="nwp-cqc-kpi-head">
						<div class="nwp-cqc-kpi-icon" style="background:${meta.bg};">${svg_icon(
				meta.icon,
				meta.fg,
				16
			)}</div>
						<span class="nwp-cqc-kpi-label">${meta.label}</span>
					</div>
					<div class="nwp-cqc-kpi-value">—</div>
					<div class="nwp-cqc-kpi-total"></div>
					<div class="nwp-cqc-kpi-caption">${meta.caption}</div>
				</button>
			`).appendTo(this.$kpi_grid);
			$card.on("click", () => {
				this.filters.check_type = this.filters.check_type === check_type ? "" : check_type;
				this.table_page = 0;
				this.render_kpis();
				this.render_table();
			});
		});

		const $tableCard = $('<div class="nwp-cqc-panel"></div>').appendTo(this.page.body);
		this.$toolbar = $(`
			<div class="nwp-cqc-toolbar">
				<span class="nwp-cqc-count"></span>
				<button class="btn btn-default btn-xs nwp-cqc-export-btn">Export CSV</button>
			</div>
		`).appendTo($tableCard);
		this.$toolbar.find(".nwp-cqc-export-btn").on("click", () => this.export_csv());
		this.$table_area = $("<div></div>").appendTo($tableCard);
	}

	load_organizations() {
		frappe.call({
			method: "nwp.nwp.doctype.claim_quality_flag.claim_quality_flag.get_organizations",
			callback: (r) => {
				const orgs = r.message || [];
				this.organization_field.df.options = ["All Organizations", ...orgs];
				this.organization_field.set_options();
			},
		});
	}

	recompute() {
		frappe.call({
			method: "nwp.nwp.doctype.claim_quality_flag.claim_quality_flag.recompute_all",
			freeze: true,
			freeze_message: __("Checking…"),
			callback: () => {
				frappe.show_alert({ message: __("Recomputed"), indicator: "green" });
				this.load_organizations();
				this.refresh();
			},
		});
	}

	refresh() {
		frappe.call({
			method: "nwp.nwp.doctype.claim_quality_flag.claim_quality_flag.get_summary",
			args: { organization: this.filters.organization || undefined },
			callback: (r) => {
				this.summary_rows = r.message || [];
				this.render_kpis();
			},
		});
		frappe.call({
			method: "nwp.nwp.doctype.claim_quality_flag.claim_quality_flag.get_flags",
			args: { organization: this.filters.organization || undefined },
			callback: (r) => {
				this.all_rows = r.message || [];
				const latest = this.all_rows.reduce(
					(max, row) => (row.flagged_at > max ? row.flagged_at : max),
					""
				);
				this.$asof.text(
					latest
						? `Last checked: ${frappe.datetime.str_to_user(
								String(latest).slice(0, 16)
						  )}`
						: ""
				);
				this.render_table();
			},
		});
	}

	render_kpis() {
		const rows = this.summary_rows || [];
		CHECK_TYPES.forEach((check_type) => {
			const matching = rows.filter((r) => r.check_type === check_type);
			const open = matching.reduce((s, r) => s + (r.open_count || 0), 0);
			const total = matching.reduce((s, r) => s + (r.total_count || 0), 0);
			const $card = this.$kpi_grid.find(`.nwp-cqc-kpi-card[data-check="${check_type}"]`);
			$card.find(".nwp-cqc-kpi-value").text(open);
			$card.find(".nwp-cqc-kpi-total").text(`${total} total`);
			$card.toggleClass("active", this.filters.check_type === check_type);
		});
	}

	_filtered_rows() {
		return (this.all_rows || []).filter((r) => {
			if (this.filters.check_type && r.check_type !== this.filters.check_type) return false;
			if (this.filters.status && r.status !== this.filters.status) return false;
			return true;
		});
	}

	render_table() {
		const rows = this._filtered_rows();
		this.$toolbar
			.find(".nwp-cqc-count")
			.text(`${rows.length} flag${rows.length === 1 ? "" : "s"}`);

		if (!rows.length) {
			this.$table_area.html(
				'<div class="nwp-cqc-empty">No flags match the current filters.</div>'
			);
			return;
		}

		const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
		const page = Math.min(this.table_page, totalPages - 1);
		this.table_page = page;
		const visible = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

		const body = visible
			.map((row) => {
				const meta = CHECK_META[row.check_type] || {
					bg: "#f1f2f8",
					fg: "#6b6880",
					label: row.check_type,
				};
				const typePill = `<span class="nwp-cqc-type-pill" style="background:${
					meta.bg
				};color:${meta.fg};">${frappe.utils.escape_html(meta.label)}</span>`;
				const claimLinks = (row.claims_involved || "")
					.split(",")
					.map((c) => c.trim())
					.filter(Boolean)
					.map((c) => record_link("Patient Claim Form", c))
					.join(", ");
				const statusSelect = `
					<select class="nwp-cqc-status-select" data-name="${row.name}">
						<option value="Open" ${row.status === "Open" ? "selected" : ""}>Open</option>
						<option value="Resolved" ${row.status === "Resolved" ? "selected" : ""}>Resolved</option>
						<option value="Ignored" ${row.status === "Ignored" ? "selected" : ""}>Ignored</option>
					</select>`;
				return `
				<tr>
					<td>${frappe.utils.escape_html(row.organization || "")}</td>
					<td>${frappe.utils.escape_html(row.hospital || "")}</td>
					<td>${typePill}</td>
					<td class="nwp-cqc-col-detail">${frappe.utils.escape_html(row.detail || "")}</td>
					<td>${claimLinks}</td>
					<td>${row.flagged_at ? frappe.datetime.str_to_user(String(row.flagged_at).slice(0, 16)) : ""}</td>
					<td>${statusSelect}</td>
				</tr>`;
			})
			.join("");

		this.$table_area.html(`
			<table class="nwp-cqc-table">
				<thead>
					<tr>
						<th>Organization</th>
						<th>Hospital</th>
						<th>Check</th>
						<th>Detail</th>
						<th>Claims</th>
						<th>Flagged At</th>
						<th>Status</th>
					</tr>
				</thead>
				<tbody>${body}</tbody>
			</table>
			${
				totalPages > 1
					? `<div class="nwp-cqc-pager">
					<button class="nwp-cqc-page-btn" data-dir="prev" ${
						page === 0 ? "disabled" : ""
					}>&larr; Previous</button>
					<span class="nwp-cqc-page-info">${page * PAGE_SIZE + 1}–${Math.min(
							(page + 1) * PAGE_SIZE,
							rows.length
					  )} of ${rows.length}</span>
					<button class="nwp-cqc-page-btn" data-dir="next" ${
						page >= totalPages - 1 ? "disabled" : ""
					}>Next &rarr;</button>
				</div>`
					: ""
			}
		`);

		this.$table_area.find(".nwp-cqc-page-btn").on("click", (e) => {
			const dir = $(e.currentTarget).data("dir");
			this.table_page = page + (dir === "next" ? 1 : -1);
			this.render_table();
		});

		this.$table_area.find(".nwp-cqc-status-select").on("change", (e) => {
			const $sel = $(e.currentTarget);
			const name = $sel.data("name");
			const status = $sel.val();
			frappe.call({
				method: "nwp.nwp.doctype.claim_quality_flag.claim_quality_flag.set_flag_status",
				args: { name, status },
				callback: () => {
					frappe.show_alert({ message: __("Updated"), indicator: "green" });
					const row = (this.all_rows || []).find((r) => r.name === name);
					if (row) row.status = status;
					this.render_kpis();
					this.refresh_summary_only();
				},
			});
		});
	}

	refresh_summary_only() {
		frappe.call({
			method: "nwp.nwp.doctype.claim_quality_flag.claim_quality_flag.get_summary",
			args: { organization: this.filters.organization || undefined },
			callback: (r) => {
				this.summary_rows = r.message || [];
				this.render_kpis();
			},
		});
	}

	// Formula-injection guard: a cell starting with = + - @ or a tab/CR is
	// prefixed with a quote so a spreadsheet never executes it as a formula.
	_csv_cell(value) {
		let v = value === null || value === undefined ? "" : String(value);
		if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
		return `"${v.replace(/"/g, '""')}"`;
	}

	export_csv() {
		const rows = this._filtered_rows();
		const header = [
			"Organization",
			"Hospital",
			"Check Type",
			"Detail",
			"Claims Involved",
			"Flagged At",
			"Status",
		];
		const lines = [
			header,
			...rows.map((r) => [
				r.organization,
				r.hospital,
				r.check_type,
				r.detail,
				r.claims_involved,
				r.flagged_at,
				r.status,
			]),
		];
		const csv = lines.map((line) => line.map((v) => this._csv_cell(v)).join(",")).join("\n");
		const blob = new Blob([csv], { type: "text/csv" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `claim-quality-flags-${frappe.datetime.now_date()}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	}
}
