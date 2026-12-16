import { ref, watch, onUnmounted, toValue, type MaybeRefOrGetter, type Ref } from 'vue';
import { createFocusTrap, type FocusTrap } from 'focus-trap';

export interface UseModalLayerOptions {
  open: MaybeRefOrGetter<boolean>;
  containerRef: Ref<HTMLElement | null>;
  initialFocus?: () => HTMLElement | false | undefined;
  paused?: MaybeRefOrGetter<boolean>;
  pausedContainers?: () => Array<HTMLElement | null | undefined>;
  onEscape?: (event: KeyboardEvent) => void;
  onKeydown?: (event: KeyboardEvent) => void;
}

interface ModalLayerEntry {
  zIndex: number;
  onEscape?: (event: KeyboardEvent) => void;
  onKeydown?: (event: KeyboardEvent) => void;
  suspendPausedIsolation: () => void;
  resumePausedIsolation: () => void;
}

const BASE_MODAL_Z_INDEX = 1000;
const MODAL_Z_STEP = 20;
const sharedTrapStack: FocusTrap[] = [];
const activeLayers: ModalLayerEntry[] = [];
const openModalCount = ref(0);
let savedBodyOverflow = '';
let keydownBound = false;

const isJsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);

export function hasOpenModal(): boolean {
  return openModalCount.value > 0;
}

function handleWindowKeydown(event: KeyboardEvent) {
  const top = activeLayers[activeLayers.length - 1];
  if (!top) return;
  if (event.key === 'Escape') {
    if (event.defaultPrevented) return;
    if (top.onEscape) {
      top.onEscape(event);
      return;
    }
  }
  top.onKeydown?.(event);
}

function syncWindowKeydown() {
  if (typeof window === 'undefined') return;
  if (activeLayers.length > 0 && !keydownBound) {
    window.addEventListener('keydown', handleWindowKeydown);
    keydownBound = true;
  } else if (activeLayers.length === 0 && keydownBound) {
    window.removeEventListener('keydown', handleWindowKeydown);
    keydownBound = false;
  }
}

function lockBodyScroll() {
  if (typeof document === 'undefined') return;
  if (activeLayers.length === 1) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
}

function unlockBodyScroll() {
  if (typeof document === 'undefined') return;
  if (activeLayers.length === 0) {
    document.body.style.overflow = savedBodyOverflow;
  }
}

export function useModalLayer(options: UseModalLayerOptions) {
  const zIndex = ref(BASE_MODAL_Z_INDEX);
  let activeEntry: ModalLayerEntry | null = null;
  let trap: FocusTrap | null = null;
  const pausedIsolated = new Set<HTMLElement>();

  function clearPausedIsolation() {
    for (const el of pausedIsolated) {
      el.removeAttribute('inert');
    }
    pausedIsolated.clear();
  }

  function syncPausedIsolation(el: HTMLElement | null) {
    clearPausedIsolation();
    if (
      !el ||
      typeof document === 'undefined' ||
      !document.contains(el) ||
      !activeEntry ||
      activeLayers[activeLayers.length - 1] !== activeEntry
    ) {
      return;
    }
    const allowed: HTMLElement[] = [el];
    for (const extra of options.pausedContainers?.() ?? []) {
      if (extra && document.contains(extra) && !allowed.includes(extra)) {
        allowed.push(extra);
      }
    }
    const ancestors = new Set<HTMLElement>();
    const candidates = new Set<HTMLElement>();
    for (const target of allowed) {
      let current: HTMLElement | null = target;
      while (current) {
        ancestors.add(current);
        const parent: HTMLElement | null = current.parentElement;
        if (parent) {
          for (const child of Array.from(parent.children)) {
            if (child instanceof HTMLElement) {
              candidates.add(child);
            }
          }
        }
        current = parent;
      }
    }
    for (const candidate of candidates) {
      if (ancestors.has(candidate) || candidate.hasAttribute('inert')) continue;
      candidate.setAttribute('inert', '');
      pausedIsolated.add(candidate);
    }
  }

  function deactivateTrap() {
    if (!trap) return;
    const current = trap;
    trap = null;
    try {
      current.deactivate();
    } catch {
      // Ignore deactivation errors if DOM was already removed during teardown.
    }
  }

  function enterStack() {
    if (activeEntry) return;
    activeLayers[activeLayers.length - 1]?.suspendPausedIsolation();
    const topZ =
      activeLayers.length > 0
        ? activeLayers[activeLayers.length - 1].zIndex
        : BASE_MODAL_Z_INDEX - MODAL_Z_STEP;
    const nextZ = topZ + MODAL_Z_STEP;
    zIndex.value = nextZ;
    activeEntry = {
      zIndex: nextZ,
      onEscape: options.onEscape,
      onKeydown: options.onKeydown,
      suspendPausedIsolation: clearPausedIsolation,
      resumePausedIsolation: () => {
        if (toValue(options.open) && options.paused && toValue(options.paused)) {
          syncPausedIsolation(options.containerRef.value);
        }
      },
    };
    activeLayers.push(activeEntry);
    openModalCount.value = activeLayers.length;
    lockBodyScroll();
    syncWindowKeydown();
  }

  function leaveStack() {
    clearPausedIsolation();
    deactivateTrap();
    if (!activeEntry) return;
    const idx = activeLayers.indexOf(activeEntry);
    activeEntry = null;
    if (idx !== -1) {
      activeLayers.splice(idx, 1);
      openModalCount.value = activeLayers.length;
      unlockBodyScroll();
      syncWindowKeydown();
      activeLayers[activeLayers.length - 1]?.resumePausedIsolation();
    }
  }

  function ensureTrapActive(el: HTMLElement | null) {
    if (!toValue(options.open) || !el || typeof document === 'undefined' || !document.contains(el)) {
      return;
    }
    if (options.paused && toValue(options.paused)) {
      return;
    }
    if (trap) {
      if (trap.paused) {
        trap.unpause();
      }
      return;
    }
    trap = createFocusTrap(el, {
      trapStack: sharedTrapStack,
      initialFocus: () => {
        const active = typeof document !== 'undefined' ? document.activeElement : null;
        if (active instanceof HTMLElement && active !== el && el.contains(active)) {
          return active;
        }
        const target = options.initialFocus?.();
        if (target === false) return false;
        if (target && document.contains(target)) return target;
        return undefined;
      },
      fallbackFocus: () => options.containerRef.value || el,
      escapeDeactivates: false,
      clickOutsideDeactivates: false,
      allowOutsideClick: true,
      returnFocusOnDeactivate: true,
      delayInitialFocus: false,
      delayReturnFocus: false,
      isolateSubtrees: 'inert',
      tabbableOptions: {
        displayCheck: isJsdom ? 'none' : 'full',
      },
    });
    trap.activate();
  }

  watch(
    () => Boolean(toValue(options.open)),
    (isOpen) => {
      if (isOpen) {
        enterStack();
      } else {
        leaveStack();
      }
    },
    { immediate: true, flush: 'sync' }
  );

  watch(
    [
      () => Boolean(toValue(options.open)),
      options.containerRef,
      () => Boolean(options.paused && toValue(options.paused)),
      () => {
        if (!options.paused || !toValue(options.paused) || !options.pausedContainers) return '';
        return options.pausedContainers().map((node, idx) => (node ? `${idx}:1` : `${idx}:0`)).join('|');
      },
    ],
    ([isOpen, el, isPaused]) => {
      if (!isOpen || !el) {
        clearPausedIsolation();
        deactivateTrap();
        return;
      }
      if (isPaused) {
        if (trap && !trap.paused) {
          trap.pause();
        }
        syncPausedIsolation(el);
        return;
      }
      clearPausedIsolation();
      ensureTrapActive(el);
    },
    { immediate: true, flush: 'post' }
  );

  if (options.paused) {
    watch(
      () => Boolean(toValue(options.paused)),
      (isPaused) => {
        if (!isPaused) return;
        if (trap && !trap.paused) {
          trap.pause();
        }
        syncPausedIsolation(options.containerRef.value);
      },
      { flush: 'sync' }
    );
  }

  onUnmounted(leaveStack);

  return {
    zIndex,
    isTopmost: () => activeEntry !== null && activeLayers[activeLayers.length - 1] === activeEntry,
  };
}
