frappe.pages["visit-invoice-details"].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: __("Visit & Invoice Details"),
		single_column: true,
	});
	new VisitInvoiceDetails(page);
};

const VID_METHOD = "nwp.nwp.page.visit_invoice_details.visit_invoice_details";
const VID_PAGE_SIZE = 50;
const VID_NO_STATUS = "__none__";
const VID_HEADS_SHOWN = 8; // account heads shown before "Show all"

const vid_esc = (v) => frappe.utils.escape_html(v === null || v === undefined ? "" : String(v));
const vid_num = (v) => (cint(v) || 0).toLocaleString("en-IN");
const vid_money = (v) =>
	v === null || v === undefined || v === "" ? "" : format_currency(flt(v), null, 0);
const vid_date = (v) => (v ? frappe.datetime.str_to_user(String(v).slice(0, 10)) : "");
const vid_pct = (part, whole) => (flt(whole) ? Math.round((flt(part) * 100) / flt(whole)) : 0);

const VID_STATUS_TABS = [
	{ value: "", label: __("All rows"), tone: "neutral" },
	{ value: "review", label: __("Needs review"), tone: "amber" },
	{ value: "returns", label: __("Returns"), tone: "red" },
	{ value: "unclaimed", label: __("Not claimed"), tone: "slate" },
];

const VID_DATE_PRESETS = [
	{ value: "all", label: __("All dates") },
	{ value: "today", label: __("Today") },
	{ value: "this_week", label: __("This week") },
	{ value: "this_month", label: __("This month") },
	{ value: "last_month", label: __("Last month") },
];

// One colour per payer, used the same way everywhere on the page (money
// bar, account-head bars, table column headings). Status colours are kept
// apart: amber = needs review, red = returns.
const VID_PATIENT_COLOUR = "var(--gray-400, #98a2b3)";
const VID_PATIENT_PAID_COLOUR = "#f79009"; // orange: what patients paid
const VID_NWP_COLOUR = "var(--blue-500, #2e90fa)";
const VID_HOSPITAL_COLOUR = "var(--green-500, #12b76a)";
const VID_HOSPITAL_DEFAULT_COLOUR = "#0d9488"; // teal: hospital's default share
const VID_DONOR_COLOURS = [
	"var(--purple-500, #7a5af8)",
	"var(--cyan-500, #06aed4)",
	"var(--pink-500, #ee46bc)",
];

class VisitInvoiceDetails {
	constructor(page) {
		this.page = page;
		this.state = { status: "", date_preset: "all", start: 0, all_heads: false };
		this.request_id = 0;
		this.add_style();
		this.make_layout();
		this.bind_events();
		this.load_filter_options();
		// No default date: the page opens on all synced data.
		this.refresh();
	}

	// ---------------------------------------------------------------- layout

	make_layout() {
		this.page.set_primary_action(__("Export to Excel"), () => this.export_rows(), "download");
		this.page.add_inner_button(__("Refresh"), () => this.refresh());

		const field = (label, control, cls = "") =>
			`<label class="vid-field ${cls}"><span>${label}</span>${control}</label>`;
		const select = (name) =>
			`<select class="form-control" data-filter="${name}"><option value="">${__(
				"All"
			)}</option></select>`;

		this.$root = $(`
			<div class="vid-page">
				<div class="vid-topline">
					<div class="vid-scope"></div>
					<div class="vid-context"></div>
				</div>

				<section class="vid-card vid-filters" aria-label="${__("Filters")}">
					<div class="vid-filter-row">
						${field(
							__("Period"),
							`<select class="form-control vid-period">
								${VID_DATE_PRESETS.map((p) => `<option value="${p.value}">${p.label}</option>`).join("")}
								<option value="custom" hidden>${__("Custom dates")}</option>
							</select>`
						)}
						<div class="vid-field vid-field-date" title="${__(
							"Visit date (bill date for bills without a visit)"
						)}">
							<span>${__("From")}</span><div class="vid-date-from"></div>
						</div>
						<div class="vid-field vid-field-date" title="${__(
							"Visit date (bill date for bills without a visit)"
						)}">
							<span>${__("To")}</span><div class="vid-date-to"></div>
						</div>
						${field(
							__("Patient"),
							`<input type="search" class="form-control" data-filter="patient_id" placeholder="${__(
								"ID or name"
							)}">`,
							"vid-field-search"
						)}
						${field(__("Visit type"), select("treatment_category"))}
						${field(__("Registration status"), select("registration_status"))}
						${field(__("Account head"), select("discount_account_head"), "vid-field-wide")}
					</div>
					<div class="vid-chips"></div>
				</section>

				<section class="vid-card vid-kpis">${this.skeleton_cards()}</section>

				<div class="vid-summary-grid">
					<section class="vid-card vid-money"><div class="vid-skeleton vid-skeleton-block"></div></section>
					<section class="vid-card vid-heads-card"><div class="vid-skeleton vid-skeleton-block"></div></section>
				</div>

				<section class="vid-card vid-results">
					<div class="vid-results-head">
						<div class="vid-results-title">${__("Visits and bills")}</div>
						<div class="vid-results-tools">
							<div class="vid-tabs" role="tablist">
								${VID_STATUS_TABS.map(
									(t) =>
										`<button type="button" role="tab" class="vid-tab vid-tab-${t.tone}" data-status="${t.value}">${t.label}</button>`
								).join("")}
							</div>
							<button type="button" class="btn btn-default btn-sm vid-fullscreen-btn">${__(
								"Full screen"
							)}</button>
						</div>
					</div>
					<div class="vid-results-note">${__(
						"One row per bill. Click a visit, bill or return number to open it in a new tab."
					)}</div>
					<div class="vid-table-wrap"></div>
					<div class="vid-pager"></div>
				</section>
			</div>
		`).appendTo(this.page.body);

		this.$scope = this.$root.find(".vid-scope");
		this.$context = this.$root.find(".vid-context");
		this.$chips = this.$root.find(".vid-chips");
		this.$kpis = this.$root.find(".vid-kpis");
		this.$money = this.$root.find(".vid-money");
		this.$heads = this.$root.find(".vid-heads-card");
		this.$table = this.$root.find(".vid-table-wrap");
		this.$pager = this.$root.find(".vid-pager");
		this.date_from = this.make_date_control(".vid-date-from");
		this.date_to = this.make_date_control(".vid-date-to");
		this.$table.html(
			`<div class="vid-skeleton-rows">${'<div class="vid-skeleton"></div>'.repeat(6)}</div>`
		);
		this.sync_controls();
	}

	skeleton_cards() {
		return ["teal", "blue", "purple", "ok"]
			.map(
				(t) =>
					`<div class="vid-count vid-tone-${t}"><div class="vid-skeleton"></div><div class="vid-skeleton vid-skeleton-big"></div></div>`
			)
			.join("");
	}

	make_date_control(selector) {
		// Frappe's own Date field, so dates show in the site's format
		// (dd-mm-yyyy) with the usual date picker.
		return frappe.ui.form.make_control({
			parent: this.$root.find(selector),
			df: {
				fieldtype: "Date",
				placeholder: __("Any"),
				change: () => {
					if (this.setting_dates) return;
					this.state.date_preset = "custom";
					this.sync_controls();
					this.refresh();
				},
			},
			only_input: true,
			render_input: true,
		});
	}

	bind_events() {
		const $r = this.$root;
		let typing;

		$r.on("input", "input[type=search]", () => {
			clearTimeout(typing);
			typing = setTimeout(() => this.refresh(), 400);
		});
		$r.on("change", "select[data-filter]", () => this.refresh());
		$r.on("change", ".vid-period", (e) => {
			this.apply_preset($(e.currentTarget).val()).then(() => this.refresh());
		});
		$r.on("click", ".vid-tab, .vid-count-action, .vid-returns-note", (e) => {
			this.state.status = $(e.currentTarget).attr("data-status");
			this.sync_controls();
			this.refresh();
			if (!$(e.currentTarget).hasClass("vid-tab")) this.scroll_to_table();
		});
		$r.on("click", ".vid-chip-remove", (e) =>
			this.remove_filter($(e.currentTarget).attr("data-key"))
		);
		$r.on("click", ".vid-clear", () => this.clear_filters());
		$r.on("click", ".vid-heads-toggle", () => {
			this.state.all_heads = !this.state.all_heads;
			this.render_heads(this.last_summary);
		});
		$r.on("click", ".vid-pager [data-dir]", (e) => {
			this.state.start = Math.max(
				0,
				this.state.start + cint($(e.currentTarget).attr("data-dir")) * VID_PAGE_SIZE
			);
			this.refresh({ keep_page: true });
			this.scroll_to_table();
		});
		$r.on("click", ".vid-retry", () => this.refresh({ keep_page: true }));
		$r.on("click", ".vid-fullscreen-btn", () => this.toggle_fullscreen());
		$(document).on("keydown.vid", (e) => {
			if (e.key === "Escape" && this.$root.find(".vid-results").hasClass("vid-fullscreen"))
				this.toggle_fullscreen(false);
		});
	}

	scroll_to_table() {
		this.$root.find(".vid-results")[0].scrollIntoView({ block: "start", behavior: "smooth" });
	}

	sync_controls() {
		this.$root.find(".vid-period").val(this.state.date_preset);
		this.$root.find(".vid-tab").each((_, el) => {
			const on = $(el).attr("data-status") === this.state.status;
			$(el)
				.toggleClass("active", on)
				.attr("aria-selected", on ? "true" : "false");
		});
		this.$root.find(".vid-count-action").toggleClass("active", this.state.status === "review");
	}

	// ---------------------------------------------------------------- filters

	apply_preset(preset) {
		const dt = frappe.datetime;
		const today = dt.get_today();
		let from = "";
		let to = "";
		if (preset === "today") {
			from = to = today;
		} else if (preset === "this_week") {
			from = dt.week_start();
			to = dt.week_end();
		} else if (preset === "this_month") {
			from = dt.month_start();
			to = dt.month_end();
		} else if (preset === "last_month") {
			const this_month_start = dt.month_start();
			from = dt.add_months(this_month_start, -1);
			to = dt.add_days(this_month_start, -1);
		}
		this.state.date_preset = preset;
		this.sync_controls();
		// set_value is async — reload only once both dates are in place.
		this.setting_dates = true;
		return Promise.all([this.date_from.set_value(from), this.date_to.set_value(to)]).finally(
			() => {
				this.setting_dates = false;
			}
		);
	}

	clear_filters() {
		this.$root.find("[data-filter]").val("");
		this.state.status = "";
		this.apply_preset("all").then(() => this.refresh());
	}

	remove_filter(key) {
		if (key === "period") {
			this.apply_preset("all").then(() => this.refresh());
			return;
		}
		this.$root.find(`[data-filter=${key}]`).val("");
		this.refresh();
	}

	get_filters() {
		const filters = { status: this.state.status };
		if (this.date_from.get_value()) filters.date_from = this.date_from.get_value();
		if (this.date_to.get_value()) filters.date_to = this.date_to.get_value();
		this.$root.find("[data-filter]").each((_, el) => {
			const value = ($(el).val() || "").trim();
			if (value) filters[$(el).attr("data-filter")] = value;
		});
		return filters;
	}

	period_text() {
		const from = this.date_from.get_value();
		const to = this.date_to.get_value();
		const preset = VID_DATE_PRESETS.find((p) => p.value === this.state.date_preset);
		if (!from && !to) return __("All dates");
		const range =
			from && to
				? `${vid_date(from)} – ${vid_date(to)}`
				: from
				? __("from {0}", [vid_date(from)])
				: __("up to {0}", [vid_date(to)]);
		return preset && preset.value !== "all" ? `${preset.label} (${range})` : range;
	}

	render_scope() {
		// The sentence under the heading and the removable filter chips both
		// describe exactly what the numbers below cover.
		const f = this.get_filters();
		const label = (name) => this.$root.find(`[data-filter=${name}] option:selected`).text();
		const chips = [];
		if (f.date_from || f.date_to) chips.push({ key: "period", text: this.period_text() });
		if (f.patient_id)
			chips.push({ key: "patient_id", text: __("Patient: {0}", [f.patient_id]) });
		if (f.treatment_category)
			chips.push({ key: "treatment_category", text: label("treatment_category") });
		if (f.registration_status)
			chips.push({ key: "registration_status", text: label("registration_status") });
		if (f.discount_account_head)
			chips.push({ key: "discount_account_head", text: label("discount_account_head") });

		this.$scope.text(
			[
				this.hospital_label && this.hospital_label !== __("Hospital")
					? this.hospital_label
					: "",
				this.period_text(),
			]
				.concat(chips.filter((c) => c.key !== "period").map((c) => c.text))
				.filter(Boolean)
				.join(" · ")
		);
		this.$chips.html(
			chips.length
				? `<span class="vid-chips-label">${__("Showing")}</span>` +
						chips
							.map(
								(c) => `<span class="vid-filter-chip">${vid_esc(c.text)}
									<button type="button" class="vid-chip-remove" data-key="${c.key}" aria-label="${__(
									"Remove filter {0}",
									[vid_esc(c.text)]
								)}">×</button>
								</span>`
							)
							.join("") +
						`<button type="button" class="vid-clear">${__("Clear all")}</button>`
				: ""
		);
	}

	load_filter_options() {
		frappe.call({
			method: `${VID_METHOD}.get_filter_options`,
			type: "GET",
			callback: (r) => {
				const o = r.message || {};
				const fill = (name, values, extra = []) => {
					const $sel = this.$root.find(`select[data-filter=${name}]`);
					const current = $sel.val();
					$sel.find("option:not(:first)").remove();
					[...values.map((v) => [v, v]), ...extra].forEach(([value, label]) => {
						$sel.append(
							`<option value="${vid_esc(value)}">${vid_esc(label)}</option>`
						);
					});
					$sel.val(current);
				};
				fill("registration_status", o.registration_statuses || [], [
					[VID_NO_STATUS, __("Not set")],
				]);
				fill("discount_account_head", o.account_heads || []);
				fill("treatment_category", o.visit_types || []);
				// The hospital's own share is labelled with its name (e.g.
				// "Sittilingi") when the page covers one hospital.
				const syncs = o.syncs || [];
				this.hospital_label = syncs.length === 1 ? syncs[0].hospital_name : __("Hospital");
				this.render_context(o);
				this.render_scope();
				if (this.last_summary) this.render_summary(this.last_summary);
				if (this.last_rows) this.render_table(this.last_rows);
			},
		});
	}

	render_context(o) {
		const parts = (o.syncs || []).map((s) => {
			const when = s.last_run_at ? frappe.datetime.comment_when(s.last_run_at) : __("never");
			const failed = (s.last_run_status || "").includes("FAILED");
			return `<span class="vid-sync ${failed ? "vid-sync-warn" : ""}" title="${vid_esc(
				s.last_run_status || ""
			)}">
				<span class="vid-dot"></span>${__("Synced")} ${when}${failed ? ` · ${__("had errors")}` : ""}
			</span>`;
		});
		if (o.first_date && o.last_date) {
			parts.push(
				`<span class="vid-muted">${__("Data from {0} to {1}", [
					vid_date(o.first_date),
					vid_date(o.last_date),
				])}</span>`
			);
		}
		this.$context.html(parts.join(""));
	}

	// ---------------------------------------------------------------- data

	refresh({ keep_page = false } = {}) {
		if (!keep_page) this.state.start = 0;
		const id = ++this.request_id;
		this.$root.addClass("vid-loading");
		this.render_scope();

		frappe.call({
			method: `${VID_METHOD}.get_details`,
			args: {
				filters: this.get_filters(),
				start: this.state.start,
				page_length: VID_PAGE_SIZE,
			},
			callback: (r) => {
				if (id !== this.request_id) return; // a newer request is on its way
				const {
					rows = [],
					summary = {},
					total_rows = 0,
					tab_counts = {},
				} = r.message || {};
				this.render_summary(summary);
				this.render_tab_counts(tab_counts);
				this.render_table(rows);
				this.render_pager(total_rows, rows.length);
			},
			error: () => {
				if (id !== this.request_id) return;
				const retry = `<div class="vid-empty vid-error">${__("Couldn't load the data.")}
					<button type="button" class="btn btn-default btn-xs vid-retry">${__("Try again")}</button></div>`;
				// Never leave old or placeholder numbers looking current.
				this.$kpis.html(retry);
				this.$money.html("");
				this.$heads.html("");
				this.$table.html("");
				this.$pager.empty();
			},
			always: () => {
				if (id === this.request_id) this.$root.removeClass("vid-loading");
			},
		});
	}

	export_rows() {
		open_url_post(`/api/method/${VID_METHOD}.export_xlsx`, {
			filters: JSON.stringify(this.get_filters()),
		});
	}

	// ---------------------------------------------------------------- summary

	render_summary(s) {
		// The summary always describes every row for the chosen period and
		// filters — it does not change with the table tab.
		this.last_summary = s;
		this.render_kpis(s);
		this.render_money(s);
	}

	render_kpis(s) {
		// One thin strip of counts. Only "Needs review" is clickable.
		const cell = (tone, label, value, note = "") => `
			<div class="vid-count vid-tone-${tone}">
				<div class="vid-count-label">${label}</div>
				<div class="vid-count-value">${value}</div>
				<div class="vid-count-note">${note}</div>
			</div>`;
		const review_note = s.review
			? [
					s.bills_without_visit
						? __("{0} bills without a visit", [vid_num(s.bills_without_visit)])
						: "",
					s.visits_without_bill
						? __("{0} visits without a bill", [vid_num(s.visits_without_bill)])
						: "",
			  ]
					.filter(Boolean)
					.join(" · ")
			: __("Every visit has a bill");

		this.$kpis.html(
			cell("teal", __("Patients"), vid_num(s.patients), __("with a discounted bill")) +
				cell(
					"blue",
					__("Visits"),
					vid_num(s.visits),
					s.bill_only_visits
						? __("{0} Bahmni · {1} bill only", [
								vid_num(s.bahmni_visits),
								vid_num(s.bill_only_visits),
						  ])
						: __("from Bahmni")
				) +
				cell(
					"purple",
					__("Bills"),
					vid_num(s.bills),
					[
						s.bills_still_admitted
							? __("{0} still admitted", [vid_num(s.bills_still_admitted)])
							: __("from Odoo"),
						s.bills_fully_returned
							? __("{0} returned in full", [vid_num(s.bills_fully_returned)])
							: "",
					]
						.filter(Boolean)
						.join(" · ")
				) +
				`<button type="button" class="vid-count vid-count-action ${
					s.review ? "vid-tone-amber vid-count-warn" : "vid-tone-ok"
				}" data-status="review"
					aria-label="${__("Show the {0} rows that need review", [vid_num(s.review)])}">
					<div class="vid-count-label">${__("Needs review")}</div>
					<div class="vid-count-value">${vid_num(s.review)}</div>
					<div class="vid-count-note">${review_note} <span class="vid-link">${__("View")} →</span></div>
				</button>`
		);
		this.sync_controls();
	}

	payers(s) {
		return [
			{
				label: __("NWP contribution"),
				note: __("{0} bills need NWP", [vid_num(s.bills_need_nwp)]),
				value: s.nwp_contribution,
				colour: VID_NWP_COLOUR,
			},
			{
				label: __("Hospital contribution (default)"),
				value: s.hospital_default_contribution,
				colour: VID_HOSPITAL_DEFAULT_COLOUR,
			},
			{
				label: __("Hospital contribution (additional)"),
				value: s.hospital_additional_contribution,
				colour: VID_HOSPITAL_COLOUR,
			},
			...Object.entries(s.donors || {})
				.sort((a, b) => b[1] - a[1])
				.map(([name, value], i) => ({
					label: name,
					value,
					colour: VID_DONOR_COLOURS[i % VID_DONOR_COLOURS.length],
				})),
		];
	}

	render_money(s) {
		// The bill summary reads like an accounts statement: total bill, less
		// what patients paid, gives the discount; then who paid the discount.
		if (!s) return;
		const total = flt(s.total_bill);
		const discount = flt(s.discount);
		const payers = this.payers(s);
		const share = (part, whole, colour) => `
			<span class="vid-share"><span class="vid-share-track"><span style="width:${vid_pct(
				part,
				whole
			)}%;${colour ? `background:${colour}` : ""}"></span></span>${vid_pct(
			part,
			whole
		)}%</span>`;
		const dot = (colour) => `<i class="vid-dot" style="background:${colour}"></i>`;

		this.$money.html(`
			<div class="vid-card-head">
				<div class="vid-card-title">${__("Bill summary")}</div>
				<div class="vid-card-sub">${__("Amounts are after returns")}</div>
			</div>
			<table class="vid-statement">
				<thead><tr>
					<th></th><th class="vid-r">${__("Amount")}</th><th class="vid-r vid-share-col">${__("Share")}</th>
				</tr></thead>
				<tbody>
					<tr>
						<td>${__("Total bill amount")} <span class="vid-muted">(${__("{0} bills", [
			vid_num(s.bills),
		])})</span></td>
						<td class="vid-r">${vid_money(total)}</td><td></td>
					</tr>
					<tr class="vid-st-less">
						<td>${__("Less: paid by patients")}</td>
						<td class="vid-r">− ${vid_money(s.patient_contribution)}</td>
						<td class="vid-r">${share(s.patient_contribution, total, VID_PATIENT_PAID_COLOUR)}</td>
					</tr>
					<tr class="vid-st-total">
						<td>${__("Discount given")}</td>
						<td class="vid-r">${vid_money(discount)}</td>
						<td class="vid-r">${share(discount, total)}</td>
					</tr>
					<tr class="vid-st-group"><td colspan="3">${__("Discount paid by")}</td></tr>
					${payers
						.map(
							(p) => `<tr class="vid-st-payer">
								<td>${dot(p.colour)}${vid_esc(p.label)}${
								p.note ? ` <span class="vid-muted">(${p.note})</span>` : ""
							}</td>
								<td class="vid-r">${vid_money(p.value)}</td>
								<td class="vid-r">${share(p.value, discount, p.colour)}</td>
							</tr>`
						)
						.join("")}
				</tbody>
			</table>
			${this.returns_note(s)}
		`);
		this.render_heads(s);
	}

	render_heads(s) {
		// "Which account heads carry the discount?" — a plain table, largest
		// first, with the split by payer.
		const heads = (s.by_account_head || []).filter((h) => flt(h.discount) > 0);
		if (!heads.length) {
			this.$heads.html("").hide();
			return;
		}
		const shown = this.state.all_heads ? heads : heads.slice(0, VID_HEADS_SHOWN);
		const discount = flt(s.discount);
		const amount = (v) => (flt(v) ? vid_money(v) : `<span class="vid-zero">—</span>`);
		this.$heads.show().html(`
			<div class="vid-card-head">
				<div class="vid-card-title">${__("Discount by account head")}</div>
				<div class="vid-card-sub">${__("{0} account heads · largest first", [heads.length])}</div>
			</div>
			<div class="vid-heads-wrap">
				<table class="vid-table vid-heads-table">
					<thead><tr>
						<th>${__("Account head")}</th>
						<th class="vid-r">${__("Bills")}</th>
						<th class="vid-r">${__("Bill amount")}</th>
						<th class="vid-r vid-col-hl">${__("Discount")}</th>
						<th class="vid-r">${__("Share")}</th>
						<th class="vid-r vid-col-nwp">${__("NWP")}</th>
						<th class="vid-r vid-col-hosp">${__("Hospital (default)")}</th>
						<th class="vid-r vid-col-hosp">${__("Hospital (additional)")}</th>
						<th class="vid-r vid-col-donor">${__("Other donor")}</th>
					</tr></thead>
					<tbody>${shown
						.map(
							(h) => `<tr>
								<td class="vid-wrap-cell"><span class="vid-head-name vid-head-name-sm">${vid_esc(
									h.account_head
								)}</span></td>
								<td class="vid-r">${vid_num(h.bills)}</td>
								<td class="vid-r">${vid_money(h.total_bill)}</td>
								<td class="vid-r vid-col-hl"><b>${vid_money(h.discount)}</b></td>
								<td class="vid-r vid-muted">${vid_pct(h.discount, discount)}%</td>
								<td class="vid-r vid-col-nwp">${amount(h.nwp)}</td>
								<td class="vid-r vid-col-hosp">${amount(h.hospital_default)}</td>
								<td class="vid-r vid-col-hosp">${amount(h.hospital)}</td>
								<td class="vid-r vid-col-donor">${amount(h.other_donor)}</td>
							</tr>`
						)
						.join("")}</tbody>
				</table>
			</div>
			${
				heads.length > VID_HEADS_SHOWN
					? `<div class="vid-card-foot"><button type="button" class="vid-heads-toggle">${
							this.state.all_heads
								? __("Show top {0} only", [VID_HEADS_SHOWN])
								: __("Show all {0} account heads", [heads.length])
					  }</button></div>`
					: ""
			}
		`);
	}

	returns_note(s) {
		// Both amounts are already taken off the figures above.
		const parts = [];
		if (flt(s.returned_on_bills)) {
			parts.push(
				__("{0} returned against {1} bills", [
					vid_money(s.returned_on_bills),
					vid_num(s.bills_returned),
				])
			);
		}
		if (s.returns) {
			parts.push(
				__("{0} from {1} other returns", [
					vid_money(s.returned_amount),
					vid_num(s.returns),
				])
			);
		}
		return parts.length
			? `<div class="vid-card-foot vid-returns-line">
					<span>${__("Returns already taken off")}: ${parts.join(" · ")}</span>
					<button type="button" class="vid-returns-note vid-link" data-status="returns">${__(
						"View returns"
					)} →</button>
				</div>`
			: "";
	}

	render_tab_counts(counts) {
		this.$root.find(".vid-tab").each((_, el) => {
			const status = $(el).attr("data-status");
			const tab = VID_STATUS_TABS.find((t) => t.value === status);
			const count = counts[status];
			$(el).html(
				`${tab.label}${
					count === undefined
						? ""
						: ` <span class="vid-tab-count">${vid_num(count)}</span>`
				}`
			);
		});
	}

	// ---------------------------------------------------------------- table

	render_table(rows) {
		this.last_rows = rows;
		if (!rows.length) {
			const why =
				this.state.status === "review"
					? __("Nothing needs review for these filters.")
					: this.state.status === "returns"
					? __("No returns for these filters.")
					: this.state.status === "unclaimed"
					? __("Every visit and bill for these filters has a claim.")
					: __(
							"No visits or bills match these filters. Try a wider period or clear a filter."
					  );
			this.$table.html(`<div class="vid-empty">${why}</div>`);
			return;
		}
		const link = (doctype, name) =>
			name
				? `<a class="vid-id" href="${frappe.utils.get_form_link(
						doctype,
						name
				  )}" target="_blank" rel="noopener">${vid_esc(name)}</a>`
				: `<span class="vid-muted">${__("none")}</span>`;
		const pill = (tone, label) =>
			`<span class="vid-pill vid-pill-${tone}">${vid_esc(label)}</span>`;
		const two = (top, bottom) =>
			`<div class="vid-two"><div>${top || ""}</div><div class="vid-sub">${
				bottom || ""
			}</div></div>`;
		const amount = (v) => (flt(v) ? vid_money(v) : `<span class="vid-zero">—</span>`);
		const head = (label) => vid_esc(label);

		const type_pill = (r) =>
			r.source === "Bill Only"
				? pill("muted", __("Bill only"))
				: r.treatment_category
				? pill(
						r.treatment_category === "IPD"
							? "ipd"
							: r.treatment_category === "Day Care"
							? "daycare"
							: "opd",
						r.treatment_category
				  )
				: "";
		const visit_dates = (r) => {
			if (!r.date_of_visit) return "";
			const discharge = r.date_of_discharge && r.date_of_discharge !== r.date_of_visit;
			return discharge
				? `${vid_date(r.date_of_visit)} → ${vid_date(r.date_of_discharge)}`
				: vid_date(r.date_of_visit);
		};

		const columns = [
			{
				label: __("Patient"),
				cls: "vid-sticky",
				html: (r) =>
					two(
						r.patient_name
							? `<b class="vid-clip vid-clip-name" title="${vid_esc(
									r.patient_name
							  )}">${vid_esc(r.patient_name)}</b>`
							: `<span class="vid-muted">${__("Name not synced")}</span>`,
						[vid_esc(r.patient_id), vid_esc(r.registration_status)]
							.filter(Boolean)
							.join(" · ")
					),
			},
			{
				label: __("Visit"),
				html: (r) =>
					r.is_return && !r.visit_id
						? two(`<span class="vid-muted">${__("No visit found")}</span>`, "")
						: r.admitted_visit_id
						? two(
								`${link("Bahmni Patient Visit Log", r.admitted_visit_id)} ${pill(
									"admitted",
									__("Still admitted")
								)}`,
								__("{0} since {1}", [
									vid_esc(r.admitted_type || ""),
									vid_date(r.admitted_since),
								])
						  )
						: cint(r.needs_manual_review) && !r.visit_id
						? two(pill("warn", __("No visit found")), __("needs review"))
						: r.source === "Bill Only"
						? two(
								link("Bahmni Patient Visit Log", r.visit_id),
								`${type_pill(r)} ${visit_dates(r)}`
						  )
						: two(
								`${link("Bahmni Patient Visit Log", r.visit_id)} ${type_pill(r)}`,
								visit_dates(r)
						  ),
			},
			{
				label: __("Diagnosis / Doctor"),
				html: (r) =>
					r.is_return
						? two(
								`<span class="vid-muted">${__("Items returned")}</span>`,
								`<span class="vid-clip" title="${vid_esc(
									r.package_and_service || r.reason
								)}">${vid_esc(
									(r.package_and_service || r.reason || "").split("\n")[0]
								)}</span>`
						  )
						: two(
								r.diagnosis
									? `<span class="vid-clip" title="${vid_esc(
											r.diagnosis
									  )}">${vid_esc(r.diagnosis)}</span>`
									: `<span class="vid-muted">${__("No diagnosis")}</span>`,
								`<span class="vid-clip" title="${vid_esc(
									r.doctor_name
								)}">${vid_esc(r.doctor_name)}</span>`
						  ),
			},
			{
				label: __("Bill"),
				html: (r) => {
					if (r.is_return) {
						return two(
							`${link("Odoo Return Log", r.return_name)} ${pill(
								"return",
								__("Return")
							)}`,
							vid_date(r.return_date)
						);
					}
					if (!r.invoice_name)
						return two(pill("warn", __("No bill found")), __("needs review"));
					const returned = cint(r.fully_returned)
						? pill("return", __("Returned in full"))
						: flt(r.returned_amount)
						? pill("return", __("{0} returned", [vid_money(r.returned_amount)]))
						: "";
					return two(
						link("Odoo Invoice Log", r.invoice_name),
						`${vid_date(r.invoice_date)} ${returned}`
					);
				},
			},
			{
				label: __("Visit status"),
				html: (r) =>
					r.visit_status
						? pill(r.visit_status === "Active" ? "admitted" : "muted", r.visit_status)
						: "",
			},
			{
				label: __("Account head"),
				cls: "vid-wrap-cell",
				html: (r) =>
					`<span class="vid-head-name">${vid_esc(r.discount_account_head)}</span>`,
			},
			{ label: __("Discount method"), html: (r) => vid_esc(r.discount_method || "") },
			{ label: __("Total bill"), num: true, html: (r) => amount(r.total_bill) },
			{
				label: __("Discount amount"),
				num: true,
				cls: "vid-col-hl",
				html: (r) => `<b>${amount(r.discount_amount)}</b>`,
			},
			{ label: __("Invoice total"), num: true, html: (r) => amount(r.invoice_total) },
			{
				label: __("Patient contribution"),
				num: true,
				cls: "vid-col-pt",
				html: (r) => amount(r.patient_contribution),
			},
			{
				label: __("Does it require NWP"),
				cls: "vid-c",
				html: (r) =>
					r.requires_nwp
						? pill(r.requires_nwp === "Yes" ? "yes" : "muted", __(r.requires_nwp))
						: "",
			},
			{
				label: __("Hospital contribution (default)"),
				num: true,
				cls: "vid-col-hosp",
				html: (r) => amount(r.hospital_default_contribution),
			},
			{
				label: __("Hospital contribution (additional)"),
				num: true,
				cls: "vid-col-hosp",
				html: (r) => amount(r.hospital_additional_contribution),
			},
			{
				label: __("NWP contribution"),
				num: true,
				cls: "vid-col-nwp",
				html: (r) => amount(r.nwp_contribution),
			},
			{
				label: __("Other donor contribution"),
				num: true,
				cls: "vid-col-donor",
				html: (r) =>
					flt(r.other_donor_contribution)
						? two(
								vid_money(r.other_donor_contribution),
								vid_esc(r.other_donor_name || "")
						  )
						: amount(0),
			},
			{
				label: __("Patient Registration"),
				cls: "vid-wrap-cell",
				html: (r) =>
					r.is_return
						? ""
						: r.registration_id
						? link("Patient Registration", r.registration_id)
						: two(
								pill("muted", __("Not registered")),
								`<span class="vid-reason">${vid_esc(
									r.registration_reason || ""
								)}</span>`
						  ),
			},
			{
				label: __("Claim"),
				cls: "vid-wrap-cell vid-claim-cell",
				html: (r) => {
					if (r.is_return || !r.claim_state) return "";
					if (r.claim_state === "claimed") {
						return r.claim_id
							? two(
									link("Patient Claim Form", r.claim_id),
									vid_esc(r.claim_approval || "")
							  )
							: two(pill("yes", __("Claimed")), vid_esc(r.claim_reason || ""));
					}
					const tone = r.claim_state === "rejected" ? "return" : "muted";
					const label =
						r.claim_state === "rejected" ? __("Rejected") : __("Not claimed");
					return two(
						r.claim_id
							? `${link("Patient Claim Form", r.claim_id)} ${pill(tone, label)}`
							: pill(tone, label),
						`<span class="vid-reason">${vid_esc(r.claim_reason || "")}</span>`
					);
				},
			},
			{
				label: __("Needs review"),
				cls: "vid-c",
				html: (r) =>
					r.is_return
						? ""
						: cint(r.needs_manual_review)
						? pill("warn", __("Review"))
						: pill("yes", __("OK")),
			},
		];

		const cls = (c) => [c.num ? "vid-r" : "", c.cls || ""].join(" ");
		this.$table.html(`
			<table class="vid-table vid-main-table">
				<thead><tr>${columns
					.map((c) => `<th class="${cls(c)}">${head(c.label)}</th>`)
					.join("")}</tr></thead>
				<tbody>
					${rows
						.map(
							(r) =>
								`<tr class="${[
									cint(r.needs_manual_review) ? "vid-row-warn" : "",
									r.is_return || cint(r.fully_returned) ? "vid-row-return" : "",
								].join(" ")}">${columns
									.map((c) => `<td class="${cls(c)}">${c.html(r)}</td>`)
									.join("")}</tr>`
						)
						.join("")}
				</tbody>
			</table>
		`);
	}

	toggle_fullscreen(on) {
		// The bill table over the whole window, for reading many columns and rows.
		const $results = this.$root.find(".vid-results");
		on = on === undefined ? !$results.hasClass("vid-fullscreen") : on;
		$results.toggleClass("vid-fullscreen", on);
		$("body").toggleClass("vid-no-scroll", on);
		$results.find(".vid-fullscreen-btn").text(on ? __("Exit full screen") : __("Full screen"));
	}

	render_pager(total, shown) {
		if (!total) {
			this.$pager.empty();
			return;
		}
		const from = this.state.start + 1;
		const to = this.state.start + shown;
		this.$pager.html(`
			<span class="vid-muted">${__("Showing {0}–{1} of {2}", [
				vid_num(from),
				vid_num(to),
				vid_num(total),
			])}</span>
			<span class="vid-pager-buttons">
				<button type="button" class="btn btn-default btn-xs" data-dir="-1" ${
					this.state.start === 0 ? "disabled" : ""
				}>← ${__("Previous")}</button>
				<button type="button" class="btn btn-default btn-xs" data-dir="1" ${
					to >= total ? "disabled" : ""
				}>${__("Next")} →</button>
			</span>
		`);
	}

	// ---------------------------------------------------------------- style

	add_style() {
		if (document.getElementById("vid-style")) return;
		const style = document.createElement("style");
		style.id = "vid-style";
		// Flat and plain: thin grey borders, no shadows or coloured edges.
		// Colour is only used for meaning (payer dots, review, returns).
		style.textContent = `
.vid-page{--vid-green:var(--green-700,#0e7a5f);--vid-hl:#effaf4;display:flex;flex-direction:column;gap:14px;padding:2px 0 32px;}
.vid-loading .vid-table-wrap,.vid-loading .vid-kpis,.vid-loading .vid-summary-grid{opacity:.55;transition:opacity .15s;}
.vid-muted{color:var(--text-muted);}
.vid-link{color:var(--c-ink);font-weight:600;}
/* Each section has its own colour family: ink (titles), head (title bar),
   th (table headings), line (borders). Green is kept for discount. */
.vid-card,.vid-page{--c-ink:#344054;--c-head:#f5f7fa;--c-th:#eef1f5;--c-line:#dde3ea;--c-th-line:#d0d7e1;--c-hover:#f7f9fb;}
.vid-money{--c-ink:#3538cd;--c-head:#eef2ff;--c-th:#e3e8fd;--c-line:#c7d2fe;--c-th-line:#bccaf9;--c-hover:#f6f8ff;}
.vid-heads-card{--c-ink:#6938c4;--c-head:#f5f1ff;--c-th:#ece5fd;--c-line:#dacffb;--c-th-line:#cfc1f8;--c-hover:#faf8ff;}
.vid-results{--c-ink:#0b6580;--c-head:#ebf8fb;--c-th:#ddf1f6;--c-line:#bfe3ec;--c-th-line:#aad8e4;--c-hover:#f4fbfd;}
.vid-card{background:var(--card-bg);border:1px solid var(--c-line);border-radius:10px;min-width:0;overflow:hidden;}
.vid-card-head{display:flex;justify-content:space-between;align-items:baseline;gap:10px;padding:11px 16px;
	background:var(--c-head);border-bottom:1px solid var(--c-line);}
.vid-card-title{font-size:13.5px;font-weight:700;color:var(--c-ink);}
.vid-card-sub{font-size:12px;color:var(--text-muted);}
.vid-card-foot{padding:10px 16px;border-top:1px solid var(--c-line);font-size:12px;color:var(--text-muted);background:var(--c-hover);}
.vid-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:8px;vertical-align:0;}

/* Top line: what the page covers, and when it last synced */
.vid-topline{display:flex;justify-content:space-between;align-items:center;gap:8px 16px;flex-wrap:wrap;font-size:12.5px;}
.vid-scope{color:var(--text-color);font-weight:500;}
.vid-context{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;color:var(--text-muted);font-size:12px;}
.vid-sync{display:inline-flex;align-items:center;gap:6px;}
.vid-sync .vid-dot{width:7px;height:7px;margin:0;background:var(--green-500,#12b76a);}
.vid-sync-warn{color:var(--text-on-orange,#b54708);font-weight:600;}
.vid-sync-warn .vid-dot{background:var(--orange-500,#f79009);}

/* Filters */
.vid-filters{padding:12px 16px;display:flex;flex-direction:column;gap:10px;background:#f8fafc;border-color:#dde3ea;}
.vid-filter-row{display:flex;flex-wrap:wrap;gap:10px 12px;align-items:flex-end;}
.vid-field{display:flex;flex-direction:column;gap:4px;margin:0;font-size:12px;font-weight:500;color:var(--text-muted);}
.vid-field .form-control{height:32px;font-size:12.5px;width:125px;min-width:0;}
.vid-field-date .form-control{width:118px;}
.vid-field-date .form-group,.vid-field-date .frappe-control{margin:0 !important;}
.vid-field-search .form-control{width:155px;}
.vid-field-wide .form-control{width:200px;}
.vid-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;padding-top:10px;border-top:1px solid var(--border-color);}
.vid-chips:empty{display:none;}
.vid-chips-label{color:var(--text-muted);}
.vid-filter-chip{display:inline-flex;align-items:center;gap:2px;padding:1px 2px 1px 10px;border-radius:6px;border:1px solid #c7d2fe;background:#eef2ff;color:#3538cd;font-weight:500;}
.vid-chip-remove{border:0;background:transparent;color:var(--text-muted);font-size:14px;line-height:1;padding:2px 6px;border-radius:4px;cursor:pointer;}
.vid-chip-remove:hover{color:var(--text-color);background:var(--border-color);}
.vid-clear{border:0;background:transparent;color:#3538cd;font-weight:600;font-size:12px;cursor:pointer;padding:2px 4px;}

/* Counts strip */
.vid-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;background:transparent;border:0;overflow:visible;}
.vid-count{--t-bg:#f6f7f8;--t-line:#e3e6ea;--t-ink:var(--text-color);padding:14px 18px;text-align:left;
	background:var(--t-bg);border:1px solid var(--t-line);border-radius:10px;min-width:0;}
.vid-tone-teal{--t-bg:#ecfbfd;--t-line:#b2e7f0;--t-ink:#0b6580;}
.vid-tone-blue{--t-bg:#eff6ff;--t-line:#c3dafc;--t-ink:#1d5fb8;}
.vid-tone-purple{--t-bg:#f5f2ff;--t-line:#d9cffc;--t-ink:#5b3cc4;}
.vid-tone-amber{--t-bg:#fff7eb;--t-line:#fbd9a5;--t-ink:#b54708;}
.vid-tone-ok{--t-bg:#effaf5;--t-line:#bfe5d3;--t-ink:#0e7a5f;}
.vid-count .vid-count-value{color:var(--t-ink);}
.vid-count-label{font-size:12px;color:var(--text-muted);font-weight:500;}
.vid-count-value{font-size:22px;font-weight:600;color:var(--heading-color,var(--text-color));font-variant-numeric:tabular-nums;margin-top:2px;line-height:1.2;}
.vid-count-note{font-size:11.5px;color:var(--text-muted);margin-top:3px;}
.vid-count-action{cursor:pointer;transition:box-shadow .15s;}
.vid-count-action:hover,.vid-count-action.active{box-shadow:0 0 0 2px var(--t-line);}
.vid-count-action:focus-visible{outline:2px solid var(--t-ink);outline-offset:-2px;}


/* Bill summary (statement) and account heads */
.vid-summary-grid{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:14px;align-items:start;}
.vid-statement{width:100%;border-collapse:collapse;font-size:13px;}
.vid-statement th{font-size:11.5px;font-weight:600;color:var(--c-ink);padding:8px 16px;text-align:left;background:var(--c-th);border-bottom:1px solid var(--c-th-line);}
.vid-statement td{padding:7px 16px;color:var(--text-color);}
.vid-statement td.vid-r{font-variant-numeric:tabular-nums;white-space:nowrap;}
.vid-st-less td{color:var(--text-muted);}
.vid-st-less td.vid-r:nth-child(2){color:#b54708;}
.vid-st-total td{font-weight:700;background:var(--vid-hl);border-top:1px solid #a6dcc3;border-bottom:1px solid #a6dcc3;padding-top:10px;padding-bottom:10px;color:var(--vid-green);}
.vid-st-total td.vid-r:nth-child(2){color:var(--vid-green);font-size:14.5px;}
.vid-st-group td{font-size:11.5px;color:var(--c-ink);font-weight:700;padding-top:12px;padding-bottom:4px;text-transform:none;}
.vid-st-payer td:first-child{padding-left:24px;}
.vid-share-col{width:120px;}
.vid-share{display:inline-flex;align-items:center;gap:8px;color:var(--text-muted);font-size:12px;font-variant-numeric:tabular-nums;}
.vid-share-track{display:inline-block;width:56px;height:4px;border-radius:2px;background:var(--border-color);overflow:hidden;}
.vid-share-track span{display:block;height:100%;background:var(--vid-green);}
.vid-returns-line{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;background:#fef5f4;color:#9a2a1f;border-top-color:#f6d3cf;}
.vid-returns-line .vid-link{color:#b42318;}
.vid-returns-note{border:0;background:transparent;padding:0;font-size:12px;cursor:pointer;}
.vid-heads-wrap{overflow:auto;}
.vid-heads-table{font-size:12px;}
.vid-heads-table td,.vid-heads-table th{padding:7px 6px;}
.vid-table.vid-heads-table th.vid-r{min-width:0;max-width:80px;}
.vid-table td.vid-wrap-cell{white-space:normal;}
.vid-table td.vid-claim-cell{min-width:220px;}
.vid-reason{display:block;white-space:normal;line-height:1.35;min-width:180px;}
/* Account head names wrap onto a second line instead of being cut off. */
.vid-head-name{display:block;min-width:150px;max-width:190px;line-height:1.35;}
.vid-head-name-sm{min-width:120px;max-width:150px;}
.vid-heads-toggle{border:0;background:transparent;color:var(--c-ink);font-weight:600;font-size:12px;padding:0;cursor:pointer;}

/* Records table */
.vid-results{overflow:hidden;}
.vid-results-head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:9px 16px;
	background:var(--c-head);border-bottom:1px solid var(--c-line);}
.vid-results-title{font-size:13.5px;font-weight:700;color:var(--c-ink);}
.vid-results-note{font-size:12px;color:var(--text-muted);padding:8px 16px;border-bottom:1px solid var(--c-line);}
.vid-tabs{display:inline-flex;gap:2px;padding:2px;border:1px solid var(--c-line);border-radius:8px;background:var(--card-bg);}
.vid-tab{border:0;background:transparent;padding:4px 12px;font-size:12.5px;font-weight:500;color:var(--text-muted);border-radius:6px;}
.vid-tab:hover{color:var(--text-color);}
.vid-tab.active{background:var(--c-ink);color:#fff;font-weight:600;}
.vid-tab-amber.active{background:#dc6803;}
.vid-tab-red.active{background:#d92d20;}
.vid-tab-slate.active{background:#475467;}
.vid-tab.active .vid-tab-count{color:#fff !important;}
.vid-tab-count{margin-left:6px;font-size:11.5px;font-weight:600;color:var(--text-muted);font-variant-numeric:tabular-nums;}
.vid-tab-amber .vid-tab-count{color:var(--text-on-orange,#b54708);}
.vid-tab-red .vid-tab-count{color:var(--text-on-red,#b42318);}
.vid-table-wrap{overflow:auto;max-height:70vh;}
.vid-results-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
.vid-fullscreen{position:fixed;inset:0;z-index:1040;border-radius:0;display:flex;flex-direction:column;margin:0;}
.vid-fullscreen .vid-table-wrap{flex:1;max-height:none;}
body.vid-no-scroll{overflow:hidden;}
.vid-c{text-align:center !important;}
.vid-pill-yes{background:#e7f6ee;color:#0e7a5f;}
.vid-table{width:100%;border-collapse:separate;border-spacing:0;font-size:12.5px;}
.vid-table th{position:sticky;top:0;z-index:2;background:var(--c-th);color:var(--c-ink);font-size:11.5px;font-weight:600;text-align:left;
	padding:8px 7px;white-space:nowrap;border-bottom:1px solid var(--c-th-line);}
.vid-table tbody tr:hover td{background:var(--c-hover);}
/* Column colours follow meaning, the same in both tables:
   green = discount, orange = patient paid, blue / green / purple = payers. */
.vid-table th.vid-col-hl{background:#d5f0e3;color:#0e7a5f;}
.vid-table td.vid-col-hl{background:var(--vid-hl) !important;color:var(--vid-green);}
.vid-table th.vid-col-pt{background:#fdecd6;color:#b54708;}
.vid-table td.vid-col-pt{background:#fffaf3 !important;}
.vid-table th.vid-col-nwp{background:#dbe9fd;color:#1d5fb8;}
.vid-table td.vid-col-nwp{background:#f6f9ff !important;}
.vid-table th.vid-col-hosp{background:#d9f2e6;color:#0e7a5f;}
.vid-table td.vid-col-hosp{background:#f5fbf8 !important;}
.vid-table th.vid-col-donor{background:#ebe4fd;color:#6938c4;}
.vid-table td.vid-col-donor{background:#faf8ff !important;}
.vid-table th .vid-dot{width:7px;height:7px;margin-right:5px;}
.vid-table td{padding:8px 7px;border-bottom:1px solid var(--border-color);white-space:nowrap;vertical-align:top;background:var(--card-bg);}
.vid-main-table .vid-sticky{position:sticky;left:0;z-index:1;}
.vid-main-table th.vid-sticky{z-index:3;}
.vid-row-return td{background:#fffafa;}
.vid-row-return td.vid-r,.vid-row-return td.vid-col-hl{color:var(--text-on-red,#b42318);}
.vid-row-warn td{background:#fffcf5;}
.vid-zero{color:var(--text-light,#b8c4d0);}
.vid-id{color:var(--text-color);font-weight:500;}
.vid-id:hover{color:var(--c-ink);text-decoration:underline;}
.vid-two{display:flex;flex-direction:column;gap:2px;line-height:1.35;}
.vid-sub{font-size:11.5px;color:var(--text-muted);min-height:15px;}
.vid-r{text-align:right !important;font-variant-numeric:tabular-nums;}
.vid-r .vid-two{align-items:flex-end;}
.vid-table th.vid-r{white-space:normal;min-width:70px;max-width:92px;line-height:1.3;vertical-align:bottom;}
.vid-clip{display:inline-block;max-width:140px;overflow:hidden;text-overflow:ellipsis;vertical-align:bottom;}
.vid-clip-sm{max-width:100px;}
.vid-clip-name{max-width:145px;}
.vid-pill{display:inline-block;padding:0 6px;border-radius:4px;font-size:11px;font-weight:500;line-height:17px;}
.vid-pill-warn{background:var(--bg-orange,#fff4e5);color:var(--text-on-orange,#b54708);}
.vid-pill-return{background:var(--bg-red,#fdecec);color:var(--text-on-red,#b42318);}
.vid-pill-admitted{background:var(--bg-cyan,#e6f9fd);color:var(--cyan-800,#0e7090);}
.vid-pill-muted{background:var(--subtle-fg,#f1f1f1);color:var(--text-muted);}
.vid-pill-opd{background:#e8f1fd;color:#1d5fb8;}
.vid-pill-ipd{background:var(--bg-purple,#f2ebff);color:var(--text-on-purple,#6b21a8);}
.vid-pill-daycare{background:#fdf0f7;color:#b0256f;}
.vid-pager{display:flex;justify-content:space-between;align-items:center;padding:10px 16px;font-size:12px;}
.vid-pager-buttons{display:flex;gap:6px;}
.vid-empty{padding:40px 12px;text-align:center;color:var(--text-muted);}
.vid-error{grid-column:1/-1;}

/* Loading placeholders */
.vid-skeleton{height:12px;border-radius:4px;background:linear-gradient(90deg,var(--subtle-fg,#f1f1f1) 25%,var(--border-color,#e5e7eb) 50%,var(--subtle-fg,#f1f1f1) 75%);
	background-size:200% 100%;animation:vid-shimmer 1.2s infinite;}
.vid-skeleton-big{height:22px;width:60%;margin-top:10px;}
.vid-skeleton-block{height:160px;margin:16px;}
.vid-skeleton-rows{display:flex;flex-direction:column;gap:12px;padding:16px;}
.vid-skeleton-rows .vid-skeleton{height:28px;}
@keyframes vid-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){.vid-skeleton{animation:none;}}

@media (max-width:1199px){.vid-summary-grid{grid-template-columns:minmax(0,1fr);}}
@media (max-width:767px){
	.vid-kpis{grid-template-columns:repeat(2,minmax(0,1fr));}
	.vid-share-track{display:none;}
	.vid-share-col{width:auto;}
	.vid-statement td,.vid-statement th{padding-left:12px;padding-right:12px;}
	.vid-field,.vid-field .form-control,.vid-field-date .form-control{width:100%;}
	.vid-filter-row > *{flex:1 1 140px;}
}
`;
		document.head.appendChild(style);
	}
}
