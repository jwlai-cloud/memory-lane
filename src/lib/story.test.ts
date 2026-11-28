import { describe, expect, it } from "vitest";
import { trustworthy, type Story } from "./story";

const lines = [{ who: "narrator" as const, text: "My dress? My mother made it by hand. 好靚" }];
const base: Story = { title: "The Dress", story: "My mother made it by hand.", quote: "My mother made it by hand.", people: [], place: "", year: "", source: "on_device", ms: 0 };

describe("trustworthy", () => {
  it("accepts a story that quotes what was said", () => expect(trustworthy(base, lines)).toBe(true));
  it("rejects an invented quote", () => expect(trustworthy({ ...base, quote: "Oh là là, she'd say." }, lines)).toBe(false));
  it("rejects characters the storyteller never used", () => expect(trustworthy({ ...base, story: "He laughed, 哈哈哈." }, lines)).toBe(false));
  it("keeps the storyteller's own words in their language", () => expect(trustworthy({ ...base, story: "It was 好靚." }, lines)).toBe(true));
  it("rejects markdown", () => expect(trustworthy({ ...base, story: "*that's all*" }, lines)).toBe(false));
});
