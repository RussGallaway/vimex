import { expect, test } from "bun:test"
import { parseCommand } from "./parse-command"
import { formatResumeCommand } from "./resume-command"

test("CLI separates paths, explicit sessions, cwd picker, and most recent resume", () => {
  expect(parseCommand(["my project", "--model", "sol"], "/tmp")).toEqual({
    kind: "launch",
    options: {
      cwd: "/tmp/my project",
      model: "sol",
      demo: false,
      help: false,
      version: false,
    },
  })
  expect(parseCommand(["resume", "thread-id"], "/tmp")).toMatchObject({
    kind: "launch",
    options: { cwd: "/tmp", thread: "thread-id" },
  })
  expect(parseCommand(["resume"], "/tmp")).toMatchObject({
    options: { resumeMode: "picker" },
  })
  expect(
    parseCommand(["resume", "--last", "--cwd", "project"], "/tmp"),
  ).toMatchObject({ options: { cwd: "/tmp/project", resumeMode: "last" } })
  expect(
    parseCommand(["--thread", "legacy", "--config", "settings.json"], "/tmp"),
  ).toMatchObject({
    options: { thread: "legacy", config: "/tmp/settings.json" },
  })
  expect(parseCommand(["--", "-project"], "/tmp")).toMatchObject({
    options: { cwd: "/tmp/-project" },
  })
})
test("CLI aliases upgrades, parses doctor config, and rejects conflicting targets", () => {
  expect(parseCommand(["update", "--version", "0.1.0"])).toEqual(
    parseCommand(["upgrade", "--version", "0.1.0"]),
  )
  expect(parseCommand(["doctor", "--config", "config.json"], "/tmp")).toEqual({
    kind: "doctor",
    config: "/tmp/config.json",
  })
  for (const args of [
    ["resume", "id", "--last"],
    ["resume", "--demo"],
    ["path", "--cwd", "other"],
    ["--last"],
    ["--cwd", "-hmm"],
    ["upgrade", "unexpected"],
  ])
    expect(() => parseCommand(args)).toThrow()
})

test("machine selection works for launch and resume with remote paths", () => {
  expect(
    parseCommand(["--machine", "devbox", "~/work"], "/local"),
  ).toMatchObject({
    kind: "launch",
    options: { cwd: "/local", machine: "devbox", remoteCwd: "~/work" },
  })
  expect(
    parseCommand(["resume", "id", "--machine", "devbox"], "/local"),
  ).toMatchObject({
    kind: "launch",
    options: { machine: "devbox", thread: "id" },
  })
})

test("copied resume commands preserve the launcher and exact session arguments through the shell", () => {
  const local = formatResumeCommand(["vimex"], {
    thread: "thread-id",
    cwd: "/work/project",
    machine: "local",
  })
  expect(local).toBe("vimex resume thread-id --cwd /work/project")

  const launcher = ["/Bun install/bun", "/Vimex checkout/main.ts"]
  const cwd = "/remote/it's a project with $HOME and `backticks`"
  const config = "/local/config files/vimex.json"
  const remote = formatResumeCommand(
    launcher,
    { thread: "thread-id", cwd, machine: "devbox" },
    config,
  )
  const shell = Bun.spawnSync([
    "/bin/sh",
    "-c",
    `set -- ${remote}\nprintf '%s\\0' "$@"`,
  ])
  expect(shell.exitCode).toBe(0)
  const argv = shell.stdout.toString().split("\0").slice(0, -1)
  expect(argv.slice(0, 2)).toEqual(launcher)
  expect(parseCommand(argv.slice(2), "/local")).toMatchObject({
    kind: "launch",
    options: {
      cwd: "/local",
      thread: "thread-id",
      machine: "devbox",
      remoteCwd: cwd,
      config,
    },
  })
})

test("Rex setup and pane bootstrap have strict headless command syntax", () => {
  expect(parseCommand(["rex", "import-state"])).toEqual({
    kind: "rex",
    command: { action: "import-state" },
  })
  expect(parseCommand(["rex", "resume-pane"])).toEqual({
    kind: "rex",
    command: { action: "resume-pane" },
  })
  expect(parseCommand(["rex", "hook", "zsh"])).toEqual({
    kind: "rex",
    command: { action: "hook", shell: "zsh" },
  })
  expect(parseCommand(["rex", "install", "--shell", "bash"])).toEqual({
    kind: "rex",
    command: { action: "install", shell: "bash" },
  })
  for (const args of [
    ["rex"],
    ["rex", "resume-pane", "anything"],
    ["rex", "hook", "fish"],
    ["rex", "install", "--shell", "zsh", "extra"],
  ])
    expect(() => parseCommand(args)).toThrow("Usage: vimex rex")
})
