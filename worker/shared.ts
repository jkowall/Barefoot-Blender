/**
 * What the three Barefoot apps share about an account: its global settings, the email address of each
 * sign-in method, and whether the person wants to be emailed. The tables are Choptima's
 * (0006_shared_settings_and_email.sql), and every app goes by the same rules (docs/sync.md, Global
 * Settings).
 *
 * An address is only ever shown and used for contact. Accounts are found by (provider, subject) and
 * never by an address.
 */
import type { D1PreparedStatement, Env } from "./env";
import type { ProviderName } from "./providers";
import { SESSION_APP } from "./sessions";
import { isSharedValue, type SharedChange, type SharedSetting } from "../src/sync/transport";

/** The address a provider gave with a sign-in. */
export interface ProviderEmail {
  readonly address: string;
  readonly verified: boolean;
  /** A private relay address, as Apple's Hide My Email gives. */
  readonly relay: boolean;
}

/** The longest address that mail can be sent to (RFC 5321). */
const MAX_EMAIL_LENGTH = 254;

/** The address in a verified ID token, or null when the provider left it out. Apple writes its booleans as text too. */
export function emailFrom(claims: Readonly<Record<string, unknown>>): ProviderEmail | null {
  const { email } = claims;
  if (typeof email !== "string" || email.length > MAX_EMAIL_LENGTH || !/^[^\s@]+@[^\s@]+$/.test(email)) return null;
  const yes = (value: unknown): boolean => value === true || value === "true";
  return {
    address: email,
    verified: yes(claims.email_verified),
    relay: yes(claims.is_private_email) || email.toLowerCase().endsWith("@privaterelay.appleid.com"),
  };
}

/** Keeps the address of the sign-in just made. One that brought none leaves what is stored. */
export async function rememberEmail(env: Env, provider: ProviderName, subject: string, email: ProviderEmail | null): Promise<void> {
  if (email === null) return;
  await env.DB.prepare("UPDATE identities SET email = ?, email_verified = ?, email_is_relay = ? WHERE provider = ? AND subject = ?")
    .bind(email.address, Number(email.verified), Number(email.relay), provider, subject)
    .run();
}

export interface AccountEmails {
  readonly emails: readonly { readonly provider: ProviderName; readonly address: string; readonly verified: boolean; readonly relay: boolean }[];
  /** Whose address is used for contact, or null when there is none. */
  readonly contact: ProviderName | null;
  /** Null when the person was never told of the choice. They are not emailed then. */
  readonly emailChoice: { readonly wanted: boolean; readonly chosen: boolean } | null;
}

export async function accountEmails(env: Env, userId: string): Promise<AccountEmails> {
  const { results } = await env.DB.prepare(
    "SELECT provider, email, email_verified, email_is_relay FROM identities WHERE user_id = ? AND email IS NOT NULL ORDER BY created_at, provider",
  )
    .bind(userId)
    .all<{ provider: ProviderName; email: string; email_verified: number | null; email_is_relay: number | null }>();
  const picked = await env.DB.prepare("SELECT value FROM account_settings WHERE user_id = ? AND name = 'email.provider'").bind(userId).first<{ value: string | null }>();
  const choice = await env.DB.prepare("SELECT wanted, chosen FROM email_choices WHERE user_id = ? ORDER BY seq DESC LIMIT 1")
    .bind(userId)
    .first<{ wanted: number; chosen: number }>();
  const emails = results.map((row) => ({ provider: row.provider, address: row.email, verified: row.email_verified === 1, relay: row.email_is_relay === 1 }));
  return {
    emails,
    contact: (emails.find(({ provider }) => JSON.stringify(provider) === picked?.value) ?? emails[0])?.provider ?? null,
    emailChoice: choice === null ? null : { wanted: choice.wanted === 1, chosen: choice.chosen === 1 },
  };
}

/**
 * Adds a row for the choice. One the person only left at its default counts just the first time: shown
 * again on another device, the default must not undo what they chose.
 */
export async function addEmailChoice(env: Env, userId: string, choice: { wanted: boolean; chosen: boolean; wording: string }, now: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO email_choices (user_id, wanted, chosen, created_at, app, wording)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE ?3 = 1 OR NOT EXISTS (SELECT 1 FROM email_choices WHERE user_id = ?1)`,
  )
    .bind(userId, Number(choice.wanted), Number(choice.chosen), now, SESSION_APP, choice.wording)
    .run();
}

/** For the batch that unlinks a provider: its address is no longer the one picked for contact. */
export function forgetPicked(env: Env, userId: string, provider: ProviderName): D1PreparedStatement {
  return env.DB.prepare(
    `DELETE FROM account_settings WHERE user_id = ?1 AND name = 'email.provider' AND value = ?2
      AND NOT EXISTS (SELECT 1 FROM identities WHERE user_id = ?1 AND provider = ?3)`,
  ).bind(userId, JSON.stringify(provider), provider);
}

/** The changes a request carries, or null when one cannot be stored. */
export function readSharedChanges(value: unknown): SharedChange[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) return null;
  const changes: SharedChange[] = [];
  for (const raw of value as unknown[]) {
    if (typeof raw !== "object" || raw === null) return null;
    const { name, value: held, changedAt } = raw as Record<string, unknown>;
    if (typeof name !== "string" || !isSharedValue(name, held)) return null;
    if (typeof changedAt !== "number" || !Number.isSafeInteger(changedAt) || changedAt < 0) return null;
    changes.push({ name, value: held as string | null, changedAt });
  }
  return changes;
}

/**
 * Stores the changes that are newer than what is there. A time in the future counts as now, so that a
 * device whose clock is ahead does not keep a setting to itself.
 */
export function storingShared(env: Env, userId: string, changes: readonly SharedChange[], now: number): D1PreparedStatement[] {
  return changes.map(({ name, value, changedAt }) =>
    env.DB.prepare(
      `INSERT INTO account_settings (user_id, name, value, changed_at, app) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (user_id, name) DO UPDATE SET value = excluded.value, changed_at = excluded.changed_at, app = excluded.app
          WHERE excluded.changed_at > account_settings.changed_at`,
    ).bind(userId, name, value === null ? null : JSON.stringify(value), Math.min(changedAt, now), SESSION_APP),
  );
}

/** Every shared setting of the account, those only another app knows included. */
export async function sharedSettings(env: Env, userId: string): Promise<SharedSetting[]> {
  const { results } = await env.DB.prepare("SELECT name, value, changed_at FROM account_settings WHERE user_id = ? ORDER BY name")
    .bind(userId)
    .all<{ name: string; value: string | null; changed_at: number }>();
  return results.flatMap(({ name, value, changed_at: changedAt }) => {
    try {
      return [{ name, value: value === null ? null : (JSON.parse(value) as unknown), changedAt }];
    } catch {
      return [];
    }
  });
}
