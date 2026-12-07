// Copyright (c) 2026, TFSS and contributors
// For license information, please see license.txt

frappe.ui.form.on("HMIS Sync Settings", {
	onload(frm) {
		// The background sync started by Run Now reports back here when it ends.
		frappe.realtime.off("hmis_sync_complete");
		frappe.realtime.on("hmis_sync_complete", (data) => {
			frappe.msgprint({
				title: __(data.title),
				indicator: data.indicator,
				message: data.message,
			});
			if (frm.doc && (!data.settings_name || data.settings_name === frm.doc.name)) {
				frm.reload_doc();
			}
		});
	},

	refresh(frm) {
		frm.add_custom_button(__("Test Connection"), () => {
			if (frm.is_dirty()) {
				frappe.msgprint(__("Please Save first, then test."));
				return;
			}
			frappe.call({
				method: "nwp.nwp.doctype.hmis_sync_settings.hmis_sync_settings.test_metabase_connection",
				args: { settings_name: frm.doc.name },
				freeze: true,
				freeze_message: __("Connecting to Metabase..."),
				callback(r) {
					frappe.msgprint({
						title: __("Connection Test"),
						indicator: r.message.includes("❌") ? "orange" : "green",
						message: r.message,
					});
				},
			});
		});

		add_preview_button(
			frm,
			__("Preview Patient Visits"),
			"preview_bahmni_patient_visits",
			__("Metabase — Sample Patient Visit Row")
		);
		add_preview_button(
			frm,
			__("Preview Invoices"),
			"preview_odoo_invoices",
			__("Metabase — Sample Invoice Row")
		);

		frm.add_custom_button(__("Preview Patient Details"), () => {
			if (frm.is_dirty()) {
				frappe.msgprint(__("Please Save first, then preview."));
				return;
			}
			frappe.prompt(
				{ fieldtype: "Data", fieldname: "patient_id", label: __("Patient ID"), reqd: 1 },
				(values) => {
					frappe.call({
						method: "nwp.nwp.doctype.hmis_sync_settings.hmis_sync_settings.preview_bahmni_patient_details",
						args: { settings_name: frm.doc.name, patient_id: values.patient_id },
						freeze: true,
						callback: (r) => {
							if (!r.message) return;
							const d = new frappe.ui.Dialog({
								title: __("Metabase — Patient Details"),
								fields: [
									{
										fieldtype: "Code",
										fieldname: "preview",
										options: "JSON",
										read_only: 1,
									},
								],
							});
							d.set_value("preview", JSON.stringify(r.message, null, 2));
							d.show();
						},
					});
				},
				__("Preview Patient Details"),
				__("Preview")
			);
		});

		frm.add_custom_button(__("Run Now"), () => {
			if (frm.is_dirty()) {
				frappe.msgprint(__("Please Save first, then run."));
				return;
			}
			// Only queues the sync; it runs in the background (a full sync
			// takes longer than a web request may), and the result arrives
			// as a popup through "hmis_sync_complete" below.
			frappe.call({
				method: "nwp.nwp.doctype.hmis_sync_settings.hmis_sync_settings.run_now",
				args: { settings_name: frm.doc.name },
				freeze: true,
				freeze_message: __("Starting sync..."),
				callback: (r) => {
					if (r.message)
						frappe.show_alert({ message: r.message, indicator: "blue" }, 10);
				},
			});
		});
	},
});

function add_preview_button(frm, label, method_name, dialog_title) {
	frm.add_custom_button(label, () => {
		if (frm.is_dirty()) {
			frappe.msgprint(__("Please Save first, then preview."));
			return;
		}
		frappe.call({
			method: `nwp.nwp.doctype.hmis_sync_settings.hmis_sync_settings.${method_name}`,
			args: { settings_name: frm.doc.name },
			freeze: true,
			callback: (r) => {
				if (!r.message) return;
				const d = new frappe.ui.Dialog({
					title: dialog_title,
					fields: [
						{ fieldtype: "Code", fieldname: "preview", options: "JSON", read_only: 1 },
					],
				});
				d.set_value("preview", JSON.stringify(r.message, null, 2));
				d.show();
			},
		});
	});
}
