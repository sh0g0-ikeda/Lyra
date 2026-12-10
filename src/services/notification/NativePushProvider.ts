import type { MobilePushPlatform as PushPlatform } from '../../domain/constants/mobilePush.js';
import type { PushNavigationPayload } from '../../domain/pushNotification.js';

export interface AgentPushNavigationPayload {
  target_tab: 'AgentChat';
  organization_id: string | null;
  work_id: string;
  agent_chat_id: string;
  agent_run_id: string;
  event: 'terminal' | 'action_required';
}

export interface NativePushMessage {
  platform: PushPlatform;
  deviceToken: string;
  title: string;
  body: string;
  data: PushNavigationPayload | AgentPushNavigationPayload;
}

export type NativePushSendResult =
  | { outcome: 'sent' }
  | { outcome: 'invalid_token' };

export interface NativePushProviderPort {
  send(message: NativePushMessage): Promise<NativePushSendResult>;
}

export class PushProviderError extends Error {
  public readonly code: string;
  public readonly retryable: boolean;

  public constructor(code: string, retryable: boolean) {
    super(code);
    this.name = 'PushProviderError';
    this.code = code;
    this.retryable = retryable;
  }
}
