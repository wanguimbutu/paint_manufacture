/**
 * Paint Manufacture – Work Order extensions
 *
 * Two-stage paint production flow:
 *   Stage 1 — Complete Base Production  (BOM materials → base into WIP)
 *   Stage 2 — Complete Paint Production (base from WIP + packaging → finished SKUs)
 */

const PM_MODULE = "paint_manufacture.paint_manufacture.overrides.work_order";

frappe.ui.form.on("Work Order", {
	setup(frm) {
		// Additional Materials: show only batches with stock in the chosen warehouse
		// (e.g. leftover bulk in WIP / Quarantine for blending).
		frm.set_query("batch_no", "pm_additional_materials", (doc, cdt, cdn) => {
			const row = locals[cdt][cdn];
			return {
				query: "erpnext.controllers.queries.get_batch_no",
				filters: { item_code: row.item_code, warehouse: row.source_warehouse },
			};
		});
	},

	refresh(frm) {
		if (frm.doc.pm_is_paint_order) {
			frm.trigger("pm_set_buttons");
			frm.trigger("pm_sync_produced_qty");
			frm.trigger("pm_sync_base_batch");
		}
	},

	pm_is_paint_order(frm) {
		if (frm.doc.pm_is_paint_order) {
			frm.set_value("skip_transfer", 1);
			frm.trigger("pm_sync_produced_qty");
		}
		frm.trigger("pm_set_buttons");
	},

	qty(frm) {
		if (frm.doc.pm_is_paint_order) {
			frm.trigger("pm_sync_produced_qty");
		}
	},

	pm_sync_produced_qty(frm) {
		if (!frm.doc.pm_produced_base_qty) {
			frm.set_value("pm_produced_base_qty", frm.doc.qty);
		}
	},

	pm_sync_base_batch(frm) {
		if (frm.doc.pm_base_batch_no || frm.doc.docstatus !== 1) return;
		frappe.db.get_value(
			"Batch",
			{ reference_doctype: "Work Order", reference_name: frm.doc.name, item: frm.doc.production_item },
			"name",
			(r) => {
				if (r && r.name) {
					frm.set_value("pm_base_batch_no", r.name);
				}
			}
		);
	},

	pm_produced_base_qty(frm) {
		frm.trigger("pm_recalculate_remaining");
	},

	pm_quality_inspection_template(frm) {
		if (!frm.doc.pm_quality_inspection_template || frm.doc.__islocal) return;
		frappe.confirm(
			__("Load parameters from the selected template? This will replace current readings."),
			() => {
				frappe.call({
					method: PM_MODULE + ".pm_load_quality_template",
					args: {
						work_order: frm.doc.name,
						template: frm.doc.pm_quality_inspection_template,
					},
					callback() { frm.reload_doc(); },
				});
			}
		);
	},

	pm_recalculate_remaining(frm) {
		const used = (frm.doc.pm_packaging_items || []).reduce(
			(sum, r) => sum + flt(r.base_qty_used), 0
		);
		// Blended bulk fills part of the containers, so less new base is drawn.
		const blended = (frm.doc.pm_additional_materials || [])
			.filter((r) => r.is_blended_bulk)
			.reduce((sum, r) => sum + flt(r.qty) * (flt(r.conversion_factor) || 1), 0);
		const base_used = Math.max(used - blended, 0);
		frm.set_value("pm_total_base_used", base_used);
		frm.set_value("pm_remaining_base_qty", flt(frm.doc.pm_produced_base_qty) - base_used);
	},

	pm_set_buttons(frm) {
		if (!frm.doc.pm_is_paint_order) return;
		if (frm.doc.docstatus !== 1) return;

		// Remove native ERPNext manufacture buttons — paint orders have their own flow.
		frm.remove_custom_button(__("Finish"));
		frm.remove_custom_button(__("Material Consumption"));
		frm.remove_custom_button(__("Start"));
		frm.remove_custom_button(__("Create Pick List"));

		const status = frm.doc.status;
		const baseComplete = !!frm.doc.pm_base_stock_entry;
		const paintComplete = !!frm.doc.pm_paint_stock_entry;

		// ── Not Started ────────────────────────────────────────────────
		if (status === "Not Started") {
			frm.dashboard.add_comment(
				__("Submit the Work Order, then click Start Production to begin the paint production process."),
				"blue", true
			);
			frm.add_custom_button(__("Start Production"), () => {
				frappe.call({
					method: PM_MODULE + ".pm_start_production",
					args: { work_order: frm.doc.name },
					freeze: true,
					freeze_message: __("Starting production…"),
					callback(r) { if (!r.exc) frm.reload_doc(); },
				});
			}, __("Paint Actions")).addClass("btn-primary");
		}

		// ── In Process: Stage 1 pending ────────────────────────────────
		if (status === "In Process" && !baseComplete) {
			frm.dashboard.add_comment(
				__("Enter the Produced Base Qty, then click Complete Base Production. The base will be received into the WIP warehouse before packaging begins."),
				"blue", true
			);

			frm.add_custom_button(__("Complete Base Production"), () => {
				frappe.confirm(
					__("Create a Manufacture Stock Entry for the base paint batch? Raw materials will be consumed and the base will be received into the WIP warehouse."),
					() => {
						frappe.call({
							method: PM_MODULE + ".pm_complete_base_production",
							args: { work_order: frm.doc.name },
							freeze: true,
							freeze_message: __("Creating Base Stock Entry…"),
							callback(r) { if (!r.exc) frm.reload_doc(); },
						});
					}
				);
			}, __("Paint Actions")).addClass("btn-primary");

			frm.add_custom_button(__("Write Off Failed Batch"), () => {
				frappe.confirm(
					__("The batch could not be saved? This opens a Production Loss pre-filled with the BOM raw materials. Adjust the quantities actually used, pick a reason, and submit to write them off and close this Work Order."),
					() => pm_open_loss(frm, "Failed Batch (Mixing)")
				);
			}, __("Paint Actions"));
		}

		// ── In Process: Stage 2 pending ────────────────────────────────
		if (status === "In Process" && baseComplete && !paintComplete) {
			frm.dashboard.add_comment(
				__("Base production complete. Fill in Additional Materials and Packaging Items, then click Complete Paint Production."),
				"green", true
			);

			// Frappe keeps submitted-doc fields locked after a reload_doc().
			// Explicitly mark the Stage-2 input fields as editable so the user
			// can fill them in without needing to click "Edit" on the form.
			[
				"pm_produced_base_qty", "pm_base_batch_no",
				"pm_additional_materials", "pm_packaging_items",
				"pm_quality_inspection_template", "pm_quality_readings",
			].forEach(f => frm.set_df_property(f, "read_only", 0));
			frm.refresh_fields([
				"pm_produced_base_qty", "pm_base_batch_no",
				"pm_additional_materials", "pm_packaging_items",
				"pm_quality_inspection_template", "pm_quality_readings",
			]);

			frm.add_custom_button(__("Complete Paint Production"), () => {
				frappe.confirm(
					__("Create a Manufacture Stock Entry for all packaging materials and finished goods?"),
					() => {
						frappe.call({
							method: PM_MODULE + ".pm_complete_production",
							args: { work_order: frm.doc.name },
							freeze: true,
							freeze_message: __("Creating Paint Stock Entry…"),
							callback(r) { if (!r.exc) frm.reload_doc(); },
						});
					}
				);
			}, __("Paint Actions")).addClass("btn-primary");
		}

		// ── Bulk on hand: losses, quarantine, filling ──────────────────
		if (baseComplete) {
			pm_bulk_actions(frm);
		}

		frm.add_custom_button(
			__("Production Losses"),
			() => frappe.set_route("List", "PM Production Loss", { work_order: frm.doc.name }),
			__("Paint Actions")
		);

		// ── View shortcuts ─────────────────────────────────────────────
		if (frm.doc.pm_base_stock_entry) {
			frm.add_custom_button(
				__("View Base Stock Entry"),
				() => frappe.set_route("Form", "Stock Entry", frm.doc.pm_base_stock_entry),
				__("Paint Actions")
			);
		}

		if (frm.doc.pm_quality_inspection) {
			frm.add_custom_button(
				__("View Quality Inspection"),
				() => frappe.set_route("Form", "Quality Inspection", frm.doc.pm_quality_inspection),
				__("Paint Actions")
			);
		}

		if (frm.doc.pm_paint_stock_entry) {
			frm.add_custom_button(
				__("View Paint Stock Entry"),
				() => frappe.set_route("Form", "Stock Entry", frm.doc.pm_paint_stock_entry),
				__("Paint Actions")
			);
		}
	},
});

// ----------------------------------------------------------------
// PM Packaging Item – live recalc
// ----------------------------------------------------------------

frappe.ui.form.on("PM Packaging Item", {
	packed_qty(frm, cdt, cdn) { _pm_update_base_used(frm, cdt, cdn); },
	container_size_litres(frm, cdt, cdn) { _pm_update_base_used(frm, cdt, cdn); },
});

function _pm_update_base_used(frm, cdt, cdn) {
	const row = locals[cdt][cdn];
	frappe.model.set_value(cdt, cdn, "base_qty_used",
		flt(row.container_size_litres) * flt(row.packed_qty));
	frm.trigger("pm_recalculate_remaining");
}

// ----------------------------------------------------------------
// PM Additional Material – default source warehouse
// ----------------------------------------------------------------

frappe.ui.form.on("PM Additional Material", {
	item_code(frm, cdt, cdn) {
		const row = locals[cdt][cdn];
		if (!row.source_warehouse && frm.doc.source_warehouse) {
			frappe.model.set_value(cdt, cdn, "source_warehouse", frm.doc.source_warehouse);
		}
	},
	qty(frm) { frm.trigger("pm_recalculate_remaining"); },
	is_blended_bulk(frm) { frm.trigger("pm_recalculate_remaining"); },
	pm_additional_materials_remove(frm) { frm.trigger("pm_recalculate_remaining"); },
});

// ----------------------------------------------------------------
// Losses, quarantine and filling from existing bulk
// ----------------------------------------------------------------

function pm_open_loss(frm, loss_type, warehouse) {
	frappe.model.open_mapped_doc({
		method: PM_MODULE + ".make_production_loss",
		frm: frm,
		args: { loss_type: loss_type, warehouse: warehouse || null },
	});
}

function pm_bulk_actions(frm) {
	frappe.call({
		method: PM_MODULE + ".pm_get_bulk_balance",
		args: { work_order: frm.doc.name },
		callback(r) {
			const info = r.message || {};
			const balances = info.balances || [];
			if (!balances.length) return;

			const parts = balances.map((b) =>
				`${b.is_quarantine ? __("Quarantine") : __("WIP")} (${b.warehouse}): <b>${format_number(b.qty)} ${info.uom || ""}</b>`
			);
			frm.dashboard.add_comment(
				__("Bulk on hand{0}: {1}", [info.batch ? ` — ${__("batch")} ${info.batch}` : "", parts.join(" · ")]),
				"yellow", true
			);

			const pick_warehouse = (title, action) => {
				if (balances.length === 1) return action(balances[0].warehouse);
				const d = new frappe.ui.Dialog({
					title: title,
					fields: [{
						fieldname: "warehouse", fieldtype: "Select", label: __("From"), reqd: 1,
						options: balances.map((b) => b.warehouse), default: balances[0].warehouse,
					}],
					primary_action_label: __("Continue"),
					primary_action(v) { d.hide(); action(v.warehouse); },
				});
				d.show();
			};

			frm.add_custom_button(__("Write Off Bulk"), () =>
				pick_warehouse(__("Write Off Bulk"), (wh) => pm_open_loss(frm, "Bulk Write-off", wh)),
				__("Paint Actions"));

			frm.add_custom_button(__("Fill Tins From Bulk"), () =>
				pick_warehouse(__("Fill Tins From Bulk"), (wh) =>
					frappe.model.open_mapped_doc({
						method: PM_MODULE + ".make_filling_order",
						frm: frm,
						args: { warehouse: wh },
					})
				),
				__("Paint Actions"));

			const wip = balances.find((b) => !b.is_quarantine);
			if (wip && info.quarantine_warehouse) {
				frm.add_custom_button(__("Move Bulk to Quarantine"), () => {
					const d = new frappe.ui.Dialog({
						title: __("Move Bulk to Quarantine"),
						fields: [
							{ fieldname: "qty", fieldtype: "Float", label: __("Qty ({0})", [info.uom || ""]), reqd: 1, default: wip.qty,
							  description: __("{0} available in {1}", [format_number(wip.qty), wip.warehouse]) },
							{ fieldname: "remarks", fieldtype: "Small Text", label: __("Why is it off-spec?") },
						],
						primary_action_label: __("Move"),
						primary_action(v) {
							d.hide();
							frappe.call({
								method: PM_MODULE + ".pm_move_bulk_to_quarantine",
								args: { work_order: frm.doc.name, qty: v.qty, remarks: v.remarks },
								freeze: true,
								callback(r) { if (!r.exc) frm.reload_doc(); },
							});
						},
					});
					d.show();
				}, __("Paint Actions"));
			}
		},
	});
}

// ----------------------------------------------------------------
// PM Quality Reading – auto-set Accepted / Rejected
// ----------------------------------------------------------------

frappe.ui.form.on("PM Quality Reading", {
	reading_value(frm, cdt, cdn) {
		const row = locals[cdt][cdn];
		const val = parseFloat(row.reading_value);
		if (isNaN(val)) return;
		const both_zero = flt(row.min_value) === 0 && flt(row.max_value) === 0;
		const in_range = val >= flt(row.min_value) && val <= flt(row.max_value);
		frappe.model.set_value(cdt, cdn, "status", both_zero || in_range ? "Accepted" : "Rejected");
	},
});
