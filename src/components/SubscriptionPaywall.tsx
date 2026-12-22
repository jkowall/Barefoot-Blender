import type { JSX } from "react";
import type { SubscriptionStatus } from "../services/subscription";
import { Notice } from "./Notice";

const PRIVACY_URL = "https://trimix-blender.com/privacy/";
const TERMS_URL = "https://trimix-blender.com/terms/";

type SubscriptionPaywallProps = {
  status: SubscriptionStatus;
  onPurchase: () => void;
  onRestore: () => void;
  onManage: () => void;
};

const SubscriptionPaywall = ({
  status,
  onPurchase,
  onRestore,
  onManage
}: SubscriptionPaywallProps): JSX.Element => (
  <div className="blocking-screen">
    <div className="card blocking-card paywall-card">
      <img className="blocking-logo" src="/logo-192.png" alt="Barefoot Blender logo" />
      <h1>Barefoot Blender Pro</h1>
      <p>
        Unlock the native app for trimix and nitrox gas blending, dive utilities, offline app assets,
        and ongoing platform maintenance.
      </p>
      <div className="subscription-price">$4.99/year</div>
      <p className="subscription-detail">
        Barefoot Blender Pro is an annual auto-renewing subscription.
      </p>
      <p className="table-note">
        Auto-renews yearly until canceled. Manage cancellation and refunds through your store account.
        Purchase, restore, and periodic subscription verification require an internet connection.
      </p>
      <div className="paywall-links" aria-label="Subscription legal links">
        <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">Privacy Policy</a>
        <a href={TERMS_URL} target="_blank" rel="noopener noreferrer">Terms of Use (EULA)</a>
      </div>
      {status.error && <Notice tone="caution">{status.error}</Notice>}
      <div className="blocking-actions">
        <button className="calculate-button" type="button" disabled={status.loading} onClick={onPurchase}>
          {status.loading ? "Checking..." : "Subscribe"}
        </button>
        <button className="settings-close" type="button" disabled={status.loading} onClick={onRestore}>
          Restore Purchases
        </button>
        <button className="link-button" type="button" onClick={onManage}>
          Manage subscription
        </button>
      </div>
    </div>
  </div>
);

export default SubscriptionPaywall;
