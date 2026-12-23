/** Sign-in and account management against the Worker's endpoints. Nothing here syncs a record. */
export { clearAccountOutcome, captureAccountReturn, holdAccountOutcome, peekAccountOutcome, readAccountReturn, type AddressParts, type ReturnRead } from "./accountReturn";
export { SESSION_HEADER, createAccountClient, listIsFor, confirmUrl, startUrl, type AccountClient, type AccountClientOptions, type FetchLike } from "./client";
export { forgetEmailChoice, holdEmailChoice, readEmailChoice } from "./emailChoice";
export { ACCOUNT, ACTION_MESSAGES, EMAIL, FAILURE_MESSAGES, OUTCOME_MESSAGES } from "./words";
export { ACCOUNT_OUTCOMES, PROVIDERS, isAccountOutcome, isProvider, type AccountEmails, type AccountFailure, type AccountOutcome, type AccountResult, type AccountSession, type EmailChoice, type Health, type Provider, type SessionState } from "./types";
