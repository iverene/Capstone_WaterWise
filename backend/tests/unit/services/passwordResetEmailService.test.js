import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";

const sentEmails = [];
mock.module("@getbrevo/brevo", {
  namedExports: {
    BrevoClient: class {
      constructor({ apiKey }) {
        this.apiKey = apiKey;
        this.transactionalEmails = {
          sendTransacEmail: async (payload) => {
            sentEmails.push(payload);
            return { messageId: "test" };
          },
        };
      }
    },
  },
});

const email = await import("../../../services/passwordResetEmailService.js");

const TEMPLATE_ENVS = [
  "BREVO_TEMPLATE_PASSWORD_RESET",
  "BREVO_TEMPLATE_PASSWORD_CHANGE",
  "BREVO_TEMPLATE_ADMIN_LOGIN",
  "BREVO_TEMPLATE_STAFF_ACTION",
  "BREVO_TEMPLATE_CONSUMER_PASSWORD",
  "BREVO_TEMPLATE_EMAIL_CHANGE",
];

beforeEach(() => {
  sentEmails.length = 0;
  process.env.BREVO_API_KEY = "test-key";
  process.env.BREVO_FROM_EMAIL = "noreply@waterwise.test";
  process.env.BREVO_FROM_NAME = "WaterWise Test";
  TEMPLATE_ENVS.forEach((k) => delete process.env[k]);
});
afterEach(() => {
  process.env.BREVO_API_KEY = "";
});

describe("mail configuration", () => {
  it("refuses to send when Brevo is not configured", async () => {
    process.env.BREVO_API_KEY = "";
    await assert.rejects(email.sendAdminLoginOtp({ email: "a@b.co", otp: "123456" }), {
      statusCode: 500,
      message: /not configured/,
    });
  });
});

describe("sendPasswordResetOtp", () => {
  it("renders the local reset template with the code and an escaped username", async () => {
    await email.sendPasswordResetOtp({ email: "user@example.com", otp: "482913", username: "<b>Juan</b>" });
    const [msg] = sentEmails;
    assert.deepEqual(msg.to, [{ email: "user@example.com" }]);
    assert.deepEqual(msg.sender, { email: "noreply@waterwise.test", name: "WaterWise Test" });
    assert.equal(msg.subject, "Your WaterWise reset code is 482913");
    assert.match(msg.htmlContent, /482913/);
    assert.match(msg.htmlContent, /&lt;b&gt;Juan&lt;\/b&gt;/);
    assert.doesNotMatch(msg.htmlContent, /<b>Juan<\/b>/);
    assert.doesNotMatch(msg.htmlContent, /{{\s*\w+\s*}}/, "no unrendered placeholders");
    assert.match(msg.textContent, /expires in 5 minutes/);
  });

  it("uses the password-change wording for purpose=change", async () => {
    await email.sendPasswordResetOtp({ email: "u@e.co", otp: "111222", purpose: "change" });
    assert.equal(sentEmails[0].subject, "Your WaterWise password change code is 111222");
    assert.match(sentEmails[0].htmlContent, /Your password change code/);
  });

  it("uses the hosted Brevo template when its id is configured", async () => {
    process.env.BREVO_TEMPLATE_PASSWORD_RESET = "12";
    await email.sendPasswordResetOtp({ email: "u@e.co", otp: "999000", username: "Ana" });
    const [msg] = sentEmails;
    assert.equal(msg.templateId, 12);
    assert.equal(msg.params.otp_code, "999000");
    assert.equal(msg.params.username, "Ana");
    assert.equal(msg.htmlContent, undefined);
  });

  it("falls back to the reset template for a password change when no change template exists", async () => {
    process.env.BREVO_TEMPLATE_PASSWORD_RESET = "12";
    await email.sendPasswordResetOtp({ email: "u@e.co", otp: "1", purpose: "change" });
    assert.equal(sentEmails[0].templateId, 12);
    assert.equal(sentEmails[0].params.eyebrow, "Password Change");
  });

  it("ignores an invalid template id", async () => {
    process.env.BREVO_TEMPLATE_PASSWORD_RESET = "abc";
    await email.sendPasswordResetOtp({ email: "u@e.co", otp: "1" });
    assert.equal(sentEmails[0].templateId, undefined);
  });
});

describe("other OTP emails", () => {
  it("sends an admin login code that escapes the username", async () => {
    await email.sendAdminLoginOtp({ email: "admin@e.co", otp: "246810", username: `"admin"&` });
    assert.equal(sentEmails[0].subject, "Your WaterWise admin sign-in code is 246810");
    assert.match(sentEmails[0].htmlContent, /&quot;admin&quot;&amp;/);
  });

  it("sends a staff action code and strips markup from the action label", async () => {
    await email.sendStaffActionOtp({ email: "s@e.co", otp: "1357", actionLabel: "create <script>x</script>" });
    assert.doesNotMatch(sentEmails[0].htmlContent, /<script>/);
    assert.match(sentEmails[0].subject, /staff action code is 1357/);
  });

  it("names the resident in a consumer password change code (both branches)", async () => {
    await email.sendConsumerPasswordChangeOtp({ email: "a@e.co", otp: "1", consumerName: "Maria <Cruz>" });
    assert.match(sentEmails[0].htmlContent, /Maria &lt;Cruz&gt;/);

    process.env.BREVO_TEMPLATE_CONSUMER_PASSWORD = "4";
    await email.sendConsumerPasswordChangeOtp({ email: "a@e.co", otp: "2", consumerName: "Maria <Cruz>" });
    assert.equal(sentEmails[1].templateId, 4);
    assert.match(sentEmails[1].params.intro, /Maria &lt;Cruz&gt;/);
  });

  it("sends an email-change code rendered from the local template", async () => {
    await email.sendConsumerEmailChangeOtp({ email: "c@e.co", otp: "8080" });
    assert.equal(sentEmails[0].subject, "Your WaterWise email change code is 8080");
    assert.match(sentEmails[0].htmlContent, /Verify your email change/);
    assert.doesNotMatch(sentEmails[0].htmlContent, /{{\s*(params\.)?\w+\s*}}/);
  });
});
