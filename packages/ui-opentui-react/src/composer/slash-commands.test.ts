import { expect, test } from "bun:test"
import { parseCommand, validateCommand } from "@vimex/interaction"
import { slashCommandChoices } from "./slash-commands"

test("/copy offers the session resume command and accepts explicit transcript formats", () => {
  expect(slashCommandChoices("/cop")).toEqual(["copy"])
  expect(slashCommandChoices("/copy")).toEqual(["copy"])
  expect(slashCommandChoices("/copy m")).toEqual(["copy markdown"])
  expect(parseCommand("copy")).toEqual({
    kind: "command",
    name: "copy",
    argument: "",
  })
})

test("machine modal and management share slash and Ex command vocabulary", () => {
  expect(slashCommandChoices("/mach")).toEqual(["machine"])
  expect(slashCommandChoices("/machine")).toEqual([
    "machine",
    "machine add",
    "machine rename",
    "machine remove",
    "machine favorite",
  ])
  for (const body of [
    "machine devbox",
    "machine add travel devbox",
    "machine rename travel Travel VM",
    "machine favorite local",
    "machine remove travel",
    "handoff devbox",
  ]) {
    expect(slashCommandChoices(`/${body}`)).toEqual([body])
    const parsed = parseCommand(body)
    expect(parsed).toEqual(parseCommand(`:${body}`))
    expect(parsed.kind).toBe("command")
    if (parsed.kind === "command")
      expect(validateCommand(parsed)).toBeUndefined()
  }
})
