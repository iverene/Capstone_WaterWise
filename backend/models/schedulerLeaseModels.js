import { randomUUID } from "node:crypto";
import { supabase } from "../config/supabase.js";

const schedulerLeaseError = (operation, error) => {
  const failure = new Error(`Failed to ${operation} the scheduler lease: ${error?.message ?? "database unavailable"}`);
  failure.statusCode = 503;
  return failure;
};

export async function acquireSchedulerLease(leaseKey, ttlSeconds) {
  const leaseToken = randomUUID();
  const { data, error } = await supabase.rpc("acquire_scheduler_lease", {
    p_lease_key: leaseKey,
    p_lease_token: leaseToken,
    p_ttl_seconds: ttlSeconds,
  });
  if (error) throw schedulerLeaseError("acquire", error);
  if (data !== true) return null;

  return async () => {
    const { error: releaseError } = await supabase.rpc("release_scheduler_lease", {
      p_lease_key: leaseKey,
      p_lease_token: leaseToken,
    });
    // A failed release is recoverable because every lease has a fixed expiry.
    if (releaseError) {
      console.warn("Scheduler lease release failed; the lease will expire automatically:", releaseError.message);
    }
  };
}
