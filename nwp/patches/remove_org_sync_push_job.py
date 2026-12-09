import frappe

PUSH_JOB_METHOD = "nwp.nwp.doctype.org_sync_settings.org_sync_settings.run_scheduled_push"


def execute():
	"""Organization sites no longer push to central — central collects
	their data instead. The old push job is linked to a Scheduler Event,
	so migrate keeps it unless it is removed here; left behind it would
	fail every time it fires, since its code is gone."""
	for name in frappe.get_all("Scheduled Job Type", filters={"method": PUSH_JOB_METHOD}, pluck="name"):
		frappe.delete_doc("Scheduled Job Type", name, ignore_permissions=True, force=True)
	for name in frappe.get_all("Scheduler Event", filters={"method": PUSH_JOB_METHOD}, pluck="name"):
		frappe.delete_doc("Scheduler Event", name, ignore_permissions=True, force=True)

	# The central site's key and secret were only used by the push.
	frappe.db.delete(
		"__Auth", {"doctype": "Org Sync Settings", "name": "Org Sync Settings", "fieldname": "api_secret"}
	)
