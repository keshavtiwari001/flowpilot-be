import { createMockBillingProvider } from "./mock.js";
import { createRazorpayBillingProvider } from "./razorpay.js";

export function createBillingProvider(config) {
  if (config.BILLING_PROVIDER === "razorpay") {
    return createRazorpayBillingProvider(config);
  }
  return createMockBillingProvider(config);
}
