import nodemailer from "nodemailer";

export function createEmailProvider(config) {
  const transporter = config.SMTP_URL ? nodemailer.createTransport(config.SMTP_URL) : null;

  async function sendEmail({ to, subject, text }) {
    if (!transporter) {
      if (config.NODE_ENV !== "test") {
        console.log(`[Email fallback] To: ${to} | Subject: ${subject}\n${text}`);
      }
      return { delivered: false, fallback: true };
    }

    const info = await transporter.sendMail({
      from: config.EMAIL_FROM,
      to,
      subject,
      text,
    });

    const previewUrl = nodemailer.getTestMessageUrl(info) || null;
    if (previewUrl && config.NODE_ENV !== "production") {
      console.log(`[Email preview] ${previewUrl}`);
    }

    return { delivered: true, messageId: info.messageId, previewUrl };
  }

  async function sendPasswordResetEmail(to, resetUrl) {
    return sendEmail({
      to,
      subject: "Reset your FlowPilot password",
      text: [
        "You requested a password reset for your FlowPilot account.",
        "",
        "Open the link below within 30 minutes to choose a new password:",
        resetUrl,
        "",
        "This link can only be used once. If you did not request this, you can ignore this email.",
      ].join("\n"),
    });
  }

  async function sendPaymentFailedEmail(to, graceUntil) {
    const deadline = graceUntil ? new Date(graceUntil).toISOString().slice(0, 10) : "3 days";
    return sendEmail({
      to,
      subject: "Action needed: FlowPilot payment failed",
      text: [
        "Your latest FlowPilot subscription payment could not be processed.",
        "",
        `Please update your billing plan by ${deadline} to keep paid features.`,
        "After the 3-day grace period, your account will move to the Free plan and excess websites will be paused (nothing is deleted).",
      ].join("\n"),
    });
  }

  async function sendAuditFailedEmail(to, websiteUrl, failReason) {
    return sendEmail({
      to,
      subject: `FlowPilot audit failed for ${websiteUrl}`,
      text: [
        `An automated audit for ${websiteUrl} failed.`,
        "",
        `Reason: ${failReason || "Unknown error"}`,
        "",
        "FlowPilot will continue checking your site on its next scheduled run.",
      ].join("\n"),
    });
  }

  return {
    sendEmail,
    sendPasswordResetEmail,
    sendPaymentFailedEmail,
    sendAuditFailedEmail,
  };
}
