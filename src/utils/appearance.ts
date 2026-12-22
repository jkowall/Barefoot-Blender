import { SystemBars, SystemBarsStyle } from "@capacitor/core";
import { useSettingsStore, type Appearance } from "../state/settings";
import { isNativeApp } from "./platform";

export type ThemeName = "dark" | "light-hc";

/** barefoot-design's theme names: "light-hc" is Sunlight. */
export const resolveTheme = (appearance: Appearance, deviceIsLight: boolean): ThemeName =>
  appearance === "sunlight" || (appearance === "device" && deviceIsLight) ? "light-hc" : "dark";

/** Capacitor names the style after the background: Dark is light icons on a dark bar. */
export const systemBarsStyleFor = (theme: ThemeName): SystemBarsStyle =>
  theme === "dark" ? SystemBarsStyle.Dark : SystemBarsStyle.Light;

/** Sets the theme on the page now, and again when the setting or the device changes. */
export const startAppearance = (): void => {
  const deviceLight = window.matchMedia("(prefers-color-scheme: light)");
  const apply = (): void => {
    const theme = resolveTheme(useSettingsStore.getState().appearance, deviceLight.matches);
    document.documentElement.dataset.theme = theme;
    // Otherwise the clock and icons follow the phone's setting and can vanish into the header.
    if (isNativeApp()) {
      SystemBars.setStyle({ style: systemBarsStyleFor(theme) }).catch((error: unknown) => {
        console.warn("Could not set the status bar style", error);
      });
    }
  };
  apply();
  useSettingsStore.subscribe((state, previous) => {
    if (state.appearance !== previous.appearance) apply();
  });
  deviceLight.addEventListener("change", apply);
};
