// Data Quality: the checks central runs on every organization's claims,
// one place to review them, and the patients worth a closer look (most
// claims, highest amounts). Central site only; every number comes from
// the server.
frappe.pages["data-quality"].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: __("Data Quality"),
		single_column: true,
	});
	wrapper.data_quality = new DataQuality(page);
};

const QUALITY_METHOD = "nwp.nwp.doctype.claim_quality_flag.claim_quality_flag.";

// The checks, as people read them. One place to add a new check.
const QUALITY_CHECKS = [
	{
		key: "Too Many Subsidies",
		label: "Same patient claimed too many times",
		question: "More than 5 approved claims for one patient at the same hospital",
	},
	{
		key: "Duplicate Invoice Number",
		label: "Same bill used twice",
		question: "One invoice number used on more than one claim",
	},
	{
		key: "Same Patient Same Visit",
		label: "Same visit claimed twice",
		question:
			"Same patient, same visit date, more than one claim — and NWP pays, or the same bill amount repeats",
	},
	{
		key: "Approved Missing Document",
		label: "Approved without invoice bill",
		question: "Claim approved but the invoice bill (final bill) is not uploaded",
	},
];

// Flag statuses as stored -> as people read them.
const FLAG_STATUS = {
	Open: "Needs checking",
	Resolved: "Fixed",
	Ignored: "Looks fine",
	"Ask Hospital": "Sent to hospital",
	"Suspected Fraud": "Suspected fraud",
};

// The three decisions a reviewer makes (stored as the flag's status).
const DECISIONS = [
	{ status: "Ignored", label: "Looks fine", tone: "ok" },
	{ status: "Ask Hospital", label: "Ask hospital to fix", tone: "warn" },
	{ status: "Suspected Fraud", label: "Suspected fraud", tone: "danger" },
];

// Review levels, set by get_review from the NWP money on the claims.
const LEVELS = [
	{ key: "High", hint: "NWP paid money and more than one problem", tone: "danger" },
	{ key: "Medium", hint: "NWP paid money, one problem", tone: "warn" },
	{ key: "Low", hint: "NWP paid ₹0 — no money has gone out", tone: "muted" },
];

// How the patient list can be ordered (the server accepts only these).
const PATIENT_SORTS = [
	{ key: "claims", label: "Most claims" },
	{ key: "nwp", label: "Highest NWP share" },
	{ key: "bill", label: "Highest bill" },
];

function decision_tone(status) {
	return (
		{ Ignored: "ok", Resolved: "ok", "Ask Hospital": "warn", "Suspected Fraud": "danger" }[
			status
		] || "muted"
	);
}

// "PCID-1, PCID-2" -> ['PCID-1', 'PCID-2']
function claim_list(flag) {
	return String(flag.claims_involved || "")
		.split(",")
		.map((c) => c.trim())
		.filter(Boolean);
}

function cint_js(value) {
	return parseInt(value, 10) || 0;
}

const ICONS = {
	alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5h.01"/>',
	clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
	check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.5"/>',
	building:
		'<path d="M4 20V8l8-4 8 4v12M9 20v-4h6v4M8.5 10h.01M12 10h.01M15.5 10h.01M8.5 13.5h.01M12 13.5h.01M15.5 13.5h.01"/>',
	inbox: '<path d="M4 13.5 6.2 5h11.6L20 13.5V19H4z"/><path d="M4 13.5h4.5l1.2 2.2h4.6l1.2-2.2H20"/>',
	list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
	user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
	send: '<path d="M21 3 10 14M21 3l-7 18-4-7-7-4z"/>',
	download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
};

function icon(name) {
	return `<svg class="dq-icon" viewBox="0 0 24 24" aria-hidden="true">${
		ICONS[name] || ""
	}</svg>`;
}

function esc(value) {
	return frappe.utils.escape_html(String(value == null ? "" : value));
}

function fmt(value) {
	return (Number(value) || 0).toLocaleString("en-IN");
}

function fmt_datetime(value) {
	return value ? moment(String(value)).format("D MMM YYYY, HH:mm") : "";
}

function fmt_date(value) {
	return value ? moment(String(value)).format("D MMM YYYY") : "—";
}

function money(value) {
	return `₹${fmt(Math.round(Number(value) || 0))}`;
}

// ₹12.4 L / ₹1.2 Cr on cards; tables show the full value.
function money_short(value) {
	const n = Math.round(Number(value) || 0);
	if (n >= 1e7) return `₹${(n / 1e7).toFixed(1)} Cr`;
	if (n >= 1e5) return `₹${(n / 1e5).toFixed(1)} L`;
	return money(n);
}

function record_link(doctype, name) {
	return `<a href="${frappe.utils.get_form_link(
		doctype,
		name
	)}" target="_blank" rel="noopener">${esc(name)}</a>`;
}

// One patient's claims (Patient ID is per hospital) in a new tab.
function patient_claims_url(row) {
	const q = new URLSearchParams({ patient_id: row.patient_id, organization_copy: row.hospital });
	return `/app/patient-claim-form?${q.toString()}`;
}

// Spreadsheet apps run a cell starting with = + - @ as a formula; a
// leading quote keeps it plain text.
function csv_cell(value) {
	let text = String(value == null ? "" : value);
	if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
	return `"${text.replace(/"/g, '""')}"`;
}

function download_csv(filename, header, rows) {
	if (!rows.length) {
		frappe.msgprint(__("Nothing to export."));
		return;
	}
	const csv = [header, ...rows].map((line) => line.map(csv_cell).join(",")).join("\n");
	const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
	const a = document.createElement("a");
	a.href = url;
	a.download = filename;
	a.click();
	URL.revokeObjectURL(url);
}

// 1 April of the financial year today falls in.
function financial_year_start() {
	const today = moment();
	const year = today.month() >= 3 ? today.year() : today.year() - 1;
	return `${year}-04-01`;
}

class DataQuality {
	constructor(page) {
		this.page = page;
		this.ensure_style();
		this.rv = {
			tab: "open",
			level: "",
			hospital: "",
			page: 0,
			selected: new Set(),
			view: "list",
		};
		this.pt = { sort: "claims", page: 0, data: null, token: 0 };
		this.$root = $('<div class="dq-page"></div>').appendTo(page.body);
		this.build();
		this.load_all();
	}

	// ---------- layout ----------

	build() {
		this.page.set_primary_action(__("Run checks again"), () => this.rerun_checks());
		this.page.set_secondary_action(__("Refresh"), () => this.load_all());
		this.page.add_menu_item(__("Export problems (CSV)"), () => this.export_flags());
		this.page.add_menu_item(__("Export patients (CSV)"), () => this.export_patients());
		this.page.add_menu_item(__("Central Sync Status"), () =>
			frappe.set_route("central-sync-status")
		);

		this.organization_field = this.page.add_field({
			fieldname: "organization",
			label: __("Organization"),
			fieldtype: "Link",
			options: "Organization Name",
			change: () => this.load_all(),
		});
		this.hospital_field = this.page.add_field({
			fieldname: "hospital",
			label: __("Hospital"),
			fieldtype: "Link",
			options: "Hospital With Organization",
			change: () => {
				this.rv.hospital = this.hospital_field.get_value() || "";
				this.rv.page = 0;
				if (this.flag_rows) this.render_review();
				this.load_patients();
			},
		});
		this.from_field = this.page.add_field({
			fieldname: "from_date",
			label: __("Visits from"),
			fieldtype: "Date",
			default: financial_year_start(),
			change: () => this.load_patients(),
		});
		this.to_field = this.page.add_field({
			fieldname: "to_date",
			label: __("Visits to"),
			fieldtype: "Date",
			change: () => this.load_patients(),
		});

		this.$context = $(
			'<div class="dq-context"><span class="dq-scope"></span><span class="dq-updated"></span></div>'
		).appendTo(this.$root);
		this.$dq_top = $('<div class="dq-rv-top"></div>').appendTo(this.$root);

		this.$tabs = $(`
			<div class="dq-tabs" role="tablist">
				<button type="button" class="dq-tab" role="tab" data-tab="problems">${icon("list")}<span>${__(
			"Problems to check"
		)}</span><span class="dq-tab-count" data-count="problems"></span></button>
				<button type="button" class="dq-tab" role="tab" data-tab="patients">${icon("user")}<span>${__(
			"Patients"
		)}</span><span class="dq-tab-count dq-tab-count-plain" data-count="patients"></span></button>
				<button type="button" class="dq-tab" role="tab" data-tab="send">${icon("send")}<span>${__(
			"Send back to hospital"
		)}</span><span class="dq-tab-count dq-tab-count-plain" data-count="send"></span></button>
			</div>`).appendTo(this.$root);
		this.$tabs
			.find(".dq-tab")
			.on("click", (e) => this.show_tab($(e.currentTarget).data("tab")));

		this.$panel = {
			problems: $('<div class="dq-panel" role="tabpanel"></div>').appendTo(this.$root),
			patients: $('<div class="dq-panel" role="tabpanel"></div>').appendTo(this.$root),
			send: $('<div class="dq-panel" role="tabpanel"></div>').appendTo(this.$root),
		};
		this.rv_block = this.block(
			"Problems to check",
			"",
			this.$panel.problems,
			" ",
			`<span class="dq-badge">${__("All time")}</span>`
		);
		this.$pt_kpis = $('<div class="dq-kpis"></div>').appendTo(this.$panel.patients);
		this.pt_block = this.block(
			"Patients to look at",
			"",
			this.$panel.patients,
			"One row per patient at one hospital. Click a patient to open all their claims in a new tab."
		);
		this.send_block = this.block(
			"Send back to the hospital",
			"",
			this.$panel.send,
			'Problems you marked "Ask hospital to fix", one list per hospital.'
		);
		this.show_tab("problems");
	}

	show_tab(tab) {
		this.tab = tab;
		this.$tabs.find(".dq-tab").each((_, el) => {
			const on = $(el).data("tab") === tab;
			$(el)
				.toggleClass("active", on)
				.attr("aria-selected", on ? "true" : "false");
		});
		Object.entries(this.$panel).forEach(([key, $p]) => $p.toggle(key === tab));
	}

	set_count(key, n) {
		this.$tabs
			.find(`[data-count="${key}"]`)
			.text(n ? fmt(n) : "")
			.toggleClass("dq-tab-count-zero", !n);
	}

	skeleton(lines = 4) {
		return `<div class="dq-pad">${Array.from(
			{ length: lines },
			(_, i) => `<div class="dq-skel" style="width:${92 - i * 11}%"></div>`
		).join("")}</div>`;
	}

	block(title, extra = "", $parent = this.$root, subtitle = "", badge = "") {
		const $block = $(`
			<section class="dq-block">
				<div class="dq-block-head">
					<div class="dq-block-titles">
						<h3>${esc(title)}</h3>${badge}
						<div class="dq-block-sub dq-muted">${esc(subtitle)}</div>
					</div>
					${extra}
				</div>
				<div class="dq-block-body">${this.skeleton()}</div>
			</section>
		`).appendTo($parent);
		return { $block, $body: $block.find(".dq-block-body") };
	}

	show_error($body, retry) {
		$body.html(
			`<div class="dq-pad dq-error">${icon("alert")}<span>${__(
				"Couldn't load this section."
			)}</span> <button type="button" class="btn btn-default btn-xs">${__(
				"Retry"
			)}</button></div>`
		);
		$body.find(".btn").on("click", retry);
	}

	empty($body, message) {
		$body.html(`<div class="dq-empty">${icon("inbox")}<div>${esc(message)}</div></div>`);
	}

	filters() {
		return {
			organization: this.organization_field.get_value() || undefined,
			hospital: this.hospital_field.get_value() || undefined,
			from_date: this.from_field.get_value() || undefined,
			to_date: this.to_field.get_value() || undefined,
		};
	}

	render_context() {
		const f = this.filters();
		const where =
			[f.organization, f.hospital].filter(Boolean).join(" · ") || "All organizations";
		const when =
			f.from_date || f.to_date
				? `visits ${f.from_date ? fmt_date(f.from_date) : "from the start"} – ${
						f.to_date ? fmt_date(f.to_date) : "today"
				  }`
				: "all visits";
		this.$context.find(".dq-scope").text(`${where} · patients: ${when} · problems: all time`);
	}

	mark_updated() {
		this.$context
			.find(".dq-updated")
			.text(`${__("Updated")} ${frappe.datetime.now_time().slice(0, 5)}`);
	}

	load_all() {
		this.render_context();
		this.load_quality();
		this.load_patients();
	}

	load_quality() {
		const organization = this.organization_field.get_value() || undefined;
		this.$root.addClass("dq-refreshing");
		frappe
			.xcall(QUALITY_METHOD + "get_review", { organization })
			.then((review) => {
				review = review || {};
				this.flag_rows = review.items || [];
				this.review_week = review.week || {};
				this.review_paused = review.paused || [];
				this.quality_denied = false;
				this.rv.selected.clear();
				this.render_review();
				this.mark_updated();
			})
			.catch(() => {
				this.flag_rows = [];
				this.quality_denied = true;
				this.render_review();
			})
			.finally(() => this.$root.removeClass("dq-refreshing"));
	}

	// ---------- patients ----------

	load_patients() {
		this.render_context();
		const token = ++this.pt.token;
		this.$panel.patients.addClass("dq-refreshing");
		frappe
			.xcall(
				QUALITY_METHOD + "get_patients",
				{ ...this.filters(), sort: this.pt.sort },
				"GET"
			)
			.then((data) => {
				if (token !== this.pt.token) return;
				this.pt.data = data || {};
				this.pt.page = 0;
				this.render_patients();
				this.mark_updated();
			})
			.catch(() => {
				if (token !== this.pt.token) return;
				this.$pt_kpis.empty();
				this.show_error(this.pt_block.$body, () => this.load_patients());
			})
			.finally(
				() => token === this.pt.token && this.$panel.patients.removeClass("dq-refreshing")
			);
	}

	render_patient_kpis(d) {
		const cards = [
			{
				key: "patients",
				label: "Patients with claims",
				value: fmt(d.patients),
				note: `${fmt(d.claims)} claims in the visit dates chosen`,
			},
			{
				key: "many",
				label: `More than ${fmt(d.too_many)} approved claims`,
				value: fmt(d.many_claims),
				note: d.many_claims
					? "Same patient, same hospital — worth a look"
					: "No patient above the limit",
				alert: d.many_claims > 0,
				action: () => this.set_patient_sort("claims"),
			},
			{
				key: "bill",
				label: "Total bill",
				value: money_short(d.bill),
				note: "All claims in the visit dates chosen",
			},
			{
				key: "nwp",
				label: "NWP share",
				value: money_short(d.nwp),
				note: "What NWP pays on these claims",
			},
		];
		this.$pt_kpis.html(
			cards
				.map((c) => {
					const tag = c.action ? 'button type="button"' : "div";
					const close = c.action ? "button" : "div";
					return `<${tag} class="dq-kpi ${c.alert ? "dq-kpi-alert" : ""} ${
						c.action ? "dq-clickable" : ""
					}" data-kpi="${c.key}" ${
						c.action ? `aria-label="${esc(`View: ${c.label}`)}"` : ""
					}>
						<div class="dq-kpi-label">${esc(c.label)}</div>
						<div class="dq-kpi-value">${esc(c.value)}</div>
						<div class="dq-kpi-note">${esc(c.note)}${
						c.action ? '<span class="dq-kpi-arrow" aria-hidden="true">→</span>' : ""
					}</div>
					</${close}>`;
				})
				.join("")
		);
		this.$pt_kpis.find(".dq-clickable").on("click", (e) => {
			const c = cards.find((x) => x.key === $(e.currentTarget).data("kpi"));
			if (c && c.action) c.action();
		});
	}

	set_patient_sort(sort) {
		if (this.pt.sort === sort) return;
		this.pt.sort = sort;
		this.load_patients();
	}

	render_patients() {
		const PAGE = 25;
		const d = this.pt.data || {};
		const rows = d.rows || [];
		this.set_count("patients", d.patients);
		this.render_patient_kpis(d);
		const pages = Math.max(1, Math.ceil(rows.length / PAGE));
		this.pt.page = Math.min(this.pt.page, pages - 1);
		const visible = rows.slice(this.pt.page * PAGE, (this.pt.page + 1) * PAGE);
		const too_many = cint_js(d.too_many);

		const sorts = `<div class="dq-segmented" role="group" aria-label="${__(
			"Order patients by"
		)}">
			${PATIENT_SORTS.map(
				(s) =>
					`<button type="button" class="dq-seg ${
						this.pt.sort === s.key ? "active" : ""
					}" aria-pressed="${this.pt.sort === s.key}" data-sort="${s.key}">${esc(
						__(s.label)
					)}</button>`
			).join("")}
		</div>`;
		const shown =
			d.patients > rows.length
				? `Top ${fmt(rows.length)} of ${fmt(d.patients)} patients`
				: `${fmt(d.patients)} patient${d.patients === 1 ? "" : "s"}`;
		const toolbar = `<div class="dq-toolbar">${sorts}<span class="dq-muted dq-count">${shown}</span>
			<button type="button" class="btn btn-default btn-xs dq-pt-export">${icon("download")} ${__(
			"Export"
		)}</button></div>`;

		const status_pills = (r) =>
			[
				[r.approved, "Approved", "ok"],
				[r.pending, "Waiting", "muted"],
				[r.rejected, "Rejected", "danger"],
			]
				.filter(([n]) => cint_js(n))
				.map(
					([n, label, tone]) =>
						`<span class="dq-pill dq-tone-${tone}">${fmt(n)} ${label}</span>`
				)
				.join(" ");

		const table = !rows.length
			? `<div class="dq-empty">${icon("inbox")}<div>${__(
					"No claims for these filters. Try a wider date range or another hospital."
			  )}</div></div>`
			: `<div class="dq-tablewrap"><table class="dq-table dq-pt-table">
				<colgroup><col style="width:22%"><col style="width:17%"><col style="width:20%"><col style="width:8%"><col style="width:11%"><col style="width:10%"><col style="width:12%"></colgroup>
				<thead><tr>
					<th>${__("Patient")}</th><th>${__("Hospital")}</th><th>${__("Claims")}</th>
					<th class="dq-r">${__("Visit days")}</th><th class="dq-r">${__("Total bill")}</th>
					<th class="dq-r">${__("NWP share")}</th><th class="dq-r">${__("Last visit")}</th>
				</tr></thead>
				<tbody>${visible
					.map((r) => {
						const many = cint_js(r.approved) > too_many;
						return `<tr class="dq-pt-row ${many ? "dq-pt-many" : ""}" data-url="${esc(
							patient_claims_url(r)
						)}" tabindex="0">
						<td><a class="dq-pt-name" href="${esc(patient_claims_url(r))}" target="_blank" rel="noopener">${
							r.patient_name
								? esc(r.patient_name)
								: `<span class="dq-muted">${__("Name not synced")}</span>`
						}</a><div class="dq-sub">${esc(
							[r.patient_id, [r.age, r.gender].filter(Boolean).join(" · ")]
								.filter(Boolean)
								.join(" · ")
						)}</div></td>
						<td><div class="dq-clip">${esc(r.hospital)}</div><div class="dq-sub dq-clip">${esc(
							r.organization || ""
						)}</div></td>
						<td><div class="dq-claims-n"><b>${fmt(r.claims)}</b> ${
							cint_js(r.claims) === 1 ? __("claim") : __("claims")
						}${
							many
								? ` <span class="dq-pill dq-tone-danger">${__(
										"More than {0} approved",
										[fmt(too_many)]
								  )}</span>`
								: ""
						}</div><div class="dq-pills">${status_pills(r)}</div></td>
						<td class="dq-r">${fmt(r.visit_days)}</td>
						<td class="dq-r">${money(r.bill)}</td>
						<td class="dq-r ${Number(r.nwp) ? "dq-strong" : "dq-muted"}">${money(r.nwp)}</td>
						<td class="dq-r dq-nowrap">${fmt_date(r.last_visit)}</td>
					</tr>`;
					})
					.join("")}</tbody>
			</table></div>`;

		const pager =
			pages > 1
				? `<div class="dq-pager">
					<button type="button" class="btn btn-default btn-xs" data-dir="-1" ${
						this.pt.page === 0 ? "disabled" : ""
					}>${__("Previous")}</button>
					<span class="dq-muted">${fmt(this.pt.page * PAGE + 1)}–${fmt(
						Math.min((this.pt.page + 1) * PAGE, rows.length)
				  )} of ${fmt(rows.length)}</span>
					<button type="button" class="btn btn-default btn-xs" data-dir="1" ${
						this.pt.page >= pages - 1 ? "disabled" : ""
					}>${__("Next")}</button>
				</div>`
				: "";

		const $b = this.pt_block.$body;
		$b.html(`${toolbar}${table}${pager}`);
		$b.find(".dq-seg").on("click", (e) =>
			this.set_patient_sort($(e.currentTarget).data("sort"))
		);
		$b.find(".dq-pt-export").on("click", () => this.export_patients());
		$b.find(".dq-pt-row").on("click", (e) => {
			if ($(e.target).closest("a, button").length) return;
			window.open($(e.currentTarget).data("url"), "_blank", "noopener");
		});
		$b.find(".dq-pt-row").on("keydown", (e) => {
			if (e.key === "Enter")
				window.open($(e.currentTarget).data("url"), "_blank", "noopener");
		});
		$b.find(".dq-pager .btn").on("click", (e) => {
			this.pt.page += Number($(e.currentTarget).data("dir"));
			this.render_patients();
		});
	}

	export_patients() {
		const d = this.pt.data || {};
		const sort = (PATIENT_SORTS.find((s) => s.key === this.pt.sort) || {}).label || "";
		download_csv(
			`patients-${this.pt.sort}-${frappe.datetime.now_date()}.csv`,
			[
				"Patient ID",
				"Patient name",
				"Hospital",
				"Organization",
				"Claims",
				"Approved",
				"Waiting",
				"Rejected",
				"Visit days",
				"Total bill",
				"NWP share",
				"First visit",
				"Last visit",
			],
			(d.rows || []).map((r) => [
				r.patient_id,
				r.patient_name || "",
				r.hospital,
				r.organization || "",
				r.claims,
				r.approved,
				r.pending,
				r.rejected,
				r.visit_days,
				r.bill,
				r.nwp,
				r.first_visit || "",
				r.last_visit || "",
			])
		);
		if (d.patients > (d.rows || []).length)
			frappe.show_alert(
				{
					message: __("Exported the top {0} patients ({1}).", [
						fmt(d.rows.length),
						sort,
					]),
					indicator: "blue",
				},
				6
			);
	}

	// ---------- problems (Claim Quality Flag review) ----------

	// How many different claims a set of flags covers. One claim can fail
	// several checks, and one flag can cover several claims (e.g. a "same
	// visit" group), so counting flags would overstate it.
	claim_count(flags) {
		const claims = new Set();
		flags.forEach((r) => (r.claims || claim_list(r)).forEach((c) => claims.add(c)));
		return claims.size;
	}

	// The rows the list shows now: one level of open problems (biggest NWP
	// money first), or the ones already decided (latest first).
	rv_items() {
		const q = this.rv;
		return (this.flag_rows || [])
			.filter(
				(r) =>
					(q.tab === "open"
						? r.status === "Open" && r.level === q.level
						: r.status !== "Open") &&
					(!q.hospital || (r.hospital || r.organization) === q.hospital)
			)
			.sort((a, b) =>
				q.tab === "open"
					? b.nwp - a.nwp ||
					  String(a.hospital || "").localeCompare(String(b.hospital || ""))
					: String(b.reviewed_on || "").localeCompare(String(a.reviewed_on || ""))
			);
	}

	render_review() {
		if (this.quality_denied) {
			this.set_count("problems", 0);
			this.rv_block.$block.hide();
			this.send_block.$block.hide();
			this.empty(this.$dq_top, "Only System Managers can see the data quality checks.");
			return;
		}
		this.rv_block.$block.show();
		this.send_block.$block.show();
		// Every count follows the page's Hospital filter, like the list does.
		const hospital = this.rv.hospital;
		const open = (this.flag_rows || []).filter(
			(r) =>
				r.status === "Open" && (!hospital || (r.hospital || r.organization) === hospital)
		);
		const claims = this.claim_count(open);
		this.set_count("problems", claims);
		const by = (level) => open.filter((r) => r.level === level);
		if (!LEVELS.some((l) => l.key === this.rv.level))
			this.rv.level = (LEVELS.find((l) => by(l.key).length) || LEVELS[0]).key;
		this.render_review_top(open, by);
		if (this.rv.view === "case") this.render_case();
		else this.render_review_list(by);
		this.render_send_back();
	}

	// Top: what needs attention now (with "Start checking"), this week's
	// progress, and which hospitals have the documents check paused.
	render_review_top(open, by) {
		const high = by("High");
		const medium = by("Medium");
		const plural = (n, word) => `${fmt(n)} ${word}${n === 1 ? "" : "s"}`;
		let tone = "ok";
		let title = "Nothing urgent to check";
		let sub = open.length
			? `${plural(open.length, "low-risk problem")} left — NWP paid nothing on them.`
			: "Every problem found has been checked.";
		let start = open.length ? "Low" : "";
		if (high.length) {
			tone = "danger";
			title = `${plural(high.length, "problem")} need${
				high.length === 1 ? "s" : ""
			} your attention`;
			sub = `NWP paid money and more than one thing looks wrong · ${plural(
				this.claim_count(high),
				"claim"
			)}. Start here.`;
			start = "High";
		} else if (medium.length) {
			tone = "warn";
			title = `${plural(medium.length, "problem")} to check`;
			sub = `NWP paid money on these · ${plural(this.claim_count(medium), "claim")}.`;
			start = "Medium";
		}
		const week = this.review_week || {};
		const checked = Object.values(week).reduce((n, v) => n + v, 0);
		const left = high.length + medium.length;
		const pct = checked + left ? Math.round((checked * 100) / (checked + left)) : 100;
		const parts = [
			["Ignored", "looked fine"],
			["Ask Hospital", "sent to hospital"],
			["Suspected Fraud", "suspected fraud"],
			["Resolved", "fixed"],
		]
			.filter(([k]) => week[k])
			.map(([k, label]) => `${fmt(week[k])} ${label}`)
			.join(" · ");
		const paused = this.review_paused || [];
		this.$dq_top.html(`
			<div class="dq-rv-hero">
				<div class="dq-rv-answer dq-rv-tone-${tone}">
					<div class="dq-rv-answer-icon">${icon(tone === "ok" ? "check" : "alert")}</div>
					<div class="dq-rv-answer-text">
						<div class="dq-rv-answer-title">${esc(title)}</div>
						<div class="dq-rv-answer-sub">${esc(sub)}</div>
					</div>
					${
						start
							? `<button type="button" class="btn btn-primary btn-sm dq-rv-start" data-level="${start}">Start checking →</button>`
							: ""
					}
				</div>
				<div class="dq-rv-progress">
					<div class="dq-rv-progress-label">Checked this week</div>
					<div class="dq-rv-progress-num">${fmt(checked)} <span>of ${fmt(checked + left)}</span></div>
					<div class="dq-rv-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
					<div class="dq-rv-progress-sub">${parts ? esc(parts) : "Nothing checked yet this week"}</div>
				</div>
			</div>
			${
				paused.length
					? `<div class="dq-rv-note">${icon(
							"clock"
					  )}<div><strong>"Approved without invoice bill" is off for ${esc(
							paused.join(", ")
					  )}.</strong>
						<span>${
							paused.length === 1 ? "This hospital does" : "These hospitals do"
						} not share invoice bill files with central, so every claim would look like it has no bill. The check turns back on by itself once bill files are shared.</span></div></div>`
					: ""
			}`);
		this.$dq_top.find(".dq-rv-start").on("click", (e) => {
			const level = $(e.currentTarget).data("level");
			Object.assign(this.rv, { tab: "open", level, hospital: "", page: 0 });
			this.rv.selected.clear();
			const queue = this.rv_items().map((r) => r.name);
			this.open_case(queue, 0);
		});
	}

	render_review_list(by) {
		const PAGE = 25;
		const q = this.rv;
		const rows = this.rv_items();
		const pages = Math.max(1, Math.ceil(rows.length / PAGE));
		q.page = Math.min(q.page, pages - 1);
		const visible = rows.slice(q.page * PAGE, (q.page + 1) * PAGE);
		const decided = (this.flag_rows || []).filter((r) => r.status !== "Open").length;
		this.rv_block.$block
			.find("h3")
			.text(q.tab === "open" ? "Problems to check" : "Already checked");
		this.rv_block.$block
			.find(".dq-block-sub")
			.text(
				q.tab === "open"
					? "Biggest NWP money first. Click a row to check it, or tick several to decide them together."
					: "Your decisions, latest first. You can open any of them again."
			);

		const hospitals = {};
		(this.flag_rows || []).forEach((r) => {
			if (
				q.tab === "open" ? r.status === "Open" && r.level === q.level : r.status !== "Open"
			) {
				const h = r.hospital || r.organization || "—";
				hospitals[h] = (hospitals[h] || 0) + 1;
			}
		});
		if (q.hospital && !hospitals[q.hospital]) hospitals[q.hospital] = 0;
		const check_label = (key) =>
			(QUALITY_CHECKS.find((c) => c.key === key) || {}).label || key;
		const claims_cell = (r) => {
			const list = r.claims || [];
			if (!list.length) return "—";
			return `${record_link("Patient Claim Form", list[0])}${
				list.length > 1
					? ` <span class="dq-muted">+ ${fmt(list.length - 1)} more</span>`
					: ""
			}`;
		};
		const n_selected = q.selected.size;
		const all_page = visible.length && visible.every((r) => q.selected.has(r.name));

		const levels = `<div class="dq-rv-levels" role="tablist">
			${LEVELS.map((l) => {
				const n = by(l.key).length;
				const on = q.tab === "open" && q.level === l.key;
				return `<button type="button" role="tab" aria-selected="${on}" class="dq-rv-level dq-rv-tone-${
					l.tone
				} ${on ? "active" : ""}" data-level="${l.key}">
					<span class="dq-rv-level-top"><span class="dq-rv-level-name">${
						l.key
					}</span><span class="dq-rv-level-n">${fmt(n)}</span></span>
					<span class="dq-rv-level-hint">${esc(l.hint)}</span>
				</button>`;
			}).join("")}
			<button type="button" role="tab" aria-selected="${
				q.tab === "checked"
			}" class="dq-rv-level dq-rv-tone-done ${
			q.tab === "checked" ? "active" : ""
		}" data-tab="checked">
				<span class="dq-rv-level-top"><span class="dq-rv-level-name">Already checked</span><span class="dq-rv-level-n">${fmt(
					decided
				)}</span></span>
				<span class="dq-rv-level-hint">Your decisions — open any again</span>
			</button>
		</div>`;

		const toolbar = `<div class="dq-rv-toolbar">
			<select class="form-control input-sm dq-rv-hosp" aria-label="Hospital">
				<option value="">All hospitals</option>
				${Object.keys(hospitals)
					.sort((a, b) => a.localeCompare(b))
					.map(
						(h) =>
							`<option value="${esc(h)}" ${q.hospital === h ? "selected" : ""}>${esc(
								h
							)} (${fmt(hospitals[h])})</option>`
					)
					.join("")}
			</select>
			<span class="dq-muted dq-rv-count">${fmt(rows.length)} problem${
			rows.length === 1 ? "" : "s"
		} · ${fmt(this.claim_count(rows))} claim${this.claim_count(rows) === 1 ? "" : "s"}</span>
		</div>`;

		const bulk =
			q.tab === "open" && n_selected
				? `<div class="dq-rv-bulk">
					<span class="dq-rv-bulk-n">${fmt(n_selected)} selected</span>
					${
						all_page && rows.length > visible.length && n_selected < rows.length
							? `<button type="button" class="btn btn-link btn-xs dq-rv-every">Select all ${fmt(
									rows.length
							  )}</button>`
							: ""
					}
					<input type="text" class="form-control input-sm dq-rv-bulk-note" placeholder="One note for all (optional)" aria-label="Note for all selected">
					${DECISIONS.map(
						(d) =>
							`<button type="button" class="btn btn-sm dq-rv-decision dq-rv-tone-${
								d.tone
							} dq-rv-bulk-do" data-status="${d.status}">${esc(d.label)}</button>`
					).join("")}
					<button type="button" class="btn btn-link btn-xs dq-rv-bulk-clear">Clear</button>
				</div>`
				: "";

		const table = !rows.length
			? `<div class="dq-empty">${icon("check")}<div>${
					q.tab === "open"
						? `No ${q.level.toLowerCase()} problems left${
								q.hospital ? ` at ${esc(q.hospital)}` : ""
						  }.`
						: "Nothing checked yet."
			  }</div></div>`
			: q.tab === "open"
			? `<table class="dq-table dq-rv-table">
					<colgroup><col style="width:44px"><col style="width:22%"><col style="width:16%"><col><col style="width:120px"><col style="width:110px"></colgroup>
					<thead><tr>
						<th class="dq-rv-cb"><input type="checkbox" class="dq-rv-all" ${
							all_page ? "checked" : ""
						} aria-label="Select all on this page"></th>
						<th>Hospital</th><th>Claims</th><th>What looks wrong</th><th class="dq-r">NWP money</th><th></th>
					</tr></thead>
					<tbody>${visible
						.map(
							(r) => `<tr class="dq-rv-row ${
								q.selected.has(r.name) ? "selected" : ""
							}" data-name="${esc(r.name)}">
						<td class="dq-rv-cb"><input type="checkbox" class="dq-rv-pick" data-name="${esc(r.name)}" ${
								q.selected.has(r.name) ? "checked" : ""
							} aria-label="Select"></td>
						<td><div class="dq-rv-hospital">${esc(r.hospital || r.organization || "—")}</div></td>
						<td class="dq-rv-claims">${claims_cell(r)}</td>
						<td><div class="dq-rv-what">${esc(check_label(r.check_type))}</div>
							<div class="dq-muted dq-rv-detail">${esc(r.detail || "")}${
								r.other_problems && r.other_problems.length
									? ` · also: ${esc(
											r.other_problems
												.map(check_label)
												.join(", ")
												.toLowerCase()
									  )}`
									: ""
							}</div></td>
						<td class="dq-r dq-rv-money ${r.nwp ? "" : "dq-muted"}">${money(r.nwp)}</td>
						<td class="dq-r"><button type="button" class="btn btn-default btn-xs dq-rv-check" data-name="${esc(
							r.name
						)}">Check →</button></td>
					</tr>`
						)
						.join("")}</tbody>
				</table>`
			: `<table class="dq-table dq-rv-table">
					<colgroup><col style="width:20%"><col style="width:14%"><col><col style="width:26%"><col style="width:120px"></colgroup>
					<thead><tr><th>Hospital</th><th>Claims</th><th>What looked wrong</th><th>Decision</th><th></th></tr></thead>
					<tbody>${visible
						.map(
							(r) => `<tr>
						<td><div class="dq-rv-hospital">${esc(r.hospital || r.organization || "—")}</div></td>
						<td class="dq-rv-claims">${claims_cell(r)}</td>
						<td><div class="dq-rv-what">${esc(
							check_label(r.check_type)
						)}</div><div class="dq-muted dq-rv-detail">${esc(
								r.detail || ""
							)}</div></td>
						<td><span class="dq-rv-pill dq-rv-tone-${decision_tone(r.status)}">${esc(
								FLAG_STATUS[r.status] || r.status
							)}</span>
							<div class="dq-muted dq-rv-detail">${esc(
								[
									r.reviewed_by_name,
									r.reviewed_on ? fmt_datetime(r.reviewed_on) : "",
								]
									.filter(Boolean)
									.join(" · ")
							)}</div>
							${r.resolution_note ? `<div class="dq-rv-note-text">“${esc(r.resolution_note)}”</div>` : ""}</td>
						<td class="dq-r"><button type="button" class="btn btn-default btn-xs dq-rv-reopen" data-name="${esc(
							r.name
						)}">Open again</button></td>
					</tr>`
						)
						.join("")}</tbody>
				</table>`;

		const pager =
			pages > 1
				? `<div class="dq-pager">
					<button type="button" class="btn btn-default btn-xs" data-dir="-1" ${
						q.page === 0 ? "disabled" : ""
					}>Previous</button>
					<span class="dq-muted">${fmt(q.page * PAGE + 1)}–${fmt(
						Math.min((q.page + 1) * PAGE, rows.length)
				  )} of ${fmt(rows.length)}</span>
					<button type="button" class="btn btn-default btn-xs" data-dir="1" ${
						q.page >= pages - 1 ? "disabled" : ""
					}>Next</button>
				</div>`
				: "";

		this.rv_block.$body.html(
			`<div class="dq-rv">${levels}${toolbar}${bulk}<div class="dq-rv-tablewrap">${table}</div>${pager}</div>`
		);
		const $b = this.rv_block.$body;
		const rerender = () => this.render_review_list(by);
		$b.find(".dq-rv-level").on("click", (e) => {
			const $t = $(e.currentTarget);
			if ($t.data("tab") === "checked") q.tab = "checked";
			else Object.assign(q, { tab: "open", level: $t.data("level") });
			q.page = 0;
			q.selected.clear();
			rerender();
		});
		// The same hospital as the page's Hospital filter, so every tab agrees.
		$b.find(".dq-rv-hosp").on("change", (e) => {
			q.selected.clear();
			this.hospital_field.set_value(e.target.value);
		});
		$b.find(".dq-rv-pick")
			.on("click", (e) => e.stopPropagation())
			.on("change", (e) => {
				const name = $(e.currentTarget).data("name");
				if (e.target.checked) q.selected.add(name);
				else q.selected.delete(name);
				rerender();
			});
		$b.find(".dq-rv-all").on("change", (e) => {
			visible.forEach((r) =>
				e.target.checked ? q.selected.add(r.name) : q.selected.delete(r.name)
			);
			rerender();
		});
		$b.find(".dq-rv-every").on("click", () => {
			rows.forEach((r) => q.selected.add(r.name));
			rerender();
		});
		$b.find(".dq-rv-bulk-clear").on("click", () => {
			q.selected.clear();
			rerender();
		});
		$b.find(".dq-rv-bulk-do").on("click", (e) => {
			const status = $(e.currentTarget).data("status");
			const note = $b.find(".dq-rv-bulk-note").val() || "";
			const names = [...q.selected];
			const label = (DECISIONS.find((d) => d.status === status) || {}).label || status;
			frappe.confirm(__('Mark {0} problems as "{1}"?', [fmt(names.length), label]), () =>
				this.save_decision(names, status, note)
			);
		});
		$b.find(".dq-rv-row").on("click", (e) => {
			if ($(e.target).closest("a, input, button").length) return;
			const queue = rows.map((r) => r.name);
			this.open_case(queue, queue.indexOf($(e.currentTarget).data("name")));
		});
		$b.find(".dq-rv-check").on("click", (e) => {
			const queue = rows.map((r) => r.name);
			this.open_case(queue, queue.indexOf($(e.currentTarget).data("name")));
		});
		$b.find(".dq-rv-reopen").on("click", (e) =>
			this.save_decision([$(e.currentTarget).data("name")], "Open", null)
		);
		$b.find(".dq-pager .btn").on("click", (e) => {
			q.page += Number($(e.currentTarget).data("dir"));
			rerender();
		});
	}

	// Saves one decision for one or many problems, updates the rows in
	// place, and re-renders everything that counts them.
	save_decision(names, status, note) {
		const single = names.length === 1;
		const call = single
			? frappe.xcall(QUALITY_METHOD + "set_flag_status", {
					name: names[0],
					status,
					resolution_note: note,
			  })
			: frappe.xcall(
					QUALITY_METHOD + "set_flags_status",
					{ names: JSON.stringify(names), status, resolution_note: note },
					"POST",
					{
						freeze: true,
						freeze_message: __("Saving…"),
					}
			  );
		return call.then(() => {
			const now = frappe.datetime.now_datetime();
			const set = new Set(names);
			(this.flag_rows || []).forEach((r) => {
				if (!set.has(r.name)) return;
				const prev = r.status;
				r.status = status;
				if (note !== null && note !== undefined) r.resolution_note = note;
				r.reviewed_by_name = status === "Open" ? null : frappe.session.user_fullname;
				r.reviewed_on = status === "Open" ? null : now;
				if (prev !== "Open" && this.review_week[prev]) this.review_week[prev] -= 1;
			});
			if (status !== "Open")
				this.review_week[status] = (this.review_week[status] || 0) + names.length;
			this.rv.selected.clear();
			frappe.show_alert(
				{
					message:
						status === "Open"
							? __("Opened again")
							: __("{0} marked as {1}", [
									single
										? __("1 problem")
										: `${fmt(names.length)} ${__("problems")}`,
									FLAG_STATUS[status],
							  ]),
					indicator: "green",
				},
				3
			);
			this.render_review();
		});
	}

	// One problem at a time: the card, three big decisions, then the next.
	open_case(queue, pos) {
		Object.assign(this.rv, { view: "case", queue, pos: Math.max(0, pos) });
		this.render_case();
		this.rv_block.$block.get(0).scrollIntoView({ behavior: "smooth", block: "start" });
	}

	close_case() {
		this.rv.view = "list";
		this.render_review();
	}

	render_case() {
		const q = this.rv;
		const $b = this.rv_block.$body;
		this.rv_block.$block.find("h3").text("Check one problem at a time");
		this.rv_block.$block
			.find(".dq-block-sub")
			.text("Look at the claims, pick a decision — the next problem opens by itself.");
		// Skip anything already decided (e.g. in another tab) — move on.
		while (q.pos < q.queue.length) {
			const row = (this.flag_rows || []).find((r) => r.name === q.queue[q.pos]);
			if (row && row.status === "Open") break;
			q.pos += 1;
		}
		if (q.pos >= q.queue.length) {
			$b.html(`<div class="dq-rv-finished">${icon("check")}
				<div class="dq-rv-finished-title">All done for this list</div>
				<div class="dq-muted">Every problem in it has a decision. You can change any of them under "Already checked".</div>
				<button type="button" class="btn btn-default btn-sm dq-rv-back">← Back to the list</button></div>`);
			$b.find(".dq-rv-back").on("click", () => this.close_case());
			return;
		}
		const row = this.flag_rows.find((r) => r.name === q.queue[q.pos]);
		const level = LEVELS.find((l) => l.key === row.level) || LEVELS[2];
		const check = QUALITY_CHECKS.find((c) => c.key === row.check_type) || {
			label: row.check_type,
			question: "",
		};
		const check_label = (key) =>
			(QUALITY_CHECKS.find((c) => c.key === key) || {}).label || key;
		const left = q.queue.length - q.pos;
		const pct = Math.round((q.pos * 100) / q.queue.length);
		$b.html(this.skeleton());
		const token = (this.case_token = (this.case_token || 0) + 1);
		frappe.xcall(QUALITY_METHOD + "get_case", { name: row.name }).then((data) => {
			if (token !== this.case_token || this.rv.view !== "case") return;
			const claims = (data && data.claims) || [];
			const doc = (url) =>
				url
					? `<a href="${esc(
							url
					  )}" target="_blank" rel="noopener" class="dq-rv-doc-ok">View</a>`
					: '<span class="dq-rv-doc-missing">Missing</span>';
			const wrong = [
				esc(row.detail || check.label),
				...(row.other_problems || []).map(
					(p) => `Also: ${esc(check_label(p).toLowerCase())}`
				),
				row.nwp
					? `NWP is paying <strong>${esc(money(row.nwp))}</strong> on ${
							claims.length > 1 || (data && data.total_claims > 1)
								? "these claims"
								: "this claim"
					  }`
					: "NWP paid nothing on these claims",
			];
			$b.html(`
				<div class="dq-rv-casebar">
					<button type="button" class="btn btn-default btn-xs dq-rv-back">← Back to list</button>
					<span class="dq-rv-casepos">Problem ${fmt(q.pos + 1)} of ${fmt(q.queue.length)}</span>
					<div class="dq-rv-bar dq-rv-bar-thin"><span style="width:${pct}%"></span></div>
					<span class="dq-muted dq-rv-left">${fmt(left)} left</span>
					<button type="button" class="btn btn-default btn-xs dq-rv-skip">Skip for now →</button>
				</div>
				<div class="dq-rv-card">
					<div class="dq-rv-card-head">
						<span class="dq-rv-pill dq-rv-tone-${level.tone}">${level.key}</span>
						<span class="dq-rv-card-title">${esc(check.label)}</span>
						<span class="dq-rv-card-hosp">${icon("building")}${esc(row.hospital || row.organization || "")}${
				row.organization && row.organization !== row.hospital
					? ` <span class="dq-muted">· ${esc(row.organization)}</span>`
					: ""
			}</span>
					</div>
					<div class="dq-rv-wrong">
						<div class="dq-rv-col-title">What looks wrong</div>
						<ul>${wrong.map((w) => `<li>${w}</li>`).join("")}</ul>
						${
							check.question
								? `<div class="dq-muted dq-rv-rule">This check looks for: ${esc(
										check.question
								  )}</div>`
								: ""
						}
					</div>
					<div class="dq-rv-claimsbox">
						<div class="dq-rv-col-title">The claim${claims.length === 1 ? "" : "s"}${
				data && data.total_claims > claims.length
					? ` <span class="dq-muted">(first ${fmt(claims.length)} of ${fmt(
							data.total_claims
					  )})</span>`
					: ""
			}</div>
						<div class="dq-rv-tablewrap"><table class="dq-table dq-rv-ctable">
							<thead><tr><th>Claim</th><th>Patient</th><th>Visit</th><th>Service</th><th class="dq-r">Bill</th><th class="dq-r">NWP</th><th>Status</th><th>Invoice no.</th><th>Invoice bill</th></tr></thead>
							<tbody>${claims
								.map(
									(c) => `<tr>
								<td>${record_link("Patient Claim Form", c.name)}</td>
								<td>${esc(c.patient_id || "—")}${
										c.age || c.gender
											? `<div class="dq-muted dq-rv-detail">${esc(
													[c.age, c.gender].filter(Boolean).join(" · ")
											  )}</div>`
											: ""
									}</td>
								<td class="dq-nowrap">${
									c.date_of_visit
										? esc(moment(c.date_of_visit).format("D MMM YYYY"))
										: "—"
								}</td>
								<td>${esc(c.type_of_service || "—")}</td>
								<td class="dq-r dq-nowrap">${esc(money(c.total_actual_final_bill_in_rs))}</td>
								<td class="dq-r dq-nowrap"><strong>${esc(money(c.apf_contribution))}</strong></td>
								<td>${esc(c.approval_status || "—")}</td>
								<td>${esc(c.invoice_number || "—")}</td>
								<td>${doc(c.upload_final_bill)}</td>
							</tr>`
								)
								.join("")}</tbody>
						</table></div>
					</div>
					<div class="dq-rv-decide">
						<label class="dq-rv-note-label"><span>Note <span class="dq-muted">(optional)</span></span>
							<input type="text" class="form-control dq-rv-note" placeholder="What did you find?">
						</label>
						<div class="dq-rv-buttons">
							${DECISIONS.map(
								(d) =>
									`<button type="button" class="btn dq-rv-decision dq-rv-tone-${
										d.tone
									} dq-rv-case-do" data-status="${d.status}">${esc(
										d.label
									)}</button>`
							).join("")}
						</div>
					</div>
				</div>`);
			$b.find(".dq-rv-back").on("click", () => this.close_case());
			$b.find(".dq-rv-skip").on("click", () => {
				q.pos += 1;
				this.render_case();
			});
			$b.find(".dq-rv-case-do").on("click", (e) => {
				$b.find(".dq-rv-case-do").prop("disabled", true);
				const status = $(e.currentTarget).data("status");
				this.save_decision([row.name], status, $b.find(".dq-rv-note").val() || "")
					.then(() =>
						this.rv_block.$block
							.get(0)
							.scrollIntoView({ behavior: "smooth", block: "start" })
					)
					.catch(() => $b.find(".dq-rv-case-do").prop("disabled", false));
			});
		});
	}

	// Problems marked "Ask hospital to fix", one downloadable list per
	// hospital. When the hospital corrects a claim and it syncs again, the
	// problem is marked fixed on its own.
	render_send_back() {
		const rows = (this.flag_rows || []).filter((r) => r.status === "Ask Hospital");
		const groups = {};
		rows.forEach((r) => {
			const h = r.hospital || r.organization || "—";
			(groups[h] = groups[h] || []).push(r);
		});
		const check_label = (key) =>
			(QUALITY_CHECKS.find((c) => c.key === key) || {}).label || key;
		const list = Object.entries(groups).sort((a, b) => b[1].length - a[1].length);
		this.set_count("send", list.length);
		this.send_block.$block
			.find("h3")
			.text(`Send back to the hospital${list.length ? ` (${fmt(list.length)})` : ""}`);
		this.send_block.$body.html(
			list.length
				? `<table class="dq-table dq-rv-table">
					<colgroup><col style="width:30%"><col style="width:12%"><col><col style="width:150px"></colgroup>
					<thead><tr><th>Hospital</th><th class="dq-r">Claims</th><th>What to fix</th><th></th></tr></thead>
					<tbody>${list
						.map(
							([h, items]) => `<tr>
						<td><div class="dq-rv-hospital">${esc(h)}</div><div class="dq-muted dq-rv-detail">${fmt(
								items.length
							)} problem${items.length === 1 ? "" : "s"}</div></td>
						<td class="dq-r"><strong>${fmt(this.claim_count(items))}</strong></td>
						<td class="dq-rv-detail">${esc(
							[...new Set(items.map((r) => check_label(r.check_type)))].join(" · ")
						)}</td>
						<td class="dq-r"><button type="button" class="btn btn-default btn-xs dq-rv-download" data-hospital="${esc(
							h
						)}">${icon("download")} Download list</button></td>
					</tr>`
						)
						.join("")}</tbody>
				</table>
				<p class="dq-muted dq-rv-foot">When the hospital fixes a claim and it reaches central again, the problem is marked fixed on its own.</p>`
				: `<div class="dq-empty dq-rv-empty-small"><div>Nothing sent back yet. Problems you mark "Ask hospital to fix" collect here, one list per hospital.</div></div>`
		);
		this.send_block.$body.find(".dq-rv-download").on("click", (e) => {
			const h = String($(e.currentTarget).data("hospital"));
			const items = groups[h] || [];
			download_csv(
				`fix-list-${h.replace(/[^A-Za-z0-9]+/g, "-")}-${frappe.datetime.now_date()}.csv`,
				[
					"Hospital",
					"Organization",
					"Problem",
					"Details",
					"Claims",
					"Note",
					"Marked by",
					"Marked on",
				],
				items.map((r) => [
					r.hospital,
					r.organization,
					check_label(r.check_type),
					r.detail,
					(r.claims || []).join(", "),
					r.resolution_note || "",
					r.reviewed_by_name || "",
					r.reviewed_on || "",
				])
			);
		});
	}

	rerun_checks() {
		frappe.confirm(
			__(
				"Run all data quality checks again now? It looks at every claim and may take a minute."
			),
			() =>
				frappe
					.xcall(QUALITY_METHOD + "recompute_all", {}, "POST", {
						freeze: true,
						freeze_message: __("Checking claims…"),
					})
					.then(() => {
						frappe.show_alert({ message: __("Checks re-run"), indicator: "green" }, 4);
						this.load_quality();
					})
		);
	}

	export_flags() {
		const rows = this.rv_items();
		download_csv(
			`data-quality-${frappe.datetime.now_date()}.csv`,
			[
				"Level",
				"Organization",
				"Hospital",
				"Problem",
				"Details",
				"Claims",
				"NWP money",
				"Decision",
				"Note",
				"Marked by",
				"Marked on",
			],
			rows.map((r) => [
				r.level,
				r.organization,
				r.hospital,
				(QUALITY_CHECKS.find((c) => c.key === r.check_type) || {}).label || r.check_type,
				r.detail,
				(r.claims || []).join(", "),
				r.nwp,
				FLAG_STATUS[r.status] || r.status,
				r.resolution_note || "",
				r.reviewed_by_name || "",
				r.reviewed_on || "",
			])
		);
	}

	ensure_style() {
		if (document.getElementById("dq-style-v1")) return;
		const style = document.createElement("style");
		style.id = "dq-style-v1";
		// One accent (navy) and grey; red/amber/green only where they mean
		// something (problem levels and decisions). Frappe's own Inter font.
		style.textContent = `
.dq-page{--dq-accent:#1e3a5f;--dq-accent-soft:color-mix(in srgb,#1e3a5f 8%,var(--card-bg));--dq-line:var(--border-color);
	--dq-red:var(--text-on-red,#c0392b);--dq-red-bg:var(--bg-red,#fdecea);--dq-amber:#a15c07;--dq-amber-bg:var(--bg-orange,#fff4e5);
	--dq-green:var(--text-on-green,#1e7b4f);--dq-green-bg:var(--bg-green,#e8f6ee);
	font-family:var(--font-stack,"InterVariable","Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);
	color:var(--text-color);font-size:13.5px;line-height:1.5;padding-bottom:32px;min-width:0;}
.dq-page *{box-sizing:border-box;}
.dq-page button,.dq-page input,.dq-page select,.dq-page table{font-family:inherit;}
.dq-icon{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;flex:none;}
.dq-muted{color:var(--text-muted);}
.dq-strong{font-weight:600;}
.dq-r{text-align:right;font-variant-numeric:tabular-nums;}
.dq-nowrap{white-space:nowrap;}
.dq-pad{padding:16px 20px;}
.dq-sub{font-size:12px;color:var(--text-muted);margin-top:2px;}
.dq-clip{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dq-refreshing .dq-block-body,.dq-refreshing .dq-kpis,.dq-refreshing.dq-panel{opacity:.6;transition:opacity .15s;}

.dq-context{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:4px 0 14px;font-size:12.5px;color:var(--text-muted);}
.dq-badge{display:inline-block;margin-left:8px;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:600;color:var(--text-muted);background:var(--subtle-fg,var(--bg-light-gray));vertical-align:2px;}

.dq-tabs{display:flex;gap:6px;flex-wrap:wrap;padding:6px;margin:0 0 16px;background:var(--card-bg);border:1px solid var(--dq-line);border-radius:12px;}
.dq-tab{display:inline-flex;align-items:center;gap:8px;background:none;border:1px solid transparent;border-radius:9px;padding:8px 16px;font-size:14px;font-weight:600;color:var(--text-muted);cursor:pointer;}
.dq-tab:hover{color:var(--text-color);background:var(--subtle-fg,var(--bg-light-gray));}
.dq-tab.active{color:var(--dq-accent);background:var(--dq-accent-soft);border-color:color-mix(in srgb,#1e3a5f 30%,var(--dq-line));}
.dq-tab:focus-visible,.dq-seg:focus-visible,.dq-kpi:focus-visible,.dq-pt-row:focus-visible{outline:2px solid var(--dq-accent);outline-offset:2px;}
.dq-tab-count{font-size:11.5px;font-weight:700;padding:1px 8px;border-radius:999px;background:var(--dq-red-bg);color:var(--dq-red);font-variant-numeric:tabular-nums;}
.dq-tab-count:empty{display:none;}
.dq-tab-count.dq-tab-count-plain,.dq-tab-count.dq-tab-count-zero{background:var(--subtle-fg,var(--bg-light-gray));color:var(--text-muted);}

.dq-block{background:var(--card-bg);border:1px solid var(--dq-line);border-radius:12px;margin-bottom:16px;min-width:0;overflow:hidden;}
.dq-block-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:14px 20px;border-bottom:1px solid var(--dq-line);}
.dq-block-head h3{display:inline;font-size:15px;font-weight:600;margin:0;color:var(--heading-color,var(--text-color));}
.dq-block-sub{font-size:12.5px;margin-top:2px;}
.dq-block-sub:empty{display:none;}
.dq-skel{height:12px;border-radius:6px;margin:10px 0;background:var(--subtle-fg,var(--bg-light-gray));animation:dq-pulse 1.2s ease-in-out infinite;}
@keyframes dq-pulse{50%{opacity:.5;}}
@media (prefers-reduced-motion:reduce){.dq-skel{animation:none;}}
.dq-empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:32px 20px;color:var(--text-muted);text-align:center;}
.dq-empty .dq-icon{width:24px;height:24px;}
.dq-error{display:flex;align-items:center;gap:8px;color:var(--dq-red);}

.dq-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:16px;}
.dq-kpi{display:flex;flex-direction:column;gap:4px;min-width:0;text-align:left;padding:14px 16px;background:var(--card-bg);border:1px solid var(--dq-line);border-radius:12px;color:inherit;font:inherit;}
.dq-kpi.dq-clickable{cursor:pointer;}
.dq-kpi.dq-clickable:hover{background:var(--dq-accent-soft);}
.dq-kpi-label{font-size:12.5px;font-weight:500;color:var(--text-muted);}
.dq-kpi-value{font-size:24px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--dq-accent);line-height:1.2;}
.dq-kpi-note{font-size:12px;color:var(--text-muted);display:flex;justify-content:space-between;gap:8px;}
.dq-kpi-alert{border-color:color-mix(in srgb,var(--dq-red) 45%,var(--dq-line));}
.dq-kpi-alert .dq-kpi-value{color:var(--dq-red);}

.dq-toolbar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 20px;border-bottom:1px solid var(--dq-line);}
.dq-toolbar .dq-count{margin-left:auto;font-size:12.5px;}
.dq-segmented{display:inline-flex;padding:3px;border-radius:10px;background:var(--subtle-fg,var(--bg-light-gray));border:1px solid var(--dq-line);}
.dq-seg{border:none;background:none;padding:5px 14px;border-radius:8px;font-size:12.5px;font-weight:600;color:var(--text-muted);cursor:pointer;}
.dq-seg:hover{color:var(--text-color);}
.dq-seg.active{background:var(--card-bg);color:var(--dq-accent);box-shadow:0 0 0 1px color-mix(in srgb,#1e3a5f 30%,transparent);}

.dq-tablewrap{overflow-x:auto;}
.dq-table{width:100%;border-collapse:collapse;table-layout:fixed;}
.dq-table th{font-size:12px;font-weight:600;color:var(--text-muted);padding:10px 16px;background:var(--subtle-fg,var(--bg-light-gray));border-bottom:1px solid var(--dq-line);white-space:nowrap;text-align:left;}
.dq-table th.dq-r{text-align:right;}
.dq-table td{padding:11px 16px;border-bottom:1px solid var(--dq-line);vertical-align:middle;min-width:0;}
.dq-table tbody tr:last-child td{border-bottom:none;}
.dq-table tbody tr:hover td{background:var(--dq-accent-soft);}
.dq-pt-table{min-width:880px;}
.dq-pt-row{cursor:pointer;}
.dq-pt-many td:first-child{box-shadow:inset 3px 0 0 var(--dq-red);}
.dq-pt-name{font-weight:600;color:var(--text-color);}
.dq-pt-name:hover{color:var(--dq-accent);text-decoration:underline;text-underline-offset:3px;}
.dq-claims-n{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
.dq-pills{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;}
.dq-pill{display:inline-block;padding:1px 8px;border-radius:999px;font-size:11.5px;font-weight:600;white-space:nowrap;background:var(--subtle-fg,var(--bg-light-gray));color:var(--text-muted);}
.dq-pill.dq-tone-ok{background:var(--dq-green-bg);color:var(--dq-green);}
.dq-pill.dq-tone-danger{background:var(--dq-red-bg);color:var(--dq-red);}
.dq-pager{display:flex;align-items:center;justify-content:center;gap:12px;padding:12px 16px;border-top:1px solid var(--dq-line);}

/* Problems review (moved from Central Sync Status) */
.dq-rv-top{margin-bottom:16px;}
.dq-rv-hero{display:grid;grid-template-columns:minmax(0,1fr) 280px;gap:16px;}
.dq-rv-answer{display:flex;align-items:center;gap:14px;padding:18px 20px;border-radius:12px;border:1px solid var(--dq-line);background:var(--card-bg);}
.dq-rv-answer-icon .dq-icon{width:26px;height:26px;}
.dq-rv-answer-text{flex:1;min-width:0;}
.dq-rv-answer-title{font-size:17px;font-weight:700;}
.dq-rv-answer-sub{font-size:13px;color:var(--text-muted);margin-top:2px;}
.dq-rv-answer.dq-rv-tone-danger{border-color:color-mix(in srgb,var(--dq-red) 40%,var(--dq-line));}
.dq-rv-answer.dq-rv-tone-danger .dq-rv-answer-icon,.dq-rv-answer.dq-rv-tone-danger .dq-rv-answer-title{color:var(--dq-red);}
.dq-rv-answer.dq-rv-tone-warn{border-color:color-mix(in srgb,var(--dq-amber) 40%,var(--dq-line));}
.dq-rv-answer.dq-rv-tone-warn .dq-rv-answer-icon,.dq-rv-answer.dq-rv-tone-warn .dq-rv-answer-title{color:var(--dq-amber);}
.dq-rv-answer.dq-rv-tone-ok .dq-rv-answer-icon{color:var(--dq-green);}
.dq-rv-start{background:var(--dq-accent);border-color:var(--dq-accent);}
.dq-rv-progress{padding:14px 18px;border-radius:12px;border:1px solid var(--dq-line);background:var(--card-bg);}
.dq-rv-progress-label{font-size:12.5px;color:var(--text-muted);}
.dq-rv-progress-num{font-size:22px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--dq-accent);}
.dq-rv-progress-num span{font-size:13px;font-weight:500;color:var(--text-muted);}
.dq-rv-progress-sub{font-size:12px;color:var(--text-muted);margin-top:6px;}
.dq-rv-bar{height:6px;border-radius:999px;background:var(--subtle-fg,var(--bg-light-gray));overflow:hidden;margin-top:8px;}
.dq-rv-bar span{display:block;height:100%;background:var(--dq-accent);border-radius:999px;}
.dq-rv-bar-thin{height:4px;flex:1;margin:0;min-width:80px;}
.dq-rv-note{display:flex;gap:10px;align-items:flex-start;margin-top:12px;padding:10px 14px;border-radius:10px;background:var(--subtle-fg,var(--bg-light-gray));font-size:12.5px;}
.dq-rv-note span{display:block;color:var(--text-muted);}
.dq-rv-levels{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;padding:14px 16px 0;}
.dq-rv-level{display:flex;flex-direction:column;gap:4px;text-align:left;padding:10px 14px;border-radius:10px;border:1px solid var(--dq-line);background:var(--card-bg);cursor:pointer;color:inherit;min-width:0;}
.dq-rv-level:hover{background:var(--dq-accent-soft);}
.dq-rv-level.active{border-color:var(--dq-accent);box-shadow:inset 0 0 0 1px var(--dq-accent);}
.dq-rv-level-top{display:flex;justify-content:space-between;align-items:baseline;gap:8px;}
.dq-rv-level-name{font-weight:600;}
.dq-rv-level-n{font-size:20px;font-weight:700;font-variant-numeric:tabular-nums;}
.dq-rv-level.dq-rv-tone-danger .dq-rv-level-n{color:var(--dq-red);}
.dq-rv-level.dq-rv-tone-warn .dq-rv-level-n{color:var(--dq-amber);}
.dq-rv-level.dq-rv-tone-muted .dq-rv-level-n,.dq-rv-level.dq-rv-tone-done .dq-rv-level-n{color:var(--dq-accent);}
.dq-rv-level-hint{font-size:11.5px;color:var(--text-muted);}
.dq-rv-toolbar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px;}
.dq-rv-hosp{width:auto;min-width:220px;max-width:100%;}
.dq-rv-count{font-size:12.5px;}
.dq-rv-bulk{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 16px 12px;padding:10px 12px;border-radius:10px;background:var(--dq-accent-soft);border:1px solid color-mix(in srgb,#1e3a5f 25%,var(--dq-line));}
.dq-rv-bulk-n{font-weight:600;}
.dq-rv-bulk-note{width:220px;}
.dq-rv-tablewrap{overflow-x:auto;margin:0 16px 14px;border:1px solid var(--dq-line);border-radius:10px;}
.dq-rv-tablewrap .dq-table{margin:0;}
.dq-rv-table{min-width:760px;}
.dq-rv-cb{width:44px;}
.dq-rv-row{cursor:pointer;}
.dq-rv-row.selected td{background:var(--dq-accent-soft);}
.dq-rv-hospital{font-weight:600;}
.dq-rv-what{font-weight:600;}
.dq-rv-detail{font-size:12px;margin-top:2px;}
.dq-rv-money{font-weight:600;white-space:nowrap;}
.dq-rv-pill{display:inline-block;padding:1px 8px;border-radius:999px;font-size:11.5px;font-weight:600;background:var(--subtle-fg,var(--bg-light-gray));color:var(--text-muted);}
.dq-rv-pill.dq-rv-tone-danger{background:var(--dq-red-bg);color:var(--dq-red);}
.dq-rv-pill.dq-rv-tone-warn{background:var(--dq-amber-bg);color:var(--dq-amber);}
.dq-rv-pill.dq-rv-tone-ok{background:var(--dq-green-bg);color:var(--dq-green);}
.dq-rv-note-text{font-size:12px;font-style:italic;margin-top:4px;}
.dq-rv-decision{font-weight:600;border:1px solid var(--dq-line);background:var(--card-bg);}
.dq-rv-decision.dq-rv-tone-ok:hover{background:var(--dq-green-bg);color:var(--dq-green);}
.dq-rv-decision.dq-rv-tone-warn:hover{background:var(--dq-amber-bg);color:var(--dq-amber);}
.dq-rv-decision.dq-rv-tone-danger{color:var(--dq-red);}
.dq-rv-decision.dq-rv-tone-danger:hover{background:var(--dq-red-bg);}
.dq-rv-casebar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px;border-bottom:1px solid var(--dq-line);}
.dq-rv-casepos{font-weight:600;}
.dq-rv-card{padding:16px;}
.dq-rv-card-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px;}
.dq-rv-card-title{font-size:16px;font-weight:700;}
.dq-rv-card-hosp{display:inline-flex;align-items:center;gap:6px;margin-left:auto;font-weight:600;}
.dq-rv-col-title{font-size:12px;font-weight:600;color:var(--text-muted);text-transform:uppercase;letter-spacing:.03em;margin-bottom:6px;}
.dq-rv-wrong ul{margin:0 0 6px;padding-left:18px;}
.dq-rv-wrong li{margin:2px 0;}
.dq-rv-rule{font-size:12px;margin-bottom:14px;}
.dq-rv-claimsbox .dq-rv-tablewrap{margin:0 0 14px;}
.dq-rv-ctable{min-width:900px;}
.dq-rv-doc-ok{font-weight:600;}
.dq-rv-doc-missing{color:var(--dq-red);font-weight:600;}
.dq-rv-decide{display:flex;align-items:flex-end;gap:16px;flex-wrap:wrap;padding-top:14px;border-top:1px solid var(--dq-line);}
.dq-rv-note-label{flex:1;min-width:240px;margin:0;font-weight:600;font-size:12.5px;}
.dq-rv-note-label input{margin-top:4px;}
.dq-rv-buttons{display:flex;gap:8px;flex-wrap:wrap;}
.dq-rv-finished{display:flex;flex-direction:column;align-items:center;gap:8px;padding:36px 20px;text-align:center;}
.dq-rv-finished .dq-icon{width:28px;height:28px;color:var(--dq-green);}
.dq-rv-finished-title{font-size:16px;font-weight:700;}
.dq-rv-foot{font-size:12px;padding:10px 16px;margin:0;}
.dq-rv-empty-small{padding:20px;}

@media (max-width:991px){
	.dq-kpis,.dq-rv-levels{grid-template-columns:repeat(2,minmax(0,1fr));}
	.dq-rv-hero{grid-template-columns:minmax(0,1fr);}
}
@media (max-width:600px){
	.dq-kpis{grid-template-columns:minmax(0,1fr);}
	.dq-rv-answer{flex-wrap:wrap;}
	.dq-tab{padding:8px 10px;font-size:13px;}
	.dq-toolbar .dq-count{margin-left:0;}
}
`;
		document.head.appendChild(style);
	}
}
