// @ts-nocheck
// No SMTP connection or vendor credentials: exercise real mail wrappers with fake transport.
import test from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";

const confidential = "https://example.invalid/reset?token=DO-NOT-LOG-THIS";
const originalLoad = Module._load;
let sent = [];
let fail = false;
const transport = {
  sendMail: async options => {
    sent.push(options);
    if (fail) throw new Error(confidential);
    return { response: confidential };
  },
};
const defaultExport = value => ({ __esModule: true, default: value });
let mailer, notifications;
Module._load = function (request, parent, ...rest) {
  if (request === "nodemailer") return defaultExport({ createTransport: () => transport });
  if (request === "dotenv") return defaultExport({ config() {} });
  if (request === "../services") return { nodemailerService: mailer };
  if (request.endsWith("/shared/utilities")) return {
    errorUtilities: { withServiceErrorHandling: fn => fn, createError: (message, statusCode) => ({ message, statusCode }) },
    responseUtilities: { handleServicesResponse: (statusCode, message, data) => ({ statusCode, message, data }) },
  };
  if (request.endsWith("/constants/enums")) return {
    SendgridListTypes: {}, SendgridListName: { FOUNDERS_LIST: "founders", CONTRIBUTORS: "contributors", BETA_TESTERS: "beta", UPDATES: "updates" },
  };
  if (request.endsWith("/sendgridConfig") || request.endsWith("/userNotification.repositories") ||
      request.endsWith("/renderEmailTemplate") || request.endsWith("/statusCodes.responses")) return defaultExport({});
  return originalLoad.call(this, request, parent, ...rest);
};
try {
  mailer = require("./nodemailerService.ts").default;
  notifications = require("./sendgridServices.ts").default;
} finally {
  Module._load = originalLoad;
}

test("B06: reset link and confirmation preserve delivery but omit SMTP response payload", async () => {
  sent = []; fail = false;
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => logs.push(args);
  try {
    const result = await notifications.sendgridSendPasswordResetLinkService("test@example.invalid", confidential, "Test");
    const confirmation = await notifications.sendgridSendPasswordResetConfirmationService("test@example.invalid", "Test");
    assert.equal(result.statusCode, 200);
    assert.equal(confirmation.statusCode, 200);
    assert.equal(result.data, undefined);
    assert.equal(confirmation.data, undefined);
    assert.equal(sent.length, 2);
    assert.ok(sent[0].html.includes(confidential));
    assert.ok(!JSON.stringify(logs).includes(confidential));
  } finally { console.log = originalLog; }
});

test("B06: sensitive SMTP failure is sanitized; unrelated mail response contract stays intact", async () => {
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args);
  try {
    fail = true;
    await assert.rejects(notifications.sendgridSendPasswordResetLinkService("test@example.invalid", confidential, "Test"), error => error.statusCode === 500 && !error.message.includes(confidential));
    await assert.rejects(notifications.sendgridSendPasswordResetConfirmationService("test@example.invalid", "Test"), error => error.statusCode === 500 && !error.message.includes(confidential));
    assert.equal(errors.length, 2);
    assert.ok(!JSON.stringify(errors).includes(confidential));
    fail = false;
    const other = await mailer.sendEmailService({ to: "test@example.invalid", subject: "Other", text: "Other" });
    assert.equal(other.data, confidential);
  } finally { console.error = originalError; }
});
