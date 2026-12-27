// @vitest-environment node
import crypto from "node:crypto";

const SERVICE_ACCOUNT_KEY = crypto
  .generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" });

const mocks = vi.hoisted(() => ({
  session: {},
  pool: { query: vi.fn(), end: vi.fn() },
  store: {
    getUserRecord: vi.fn(),
    updateUserRecord: vi.fn(),
    saveValidatedConnection: vi.fn(async (_id, spreadsheetId, spreadsheetUrl, origin) => {
      const user = Object.values(USERS).find((entry) => entry.email === Object.values(USERS).find((candidate) => candidate.id === _id)?.email);
      if (user) Object.assign(user, { spreadsheetId, spreadsheetUrl });
      return { origin, stale: false };
    }),
    reserveConnectionChange: vi.fn(async () => 1),
    disconnectValidatedConnection: vi.fn(),
    saveFxRateBackup: vi.fn(),
    getLatestFxRateBackup: vi.fn(),
    getHiddenColumns: vi.fn(),
    setColumnVisibility: vi.fn(),
    renameVisibilityEntry: vi.fn(),
    hasOwnIndependentSetup: vi.fn(),
    getSetupDefaults: vi.fn(),
    withSetupDefaultsLock: vi.fn(),
    writeSetupDefaults: vi.fn(),
    markOnboardingTourSeen: vi.fn(),
    defaultsConflict: () => Object.assign(new Error("Reload defaults"), { status: 409, code: "DEFAULTS_CONFLICT" }),
  },
  sharing: {
    addShare: vi.fn(),
    getShareForGuest: vi.fn(),
    listSharesForOwner: vi.fn(),
    removeShare: vi.fn(),
    removeShareAsGuest: vi.fn(),
    updateShareAccessLevel: vi.fn(),
  },
  email: {
    sendShareGrantedEmail: vi.fn(),
    sendShareRevokedEmail: vi.fn(),
    sendErrorAlertEmail: vi.fn(),
    sendWarningDigestEmail: vi.fn(),
  },
  analytics: {
    startAnalyticsDelivery: vi.fn(),
    triggerAnalyticsDelivery: vi.fn(),
  },
  logs: {
    listLogFiles: vi.fn(),
    readLogEntries: vi.fn(),
  },
  usage: {
    cleanupUsageTracking: vi.fn(),
    endUsageSession: vi.fn(),
    getAdminUsageMetrics: vi.fn(),
    getOrCreateBrowserId: vi.fn(() => "123e4567-e89b-42d3-a456-426614174000"),
    createUsageEnvelope: vi.fn(() => "signed-envelope"),
    verifyUsageEnvelope: vi.fn(() => true),
    hasUsageEventReceipt: vi.fn(async () => false),
    heartbeatUsageTracking: vi.fn(),
    initializeUsageTracking: vi.fn(),
    isUsageScreen: vi.fn((screen) => ["home", "setup", "add", "edit", "history", "admin", "logs"].includes(screen)),
    recordUsageActivity: vi.fn(async () => ({ accepted: true, duplicate: false, sessionStarted: true })),
  },
  sheets: {
    createSpreadsheet: vi.fn(),
    detectConfigSheet: vi.fn(),
    validateSpreadsheet: vi.fn(),
    readExpensesSheetHeader: vi.fn(),
    writeConfigSheetMapping: vi.fn(),
    findColumnIndex: vi.fn(),
    renameColumnInSheet: vi.fn(),
    isCustomColumnEmpty: vi.fn(),
    deleteColumnFromSheet: vi.fn(),
    insertCustomColumnInSheet: vi.fn(),
  },
  google: {
    exchangeAuthorizationCode: vi.fn(),
    fetchGoogleUserInfo: vi.fn(),
  },
}));

vi.mock("express-session", () => ({
  default: () => (req, _res, next) => {
    req.session = mocks.session;
    next();
  },
}));
vi.mock("connect-pg-simple", () => ({ default: () => class MockPgStore {} }));
vi.mock("express-rate-limit", () => ({ default: () => (_req, _res, next) => next() }));
vi.mock("../../app-server/db.js", () => ({ default: mocks.pool }));
vi.mock("../../app-server/store.js", () => mocks.store);
vi.mock("../../app-server/sharing.js", () => mocks.sharing);
vi.mock("../../app-server/email.js", () => mocks.email);
vi.mock("../../app-server/analytics.js", () => mocks.analytics);
vi.mock("../../app-server/google-client.js", async (importOriginal) => ({
  ...(await importOriginal()),
  ...mocks.google,
}));
vi.mock("../../app-server/google-sheets.js", async (importOriginal) => ({
  ...(await importOriginal()),
  ...mocks.sheets,
}));
vi.mock("../../app-server/usage.js", () => mocks.usage);
vi.mock("../../app-server/logger.js", async (importOriginal) => ({
  ...(await importOriginal()),
  ...mocks.logs,
  startWarningDigestScheduler: vi.fn(),
}));

const OWNER = { id: 1, email: "owner@test.com", spreadsheetId: "sheet-1", spreadsheetUrl: "https://sheet" };
const GUEST = { id: 2, email: "guest@test.com", spreadsheetId: null };
const ADMIN = { id: 3, email: "admin@test.com", spreadsheetId: null };
const USERS = { [OWNER.email]: OWNER, [GUEST.email]: GUEST, [ADMIN.email]: ADMIN };

let server;
let baseUrl;

beforeAll(async () => {
  vi.stubEnv("GOOGLE_CLIENT_ID", "client-id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "secret");
  vi.stubEnv("GOOGLE_REDIRECT_URI", "http://localhost/callback");
  vi.stubEnv("GOOGLE_API_KEY", "api-key");
  vi.stubEnv("FRONTEND_BASE_URL", "http://localhost:5173");
  vi.stubEnv("SESSION_SECRET", "test-secret");
  vi.stubEnv("DATABASE_URL", "postgres://localhost/test");
  vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", SERVICE_ACCOUNT_KEY);
  vi.stubEnv("ADMIN_EMAIL", ADMIN.email);
  vi.stubEnv("ALERT_EMAIL_TO", "");

  const { app } = await import("../../app-server/index.js");
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  vi.unstubAllEnvs();
});

beforeEach(() => {
  vi.resetAllMocks();
  for (const key of Object.keys(mocks.session)) delete mocks.session[key];
  mocks.session.destroy = vi.fn((cb) => cb());
  mocks.session.regenerate = vi.fn((cb) => cb());
  mocks.store.getUserRecord.mockImplementation(async (email) => USERS[email] ?? null);
  mocks.sharing.getShareForGuest.mockResolvedValue(null);
  mocks.store.reserveConnectionChange.mockResolvedValue(1);
  mocks.store.saveValidatedConnection.mockImplementation(async (_id, _spreadsheetId, _spreadsheetUrl, origin) => ({ origin, stale: false }));
  mocks.usage.getOrCreateBrowserId.mockReturnValue("123e4567-e89b-42d3-a456-426614174000");
  mocks.usage.createUsageEnvelope.mockReturnValue("signed-envelope");
  mocks.usage.verifyUsageEnvelope.mockReturnValue(true);
  mocks.usage.hasUsageEventReceipt.mockResolvedValue(false);
  mocks.usage.recordUsageActivity.mockResolvedValue({ accepted: true, duplicate: false, sessionStarted: true });
  mocks.usage.getAdminUsageMetrics.mockResolvedValue({ users: { total: 0 } });
  mocks.usage.isUsageScreen.mockImplementation((screen) => ["home", "setup", "add", "edit", "history", "admin", "logs"].includes(screen));
  mocks.store.getSetupDefaults.mockResolvedValue({ version: "2", values: { "Spent For": "Family" } });
  mocks.store.withSetupDefaultsLock.mockImplementation(async (_owner, _sheet, action) => action({}, { version: "2", values: { "Spent For": "Family" } }));
  mocks.store.writeSetupDefaults.mockImplementation(async (_client, _owner, values) => ({ version: "3", values }));
});

describe("shared defaults API", () => {
  beforeEach(() => {
    mocks.sheets.detectConfigSheet.mockResolvedValue({ mode: "default" });
    mocks.sheets.validateSpreadsheet.mockResolvedValue({ customColumns: ["Theme", "__proto__"] });
    mocks.store.getUserRecord.mockImplementation(async (email) => {
      const user = USERS[email];
      return user ? { ...user, accessToken: "token", accessTokenExpiresAt: Date.now() + 3600000 } : null;
    });
  });

  it("lets view guests read the owner's defaults", async () => {
    signInAsGuest("view");
    const result = await request("GET", "/api/config/defaults");
    expect(result).toMatchObject({ status: 200, body: { version: "2", values: { "Spent For": "Family" } } });
    expect(mocks.store.withSetupDefaultsLock).toHaveBeenCalledWith(OWNER.id, OWNER.spreadsheetId, expect.any(Function));
  });

  it("returns unchanged for a matching version", async () => {
    signInAs(OWNER);
    expect((await request("GET", "/api/config/defaults?version=2")).body).toEqual({ unchanged: true, version: "2" });
  });

  it.each(["Spent For", "Theme", "__proto__"])("lets edit guests save %s on the owner's setup", async (field) => {
    signInAsGuest();
    const result = await request("PATCH", "/api/config/defaults", { body: { field, value: " Vacation ", expectedVersion: "2" } });
    expect(result.status).toBe(200);
    expect(Object.hasOwn(result.body.values, field)).toBe(true);
    expect(result.body.values[field]).toBe("Vacation");
    expect(mocks.store.writeSetupDefaults.mock.calls[0][1]).toBe(OWNER.id);
  });

  it("clears a default without deleting its version", async () => {
    signInAs(OWNER);
    const result = await request("PATCH", "/api/config/defaults", { body: { field: "Spent For", value: null, expectedVersion: "2" } });
    expect(result.body).toEqual({ version: "3", values: {} });
  });

  it.each([
    { field: "Theme", value: " ", expectedVersion: "2" },
    { field: "Theme", value: 1, expectedVersion: "2" },
    { field: "Theme", value: "x", expectedVersion: 2 },
    { field: "Theme", value: "x", expectedVersion: "9223372036854775808" },
    { field: "Category", value: "x", expectedVersion: "2" },
    { field: "Theme", value: "x", expectedVersion: "2", ownerUserId: 9 },
  ])("rejects malformed or ineligible input %j", async (body) => {
    signInAs(OWNER);
    expect((await request("PATCH", "/api/config/defaults", { body })).status).toBe(400);
    expect(mocks.store.writeSetupDefaults).not.toHaveBeenCalled();
  });

  it("rejects stale changes before writing", async () => {
    signInAs(OWNER);
    const result = await request("PATCH", "/api/config/defaults", { body: { field: "Theme", value: "x", expectedVersion: "1" } });
    expect(result).toMatchObject({ status: 409, body: { code: "DEFAULTS_CONFLICT" } });
    expect(mocks.store.writeSetupDefaults).not.toHaveBeenCalled();
  });

  it("rejects view guests and requests without CSRF", async () => {
    signInAsGuest("view");
    const body = { field: "Theme", value: "x", expectedVersion: "2" };
    expect((await request("PATCH", "/api/config/defaults", { body })).status).toBe(403);
    signInAs(OWNER);
    expect((await request("PATCH", "/api/config/defaults", { body, csrf: false })).status).toBe(403);
    expect(mocks.store.writeSetupDefaults).not.toHaveBeenCalled();
  });

  it("prunes obsolete columns on read and advances the version", async () => {
    signInAs(OWNER);
    mocks.store.withSetupDefaultsLock.mockImplementationOnce(async (_owner, _sheet, action) => action({}, { version: "2", values: { Deleted: "Old", Theme: "Vacation" } }));
    const result = await request("GET", "/api/config/defaults?version=2");
    expect(result.body).toEqual({ version: "3", values: { Theme: "Vacation" } });
  });

  it("preserves a renamed field's default under the setup lock", async () => {
    signInAs(OWNER);
    mocks.store.withSetupDefaultsLock.mockImplementationOnce(async (_owner, _sheet, action) => action({}, { version: "2", values: { Theme: "Vacation" } }));
    mocks.sheets.validateSpreadsheet.mockResolvedValueOnce({ sheetCurrencies: [], customColumns: ["Theme"] }).mockResolvedValueOnce({ sheetCurrencies: [], customColumns: ["Trip"] });
    mocks.sheets.findColumnIndex.mockResolvedValue(6);
    const result = await request("PATCH", "/api/sheet/column/rename", { body: { currentName: "Theme", newName: "Trip" } });
    expect(result.status).toBe(200);
    expect(mocks.store.writeSetupDefaults).toHaveBeenCalledWith({}, OWNER.id, { Trip: "Vacation" });
  });

  it("discards a removed column's default", async () => {
    signInAs(OWNER);
    mocks.store.withSetupDefaultsLock.mockImplementationOnce(async (_owner, _sheet, action) => action({}, { version: "2", values: { Theme: "Vacation", "Spent For": "Family" } }));
    mocks.sheets.validateSpreadsheet.mockResolvedValue({ sheetCurrencies: [], customColumns: [] });
    mocks.sheets.findColumnIndex.mockResolvedValue(6);
    mocks.sheets.isCustomColumnEmpty.mockResolvedValue(true);
    const result = await request("DELETE", "/api/sheet/column", { body: { name: "Theme" } });
    expect(result.status).toBe(200);
    expect(mocks.store.writeSetupDefaults).toHaveBeenCalledWith({}, OWNER.id, { "Spent For": "Family" });
  });

  it("reports partial failure rather than claiming a rename succeeded", async () => {
    signInAs(OWNER);
    mocks.sheets.validateSpreadsheet.mockResolvedValue({ sheetCurrencies: [], customColumns: ["Theme"] });
    mocks.sheets.findColumnIndex.mockResolvedValue(6);
    mocks.store.writeSetupDefaults.mockRejectedValueOnce(new Error("database failed"));
    expect((await request("PATCH", "/api/sheet/column/rename", { body: { currentName: "Theme", newName: "Trip" } })).status).not.toBe(200);
    expect(mocks.sheets.renameColumnInSheet).toHaveBeenCalled();
  });

  it("does not let edit guests rename or remove sheet columns", async () => {
    signInAsGuest();
    expect((await request("PATCH", "/api/sheet/column/rename", { body: { currentName: "Theme", newName: "Trip" } })).status).toBe(403);
    expect((await request("DELETE", "/api/sheet/column", { body: { name: "Theme" } })).status).toBe(403);
    expect(mocks.store.writeSetupDefaults).not.toHaveBeenCalled();
  });

  it("never lets a recreated column inherit a leftover default", async () => {
    signInAs(OWNER);
    mocks.store.withSetupDefaultsLock.mockImplementationOnce(async (_owner, _sheet, action) => action({}, { version: "2", values: { Theme: "Old" } }));
    mocks.sheets.validateSpreadsheet.mockResolvedValueOnce({ sheetCurrencies: [], customColumns: [] }).mockResolvedValueOnce({ sheetCurrencies: [], customColumns: ["Theme"] });
    expect((await request("POST", "/api/sheet/column", { body: { name: "Theme" } })).status).toBe(201);
    expect(mocks.store.writeSetupDefaults).toHaveBeenCalledWith({}, OWNER.id, {});
  });
});

function signInAs(user) {
  mocks.session.userEmail = user.email;
  mocks.session.userGivenName = "Test";
}

function signInAsGuest(accessLevel = "edit") {
  signInAs(GUEST);
  mocks.sharing.getShareForGuest.mockImplementation(async (email) =>
    email === GUEST.email ? { ownerEmail: OWNER.email, accessLevel } : null,
  );
}

async function request(method, path, { body, csrf = true } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (csrf) headers["X-Requested-With"] = "fetch";
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

describe("GET /api/health", () => {
  it("should return 200 when the database responds", async () => {
    mocks.pool.query.mockResolvedValue({ rows: [] });

    const res = await request("GET", "/api/health");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, checks: { db: "up", shutdown: "ready" } });
  });

  it("should return 503 when the database is down", async () => {
    mocks.pool.query.mockRejectedValue(new Error("down"));

    const res = await request("GET", "/api/health");

    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ ok: false, checks: { db: "down" } });
  });
});

describe("CSRF guard", () => {
  it("should reject a mutating request without X-Requested-With", async () => {
    signInAs(OWNER);

    const res = await request("POST", "/api/sharing", { body: {}, csrf: false });

    expect(res.status).toBe(403);
    expect(mocks.sharing.addShare).not.toHaveBeenCalled();
  });
});

describe("requireAuthenticatedUser", () => {
  it("should return 401 when there is no session user", async () => {
    const res = await request("GET", "/api/sharing");

    expect(res.status).toBe(401);
  });

  it("should return 401 and destroy the session when the stored user is gone", async () => {
    mocks.session.userEmail = "ghost@test.com";

    const res = await request("GET", "/api/sharing");

    expect(res.status).toBe(401);
    expect(mocks.session.destroy).toHaveBeenCalled();
  });

  it("should return 403 SHARED_CONFIG_INVALID when the guest's owner has no spreadsheet", async () => {
    signInAsGuest();
    mocks.store.getUserRecord.mockImplementation(async (email) =>
      email === OWNER.email ? { ...OWNER, spreadsheetId: null } : USERS[email] ?? null,
    );

    const res = await request("GET", "/api/config");

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("SHARED_CONFIG_INVALID");
  });

  it("should return 500 when the user lookup fails", async () => {
    signInAs(OWNER);
    mocks.store.getUserRecord.mockRejectedValue(new Error("db down"));

    const res = await request("GET", "/api/sharing");

    expect(res.status).toBe(500);
  });
});

describe("GET /api/auth/callback", () => {
  beforeEach(() => {
    mocks.session.oauthState = "valid-state";
    mocks.session.codeVerifier = "verifier";
    mocks.google.exchangeAuthorizationCode.mockResolvedValue({
      access_token: "token",
      expires_in: 3600,
      scope: "openid https://www.googleapis.com/auth/drive.file",
    });
    mocks.google.fetchGoogleUserInfo.mockResolvedValue({ email: OWNER.email });
  });

  it("should store no token and start no session when an owner leaves Drive access unticked", async () => {
    mocks.google.exchangeAuthorizationCode.mockResolvedValue({ access_token: "token", scope: "openid email" });

    const response = await fetch(`${baseUrl}/api/auth/callback?code=code&state=valid-state`, { redirect: "manual" });

    expect(new URL(response.headers.get("location")).searchParams.get("error")).toContain("Google Drive");
    expect(mocks.store.updateUserRecord).not.toHaveBeenCalled();
    expect(mocks.session.userEmail).toBeUndefined();
  });

  it("should sign in a guest without Drive access", async () => {
    mocks.google.exchangeAuthorizationCode.mockResolvedValue({ access_token: "token", scope: "openid email" });
    mocks.google.fetchGoogleUserInfo.mockResolvedValue({ email: GUEST.email });
    mocks.sharing.getShareForGuest.mockResolvedValue({ ownerEmail: OWNER.email, accessLevel: "edit" });
    mocks.store.updateUserRecord.mockResolvedValue({ ...GUEST });

    const response = await fetch(`${baseUrl}/api/auth/callback?code=code&state=valid-state`, { redirect: "manual" });

    expect(response.headers.get("location")).toBe("http://localhost:5173/home");
  });

  it.each([true, false])("stores login metadata and triggers signup delivery only for new accounts (isNewUser=%s)", async (isNewUser) => {
    mocks.store.updateUserRecord.mockResolvedValue({ ...OWNER, isNewUser });

    const response = await fetch(`${baseUrl}/api/auth/callback?code=code&state=valid-state`, { redirect: "manual" });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("http://localhost:5173/home");
    expect(mocks.session.authentication).toEqual({ id: expect.any(String), timestamp: expect.any(Number) });
    expect(mocks.session.authentication.id).toMatch(/^[a-f0-9-]{36}$/);
    expect(mocks.analytics.triggerAnalyticsDelivery).toHaveBeenCalledTimes(isNewUser ? 1 : 0);
    const first = await request("GET", "/api/auth/session");
    const second = await request("GET", "/api/auth/session");
    expect(first.body.session.authentication).toEqual(mocks.session.authentication);
    expect(second.body.session.authentication).toEqual(first.body.session.authentication);
  });

  it.each(["error=access_denied", "code=code&state=wrong-state"])("does not mark rejected authentication: %s", async (query) => {
    await fetch(`${baseUrl}/api/auth/callback?${query}`, { redirect: "manual" });

    expect(mocks.session.authentication).toBeUndefined();
    expect(mocks.store.updateUserRecord).not.toHaveBeenCalled();
    expect(mocks.analytics.triggerAnalyticsDelivery).not.toHaveBeenCalled();
  });

  it("does not mark a failed token exchange", async () => {
    mocks.google.exchangeAuthorizationCode.mockRejectedValue(new Error("exchange failed"));
    await fetch(`${baseUrl}/api/auth/callback?code=code&state=valid-state`, { redirect: "manual" });
    expect(mocks.session.authentication).toBeUndefined();
  });

  it("does not mark a failed session regeneration or trigger delivery", async () => {
    mocks.store.updateUserRecord.mockResolvedValue({ ...OWNER, isNewUser: true });
    mocks.session.regenerate.mockImplementation((callback) => callback(new Error("session failed")));
    await fetch(`${baseUrl}/api/auth/callback?code=code&state=valid-state`, { redirect: "manual" });
    expect(mocks.session.authentication).toBeUndefined();
    expect(mocks.analytics.triggerAnalyticsDelivery).not.toHaveBeenCalled();
  });
});

describe("GET /api/auth/session", () => {
  it("should report unauthenticated when there is no session user", async () => {
    const res = await request("GET", "/api/auth/session");

    expect(res.body).toEqual({ authenticated: false });
  });

  it("should report unauthenticated and clear the session when the stored user is gone", async () => {
    mocks.session.userEmail = "ghost@test.com";

    const res = await request("GET", "/api/auth/session");

    expect(res.body).toEqual({ authenticated: false });
    expect(mocks.session.destroy).toHaveBeenCalled();
  });

  it("should describe an owner session", async () => {
    signInAs(OWNER);

    const res = await request("GET", "/api/auth/session");

    expect(res.body.authenticated).toBe(true);
    expect(res.body.session).toMatchObject({ email: OWNER.email, isGuest: false, guestAccessLevel: null, configStatus: "ok" });
    expect(res.body.session.authentication).toBeNull();
  });

  it("should describe a guest session with the owner's config status", async () => {
    signInAsGuest("view");

    const res = await request("GET", "/api/auth/session");

    expect(res.body.session).toMatchObject({
      isGuest: true,
      guestAccessLevel: "view",
      ownerEmail: OWNER.email,
      configStatus: "ok",
    });
  });

  it("should flag shared_config_invalid when the owner has no spreadsheet", async () => {
    signInAsGuest();
    mocks.store.getUserRecord.mockImplementation(async (email) =>
      email === OWNER.email ? { ...OWNER, spreadsheetId: null } : USERS[email] ?? null,
    );

    const res = await request("GET", "/api/auth/session");

    expect(res.body.session.configStatus).toBe("shared_config_invalid");
  });

  it("should return 500 when the lookup fails", async () => {
    signInAs(OWNER);
    mocks.store.getUserRecord.mockRejectedValue(new Error("db down"));

    const res = await request("GET", "/api/auth/session");

    expect(res.status).toBe(500);
  });

  it.each([
    [null, false],
    [new Date("2026-11-17T10:00:00Z"), true],
  ])("reports onboardingTourSeen for tour timestamp %s", async (seenAt, expected) => {
    signInAs(OWNER);
    mocks.store.getUserRecord.mockImplementation(async (email) =>
      email === OWNER.email ? { ...OWNER, onboardingTourSeenAt: seenAt } : USERS[email] ?? null,
    );

    const res = await request("GET", "/api/auth/session");

    expect(res.body.session.onboardingTourSeen).toBe(expected);
  });
});

describe("POST /api/onboarding/tour-seen", () => {
  it("should mark the tour seen for an owner and return 204", async () => {
    signInAs(OWNER);

    const res = await request("POST", "/api/onboarding/tour-seen");

    expect(res.status).toBe(204);
    expect(mocks.store.markOnboardingTourSeen).toHaveBeenCalledWith(OWNER.id);
  });

  it("should return 403 for a guest", async () => {
    signInAsGuest("edit");

    const res = await request("POST", "/api/onboarding/tour-seen");

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("GUEST_CANNOT_MODIFY_CONFIG");
    expect(mocks.store.markOnboardingTourSeen).not.toHaveBeenCalled();
  });

  it("should return 401 when signed out", async () => {
    const res = await request("POST", "/api/onboarding/tour-seen");

    expect(res.status).toBe(401);
  });

  it("should reject a request without the CSRF header", async () => {
    signInAs(OWNER);

    const res = await request("POST", "/api/onboarding/tour-seen", { csrf: false });

    expect(res.status).toBe(403);
    expect(mocks.store.markOnboardingTourSeen).not.toHaveBeenCalled();
  });

  it("should return 500 when saving fails", async () => {
    signInAs(OWNER);
    mocks.store.markOnboardingTourSeen.mockRejectedValue(new Error("db down"));

    const res = await request("POST", "/api/onboarding/tour-seen");

    expect(res.status).toBe(500);
  });
});

describe("POST /api/auth/logout", () => {
  it("should destroy the session and return 204", async () => {
    signInAs(OWNER);

    const res = await request("POST", "/api/auth/logout");

    expect(res.status).toBe(204);
    expect(mocks.session.destroy).toHaveBeenCalled();
  });

  it.each(["lookup", "tracking"])("destroys authentication when %s fails during sign-out", async (failure) => {
    signInAs(OWNER);
    if (failure === "lookup") mocks.store.getUserRecord.mockRejectedValueOnce(new Error("lookup failed"));
    else mocks.usage.endUsageSession.mockRejectedValueOnce(new Error("tracking failed"));
    const res = await request("POST", "/api/auth/logout");
    expect(res.status).toBe(204);
    expect(mocks.session.destroy).toHaveBeenCalledOnce();
  });

  it("should return 500 when the session cannot be destroyed", async () => {
    mocks.session.destroy = vi.fn((cb) => cb(new Error("store down")));

    const res = await request("POST", "/api/auth/logout");

    expect(res.status).toBe(500);
  });
});

describe("GET /api/config", () => {
  it("should return a null config when no spreadsheet is configured", async () => {
    signInAs(ADMIN);

    const res = await request("GET", "/api/config");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ config: null });
  });
});

describe("PATCH /api/config/column-visibility", () => {
  it("should return 400 when no spreadsheet is configured", async () => {
    signInAs(ADMIN);

    const res = await request("PATCH", "/api/config/column-visibility", { body: { field: "Notes", hidden: true } });

    expect(res.status).toBe(400);
  });

  it.each([
    ["an empty field", { field: "", hidden: true }],
    ["a field longer than 30 characters", { field: "x".repeat(31), hidden: true }],
    ["a non-boolean hidden flag", { field: "Notes", hidden: "yes" }],
    ["a mandatory field", { field: "Date", hidden: true }],
  ])("should return 400 for %s", async (_label, body) => {
    signInAs(OWNER);

    const res = await request("PATCH", "/api/config/column-visibility", { body });

    expect(res.status).toBe(400);
    expect(mocks.store.setColumnVisibility).not.toHaveBeenCalled();
  });

  it("should save the visibility and return the hidden columns", async () => {
    signInAs(OWNER);
    mocks.store.getHiddenColumns.mockResolvedValue(["Notes"]);

    const res = await request("PATCH", "/api/config/column-visibility", { body: { field: "Notes", hidden: true } });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ hiddenColumns: ["Notes"] });
    expect(mocks.store.setColumnVisibility).toHaveBeenCalledWith(OWNER.id, OWNER.spreadsheetId, "Notes", true);
  });

  it("should return 500 when saving fails", async () => {
    signInAs(OWNER);
    mocks.store.setColumnVisibility.mockRejectedValue(new Error("db down"));

    const res = await request("PATCH", "/api/config/column-visibility", { body: { field: "Notes", hidden: true } });

    expect(res.status).toBe(500);
  });

  it("should return 403 for a guest", async () => {
    signInAsGuest();

    const res = await request("PATCH", "/api/config/column-visibility", { body: { field: "Notes", hidden: true } });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("GUEST_CANNOT_MODIFY_CONFIG");
  });
});

describe("POST /api/config and /api/config/create-spreadsheet", () => {
  const NEW_URL = "https://docs.google.com/spreadsheets/d/new-sheet-id/edit";
  const REPORT = { sheetCurrencies: ["EUR"], customColumns: ["Notes"], tabAction: "found", headersAction: "valid" };

  beforeEach(() => {
    const owner = { ...OWNER, accessToken: "token", accessTokenExpiresAt: Date.now() + 3_600_000 };
    mocks.store.getUserRecord.mockImplementation(async (email) => (email === OWNER.email ? owner : USERS[email] ?? null));
    mocks.store.updateUserRecord.mockImplementation(async (_email, updater) => updater(owner));
    mocks.sheets.detectConfigSheet.mockResolvedValue({ mode: "default" });
    mocks.sheets.validateSpreadsheet.mockResolvedValue(REPORT);
    mocks.sheets.createSpreadsheet.mockResolvedValue({ spreadsheetId: "created-id", spreadsheetUrl: NEW_URL });
  });

  it("should return a complete config with stored hidden columns when connecting a sheet", async () => {
    signInAs(OWNER);
    mocks.store.getHiddenColumns.mockResolvedValue(["Notes"]);

    const res = await request("POST", "/api/config", { body: { spreadsheetUrl: NEW_URL } });

    expect(res.status).toBe(200);
    expect(res.body.config).toMatchObject({
      spreadsheetId: "new-sheet-id",
      hiddenColumns: ["Notes"],
      isGuest: false,
      accessLevel: "edit",
      ownerEmail: null,
      connectionOrigin: "existing",
    });
    expect(mocks.store.getHiddenColumns).toHaveBeenCalledWith(OWNER.id, "new-sheet-id");
  });

  it("should return a complete config with no hidden columns when creating a sheet", async () => {
    signInAs(OWNER);

    const res = await request("POST", "/api/config/create-spreadsheet", { body: {} });

    expect(res.status).toBe(200);
    expect(res.body.config).toMatchObject({
      spreadsheetId: "created-id",
      hiddenColumns: [],
      isGuest: false,
      accessLevel: "edit",
      ownerEmail: null,
      connectionOrigin: "created",
    });
  });

  it("should return the template's predefined categories and config mode when creating a sheet", async () => {
    signInAs(OWNER);
    const mapping = { Date: "When" };
    mocks.sheets.detectConfigSheet.mockResolvedValue({
      mode: "config-driven",
      mapping,
      predefinedCategories: ["Food & Groceries", "Dining Out"],
    });

    const res = await request("POST", "/api/config/create-spreadsheet", { body: {} });

    expect(res.status).toBe(200);
    expect(mocks.sheets.detectConfigSheet).toHaveBeenCalledWith(expect.anything(), "created-id");
    expect(mocks.sheets.validateSpreadsheet).toHaveBeenCalledWith(expect.anything(), "created-id", mapping);
    expect(res.body.config).toMatchObject({
      configMode: "config-driven",
      predefinedCategories: ["Food & Groceries", "Dining Out"],
    });
  });

  it("should return no predefined categories when the created sheet has no Config tab", async () => {
    signInAs(OWNER);

    const res = await request("POST", "/api/config/create-spreadsheet", { body: {} });

    expect(res.body.config).toMatchObject({ configMode: "default", predefinedCategories: [] });
  });

  it("should return the stored connection origin from GET /api/config for an owner", async () => {
    signInAs(OWNER);
    mocks.store.getUserRecord.mockImplementation(async (email) =>
      email === OWNER.email ? { ...OWNER, accessToken: "token", accessTokenExpiresAt: Date.now() + 3_600_000, connectionValidatedAt: new Date(), connectionOrigin: "existing" } : USERS[email] ?? null,
    );
    mocks.store.getHiddenColumns.mockResolvedValue([]);

    const res = await request("GET", "/api/config");

    expect(res.status).toBe(200);
    expect(res.body.config.connectionOrigin).toBe("existing");
  });

  it("does not activate or record provenance for a first setup that fails validation", async () => {
    signInAs({ ...OWNER, spreadsheetId: null, spreadsheetUrl: null });
    mocks.sheets.validateSpreadsheet.mockRejectedValueOnce(new Error("candidate validation failed"));

    const res = await request("POST", "/api/config", { body: { spreadsheetUrl: NEW_URL } });

    expect(res.status).toBe(400);
    expect(mocks.store.reserveConnectionChange).toHaveBeenCalledOnce();
    expect(mocks.store.saveValidatedConnection).not.toHaveBeenCalled();
  });

  it("preserves an established setup and its provenance when a replacement fails validation", async () => {
    signInAs(OWNER);
    mocks.sheets.validateSpreadsheet.mockRejectedValueOnce(new Error("replacement validation failed"));

    const res = await request("POST", "/api/config", { body: { spreadsheetUrl: NEW_URL } });

    expect(res.status).toBe(400);
    expect(mocks.store.saveValidatedConnection).not.toHaveBeenCalled();
    expect(mocks.store.disconnectValidatedConnection).not.toHaveBeenCalled();
  });

  it("does not persist a newly created setup when post-creation validation fails", async () => {
    signInAs({ ...OWNER, spreadsheetId: null, spreadsheetUrl: null });
    mocks.sheets.validateSpreadsheet.mockRejectedValueOnce(new Error("created sheet validation failed"));

    const res = await request("POST", "/api/config/create-spreadsheet", { body: {} });

    expect(res.status).toBe(400);
    expect(mocks.store.saveValidatedConnection).not.toHaveBeenCalled();
  });
});

describe("GET /api/sharing", () => {
  it("should list the owner's shares", async () => {
    signInAs(OWNER);
    mocks.sharing.listSharesForOwner.mockResolvedValue([{ guestEmail: GUEST.email, accessLevel: "view" }]);

    const res = await request("GET", "/api/sharing");

    expect(res.status).toBe(200);
    expect(res.body.shares).toHaveLength(1);
    expect(mocks.sharing.listSharesForOwner).toHaveBeenCalledWith(OWNER.id);
  });

  it("should return 500 when listing fails", async () => {
    signInAs(OWNER);
    mocks.sharing.listSharesForOwner.mockRejectedValue(new Error("db down"));

    const res = await request("GET", "/api/sharing");

    expect(res.status).toBe(500);
  });

  it("should return 403 for a guest", async () => {
    signInAsGuest();

    const res = await request("GET", "/api/sharing");

    expect(res.status).toBe(403);
  });
});

describe("POST /api/sharing", () => {
  it.each([
    ["a missing email", { accessLevel: "view" }],
    ["a malformed email", { guestEmail: "not-an-email", accessLevel: "view" }],
    ["an invalid access level", { guestEmail: "new@test.com", accessLevel: "admin" }],
    ["the owner's own email", { guestEmail: OWNER.email.toUpperCase(), accessLevel: "view" }],
  ])("should return 400 for %s", async (_label, body) => {
    signInAs(OWNER);

    const res = await request("POST", "/api/sharing", { body });

    expect(res.status).toBe(400);
    expect(mocks.sharing.addShare).not.toHaveBeenCalled();
  });

  it("should return 409 GUEST_HAS_OWN_SETUP when the guest already has a setup", async () => {
    signInAs(OWNER);
    mocks.store.hasOwnIndependentSetup.mockResolvedValue(true);

    const res = await request("POST", "/api/sharing", { body: { guestEmail: "new@test.com", accessLevel: "view" } });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("GUEST_HAS_OWN_SETUP");
  });

  it("should create the share, notify the guest, and return 201", async () => {
    signInAs(OWNER);
    mocks.store.hasOwnIndependentSetup.mockResolvedValue(false);

    const res = await request("POST", "/api/sharing", { body: { guestEmail: " New@Test.com ", accessLevel: "edit" } });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ guestEmail: "new@test.com", accessLevel: "edit" });
    expect(mocks.sharing.addShare).toHaveBeenCalledWith(OWNER.id, "new@test.com", "edit");
    expect(mocks.email.sendShareGrantedEmail).toHaveBeenCalledWith({
      ownerEmail: OWNER.email,
      ownerName: "Test",
      guestEmail: "new@test.com",
    });
  });

  it("should return 409 when the guest is already shared with", async () => {
    signInAs(OWNER);
    mocks.store.hasOwnIndependentSetup.mockResolvedValue(false);
    mocks.sharing.addShare.mockRejectedValue(Object.assign(new Error("duplicate"), { code: "23505" }));

    const res = await request("POST", "/api/sharing", { body: { guestEmail: "new@test.com", accessLevel: "view" } });

    expect(res.status).toBe(409);
    expect(mocks.email.sendShareGrantedEmail).not.toHaveBeenCalled();
  });

  it("should return 500 on an unexpected failure", async () => {
    signInAs(OWNER);
    mocks.store.hasOwnIndependentSetup.mockRejectedValue(new Error("db down"));

    const res = await request("POST", "/api/sharing", { body: { guestEmail: "new@test.com", accessLevel: "view" } });

    expect(res.status).toBe(500);
  });
});

describe("PATCH /api/sharing/:guestEmail", () => {
  it("should return 400 for an invalid access level", async () => {
    signInAs(OWNER);

    const res = await request("PATCH", "/api/sharing/guest%40test.com", { body: { accessLevel: "owner" } });

    expect(res.status).toBe(400);
  });

  it("should return 404 when the share does not exist", async () => {
    signInAs(OWNER);
    mocks.sharing.updateShareAccessLevel.mockResolvedValue(false);

    const res = await request("PATCH", "/api/sharing/guest%40test.com", { body: { accessLevel: "view" } });

    expect(res.status).toBe(404);
  });

  it("should update the access level", async () => {
    signInAs(OWNER);
    mocks.sharing.updateShareAccessLevel.mockResolvedValue(true);

    const res = await request("PATCH", "/api/sharing/Guest%40Test.com", { body: { accessLevel: "view" } });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ guestEmail: GUEST.email, accessLevel: "view" });
    expect(mocks.sharing.updateShareAccessLevel).toHaveBeenCalledWith(OWNER.id, GUEST.email, "view");
  });

  it("should return 500 when the update fails", async () => {
    signInAs(OWNER);
    mocks.sharing.updateShareAccessLevel.mockRejectedValue(new Error("db down"));

    const res = await request("PATCH", "/api/sharing/guest%40test.com", { body: { accessLevel: "view" } });

    expect(res.status).toBe(500);
  });
});

describe("DELETE /api/sharing/:guestEmail", () => {
  it("should revoke the share, notify the guest, and return 204", async () => {
    signInAs(OWNER);

    const res = await request("DELETE", "/api/sharing/guest%40test.com");

    expect(res.status).toBe(204);
    expect(mocks.sharing.removeShare).toHaveBeenCalledWith(OWNER.id, GUEST.email);
    expect(mocks.email.sendShareRevokedEmail).toHaveBeenCalledWith({ ownerEmail: OWNER.email, guestEmail: GUEST.email });
  });

  it("should return 500 when revoking fails", async () => {
    signInAs(OWNER);
    mocks.sharing.removeShare.mockRejectedValue(new Error("db down"));

    const res = await request("DELETE", "/api/sharing/guest%40test.com");

    expect(res.status).toBe(500);
    expect(mocks.email.sendShareRevokedEmail).not.toHaveBeenCalled();
  });
});

describe("POST /api/sharing/guest/reset", () => {
  it("should unlink the guest and return 204", async () => {
    signInAsGuest();

    const res = await request("POST", "/api/sharing/guest/reset");

    expect(res.status).toBe(204);
    expect(mocks.sharing.removeShareAsGuest).toHaveBeenCalledWith(GUEST.email);
  });

  it("should return 403 for an owner", async () => {
    signInAs(OWNER);

    const res = await request("POST", "/api/sharing/guest/reset");

    expect(res.status).toBe(403);
  });

  it("should return 500 when unlinking fails", async () => {
    signInAsGuest();
    mocks.sharing.removeShareAsGuest.mockRejectedValue(new Error("db down"));

    const res = await request("POST", "/api/sharing/guest/reset");

    expect(res.status).toBe(500);
  });
});

describe("admin metrics and usage activity", () => {
  it("allows an admin to load metrics with identity-only auth and no shared-setup lookup", async () => {
    signInAs(ADMIN);
    mocks.sharing.getShareForGuest.mockResolvedValue({ ownerEmail: "missing-owner@test.com", accessLevel: "view" });
    mocks.usage.getAdminUsageMetrics.mockResolvedValue({ users: { total: 0 } });

    const res = await request("GET", "/api/admin/metrics");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ users: { total: 0 } });
    expect(mocks.sharing.getShareForGuest).not.toHaveBeenCalled();
    expect(mocks.usage.getAdminUsageMetrics).toHaveBeenCalledOnce();
  });

  it("denies non-admin access to usage metrics before reading them", async () => {
    signInAs(OWNER);
    const res = await request("GET", "/api/admin/metrics");
    expect(res.status).toBe(403);
    expect(mocks.usage.getAdminUsageMetrics).not.toHaveBeenCalled();
  });

  it("issues short-lived activity envelopes only for signed-in users and approved screens", async () => {
    signInAs(OWNER);
    const res = await request("GET", "/api/activity/envelope?eventId=123e4567-e89b-42d3-a456-426614174000&screen=history");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ envelope: "signed-envelope" });
    expect(mocks.usage.createUsageEnvelope).toHaveBeenCalledWith(expect.objectContaining({ userId: OWNER.id, browserId: expect.any(String), eventId: expect.any(String), screen: "history" }));
  });

  it("records a verified activity event and rejects invalid or expired envelopes", async () => {
    signInAs(OWNER);
    const event = { eventId: "123e4567-e89b-42d3-a456-426614174000", screen: "history", envelope: `${Buffer.from(JSON.stringify({ expiresAt: Date.now() + 120_000 })).toString("base64url")}.signature` };
    const res = await request("POST", "/api/activity", { body: event });
    expect(res.status).toBe(200);
    expect(mocks.usage.recordUsageActivity).toHaveBeenCalledWith(expect.objectContaining({ userId: OWNER.id, eventId: event.eventId }));

    mocks.usage.verifyUsageEnvelope.mockReturnValue(false);
    const expired = await request("POST", "/api/activity", { body: { ...event, eventId: "123e4567-e89b-42d3-a456-426614174001" } });
    expect(expired.status).toBe(400);
  });

  it("derives activity identity and browser scope from the authenticated request, not event payload claims", async () => {
    signInAs(OWNER);
    const eventId = "123e4567-e89b-42d3-a456-426614174000";
    const event = {
      eventId,
      screen: "history",
      envelope: `${Buffer.from(JSON.stringify({ expiresAt: Date.now() + 120_000 })).toString("base64url")}.signature`,
      userId: ADMIN.id,
      browserId: "attacker-controlled-browser",
      timestamp: "2001-01-01T00:00:00Z",
    };

    const res = await request("POST", "/api/activity", { body: event });

    expect(res.status).toBe(200);
    expect(mocks.usage.recordUsageActivity).toHaveBeenCalledWith(expect.objectContaining({
      userId: OWNER.id,
      browserId: "123e4567-e89b-42d3-a456-426614174000",
      eventId,
    }));
    expect(mocks.usage.recordUsageActivity).not.toHaveBeenCalledWith(expect.objectContaining({ userId: ADMIN.id, browserId: event.browserId }));
  });

  it("returns a privacy-safe error for a receipt lookup failure without blocking later activity", async () => {
    signInAs(OWNER);
    const event = { eventId: "123e4567-e89b-42d3-a456-426614174000", screen: "history", envelope: `${Buffer.from(JSON.stringify({ expiresAt: Date.now() + 120_000 })).toString("base64url")}.signature` };
    mocks.usage.hasUsageEventReceipt.mockRejectedValueOnce(new Error("private database detail"));

    const failed = await request("POST", "/api/activity", { body: event });
    expect(failed.status).toBe(503);
    expect(failed.body).toEqual({ message: "Activity could not be recorded." });
    expect(mocks.usage.recordUsageActivity).not.toHaveBeenCalled();

    const recovered = await request("POST", "/api/activity", { body: event });
    expect(recovered.status).toBe(200);
    expect(recovered.body.accepted).toBe(true);
  });

  it("does not accept activity events without authentication or for unapproved screens", async () => {
    const unauthenticated = await request("POST", "/api/activity", { body: { eventId: "123e4567-e89b-42d3-a456-426614174000", screen: "home" } });
    expect(unauthenticated.status).toBe(401);
    signInAs(OWNER);
    const invalid = await request("POST", "/api/activity", { body: { eventId: "123e4567-e89b-42d3-a456-426614174000", screen: "not-a-screen" } });
    expect(invalid.status).toBe(400);
    expect(mocks.usage.recordUsageActivity).not.toHaveBeenCalled();
  });
});

describe("candidate spreadsheet mapping", () => {
  beforeEach(() => {
    mocks.store.getUserRecord.mockImplementation(async (email) => email === OWNER.email
      ? { ...OWNER, accessToken: "access-token", accessTokenExpiresAt: Date.now() + 3_600_000 }
      : USERS[email] ?? null);
    mocks.sheets.detectConfigSheet.mockResolvedValue({ mode: "config-driven", mapping: { Date: "When" } });
    mocks.sheets.readExpensesSheetHeader.mockResolvedValue(["When", "Amount"]);
  });

  it("reads a supplied candidate without activating it", async () => {
    signInAs(OWNER);
    const result = await request("GET", "/api/config/mapping?spreadsheetId=candidate-sheet");
    expect(result.status).toBe(200);
    expect(mocks.sheets.readExpensesSheetHeader).toHaveBeenCalledWith("access-token", "candidate-sheet");
    expect(mocks.store.saveValidatedConnection).not.toHaveBeenCalled();
  });

  it("prevents a shared guest from reading or writing an owner-only mapping candidate", async () => {
    signInAsGuest("edit");
    mocks.sharing.getShareForGuest.mockResolvedValue({ ownerEmail: OWNER.email, ownerUserId: OWNER.id, accessLevel: "edit" });

    const read = await request("GET", "/api/config/mapping?spreadsheetId=candidate-sheet");
    const write = await request("POST", "/api/config/mapping", {
      body: { spreadsheetId: "candidate-sheet", candidate: true, mapping: { Date: "When" }, confirmed: true },
    });

    expect(read.status).toBe(403);
    expect(write.status).toBe(403);
    expect(mocks.sheets.readExpensesSheetHeader).not.toHaveBeenCalled();
    expect(mocks.sheets.writeConfigSheetMapping).not.toHaveBeenCalled();
  });

  it("requires confirmed consent and writes only to the explicit owner candidate", async () => {
    signInAs(OWNER);
    const unconfirmed = await request("POST", "/api/config/mapping", { body: { spreadsheetId: "candidate-sheet", candidate: true, mapping: { Date: "When" }, confirmed: false } });
    expect(unconfirmed.status).toBe(400);
    expect(mocks.sheets.writeConfigSheetMapping).not.toHaveBeenCalled();

    const confirmed = await request("POST", "/api/config/mapping", { body: { spreadsheetId: "candidate-sheet", candidate: true, mapping: { Date: "When" }, confirmed: true } });
    expect(confirmed.status).toBe(200);
    expect(mocks.sheets.writeConfigSheetMapping).toHaveBeenCalledWith("access-token", "candidate-sheet", { Date: "When" });
    expect(mocks.store.saveValidatedConnection).not.toHaveBeenCalled();
  });
});

describe("admin logs", () => {
  it("should return 403 for a non-admin user", async () => {
    signInAs(OWNER);

    const res = await request("GET", "/api/admin/logs/files");

    expect(res.status).toBe(403);
  });

  it("should list log files for an admin", async () => {
    signInAs(ADMIN);
    mocks.logs.listLogFiles.mockReturnValue(["app-2026-09-29.log"]);

    const res = await request("GET", "/api/admin/logs/files");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ files: ["app-2026-09-29.log"] });
  });

  it("serves the existing log viewer to an admin without resolving shared setup", async () => {
    signInAs(ADMIN);
    mocks.sharing.getShareForGuest.mockResolvedValue({ ownerEmail: "missing-owner@test.com", accessLevel: "view" });
    const res = await fetch(`${baseUrl}/logs`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Admin Log Viewer");
    expect(mocks.sharing.getShareForGuest).not.toHaveBeenCalled();
  });

  it("does not serve the log viewer directly to non-admin users", async () => {
    signInAs(OWNER);
    const res = await fetch(`${baseUrl}/logs`);
    expect(res.status).toBe(403);
  });

  it("should return 400 for an unknown log file", async () => {
    signInAs(ADMIN);
    mocks.logs.readLogEntries.mockReturnValue(null);

    const res = await request("GET", "/api/admin/logs/tail?file=nope.log");

    expect(res.status).toBe(400);
  });

  it.each([
    ["", 200],
    ["&lines=0", 200],
    ["&lines=-5", 1],
    ["&lines=5000", 1000],
    ["&lines=50", 50],
  ])("should clamp lines for query '%s' to %i", async (suffix, expected) => {
    signInAs(ADMIN);
    mocks.logs.readLogEntries.mockReturnValue([]);

    const res = await request("GET", `/api/admin/logs/tail?file=app.log&level=error&q=boom${suffix}`);

    expect(res.status).toBe(200);
    expect(mocks.logs.readLogEntries).toHaveBeenCalledWith({ file: "app.log", level: "error", q: "boom", lines: expected });
  });
});


describe("mapping target validation", () => {
  beforeEach(() => signInAs(OWNER));
  it.each([undefined, null, 42, {}, "", "bad id"])("rejects malformed explicit target %j before Google writes", async (spreadsheetId) => {
    const result = await request("POST", "/api/config/mapping", { body: { spreadsheetId, mapping: {}, confirmed: true } });
    expect(result.status).toBe(400);
    expect(mocks.sheets.writeConfigSheetMapping).not.toHaveBeenCalled();
  });
  it("rejects an old configured editor after the active sheet changed", async () => {
    const result = await request("POST", "/api/config/mapping", { body: { spreadsheetId: "previous-sheet", mapping: {}, confirmed: true } });
    expect(result.status).toBe(409);
    expect(mocks.sheets.writeConfigSheetMapping).not.toHaveBeenCalled();
  });
});

describe("startup service account key validation", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", SERVICE_ACCOUNT_KEY);
  });

  it("logs an alertable error and refuses to start when the key is not a valid PEM", async () => {
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", "-----BEGIN PRIVATE KEY-----\nnot-base64\n-----END PRIVATE KEY-----");
    vi.resetModules();
    const { default: logger } = await import("../../app-server/logger.js");
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => logger);
    vi.useFakeTimers({ toFake: ["setTimeout"] });

    const startup = import("../../app-server/index.js");
    const rejection = expect(startup).rejects.toThrow("is not a valid PEM private key");
    await vi.advanceTimersByTimeAsync(3000);
    await rejection;

    expect(errorSpy).toHaveBeenCalledWith(
      "startup_invalid_service_account_key",
      expect.objectContaining({ event: "startup_invalid_service_account_key" }),
    );
  });
});
