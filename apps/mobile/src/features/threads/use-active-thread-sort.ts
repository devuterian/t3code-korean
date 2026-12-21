import { msg, useMessages } from "gt-react-native";
import { Alert } from "react-native";
import { AsyncResult } from "effect/reactivity";
import { useAtomValue } from "@effect/atom-react";
import { useCallback, useMemo } from "react";
import type { ActiveThreadSortOrder } from "@t3tools/contracts/settings";
import { resolveActiveThreadSortOrder } from "@t3tools/client-runtime/state/shared-settings";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useEnvironments } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";

/** Reads the shared sort preference and writes changes to connected capable servers.
 * With no live target, cached settings preserve the visible order but saving is disabled.
 * Partial write failures are reported so clients do not mistake them for a completed sync.
 */
export function useActiveThreadSort() {
  const m = useMessages();
  const configs = useAtomValue(environmentServerConfigsAtom);
  const { environments } = useEnvironments();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, "thread sort setting");
  const targets = useMemo(
    () =>
      new Map(
        environments.flatMap((environment) => {
          const config = configs.get(environment.environmentId);
          return environment.connection.phase === "connected" &&
            config?.environment.capabilities.threadSortOrder === true
            ? [[environment.environmentId, config] as const]
            : [];
        }),
      ),
    [configs, environments],
  );
  const setOrder = useCallback(
    (activeThreadSortOrder: ActiveThreadSortOrder) => {
      void Promise.all(
        [...targets.keys()].map((environmentId) =>
          updateSettings({ environmentId, input: { patch: { activeThreadSortOrder } } }),
        ),
      ).then((results) => {
        if (results.some((result) => !AsyncResult.isSuccess(result))) {
          Alert.alert(
            m(msg("Thread order not saved")),
            m(msg("Could not save to all environments. Try again.")),
          );
        }
      });
    },
    [m, targets, updateSettings],
  );
  return {
    order: resolveActiveThreadSortOrder(targets.size > 0 ? targets : configs),
    setOrder,
    available: targets.size > 0,
  };
}
