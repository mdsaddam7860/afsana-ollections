import { vi } from "vitest";

/**
 * In-memory fake of the subset of the Stripe SDK the app uses. Each test
 * imports `stripeMock` to assert on calls or to simulate webhook events, and
 * calls `stripeMock.reset()` in beforeEach for isolation.
 */
class FakeStripe {
  paymentIntents = {
    create: vi.fn(async (params: any) => {
      const id = `pi_fake_${Math.random().toString(36).slice(2)}`;
      return { id, client_secret: `${id}_secret`, amount: params.amount, currency: params.currency };
    }),
    retrieve: vi.fn(async (id: string) => ({ id, client_secret: `${id}_secret` })),
  };

  refunds = {
    create: vi.fn(async (params: any) => ({ id: `re_fake_${Math.random().toString(36).slice(2)}`, ...params })),
  };

  webhooks = {
    // Tests construct a valid-looking event object directly and call the
    // controller with a body that this "verifies" as-is — signature checking
    // itself is exercised separately with an intentionally bad signature.
    constructEvent: vi.fn((rawBody: string, _sig: string, _secret: string) => {
      return JSON.parse(rawBody.toString());
    }),
  };

  reset() {
    this.paymentIntents.create.mockClear();
    this.paymentIntents.retrieve.mockClear();
    this.refunds.create.mockClear();
    this.webhooks.constructEvent.mockClear();
  }
}

export const stripeMock = new FakeStripe();

vi.mock("stripe", () => ({
  default: vi.fn().mockImplementation(() => stripeMock),
}));
