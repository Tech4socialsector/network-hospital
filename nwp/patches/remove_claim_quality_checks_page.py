import frappe


def execute():
	"""The old "Data Quality & Fraud Checks" page was replaced by the Data
	Quality page and its files are gone. Its Page record has no "standard"
	flag, so migrate does not clean it up on its own."""
	if frappe.db.exists("Page", "claim-quality-checks"):
		frappe.delete_doc("Page", "claim-quality-checks", ignore_permissions=True, force=True)
