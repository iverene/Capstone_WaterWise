import { useEffect, useRef, useState } from "react";
import {
  FiCheckCircle,
  FiClock,
  FiEye,
  FiEyeOff,
  FiHelpCircle,
  FiLoader,
  FiLock,
  FiMail,
  FiMapPin,
  FiShield,
} from "react-icons/fi";
import { Link, useLocation, useNavigate } from "react-router";
import { isValidEmail } from "../utils/email";
import { fetchTrustedDevices, hasVerifiedSession, login, noteSessionStored, resendAdminLoginOtp, verifyAdminLoginOtp } from "../services/auth.service";
import { useToast } from "../components/Toast";
import OtpInput from "../components/OtpInput";
import { getStoredAccount, storeSession, clearSession } from "../services/authToken";

const accountDestinations = {
  admin: "/admin/dashboard",
  "super-admin": "/admin/dashboard",
  "meter-reader": "/meter-reader/readings-entry",
  consumer: "/consumer/home",
};

const LOGIN_COOLDOWN_KEY = "waterwise:login-cooldown-until";
const INVALID_CREDENTIALS_MESSAGE = "Invalid email/username or password.";

const readLoginCooldownUntil = () => {
  if (typeof window === "undefined") return 0;
  try {
    const value = Number(window.localStorage.getItem(LOGIN_COOLDOWN_KEY));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
};

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const identifierRef = useRef(null);
  const passwordRef = useRef(null);
  const sessionNoticeShownRef = useRef(false);
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [adminChallengeToken, setAdminChallengeToken] = useState("");
  const [maskedEmail, setMaskedEmail] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [message, setMessage] = useState("");
  const [otpError, setOtpError] = useState("");
  const [identifierError, setIdentifierError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [lockUntil, setLockUntil] = useState(0);
  const [lockSeconds, setLockSeconds] = useState(0);
  const [otpExpiresAt, setOtpExpiresAt] = useState(null);
  const [otpSecondsLeft, setOtpSecondsLeft] = useState(300);
  const [sessionCheckComplete, setSessionCheckComplete] = useState(false);

  useEffect(() => {
    // Async server verify (cached 5 min): the sync storage check trusted
    // expired/invalid HttpOnly cookies and bounced /login -> workspace ->
    // 401 -> /login. Only redirect when /auth/me actually succeeds.
    let cancelled = false;
    // A persistent HttpOnly cookie may outlive the tab's stored identity.
    // Ask the server even when storage is empty (including older PWA builds).
    hasVerifiedSession()
      .then((ok) => {
        if (!ok || cancelled) return;
        const account = getStoredAccount();
        const destination = accountDestinations[account?.role];
        if (destination) navigate(destination, { replace: true });
      })
      .finally(() => {
        if (!cancelled) setSessionCheckComplete(true);
      });
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  useEffect(() => {
    // Session verification can discover an invalid cookie after this page has
    // already mounted. Wait for that check so its notice flag is not missed.
    if (!sessionCheckComplete) return;
    const wasExpired = location.state?.sessionExpired === true;
    const wasInactive = location.state?.sessionInactive === true;
    const wasPasswordChanged = location.state?.passwordChanged === true;
    const wasEmailChanged = location.state?.emailChanged === true;
    const stateMessage = typeof location.state?.message === "string" ? location.state.message : "";
    let flagExpired = false;
    let flagInactive = false;
    let flagPasswordChanged = false;
    let flagEmailChanged = false;
    let flagDeviceMismatch = false;
    let flagAccountInactive = false;
    try {
      // Full-page reloads (e.g. a 401 from the API layer) drop router state,
      // so the reason is also persisted in sessionStorage flags.
      flagExpired = window.sessionStorage.getItem("waterwise:session-expired") === "1";
      flagInactive = window.sessionStorage.getItem("waterwise:session-inactive") === "1";
      flagPasswordChanged = window.sessionStorage.getItem("waterwise:password-changed") === "1";
      flagEmailChanged = window.sessionStorage.getItem("waterwise:email-changed") === "1";
      flagDeviceMismatch = window.sessionStorage.getItem("waterwise:device-mismatch") === "1";
      flagAccountInactive = window.sessionStorage.getItem("waterwise:account-inactive") === "1";
    } catch {
      // Ignore storage failures.
    }
    // Persistent until the user taps anywhere; guarded for StrictMode remounts.
    // Password/email changes take priority over generic expiry: the session
    // was ended deliberately after a credential change, not timed out.
    if ((wasPasswordChanged || flagPasswordChanged) && !sessionNoticeShownRef.current) {
      sessionNoticeShownRef.current = true;
      toast.success("Password changed", stateMessage || "Your password has been changed successfully. Please sign in with your new password.", {
        dismissOnInteract: true,
        duration: 0,
      });
    } else if ((wasEmailChanged || flagEmailChanged) && !sessionNoticeShownRef.current) {
      sessionNoticeShownRef.current = true;
      toast.success("Email changed", stateMessage || "Your email address has been changed successfully. Please sign in again.", {
        dismissOnInteract: true,
        duration: 0,
      });
    } else if (flagDeviceMismatch && !sessionNoticeShownRef.current) {
      sessionNoticeShownRef.current = true;
      toast.error("New device detected", "Your session is bound to the device you signed in with. Please sign in again on this device.", {
        dismissOnInteract: true,
        duration: 0,
      });
    } else if (flagAccountInactive && !sessionNoticeShownRef.current) {
      sessionNoticeShownRef.current = true;
      toast.error("Account inactive", "This account is no longer active. Please contact the Sucol Water System office.", {
        dismissOnInteract: true,
        duration: 0,
      });
    } else if ((wasExpired || flagExpired || wasInactive || flagInactive) && !sessionNoticeShownRef.current) {
      sessionNoticeShownRef.current = true;
      if (wasInactive || flagInactive) {
        toast.warning("Signed out", "No activity for some time, so you were signed out. Please sign in again.", {
          dismissOnInteract: true,
          duration: 0,
        });
      } else {
        toast.error("Session expired", "Your session has ended. Please sign in again.", {
          dismissOnInteract: true,
          duration: 0,
        });
      }
    }
    if (wasExpired || wasInactive || wasPasswordChanged || wasEmailChanged) {
      navigate(".", { replace: true, state: null });
    }
    try {
      window.sessionStorage.removeItem("waterwise:session-inactive");
      window.sessionStorage.removeItem("waterwise:session-expired");
      window.sessionStorage.removeItem("waterwise:password-changed");
      window.sessionStorage.removeItem("waterwise:email-changed");
      window.sessionStorage.removeItem("waterwise:device-mismatch");
      window.sessionStorage.removeItem("waterwise:account-inactive");
    } catch {
      // Ignore storage failures.
    }
    // Clear one-time router state on mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionCheckComplete]);

  useEffect(() => {
    const applyCooldown = (until = readLoginCooldownUntil()) => {
      const remaining = Math.max(0, Math.ceil((Number(until) - Date.now()) / 1000));
      if (remaining > 0) {
        setLockUntil(Number(until));
        setLockSeconds(remaining);
        return;
      }
      setLockUntil(0);
      setLockSeconds(0);
      try {
        const storedUntil = readLoginCooldownUntil();
        if (storedUntil > 0 && storedUntil <= Date.now()) {
          window.localStorage.removeItem(LOGIN_COOLDOWN_KEY);
        }
      } catch {
        // Browser storage is optional; the backend still enforces the limit.
      }
    };

    const handleStorage = (event) => {
      if (event.key === LOGIN_COOLDOWN_KEY) {
        applyCooldown(Number(event.newValue) || 0);
      }
    };

    applyCooldown();
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  useEffect(() => {
    if (lockUntil <= 0) return undefined;
    const updateCountdown = () => {
      const storedUntil = readLoginCooldownUntil();
      const effectiveUntil = Math.max(lockUntil, storedUntil);
      if (effectiveUntil !== lockUntil) setLockUntil(effectiveUntil);
      const remaining = Math.max(0, Math.ceil((effectiveUntil - Date.now()) / 1000));
      setLockSeconds(remaining);
      if (remaining <= 0) {
        setLockUntil(0);
        try {
          if (readLoginCooldownUntil() <= Date.now()) {
            window.localStorage.removeItem(LOGIN_COOLDOWN_KEY);
          }
        } catch {
          // Browser storage is optional; the backend still enforces the limit.
        }
      }
    };
    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, [lockUntil]);

  useEffect(() => {
    if (!adminChallengeToken || !otpExpiresAt) return undefined;

    const updateCountdown = () => {
      setOtpSecondsLeft(Math.max(0, Math.ceil((otpExpiresAt - Date.now()) / 1000)));
    };

    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, [adminChallengeToken, otpExpiresAt]);

  // A server-issued 429 applies to the whole sign-in form for the full
  // Retry-After window. Changing the identifier must not bypass the cooldown.
  const isLoginLocked = lockSeconds > 0;

  const lockMessage = isLoginLocked
    ? `Too many authentication requests. Try again in ${Math.floor(lockSeconds / 60)}:${String(lockSeconds % 60).padStart(2, "0")}.`
    : "";

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    if (isLoginLocked) return;

    if (adminChallengeToken) {
      if (!/^\d{6}$/.test(otp)) {
        setMessage("Enter the 6-digit verification code.");
        setOtpError("Enter the 6-digit verification code.");
        return;
      }
      setIsSubmitting(true);
      setMessage("");
      setOtpError("");
      try {
        const result = await verifyAdminLoginOtp(adminChallengeToken, otp);
        const destination = accountDestinations[result.user?.role];
        if (!destination) {
          clearSession();
          throw new Error("This account does not have access to a WaterWise workspace.");
        }
        storeSession(result);
        noteSessionStored(result.user);
        window.dispatchEvent(new Event("waterwise:authentication-succeeded"));
        toast.success("Admin verified", "Welcome to the WaterWise admin portal.");
        confirmTrustedCookie();
        navigate(destination, { replace: true });
      } catch (error) {
        setMessage(error.message);
        setOtpError(error.message);
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    const trimmedIdentifier = identifier.trim();
    const nextIdentifierError = !trimmedIdentifier
      ? "Enter your email address or username."
      : trimmedIdentifier.includes("@") && !isValidEmail(trimmedIdentifier)
        ? "Enter a valid email address, such as name@example.com."
        : "";
    const nextPasswordError = !password
      ? "Enter your password."
      : "";

    setIdentifierError(nextIdentifierError);
    setPasswordError(nextPasswordError);

    if (nextIdentifierError || nextPasswordError) {
      setMessage("");
      requestAnimationFrame(() => {
        if (nextIdentifierError) {
          identifierRef.current?.focus();
        } else {
          passwordRef.current?.focus();
        }
      });
      return;
    }

    setIsSubmitting(true);
    setMessage("");
    setIdentifierError("");
    setPasswordError("");

    try {
      const result = await login({ email: trimmedIdentifier, password });
      if (result.requiresOtp) {
        setAdminChallengeToken(result.challengeToken);
        setMaskedEmail(result.maskedEmail);
        setOtp("");
        setOtpSecondsLeft(300);
        // eslint-disable-next-line react-hooks/purity -- event handler, not render
        setOtpExpiresAt(Date.now() + 5 * 60 * 1000);
        setPassword("");
        setMessage(result.message);
        setOtpError("");
        return;
      }
      const authenticatedRole = result.user?.role === "tenant"
        ? "consumer"
        : result.user?.role;
      const destination = accountDestinations[authenticatedRole];

      if (!destination) {
        clearSession();
        throw new Error("This account does not have access to a WaterWise workspace.");
      }

      const nextPath =
        authenticatedRole === "consumer" && result.user?.onboardingCompleted === false
          ? "/consumer/onboarding"
          : destination;

      storeSession(result);
      noteSessionStored(result.user);
      window.dispatchEvent(new Event("waterwise:authentication-succeeded"));
      toast.success("Signed in", `Welcome back, ${result.user?.username ?? "WaterWise user"}.`);
      navigate(nextPath, { replace: true });
    } catch (error) {
      const status = error.cause?.response?.status;
      const errorField = error.cause?.response?.data?.field;
      const retryAfterSeconds = Number(
        error.cause?.response?.data?.retryAfterSeconds ?? 0,
      );
      const isCredentialError =
        status === 401 ||
        /invalid (email|username|password|credentials)/i.test(error.message);

      if (status === 429 && retryAfterSeconds > 0) {
        // eslint-disable-next-line react-hooks/purity -- runs only after a submitted login request receives 429
        const now = Date.now();
        const requestedUntil = now + retryAfterSeconds * 1000;
        const nextUntil = Math.max(readLoginCooldownUntil(), requestedUntil);
        setLockUntil(nextUntil);
        setLockSeconds(Math.max(0, Math.ceil((nextUntil - now) / 1000)));
        try {
          window.localStorage.setItem(LOGIN_COOLDOWN_KEY, String(nextUntil));
        } catch {
          // Continue with in-memory cooldown if browser storage is unavailable.
        }
        setIdentifierError("");
        setPasswordError("");
        setMessage("");
      } else if (isCredentialError && errorField === "credentials") {
        setIdentifierError(INVALID_CREDENTIALS_MESSAGE);
        setPasswordError(INVALID_CREDENTIALS_MESSAGE);
        setMessage("");
        requestAnimationFrame(() => passwordRef.current?.focus());
      } else if (isCredentialError) {
        setIdentifierError(INVALID_CREDENTIALS_MESSAGE);
        setPasswordError(INVALID_CREDENTIALS_MESSAGE);
        setMessage("");
        requestAnimationFrame(() => passwordRef.current?.focus());
      } else {
        const nextMessage = error.message || "We couldn't sign you in. Try again.";
        setMessage(nextMessage);
        toast.error("Sign-in failed", nextMessage);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const otpCountdown = `${Math.floor(otpSecondsLeft / 60)}:${String(otpSecondsLeft % 60).padStart(2, "0")}`;

  const [otpSuccess, setOtpSuccess] = useState(false);

  // After a successful admin OTP verification the backend sets an HttpOnly
  // trust cookie. Confirm it stuck: if this browser won't persist/send it
  // (blocked cookies, mismatched localhost vs 127.0.0.1 host), the next
  // login would ask for OTP again — warn now instead of failing silently.
  const confirmTrustedCookie = async () => {
    try {
      const result = await fetchTrustedDevices();
      const devices = result.devices ?? [];
      if (!devices.some((device) => device.isCurrent)) {
        toast.warning(
          "Browser not remembered",
          "This browser did not save the trusted-device cookie, so the next sign-in will ask for a code again. Allow cookies for this site and use the same address (localhost or 127.0.0.1) every time.",
          { dismissOnInteract: true, duration: 0 },
        );
      }
    } catch {
      // Non-fatal: the sign-in itself already succeeded.
    }
  };

  const handleAutoVerifyOtp = async (otpValue) => {
    if (!/^\d{6}$/.test(otpValue)) return;
    setIsSubmitting(true);
    setMessage("");
    setOtpError("");
    try {
      const result = await verifyAdminLoginOtp(adminChallengeToken, otpValue);
      const destination = accountDestinations[result.user?.role];
      if (!destination) {
        clearSession();
        throw new Error("This account does not have access to a WaterWise workspace.");
      }
      storeSession(result);
      noteSessionStored(result.user);
      window.dispatchEvent(new Event("waterwise:authentication-succeeded"));
      setOtpSuccess(true);
      toast.success("Admin verified", "Welcome to the WaterWise admin portal.");
      confirmTrustedCookie();
      setTimeout(() => navigate(destination, { replace: true }), 600);
    } catch (error) {
      setMessage(error.message);
      setOtpError(error.message);
      setOtp("");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResendOtp = async () => {
    if (isResending || otpSecondsLeft > 0) return;
    setIsResending(true);
    setMessage("");
    setOtpError("");
    try {
      const result = await resendAdminLoginOtp(adminChallengeToken);
      setAdminChallengeToken(result.challengeToken);
      setMaskedEmail(result.maskedEmail);
      setOtp("");
      setOtpSecondsLeft(300);
      setOtpExpiresAt(Date.now() + 5 * 60 * 1000);
      setMessage(result.message);
    } catch (error) {
      const retryAfterSeconds = Number(error.cause?.response?.data?.retryAfterSeconds ?? 0);
      if (retryAfterSeconds > 0) {
        setOtpSecondsLeft(retryAfterSeconds);
        setOtpExpiresAt(Date.now() + retryAfterSeconds * 1000);
      }
      setMessage(error.message);
      setOtpError(error.message);
    } finally {
      setIsResending(false);
    }
  };

  return (
    <main className="flex min-h-screen flex-col bg-canvas bg-gradient-to-b from-water-50 to-transparent px-5 py-8 font-sans text-slate-900 sm:px-8 sm:py-12">
      <div className="m-auto flex w-full max-w-3xl flex-col items-center">
      <section className="flex w-full max-w-md flex-col items-center">
        <img
          alt="Sucol WaterWise logo"
          className="h-[102px] w-auto sm:h-[118px]"
          src="/Sucol_logo.webp"
        />
        <h1 className="mt-4 text-center text-xl font-extrabold leading-tight tracking-[-0.04em] text-slate-900 sm:text-2xl">
          {adminChallengeToken ? "Verify admin sign in" : "Sign in to your account"}
        </h1>
        <p className="mt-3 text-center text-sm leading-6 text-slate-500">
          {adminChallengeToken ? <>Enter the code sent to <strong>{maskedEmail}</strong>. It expires in 5 minutes.</> : "Use the credentials assigned to your WaterWise account."}
        </p>
        <div className="ww-glass-strong mt-8 w-full rounded-2xl bg-white p-6 sm:p-8">
          <form aria-busy={isSubmitting} className="space-y-5" onSubmit={handleSubmit}>
            {!adminChallengeToken && <div>
              <label
                className="text-sm font-semibold text-slate-900"
                htmlFor="login-identifier"
              >
                Email or username
              </label>
              <div className="relative mt-2">
                <FiMail aria-hidden="true" className={`pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 ${identifierError ? "text-red-500" : "text-slate-400"}`} />
                <input
                  aria-describedby={identifierError
                    ? identifierError === INVALID_CREDENTIALS_MESSAGE
                      ? "login-credentials-error"
                      : "login-identifier-error"
                    : undefined}
                  aria-invalid={Boolean(identifierError)}
                  autoComplete="username"
          className="ww-field py-3 pl-12 pr-4 text-sm"
          disabled={isSubmitting || isLoginLocked}
          id="login-identifier"
                  onChange={(event) => {
                    setIdentifier(event.target.value);
                    if (
                      identifierError === INVALID_CREDENTIALS_MESSAGE &&
                      passwordError === INVALID_CREDENTIALS_MESSAGE
                    ) {
                      setIdentifierError("");
                      setPasswordError("");
                    } else if (identifierError) {
                      setIdentifierError("");
                    }
                    if (message) setMessage("");
                  }}
                  placeholder="name@sucolwater.gov"
                  ref={identifierRef}
                  type="text"
                  value={identifier}
                />
              </div>
              {identifierError && identifierError !== INVALID_CREDENTIALS_MESSAGE && (
                <p className="mt-2 text-[13px] font-semibold text-red-700" id="login-identifier-error">
                  {identifierError}
                </p>
              )}
            </div>}

            {!adminChallengeToken && <div>
              <div className="flex items-center justify-between gap-3">
                <label className="text-sm font-semibold text-slate-900" htmlFor="login-password">Password</label>
                <Link className="text-sm font-bold text-water-700 hover:text-water-900" to="/forgot-password">Forgot password?</Link>
              </div>
              <div className="relative mt-2">
                <FiLock aria-hidden="true" className={`pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 ${passwordError ? "text-red-500" : "text-slate-400"}`} />
                <input
                  aria-describedby={passwordError
                    ? passwordError === INVALID_CREDENTIALS_MESSAGE
                      ? "login-credentials-error"
                      : "login-password-error"
                    : undefined}
                  aria-invalid={Boolean(passwordError)}
                  autoComplete="current-password"
          className="ww-field py-3 pl-12 pr-12 text-sm"
          disabled={isSubmitting || isLoginLocked}
          id="login-password"
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (
                      identifierError === INVALID_CREDENTIALS_MESSAGE &&
                      passwordError === INVALID_CREDENTIALS_MESSAGE
                    ) {
                      setIdentifierError("");
                      setPasswordError("");
                    } else if (passwordError) {
                      setPasswordError("");
                    }
                    if (message) setMessage("");
                  }}
                  placeholder="Enter password"
                  ref={passwordRef}
                  type={showPassword ? "text" : "password"}
                  value={password}
                />
                <button
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  className="absolute inset-y-0 right-0 flex w-12 items-center justify-center rounded-r-xl text-slate-500 transition hover:text-water-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-water-600"
                  disabled={isSubmitting || isLoginLocked}
                  onClick={() => setShowPassword((visible) => !visible)}
                  type="button"
                >
                  {showPassword ? (
                    <FiEyeOff aria-hidden="true" className="h-5 w-5" />
                  ) : (
                    <FiEye aria-hidden="true" className="h-5 w-5" />
                  )}
                </button>
              </div>
              {passwordError && (
                <p
                  className="mt-2 text-[13px] font-semibold text-red-700"
                  id={passwordError === INVALID_CREDENTIALS_MESSAGE
                    ? "login-credentials-error"
                    : "login-password-error"}
                >
                  {passwordError}
                </p>
              )}
            </div>}

            {!adminChallengeToken && (
            <button
              className="ww-primary-button flex min-h-12 w-full items-center justify-center gap-2 px-5 py-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-water-600 focus-visible:ring-offset-2 disabled:cursor-default disabled:bg-water-500 disabled:opacity-90"
              disabled={isSubmitting || isLoginLocked}
              style={{ cursor: isSubmitting || isLoginLocked ? "default" : undefined }}
              type="submit"
            >
              {isSubmitting && <FiLoader aria-hidden="true" className="h-5 w-5 animate-spin" />}
              {isSubmitting ? "Signing in…" : "Sign in"}
            </button>
            )}

            <span aria-live="polite" className="sr-only" role="status">
              {isSubmitting ? (adminChallengeToken ? "Verifying admin code. Please wait." : "Signing in. Please wait.") : ""}
            </span>

            {adminChallengeToken && (
              <div>
                <label className="text-sm font-semibold text-slate-900" id="admin-login-otp-label">Verification code</label>
                <div className="mt-3">
                  <OtpInput
                    disabled={isSubmitting || otpSecondsLeft === 0}
                    id="admin-login-otp"
                    invalid={Boolean(otpError)}
                    onChange={(nextOtp) => { setOtp(nextOtp); setMessage(""); setOtpError(""); setOtpSuccess(false); }}
                    onAutoVerify={handleAutoVerifyOtp}
                    success={otpSuccess}
                    value={otp}
                  />
                </div>
                <p aria-live="polite" className={`mt-3 text-[13px] font-semibold ${otpSecondsLeft > 0 ? "text-slate-500" : "text-red-600"}`}>
                  {otpSecondsLeft > 0 ? `Time remaining: ${otpCountdown}` : "This verification code has expired. Request a new code below."}
                </p>
                {otpSecondsLeft === 0 && (
                  <button
                    className="mt-3 text-sm font-bold text-water-700 transition hover:text-water-900 disabled:cursor-not-allowed disabled:text-slate-400"
                    disabled={isSubmitting || isResending}
                    onClick={handleResendOtp}
                    type="button"
                  >
                    {isResending ? "Sending new code…" : "Resend code"}
                  </button>
                )}
              </div>
            )}

            {lockMessage && (
              <p className="rounded-xl bg-red-50 px-4 py-3 text-sm font-semibold text-red-700" role="alert">
                {lockMessage}
              </p>
            )}

            {message && (
              <p
                className="rounded-xl bg-slate-50 px-4 py-3 text-sm text-center font-medium text-slate-900"
                role="status"
              >
                {message}
              </p>
            )}
            {adminChallengeToken && (
              <button className="w-full text-sm font-bold text-water-700 hover:text-water-900" disabled={isSubmitting || isResending} onClick={() => { setAdminChallengeToken(""); setMaskedEmail(""); setOtp(""); setOtpExpiresAt(null); setOtpSecondsLeft(300); setMessage(""); setOtpError(""); }} type="button">Back to sign in</button>
            )}
          </form>
        </div>
        <ul className="mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs font-medium text-slate-500">
          <li className="flex items-center gap-1.5"><FiShield aria-hidden="true" className="h-3.5 w-3.5 text-water-700" /> OTP protected</li>
          <li className="flex items-center gap-1.5"><FiLock aria-hidden="true" className="h-3.5 w-3.5 text-water-700" /> Encrypted session</li>
          <li className="flex items-center gap-1.5"><FiCheckCircle aria-hidden="true" className="h-3.5 w-3.5 text-water-700" /> Barangay verified</li>
        </ul>
      </section>
        <footer className="mt-8 w-full rounded-2xl border border-slate-200 bg-white/80 px-4 py-3 shadow-sm sm:px-6 sm:py-4">
          <ul className="grid gap-1 sm:grid-cols-3 sm:gap-2">
            <li className="flex items-center gap-3 rounded-xl px-2 py-2 sm:flex-col sm:gap-1.5 sm:px-1 sm:py-2 sm:text-center">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-water-50 text-water-700"><FiMapPin aria-hidden="true" className="h-4 w-4" /></span>
              <span className="min-w-0 sm:text-center">
                <span className="block text-sm font-semibold text-slate-900">Sucol Water System office</span>
                <span className="block text-xs text-slate-500">Barangay Sucol</span>
              </span>
            </li>
            <li className="flex items-center gap-3 rounded-xl px-2 py-2 sm:flex-col sm:gap-1.5 sm:px-1 sm:py-2 sm:text-center">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-water-50 text-water-700"><FiClock aria-hidden="true" className="h-4 w-4" /></span>
              <span className="min-w-0 sm:text-center">
                <span className="block text-sm font-semibold text-slate-900">Open Mon–Fri</span>
                <span className="block text-xs text-slate-500">8:00am – 5:00pm</span>
              </span>
            </li>
            <li className="flex items-center gap-3 rounded-xl px-2 py-2 sm:flex-col sm:gap-1.5 sm:px-1 sm:py-2 sm:text-center">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-water-50 text-water-700"><FiHelpCircle aria-hidden="true" className="h-4 w-4" /></span>
              <span className="min-w-0 sm:text-center">
                <span className="block text-sm font-semibold text-slate-900">Need account help?</span>
                <span className="block text-xs text-slate-500">Our staff will assist you in person</span>
              </span>
            </li>
          </ul>
        </footer>
      </div>
    </main>
  );
}
