import frappe


def execute():
	"""Frappe 16.65 turned the old "View Dashboard" sidebar into its own module
	and put it on the NWP dock, so clicking NWP opened only the dashboard.
	NWP now ships its own dock that opens the full NWP sidebar, and the
	dashboard is listed there under Pages, so the extra dock entry goes."""
	if not frappe.db.table_exists("Dock Item"):
		return
	docks = frappe.get_all("Dock", filters={"app": "nwp", "standard": 0}, pluck="name")
	if not docks:
		return
	frappe.db.delete(
		"Dock Item",
		{"parenttype": "Dock", "parent": ["in", docks], "link_type": "Sidebar", "link_to": "View Dashboard"},
	)
	frappe.clear_cache()
