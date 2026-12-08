frappe.pages["visit-invoice-details"].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: __("Visit & Invoice Details"),
		single_column: true,
	});
	// A patient's own page is #patient=<patient ID> in the same tab; moving
	// between the list and a patient (or Back) loads the page again.
	$(window)
		.off("hashchange.vid")
		.on("hashchange.vid", () => {
			if (window.location.pathname.endsWith("/visit-invoice-details"))
				window.location.reload();
		});
	const hash = window.location.hash || "";
	if (hash.startsWith(VID_PATIENT_HASH)) {
		new VisitInvoicePatient(page, decodeURIComponent(hash.slice(VID_PATIENT_HASH.length)));
		return;
	}
	new VisitInvoiceDetails(page);
};

const VID_PATIENT_HASH = "#patient=";
// The page's own address, under /desk or /app, whichever this site uses.
const vid_page_url = () =>
	`${window.location.pathname.startsWith("/desk") ? "/desk" : "/app"}/visit-invoice-details`;
const vid_patient_url = (patient_id) =>
	`${vid_page_url()}${VID_PATIENT_HASH}${encodeURIComponent(patient_id)}`;
// Open a patient (or go back to the list) in this tab. Frappe's router takes
// link clicks itself and changes the address without loading the page, so
// set the address here and load the page once.
const vid_go = (url) => {
	window.history.pushState(null, "", url);
	window.location.reload();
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

// Colour of a claim's approval status pill.
const vid_approval_tone = (status) =>
	status === "Approved"
		? "yes"
		: status === "Rejected"
		? "return"
		: status === "Pending for approval"
		? "warn"
		: "muted";

// Line icons for the cards (fixed markup, never built from data).
const VID_ICON_PATHS = {
	visits: '<path d="M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 6 6 6 6 0 0 0 6-6V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3"/><path d="M8 15v1a6 6 0 0 0 6 6 6 6 0 0 0 6-6v-4"/><circle cx="20" cy="10" r="2"/>',
	bills: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/>',
	returns:
		'<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11"/>',
	matched:
		'<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
	medicine:
		'<path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/>',
	no_bill:
		'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="m17 8 5 5"/><path d="m22 8-5 5"/>',
	list: '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
	patients:
		'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
	review: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
	no_claim:
		'<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="m14.5 12.5-5 5"/><path d="m9.5 12.5 5 5"/>',
};
const vid_icon = (name) =>
	`<span class="vid-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${
		VID_ICON_PATHS[name] || ""
	}</svg></span>`;

// The cards that open the table, one per list.
const VID_LISTS = [
	{
		value: "",
		icon: "list",
		label: __("Visits and bills"),
		what: __("every row: visit, its bills, returns"),
		tone: "neutral",
	},
	{
		value: "patients",
		icon: "patients",
		label: __("Patients"),
		what: __("one row per patient: visits, bills, claims"),
		tone: "blue",
	},
	{
		value: "review",
		icon: "review",
		label: __("Needs review"),
		what: __("a visit or bill that couldn't be matched"),
		tone: "amber",
	},
	{
		value: "returns",
		icon: "returns",
		label: __("Returns on discounted bills"),
		what: __("already taken off the bill and the claim"),
		tone: "red",
	},
	{
		value: "unclaimed",
		icon: "no_claim",
		label: __("Bills with no claim"),
		what: __("discounted bills not claimed yet, with the reason"),
		tone: "slate",
	},
];

const VID_STATUS_TABS = [
	{ value: "", label: __("All rows"), tone: "neutral" },
	{ value: "review", label: __("Needs review"), tone: "amber" },
	{ value: "returns", label: __("Returns"), tone: "red" },
	{ value: "unclaimed", label: __("Not claimed"), tone: "slate" },
];

// The table shows either one row per bill (with the tabs above) or one row
// per patient.
const VID_VIEWS = [
	{ value: "", label: __("Each bill") },
	{ value: "patients", label: __("Each patient") },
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
const VID_PATIENT_PAID_COLOUR = "#98a2b3"; // grey: what patients paid
const VID_NWP_COLOUR = "#1e3a5f"; // navy: one colour family for all payers
const VID_HOSPITAL_COLOUR = "#6b85a8";
const VID_HOSPITAL_DEFAULT_COLOUR = "#3e5c82";
const VID_DONOR_COLOURS = ["#94a9c4", "#b4c3d6", "#cfd8e3"];

// Rows per page, and the table columns each person has hidden: both kept in
// this browser only.
const VID_PAGE_SIZES = [25, 50, 100, 200];
const VID_PREFS_KEY = "nwp_visit_invoice_details_prefs";
const VID_PREFS_VERSION = 2;
const VID_DEFAULT_HIDDEN = [
	"visit_status", // shown as "Admitted" in the Visit column
	"discount_method", // shown under the account head
	"invoice_total",
	"does_it_require_nwp",
	"needs_review", // such rows are already tinted amber and say why
];
const vid_load_prefs = () => {
	try {
		return JSON.parse(localStorage.getItem(VID_PREFS_KEY)) || {};
	} catch (e) {
		return {};
	}
};
const vid_save_prefs = (prefs) => {
	try {
		localStorage.setItem(VID_PREFS_KEY, JSON.stringify(prefs));
	} catch (e) {
		// private window or storage blocked: the choice lasts until reload
	}
};

class VisitInvoiceDetails {
	constructor(page) {
		this.page = page;
		const prefs = vid_load_prefs();
		this.state = {
			status: "",
			date_preset: "all",
			start: 0,
			all_heads: false,
			page_length: VID_PAGE_SIZES.includes(prefs.page_length)
				? prefs.page_length
				: VID_PAGE_SIZE,
			// Columns hidden until someone turns them on: their detail is
			// already shown inside another column, or they are rarely needed.
			hidden: new Set(
				prefs.v === VID_PREFS_VERSION && Array.isArray(prefs.hidden)
					? prefs.hidden
					: VID_DEFAULT_HIDDEN
			),
			table_open: false, // the table shows once a list card is clicked
		};
		this.request_id = 0;
		this.check_request_id = 0;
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
				<div class="vid-intro">
					<div class="vid-intro-text">
						<div class="vid-scope"></div>
						<div class="vid-intro-sub">${__(
							"How the hospital's visits (Bahmni) and bills (Odoo) become NWP registrations and claims, step by step, for the chosen dates."
						)}</div>
					</div>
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
							)}" title="${__("Press / to jump here")}">`,
							"vid-field-search"
						)}
						${field(__("Visit type"), select("treatment_category"))}
						${field(__("Registration status"), select("registration_status"))}
						${field(__("Account head"), select("discount_account_head"), "vid-field-wide")}
						<button type="button" class="btn btn-default btn-sm vid-clear-btn">${__("Clear filters")}</button>
					</div>
					<div class="vid-chips"></div>
				</section>

				<div class="vid-summary-grid">
					<section class="vid-card vid-match-card" aria-label="${__("Does it match?")}">
					<div class="vid-skeleton vid-skeleton-block"></div>
				</section>
					<section class="vid-card vid-money"><div class="vid-skeleton vid-skeleton-block"></div></section>
				</div>
				<section class="vid-card vid-heads-card"><div class="vid-skeleton vid-skeleton-block"></div></section>

				<section class="vid-card vid-check vid-flow-card" aria-label="${__("How the data flows")}">
					<div class="vid-skeleton vid-skeleton-block"></div>
				</section>

				<div class="vid-section-head">
					<div class="vid-section-title">${__("Open a list")}</div>
					<div class="vid-section-sub">${__(
						"See the rows behind the numbers, export them, or click a patient to open their page."
					)}</div>
				</div>
				<section class="vid-lists" aria-label="${__("Lists")}">
					${VID_LISTS.map(
						(l) => `<button type="button" class="vid-list-card" data-status="${
							l.value
						}" aria-pressed="false">
							<span class="vid-card-top">${vid_icon(l.icon)}<span class="vid-list-label">${l.label}</span></span>
							<span class="vid-list-count">–</span>
							<span class="vid-list-what">${l.what}</span>
						</button>`
					).join("")}
				</section>
				<section class="vid-card vid-results" hidden>
					<div class="vid-results-head">
						<div class="vid-results-left">
							<div class="vid-results-title">${__("Bills")}</div>
							<span class="vid-results-count"></span>
						</div>
						<div class="vid-results-tools">
							<div class="dropdown vid-columns">
								<button type="button" class="btn btn-default btn-sm dropdown-toggle" data-toggle="dropdown" aria-haspopup="true" aria-expanded="false">
									${frappe.utils.icon("table", "sm")} ${__("Columns")}
								</button>
								<div class="dropdown-menu dropdown-menu-right vid-columns-menu"></div>
							</div>
							<button type="button" class="btn btn-default btn-sm vid-fullscreen-btn" title="${__(
								"Show the table over the whole window (Esc to leave)"
							)}">${frappe.utils.icon("expand", "sm")} <span>${__(
			"Full screen"
		)}</span></button>
							<button type="button" class="btn btn-default btn-sm vid-close-btn" title="${__(
								"Hide the table"
							)}">${frappe.utils.icon("close", "sm")} <span>${__(
			"Close"
		)}</span></button>
						</div>
					</div>
					<div class="vid-results-bar">
						<div class="vid-results-note">${__(
							"One row per bill. Click a patient's name to see all their visits, bills and claims, or a visit, bill or return number to open it (records open in a new tab)."
						)}</div>
					</div>
					<div class="vid-table-wrap"></div>
					<div class="vid-pager"></div>
				</section>


			</div>
		`).appendTo(this.page.body);

		this.$scope = this.$root.find(".vid-scope");
		this.$context = this.$root.find(".vid-context");
		this.$chips = this.$root.find(".vid-chips");
		this.$kpis = this.$root.find(".vid-kpis");
		this.$check = this.$root.find(".vid-check");
		this.$match = this.$root.find(".vid-match-card");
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
		return ["teal", "blue", "purple", "green", "green"]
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
		$r.on("click", ".vid-list-card[data-status], .vid-count-action, .vid-returns-note", (e) =>
			this.open_list($(e.currentTarget).attr("data-status"))
		);
		$r.on("click", ".vid-close-btn", () => this.close_list());
		$r.on("click", ".vid-chip-remove", (e) =>
			this.remove_filter($(e.currentTarget).attr("data-key"))
		);
		$r.on("click", ".vid-clear, .vid-clear-btn", () => this.clear_filters());
		$r.on("change", ".vid-page-size", (e) => {
			this.state.page_length = cint($(e.currentTarget).val()) || VID_PAGE_SIZE;
			this.save_prefs();
			this.refresh();
		});
		// The column menu stays open while ticking several columns.
		$r.on("click", ".vid-columns-menu", (e) => e.stopPropagation());
		$r.on("change", ".vid-col-toggle", (e) => {
			const key = $(e.currentTarget).attr("data-key");
			if (e.currentTarget.checked) this.state.hidden.delete(key);
			else this.state.hidden.add(key);
			this.save_prefs();
			this.render_table(this.last_rows || []);
		});
		// A click anywhere on a patient's row opens their page in this tab
		// (links inside the row keep their own action).
		$r.on("click", ".vid-prow", (e) => {
			if ($(e.target).closest("a, button, input, select").length) return;
			if (window.getSelection && String(window.getSelection())) return; // selecting text
			vid_go(vid_patient_url($(e.currentTarget).attr("data-pid")));
		});
		// The patient's name link: same as the row (Ctrl/Cmd-click still opens
		// a new tab).
		$r.on("click", "a.vid-patient-link", (e) => {
			if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
			e.preventDefault();
			e.stopPropagation();
			vid_go(e.currentTarget.getAttribute("href"));
		});
		$r.on("click", ".vid-check-cell, .vid-flow-link[data-kind]", (e) =>
			this.show_check_list($(e.currentTarget).attr("data-kind"))
		);
		$r.on("click", ".vid-flow-link[data-status]", (e) =>
			this.open_list($(e.currentTarget).attr("data-status"))
		);
		$r.on("click", ".vid-col-reset", () => {
			this.state.hidden.clear();
			this.save_prefs();
			this.render_table(this.last_rows || []);
		});
		$r.on("click", ".vid-heads-toggle", () => {
			this.state.all_heads = !this.state.all_heads;
			this.render_heads(this.last_summary);
		});
		$r.on("click", ".vid-pager [data-dir]", (e) => {
			this.state.start = Math.max(
				0,
				this.state.start +
					cint($(e.currentTarget).attr("data-dir")) * this.state.page_length
			);
			this.refresh({ keep_page: true });
			this.scroll_to_table();
		});
		$r.on("click", ".vid-retry", () => this.refresh({ keep_page: true }));
		$r.on("click", ".vid-fullscreen-btn", () => this.toggle_fullscreen());
		$(document).on("keydown.vid", (e) => {
			if (e.key === "Escape" && this.$root.find(".vid-results").hasClass("vid-fullscreen"))
				this.toggle_fullscreen(false);
			// "/" jumps to the patient search, unless typing somewhere already.
			if (
				e.key === "/" &&
				!$(e.target).is("input, textarea, select, [contenteditable]") &&
				this.$root.is(":visible")
			) {
				e.preventDefault();
				this.$root.find("input[data-filter=patient_id]").trigger("focus");
			}
		});
	}

	open_list(status) {
		// A card opens its list in the table under the cards; clicking the
		// open card again closes it.
		if (this.state.table_open && this.state.status === status) {
			this.close_list();
			return;
		}
		this.state.status = status;
		this.state.table_open = true;
		this.$root.find(".vid-results").prop("hidden", false);
		this.sync_controls();
		this.refresh();
		this.scroll_to_table();
	}

	close_list() {
		this.state.table_open = false;
		this.toggle_fullscreen(false);
		this.$root.find(".vid-results").prop("hidden", true);
		this.sync_controls();
	}

	save_prefs() {
		vid_save_prefs({
			v: VID_PREFS_VERSION,
			page_length: this.state.page_length,
			hidden: [...this.state.hidden],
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
		const patients = this.state.status === "patients";
		this.$root.find(".vid-view").each((_, el) => {
			const on = ($(el).attr("data-status") === "patients") === patients;
			$(el)
				.toggleClass("active", on)
				.attr("aria-selected", on ? "true" : "false");
		});
		const list = VID_LISTS.find((l) => l.value === this.state.status) || VID_LISTS[0];
		this.$root.find(".vid-results-title").text(list.label);
		this.$root.find(".vid-list-card[data-status], .vid-count-action").each((_, el) => {
			const on = this.state.table_open && $(el).attr("data-status") === this.state.status;
			$(el)
				.toggleClass("active", on)
				.attr("aria-pressed", on ? "true" : "false");
		});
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
							.join("")
				: ""
		);
		this.$root.find(".vid-clear-btn").prop("disabled", !chips.length);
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
		this.load_check();
		const id = ++this.request_id;
		this.$root.addClass("vid-loading");
		this.render_scope();

		frappe.call({
			method: `${VID_METHOD}.get_details`,
			args: {
				filters: this.get_filters(),
				start: this.state.start,
				page_length: this.state.page_length,
			},
			callback: (r) => {
				if (id !== this.request_id) return; // a newer request is on its way
				const {
					rows = [],
					summary = {},
					total_rows = 0,
					tab_counts = {},
					unclaimed_reasons = [],
					match = null,
				} = r.message || {};
				this.last_match = match;
				this.render_match();
				this.last_reasons = unclaimed_reasons;
				this.last_counts = tab_counts;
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
				this.$check.html(retry);
				this.$match.html("");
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
		this.render_flow();
		this.render_money(s);
	}

	// --------------------------------------------- Bahmni <-> Odoo check

	load_check() {
		// Plain counts over every visit and bill for the chosen dates and
		// patient search: who visited, who was billed, and what doesn't match.
		const id = ++this.check_request_id;
		const filters = {};
		["date_from", "date_to", "patient_id"].forEach((k) => {
			const v = this.get_filters()[k];
			if (v) filters[k] = v;
		});
		this.check_filters = filters;
		frappe.call({
			method: `${VID_METHOD}.get_check`,
			type: "GET",
			args: { filters },
			callback: (r) => {
				if (id === this.check_request_id) this.render_check(r.message || {});
			},
			error: () => {
				if (id === this.check_request_id) this.$check.html("");
			},
		});
	}

	render_check(c) {
		this.last_check = c;
		this.render_flow();
	}

	render_flow() {
		// One left-to-right picture of the hospital's records: what Bahmni
		// and Odoo hold, and how bills find their visits. Solid boxes go on;
		// dashed boxes stop there, with the reason. Every box opens its list.
		const c = this.last_check;
		const s = this.last_summary;
		if (!c || !s) return; // both requests have to be back
		const n = (k) => (c[k] || {}).count || 0;

		const node = ({ tone, icon, label, value, note = "", extra = "", open = "" }) => {
			const tag = open ? 'button type="button"' : "div";
			const end = open ? "button" : "div";
			return `<${tag} class="vid-node vid-node-${tone} ${
				open ? "vid-flow-link" : ""
			}" ${open}>
				<span class="vid-card-top">${vid_icon(icon)}<span class="vid-node-label">${label}</span></span>
				<span class="vid-node-value">${value}</span>
				${note ? `<span class="vid-node-note">${note}</span>` : ""}
				${extra}
			</${end}>`;
		};
		const stops = (why) => `<span class="vid-node-why">${__("Stops here")}: ${why}</span>`;
		const kind = (k) => `data-kind="${k}"`;
		const head = (no, title, sub) => `
			<div class="vid-pipe-head">
				<span class="vid-pipe-no">${no}</span>
				<span><b>${title}</b><span>${sub}</span></span>
			</div>`;
		const arrow = `<div class="vid-pipe-arrow" aria-hidden="true">${frappe.utils.icon(
			"right",
			"md"
		)}</div>`;
		this.$check.html(`
			<div class="vid-card-head">
				<div class="vid-card-title">${__("How the data flows")}</div>
				<div class="vid-card-sub">${__(
					"Left to right, for the chosen dates. Solid boxes go on to the next step; dashed boxes stop there. Click a box to see its list."
				)}</div>
			</div>
			<div class="vid-pipe">
				<div class="vid-pipe-col">
					${head(1, __("Hospital systems"), __("as they are in Bahmni and Odoo"))}
					${node({
						tone: "bahmni",
						icon: "visits",
						label: __("Bahmni: patient visits"),
						value: vid_num(n("visits")),
						note: __("every time a patient came"),
						open: kind("visits"),
					})}
					${node({
						tone: "odoo",
						icon: "bills",
						label: __("Odoo: invoices"),
						value: vid_num(n("bills")),
						note: __(
							"every bill; one visit can have several (medicine, lab, consultation)"
						),
						open: kind("bills"),
					})}
					${node({
						tone: "return",
						icon: "returns",
						label: __("Odoo: medicine returns"),
						value: vid_num(n("returns")),
						note: __("{0}, taken off their bills", [
							vid_money((c.returns || {}).amount),
						]),
						open: kind("returns"),
					})}
				</div>
				${arrow}
				<div class="vid-pipe-col">
					${head(2, __("Bill matched to a visit"), __("same patient, bill date within the visit"))}
					${node({
						tone: "go",
						icon: "matched",
						label: __("Visits that took a bill"),
						value: vid_num(n("visits_with_bill")),
						note: __("{0} bills belong to these visits", [
							vid_num(n("bills") - n("bills_no_visit")),
						]),
						open: kind("visits_with_bill"),
					})}
					${node({
						tone: "go",
						icon: "medicine",
						label: __("Bills with no Bahmni visit"),
						value: vid_num(n("bills_no_visit")),
						note: __('medicine only: given a "Pharmacy only" visit'),
						open: kind("bills_no_visit"),
					})}
					${node({
						tone: "stop",
						icon: "no_bill",
						label: __("Came, took no bill"),
						value: vid_num(n("visits_no_bill")),
						extra: stops(__("no bill, nothing to claim")),
						open: kind("visits_no_bill"),
					})}
				</div>
			</div>
		`);
	}

	render_match() {
		// "Does it match?": the claims against their bills (always, for the
		// chosen dates).
		const m = this.last_match;
		if (!m) return;
		const ok = (text) =>
			`<span class="vid-verdict vid-verdict-ok">${frappe.utils.icon(
				"check",
				"xs"
			)} ${text}</span>`;
		const bad = (text, tone = "bad") =>
			`<span class="vid-verdict vid-verdict-${tone}">${text}</span>`;
		const diff_cell = (a, b, differ) => {
			const d = flt(b) - flt(a);
			if (!differ && Math.abs(d) < 1) return ok(__("Same"));
			if (!differ)
				return ok(
					__("Same (paise: {0})", [
						`${d > 0 ? "+" : "−"}${format_currency(Math.abs(d), "INR", 2)}`,
					])
				);
			return bad(__("{0} differ", [vid_num(differ)]));
		};
		const claims_rows = (m.amounts || [])
			.map(
				(a) => `<tr>
					<td>${vid_esc(a.label)}</td>
					<td class="vid-num">${vid_money(a.bills)}</td>
					<td class="vid-num">${vid_money(a.claims)}</td>
					<td>${diff_cell(a.bills, a.claims, a.claims_differ)}</td>
				</tr>`
			)
			.join("");
		const all_ok = (m.amounts || []).every((a) => !a.claims_differ);

		this.$match.html(`
			<div class="vid-card-head">
				<div class="vid-card-title">${__("Does it match?")}</div>
				<div class="vid-card-sub">${__("Every claim must carry exactly the amounts of its bill.")}</div>
			</div>
			<div class="vid-match">
				<div class="vid-match-panel">
					<div class="vid-match-head">
						<div>
							<div class="vid-match-title">${__("Claims against their bills")}</div>
							<div class="vid-match-sub">${__("{0} claims, one per bill, for the chosen dates", [
								vid_num(m.claims),
							])}</div>
						</div>
						${all_ok ? ok(__("All match")) : bad(__("Some claims differ from their bill"))}
					</div>
					<table class="vid-match-table">
						<thead><tr>
							<th>${__("Amount")}</th>
							<th class="vid-num">${__("On the bills")}</th>
							<th class="vid-num">${__("In the claims")}</th>
							<th>${__("Result")}</th>
						</tr></thead>
						<tbody>${claims_rows}</tbody>
					</table>
					<div class="vid-match-note">${__(
						"A claim keeps whole rupees, so the totals can differ by a few paise only."
					)}</div>
				</div>
			</div>
		`);
	}

	show_check_list(kind) {
		const titles = {
			registrations: __("Patient Registrations"),
			visits: __("Patient visits"),
			visits_with_bill: __("Visits that took a bill"),
			visits_no_bill: __("Came, but took no bill"),
			bills: __("Invoices"),
			bills_no_visit: __("Bill only, no visit in Bahmni"),
			bills_discounted: __("Bills with a discount"),
			bills_no_discount: __("Bills with no discount"),
			returns: __("Returned"),
		};
		const is_visit = kind.startsWith("visits");
		const is_reg = kind === "registrations";
		const no_amount = is_visit || is_reg;
		// A visit row says which log it is in (with a bill or not).
		const doctype_of = (row) =>
			row.log ||
			(is_visit
				? "Bahmni Patient Visit Log"
				: kind === "returns"
				? "Odoo Return Log"
				: "Odoo Invoice Log");
		const dialog = new frappe.ui.Dialog({
			title: titles[kind],
			size: "extra-large",
			fields: [{ fieldtype: "HTML", fieldname: "list" }],
		});
		// A new list each time: drop this one from the page once it's closed.
		dialog.$wrapper.on("hidden.bs.modal", () => dialog.$wrapper.remove());
		const $body = dialog.fields_dict.list.$wrapper;
		$body.html(
			`<div class="vid-skeleton-rows">${'<div class="vid-skeleton"></div>'.repeat(5)}</div>`
		);
		dialog.show();
		frappe.call({
			method: `${VID_METHOD}.get_check_list`,
			type: "GET",
			args: { kind, filters: this.check_filters || {} },
			callback: (r) => {
				const rows = r.message || [];
				const number_label = is_reg
					? __("Registration")
					: is_visit
					? __("Visit")
					: kind === "returns"
					? __("Return")
					: __("Bill");
				$body.html(`
					<div class="vid-page vid-check-list">
						<div class="vid-muted vid-check-list-note">${
							rows.length >= 500
								? __("Showing the newest 500. Narrow the dates to see the rest.")
								: __(
										"{0} rows, newest first. Click a patient to open their dashboard.",
										[vid_num(rows.length)]
								  )
						}</div>
						<div class="vid-table-wrap">
							<table class="vid-table">
								<thead><tr>
									<th>${__("Patient")}</th>
									<th>${number_label}</th>
									<th>${__("Date")}</th>
									<th>${
										is_reg
											? __("Status")
											: is_visit
											? __("Type")
											: kind === "returns"
											? __("Against bill")
											: __("Items")
									}</th>
									${no_amount ? "" : `<th class="vid-r">${__("Amount")}</th>`}
								</tr></thead>
								<tbody>${rows
									.map(
										(row) => `<tr>
										<td><div class="vid-two"><a class="vid-patient-link" href="${vid_patient_url(row.patient_id)}">${
											row.patient_name
												? vid_esc(row.patient_name)
												: `<span class="vid-muted">${__(
														"Name not synced"
												  )}</span>`
										}</a><span class="vid-sub">${vid_esc(
											row.patient_id
										)}</span></div></td>
										<td><a class="vid-id" href="${frappe.utils.get_form_link(
											doctype_of(row),
											row.name
										)}" target="_blank" rel="noopener">${vid_esc(
											row.name
										)}</a></td>
										<td>${
											is_visit &&
											row.date_of_discharge &&
											row.date_of_discharge !== row.date
												? `${vid_date(row.date)} → ${vid_date(
														row.date_of_discharge
												  )}`
												: vid_date(row.date)
										}${
											row.visit_status === "Active"
												? ` <span class="vid-pill vid-pill-admitted">${__(
														"Still admitted"
												  )}</span>`
												: ""
										}</td>
										<td class="vid-wrap-cell"><span class="vid-clip vid-check-detail" title="${vid_esc(
											row.detail || row.treatment_category || ""
										)}">${vid_esc(
											is_visit
												? row.treatment_category || ""
												: String(row.detail || "").split("\n")[0]
										)}</span></td>
										${no_amount ? "" : `<td class="vid-r">${vid_money(row.amount)}</td>`}
									</tr>`
									)
									.join("")}</tbody>
							</table>
						</div>
					</div>`);
			},
			error: () =>
				$body.html(
					`<div class="vid-empty vid-error">${__("Couldn't load the list.")}</div>`
				),
		});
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
		// A payer with nothing in this period is left out (NWP is always shown).
		const payers = this.payers(s).filter((p, i) => i === 0 || flt(p.value));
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
		// Payer columns that are empty for every account head are left out.
		const payer_cols = [
			{ key: "nwp", label: __("NWP"), colour: VID_NWP_COLOUR },
			{
				key: "hospital_default",
				label: __("Hospital (default)"),
				colour: VID_HOSPITAL_DEFAULT_COLOUR,
			},
			{ key: "hospital", label: __("Hospital (additional)"), colour: VID_HOSPITAL_COLOUR },
			{ key: "other_donor", label: __("Other donor"), colour: VID_DONOR_COLOURS[0] },
		].filter((c) => heads.some((h) => flt(h[c.key])));
		const share_bar = (part) =>
			`<span class="vid-share"><span class="vid-share-track"><span style="width:${vid_pct(
				part,
				discount
			)}%"></span></span>${vid_pct(part, discount)}%</span>`;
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
						<th class="vid-r vid-share-col">${__("Share")}</th>
						${payer_cols
							.map(
								(c) =>
									`<th class="vid-r"><i class="vid-dot" style="background:${c.colour}"></i>${c.label}</th>`
							)
							.join("")}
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
								<td class="vid-r">${share_bar(h.discount)}</td>
								${payer_cols.map((c) => `<td class="vid-r">${amount(h[c.key])}</td>`).join("")}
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
		this.$root.find(".vid-list-card[data-status]").each((_, el) => {
			const n = counts[$(el).attr("data-status")];
			$(el)
				.toggleClass("vid-list-zero", !n)
				.find(".vid-list-count")
				.text(n === undefined ? "–" : vid_num(n));
		});
		const shown = counts[this.state.status];
		this.$root
			.find(".vid-results-count")
			.text(shown === undefined ? "" : __("{0} rows", [vid_num(shown)]));
		this.$root.find(".vid-view").each((_, el) => {
			const view = VID_VIEWS.find((v) => v.value === $(el).attr("data-status"));
			// Only the patient count: the bill view's rows also hold returns and
			// visits without a bill, so its count would not match the Bills card.
			const n = view.value === "patients" ? counts.patients : undefined;
			$(el).html(
				`${view.label}${
					n === undefined ? "" : ` <span class="vid-tab-count">${vid_num(n)}</span>`
				}`
			);
		});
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
		this.$root
			.find(".vid-results-note")
			.text(
				this.state.status === "patients"
					? __(
							"One row per patient, those claimed most often first. Click a patient to open their full page."
					  )
					: __(
							"One row per bill. Click a patient's name to open everything about that patient, or any number to open that record in a new tab."
					  )
			);
		if (this.state.status === "patients" && rows.length) {
			this.render_patient_table(rows);
			return;
		}
		if (!rows.length) {
			const why =
				this.state.status === "review"
					? __("Nothing needs review for these filters.")
					: this.state.status === "returns"
					? __("No returns for these filters.")
					: this.state.status === "unclaimed"
					? __("Every visit and bill for these filters has a claim.")
					: this.state.status === "patients"
					? __("No patients for these filters.")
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
				key: "patient",
				cls: "vid-sticky",
				html: (r) =>
					two(
						r.patient_id
							? `<a class="vid-clip vid-clip-name vid-patient-link" href="${vid_patient_url(
									r.patient_id
							  )}" title="${vid_esc(
									__("Open {0}'s page: all visits, bills and claims", [
										r.patient_name || r.patient_id,
									])
							  )}">${
									r.patient_name
										? vid_esc(r.patient_name)
										: `<span class="vid-muted">${__("Name not synced")}</span>`
							  }</a>`
							: r.patient_name
							? `<b class="vid-clip vid-clip-name">${vid_esc(r.patient_name)}</b>`
							: `<span class="vid-muted">${__("Name not synced")}</span>`,
						[vid_esc(r.patient_id), vid_esc(r.registration_status)]
							.filter(Boolean)
							.join(" · ")
					),
			},
			{
				label: __("Visit"),
				key: "visit",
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
								`${visit_dates(r)}${
									r.visit_status === "Active"
										? ` ${pill("admitted", __("Admitted"))}`
										: ""
								}`
						  ),
			},
			{
				label: __("Diagnosis / Doctor"),
				key: "diagnosis_doctor",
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
				key: "bill",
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
				key: "visit_status",
				html: (r) =>
					r.visit_status
						? pill(r.visit_status === "Active" ? "admitted" : "muted", r.visit_status)
						: "",
			},
			{
				label: __("Account head"),
				key: "account_head",
				cls: "vid-wrap-cell",
				html: (r) =>
					`<span class="vid-head-name">${vid_esc(
						r.discount_account_head
					)}</span><span class="vid-sub">${vid_esc(r.discount_method || "")}</span>`,
			},
			{
				label: __("Discount method"),
				key: "discount_method",
				html: (r) => vid_esc(r.discount_method || ""),
			},
			{
				label: __("Total bill"),
				key: "total_bill",
				num: true,
				html: (r) => amount(r.total_bill),
			},
			{
				label: __("Discount amount"),
				key: "discount_amount",
				num: true,
				cls: "vid-col-hl",
				html: (r) => `<b>${amount(r.discount_amount)}</b>`,
			},
			{
				label: __("Invoice total"),
				key: "invoice_total",
				num: true,
				html: (r) => amount(r.invoice_total),
			},
			{
				label: __("Patient contribution"),
				key: "patient_contribution",
				num: true,
				cls: "vid-col-pt",
				html: (r) => amount(r.patient_contribution),
			},
			{
				label: __("Does it require NWP"),
				key: "does_it_require_nwp",
				cls: "vid-c",
				html: (r) =>
					r.requires_nwp
						? pill(r.requires_nwp === "Yes" ? "yes" : "muted", __(r.requires_nwp))
						: "",
			},
			{
				label: __("Hospital contribution (default)"),
				key: "hospital_contribution_default",
				auto: "hospital_default_contribution",
				num: true,
				cls: "vid-col-hosp",
				html: (r) => amount(r.hospital_default_contribution),
			},
			{
				label: __("Hospital contribution (additional)"),
				key: "hospital_contribution_additional",
				num: true,
				cls: "vid-col-hosp",
				html: (r) => amount(r.hospital_additional_contribution),
			},
			{
				label: __("NWP contribution"),
				key: "nwp_contribution",
				num: true,
				cls: "vid-col-nwp",
				html: (r) => amount(r.nwp_contribution),
			},
			{
				label: __("Other donor contribution"),
				key: "other_donor_contribution",
				auto: "other_donor_contribution",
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
				key: "patient_registration",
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
				key: "claim",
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
				key: "needs_review",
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
		const shown = this.visible_columns(columns, rows);
		this.$table.html(`
			<table class="vid-table vid-main-table">
				<thead><tr>${shown.map((c) => `<th class="${cls(c)}">${head(c.label)}</th>`).join("")}</tr></thead>
				<tbody>
					${rows
						.map(
							(r) =>
								`<tr class="${[
									cint(r.needs_manual_review) ? "vid-row-warn" : "",
									r.is_return || cint(r.fully_returned) ? "vid-row-return" : "",
								].join(" ")}">${shown
									.map((c) => `<td class="${cls(c)}">${c.html(r)}</td>`)
									.join("")}</tr>`
						)
						.join("")}
				</tbody>
			</table>
		`);
	}

	render_patient_table(rows) {
		// One row per patient; the name opens the patient's own page.
		const amount = (v) => (flt(v) ? vid_money(v) : `<span class="vid-zero">—</span>`);
		const count = (v) => (cint(v) ? vid_num(v) : `<span class="vid-zero">0</span>`);
		const columns = [
			{
				label: __("Patient"),
				key: "p_patient",
				cls: "vid-sticky",
				html: (r) =>
					`<div class="vid-two"><div><a class="vid-clip vid-clip-name vid-patient-link" href="${vid_patient_url(
						r.patient_id
					)}">${
						r.patient_name
							? vid_esc(r.patient_name)
							: `<span class="vid-muted">${__("Name not synced")}</span>`
					}</a></div><div class="vid-sub">${[
						vid_esc(r.patient_id),
						vid_esc(r.registration_status),
					]
						.filter(Boolean)
						.join(" · ")}</div></div>`,
			},
			{
				label: __("Patient Registration"),
				key: "p_patient_registration",
				html: (r) =>
					r.registration_id
						? `<a class="vid-id" href="${frappe.utils.get_form_link(
								"Patient Registration",
								r.registration_id
						  )}" target="_blank" rel="noopener">${vid_esc(r.registration_id)}</a>`
						: `<span class="vid-pill vid-pill-muted">${__("Not registered")}</span>`,
			},
			{ label: __("Visits"), key: "p_visits", num: true, html: (r) => count(r.visits) },
			{ label: __("Bills"), key: "p_bills", num: true, html: (r) => count(r.bills) },
			{
				label: __("Claims"),
				key: "p_times_claimed",
				cls: "vid-wrap-cell vid-claims-col",
				html: (r) =>
					cint(r.claims)
						? `<div class="vid-two"><div><b>${vid_num(r.claims)}</b> ${
								cint(r.claims) === 1 ? __("claim") : __("claims")
						  }</div><div class="vid-claim-mix">${Object.entries(
								r.claims_by_status || {}
						  )
								.map(
									([status, n]) =>
										`<span class="vid-pill vid-pill-${vid_approval_tone(
											status
										)}">${vid_num(n)} ${vid_esc(__(status))}</span>`
								)
								.join(" ")}</div></div>`
						: `<span class="vid-pill vid-pill-muted">${__("No claim")}</span>`,
			},
			{
				label: __("Bills not claimed"),
				key: "p_bills_not_claimed",
				num: true,
				html: (r) =>
					cint(r.unclaimed_bills)
						? `<span class="vid-pill vid-pill-warn">${vid_num(
								r.unclaimed_bills
						  )}</span>`
						: count(0),
			},
			{
				label: __("Total bill"),
				key: "p_total_bill",
				num: true,
				html: (r) => amount(r.total_bill),
			},
			{
				label: __("Discount"),
				key: "p_discount",
				num: true,
				html: (r) => amount(r.discount_amount),
			},
			{
				label: __("Patient contribution"),
				key: "p_patient_contribution",
				num: true,
				cls: "vid-col-pt",
				html: (r) => amount(r.patient_contribution),
			},
			{
				label: __("Hospital contribution (additional)"),
				key: "p_hospital_contribution_additional",
				auto: "hospital_additional_contribution",
				num: true,
				cls: "vid-col-hosp",
				html: (r) => amount(r.hospital_additional_contribution),
			},
			{
				label: __("NWP contribution"),
				key: "p_nwp_contribution",
				num: true,
				cls: "vid-col-nwp",
				html: (r) => amount(r.nwp_contribution),
			},
			{
				label: __("Other donor contribution"),
				key: "p_other_donor_contribution",
				auto: "other_donor_contribution",
				num: true,
				cls: "vid-col-donor",
				html: (r) => amount(r.other_donor_contribution),
			},
			{
				label: __("Last visit / bill"),
				key: "p_last_visit_bill",
				html: (r) => vid_date(r.last_date),
			},
		];
		const cls = (c) => [c.num ? "vid-r" : "", c.cls || ""].join(" ");
		const shown = this.visible_columns(columns, rows);
		this.$table.html(`
			<table class="vid-table vid-main-table">
				<thead><tr>${shown
					.map((c) => `<th class="${cls(c)}">${vid_esc(c.label)}</th>`)
					.join("")}</tr></thead>
				<tbody>${rows
					.map(
						(r) =>
							`<tr class="vid-prow" data-pid="${vid_esc(r.patient_id)}" title="${__(
								"Click to open this patient's dashboard"
							)}">${shown
								.map((c) => `<td class="${cls(c)}">${c.html(r)}</td>`)
								.join("")}</tr>`
					)
					.join("")}</tbody>
			</table>
		`);
	}

	visible_columns(columns, rows = []) {
		// The first column (the patient) is always shown; the rest can be
		// hidden from the Columns menu. A money column that is empty on every
		// row of this page is left out too, so the table fits the screen.
		const empty = (c) => c.auto && rows.length && rows.every((r) => !flt(r[c.auto]));
		const shown = columns.filter(
			(c, i) => i === 0 || (!this.state.hidden.has(c.key) && !empty(c))
		);
		const hidden_here = columns.filter((c) => this.state.hidden.has(c.key)).length;
		this.$root
			.find(".vid-columns > .dropdown-toggle")
			.toggleClass("vid-columns-on", hidden_here > 0)
			.attr("title", hidden_here ? __("{0} columns hidden", [hidden_here]) : "");
		this.$root.find(".vid-columns-menu").html(`
			<div class="vid-columns-head">
				<span>${__("Show columns")}</span>
				<button type="button" class="vid-col-reset">${__("Show all")}</button>
			</div>
			${columns
				.slice(1)
				.map(
					(c) => `<label class="vid-columns-item">
						<input type="checkbox" class="vid-col-toggle" data-key="${c.key}" ${
						this.state.hidden.has(c.key) ? "" : "checked"
					}>
						<span>${vid_esc(c.label)}${
						empty(c)
							? ` <span class="vid-muted">(${__("empty on this page")})</span>`
							: ""
					}</span>
					</label>`
				)
				.join("")}
		`);
		return shown;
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
		const page = Math.floor(this.state.start / this.state.page_length) + 1;
		const pages = Math.max(1, Math.ceil(total / this.state.page_length));
		this.$pager.html(`
			<span class="vid-muted">${__("Showing {0}–{1} of {2}", [
				vid_num(from),
				vid_num(to),
				vid_num(total),
			])}</span>
			<span class="vid-pager-buttons">
				<label class="vid-page-size-label">${__("Rows per page")}
					<select class="form-control input-xs vid-page-size">${VID_PAGE_SIZES.map(
						(n) =>
							`<option value="${n}" ${
								n === this.state.page_length ? "selected" : ""
							}>${n}</option>`
					).join("")}</select>
				</label>
				<span class="vid-muted vid-page-no">${__("Page {0} of {1}", [page, pages])}</span>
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
		style.textContent = `
/* One calm look: white cards, thin grey borders, grey table headings.
   Colour only carries meaning — payer dots, discount (green), review
   (amber), returns (red) — and is the same everywhere on the page. */
.vid-page{--vid-green:#1e3a5f;--vid-hl:#eef2f7;--vid-line:var(--border-color,#e4e7ec);
	--vid-head:var(--subtle-fg,#f8f9fa);--vid-ink:var(--heading-color,var(--text-color));--vid-accent:#1e3a5f;
	--vid-radius:10px;display:flex;flex-direction:column;gap:16px;padding:4px 0 40px;}
/* Nothing on this page may make the page wider than the screen: wide
   tables scroll inside their own box instead. */
.vid-page{max-width:100%;min-width:0;overflow-x:clip;}
.vid-page > *{min-width:0;max-width:100%;}
.vid-page,.vid-card{--c-ink:var(--vid-ink);--c-head:var(--card-bg);--c-th:var(--vid-head);--c-line:var(--vid-line);--c-th-line:var(--vid-line);--c-hover:var(--subtle-fg,#f8f9fa);}
.vid-loading .vid-table-wrap,.vid-loading .vid-kpis,.vid-loading .vid-summary-grid,.vid-loading .vid-check{opacity:.55;transition:opacity .15s;}
.vid-muted{color:var(--text-muted);}
.vid-link{color:var(--vid-accent);font-weight:600;}
.vid-card{background:var(--card-bg);border:1px solid var(--vid-line);border-radius:var(--vid-radius);min-width:0;overflow:hidden;
	box-shadow:0 1px 2px rgba(16,24,40,.04);}
.vid-card-head{display:flex;justify-content:space-between;align-items:baseline;gap:10px;padding:14px 18px 12px;
	background:var(--card-bg);border-bottom:1px solid var(--vid-line);}
.vid-card-title{font-size:14px;font-weight:600;color:var(--vid-ink);}
.vid-card-sub{font-size:12px;color:var(--text-muted);}
.vid-card-foot{padding:10px 18px;border-top:1px solid var(--vid-line);font-size:12px;color:var(--text-muted);background:var(--vid-head);}
.vid-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:7px;vertical-align:0;flex:none;}

/* Top line: what the numbers cover, and when the data last synced */
/* Does it match? */
.vid-match{display:block;}

.vid-match-panel{padding:16px 18px 18px;min-width:0;}
.vid-match-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:12px;}
.vid-match-title{font-size:13.5px;font-weight:600;color:var(--text-color);}
.vid-match-sub{font-size:12px;color:var(--text-muted);margin-top:2px;}
.vid-match-table{width:100%;border-collapse:collapse;font-size:12.5px;}
.vid-match-table th{font-size:11.5px;font-weight:600;color:var(--text-muted);text-align:left;padding:7px 8px;border-bottom:1px solid var(--vid-line);background:var(--vid-head);}
.vid-match-table td{padding:8px;border-bottom:1px solid var(--vid-line);color:var(--text-color);}
.vid-match-table .vid-num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;}
.vid-match-table + .vid-match-table{margin-top:12px;}
.vid-match-note{font-size:12px;color:var(--text-muted);margin-top:8px;line-height:1.45;}
.vid-verdict{display:inline-flex;align-items:center;gap:4px;font-size:11.5px;font-weight:600;padding:2px 8px;border-radius:999px;white-space:nowrap;margin:1px 0;}
.vid-verdict .icon{stroke:currentColor;}
.vid-verdict-ok{background:color-mix(in srgb,var(--vid-accent) 10%,var(--card-bg,#fff));color:var(--vid-accent);}
.vid-verdict-warn{background:#fffaeb;color:#b54708;}
.vid-verdict-bad{background:#fef3f2;color:#b42318;}
.vid-section-head{display:flex;align-items:baseline;gap:4px 12px;flex-wrap:wrap;margin:6px 2px -4px;}
.vid-section-title{font-size:14px;font-weight:600;color:var(--text-color);}
.vid-section-sub{font-size:12px;color:var(--text-muted);}

/* How the data flows: four stages, left to right */
.vid-flow-card{--c-ink:#344054;--c-head:#f8fafc;--c-line:#e4e7ec;}
.vid-pipe{display:grid;grid-template-columns:minmax(0,1fr) 22px minmax(0,1fr);
	gap:0 6px;padding:16px 18px 18px;align-items:stretch;}
.vid-pipe{grid-template-rows:auto auto auto auto;row-gap:10px;}
.vid-pipe-col{display:grid;grid-row:1 / span 4;grid-template-rows:subgrid;gap:10px;min-width:0;}
.vid-pipe-arrow{grid-row:1 / span 4;}
.vid-pipe-head{display:flex;gap:10px;align-items:flex-start;min-height:42px;margin-bottom:2px;}
.vid-pipe-head > span:last-child{display:flex;flex-direction:column;font-size:12px;color:var(--text-muted);line-height:1.35;}
.vid-pipe-head b{font-size:13.5px;color:var(--text-color);}
.vid-pipe-no{flex-shrink:0;width:24px;height:24px;border-radius:50%;background:var(--vid-accent);color:#fff;font-size:12px;font-weight:700;
	display:flex;align-items:center;justify-content:center;}
.vid-pipe-arrow{display:flex;align-items:center;justify-content:center;color:var(--gray-400,#98a2b3);padding-top:44px;}
.vid-node{--n-bg:#fff;--n-line:#e4e7ec;--n-bar:#98a2b3;display:flex;flex-direction:column;gap:2px;text-align:left;width:100%;
	font:inherit;color:inherit;padding:10px 12px;border:1px solid var(--n-bar);
	border-radius:8px;background:var(--n-bg);min-width:0;}
button.vid-node{cursor:pointer;transition:box-shadow .15s,border-color .15s;}
button.vid-node:hover{box-shadow:0 2px 8px rgba(16,24,40,.08);border-color:var(--n-bar);}
button.vid-node:focus-visible{outline:2px solid var(--n-bar);outline-offset:2px;}
.vid-node-label{font-size:12px;font-weight:600;color:var(--text-muted);}
.vid-node-value{font-size:22px;font-weight:700;line-height:1.2;color:var(--text-color);font-variant-numeric:tabular-nums;}
.vid-node-note{font-size:12px;color:var(--text-muted);line-height:1.4;}
.vid-node-lines{display:flex;flex-direction:column;gap:2px;margin-top:4px;padding-top:6px;border-top:1px dashed var(--n-line);}
.vid-node-line{font-size:12px;color:var(--text-color);line-height:1.4;}
.vid-node-line b{font-variant-numeric:tabular-nums;}
.vid-node-line .vid-dot{width:7px;height:7px;margin-right:6px;}
.vid-node-status{margin-top:6px;}
.vid-node-row{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;color:var(--text-color);line-height:1.6;}
.vid-node-row b{font-variant-numeric:tabular-nums;}
.vid-node-row .vid-dot{width:7px;height:7px;margin-right:6px;}
.vid-node-status .vid-statuslegend{display:flex;flex-wrap:wrap;gap:2px 10px;}
.vid-node-why{font-size:12px;color:var(--text-muted);margin-top:2px;font-weight:600;}
/* One colour: every box that goes on has the accent bar; a box where the
   data stops is dashed and grey. */
.vid-node-bahmni,.vid-node-odoo,.vid-node-return,.vid-node-go,.vid-node-nwp,.vid-node-warn,.vid-node-ok{--n-bar:var(--vid-accent);--n-bg:var(--card-bg,#fff);--n-line:var(--vid-line);}
.vid-node-stop{--n-bar:var(--gray-400,#98a2b3);}
.vid-node.vid-node-stop{--n-bg:var(--vid-head);--n-line:var(--vid-line);border-style:dashed;}
.vid-node-stop .vid-node-value{color:var(--text-muted);}
.vid-node-value{color:var(--vid-ink);}
@media (max-width:1099px){
	.vid-pipe{grid-template-columns:minmax(0,1fr);grid-template-rows:none;gap:6px;}
	.vid-pipe-col,.vid-pipe-arrow{grid-row:auto;}
	.vid-pipe-col{grid-template-rows:none;}
	.vid-pipe-arrow{padding:0;transform:rotate(90deg);}
}
.vid-intro{display:flex;justify-content:space-between;align-items:flex-end;gap:8px 24px;flex-wrap:wrap;}
.vid-intro-text{display:flex;flex-direction:column;gap:2px;min-width:0;}
.vid-scope{font-size:15px;font-weight:600;color:var(--vid-ink);}
.vid-intro-sub{font-size:12.5px;color:var(--text-muted);max-width:760px;line-height:1.45;}
.vid-context{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;font-size:12px;color:var(--text-muted);}
.vid-context > span{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border:1px solid var(--vid-line);border-radius:999px;background:var(--card-bg);}
.vid-sync .vid-dot{width:7px;height:7px;margin:0;background:var(--green-500,#12b76a);}
.vid-sync-warn{color:var(--text-on-orange,#b54708);font-weight:600;border-color:var(--orange-200,#fbd9a5) !important;background:var(--bg-orange,#fff7eb) !important;}
.vid-sync-warn .vid-dot{background:var(--orange-500,#f79009);}

/* Filters: one row that fills the width, chips under it */
.vid-filters{padding:14px 18px;display:flex;flex-direction:column;gap:12px;}
.vid-filter-row{display:flex;flex-wrap:wrap;gap:10px 12px;align-items:flex-end;}
.vid-filter-row > .vid-field{flex:1 1 120px;}
.vid-filter-row > .vid-field-wide{flex:2 1 180px;}
.vid-field{display:flex;flex-direction:column;gap:5px;margin:0;font-size:11.5px;font-weight:500;color:var(--text-muted);min-width:0;}
.vid-field .form-control{height:32px;font-size:13px;width:100%;min-width:0;}
.vid-field-date .form-group,.vid-field-date .frappe-control{margin:0 !important;}
.vid-clear-btn{height:32px;white-space:nowrap;flex:none;}
.vid-clear-btn:disabled{opacity:.45;}
.vid-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;padding-top:12px;border-top:1px dashed var(--vid-line);}
.vid-chips:empty{display:none;}
.vid-chips-label{color:var(--text-muted);margin-right:2px;}
.vid-filter-chip{display:inline-flex;align-items:center;gap:2px;padding:1px 2px 1px 10px;border-radius:999px;border:1px solid var(--vid-line);
	background:var(--vid-head);color:var(--text-color);font-weight:500;}
.vid-chip-remove{border:0;background:transparent;color:var(--text-muted);font-size:14px;line-height:1;padding:2px 7px;border-radius:999px;cursor:pointer;}
.vid-chip-remove:hover{color:var(--text-color);background:var(--vid-line);}
.vid-clear{border:0;background:transparent;color:var(--vid-accent);font-weight:600;font-size:12px;cursor:pointer;padding:2px 4px;}

/* Headline numbers: five equal cards */
.vid-kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px;background:transparent;border:0;overflow:visible;box-shadow:none;}
.vid-count{--t-ink:var(--vid-ink);--t-dot:var(--gray-400,#98a2b3);--t-line:var(--vid-line);position:relative;display:flex;flex-direction:column;
	padding:14px 16px 14px;text-align:left;font:inherit;width:100%;min-width:0;background:var(--card-bg);
	border:1px solid var(--vid-line);border-radius:var(--vid-radius);box-shadow:0 1px 2px rgba(16,24,40,.04);}
.vid-tone-teal{--t-dot:var(--cyan-500,#06aed4);}
.vid-tone-blue{--t-dot:var(--blue-500,#2e90fa);}
.vid-tone-purple{--t-dot:var(--purple-500,#7a5af8);}
.vid-tone-amber{--t-dot:var(--orange-500,#f79009);--t-ink:var(--text-on-orange,#b54708);}
.vid-tone-ok{--t-dot:var(--green-500,#12b76a);--t-ink:var(--vid-green);}
.vid-tone-green{--t-dot:var(--green-500,#12b76a);}
.vid-count-label{display:flex;align-items:center;gap:7px;font-size:11px;font-weight:600;letter-spacing:.4px;text-transform:uppercase;color:var(--text-muted);}
.vid-count-label::before{content:"";width:8px;height:8px;border-radius:2px;background:var(--t-dot);flex:none;}
.vid-count-value{font-size:24px;font-weight:650;color:var(--t-ink);font-variant-numeric:tabular-nums;margin-top:6px;line-height:1.15;
	white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.vid-count-what{font-size:12px;color:var(--text-muted);margin-top:3px;line-height:1.4;}
.vid-count-note{display:flex;flex-wrap:wrap;gap:2px 10px;margin-top:10px;padding-top:10px;border-top:1px solid var(--vid-line);font-size:11.5px;color:var(--text-muted);}
.vid-count-note:empty{display:none;}
.vid-count-note:has(.vid-statusbar){display:block;}
.vid-split{font-size:11.5px;color:var(--text-muted);line-height:1.5;display:inline-flex;align-items:center;}
.vid-split b{color:var(--text-color);font-weight:600;font-variant-numeric:tabular-nums;margin-right:4px;}
.vid-split .vid-dot{width:7px;height:7px;margin-right:5px;}
.vid-statusbar{display:flex;width:100%;height:6px;border-radius:3px;overflow:hidden;background:var(--vid-line);margin-bottom:7px;gap:1px;}
.vid-statuslegend{display:flex;flex-wrap:wrap;gap:2px 10px;}
.vid-count-foot{margin-top:auto;padding-top:10px;font-size:12px;font-weight:600;color:var(--vid-accent);}
.vid-count-action{cursor:pointer;transition:border-color .15s,box-shadow .15s;}
.vid-count-action:hover,.vid-count-action.active{border-color:var(--vid-accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--vid-accent) 14%,transparent);}
.vid-count-action:focus-visible{outline:2px solid var(--vid-accent);outline-offset:2px;}

/* Bahmni <-> Odoo check: visits on the left, bills on the right */
.vid-check-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));}
.vid-check-group{padding:12px 18px 16px;min-width:0;}
.vid-check-group + .vid-check-group{border-left:1px solid var(--vid-line);}
.vid-check-group-title{display:flex;align-items:center;font-size:11px;font-weight:600;letter-spacing:.4px;text-transform:uppercase;color:var(--text-muted);margin-bottom:10px;}
.vid-check-cells{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;}
.vid-check-cell{display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:10px 12px;text-align:left;font:inherit;min-width:0;
	border:1px solid var(--vid-line);border-radius:8px;background:var(--card-bg);cursor:pointer;transition:border-color .15s,background .15s;}
.vid-check-cell:hover:not(:disabled){border-color:var(--vid-accent);background:var(--subtle-fg,#f8f9fa);}
.vid-check-cell:disabled{cursor:default;}
.vid-check-cell:focus-visible{outline:2px solid var(--vid-accent);outline-offset:2px;}
.vid-check-label{font-size:12px;font-weight:500;color:var(--text-color);}
.vid-check-value{font-size:22px;font-weight:650;line-height:1.2;font-variant-numeric:tabular-nums;color:var(--vid-ink);}
.vid-check-sub{font-size:11.5px;color:var(--text-muted);line-height:1.35;}
.vid-check-ok .vid-check-value{color:var(--vid-green);}
.vid-check-warn{border-color:color-mix(in srgb,var(--orange-500,#f79009) 45%,var(--vid-line));background:color-mix(in srgb,var(--orange-500,#f79009) 6%,var(--card-bg,#fff));}
.vid-check-warn .vid-check-value{color:var(--text-on-orange,#b54708);}
.vid-check-red .vid-check-value{color:var(--text-on-red,#b42318);}
.vid-check-list .vid-table-wrap{max-height:60vh;border:1px solid var(--vid-line);border-radius:8px;}
.vid-check-list-note{font-size:12px;margin-bottom:8px;}
.vid-check-list{padding:0;gap:0;}
.vid-check-detail{max-width:320px;}

/* Needs attention: three tiles, each opens its list in the table */
.vid-attention{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;}
.vid-attention:empty{display:none;}
.vid-att-row{display:flex;align-items:center;gap:14px;width:100%;padding:12px 16px;border:1px solid var(--vid-line);border-radius:var(--vid-radius);
	background:var(--card-bg);text-align:left;font:inherit;cursor:pointer;position:relative;overflow:hidden;transition:border-color .15s,background .15s;}
.vid-att-row::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--a-colour,var(--gray-400));}
.vid-att-row:hover{background:var(--subtle-fg,#f8f9fa);}
.vid-att-row.active{border-color:var(--a-colour);background:var(--a-bg,var(--subtle-fg));}
.vid-att-row:focus-visible{outline:2px solid var(--vid-accent);outline-offset:2px;}
.vid-att-count{min-width:40px;font-size:22px;font-weight:650;font-variant-numeric:tabular-nums;color:var(--a-colour);}
.vid-att-text{display:flex;flex-direction:column;flex:1;min-width:0;font-size:12px;color:var(--text-muted);line-height:1.35;}
.vid-att-text b{font-size:13px;color:var(--text-color);font-weight:600;}
.vid-att-go{color:var(--text-muted);font-size:16px;}
.vid-att-slate{--a-colour:var(--gray-600,#475467);--a-bg:var(--gray-50,#f9fafb);}
.vid-att-amber{--a-colour:var(--orange-600,#dc6803);--a-bg:var(--bg-orange,#fffaf0);}
.vid-att-red{--a-colour:var(--red-600,#d92d20);--a-bg:var(--bg-red,#fff5f4);}
.vid-att-ok{--a-colour:var(--green-600,#039855);--a-bg:var(--vid-hl);}

/* Bill summary (statement) and account heads */
.vid-summary-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px;align-items:stretch;}
.vid-summary-grid > .vid-card{max-width:none;}
.vid-statement{width:100%;border-collapse:collapse;font-size:13px;}
.vid-statement th{font-size:11px;font-weight:600;letter-spacing:.3px;text-transform:uppercase;color:var(--text-muted);padding:9px 18px;text-align:left;
	background:var(--vid-head);border-bottom:1px solid var(--vid-line);}
.vid-statement td{padding:8px 18px;color:var(--text-color);}
.vid-statement td.vid-r{font-variant-numeric:tabular-nums;white-space:nowrap;}
.vid-st-less td{color:var(--text-muted);}
.vid-st-less td.vid-r:nth-child(2){color:var(--text-on-orange,#b54708);}
.vid-st-total td{font-weight:650;background:var(--vid-hl);border-top:1px solid var(--vid-line);border-bottom:1px solid var(--vid-line);padding-top:11px;padding-bottom:11px;color:var(--vid-green);}
.vid-st-total td.vid-r:nth-child(2){font-size:15px;}
.vid-st-group td{font-size:11px;letter-spacing:.3px;text-transform:uppercase;color:var(--text-muted);font-weight:600;padding-top:14px;padding-bottom:4px;}
.vid-st-payer td:first-child{padding-left:22px;}
.vid-share-col{width:120px;}
.vid-share{display:inline-flex;align-items:center;justify-content:flex-end;gap:8px;color:var(--text-muted);font-size:12px;font-variant-numeric:tabular-nums;}
.vid-share-track{display:inline-block;width:52px;height:5px;border-radius:3px;background:var(--vid-line);overflow:hidden;}
.vid-share-track span{display:block;height:100%;background:var(--green-500,#12b76a);border-radius:3px;}
.vid-returns-line{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;color:var(--text-on-red,#b42318);background:var(--bg-red,#fff5f4);}
.vid-returns-line .vid-link{color:var(--text-on-red,#b42318);}
.vid-returns-note{border:0;background:transparent;padding:0;font-size:12px;cursor:pointer;}
.vid-heads-wrap{overflow:auto;}
.vid-heads-table{font-size:12.5px;}
.vid-heads-table td,.vid-heads-table th{padding:9px 8px;}
.vid-heads-table .vid-share-track{width:36px;}
.vid-heads-table .vid-share-col{width:auto;}
.vid-heads-table td:first-child,.vid-heads-table th:first-child{padding-left:18px;}
.vid-heads-table td:last-child,.vid-heads-table th:last-child{padding-right:18px;}
.vid-heads-table th .vid-dot{width:7px;height:7px;margin-right:5px;}
.vid-table td.vid-wrap-cell{white-space:normal;}
.vid-table td.vid-claim-cell{min-width:180px;max-width:240px;}
.vid-reason{display:block;white-space:normal;line-height:1.35;min-width:150px;}
.vid-head-name{display:block;min-width:120px;max-width:170px;line-height:1.35;white-space:normal;}
.vid-head-name-sm{min-width:120px;max-width:180px;font-weight:500;}
.vid-heads-toggle{border:0;background:transparent;color:var(--vid-accent);font-weight:600;font-size:12px;padding:0;cursor:pointer;}

/* List cards: each opens its list in the table below */
.vid-lists{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px;}
.vid-list-card{--l-colour:var(--vid-accent);display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:12px 16px;min-width:0;
	text-align:left;font:inherit;border:1px solid var(--vid-line);border-radius:var(--vid-radius);background:var(--card-bg);cursor:pointer;
	position:relative;overflow:hidden;box-shadow:0 1px 2px rgba(16,24,40,.04);transition:border-color .15s,box-shadow .15s,background .15s;}
.vid-list-card::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--l-colour);}
.vid-list-card:hover{border-color:var(--l-colour);}
.vid-list-card.active{border-color:var(--l-colour);box-shadow:0 0 0 3px color-mix(in srgb,var(--l-colour) 18%,transparent);
	background:color-mix(in srgb,var(--l-colour) 5%,var(--card-bg,#fff));}
.vid-list-card:focus-visible{outline:2px solid var(--vid-accent);outline-offset:2px;}
.vid-list-label{font-size:12.5px;font-weight:600;color:var(--text-color);}
.vid-list-count{font-size:22px;font-weight:650;line-height:1.2;font-variant-numeric:tabular-nums;color:var(--vid-ink);}
.vid-list-zero .vid-list-count{color:var(--text-muted);}
.vid-list-what{font-size:11.5px;color:var(--text-muted);line-height:1.35;}
.vid-results[hidden]{display:none !important;}
.vid-results-count{font-size:12px;color:var(--text-muted);}
@media (max-width:1199px){.vid-lists{grid-template-columns:repeat(3,minmax(0,1fr));}}
@media (max-width:767px){.vid-lists{grid-template-columns:repeat(2,minmax(0,1fr));}}

/* Records table */
.vid-results-head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:12px 18px;
	background:var(--card-bg);border-bottom:1px solid var(--vid-line);}
.vid-results-left{display:flex;align-items:center;gap:14px;flex-wrap:wrap;}
.vid-results-title{font-size:14px;font-weight:600;color:var(--vid-ink);}
.vid-results-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
.vid-results-tools .btn{display:inline-flex;align-items:center;gap:6px;}
.vid-results-bar{display:flex;align-items:center;gap:8px 16px;flex-wrap:wrap;padding:10px 18px;border-bottom:1px solid var(--vid-line);background:var(--vid-head);}
.vid-results-note{font-size:12px;color:var(--text-muted);flex:1;min-width:240px;}
.vid-results > .vid-results-note{padding:9px 18px;border-bottom:1px solid var(--vid-line);background:var(--vid-head);}
.vid-patient-page .vid-kpis{grid-template-columns:repeat(4,minmax(0,1fr));}
.vid-views{display:inline-flex;align-items:center;gap:2px;padding:3px;border-radius:8px;background:var(--control-bg,#f3f3f3);}
.vid-views-label{display:none;}
.vid-view{border:0;background:transparent;padding:4px 12px;font-size:12.5px;font-weight:500;color:var(--text-muted);border-radius:6px;}
.vid-view:hover{color:var(--text-color);}
.vid-view.active{background:var(--card-bg);color:var(--text-color);font-weight:600;box-shadow:0 1px 2px rgba(16,24,40,.1);}
.vid-tabs{display:inline-flex;gap:4px;flex-wrap:wrap;}
.vid-tab{border:1px solid var(--vid-line);background:var(--card-bg);padding:4px 12px;font-size:12.5px;font-weight:500;color:var(--text-muted);border-radius:999px;}
.vid-tab:hover{color:var(--text-color);border-color:var(--gray-400,#98a2b3);}
.vid-tab.active{background:var(--vid-ink);border-color:var(--vid-ink);color:var(--card-bg);font-weight:600;}
.vid-tab-amber.active{background:var(--orange-600,#dc6803);border-color:var(--orange-600,#dc6803);color:#fff;}
.vid-tab-red.active{background:var(--red-600,#d92d20);border-color:var(--red-600,#d92d20);color:#fff;}
.vid-tab-slate.active{background:var(--gray-600,#475467);border-color:var(--gray-600,#475467);color:#fff;}
.vid-tab.active .vid-tab-count,.vid-view.active .vid-tab-count{color:inherit !important;opacity:.85;}
.vid-tab-count{margin-left:6px;font-size:11.5px;font-weight:600;color:var(--text-muted);font-variant-numeric:tabular-nums;}
.vid-tab-amber .vid-tab-count{color:var(--text-on-orange,#b54708);}
.vid-tab-red .vid-tab-count{color:var(--text-on-red,#b42318);}
.vid-columns-on{border-color:var(--vid-accent) !important;color:var(--vid-accent) !important;}
/* The card must not clip the Columns menu; its header keeps the rounded corners. */
.vid-results{overflow:visible;}
.vid-results > .vid-results-head{border-radius:var(--vid-radius) var(--vid-radius) 0 0;}
.vid-fullscreen > .vid-results-head{border-radius:0;}
.vid-columns-menu{min-width:250px;max-height:60vh;overflow:auto;padding:6px 0;z-index:1050;}
.vid-columns-head{display:flex;justify-content:space-between;align-items:center;padding:4px 14px 8px;margin-bottom:4px;border-bottom:1px solid var(--vid-line);
	font-size:11px;font-weight:600;letter-spacing:.3px;text-transform:uppercase;color:var(--text-muted);}
.vid-col-reset{border:0;background:transparent;color:var(--vid-accent);font-size:12px;font-weight:600;padding:0;text-transform:none;letter-spacing:0;cursor:pointer;}
.vid-columns-item{display:flex;align-items:center;gap:8px;padding:5px 14px;margin:0;font-size:13px;font-weight:400;color:var(--text-color);cursor:pointer;}
.vid-columns-item:hover{background:var(--subtle-fg,#f8f9fa);}
.vid-columns-item input{margin:0;}
.vid-table-wrap{overflow:auto;max-height:72vh;}
.vid-fullscreen{position:fixed;inset:0;z-index:1040;border-radius:0;display:flex;flex-direction:column;margin:0;}
.vid-fullscreen .vid-table-wrap{flex:1;max-height:none;}
body.vid-no-scroll{overflow:hidden;}
.vid-c{text-align:center !important;}
.vid-table{width:100%;border-collapse:separate;border-spacing:0;font-size:12.5px;}
.vid-table th{position:sticky;top:0;z-index:2;background:var(--vid-head);color:var(--text-muted);font-size:11px;font-weight:600;letter-spacing:.2px;
	text-align:left;padding:9px 10px;white-space:nowrap;border-bottom:1px solid var(--vid-line);}
.vid-table td{padding:9px 10px;border-bottom:1px solid var(--vid-line);white-space:nowrap;vertical-align:top;background:var(--card-bg);color:var(--text-color);}
.vid-table th:first-child,.vid-table td:first-child{padding-left:18px;}
.vid-table th:last-child,.vid-table td:last-child{padding-right:18px;}
.vid-table tbody tr:last-child td{border-bottom:0;}
.vid-table tbody tr:hover td{background:var(--subtle-fg,#f8f9fa);}
/* Money columns: a coloured dot in the heading names the payer; only the
   discount column is tinted, as the one number the page is about. */
.vid-table th.vid-col-hl{color:var(--vid-green);}
.vid-table td.vid-col-hl{background:var(--vid-hl);color:var(--vid-green);}
.vid-table th.vid-col-pt::before,.vid-table th.vid-col-nwp::before,.vid-table th.vid-col-hosp::before,.vid-table th.vid-col-donor::before{
	content:"";display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px;vertical-align:1px;}
.vid-table th.vid-col-pt::before{background:#f79009;}
.vid-table th.vid-col-nwp::before{background:var(--blue-500,#2e90fa);}
.vid-table th.vid-col-hosp::before{background:var(--green-500,#12b76a);}
.vid-table th.vid-col-donor::before{background:var(--purple-500,#7a5af8);}
.vid-main-table .vid-sticky{position:sticky;left:0;z-index:1;box-shadow:inset -1px 0 0 var(--vid-line);}
.vid-main-table th.vid-sticky{z-index:3;}
.vid-row-return td{background:color-mix(in srgb,var(--red-500,#f04438) 4%,var(--card-bg,#fff));}
.vid-row-return td.vid-r,.vid-row-return td.vid-col-hl{color:var(--text-on-red,#b42318);}
.vid-row-warn td{background:color-mix(in srgb,var(--orange-500,#f79009) 5%,var(--card-bg,#fff));}
.vid-row-warn td.vid-sticky{box-shadow:inset 3px 0 0 var(--orange-400,#fdb022),inset -1px 0 0 var(--vid-line);}
.vid-zero{color:var(--gray-400,#b8c4d0);}
.vid-id{color:var(--text-color);font-weight:500;}
.vid-id:hover,.vid-patient-link:hover{color:var(--vid-accent);text-decoration:underline;}
.vid-patient-link{color:var(--text-color);font-weight:600;}
.vid-two{display:flex;flex-direction:column;gap:2px;line-height:1.35;}
.vid-sub{font-size:11.5px;color:var(--text-muted);min-height:15px;}
.vid-r{text-align:right !important;font-variant-numeric:tabular-nums;}
.vid-r .vid-two{align-items:flex-end;}
.vid-table th.vid-r{white-space:normal;min-width:74px;max-width:100px;line-height:1.3;vertical-align:bottom;}
.vid-clip{display:inline-block;max-width:140px;overflow:hidden;text-overflow:ellipsis;vertical-align:bottom;}
.vid-clip-sm{max-width:100px;}
.vid-clip-name{max-width:160px;}
.vid-pill{display:inline-block;padding:0 7px;border-radius:999px;font-size:11px;font-weight:500;line-height:18px;}
.vid-pill-yes{background:var(--bg-green,#e7f6ee);color:var(--text-on-green,#0e7a5f);}
.vid-pill-warn{background:var(--bg-orange,#fff4e5);color:var(--text-on-orange,#b54708);}
.vid-pill-return{background:var(--bg-red,#fdecec);color:var(--text-on-red,#b42318);}
.vid-pill-admitted{background:var(--bg-cyan,#e6f9fd);color:var(--cyan-800,#0e7090);}
.vid-pill-muted{background:var(--subtle-fg,#f1f1f1);color:var(--text-muted);}
.vid-pill-opd{background:var(--bg-blue,#e8f1fd);color:var(--text-on-blue,#1d5fb8);}
.vid-pill-ipd{background:var(--bg-purple,#f2ebff);color:var(--text-on-purple,#6b21a8);}
.vid-pill-daycare{background:var(--bg-pink,#fdf0f7);color:var(--text-on-pink,#b0256f);}
.vid-pager{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 18px;font-size:12px;border-top:1px solid var(--vid-line);}
.vid-pager:empty{display:none;}
.vid-pager-buttons{display:flex;align-items:center;gap:10px;flex-wrap:wrap;}
.vid-page-size-label{display:inline-flex;align-items:center;gap:6px;margin:0;font-weight:400;color:var(--text-muted);}
.vid-page-size{width:auto;height:26px;padding:0 24px 0 8px;font-size:12px;}
.vid-empty{padding:48px 12px;text-align:center;color:var(--text-muted);}
.vid-error{grid-column:1/-1;}

/* Patient view: open a patient to see each visit, its claim and its bills */
.vid-claim-mix{display:flex;flex-wrap:wrap;gap:3px;margin-top:3px;}
.vid-claim-mix .vid-pill{white-space:nowrap;}
.vid-table td.vid-claims-col{min-width:210px;}
.vid-vblock{background:var(--card-bg);border:1px solid var(--vid-line);border-radius:8px;overflow:hidden;position:relative;}
.vid-vblock::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--blue-500,#2e90fa);}
.vid-vblock-novisit::before{background:var(--orange-500,#f79009);}
.vid-vblock-returns::before{background:var(--red-500,#f04438);}
.vid-vhead{display:flex;justify-content:space-between;align-items:center;gap:6px 16px;flex-wrap:wrap;padding:9px 14px 8px 16px;border-bottom:1px solid var(--vid-line);}
.vid-vtitle{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12.5px;}
.vid-vtitle .vid-sub{min-height:0;}
.vid-vclaims{display:flex;gap:10px;flex-wrap:wrap;}
.vid-vclaim{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--text-muted);}
.vid-mini{width:100%;border-collapse:collapse;font-size:12px;table-layout:fixed;}
/* Same column widths in every visit block, so the amounts line up. */
.vid-mini th:nth-child(1){width:19%;}.vid-mini th:nth-child(2){width:18%;}
.vid-mini th:nth-child(3),.vid-mini th:nth-child(4),.vid-mini th:nth-child(5),.vid-mini th:nth-child(6){width:11%;}
.vid-mini td{overflow:hidden;text-overflow:ellipsis;}
.vid-mini th{font-size:10.5px;font-weight:600;letter-spacing:.2px;text-transform:uppercase;color:var(--text-muted);padding:6px 10px;text-align:left;background:var(--vid-head);white-space:nowrap;}
.vid-mini td{padding:7px 10px;border-top:1px solid var(--vid-line);vertical-align:top;white-space:nowrap;}
.vid-mini th:first-child,.vid-mini td:first-child{padding-left:16px;}
.vid-mini td.vid-wrap{white-space:normal;min-width:140px;}
.vid-mini .vid-reason{min-width:0;font-size:11.5px;color:var(--text-muted);margin-top:2px;}
.vid-mini-hl{color:var(--vid-green);font-weight:600;}
.vid-mini th.vid-col-pt::before,.vid-mini th.vid-col-nwp::before{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;margin-right:4px;vertical-align:1px;}
.vid-mini th.vid-col-pt::before{background:#f79009;}
.vid-mini th.vid-col-nwp::before{background:var(--blue-500,#2e90fa);}
.vid-mini-return td{color:var(--text-on-red,#b42318);}

/* Loading placeholders */
.vid-skeleton{height:12px;border-radius:4px;background:linear-gradient(90deg,var(--subtle-fg,#f1f1f1) 25%,var(--border-color,#e5e7eb) 50%,var(--subtle-fg,#f1f1f1) 75%);
	background-size:200% 100%;animation:vid-shimmer 1.2s infinite;}
.vid-skeleton-big{height:22px;width:60%;margin-top:10px;}
.vid-skeleton-block{height:160px;margin:16px;}
.vid-skeleton-rows{display:flex;flex-direction:column;gap:12px;padding:16px;}
.vid-skeleton-rows .vid-skeleton{height:28px;}
@keyframes vid-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){.vid-skeleton{animation:none;}}

@media (max-width:1279px){.vid-kpis{grid-template-columns:repeat(3,minmax(0,1fr));}}
/* Smaller screens: tighter table cells, so more columns fit without scrolling. */
@media (max-width:1599px){
	.vid-table th,.vid-table td{padding-left:7px;padding-right:7px;}
	.vid-table th:first-child,.vid-table td:first-child{padding-left:14px;}
	.vid-table th.vid-r{min-width:64px;max-width:84px;}
	.vid-clip-name{max-width:130px;}
	.vid-head-name{min-width:100px;max-width:140px;}
}
@media (max-width:1199px){.vid-summary-grid{grid-template-columns:minmax(0,1fr);}}
@media (max-width:1199px){.vid-check-grid{grid-template-columns:minmax(0,1fr);}.vid-check-group + .vid-check-group{border-left:0;border-top:1px solid var(--vid-line);}}
@media (max-width:991px){.vid-attention{grid-template-columns:minmax(0,1fr);}.vid-check-cells{grid-template-columns:minmax(0,1fr) minmax(0,1fr);}.vid-kpis,.vid-patient-page .vid-kpis{grid-template-columns:repeat(2,minmax(0,1fr));}}
@media (max-width:767px){
	.vid-share-track{display:none;}
	.vid-share-col{width:auto;}
	.vid-statement td,.vid-statement th{padding-left:12px;padding-right:12px;}
	.vid-filter-row > .vid-field{flex:1 1 40%;}
	.vid-results-note{display:none;}
}
/* Navy theme (Option C, chosen 2026-12-08): one navy colour plus greys.
   Small cards and flow boxes get a full thin navy border; table cards keep
   the plain grey border; card heads a light grey band. */
.vid-page .vid-card-head{background:#f1f5f9;}
.vid-node-value,.vid-list-count{color:var(--vid-accent);}
.vid-node-stop .vid-node-value,.vid-list-zero .vid-list-count{color:var(--text-muted);}
.vid-list-card{border:1px solid var(--vid-accent);}
.vid-list-card::before{display:none;}
.vid-verdict-ok{background:#eef2f7;color:var(--vid-accent);}
.vid-share-track span{background:var(--vid-accent);}
.vid-table th.vid-col-pt::before{background:#98a2b3;}
.vid-table th.vid-col-nwp::before,.vid-mini th.vid-col-nwp::before{background:#1e3a5f;}
.vid-table th.vid-col-hosp::before{background:#6b85a8;}
.vid-table th.vid-col-donor::before{background:#94a9c4;}
.vid-mini th.vid-col-pt::before{background:#98a2b3;}
.vid-vblock::before,.vid-att-row::before{display:none;}
.vid-pill-opd,.vid-pill-ipd,.vid-pill-daycare,.vid-pill-admitted{background:#eef2f7;color:var(--vid-accent);}
.vid-pill-yes{background:#eef2f7;color:var(--vid-accent);}
.vid-patient-link:hover{color:var(--vid-accent);}
.vid-st-less td.vid-r:nth-child(2){color:var(--text-muted);}
.vid-card-top{display:flex;align-items:center;gap:8px;margin-bottom:4px;}
.vid-ico{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:7px;
	background:#dfe6ef;color:var(--vid-accent);}
.vid-node,.vid-list-card{background:#f5f7fa;}
.vid-node-stop .vid-ico{background:#e9ecf0;color:var(--text-muted);}
.vid-node.vid-node-stop{background:var(--vid-head);}
button.vid-node:hover,.vid-list-card:hover{background:#eef2f7;}
`;
		document.head.appendChild(style);
	}
}

// ------------------------------------------------------------ patient page

// One patient on one page: who they are, how many times they came and were
// claimed for, every claim with its amounts, and every visit and bill with
// the claim it went into (or why it has none). Opened in a new tab from the
// patient's name in the table.
class VisitInvoicePatient {
	constructor(page, patient_id) {
		this.page = page;
		this.patient_id = patient_id;
		VisitInvoiceDetails.prototype.add_style.call(this);
		this.add_patient_style();
		this.page.set_title(__("Patient {0}", [patient_id]));
		this.page.add_inner_button(__("Refresh"), () => this.load());
		this.$root = $(`<div class="vid-page vid-patient-page">
			<div class="vid-skeleton-rows">${'<div class="vid-skeleton"></div>'.repeat(6)}</div>
		</div>`).appendTo(this.page.body);
		// Back to the list: a full load, since this tab's page was built as the
		// patient's dashboard.
		this.$root.on("click", ".vid-pt-back", () => vid_go(vid_page_url()));
		this.load();
	}

	load() {
		this.$root.addClass("vid-loading");
		frappe.call({
			method: `${VID_METHOD}.get_patient`,
			type: "GET",
			args: { patient_id: this.patient_id },
			callback: (r) => this.render(r.message || {}),
			error: () =>
				this.$root.html(
					`<section class="vid-card"><div class="vid-empty vid-error">${__(
						"Couldn't load this patient."
					)} <button type="button" class="btn btn-default btn-xs vid-retry">${__(
						"Try again"
					)}</button></div></section>`
				),
			always: () => this.$root.removeClass("vid-loading"),
		});
		this.$root.off("click", ".vid-retry").on("click", ".vid-retry", () => this.load());
	}

	render(data) {
		if (!data.found) {
			this.$root.html(
				`<section class="vid-card"><div class="vid-empty">${__(
					"No visits, bills or claims found for patient ID {0}.",
					[vid_esc(this.patient_id)]
				)}</div></section>`
			);
			return;
		}
		const p = data.profile || {};
		document.title = `${p.name || p.patient_id} · ${p.patient_id}`;
		this.page.set_title(p.name ? `${p.name} (${p.patient_id})` : p.patient_id);
		this.$root.html(
			this.hero_html(p, data.registration) +
				this.kpis_html(data.summary || {}) +
				`<div class="vid-pt-top">${this.profile_html(
					p,
					data.registration
				)}${this.money_html(data.summary || {})}</div>` +
				this.visits_html(data.rows || [], data.claims || [])
		);
	}

	// -------------------------------------------------------------- helpers

	link(doctype, name) {
		return name
			? `<a class="vid-id" href="${frappe.utils.get_form_link(
					doctype,
					name
			  )}" target="_blank" rel="noopener">${vid_esc(name)}</a>`
			: `<span class="vid-muted">${__("none")}</span>`;
	}
	pill(tone, label) {
		return `<span class="vid-pill vid-pill-${tone}">${vid_esc(label)}</span>`;
	}
	two(top, bottom) {
		return `<div class="vid-two"><div>${top || ""}</div><div class="vid-sub">${
			bottom || ""
		}</div></div>`;
	}
	amount(v) {
		return flt(v) ? vid_money(v) : `<span class="vid-zero">—</span>`;
	}
	dates(from, to) {
		if (!from) return "";
		return to && to !== from ? `${vid_date(from)} → ${vid_date(to)}` : vid_date(from);
	}
	approval_pill(status) {
		if (!status) return "";
		const tone =
			status === "Approved"
				? "yes"
				: status === "Rejected"
				? "return"
				: status === "Sent back for revision"
				? "warn"
				: status === "Pending for approval"
				? "pending"
				: "muted";
		return this.pill(tone, status);
	}
	visit_type_pill(type, source) {
		if (source === "Bill Only") return this.pill("muted", __("Bill only"));
		if (!type) return "";
		const tone = type === "IPD" ? "ipd" : type === "Day Care" ? "daycare" : "opd";
		return this.pill(tone, type);
	}
	service_pill(service) {
		const map = {
			"In Patient Service": ["ipd", "IPD"],
			"Out Patient Service": ["opd", "OPD"],
			"Day Care Service": ["daycare", "Day Care"],
		};
		const m = map[service];
		return m ? this.pill(m[0], m[1]) : vid_esc(service || "");
	}
	table(columns, rows, empty) {
		if (!rows.length) return `<div class="vid-empty">${empty}</div>`;
		const cls = (c) => [c.num ? "vid-r" : "", c.cls || ""].join(" ");
		return `<div class="vid-table-wrap"><table class="vid-table">
			<thead><tr>${columns
				.map((c) => `<th class="${cls(c)}">${vid_esc(c.label)}</th>`)
				.join("")}</tr></thead>
			<tbody>${rows
				.map(
					(r) =>
						`<tr class="${
							r.is_return || cint(r.fully_returned) ? "vid-row-return" : ""
						}">${columns
							.map((c) => `<td class="${cls(c)}">${c.html(r)}</td>`)
							.join("")}</tr>`
				)
				.join("")}</tbody>
		</table></div>`;
	}

	// -------------------------------------------------------------- sections

	hero_html(p, reg) {
		// The dashboard's own heading: who this is, and a way back to the list.
		const facts = [
			`${__("Patient ID")} <b>${vid_esc(p.patient_id)}</b>`,
			p.age ? __("{0} years", [vid_esc(p.age)]) : "",
			vid_esc(p.gender || ""),
			vid_esc([p.district, p.state].filter(Boolean).join(", ")),
		]
			.filter(Boolean)
			.map((f) => `<span class="vid-pt-fact">${f}</span>`);
		const initials = String(p.name || p.patient_id || "?")
			.split(/\s+/)
			.map((w) => w[0])
			.join("")
			.slice(0, 2)
			.toUpperCase();
		return `<div class="vid-pt-hero">
			<button type="button" class="vid-pt-back">← ${__("All patients and bills")}</button>
			<div class="vid-pt-hero-main">
				<div class="vid-pt-avatar" aria-hidden="true">${vid_esc(initials)}</div>
				<div class="vid-pt-hero-text">
					<div class="vid-pt-name">${vid_esc(p.name || __("Name not synced"))}</div>
					<div class="vid-pt-facts">${facts.join("")}</div>
				</div>
				<div class="vid-pt-hero-actions">
					${
						p.registration_status
							? `<span class="vid-pill vid-pill-muted">${__("Bahmni")}: ${vid_esc(
									p.registration_status
							  )}</span>`
							: ""
					}
					${
						reg
							? `<a class="btn btn-default btn-sm" href="${frappe.utils.get_form_link(
									"Patient Registration",
									reg.name
							  )}" target="_blank" rel="noopener">${__(
									"Open Patient Registration"
							  )}</a>`
							: `<span class="vid-pill vid-pill-warn">${__(
									"Not registered yet"
							  )}</span>`
					}
				</div>
			</div>
		</div>`;
	}

	profile_html(p, reg) {
		const item = (label, value) =>
			value || value === 0
				? `<div class="vid-pt-item"><span>${label}</span><b>${value}</b></div>`
				: "";
		const place = [p.village, p.block, p.district, p.state, p.pincode]
			.filter(Boolean)
			.map(vid_esc)
			.join(", ");
		return `<section class="vid-card vid-pt-profile">
			<div class="vid-card-head">
				<div class="vid-card-title">${__("Patient details")}</div>
				<div class="vid-card-sub">${__("from Bahmni and the Patient Registration")}</div>
			</div>
			<div class="vid-pt-grid">
				${item(__("Age"), p.age ? vid_esc(p.age) : "")}
				${item(__("Gender"), vid_esc(p.gender || ""))}
				${item(__("Place"), place)}
				${item(__("Hospital"), vid_esc(p.hospital || ""))}
				${item(__("Bahmni registration status"), vid_esc(p.registration_status || ""))}
				${item(
					__("Patient Registration"),
					reg
						? `${this.link(
								"Patient Registration",
								reg.name
						  )} <span class="vid-muted">${vid_esc(reg.document_status || "")}</span>`
						: `<span class="vid-muted">${__("Not registered yet")}</span>`
				)}
				${item(__("First visit"), vid_date(p.first_visit))}
				${item(__("Last visit"), vid_date(p.last_visit))}
			</div>
		</section>`;
	}

	kpis_html(s) {
		const cell = (tone, label, value, note = "") => `
			<div class="vid-count vid-tone-${tone}">
				<div class="vid-count-label">${label}</div>
				<div class="vid-count-value">${value}</div>
				<div class="vid-count-note">${note}</div>
			</div>`;
		const split = (obj) =>
			Object.entries(obj || {})
				.map(([k, n]) => `${vid_esc(__(k))} ${vid_num(n)}`)
				.join(" · ");
		return `<section class="vid-card vid-kpis">
			${cell("blue", __("Visits"), vid_num(s.visits), split(s.visits_by_type))}
			${cell(
				"purple",
				__("Bills with discount"),
				vid_num(s.bills),
				s.bills_no_discount
					? __("{0} more paid in full by the patient (not shown)", [
							vid_num(s.bills_no_discount),
					  ])
					: __("every bill had a discount")
			)}
			${cell("teal", __("Claims"), vid_num(s.claims), split(s.claims_by_status) || __("No claim yet"))}
			${cell(
				s.bills_unclaimed ? "amber" : "ok",
				__("Not claimed yet"),
				vid_num(s.bills_unclaimed),
				s.bills_unclaimed
					? __("discounted bills, reason shown below")
					: __("every discounted bill is claimed")
			)}
		</section>`;
	}

	money_html(s) {
		if (!s.claims) return "";
		const line = (label, value) =>
			!flt(value)
				? ""
				: `<tr><td>${label}</td><td class="vid-r">${vid_money(value || 0)}</td></tr>`;
		return `<section class="vid-card vid-money">
			<div class="vid-card-head">
				<div class="vid-card-title">${__("Claimed amounts")}</div>
				<div class="vid-card-sub">${__("All claims except rejected ones")}</div>
			</div>
			<table class="vid-statement"><tbody>
				${line(__("Total bill in claims"), s.claimed_bill)}
				${line(__("Paid by the patient"), s.patient_paid, VID_PATIENT_PAID_COLOUR)}
				${line(__("Hospital contribution (default)"), s.hospital_default, VID_HOSPITAL_DEFAULT_COLOUR)}
				${line(__("Hospital contribution (additional)"), s.hospital_additional, VID_HOSPITAL_COLOUR)}
				${line(__("Other donor contribution"), s.other_donor, VID_DONOR_COLOURS[0])}
				<tr class="vid-st-total"><td>${__("NWP contribution")}</td><td class="vid-r">${vid_money(
			s.nwp || 0
		)}</td></tr>
				${line(__("of which approved"), s.nwp_approved)}
			</tbody></table>
		</section>`;
	}

	claim_columns(claims) {
		// The claim form's own fields, one column each. A column nobody's
		// claim fills (e.g. a comment) is left out.
		const text = (k) => (c) => vid_esc(c[k] || "");
		const money = (k) => (c) => flt(c[k]) ? vid_money(c[k]) : "";
		const cols = [
			[__("Name"), (c) => (c.name1 ? `<b>${vid_esc(c.name1)}</b>` : "")],
			[__("MRN"), text("patient_id")],
			[__("PRID"), text("prid")],
			[__("Service"), text("type_of_service")],
			[__("Treatment category"), text("treatment_category")],
			[__("Doctor"), text("treating_doctor_name")],
			[
				__("Visit date"),
				(c) =>
					c.date_of_discharge && c.date_of_discharge !== c.date_of_visit
						? `${vid_date(c.date_of_visit)} – ${vid_date(c.date_of_discharge)}`
						: vid_date(c.date_of_visit),
			],
			[__("Diagnosis"), text("final_diagnosis"), "vid-pt-wide"],
			[__("Eligible because"), text("eligible_because")],
			[__("NWP needed"), text("does_it_require_apf_contribution")],
			[__("Patient contribution"), money("patient_contribution_yes"), "vid-r"],
			[__("NWP contribution"), money("apf_contribution"), "vid-r"],
			[
				__("Other donor"),
				(c) =>
					flt(c.other_donor_contribution)
						? `${vid_esc(c.other_donor_name || "")} ${vid_money(
								c.other_donor_contribution
						  )}`
						: "",
				"vid-r",
			],
			[__("Hospital (default)"), money("existing_hospital_contribution"), "vid-r"],
			[__("Hospital (additional)"), money("additional_hospital_contribution"), "vid-r"],
			[__("Package and services"), (c) => this.package_html(c), "vid-pt-pkg"],
			[__("Comment"), text("comment"), "vid-pt-wide"],
		];
		return cols.filter(([, fn]) => claims.some((c) => fn(c)));
	}

	package_html(c) {
		const items = String(c.package_and_service || "")
			.split("\n")
			.map((l) => l.trim())
			.filter(Boolean);
		if (!items.length) return "";
		const SHOWN = 2;
		const list = (l) => l.map((i) => `<li>${vid_esc(i)}</li>`).join("");
		return `<ul>${list(items.slice(0, SHOWN))}</ul>${
			items.length > SHOWN
				? `<details><summary>${__("Show {0} more", [
						items.length - SHOWN,
				  ])}</summary><ul>${list(items.slice(SHOWN))}</ul></details>`
				: ""
		}`;
	}

	visits_html(rows, claims) {
		// One table: each visit once, its bills (and returns) under it, and
		// on every bill the claim it became, or why it has none.
		const claim_of = Object.fromEntries(claims.map((c) => [c.name, c]));
		const groups = [];
		const by_key = {};
		for (const r of rows) {
			const key =
				r.visit_id || r.admitted_visit_id || `__${r.invoice_name || r.return_name}`;
			if (!by_key[key]) {
				by_key[key] = { key, head: r, items: [] };
				groups.push(by_key[key]);
			}
			if (r.invoice_name || r.is_return || r.no_bill) by_key[key].items.push(r);
		}
		const used = new Set(rows.map((r) => r.claim_id).filter(Boolean));
		const claim_cols = this.claim_columns(claims.filter((c) => used.has(c.name)));
		const span = 6 + claim_cols.length;
		const other_claims = claims.filter((c) => !used.has(c.name));

		const visit_head = (r, items) => {
			let visit;
			if (r.source === "Bill Only")
				// Made by NWP from a discounted bill that has no Bahmni visit
				// (e.g. medicine only), so the bill can still be claimed.
				visit = `${this.pill(
					"muted",
					__("No Bahmni visit")
				)} <span class="vid-pt-vdate">${vid_date(r.date_of_visit)} · ${__(
					"bill only (e.g. medicine)"
				)}</span>`;
			else if (r.visit_id)
				visit = `${this.link(
					r.no_bill ? "Bahmni Unbilled Visit" : "Bahmni Patient Visit Log",
					r.visit_id
				)} ${this.visit_type_pill(r.treatment_category, r.source)}
					<span class="vid-pt-vdate">${this.dates(r.date_of_visit, r.date_of_discharge)}</span>`;
			else if (r.admitted_visit_id)
				visit = `${this.link("Bahmni Patient Visit Log", r.admitted_visit_id)} ${this.pill(
					"admitted",
					__("Still admitted")
				)} <span class="vid-pt-vdate">${__("{0} since {1}", [
					vid_esc(r.admitted_type || ""),
					vid_date(r.admitted_since),
				])}</span>`;
			else if (items.length && items.every((i) => i.no_discount || i.is_return))
				// Paid in full on a day with no Bahmni visit: nothing to claim,
				// so nothing to check.
				visit = `${this.pill(
					"muted",
					__("No Bahmni visit")
				)} <span class="vid-pt-vdate">${__("paid in full · nothing to claim")}</span>`;
			else
				visit = `${this.pill(
					"warn",
					__("No Bahmni visit")
				)} <span class="vid-pt-vdate">${__("needs review")}</span>`;
			const diagnosis = (r.diagnosis || "").trim();
			const kind =
				r.source === "Bill Only"
					? "billonly"
					: r.visit_id
					? { IPD: "ipd", "Day Care": "daycare" }[r.treatment_category] || "opd"
					: r.admitted_visit_id
					? "admitted"
					: "none";
			return `<tr class="vid-pt-visit vid-pt-visit-${kind}"><td colspan="${span}">
				<div class="vid-pt-visit-line">
					<span>${visit}</span>
					${
						diagnosis
							? `<span class="vid-pt-diag" title="${vid_esc(diagnosis)}">${vid_esc(
									diagnosis
							  )}</span>`
							: ""
					}
				</div>
			</td></tr>`;
		};

		const claim_cell = (r) => {
			if (r.is_return) return `<span class="vid-muted">${__("Taken off the bill")}</span>`;
			if (r.no_discount)
				return `<span class="vid-muted">${__("Paid in full · no claim needed")}</span>`;
			if (r.claim_state === "claimed" && r.claim_id) {
				const c = claim_of[r.claim_id] || {};
				return `${this.link("Patient Claim Form", r.claim_id)} ${this.approval_pill(
					c.approval_status || r.claim_approval
				)}`;
			}
			const rejected = r.claim_state === "rejected";
			return this.two(
				`${r.claim_id ? this.link("Patient Claim Form", r.claim_id) + " " : ""}${this.pill(
					rejected ? "return" : "warn",
					rejected ? __("Rejected") : __("Not claimed yet")
				)}`,
				`<span class="vid-reason">${vid_esc(r.claim_reason || "")}</span>`
			);
		};

		const bill_row = (r) => {
			if (r.no_bill)
				return `<tr class="vid-pt-bill"><td colspan="${span}"><span class="vid-muted">${__(
					"Came, took no bill: nothing to claim"
				)}</span></td></tr>`;
			const bill = r.is_return
				? `${this.link("Odoo Return Log", r.return_name)} ${this.pill(
						"return",
						__("Return")
				  )}`
				: `${this.link("Odoo Invoice Log", r.invoice_name)}${
						cint(r.fully_returned)
							? " " + this.pill("return", __("Returned in full"))
							: flt(r.returned_amount)
							? " " +
							  this.pill(
									"return",
									__("{0} returned", [vid_money(r.returned_amount)])
							  )
							: ""
				  }`;
			// Who paid the discount: NWP, another donor (by name) or the hospital.
			const fund = (who, amount, name = "") =>
				flt(amount)
					? `<div class="vid-pt-fund"><b>${who}</b>${
							name ? ` <span>${vid_esc(name)}</span>` : ""
					  } ${vid_money(amount)}</div>`
					: "";
			const paid_by = [
				fund(__("NWP"), r.nwp_contribution),
				fund(__("Other donor"), r.other_donor_contribution, r.other_donor_name),
				fund(__("Hospital"), r.hospital_additional_contribution),
			].join("");
			return `<tr class="vid-pt-bill ${r.is_return ? "vid-row-return" : ""}">
				<td>${this.two(bill, vid_date(r.is_return ? r.return_date : r.invoice_date))}</td>
				<td class="vid-r">${this.amount(r.total_bill)}</td>
				<td class="vid-r vid-col-hl"><b>${this.amount(r.discount_amount)}</b></td>
				<td class="vid-r">${this.amount(r.patient_contribution)}</td>
				<td class="vid-pt-paidby">${paid_by || `<span class="vid-zero">—</span>`}</td>
				<td class="vid-claim-cell">${claim_cell(r)}</td>
				${claim_cols
					.map(([, fn, cls]) => {
						const c =
							r.claim_state === "claimed" && r.claim_id
								? claim_of[r.claim_id] || {}
								: {};
						const v = c.name ? fn(c) : "";
						return `<td class="${cls || ""}">${
							v || `<span class="vid-zero">—</span>`
						}</td>`;
					})
					.join("")}
			</tr>`;
		};

		const body = groups
			.map((g) => visit_head(g.head, g.items) + g.items.map(bill_row).join(""))
			.join("");
		const visits = groups.filter((g) => g.head.visit_id || g.head.admitted_visit_id).length;
		const bills = rows.filter((r) => r.invoice_name && !r.is_return).length;
		const others = other_claims.length
			? `<div class="vid-results-note">${__("Other claims of this patient")}: ${other_claims
					.map(
						(c) =>
							`${this.link("Patient Claim Form", c.name)} ${this.approval_pill(
								c.approval_status
							)}`
					)
					.join(" · ")}</div>`
			: "";
		return `<section class="vid-card vid-results">
			<div class="vid-results-head"><div class="vid-results-title">${__(
				"Visits, bills and claims"
			)}</div><span class="vid-results-count">${__("{0} visits · {1} bills", [
			vid_num(visits),
			vid_num(bills),
		])}</span></div>
			<div class="vid-results-note">${__(
				"Newest first. Each shaded line is a visit, with its bills from Odoo under it. Only bills with a discount are shown, each with its one claim."
			)}</div>
			${
				rows.length
					? `<div class="vid-table-wrap"><table class="vid-table vid-pt-table">
				<thead><tr>
					<th>${__("Bill")}</th>
					<th class="vid-r">${__("Total bill")}</th>
					<th class="vid-r vid-col-hl">${__("Discount")}</th>
					<th class="vid-r">${__("Patient paid")}</th>
					<th>${__("Discount paid by")}</th>
					<th>${__("Claim")}</th>
					${claim_cols.map(([label, , cls]) => `<th class="${cls || ""}">${vid_esc(label)}</th>`).join("")}
				</tr></thead>
				<tbody>${body}</tbody>
			</table></div>`
					: `<div class="vid-empty">${__(
							"No visits or bills synced for this patient."
					  )}</div>`
			}
			${others}
		</section>`;
	}

	add_patient_style() {
		if (document.getElementById("vid-patient-style")) return;
		const style = document.createElement("style");
		style.id = "vid-patient-style";
		style.textContent = `
.vid-pt-hero{display:flex;flex-direction:column;gap:10px;}
.vid-pt-back{font-size:12.5px;color:var(--text-muted);font-weight:500;align-self:flex-start;border:0;background:transparent;padding:0;cursor:pointer;}
.vid-pt-back:hover{color:var(--text-color);text-decoration:none;}
.vid-pt-hero-main{display:flex;align-items:center;gap:14px;flex-wrap:wrap;}
.vid-pt-avatar{width:48px;height:48px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex:none;
	background:var(--bg-blue,#e8f1fd);color:var(--text-on-blue,#1d5fb8);font-weight:650;font-size:16px;}
.vid-pt-hero-text{flex:1;min-width:200px;}
.vid-pt-name{font-size:20px;font-weight:650;color:var(--heading-color,var(--text-color));line-height:1.25;}
.vid-pt-facts{font-size:12.5px;color:var(--text-muted);margin-top:3px;}
.vid-pt-facts b{color:var(--text-color);font-weight:600;}
.vid-pt-sep{margin:0 7px;color:var(--gray-400,#98a2b3);}
.vid-pt-hero-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
.vid-pt-top{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px;align-items:start;}
.vid-pt-top .vid-money{max-width:none !important;}
.vid-pt-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 12px;padding:14px 18px;}
@media (max-width:1399px){.vid-pt-grid{grid-template-columns:repeat(2,minmax(0,1fr));}}
.vid-pt-item{display:flex;flex-direction:column;gap:2px;min-width:0;}
.vid-pt-item span{font-size:11.5px;color:var(--text-muted);}
.vid-pt-item b{font-size:13px;font-weight:600;color:var(--text-color);overflow-wrap:anywhere;}
.vid-patient-page .vid-money{max-width:520px;}
.vid-pt-bills{display:block;min-width:120px;max-width:220px;white-space:normal;line-height:1.35;}
.vid-patient-link{color:var(--text-color);font-weight:700;}
.vid-patient-link:hover{color:#0b6580;text-decoration:underline;}
@media (max-width:991px){.vid-pt-top{grid-template-columns:minmax(0,1fr);}}
.vid-prow{cursor:pointer;}
.vid-pt-table td{vertical-align:middle;}
.vid-pt-visit td{background:var(--vid-head);padding:9px 14px !important;border-top:1px solid var(--vid-line);}
.vid-pt-visit-line{display:flex;align-items:center;justify-content:space-between;gap:6px 16px;flex-wrap:wrap;}
.vid-pt-vdate{font-size:12px;color:var(--text-muted);margin-left:6px;}
.vid-pt-diag{font-size:12px;color:var(--text-muted);max-width:55%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.vid-pt-bill td:first-child{padding-left:28px !important;}
.vid-pt-paidby{font-size:12px;color:var(--text-muted);white-space:nowrap;}

.vid-patient-page .vid-claim-cell{min-width:200px;}
.vid-pt-fund{white-space:nowrap;line-height:1.5;color:var(--text-color);}
.vid-pt-fund b{font-weight:600;}
.vid-pt-fund span{color:var(--text-muted);}
.vid-pt-table td.vid-pt-wide{white-space:normal;min-width:160px;max-width:240px;}
.vid-pt-table td.vid-pt-pkg{white-space:normal;min-width:300px;max-width:380px;font-size:12px;}
.vid-pt-pkg ul{margin:0;padding-left:16px;}
.vid-pt-pkg summary{cursor:pointer;color:var(--vid-accent);font-weight:600;margin-top:2px;}
.vid-pt-visit-line{position:sticky;left:14px;max-width:calc(100vw - 320px);}
/* ---- one colour (the accent), grey for the rest ---- */
.vid-patient-page .vid-pt-hero{padding:16px 20px;border-radius:var(--vid-radius);border:1px solid var(--vid-line);background:var(--card-bg,#fff);}
.vid-patient-page .vid-pt-avatar{background:var(--vid-accent);color:#fff;}
.vid-pt-facts{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;}
.vid-pt-fact{display:inline-flex;align-items:center;gap:4px;padding:1px 9px;border-radius:999px;font-size:12px;
	background:var(--vid-head);border:1px solid var(--vid-line);color:var(--text-muted);}
.vid-patient-page .vid-kpis{grid-template-columns:repeat(4,minmax(0,1fr));}
.vid-patient-page .vid-count{--t-dot:var(--vid-accent);--t-ink:var(--vid-ink);border:1px solid var(--vid-accent);}
.vid-patient-page .vid-count-value{font-size:28px;}
.vid-patient-page .vid-st-total td{background:var(--vid-head);color:var(--vid-ink);}
.vid-pt-grid .vid-pt-item{padding:8px 10px;border-radius:8px;background:var(--vid-head);}
.vid-pt-visit td{background:#e3eaf3 !important;border-top:1px solid #c9d5e4 !important;}
.vid-pt-visit .vid-pt-vdate{color:var(--vid-accent);font-weight:600;font-size:12.5px;}
.vid-pt-visit .vid-pt-diag{color:var(--vid-accent);font-weight:600;}
.vid-pt-visit .vid-link,.vid-pt-visit a{color:var(--vid-accent);font-weight:700;}
.vid-patient-page .vid-pt-visit .vid-pill{background:#fff;color:var(--vid-accent);border-color:#c9d5e4;}
.vid-pt-bill:hover td{background:var(--subtle-fg,#f8f9fa);}
.vid-patient-page .vid-pill{background:var(--vid-head);color:var(--text-color);border:1px solid var(--vid-line);}
.vid-patient-page .vid-pill-pending,.vid-patient-page .vid-pill-yes{background:color-mix(in srgb,var(--vid-accent) 10%,var(--card-bg,#fff));
	color:var(--vid-accent);border-color:transparent;}
.vid-patient-page .vid-table th.vid-col-hl{background:var(--vid-head) !important;color:var(--text-muted) !important;}
.vid-patient-page .vid-table td.vid-col-hl{background:var(--card-bg,#fff) !important;color:var(--vid-ink) !important;}
.vid-patient-page .vid-pt-bill:hover td,.vid-patient-page .vid-pt-bill:hover td.vid-col-hl{background:var(--subtle-fg,#f8f9fa) !important;}
.vid-patient-page .vid-row-return td{background:var(--card-bg,#fff) !important;color:var(--text-muted) !important;}
`;
		document.head.appendChild(style);
	}
}
