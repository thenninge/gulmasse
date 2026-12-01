/**
 * One shared Web Audio context for the whole page, kept alive.
 *
 * Why: iOS Safari suspends («interrupted») the AudioContext when the phone is
 * locked, the app goes to the background, a call/notification plays or another
 * app takes the audio. It only comes back via resume() inside a user gesture.
 * Before, we only resumed on state «suspended» and only on a few buttons – so
 * sounds stayed silent until the page was reloaded. iOS also caps the number of
 * AudioContexts per page, so creating a new one per sound eventually fails.
 */
type Ctx = AudioContext & { state: AudioContextState | 'interrupted' };

let shared: Ctx | null = null;

function create(): Ctx | null {
  if (typeof window === 'undefined') return null;
  const C = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!C) return null;
  try {
    return new C() as Ctx;
  } catch {
    return null;
  }
}

/** The shared context – recreated if closed, resumed if not running. */
export function getSharedAudio(): AudioContext | null {
  if (!shared || shared.state === 'closed') shared = create();
  if (shared && shared.state !== 'running') void shared.resume().catch(() => {});
  return shared;
}

/** A 1-sample silent sound: some iOS versions only unlock audio once a source actually starts in a gesture */
function tick(ctx: AudioContext) {
  try {
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    // ignore
  }
}

/**
 * Keep audio working for the whole visit: every tap/key resumes the context if
 * iOS put it to sleep, and coming back to the tab tries too. Returns a cleanup.
 */
export function installAudioKeepAlive(): () => void {
  if (typeof window === 'undefined') return () => {};
  // iOS 17+: «playback» so the ringer/silent switch doesn't mute the app's sounds
  try {
    const nav = navigator as Navigator & { audioSession?: { type: string } };
    if (nav.audioSession) nav.audioSession.type = 'playback';
  } catch {
    // not supported – fine
  }
  const onGesture = () => {
    if (!shared || shared.state !== 'running') {
      const ctx = getSharedAudio();
      if (ctx) tick(ctx);
    }
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible' && shared && shared.state !== 'running') void shared.resume().catch(() => {});
  };
  const opts: AddEventListenerOptions = { capture: true, passive: true };
  const gestures = ['pointerdown', 'touchend', 'keydown', 'click'] as const;
  gestures.forEach((g) => window.addEventListener(g, onGesture, opts));
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pageshow', onVisible);
  window.addEventListener('focus', onVisible);
  return () => {
    gestures.forEach((g) => window.removeEventListener(g, onGesture, opts));
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('pageshow', onVisible);
    window.removeEventListener('focus', onVisible);
  };
}
