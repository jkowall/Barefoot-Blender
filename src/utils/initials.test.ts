import { describe, expect, test } from "vitest";
import { initialsOf } from "./initials";

describe("initialsOf", () => {
  test.each([
    ["", ""],
    ["   ", ""],
    ["Sam", "S"],
    ["sam rivera", "SR"],
    ["Sam de la Rivera", "SR"],
    ["  Sam   Rivera ", "SR"],
    ["e\u0301lodie Martin", "E\u0301M"],
    ["李 小龙", "李小"]
  ])("%j gives %j", (name, expected) => {
    expect(initialsOf(name)).toBe(expected);
  });
});
