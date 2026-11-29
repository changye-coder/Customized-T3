import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Text, View } from "react-native";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { saveConnectionTracesPreference } from "./diagnosticsSetting";
import { resolveTracingConfig } from "./tracing";

/** False in builds without relay tracing configured, where there is nothing to turn off. */
export const connectionTracesAvailable = resolveTracingConfig() !== null;

/** The phone's T3 Connect connection traces, separate from crash reports. */
export function ConnectionTracesSwitch() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  // One change at a time, so a slow save never turns sending back on after a later opt-out.
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const gt = useGT();
  const ready = AsyncResult.isSuccess(preferences) && !preferences.waiting;
  const enabled = AsyncResult.isSuccess(preferences)
    ? preferences.value.connectionTracesEnabled === true
    : false;

  const change = (value: boolean) => {
    setSaving(true);
    setSaveFailed(false);
    void saveConnectionTracesPreference(value, () =>
      savePreferences({ connectionTracesEnabled: value }),
    )
      .then((ok) => {
        if (!ok) setSaveFailed(true);
      })
      .finally(() => setSaving(false));
  };

  return (
    <View>
      <SettingsSwitchRow
        icon="point.3.connected.trianglepath.dotted"
        label={gt("Send connection traces")}
        disabled={!ready || saving}
        value={enabled}
        onValueChange={change}
      />
      {saveFailed ? (
        <Text className="px-4 pb-3 text-xs text-danger-foreground">
          {gt("Could not save this setting. Try again.")}
        </Text>
      ) : null}
    </View>
  );
}
