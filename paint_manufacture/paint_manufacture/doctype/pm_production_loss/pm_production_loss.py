# Copyright (c) 2026, Soria Systems and contributors
# For license information, please see license.txt

"""
PM Production Loss — records damaged / failed paint production with a reason,
and books its stock value to the production-loss expense account
(SAP equivalent: scrapping with a reason code to a scrap cost centre).

On submit: one Material Issue stock entry takes the lost items out of stock,
debiting the loss expense account / cost centre. The actual valuation from the
stock ledger is written back onto the rows. Optionally closes the Work Order
when the whole batch is abandoned.
"""

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import flt, nowdate

from paint_manufacture.paint_manufacture.production_utils import (
	get_estimated_rate,
	get_production_settings,
	get_stock_qty,
	validate_company_link,
)


class PMProductionLoss(Document):
	def validate(self):
		self._set_defaults()
		if not self.posting_date:
			self.posting_date = nowdate()
		validate_company_link("Account", self.expense_account, self.company, _("Expense Account"))
		validate_company_link("Cost Center", self.cost_center, self.company, _("Cost Center"))
		if self.close_work_order and not self.work_order:
			frappe.throw(_("Select the Work Order to close."))
		if self.loss_type != "Failed Batch (Mixing)":
			self.close_work_order = 0

		total = 0.0
		for row in self.items:
			if flt(row.qty) <= 0:
				frappe.throw(_("Row {0}: Qty Lost must be greater than zero.").format(row.idx))
			if frappe.db.get_value("Item", row.item_code, "has_batch_no") and not row.batch_no:
				frappe.throw(_("Row {0}: Batch No is required for {1}.").format(row.idx, row.item_code))
			if self.docstatus == 0:
				row.valuation_rate = get_estimated_rate(row.item_code, row.warehouse)
			row.amount = flt(row.valuation_rate) * flt(row.qty)
			total += row.amount
		self.total_loss_value = total

	def before_submit(self):
		for row in self.items:
			available = get_stock_qty(row.item_code, row.warehouse, row.batch_no)
			if flt(row.qty) > available + 1e-9:
				frappe.throw(
					_("Row {0}: only {1} of {2}{3} is in {4}, but {5} is being written off.").format(
						row.idx,
						available,
						row.item_code,
						f" (batch {row.batch_no})" if row.batch_no else "",
						row.warehouse,
						row.qty,
					)
				)

	def on_submit(self):
		se = self._make_stock_entry()
		self.db_set("stock_entry", se.name)

		# Write the actual ledger valuation back onto the loss rows.
		total = 0.0
		for row, se_row in zip(self.items, se.items):
			rate = flt(se_row.valuation_rate) or flt(se_row.basic_rate)
			amount = rate * flt(row.qty)
			row.db_set({"valuation_rate": rate, "amount": amount})
			total += amount
		self.db_set("total_loss_value", total)

		if self.close_work_order and self.work_order:
			wo = frappe.get_doc("Work Order", self.work_order)
			if wo.status not in ("Completed", "Closed"):
				wo.update_status("Closed")
				wo.update_planned_qty()
				frappe.msgprint(_("Work Order {0} closed.").format(self.work_order), alert=True)

	def on_cancel(self):
		if self.stock_entry:
			se = frappe.get_doc("Stock Entry", self.stock_entry)
			if se.docstatus == 1:
				se.flags.ignore_permissions = True
				se.cancel()

		if self.close_work_order and self.work_order:
			wo = frappe.get_doc("Work Order", self.work_order)
			if wo.status == "Closed":
				wo.db_set("status", "In Process")
				wo.update_planned_qty()

	def _set_defaults(self):
		settings = get_production_settings()
		if not self.expense_account and settings.write_off_account:
			self.expense_account = settings.write_off_account
		if not self.cost_center:
			self.cost_center = settings.write_off_cost_center or frappe.get_cached_value(
				"Company", self.company, "cost_center"
			)

	def _make_stock_entry(self):
		reason = self.loss_reason + (f" — {self.remarks}" if self.remarks else "")
		se = frappe.new_doc("Stock Entry")
		se.stock_entry_type = "Material Issue"
		se.purpose = "Material Issue"
		se.company = self.company
		se.posting_date = self.posting_date
		se.set_posting_time = 1
		se.remarks = _("Production loss {0} ({1}){2}: {3}").format(
			self.name,
			self.loss_type,
			f" on {self.work_order}" if self.work_order else "",
			reason,
		)
		for row in self.items:
			se.append(
				"items",
				{
					"item_code": row.item_code,
					"qty": flt(row.qty),
					"uom": row.stock_uom,
					"stock_uom": row.stock_uom,
					"conversion_factor": 1,
					"s_warehouse": row.warehouse,
					"batch_no": row.batch_no,
					"use_serial_batch_fields": 1 if row.batch_no else 0,
					"expense_account": self.expense_account,
					"cost_center": self.cost_center,
				},
			)
		se.flags.ignore_permissions = True
		se.save()
		se.submit()
		return se
