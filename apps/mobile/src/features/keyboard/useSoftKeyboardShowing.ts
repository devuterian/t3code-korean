import { useSyncExternalStore } from "react";
import { KeyboardController, KeyboardEvents } from "react-native-keyboard-controller";

import { createKeyboardVisibilityStore } from "./keyboardVisibilityStore";

const store = createKeyboardVisibilityStore(
  () => KeyboardController.isVisible(),
  (name, notify) => KeyboardEvents.addListener(name, notify),
);

export function useSoftKeyboardShowing() {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
