# Copyright (c) 2026, Soria Systems and contributors
# For license information, please see license.txt

"""
PM Filling Order — fill tins from bulk paint that is already in stock, with no
BOM and no mixing (SAP equivalent: a filling / packaging order that consumes
semi-finished bulk). Typical uses: leftover bulk from an earlier Work Order,
or bulk released from quarantine.

On submit: one Repack stock entry consumes the bulk + packaging materials and
receives each finished SKU. Each SKU is valued by its own share of the bulk
(by litres) plus its own packaging cost.
"""

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import flt, nowdate

from paint_manufacture.paint_manufacture.production_utils import (
	apply_sku_rates,
	get_packaging_warehouse,
	get_stock_qty,
	make_packaging_batches,
	validate_packaging_stock,
)


class PMFillingOrder(Document):
	def validate(self):
		if not self.posting_date:
			self.posting_date = nowdate()
		if frappe.db.get_value("Item", self.bulk_item, "has_batch_no") and not self.bulk_batch:
			frappe.throw(_("Bulk Batch is required — {0} is batch-tracked.").format(self.bulk_item))
		if self.bulk_batch and frappe.db.get_value("Batch", self.bulk_batch, "item") != self.bulk_item:
			frappe.throw(_("Batch {0} is not a batch of {1}.").format(self.bulk_batch, self.bulk_item))

		total = 0.0
		for row in self.packaging_items:
			row.base_qty_used = flt(row.container_size_litres) * flt(row.packed_qty)
			total += row.base_qty_used
		self.total_base_used = total

		if self.docstatus == 0:
			self.available_qty = get_stock_qty(self.bulk_item, self.source_warehouse, self.bulk_batch)

	def before_submit(self):
		available = get_stock_qty(self.bulk_item, self.source_warehouse, self.bulk_batch)
		if flt(self.total_base_used) <= 0:
			frappe.throw(_("Enter at least one packaging row with Units Packed."))
		if flt(self.total_base_used) > available + 1e-9:
			frappe.throw(
				_("Packing needs {0} of bulk but only {1} is available in {2}.").format(
					self.total_base_used, available, self.source_warehouse
				)
			)

	def on_submit(self):
		validate_packaging_stock(self.packaging_items, self.company, self.packaging_warehouse)
		make_packaging_batches(self.packaging_items, self.doctype, self.name)
		se_name = self._make_stock_entry()
		self.db_set("stock_entry", se_name)
		frappe.msgprint(
			_("Filling complete. Stock Entry {0} created.").format(
				frappe.utils.get_link_to_form("Stock Entry", se_name)
			),
			alert=True,
		)

	def on_cancel(self):
		if self.stock_entry:
			se = frappe.get_doc("Stock Entry", self.stock_entry)
			if se.docstatus == 1:
				se.flags.ignore_permissions = True
				se.cancel()

	def _make_stock_entry(self):
		se = frappe.new_doc("Stock Entry")
		se.stock_entry_type = "Repack"
		se.purpose = "Repack"
		se.company = self.company
		se.posting_date = self.posting_date
		se.set_posting_time = 1
		se.remarks = _("Filling Order {0}: {1} filled from bulk{2}").format(
			self.name,
			self.bulk_item,
			f" batch {self.bulk_batch}" if self.bulk_batch else "",
		)

		bulk_uom = frappe.db.get_value("Item", self.bulk_item, "stock_uom")
		bulk_row = se.append(
			"items",
			{
				"item_code": self.bulk_item,
				"qty": flt(self.total_base_used),
				"uom": bulk_uom,
				"stock_uom": bulk_uom,
				"conversion_factor": 1,
				"s_warehouse": self.source_warehouse,
				"batch_no": self.bulk_batch,
				"use_serial_batch_fields": 1 if self.bulk_batch else 0,
			},
		)

		groups = []
		for row in self.packaging_items:
			if not flt(row.packed_qty):
				continue
			pkg_row = None
			if row.packaging_material:
				pkg_uom = row.packaging_uom or frappe.db.get_value("Item", row.packaging_material, "stock_uom")
				pkg_row = se.append(
					"items",
					{
						"item_code": row.packaging_material,
						"qty": flt(row.packaging_qty) or flt(row.packed_qty),
						"uom": pkg_uom,
						"stock_uom": pkg_uom,
						"conversion_factor": 1,
						"s_warehouse": get_packaging_warehouse(row, self.company, self.packaging_warehouse),
					},
				)
			fg_uom = row.uom or frappe.db.get_value("Item", row.finished_item, "stock_uom")
			fg_row = {
				"item_code": row.finished_item,
				"qty": flt(row.packed_qty),
				"uom": fg_uom,
				"stock_uom": fg_uom,
				"conversion_factor": 1,
				"t_warehouse": row.target_warehouse or self.fg_warehouse,
				"batch_no": row.batch_no,
				"use_serial_batch_fields": 1 if row.batch_no else 0,
				"is_finished_item": 1,
			}
			if row.description:
				fg_row["description"] = row.description
			groups.append((se.append("items", fg_row), pkg_row, row.base_qty_used))

		se.flags.ignore_permissions = True
		se.save()  # first save: ERPNext fills outgoing rates from the ledger
		apply_sku_rates(se, [bulk_row], groups)
		se.save()
		se.submit()
		return se.name
