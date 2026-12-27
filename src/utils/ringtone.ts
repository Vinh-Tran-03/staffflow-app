import { NativeModules, Platform, Vibration } from 'react-native';

interface GuardRingtoneNative {
  startRingtone?: () => Promise<boolean>;
  stopRingtone?: () => Promise<boolean>;
}

const nativeGuard = NativeModules.UninstallGuard as GuardRingtoneNative | undefined;

let webAudioCtx: AudioContext | null = null;
let ringInterval: ReturnType<typeof setInterval> | null = null;
let audioUnlocked = false;

function getWebAudioContext(): AudioContext | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!webAudioCtx) {
    webAudioCtx = new Ctor();
  }
  if (webAudioCtx.state === 'suspended') {
    void webAudioCtx.resume().catch(() => {});
  }
  return webAudioCtx;
}

/**
 * Unlocks Web Audio on first user interaction so incoming call ringtones & message chimes
 * play reliably on mobile Safari/Chrome Web/PWA.
 */
export function initWebAudioUnlock(): () => void {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || audioUnlocked) {
    return () => {};
  }
  const unlock = () => {
    audioUnlocked = true;
    const ctx = getWebAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
  return () => {
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
}

/**
 * Plays a single warm bell-like note (iPhone Reflection / Marimba style).
 */
function playBellNote(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  volume = 0.16
) {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const overtone = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = 'sine';
  osc.frequency.setValueAtTime(freq, now);
  overtone.type = 'triangle';
  overtone.frequency.setValueAtTime(freq * 2, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(volume, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0008, now + duration);

  const overtoneGain = ctx.createGain();
  overtoneGain.gain.setValueAtTime(volume * 0.22, now);
  overtoneGain.gain.exponentialRampToValueAtTime(0.0005, now + duration * 0.6);

  osc.connect(gain);
  overtone.connect(overtoneGain);
  overtoneGain.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  overtone.start(now);
  osc.stop(now + duration + 0.02);
  overtone.stop(now + duration + 0.02);
}

/**
 * Plays one bar of an iPhone-style melodic polyphonic ringtone phrase.
 */
function playIphoneRingPhrase() {
  const ctx = getWebAudioContext();
  if (!ctx) return;
  // Bright melodic phrase (G5-B5-D6-G6-D6-B5, warm harp/reflection tone)
  const pattern: Array<[number, number, number]> = [
    [783.99, 0.0, 0.28],   // G5
    [987.77, 0.16, 0.28],  // B5
    [1174.66, 0.32, 0.34], // D6
    [1567.98, 0.50, 0.48], // G6
    [1174.66, 0.78, 0.28], // D6
    [1318.51, 0.96, 0.34], // E6
    [987.77, 1.16, 0.52],  // B5
  ];
  pattern.forEach(([freq, offset, dur]) => {
    try {
      playBellNote(ctx, freq, offset, dur, 0.17);
    } catch {
      // Ignore audio errors
    }
  });
}

/**
 * Crisp two-tone iPhone-like notification tri-tone for incoming chat messages.
 */
export function playMessageNotificationTone() {
  if (Platform.OS !== 'web') return;
  const ctx = getWebAudioContext();
  if (!ctx) return;
  try {
    playBellNote(ctx, 1046.5, 0.0, 0.22, 0.11);  // C6
    playBellNote(ctx, 1318.51, 0.11, 0.26, 0.12); // E6
    playBellNote(ctx, 1567.98, 0.22, 0.34, 0.11); // G6
  } catch {
    // Ignore
  }
}

/**
 * Starts continuous incoming call ringing (real default ringtone on Android native,
 * iPhone-style melodic ringtone on Web/iOS PWA + vibration on mobile).
 */
export function startIncomingCallRingtone() {
  stopIncomingCallRingtone();

  if (Platform.OS === 'web') {
    playIphoneRingPhrase();
    ringInterval = setInterval(playIphoneRingPhrase, 2400);
    return;
  }

  // Native mobile: vibrate + play OS default ringtone on Android
  try {
    Vibration.vibrate([0, 700, 450, 700, 900], true);
  } catch {
    // Ignore
  }
  if (Platform.OS === 'android' && nativeGuard?.startRingtone) {
    void nativeGuard.startRingtone().catch(() => {});
  }
}

/**
 * Stops incoming call ringtone and vibration immediately.
 */
export function stopIncomingCallRingtone() {
  if (ringInterval) {
    clearInterval(ringInterval);
    ringInterval = null;
  }
  if (Platform.OS !== 'web') {
    try {
      Vibration.cancel();
    } catch {
      // Ignore
    }
    if (Platform.OS === 'android' && nativeGuard?.stopRingtone) {
      void nativeGuard.stopRingtone().catch(() => {});
    }
  }
}
