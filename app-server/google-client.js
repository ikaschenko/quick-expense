import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { GoogleAuth } from "google-auth-library";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SA_KEY_FILE = join(__dirname, "config", "service-account.json");
const _saKeyData = JSON.parse(readFileSync(SA_KEY_FILE, "utf-8"));

export const SERVICE_ACCOUNT_EMAIL = _saKeyData.client_email;

// Rebuilds a PEM mangled by secret stores: wrapping quotes, literal "\n", collapsed newlines, CRLF.
export function normalizePrivateKey(raw) {
  const match = /-----BEGIN ([A-Z ]+)-----([\s\S]*?)-----END \1-----/.exec(raw);
  if (!match) return raw.trim();
  const body = match[2].replaceAll(/\\[nr]|\s|["']/g, "");
  const lines = body.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${match[1]}-----\n${lines.join("\n")}\n-----END ${match[1]}-----\n`;
}

// Throws without echoing key material when the env var is missing or not a parseable private key.
export function getServiceAccountPrivateKey() {
  const pem = normalizePrivateKey(requireEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY"));
  try {
    crypto.createPrivateKey(pem);
  } catch (cause) {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY is not a valid PEM private key.", { cause });
  }
  return pem;
}

let _saAuth = null;
export async function getServiceAccountAccessToken() {
  if (!_saAuth) {
    // service-account.json ships with a placeholder private_key; the real PEM lives in the env var.
    _saKeyData.private_key = getServiceAccountPrivateKey();
    _saAuth = new GoogleAuth({
      credentials: _saKeyData,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
  }
  const client = await _saAuth.getClient();
  const { token } = await client.getAccessToken();
  if (!token) throw new Error("Failed to obtain service account access token.");
  return token;
}

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";

function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }

  return value;
}

function toBase64Url(value) {
  return Buffer.from(value)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/g, "");
}

export function getGoogleClientId() {
  return process.env.GOOGLE_CLIENT_ID?.trim() ?? process.env.VITE_GOOGLE_CLIENT_ID?.trim() ?? "";
}

export function getFrontendBaseUrl() {
  return requireEnv("FRONTEND_BASE_URL");
}

export function createPkcePair() {
  const verifier = toBase64Url(crypto.randomBytes(32));
  const challenge = toBase64Url(crypto.createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export function buildGoogleAuthorizationUrl({ state, codeChallenge }) {
  const params = new URLSearchParams({
    client_id: getGoogleClientId(),
    redirect_uri: requireEnv("GOOGLE_REDIRECT_URI"),
    response_type: "code",
    scope: `openid email profile ${DRIVE_FILE_SCOPE}`,
    access_type: "offline",
    prompt: "consent",
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });

  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

export async function exchangeAuthorizationCode({ code, codeVerifier }) {
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      client_id: getGoogleClientId(),
      client_secret: requireEnv("GOOGLE_CLIENT_SECRET"),
      redirect_uri: requireEnv("GOOGLE_REDIRECT_URI"),
      grant_type: "authorization_code",
      code,
      code_verifier: codeVerifier,
    }),
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new Error(
      `Google code exchange failed: ${payload.error ?? response.status} ${payload.error_description ?? ""}`.trim(),
    );
  }

  return payload;
}

export async function refreshAccessToken(refreshToken) {
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      client_id: getGoogleClientId(),
      client_secret: requireEnv("GOOGLE_CLIENT_SECRET"),
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new Error(
      `Google token refresh failed: ${payload.error ?? response.status} ${payload.error_description ?? ""}`.trim(),
    );
  }

  return payload;
}

export async function fetchGoogleUserInfo(accessToken) {
  const response = await fetch(GOOGLE_USERINFO_URL, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  const payload = await response.json();
  if (!response.ok || !payload.email) {
    throw new Error("Failed to fetch Google user profile.");
  }

  return payload;
}
