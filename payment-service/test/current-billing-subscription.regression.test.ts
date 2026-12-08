// @ts-nocheck
import assert from "node:assert/strict";
import { test } from "node:test";
import Module from "node:module";
import { Op } from "sequelize";

const records: any[] = [];
const statuses = { ACTIVE: "active", CANCELLING: "cancelling", CANCELLED: "cancelled", EXPIRED: "expired" };
const model = {
  findOne: async ({ where, order }: any) => {
    const rows = records.filter(row => Object.entries(where).every(([key, value]: any) => {
      if (value && typeof value === "object") {
        if (Op.lte in value) return row[key] != null && row[key] <= value[Op.lte];
        if (Op.gt in value) return row[key] != null && row[key] > value[Op.gt];
      }
      return row[key] === value;
    }));
    if (order) rows.sort((a,b) => b.endDate - a.endDate || a.id.localeCompare(b.id));
    return rows[0] ?? null;
  },
};
const original = (Module as any)._load;
(Module as any)._load = function(request, parent, isMain) {
  if (request.endsWith("/subscriptions/userSubscriptions")) return { __esModule: true, default: model, SubscriptionStatus: statuses };
  if (request.endsWith("/shared/utilities")) return { errorUtilities: { createError: (message) => new Error(message) } };
  return original.apply(this, arguments);
};
let repo: any;
try {
  repo = require("../src/repositories/userSubscirptionRepositories/userSubscription.repositories").default;
} finally {
  (Module as any)._load = original;
}
const now = new Date("2026-12-08T12:00:00Z");
const base = { id: "a", userId: "learner", status: "cancelling", startDate: new Date("2026-12-01"), endDate: new Date("2027-01-01") };
test("current cancelling subscription is returned unchanged and scoped to learner", async () => {
  records.splice(0, records.length, {...base, userId:"other", id:"other"}, {...base});
  assert.deepEqual(await repo.getCurrentForBilling("learner", now), base);
  assert.equal(await repo.getCurrentForBilling("unknown", now), null);
});
test("cancelling subscription is excluded at end date, before start, or with missing end", async () => {
  for (const row of [{...base,endDate:now}, {...base,endDate:new Date("2026-12-07")}, {...base,startDate:new Date("2026-12-09")}, {...base,endDate:null}]) {
    records.splice(0, records.length, row);
    assert.equal(await repo.getCurrentForBilling("learner", now), null);
  }
});
test("cancelled and expired rows are not current; existing active selection is preserved", async () => {
  records.splice(0, records.length, {...base,status:"cancelled"}, {...base,status:"expired"});
  assert.equal(await repo.getCurrentForBilling("learner", now), null);
  const active = {...base,id:"active",status:"active",endDate:null};
  records.splice(0, records.length, {...base}, active);
  assert.deepEqual(await repo.getCurrentForBilling("learner", now), active);
});
test("both billing read services use the shared lookup", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  for (const name of ["transactionServices/transaction.services.ts","userSubscriptionServices/userSub.services.ts"]) {
    const source = fs.readFileSync(path.join(__dirname,"../src/services",name),"utf8");
    assert.match(source,/userSubscriptionRepositories\.getCurrentForBilling\(userId\)/);
  }
});
