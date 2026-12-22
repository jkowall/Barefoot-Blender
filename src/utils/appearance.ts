import { useSettingsStore, type Appearance } from "../state/settings";

/** barefoot-design's theme names: "light-hc" is Sunlight. */
export const resolveTheme = (appearance: Appearance, deviceIsLight: boolean): "dark" | "light-hc" =>
  appearance === "sunlight" || (appearance === "device" && deviceIsLight) ? "light-hc" : "dark";

/** Sets the theme on the page now, and again when the setting or the device changes. */
export const startAppearance = (): void => {
  const deviceLight = window.matchMedia("(prefers-color-scheme: light)");
  const apply = (): void => {
    document.documentElement.dataset.theme = resolveTheme(useSettingsStore.getState().appearance, deviceLight.matches);
  };
  apply();
  useSettingsStore.subscribe(apply);
  deviceLight.addEventListener("change", apply);
};
