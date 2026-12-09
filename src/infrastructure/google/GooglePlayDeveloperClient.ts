import { Buffer } from 'node:buffer';
import { GoogleAuth, type JWTInput } from 'google-auth-library';
import { z } from 'zod';
import { ValidationError } from '../../domain/errors/index.js';
import type {
  StorePurchaseState,
  VerifiedStorePurchase,
  VerifiedStorePriceEvidence,
} from '../../domain/storePurchase.js';
import type {
  GooglePlayPurchaseVerifierPort,
  GoogleProviderCompletionInput,
} from '../../services/billing/MobileStorePurchaseService.js';

export interface GooglePlayDeveloperApiPort {
  getSubscriptionPurchase(purchaseToken: string): Promise<unknown>;
  getOneTimeProductPurchase(purchaseToken: string): Promise<unknown>;
  acknowledgeSubscription(purchaseToken: string, productId: string): Promise<void>;
  consumeProduct(purchaseToken: string, productId: string): Promise<void>;
  getOrder?(orderId: string): Promise<unknown>;
}

export interface GooglePlayDeveloperClientConfig {
  packageName: string;
  serviceAccountJsonBase64: string;
  timeoutMs: number;
}

export class GooglePlayDeveloperClient implements GooglePlayPurchaseVerifierPort {
  public constructor(
    private readonly api: GooglePlayDeveloperApiPort,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  public static fromServiceAccount(
    config: GooglePlayDeveloperClientConfig,
  ): GooglePlayDeveloperClient {
    const credentials = parseServiceAccountCredentials(config.serviceAccountJsonBase64);
    const auth = new GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/androidpublisher'],
    });
    const baseUrl = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(
      config.packageName,
    )}`;

    return new GooglePlayDeveloperClient({
      getSubscriptionPurchase: async (purchaseToken) =>
        requestData(
          auth,
          `${baseUrl}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`,
          'GET',
          config.timeoutMs,
        ),
      getOneTimeProductPurchase: async (purchaseToken) =>
        requestData(
          auth,
          `${baseUrl}/purchases/productsv2/tokens/${encodeURIComponent(purchaseToken)}`,
          'GET',
          config.timeoutMs,
        ),
      // Financial permission can be unavailable while purchase verification is
      // allowed. This bounded optional read must never prevent fulfillment.
      getOrder: (orderId) => requestData(auth, `${baseUrl}/orders/${encodeURIComponent(orderId)}`,
        'GET', Math.min(config.timeoutMs, STORE_ORDER_PRICE_TIMEOUT_MS), true),
      acknowledgeSubscription: async (purchaseToken, productId) => {
        await requestData(
          auth,
          `${baseUrl}/purchases/subscriptions/${encodeURIComponent(
            productId,
          )}/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`,
          'POST',
          config.timeoutMs,
        );
      },
      consumeProduct: async (purchaseToken, productId) => {
        await requestData(
          auth,
          `${baseUrl}/purchases/products/${encodeURIComponent(
            productId,
          )}/tokens/${encodeURIComponent(purchaseToken)}:consume`,
          'POST',
          config.timeoutMs,
        );
      },
    });
  }

  public async verifyPurchase(input: {
    purchaseToken: string;
  }): Promise<VerifiedStorePurchase> {
    try {
      const subscription = await this.api.getSubscriptionPurchase(input.purchaseToken);
      return this.withPriceEvidence(parseSubscriptionPurchase(subscription, input.purchaseToken, this.clock()), input.purchaseToken);
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw new ValidationError('Store purchase could not be verified');
      }
    }

    try {
      const oneTime = await this.api.getOneTimeProductPurchase(input.purchaseToken);
      return this.withPriceEvidence(parseOneTimePurchase(oneTime, input.purchaseToken, this.clock()), input.purchaseToken);
    } catch {
      throw new ValidationError('Store purchase could not be verified');
    }
  }

  private async withPriceEvidence(purchase: VerifiedStorePurchase, purchaseToken: string): Promise<VerifiedStorePurchase> {
    if (this.api.getOrder === undefined || purchase.transactionId === null || purchase.transactionId === purchaseToken) {
      console.warn('STORE_PRICE_EVIDENCE_UNAVAILABLE', { store: 'google' });
      return purchase;
    }
    try {
      const order = await boundedOrderRead(this.api.getOrder(purchase.transactionId));
      return { ...purchase, priceEvidence: parseGooglePriceEvidence(order, purchase, purchaseToken) };
    } catch {
      console.warn('STORE_PRICE_EVIDENCE_UNAVAILABLE', { store: 'google' });
      return purchase;
    }
  }

  public async completePurchase(input: GoogleProviderCompletionInput): Promise<void> {
    try {
      if (input.completion === 'acknowledge') {
        await this.api.acknowledgeSubscription(input.purchaseToken, input.productId);
      } else if (input.completion === 'consume') {
        await this.api.consumeProduct(input.purchaseToken, input.productId);
      }
    } catch {
      throw new ValidationError('Store purchase completion could not be confirmed');
    }
  }
}

const STORE_ORDER_PRICE_TIMEOUT_MS = 3_000;
const moneySchema = z.object({ currencyCode: z.literal('JPY'), units: z.string().regex(/^(0|[1-9][0-9]{0,14})$/u).default('0'),
  nanos: z.number().int().min(0).max(999_999_999).default(0) });
const orderPriceSchema = z.object({ orderId: z.string(), purchaseToken: z.string(), state: z.literal('PROCESSED'),
  lineItems: z.array(z.object({ productId: z.string() })).length(1), total: moneySchema,
  tax: moneySchema.optional(), developerRevenueInBuyerCurrency: moneySchema.optional() });

function parseGooglePriceEvidence(value: unknown, purchase: VerifiedStorePurchase, purchaseToken: string): VerifiedStorePriceEvidence {
  const order = orderPriceSchema.parse(value);
  if (order.orderId !== purchase.transactionId || order.purchaseToken !== purchaseToken || order.lineItems[0]!.productId !== purchase.productId) {
    throw new ValidationError('Store price evidence does not match the verified purchase');
  }
  const gross = moneyNanos(order.total); const tax = order.tax === undefined ? null : moneyNanos(order.tax);
  const revenue = order.developerRevenueInBuyerCurrency === undefined ? null : moneyNanos(order.developerRevenueInBuyerCurrency);
  if ((tax !== null && tax > gross) || (revenue !== null && revenue > gross)) throw new ValidationError('Store price evidence is inconsistent');
  return { source: 'google_order', currency: 'JPY', grossAmountNanos: gross.toString(), taxAmountNanos: tax?.toString() ?? null,
    developerRevenueNanos: revenue?.toString() ?? null, quantity: 1, offerDiscountType: null };
}
function moneyNanos(value: z.infer<typeof moneySchema>): bigint {
  return BigInt(value.units) * 1_000_000_000n + BigInt(value.nanos);
}
async function boundedOrderRead(request: Promise<unknown>): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([request, new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Store price lookup timed out')), STORE_ORDER_PRICE_TIMEOUT_MS);
  })]); } finally { if (timer !== undefined) clearTimeout(timer); }
}

const subscriptionPurchaseSchema = z.object({
  subscriptionState: z.string().min(1),
  latestOrderId: z.string().min(1).nullish(),
  linkedPurchaseToken: z.string().min(1).nullish(),
  acknowledgementState: z.string().min(1).nullish(),
  lineItems: z
    .array(
      z.object({
        productId: z.string().min(1),
        latestSuccessfulOrderId: z.string().min(1).nullish(),
        expiryTime: z.string().min(1).nullish(),
        deferredItemReplacement: z.object({ productId: z.string().min(1) }).nullish(),
        autoRenewingPlan: z
          .object({
            autoRenewEnabled: z.boolean().optional(),
          })
          .nullish(),
      }),
    )
    .min(1).max(20),
  externalAccountIdentifiers: z
    .object({
      obfuscatedExternalAccountId: z.string().min(1).optional(),
    })
    .nullish(),
  testPurchase: z.unknown().nullish(),
});

const oneTimePurchaseSchema = z.object({
  purchaseStateContext: z.object({ purchaseState: z.string().min(1) }),
  acknowledgementState: z.string().min(1).nullish(),
  purchaseCompletionTime: z.string().min(1).nullish(),
  orderId: z.string().min(1).nullish(),
  productLineItem: z
    .array(
      z.object({
        productId: z.string().min(1),
        productOfferDetails: z
          .object({
            quantity: z.number().int().positive().optional(),
            consumptionState: z.string().min(1).nullish(),
          })
          .nullish(),
      }),
    )
    .length(1),
  obfuscatedExternalAccountId: z.string().min(1).nullish(),
  testPurchaseContext: z.unknown().nullish(),
});

function parseSubscriptionPurchase(
  value: unknown,
  purchaseToken: string,
  observedAt: Date,
): VerifiedStorePurchase {
  const parsed = subscriptionPurchaseSchema.safeParse(value);
  if (!parsed.success) {
    throw new ValidationError('Store purchase could not be verified');
  }
  const item = selectCurrentSubscriptionItem(parsed.data.lineItems, observedAt);
  const state = googleSubscriptionState(parsed.data.subscriptionState);

  return {
    store: 'google',
    environment: parsed.data.testPurchase == null ? 'production' : 'sandbox',
    productId: item.productId,
    externalPurchaseId: purchaseToken,
    linkedExternalPurchaseId: parsed.data.linkedPurchaseToken ?? null,
    transactionId:
      item.latestSuccessfulOrderId ?? parsed.data.latestOrderId ?? purchaseToken,
    eventId: null,
    state,
    observedAt,
    expiresAt: parseGoogleTimestamp(item.expiryTime ?? undefined),
    autoRenewEnabled: item.autoRenewingPlan?.autoRenewEnabled ?? null,
    renewalProductId: item.deferredItemReplacement?.productId ?? null,
    accountBinding:
      parsed.data.externalAccountIdentifiers?.obfuscatedExternalAccountId ?? null,
    isTestPurchase: parsed.data.testPurchase != null,
    providerEventType: 'google.play.subscription',
    providerCompletion:
      state === 'active' &&
      parsed.data.acknowledgementState !== 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED'
        ? 'acknowledge'
        : 'none',
  };
}

function selectCurrentSubscriptionItem(
  items: z.infer<typeof subscriptionPurchaseSchema>['lineItems'], observedAt: Date,
): z.infer<typeof subscriptionPurchaseSchema>['lineItems'][number] {
  if (items.length === 1) return items[0];
  const current = items.filter(item => {
    const expiry = parseGoogleTimestamp(item.expiryTime ?? undefined);
    return expiry !== null && expiry.getTime() > observedAt.getTime();
  });
  if (current.length === 1) return current[0];
  if (current.length > 1) throw new ValidationError('Store purchase could not be verified');
  const purchased = items.filter(item => item.latestSuccessfulOrderId != null);
  if (purchased.length === 1) return purchased[0];
  // Terminal notifications may contain multiple historical line items. Choose a
  // unique latest expiration; ambiguous overlapping plans remain unsupported.
  const dated = items.map(item => ({ item, expiry: parseGoogleTimestamp(item.expiryTime ?? undefined)?.getTime() ?? null }))
    .filter((entry): entry is { item: typeof items[number]; expiry: number } => entry.expiry !== null)
    .sort((a, b) => b.expiry - a.expiry);
  if (dated.length > 0 && (dated.length === 1 || dated[0].expiry > dated[1].expiry)) return dated[0].item;
  throw new ValidationError('Store purchase could not be verified');
}

function parseOneTimePurchase(
  value: unknown,
  purchaseToken: string,
  fallbackObservedAt: Date,
): VerifiedStorePurchase {
  const parsed = oneTimePurchaseSchema.safeParse(value);
  if (!parsed.success) {
    throw new ValidationError('Store purchase could not be verified');
  }
  const item = parsed.data.productLineItem[0];
  if ((item.productOfferDetails?.quantity ?? 1) !== 1) {
    throw new ValidationError('Store purchase could not be verified');
  }
  const state = googleOneTimeState(parsed.data.purchaseStateContext.purchaseState);
  const observedAt =
    parseGoogleTimestamp(parsed.data.purchaseCompletionTime ?? undefined) ??
    fallbackObservedAt;

  return {
    store: 'google',
    environment: parsed.data.testPurchaseContext == null ? 'production' : 'sandbox',
    productId: item.productId,
    externalPurchaseId: purchaseToken,
    linkedExternalPurchaseId: null,
    transactionId: parsed.data.orderId ?? purchaseToken,
    eventId: null,
    state,
    observedAt,
    expiresAt: null,
    autoRenewEnabled: null,
    accountBinding: parsed.data.obfuscatedExternalAccountId ?? null,
    isTestPurchase: parsed.data.testPurchaseContext != null,
    providerEventType: 'google.play.one_time',
    providerCompletion:
      state === 'active' &&
      item.productOfferDetails?.consumptionState !== 'CONSUMPTION_STATE_CONSUMED'
        ? 'consume'
        : 'none',
  };
}

function googleSubscriptionState(value: string): StorePurchaseState {
  switch (value) {
    case 'SUBSCRIPTION_STATE_PENDING':
    case 'SUBSCRIPTION_STATE_PAUSED':
    case 'SUBSCRIPTION_STATE_ON_HOLD':
      return 'pending';
    case 'SUBSCRIPTION_STATE_ACTIVE':
    case 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD':
      return 'active';
    case 'SUBSCRIPTION_STATE_CANCELED':
    case 'SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED':
      return 'cancelled';
    case 'SUBSCRIPTION_STATE_EXPIRED':
      return 'expired';
    default:
      return 'failed';
  }
}

function googleOneTimeState(value: string): StorePurchaseState {
  switch (value) {
    case 'PURCHASED':
    case 'PURCHASE_STATE_PURCHASED':
      return 'active';
    case 'PENDING':
    case 'PURCHASE_STATE_PENDING':
      return 'pending';
    case 'CANCELLED':
    case 'PURCHASE_STATE_CANCELLED':
      return 'cancelled';
    default:
      return 'failed';
  }
}

function parseGoogleTimestamp(value: string | undefined): Date | null {
  if (value === undefined) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ValidationError('Store purchase could not be verified');
  }
  return date;
}

function parseServiceAccountCredentials(value: string): JWTInput {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
    if (!isServiceAccountCredentials(parsed)) {
      throw new Error('invalid service account');
    }
    return parsed;
  } catch {
    throw new ValidationError('Mobile store billing configuration is invalid');
  }
}

function isServiceAccountCredentials(value: unknown): value is JWTInput {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.client_email === 'string' &&
    record.client_email.length > 0 &&
    typeof record.private_key === 'string' &&
    record.private_key.length > 0
  );
}

async function requestData(
  auth: GoogleAuth,
  url: string,
  method: 'GET' | 'POST',
  timeoutMs: number,
  optionalPriceRead = false,
): Promise<unknown> {
  const response = await auth.request<unknown>({
    url,
    method,
    timeout: timeoutMs,
    data: method === 'POST' ? {} : undefined,
    ...(optionalPriceRead ? { retry: false, signal: AbortSignal.timeout(timeoutMs) } : {}),
  });
  return response.data;
}

function isNotFoundError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const candidate = error as {
    code?: unknown;
    response?: { status?: unknown };
  };
  return candidate.code === 404 || candidate.response?.status === 404;
}
