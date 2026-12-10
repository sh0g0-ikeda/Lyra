import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Notifications from 'expo-notifications';
import { AppState } from 'react-native';

import { navigateToPushTarget } from '@/navigation/navigationRef';
import { handlePushNavigation } from '@/lib/pushNavigation';
import { registerPushNotifications } from '@/lib/pushNotifications';
import { AgentApi, type AgentRequestTransport } from '@/lib/agentApi';
import { useAppState } from '@/state/appState';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: false,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true
  })
});

export function PushNotificationCoordinator(): null {
  const { api, language, updateSelection } = useAppState();
  const processedResponseIds = useRef(new Set<string>());
  const capabilityRequestVersion = useRef(0);
  const [agentPushCapability, setAgentPushCapability] = useState<{ api: unknown; enabled: boolean }>({ api: null, enabled: false });
  const agentApi = useMemo(() => {
    const transportOwner = api as unknown as { agentRequest: AgentRequestTransport };
    return new AgentApi(transportOwner.agentRequest.bind(transportOwner), null);
  }, [api]);
  const refreshAgentPushCapability = useCallback(async (): Promise<void> => {
    const requestVersion = ++capabilityRequestVersion.current;
    const capabilities = await agentApi.getCapabilities().catch(() => null);
    if (capabilityRequestVersion.current !== requestVersion) return;
    setAgentPushCapability({ api, enabled: (capabilities?.enabled === true || capabilities?.drain_enabled === true) && capabilities.contract_version === 1 });
  }, [agentApi, api]);

  useEffect(() => {
    void refreshAgentPushCapability();
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') void refreshAgentPushCapability();
    });
    return () => {
      capabilityRequestVersion.current += 1;
      subscription.remove();
    };
  }, [refreshAgentPushCapability]);

  useEffect(() => {
    let active = true;
    let removeTokenListener: (() => void) | null = null;

    // A replaced authenticated API must never inherit the previous session's flag.
    const agentPushEnabled = agentPushCapability.api === api && agentPushCapability.enabled;
    void registerPushNotifications(api, language, { workChatAgentV1: agentPushEnabled, isActive: () => active })
      .then((registration) => {
        if (!active) {
          registration?.removeTokenListener();
          return;
        }
        removeTokenListener = registration?.removeTokenListener ?? null;
      })
      .catch(() => undefined);

    const processResponse = async (
      response: Notifications.NotificationResponse
    ): Promise<void> => {
      const responseId = response.notification.request.identifier;
      if (processedResponseIds.current.has(responseId)) {
        return;
      }
      const navigated = await handlePushNavigation(
        response.notification.request.content.data,
        {
          getJob: (jobId, organizationId) =>
            api.getJob(jobId, organizationId),
          updateSelection,
          navigate: navigateToPushTarget
        }
      );
      if (navigated) {
        processedResponseIds.current.add(responseId);
        await Notifications.clearLastNotificationResponseAsync();
      }
    };

    const responseSubscription =
      Notifications.addNotificationResponseReceivedListener((response) => {
        void processResponse(response);
      });
    void Notifications.getLastNotificationResponseAsync().then((response) => {
      if (active && response !== null) {
        void processResponse(response);
      }
    });

    return () => {
      active = false;
      removeTokenListener?.();
      responseSubscription.remove();
    };
  }, [agentPushCapability, api, language, updateSelection]);

  return null;
}
