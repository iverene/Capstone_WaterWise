import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  FiBarChart2,
  FiAlertTriangle,
  FiBookOpen,
  FiCalendar,
  FiCreditCard,
  FiFileText,
  FiGrid,
  FiHome,
  FiMessageSquare,
  FiRefreshCw,
  FiUsers,
  FiWifiOff,
} from "react-icons/fi";
import { useLocation, useNavigate } from "react-router";
import { getCurrentAccount, logout } from "../services/auth.service";
import { getStoredAccount } from "../services/authToken";
import { isCanceledRequest } from "../services/apiClient";
import { warmConsumerOfflineAccess } from "../services/consumerOfflineWarmup";
import { warmAdminOfflineAccess } from "../services/adminOfflineWarmup";
import { getLatestAdminCacheTime } from "../services/offlineAdminData";
import {
  getPendingMeterIncidents,
  getPendingMeterReadings,
  syncPendingMeterIncidents,
  syncPendingMeterReadings,
} from "../services/offlineMeterReadings";
import { getNotificationPresentation } from "../utils/notificationPresentation";
import {
  deleteNotifications,
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../services/consumerPortal.service";
import NotificationPage from "../pages/NotificationPage";
import Header from "./Header";
import LoadingSkeleton from "./LoadingSkeleton";
import LogoutConfirmationModal from "./LogoutConfirmationModal";
import NotificationBadgeTrigger from "./NotificationBadgeTrigger";
import PWAInstallButton from "./PWAInstallButton";
import Modal from "./Modal";
import Sidebar from "./Sidebar";
import { useToast } from "./Toast";
import {
  enablePushNotifications,
  getCurrentPushSubscription,
  getPushConfiguration,
  PUSH_SUBSCRIPTION_CHANGED_EVENT,
  pushSupported,
  syncCurrentPushSubscription,
} from "../services/pushNotifications";

const PUSH_PROMPT_SESSION_PREFIX = "waterwise:push-prompt-dismissed:";

const ROLE_CONFIG = {
  admin: {
    label: "Admin",
    profile: "Barangay official",
    userName: "Barangay Admin",
    basePath: "/admin",
    homePath: "/admin/dashboard",
    links: [
      { label: "Dashboard", path: "/admin/dashboard", Icon: FiGrid },
      { label: "Readings", path: "/admin/readings", Icon: FiBookOpen },
      { label: "Meter Incidents", path: "/admin/meter-incidents", Icon: FiRefreshCw },
      { label: "Billings", path: "/admin/billings", Icon: FiFileText },
      { label: "Payments", path: "/admin/payments", Icon: FiCreditCard },
      { label: "Residents", path: "/admin/consumers", Icon: FiUsers },
      { label: "Flagged Accounts", path: "/admin/flagged-accounts", Icon: FiAlertTriangle },
      { label: "Events", path: "/admin/events", Icon: FiCalendar },
      {
        label: "Announcements",
        path: "/admin/announcements",
        Icon: FiMessageSquare,
      },
      { label: "Analytics", path: "/admin/analytics", Icon: FiBarChart2 },
      { label: "Reports", path: "/admin/reports", Icon: FiFileText },
    ],
  },
  "meter-reader": {
    label: "Meter Reader",
    profile: "Field personnel",
    userName: "Meter Reader",
    basePath: "/meter-reader",
    homePath: "/meter-reader/readings-entry",
    links: [
      {
        label: "Readings Entry",
        path: "/meter-reader/readings-entry",
        Icon: FiBookOpen,
      },
      {
        label: "Meter Incidents",
        path: "/meter-reader/meter-incidents",
        Icon: FiRefreshCw,
      },
    ],
  },
  consumer: {
    label: "Resident",
    profile: "Community resident",
    userName: "Resident",
    basePath: "/consumer",
    homePath: "/consumer/home",
    links: [
      { label: "Home", path: "/consumer/home", Icon: FiHome },
      { label: "Bills", path: "/consumer/billing-ledger", Icon: FiFileText },
      { label: "Payments", path: "/consumer/payments", Icon: FiCreditCard },
      { label: "Analytics", path: "/consumer/analytics", Icon: FiBarChart2 },
    ],
  },
};

ROLE_CONFIG["super-admin"] = {
  ...ROLE_CONFIG.admin,
  label: "Super Admin",
  profile: "System administrator",
  userName: "Super Admin",
  links: [...ROLE_CONFIG.admin.links],
};

function getRoleFromPath(pathname) {
  return Object.entries(ROLE_CONFIG).find(([, config]) =>
    pathname.startsWith(config.basePath),
  )?.[0];
}

export default function AppLayout({ children }) {
  const toast = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const notificationMenuRef = useRef(null);
  const notificationTriggerRef = useRef(null);
  const pathRole = getRoleFromPath(location.pathname);
  const [account, setAccount] = useState(getStoredAccount);
  const [isNotificationOpen, setIsNotificationOpen] = useState(false);
  const [isLogoutConfirmOpen, setIsLogoutConfirmOpen] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [isNotificationLoading, setIsNotificationLoading] = useState(true);
  const [notifications, setNotifications] = useState([]);
  const [selectedNotification, setSelectedNotification] = useState(null);
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [pendingOffline, setPendingOffline] = useState({ readings: 0, incidents: 0 });
  const [adminCacheTime, setAdminCacheTime] = useState(null);
  const meterSyncInProgressRef = useRef(false);
  const pushToastIdRef = useRef(null);
  const isEnablingPushRef = useRef(false);
  const handleEnablePushFnRef = useRef(null);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
  const dismissedIdsRef = useRef(new Set());
  const activeRole = account?.role ?? pathRole ?? "consumer";
  const activeRoleConfig = ROLE_CONFIG[activeRole] ?? ROLE_CONFIG.consumer;
  const accountName = account?.name || account?.username || account?.email || activeRoleConfig.userName;
  const isDisconnectedResident = activeRole === "consumer" &&
    ["inactive", "disconnected"].includes(String(account?.status ?? "").toLowerCase());

  const unreadCount = notifications.filter((item) => !item.isRead).length;

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    const showAdminOfflineNotice = () => {
      toast.info(
        "Read-only offline mode",
        "Reconnect to perform payments, corrections, publishing, or other administrative actions.",
      );
    };
    window.addEventListener("waterwise:admin-offline-action-blocked", showAdminOfflineNotice);
    return () => window.removeEventListener("waterwise:admin-offline-action-blocked", showAdminOfflineNotice);
  }, [toast]);

  useEffect(() => {
    if (activeRole !== "consumer" || !account?.id || !isOnline) return undefined;
    let timeoutId;
    let idleId;
    const startWarmup = () => {
      void warmConsumerOfflineAccess().catch(() => {
        // Individual task failures are counted by the warm-up service. This
        // catch only protects against an unexpected browser-storage failure.
      });
    };

    // Let the visible route finish first. The resident can use Home while the
    // remaining read-only sections are cached sequentially in the background.
    if ("requestIdleCallback" in window) {
      idleId = window.requestIdleCallback(startWarmup, { timeout: 2000 });
    } else {
      timeoutId = window.setTimeout(startWarmup, 800);
    }

    return () => {
      if (idleId !== undefined) window.cancelIdleCallback(idleId);
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    };
  }, [account?.id, activeRole, isOnline]);

  useEffect(() => {
    if (!["admin", "super-admin"].includes(activeRole) || !account?.id) return undefined;
    let cancelled = false;
    const refreshCacheTime = () => {
      void getLatestAdminCacheTime().then((cachedAt) => {
        if (!cancelled) setAdminCacheTime(cachedAt);
      }).catch(() => {
        if (!cancelled) setAdminCacheTime(null);
      });
    };
    const startWarmup = () => {
      void warmAdminOfflineAccess().finally(refreshCacheTime);
    };
    refreshCacheTime();
    window.addEventListener("waterwise:admin-cache-updated", refreshCacheTime);
    let timeoutId;
    let idleId;
    if (isOnline) {
      if ("requestIdleCallback" in window) idleId = window.requestIdleCallback(startWarmup, { timeout: 2500 });
      else timeoutId = window.setTimeout(startWarmup, 1000);
    }
    return () => {
      cancelled = true;
      window.removeEventListener("waterwise:admin-cache-updated", refreshCacheTime);
      if (idleId !== undefined) window.cancelIdleCallback(idleId);
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    };
  }, [account?.id, activeRole, isOnline]);

  useEffect(() => {
    if (activeRole !== "meter-reader") return;
    const fetchPending = async () => {
      try {
        const [readings, incidents] = await Promise.all([
          getPendingMeterReadings(),
          getPendingMeterIncidents(),
        ]);
        setPendingOffline({
          readings: readings.length,
          incidents: incidents.length,
        });
      } catch {
        // silent
      }
    };
    const handlePendingQueueChanged = () => {
      void fetchPending();
    };
    fetchPending();
    const interval = setInterval(fetchPending, 15000);
    window.addEventListener("waterwise:offline-queue-changed", handlePendingQueueChanged);
    return () => {
      clearInterval(interval);
      window.removeEventListener("waterwise:offline-queue-changed", handlePendingQueueChanged);
    };
  }, [activeRole]);

  useEffect(() => {
    if (activeRole !== "meter-reader") return;
    const synchronizeOfflineQueues = async () => {
      if (!navigator.onLine || meterSyncInProgressRef.current) return;
      meterSyncInProgressRef.current = true;
      try {
        const readings = await syncPendingMeterReadings();
        const incidents = await syncPendingMeterIncidents();
        window.dispatchEvent(new Event("waterwise:offline-queue-changed"));
        if (readings.synced) {
          toast.success(
            "Offline readings synced",
            `${readings.synced} saved reading${readings.synced === 1 ? "" : "s"} uploaded successfully.`,
          );
        }
        if (incidents.synced) {
          toast.success(
            "Offline incidents synced",
            `${incidents.synced} meter incident${incidents.synced === 1 ? "" : "s"} uploaded successfully.`,
          );
        }
        if (readings.failed) {
          toast.warning("Reading needs attention", `${readings.failed} reading${readings.failed === 1 ? "" : "s"} need review. Open Readings Entry to see the reason and correct them.`);
        } else if (readings.remaining > 0 && !readings.synced) {
          toast.warning("Reading sync incomplete", `${readings.remaining} reading${readings.remaining === 1 ? "" : "s"} remain pending.`);
        }
        if (incidents.failed) {
          toast.warning(
            "Incident sync incomplete",
            `${incidents.failed} incident${incidents.failed === 1 ? "" : "s"} remain pending and will retry later.`,
          );
        }
      } finally {
        meterSyncInProgressRef.current = false;
      }
    };
    const handleOnline = () => {
      void synchronizeOfflineQueues();
    };
    window.addEventListener("online", handleOnline);
    void synchronizeOfflineQueues();
    return () => window.removeEventListener("online", handleOnline);
  }, [activeRole, toast]);

  useEffect(() => {
    const controller = new AbortController();
    let notificationIntervalId;

    getCurrentAccount({ signal: controller.signal })
      .then(({ user }) => {
        if (controller.signal.aborted) return;
        setAccount(user);
      })
      .catch((error) => {
        if (controller.signal.aborted || isCanceledRequest(error)) return;
        if (error.response?.status === 401) navigate("/login");
      });

    if (activeRole === "consumer") {
      queueMicrotask(() => setIsNotificationLoading(true));

      const refreshNotifications = (isInitialLoad = false) =>
        fetchNotifications({ signal: controller.signal })
          .then((incomingNotifications) =>
            setNotifications((currentNotifications) =>
              incomingNotifications
                .filter((incoming) => !dismissedIdsRef.current.has(incoming.id))
                .map((incoming) => ({
                  ...incoming,
                  isRead:
                    incoming.isRead ||
                    currentNotifications.some(
                      (current) => current.id === incoming.id && current.isRead,
                    ),
                })),
            ),
          )
          .catch((error) => {
            if (!isCanceledRequest(error)) setNotifications([]);
          })
          .finally(() => {
            if (isInitialLoad && !controller.signal.aborted) {
              setIsNotificationLoading(false);
            }
          });

      refreshNotifications(true);
      notificationIntervalId = window.setInterval(refreshNotifications, 15000);
    } else {
      queueMicrotask(() => {
        setNotifications([]);
        setIsNotificationLoading(false);
      });
    }

    return () => {
      controller.abort();
      if (notificationIntervalId) {
        window.clearInterval(notificationIntervalId);
      }
    };
  }, [activeRole, navigate]);

  const accountId = account?.id;

  const dismissPushPrompt = useCallback(({ markDismissed = true } = {}) => {
    if (markDismissed && accountId) {
      window.sessionStorage.setItem(`${PUSH_PROMPT_SESSION_PREFIX}${accountId}`, "true");
    }
    if (pushToastIdRef.current) {
      toast.dismiss(pushToastIdRef.current);
      pushToastIdRef.current = null;
    }
    isEnablingPushRef.current = false;
  }, [accountId, toast]);

  const handleEnablePush = useCallback(async () => {
    if (!navigator.onLine) {
      toast.info("Available when online", "Reconnect before changing push-notification settings.");
      return;
    }
    if (isEnablingPushRef.current) return;
    isEnablingPushRef.current = true;
    const setPushLoading = (loading) => {
      if (!pushToastIdRef.current) return;
      toast.update(pushToastIdRef.current, {
        actions: [
          { label: "Enable notifications", onClick: () => handleEnablePushFnRef.current?.(), variant: "primary", loading, disabled: loading },
          { label: "Not now", onClick: () => dismissPushPrompt(), variant: "ghost", disabled: loading },
        ],
      });
    };
    setPushLoading(true);
    try {
      await enablePushNotifications();
      dismissPushPrompt();
      toast.success("Notifications enabled", "This device will receive WaterWise alerts even when the app is closed.");
    } catch (error) {
      isEnablingPushRef.current = false;
      setPushLoading(false);
      if (Notification.permission === "denied") dismissPushPrompt();
      toast.error("Notifications not enabled", error.message);
    }
  }, [dismissPushPrompt, toast]);

  useEffect(() => {
    handleEnablePushFnRef.current = handleEnablePush;
  }, [handleEnablePush]);

  const showPushToast = useCallback(() => {
    if (pushToastIdRef.current) return;
    const id = toast.show({
      actions: [
        { label: "Enable notifications", onClick: () => handleEnablePush(), variant: "primary" },
        { label: "Not now", onClick: () => dismissPushPrompt(), variant: "ghost" },
      ],
      duration: 0,
      message: "Get bill reminders and service alerts even when the app is closed.",
      title: "Enable push notifications",
      type: "info",
    });
    pushToastIdRef.current = id;
  }, [dismissPushPrompt, handleEnablePush, toast]);

  useEffect(() => {
    if (activeRole !== "consumer") return undefined;
    const handlePushSubscriptionChange = () => dismissPushPrompt();
    window.addEventListener(PUSH_SUBSCRIPTION_CHANGED_EVENT, handlePushSubscriptionChange);
    return () => window.removeEventListener(
      PUSH_SUBSCRIPTION_CHANGED_EVENT,
      handlePushSubscriptionChange,
    );
  }, [activeRole, dismissPushPrompt]);

  useEffect(() => {
    if (
      activeRole !== "consumer" ||
      !accountId ||
      !pushSupported() ||
      Notification.permission === "denied"
    ) return undefined;

    const controller = new AbortController();
    const promptDismissed = window.sessionStorage.getItem(
      `${PUSH_PROMPT_SESSION_PREFIX}${accountId}`,
    );
    Promise.all([
      getCurrentPushSubscription(),
      getPushConfiguration({ signal: controller.signal }),
    ]).then(async ([subscription, configuration]) => {
      if (controller.signal.aborted) return;
      if (subscription && configuration.enabled) {
        await syncCurrentPushSubscription(subscription, { signal: controller.signal });
      } else if (configuration.enabled && !promptDismissed) {
        showPushToast();
      }
    }).catch((error) => {
      if (!isCanceledRequest(error)) console.error("Push prompt check failed:", error.message);
    });

    return () => controller.abort();
  }, [accountId, activeRole, showPushToast]);

  useEffect(() => () => {
    if (pushToastIdRef.current) {
      toast.dismiss(pushToastIdRef.current);
      pushToastIdRef.current = null;
    }
    isEnablingPushRef.current = false;
  }, [accountId, toast]);

  const closeNotificationHub = useCallback((restoreFocus = false) => {
    setIsNotificationOpen(false);
    setSelectedIds(new Set());
    if (restoreFocus) {
      requestAnimationFrame(() => notificationTriggerRef.current?.focus());
    }
  }, []);

  useEffect(() => {
    if (!isNotificationOpen) return undefined;

    const closeOnOutsideClick = (event) => {
      if (isDeleteConfirmOpen) return;
      if (!notificationMenuRef.current?.contains(event.target)) {
        closeNotificationHub();
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        closeNotificationHub(true);
      }
    };

    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [closeNotificationHub, isNotificationOpen, isDeleteConfirmOpen]);

  useEffect(() => {
    // The change-email page announces success through this event (replacing
    // the old modal's onSuccess): sync the in-memory header account state.
    const syncEmailChanged = (event) => {
      const nextEmail = event.detail?.email;
      if (!nextEmail) return;
      setAccount((current) => (current ? { ...current, email: nextEmail } : current));
    };
    const requestLogout = () => setIsLogoutConfirmOpen(true);
    window.addEventListener("waterwise:email-changed", syncEmailChanged);
    window.addEventListener("waterwise:request-logout", requestLogout);
    return () => {
      window.removeEventListener("waterwise:email-changed", syncEmailChanged);
      window.removeEventListener("waterwise:request-logout", requestLogout);
    };
  }, []);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return undefined;
    const handleServiceWorkerMessage = (event) => {
      if (event.data?.type !== "WATERWISE_PUSH_CLICK" || activeRole !== "consumer") return;
      try {
        const target = new URL(event.data.url, window.location.origin);
        if (target.origin !== window.location.origin || !target.pathname.startsWith("/consumer")) return;
        navigate(`${target.pathname}${target.search}${target.hash}`);
      } catch {
        navigate("/consumer/home");
      }
    };
    navigator.serviceWorker.addEventListener("message", handleServiceWorkerMessage);
    return () => navigator.serviceWorker.removeEventListener("message", handleServiceWorkerMessage);
  }, [activeRole, navigate]);

  const handleLogout = async () => {
    setIsSigningOut(true);
    try {
      await logout();
      toast.success("Signed out", "You have securely signed out of WaterWise.");
    } catch {
      toast.warning("Signed out locally", "The server could not confirm sign-out, but this device session was cleared.");
    } finally {
      setAccount(null);
      closeNotificationHub();
      setIsLogoutConfirmOpen(false);
      setIsSigningOut(false);
      navigate("/login");
    }
  };

  const handleMarkNotificationAsRead = async (notificationId) => {
    if (!navigator.onLine) {
      toast.info("Read-only offline mode", "Reconnect before updating notifications.");
      return;
    }
    try {
      await markNotificationRead(notificationId);
      setNotifications((currentNotifications) =>
        currentNotifications.map((item) =>
          item.id === notificationId ? { ...item, isRead: true } : item,
        ),
      );
    } catch {
      // Keep the unread state when the backend update fails.
      toast.error("Notification not updated", "WaterWise could not mark this notification as read.");
    }
  };

  const handleMarkAllNotificationsAsRead = async () => {
    if (!navigator.onLine) {
      toast.info("Read-only offline mode", "Reconnect before updating notifications.");
      return;
    }
    try {
      await markAllNotificationsRead();
      setNotifications((currentNotifications) =>
        currentNotifications.map((item) => ({ ...item, isRead: true })),
      );
      toast.success("All caught up", "All notifications marked as read.");
    } catch {
      toast.error("Notifications not updated", "WaterWise could not mark all notifications as read.");
    }
  };

  const handleDeleteNotification = (notificationId) => {
    if (!navigator.onLine) {
      toast.info("Read-only offline mode", "Reconnect before deleting notifications.");
      return;
    }
    const notification = notifications.find((item) => item.id === notificationId);
    if (!notification?.isRead) {
      toast.info("Mark as read first", "Unread notifications cannot be deleted.");
      return;
    }
    setSelectedIds(new Set([notificationId]));
    setIsDeleteConfirmOpen(true);
  };

  const handleConfirmDelete = async () => {
    const ids = [...selectedIds];
    setIsDeleteConfirmOpen(false);
    try {
      const result = await deleteNotifications(ids);
      const deletedCount = Number(result?.data?.deletedCount ?? result?.deletedCount ?? 0);
      if (deletedCount !== ids.length) {
        throw new Error("The server did not delete every selected notification.");
      }
      ids.forEach((id) => dismissedIdsRef.current.add(id));
      setNotifications((current) => current.filter((item) => !ids.includes(item.id)));
      setSelectedIds(new Set());
      toast.success("Deleted", "Notification removed.");
    } catch {
      toast.error("Delete failed", "WaterWise could not delete the selected notifications.");
    }
  };

  const handleNotificationClick = (notification) => {
    closeNotificationHub();
    if (notification.actionPath) {
      navigate(notification.actionPath);
      return;
    }
    setSelectedNotification(notification);
  };

  useEffect(() => {
    if (activeRole !== "consumer") return;
    const notificationId = Number(new URLSearchParams(location.search).get("notificationId"));
    if (!Number.isInteger(notificationId) || notificationId < 1) return;
    queueMicrotask(() => handleMarkNotificationAsRead(notificationId));
    const parameters = new URLSearchParams(location.search);
    parameters.delete("notificationId");
    navigate({ pathname: location.pathname, search: parameters.toString() ? `?${parameters}` : "" }, { replace: true });
  // This runs only when a push-notification click adds a notificationId.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRole, location.pathname, location.search, navigate]);

  const selectedNotificationPresentation = getNotificationPresentation(
    selectedNotification ?? {},
  );

  return (
    <div className="min-h-screen bg-slate-50 font-sans text-slate-900">
      <Header
        accountName={accountName || activeRoleConfig.userName}
        activeRole={activeRole}
        activeRoleLabel={activeRoleConfig.label}
        notificationSlot={
          activeRole === "consumer" ? (
            <div className="flex items-center gap-2">
              <PWAInstallButton />
              <div className="relative" ref={notificationMenuRef}>
              <NotificationBadgeTrigger
                buttonRef={notificationTriggerRef}
                isOpen={isNotificationOpen}
                onToggleHub={() => {
                  if (isNotificationOpen) closeNotificationHub();
                  else setIsNotificationOpen(true);
                }}
                unreadCount={unreadCount}
              />
              {isNotificationOpen && (
                <section
                  aria-label="Notifications"
                  className="ww-popover-enter fixed right-3 top-[4.5rem] z-50 flex max-h-[min(70vh,38rem)] w-[calc(100vw-1.5rem)] max-w-[26rem] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-modal sm:right-6 sm:top-20"
                  id="consumer-notification-popup"
                  role="dialog"
                >
                  <header className="flex shrink-0 items-center justify-between gap-4 border-b border-slate-100 px-4 py-3">
                    <div>
                      <h2 className="text-base font-extrabold tracking-[-0.03em] text-navy-900">Notifications</h2>
                      <p className="mt-0.5 text-xs font-medium text-slate-500">{unreadCount ? `${unreadCount} unread` : "You're all caught up"}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      {unreadCount > 0 && (
                        <button
                          className="rounded-lg px-3 py-1.5 text-xs font-bold text-water-700 transition-colors hover:bg-water-50"
                          onClick={handleMarkAllNotificationsAsRead}
                          type="button"
                        >
                          Mark all as read
                        </button>
                      )}
                      {unreadCount > 0 && <span className="rounded-full bg-water-50 px-3 py-1 text-xs font-bold text-water-700">New</span>}
                    </div>
                  </header>
                  <NotificationPage
                    isLoading={isNotificationLoading}
                    notifications={notifications}
                    onDelete={handleDeleteNotification}
                    onNotificationClick={handleNotificationClick}
                    onMarkAsRead={handleMarkNotificationAsRead}
                  />
                </section>
              )}
              </div>
            </div>
          ) : null
        }
        onProfile={
          activeRole === "consumer"
            ? () => navigate("/consumer/profile-details")
            : ["admin", "super-admin"].includes(activeRole)
              ? () => navigate("/admin/profile")
              : activeRole === "meter-reader"
                ? () => navigate("/meter-reader/profile")
                : undefined
        }
        title="WaterWise"
      />

      {!isOnline && (
        <div
          className="sticky top-0 z-30 flex min-h-11 items-center justify-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs font-semibold leading-5 text-amber-800 sm:text-sm"
          role="status"
        >
          <FiWifiOff aria-hidden="true" className="h-4 w-4 shrink-0" />
          <span>
            <span className="font-bold">Offline mode</span>
            {activeRole === "meter-reader" ? (
              <>
                <span className="sm:hidden">
                  {` · ${pendingOffline.readings} reading${pendingOffline.readings === 1 ? "" : "s"} · ${pendingOffline.incidents} incident${pendingOffline.incidents === 1 ? "" : "s"} waiting to sync`}
                </span>
                <span className="hidden sm:inline">
                  {` · ${pendingOffline.readings} reading${pendingOffline.readings === 1 ? "" : "s"} and ${pendingOffline.incidents} meter incident${pendingOffline.incidents === 1 ? "" : "s"} safely stored on this device. Changes will be submitted after you reconnect.`}
                </span>
              </>
            ) : activeRole === "consumer" ? (
              " · Showing saved account data. Reconnect to update or change settings."
            ) : ["admin", "super-admin"].includes(activeRole) ? (
              ` · Read-only saved admin data${adminCacheTime ? ` from ${new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeStyle: "short" }).format(new Date(adminCacheTime))}` : ""}. Reconnect to perform actions.`
            ) : (
              " · Changes will be submitted after you reconnect."
            )}
          </span>
        </div>
      )}

      {isDisconnectedResident && (
        <div
          className="flex min-h-12 items-center justify-center border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-sm font-semibold text-amber-900"
          role="status"
        >
          Your water service is disconnected. You can still access your account and review your bills and payments. Please contact the Sucol Water System office for assistance.
        </div>
      )}

      {/* Desktop content is anchored beside the fixed-width sidebar; mobile
          content reserves space for the persistent bottom navigation. */}
      <div className="w-full lg:flex">
        <Sidebar
          accountName={accountName || activeRoleConfig.userName}
          activeRoleLabel={activeRoleConfig.label}
          items={activeRoleConfig.links}
          onLogout={() => setIsLogoutConfirmOpen(true)}
          onProfile={
            activeRole === "consumer"
              ? () => navigate("/consumer/profile-details")
              : ["admin", "super-admin"].includes(activeRole)
                ? () => navigate("/admin/profile")
                : activeRole === "meter-reader"
                  ? () => navigate("/meter-reader/profile")
                  : undefined
          }
        />

        <main
          className="ww-workspace min-w-0 flex-1 pb-[calc(6.5rem+env(safe-area-inset-bottom))] lg:pb-0"
          id="main-content"
        >
          <div className="mx-auto w-full max-w-[1440px] px-4 pb-5 pt-3 sm:px-6 sm:py-6 lg:px-8">
            <Suspense fallback={<LoadingSkeleton count={3} label="Loading page content" variant="list" />}>
              {children}
            </Suspense>
          </div>
        </main>
      </div>

      <LogoutConfirmationModal
        isOpen={isLogoutConfirmOpen}
        isSigningOut={isSigningOut}
        onCancel={() => setIsLogoutConfirmOpen(false)}
        onConfirm={handleLogout}
      />

      <Modal
        description={selectedNotificationPresentation.label}
        eyebrow={selectedNotification?.priority === "critical" ? "Urgent update" : "WaterWise notification"}
        isOpen={Boolean(selectedNotification)}
        onClose={() => setSelectedNotification(null)}
        size="sm"
        title={selectedNotification?.title}
      >
        {selectedNotification && (
          <div className="p-5 sm:p-6">
            <div className="flex items-start gap-4">
              <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full ${
                selectedNotification.priority === "critical"
                  ? "bg-red-100 text-red-700"
                  : selectedNotification.priority === "high"
                    ? "bg-amber-100 text-amber-700"
                    : "bg-water-100 text-water-700"
              }`}>
                <selectedNotificationPresentation.Icon aria-hidden="true" className="h-6 w-6" />
              </span>
              <div className="min-w-0">
                <p className="text-sm leading-6 text-slate-700">{selectedNotification.message}</p>
                <p className="mt-3 text-xs font-semibold text-slate-400">
                  {new Intl.DateTimeFormat("en-PH", {
                    dateStyle: "medium",
                    timeStyle: selectedNotification.createdAt ? "short" : undefined,
                    timeZone: selectedNotification.createdAt ? "Asia/Manila" : "UTC",
                  }).format(new Date(selectedNotification.createdAt ?? `${selectedNotification.date}T00:00:00Z`))}
                </p>
              </div>
            </div>
            <div className="mt-6 flex justify-end border-t border-slate-200 pt-4">
              <button
                className="min-h-11 rounded-xl bg-water-600 px-5 text-sm font-bold text-white hover:bg-water-700"
                onClick={() => setSelectedNotification(null)}
                type="button"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </Modal>

      {isDeleteConfirmOpen && (
        <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/30 p-4 pb-8 sm:items-center sm:pb-4" onClick={() => setIsDeleteConfirmOpen(false)}>
          <div className="w-full max-w-xs rounded-2xl bg-white p-4 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <p className="text-base font-bold text-slate-900">Delete {selectedIds.size} notification{selectedIds.size === 1 ? "" : "s"}?</p>
            <div className="mt-3 flex justify-end gap-2">
              <button className="rounded-lg px-3 py-1.5 text-sm font-bold text-slate-600 hover:bg-slate-100" onClick={() => setIsDeleteConfirmOpen(false)} type="button">Cancel</button>
              <button className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-red-700" onClick={handleConfirmDelete} type="button">Delete</button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
