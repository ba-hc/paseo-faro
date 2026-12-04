import test from "node:test";
import assert from "node:assert/strict";
import { reportTitle, sumRows } from "../src/reports.js";
import { displayName } from "../src/profile.js";
import { listOrders } from "../src/orders.js";

test("titles and totals", () => {
  assert.equal(reportTitle({ period: "May" }), "May report");
  assert.equal(sumRows([{ amount: 2 }, { amount: 3 }]), 5);
});

test("profile and orders", async () => {
  assert.equal(displayName({ name: "Ada" }), "Ada");
  const rows = await listOrders({ all: async () => [{ id: 1 }] });
  assert.deepEqual(rows, [{ id: 1 }]);
});
