import type { KeyboardEvents } from "react-native-keyboard-controller";

export function createKeyboardVisibilityStore(
  isVisible: () => boolean,
  addListener: (
    name: Parameters<typeof KeyboardEvents.addListener>[0],
    notify: () => void,
  ) => { remove(): void },
) {
  // Follows the will-events so a layout gives the keyboard's room back as soon as it starts hiding.
  // Android can skip them: a cancelled show ends with didHide alone, and a nonanimated IME change
  // resyncs with a lone did-event. The did-events settle the state, or a missed willHide would
  // leave the keyboard reported shown, hiding the navigation bar until the app restarts.
  let keyboardShowing = isVisible();
  function subscribeKeyboardShowing(onChange: () => void) {
    keyboardShowing = isVisible();
    const update = (showing: boolean) => () => {
      keyboardShowing = showing;
      onChange();
    };
    const subscriptions = [
      addListener("keyboardWillShow", update(true)),
      addListener("keyboardDidShow", update(true)),
      addListener("keyboardWillHide", update(false)),
      addListener("keyboardDidHide", update(false)),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }
  const getKeyboardShowing = () => keyboardShowing;

  return { subscribe: subscribeKeyboardShowing, getSnapshot: getKeyboardShowing };
}
