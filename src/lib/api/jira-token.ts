import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// Encryption of the Jira API tokens that project owners save (#75).
//
// The database stores only the encrypted token. The key lives in the server
// environment (JIRA_TOKEN_ENCRYPTION_KEY, 32 random bytes in base64), so the
// stored value is useless without it, and the token never reaches a browser.
//
// AES-256-GCM: a fresh 12-byte IV for every encryption and a 16-byte tag that
// detects any change. The project ID is authenticated data, so a token saved
// for one project cannot be copied to another.
//
// Stored format: v1:<iv>:<tag>:<ciphertext>, each part in base64.

const version = "v1";
const ivLength = 12;
const tagLength = 16;
const keyLength = 32;

export class JiraTokenKeyError extends Error {}

// Reads the key from the environment. Throws JiraTokenKeyError when it is
// missing or not 32 bytes, so a misconfigured server fails loudly.
export function readJiraTokenKey(
  value = process.env.JIRA_TOKEN_ENCRYPTION_KEY,
): Buffer {
  const text = (value ?? "").trim();
  const key = Buffer.from(text, "base64");
  if (text === "" || key.length !== keyLength || key.toString("base64") !== text) {
    throw new JiraTokenKeyError(
      "JIRA_TOKEN_ENCRYPTION_KEY must be 32 random bytes in base64",
    );
  }
  return key;
}

export function encryptJiraToken(token: string, projectId: string, key: Buffer) {
  const iv = randomBytes(ivLength);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: tagLength });
  cipher.setAAD(Buffer.from(projectId, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [
    version,
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

// Returns the token, or null when the value was not made by encryptJiraToken
// with this key and project (another key, another project, or a changed value).
export function decryptJiraToken(stored: string, projectId: string, key: Buffer) {
  const parts = stored.split(":");
  if (parts.length !== 4 || parts[0] !== version) return null;

  const [, ivText, tagText, dataText] = parts;
  const iv = Buffer.from(ivText, "base64");
  const tag = Buffer.from(tagText, "base64");
  if (iv.length !== ivLength || tag.length !== tagLength) return null;

  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: tagLength });
    decipher.setAAD(Buffer.from(projectId, "utf8"));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([
      decipher.update(Buffer.from(dataText, "base64")),
      decipher.final(),
    ]);
    return plain.toString("utf8");
  } catch {
    return null;
  }
}