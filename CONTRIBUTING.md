# Contributing

## Commit conventions

Commits follow [Conventional Commits 1.0](https://www.conventionalcommits.org/en/v1.0.0/).

```
<type>(<scope>): <subject>

<body>

<footer>
```

### Rules

- **Language**: English.
- **Subject**: imperative mood ("add", not "added" / "adds"), lowercase first letter, no trailing period, 72 characters max for the whole first line.
- **Body** (optional): explain *why*, not *how*. Wrap at 72 characters. Separate from the subject with a blank line.
- **One logical change per commit.** Tests and docs for a change go in the same commit as the change.
- **`npm test` passes** on every commit.

### Types

| Type | Use for |
|---|---|
| `feat` | A new user-facing feature |
| `fix` | A bug fix |
| `docs` | Documentation only (`README.md`, `PROTOCOL.md`, comments) |
| `test` | Adding or fixing tests, no production code change |
| `refactor` | Code change that neither fixes a bug nor adds a feature |
| `perf` | Performance improvement |
| `style` | Formatting only, no behavior change |
| `build` | `package.json`, plugin manifests, marketplace files |
| `ci` | CI configuration |
| `chore` | Anything else (`.gitignore`, tooling) |
| `revert` | Reverts a previous commit (`revert: <original subject>`) |

### Scopes

Optional, but use one when the change is confined to a single area:

| Scope | Area |
|---|---|
| `state` | `src/state.js` |
| `simulator` | `simulator/` (local hub server) |
| `hooks` | `hooks/` (Claude Code and Codex hooks, relay, installer) |
| `desktop` | `desktop/` (menu bar app) |
| `plugin` | Plugin manifests and marketplaces |
| `protocol` | `PROTOCOL.md` and the HTTP interface |
| `firmware` | `firmware/` |

### Breaking changes

Any change to the HTTP interface in `PROTOCOL.md` that breaks existing clients (the cube, hooks, other tools) is a breaking change. Mark it with `!` after the type/scope **and** a `BREAKING CHANGE:` footer:

```
feat(protocol)!: rename /api/stream to /api/events

BREAKING CHANGE: clients listening on /api/stream must switch to /api/events.
```

### Examples

```
feat(desktop): add bands mode toggle to the window
fix(hooks): keep relay silent on stdout for SessionStart
docs: translate documentation to English
test(state): cover waiting timeout after 30 min
build(plugin): bump version to 0.2.0
```
