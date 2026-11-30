# Contributing to Burrow

Thanks for helping. Bug reports, tests from real devices and small, focused pull requests help the most.

## Before you start

- For a bug, open an issue with the steps to reproduce it, the SDK version and your platform.
- For a new feature, open an issue first and describe the problem. Burrow says no to features that only fit 1 use, to keep the device side small.
- For a security problem, do not open a public issue. See [SECURITY.md](SECURITY.md).

## Checks before a pull request

| Folder | Check |
| --- | --- |
| `sdk/` | `cd sdk && pnpm install && pnpm run check && pnpm test` |
| `sync/` | `cd sync && gofmt -l . && go vet ./... && go build ./...` |
| `examples/<name>/` | `npx @burrowmq/sdk up`, then `npm ci && npm run check && npm test` |

Never commit build output (`sdk/dist/`, the `sync/burrow-sync` binary) or secrets (`*.creds`, `*.key`, `*.pem`). CI checks for secrets.

Code style: always use braces on `if`, `else`, `for` and `while`, with the body on its own line.

## Sign off your commits (DCO)

Every commit must be signed off. The sign-off is a line at the end of the commit message:

```text
Signed-off-by: Your Name <you@example.com>
```

`git commit -s` adds it for you. With it, you certify the [Developer Certificate of Origin 1.1](https://developercertificate.org/), which says in short:

1. You wrote the change, or you have the right to submit it under the project's open source license.
2. You understand that the change and your sign-off are public and kept with the project.

A pull request with commits that are not signed off fails the "Sign-off (DCO)" check. To fix the last commit: `git commit --amend -s`, then push again.

## License of your contribution

By contributing, you agree that your contribution is licensed under the Apache License 2.0, the same as the rest of the project (section 5 of the license). You keep the copyright of your contribution. The names and logos are covered by [TRADEMARKS.md](TRADEMARKS.md).
