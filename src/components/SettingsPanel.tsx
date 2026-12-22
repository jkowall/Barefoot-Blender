import { useEffect, useId, useRef, useState, type JSX } from "react";
import {
  useSettingsStore,
  type GasDefinition,
  type DepthUnit,
  type GasModel,
  type PressureUnit,
  type TemperatureUnit
} from "../state/settings";
import { PROFILE_NAME_MAX_LENGTH, useProfileStore } from "../state/profile";
import { formatPercentage } from "../utils/format";
import { GAS_NAME_MAX_LENGTH, sanitizeGasName } from "../utils/gasNames";
import { NumberInput } from "./NumberInput";
import { SelectInput } from "./SelectInput";

const pressureUnits: PressureUnit[] = ["psi", "bar"];
const depthUnits: DepthUnit[] = ["ft", "m"];
const temperatureUnits: TemperatureUnit[] = ["f", "c"];
const gasModels: GasModel[] = ["gerg2008", "ideal"];

type SettingsPanelProps = {
  /** Starts in the name field, for "Add your name" in the menu. */
  focusName?: boolean;
  onClose: () => void;
  onReportBug: () => void;
};

const SettingsPanel = ({ focusName = false, onClose, onReportBug }: SettingsPanelProps): JSX.Element => {
  const settings = useSettingsStore();
  const [activeTab, setActiveTab] = useState<"general" | "gases" | "pricing" | "about">("general");
  const name = useProfileStore((state) => state.name);
  const setName = useProfileStore((state) => state.setName);
  const nameRef = useRef<HTMLInputElement>(null);
  const nameId = useId();

  // An effect, not autoFocus: the menu is still a modal dialog while this mounts, and gives the focus
  // back to its own button when it closes.
  useEffect(() => {
    if (focusName) nameRef.current?.focus();
  }, [focusName]);

  const {
    setPressureUnit,
    setDepthUnit,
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
    <div className="settings-panel">
      <div className="card settings-card">
        <div className="settings-header">
          <h2>Settings</h2>
          <div className="settings-tabs">
            <button
              className={`settings-tab-button ${activeTab === "general" ? "active" : ""}`}
              onClick={() => setActiveTab("general")}
            >
              General
            </button>
            <button
              className={`settings-tab-button ${activeTab === "gases" ? "active" : ""}`}
              onClick={() => setActiveTab("gases")}
            >
              Gases
            </button>
            <button
              className={`settings-tab-button ${activeTab === "pricing" ? "active" : ""}`}
              onClick={() => setActiveTab("pricing")}
            >
              Pricing
            </button>
            <button
              className={`settings-tab-button ${activeTab === "about" ? "active" : ""}`}
              onClick={() => setActiveTab("about")}
            >
              About
            </button>
          </div>
        </div>

        <div className="settings-content-scroll">
          {activeTab === "general" && (
            <>
              <div className="section-title">You</div>
              <div className="field">
                <label htmlFor={nameId}>Name (optional)</label>
                <input
                  aria-describedby={`${nameId}-hint`}
                  autoComplete="name"
                  id={nameId}
                  maxLength={PROFILE_NAME_MAX_LENGTH}
                  ref={nameRef}
                  type="text"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="table-note" id={`${nameId}-hint`}>
                Your initials show on the menu button. Your name stays on this device and is never synced or sent.
              </div>

              <div className="section-title" style={{ marginTop: 16 }}>Units</div>
              <div className="grid two">
                <SelectInput
                  label="Pressure"
                  value={settings.pressureUnit}
                  onChange={(event) => setPressureUnit(event.target.value as PressureUnit)}
                >
                  {pressureUnits.map((unit) => (
                    <option key={unit} value={unit}>
                      {unit.toUpperCase()}
                    </option>
                  ))}
                </SelectInput>
                <SelectInput
                  label="Depth"
                  value={settings.depthUnit}
                  onChange={(event) => setDepthUnit(event.target.value as DepthUnit)}
                >
                  {depthUnits.map((unit) => (
                    <option key={unit} value={unit}>
                      {unit.toUpperCase()}
                    </option>
                  ))}
                </SelectInput>
                <SelectInput
                  label="Temperature"
                  value={settings.temperatureUnit}
                  onChange={(event) => setTemperatureUnit(event.target.value as TemperatureUnit)}
                >
                  {temperatureUnits.map((unit) => (
                    <option key={unit} value={unit}>
                      {unit.toUpperCase()}
                    </option>
                  ))}
                </SelectInput>
              </div>

              <div className="section-title" style={{ marginTop: 16 }}>Calculation Model</div>
              <SelectInput
                label="Gas model"
                value={settings.gasModel}
                onChange={(event) => setGasModel(event.target.value as GasModel)}
              >
                {gasModels.map((model) => (
                  <option key={model} value={model}>
                    {model === "ideal" ? "Ideal partial pressure (training)" : "GERG-2008 real gas (default)"}
                  </option>
                ))}
              </SelectInput>
              <div className="table-note">
                GERG-2008 is the new-user default and applies temperature-aware O2/N2/He molar corrections in Standard Blend, Top-Off, and Multi-Gas, including fill-cost gas volumes. Ideal partial pressure remains available for training and comparison. Always analyze the finished mix.
              </div>

              <div className="section-title" style={{ marginTop: 16 }}>Defaults</div>
              <div className="grid two">
                <NumberInput
                  label="Max PPO2"
                  min={0}
                  step={0.05}
                  value={settings.defaultMaxPPO2}
                  onChange={(val) => setDefaultMaxPPO2(val === undefined ? undefined : Math.max(0, val))}
                />
                <NumberInput
                  label="Contingency PPO2"
                  min={0}
                  step={0.05}
                  value={settings.defaultContingencyPPO2}
                  onChange={(val) => setDefaultContingencyPPO2(val === undefined ? undefined : Math.max(0, val))}
                />
              </div>
            </>
          )}

          {activeTab === "gases" && (
            <>
              <div className="section-title">Equivalent Narcotic Gas</div>
              <SelectInput
                label="Oxygen is narcotic?"
                value={settings.oxygenIsNarcotic ? "yes" : "no"}
                onChange={(event) =>
                  setOxygenIsNarcotic(event.target.value === "yes")
                }
              >
                <option value="no">No</option>
                <option value="yes">Yes</option>
              </SelectInput>

              <div className="section-title" style={{ marginTop: 16 }}>Custom Banked Gases</div>
              {settings.customGases.map((gas) => (
                <div key={gas.id} className="card" style={{ marginBottom: 12 }}>
                  <div className="field">
                    <label>Name</label>
                    <input
                      type="text"
                      maxLength={GAS_NAME_MAX_LENGTH}
                      value={sanitizeGasName(gas.name)}
                      onChange={(event) => handleGasChange(gas, { name: event.target.value })}
                    />
                  </div>
                  <div className="grid two">
                    <NumberInput
                      label="O2 %"
                      min={0}
                      max={100}
                      step={0.1}
                      value={gas.o2}
                      onChange={(val) =>
                        handleGasChange(gas, { o2: Math.min(100, Math.max(0, val ?? 0)) })
                      }
                    />
                    <NumberInput
                      label="He %"
                      min={0}
                      max={100}
                      step={0.1}
                      value={gas.he}
                      onChange={(val) =>
                        handleGasChange(gas, { he: Math.min(100, Math.max(0, val ?? 0)) })
                      }
                    />
                  </div>
                  <div className="table-note">Remaining N2: {formatPercentage(Math.max(0, 100 - gas.o2 - gas.he))}</div>
                  {settings.customGases.length > 1 && (
                    <div className="settings-actions">
                      <button className="settings-close" type="button" onClick={() => removeCustomGas(gas.id)}>
                        Remove
                      </button>
                    </div>
                  )}
                </div>
              ))}

              {settings.customGases.length < 6 && (
                <button className="calculate-button" type="button" onClick={addGas}>
                  Add Gas
                </button>
              )}
            </>
          )}

          {activeTab === "pricing" && (
            <>
              <div className="section-title">Pricing</div>
              <div className="grid two">
                <NumberInput
                  label="O₂ Price ($/cu ft)"
                  min={0}
                  step={0.01}
                  value={settings.pricePerCuFtO2}
                  onChange={(val) => setPricePerCuFtO2(val === undefined ? undefined : Math.max(0, val))}
                />
                <NumberInput
                  label="He Price ($/cu ft)"
                  min={0}
                  step={0.01}
                  value={settings.pricePerCuFtHe}
                  onChange={(val) => setPricePerCuFtHe(val === undefined ? undefined : Math.max(0, val))}
                />
                <NumberInput
                  label="Top-Off Gas Price ($/cu ft)"
                  min={0}
                  step={0.01}
                  value={settings.pricePerCuFtTopOff}
                  onChange={(val) => setPricePerCuFtTopOff(val === undefined ? undefined : Math.max(0, val))}
                />
              </div>

              <div className="section-title" style={{ marginTop: 16 }}>Tank Defaults</div>
              <div className="grid two">
                <NumberInput
                  label="Tank Size (cu ft)"
                  min={1}
                  step={1}
                  value={settings.defaultTankSizeCuFt}
                  onChange={(val) => setDefaultTankSizeCuFt(val === undefined ? undefined : Math.max(1, val))}
                />
                <NumberInput
                  label="Tank Rated Pressure (PSI)"
                  min={1}
                  step={100}
                  value={settings.tankRatedPressure}
                  onChange={(val) => setTankRatedPressure(val === undefined ? undefined : Math.max(1, val))}
                />
              </div>
              <div className="table-note">Common tanks: AL80 (80 cu ft @ 3000 PSI), HP100 (100 cu ft @ 3442 PSI)</div>
            </>
          )}

          {activeTab === "about" && (
            <>
              <div className="section-title">Safety</div>
              <div className="warning">
                Barefoot Blender is for trained divers and fill station operators. Always analyze the
                final cylinder with calibrated oxygen and helium analyzers before diving. Incorrect gas
                blending can cause serious injury or death.
              </div>

              <div className="section-title" style={{ marginTop: 16 }}>Subscription</div>
              <div className="table-note">
                Native app access is offered as Barefoot Blender Pro at $4.99/year. Purchase, restore,
                cancellation, refund, and subscription management are handled by your store account.
              </div>

              <div className="section-title" style={{ marginTop: 16 }}>Support</div>
              <button className="settings-close" type="button" onClick={onReportBug}>
                Report bug
              </button>
            </>
          )}
        </div>

        <div className="settings-footer">
          <button className="settings-close" type="button" onClick={onClose}>
            Save & Close
          </button>
        </div>
      </div>
    </div>
  );
};

export default SettingsPanel;
