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
| `build` | `package.json`, electron-builder configuration |
| `ci` | CI configuration |
| `chore` | Anything else (`.gitignore`, tooling) |
| `revert` | Reverts a previous commit (`revert: <original subject>`) |

### Scopes

Optional, but use one when the change is confined to a single area:

| Scope | Area |
|---|---|
| `state` | `src/state.js` |
| `hub` | `hub/` (local hub server) |
| `hooks` | `hooks/` (relay, installer, uninstall, launcher) |
| `desktop` | `desktop/` (menu bar app) |
| `protocol` | `PROTOCOL.md` and the HTTP interface |
| `firmware` | `firmware/` |

### Releases

`npm run release -- <x.y.z>` sets the version in `package.json` and `desktop/`, runs the tests, commits `build: release <x.y.z>` and tags `v<x.y.z>`. `git push origin main --tags` then publishes it (`.github/workflows/release.yml`). Follow [SemVer](https://semver.org/): a breaking change bumps the major version (the minor one while it is `0.x`).

The cube's firmware has a version of its own, `VERSION` in `firmware/tm-one/tm-one.ino`. Raise it with any change to `firmware/tm-one/`, in the same commit: the apps only offer a newer firmware, and `npm run release` stops otherwise (`node scripts/firmware.js check <last tag>`).

### Breaking changes

Any change to `PROTOCOL.md` that breaks existing clients (hooks, other tools, the cube's firmware) is a breaking change. Mark it with `!` after the type/scope **and** a `BREAKING CHANGE:` footer:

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
build: bump version to 0.2.0
```
