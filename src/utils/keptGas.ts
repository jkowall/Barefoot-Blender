import type { GasSelection } from "./calculations";

const PREFIX = "kept:";

type GasInput = { topGasId: string; keptGas?: GasSelection };

/** A copy of a gas under an ID of its own, for a selection whose gas has since changed or gone from the list. */
export const keepGas = (gas: GasSelection): GasSelection => ({
  id: gas.id.startsWith(PREFIX) ? gas.id : `${PREFIX}${gas.id}`,
  name: gas.name,
  o2: gas.o2,
  he: gas.he
});

export const isGasKept = ({ topGasId, keptGas }: GasInput): boolean => keptGas !== undefined && keptGas.id === topGasId;

/** The gases to choose from, with the kept one while it is selected. */
export const withKeptGas = (gases: GasSelection[], input: GasInput): GasSelection[] =>
  input.keptGas !== undefined && isGasKept(input) ? [...gases, input.keptGas] : gases;

export const KEPT_GAS_HINT = "This mix is kept as it was. Your gas list now has a different mix for it, or no longer has it.";
