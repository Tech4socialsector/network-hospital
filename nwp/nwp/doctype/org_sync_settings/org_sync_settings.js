frappe.ui.form.on("Org Sync Settings", {
	refresh(frm) {
		frm.clear_custom_buttons();
		// Central collects this site's data on its own schedule; this site
		// never sends anything by itself. The only action here marks every
		// record to be collected again, e.g. after moving to a new central.
		if (frm.doc.is_central_site) return;

		frm.add_custom_button(__("Send Everything Again"), () => {
			frappe.confirm(
				__(
					"Every record on this site is marked as not yet sent, so central collects all of it again on its next fetch. Use this after moving to a new central site. Records central already has are updated, not duplicated. Continue?"
				),
				() =>
					frappe.call({
						method: "nwp.nwp.doctype.org_sync_settings.org_sync_settings.resend_all",
						freeze: true,
					})
			);
		});
	},
});
