"""
Shared helpers for paint production: packaging batches, per-SKU valuation on
multi-SKU stock entries, and bulk stock lookups.

Used by the Work Order override, PM Filling Order and PM Production Loss.
"""

import frappe
from frappe import _
from frappe.utils import flt, getdate, nowdate


def make_packaging_batches(rows, reference_doctype, reference_name):
	"""
	For each packaged SKU row that is batch-tracked and has a Description (the
	colour produced), create a Batch named "<colour>-<pack size>L-<reference>-<DD-MM-YYYY>"
	and set it on the row. Rows that already have a Batch No keep it. Batch
	names are unique, so a repeat within the same reference/day gets -2, -3….
	"""
	for row in rows or []:
		desc = (row.get("description") or "").strip()
		if not desc or row.get("batch_no") or not row.get("finished_item"):
			continue
		if not frappe.db.get_value("Item", row.finished_item, "has_batch_no"):
			continue

		# e.g. "Sky Blue-4L-MFG-WO-2026-00012-01-12-2026" (British DD-MM-YYYY)
		prod_date = getdate(nowdate()).strftime("%d-%m-%Y")
		size = flt(row.get("container_size_litres"))
		pack = f"-{size:g}L" if size else ""
		base_id = f"{desc}{pack}-{reference_name}-{prod_date}"
		batch_id, n = base_id, 1
		while frappe.db.exists("Batch", batch_id):
			n += 1
			batch_id = f"{base_id}-{n}"

		batch = frappe.get_doc(
			{
				"doctype": "Batch",
				"batch_id": batch_id,
				"item": row.finished_item,
				"description": desc,
				"manufacturing_date": nowdate(),
				"reference_doctype": reference_doctype,
				"reference_name": reference_name,
			}
		)
		batch.flags.ignore_permissions = True
		batch.insert()

		row.batch_no = batch.name
		if not row.is_new():
			row.db_set("batch_no", batch.name)


def apply_sku_rates(se, bulk_rows, sku_groups):
	"""
	Value each finished SKU on a multi-SKU stock entry by what actually went
	into it, instead of ERPNext's default "same rate per unit for every SKU":

	    SKU cost = (bulk cost × this SKU's litres / total litres) + its own packaging cost

	`se` must already be saved once so outgoing rows carry their stock-ledger
	rates. `bulk_rows` are the outgoing bulk/base rows (plus any blended
	materials) whose cost is shared by litres. `sku_groups` is a list of
	(fg_row, packaging_row_or_None, litres).
	"""
	bulk_cost = sum(flt(r.basic_rate) * flt(r.transfer_qty) for r in bulk_rows)
	total_litres = sum(flt(g[2]) for g in sku_groups)

	for fg_row, pkg_row, litres in sku_groups:
		share = bulk_cost * flt(litres) / total_litres if total_litres else 0
		pkg_cost = flt(pkg_row.basic_rate) * flt(pkg_row.transfer_qty) if pkg_row else 0
		qty = flt(fg_row.transfer_qty) or flt(fg_row.qty)
		if not qty:
			continue
		fg_row.set_basic_rate_manually = 1
		fg_row.basic_rate = (share + pkg_cost) / qty


def get_stock_qty(item_code, warehouse, batch_no=None):
	"""Current qty of an item (optionally one batch) in a warehouse."""
	if not (item_code and warehouse):
		return 0.0
	if batch_no:
		from erpnext.stock.doctype.batch.batch import get_batch_qty

		return flt(get_batch_qty(batch_no=batch_no, warehouse=warehouse, item_code=item_code))
	return flt(frappe.db.get_value("Bin", {"item_code": item_code, "warehouse": warehouse}, "actual_qty"))


def get_estimated_rate(item_code, warehouse):
	"""Warehouse-level valuation rate — used as a draft estimate only."""
	return flt(
		frappe.db.get_value("Bin", {"item_code": item_code, "warehouse": warehouse}, "valuation_rate")
	)


def get_production_settings():
	return frappe.get_cached_doc("PM Production Settings")


def validate_company_link(doctype, name, company, label):
	if name and frappe.db.get_value(doctype, name, "company") != company:
		frappe.throw(_("{0} {1} does not belong to company {2}.").format(label, frappe.bold(name), company))
