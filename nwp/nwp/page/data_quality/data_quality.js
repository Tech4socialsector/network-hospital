// Data Quality: the checks central runs on every organization's claims,
// and one place to review what they found. Central site only; every
// number comes from the server.
frappe.pages["data-quality"].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: __("Data Quality"),
		single_column: true,
	});
	wrapper.data_quality = new DataQuality(page);
};

// The cards after the checks: problems that already have a decision, one
// card per decision. "Fixed" (hospital corrected it) counts as verified and
// "Sent to hospital" as needing follow-up — both come from older decisions.
const DONE_CARDS = [
	{
		key: "__verified__",
		label: "Verified",
		question: "Checked and found fine",
		statuses: ["Ignored", "Resolved"],
	},
	{
		key: "__followup__",
		label: "Needs follow-up",
		question: "Checked, and something must be looked into",
		statuses: ["Suspected Fraud", "Ask Hospital"],
	},
];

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
	// The next two are no longer run; kept so past decisions still read well.
	{
		key: "Same Patient Same Visit",
		label: "Same visit claimed twice",
		retired: true,
		question:
			"Same patient, same visit date, more than one claim — and NWP pays, or the same bill amount repeats",
	},
	{
		key: "Approved Missing Document",
		label: "Approved without invoice bill",
		retired: true,
		question: "Claim approved but the invoice bill (final bill) is not uploaded",
	},
	{
		key: "Missing Claim Details",
		label: "Claim details missing",
		question:
			"Type of service, visit date, discharge date (in-patient), final diagnosis, why eligible or package and service is empty",
	},
];

// Flag statuses as stored -> as people read them.
const FLAG_STATUS = {
	Open: "Needs checking",
	Resolved: "Fixed",
	Ignored: "Verified",
	"Ask Hospital": "Sent to hospital",
	"Suspected Fraud": "Needs follow-up",
};

// The decisions a reviewer makes (stored as the flag's status).
const DECISIONS = [
	{ status: "Ignored", label: "Verified", tone: "ok" },
	{ status: "Suspected Fraud", label: "Needs follow-up", tone: "warn" },
];

// A flag's detail for a list: "Missing: a, b" shows the missing details in
// red; any other detail stays plain text.
function detail_html(detail) {
	const text = String(detail || "");
	if (!/^Missing:\s*/i.test(text)) return esc(text);
	return `Missing: <span class="dq-rv-miss">${esc(text.replace(/^Missing:\s*/i, ""))}</span>`;
}

function decision_tone(status) {
	return (
		{ Ignored: "ok", Resolved: "ok", "Ask Hospital": "warn", "Suspected Fraud": "warn" }[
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

const ICONS = {
	alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5h.01"/>',
	check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.5"/>',
	building:
		'<path d="M4 20V8l8-4 8 4v12M9 20v-4h6v4M8.5 10h.01M12 10h.01M15.5 10h.01M8.5 13.5h.01M12 13.5h.01M15.5 13.5h.01"/>',
	inbox: '<path d="M4 13.5 6.2 5h11.6L20 13.5V19H4z"/><path d="M4 13.5h4.5l1.2 2.2h4.6l1.2-2.2H20"/>',
	list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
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

function record_link(doctype, name) {
	return `<a href="${frappe.utils.get_form_link(
		doctype,
		name
	)}" target="_blank" rel="noopener">${esc(name)}</a>`;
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

class DataQuality {
	constructor(page) {
		this.page = page;
		this.ensure_style();
		this.rv = {
			check: "",
			hospital: "",
			page: 0,
			selected: new Set(),
			view: "list",
		};
		this.$root = $('<div class="dq-page"></div>').appendTo(page.body);
		this.build();
		this.load_all();
	}

	// ---------- layout ----------

	build() {
		this.page.set_primary_action(__("Run checks again"), () => this.rerun_checks());
		this.page.set_secondary_action(__("Refresh"), () => this.load_all());
		this.page.add_menu_item(__("Export problems (CSV)"), () => this.export_flags());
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
				if (this.flag_rows) {
					this.render_checks();
					this.render_review();
				}
			},
		});
		this.$context = $(
			'<div class="dq-context"><span class="dq-scope"></span><span class="dq-updated"></span></div>'
		).appendTo(this.$root);
		// First: each check and how many records it found, then the same
		// counts per organization.
		this.checks_block = this.block(
			"Checks",
			"",
			this.$root,
			"How many records each check found that still need checking"
		);
		this.$dq_top = $('<div class="dq-rv-top"></div>').appendTo(this.$root);

		this.rv_block = this.block(
			"Problems to check",
			"",
			this.$root,
			" ",
			`<span class="dq-badge">${__("All time")}</span>`
		);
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
		};
	}

	render_context() {
		const f = this.filters();
		const where =
			[f.organization, f.hospital].filter(Boolean).join(" · ") || "All organizations";
		this.$context.find(".dq-scope").text(where);
	}

	mark_updated() {
		this.$context
			.find(".dq-updated")
			.text(`${__("Updated")} ${frappe.datetime.now_time().slice(0, 5)}`);
	}

	load_all() {
		this.render_context();
		this.load_quality();
	}

	load_quality() {
		const organization = this.organization_field.get_value() || undefined;
		this.$root.addClass("dq-refreshing");
		frappe
			.xcall(QUALITY_METHOD + "get_review", { organization })
			.then((review) => {
				review = review || {};
				this.flag_rows = review.items || [];
				this.quality_denied = false;
				this.rv.selected.clear();
				this.render_checks();
				this.render_review();
				this.mark_updated();
			})
			.catch(() => {
				this.flag_rows = [];
				this.quality_denied = true;
				this.checks_block.$block.hide();
				this.render_review();
			})
			.finally(() => this.$root.removeClass("dq-refreshing"));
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

	// Does a problem belong to the card that was clicked? A check card holds
	// its problems still waiting; a decision card the ones with that decision.
	in_card(r, key = this.rv.check) {
		const done = DONE_CARDS.find((d) => d.key === key);
		return done
			? done.statuses.includes(r.status)
			: r.status === "Open" && r.check_type === key;
	}

	// The rows the list shows now, at the chosen hospital: waiting problems
	// biggest NWP contribution first; decided ones latest first.
	rv_items() {
		const q = this.rv;
		return (this.flag_rows || [])
			.filter(
				(r) =>
					this.in_card(r) &&
					(!q.hospital || (r.hospital || r.organization) === q.hospital)
			)
			.sort((a, b) =>
				DONE_CARDS.some((d) => d.key === q.check)
					? String(b.reviewed_on || "").localeCompare(String(a.reviewed_on || ""))
					: b.nwp - a.nwp ||
					  String(a.hospital || "").localeCompare(String(b.hospital || ""))
			);
	}

	// Each check with its count (the Organization and Hospital filters at the
	// top narrow them).
	render_checks() {
		const checks = QUALITY_CHECKS.filter((c) => !c.retired);
		const hospital = this.rv.hospital;
		const rows = (this.flag_rows || []).filter(
			(r) => !hospital || (r.hospital || r.organization) === hospital
		);
		const count = (key) => rows.filter((r) => this.in_card(r, key)).length;
		const cards = [...checks, ...DONE_CARDS.map((d) => ({ ...d, plain: true }))];
		this.checks_block.$block.show();
		this.checks_block.$body.html(`
			<div class="dq-pad">
				<div class="dq-kpis dq-check-cards">${cards
					.map((c) => {
						const n = count(c.key);
						const on = this.rv.check === c.key;
						return `<button type="button" class="dq-kpi dq-check-card ${
							n && !c.plain ? "dq-kpi-alert" : ""
						} ${on ? "dq-check-on" : ""}" aria-pressed="${on}" data-check="${esc(
							c.key
						)}">
							<div class="dq-kpi-label">${esc(c.label)}</div>
							<div class="dq-kpi-value">${fmt(n)}</div>
							<div class="dq-kpi-note">${esc(c.question)}</div>
							<div class="dq-check-open">${on ? "Close ✕" : c.plain ? "See them →" : "See the problems →"}</div>
						</button>`;
					})
					.join("")}</div>
			</div>`);
		this.checks_block.$body.find(".dq-check-card").on("click", (e) => {
			const key = $(e.currentTarget).data("check");
			this.show_check(this.rv.check === key ? "" : key);
		});
	}

	// Opens (or, with "", closes) one check's problems below the checks.
	show_check(key) {
		Object.assign(this.rv, { check: key, page: 0, view: "list" });
		this.rv.selected.clear();
		this.render_checks();
		this.render_review();
		if (key)
			this.rv_block.$block.get(0).scrollIntoView({ behavior: "smooth", block: "start" });
	}

	render_review() {
		if (this.quality_denied) {
			this.rv_block.$block.hide();
			this.empty(this.$dq_top, "Only System Managers can see the data quality checks.");
			return;
		}
		this.$dq_top.empty();
		this.rv_block.$block.toggle(!!this.rv.check);
		if (!this.rv.check) return;
		if (this.rv.view === "case") this.render_case();
		else this.render_review_list();
	}

	render_review_list() {
		const PAGE = 25;
		const q = this.rv;
		const rows = this.rv_items();
		const pages = Math.max(1, Math.ceil(rows.length / PAGE));
		q.page = Math.min(q.page, pages - 1);
		const visible = rows.slice(q.page * PAGE, (q.page + 1) * PAGE);
		const done = DONE_CARDS.some((d) => d.key === q.check);
		const check = [...QUALITY_CHECKS, ...DONE_CARDS].find((c) => c.key === q.check) || {
			label: q.check,
		};
		this.rv_block.$block.find("h3").text(check.label);
		this.rv_block.$block
			.find(".dq-block-sub")
			.text(
				done
					? "Your decisions, latest first. Open any of them again to change it."
					: "Biggest NWP contribution first. Click a row to check it, or tick several to decide them together."
			);

		const hospitals = {};
		(this.flag_rows || []).forEach((r) => {
			if (this.in_card(r)) {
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
			// Every claim, one per line (a problem has only a few).
			return list.map((c) => `<div>${record_link("Patient Claim Form", c)}</div>`).join("");
		};
		const n_selected = q.selected.size;
		const all_page = visible.length && visible.every((r) => q.selected.has(r.name));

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
			<button type="button" class="btn btn-default btn-xs dq-rv-close">Close ✕</button>
		</div>`;

		const bulk =
			!done && n_selected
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
					done ? "Nothing checked yet" : "Nothing left to check"
			  }${q.hospital ? ` at ${esc(q.hospital)}` : ""}.</div></div>`
			: done
			? this.checked_table(visible, claims_cell, check_label)
			: `<table class="dq-table dq-grid dq-rv-table">
					<colgroup><col style="width:44px"><col style="width:22%"><col style="width:16%"><col><col style="width:150px"><col style="width:110px"></colgroup>
					<thead><tr>
						<th class="dq-rv-cb"><input type="checkbox" class="dq-rv-all" ${
							all_page ? "checked" : ""
						} aria-label="Select all on this page"></th>
						<th>Hospital</th><th>Claims</th><th>What looks wrong</th><th class="dq-r">NWP contribution</th><th></th>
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
							<div class="dq-muted dq-rv-detail">${detail_html(r.detail)}${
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
			`<div class="dq-rv">${toolbar}${bulk}<div class="dq-rv-tablewrap">${table}</div>${pager}</div>`
		);
		const $b = this.rv_block.$body;
		const rerender = () => this.render_review_list();
		$b.find(".dq-rv-close").on("click", () => this.show_check(""));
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
			this.open_case($(e.currentTarget).data("name"));
		});
		$b.find(".dq-rv-check").on("click", (e) =>
			this.open_case($(e.currentTarget).data("name"))
		);
		$b.find(".dq-rv-reopen").on("click", (e) =>
			this.save_decision([$(e.currentTarget).data("name")], "Open", null)
		);
		$b.find(".dq-pager .btn").on("click", (e) => {
			q.page += Number($(e.currentTarget).data("dir"));
			rerender();
		});
	}

	// The Checked card's list: what was wrong, the decision, who and when.
	checked_table(visible, claims_cell, check_label) {
		return `<table class="dq-table dq-grid dq-rv-table">
				<colgroup><col style="width:18%"><col style="width:14%"><col><col style="width:26%"><col style="width:130px"></colgroup>
				<thead><tr><th>Hospital</th><th>Claims</th><th>What looked wrong</th><th>Decision</th><th></th></tr></thead>
				<tbody>${visible
					.map(
						(r) => `<tr>
					<td><div class="dq-rv-hospital">${esc(r.hospital || r.organization || "—")}</div></td>
					<td class="dq-rv-claims">${claims_cell(r)}</td>
					<td><div class="dq-rv-what">${esc(check_label(r.check_type))}</div>
						<div class="dq-muted dq-rv-detail">${esc(r.detail || "")}</div></td>
					<td><span class="dq-rv-pill dq-rv-tone-${decision_tone(r.status)}">${esc(
							FLAG_STATUS[r.status] || r.status
						)}</span>
						<div class="dq-muted dq-rv-detail">${esc(
							[r.reviewed_by_name, r.reviewed_on ? fmt_datetime(r.reviewed_on) : ""]
								.filter(Boolean)
								.join(" · ")
						)}</div>
						${r.resolution_note ? `<div class="dq-rv-note-text">“${esc(r.resolution_note)}”</div>` : ""}</td>
					<td class="dq-r"><button type="button" class="btn btn-default btn-xs dq-rv-reopen dq-nowrap" data-name="${esc(
						r.name
					)}">Open again</button></td>
				</tr>`
					)
					.join("")}</tbody>
			</table>`;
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
				r.status = status;
				if (note !== null && note !== undefined) r.resolution_note = note;
				r.reviewed_by_name = status === "Open" ? null : frappe.session.user_fullname;
				r.reviewed_on = status === "Open" ? null : now;
			});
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
			this.render_checks();
			this.render_review();
		});
	}

	// One problem at a time: its claims and the decisions, with Previous /
	// Next through the same list. After a decision the next one opens; after
	// the last one the list comes back.
	open_case(name) {
		Object.assign(this.rv, { view: "case", case_name: name });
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
		const row = (this.flag_rows || []).find((r) => r.name === q.case_name);
		// Decided (or gone): back to the list.
		if (!row || row.status !== "Open") {
			this.close_case();
			return;
		}
		// Where this problem sits in the list, for Previous / Next.
		const names = this.rv_items().map((r) => r.name);
		const at = names.indexOf(row.name);
		const prev = at > 0 ? names[at - 1] : null;
		const next = at >= 0 && at < names.length - 1 ? names[at + 1] : null;
		this.rv_block.$block.find("h3").text("Check this problem");
		this.rv_block.$block.find(".dq-block-sub").text("Look at the claims and pick a decision.");
		const check = QUALITY_CHECKS.find((c) => c.key === row.check_type) || {
			label: row.check_type,
			question: "",
		};
		const check_label = (key) =>
			(QUALITY_CHECKS.find((c) => c.key === key) || {}).label || key;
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
			// The issue in a few words. "Missing: a, b" becomes one highlighted
			// tag per missing detail.
			const missing = /^Missing:\s*/i.test(row.detail || "")
				? row.detail
						.replace(/^Missing:\s*/i, "")
						.split(",")
						.map((m) => m.trim())
						.filter(Boolean)
				: [];
			const summary = missing.length
				? `<div class="dq-rv-sum-line">Missing in this claim:</div>
				   <div class="dq-rv-tags">${missing
						.map((m) => `<span class="dq-rv-miss">${esc(m)}</span>`)
						.join('<span class="dq-muted">·</span>')}</div>`
				: `<div class="dq-rv-sum-line">${esc(row.detail || check.label)}</div>`;
			// Another check on the same claims: say what it found. For missing
			// details, which details on which claim.
			const also = (p) => {
				const mine = new Set(row.claims || claim_list(row));
				const found = (this.flag_rows || []).filter(
					(f) =>
						f.check_type === p &&
						f.status === "Open" &&
						(f.claims || claim_list(f)).some((c) => mine.has(c))
				);
				const first = (f) => (f.claims || claim_list(f)).find((c) => mine.has(c)) || "";
				found.sort((a, b) =>
					first(a).localeCompare(first(b), undefined, { numeric: true })
				);
				// One line per claim, under the heading.
				const lines = found.map((f) => {
					const on = (f.claims || claim_list(f)).filter((c) => mine.has(c));
					const text = String(f.detail || "").replace(/^Missing:\s*/i, "");
					return `<li>${esc(on.join(", "))}: <span class="dq-rv-miss">${esc(
						text
					)}</span></li>`;
				});
				return `Also ${esc(check_label(p).toLowerCase())}${
					lines.length ? `:<ul class="dq-rv-also">${lines.join("")}</ul>` : ""
				}`;
			};
			const facts = [
				...(row.other_problems || []).map(also),
				row.nwp
					? `NWP contribution <strong>${esc(money(row.nwp))}</strong> on ${
							claims.length > 1 || (data && data.total_claims > 1)
								? "these claims"
								: "this claim"
					  }`
					: "NWP contribution is ₹0 on these claims",
			];
			// Cells to point at in the claims table.
			const same_bill = row.check_type === "Duplicate Invoice Number";
			const lacks = (label) => missing.some((m) => m.toLowerCase() === label.toLowerCase());
			const gap = '<span class="dq-rv-doc-missing">Missing</span>';
			$b.html(`
				<div class="dq-rv-casebar">
					<button type="button" class="btn btn-default btn-xs dq-rv-back">Close ✕</button>
					<span class="dq-muted dq-rv-pos">${at >= 0 ? `${fmt(at + 1)} of ${fmt(names.length)}` : ""}</span>
					<button type="button" class="btn btn-default btn-xs dq-rv-prev" ${
						prev ? "" : "disabled"
					}>← Previous</button>
					<button type="button" class="btn btn-default btn-xs dq-rv-next" ${
						next ? "" : "disabled"
					}>Next →</button>
				</div>
				<div class="dq-rv-card">
					<div class="dq-rv-card-head">
						<span class="dq-rv-card-title">${esc(check.label)}</span>
						<span class="dq-rv-card-hosp">${icon("building")}${esc(row.hospital || row.organization || "")}${
				row.organization && row.organization !== row.hospital
					? ` <span class="dq-muted">· ${esc(row.organization)}</span>`
					: ""
			}</span>
					</div>
					<div class="dq-rv-summary">
						<div class="dq-rv-sum-icon">${icon("alert")}</div>
						<div class="dq-rv-sum-body">
							<div class="dq-rv-col-title">The issue</div>
							${summary}
							<ul class="dq-rv-facts">${facts.map((w) => `<li>${w}</li>`).join("")}</ul>
						</div>
					</div>
					${
						check.question
							? `<div class="dq-muted dq-rv-rule">This check looks for: ${esc(
									check.question
							  )}</div>`
							: ""
					}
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
								<td class="dq-nowrap ${lacks("Date of visit / admission") ? "dq-rv-hl" : ""}">${
										c.date_of_visit
											? esc(moment(c.date_of_visit).format("D MMM YYYY"))
											: lacks("Date of visit / admission")
											? gap
											: "—"
									}</td>
								<td class="${lacks("Type of Service") ? "dq-rv-hl" : ""}">${
										c.type_of_service
											? esc(c.type_of_service)
											: lacks("Type of Service")
											? gap
											: "—"
									}</td>
								<td class="dq-r dq-nowrap">${esc(money(c.total_actual_final_bill_in_rs))}</td>
								<td class="dq-r dq-nowrap"><strong>${esc(money(c.apf_contribution))}</strong></td>
								<td>${esc(c.approval_status || "—")}</td>
								<td class="${same_bill ? "dq-rv-hl" : ""}">${esc(c.invoice_number || "—")}</td>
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
			$b.find(".dq-rv-prev").on("click", () => prev && this.open_case(prev));
			$b.find(".dq-rv-next").on("click", () => next && this.open_case(next));
			$b.find(".dq-rv-case-do").on("click", (e) => {
				$b.find(".dq-rv-case-do").prop("disabled", true);
				const status = $(e.currentTarget).data("status");
				// Go on to the next one (none left: back to the list).
				q.case_name = next;
				this.save_decision([row.name], status, $b.find(".dq-rv-note").val() || "")
					.then(() =>
						this.rv_block.$block
							.get(0)
							.scrollIntoView({ behavior: "smooth", block: "start" })
					)
					.catch(() => {
						q.case_name = row.name;
						$b.find(".dq-rv-case-do").prop("disabled", false);
					});
			});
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
		const q = this.rv;
		const rows = (this.flag_rows || []).filter(
			(r) =>
				(!q.check || r.check_type === q.check) &&
				(!q.hospital || (r.hospital || r.organization) === q.hospital)
		);
		download_csv(
			`data-quality-${frappe.datetime.now_date()}.csv`,
			[
				"Organization",
				"Hospital",
				"Problem",
				"Details",
				"Claims",
				"NWP contribution",
				"Decision",
				"Note",
				"Marked by",
				"Marked on",
			],
			rows.map((r) => [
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
		// something (problems and decisions). Frappe's own Inter font.
		style.textContent = `
.dq-page{--dq-accent:#0b5c78;--dq-accent-soft:color-mix(in srgb,#0b5c78 8%,var(--card-bg));--dq-line:var(--border-color);--dq-tint:color-mix(in srgb,#0b5c78 7%,var(--card-bg));--dq-tint-2:color-mix(in srgb,#0b5c78 13%,var(--card-bg));--dq-grid:color-mix(in srgb,#0b5c78 18%,var(--border-color));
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
.dq-refreshing .dq-block-body,.dq-refreshing .dq-kpis{opacity:.6;transition:opacity .15s;}

.dq-context{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:4px 0 14px;font-size:12.5px;color:var(--text-muted);}
.dq-badge{display:inline-block;margin-left:8px;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:600;color:var(--text-muted);background:var(--subtle-fg,var(--bg-light-gray));vertical-align:2px;}

.dq-kpi:focus-visible{outline:2px solid var(--dq-accent);outline-offset:2px;}

.dq-block{background:var(--card-bg);border:1px solid var(--dq-grid);border-radius:12px;margin-bottom:16px;min-width:0;overflow:hidden;}
.dq-block-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:14px 20px;border-bottom:1px solid var(--dq-grid);background:var(--dq-tint);}
.dq-block-head h3{display:inline;font-size:15px;font-weight:600;margin:0;color:var(--dq-accent);}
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


.dq-tablewrap{overflow-x:auto;}
.dq-check-cards{grid-template-columns:repeat(5,minmax(0,1fr));margin-bottom:0;}
@media (max-width:1400px){.dq-check-cards{grid-template-columns:repeat(3,minmax(0,1fr));}}
.dq-check-card{text-align:left;cursor:pointer;font:inherit;color:inherit;width:100%;}
.dq-check-card:hover{background:var(--dq-accent-soft);}
.dq-check-card.dq-check-on{border-color:var(--dq-accent);box-shadow:inset 0 0 0 1px var(--dq-accent);}
.dq-check-open{margin-top:10px;font-size:12.5px;font-weight:600;color:var(--dq-accent);}
@media (max-width:760px){.dq-check-cards{grid-template-columns:1fr;}}
.dq-table{width:100%;border-collapse:collapse;table-layout:fixed;}
.dq-table th{font-size:12px;font-weight:600;color:var(--text-muted);padding:10px 16px;background:var(--subtle-fg,var(--bg-light-gray));border-bottom:1px solid var(--dq-line);white-space:nowrap;text-align:left;}
.dq-table th.dq-r{text-align:right;}
.dq-table td{padding:11px 16px;border-bottom:1px solid var(--dq-line);vertical-align:middle;min-width:0;}
.dq-table tbody tr:last-child td{border-bottom:none;}
.dq-table tbody tr:hover td{background:var(--dq-accent-soft);}
.dq-grid th,.dq-grid td{border:1px solid var(--dq-grid);}
.dq-grid tr>*:first-child{border-left:none;}
.dq-grid tr>*:last-child{border-right:none;}
.dq-grid thead tr:first-child>th{border-top:none;}
.dq-grid tfoot tr:last-child td,.dq-grid:not(:has(tfoot)) tbody tr:last-child td{border-bottom:none;}
.dq-grid th{background:var(--dq-tint-2);color:var(--text-color);}
.dq-pager{display:flex;align-items:center;justify-content:center;gap:12px;padding:12px 16px;border-top:1px solid var(--dq-line);}

/* Problems review (moved from Central Sync Status) */
.dq-rv-top{margin-bottom:16px;}
.dq-rv-top:empty{display:none;}
.dq-rv-note{display:flex;gap:10px;align-items:flex-start;margin-top:12px;padding:10px 14px;border-radius:10px;background:var(--subtle-fg,var(--bg-light-gray));font-size:12.5px;}
.dq-rv-note span{display:block;color:var(--text-muted);}
.dq-rv-toolbar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px;}
.dq-rv-toolbar .dq-rv-close{margin-left:auto;}
.dq-rv-hosp{width:auto;min-width:240px;max-width:100%;height:30px;padding:4px 10px;border:1px solid var(--dq-grid);border-radius:8px;background-color:var(--card-bg);font-size:13px;}
.dq-rv-hosp:focus{border-color:var(--dq-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--dq-accent) 20%,transparent);}
.dq-rv-count{font-size:12.5px;font-variant-numeric:tabular-nums;}
.dq-rv-bulk{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 16px 12px;padding:10px 12px;border-radius:10px;background:var(--dq-accent-soft);border:1px solid color-mix(in srgb,#0b5c78 25%,var(--dq-line));}
.dq-rv-bulk-n{font-weight:600;}
.dq-rv-bulk-note{width:220px;}
.dq-rv-tablewrap{overflow-x:auto;margin:0 16px 14px;border:1px solid var(--dq-grid);border-radius:10px;}
.dq-rv-tablewrap .dq-table{margin:0;}
.dq-rv-table{min-width:760px;}
.dq-rv-cb{width:44px;}
.dq-rv-row{cursor:pointer;}
.dq-rv-row.selected td{background:var(--dq-accent-soft);}
.dq-rv-hospital{font-weight:600;}
.dq-rv-what{font-weight:600;}
.dq-rv-detail{font-size:12px;margin-top:2px;line-height:1.45;}
.dq-rv-table td{vertical-align:middle;}
.dq-rv-money{font-weight:600;white-space:nowrap;}
.dq-rv-pill{display:inline-block;padding:1px 8px;border-radius:999px;font-size:11.5px;font-weight:600;background:var(--subtle-fg,var(--bg-light-gray));color:var(--text-muted);}
.dq-rv-pill.dq-rv-tone-danger{background:var(--dq-red-bg);color:var(--dq-red);}
.dq-rv-pill.dq-rv-tone-warn{background:var(--dq-amber-bg);color:var(--dq-amber);}
.dq-rv-pill.dq-rv-tone-ok{background:var(--dq-green-bg);color:var(--dq-green);}
.dq-rv-note-text{font-size:12px;font-style:italic;margin-top:4px;}
.dq-rv-decision{font-weight:600;border:1px solid var(--dq-line);background:var(--card-bg);}
/* The two decisions on a problem: solid, easy to find. */
.dq-rv-decide .dq-rv-decision{padding:7px 18px;color:#fff;border-color:transparent;}
.dq-rv-decide .dq-rv-decision.dq-rv-tone-ok{background:var(--dq-green);color:#fff;}
.dq-rv-decide .dq-rv-decision.dq-rv-tone-warn{background:var(--dq-amber);color:#fff;}
.dq-rv-decide .dq-rv-decision:hover{color:#fff;filter:brightness(.92);}
.dq-rv-decision.dq-rv-tone-ok:hover{background:var(--dq-green-bg);color:var(--dq-green);}
.dq-rv-decision.dq-rv-tone-warn{color:var(--dq-amber);}
.dq-rv-decision.dq-rv-tone-warn:hover{background:var(--dq-amber-bg);}
.dq-rv-decision.dq-rv-tone-danger{color:var(--dq-red);}
.dq-rv-decision.dq-rv-tone-danger:hover{background:var(--dq-red-bg);}
.dq-rv-toolbar .dq-rv-close,.dq-rv-check,.dq-rv-reopen,.dq-rv-casebar .btn{color:var(--dq-accent);border:1px solid color-mix(in srgb,var(--dq-accent) 35%,var(--dq-line));background:var(--dq-tint);font-weight:600;white-space:nowrap;}
.dq-rv-toolbar .dq-rv-close:hover,.dq-rv-check:hover,.dq-rv-reopen:hover,.dq-rv-casebar .btn:hover:not(:disabled){background:var(--dq-accent);color:#fff;}
.dq-rv-casebar .btn:disabled{color:var(--text-muted);background:none;border-color:var(--dq-line);}
.dq-rv-pos{margin-left:auto;font-size:12.5px;font-variant-numeric:tabular-nums;}
.dq-rv-casebar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px;border-bottom:1px solid var(--dq-line);}
.dq-rv-card{padding:16px;}
.dq-rv-card-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px;}
.dq-rv-card-title{font-size:16px;font-weight:700;}
.dq-rv-card-hosp{display:inline-flex;align-items:center;gap:6px;margin-left:auto;font-weight:600;}
.dq-rv-col-title{font-size:12px;font-weight:600;color:var(--text-muted);text-transform:uppercase;letter-spacing:.03em;margin-bottom:6px;}
.dq-rv-summary{display:flex;gap:12px;padding:12px 14px;margin-bottom:8px;border-radius:10px;background:var(--dq-amber-bg);border:1px solid color-mix(in srgb,var(--dq-amber) 35%,transparent);border-left:4px solid var(--dq-amber);}
.dq-rv-sum-icon{color:var(--dq-amber);padding-top:2px;}
.dq-rv-sum-icon .dq-icon{width:20px;height:20px;}
.dq-rv-sum-body{flex:1;min-width:0;}
.dq-rv-sum-line{font-size:14px;font-weight:600;margin-bottom:6px;}
.dq-rv-tags{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px;font-size:14px;}
.dq-rv-miss{font-weight:700;color:var(--dq-red);}
.dq-rv-facts{margin:0;padding-left:18px;font-size:13px;}
.dq-rv-facts li{margin:2px 0;}
.dq-rv-also{margin:2px 0 4px;padding-left:18px;list-style:circle;}
.dq-rv-ctable td.dq-rv-hl{color:var(--dq-red);font-weight:700;}
.dq-rv-rule{font-size:12px;margin-bottom:14px;}
.dq-rv-claimsbox .dq-rv-tablewrap{margin:0 0 14px;}
.dq-rv-ctable{min-width:900px;}
.dq-rv-doc-ok{font-weight:600;}
.dq-rv-doc-missing{color:var(--dq-red);font-weight:600;}
.dq-rv-decide{display:flex;align-items:flex-end;gap:16px;flex-wrap:wrap;padding-top:14px;border-top:1px solid var(--dq-line);}
.dq-rv-note-label{flex:1;min-width:240px;margin:0;font-weight:600;font-size:12.5px;}
.dq-rv-note-label input{margin-top:4px;}
.dq-rv-buttons{display:flex;gap:8px;flex-wrap:wrap;}
.dq-rv-foot{font-size:12px;padding:10px 16px;margin:0;}
.dq-rv-empty-small{padding:20px;}

@media (max-width:991px){
	.dq-kpis{grid-template-columns:repeat(2,minmax(0,1fr));}
}
@media (max-width:600px){
	.dq-kpis{grid-template-columns:minmax(0,1fr);}
}
`;
		document.head.appendChild(style);
	}
}
