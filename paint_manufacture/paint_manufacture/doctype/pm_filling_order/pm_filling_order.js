// Copyright (c) 2026, Soria Systems and contributors
// For license information, please see license.txt

frappe.ui.form.on("PM Filling Order", {
	setup(frm) {
		frm.set_query("bulk_batch", () => ({
			query: "erpnext.controllers.queries.get_batch_no",
			filters: { item_code: frm.doc.bulk_item, warehouse: frm.doc.source_warehouse },
		}));
		["source_warehouse", "fg_warehouse", "packaging_warehouse"].forEach((f) =>
			frm.set_query(f, () => ({ filters: { company: frm.doc.company, is_group: 0 } }))
		);
	},

	refresh(frm) {
		if (frm.doc.stock_entry) {
			frm.add_custom_button(__("View Stock Entry"), () =>
				frappe.set_route("Form", "Stock Entry", frm.doc.stock_entry)
			);
		}
		if (frm.doc.docstatus === 0) frm.trigger("refresh_available");
	},

	bulk_item(frm) { frm.set_value("bulk_batch", ""); frm.trigger("refresh_available"); },
	bulk_batch(frm) { frm.trigger("refresh_available"); },
	source_warehouse(frm) { frm.trigger("refresh_available"); },

	refresh_available(frm) {
		if (!frm.doc.bulk_item || !frm.doc.source_warehouse) return;
		frappe.call({
			method: "paint_manufacture.paint_manufacture.overrides.work_order.pm_get_stock_qty",
			args: {
				item_code: frm.doc.bulk_item,
				warehouse: frm.doc.source_warehouse,
				batch_no: frm.doc.bulk_batch || null,
			},
			callback(r) {
				if (r.message !== undefined && flt(r.message) !== flt(frm.doc.available_qty)) {
					frm.set_value("available_qty", r.message);
				}
			},
		});
	},

	recalc_total(frm) {
		const total = (frm.doc.packaging_items || []).reduce((s, r) => s + flt(r.base_qty_used), 0);
		frm.set_value("total_base_used", total);
		if (frm.doc.available_qty && total > flt(frm.doc.available_qty)) {
			frappe.show_alert({
				message: __("Packing {0} but only {1} bulk available", [total, frm.doc.available_qty]),
				indicator: "orange",
			});
		}
	},
});

frappe.ui.form.on("PM Packaging Item", {
	packed_qty(frm, cdt, cdn) { pm_fill_update_row(frm, cdt, cdn); },
	container_size_litres(frm, cdt, cdn) { pm_fill_update_row(frm, cdt, cdn); },
	packaging_items_remove(frm) { frm.trigger("recalc_total"); },
});

function pm_fill_update_row(frm, cdt, cdn) {
	if (frm.doctype !== "PM Filling Order") return;
	const row = locals[cdt][cdn];
	frappe.model.set_value(cdt, cdn, "base_qty_used", flt(row.container_size_litres) * flt(row.packed_qty));
	frm.trigger("recalc_total");
}
