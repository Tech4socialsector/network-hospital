const PARTNER_METHOD = "nwp.nwp.doctype.sync_partner_organization.sync_partner_organization.";

frappe.ui.form.on("Sync Partner Organization", {
	refresh(frm) {
		// Reload this form when a fetch started from it finishes.
		// Only this form's own listener is replaced, never other pages'.
		if (frm._on_fetch_done) frappe.realtime.off("org_sync_push_complete", frm._on_fetch_done);
		frm._on_fetch_done = () => frm.reload_doc();
		frappe.realtime.on("org_sync_push_complete", frm._on_fetch_done);
		if (frm.is_new() || frm.doc.sync_mode !== "Fetch") return;

		frm.add_custom_button(__("Fetch Now"), () => {
			frappe.call({
				method: PARTNER_METHOD + "fetch_now",
				args: { partner: frm.doc.name },
				freeze: true,
				freeze_message: __("Starting fetch..."),
				callback: (r) => frappe.show_alert({ message: r.message, indicator: "blue" }, 10),
			});
		});

		frm.add_custom_button(__("Test Connection"), () => {
			frappe.call({
				method: PARTNER_METHOD + "test_connection",
				args: { partner: frm.doc.name },
				freeze: true,
				freeze_message: __("Connecting..."),
				callback: (r) =>
					frappe.msgprint({
						title: __("Connection works"),
						indicator: "green",
						message: r.message,
					}),
			});
		});

		if (frm.doc.last_fetch_error) {
			frm.dashboard.set_headline_alert(
				`<span class="indicator red">${frappe.utils.escape_html(
					frm.doc.last_fetch_error
				)}</span>`
			);
		}
	},
});
