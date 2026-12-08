app_name = "nwp"
app_title = "NWP"
app_publisher = "TFSS"
app_description = "Used for provide a subsidy"
app_email = "tech4socialsector@azimpremjifoundation.org"
app_license = "mit"

# Apps
# ------------------

# required_apps = []

# Each item in the list will be shown as an app in the apps page
add_to_apps_screen = [
	{
		"name": "nwp",
		"logo": "/assets/nwp/logo.png",
		"title": "NWP",
		"route": "app/network-hospital",
		"has_permission": "nwp.api.permission.has_app_permission",
	}
]

# Includes in <head>
# ------------------

# include js, css files in header of desk.html
# app_include_css = "/assets/nwp/css/nwp.css"
app_include_js = "/assets/nwp/js/workspace_nav_fix.js"

# include js, css files in header of web template
# web_include_css = "/assets/nwp/css/nwp.css"
# web_include_js = "/assets/nwp/js/nwp.js"

# include custom scss in every website theme (without file extension ".scss")
# website_theme_scss = "nwp/public/scss/website"

# include js, css files in header of web form
# webform_include_js = {"doctype": "public/js/doctype.js"}
# webform_include_css = {"doctype": "public/css/doctype.css"}

# include js in page
# page_js = {"page" : "public/js/file.js"}

# include js in doctype views
# doctype_js = {"doctype" : "public/js/doctype.js"}
# doctype_list_js = {"doctype" : "public/js/doctype_list.js"}
# doctype_tree_js = {"doctype" : "public/js/doctype_tree.js"}
# doctype_calendar_js = {"doctype" : "public/js/doctype_calendar.js"}

# Svg Icons
# ------------------
# include app icons in desk
# app_include_icons = "nwp/public/icons.svg"

# Home Pages
# ----------

# application home page (will override Website Settings)
# home_page = "login"

# Generators
# ----------

# automatically create page for each record of this doctype
# website_generators = ["Web Page"]

# automatically load and sync documents of this doctype from downstream apps
# importable_doctypes = [doctype_1]

# Jinja
# ----------

# add methods and filters to jinja environment
# jinja = {
# 	"methods": "nwp.utils.jinja_methods",
# 	"filters": "nwp.utils.jinja_filters"
# }

# Installation
# ------------

# before_install = "nwp.install.before_install"
after_install = "nwp.install.after_install"

# Recreates the Org Sync scheduled job from Org Sync Settings after every
# migrate (deploy), in case it was removed.
after_migrate = "nwp.nwp.doctype.org_sync_settings.org_sync_settings.sync_scheduled_job"

# Uninstallation
# ------------

# before_uninstall = "nwp.uninstall.before_uninstall"
# after_uninstall = "nwp.uninstall.after_uninstall"

# Integration Setup
# ------------------
# To set up dependencies/integrations with other apps
# Name of the app being installed is passed as an argument

# before_app_install = "nwp.utils.before_app_install"
# after_app_install = "nwp.utils.after_app_install"

# Integration Cleanup
# -------------------
# To clean up dependencies/integrations with other apps
# Name of the app being uninstalled is passed as an argument

# before_app_uninstall = "nwp.utils.before_app_uninstall"
# after_app_uninstall = "nwp.utils.after_app_uninstall"

# Desk Notifications
# ------------------
# See frappe.core.notifications.get_notification_config

# notification_config = "nwp.notifications.get_notification_config"

# Permissions
# -----------
# Permissions evaluated in scripted ways

# permission_query_conditions = {
# 	"Event": "frappe.desk.doctype.event.event.get_permission_query_conditions",
# }
#
# has_permission = {
# 	"Event": "frappe.desk.doctype.event.event.has_permission",
# }

# Document Events
# ---------------
# Hook on document methods and events

doc_events = {
	"Patient Registration": {
		"on_update": "nwp.nwp.doctype.org_sync_settings.org_sync_settings.mark_registration_dirty",
		"on_trash": "nwp.nwp.doctype.org_sync_settings.org_sync_settings.log_deletion_for_sync",
	},
	"Patient Claim Form": {
		"on_update": "nwp.nwp.doctype.org_sync_settings.org_sync_settings.mark_claim_dirty",
		"on_trash": "nwp.nwp.doctype.org_sync_settings.org_sync_settings.log_deletion_for_sync",
	},
	"Network Hospital Budget": {
		"on_update": "nwp.nwp.doctype.org_sync_settings.org_sync_settings.mark_budget_dirty",
		"on_trash": "nwp.nwp.doctype.org_sync_settings.org_sync_settings.log_deletion_for_sync",
	},
	"Budget Disbursement": {
		"on_update": "nwp.nwp.doctype.org_sync_settings.org_sync_settings.mark_disbursement_dirty",
		"on_trash": "nwp.nwp.doctype.org_sync_settings.org_sync_settings.log_deletion_for_sync",
	},
}

# Scheduled Tasks
# ---------------

scheduler_events = {
	# The Org Sync push itself is not listed here — it runs as its own
	# scheduled job at the exact time set in Org Sync Settings. This only
	# checks that job still exists (and matches the settings) every hour.
	"hourly": [
		"nwp.nwp.doctype.org_sync_settings.org_sync_settings.sync_scheduled_job",
	],
	"cron": {
		# Runs every 15 minutes; checks its own "Enable" switch and no-ops
		# if it's off, so safe to leave registered even on an install that
		# doesn't use HMIS sync.
		"*/15 * * * *": [
			"nwp.nwp.doctype.hmis_sync_settings.hmis_sync_settings.scheduled_sync",
		],
		# Central collecting data from organizations set to "Fetch" (Sync
		# Partner Organization). Starts each one's run when its own time
		# comes; nothing to do on a site with no such organization.
		"*/5 * * * *": [
			"nwp.nwp.doctype.sync_partner_organization.sync_partner_organization.scheduled_fetch",
		],
		# Claim quality/fraud checks only make sense once every organization's
		# claims have landed in one place — central-only, a no-op anywhere
		# else (see _is_central_site in claim_quality_flag.py).
		"0 3 * * *": [
			"nwp.nwp.doctype.claim_quality_flag.claim_quality_flag.scheduled_recompute",
		],
	},
}

# Testing
# -------

# before_tests = "nwp.install.before_tests"

# Extend DocType Class
# ------------------------------
#
# Specify custom mixins to extend the standard doctype controller.
# extend_doctype_class = {
# 	"Task": "nwp.custom.task.CustomTaskMixin"
# }

# Overriding Methods
# ------------------------------
#
# override_whitelisted_methods = {
# 	"frappe.desk.doctype.event.event.get_events": "nwp.event.get_events"
# }
#
# each overriding function accepts a `data` argument;
# generated from the base implementation of the doctype dashboard,
# along with any modifications made in other Frappe apps
# override_doctype_dashboards = {
# 	"Task": "nwp.task.get_dashboard_data"
# }

# exempt linked doctypes from being automatically cancelled
#
# auto_cancel_exempted_doctypes = ["Auto Repeat"]

# Ignore links to specified DocTypes when deleting documents
# -----------------------------------------------------------

# ignore_links_on_delete = ["Communication", "ToDo"]

# Request Events
# ----------------
# before_request = ["nwp.utils.before_request"]
# after_request = ["nwp.utils.after_request"]

# Job Events
# ----------
# before_job = ["nwp.utils.before_job"]
# after_job = ["nwp.utils.after_job"]

# User Data Protection
# --------------------

# user_data_fields = [
# 	{
# 		"doctype": "{doctype_1}",
# 		"filter_by": "{filter_by}",
# 		"redact_fields": ["{field_1}", "{field_2}"],
# 		"partial": 1,
# 	},
# 	{
# 		"doctype": "{doctype_2}",
# 		"filter_by": "{filter_by}",
# 		"partial": 1,
# 	},
# 	{
# 		"doctype": "{doctype_3}",
# 		"strict": False,
# 	},
# 	{
# 		"doctype": "{doctype_4}"
# 	}
# ]

# Authentication and authorization
# --------------------------------

# auth_hooks = [
# 	"nwp.auth.validate"
# ]

# Automatically update python controller files with type annotations for this app.
# export_python_type_annotations = True

# Fixtures
# --------
# Export these records so other sites/team members get them via `bench migrate`
#
# Order matters: Desktop Icon links to a Workspace Sidebar record, and Workspace
# Sidebar items link to a Workspace/Page, so they must import in this sequence.
# fixture_auto_order numbers the exported filenames so import (which is otherwise
# alphabetical) follows this list instead of the doctype name.

fixture_auto_order = 1

fixtures = [
	{
		"dt": "Number Card",
		"filters": [
			[
				"name",
				"in",
				[
					"Network Hospital",
					"Patient Registration",
					"Patient Claim Form",
					"Total Aproved Budget",
					"Budget Disbursement",
					"Total Utilisation",
				],
			]
		],
	},
	{
		"dt": "Workspace Sidebar",
		"filters": [["name", "in", ["Network Hospital", "Master", "Budget Summary", "View Dashboard"]]],
	},
	{
		"dt": "Desktop Icon",
		"filters": [["name", "in", ["Network Hospital", "Master", "Budget Summary", "View Dashboard"]]],
	},
	{
		"dt": "Role",
		"filters": [["name", "in", ["NWP Data Entry", "NWP Approver"]]],
	},
	# Statuses the code relies on: every new Patient Claim Form defaults to
	# "Pending for approval" / "Claim form partially filled", and approval
	# logic checks for "Approved". Without these a fresh site cannot save a
	# claim. Other statuses can still be added from the Desk.
	{
		"dt": "Approve Status",
		"filters": [["name", "in", ["Approved", "Pending for approval"]]],
	},
	{
		"dt": "Document Status",
		"filters": [["name", "in", ["Claim form partially filled"]]],
	},
	# Default assessment question set, so every fresh install keeps a
	# starting question list out of the box. Assessment Question must import
	# before Assessment Question Option, since each option links back to its
	# question. Organizations can freely add, edit, or delete any of these
	# afterward via the Desk UI.
	{
		"dt": "Assessment Question",
		"filters": [
			[
				"name",
				"in",
				[
					"Caste",
					"House",
					"Domestic Animal",
					"Land holding",
					"Assets (T.V, Fridge, Motor Bike, Four-Wheeler, Tractor)",
					"Education level of head of the house",
					"No. of daily working members in the family",
					"Family member on monthly income",
					"Food eaten last night",
					"Debt for medical treatment",
					"Other Factors",
				],
			]
		],
	},
	{
		"dt": "Assessment Question Option",
		"filters": [
			[
				"question",
				"in",
				[
					"Caste",
					"House",
					"Domestic Animal",
					"Land holding",
					"Assets (T.V, Fridge, Motor Bike, Four-Wheeler, Tractor)",
					"Education level of head of the house",
					"No. of daily working members in the family",
					"Family member on monthly income",
					"Food eaten last night",
					"Debt for medical treatment",
					"Other Factors",
				],
			]
		],
	},
]

# default_log_clearing_doctypes = {
# 	"Logging DocType Name": 30  # days to retain logs
# }

# Translation
# ------------
# List of apps whose translatable strings should be excluded from this app's translations.
# ignore_translatable_strings_from = []
