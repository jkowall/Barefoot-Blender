import { useId, useState, type JSX } from "react";
import { Button, CloseIcon, ConfirmDialog, DeleteIcon, DialogFrame, IconButton, NumberRow, PlusIcon, SegmentedChoice, SelectField, TextField, Toggle, type ChoiceOption } from "barefoot-design";
import {
  useSettingsStore,
  type Appearance,
  type GasDefinition,
  type DepthUnit,
  type GasModel,
  type PressureUnit,
  type TemperatureUnit
} from "../state/settings";
import { useSyncStore } from "../sync/status";
import { SYNC } from "../sync/words";
import { useProfileStore } from "../state/profile";
import { changeUnits } from "../state/units";
import { formatPercentage } from "../utils/format";
import { GAS_NAME_MAX_LENGTH, sanitizeGasName } from "../utils/gasNames";
import MetricTankInputs from "./MetricTankInputs";
import { NumberInput } from "./NumberInput";
import { Notice } from "./Notice";

type SettingsTab = "general" | "gases" | "pricing" | "about";

const settingsTabs: ChoiceOption<SettingsTab>[] = [
  { value: "general", label: "General" },
  { value: "gases", label: "Gases" },
  { value: "pricing", label: "Pricing" },
  { value: "about", label: "About" }
];
const appearances: ChoiceOption<Appearance>[] = [
  { value: "dark", label: "Dark" },
  { value: "sunlight", label: "Sunlight" },
  { value: "device", label: "Match device" }
];
const pressureUnits: PressureUnit[] = ["psi", "bar"];
const depthUnits: DepthUnit[] = ["ft", "m"];
const temperatureUnits: TemperatureUnit[] = ["f", "c"];
const gasModels: GasModel[] = ["gerg2008", "ideal"];

const FACTORY_TANK = { tankSizeCuFt: 80, tankRatedPressurePsi: 3000 };

type SettingsPanelProps = {
  /** Starts in the name field, for "Add your name" in the menu. */
  focusName?: boolean;
  onClose: () => void;
  onReportBug: () => void;
};

const SettingsPanel = ({ focusName = false, onClose, onReportBug }: SettingsPanelProps): JSX.Element => {
  const settings = useSettingsStore();
  const name = useProfileStore((state) => state.name);
  const setName = useProfileStore((state) => state.setName);
  const isSyncing = useSyncStore((state) => state.accountId !== undefined);
  const isAppearanceHere = useSyncStore((state) => state.isAppearanceHere);
  const keepAppearanceHere = useSyncStore((state) => state.keepAppearanceHere);
  const titleId = useId();
  const [activeTab, setActiveTab] = useState<SettingsTab>("general");
  const [gasToRemove, setGasToRemove] = useState<GasDefinition | null>(null);

  const {
    setAppearance,
    setTemperatureUnit,
    setGasModel,
    setDefaultMaxPPO2,
    setDefaultContingencyPPO2,
    setOxygenIsNarcotic,
    upsertCustomGas,
    removeCustomGas,
    setPricePerCuFtO2,
    setPricePerCuFtHe,
    setPricePerCuFtTopOff,
    setDefaultTankSizeCuFt,
    setTankRatedPressure
  } = settings;

  const handleGasChange = (gas: GasDefinition, patch: Partial<GasDefinition>): void => {
    const next = { ...gas, ...patch, name: sanitizeGasName(patch.name ?? gas.name) };
    upsertCustomGas(next);
  };

  const addGas = (): void => {
    const id = `custom-${crypto.randomUUID()}`;
    upsertCustomGas({ id, name: "New Bank", o2: 32, he: 0 });
  };

  return (
    <>
    <DialogFrame open presentation="modal" onCancel={onClose} titleId={titleId} focusSelector={focusName ? "[name=profile-name]" : ".bf-choice__input:checked"}>
      <div className="bf-dialog__panel">
        <header className="bf-dialog__header">
          <h2 className="bf-dialog__title" id={titleId}>Settings</h2>
          <IconButton icon={<CloseIcon />} label="Close" onClick={onClose} variant="quiet" />
        </header>
        <SegmentedChoice
          label="Settings section"
          joined
          value={activeTab}
          options={settingsTabs}
          onChange={setActiveTab}
        />

        <div className="settings-content">
          {activeTab === "general" && (
            <>
              <div className="section-title">Global settings</div>
              {__SYNC__ && <p className="table-note">{SYNC.globalNote}</p>}
              <TextField
                label="Name (optional)"
                name="profile-name"
                hint="Your initials show on the menu button. Your name stays on this device unless you turn on sync."
                value={name}
                onChange={setName}
              />

              <div className="section-title">Appearance</div>
              <SegmentedChoice
                label="Appearance"
                joined
                value={settings.appearance}
                options={appearances}
                onChange={setAppearance}
              />

              {__SYNC__ && isSyncing && (
                <Toggle
                  label={SYNC.appearanceHere}
                  description={SYNC.appearanceHereNote}
                  checked={isAppearanceHere}
                  onChange={keepAppearanceHere}
                />
              )}

              <div className="section-title">Units</div>
              <div className="grid two">
                <SelectField
                  label="Pressure"
                  value={settings.pressureUnit}
                  options={pressureUnits.map((unit) => ({ value: unit, label: unit.toUpperCase() }))}
                  onChange={(value) => changeUnits({ pressureUnit: value as PressureUnit })}
                />
                <SelectField
                  label="Depth"
                  value={settings.depthUnit}
                  options={depthUnits.map((unit) => ({ value: unit, label: unit.toUpperCase() }))}
                  onChange={(value) => changeUnits({ depthUnit: value as DepthUnit })}
                />
                <SelectField
                  label="Temperature"
                  value={settings.temperatureUnit}
                  options={temperatureUnits.map((unit) => ({ value: unit, label: unit.toUpperCase() }))}
                  onChange={(value) => setTemperatureUnit(value as TemperatureUnit)}
                />
              </div>

              <div className="section-title">Blender settings</div>
              <SelectField
                label="Gas model"
                value={settings.gasModel}
                options={gasModels.map((model) => ({ value: model, label: model === "ideal" ? "Ideal partial pressure (training)" : "GERG-2008 real gas (default)" }))}
                onChange={(value) => setGasModel(value as GasModel)}
              />
              <div className="table-note">
                GERG-2008 is the new-user default and applies temperature-aware O2/N2/He molar corrections in Standard Blend, Top-Off, and Multi-Gas, including fill-cost gas volumes. Ideal partial pressure remains available for training and comparison. Always analyze the finished mix.
              </div>

              <div className="section-title">Defaults</div>
              <div className="grid two">
                <NumberInput
                  label="Max PPO2"
                  unit="ATA"
                  value={settings.defaultMaxPPO2}
                  onChange={(val) => setDefaultMaxPPO2(val === undefined ? undefined : Math.max(0, val))}
                />
                <NumberInput
                  label="Contingency PPO2"
                  unit="ATA"
                  value={settings.defaultContingencyPPO2}
                  onChange={(val) => setDefaultContingencyPPO2(val === undefined ? undefined : Math.max(0, val))}
                />
              </div>
            </>
          )}

          {activeTab === "gases" && (
            <>
              <div className="section-title">Equivalent Narcotic Gas</div>
              <Toggle
                label="Oxygen is narcotic?"
                description="Used in END and Best Mix."
                checked={settings.oxygenIsNarcotic}
                onChange={setOxygenIsNarcotic}
              />

              <div className="section-title">Custom Banked Gases</div>
              {settings.customGases.map((gas) => (
                <div key={gas.id} className="card">
                  <TextField
                    label="Name"
                    maxLength={GAS_NAME_MAX_LENGTH}
                    value={sanitizeGasName(gas.name)}
                    onChange={(name) => handleGasChange(gas, { name })}
                  />
                  <NumberRow label={`${gas.name} mix`}>
                    <NumberInput
                      label="O2"
                      unit="%"
                      value={gas.o2}
                      onChange={(val) =>
                        handleGasChange(gas, { o2: Math.min(100, Math.max(0, val ?? 0)) })
                      }
                    />
                    <NumberInput
                      label="He"
                      unit="%"
                      value={gas.he}
                      onChange={(val) =>
                        handleGasChange(gas, { he: Math.min(100, Math.max(0, val ?? 0)) })
                      }
                    />
                  </NumberRow>
                  <div className="table-note">Remaining N2: {formatPercentage(Math.max(0, 100 - gas.o2 - gas.he))}</div>
                  {settings.customGases.length > 1 && (
                    <div className="settings-actions">
                      <Button variant="destructive" icon={<DeleteIcon />} onClick={() => setGasToRemove(gas)}>
                        Remove
                      </Button>
                    </div>
                  )}
                </div>
              ))}

              {settings.customGases.length < 6 && (
                <Button icon={<PlusIcon />} block onClick={addGas}>
                  Add Gas
                </Button>
              )}
            </>
          )}

          {activeTab === "pricing" && (
            <>
              <div className="section-title">Pricing</div>
              <div className="grid two">
                <NumberInput
                  label="O₂ Price"
                  unit="$/cu ft"
                  value={settings.pricePerCuFtO2}
                  onChange={(val) => setPricePerCuFtO2(val === undefined ? undefined : Math.max(0, val))}
                />
                <NumberInput
                  label="He Price"
                  unit="$/cu ft"
                  value={settings.pricePerCuFtHe}
                  onChange={(val) => setPricePerCuFtHe(val === undefined ? undefined : Math.max(0, val))}
                />
                <NumberInput
                  label="Top-Off Gas Price"
                  unit="$/cu ft"
                  value={settings.pricePerCuFtTopOff}
                  onChange={(val) => setPricePerCuFtTopOff(val === undefined ? undefined : Math.max(0, val))}
                />
              </div>

              <div className="section-title">Tank Defaults</div>
              <div className="grid two">
                {settings.pressureUnit === "bar" ? (
                  <MetricTankInputs
                    volumeLabel="Tank Water Volume"
                    pressureLabel="Tank Rated Pressure"
                    tank={{
                      tankSizeCuFt: settings.defaultTankSizeCuFt ?? FACTORY_TANK.tankSizeCuFt,
                      tankRatedPressurePsi: settings.tankRatedPressure ?? FACTORY_TANK.tankRatedPressurePsi
                    }}
                    defaultTank={FACTORY_TANK}
                    onChange={(tank) => {
                      // Both in one write: sync keeps the two as one value.
                      const { tankSizeCuFt, tankRatedPressurePsi } = { ...FACTORY_TANK, ...tank };
                      useSettingsStore.setState({ defaultTankSizeCuFt: tankSizeCuFt, tankRatedPressure: tankRatedPressurePsi });
                    }}
                  />
                ) : (
                  <>
                    <NumberInput
                      label="Tank Size"
                      unit="cu ft"
                      value={settings.defaultTankSizeCuFt}
                      onChange={(val) => setDefaultTankSizeCuFt(val === undefined ? undefined : Math.max(1, val))}
                    />
                    <NumberInput
                      label="Tank Rated Pressure"
                      unit="PSI"
                      value={settings.tankRatedPressure}
                      onChange={(val) => setTankRatedPressure(val === undefined ? undefined : Math.max(1, val))}
                    />
                  </>
                )}
              </div>
              <div className="table-note">
                {settings.pressureUnit === "bar"
                  ? "Water volume is the liters stamped on the tank. Common tanks: 12 L @ 232 BAR, 15 L @ 232 BAR, AL80 (11.1 L @ 207 BAR)"
                  : "Common tanks: AL80 (80 cu ft @ 3000 PSI), HP100 (100 cu ft @ 3442 PSI)"}
              </div>
            </>
          )}

          {activeTab === "about" && (
            <>
              <Notice tone="caution" title="Safety">
                Barefoot Blender is for trained divers and fill station operators. Always analyze the
                final cylinder with calibrated oxygen and helium analyzers before diving. Incorrect gas
                blending can cause serious injury or death.
              </Notice>

              <div className="section-title">Subscription</div>
              <div className="table-note">
                Native app access is offered as Barefoot Blender Pro at $4.99/year. Purchase, restore,
                cancellation, refund, and subscription management are handled by your store account.
              </div>

              <div className="section-title">Support</div>
              <Button onClick={onReportBug}>
                Report bug
              </Button>
            </>
          )}
        </div>

        <footer className="bf-dialog__actions">
          <Button onClick={onClose}>Save & Close</Button>
        </footer>
      </div>
    </DialogFrame>
    <ConfirmDialog
      open={gasToRemove !== null}
      title={`Remove ${gasToRemove?.name ?? "this gas"}?`}
      body="The banked gas is deleted from this device. This can't be undone."
      confirmLabel="Remove gas"
      confirmTone="irreversible"
      confirmIcon={<DeleteIcon />}
      onCancel={() => setGasToRemove(null)}
      onConfirm={() => {
        if (gasToRemove) removeCustomGas(gasToRemove.id);
        setGasToRemove(null);
      }}
    />
    </>
  );
};

export default SettingsPanel;
