// Copyright (c) 2026, Soria Systems and contributors
// For license information, please see license.txt

frappe.ui.form.on("PM Production Loss", {
	setup(frm) {
		frm.set_query("expense_account", () => ({
			filters: { company: frm.doc.company, is_group: 0, root_type: "Expense" },
		}));
		frm.set_query("cost_center", () => ({
			filters: { company: frm.doc.company, is_group: 0 },
		}));
		frm.set_query("loss_reason", () => ({ filters: { disabled: 0 } }));
		frm.set_query("warehouse", "items", () => ({
			filters: { company: frm.doc.company, is_group: 0 },
		}));
		frm.set_query("batch_no", "items", (doc, cdt, cdn) => {
			const row = locals[cdt][cdn];
			return {
				query: "erpnext.controllers.queries.get_batch_no",
				filters: { item_code: row.item_code, warehouse: row.warehouse },
			};
		});
	},

	refresh(frm) {
		if (frm.doc.stock_entry) {
			frm.add_custom_button(__("View Stock Entry"), () =>
				frappe.set_route("Form", "Stock Entry", frm.doc.stock_entry)
			);
		}
		if (frm.doc.work_order) {
			frm.add_custom_button(__("View Work Order"), () =>
				frappe.set_route("Form", "Work Order", frm.doc.work_order)
			);
		}
	},

	loss_type(frm) {
		if (frm.doc.loss_type !== "Failed Batch (Mixing)") {
			frm.set_value("close_work_order", 0);
		}
	},
});

frappe.ui.form.on("PM Production Loss Item", {
	qty(frm, cdt, cdn) {
		const row = locals[cdt][cdn];
		frappe.model.set_value(cdt, cdn, "amount", flt(row.qty) * flt(row.valuation_rate));
	},
});
