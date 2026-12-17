# Instructions for Claude

## Read the codebase map before reading code
Before opening source files in this repo, read the codebase map first:
- Project file: `/mnt/project-files/codebase-map/HWAI-CODEBASE-MAP.md` (cheapest; plain Markdown)
- Same content as an artifact: https://claude.ai/artifact/1w9gw3waS6a8qfd47M5Ybj (slug `078f849e-b686-489f-8c16-f63bf4ac559a`, read with `read_artifact`)

Then:
1. Compare the map's commit (first lines of the map) with `git rev-parse --short HEAD` on `dev`. If they differ, run `git diff --stat <map-commit>..HEAD` and read only the changed files; trust the map for everything else.
2. Open only the files the task needs, using the map's file list and symbol names (`grep -rn "<symbol>" src test`).
3. Read a whole file only when you are about to change it or the map does not answer the question.

## Keep the map current
When a change adds, moves or removes files, changes exported types/functions, the `/api/grade` flow, the agent runtime, or fixes an item in the map's "Known broken" section, update the map in the same task: edit `/mnt/project-files/codebase-map/HWAI-CODEBASE-MAP.md`, republish the artifact with the same content, and bump the commit line.

## Project conventions (details in the map, §10)
- Node >=22.6 runs TypeScript directly (`--experimental-strip-types`): `.ts` import extensions, `import type` for types, no enums/namespaces/parameter properties, no npm dependencies.
- Thai comments, messages and test names.
- Never weaken: anonymize + `GuardedAgentLLM` before any LLM call, `needsHuman` instead of guessed scores, `status: 'awaiting-instructor'`.
- New branches: `claude/project-<short-kebab-description>`.
