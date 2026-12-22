import { AppSwitcher, AppsIcon, GuideIcon, Menu, PersonIcon, SettingsIcon } from "barefoot-design";
import { useState, useSyncExternalStore, type JSX } from "react";
import { useProfileStore } from "../state/profile";
import "./AppMenu.css";
import { needsAttention, useSyncStore } from "../sync/status";
import { menuLine } from "../sync/words";
import { BAREFOOT_APPS } from "../utils/barefootApps";
import { initialsOf } from "../utils/initials";

const WIDE_QUERY = "(min-width: 900px)";

const subscribeToWidth = (onChange: () => void): (() => void) => {
  const query = window.matchMedia(WIDE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

const useIsWide = (): boolean =>
  useSyncExternalStore(subscribeToWidth, () => window.matchMedia(WIDE_QUERY).matches, () => false);

type AvatarProps = { name: string; large?: boolean };

const Avatar = ({ name, large = false }: AvatarProps): JSX.Element => {
  const initials = initialsOf(name);
  return (
    <span aria-hidden="true" className={`app-avatar ${large ? "large" : ""}`}>
      {initials === "" ? <PersonIcon /> : initials}
    </span>
  );
};

const AppsNote = (): JSX.Element => (
  <p className="app-menu-note">The others open in a new tab. No record goes from one app to another.</p>
);

type AppMenuProps = {
  onOpenSettings: () => void;
  /** Left out while this build has no accounts, and then so is the row. */
  onOpenAccount?: () => void;
  /** Opens Settings at the name field. */
  onAddName: () => void;
};

/**
 * The buttons at the end of the header: the profile menu, and from 900 px the app switcher. On a
 * narrower screen the apps are the last part of the profile menu. Opening either makes no request.
 */
const AppMenu = ({ onOpenSettings, onOpenAccount, onAddName }: AppMenuProps): JSX.Element => {
  const name = useProfileStore((state) => state.name).trim();
  const sync = useSyncStore();
  const accountLine = __SYNC__ ? menuLine(sync) : "Sign in, or manage your account";
  const attention = __SYNC__ && needsAttention(sync);
  const isWide = useIsWide();
  const [open, setOpen] = useState<"profile" | "apps" | null>(null);

  const close = (): void => setOpen(null);
  const closeThen = (action: () => void) => (): void => {
    close();
    action();
  };

  return (
    <>
      {isWide && (
        <button
          aria-haspopup="dialog"
          aria-label="Barefoot apps"
          className="app-menu-button"
          title="Barefoot apps"
          type="button"
          onClick={() => setOpen("apps")}
        >
          <AppsIcon />
        </button>
      )}
      <button
        aria-haspopup="dialog"
        aria-label={["Menu", name, attention ? accountLine : ""].filter((part) => part !== "").join(", ")}
        className="app-menu-button"
        type="button"
        onClick={() => setOpen("profile")}
      >
        <Avatar name={name} />
        {attention && (
          <span aria-hidden="true" className="app-menu-mark">
            !
          </span>
        )}
      </button>

      <Menu
        label="Menu"
        presentation="modal"
        open={open === "profile"}
        onClose={close}
        head={
          <div className="app-menu-who">
            <Avatar large name={name} />
            {name === "" ? (
              <button className="app-menu-add-name" type="button" onClick={closeThen(onAddName)}>
                Add your name
              </button>
            ) : (
              <p className="app-menu-name">{name}</p>
            )}
          </div>
        }
        items={[
          ...(onOpenAccount === undefined
            ? []
            : [
                {
                  title: "Account",
                  value: accountLine,
                  icon: <PersonIcon />,
                  onChoose: closeThen(onOpenAccount)
                }
              ]),
          { title: "Settings", icon: <SettingsIcon />, onChoose: closeThen(onOpenSettings) },
          {
            title: "Support",
            icon: <GuideIcon />,
            external: true,
            onChoose: closeThen(() => window.open("/support/", "_blank", "noopener"))
          }
        ]}
      >
        {!isWide && (
          <section aria-labelledby="app-menu-apps">
            <h2 className="app-menu-heading" id="app-menu-apps">
              Barefoot apps
            </h2>
            <AppSwitcher apps={BAREFOOT_APPS} />
            <AppsNote />
          </section>
        )}
      </Menu>

      <Menu
        label="Barefoot apps"
        presentation="modal"
        open={open === "apps"}
        onClose={close}
        head={<h2 className="app-menu-heading">Barefoot apps</h2>}
        items={[]}
      >
        <AppSwitcher apps={BAREFOOT_APPS} />
        <AppsNote />
      </Menu>
    </>
  );
};

export default AppMenu;
