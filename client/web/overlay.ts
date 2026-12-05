import { ObserverCtor, docRef, isWeb } from "./state";
import type { FaroElement, FaroMutationObserver } from "./types";

/**
 * Paseo 0.19.1 draws its own modals (plugin execution approval, among others) into `#overlay-root`
 * with a global focus trap. A react-native `<Modal>` carries react-native-web's ModalFocusTrap; with
 * both on screen they bounce focus between each other every microtask and freeze the renderer. So
 * a Faro Modal never mounts while a host overlay is open, and yields the moment one opens.
 */
const APPROVAL = '[data-testid="plugin-execution-approval"]';

export function hostOverlayOpen(): boolean {
  if (!isWeb()) return false;
  try {
    const doc = docRef();
    if (!doc) return false;
    const root = doc.getElementById("overlay-root");
    if (root && root.children.length > 0) return true;
    return doc.querySelector(APPROVAL) !== null;
  } catch {
    return false;
  }
}

/** Calls `onOpen` once, as soon as a host overlay is open (at once if one already is). Returns a cleanup. */
export function watchHostOverlay(onOpen: () => void): () => void {
  if (!isWeb()) return () => undefined;
  if (hostOverlayOpen()) {
    onOpen();
    return () => undefined;
  }
  const doc = docRef();
  const Ctor = ObserverCtor();
  if (!doc || !Ctor) return () => undefined;
  let done = false;
  let observer: FaroMutationObserver | null = null;
  let watchedRoot: FaroElement | null = null;
  const stop = () => {
    if (done) return;
    done = true;
    try {
      observer?.disconnect();
    } catch {
      // Already gone.
    }
    observer = null;
  };
  const watchRoot = () => {
    if (!observer) return;
    try {
      const root = doc.getElementById("overlay-root");
      if (root && root !== watchedRoot) {
        watchedRoot = root;
        observer.observe(root, { childList: true });
      }
    } catch {
      // The next mutation tries again.
    }
  };
  try {
    observer = new Ctor(() => {
      if (done) return;
      if (hostOverlayOpen()) {
        stop();
        onOpen();
        return;
      }
      watchRoot();
    });
    if (doc.body) observer.observe(doc.body, { childList: true });
    watchRoot();
  } catch {
    stop();
  }
  return stop;
}
