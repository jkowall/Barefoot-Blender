# UI Overview

This quick-reference outlines the visual flow and interaction model for Barefoot Blender.

## Layout

- **First-Run Safety Acknowledgement** – Blocks first use until the user acknowledges the app is for trained divers/fill operators and final gas must be analyzed.
- **Header** – The badge, the name of the open tab, and a round menu button with the user's initials, or a person icon without a name. From 900 px wide a nine-dot button beside it opens the app switcher.
- **Profile Menu** – Settings, Support, and below 900 px the three Barefoot apps. A panel under the button, or a sheet from the bottom on a phone. Built with `Menu` and `AppSwitcher` from `barefoot-design`; the other apps are plain links in a new tab and receive no data.
- **Navigation Bar** – Four places: `Blend`, `Top-off`, `Multi-gas`, `Utilities`. Fixed to the bottom on phones, under the header on wide screens.
- **Content Area** – Stacked cards for inputs and results. Each tab renders its own component under `src/components/`.
- **Settings Panel** – Modal-like overlay opened from the profile menu. Contains global configuration grouped by sections.
- **Footer** – Shows version, a persistent `Training Mode` toggle, release notes, GitHub, privacy, terms, and support links.

## Native Mobile Access

- Browser/PWA usage opens after the first-run safety acknowledgement.
- Native iOS and Android builds check the RevenueCat `pro` entitlement before showing calculator tabs.
- Local debug native builds created with `npm run build:mobile:debug` bypass the subscription gate for simulator/device testing.
- The native paywall shows the annual price, auto-renewal language, functional privacy and EULA links, restore purchases, and manage subscription actions.

## Tab Details

### Standard Blend

Order of content:
1. **Start Tank** card – Inputs for starting mix and pressure (unit-aware). Blur events clamp values into valid ranges.
2. **Target Blend** card – Desired mix and pressure inputs.
3. **Top-Off Gas** card – Selector for Air/O₂/He plus custom banked gases; includes the `Calculate` button.
4. **Blend Plan** card – Appears after calculation. Opens with the tank picture (`TankPicture.tsx`): the tank filled in order to each stop, with a label and pressure for each gas, using the same stops as the list below it. A bleed starts the picture at the bleed pressure, and a blend that can't be made has no picture. Shows ordered steps, bleed instructions, warnings, and errors. When `GERG-2008` is selected, the corrected stops become the primary visible fill plan and include initial, settled, and per-stage temperature inputs for measured cylinder temperatures. Each corrected stop shows its pressure change and Z, and the initial reference line shows the starting Z. When a bleed-down is needed, it is the first corrected stop, and the reference line gives the state after it. Stage temperatures default to the initial temperature and propagate to following unedited stops when changed. When `Training Mode` is on, it shows the hand-fill worksheet: pressure-percent points, helium first, oxygen add, top-off, and the pressure check.
5. **Cost Calculation** card – Per-fill tank volume and rated pressure, then fill cost by cu ft and free gas liters. In `GERG-2008` mode the volumes come from solved real-gas moles and a note states the basis (free gas at 1 atm and 70 F); if GERG-2008 cannot solve the fill, the note says the ideal pressure ratio is used instead.
6. **Blend History** card – The last 30 plans, each with `Recreate` and `Remove`. `Record analysis` opens two fields for the O2 and He measured in the tank; He can stay empty when it was not measured. The entry then shows the analyzed mix with its maximum depth at the Max PPO₂ from Settings and its contingency depth. The depths follow Settings and are not saved. `Edit analysis` changes or removes the reading. `Recreate` copies the plan, not the reading.

### Top-Off What-If

1. **Start Tank** card – Current mix and pressure.
2. **Top-Off** card – Selected top-off source, goal pressure, and `Calculate` button.
3. **Result** card – Final O2 and He. When `GERG-2008` is selected, Start Temp appears in the Start card and Result Temp appears here. Changing Result Temp updates the displayed pressure target only; the mix and fill cost stay fixed. The stop line shows Z, and a note shows the start Z (plus the goal Z when Result Temp differs from Start Temp). `Copy Result to Start Tank` moves the result mix, goal pressure, and (in `GERG-2008` mode) Start Temp into the Start Tank card for the next stage of a multi-stage fill. The O2 and He fields show the copied mix at 2 decimals, but calculations keep using the unrounded mix until either field is edited, so chained top-offs do not accumulate rounding.
4. **Fill Cost** card – Per-fill tank volume, rated pressure, gas volume, and estimated cost. In `GERG-2008` mode the volume comes from solved real-gas moles and a note states the basis.
5. **Bleed-Down What-If** and **Top-Off Sensitivity** cards – The bleed slider follows the selected gas model; GERG-2008 previews use the same temperature-aware top-off solver as the main result. The alternate-start sensitivity table remains an explicitly labeled ideal pressure-point projection.

### Multi-Gas Blend

1. **Start Tank** card – Starting mix and pressure for partial fills. When `GERG-2008` is selected it also has Start Temp.
2. **Tank Context** card – Per-fill tank volume and rated pressure.
3. **Source Gases** card – A Fill Order selector, then 1 to 6 source rows with optional custom mixes and bank pressure limits. Each gas option shows its O2/He fractions, as in the Top-Off and Standard Blend pickers, to two decimals where needed. `Auto (recommended)` fills helium, then oxygen, then richer mixes, with Air last. `My order (top to bottom)` adds up/down buttons to each row and fills in list order; amounts stay the same in any order and only the stop pressures change. In `GERG-2008` mode a bank limit caps the source's real-gas pressure rise at its stage temperature and fill position.
4. **Target Blend** card – Oxygen, helium, and final pressure fields. When `GERG-2008` is selected it also has Settled Temp, and the target pressure is the settled pressure at that temperature.
5. **Blend Options** card – Ranked alternatives with estimated cost, then the selected fill plan.
   - Ideal mode: fill order with running stop pressures, added PSI, cu ft, free gas liters, and cost.
   - `GERG-2008` mode: "GERG-2008 Corrected Stops" with each stop pressure, pressure change, Z, and real-gas volume, plus a Stage Temp input on each stop row (stage temps default to Start Temp and carry forward to later unedited stops). Bleed steps read "Drain to" at Start Temp. Residual-adjusted and closest-blend plans state the mix they actually reach. If GERG-2008 cannot evaluate the inputs, the ideal plan is shown with the GERG-2008 error and a fallback label. Stage temps are saved on their source gases; when no corrected plan is shown (for example an out-of-range stage temp or a bank limit no option meets), a Stage Temperatures block keeps the enabled rows' values editable. It stays open while you type in it, and "Reset stage temps" clears them all. A stop-row Stage Temp can be emptied while editing (for example to type a negative value); leaving it empty restores the inherited temperature. When bank limits turn an exact plan into a closest blend, the warnings say so.
   - When `Training Mode` is on, it shows visual formula cards for the needed added gas worksheet and a Pearson-square style check for two-source nitrox cases, falling back to pressure-percent source checks for more complex mixes. In `GERG-2008` mode the hand check uses the ideal option with the same source gases.

### Utilities

Cards pair input controls with calculated output:
- Maximum Operating Depth (shows working & contingency values).
- Equivalent Air Depth.
- Best Mix (follows and notes the narcotic oxygen policy, and warns when Max END cannot be met).
- Equivalent Narcotic Depth (notes narcotic oxygen policy).
- Gas Density.
- Tank Conversion for pressure, cu ft, and free gas liters based on tank volume and rated pressure.
- Unit Converter for depth and pressure units.

When `Training Mode` is on, the utility cards show the formulas and current substitutions for MOD, EAD, Best Mix, END, gas density, and tank conversion.

## Tank Fields

PSI mode asks for a tank's free gas in cu ft and its rated pressure in PSI. Bar mode asks for what a metric cylinder is stamped with: water volume in liters and rated pressure in bar (`MetricTankInputs`). Editing the rated pressure in bar mode keeps the water volume, so the cu ft change with it.

## Settings Panel

Sections:
1. **Global settings** – The settings every Barefoot app shares through the account: an optional name for the menu button's initials, the appearance, and the units. The name has its own storage key (`barefoot-blender-profile`) and is not in bug reports. On a device that syncs, the appearance has an "Only on this device" switch.
2. **Appearance** – Dark (default), Sunlight (high-contrast light), or Match device.
3. **Units** – Pressure (PSI/bar), depth (ft/m), and temperature (F/C).
4. **Blender settings** – Defaults new installs to GERG-2008 real-gas corrections for Standard Blend, Top-Off, and Multi-Gas. Ideal partial-pressure math remains selectable for training and comparison, and saved user choices are preserved.
5. **Defaults** – Max and contingency PPO₂.
6. **Equivalent Narcotic Gas** – Toggle for oxygen narcotic behavior in END and Best Mix.
7. **Custom Banked Gases** – Editable list with name, O₂ %, He %, and delete/add controls. Removing a gas asks first.
8. **Pricing** – Gas prices and tank defaults used to initialize per-fill tank context. Air is charged at the Top-Off Gas Price as entered, also inside banked nitrox and trimix.
9. **About** – Safety warning and native subscription summary.

Actions are persisted immediately through the Zustand store; closing the panel hides the overlay without resetting values.

## Interaction Patterns

- Number entry goes through `src/components/NumberInput.tsx`, which wraps the shared `NumberField`. It keeps the typed text while editing, so decimals and a leading minus can be typed. Temperature fields pass `signed`, which asks for a keyboard with a minus key.
- On phones a fixed strip (`.app::before`) keeps scrolled content from running under the clock. An iPhone's keyboard slides the whole page up, fixed parts included, so `src/utils/clockStrip.ts` moves the strip back down by the same distance. Dialogs get their keyboard handling from `barefoot-design`.
- Clearing or removing blend history and removing a banked gas ask for confirmation first.
- Messages display inline within their respective cards, through `src/components/Notice.tsx`. Each tone has its own icon, border, and spoken word, so none depends on color alone:
  - Red with an octagon means only that a blend can't be made.
  - Violet with a triangle is a caution: the result is usable, but look first. Bleed steps are violet too.
  - Calculated results are always neutral text, never green, and no button is red.
- Charts and lists render only when state is meaningful, keeping the UI compact for mobile.
- Training Mode is off by default, persists through settings storage, and adds explanatory panels only under existing results.

Designer/developer notes:
- Colors, fonts, type sizes and controls come from the `barefoot-design` package, shared by the Barefoot apps. `src/index.css` holds only Blender's layout and uses the `--bf-*` tokens, never raw colors.
- `data-app="blender"` on `<html>` picks Blender's accent; `data-theme` is `dark` or `light-hc` (Sunlight), set by `src/utils/appearance.ts`, which also sets the phone's status bar icons to match in the native apps.
- The fonts are precached by the service worker so they load offline.
- Buttons and inputs are intentionally large to improve touch accuracy.
