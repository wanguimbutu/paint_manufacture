"""Seed the default PM Loss Reasons. Runs once; edits made in the desk afterwards are kept."""

import frappe

REASONS = [
	("Off-spec (failed QC)", "Colour, viscosity, gloss or other parameter out of specification and cannot be corrected."),
	("Contamination", "Foreign matter, wrong raw material or dirty vessel."),
	("Spillage", "Lost during mixing, transfer or filling."),
	("Equipment failure", "Mixer, mill or filling line breakdown that spoiled the batch."),
	("Expired / Skinned / Settled", "Bulk that spoiled while held in stock."),
	("Other", "Explain in the Remarks."),
]


def execute():
	frappe.reload_doc("paint_manufacture", "doctype", "pm_loss_reason")
	for reason, description in REASONS:
		if not frappe.db.exists("PM Loss Reason", reason):
			frappe.get_doc({"doctype": "PM Loss Reason", "reason": reason, "description": description}).insert(
				ignore_permissions=True
			)
