import { renderToStaticMarkup } from "react-dom/server";
import { AppSwitcher } from "barefoot-design";
import { beforeEach, describe, expect, test } from "vitest";
import { PROFILE_NAME_MAX_LENGTH, useProfileStore } from "../state/profile";
import { BAREFOOT_APPS } from "../utils/barefootApps";
import AppMenu from "./AppMenu";
import SettingsPanel from "./SettingsPanel";

const noop = (): void => undefined;

describe("app switcher", () => {
  const markup = renderToStaticMarkup(<AppSwitcher apps={BAREFOOT_APPS} />);

  test("puts this app first, without a link", () => {
    expect(BAREFOOT_APPS.map((app) => app.short)).toEqual(["Blender", "Choptima", "Planner"]);
    expect(BAREFOOT_APPS[0].href).toBeUndefined();
    expect(markup).toContain("This app");
  });

  test("opens the others in a new tab that cannot reach this one", () => {
    const links = markup.match(/<a [^>]+>/g) ?? [];
    expect(links.map((link) => /href="([^"]+)"/.exec(link)?.[1])).toEqual([
      "https://choptima.barefootdive.app/",
      "https://planner.barefootdive.app/"
    ]);
    for (const link of links) {
      expect(link).toContain('target="_blank"');
      expect(link).toContain('rel="noopener noreferrer"');
    }
  });
});

describe("profile menu", () => {
  // Server rendering reads a store's initial state, so the name is set there too.
  const setName = (name: string): void => {
    useProfileStore.getState().setName(name);
    useProfileStore.getInitialState().name = useProfileStore.getState().name;
  };

  beforeEach(() => setName(""));

  test("shows an icon until there is a name, then its initials", () => {
    const render = (): string => renderToStaticMarkup(<AppMenu onOpenSettings={noop} onAddName={noop} />);
    expect(render()).toContain('aria-label="Menu"');
    setName("Sam de la Rivera");
    expect(render()).toContain('aria-label="Menu, Sam de la Rivera"');
    expect(render()).toContain(">SR</span>");
  });

  test("the name has a length limit, and Settings says that it stays on the device", () => {
    setName("x".repeat(PROFILE_NAME_MAX_LENGTH + 5));
    expect(useProfileStore.getState().name).toHaveLength(PROFILE_NAME_MAX_LENGTH);
    const markup = renderToStaticMarkup(<SettingsPanel onClose={noop} onReportBug={noop} />);
    expect(markup).toContain("Your name stays on this device and is never synced or sent.");
  });
});
