/**
 * Clocked latch for a runtime reload request (/reload): while a Turn is live a
 * reload is held as pending and committed at the next interruption point
 * (steer admitted, Turn interrupted, or quiescence), like ModelSwitchLatch.
 */
export class ReloadLatch {
  private pending = false;

  /** Latches a reload request; repeated requests while pending are one reload. */
  request(): void {
    this.pending = true;
  }

  isPending(): boolean {
    return this.pending;
  }

  /** The clock: returns true once for a latched reload and clears it. */
  take(): boolean {
    if (!this.pending) return false;
    this.pending = false;
    return true;
  }
}
