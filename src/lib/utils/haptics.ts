/**
 * Unified Haptic Feedback Utility for Mobile & POS Terminals
 */
export function triggerHaptic(ms: number | number[] = 12) {
  if (typeof window !== "undefined" && "vibrate" in navigator && navigator.vibrate) {
    try {
      navigator.vibrate(ms);
    } catch {
      // Ignore vibration errors if blocked by browser user-gesture policy
    }
  }
}
