import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import type {
  PushTokenRegistrationPayload
} from '@/domain/payloads';
import type {
  PushTokenRegistrationRecord,
  UiLanguage
} from '@/domain/types';
import {
  loadPushInstallationId,
  savePushInstallationId
} from '@/lib/storage';

const PUSH_CHANNEL_ID = 'job-status';
// One installation's writes must settle in order, including native token changes.
// Otherwise a slow old registration can overwrite the latest capability.
let pendingRegistration: Promise<void> = Promise.resolve();
const loggedOutApis = new WeakSet<PushTokenApi>();

export interface PushTokenApi {
  registerPushToken(
    payload: PushTokenRegistrationPayload
  ): Promise<PushTokenRegistrationRecord>;
  removePushToken(installationId: string): Promise<void>;
}

export interface PushNotificationRegistration {
  installationId: string;
  removeTokenListener: () => void;
}

export async function registerPushNotifications(
  api: PushTokenApi,
  locale: UiLanguage,
  options: { workChatAgentV1?: boolean; isActive?: () => boolean } = {}
): Promise<PushNotificationRegistration | null> {
  if (loggedOutApis.has(api) || options.isActive?.() === false) return null;
  const platform = nativePushPlatform();
  if (!Device.isDevice || platform === null) {
    return null;
  }

  if (platform === 'android') {
    await Notifications.setNotificationChannelAsync(PUSH_CHANNEL_ID, {
      name: 'Lyra generation status',
      importance: Notifications.AndroidImportance.DEFAULT
    });
  }

  const existingPermissions = await Notifications.getPermissionsAsync();
  const permissions = existingPermissions.granted
    ? existingPermissions
    : await Notifications.requestPermissionsAsync();
  if (!permissions.granted) {
    return null;
  }

  const token = await Notifications.getDevicePushTokenAsync();
  if (typeof token.data !== 'string' || token.data.trim().length === 0) {
    return null;
  }

  const installationId = await getOrCreateInstallationId();
  const registered = await registerInOrder(api, {
    installation_id: installationId,
    platform,
    device_token: token.data,
    locale,
    ...(options.workChatAgentV1 === true ? { work_chat_agent_v1: true as const } : {})
  }, options.isActive);
  if (!registered || loggedOutApis.has(api) || options.isActive?.() === false) return null;

  const tokenSubscription = Notifications.addPushTokenListener((nextToken) => {
    if (typeof nextToken.data !== 'string' || nextToken.data.trim().length === 0) {
      return;
    }
    void registerInOrder(api, {
        installation_id: installationId,
        platform,
        device_token: nextToken.data,
        locale,
        ...(options.workChatAgentV1 === true ? { work_chat_agent_v1: true as const } : {})
      }, options.isActive)
      .catch(() => undefined);
  });

  return {
    installationId,
    removeTokenListener: () => tokenSubscription.remove()
  };
}

function registerInOrder(
  api: PushTokenApi,
  payload: PushTokenRegistrationPayload,
  isActive?: () => boolean,
): Promise<boolean> {
  const registration = pendingRegistration.then(async () => {
    if (loggedOutApis.has(api) || isActive?.() === false) return false;
    await api.registerPushToken(payload);
    return true;
  });
  // The original caller still receives failures; later registrations can retry.
  pendingRegistration = registration.then(() => undefined, () => undefined);
  return registration;
}

export async function unregisterPushNotifications(api: PushTokenApi): Promise<void> {
  // API instances bind an authenticated session. Fence preparation, queued writes
  // and native callbacks before waiting for any in-flight registration to settle.
  loggedOutApis.add(api);
  const installationId = await loadPushInstallationId();
  if (installationId !== null) {
    const removal = pendingRegistration.then(() => api.removePushToken(installationId));
    pendingRegistration = removal.then(() => undefined, () => undefined);
    try {
      await removal;
    } catch {
      // Native invalidation below is still required during an offline logout.
    }
  }
  await unregisterNativePushNotifications();
}

export async function unregisterNativePushNotifications(): Promise<void> {
  try {
    await Notifications.unregisterForNotificationsAsync();
  } catch {
    // Logout and fatal-auth cleanup must continue even when the OS service fails.
  }
}

async function getOrCreateInstallationId(): Promise<string> {
  const stored = await loadPushInstallationId();
  if (stored !== null && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(stored)) {
    return stored;
  }
  const created = Crypto.randomUUID();
  await savePushInstallationId(created);
  return created;
}

function nativePushPlatform(): 'ios' | 'android' | null {
  if (Platform.OS === 'ios') {
    return 'ios';
  }
  if (Platform.OS === 'android') {
    return 'android';
  }
  return null;
}
