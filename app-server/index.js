import "dotenv/config";
import "express-async-errors";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import express from "express";
import helmet from "helmet";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import rateLimit from "express-rate-limit";
import {
  buildGoogleAuthorizationUrl,
  DRIVE_FILE_SCOPE,
  exchangeAuthorizationCode,
  fetchGoogleUserInfo,
  getFrontendBaseUrl,
  getGoogleClientId,
  getServiceAccountPrivateKey,
  createPkcePair,
  refreshAccessToken,
} from "./google-client.js";
import { validateMappingRequestBody, validateUsdMandatory, validateRequiredFields, isNonHideableField } from "./validation.js";
import { normalizeFxDate, resolveFxRates } from "./fx-rates.js";
import {
  createSpreadsheet,
  appendExpenseRow,
  addExpenseRow,
  updateExpenseRow,
  moveExpenseRow,
  deleteLastExpenseRow,
  loadExpenses,
  getExpenseRowCount,
  parseSpreadsheetUrl,
  getSpreadsheetFileMeta,
  getSpreadsheetModifiedTime,
  validateSpreadsheet,
  hasExactItemSet,
  insertCurrencyColumnInSheet,
  insertCustomColumnInSheet,
  renameColumnInSheet,
  reorderCustomColumnsInSheet,
  reorderCurrencyColumnsInSheet,
  isCustomColumnEmpty,
  deleteColumnFromSheet,
  findColumnIndex,
  detectConfigSheet,
  readExpensesSheetHeader,
  writeConfigSheetMapping,
  findExpenseStartRow,
  getCachedStructureReport,
  invalidateSheetStructureCache,
  DEFAULT_CUSTOM_COLUMNS,
  MAX_CUSTOM_COLUMNS,
  MAX_OPTIONAL_CURRENCIES,
  validateColumnName,
  VALID_CURRENCY_CODES,
  DRIVE_ACCESS_MISSING_MESSAGE,
} from "./google-sheets.js";
import {
  checkDatabaseHealth,
  createGracefulShutdown,
  createErrorHandler,
  createRequireAuthenticatedUser,
  createRequireIdentityAuthenticatedUser,
  createShutdownGuard,
  destroySession,
  requireAppAdmin,
  isAppAdminEmail,
  requireEditAccess,
  requireGuest,
  requireOwner,
  safelyDestroySession,
} from "./resilience.js";
import {
  getUserRecord,
  updateUserRecord,
  saveValidatedConnection,
  reserveConnectionChange,
  disconnectValidatedConnection,
  saveFxRateBackup,
  getLatestFxRateBackup,
  getHiddenColumns,
  setColumnVisibility,
  renameVisibilityEntry,
  hasOwnIndependentSetup,
  defaultsConflict,
  withSetupDefaultsLock,
  writeSetupDefaults,
  markOnboardingTourSeen,
} from "./store.js";
import {
  addShare,
  getShareForGuest,
  listSharesForOwner,
  removeShare,
  removeShareAsGuest,
  updateShareAccessLevel,
} from "./sharing.js";
import { sendShareGrantedEmail, sendShareRevokedEmail } from "./email.js";
import { startAnalyticsDelivery, triggerAnalyticsDelivery } from "./analytics.js";
import logger, { startWarningDigestScheduler, listLogFiles, readLogEntries, logRouteError } from "./logger.js";
import pool from "./db.js";
import { injectPosthogKey, serializeError } from "./utils.js";
import { getContext, runWithContext, requestSummary } from "./request-context.js";
import { createBlockedPathGuard } from "./blocked-paths.js";
import {
  cleanupUsageTracking,
  endUsageSession,
  getAdminUsageMetrics,
  getOrCreateBrowserId,
  createUsageEnvelope,
  verifyUsageEnvelope,
  hasUsageEventReceipt,
  heartbeatUsageTracking,
  initializeUsageTracking,
  isUsageScreen,
  recordUsageActivity,
} from "./usage.js";

const EMULATE_FAILURES = false;  // use 'true' if need to emulate some random errors in backend logic
const FAILURE_PROBABILITY = 0.1; // % of requests will fail with a 500 error when EMULATE_FAILURES is true.
function emulateFailure(endpoint) {
  if (EMULATE_FAILURES) {
    const r = crypto.randomInt(0, 1_000_000) / 1_000_000;
    if (r <= FAILURE_PROBABILITY) {
      logger.debug(`Going to throw a simulated exception (prob=${r}, threshold=${FAILURE_PROBABILITY})...`);
      throw new Error(`Test error raised, endpoint ${endpoint}`);
    }
  }
}

const PgSession = connectPgSimple(session);
const app = express();
app.set("trust proxy", 1);

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "https://apis.google.com", "https://us-assets.i.posthog.com"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "https://lh3.googleusercontent.com"],
        connectSrc: ["'self'", "https://us.i.posthog.com", "https://us-assets.i.posthog.com"],
        frameSrc: ["https://docs.google.com", "https://drive.google.com"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
      },
    },
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  }),
);

const port = Number(process.env.PORT ?? 3001);
const shutdownTimeoutMs = 10_000;
const maxApiJsonBodySize = process.env.API_JSON_BODY_LIMIT?.trim() || "10mb";

let isShuttingDown = false;
let server;
let signalHandlersRegistered = false;

function validateStartupEnv() {
  const missing = [];

  if (!getGoogleClientId()) {
    missing.push("GOOGLE_CLIENT_ID");
  }

  ["GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI", "GOOGLE_API_KEY", "FRONTEND_BASE_URL", "SESSION_SECRET", "DATABASE_URL"].forEach(
    (name) => {
      if (!process.env[name]?.trim()) {
        missing.push(name);
      }
    },
  );

  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }
}

validateStartupEnv();

// Logged (not just thrown) so the alert email goes out; the delay lets that fire-and-forget send finish before exit.
async function validateServiceAccountKey() {
  try {
    getServiceAccountPrivateKey();
  } catch (error) {
    const { message, stack } = serializeError(error);
    logger.error("startup_invalid_service_account_key", { event: "startup_invalid_service_account_key", error: message, stack });
    await new Promise((resolve) => setTimeout(resolve, 3000));
    throw error;
  }
}

await validateServiceAccountKey();

// Number of months of recent expense data loaded in Phase 1 (blocking).
// Older data is fetched in the background after the UI is ready (Phase 2).
// Override via EXPENSE_RECENT_MONTHS env var if needed.
const RECENT_MONTHS = Number.parseInt(process.env.EXPENSE_RECENT_MONTHS ?? "24", 10);

app.use((req, res, next) => {
  const requestId = crypto.randomUUID();
  const startedAt = process.hrtime.bigint();

  return runWithContext({ requestId, userId: 0, ownerUserId: null, request: requestSummary(req) }, () => {
    req.requestId = requestId;
    res.setHeader("X-Request-Id", requestId);

    res.on("finish", () => {
      const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
      logger.info("http_request", {
        event: "http_request",
        requestId,
        method: req.method,
        path: req.path,
        statusCode: res.statusCode,
        durationMs: Number(elapsedMs.toFixed(2)),
        shuttingDown: isShuttingDown,
      });
    });

    next();
  });
});

app.use(createBlockedPathGuard({ logger }));
// Mounted after the request context so body-parse errors carry a requestId and request details.
app.use("/api", express.json({ limit: maxApiJsonBodySize }));

app.get("/api/health", async (_req, res) => {
  const health = await checkDatabaseHealth(pool);
  const ok = health.ok && !isShuttingDown;

  res.status(ok ? 200 : 503).json({
    ...health,
    ok,
    checks: {
      ...health.checks,
      shutdown: isShuttingDown ? "in_progress" : "ready",
    },
  });
});

const isProduction = process.env.NODE_ENV === "production";
const distPath = path.resolve(process.cwd(), "dist");

if (isProduction) {
  app.use(express.static(distPath, { index: false }));
}

app.use(
  session({
    store: new PgSession({
      pool,
      tableName: "sessions",
      pruneSessionInterval: 60 * 15,
    }),
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.FRONTEND_BASE_URL?.startsWith("https"),
      maxAge: 30 * 24 * 60 * 60 * 1000,
    },
  }),
);

app.use((req, res, next) => {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    if (req.headers["x-requested-with"] !== "fetch") {
      res.status(403).json({ message: "Forbidden." });
      return;
    }
  }
  next();
});

function getUserSession(req) {
  return req.session.userEmail
    ? { email: req.session.userEmail, givenName: req.session.userGivenName ?? null, picture: req.session.userPicture ?? null }
    : null;
}

const identityAuthOptions = {
  getUserSession,
  getUserRecord,
  destroySessionState: safelyDestroySession,
};
const requireIdentityAuthenticatedUser = createRequireIdentityAuthenticatedUser(identityAuthOptions);
const requireAuthenticatedUser = createRequireAuthenticatedUser({
  ...identityAuthOptions,
  getShareForGuest,
});

async function getAuthorizedAccessToken(userRecord) {
  if (userRecord.accessToken && userRecord.accessTokenExpiresAt > Date.now() + 60_000) {
    return userRecord.accessToken;
  }

  if (!userRecord.refreshToken) {
    throw new Error("Session has expired and no refresh token is available.");
  }

  const refreshed = await refreshAccessToken(userRecord.refreshToken);
  const updatedUser = await updateUserRecord(userRecord.email, (current) => ({
    ...current,
    accessToken: refreshed.access_token,
    accessTokenExpiresAt: Date.now() + (refreshed.expires_in ?? 3600) * 1000,
    refreshToken: refreshed.refresh_token ?? current.refreshToken,
  }));

  return updatedUser.accessToken;
}

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Too many authentication attempts. Please try again later." },
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Too many requests. Please slow down." },
});

const activityLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Too many activity events. Please retry shortly." },
});

const adminLogsLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Too many requests. Please slow down." },
});

app.use(createShutdownGuard({ isShuttingDown: () => isShuttingDown, excludedPaths: ["/api/health"] }));
app.use("/api/auth/login", authLimiter);
app.use("/api/auth/callback", authLimiter);
app.use("/api/admin/logs", adminLogsLimiter);
app.use("/api/admin/metrics", adminLogsLimiter);
app.use("/api/activity", activityLimiter);
app.use("/api/admin", (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
app.use(["/logs", "/logs.js"], (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
app.use("/api/", (req, res, next) => {
  if (req.path === "/health") {
    next();
    return;
  }

  apiLimiter(req, res, next);
});

app.get("/api/auth/login", (req, res) => {
  try {
    const state = crypto.randomUUID();
    const { verifier, challenge } = createPkcePair();
    req.session.oauthState = state;
    req.session.codeVerifier = verifier;
    res.redirect(buildGoogleAuthorizationUrl({ state, codeChallenge: challenge }));
  } catch (error) {
    logRouteError(req, "auth_login_failed", error);
    res.status(500).send((error).message);
  }
});

app.get("/api/auth/callback", async (req, res) => {
  try {
    const { code, state, error } = req.query;

    if (error) {
      res.redirect(`${getFrontendBaseUrl()}/?error=${encodeURIComponent(String(error))}`);
      return;
    }

    if (
      typeof code !== "string" ||
      typeof state !== "string" ||
      state !== req.session.oauthState ||
      !req.session.codeVerifier
    ) {
      res.redirect(`${getFrontendBaseUrl()}/?error=${encodeURIComponent("OAuth callback validation failed.")}`);
      return;
    }

    const tokenPayload = await exchangeAuthorizationCode({
      code,
      codeVerifier: req.session.codeVerifier,
    });

    const userInfo = await fetchGoogleUserInfo(tokenPayload.access_token);

    // Google lets users untick Drive access at consent. Bail out before storing the token so it can't
    // replace a working one. Guests are exempt: they work on the owner's token.
    const hasDriveAccess = tokenPayload.scope?.split(" ").includes(DRIVE_FILE_SCOPE);
    if (!hasDriveAccess && !(await getShareForGuest(userInfo.email))) {
      logger.warn("auth_callback: Drive access not granted", { event: "drive_scope_not_granted" });
      res.redirect(`${getFrontendBaseUrl()}/?error=${encodeURIComponent(DRIVE_ACCESS_MISSING_MESSAGE)}`);
      return;
    }

    const now = Date.now();

    const updatedUser = await updateUserRecord(userInfo.email, (current) => ({
      ...current,
      email: userInfo.email,
      accessToken: tokenPayload.access_token,
      accessTokenExpiresAt: now + (tokenPayload.expires_in ?? 3600) * 1000,
      refreshToken: tokenPayload.refresh_token ?? current.refreshToken,
      lastAuthenticatedAt: now,
      lastActivityAt: now,
      spreadsheetUrl: current.spreadsheetUrl ?? null,
      spreadsheetId: current.spreadsheetId ?? null,
    }));

    getContext().userId = updatedUser.id;
    req.session.regenerate((err) => {
      if (err) {
        res.redirect(`${getFrontendBaseUrl()}/?error=${encodeURIComponent("Session regeneration failed.")}`);
        return;
      }
      req.session.userEmail = userInfo.email;
      req.session.userId = updatedUser.id;
      req.session.userGivenName = userInfo.given_name ?? null;
      req.session.userFullName  = userInfo.name ?? null;
      req.session.userPicture = userInfo.picture ?? null;
      req.session.authentication = { id: crypto.randomUUID(), timestamp: now };
      if (updatedUser.isNewUser === true) triggerAnalyticsDelivery();
      res.redirect(`${getFrontendBaseUrl()}/home`);
    });
  } catch (callbackError) {
    logRouteError(req, "auth_callback_failed", callbackError);
    res.redirect(
      `${getFrontendBaseUrl()}/?error=${encodeURIComponent((callbackError).message)}`,
    );
  }
});

app.get("/api/auth/session", async (req, res) => {
  const sessionUser = getUserSession(req);
  if (!sessionUser) {
    res.json({ authenticated: false });
    return;
  }

  try {
    const userRecord = await getUserRecord(sessionUser.email);
    if (!userRecord) {
      await safelyDestroySession(req.session, "Failed to clear missing stored session.");
      res.json({ authenticated: false });
      return;
    }

    const share = await getShareForGuest(sessionUser.email);
    let isGuest = false;
    let guestAccessLevel = null;
    let ownerEmail = null;
    let configStatus = "ok";

    if (share) {
      const ownerRecord = await getUserRecord(share.ownerEmail);
      isGuest = true;
      guestAccessLevel = share.accessLevel;
      ownerEmail = share.ownerEmail;
      configStatus = ownerRecord && ownerRecord.spreadsheetId ? "ok" : "shared_config_invalid";
    }

    res.json({
      authenticated: true,
      session: {
        email: userRecord.email,
        givenName: sessionUser.givenName,
        picture: sessionUser.picture,
        lastAuthenticatedAt: userRecord.lastAuthenticatedAt,
        lastActivityAt: userRecord.lastActivityAt,
        isGuest,
        guestAccessLevel,
        ownerEmail,
        configStatus,
        isAppAdmin: isAppAdminEmail(userRecord.email),
        onboardingTourSeen: !!userRecord.onboardingTourSeenAt,
        authentication: req.session.authentication ?? null,
      },
    });
  } catch (error) {
    logRouteError(req, "auth_session_failed", error);
    res.status(500).json({ message: "Unable to load your session right now. Please try again." });
  }
});

app.post("/api/auth/logout", async (req, res) => {
  try {
    if (req.session.userEmail) {
      const userRecord = await getUserRecord(req.session.userEmail);
      if (userRecord) {
        const browserId = getOrCreateBrowserId(req, res);
        await endUsageSession(userRecord.id, browserId, req.sessionID);
      }
    }
  } catch (error) {
    logRouteError(req, "auth_logout_tracking_failed", error);
  }
  try {
    await destroySession(req.session);
    res.status(204).end();
  } catch (error) {
    logRouteError(req, "auth_logout_failed", error);
    res.status(500).json({ message: "Unable to sign out right now. Please try again." });
  }
});

app.get("/api/config", requireAuthenticatedUser, async (req, res) => {
  const configRecord = req.configRecord;
  if (!configRecord.spreadsheetId || !configRecord.spreadsheetUrl) {
    res.json({ config: null });
    return;
  }

  try {
    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const { mode: configMode, mapping = null, reason: configModeReason, predefinedCategories = [] } =
      await detectConfigSheet(accessToken, configRecord.spreadsheetId);

    const report = await validateSpreadsheet(accessToken, configRecord.spreadsheetId, mapping);
    if (!configRecord.connectionValidatedAt && !req.isGuest) {
      const validation = await saveValidatedConnection(req.userRecord.id, configRecord.spreadsheetId, configRecord.spreadsheetUrl, "unknown", null, configRecord.spreadsheetId);
      if (validation.stale) {
        res.status(409).json({ message: "Your spreadsheet changed during validation. Reload the page." });
        return;
      }
    }

    let hiddenColumns = [];
    try {
      hiddenColumns = await getHiddenColumns(configRecord.id, configRecord.spreadsheetId);
    } catch {
      // Table may not exist yet before migration — fall back to empty.
    }

    res.json({
      config: {
        email: configRecord.email,
        spreadsheetId: configRecord.spreadsheetId,
        spreadsheetUrl: configRecord.spreadsheetUrl,
        sheetName: "Expenses",
        currencies: report.sheetCurrencies,
        customColumns: report.customColumns,
        configMode,
        predefinedCategories,
        hiddenColumns,
        isGuest: req.isGuest,
        accessLevel: req.accessLevel,
        ownerEmail: req.isGuest ? configRecord.email : null,
        connectionOrigin: req.isGuest ? null : configRecord.connectionOrigin ?? null,
        ...(configModeReason ? { configModeReason } : {}),
      },
    });
  } catch (error) {
    logRouteError(req, "config_get_failed", error);
    res.status(500).json({ message: (error).message });
  }
});

app.get("/api/config/defaults", requireAuthenticatedUser, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    if (!req.configRecord.spreadsheetId) {
      res.status(400).json({ message: "Spreadsheet is not configured." });
      return;
    }
    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const snapshot = await withSetupDefaultsLock(req.configRecord.id, req.configRecord.spreadsheetId, async (client, current) => {
      const { mapping = null } = await detectConfigSheet(accessToken, req.configRecord.spreadsheetId);
      const report = await validateSpreadsheet(accessToken, req.configRecord.spreadsheetId, mapping);
      const entries = Object.entries(current.values).filter(([field]) => field === "Spent For" || report.customColumns.includes(field));
      return entries.length === Object.keys(current.values).length
        ? current
        : writeSetupDefaults(client, req.configRecord.id, Object.fromEntries(entries));
    });
    res.json(req.query.version === snapshot.version ? { unchanged: true, version: snapshot.version } : snapshot);
  } catch (error) {
    logRouteError(req, "defaults_get_failed", error);
    res.status(error.status ?? 500).json({ message: error.status ? error.message : "Unable to load defaults.", code: error.code });
  }
});

app.patch("/api/config/defaults", requireAuthenticatedUser, requireEditAccess, async (req, res) => {
  const { field, value, expectedVersion } = req.body ?? {};
  if (typeof field !== "string" || !field.trim() || field.length > 30 ||
      (value !== null && (typeof value !== "string" || !value.trim() || value.length > 50_000)) ||
      typeof expectedVersion !== "string" || !/^(0|[1-9]\d{0,18})$/.test(expectedVersion) ||
      BigInt(expectedVersion) > 9223372036854775807n ||
      Object.keys(req.body).some((key) => !["field", "value", "expectedVersion"].includes(key))) {
    res.status(400).json({ message: "Provide an eligible field, a nonblank value (up to 50000 characters) or null, and a valid version." });
    return;
  }
  if (!req.configRecord.spreadsheetId) {
    res.status(400).json({ message: "Spreadsheet is not configured." });
    return;
  }
  try {
    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const result = await withSetupDefaultsLock(req.configRecord.id, req.configRecord.spreadsheetId, async (client, snapshot) => {
      if (expectedVersion !== snapshot.version) throw defaultsConflict();
      const { mapping = null } = await detectConfigSheet(accessToken, req.configRecord.spreadsheetId);
      const report = await validateSpreadsheet(accessToken, req.configRecord.spreadsheetId, mapping);
      if (field !== "Spent For" && !report.customColumns.includes(field)) {
        throw Object.assign(new Error("Defaults are available only for Spent For and current custom columns."), { status: 400 });
      }
      const values = { ...snapshot.values };
      if (value === null) delete values[field];
      else Object.defineProperty(values, field, { value: value.trim(), enumerable: true, configurable: true, writable: true });
      return writeSetupDefaults(client, req.configRecord.id, values);
    });
    res.json(result);
  } catch (error) {
    logRouteError(req, "defaults_update_failed", error);
    res.status(error.status ?? 500).json({ message: error.status ? error.message : "Unable to save defaults.", code: error.code });
  }
});

app.patch("/api/config/column-visibility", requireAuthenticatedUser, requireOwner, async (req, res) => {
  emulateFailure(req.path);

  if (!req.configRecord.spreadsheetId) {
    res.status(400).json({ message: "Spreadsheet is not configured." });
    return;
  }

  const field = String(req.body?.field ?? "").trim();
  const hidden = req.body?.hidden;

  if (!field || field.length > 30) {
    res.status(400).json({ message: "field must be a non-empty string of at most 30 characters." });
    return;
  }
  if (typeof hidden !== "boolean") {
    res.status(400).json({ message: "hidden must be a boolean." });
    return;
  }

  if (isNonHideableField(field)) {
    res.status(400).json({ message: `"${field}" is a mandatory field and cannot be hidden.` });
    return;
  }

  try {
    await setColumnVisibility(req.configRecord.id, req.configRecord.spreadsheetId, field, hidden);
    const hiddenColumns = await getHiddenColumns(req.configRecord.id, req.configRecord.spreadsheetId);
    res.json({ hiddenColumns });
  } catch (error) {
    logRouteError(req, "column_visibility_update_failed", error);
    res.status(500).json({ message: (error).message });
  }
});

app.post("/api/config", requireAuthenticatedUser, requireOwner, async (req, res) => {
  emulateFailure(req.path);
  try {
    const spreadsheetUrl = String(req.body?.spreadsheetUrl ?? "").trim();
    const spreadsheetId = parseSpreadsheetUrl(spreadsheetUrl);
    if (!spreadsheetId) {
      res.status(400).json({ message: "Provide a valid Google Sheets link before saving." });
      return;
    }

    const connectionRevision = await reserveConnectionChange(req.userRecord.id);
    const accessToken = await getAuthorizedAccessToken(req.configRecord);

    // Validate the candidate before replacing the user's established connection.
    // Mapping repair receives the candidate explicitly and never activates it.
    // Detect any existing Config sheet and validate using its mapping so config-driven sheets pass.
    const { mode: configMode, mapping = null, reason: configModeReason, predefinedCategories = [] } =
      await detectConfigSheet(accessToken, spreadsheetId);

    const setupReport = await validateSpreadsheet(accessToken, spreadsheetId, mapping);
    const savedConnection = await saveValidatedConnection(req.userRecord.id, spreadsheetId, spreadsheetUrl, "existing", connectionRevision);
    if (savedConnection.stale) {
      res.status(409).json({ message: "A newer setup change was completed. Reload setup before trying again." });
      return;
    }
    const updatedUser = { ...req.userRecord, spreadsheetId, spreadsheetUrl, connectionOrigin: savedConnection.origin, connectionValidatedAt: new Date() };
    const hiddenColumns = await getHiddenColumns(updatedUser.id, spreadsheetId);

    res.json({
      config: {
        email: updatedUser.email,
        spreadsheetId: updatedUser.spreadsheetId,
        spreadsheetUrl: updatedUser.spreadsheetUrl,
        sheetName: "Expenses",
        currencies: setupReport.sheetCurrencies,
        customColumns: setupReport.customColumns,
        configMode,
        predefinedCategories,
        hiddenColumns,
        isGuest: false,
        accessLevel: req.accessLevel,
        ownerEmail: null,
        connectionOrigin: savedConnection.origin,
        ...(configModeReason ? { configModeReason } : {}),
      },
      setupReport,
    });
  } catch (error) {
    logRouteError(req, "config_update_failed", error);
    const body = { message: (error).message, code: error.code };
    if (error.headerDetails) {
      body.headerDetails = error.headerDetails;
    }
    res.status(400).json(body);
  }
});

app.post("/api/config/create-spreadsheet", requireAuthenticatedUser, requireOwner, async (req, res) => {
  emulateFailure(req.path);
  try {
    const rawName = String(req.body?.name ?? "").trim();
    const name = rawName.slice(0, 100) || "Quick Expense — My Expenses";

    const connectionRevision = await reserveConnectionChange(req.userRecord.id);
    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const { spreadsheetId, spreadsheetUrl } = await createSpreadsheet(accessToken, name);

    // The template ships a Config tab (categories_list, optional column_mapping) — read it like a connected sheet.
    const { mode: configMode, mapping = null, reason: configModeReason, predefinedCategories = [] } =
      await detectConfigSheet(accessToken, spreadsheetId);
    const setupReport = await validateSpreadsheet(accessToken, spreadsheetId, mapping);

    const savedConnection = await saveValidatedConnection(req.userRecord.id, spreadsheetId, spreadsheetUrl, "created", connectionRevision);
    if (savedConnection.stale) {
      res.status(409).json({ message: "A newer setup change was completed. Reload setup before trying again." });
      return;
    }
    const updatedUser = { ...req.userRecord, spreadsheetId, spreadsheetUrl, connectionOrigin: savedConnection.origin, connectionValidatedAt: new Date() };

    res.json({
      config: {
        email: updatedUser.email,
        spreadsheetId: updatedUser.spreadsheetId,
        spreadsheetUrl: updatedUser.spreadsheetUrl,
        sheetName: "Expenses",
        currencies: setupReport.sheetCurrencies,
        customColumns: setupReport.customColumns,
        configMode,
        predefinedCategories,
        hiddenColumns: [],
        isGuest: false,
        accessLevel: req.accessLevel,
        ownerEmail: null,
        connectionOrigin: savedConnection.origin,
        ...(configModeReason ? { configModeReason } : {}),
      },
      setupReport,
    });
  } catch (error) {
    logRouteError(req, "create_spreadsheet_failed", error);
    const body = { message: error.message, code: error.code };
    if (error.templateCopyFailed) {
      body.templateCopyFailed = true;
      body.templateUrl = error.templateUrl;
    }
    res.status(400).json(body);
  }
});

app.get("/api/config/file-info", requireAuthenticatedUser, async (req, res) => {
  emulateFailure(req.path);
  if (!req.configRecord.spreadsheetId) {
    res.status(400).json({ message: "Spreadsheet is not configured." });
    return;
  }
  try {
    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const { fileName } = await getSpreadsheetFileMeta(accessToken, req.configRecord.spreadsheetId);
    res.json({ fileName });
  } catch (error) {
    logRouteError(req, "config_file_info_failed", error);
    res.status(500).json({ message: (error).message });
  }
});

app.get("/api/sheet/modifiedtime", requireAuthenticatedUser, async (req, res) => {
  if (!req.configRecord.spreadsheetId) {
    return res.status(400).json({ error: "No spreadsheet configured." });
  }
  try {
    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const result = await getSpreadsheetModifiedTime(accessToken, req.configRecord.spreadsheetId);
    res.json(result);
  } catch (error) {
    logRouteError(req, "sheet_modifiedtime_failed", error);
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/config/mapping", requireAuthenticatedUser, async (req, res) => {
  const candidateId = typeof req.query.spreadsheetId === "string" ? req.query.spreadsheetId : null;
  if (candidateId && req.isGuest) {
    res.status(403).json({ message: "Only the setup owner can inspect a candidate spreadsheet." });
    return;
  }
  const spreadsheetId = candidateId ?? req.configRecord.spreadsheetId;
  if (candidateId && !/^[A-Za-z0-9_-]{10,200}$/.test(candidateId)) {
    res.status(400).json({ message: "Provide a valid spreadsheet ID." });
    return;
  }
  if (!spreadsheetId) {
    res.status(400).json({ message: "Spreadsheet is not configured." });
    return;
  }
  try {
    const accessToken = await getAuthorizedAccessToken(req.isGuest ? req.configRecord : req.userRecord);
    const [configResult, detectedColumns] = await Promise.all([
      detectConfigSheet(accessToken, spreadsheetId),
      readExpensesSheetHeader(accessToken, spreadsheetId),
    ]);
    res.json({
      spreadsheetId,
      mapping: configResult.mode === "config-driven" ? configResult.mapping : null,
      mode: configResult.mode,
      detectedColumns,
    });
  } catch (error) {
    logRouteError(req, "config_mapping_get_failed", error);
    res.status(500).json({ message: (error).message });
  }
});

app.post("/api/config/mapping", requireAuthenticatedUser, requireOwner, async (req, res) => {
  emulateFailure(req.path);
  const spreadsheetId = req.body?.spreadsheetId;
  if (!spreadsheetId) {
    res.status(400).json({ message: "Provide a spreadsheet candidate before saving a mapping." });
    return;
  }
  if (req.body?.confirmed !== true) {
    res.status(400).json({ message: "Explicit confirmation is required before writing a spreadsheet mapping." });
    return;
  }
  if (typeof spreadsheetId !== "string" || !/^[A-Za-z0-9_-]{10,200}$/.test(spreadsheetId)) {
    res.status(400).json({ message: "Provide a valid spreadsheet ID." });
    return;
  }
  const validation = validateMappingRequestBody(req.body);
  if (!validation.valid) {
    res.status(400).json({ message: validation.message });
    return;
  }
  if (req.body.candidate !== true && spreadsheetId !== req.userRecord.spreadsheetId) {
    res.status(409).json({ message: "Your spreadsheet changed. Reload the mapping editor." });
    return;
  }
  const mapping = req.body.mapping;
  try {
    const accessToken = await getAuthorizedAccessToken(req.userRecord);
    await writeConfigSheetMapping(accessToken, spreadsheetId, mapping);
    invalidateSheetStructureCache(spreadsheetId);
    const mode = "config-driven";
    res.json({ mapping, mode });
  } catch (error) {
    logRouteError(req, "config_mapping_update_failed", error);
    res.status(500).json({ message: (error).message });
  }
});

app.get("/api/auth/picker-config", requireAuthenticatedUser, async (req, res) => {
  try {
    const accessToken = await getAuthorizedAccessToken(req.userRecord);
    const appId = getGoogleClientId().split("-")[0];
    res.json({ accessToken, apiKey: process.env.GOOGLE_API_KEY, appId });
  } catch (error) {
    logRouteError(req, "picker_config_failed", error);
    res.status(400).json({ message: (error).message });
  }
});

app.delete("/api/config", requireAuthenticatedUser, requireOwner, async (req, res) => {
  await disconnectValidatedConnection(req.userRecord.id);
  res.status(204).end();
});

// --- Expenses ---

app.get("/api/expenses/count", requireAuthenticatedUser, async (req, res) => {
  try {
    if (!req.configRecord.spreadsheetId) {
      res.status(400).json({ message: "Spreadsheet is not configured." });
      return;
    }
    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const rowCount = await getExpenseRowCount(accessToken, req.configRecord.spreadsheetId);
    res.json({ rowCount });
  } catch (error) {
    logRouteError(req, "expenses_count_failed", error);
    res.status(400).json({ message: error.message });
  }
});

app.get("/api/expenses/history", requireAuthenticatedUser, async (req, res) => {
  emulateFailure(req.path);
  try {
    if (!req.configRecord.spreadsheetId) {
      res.status(400).json({ message: "Spreadsheet is not configured." });
      return;
    }

    const endRow = Number.parseInt(req.query.endRow, 10);
    if (Number.isNaN(endRow) || endRow < 2 || endRow > 500_000) {
      res.status(400).json({ message: "endRow must be an integer between 2 and 500000." });
      return;
    }

    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const { mapping, report } = await getCachedStructureReport(accessToken, req.configRecord.spreadsheetId);
    const snapshot = await loadExpenses(accessToken, req.configRecord.spreadsheetId, mapping, {
      startRow: 2,
      endRow,
      precomputedReport: report,
    });
    res.json({ ...snapshot, loadPhase: "full" });
  } catch (error) {
    logRouteError(req, "expenses_history_failed", error);
    res.status(400).json({ message: (error).message });
  }
});

app.get("/api/expenses", requireAuthenticatedUser, async (req, res) => {
  emulateFailure(req.path);
  try {
    if (!req.configRecord.spreadsheetId) {
      res.status(400).json({ message: "Spreadsheet is not configured." });
      return;
    }

    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    // getCachedStructureReport and findExpenseStartRow don't depend on each other's result — run concurrently.
    const [{ mapping, report }, { startRow, totalRows, isSplit, dateOrderIssueRows, dateValues }] = await Promise.all([
      getCachedStructureReport(accessToken, req.configRecord.spreadsheetId),
      findExpenseStartRow(accessToken, req.configRecord.spreadsheetId, RECENT_MONTHS),
    ]);
    const snapshot = await loadExpenses(accessToken, req.configRecord.spreadsheetId, mapping, {
      startRow: isSplit ? startRow : null,
      precomputedReport: report,
      dateValues,
    });
    res.json({
      ...snapshot,
      totalRows,
      startRow,
      loadPhase: isSplit ? "recent" : "full",
      dateOrderIssueRows,
    });
  } catch (error) {
    logRouteError(req, "expenses_load_failed", error);
    res.status(400).json({ message: (error).message });
  }
});

app.get("/api/fx-backup", requireAuthenticatedUser, async (req, res) => {
  const backup = await getLatestFxRateBackup(req.userRecord.id, req.configRecord.spreadsheetId);
  res.json({ backup });
});

app.get("/api/fx/rates", requireAuthenticatedUser, async (req, res) => {
  emulateFailure(req.path);
  const raw = String(req.query.currencies ?? "").trim();
  if (!raw) {
    res.status(400).json({ message: "currencies query parameter is required." });
    return;
  }

  const requested = raw.split(",").map((c) => c.trim().toUpperCase()).filter(Boolean);
  if (requested.length === 0 || requested.length > 10) {
    res.status(400).json({ message: "Provide between 1 and 10 currency codes." });
    return;
  }
  const invalid = requested.filter((c) => !VALID_CURRENCY_CODES.has(c));
  if (invalid.length > 0) {
    res.status(400).json({ message: `Unknown currency codes: ${invalid.join(", ")}.` });
    return;
  }

  const dateParam = String(req.query.date ?? "").trim();
  if (dateParam && !normalizeFxDate(dateParam)) {
    res.status(400).json({ message: "date query parameter must be YYYY-MM-DD." });
    return;
  }

  const result = await resolveFxRates({ currencies: requested, date: dateParam || undefined });
  if (!result) {
    res.status(503).json({ message: "Exchange rate service is temporarily unavailable." });
    return;
  }
  res.json(result);
});

app.post("/api/expenses", requireAuthenticatedUser, requireEditAccess, async (req, res) => {
  emulateFailure(req.path);
  try {
    if (!req.configRecord.spreadsheetId) {
      res.status(400).json({ message: "Spreadsheet is not configured." });
      return;
    }

    const values = req.body?.values;
    if (!Array.isArray(values)) {
      res.status(400).json({ message: "Expense row values are required." });
      return;
    }

    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const { mode: expenseMode, mapping: expenseMapping = null } = await detectConfigSheet(accessToken, req.configRecord.spreadsheetId);
    const mapping = expenseMode === "config-driven" ? expenseMapping : null;

    const report = await validateSpreadsheet(accessToken, req.configRecord.spreadsheetId, mapping);
    const usdValidationError = validateUsdMandatory(values, report.sheetCurrencies);
    if (usdValidationError) {
      res.status(400).json({ message: usdValidationError });
      return;
    }
    const requiredFieldsError = validateRequiredFields(values, report.sheetCurrencies);
    if (requiredFieldsError) {
      res.status(400).json({ message: requiredFieldsError });
      return;
    }

    const { record, insertMode } = await addExpenseRow(accessToken, req.configRecord.spreadsheetId, values, mapping);

    if (req.body?.fxRateBackup && typeof req.body.fxRateBackup === "object") {
      await saveFxRateBackup(req.userRecord.id, req.configRecord.spreadsheetId, req.body.fxRateBackup);
    }

    res.status(201).json({ record, insertMode });
  } catch (error) {
    logRouteError(req, "expenses_create_failed", error);
    res.status(400).json({ message: (error).message });
  }
});

app.put("/api/expenses/:rowNumber", requireAuthenticatedUser, requireEditAccess, async (req, res) => {
  try {
    if (!req.configRecord.spreadsheetId) {
      res.status(400).json({ message: "Spreadsheet is not configured." });
      return;
    }

    const rowNumber = Number.parseInt(req.params.rowNumber, 10);
    if (Number.isNaN(rowNumber) || rowNumber < 2) {
      res.status(400).json({ message: "rowNumber must be an integer >= 2." });
      return;
    }

    const values = req.body?.values;
    if (!Array.isArray(values)) {
      res.status(400).json({ message: "Expense row values are required." });
      return;
    }

    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const { mode: expenseMode, mapping: expenseMapping = null } = await detectConfigSheet(accessToken, req.configRecord.spreadsheetId);
    const mapping = expenseMode === "config-driven" ? expenseMapping : null;

    const report = await validateSpreadsheet(accessToken, req.configRecord.spreadsheetId, mapping);
    const usdValidationError = validateUsdMandatory(values, report.sheetCurrencies);
    if (usdValidationError) {
      res.status(400).json({ message: usdValidationError });
      return;
    }
    const requiredFieldsError = validateRequiredFields(values, report.sheetCurrencies);
    if (requiredFieldsError) {
      res.status(400).json({ message: requiredFieldsError });
      return;
    }

    const { record, moveMode } = await moveExpenseRow(accessToken, req.configRecord.spreadsheetId, rowNumber, values, mapping);

    if (req.body?.fxRateBackup && typeof req.body.fxRateBackup === "object") {
      await saveFxRateBackup(req.userRecord.id, req.configRecord.spreadsheetId, req.body.fxRateBackup);
    }

    res.status(200).json({ record, moveMode });
  } catch (error) {
    logRouteError(req, "expenses_update_failed", error);
    res.status(400).json({ message: error.message });
  }
});

app.delete("/api/expenses/last", requireAuthenticatedUser, requireEditAccess, async (req, res) => {
  emulateFailure(req.path);
  try {
    if (!req.configRecord.spreadsheetId) {
      res.status(400).json({ message: "Spreadsheet is not configured." });
      return;
    }

    const expectedRowCount = req.body?.expectedRowCount;
    if (typeof expectedRowCount !== "number" || !Number.isInteger(expectedRowCount) || expectedRowCount < 0) {
      res.status(400).json({ message: "expectedRowCount must be a non-negative integer." });
      return;
    }

    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    await deleteLastExpenseRow(accessToken, req.configRecord.spreadsheetId, expectedRowCount);
    res.status(204).end();
  } catch (error) {
    logRouteError(req, "expenses_delete_last_failed", error);
    const status = error.code === "CONFLICT" ? 409 : 400;
    res.status(status).json({ message: error.message });
  }
});

// ─── Sheet Structure Management ───────────────────────────────────────────────

app.post("/api/sheet/currency", requireAuthenticatedUser, requireOwner, async (req, res) => {
  emulateFailure(req.path);
  try {
    if (!req.configRecord.spreadsheetId) {
      res.status(400).json({ message: "Connect a spreadsheet first." });
      return;
    }

    const code = String(req.body?.code ?? "").trim();
    if (!code || code.length > 10) {
      res.status(400).json({ message: "Currency code must be 1–10 characters." });
      return;
    }
    if (code.toLowerCase() === "usd") {
      res.status(400).json({ message: "USD is a mandatory column and cannot be added as optional." });
      return;
    }

    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const result = await insertCurrencyColumnInSheet(accessToken, req.configRecord.spreadsheetId, code);
    invalidateSheetStructureCache(req.configRecord.spreadsheetId);
    res.status(201).json(result);
  } catch (error) {
    logRouteError(req, "sheet_currency_add_failed", error);
    res.status(400).json({ message: (error).message });
  }
});

app.post("/api/sheet/column", requireAuthenticatedUser, requireOwner, async (req, res) => {
  emulateFailure(req.path);
  try {
    if (!req.configRecord.spreadsheetId) {
      res.status(400).json({ message: "Connect a spreadsheet first." });
      return;
    }

    const name = String(req.body?.name ?? "").trim();

    // Read current structure to validate against existing names
    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const updated = await withSetupDefaultsLock(req.configRecord.id, req.configRecord.spreadsheetId, async (client, snapshot) => {
    const { mode: configMode, mapping: configMapping = null } = await detectConfigSheet(accessToken, req.configRecord.spreadsheetId);
    const mapping = configMode === "config-driven" ? configMapping : null;
    const report = await validateSpreadsheet(accessToken, req.configRecord.spreadsheetId, mapping);

    if (report.customColumns.length >= MAX_CUSTOM_COLUMNS) {
      res.status(400).json({ message: `You can have at most ${MAX_CUSTOM_COLUMNS} custom columns.` });
      return;
    }

    const nameError = validateColumnName(name, report.customColumns);
    if (nameError) {
      res.status(400).json({ message: nameError });
      return;
    }

    await insertCustomColumnInSheet(accessToken, req.configRecord.spreadsheetId, name);
    invalidateSheetStructureCache(req.configRecord.spreadsheetId);
    const values = { ...snapshot.values };
    delete values[name];
    await writeSetupDefaults(client, req.configRecord.id, values);

    // Re-read to return updated structure
    return validateSpreadsheet(accessToken, req.configRecord.spreadsheetId, mapping);
    });
    if (!updated) return;
    res.status(201).json({ currencies: updated.sheetCurrencies, customColumns: updated.customColumns });
  } catch (error) {
    logRouteError(req, "sheet_column_add_failed", error);
    res.status(error.status ?? 400).json({ message: (error).message, code: error.code });
  }
});

app.patch("/api/sheet/column/rename", requireAuthenticatedUser, requireOwner, async (req, res) => {
  emulateFailure(req.path);
  try {
    if (!req.configRecord.spreadsheetId) {
      res.status(400).json({ message: "Spreadsheet is not configured." });
      return;
    }

    const currentName = String(req.body?.currentName ?? "").trim();
    const newName = String(req.body?.newName ?? "").trim();

    if (!currentName) {
      res.status(400).json({ message: "currentName is required." });
      return;
    }

    // Validate new name
    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const updated = await withSetupDefaultsLock(req.configRecord.id, req.configRecord.spreadsheetId, async (client, snapshot) => {
    const { mode: configMode, mapping: configMapping = null } = await detectConfigSheet(accessToken, req.configRecord.spreadsheetId);
    const mapping = configMode === "config-driven" ? configMapping : null;
    const report = await validateSpreadsheet(accessToken, req.configRecord.spreadsheetId, mapping);
    const allNames = [...report.sheetCurrencies, ...report.customColumns];
    const nameError = validateColumnName(newName, allNames, currentName);
    if (nameError) {
      res.status(400).json({ message: nameError });
      return;
    }

    // Check that currentName is not a mandatory column
    const mandatory = ["date", "usd", "category", "spent by", "spent for", "comment"];
    if (mandatory.includes(currentName.toLowerCase())) {
      res.status(400).json({ message: "Mandatory columns cannot be renamed." });
      return;
    }

    const colIndex = await findColumnIndex(
      accessToken,
      req.configRecord.spreadsheetId,
      currentName,
      mapping,
    );
    if (colIndex === null) {
      res.status(404).json({ message: `Column "${currentName}" not found in sheet.` });
      return;
    }

    await renameColumnInSheet(accessToken, req.configRecord.spreadsheetId, colIndex, newName);
    invalidateSheetStructureCache(req.configRecord.spreadsheetId);
    const values = { ...snapshot.values };
    if (Object.hasOwn(values, currentName) && currentName !== newName) {
      Object.defineProperty(values, newName, { value: values[currentName], enumerable: true, configurable: true });
      delete values[currentName];
    }
    await writeSetupDefaults(client, req.configRecord.id, values);
    await renameVisibilityEntry(req.configRecord.id, req.configRecord.spreadsheetId, currentName, newName, client);

    return validateSpreadsheet(accessToken, req.configRecord.spreadsheetId, mapping);
    });
    if (!updated) return;
    res.json({ currencies: updated.sheetCurrencies, customColumns: updated.customColumns });
  } catch (error) {
    logRouteError(req, "sheet_column_rename_failed", error);
    res.status(error.status ?? 400).json({ message: (error).message, code: error.code });
  }
});

app.put("/api/sheet/columns/reorder", requireAuthenticatedUser, requireOwner, async (req, res) => {
  emulateFailure(req.path);
  try {
    if (!req.configRecord.spreadsheetId) {
      res.status(400).json({ message: "Spreadsheet is not configured." });
      return;
    }

    const orderedNames = req.body?.orderedNames;
    if (!Array.isArray(orderedNames) || !orderedNames.every((n) => typeof n === "string")) {
      res.status(400).json({ message: "orderedNames must be an array of strings." });
      return;
    }

    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const { mode: configMode, mapping: configMapping = null } = await detectConfigSheet(accessToken, req.configRecord.spreadsheetId);
    const mapping = configMode === "config-driven" ? configMapping : null;
    const report = await validateSpreadsheet(accessToken, req.configRecord.spreadsheetId, mapping);

    if (!hasExactItemSet(report.customColumns, orderedNames)) {
      res.status(400).json({ message: "orderedNames must contain all custom columns exactly once." });
      return;
    }

    await reorderCustomColumnsInSheet(accessToken, req.configRecord.spreadsheetId, orderedNames, mapping);
    invalidateSheetStructureCache(req.configRecord.spreadsheetId);

    const updated = await validateSpreadsheet(accessToken, req.configRecord.spreadsheetId, mapping);
    res.json({ currencies: updated.sheetCurrencies, customColumns: updated.customColumns });
  } catch (error) {
    logRouteError(req, "sheet_columns_reorder_failed", error);
    res.status(400).json({ message: (error).message });
  }
});

app.put("/api/sheet/currencies/reorder", requireAuthenticatedUser, requireOwner, async (req, res) => {
  emulateFailure(req.path);
  try {
    if (!req.configRecord.spreadsheetId) {
      res.status(400).json({ message: "Spreadsheet is not configured." });
      return;
    }

    const orderedCodes = req.body?.orderedCodes;
    if (!Array.isArray(orderedCodes) || !orderedCodes.every((n) => typeof n === "string")) {
      res.status(400).json({ message: "orderedCodes must be an array of strings." });
      return;
    }

    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const { mode: configMode, mapping: configMapping = null } = await detectConfigSheet(accessToken, req.configRecord.spreadsheetId);
    const mapping = configMode === "config-driven" ? configMapping : null;
    const report = await validateSpreadsheet(accessToken, req.configRecord.spreadsheetId, mapping);

    if (!hasExactItemSet(report.sheetCurrencies, orderedCodes)) {
      res.status(400).json({ message: "orderedCodes must contain all currency columns exactly once." });
      return;
    }

    await reorderCurrencyColumnsInSheet(accessToken, req.configRecord.spreadsheetId, orderedCodes, mapping);
    invalidateSheetStructureCache(req.configRecord.spreadsheetId);

    const updated = await validateSpreadsheet(accessToken, req.configRecord.spreadsheetId, mapping);
    res.json({ currencies: updated.sheetCurrencies, customColumns: updated.customColumns });
  } catch (error) {
    logRouteError(req, "sheet_currencies_reorder_failed", error);
    res.status(400).json({ message: (error).message });
  }
});

app.delete("/api/sheet/column", requireAuthenticatedUser, requireOwner, async (req, res) => {
  try {
    if (!req.configRecord.spreadsheetId) {
      res.status(400).json({ message: "Spreadsheet is not configured." });
      return;
    }

    const name = String(req.body?.name ?? "").trim();
    if (!name) {
      res.status(400).json({ message: "Column name is required." });
      return;
    }

    const mandatory = ["date", "usd", "category", "spent by", "spent for", "comment"];
    if (mandatory.includes(name.toLowerCase())) {
      res.status(400).json({ message: "Mandatory columns cannot be removed." });
      return;
    }

    const accessToken = await getAuthorizedAccessToken(req.configRecord);
    const updated = await withSetupDefaultsLock(req.configRecord.id, req.configRecord.spreadsheetId, async (client, snapshot) => {
    const { mode: configMode, mapping: configMapping = null } = await detectConfigSheet(accessToken, req.configRecord.spreadsheetId);
    const mapping = configMode === "config-driven" ? configMapping : null;
    const colIndex = await findColumnIndex(accessToken, req.configRecord.spreadsheetId, name, mapping);
    if (colIndex === null) {
      res.status(404).json({ message: `Column "${name}" not found in sheet.` });
      return;
    }

    const empty = await isCustomColumnEmpty(accessToken, req.configRecord.spreadsheetId, colIndex);
    if (!empty) {
      res.status(409).json({
        message: "This column contains data and cannot be removed from the app. To delete it, remove the data first or delete the column directly in Google Sheets.",
      });
      return;
    }

    await deleteColumnFromSheet(accessToken, req.configRecord.spreadsheetId, colIndex);
    invalidateSheetStructureCache(req.configRecord.spreadsheetId);
    const values = { ...snapshot.values };
    delete values[name];
    await writeSetupDefaults(client, req.configRecord.id, values);

    return validateSpreadsheet(accessToken, req.configRecord.spreadsheetId, mapping);
    });
    if (!updated) return;
    res.json({ currencies: updated.sheetCurrencies, customColumns: updated.customColumns });
  } catch (error) {
    logRouteError(req, "sheet_column_delete_failed", error);
    res.status(error.status ?? 400).json({ message: (error).message, code: error.code });
  }
});

// ─── Setup Sharing ────────────────────────────────────────────────────────────

app.get("/api/sharing", requireAuthenticatedUser, requireOwner, async (req, res) => {
  emulateFailure(req.path);
  try {
    const shares = await listSharesForOwner(req.userRecord.id);
    res.json({ shares });
  } catch (error) {
    logRouteError(req, "sharing_list_failed", error);
    res.status(500).json({ message: error.message });
  }
});

app.post("/api/sharing", requireAuthenticatedUser, requireOwner, async (req, res) => {
  const guestEmail = String(req.body?.guestEmail ?? "").trim().toLowerCase();
  const accessLevel = String(req.body?.accessLevel ?? "").trim();

  emulateFailure(req.path);
  if (!guestEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)) {
    res.status(400).json({ message: "A valid Gmail address is required." });
    return;
  }
  if (!["view", "edit"].includes(accessLevel)) {
    res.status(400).json({ message: "accessLevel must be 'view' or 'edit'." });
    return;
  }
  if (guestEmail === req.userRecord.email) {
    res.status(400).json({ message: "You cannot share your setup with your own account." });
    return;
  }

  try {
    const alreadyHasSetup = await hasOwnIndependentSetup(guestEmail);
    if (alreadyHasSetup) {
      res.status(409).json({
        message: "This user already has their own setup configured. They need to unlink their sheet first before you can share yours with them.",
        code: "GUEST_HAS_OWN_SETUP",
      });
      return;
    }

    await addShare(req.userRecord.id, guestEmail, accessLevel);

    const ownerName = req.session.userFullName ?? req.session.userGivenName ?? req.userRecord.email;
    sendShareGrantedEmail({ ownerEmail: req.userRecord.email, ownerName, guestEmail });

    res.status(201).json({ guestEmail, accessLevel });
  } catch (error) {
    logRouteError(req, "sharing_create_failed", error);
    if (error.code === "23505") {
      res.status(409).json({ message: "This user is already in your share list." });
      return;
    }
    res.status(500).json({ message: error.message });
  }
});

app.patch("/api/sharing/:guestEmail", requireAuthenticatedUser, requireOwner, async (req, res) => {
  const guestEmail = String(req.params.guestEmail ?? "").trim().toLowerCase();
  const accessLevel = String(req.body?.accessLevel ?? "").trim();

  if (!["view", "edit"].includes(accessLevel)) {
    res.status(400).json({ message: "accessLevel must be 'view' or 'edit'." });
    return;
  }

  try {
    const updated = await updateShareAccessLevel(req.userRecord.id, guestEmail, accessLevel);
    if (!updated) {
      res.status(404).json({ message: "Share not found." });
      return;
    }
    res.json({ guestEmail, accessLevel });
  } catch (error) {
    logRouteError(req, "sharing_update_failed", error);
    res.status(500).json({ message: error.message });
  }
});

app.delete("/api/sharing/:guestEmail", requireAuthenticatedUser, requireOwner, async (req, res) => {
  const guestEmail = String(req.params.guestEmail ?? "").trim().toLowerCase();

  try {
    await removeShare(req.userRecord.id, guestEmail);
    sendShareRevokedEmail({ ownerEmail: req.userRecord.email, guestEmail });
    res.status(204).end();
  } catch (error) {
    logRouteError(req, "sharing_delete_failed", error);
    res.status(500).json({ message: error.message });
  }
});

app.post("/api/sharing/guest/reset", requireAuthenticatedUser, requireGuest, async (req, res) => {
  try {
    await removeShareAsGuest(req.userRecord.email);
    res.status(204).end();
  } catch (error) {
    logRouteError(req, "sharing_guest_reset_failed", error);
    res.status(500).json({ message: error.message });
  }
});

app.post("/api/onboarding/tour-seen", requireAuthenticatedUser, requireOwner, async (req, res) => {
  try {
    await markOnboardingTourSeen(req.userRecord.id);
    res.status(204).end();
  } catch (error) {
    logRouteError(req, "onboarding_tour_seen_failed", error);
    res.status(500).json({ message: error.message });
  }
});

app.get("/api/admin/metrics", requireIdentityAuthenticatedUser, requireAppAdmin, async (_req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    res.json(await getAdminUsageMetrics());
  } catch (error) {
    logRouteError(_req, "admin_metrics_failed", error);
    res.status(503).json({ message: "Usage metrics are temporarily unavailable." });
  }
});

app.get("/api/activity/envelope", requireIdentityAuthenticatedUser, (req, res) => {
  const { eventId, screen } = req.query;
  if (typeof eventId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(eventId) || !isUsageScreen(screen)) {
    res.status(400).json({ message: "Invalid activity request." });
    return;
  }
  const browserId = getOrCreateBrowserId(req, res);
  const envelope = createUsageEnvelope({ userId: req.userRecord.id, browserId, authSessionId: req.sessionID, eventId, screen });
  res.set("Cache-Control", "no-store").json({ envelope });
});

app.post("/api/activity", requireIdentityAuthenticatedUser, async (req, res) => {
  const { eventId, screen, envelope } = req.body ?? {};
  if (typeof eventId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(eventId) || !isUsageScreen(screen)) {
    res.status(400).json({ message: "Invalid activity event." });
    return;
  }
  try {
    const browserId = getOrCreateBrowserId(req, res);
    const event = { userId: req.userRecord.id, browserId, eventId };
    const duplicate = await hasUsageEventReceipt(event);
    if (!duplicate && !verifyUsageEnvelope(envelope, { ...event, authSessionId: req.sessionID, screen })) {
      res.status(400).json({ message: "Activity event expired or invalid. Reload the screen and try again." });
      return;
    }
    const expiresAt = duplicate ? undefined : JSON.parse(Buffer.from(envelope.split(".")[0], "base64url").toString("utf8")).expiresAt;
    const result = await recordUsageActivity({ ...event, authSessionId: req.sessionID, expiresAt });
    if (result.expired) {
      res.status(400).json({ message: "Activity event expired while waiting to be recorded." });
      return;
    }
    if (result.rejected) {
      res.status(401).json({ message: "This sign-in session has ended." });
      return;
    }
    res.set("Cache-Control", "no-store").json({ accepted: true, ...result });
  } catch (error) {
    logRouteError(req, "activity_record_failed", error);
    res.status(503).json({ message: "Activity could not be recorded." });
  }
});

app.get("/api/admin/logs/files", requireIdentityAuthenticatedUser, requireAppAdmin, (_req, res) => {
  res.json({ files: listLogFiles() });
});

app.get("/api/admin/logs/tail", requireIdentityAuthenticatedUser, requireAppAdmin, (req, res) => {
  const file = String(req.query.file ?? "");
  const level = req.query.level ? String(req.query.level) : undefined;
  const q = req.query.q ? String(req.query.q) : undefined;
  const lines = Math.min(Math.max(Number.parseInt(req.query.lines, 10) || 200, 1), 1000);

  const entries = readLogEntries({ file, level, q, lines });
  if (entries === null) {
    res.status(400).json({ message: "Unknown log file." });
    return;
  }

  res.json({ entries });
});

app.get("/logs", requireIdentityAuthenticatedUser, requireAppAdmin, (_req, res) => {
  res.sendFile(path.resolve(process.cwd(), "app-server/views/logs.html"));
});

app.get("/logs.js", requireIdentityAuthenticatedUser, requireAppAdmin, (_req, res) => {
  res.sendFile(path.resolve(process.cwd(), "app-server/views/logs.js"));
});

if (isProduction) {
  const indexHtml = injectPosthogKey(
    fs.readFileSync(path.join(distPath, "index.html"), "utf8"),
    process.env.VITE_POSTHOG_KEY,
  );
  app.get("*", (_req, res) => {
    res.type("html").send(indexHtml);
  });
}

app.use(createErrorHandler({ logger }));

const shutdownServer = createGracefulShutdown({
  getServer: () => server,
  closeDatabase: () => pool.end(),
  setShuttingDown: (nextValue) => {
    isShuttingDown = nextValue;
  },
  timeoutMs: shutdownTimeoutMs,
});

function registerSignalHandlers() {
  if (signalHandlersRegistered) {
    return;
  }

  signalHandlersRegistered = true;
  process.once("SIGTERM", () => {
    void shutdownServer("SIGTERM");
  });
  process.once("SIGINT", () => {
    void shutdownServer("SIGINT");
  });

  // Last-resort net for errors outside the request lifecycle (e.g. thrown inside a timer).
  process.on("unhandledRejection", (reason) => {
    const { message, stack } = serializeError(reason);
    logger.error("unhandled_rejection", { event: "unhandled_rejection", error: message, stack });
  });
  process.on("uncaughtException", (error) => {
    const { message, stack } = serializeError(error);
    logger.error("uncaught_exception", { event: "uncaught_exception", error: message, stack });
    void shutdownServer("uncaughtException");
  });
}

export function startServer() {
  if (server) {
    return server;
  }

  server = app.listen(port, () => {
    console.log(`QuickExpense backend listening on http://localhost:${port}`);
  });
  registerSignalHandlers();
  startWarningDigestScheduler();
  startAnalyticsDelivery();
  void initializeUsageTracking().catch((error) => logger.error("usage_tracking_init_failed", { error: error.message }));
  const heartbeat = setInterval(() => { void heartbeatUsageTracking().catch((error) => logger.warn("usage_tracking_heartbeat_failed", { error: error.message })); }, 60_000);
  const cleanup = setInterval(() => { void cleanupUsageTracking().catch((error) => logger.warn("usage_tracking_cleanup_failed", { error: error.message })); }, 15 * 60_000);
  heartbeat.unref?.();
  cleanup.unref?.();
  return server;
}

function isDirectExecution() {
  return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isDirectExecution()) {
  startServer();
}

export { app, shutdownServer };
