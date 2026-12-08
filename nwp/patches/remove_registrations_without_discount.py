import frappe


def execute():
	"""A patient joins the programme only with a discounted bill (Dec 2026).
	Registrations made earlier for patients whose bills were all paid in
	full are removed — only when the patient has no discounted bill, no
	claim of any status, and the registration was never sent to central.
	Their visits are set back to "not mapped", so a discounted bill later
	still registers them."""
	rows = frappe.db.sql(
		"""
		SELECT pr.name, pr.patient_id
		FROM `tabPatient Registration` pr
		WHERE IFNULL(pr.patient_id, '') <> ''
			AND IFNULL(pr.pushed_to_central, 0) = 0
			-- made by the HMIS sync: the patient is in the synced logs
			AND (
				EXISTS (SELECT 1 FROM `tabBahmni Patient Visit Log` v WHERE v.patient_id = pr.patient_id)
				OR EXISTS (SELECT 1 FROM `tabOdoo Invoice Log` b WHERE b.patient_id = pr.patient_id)
			)
			AND NOT EXISTS (
				SELECT 1 FROM `tabOdoo Invoice Log` oi
				WHERE oi.patient_id = pr.patient_id
					AND oi.discount_method IS NOT NULL AND oi.discount_method <> 'none'
			)
			AND NOT EXISTS (
				SELECT 1 FROM `tabPatient Claim Form` pcf
				WHERE pcf.prid = pr.name OR pcf.patient_id = pr.patient_id
			)
		""",
		as_dict=True,
	)
	removed = 0
	for row in rows:
		frappe.db.savepoint("remove_registration")
		try:
			frappe.delete_doc("Patient Registration", row.name, ignore_permissions=True)
		except Exception:
			# still linked from another record: kept
			frappe.db.rollback(save_point="remove_registration")
			continue
		frappe.db.sql(
			"""UPDATE `tabBahmni Patient Visit Log` SET mapped_to_patient_registration = 0
			WHERE patient_id = %s""",
			row.patient_id,
		)
		removed += 1
	print(f"Removed {removed} Patient Registration(s) of patients with no discounted bill")
