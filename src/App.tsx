import { Suspense, lazy, useEffect, useMemo, useState, type JSX } from "react";
import { NavBar, TankIcon, Toggle, type NavItem } from "barefoot-design";
import { useSettingsStore } from "./state/settings";
import { captureAccountReturn, holdAccountOutcome, peekAccountOutcome } from "./auth/accountReturn";
import { useSyncStore } from "./sync/status";
import { listTopOffOptions } from "./utils/calculations";
import { isNativeApp } from "./utils/platform";
import {
  getSubscriptionStatus,
  openManageSubscription,
  purchaseAnnual,
  restorePurchases,
  type SubscriptionStatus
} from "./services/subscription";
import type { BugReportSource } from "./services/bugReport";
import StandardBlendTab from "./components/StandardBlendTab";
import TopOffTab from "./components/TopOffTab";
import MultiGasTab from "./components/MultiGasTab";
import UtilitiesTab from "./components/UtilitiesTab";
import AppMenu from "./components/AppMenu";
import { OfferedSettings } from "./components/OfferedSettings";
import SettingsPanel from "./components/SettingsPanel";
import ErrorBoundary from "./components/ErrorBoundary";
import SafetyAcknowledgement from "./components/SafetyAcknowledgement";
import SubscriptionPaywall from "./components/SubscriptionPaywall";
import { CalculatorIcon, MixIcon, TopOffIcon } from "./components/icons";
import BugReportDialog from "./components/BugReportDialog";

const APP_VERSION = __APP_VERSION__;
const CHANGELOG_URL = "https://github.com/jkowall/Barefoot-Blender/blob/main/CHANGELOG.md";
const REPO_URL = "https://github.com/jkowall/Barefoot-Blender";
const SAFETY_ACK_KEY = "barefoot-blender-safety-acknowledged";

// Nothing of accounts is in a build without them, so no such build can offer a sign-in (vite.config.ts).
const AccountDialog = __ACCOUNTS__ ? lazy(() => import("./components/AccountDialog")) : null;

// Back from a sign-in at /?account=<outcome>: read before the first render, so the address is clean and
// the Account dialog opens with the outcome.
if (__ACCOUNTS__) captureAccountReturn();

type AppTab = "standard" | "topoff" | "multi" | "utilities";

const APP_TABS: Record<AppTab, { title: string; label: string; icon: JSX.Element }> = {
  standard: { title: "Standard Blend", label: "Blend", icon: <TankIcon /> },
  topoff: { title: "Top-Off What-If", label: "Top-off", icon: <TopOffIcon /> },
  multi: { title: "Multi-Gas Blend", label: "Multi-gas", icon: <MixIcon /> },
  utilities: { title: "Utilities", label: "Utilities", icon: <CalculatorIcon /> }
};

const NAV_ITEMS: NavItem[] = Object.entries(APP_TABS).map(([key, { label, icon }]) => ({ key, label, icon, href: `#${key}` }));

type BugReportRequest = {
  source: BugReportSource;
  errorMessage?: string;
};

const getInitialSafetyAcknowledgement = (): boolean =>
  typeof window === "undefined" ? false : window.localStorage.getItem(SAFETY_ACK_KEY) === "true";

const getInitialSubscriptionStatus = (): SubscriptionStatus => {
  const nativeApp = isNativeApp();
  return {
    loading: true,
    active: !nativeApp,
    source: nativeApp ? "unknown" : "web"
  };
};

const App = (): JSX.Element => {
  const [activeTab, setActiveTab] = useState<AppTab>("standard");

  // The bar stays on screen, so without this a tab could open halfway down with no header.
  const openTab = (key: string): void => {
    setActiveTab(key as AppTab);
    window.scrollTo(0, 0);
  };
  const [settingsOpen, setSettingsOpen] = useState<"start" | "name" | null>(null);
  const [accountOpen, setAccountOpen] = useState(() => __ACCOUNTS__ && peekAccountOutcome() !== undefined);
  // Counts returns from a sign-in in the iOS and Android apps: each one reopens the dialog afresh.
  const [accountReturns, setAccountReturns] = useState(0);
  const [bugReportRequest, setBugReportRequest] = useState<BugReportRequest | null>(null);
  const [safetyAcknowledged, setSafetyAcknowledged] = useState(getInitialSafetyAcknowledgement);
  const [subscriptionStatus, setSubscriptionStatus] = useState<SubscriptionStatus>(getInitialSubscriptionStatus);
  const settings = useSettingsStore();
  const gasModelLabel = settings.gasModel === "gerg2008" ? "GERG-2008" : "Ideal partial pressure";

  const topOffOptions = useMemo(() => listTopOffOptions(settings.customGases), [settings.customGases]);

  useEffect(() => {
    if (!__ACCOUNTS__ || !isNativeApp()) return;
    let isMounted = true;
    let stop: (() => void) | undefined;
    void import("./auth/native").then(({ listenForNativeReturn }) => {
      if (!isMounted) return;
      stop = listenForNativeReturn((outcome) => {
        holdAccountOutcome(outcome);
        setAccountReturns((count) => count + 1);
        // Closing the browser changes nothing on screen beyond the dialog that opened it.
        if (outcome !== undefined) setAccountOpen(true);
      });
    });
    return () => {
      isMounted = false;
      stop?.();
    };
  }, []);

  // While Settings is open nothing is sent, since a value may be half typed, and nothing changes under it.
  useEffect(() => {
    if (__SYNC__) useSyncStore.getState().setEditing(settingsOpen !== null);
  }, [settingsOpen]);

  useEffect(() => {
    let mounted = true;
    void getSubscriptionStatus().then((status) => {
      if (mounted) {
        setSubscriptionStatus(status);
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  const acknowledgeSafety = (): void => {
    window.localStorage.setItem(SAFETY_ACK_KEY, "true");
    setSafetyAcknowledged(true);
  };

  const runSubscriptionAction = (action: () => Promise<SubscriptionStatus>): void => {
    setSubscriptionStatus((current) => ({ ...current, loading: true, error: undefined }));
    void action().then(setSubscriptionStatus);
  };

  const manageSubscription = (): void => {
    void openManageSubscription();
  };

  const openBugReport = (source: BugReportSource, error?: Error): void => {
    setBugReportRequest({
      source,
      errorMessage: error?.message
    });
  };

  if (!safetyAcknowledged) {
    return <SafetyAcknowledgement onAcknowledge={acknowledgeSafety} />;
  }

  if (isNativeApp() && !subscriptionStatus.active) {
    return (
      <SubscriptionPaywall
        status={subscriptionStatus}
        onPurchase={() => runSubscriptionAction(purchaseAnnual)}
        onRestore={() => runSubscriptionAction(restorePurchases)}
        onManage={manageSubscription}
      />
    );
  }

  return (
    <>
      <ErrorBoundary onReportBug={(error) => openBugReport("crash", error)}>
        <div className="app">
          <header className="bf-stage">
            <div className="bf-stage__bar">
              <div className="app-brand">
                <img className="app-logo" src="/logo-192.png" alt="" />
                <div>
                  <h1 className="app-title">{APP_TABS[activeTab].title}</h1>
                  <div className="app-subtitle">Barefoot Blender</div>
                </div>
              </div>
              <div className="app-actions">
                <AppMenu
                  onOpenSettings={() => setSettingsOpen("start")}
                  onOpenAccount={AccountDialog === null ? undefined : () => setAccountOpen(true)}
                  onAddName={() => setSettingsOpen("name")}
                />
              </div>
            </div>
          </header>

          <NavBar items={NAV_ITEMS} active={activeTab} onNavigate={openTab} />

          <main className="content">
            {__SYNC__ && <OfferedSettings />}
            {activeTab === "standard" && (
              <StandardBlendTab
                settings={settings}
                topOffOptions={topOffOptions}
                trainingModeEnabled={settings.trainingModeEnabled}
              />
            )}
            {activeTab === "topoff" && (
              <TopOffTab
                settings={settings}
                topOffOptions={topOffOptions}
                trainingModeEnabled={settings.trainingModeEnabled}
              />
            )}
            {activeTab === "multi" && (
              <MultiGasTab
                settings={settings}
                topOffOptions={topOffOptions}
                trainingModeEnabled={settings.trainingModeEnabled}
              />
            )}
            {activeTab === "utilities" && (
              <UtilitiesTab settings={settings} trainingModeEnabled={settings.trainingModeEnabled} />
            )}
          </main>

          <footer className="app-footer">
            <Toggle
              label="Training Mode"
              description="Shows the hand math under each result."
              checked={settings.trainingModeEnabled}
              onChange={settings.setTrainingModeEnabled}
            />
            <span className="app-version">Version {APP_VERSION}</span>
            <span className="app-model-badge">Gas model: {gasModelLabel}</span>
            <div className="app-footer-links">
              <a className="app-footer-link" href={CHANGELOG_URL} target="_blank" rel="noopener noreferrer">
                Release notes
              </a>
              <span className="app-footer-separator">•</span>
              <a className="app-footer-link" href={REPO_URL} target="_blank" rel="noopener noreferrer">
                GitHub
              </a>
              <span className="app-footer-separator">•</span>
              <a className="app-footer-link" href={isNativeApp() ? "https://trimix-blender.com/privacy/" : "/privacy/"} target="_blank" rel="noopener noreferrer">
                Privacy
              </a>
              <span className="app-footer-separator">•</span>
              <a className="app-footer-link" href="/terms/" target="_blank" rel="noopener noreferrer">
                Terms
              </a>
              <span className="app-footer-separator">•</span>
              <a className="app-footer-link" href="/support/" target="_blank" rel="noopener noreferrer">
                Support
              </a>
              <span className="app-footer-separator">•</span>
              <button
                className="app-footer-link app-footer-link-button"
                type="button"
                onClick={() => openBugReport("footer")}
              >
                Report bug
              </button>
            </div>
          </footer>

          {AccountDialog !== null && accountOpen && (
            <Suspense fallback={null}>
              <AccountDialog key={accountReturns} onClose={() => setAccountOpen(false)} />
            </Suspense>
          )}

          {settingsOpen !== null && (
            <SettingsPanel
              focusName={settingsOpen === "name"}
              onClose={() => setSettingsOpen(null)}
              onReportBug={() => {
                setSettingsOpen(null);
                openBugReport("settings");
              }}
            />
          )}
        </div>
      </ErrorBoundary>
      {bugReportRequest !== null && (
        <BugReportDialog
          activeTab={activeTab}
          appVersion={APP_VERSION}
          errorMessage={bugReportRequest.errorMessage}
          onClose={() => setBugReportRequest(null)}
          source={bugReportRequest.source}
        />
      )}
    </>
  );
};

export default App;
