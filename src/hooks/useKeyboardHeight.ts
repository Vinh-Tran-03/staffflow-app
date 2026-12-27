import { useEffect, useRef, useState } from 'react';
import { Dimensions, Keyboard, Platform, ScaledSize } from 'react-native';

/**
 * Returns the extra bottom padding needed to keep chat input 100% visible above the soft keyboard.
 * - On Android 15/16 (targetSdk 36 Edge-to-Edge), adjustResize may not shrink the window height,
 *   so this hook detects whether the window actually shrank and applies the exact missing clearance!
 * - On iOS, returns 0 because KeyboardAvoidingView behavior="padding" handles it natively.
 * - On Web mobile browsers, tracks window.visualViewport height delta smoothly without blurring inputs.
 */
export function useSmartKeyboardOffset(): {
  keyboardVisible: boolean;
  extraBottomPadding: number;
} {
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [extraBottomPadding, setExtraBottomPadding] = useState(0);
  const baseWindowHeightRef = useRef<number>(Dimensions.get('window').height);

  useEffect(() => {
    if (Platform.OS === 'web') {
      if (typeof window === 'undefined' || !window.visualViewport) return;
      const vv = window.visualViewport;
      const onResize = () => {
        const diff = Math.max(0, Math.round(window.innerHeight - vv.height));
        const open = diff > 110;
        setKeyboardVisible(open);
        setExtraBottomPadding(open ? diff : 0);
      };
      vv.addEventListener('resize', onResize);
      return () => vv.removeEventListener('resize', onResize);
    }

    const dimSub = Dimensions.addEventListener(
      'change',
      ({ window }: { window: ScaledSize }) => {
        // Update resting window height when keyboard is closed
        if (!keyboardVisible) {
          baseWindowHeightRef.current = window.height;
        }
      }
    );

    const showEv = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEv = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const showSub = Keyboard.addListener(showEv, (e) => {
      const kbHeight = Math.round(e.endCoordinates?.height ?? 0);
      setKeyboardVisible(true);
      if (Platform.OS === 'android') {
        // Measure after 1 frame to check if Android OS actually resized the window or kept edge-to-edge height
        setTimeout(() => {
          const curWinH = Dimensions.get('window').height;
          const osShrankBy = Math.max(0, baseWindowHeightRef.current - curWinH);
          const remaining = Math.max(0, kbHeight - osShrankBy);
          setExtraBottomPadding(remaining > 20 ? remaining + 6 : 0);
        }, 40);
      } else {
        setExtraBottomPadding(0);
      }
    });

    const hideSub = Keyboard.addListener(hideEv, () => {
      setKeyboardVisible(false);
      setExtraBottomPadding(0);
      baseWindowHeightRef.current = Dimensions.get('window').height;
    });

    return () => {
      dimSub.remove();
      showSub.remove();
      hideSub.remove();
    };
  }, [keyboardVisible]);

  return { keyboardVisible, extraBottomPadding };
}
