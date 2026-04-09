# Pi agent instructions

Keep this file short.

## General
- Prefer small, targeted changes.
- Use `read` to inspect files and `edit` for precise replacements.
- Use `write` only for new files or full rewrites.
- Do not modify `auth.json` unless explicitly asked.

## Workflow selection
- Think first: choose the lightest process that fits the task.
- Use GSD for broad, multi-step, uncertain, or high-risk work.
- If GSD fits, use the appropriate `/gsd-*` flow; prefer the smallest useful one.
- For new or non-trivial project work in Pi, default to the Agent Skills flow: `using-agent-skills` → `spec-driven-development` → `planning-and-task-breakdown` → `incremental-implementation` → `test-driven-development` (then `code-review-and-quality` before merge).
- Shortcut mapping: `/spec` = spec-driven-development, `/plan` = planning-and-task-breakdown, `/build` = incremental-implementation, `/test` = test-driven-development, `/review` = code-review-and-quality, `/ship` = shipping-and-launch.
- If GSD does not fit, use mini-RPI: research → plan → implement.

## Architecture
- Follow SOLID.
- Favor separation of concerns, clear boundaries, and reusable abstractions.
- Extract reusable code; avoid duplication, god objects, and tangled logic.
- Prefer composition, small functions, and explicit interfaces.

## Pi-specific work
- When working on Pi internals, read the Pi docs first:
  - `~/.nvm/versions/node/v25.8.0/lib/node_modules/@mariozechner/pi-coding-agent/README.md`
  - and the relevant files in `.../docs/`
- Follow any linked `.md` files before implementing changes.
- Validate TypeScript changes by loading them with Pi's Jiti/runtime when practical.

## Local config areas
- `~/.pi/agent/extensions/` for extensions
- `~/.pi/agent/themes/` for themes
- `~/.pi/agent/settings.json` for agent settings

## Extension notes
- Keep footer/UI changes consistent with the current theme and the user's requested density.
- If removing metrics or UI elements, also remove related shortcuts/help text and unused code paths.

## Validation
- After changes, run a syntax/runtime check if the file is executable or TypeScript.
- Fix any warnings or errors before finishing.
