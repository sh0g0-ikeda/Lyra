import { z, type ZodType } from 'zod';

export type OrihimeRequestTransport = <T>(path: string, schema: ZodType<T>, init?: { method?: string; body?: unknown }) => Promise<T>;

const id = z.string().uuid();
const finiteNumber = z.number().finite();
const balanceSchema = z.object({
  balance_percent: finiteNumber.min(0).max(100),
  carry_percent: finiteNumber.min(0),
  auto_charge_enabled: z.boolean(),
  available_lyra_credits: z.number().int().nonnegative(),
  credits_per_full_charge: z.literal(100),
  percent_per_credit: z.literal(1),
  can_manage_settings: z.boolean(),
  can_charge: z.boolean(),
}).strict();
const responseSchema = z.object({ balance: balanceSchema }).strict();
const settingsSchema = z.object({ auto_charge_enabled: z.boolean(), idempotency_key: id }).strict();
const chargeSchema = z.object({ credits: z.number().int().min(1).max(100), idempotency_key: id }).strict();

export type OrihimeBalance = z.infer<typeof balanceSchema>;
export type OrihimeSettingsRequest = z.infer<typeof settingsSchema>;
export type OrihimeChargeRequest = z.infer<typeof chargeSchema>;

const withOrganization = (path: string, organizationId: string | null): string => {
  const query = new URLSearchParams({ budget_policy: '2' });
  if (organizationId !== null) query.set('organization_id', organizationId);
  return `${path}?${query.toString()}`;
};
const isNotFound = (error: unknown): boolean => typeof error === 'object' && error !== null && Reflect.get(error, 'status') === 404;

export class OrihimeApi {
  public constructor(private readonly request: OrihimeRequestTransport, private readonly organizationId: string | null) {}

  public async getBalance(): Promise<OrihimeBalance | null> {
    try { return (await this.request(withOrganization('/api/agent/orihime/balance', this.organizationId), responseSchema)).balance; }
    catch (error) { if (isNotFound(error)) return null; throw error; }
  }

  public async updateSettings(input: OrihimeSettingsRequest): Promise<OrihimeBalance> {
    return (await this.request(withOrganization('/api/agent/orihime/settings', this.organizationId), responseSchema, { method: 'PUT', body: settingsSchema.parse(input) })).balance;
  }

  public async charge(input: OrihimeChargeRequest): Promise<OrihimeBalance> {
    return (await this.request(withOrganization('/api/agent/orihime/charge', this.organizationId), responseSchema, { method: 'POST', body: chargeSchema.parse(input) })).balance;
  }
}
