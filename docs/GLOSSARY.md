# Glossary

Words used in the code and in conversations about this app.

## Programme

| Term | Meaning |
|---|---|
| **APF** | Azim Premji Foundation, the funder of the programme. |
| **NWP** | Network Hospital Programme. Also the app name (`nwp`). In the UI, the APF share of a bill is labelled "NWP contribution"; in the database the field is `apf_contribution`. |
| **Organization** | A partner NGO or trust (`Organization Name` DocType). One organization can run several hospitals. |
| **Hospital** | A facility that belongs to one organization (`Hospital With Organization` DocType, with an `organization` link). |
| **Org site** | A partner organization's own Frappe site. Data entry and approval happen here. |
| **Central site** | APF's site that receives approved data from every org site (`Org Sync Settings.is_central_site = 1`). Data-quality checks run here. |
| **Other donor** | A funder other than APF who pays for a claim (`Other Donor Name` DocType). |
| **MOU rates / agreed rates** | Package rates agreed between APF and a hospital (field `total_bill_at_apf_agreed_rates_mou`, DocType `Service List and Rates`). The difference between the real bill and the agreed bill is counted as the hospital's contribution. The feature is switched on by `NWP Settings.use_nwp_agreed_rate_model`. |
| **Agreed method for subsidy** | Free text on `Hospital Registrations` describing how a hospital's subsidy is calculated. Shown on the claim form. |
| **Budget / disbursement** | Money approved for a hospital for a financial year (`Network Hospital Budget`) and money actually paid out (`Budget Disbursement`). |
| **Utilisation** | Sum of `apf_contribution` on claims. |

## Patients and claims

| Term | Meaning |
|---|---|
| **Patient ID** | The hospital's own patient number (`patient_id`). It is unique only within one hospital, not across hospitals. |
| **PRID** | The Patient Registration document name, for example `PID-012`. A claim links to its registration through the `prid` field. |
| **PCID** | The Patient Claim Form document name, for example `PCID-104`. |
| **Assessment / total score** | Answers to the `Assessment Question` scorecard. Each option carries a score; `total_score` is their sum. |
| **Re-registration** | A new assessment of the same patient after 36 months. The old answers move into the registration's history tables; the document stays the same. |
| **Does it require NWP contribution** | Field `does_it_require_apf_contribution`. "Yes" means APF pays part of the bill. "No" means another donor pays. |
| **Approval status** | `Approve Status` value on a claim. Only **Approved** claims are pushed to central and counted on the dashboard. |
| **Document status** | `Document Status` value on a claim, for example "Claim form partially filled". |
| **Type of service** | "In Patient Service" or "Out Patient Service". The code compares these exact strings. |

## Integrations

| Term | Meaning |
|---|---|
| **HMIS** | Hospital Management Information System, the software a hospital already uses. |
| **Bahmni** | Open-source hospital EMR built on OpenMRS. The source of patients and visits. |
| **Odoo** | ERP used with Bahmni for billing. The source of invoices and discounts. |
| **Metabase** | Reporting tool installed at Bahmni hospitals. NWP reads Bahmni and Odoo by running SQL through Metabase's REST API. |
| **Discount account head** | The Odoo account a discount is posted to. It decides whether a discount is APF money, another donor's money or the hospital's own. |
| **Tribal** | A Bahmni registration status. For tribal patients the hospital adds an extra contribution (default 20 %). |
| **Push** | Sending records from an org site to central (`pushed_to_central`, `central_pushed_at`, `central_push_error`). |
| **source_org / source_name** | Fields on the central copy that hold the origin organization and the record's name on the org site. |
| **Sync Partner Organization** | Central-side record that maps an organization to the API user it pushes with. |
| **Claim Quality Flag** | A data-quality or possible-fraud finding on central, with a review status and a High/Medium/Low level. |

## Indian health system terms

| Term | Meaning |
|---|---|
| **PMJAY** | Pradhan Mantri Jan Arogya Yojana, the government health insurance scheme. |
| **NABH** | National Accreditation Board for Hospitals. |
| **CGHS / ESI** | Government employee health schemes. |
| **Pincode** | Indian postal code. Entering one on a registration fills the state and district from api.postalpincode.in. |
