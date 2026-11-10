import { useEffect } from "react";
import { useToast } from "./Toast";
import apiClient from "../services/apiClient";
import { getStoredAccount } from "../services/authToken";
import { getAiStatusNotice } from "../utils/aiStatusNotice";

// Storage is scoped to the current account. The memory fallback covers browsers
// with sessionStorage disabled without repeating a notice on every chart mount.
const lastShownByAccount = new Map();

export default function AiStatusNotice() {
  const toast = useToast();
  useEffect(() => {
    const account = getStoredAccount();
    if (!account || !["admin", "super-admin"].includes(account.role)) return undefined;
    const storageKey = `waterwise:ai-notice:${account.role}:${account.id}`;
    const controller = new AbortController();
    let pending = false;
    let activeToast = null;

    const check = async () => {
      if (pending || document.visibilityState !== "visible" || navigator.onLine === false) return;
      pending = true;
      try {
        const { data: response } = await apiClient.get("/admin/dashboard/ai-status", { signal: controller.signal });
        if (controller.signal.aborted) return;
        const status = response?.data;
        const notice = getAiStatusNotice(status);
        if (!notice) {
          if (status?.state === "healthy" && activeToast) {
            toast.dismiss(activeToast);
            activeToast = null;
          }
          return;
        }
        let previous = lastShownByAccount.get(storageKey);
        try { previous = window.sessionStorage.getItem(storageKey) ?? previous; } catch { /* Use memory. */ }
        if (previous === status.notificationId) return;
        if (activeToast) toast.dismiss(activeToast);
        activeToast = toast[notice.type](notice.title, notice.message, {
          key: "analytics-ai-status",
          duration: 8000,
        });
        lastShownByAccount.set(storageKey, status.notificationId);
        try { window.sessionStorage.setItem(storageKey, status.notificationId); } catch { /* Use memory. */ }
      } catch {
        // Status connectivity must not prevent charts or cached AI results loading.
      } finally {
        pending = false;
      }
    };
    const handleRefresh = (event) => {
      if (event.detail?.path === "/admin/analytics") void check();
    };
    void check();
    const timer = window.setInterval(() => { void check(); }, 60000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    window.addEventListener("waterwise:targeted-refresh", handleRefresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
      window.removeEventListener("waterwise:targeted-refresh", handleRefresh);
      if (activeToast) toast.dismiss(activeToast);
    };
  }, [toast]);
  return null;
}
