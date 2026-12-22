const firstCharacter = (word: string): string => {
  // A browser without a segmenter takes the first code point.
  if (typeof Intl.Segmenter !== "function") return [...word][0] ?? "";
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(word)) return segment;
  return "";
};

/**
 * The first letters of the first and last name, for the menu button. Empty for an empty name. A letter
 * is what a reader sees as one, so an accent or a flag is never cut in half.
 */
export const initialsOf = (name: string): string => {
  const words = name.split(/\s+/u).filter((word) => word !== "");
  const ends = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return ends.map((word) => firstCharacter(word).toLocaleUpperCase()).join("");
};
