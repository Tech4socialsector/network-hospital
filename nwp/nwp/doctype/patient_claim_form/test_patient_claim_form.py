# Copyright (c) 2026, TFSS and Contributors
# See license.txt

import frappe
from frappe.tests import IntegrationTestCase
from frappe.utils import add_days, cint, today

EXTRA_TEST_RECORD_DEPENDENCIES = []
IGNORE_TEST_RECORD_DEPENDENCIES = []


def make_hospital(name):
	if not frappe.db.exists("Hospital With Organization", name):
		frappe.get_doc({"doctype": "Hospital With Organization", "__newname": name}).insert()
	return name


def make_master(doctype, name):
	if not frappe.db.exists(doctype, name):
		frappe.get_doc({"doctype": doctype, "__newname": name}).insert()
	return name


def make_claim(**fields):
	return frappe.get_doc({"doctype": "Patient Claim Form", **fields})


class IntegrationTestPatientClaimForm(IntegrationTestCase):
	def setUp(self):
		self.hospital = make_hospital("_Test Hospital A")
		self.other_hospital = make_hospital("_Test Hospital B")
		self.out_patient = make_master("Type of service", "_Test Out Patient Service")
		self.in_patient = make_master("Type of service", "In Patient Service")

	def test_default_statuses_are_installed_with_the_app(self):
		# Shipped as fixtures; without them a new site cannot save any claim.
		self.assertTrue(frappe.db.exists("Approve Status", "Pending for approval"))
		self.assertTrue(frappe.db.exists("Approve Status", "Approved"))
		self.assertTrue(frappe.db.exists("Document Status", "Claim form partially filled"))

		claim = make_claim().insert()
		self.assertEqual(claim.approval_status, "Pending for approval")
		self.assertEqual(claim.document_status, "Claim form partially filled")

	def test_same_invoice_number_at_same_hospital_is_rejected(self):
		make_claim(invoice_number="INV-001", organization_copy=self.hospital).insert()

		with self.assertRaisesRegex(frappe.ValidationError, "already used on claim"):
			make_claim(invoice_number="INV-001", organization_copy=self.hospital).insert()

	def test_same_invoice_number_at_another_hospital_is_allowed(self):
		make_claim(invoice_number="INV-002", organization_copy=self.hospital).insert()
		claim = make_claim(invoice_number="INV-002", organization_copy=self.other_hospital).insert()

		self.assertTrue(claim.name)

	def test_invoice_number_zero_or_blank_is_not_treated_as_duplicate(self):
		make_claim(invoice_number="0", organization_copy=self.hospital).insert()
		claim = make_claim(invoice_number="0", organization_copy=self.hospital).insert()

		self.assertTrue(claim.name)

	def test_resaving_a_claim_does_not_flag_its_own_invoice(self):
		claim = make_claim(invoice_number="INV-003", organization_copy=self.hospital).insert()
		claim.save()

	def test_future_date_of_visit_is_rejected(self):
		claim = make_claim(date_of_visit=add_days(today(), 1))

		with self.assertRaisesRegex(frappe.ValidationError, "cannot be a future date"):
			claim.insert()

	def test_out_patient_discharge_date_follows_visit_date(self):
		visit = add_days(today(), -5)
		claim = make_claim(
			type_of_service=self.out_patient, date_of_visit=visit, date_of_discharge=today()
		).insert()

		self.assertEqual(str(claim.date_of_discharge), visit)

	def test_in_patient_discharge_date_is_kept(self):
		visit = add_days(today(), -5)
		discharge = add_days(today(), -1)
		claim = make_claim(
			type_of_service=self.in_patient, date_of_visit=visit, date_of_discharge=discharge
		).insert()

		self.assertEqual(str(claim.date_of_discharge), discharge)

	def test_invoice_date_defaults_to_discharge_date(self):
		visit = add_days(today(), -3)
		claim = make_claim(type_of_service=self.out_patient, date_of_visit=visit).insert()

		self.assertEqual(str(claim.invoice_date), visit)

	def test_apf_contribution_clears_other_donor_amount(self):
		claim = make_claim(does_it_require_apf_contribution="Yes", other_donor_contribution="5000").insert()

		# Data field, so compare as a number
		self.assertEqual(cint(claim.other_donor_contribution), 0)

	def test_no_apf_contribution_clears_apf_amounts(self):
		claim = make_claim(does_it_require_apf_contribution="No", apf_contribution=3000).insert()

		self.assertEqual(claim.apf_contribution, 0)

	def test_fields_are_filled_from_patient_registration(self):
		registration = frappe.get_doc(
			{
				"doctype": "Patient Registration",
				"patient_id": "_TEST-PID-CLAIM",
				"name1": "Test Patient",
				"hospital_name": self.hospital,
			}
		).insert()
		claim = make_claim(prid=registration.name).insert()

		self.assertEqual(claim.name1, "Test Patient")
		self.assertEqual(claim.patient_id, "_TEST-PID-CLAIM")
		self.assertEqual(claim.organization_copy, self.hospital)
