import type { ResumeCommandTarget } from "@vimex/workbench"

export function formatResumeCommand(
  launcher: readonly string[],
  { thread, cwd, machine }: ResumeCommandTarget,
  config?: string,
): string {
  const args = [...launcher, "resume", thread, "--cwd", cwd]
  if (machine !== "local") args.push("--machine", machine)
  if (config) args.push("--config", config)
  return args
    .map((arg) => {
      if (/[\r\n\0]/.test(arg))
        throw new Error("Session resume command requires single-line arguments")
      return /^[\w./:-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'"'"'`)}'`
    })
    .join(" ")
}
