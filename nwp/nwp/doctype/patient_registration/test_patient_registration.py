# Copyright (c) 2026, TFSS and Contributors
# See license.txt

import frappe
from frappe.tests import IntegrationTestCase

EXTRA_TEST_RECORD_DEPENDENCIES = []
IGNORE_TEST_RECORD_DEPENDENCIES = []


def make_hospital(name):
	if not frappe.db.exists("Hospital With Organization", name):
		frappe.get_doc({"doctype": "Hospital With Organization", "__newname": name}).insert()
	return name


def make_registration(**fields):
	return frappe.get_doc({"doctype": "Patient Registration", **fields})


class IntegrationTestPatientRegistration(IntegrationTestCase):
	def setUp(self):
		self.hospital = make_hospital("_Test Hospital A")
		self.other_hospital = make_hospital("_Test Hospital B")

	def test_duplicate_patient_id_at_same_hospital_is_rejected(self):
		make_registration(patient_id="_TEST-PID-1", hospital_name=self.hospital).insert()

		with self.assertRaisesRegex(frappe.ValidationError, "already exists"):
			make_registration(patient_id="_TEST-PID-1", hospital_name=self.hospital).insert()

	def test_same_patient_id_at_another_hospital_is_allowed(self):
		make_registration(patient_id="_TEST-PID-2", hospital_name=self.hospital).insert()
		registration = make_registration(patient_id="_TEST-PID-2", hospital_name=self.other_hospital).insert()

		self.assertTrue(registration.name)

	def test_duplicate_patient_id_without_hospital_is_rejected(self):
		make_registration(patient_id="_TEST-PID-3", hospital_name=self.hospital).insert()

		with self.assertRaisesRegex(frappe.ValidationError, "already exists"):
			make_registration(patient_id="_TEST-PID-3").insert()

	def test_new_registration_gets_one_answer_row_per_assessment_question(self):
		registration = make_registration(patient_id="_TEST-PID-4").insert()

		self.assertEqual(len(registration.assessment_answers), frappe.db.count("Assessment Question"))

	def test_total_score_is_sum_of_answer_scores(self):
		registration = make_registration(patient_id="_TEST-PID-5")
		registration.append("assessment_answers", {"score": 2})
		registration.append("assessment_answers", {"score": 3})
		registration.insert()

		self.assertEqual(registration.total_score, 5)
