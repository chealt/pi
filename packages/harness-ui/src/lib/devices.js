/**
 * A device's `Status.astro` status on the devices page: `running` while it
 * runs sessions, `done` (shown as Syncing) while it pushes, `interrupted`
 * (Revoked) once logged out, and `finished` (Idle) otherwise.
 *
 * @param {{ revoked_at: number | null, running_sessions: number, syncing: boolean }} device
 * @returns {"running" | "done" | "interrupted" | "finished"}
 */
const deviceStatus = (device) => {
  if (device.revoked_at !== null) {
    return "interrupted";
  }
  if (device.running_sessions > 0) {
    return "running";
  }
  return device.syncing ? "done" : "finished";
};

export { deviceStatus };
