// Claude Code hook. `pre`: block edits to generated files. `post`: type-check what was just edited.
// Exit 2 sends stderr back to Claude so it fixes the problem in the same turn.
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const slash = (p) => p.replaceAll('\\', '/')
const input = JSON.parse(readFileSync(0, 'utf8'))
const root = slash(process.env.CLAUDE_PROJECT_DIR || input.cwd)
const file = slash(input.tool_input?.file_path ?? '')
if (!file.toLowerCase().startsWith(root.toLowerCase() + '/')) process.exit(0)
const rel = file.slice(root.length + 1)

const fail = (msg) => {
  process.stderr.write(msg.slice(-4000))
  process.exit(2)
}
const run = (cmd, cwd) => {
  try {
    execSync(cmd, { cwd, stdio: 'pipe' })
  } catch (e) {
    fail(`${cmd} failed after editing ${rel}:\n${e.stdout}${e.stderr}`)
  }
}

if (process.argv[2] === 'pre') {
  if (/^(package-lock\.json|src-tauri\/Cargo\.lock|src-tauri\/(gen|target)\/|node_modules\/|dist\/)/.test(rel))
    fail(`${rel} is generated. Change it through cargo / npm instead of editing it.`)
} else if (/^src-tauri\/.*\.rs$/.test(rel)) {
  // shortcut: no `cargo fmt` here, the crate isn't rustfmt-clean yet (38 files differ); add it after one `cargo fmt` commit.
  run('cargo check --quiet --message-format short', `${root}/src-tauri`)
} else if (/^(src\/.*\.(svelte|ts)|[^/]+\.ts)$/.test(rel)) {
  run('npm run check --silent', root)
}
