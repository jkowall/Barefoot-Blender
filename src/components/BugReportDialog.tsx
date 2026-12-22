import { useMemo, useRef, useState, type JSX } from "react";
import { Button, Checkbox, CloseIcon, DialogFrame, IconButton, TextField } from "barefoot-design";
import { useSessionStore, type SessionState } from "../state/session";
import { useSettingsStore, type SettingsSnapshot } from "../state/settings";
import {
  buildBugReport,
  buildBugReportMailtoLink,
  collectBrowserDiagnostics,
  type BugReportPlatform,
  type BugReportSource
} from "../services/bugReport";
import { getNativePlatform, isNativeApp } from "../utils/platform";
import { Notice } from "./Notice";

type BugReportDialogProps = {
  activeTab: string;
  appVersion: string;
  errorMessage?: string;
  onClose: () => void;
  source: BugReportSource;
};

const getPlatform = (): BugReportPlatform => getNativePlatform() ?? "web";

const getCurrentInputs = (activeTab: string, session: SessionState): Record<string, unknown> | undefined => {
  if (activeTab === "standard") return session.standardBlend;
  if (activeTab === "topoff") return session.topOff;
  if (activeTab === "multi") return session.multiGas;
  if (activeTab === "utilities") return session.utilities;
  return undefined;
};

const buildSettingsSummary = (settings: SettingsSnapshot): Pick<
  SettingsSnapshot,
  "pressureUnit" | "depthUnit" | "defaultMaxPPO2" | "defaultContingencyPPO2" | "oxygenIsNarcotic"
> => ({
  pressureUnit: settings.pressureUnit,
  depthUnit: settings.depthUnit,
  defaultMaxPPO2: settings.defaultMaxPPO2,
  defaultContingencyPPO2: settings.defaultContingencyPPO2,
  oxygenIsNarcotic: settings.oxygenIsNarcotic
});

const BugReportDialog = ({
  activeTab,
  appVersion,
  errorMessage,
  onClose,
  source
}: BugReportDialogProps): JSX.Element => {
  const settings = useSettingsStore();
  const session = useSessionStore();
  const [whatHappened, setWhatHappened] = useState(errorMessage === undefined ? "" : `Crash: ${errorMessage}`);
  const [expectedBehavior, setExpectedBehavior] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [includeDiagnostics, setIncludeDiagnostics] = useState(false);
  const [status, setStatus] = useState<string | undefined>();
  const previewRef = useRef<HTMLTextAreaElement>(null);

  const report = useMemo(() => {
    const browserDiagnostics = collectBrowserDiagnostics();
    const platform = getPlatform();
    const diagnostics = {
      appVersion,
      platform,
      runtimeContext: isNativeApp() ? "native" as const : browserDiagnostics.runtimeContext,
      userAgent: browserDiagnostics.userAgent,
      urlPath: browserDiagnostics.urlPath,
      activeTab,
      pressureUnit: settings.pressureUnit,
      depthUnit: settings.depthUnit,
      online: browserDiagnostics.online,
      viewport: browserDiagnostics.viewport,
      currentInputs: {
        settings: buildSettingsSummary(settings),
        activeCalculator: getCurrentInputs(activeTab, session)
      },
      errorMessage
    };

    return buildBugReport({
      appVersion,
      platform,
      source,
      whatHappened,
      expectedBehavior,
      contactEmail,
      includeDiagnostics,
      diagnostics
    });
  }, [activeTab, appVersion, contactEmail, errorMessage, expectedBehavior, includeDiagnostics, session, settings, source, whatHappened]);

  const mailto = useMemo(() => buildBugReportMailtoLink(report), [report]);

  const emailReport = (): void => {
    if (typeof window === "undefined") {
      setStatus("Email handoff is unavailable in this environment. Copy the report instead.");
      return;
    }
    window.location.href = mailto.url;
    setStatus(mailto.truncated
      ? "Email opened with a shortened report. Copy report has the full content."
      : "Email opened. Copy report remains available if the mail client did not launch.");
  };

  const copyReport = async (): Promise<void> => {
    try {
      if (navigator.clipboard === undefined) {
        throw new Error("Clipboard API unavailable");
      }
      await navigator.clipboard.writeText(report.body);
      setStatus("Report copied.");
    } catch {
      previewRef.current?.focus();
      previewRef.current?.select();
      setStatus("Clipboard unavailable. The report preview is selected for manual copy.");
    }
  };

  return (
    <DialogFrame open presentation="modal" onCancel={onClose} titleId="bug-report-title" focusSelector="textarea">
      <div className="bf-dialog__panel">
        <header className="bf-dialog__header">
          <h2 className="bf-dialog__title" id="bug-report-title">Report bug</h2>
          <IconButton icon={<CloseIcon />} label="Close" onClick={onClose} variant="quiet" />
        </header>

        <div className="bug-report-form">
          <TextField label="What happened?" multiline value={whatHappened} onChange={setWhatHappened} />

          <TextField label="What did you expect?" multiline value={expectedBehavior} onChange={setExpectedBehavior} />

          <div className="bf-field">
            <label className="bf-field__label" htmlFor="bug-report-contact">Optional contact email</label>
            <input
              id="bug-report-contact"
              className="bf-text-input"
              type="email"
              value={contactEmail}
              onChange={(event) => setContactEmail(event.target.value)}
            />
          </div>

          <Checkbox label="Include app diagnostics" checked={includeDiagnostics} onChange={setIncludeDiagnostics} />

          <div className="bf-field">
            <label className="bf-field__label" htmlFor="bug-report-preview">Report preview</label>
            <textarea
              id="bug-report-preview"
              ref={previewRef}
              className="bf-text-input bug-report-preview"
              readOnly
              rows={10}
              value={report.body}
            />
          </div>

          {mailto.truncated && (
            <Notice tone="caution">
              Email handoff will be shortened because the report is large. Copy report keeps the full content.
            </Notice>
          )}
          {status !== undefined && <div className="table-note">{status}</div>}
        </div>

        <footer className="bf-dialog__actions">
          <Button onClick={() => void copyReport()}>
            Copy report
          </Button>
          <Button variant="primary" onClick={emailReport}>
            Email report
          </Button>
        </footer>
      </div>
    </DialogFrame>
  );
};

export default BugReportDialog;
